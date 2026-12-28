import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ConfigError,
  HttpError,
  NetworkError,
} from '../src/errors.js'
import { createClient } from '../src/index.js'
import { request } from '../src/request.js'
import { withMockedFetch } from './helpers/mock-fetch.js'

test('onError observes initial retry snapshot failures once before fetch', async () => {
  const failure = new Error('URL snapshot failed')
  let reads = 0
  class FailingURL extends URL {
    override toString(): string {
      if (++reads > 1) throw failure
      return super.toString()
    }
  }
  const input = new FailingURL('https://api.example.com/jobs')
  const observed: unknown[] = []
  let fetchCalls = 0
  await withMockedFetch(async () => {
    fetchCalls += 1
    return new Response(null, { status: 204 })
  }, async () => {
    await assert.rejects(request(input, {
      retry: { attempts: 2 },
      hooks: { onError: [({ error }) => { observed.push(error) }] },
    }), (error) => error === failure)
  })
  assert.deepEqual(observed, [failure])
  assert.equal(fetchCalls, 0)
})

test('onError receives normalized failures after classification', async () => {
  const errorNames: string[] = []

  await withMockedFetch(
    async () =>
      new Response('missing', {
        status: 404,
        statusText: 'Not Found',
      }),
    async () => {
      const client = createClient({
        hooks: {
          onError: [
            async (context) => {
              errorNames.push((context.error as Error).name)
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) => error instanceof HttpError,
      )

      assert.deepEqual(errorNames, ['HttpError'])
    },
  )
})

for (const partial of [false, true]) {
  test(`a diagnostic read failure ${partial ? 'after a chunk' : 'on the first read'} preserves the HTTP error`, async () => {
    let reads = 0
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        reads += 1
        if (partial && reads === 1) {
          controller.enqueue(new TextEncoder().encode('partial'))
          return
        }
        controller.error(new Error('diagnostic stream failed'))
      },
    }, { highWaterMark: 0 }), { status: 418 })
    let attempts = 0
    const observed: unknown[] = []

    await withMockedFetch(async () => {
      attempts += 1
      return response
    }, async () => {
      await assert.rejects(request('https://api.example.com/users', {
        retry: { attempts: 2, backoffMs: 0 },
        hooks: { onError: [({ error }) => { observed.push(error) }] },
      }), (error) => {
        assert.ok(error instanceof HttpError)
        assert.equal(error.status, 418)
        assert.equal(error.response, response)
        assert.equal(error.bodyText, undefined)
        assert.equal(observed[0], error)
        return true
      })
    })

    assert.equal(attempts, 1)
    assert.equal(observed.length, 1)
    assert.equal(reads, partial ? 2 : 1)
  })
}

test('a client observer cannot replace the failure seen by a request observer', async () => {
  const client = createClient({
    hooks: { onError: [context => {
      context.error = new Error('local observer value')
      delete context.response
      delete context.request
    }] },
  })
  const observed: unknown[] = []
  await withMockedFetch(async () => new Response('missing', { status: 404 }), async () => {
    await assert.rejects(client.get('https://example.test/item', {
      hooks: { onError: [({ error, request, response }) => {
        observed.push(error, request, response)
      }] },
    }), error => {
      assert.ok(error instanceof HttpError)
      assert.equal(observed.length, 3)
      assert.equal(observed[0], error)
      assert.equal(observed[1], error.request)
      assert.equal(observed[2], error.response)
      return true
    })
  })
})

test('exhausted HTTP retries report the final error through onError once', async () => {
  let attempts = 0
  let thrownError: unknown
  const observedErrors: unknown[] = []

  await withMockedFetch(
    async () => {
      attempts += 1
      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    },
    async () => {
      await assert.rejects(
        () =>
          request('https://api.example.com/users', {
            hooks: {
              onError: [
                (context) => {
                  observedErrors.push(context.error)
                },
              ],
            },
            retry: {
              attempts: 2,
              backoffMs: 0,
              maxBackoffMs: 0,
              retryOnMethods: ['GET'],
              retryOnStatuses: [503],
            },
          }),
        (error) => {
          thrownError = error
          return error instanceof HttpError && error.status === 503
        },
      )
    },
  )

  assert.equal(attempts, 2)
  assert.deepEqual(observedErrors, [thrownError])
})

test('exhausted network retries report the final error through onError once', async () => {
  let attempts = 0
  let thrownError: unknown
  const observedErrors: unknown[] = []

  await withMockedFetch(
    async () => {
      attempts += 1
      throw new TypeError(`fetch failed ${attempts}`)
    },
    async () => {
      await assert.rejects(
        () =>
          request('https://api.example.com/users', {
            hooks: {
              onError: [
                (context) => {
                  observedErrors.push(context.error)
                },
              ],
            },
            retry: {
              attempts: 2,
              backoffMs: 0,
              maxBackoffMs: 0,
              retryOnMethods: ['GET'],
              retryOnStatuses: [503],
            },
          }),
        (error) => {
          thrownError = error
          return error instanceof NetworkError &&
            error.cause instanceof TypeError &&
            error.cause.message === 'fetch failed 2'
        },
      )
    },
  )

  assert.equal(attempts, 2)
  assert.deepEqual(observedErrors, [thrownError])
})

test('onError observes request construction failures as thrown', async () => {
  const observedErrors: unknown[] = []

  await withMockedFetch(
    async () => new Response(JSON.stringify({ ok: true })),
    async () => {
      const client = createClient({
        hooks: {
          beforeRequest: [
            async (context) => {
              context.url = '/relative' as unknown as URL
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
        (error) =>
          error instanceof ConfigError &&
          error.message === 'beforeRequest URL overrides must be absolute URLs',
      )

      assert.equal(observedErrors.length, 1)
      assert.ok(observedErrors[0] instanceof ConfigError)
      assert.equal(
        (observedErrors[0] as Error).message,
        'beforeRequest URL overrides must be absolute URLs',
      )
    },
  )
})

test('onError hook failures propagate without replacing them with NetworkError', async () => {
  await withMockedFetch(
    async () =>
      new Response('missing', {
        status: 404,
        statusText: 'Not Found',
      }),
    async () => {
      const client = createClient({
        hooks: {
          onError: [
            async () => {
              throw new Error('onError failure')
            },
          ],
        },
      })

      await assert.rejects(
        () => client.get('https://api.example.com/users'),
        (error) =>
          error instanceof Error &&
          !(error instanceof NetworkError) &&
          error.message === 'onError failure',
      )
    },
  )
})

test('onError observes request normalization failures before rethrow', async () => {
  const observedErrors: unknown[] = []

  await assert.rejects(
    () =>
      request('https://api.example.com/users', {
        retry: {
          attempts: 0,
        },
        hooks: {
          onError: [
            async (context) => {
              observedErrors.push(context.error)
            },
          ],
        },
      }),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`retry.attempts` must be a positive integer',
  )

  assert.equal(observedErrors.length, 1)
  assert.ok(observedErrors[0] instanceof ConfigError)
})

test('invalid abort signals fail as ConfigError and run onError', async () => {
  const observedErrors: unknown[] = []

  await assert.rejects(
    () =>
      request('https://api.example.com/users', {
        signal: { aborted: false } as never,
        hooks: {
          onError: [
            (context) => {
              observedErrors.push(context.error)
            },
          ],
        },
      }),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`signal` must be an AbortSignal',
  )

  assert.equal(observedErrors.length, 1)
  assert.ok(observedErrors[0] instanceof ConfigError)
})

test('invalid onError hooks do not mask request normalization failures', async () => {
  await assert.rejects(
    () =>
      request('https://api.example.com/users', {
        method: 123 as never,
        hooks: {
          onError: [undefined as never],
        },
      }),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`method` must be a string',
  )
})

for (const method of ['request', 'get'] as const) {
  for (const [label, options, expectedMessage] of [
    ['null options', null, '`options` must be an object'],
    ['null hooks', { hooks: null }, '`hooks` must be an object'],
    ['invalid onError', { hooks: { onError: [null] } }, '`hooks.onError` must be an array of functions'],
  ] as const) {
    test(`client ${method} observes ${label} through valid default onError hooks`, async () => {
      const observedErrors: unknown[] = []
      const client = createClient({
        hooks: {
          onError: [(context) => { observedErrors.push(context.error) }],
        },
      })
      await assert.rejects(
        method === 'request'
          ? client.request('https://api.example.com/users', options as never)
          : client.get('https://api.example.com/users', options as never),
        (error) => {
          assert.ok(error instanceof ConfigError)
          assert.equal(error.message, expectedMessage)
          assert.deepEqual(observedErrors, [error])
          return true
        },
      )
    })
  }
}

test('method helpers report option materialization failures through onError', async () => {
  const failure = new Error('query getter failed')
  const observedErrors: unknown[] = []
  const client = createClient({
    hooks: {
      onError: [
        (context) => {
          observedErrors.push(context.error)
        },
      ],
    },
  })
  const options = Object.defineProperty({}, 'query', {
    enumerable: true,
    get() {
      throw failure
    },
  })

  await assert.rejects(
    () => client.get('https://api.example.com/users', options),
    (error) => error === failure,
  )
  assert.deepEqual(observedErrors, [failure])
})

test('late normalization errors use the originally captured observers', async () => {
  let reads = 0
  const observed: number[] = []
  await assert.rejects(request('https://example.test/', {
    get hooks() {
      const id = ++reads
      return { onError: [() => { observed.push(id) }] }
    },
    query: { invalid: {} as never },
  }), ConfigError)
  assert.equal(reads, 1)
  assert.deepEqual(observed, [1])
})
