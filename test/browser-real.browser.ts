import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

import type { BeforeRequestContext } from '../src/types.js'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.join(rootDir, 'dist')
const browserTestTimeout = 30_000

async function launchTestBrowser<T extends { close(): Promise<void> }>(
  registerCleanup: (close: () => Promise<void>) => void,
  launch: (options: { headless: boolean; timeout: number }) => Promise<T>,
) {
  const starting = launch({ headless: true, timeout: browserTestTimeout / 2 })
  let closing = false
  // Register before yielding. The test can time out while launch is still pending.
  registerCleanup(async () => {
    closing = true
    const browser = await starting.catch(() => undefined)
    await browser?.close()
  })
  const browser = await starting
  if (closing) throw new Error('Browser test ended during launch')
  return browser
}

test('cleanup waits for a late browser launch and closes it before use', { timeout: 2_000 }, async () => {
  let cleanup!: () => Promise<void>
  let finishLaunch!: (browser: { close(): Promise<void> }) => void
  const pending = new Promise<{ close(): Promise<void> }>(resolve => { finishLaunch = resolve })
  const launching = launchTestBrowser(close => { cleanup = close }, options => {
    assert.ok(options.timeout > 0 && options.timeout < browserTestTimeout)
    return pending
  })
  const rejected = assert.rejects(launching, /ended during launch/)
  const closing = cleanup()
  let closes = 0
  finishLaunch({
    async close() {
      await new Promise<void>(resolve => setImmediate(resolve))
      closes += 1
    },
  })
  await closing
  assert.equal(closes, 1)
  await rejected
})

test('native browser requests and cross-realm values', {
  timeout: browserTestTimeout,
}, async (t) => {
  const browser = await launchTestBrowser(close => t.after(close), options => chromium.launch(options))
  const attempts = new Map<string, number>()
  const requestBodies = new Map<string, Buffer[]>()
  const requestContentTypes = new Map<string, string[]>()
  const server = createServer(async (request, response) => {
    try {
      await handleRequest(
        request,
        response,
        attempts,
        requestBodies,
        requestContentTypes,
      )
    } catch (error) {
      console.error(error)
      response.writeHead(500, { 'Content-Type': 'text/plain' })
      response.end('Internal test server error')
    }
  })

  const listening = new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  t.after(async () => {
    await listening.catch(() => undefined)
    if (!server.listening) return
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error))
      server.closeAllConnections()
    })
  })
  await listening

  const address = server.address()
  assert(address !== null && typeof address === 'object')
  const origin = `http://127.0.0.1:${address.port}`

  const page = await browser.newPage()
  await page.goto(origin)

  await t.test('a custom FormData iterator preserves native browser field selection', async () => {
    const expected = await page.evaluate(async origin => {
      const { createClient } = await import(`${origin}/dist/index.js`)
      const body = new FormData()
      body.append('item', 'original')
      body[Symbol.iterator] = () => new FormData().entries()
      const native = new Request(origin, { method: 'POST', body })
      await createClient({ baseURL: origin }).post('/selected-form', {
        body,
        hooks: { beforeRequest: [({ headers }: BeforeRequestContext) => headers.set('x-test', 'set')] },
      })
      return [...await native.formData()]
    }, origin)
    const bytes = requestBodies.get('/selected-form')?.[0]
    const type = requestContentTypes.get('/selected-form')?.[0]
    assert.ok(bytes && type)
    const received = new Response(new Uint8Array(bytes), { headers: { 'content-type': type } })
    assert.deepEqual([...await received.formData()], expected)
  })

  await t.test('binary snapshots use the native view bounds even when getters are shadowed', async () => {
    const uploads = await page.evaluate(async origin => {
      const { createClient } = await import(`${origin}/dist/index.js`)
      const client = createClient({ baseURL: origin })
      const results = []
      for (const kind of ['typed array', 'data view']) {
        const bytes = new TextEncoder().encode('otherpublic')
        const body = kind === 'typed array' ? bytes.subarray(5) : new DataView(bytes.buffer, 5, 6)
        Object.defineProperties(body, {
          byteOffset: { value: 0 },
          byteLength: { value: bytes.length },
          buffer: { value: new ArrayBuffer(bytes.length) },
        })
        const native = new Request(origin, { method: 'POST', body })
        const inspected: string[] = []
        const pending = client.post('/single', {
          body,
          hooks: { beforeRequest: [({ body }: BeforeRequestContext) => {
            if (!(body instanceof Uint8Array)) throw new Error('Expected a binary inspection copy')
            inspected.push(new TextDecoder().decode(body))
            body.fill(0)
          }] },
        })
        bytes.fill(0)
        results.push({ native: await native.text(), sent: (await pending).body, inspected })
      }
      return results
    }, origin)
    for (const upload of uploads) {
      assert.equal(upload.native, 'public')
      assert.equal(upload.sent, upload.native)
      assert.deepEqual(upload.inspected, [upload.native])
    }
  })

  await t.test('a proxied form retains native content type, bytes and isolated hook views on retry', async () => {
    const result = await page.evaluate(async origin => {
      const { createClient } = await import(`${origin}/dist/index.js`)
      const target = new URLSearchParams('name=A+B')
      const body = new Proxy(target, {
        get(params, key) {
          if (key === 'toString') return () => params.toString().replaceAll('+', '%20')
          const value = Reflect.get(params, key, params)
          return typeof value === 'function' ? value.bind(params) : value
        },
      })
      const native = new Request(origin, { method: 'POST', body })
      const inspected: { type: string | null; text: string }[] = []
      const pending = createClient({ baseURL: origin }).post('/proxied-form', {
        body,
        retry: { attempts: 2, backoffMs: 0, retryOnMethods: ['POST'] },
        hooks: { beforeRequest: [async ({ body }: BeforeRequestContext) => {
          const copy = new Response(body)
          inspected.push({ type: copy.headers.get('content-type'), text: await copy.text() })
          if (body instanceof URLSearchParams) body.set('name', 'hook')
        }] },
      })
      target.set('name', 'later')
      await pending
      return { inspected, caller: target.get('name'), text: await native.text(), type: native.headers.get('content-type') }
    }, origin)
    assert.deepEqual(requestContentTypes.get('/proxied-form'), [result.type, result.type])
    assert.deepEqual(requestBodies.get('/proxied-form')?.map(body => body.toString()), [result.text, result.text])
    assert.deepEqual(result.inspected, Array(2).fill({ type: result.type, text: result.text }))
    assert.equal(result.caller, 'later')
  })

  let result: {
    arrayBufferResult: { attempts: number; bodies: number[][] }
    crossRealmBaseURLResult: { pathname: string }
    crossRealmSignalResult: { search: string }
    crossRealmURLResult: { search: string }
    formDataResult: { attempts: number; bodies: string[]; contentTypes: string[] }
    queryResult: { search: string }
    streamResult: { body: string }
  }
  try {
    result = await page.evaluate(async ({ origin }) => {
      const { AbortRequestError, NetworkError, createClient } = await import(`${origin}/dist/index.js`)
      const {
        buildRequestFromContext,
        createBeforeRequestContext,
      } = await import(`${origin}/dist/internal/normalize-request.js`)
      const iframe = document.createElement('iframe')
      iframe.srcdoc = '<!doctype html><title>foreign realm</title>'
      const iframeLoaded = new Promise<void>((resolve) => {
        iframe.addEventListener('load', () => resolve(), { once: true })
      })
      document.body.append(iframe)
      await iframeLoaded

      const foreignWindow = iframe.contentWindow
      if (foreignWindow === null) {
        throw new Error('iframe realm is unavailable')
      }
      const foreign = foreignWindow as Window & typeof globalThis

      const client = createClient({ baseURL: origin })
      for (const target of [new foreign.URLSearchParams(), new foreign.FormData()]) {
        target.append('name', 'original')
        const body = new Proxy(target, {
          get(form, key) {
            const value = Reflect.get(form, key, form)
            return key !== 'constructor' && typeof value === 'function' ? value.bind(form) : value
          },
        })
        const native = new Request(origin, { method: 'POST', body })
        const pending = client.post('/single', {
          body,
          hooks: { beforeRequest: [async (context: BeforeRequestContext) => {
            await Promise.resolve()
            if (context.body instanceof foreign.FormData || context.body instanceof foreign.URLSearchParams) {
              context.body.set('name', 'hook')
            }
          }] },
        })
        target.set('name', 'later')
        if ((await pending).body !== await native.text()) throw new Error('Iframe proxy upload changed')
        if (target.get('name') !== 'later') throw new Error('Hook modified the caller’s iframe form')
      }
      const file = new foreign.Blob(['file contents'], { type: 'text/plain' })
      Object.defineProperty(file, Symbol.toStringTag, { value: 'FormData' })
      const fileUpload = await client.post('/single', {
        body: file,
        hooks: { beforeRequest: [() => {}] },
      })
      if (fileUpload.body !== 'file contents') throw new Error('A display tag changed the uploaded Blob')
      await client.get('/redirect')
      try {
        await client.get('/redirect', { redirect: 'error' })
        throw new Error('Redirect unexpectedly followed')
      } catch (error) {
        if (!(error instanceof NetworkError)) throw error
      }
      const retry = {
        attempts: 2,
        backoffMs: 0,
        maxBackoffMs: 0,
        retryOnMethods: ['POST'] as const,
        retryOnStatuses: [503],
      }

      const query = new foreign.URLSearchParams('tag=admin&page=1&tag=editor')
      const queryResult = await client.get(new foreign.URL('/query', origin), { query })

      const params = new URLSearchParams({ name: 'A B' })
      params.toString = () => 'name=A%20B'
      const nativeBody = await new Request(origin, { method: 'POST', body: params }).text()
      let inspected: string | undefined
      const submitted = await client.post('/params', {
        body: params,
        hooks: { beforeRequest: [({ body }: BeforeRequestContext) => {
          inspected = body?.toString()
        }] },
      })
      if (inspected !== nativeBody || submitted.body !== nativeBody) {
        throw new Error('Form inspection and upload must match native Request serialization')
      }

      const reuse = new Uint8Array([65, 66])
      const upload = client.post('/single', { body: reuse })
      reuse.fill(88)
      if ((await upload).body !== 'AB') throw new Error('Single POST reused caller bytes')

      const retriedForm = await client.post('/encoded', { body: params, retry })
      if (retriedForm.bodies.length !== 2 || retriedForm.bodies.some((value: string) => value !== nativeBody)) {
        throw new Error('Retries must preserve native form encoding')
      }

      const crossRealmURLClient = createClient({
        hooks: {
          beforeRequest: [
            (context: BeforeRequestContext) => {
              context.url = new foreign.URL(`${origin}/query?source=foreign`)
            },
          ],
        },
      })
      const crossRealmURLResult = await crossRealmURLClient.get(
        `${origin}/query?source=original`,
      )

      const foreignBaseURL = new foreign.URL(`${origin}/base-original/`)
      const crossRealmBaseURLClient = createClient({
        baseURL: foreignBaseURL,
      })
      foreignBaseURL.pathname = '/base-mutated/'
      const crossRealmBaseURLResult = await crossRealmBaseURLClient.get('query')

      const foreignAbortController = new foreign.AbortController()
      const crossRealmSignalResult = await client.get('/query', {
        query: { source: 'foreign-signal' },
        signal: foreignAbortController.signal,
      })

      // Start native fetch before cancelling so a pre-abort check cannot satisfy the test.
      const nativeFetch = window.fetch
      const reason = new foreign.Error('cancel iframe request')
      window.fetch = (input, init) => {
        const pending = nativeFetch(input, init)
        foreignAbortController.abort(reason)
        return pending
      }
      try {
        const failure = await client.get('/query', {
          signal: foreignAbortController.signal,
        }).then(() => undefined, (error: unknown) => error)
        if (!(failure instanceof AbortRequestError) || failure.cause !== reason) {
          throw new Error('Foreign signal did not cancel the active request with its original reason')
        }
      } finally {
        window.fetch = nativeFetch
      }

      const bytes = new foreign.ArrayBuffer(4)
      new foreign.Uint8Array(bytes).set([1, 2, 3, 4])
      const arrayBufferResult = await client.post('/array-buffer', {
        body: bytes,
        retry,
        hooks: { beforeRequest: [({ body }: BeforeRequestContext) => {
          new Uint8Array(body as ArrayBuffer).fill(9)
        }] },
      })

      const form = new foreign.FormData()
      form.append('field', 'value')
      form.append(
        'file',
        new foreign.File(['file-contents'], 'avatar.txt', { type: 'text/plain', lastModified: 0 }),
      )
      const formDataResult = await client.post('/form-data', {
        body: form,
        retry,
        hooks: { beforeRequest: [({ body }: BeforeRequestContext) => {
          const file = (body as FormData).get('file')
          if (file === null || typeof file === 'string' || file.lastModified !== 0) {
            throw new Error('FormData inspection lost the foreign file timestamp')
          }
          (body as FormData).delete('file')
        }] },
      })

      const stream = new foreign.ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new foreign.TextEncoder().encode('stream-body'))
          controller.close()
        },
      })
      const streamContext = createBeforeRequestContext(`${origin}/stream`, {}, {
        method: 'POST',
        body: stream,
      })
      const streamRequest = buildRequestFromContext(streamContext)
      const streamResult = {
        body: await new Response(streamRequest.body).text(),
      }

      iframe.remove()
      return {
        arrayBufferResult,
        crossRealmBaseURLResult,
        crossRealmSignalResult,
        crossRealmURLResult,
        formDataResult,
        queryResult,
        streamResult,
      }
    }, { origin }) as typeof result
  } catch (cause) {
    throw new Error(
      `browser request failed after attempts ${JSON.stringify(Object.fromEntries(attempts))} and bodies ${JSON.stringify([...requestBodies.keys()])}`,
      { cause },
    )
  }

  assert.equal(requestBodies.get('/redirect-target')?.length, 1)
  assert.deepEqual(result.queryResult, {
    search: '?tag=admin&page=1&tag=editor',
  })
  assert.deepEqual(result.crossRealmURLResult, {
    search: '?source=foreign',
  })
  assert.deepEqual(result.crossRealmBaseURLResult, {
    pathname: '/base-original/query',
  })
  assert.deepEqual(result.crossRealmSignalResult, {
    search: '?source=foreign-signal',
  })
  assert.deepEqual(result.arrayBufferResult, {
    attempts: 2,
    bodies: [[1, 2, 3, 4], [1, 2, 3, 4]],
  })
  assert.equal(result.formDataResult.attempts, 2)
  assert.equal(result.formDataResult.bodies.length, 2)
  assert.equal(result.formDataResult.contentTypes.length, 2)
  for (const [index, body] of result.formDataResult.bodies.entries()) {
    assert.match(result.formDataResult.contentTypes[index] ?? '', /^multipart\/form-data; boundary=/)
    assert.match(body, /name="field"\r\n\r\nvalue/)
    assert.match(body, /name="file"; filename="avatar.txt"/)
    assert.match(body, /Content-Type: text\/plain/)
    assert.match(body, /file-contents/)
  }
  assert.deepEqual(result.streamResult, { body: 'stream-body' })
})

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  attempts: Map<string, number>,
  requestBodies: Map<string, Buffer[]>,
  requestContentTypes: Map<string, string[]>,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')

  if (url.pathname.startsWith('/dist/')) {
    const filePath = path.resolve(rootDir, `.${url.pathname}`)
    if (!filePath.startsWith(`${distDir}${path.sep}`)) {
      response.writeHead(403)
      response.end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/javascript' })
    response.end(await readFile(filePath))
    return
  }

  if (url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end('<!doctype html><title>clearfetch browser test</title>')
    return
  }

  if (url.pathname === '/redirect') {
    response.writeHead(302, { Location: '/redirect-target' })
    response.end()
    return
  }

  if (url.pathname === '/query') {
    sendJson(response, { search: url.search })
    return
  }

  if (
    url.pathname === '/base-original/query' ||
    url.pathname === '/base-mutated/query'
  ) {
    sendJson(response, { pathname: url.pathname })
    return
  }

  const body = await readRequestBody(request)
  const bodies = requestBodies.get(url.pathname) ?? []
  bodies.push(body)
  requestBodies.set(url.pathname, bodies)
  const contentTypes = requestContentTypes.get(url.pathname) ?? []
  contentTypes.push(request.headers['content-type'] ?? '')
  requestContentTypes.set(url.pathname, contentTypes)

  if (['/stream', '/params', '/single', '/selected-form', '/redirect-target'].includes(url.pathname)) {
    sendJson(response, { body: body.toString('utf8') })
    return
  }

  const attempt = (attempts.get(url.pathname) ?? 0) + 1
  attempts.set(url.pathname, attempt)
  if (attempt === 1) {
    response.writeHead(503, { 'Content-Type': 'text/plain' })
    response.end('retry')
    return
  }

  if (url.pathname === '/array-buffer') {
    sendJson(response, {
      attempts: attempt,
      bodies: bodies.map((value) => [...value]),
    })
    return
  }

  if (url.pathname === '/form-data' || url.pathname === '/encoded' || url.pathname === '/proxied-form') {
    sendJson(response, {
      attempts: attempt,
      bodies: bodies.map((value) => value.toString('utf8')),
      contentTypes,
    })
    return
  }

  response.writeHead(404)
  response.end()
}

function sendJson(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
