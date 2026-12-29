# clearfetch

A dependency-free, fetch-native HTTP client for modern JavaScript and TypeScript runtimes.

```bash
npm install @gavoryn/clearfetch
```

For changes since 5.0.0 and upgrade steps from earlier versions, see the
[5.1.0 migration guide](https://github.com/bmurdock/clearfetch/blob/v5.1.0/MIGRATION.md).

## Why clearfetch?

Use clearfetch to share request defaults, handle HTTP errors, and parse
responses consistently across an application.

For example, reading JSON from an endpoint that can return an empty body
requires checking the status and handling the empty case with native `fetch`.

```ts
const response = await fetch('https://api.example.com/profile')
if (!response.ok) {
  await response.body?.cancel()
  throw new Error(`HTTP ${response.status}`)
}
const text = await response.text()
const profile = text === '' ? undefined : JSON.parse(text)
```

With clearfetch, `request` handles those checks. A non-2xx response throws
`HttpError`, invalid JSON throws `ParseError`, and an empty success returns
`undefined`.

```ts
import { request } from '@gavoryn/clearfetch'

const profile = await request('https://api.example.com/profile')
```

Choose it when you want:

- reusable client defaults for `baseURL`, headers, timeout, retries, and hooks
- JSON request/response convenience without runtime dependencies
- predictable typed errors instead of repeating the same `fetch` boilerplate
- a small surface area that is easy to audit

## Not a fit if...

clearfetch is intentionally narrow. It is probably not the right client if you need:

- upload or download progress APIs
- interceptor-style response rewriting or a middleware ecosystem
- legacy CommonJS or old-runtime support
- automatic caching, cookie jars, XSRF helpers, or transport adapters
- a broader, older, more feature-rich abstraction like axios

Hooks are intentionally not axios-style interceptors.

## Usage

### Reusable client

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
  headers: {
    Accept: 'application/json',
  },
  timeout: 5_000,
})

const user = await api.get<{ id: string; name: string }>('/users/123')
```

### Query parameters

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
})

const users = await api.get('/users', {
  query: {
    active: true,
    tag: ['admin', 'editor'],
  },
})

const ordered = await api.get('/users', {
  query: new URLSearchParams('tag=admin&page=1&tag=editor'),
})
```

Query entries are appended to any search parameters already on the URL.
In a query object, arrays repeat the key, `undefined` omits the key, and
`null` produces the string `"null"`. Use `URLSearchParams` to preserve an
explicit order across duplicate keys.

### JSON request bodies

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
})

const created = await api.post<{ id: string }>('/users', {
  json: {
    name: 'Ada Lovelace',
    role: 'admin',
  },
})
```

The `json` option can be an own property or an inherited getter. When
provided, clearfetch applies these rules.

- Clearfetch serializes the value with `JSON.stringify()`.
- It sets `Content-Type: application/json` when absent.
- It rejects the request with `ConfigError` if `body` is also provided.
- A return value of `undefined` or a `TypeError` from `JSON.stringify()` produces a `ConfigError`. Other caller exceptions from serialization propagate as thrown.

Use `body` directly only when you want to send a raw payload such as `FormData`, `URLSearchParams`, or pre-serialized text.

### Raw body payloads

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
})

async function uploadAvatar(file: File) {
  const form = new FormData()
  form.set('avatar', file)
  await api.post('/profile/avatar', { body: form })
}
```

Finish preparing the payload before calling clearfetch. You can reuse a
buffer or change form fields immediately after the call. Each attempt and
each hook sees the original contents, including just the visible bytes of a
binary view. An upload stream remains single-use. Leave it unread, unlocked,
and uncancelled.

Clearfetch follows the runtime's native `Request` behavior for custom
`URLSearchParams` encodings and `FormData` field selection, including on
retries. Node and browsers can treat an overridden form iterator differently.
For consistent results, put only the fields you intend to send into the form.
If Fetch treats a form as plain text, hooks see that text. When the multipart
encoder uses a custom `File.stream()`, requests that need a copy for hooks or
retries fail with `ConfigError`. Put the transformed bytes in a native file
before submitting the form.

### Extended client defaults

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
})

const authed = api.extend({
  headers: {
    Authorization: 'Bearer token',
  },
})

const profile = await authed.get('/me')
```

Request-level options override client defaults. Request headers replace matching
client header values, while client hooks run before request hooks and each hook
list retains its definition order.

### Credentials and redirects

When a client has a `baseURL`, clearfetch removes `Authorization`, `Cookie`,
`Set-Cookie`, `Proxy-Authorization`, `X-API-Key`, and `Api-Key` before sending a
request to a different origin. Origin includes the scheme, host, and port.
Clearfetch checks the final URL after `beforeRequest` hooks run, so the rule
also applies to URL overrides and to credentials supplied per request or by a
hook. If the base URL has an opaque origin, clearfetch removes the listed
headers for every destination.

When `extend()` changes an established base origin, it drops inherited
sensitive header defaults before applying the child's headers. Hooks still
run on child clients. Use separate clients if hooks supply service-specific
credentials. Without a `baseURL`, the caller chooses the destination for
all supplied headers.

**The origin check applies to the request handed to fetch.** With the native
default `redirect: 'follow'`, a redirect can forward `X-API-Key` or `Api-Key`
to another origin. Use `redirect: 'error'` to reject every redirect, including
same-origin redirects, before contacting the redirect destination.

```ts
import { createClient } from '@gavoryn/clearfetch'

const billing = createClient({
  baseURL: 'https://billing.example.com',
  redirect: 'error',
})

async function loadInvoice(apiKey: string) {
  return billing.get('/invoices/42', { headers: { 'X-API-Key': apiKey } })
}
```

The same option works on `request()`, `extend()` and individual client calls.
An explicit `'follow'` overrides inherited blocking. Native fetch reports a
blocked redirect as a network failure. An enabled retry policy can retry the
original URL with the same protection. Clearfetch rejects `'manual'` and
other unsupported values with `ConfigError`. The browser manages its own
credentials.

### Conservative retries

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
  retry: {
    attempts: 3,
    backoffMs: 200,
    maxBackoffMs: 1_000,
    retryOnMethods: ['GET', 'HEAD'],
    retryOnStatuses: [429, 503],
  },
})

const response = await api.get('/status')
```

`attempts` includes the initial request. For example, `attempts: 3` permits up to
three total attempts, including up to two retries. Set `attempts` to a positive
safe integer.

When an eligible request has attempts remaining, clearfetch retries a
`NetworkError`. It retries HTTP responses only when their status appears in
`retryOnStatuses`.

Retries are disabled by default. With `retry: {}`, GET and HEAD are eligible
for up to three total attempts. The default retryable statuses are 429, 502,
503, and 504. Backoff starts at 250 ms and doubles up to 2,000 ms.
Streaming request bodies are rejected when the request method is
eligible for multiple attempts. Retries are a convenience for bounded cases,
not a general resilience framework.
Retried `FormData` preserves field values and file contents, names, and media
types. Each `beforeRequest` hook sees the original `File.lastModified` value,
including on retries. This timestamp is local metadata. Native multipart
encoding can use a different boundary on each attempt. Pre-serialize a body
when exact bytes are part of an application signature or idempotency scheme.

### Abort a request

```ts
import {
  AbortRequestError,
  createClient,
} from '@gavoryn/clearfetch'

const controller = new AbortController()
const api = createClient({
  baseURL: 'https://api.example.com',
})

const promise = api.get('/reports/current', {
  signal: controller.signal,
})

controller.abort(new Error('user cancelled'))

try {
  await promise
} catch (error) {
  if (error instanceof AbortRequestError) {
    console.error('Request cancelled')
  } else {
    throw error
  }
}
```

### Hooks

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  hooks: {
    beforeRequest: [
      async (context) => {
        context.headers.set('x-client', 'clearfetch')
      },
    ],
    afterResponse: [
      async (context) => {
        console.log(context.response.status)
      },
    ],
    onError: [
      async (context) => {
        console.error('Request failed', {
          status: context.response?.status,
          attempt: context.options?.attempt,
        })
      },
    ],
  },
})
```

`onError` observes failures from request normalization, `beforeRequest` hooks,
retry snapshots and rebuilds, and request construction before they are
re-thrown. Retry-backoff aborts are normalized to
`AbortRequestError`, passed through `onError`, and re-thrown. Each
`afterResponse` hook receives its own cloned `Response`, so reading the body in
one hook does not consume the response used by another hook, normal parsing, or
`HttpError` creation.

If request-level hook configuration is invalid, valid client-level `onError`
hooks still observe the original normalization failure.

Hook scope is intentionally narrow:

- `beforeRequest` may mutate headers and may replace the URL with a final absolute URL
- `beforeRequest` can inspect the prepared body, including serialized JSON. Supply the final payload through the request's `body` or `json` option
- `afterResponse` and `onError` are observational only apart from throwing
- `context.options` is read-only hook metadata, including the query record and its arrays

Each hook that reads mutable, replayable body data
gets its own inspection copy. Editing form fields, search parameters or bytes
in that copy leaves the upload, later hooks and retries unchanged. Binary
views expose the selected bytes as a `Uint8Array`. Avoid reading large bodies
in hooks that only need headers. A `ReadableStream` remains the original
single-use stream. Reading, locking or cancelling it can prevent the upload.

Each `onError` observer receives a separate shallow context. Reassigning its
fields cannot replace the failure seen by later observers. The error, request
and response objects keep their identities. Treat them as shared values.

Client hooks run before request hooks. Within each client or request hook list,
hooks run in definition order. `onError` hooks are awaited and are not raced
against cancellation. Keep them bounded: a pending observer delays rejection,
and an observer that throws replaces the error delivered to the caller. When an
`afterResponse` hook fails, clearfetch starts cancelling the response before
notifying observers. Use response status and headers in those observers.

Read the cloned body inside `afterResponse` and await the read. Clearfetch
starts cancelling the clone when it finishes waiting for the hook. To sample
only the first chunk, release the reader lock before returning.

```ts
import type { AfterResponseHook } from '@gavoryn/clearfetch'

const sample: AfterResponseHook = async ({ response }) => {
  const reader = response.body?.getReader()
  if (!reader) return
  try {
    const { value } = await reader.read()
    console.log('First chunk size', value?.byteLength ?? 0)
  } finally {
    reader.releaseLock()
  }
}
```

Avoid awaiting `reader.cancel()` or breaking out of a default `for await`
loop over the clone. Native cancellation can wait for the original stream,
which clearfetch processes only after the hook returns. Without a timeout or
external abort, the request can stall indefinitely. For large streams, use
`responseType: 'raw'` and read the returned response directly.

#### Safe diagnostic header logging

clearfetch has no built-in logging or telemetry. Applications that log request
diagnostics can use `redactHeaders()` to copy headers and replace common
sensitive values before writing application-owned diagnostics.
By default, it redacts exact case-insensitive matches for `authorization`,
`cookie`, `set-cookie`, `proxy-authorization`, `x-api-key`, and `api-key`.
Pass `headerNames` to redact additional names alongside these defaults.
Choose the fields you log explicitly. A complete error can contain request
headers, query values, response text, or a caller-supplied cause. Redacting
headers only changes the returned copy.

```ts
import { createClient, redactHeaders } from '@gavoryn/clearfetch'

const api = createClient({
  hooks: {
    beforeRequest: [
      (context) => {
        const safeHeaders = redactHeaders(context.headers, { headerNames: ['x-session'] })
        console.log('Session header', safeHeaders.get('x-session'))
      },
    ],
  },
})
```

### Error handling

```ts
import {
  AbortRequestError,
  ConfigError,
  HttpError,
  NetworkError,
  ParseError,
  TimeoutError,
  createClient,
  isHttpClientError,
} from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
})

try {
  await api.get('/users/123')
} catch (error) {
  if (!isHttpClientError(error)) {
    throw error
  } else if (error instanceof HttpError) {
    console.error('HTTP request failed', error.status)
  } else if (error instanceof ParseError) {
    console.error('Response parsing failed', error.responseType)
  } else if (error instanceof TimeoutError) {
    console.error(error.timeout)
  } else if (error instanceof NetworkError) {
    console.error('Network request failed')
  } else if (error instanceof AbortRequestError) {
    console.error('Request cancelled')
  } else if (error instanceof ConfigError) {
    console.error('Invalid request configuration')
  }
}
```

The exported error classes cover configuration, network, timeout, cancellation,
HTTP-status, and response-parsing failures. `isHttpClientError()` can identify
the library's error types before more specific `instanceof` handling.

Treat `HttpError.bodyText` and `ParseError.bodyText` as sensitive. For HTTP
errors the diagnostic capture is limited to
16,384 UTF-16 code units, with a 250 ms budget for streamed reads. It may be partial or absent.
Truncated captures include a `...[truncated]` suffix after the captured text. Use `HttpError.response`
for status and headers, and do not assume its body remains readable.

### Text and raw responses

```ts
import { createClient } from '@gavoryn/clearfetch'

const api = createClient({
  baseURL: 'https://api.example.com',
})

const health = await api.get('/health', {
  responseType: 'text',
})

const rawResponse = await api.get('/download', {
  responseType: 'raw',
})

const textApi = createClient({
  baseURL: 'https://api.example.com',
  responseType: 'text',
})

const typedHealth: string = await textApi.get('/health')
const jsonStatus = await textApi.get<{ ok: boolean }>('/status', {
  responseType: 'json',
})
```

In raw mode, the per-attempt timeout ends when the `Response` is returned.
Pass a caller-owned `AbortSignal` if you need to cancel a later body read.
Body-read failures after return use native errors and do not invoke `onError`.
Non-2xx responses still throw `HttpError`, including in raw mode.

Client-level `responseType` defaults are reflected in the returned client type.
A request-level `responseType` still overrides the client default.

For explicit client annotations, use `HttpClient<'text'>`, `HttpClient<'raw'>`,
or the appropriate response mode. Plain `HttpClient` means JSON;
`HttpClient<ResponseType>` represents a client whose default mode is dynamic.
Non-JSON and dynamic clients cannot be assigned to a JSON client type.
Forwarding a `RequestOptions` value is supported; when its response mode is
unknown, the returned type includes all possible response results.

### Runtime validation

TypeScript generics describe the expected response shape. Validate server data
at runtime when your application depends on that shape. This example uses Zod
as an application dependency and treats an empty response as an error.

```ts
import { z } from 'zod'
import { createClient } from '@gavoryn/clearfetch'

const User = z.object({
  id: z.string(),
  name: z.string(),
})

const api = createClient({
  baseURL: 'https://api.example.com',
})

const data = await api.get<unknown>('/users/123')
if (data === undefined) {
  throw new Error('Expected a response body')
}
const user = User.parse(data)
```

## Behavior notes

- Non-2xx responses throw `HttpError`.
- `ParseError.bodyText` capture is also bounded and may be truncated for very large invalid JSON payloads.
- In JSON mode, a successful response with an empty body resolves to `undefined`. A nonempty body goes through the configured JSON parser.
- No default timeout is applied. Requests run until completion or external abort unless `timeout` is configured.
- Timeout and retry-delay values may not exceed `2,147,483,647` milliseconds, the maximum reliable platform timer delay.
- After the timeout window starts, expiration remains authoritative through `afterResponse` hooks and response parsing.
- External cancellation also exits pending `beforeRequest` hooks and prevents later hooks and fetch execution. Attempt timeouts still start only after these hooks complete; cancellation cannot stop work already started inside a consumer hook.
- Pending `afterResponse` hooks are raced against cancellation. Cancellation stops later hooks and proceeds to error observation; it cannot stop work already started inside a consumer hook.
- Invalid request configuration, including invalid hook lists, fails fast with `ConfigError`. `createClient()` and `extend()` also validate supplied client defaults during construction.
- Invalid request abort signals fail with `ConfigError`; native signals from another browser realm remain supported.
- Hook, request-normalization, retry rebuild, and request-construction failures are not wrapped as `NetworkError`.
- Each `afterResponse` hook receives an independently readable cloned `Response` for safe inspection.
- Request targets and `baseURL` must be strings or native `URL` objects. Other values fail with `ConfigError` before fetch. Relative strings require `baseURL`.
- `beforeRequest` may override the URL only with a final absolute `URL`, including a `URL` created in another browser realm.
- `beforeRequest` may mutate headers, but hook option metadata is read-only.
- Retry support is opt-in and conservative by default.
- Streaming request bodies are rejected only when the request method is eligible for multiple attempts.
- The `json` helper serializes request bodies and sets `Content-Type: application/json` when absent.
- `body` and `json` cannot be used together.
- TypeScript rejects common invalid option combinations such as `body` plus `json`, and request bodies on `GET`/`HEAD` request shapes. Runtime validation still protects JavaScript callers.
- The package performs no telemetry or hidden network activity beyond the caller's request.

## Advanced behavior notes

- Timeout windows are per attempt when retries are enabled. A configured `timeout` is not a total deadline across all retry attempts.
- Custom `parseJson` functions may return a value or promise. Rejections become `ParseError`, and active timeout or external-abort signals remain authoritative while an asynchronous parser is pending.
- External abort signals surface as `AbortRequestError`, including when the signal was aborted with a custom reason.
- External abort beats timeout if it happens first; timeout beats external abort if the timeout fires first.
- Timeout aborts surface as `TimeoutError`.
- External abort reasons are preserved as `AbortRequestError.cause` when the platform exposes them.
- Retry backoff waits are abortable.
- Retry attempts reuse the initial URL, headers, redirect policy, retry policy, and prepared body. JSON bodies are serialized once before the first attempt.
- Client defaults are snapshotted at client creation, including mutable `URL` values created in another browser realm.
- Requests with `beforeRequest` hooks or multiple attempts fail with `ConfigError` if the runtime cannot safely copy a `FormData` file.
- Timeout windows start after `beforeRequest` hooks complete.
- Retry backoff waits do not consume per-attempt timeout windows.
- If `beforeRequest` replaces `context.url`, that replacement is final. Previously resolved `baseURL` and query parameters are not reapplied to the replacement URL.
- `context.options.attempt` starts at 1. `maxAttempts` is the limit for that method, even when the first attempt succeeds. Disabled retries and methods excluded from the policy have a limit of 1.
- `context.options.queryString` contains the nonempty serialized `query` option without a leading `?`. An object query also has a read-only `context.options.query` record. In `beforeRequest`, `context.url` includes the input URL's existing parameters and the appended query.
- Query values are snapshotted once during normalization so retry and hook metadata do not re-read caller-owned accessors.

## Important limitations by design

- The package stays close to native `fetch` rather than inventing a separate transport model.
- Hooks are intentionally narrower than axios-style interceptors.
- Retries are conservative and explicit, not aggressive or automatic.
- The package is ESM-only and targets modern runtimes only.
- The public API is intentionally small; missing features are often deliberate non-goals, not incomplete work.

## Supported runtimes

clearfetch currently supports:

- Node.js `18.x` and newer for package compatibility
- modern browsers with native `fetch`, `Request`, `Response`, `Headers`, `URL`, and `AbortController`
- TypeScript `5.0` through `7.x` for the published declaration surface

The installed package is checked with strict declaration checking in these environments.

| Consumer types | Tested compilers |
| --- | --- |
| ES2022 with DOM and DOM.Iterable | TypeScript 5.0, 6 and 7 |
| ES2022 with Node types and no DOM libraries | TypeScript 6 and 7 |

Node-only TypeScript 5.0 is unverified. The project's locked Node declarations
require a newer compiler. Use Node declarations compatible with your compiler.

The package is ESM-only and does not target legacy runtimes or polyfill-driven environments.
Features that accept `Blob`, `File`, `FormData`, `URLSearchParams`, or
`ReadableStream` require the corresponding native platform implementation.
For security-sensitive use, run clearfetch on a Node.js release line that is
still [supported upstream](https://nodejs.org/en/about/previous-releases); EOL
Node.js releases do not receive upstream security fixes.

## Security

- The package includes no built-in telemetry.
- The package performs no hidden network activity beyond the caller's request.
- Report suspected vulnerabilities through the [security policy](https://github.com/bmurdock/clearfetch/security/policy).

## Release and CI

CI checks the declared Node.js matrix, native HTTP integration, browser-like
and real-Chromium behavior, and TypeScript 5.0, 6.0, and 7.x declarations. It
also checks workflows, dependency origins, signatures, advisories, and package
contents. CI also runs the packaging checks on
Windows with Node.js 24. Future TypeScript major versions require explicit validation.

Releases publish the exact smoke-tested tarball through GitHub Actions trusted
publishing, verify npm integrity and provenance, and create the GitHub Release
in a separate job. Manual workflow dispatch provides non-publishing validation.
See [the release policy](https://github.com/bmurdock/clearfetch/blob/main/RELEASE.md) for prerequisites, controls, commands,
and recovery procedures. Local verification does not establish publication.

## Package surface

The public package surface is intentionally narrow:

- the root export provides the supported runtime API and public types
- internal implementation modules are not part of the supported import contract
- use `RequestOptions`, `ClientDefaults`, and `HookRequestOptions` at the request, client, and hook boundaries
- the npm tarball contains the built files in `dist/`, the package manifest, README, and license. The package defines no lifecycle scripts
- JavaScript source maps remain available for mapped stack traces; declaration maps are omitted because TypeScript source files are not shipped
- unused internal declarations and empty JavaScript stubs for type-only modules are excluded from the tarball; the full development build is retained
- packed-artifact checks verify public declarations with TypeScript 5, 6, and 7 and require valid source maps for shipped runtime modules
- packed and unpacked artifact sizes and file counts are guarded by deliberate budgets

## Development

See the [testing strategy](https://github.com/bmurdock/clearfetch/blob/main/CONTRIBUTING.md#testing-strategy)
for choosing checks by risk and reporting the limits of local evidence.

- `npm run check:lockfile`: validate the public registry origin, integrity, development-only scope, and reviewed install-script allowlist before installing dependencies
- `npm ci --ignore-scripts --no-audit --registry=https://registry.npmjs.org`: install locked development dependencies with lifecycle scripts disabled
- `npm run build`: compile the package into `dist/`
- `npm run benchmark`: run the dependency-free local performance harness without enforcing timing thresholds
- `npm run benchmark:smoke`: run every benchmark scenario with minimal sampling to verify the harness
- `npm run check:dependency-audit`: fail on moderate-or-higher known dependency advisories
- `npm run check:dependency-signatures`: verify installed-package registry signatures and attestations
- `npm run check:package-metadata`: check the root-only export map, built entry points, absence of runtime dependencies and npm lifecycle hooks
- `npm run check:pack-smoke`: smoke-test the packed tarball from a clean temporary install
- `npm run check:publish-dry-run`: dry-run unpublished workspace versions; pass a retained `.tgz` to compare exact registry integrity for an existing version, or use `-- --allow-existing` only for non-publishing validation
- `npm run lint`: run TypeScript static checks
- `npm run test:fast` runs the default suite without the packaging fixtures for quick local feedback.
- `npm test` runs the full default suite, including the packaging fixtures and release workflow checks.
- `npm run test:node-integration`: run the public client against a deterministic localhost server through native Node `fetch`
- `npm run test:browser-like`: run browser-like package entrypoint coverage with `happy-dom`
- `npm run test:browser-real`: build and run focused cross-realm coverage in Chromium; run `node node_modules/playwright/cli.js install chromium` once before the first local invocation
- `npm run test:types-compat`: build and compile a consumer fixture with the TypeScript 5.0 minimum, TypeScript 6.0 transition compiler, and current TypeScript 7.x compiler

The benchmark harness covers large query objects, retry-context rebuilding,
response hooks, and single-attempt and retryable uploads. Reports are environment-labeled
observations rather than performance guarantees. See
[the benchmark guide](https://github.com/bmurdock/clearfetch/blob/main/benchmark/README.md)
for recording and comparison guidance.

## Status

`clearfetch` is published as `@gavoryn/clearfetch`. The `main` branch may be
ahead of the latest npm package until a matching release tag runs the Release
workflow. Check npm and GitHub Releases for the currently published version.
See the [project goals](https://github.com/bmurdock/clearfetch/blob/main/PURPOSE.md)
and [design contract](https://github.com/bmurdock/clearfetch/blob/main/DESIGN.md) for more detail.
