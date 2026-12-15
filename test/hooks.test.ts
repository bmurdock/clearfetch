import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HttpError,
  NetworkError,
  TimeoutError,
} from '../src/errors.js'
import { createClient } from '../src/index.js'
import { request } from '../src/request.js'
import {
  withMockedFetch,
  withPatchedResponseMethod,
} from './helpers/mock-fetch.js'
import { trackResponseBodyCancellation } from './helpers/response-body.js'

test('a beforeRequest hook cannot supply a missing body on a retryable POST', async () => {
  const bodies: (ReadableStream | null)[] = []
  await withMockedFetch(async (input) => {
    bodies.push((input as Request).body)
    return new Response(null, { status: bodies.length === 1 ? 503 : 204 })
  }, async () => {
    await request('https://api.example.com/jobs', {
      method: 'POST',
      retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
      hooks: {
        beforeRequest: [
          (context) => { Reflect.set(context, 'body', 'unconfigured payload') },
          (context) => { assert.equal(context.body, undefined) },
        ],
      },
    })
  })
  assert.deepEqual(bodies, [null, null])
})

test('beforeRequest hooks run in client-then-request order', async () => {
  const originalFetch = globalThis.fetch
  const steps: string[] = []
  const seenHeaders: string[] = []

  globalThis.fetch = async (input) => {
    const request = input as Request
    seenHeaders.push(request.headers.get('x-order') ?? '')
    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const client = createClient({
      hooks: {
        beforeRequest: [
          async (context) => {
            steps.push('client')
            context.headers.set('x-order', 'client')
          },
        ],
      },
    })

    await client.get('https://api.example.com/users', {
      hooks: {
        beforeRequest: [
          async (context) => {
            steps.push('request')
            context.headers.set(
              'x-order',
              `${context.headers.get('x-order')},request`,
            )
          },
        ],
      },
    })

    assert.deepEqual(steps, ['client', 'request'])
    assert.deepEqual(seenHeaders, ['client,request'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('beforeRequest hooks can inspect serialized query metadata', async () => {
  const originalFetch = globalThis.fetch
  let queryString: string | undefined

  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }))

  try {
    const result = await request<{ ok: boolean }>(
      'https://api.example.com/users?active=true',
      {
        query: {
          tag: ['a', 'b'],
          page: 1,
        },
        hooks: {
          beforeRequest: [
            (context) => {
              queryString = context.options.queryString
              assert.equal(
                context.url.href,
                'https://api.example.com/users?active=true&tag=a&tag=b&page=1',
              )
            },
          ],
        },
      },
    )

    assert.deepEqual(result, { ok: true })
    assert.equal(queryString, 'tag=a&tag=b&page=1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('beforeRequest may replace the URL with a final absolute URL', async () => {
  const originalFetch = globalThis.fetch
  const urls: string[] = []

  globalThis.fetch = async (input) => {
    const request = input as Request
    urls.push(request.url)
    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const client = createClient({
      baseURL: 'https://api.example.com',
      hooks: {
        beforeRequest: [
          async (context) => {
            context.url = new URL('https://uploads.example.com/override')
          },
        ],
      },
    })

    await client.get('/users', {
      query: {
        page: 1,
      },
    })

    assert.deepEqual(urls, ['https://uploads.example.com/override'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('hook failures propagate instead of being swallowed', async () => {
  const observedErrors: unknown[] = []

  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          beforeRequest: [
            async () => {
              throw new Error('hook failure')
            },
          ],
          onError: [
            async (context) => {
              observedErrors.push(context.error)
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) => error instanceof Error && error.message === 'hook failure',
      )

      assert.equal(observedErrors.length, 1)
      assert.ok(observedErrors[0] instanceof Error)
      assert.equal((observedErrors[0] as Error).message, 'hook failure')
    },
  )
})

test('afterResponse hook failures propagate without NetworkError wrapping', async () => {
  const seenStatuses: number[] = []
  const seenErrors: unknown[] = []

  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          afterResponse: [
            async () => {
              throw new Error('afterResponse failure')
            },
          ],
          onError: [
            async (context) => {
              seenErrors.push(context.error)
              seenStatuses.push(context.response?.status ?? -1)
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) =>
          error instanceof Error &&
          !(error instanceof NetworkError) &&
          error.message === 'afterResponse failure',
      )

      assert.equal(seenErrors.length, 1)
      assert.ok(seenErrors[0] instanceof Error)
      assert.equal((seenErrors[0] as Error).message, 'afterResponse failure')
      assert.deepEqual(seenStatuses, [200])
    },
  )
})

for (const mode of ['unread', 'partial', 'timeout'] as const) {
  test(`afterResponse releases the cloned body (${mode})`, async () => {
    const cancelled: string[] = []
    // Node 18 may keep a transfer port open when an unread clone has queued chunks.
    const body = mode === 'partial' ? new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('first'))
        controller.enqueue(new TextEncoder().encode('second'))
        controller.close()
      },
    }) : 'firstsecond'
    const response = trackResponseBodyCancellation(new Response(body), (branch) => {
      cancelled.push(branch)
    })
    await withMockedFetch(async () => response, async () => {
      const pending = request('https://example.test/', {
        responseType: 'text',
        ...(mode === 'timeout' ? { timeout: 20 } : {}),
        hooks: {
          afterResponse: [async ({ response }) => {
            if (mode === 'timeout') return new Promise<void>(() => {})
            if (mode === 'partial') {
              const reader = response.body!.getReader()
              try {
                assert.equal(new TextDecoder().decode((await reader.read()).value), 'first')
              } finally {
                reader.releaseLock()
              }
            }
          }],
        },
      })
      if (mode === 'timeout') {
        await assert.rejects(pending, TimeoutError)
        assert.ok(cancelled.includes('original'))
        assert.equal(cancelled.filter((branch) => branch === 'clone').length, 1)
      } else {
        assert.equal(await pending, 'firstsecond')
        assert.deepEqual(cancelled, ['clone'])
      }
    })
  })
}

test('afterResponse hook failures cancel both bodies before error observation', async () => {
  const cancelled: string[] = []

  await withMockedFetch(
    async () => {
      return trackResponseBodyCancellation(new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('response'))
            controller.close()
          },
        }),
      ), (branch) => {
        cancelled.push(branch)
      })
    },
    async () => {
      const client = createClient({
        hooks: {
          afterResponse: [
            async () => {
              throw new Error('afterResponse failure')
            },
          ],
          onError: [({ request, response }) => {
            assert.equal(request?.signal.aborted, true)
            assert.deepEqual(cancelled, ['clone', 'original'])
            assert.equal(response?.status, 200)
          }],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) =>
          error instanceof Error && error.message === 'afterResponse failure',
      )

      assert.deepEqual(cancelled, ['clone', 'original'])
    },
  )
})

test('responses are not cloned when no afterResponse hooks are registered', async () => {
  const originalClone = Response.prototype.clone
  let cloneCalls = 0

  await withPatchedResponseMethod(
    'clone',
    function cloneWithCount(this: Response): Response {
      cloneCalls += 1
      return originalClone.call(this)
    },
    () =>
      withMockedFetch(
        async () => new Response(JSON.stringify({ ok: true })),
        async () => {
          const result = await request<{ ok: boolean }>(
            'https://api.example.com/users',
          )

          assert.deepEqual(result, { ok: true })
          assert.equal(cloneCalls, 0)
        },
      ),
  )
})

test('afterResponse hooks receive independently readable response bodies', async () => {
  const seenBodies: string[] = []

  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          afterResponse: [
            async (context) => {
              seenBodies.push(await context.response.text())
            },
            async (context) => {
              seenBodies.push(await context.response.text())
            },
          ],
        },
      })

      const result = await client.get<{ ok: boolean }>(
        'https://api.example.com/users',
      )

      assert.deepEqual(seenBodies, ['{"ok":true}', '{"ok":true}'])
      assert.deepEqual(result, { ok: true })
    },
  )
})

test('beforeRequest cannot mutate execution options through context.options', async () => {
  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          beforeRequest: [
            async (context) => {
              ;(context.options as { method?: string }).method = 'POST'
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) => error instanceof TypeError,
      )
    },
  )
})

test('beforeRequest hook contexts do not expose internal execution state', async () => {
  let contextKeys: string[] = []

  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          beforeRequest: [
            async (context) => {
              contextKeys = Object.keys(context)
            },
          ],
        },
      })

      const result = await client.get<{ ok: boolean }>(
        'https://api.example.com/users',
      )

      assert.deepEqual(contextKeys.sort(), ['headers', 'input', 'options', 'url'])
      assert.deepEqual(result, { ok: true })
    },
  )
})

test('afterResponse cannot mutate parse behavior through context.options', async () => {
  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          afterResponse: [
            async (context) => {
              ;(context.options as { responseType?: string }).responseType =
                'raw'
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) => error instanceof TypeError,
      )
    },
  )
})

test('HTTP failure hooks observe the response before classification and preserve error diagnostics', async () => {
  const events: string[] = []
  let beforeOptions: unknown
  let observedError: unknown
  const client = createClient({
    hooks: {
      beforeRequest: [({ options }) => {
        events.push('before')
        beforeOptions = options
        assert.ok(options !== undefined)
        assert.ok(Object.isFrozen(options))
      }],
      afterResponse: [async ({ options, response }) => {
        assert.deepEqual(options, beforeOptions)
        assert.ok(Object.isFrozen(options))
        events.push(`after ${response.status} ${await response.text()}`)
      }],
      onError: [({ options, error }) => {
        assert.deepEqual(options, beforeOptions)
        assert.ok(Object.isFrozen(options))
        observedError = error
        events.push('error')
      }],
    },
  })

  await withMockedFetch(
    async () => new Response('missing', { status: 404, statusText: 'Not Found' }),
    async () => {
      await assert.rejects(client.get('https://api.example.com/users'), (error) => {
        assert.ok(error instanceof HttpError)
        assert.equal(error.status, 404)
        assert.equal(error.bodyText, 'missing')
        assert.equal(observedError, error)
        return true
      })
    },
  )
  assert.deepEqual(events, ['before', 'after 404 missing', 'error'])
})

test('network failure hook contexts expose consistent read-only options per failed attempt', async () => {
  let beforeOptions: unknown
  let errorOptions: unknown

  await withMockedFetch(
    async () => {
      throw new TypeError('fetch failed')
    },
    async () => {
      const client = createClient({
        retry: false,
        hooks: {
          beforeRequest: [
            async (context) => {
              beforeOptions = context.options
            },
          ],
          onError: [
            async (context) => {
              errorOptions = context.options
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) => error instanceof NetworkError,
      )

      assert.ok(beforeOptions !== undefined)
      assert.deepEqual(errorOptions, beforeOptions)
      assert.ok(Object.isFrozen(beforeOptions))
      assert.ok(Object.isFrozen(errorOptions))
    },
  )
})
