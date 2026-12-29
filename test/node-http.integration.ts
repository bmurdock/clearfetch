import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import {
  AbortRequestError,
  NetworkError,
  TimeoutError,
  createClient,
} from '../src/index.js'

test('native fetch cancellation preserves primitive reasons before response headers', {
  timeout: 10_000,
}, async (t) => {
  let onRequest: () => void = () => undefined
  const server = createServer(() => onRequest())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error))
    server.closeAllConnections()
  }))
  const address = server.address() as AddressInfo
  const client = createClient({ baseURL: `http://127.0.0.1:${address.port}` })

  for (const reason of ['stop', 42, false, null]) {
    await t.test(`abort reason: ${String(reason)}`, async () => {
      const received = new Promise<void>((resolve) => { onRequest = resolve })
      const controller = new AbortController()
      const observed: unknown[] = []
      const pending = client.get('/', {
        signal: controller.signal,
        hooks: { onError: [({ error }) => { observed.push(error) }] },
      })
      await received
      controller.abort(reason)
      await assert.rejects(pending, (error) => {
        assert.ok(error instanceof AbortRequestError)
        assert.equal(error.cause, reason)
        assert.deepEqual(observed, [error])
        return true
      })
    })
  }
})

test('pending requests preserve timeout and external cancellation through GC', {
  timeout: 10_000,
}, async () => {
  await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)),
    '--expose-gc',
    fileURLToPath(new URL('./helpers/pending-request-gc.ts', import.meta.url)),
  ], { timeout: 5_000 })
})

test('raw response cancellation survives GC without retaining abandoned bodies', async () => {
  await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)),
    '--expose-gc',
    fileURLToPath(new URL('./helpers/raw-response-gc.ts', import.meta.url)),
  ], { timeout: 10_000 })
})

for (const timeout of [undefined, 1_000]) {
  test(`raw response body remains abortable after return (timeout: ${timeout})`, {
    timeout: 5_000,
  }, async (t) => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.write('first chunk')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error))
      server.closeAllConnections()
    }))
    const address = server.address() as AddressInfo
    const controller = new AbortController()
    const client = createClient({ baseURL: `http://127.0.0.1:${address.port}` })
    const response = await client.get('/', {
      responseType: 'raw',
      signal: controller.signal,
      ...(timeout === undefined ? {} : { timeout }),
    })
    const reader = response.body!.getReader()
    assert.equal((await reader.read()).done, false)
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      const nextChunk = reader.read()
      controller.abort()
      await assert.rejects(
        Promise.race([
          nextChunk,
          new Promise<never>((_resolve, reject) => {
            deadline = setTimeout(() => reject(new Error('raw body ignored caller abort')), 250)
          }),
        ]),
        (error) => error instanceof Error && error.name === 'AbortError',
      )
    } finally {
      clearTimeout(deadline)
      await reader.cancel().catch(() => undefined)
    }
  })
}

test('blocking redirects protects same- and cross-origin destinations even on retries', {
  timeout: 10_000,
}, async t => {
  const destinations: string[] = []
  const starts: string[] = []
  const target = createServer((_request, response) => {
    destinations.push('other')
    response.writeHead(204).end()
  })
  const source = createServer((request, response) => {
    if (request.url === '/final') {
      destinations.push('same')
      response.writeHead(204).end()
      return
    }
    starts.push(request.url!)
    const location = request.url === '/same'
      ? '/final'
      : `http://127.0.0.1:${(target.address() as AddressInfo).port}/final`
    response.writeHead(302, { Location: location }).end()
  })
  for (const server of [target, source]) {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    }))
  }
  const client = createClient({ baseURL: `http://127.0.0.1:${(source.address() as AddressInfo).port}` })
  await client.get('/same')
  await client.get('/other')
  assert.deepEqual(destinations, ['same', 'other'])
  destinations.length = 0
  starts.length = 0

  const errors: unknown[] = []
  const protectedClient = client.extend({
    headers: { 'X-API-Key': 'local-test' },
    redirect: 'error',
    hooks: { onError: [({ error }) => { errors.push(error) }] },
  })
  await assert.rejects(protectedClient.get('/same'), NetworkError)
  await assert.rejects(protectedClient.get('/other', {
    retry: { attempts: 2, backoffMs: 0 },
  }), NetworkError)
  assert.deepEqual(starts, ['/same', '/other', '/other'])
  assert.deepEqual(destinations, [])
  assert.equal(errors.length, 2)
})

test('public client works through native Node fetch and local HTTP', {
  timeout: 10_000,
}, async (t) => {
  const retryBodies: string[] = []
  let retryAttempts = 0
  let signalAbortRequest: (() => void) | undefined
  const abortRequestReceived = new Promise<void>((resolve) => {
    signalAbortRequest = resolve
  })
  const server = createServer(async (request, response) => {
    try {
      await handleRequest(request, response, retryBodies, () => {
        retryAttempts += 1
        return retryAttempts
      }, () => signalAbortRequest?.())
    } catch (error) {
      response.destroy(error instanceof Error ? error : new Error(String(error)))
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error))
    server.closeAllConnections()
  }))

  const address = server.address() as AddressInfo
  const client = createClient({
    baseURL: `http://127.0.0.1:${address.port}`,
  })

  const echo = await client.post<{
    body: string
    contentType: string
    method: string
    search: string
  }>('/echo', {
    json: { name: 'Ada' },
    query: { active: true, tag: ['admin', 'editor'] },
  })

  assert.deepEqual(echo, {
    body: '{"name":"Ada"}',
    contentType: 'application/json',
    method: 'POST',
    search: '?active=true&tag=admin&tag=editor',
  })

  const retried = await client.post<{ attempts: number }>('/retry', {
    json: { stable: true },
    retry: {
      attempts: 2,
      backoffMs: 0,
      maxBackoffMs: 0,
      retryOnMethods: ['POST'],
      retryOnStatuses: [503],
    },
  })

  assert.deepEqual(retried, { attempts: 2 })
  assert.deepEqual(retryBodies, ['{"stable":true}', '{"stable":true}'])

  const bytes = new Uint8Array([0, 65, 66, 0])
  const upload = client.post<{ body: string }>('/echo', { body: bytes.subarray(1, 3) })
  bytes.fill(88)
  assert.equal((await upload)?.body, 'AB')

  retryAttempts = 0
  retryBodies.length = 0
  const params = new URLSearchParams({ name: 'A B' })
  params.toString = () => 'name=A%20B'
  const native = new Request(`http://127.0.0.1:${address.port}`, { method: 'POST', body: params })
  const encoded = await native.text()
  await client.post('/retry', {
    body: params,
    retry: { attempts: 2, retryOnMethods: ['POST'], backoffMs: 0 },
  })
  assert.deepEqual(retryBodies, [encoded, encoded])

  await assert.rejects(
    () => client.get('/timeout', { timeout: 20 }),
    (error) => error instanceof TimeoutError && error.timeout === 20,
  )

  const controller = new AbortController()
  const reason = new Error('caller stopped request')
  const abortedRequest = client.get('/abort', { signal: controller.signal })
  await abortRequestReceived
  controller.abort(reason)
  await assert.rejects(
    () => abortedRequest,
    (error) => error instanceof AbortRequestError && error.cause === reason,
  )
})

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  retryBodies: string[],
  nextRetryAttempt: () => number,
  onAbortRequest: () => void,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const body = await readRequestBody(request)

  if (url.pathname === '/echo') {
    sendJson(response, {
      body,
      contentType: request.headers['content-type'] ?? '',
      method: request.method ?? '',
      search: url.search,
    })
    return
  }

  if (url.pathname === '/retry') {
    const attempt = nextRetryAttempt()
    retryBodies.push(body)
    if (attempt === 1) {
      response.writeHead(503, { 'Content-Type': 'text/plain' })
      response.end('retry')
      return
    }

    sendJson(response, { attempts: attempt })
    return
  }

  if (url.pathname === '/timeout' || url.pathname === '/abort') {
    if (url.pathname === '/abort') {
      onAbortRequest()
    }
    request.once('close', () => response.destroy())
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.write('{"pending":')
    return
  }

  response.writeHead(404)
  response.end()
}

async function readRequestBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

function sendJson(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

test('partial response hooks release their reader before raw handoff and recover after timeout', {
  timeout: 10_000,
}, async (t) => {
  let finish: () => void = () => {}
  const server = createServer((_request, response) => {
    response.write('prefix')
    finish = () => { response.end('-suffix') }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const address = server.address() as AddressInfo
  const client = createClient({ baseURL: `http://127.0.0.1:${address.port}` })
  const prefixes: string[] = []
  const observed: unknown[] = []
  const sample = async ({ response }: { response: Response }) => {
    const reader = response.body!.getReader()
    try {
      const { value } = await reader.read()
      prefixes.push(new TextDecoder().decode(value))
    } finally {
      reader.releaseLock()
    }
  }

  // Native tee cancellation may wait for the untouched original branch.
  // A configured attempt timeout must still interrupt a waiting hook.
  let cancelling = false
  await assert.rejects(client.get('/', {
    timeout: 500,
    hooks: {
      afterResponse: [async ({ response }) => {
        const reader = response.body!.getReader()
        await reader.read()
        cancelling = true
        await reader.cancel()
      }],
      onError: [({ error }) => { observed.push(error) }],
    },
  }), (error) => {
    assert.ok(error instanceof TimeoutError)
    assert.equal(cancelling, true)
    assert.deepEqual(observed, [error])
    return true
  })

  const response = await client.get('/', {
    responseType: 'raw',
    hooks: { afterResponse: [sample, sample] },
  })
  assert.deepEqual(prefixes, ['prefix', 'prefix'])
  finish()
  assert.equal(await response.text(), 'prefix-suffix')
})
