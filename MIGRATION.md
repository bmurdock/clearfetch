# Migration guide

## Migrate from 5.0.0 to 5.1.0

- Prepare mutable uploads before the request call. Reusing a buffer or
  modifying a form after the call no longer changes the upload, even during
  an asynchronous hook. When using `beforeRequest` hooks or retries, use
  native `FormData` files that the runtime can copy safely. If a custom
  `File.stream()` transforms the upload, put the transformed bytes in a
  native file first. Clearfetch rejects unsafe copies with `ConfigError`.
  Keep streams single-use.
- Enabling retries now preserves the runtime's native encoding of custom
  `URLSearchParams` bodies. Review signatures that depended on re-encoding
  spaces as `+`. For `FormData`, retries now respect the runtime's native
  field selection. Remove unwanted fields before calling clearfetch because
  browsers can ignore custom iterators. Multipart boundaries can still vary
  between attempts.
- Existing clients continue to follow redirects. For requests carrying
  service credentials, consider `redirect: 'error'` to reject all redirects.
  A later `'follow'` override restores native following. Earlier versions
  through 5.0.0 do not support this option.
- Node-only consumers can use the published types without adding browser
  libraries. The packed Node-only checks cover TypeScript 6 and 7. The
  browser-type checks continue to include TypeScript 5.0.
- Review logging hooks. Select fields such as HTTP status and attempt
  count instead of writing complete errors, URLs, causes or response bodies.

## Migrate from 4.x to 5.0.0

Prepare the final payload before calling clearfetch. A `beforeRequest` hook
that edits `context.body` in place could previously change the upload. Each
hook now inspects its own copy of mutable replayable data. For example, append
fields to your `FormData` before passing it to `client.post()`. Header changes
and final URL replacements still work. Leave native upload streams unread,
unlocked and uncancelled in hooks.

Pass a string or native `URL` as the request target and as `baseURL`. Check
missing JavaScript values before calling the client. String-coercible objects
and invalid targets now fail with `ConfigError` before fetch.

If error observers need to share state, use application-owned state. Assigning
fields on one `onError` context no longer changes another observer's context.
The original error, request and response are still shared.

## Migrate from 3.x to 4.0.0

If you extend an authenticated client with a different base origin, supply
the destination's credentials in the child's `headers`. Clearfetch drops
inherited sensitive header defaults when the scheme, host, or effective port
changes. A path change on the same origin preserves those headers.

Check inherited `beforeRequest` hooks separately. A hook that adds an
authorization header still runs on the child. If that hook carries a
service-specific credential, create a separate client for the new service.

Supply request bodies through the `body` or `json` option. Code that assigned
to a previously absent `context.body` in a JavaScript hook must move that
assignment to the request options. The hook property is now read-only for
bodyless requests as well.

An initial retry snapshot can fail before the first fetch. Registered
`onError` hooks now observe that failure once before the request rejects.

## Migrate from 2.x to 3.0.0

### Scope credentials to their destination

A client with a `baseURL` sends its built-in sensitive headers only to that
origin. Clearfetch checks the final URL after `beforeRequest` hooks on each
attempt. This applies to client defaults, per-request headers, and headers set
by hooks. Host, scheme, and effective port must match. For the complete header
list, see [extended client defaults](./README.md#extended-client-defaults).

If you use one client to call two authenticated origins, create a separate
client for each destination and give it the credential intended for that
origin. Use a one-off `request()` for an isolated call to a trusted URL.

```ts
import { createClient, request } from '@gavoryn/clearfetch'

const billing = createClient({
  baseURL: 'https://billing.example.com',
  headers: { Authorization: 'Bearer billing-token' },
})

const invoice = await billing.get('/invoices/42')
const status = await request('https://status.example.com/account', {
  headers: { 'X-API-Key': 'status-key' },
})
```

Review absolute URLs, network-path references such as `//other.example.com`,
and hook URL replacements in authenticated clients. Verify that each intended
destination receives its credentials. Native fetch still handles redirects and
browser-managed credentials after clearfetch constructs the request.

### Read query metadata through readonly types

`HookRequestOptions.query` now exposes a readonly record with readonly array
values. The values were already frozen at runtime. Accept readonly inputs in
helpers that inspect the metadata. If you need to sort or otherwise edit values,
copy the array first.

```ts
import type { BeforeRequestHook } from '@gavoryn/clearfetch'

const inspectTags: BeforeRequestHook = ({ options }) => {
  const tags = options.query?.tags
  if (typeof tags === 'object' && tags !== null) {
    const sortedTags = [...tags].sort()
    console.log('Tag count', sortedTags.length)
  }
}
```

### Check cancellation, error observers, and retry configuration

On runtimes with compatible native `AbortSignal.any()`, an abort listener that
stops propagation on the caller's signal can no longer block clearfetch
cancellation. Other runtimes use direct abort listeners.

If an `afterResponse` hook fails, clearfetch starts cancelling the response
before calling `onError`. Error observers can use the response status and
headers. Inspect any body data you need in `afterResponse`.

Retry counts must be positive safe integers. Use a finite, deliberately bounded
count when mapping retry settings from application configuration.

## Migrate from 1.x to 2.0.0

Version 2.0.0 corrects the public client types and removes a deprecated internal
metadata type. This guide compares 2.0.0 with 1.0.9; the changelog records older
1.x changes separately. A version entry describes source changes, not proof of
publication. Check npm and GitHub Releases before upgrading.

### Update client annotations

Plain `HttpClient` means a client with a JSON default. In 1.0.9, a non-JSON client
could incorrectly satisfy that type. Version 2 rejects that assignment.

Before (accepted in 1.0.9):

```ts
import { createClient, type HttpClient } from '@gavoryn/clearfetch'

const api: HttpClient = createClient({ responseType: 'text' })
```

After:

```ts
import { createClient, type HttpClient } from '@gavoryn/clearfetch'

const api: HttpClient<'text'> = createClient({ responseType: 'text' })
const health: string = await api.get('https://api.example.com/health')
```

You can also omit the annotation and let `createClient()` infer it. Apply the
same change to function parameters, return types, stored clients, and clients
created by `extend()`. Use `'raw'`, `'blob'`, or `'arrayBuffer'` for those defaults.
JSON clients can continue to use plain `HttpClient`.

When the default mode is only known at runtime, keep that uncertainty in the
type:

```ts
import {
  createClient,
  type ClientDefaults,
  type HttpClient,
  type ResponseType,
} from '@gavoryn/clearfetch'

function makeClient(defaults: ClientDefaults): HttpClient<ResponseType> {
  return createClient(defaults)
}
```

A request-level literal `responseType` still selects a precise result type.
Forwarded `RequestOptions` values are supported, but their results are broad
when the response mode is unknown. Supply an explicit mode when the caller
requires one shape:

```ts
import { request, type RequestOptions } from '@gavoryn/clearfetch'

async function readText(url: string, options: RequestOptions): Promise<string> {
  return request(url, { ...options, responseType: 'text' })
}
```

Generic JSON types describe expected data; they do not validate the server's
response. Empty successful JSON bodies still return `undefined`.

### Replace the removed metadata type

`NormalizedRequestOptions` is no longer a public export. It described internal
execution state and was deprecated in 1.x. Choose the type for the boundary you
actually use:

| Consumer code | Public type |
| --- | --- |
| Options passed to a request | `RequestOptions` |
| Defaults passed to `createClient()` or `extend()` | `ClientDefaults` |
| Read-only options observed inside hooks | `HookRequestOptions` |

These types are not identical replacements. Remove assumptions about internal
normalization and do not import internal subpaths. Prefer contextual inference
for hook parameters:

```ts
import { createClient, type HookRequestOptions } from '@gavoryn/clearfetch'

function observeAttempt(options: HookRequestOptions): void {
  console.log(options.attempt, options.maxAttempts)
}

const api = createClient({
  hooks: {
    beforeRequest: [context => observeAttempt(context.options)],
  },
})
```

### Review cancellation behavior

The fixes in 2.0.0 can change when your hooks run and which error you receive:

- An already-aborted caller signal skips `beforeRequest`. Aborting during a
  pending `beforeRequest` exits the wait and prevents later hooks and fetch.
- Timeout or caller cancellation exits a pending `afterResponse` wait and
  prevents later response hooks. Late hook rejections are observed.
- Aborting with a clearfetch error as the reason produces `AbortRequestError`,
  with that original reason as `cause`.
- Valid client `onError` hooks still observe malformed request options or hook
  configuration, even when request-level hooks cannot be used.

Cancellation cannot stop work already started by your hook. Make that work
cooperate with cancellation where appropriate. Error observers remain awaited:
a pending `onError` hook delays rejection, and a throwing observer replaces the
error delivered to the caller.

### Own raw response body consumption

In raw mode, the attempt timeout ends when clearfetch returns the original
`Response`. Version 2 keeps the caller's signal connected to subsequent body
reads, including reads through a retained reader. Use a caller-owned signal and
keep any application deadline active until body consumption finishes:

```ts
import { request } from '@gavoryn/clearfetch'

const controller = new AbortController()
const deadline = setTimeout(() => controller.abort(), 5_000)
try {
  const response = await request('https://api.example.com/download', {
    responseType: 'raw',
    signal: controller.signal,
  })
  const text = await response.text()
  console.log('Characters read', text.length)
} finally {
  clearTimeout(deadline)
}
```

Failures during a body read after return use native errors and do not invoke
clearfetch's `onError` hooks. Handle those errors around the body read. Raw mode
still throws `HttpError` for non-2xx responses.

### Preserve existing diagnostic and timeout assumptions

These behaviors already existed in 1.0.9 and are not new 2.0.0 changes:

- `HttpError.bodyText` is the diagnostic payload. Capture is bounded and may be
  partial or absent. The retained response is useful for status and headers;
  its body may have been consumed or canceled.
- No timeout is applied by default. Configured timeouts start after each
  attempt's `beforeRequest` hooks and exclude retry backoff. They are not a
  total deadline across attempts or raw-body consumption.
- Client defaults are validated during `createClient()` and `extend()`.
- Retries remain opt-in. Runtime dependencies remain zero.

The package remains ESM-only, with Node.js 18+ package compatibility and the
existing TypeScript 5.0 through 7.x declaration support. Security-sensitive
applications should use an upstream-supported Node.js release line.

### Verify the upgrade

1. Update client annotations and remove imports of `NormalizedRequestOptions`.
2. Compile your application and check dynamic-mode result handling.
3. Exercise cancellation during hooks and raw-body reads in your runtime.
4. Check error observers and code that branches on cancellation errors.

If you must defer migration, keep your application on its previously verified
1.x version. Do not repoint release tags or replace an already published package.
