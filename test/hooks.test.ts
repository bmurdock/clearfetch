import assert from 'node:assert/strict'
import { File as NodeFile } from 'node:buffer'
import test from 'node:test'

import {
  AbortRequestError,
  ConfigError,
  HttpError,
  NetworkError,
  TimeoutError,
} from '../src/errors.js'
import { createClient, type BeforeRequestHook, type RetryOptions } from '../src/index.js'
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

const singleAttemptPolicies: (false | RetryOptions)[] = [
  false, { attempts: 1, retryOnMethods: ['POST'] }, { attempts: 2 },
]
for (const retry of singleAttemptPolicies) {
  test(`a single POST captures form fields before callers can reuse them (${JSON.stringify(retry)})`, async () => {
    const form = new FormData()
    form.append('item', 'original')
    const observed: string[] = []
    const inspect: BeforeRequestHook = ({ body, options }) => {
      assert.equal(options.maxAttempts, 1)
      assert.ok(body instanceof FormData)
      observed.push(String(body.get('item')))
      body.set('item', 'hook edit')
    }
    await withMockedFetch(async input => {
      assert.ok(input instanceof Request)
      observed.push(String((await input.formData()).get('item')))
      return new Response(null, { status: 204 })
    }, async () => {
      const pending = request('https://example.test/upload', {
        method: 'POST',
        body: form,
        retry,
        hooks: { beforeRequest: [inspect, inspect] },
      })
      form.set('item', 'caller edit')
      await pending
    })
    assert.deepEqual(observed, ['original', 'original', 'original'])
    assert.equal(form.get('item'), 'caller edit')
  })
}

function selectedFields(form: FormData) {
  const selected = new FormData()
  for (const [name, value] of form.entries()) {
    if (name !== 'omit') selected.append(name, value)
  }
  return selected.entries()
}

async function submittedFields(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0]
  // Some Fetch implementations treat an unbranded proxy as plain text.
  const fields = type === 'multipart/form-data' ? [...await request.formData()] : await request.text()
  return { type, fields }
}

test('hooks and retries preserve native handling of a FormData subclass with a custom tag', async () => {
  class SummaryForm extends FormData {
    get [Symbol.toStringTag]() { return 'SummaryForm' }
    override toString() { return 'summary' }
  }
  const body = new SummaryForm()
  body.append('item', 'original')
  const url = 'https://example.test/upload'
  const expected = await submittedFields(new Request(url, { method: 'POST', body }))
  const sent: typeof expected[] = []
  const inspected: typeof expected[] = []
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    sent.push(await submittedFields(input))
    return new Response(null, { status: sent.length === 2 ? 503 : 204 })
  }, async () => {
    await request(url, {
      method: 'POST', body,
      hooks: { beforeRequest: [({ headers }) => headers.set('x-test', 'set')] },
    })
    const pending = request(url, {
      method: 'POST', body,
      retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
      hooks: { beforeRequest: [async context => {
        assert.ok(context.body !== undefined)
        inspected.push(await submittedFields(new Request(url, { method: 'POST', body: context.body })))
      }] },
    })
    body.set('item', 'later')
    await pending
  })
  assert.deepEqual(sent, [expected, expected, expected])
  assert.deepEqual(inspected, [expected, expected])
})

for (const kind of ['subclass', 'proxy']) {
  test(`a header-only hook preserves native FormData field selection (${kind})`, async () => {
    class SelectedFields extends FormData {
      override [Symbol.iterator]() { return selectedFields(this) }
    }
    const source = kind === 'subclass' ? new SelectedFields() : new FormData()
    source.append('keep', 'first')
    source.append('omit', 'private')
    source.append('keep', 'second')
    const body = kind === 'subclass' ? source : new Proxy(source, {
      get(form, key) {
        return key === Symbol.iterator ? () => selectedFields(form) : Reflect.get(form, key, form)
      },
    })
    const url = 'https://example.test/upload'
    const native = new Request(url, { method: 'POST', body })
    let sent: Request | undefined
    await withMockedFetch(async input => {
      assert.ok(input instanceof Request)
      sent = input
      return new Response(null, { status: 204 })
    }, async () => {
      const pending = request(url, {
        method: 'POST',
        body,
        hooks: { beforeRequest: [({ headers }) => { headers.set('x-test', 'set') }] },
      })
      source.set('keep', 'later')
      await pending
    })
    assert.ok(sent)
    assert.equal(sent.headers.get('x-test'), 'set')
    assert.deepEqual(await submittedFields(sent), await submittedFields(native))
  })
}

for (const encoding of ['default', 'custom']) {
  test(`hooks isolate a bound URLSearchParams proxy with ${encoding} encoding`, async () => {
    const target = new URLSearchParams('name=A+B&name=C%2BD')
    const body = new Proxy(target, {
      get(params, key) {
        if (encoding === 'custom' && key === 'toString') {
          return () => params.toString().replaceAll('+', '%20')
        }
        const value = Reflect.get(params, key, params)
        return typeof value === 'function' ? value.bind(params) : value
      },
    })
    const url = 'https://example.test/upload'
    const native = new Request(url, { method: 'POST', body })
    const expected = await native.text()
    let sent: Request | undefined
    const inspected: string[] = []
    const inspect: BeforeRequestHook = ({ body }) => {
      assert.ok(body instanceof URLSearchParams)
      inspected.push(body.toString())
      body.set('name', 'hook')
    }
    await withMockedFetch(async input => {
      assert.ok(input instanceof Request)
      sent = input
      return new Response(null, { status: 204 })
    }, async () => {
      await request(url, { method: 'POST', body, hooks: { beforeRequest: [inspect, inspect] } })
    })
    assert.ok(sent)
    assert.equal(sent.headers.get('content-type'), native.headers.get('content-type'))
    assert.deepEqual(inspected, [expected, expected])
    assert.equal(await sent.text(), expected)
    assert.deepEqual(target.getAll('name'), ['A B', 'C+D'])
  })
}

test('hooks inspect the exact custom URLSearchParams encoding sent by a single POST', async () => {
  let serializations = 0
  class SpaceParams extends URLSearchParams {
    override toString(): string {
      serializations++
      return super.toString().replaceAll('+', '%20')
    }
  }
  const body = new SpaceParams([['name', 'A B'], ['name', 'C+D']])
  const inspected: string[] = []
  const inspect: BeforeRequestHook = context => {
    assert.ok(context.body instanceof URLSearchParams)
    inspected.push(context.body.toString())
    context.body.set('name', 'edited')
    assert.equal(context.body.toString(), 'name=edited')
  }
  let sent: string | undefined
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    assert.equal(input.headers.get('content-type'), 'application/x-www-form-urlencoded;charset=UTF-8')
    sent = await input.text()
    return new Response(null, { status: 204 })
  }, async () => {
    await request('https://example.test/upload', {
      method: 'POST',
      body,
      hooks: { beforeRequest: [inspect, inspect] },
    })
  })
  assert.equal(sent, 'name=A%20B&name=C%2BD')
  assert.deepEqual(inspected, [sent, sent])
  assert.equal(serializations, 1)
  assert.deepEqual(body.getAll('name'), ['A B', 'C+D'])
})

test('custom form bytes are captured once for the upload, hooks and retries', async () => {
  const url = new URL('https://example.test/upload')
  const body = new URLSearchParams({ name: 'A B' })
  let calls = 0
  body.toString = () => {
    calls++
    return '\uFEFFname=' + encodeURIComponent(body.get('name')!)
  }
  const seen: string[] = []
  const sent: string[] = []
  const inspect: BeforeRequestHook = context => {
    if (context.options.attempt === 2) assert.equal(String(context.input), 'https://example.test/upload')
    assert.ok(context.body instanceof URLSearchParams)
    seen.push(context.body.toString())
    context.body.set('name', 'edited')
  }
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    sent.push(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await input.arrayBuffer()))
    return new Response(null, { status: sent.length === 1 ? 503 : 204 })
  }, async () => {
    const pending = request(url, {
      method: 'POST',
      body,
      retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
      hooks: { beforeRequest: [inspect, inspect] },
    })
    url.pathname = '/later'
    body.set('name', 'later')
    Object.defineProperty(body, Symbol.toStringTag, {
      get() { throw new Error('read caller form after capture') },
    })
    await pending
  })
  assert.equal(calls, 1)
  assert.deepEqual(sent, Array(2).fill('\uFEFFname=A%20B'))
  assert.deepEqual(seen, Array(4).fill(sent[0]))
})

test('custom form failures retain attempt metadata and honor cancellation', async () => {
  await withMockedFetch(async () => assert.fail('fetch should be skipped'), async () => {
    for (const abort of [false, true]) {
      const controller = new AbortController()
      const body = new URLSearchParams()
      const failure = new Error('serialization failed')
      const reason = new Error('cancelled')
      body.toString = () => {
        if (abort) controller.abort(reason)
        throw failure
      }
      const observed: unknown[] = []
      await assert.rejects(request('https://example.test/upload', {
        method: 'POST',
        body,
        signal: controller.signal,
        hooks: {
          beforeRequest: [() => assert.fail('hooks should be skipped')],
          onError: [({ error, options }) => {
            assert.equal(options?.attempt, 1)
            observed.push(error)
          }],
        },
      }), error => {
        assert.deepEqual(observed, [error])
        if (!abort) return error === failure
        return error instanceof AbortRequestError && error.cause === reason
      })
    }
  })
})

test('a hook can change the destination and headers without changing caller or upload bytes', async () => {
  const source = new Uint8Array([0, 1, 2, 3])
  const observed: number[][] = []
  const client = createClient({
    hooks: {
      beforeRequest: [context => {
        context.url = new URL('https://example.test/final')
        context.headers.set('x-check', 'inspected')
        const bytes = context.body instanceof ArrayBuffer ? new Uint8Array(context.body) : context.body
        assert.ok(bytes instanceof Uint8Array)
        bytes.fill(9)
      }],
    },
  })
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    assert.equal(input.url, 'https://example.test/final')
    assert.equal(input.headers.get('x-check'), 'inspected')
    observed.push([...new Uint8Array(await input.arrayBuffer())])
    return new Response(null, { status: 204 })
  }, async () => {
    for (const body of [source.subarray(1, 3), source.buffer]) {
      await client.post('https://example.test/upload', {
        body,
        hooks: {
          beforeRequest: [context => {
            const bytes = context.body instanceof ArrayBuffer ? new Uint8Array(context.body) : context.body
            assert.ok(bytes instanceof Uint8Array)
            assert.equal(bytes.includes(9), false)
          }],
        },
      })
    }
  })
  assert.deepEqual([...source], [0, 1, 2, 3])
  assert.deepEqual(observed, [[1, 2], [0, 1, 2, 3]])
})

test('a failed buffer slice cannot expose caller bytes to a hook that stops the upload', async () => {
  const source = new Uint8Array([1, 2])
  Object.defineProperty(source.buffer, 'constructor', { value: { [Symbol.species]: false } })
  const stopped = new Error('stop before native Request construction')
  await assert.rejects(request('https://example.test/upload', {
    method: 'POST',
    body: source.buffer,
    hooks: { beforeRequest: [({ body }) => {
      assert.ok(body instanceof ArrayBuffer)
      new Uint8Array(body).fill(9)
      throw stopped
    }] },
  }), error => error === stopped)
  assert.deepEqual([...source], [1, 2])
})

test('inspecting form fields preserves the submitted form and the original fields', async () => {
  const form = new FormData()
  form.append('item', 'one')
  form.append('item', 'two')
  let submitted: FormData | undefined
  await withMockedFetch(async input => {
    submitted = await (input as Request).formData()
    return new Response(null, { status: 204 })
  }, async () => {
    await request('https://example.test/upload', {
      method: 'POST',
      body: form,
      hooks: {
        beforeRequest: [({ body }) => {
          assert.ok(body instanceof FormData)
          body.set('item', 'changed')
        }],
      },
    })
  })
  assert.deepEqual(submitted?.getAll('item'), ['one', 'two'])
  assert.deepEqual(form.getAll('item'), ['one', 'two'])
})

test('copying multipart files never bypasses an overridden upload stream', async () => {
  class FilteredFile extends NodeFile {
    override stream() { return new NodeFile(['visible'], 'file.txt').stream() }
  }
  const file = new FilteredFile(['private'], 'file.txt')
  assert.ok(file instanceof Blob)
  const body = new FormData()
  body.append('file', file)
  const url = 'https://example.test/upload'
  let calls = 0
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    calls++
    const received = (await input.formData()).get('file')
    assert.ok(received instanceof Blob)
    assert.equal(await received.text(), 'visible')
    return new Response(null, { status: 204 })
  }, async () => {
    await request(url, { method: 'POST', body })
    await assert.rejects(request(url, {
      method: 'POST', body,
      hooks: { beforeRequest: [() => assert.fail('unsafe file reached a hook')] },
    }), ConfigError)
    await assert.rejects(request(url, {
      method: 'POST', body,
      retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
    }), ConfigError)
  })
  assert.equal(calls, 1)
})

test('each beforeRequest hook sees the original file timestamp on every attempt', async () => {
  const form = new FormData()
  // Node 18 exposes File through node:buffer rather than globalThis.
  const source = new NodeFile(['v'], 'a.txt', { lastModified: 1234 })
  assert.ok(source instanceof Blob)
  form.append('file', source)
  const timestamps: number[] = []
  const inspect: BeforeRequestHook = ({ body }) => {
    assert.ok(body instanceof FormData)
    const file = body.get('file')
    assert.ok(file !== null && typeof file !== 'string')
    timestamps.push(file.lastModified)
    body.delete('file')
  }
  const client = createClient({ hooks: { beforeRequest: [inspect] } })
  const options = { body: form, hooks: { beforeRequest: [inspect] } }
  let calls = 0
  await withMockedFetch(async () => {
    calls++
    return new Response(null, { status: calls === 2 ? 503 : 204 })
  }, async () => {
    await client.post('https://example.test/upload', options)
    assert.deepEqual(timestamps, [1234, 1234])
    await client.post('https://example.test/upload', {
      ...options,
      retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
    })
  })
  assert.equal(calls, 3)
  assert.deepEqual(timestamps, [1234, 1234, 1234, 1234, 1234, 1234])
})

test('a single-attempt upload keeps its native stream available to fetch', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('streamed'))
      controller.close()
    },
  })
  await withMockedFetch(async input => {
    assert.equal(await (input as Request).text(), 'streamed')
    return new Response(null, { status: 204 })
  }, async () => {
    await request('https://example.test/upload', {
      method: 'POST',
      body: stream,
      hooks: { beforeRequest: [({ body }) => { assert.equal(body, stream) }] },
    })
  })
})

test('a custom display tag does not make an upload stream replayable or change its bytes', async () => {
  class UploadStream extends ReadableStream<Uint8Array> {
    get [Symbol.toStringTag]() { return 'UploadStream' }
  }
  const body = new UploadStream({
    start(controller) {
      controller.enqueue(new Uint8Array([0, 255, 65]))
      controller.close()
    },
  })
  const url = 'https://example.test/upload'
  const sent: number[][] = []
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    sent.push([...new Uint8Array(await input.arrayBuffer())])
    return new Response(null, { status: 204 })
  }, async () => {
    await assert.rejects(request(url, {
      method: 'POST',
      body,
      retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
    }), ConfigError)
    assert.deepEqual(sent, [])
    await request(url, {
      method: 'POST',
      body,
      hooks: { beforeRequest: [({ headers }) => { headers.set('x-test', 'set') }] },
    })
  })
  assert.deepEqual(sent, [[0, 255, 65]])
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
