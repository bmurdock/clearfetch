import assert from 'node:assert/strict'
import test from 'node:test'

import { Window } from 'happy-dom'

import { ConfigError } from '../src/errors.js'
import { createClient } from '../src/index.js'
import { createBeforeRequestContext } from '../src/internal/normalize-request.js'
import { withMockedFetch } from './helpers/mock-fetch.js'

test('public API works in a browser-like environment', async () => {
  const window = new Window()

  const originalGlobals = {
    AbortController: globalThis.AbortController,
    DOMException: globalThis.DOMException,
    Headers: globalThis.Headers,
    Request: globalThis.Request,
    Response: globalThis.Response,
    URL: globalThis.URL,
    fetch: globalThis.fetch,
  }

  Object.assign(globalThis, {
    AbortController: window.AbortController,
    DOMException: window.DOMException,
    Headers: window.Headers,
    Request: window.Request,
    Response: window.Response,
    URL: window.URL,
    fetch: async (input: RequestInfo | URL) => {
      const request = input as Request
      return new window.Response(
        JSON.stringify({
          ok: true,
          url: request.url,
        }),
        {
          headers: {
            'Content-Type': 'application/json',
          },
        },
      )
    },
  })

  try {
    const client = createClient({
      baseURL: 'https://api.example.com',
    })

    const result = await client.get<{ ok: boolean; url: string }>('/users')

    assert.deepEqual(result, {
      ok: true,
      url: 'https://api.example.com/users',
    })
  } finally {
    Object.assign(globalThis, originalGlobals)
    window.close()
  }
})

test('hooks and retries keep foreign forms that native Fetch treats as text out of multipart', async () => {
  const window = new Window()

  try {
    const foreignBody = new window.FormData()
    foreignBody.append('value', 'original')
    foreignBody.append('file', new window.File(['contents'], 'example.txt'))
    const body = foreignBody as unknown as FormData
    const url = 'https://example.test/upload'
    const native = new Request(url, { method: 'POST', body })
    const type = native.headers.get('content-type')
    assert.match(type ?? '', /^text\/plain/)
    const expected = await native.text()
    const sent: string[] = []
    const inspected: unknown[] = []
    await withMockedFetch(async input => {
      assert.ok(input instanceof Request)
      assert.equal(input.headers.get('content-type'), type)
      sent.push(await input.text())
      return new Response(null, { status: sent.length === 1 ? 503 : 204 })
    }, async () => {
      const pending = createClient().post(url, {
        body, retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
        hooks: { beforeRequest: [context => { inspected.push(context.body) }] },
      })
      foreignBody.set('value', 'later')
      await pending
    })
    assert.deepEqual(sent, [expected, expected])
    assert.deepEqual(inspected, [expected, expected])
  } finally {
    window.close()
  }
})

test('hooks and retries reject uncloneable foreign FormData files', () => {
  const window = new Window()

  try {
    const foreign = new window.FormData()
    foreign.append(
      'file',
      new window.File(['ABC'], 'example.txt', { type: 'text/plain' }),
    )
    // A native form can still deliver a foreign file through its iterator.
    const body = new FormData()
    body[Symbol.iterator] = () => (foreign as unknown as FormData).entries()

    for (const retry of [false, true]) {
      assert.throws(
        () => createBeforeRequestContext('https://api.example.com/users', {}, {
          method: 'POST',
          body,
          retry: retry ? { attempts: 2, retryOnMethods: ['POST'] } : false,
          hooks: { beforeRequest: retry ? [] : [() => {}] },
        }),
        (error) => error instanceof ConfigError &&
          error.message === 'Cannot safely clone a FormData file for request hooks or retries',
      )
    }
  } finally {
    window.close()
  }
})
