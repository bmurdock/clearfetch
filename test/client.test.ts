import assert from 'node:assert/strict'
import test from 'node:test'

import { ConfigError, HttpError, NetworkError } from '../src/errors.js'
import { createClient } from '../src/index.js'
import { request } from '../src/request.js'
import { withMockedFetch } from './helpers/mock-fetch.js'

test('client method helpers send the corresponding HTTP verb', async () => {
  const client = createClient()
  const methods: string[] = []
  await withMockedFetch(async (input) => {
    assert.ok(input instanceof Request)
    methods.push(input.method)
    return new Response(null, { status: 204 })
  }, async () => {
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const) {
      await client[method]('https://example.test/items', { responseType: 'text' })
    }
  })
  assert.deepEqual(methods, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
})

test('redirect policy follows client, extension and request precedence on every attempt', async () => {
  const target = 'https://example.test/items'
  const sent: string[] = []
  const observed: string[] = []
  const parent = createClient({
    redirect: 'error',
    hooks: { beforeRequest: [({ options }) => { observed.push(options.redirect!) }] },
  })
  const inherited = parent.extend({ timeout: 1_000 })
  const following = inherited.extend({ redirect: 'follow' })
  await withMockedFetch(async input => {
    assert.ok(input instanceof Request)
    sent.push(input.redirect)
    return new Response(null, { status: sent.length === 5 ? 503 : 204 })
  }, async () => {
    await request(target)
    await request(target, { redirect: 'error' })
    await inherited.get(target)
    await following.get(target)
    await following.get(target, { redirect: 'error', retry: { attempts: 2, backoffMs: 0 } })
    await parent.request(target, { redirect: 'follow' })
  })
  assert.deepEqual(sent, ['follow', 'error', 'error', 'follow', 'error', 'error', 'follow'])
  assert.deepEqual(observed, sent.slice(2))
})

test('invalid redirect settings fail before fetch, including client construction', async () => {
  let calls = 0
  await withMockedFetch(async () => {
    calls++
    return new Response(null, { status: 204 })
  }, async () => {
    for (const redirect of ['manual', 'ERROR', null, false]) {
      const invalid = { redirect } as never
      assert.throws(() => createClient(invalid), ConfigError)
      assert.throws(() => createClient().extend(invalid), ConfigError)
      await assert.rejects(request('https://example.test', invalid), ConfigError)
    }
  })
  assert.equal(calls, 0)
})

test('extended clients scope inherited credential headers to their parent origin', async () => {
  const seen: Headers[] = []
  const parent = createClient({
    baseURL: 'https://api.example.com/v1/',
    headers: { Authorization: 'parent', 'X-API-Key': 'parent-key', Accept: 'text/plain' },
  })
  const otherBase = new URL('https://api.example.com:8443/')
  await withMockedFetch(async (input) => {
    seen.push((input as Request).headers)
    return new Response(null, { status: 204 })
  }, async () => {
    await parent.extend({ baseURL: 'https://api.example.com:443/v2/' }).get('status')
    await parent.extend({ baseURL: otherBase }).get('status')
    await parent.extend({ baseURL: otherBase, headers: { Authorization: 'child' } }).get('status')
    await parent.get('status')
  })

  assert.deepEqual(seen.map((headers) => [
    headers.get('authorization'), headers.get('x-api-key'), headers.get('accept'),
  ]), [
    ['parent', 'parent-key', 'text/plain'],
    [null, null, 'text/plain'],
    ['child', null, 'text/plain'],
    ['parent', 'parent-key', 'text/plain'],
  ])
})

test('invalid targets cannot turn into requests through URL coercion or retry setup', async () => {
  let calls = 0
  const client = createClient({ baseURL: 'https://api.example.com/v1/' })
  const lookalike = { toString: () => 'https://example.test/unintended' }
  await withMockedFetch(async () => {
    calls++
    return new Response(null, { status: 204 })
  }, async () => {
    for (const input of [null, undefined, 42, {}, [], lookalike]) {
      const target = input as never
      await assert.rejects(client.delete(target), ConfigError)
      await assert.rejects(client.request(target, { retry: {} }), ConfigError)
      await assert.rejects(request(target), ConfigError)
    }
  })
  assert.equal(calls, 0)
  assert.throws(() => createClient({ baseURL: lookalike as never }), ConfigError)
  assert.throws(() => client.extend({ baseURL: lookalike as never }), ConfigError)
})

test('public request surfaces reject invalid option containers', async () => {
  const client = createClient()

  await assert.rejects(
    () => request('https://api.example.com/users', null as never),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`options` must be an object',
  )
  await assert.rejects(
    () => client.request('https://api.example.com/users', null as never),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`options` must be an object',
  )
  await assert.rejects(
    () => client.get('https://api.example.com/users', null as never),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`options` must be an object',
  )
})

test('createClient rejects invalid defaults during construction', () => {
  assert.throws(
    () => createClient({ timeout: -1 }),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`timeout` must be a non-negative finite number',
  )

  assert.throws(
    () => createClient({ responseType: 'xml' as never }),
    (error) =>
      error instanceof ConfigError &&
      error.message === 'Unsupported responseType: xml',
  )

  assert.throws(
    () => createClient({ baseURL: 'not a URL' }),
    (error) =>
      error instanceof ConfigError &&
      error.message === '`baseURL` must be a string or URL',
  )
})

test('request throws HttpError for non-2xx responses', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('missing', {
      status: 404,
      statusText: 'Not Found',
    })

  try {
    await assert.rejects(
      () => request('https://api.example.com/users'),
      (error) => error instanceof HttpError && error.status === 404,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('request returns text responses when responseType is text', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('plain text response')

  try {
    const result = await request('https://api.example.com/text', {
      responseType: 'text',
    })

    assert.equal(result, 'plain text response')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('request returns arrayBuffer responses when responseType is arrayBuffer', async () => {
  const originalFetch = globalThis.fetch
  const expected = new Uint8Array([1, 2, 3, 4])

  globalThis.fetch = async () =>
    new Response(expected, {
      headers: {
        'Content-Type': 'application/octet-stream',
      },
    })

  try {
    const result = await request('https://api.example.com/binary', {
      responseType: 'arrayBuffer',
    })

    assert.ok(result instanceof ArrayBuffer)
    assert.deepEqual(Array.from(new Uint8Array(result)), [1, 2, 3, 4])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('request returns blob responses when responseType is blob', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('blob-body', {
      headers: {
        'Content-Type': 'text/plain',
      },
    })

  try {
    const result = await request('https://api.example.com/blob', {
      responseType: 'blob',
    })

    assert.ok(result instanceof Blob)
    assert.equal(await result.text(), 'blob-body')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('request normalizes fetch rejections to NetworkError', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed')
  }

  try {
    await assert.rejects(
      () => request('https://api.example.com/fail'),
      (error) => error instanceof NetworkError,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('request defaults to json response parsing', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ defaulted: true }), {
      headers: {
        'Content-Type': 'application/json',
      },
    })

  try {
    const result = await request<{ defaulted: boolean }>(
      'https://api.example.com/default-json',
    )

    assert.deepEqual(result, { defaulted: true })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('request-level headers override client defaults on collisions', async () => {
  const originalFetch = globalThis.fetch
  const requests: Request[] = []

  globalThis.fetch = async (input) => {
    requests.push(input as Request)
    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const client = createClient({
      headers: {
        Accept: 'application/json',
        'X-Trace': 'client',
      },
    })

    await client.get('https://api.example.com/users', {
      headers: {
        Accept: 'text/plain',
      },
    })

    assert.equal(requests[0]?.headers.get('accept'), 'text/plain')
    assert.equal(requests[0]?.headers.get('x-trace'), 'client')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('extend inherits base URL and response mode and merges parent and child headers', async () => {
  const client = createClient({
    baseURL: 'https://api.example.com',
    responseType: 'text',
    headers: { Accept: 'text/plain', 'X-Parent': 'parent' },
  })
  const child = client.extend({
    headers: { Authorization: 'Bearer token', 'X-Child': 'child' },
  })
  await withMockedFetch(async (input) => {
    assert.ok(input instanceof Request)
    assert.equal(input.url, 'https://api.example.com/users')
    assert.equal(input.headers.get('accept'), 'text/plain')
    assert.equal(input.headers.get('x-parent'), 'parent')
    assert.equal(input.headers.get('authorization'), 'Bearer token')
    assert.equal(input.headers.get('x-child'), 'child')
    return new Response('child text response')
  }, async () => {
    assert.equal(await child.get('/users'), 'child text response')
  })
})

test('createClient snapshots defaults against later external mutation', async () => {
  const originalFetch = globalThis.fetch
  const requests: Request[] = []
  const defaultHeaders = new Headers({
    Accept: 'application/json',
  })
  const beforeRequestHooks = [
    (context: { headers: Headers }) => {
      context.headers.set('x-from-hook', 'original')
    },
  ]
  const defaults = {
    baseURL: 'https://api.example.com',
    headers: defaultHeaders,
    hooks: {
      beforeRequest: beforeRequestHooks,
    },
  }

  globalThis.fetch = async (input) => {
    requests.push(input as Request)
    return new Response(JSON.stringify({ ok: true }))
  }

  try {
    const client = createClient(defaults)

    defaults.baseURL = 'https://mutated.example.com'
    defaultHeaders.set('Accept', 'text/plain')
    beforeRequestHooks[0] = (context: { headers: Headers }) => {
      context.headers.set('x-from-hook', 'mutated')
    }

    await client.get('/users')

    assert.equal(requests[0]?.url, 'https://api.example.com/users')
    assert.equal(requests[0]?.headers.get('accept'), 'application/json')
    assert.equal(requests[0]?.headers.get('x-from-hook'), 'original')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('clients scope sensitive headers to the base origin after URL resolution and hooks', async () => {
  const originalFetch = globalThis.fetch
  const requests: Request[] = []
  let retryAttempts = 0
  globalThis.fetch = async (input) => {
    const outgoing = input as Request
    requests.push(outgoing)
    const retry = new URL(outgoing.url).pathname === '/retry' && ++retryAttempts === 1
    return new Response(null, { status: retry ? 503 : 204 })
  }

  const sensitiveHeaders = {
    Authorization: 'Bearer fixture',
    Cookie: 'session=fixture',
    'Set-Cookie': 'session=fixture',
    'Proxy-Authorization': 'Basic fixture',
    'X-API-Key': 'fixture',
    'Api-Key': 'fixture',
  }
  const client = createClient({
    baseURL: 'https://api.example.com',
    headers: { ...sensitiveHeaders, Accept: 'application/json' },
  })

  try {
    await client.get('/items')
    await client.get('https://api.example.com:443/items')
    await client.get('//other.example.com/items')
    await client.get('https://api.example.com:8443/items')
    await client.get('https://other.example.com/items', {
      headers: { Authorization: 'Bearer explicit' },
    })
    await client.extend({
      hooks: { beforeRequest: [({ headers }) => { headers.set('X-API-Key', 'hook') }] },
    }).get('/items', {
      hooks: { beforeRequest: [(context) => {
        context.url = new URL('https://other.example.com/items')
      }] },
    })
    await client.get('https://other.example.com/items', {
      hooks: { beforeRequest: [(context) => {
        context.url = new URL('https://api.example.com/items')
      }] },
    })
    await request('https://other.example.com/items', { headers: sensitiveHeaders })
    await client.get('https://other.example.com/retry', {
      retry: { attempts: 2, backoffMs: 0 },
    })

    const expected = [
      { origin: 'https://api.example.com', credentials: true, accept: 'application/json' },
      { origin: 'https://api.example.com', credentials: true, accept: 'application/json' },
      { origin: 'https://other.example.com', credentials: false, accept: 'application/json' },
      { origin: 'https://api.example.com:8443', credentials: false, accept: 'application/json' },
      { origin: 'https://other.example.com', credentials: false, accept: 'application/json' },
      { origin: 'https://other.example.com', credentials: false, accept: 'application/json' },
      { origin: 'https://api.example.com', credentials: true, accept: 'application/json' },
      { origin: 'https://other.example.com', credentials: true, accept: null },
      { origin: 'https://other.example.com', credentials: false, accept: 'application/json' },
      { origin: 'https://other.example.com', credentials: false, accept: 'application/json' },
    ]
    assert.deepEqual(requests.map((outgoing) => {
      const credentials = outgoing.headers.has('authorization')
      for (const name of Object.keys(sensitiveHeaders)) {
        assert.equal(outgoing.headers.has(name), credentials, name)
      }
      return {
        origin: new URL(outgoing.url).origin,
        credentials,
        accept: outgoing.headers.get('accept'),
      }
    }), expected)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('method helpers preserve prototype-backed and non-enumerable options', async () => {
  class TextOptions {
    get responseType(): 'text' { return 'text' }
    get method(): 'HEAD' { throw new Error('helper method is authoritative') }
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const outgoing = input as Request
    assert.equal(outgoing.method, 'GET')
    assert.equal(outgoing.headers.get('x-fixture'), 'enabled')
    return new Response('"fixture"')
  }
  try {
    const options = new TextOptions()
    Object.defineProperty(options, 'headers', { value: { 'x-fixture': 'enabled' } })
    assert.equal(await createClient().get('https://api.example.com/items', options), '"fixture"')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('all POST entry points serialize inherited JSON once and reject conflicting bodies', async () => {
  let reads = 0
  class Options {
    readonly method = 'POST'
    get json() { return { id: ++reads } }
  }
  const url = 'https://example.test/jobs'
  const client = createClient()
  const bodies: string[] = []
  await withMockedFetch(async (input) => {
    const outgoing = input as Request
    assert.equal(outgoing.headers.get('content-type'), 'application/json')
    bodies.push(await outgoing.text())
    return new Response(null, { status: 204 })
  }, async () => {
    await request(url, new Options())
    await client.request(url, new Options())
    await client.post(url, new Options())
    await assert.rejects(client.post(url, Object.assign(new Options(), { body: 'raw' }) as never), ConfigError)
    await assert.rejects(client.get(url, new Options() as never), ConfigError)
    await assert.rejects(client.post(url, { json: undefined }), ConfigError)
  })
  assert.deepEqual(bodies, ['{"id":1}', '{"id":2}', '{"id":3}'])
  assert.equal(reads, 3)
})

test('normalization validates and executes the same accessor values', async () => {
  const reads: Record<string, number> = {}
  function once<T>(name: string, value: T): T {
    reads[name] = (reads[name] ?? 0) + 1
    assert.equal(reads[name], 1, name)
    return value
  }
  const methods: 'POST'[] = ['POST']
  Object.defineProperty(methods, 0, { get: () => once('method entry', 'POST') })
  const hooks = [() => {}]
  Object.defineProperty(hooks, 0, { get: () => once('hook entry', () => {}) })
  let attempts = 0
  await withMockedFetch(async (input) => {
    const outgoing = input as Request
    assert.equal(outgoing.url, 'https://example.test/?token=first')
    assert.equal(await outgoing.text(), 'body')
    return new Response('ok', { status: ++attempts === 1 ? 503 : 200 })
  }, async () => {
    const result = await createClient().post('https://example.test/', {
      get redirect() { return once('redirect', 'error' as const) },
      get body() { return once('body', 'body') },
      get query() { return once('query', { token: 'first' }) },
      get responseType() { return once('mode', 'text' as const) },
      get timeout() { return once('timeout', 5000) },
      get parseJson() { return once('parser', JSON.parse) },
      get hooks() { return once('hooks', { beforeRequest: hooks }) },
      retry: {
        get attempts() { return once('attempts', 2) },
        get retryOnMethods() { return once('methods', methods) },
        get retryOnStatuses() { return once('statuses', [503]) },
        backoffMs: 0,
      },
    })
    assert.equal(result, 'ok')
  })
  assert.equal(attempts, 2)
})

test('client creation and extension read default accessors once', async () => {
  for (const extend of [false, true]) {
    const reads = new Set<string>()
    function once<T>(key: string, value: T): T {
      assert.equal(reads.has(key), false, key)
      reads.add(key)
      return value
    }
    const defaults = {
      get baseURL() { return once('url', 'https://example.test') },
      get redirect() { return once('redirect', 'error' as const) },
      get headers() { return once('headers', { accept: 'text/plain' }) },
      get timeout() { return once('timeout', 5000) },
      get responseType() { return once('mode', 'text' as const) },
      get parseJson() { return once('parser', JSON.parse) },
      get retry() { return once('retry', { attempts: 1 }) },
      get hooks() { return once('hooks', {
        get beforeRequest() { return once('beforeRequest', [() => {}]) },
      }) },
    }
    const client = extend ? createClient().extend(defaults) : createClient(defaults)
    await withMockedFetch(async () => new Response('ok'), async () => {
      assert.equal(await client.get('/'), 'ok')
    })
  }
})
