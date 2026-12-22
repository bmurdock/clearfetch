import assert from 'node:assert/strict'
import test from 'node:test'

import { HttpError, NetworkError } from '../src/errors.js'
import { request } from '../src/request.js'
import { withMockedFetch } from './helpers/mock-fetch.js'
import { trackResponseBodyCancellation } from './helpers/response-body.js'

test('retries use configured methods and statuses with bounded backoff', async (t) => {
  const delays: number[] = []
  const schedule = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, delay: number) => {
    delays.push(delay)
    return schedule(callback, 0)
  })
  const originalFetch = globalThis.fetch
  let attempts = 0
  const lifecycleEvents: string[] = []

  globalThis.fetch = async () => {
    attempts += 1
    lifecycleEvents.push(`fetch-${attempts}`)

    if (attempts < 4) {
      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      hooks: {
        afterResponse: [
          (context) => {
            lifecycleEvents.push(`hook-${context.response.status}`)
          },
        ],
      },
      retry: {
        attempts: 4,
        backoffMs: 100,
        maxBackoffMs: 250,
        multiplier: 2,
        retryOnStatuses: [503],
        retryOnMethods: ['GET'],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(delays, [100, 200, 250])
    assert.deepEqual(lifecycleEvents, [
      'fetch-1',
      'hook-503',
      'fetch-2',
      'hook-503',
      'fetch-3',
      'hook-503',
      'fetch-4',
      'hook-200',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('first attempt reuses the initial normalized context', async () => {
  const originalFetch = globalThis.fetch
  let stringifyCalls = 0

  const payload = {
    toJSON() {
      stringifyCalls += 1
      return { ok: true }
    },
  }

  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }))

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      method: 'POST',
      json: payload,
    })

    assert.deepEqual(result, { ok: true })
    assert.equal(stringifyCalls, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('retry attempts rebuild hook context after the first attempt', async () => {
  const originalFetch = globalThis.fetch
  let attempts = 0
  const seenHeaders: string[] = []

  globalThis.fetch = async (input) => {
    attempts += 1
    const req = input as Request
    seenHeaders.push(req.headers.get('x-attempt') ?? '')

    if (attempts < 2) {
      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      hooks: {
        beforeRequest: [
          async (context) => {
            const previousAttempt = context.headers.get('x-attempt')
            context.headers.set(
              'x-attempt',
              previousAttempt === null
                ? String(attempts + 1)
                : `${previousAttempt},leaked`,
            )
          },
        ],
      },
      retry: {
        attempts: 2,
        backoffMs: 1,
        maxBackoffMs: 1,
        multiplier: 1,
        retryOnStatuses: [503],
        retryOnMethods: ['GET'],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(seenHeaders, ['1', '2'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('beforeRequest hooks can inspect retry attempt metadata', async () => {
  const originalFetch = globalThis.fetch
  const attempts: Array<{ attempt: number; maxAttempts: number }> = []
  let calls = 0

  globalThis.fetch = async () => {
    calls += 1

    if (calls === 1) {
      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/retry', {
      retry: {
        attempts: 2,
        backoffMs: 0,
        maxBackoffMs: 0,
        retryOnStatuses: [503],
        retryOnMethods: ['GET'],
      },
      hooks: {
        beforeRequest: [
          (context) => {
            attempts.push({
              attempt: context.options.attempt,
              maxAttempts: context.options.maxAttempts,
            })
          },
        ],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(attempts, [
      { attempt: 1, maxAttempts: 2 },
      { attempt: 2, maxAttempts: 2 },
    ])
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('retry attempts reuse one serialized POST json body', async () => {
  const originalFetch = globalThis.fetch
  let attempts = 0
  let stringifyCalls = 0
  const seenBodies: string[] = []

  const payload = {
    toJSON() {
      stringifyCalls += 1
      return { serialization: stringifyCalls }
    },
  }

  globalThis.fetch = async (input) => {
    attempts += 1
    const req = input as Request
    seenBodies.push(await req.clone().text())

    if (attempts < 2) {
      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      method: 'POST',
      json: payload,
      retry: {
        attempts: 2,
        backoffMs: 1,
        maxBackoffMs: 1,
        multiplier: 1,
        retryOnStatuses: [503],
        retryOnMethods: ['POST'],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.equal(attempts, 2)
    assert.equal(stringifyCalls, 1)
    assert.deepEqual(seenBodies, [
      '{"serialization":1}',
      '{"serialization":1}',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('retry attempts do not reread mutable request headers or query', async () => {
  const originalFetch = globalThis.fetch
  const headers = new Headers({
    'X-Request-Version': 'initial',
  })
  const query = {
    version: 'initial',
  }
  let attempts = 0
  const seenRequests: Array<{ header: string | null; url: string }> = []

  globalThis.fetch = async (input) => {
    attempts += 1
    const req = input as Request
    seenRequests.push({
      header: req.headers.get('x-request-version'),
      url: req.url,
    })

    if (attempts === 1) {
      headers.set('X-Request-Version', 'mutated')
      query.version = 'mutated'

      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      headers,
      query,
      retry: {
        attempts: 2,
        backoffMs: 1,
        maxBackoffMs: 1,
        multiplier: 1,
        retryOnStatuses: [503],
        retryOnMethods: ['GET'],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(seenRequests, [
      {
        header: 'initial',
        url: 'https://api.example.com/users?version=initial',
      },
      {
        header: 'initial',
        url: 'https://api.example.com/users?version=initial',
      },
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('retry decisions use an initial snapshot of caller-owned policy arrays', async () => {
  const originalFetch = globalThis.fetch
  const retryOnStatuses = [503]
  const retryOnMethods: Array<'GET'> = ['GET']
  let attempts = 0

  globalThis.fetch = async () => {
    attempts += 1

    if (attempts === 1) {
      retryOnStatuses[0] = 500
      retryOnMethods.length = 0

      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      retry: {
        attempts: 2,
        backoffMs: 1,
        maxBackoffMs: 1,
        multiplier: 1,
        retryOnStatuses,
        retryOnMethods,
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.equal(attempts, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('every retry sends the prepared body even when a hook edits its inspection copy', async () => {
  const originalFetch = globalThis.fetch
  const seenBodies: string[] = []
  let attempts = 0

  globalThis.fetch = async (input) => {
    attempts += 1
    const req = input as Request
    seenBodies.push(await req.clone().text())

    if (attempts < 3) {
      return new Response('retry', {
        status: 503,
        statusText: 'Service Unavailable',
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      method: 'POST',
      body: new URLSearchParams({ value: 'base' }),
      hooks: {
        beforeRequest: [
          (context) => {
            assert.ok(context.body instanceof URLSearchParams)
            assert.equal(context.body.toString(), 'value=base')
            context.body.append('hook', String(context.options.attempt))
          },
        ],
      },
      retry: {
        attempts: 3,
        backoffMs: 1,
        maxBackoffMs: 1,
        multiplier: 1,
        retryOnStatuses: [503],
        retryOnMethods: ['POST'],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(seenBodies, ['value=base', 'value=base', 'value=base'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('retrying cancels the failed response without reading any body bytes', async () => {
  let pulls = 0
  let cancellations = 0
  let attempts = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1
      controller.enqueue(new TextEncoder().encode('unavailable'))
      controller.close()
    },
    cancel() { cancellations += 1 },
  }, { highWaterMark: 0 })

  await withMockedFetch(async () => ++attempts === 1
    ? new Response(body, { status: 503 })
    : new Response('ok'), async () => {
    const result = await request('https://example.test/', {
      responseType: 'text',
      retry: { attempts: 2, backoffMs: 0 },
    })
    assert.equal(result, 'ok')
  })
  assert.equal(attempts, 2)
  assert.equal(pulls, 0)
  assert.equal(cancellations, 1)
})

test('retryable HTTP responses cancel bodies after observational response hooks', async () => {
  let attempts = 0
  const cancelled: string[] = []

  const fetchImpl: typeof fetch = async () => {
    attempts += 1

    if (attempts === 1) {
      return trackResponseBodyCancellation(new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('retry'))
          controller.close()
        },
      }), {
        status: 503,
        statusText: 'Service Unavailable',
      }), (branch) => {
        cancelled.push(branch)
      })
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  await withMockedFetch(fetchImpl, async () => {
    const result = await request<{ ok: boolean }>(
      'https://api.example.com/users',
      {
        hooks: {
          afterResponse: [() => undefined],
        },
        retry: {
          attempts: 2,
          backoffMs: 1,
          maxBackoffMs: 1,
          multiplier: 1,
          retryOnStatuses: [503],
          retryOnMethods: ['GET'],
        },
      },
    )

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(cancelled, ['clone', 'original'])
  })
})

test('retry does not run for unsupported methods even when status is eligible', async () => {
  let attempts = 0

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
            method: 'POST',
            retry: {
              attempts: 3,
              backoffMs: 1,
              maxBackoffMs: 2,
              multiplier: 2,
              retryOnStatuses: [503],
              retryOnMethods: ['GET'],
            },
          }),
        (error) => error instanceof HttpError && error.status === 503,
      )

      assert.equal(attempts, 1)
    },
  )
})

test('retry does not run for unsupported statuses', async () => {
  let attempts = 0

  await withMockedFetch(
    async () => {
      attempts += 1
      return new Response('no retry', {
        status: 500,
        statusText: 'Internal Server Error',
      })
    },
    async () => {
      await assert.rejects(
        () =>
          request('https://api.example.com/users', {
            retry: {
              attempts: 3,
              backoffMs: 1,
              maxBackoffMs: 2,
              multiplier: 2,
              retryOnStatuses: [503],
              retryOnMethods: ['GET'],
            },
          }),
        (error) => error instanceof HttpError && error.status === 500,
      )

      assert.equal(attempts, 1)
    },
  )
})

test('retry runs for network failures when method is eligible', async () => {
  const originalFetch = globalThis.fetch
  let attempts = 0

  globalThis.fetch = async () => {
    attempts += 1
    if (attempts < 2) {
      throw new TypeError('fetch failed')
    }

    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const result = await request<{ ok: boolean }>('https://api.example.com/users', {
      retry: {
        attempts: 2,
        backoffMs: 1,
        maxBackoffMs: 2,
        multiplier: 2,
        retryOnStatuses: [503],
        retryOnMethods: ['GET'],
      },
    })

    assert.deepEqual(result, { ok: true })
    assert.equal(attempts, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a failed body read can recover before a retryable status and eventual success', async () => {
  const statuses = [200, 503, 200]
  const attempts: number[] = []
  const observed: unknown[] = []
  await withMockedFetch(async () => {
    if (statuses.length === 0) throw new Error('unexpected request')
    const status = statuses.shift()!
    if (statuses.length === 2) {
      return new Response(new ReadableStream({
        start(controller) { controller.error(new TypeError('connection reset')) },
      }), { status })
    }
    return new Response('recovered', { status })
  }, async () => {
    const result = await request('https://example.test/items', {
      responseType: 'text',
      retry: { attempts: 3, backoffMs: 0 },
      hooks: {
        beforeRequest: [({ options }) => { attempts.push(options.attempt) }],
        onError: [({ error }) => { observed.push(error) }],
      },
    })
    assert.equal(result, 'recovered')
  })
  assert.deepEqual(attempts, [1, 2, 3])
  assert.deepEqual(observed, [])
})

test('a NetworkError thrown by a response hook is terminal even with retries enabled', async () => {
  const failure = new NetworkError('consumer hook failed')
  let calls = 0
  const observed: unknown[] = []
  await withMockedFetch(async () => {
    calls++
    return new Response('retryable status', { status: 503 })
  }, async () => {
    await assert.rejects(request('https://example.test/items', {
      retry: { attempts: 2, backoffMs: 0 },
      hooks: {
        afterResponse: [() => { throw failure }],
        onError: [({ error }) => { observed.push(error) }],
      },
    }), error => error === failure)
  })
  assert.equal(calls, 1)
  assert.deepEqual(observed, [failure])
})

test('retry metadata keeps duplicate query order after caller mutation', async () => {
  const query = new URLSearchParams('tag=one&page=2&tag=two')
  const seen: string[] = []
  await withMockedFetch(async () => new Response(null, { status: seen.length === 1 ? 503 : 204 }), async () => {
    await request('https://example.test/?first=1', {
      query,
      hooks: { beforeRequest: [({ url, options }) => {
        seen.push(url.search)
        assert.equal(options.queryString, 'tag=one&page=2&tag=two')
        assert.equal(Object.hasOwn(options, 'query'), false)
        query.set('tag', 'changed')
      }] },
      retry: { attempts: 2, backoffMs: 0 },
    })
  })
  assert.deepEqual(seen, Array(2).fill('?first=1&tag=one&page=2&tag=two'))
})
