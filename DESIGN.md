# DESIGN

## Overview

This document describes the design of this package: a dependency-free, fetch-native HTTP client for modern JavaScript and TypeScript runtimes.

The purpose of this package is not to replace the web platform. It exists to make the platform easier to use well by providing a small set of carefully chosen conveniences:

- reusable client instances with shared defaults
- base URL handling
- query parameter serialization
- JSON request/response ergonomics
- timeout support
- a consistent error model
- explicit request/response lifecycle hooks
- conservative retry support

The package is intentionally small in scope. It prioritizes:

- predictability
- auditability
- explicitness
- strong defaults
- minimal supply-chain risk

This document is the source of truth for architectural intent and behavioral guarantees.

---

## Design principles

### 1. Native first

This package is built on top of native platform primitives:

- `fetch`
- `Request`
- `Response`
- `Headers`
- `URL`
- `AbortController`

It should feel like native `fetch` with a disciplined convenience layer, not like a separate transport system with unrelated rules.

### 2. Zero runtime dependencies

The package must have zero runtime dependencies.

This is a core design constraint, not an aspirational goal. It reduces supply-chain risk, simplifies auditing, and keeps the implementation understandable.

Development dependencies are acceptable where necessary for building, linting, and testing, but runtime behavior must not depend on third-party packages.

### 3. Small, explicit surface area

The public API should remain intentionally small. New features must justify their existence in terms of:

- developer value
- conceptual simplicity
- maintenance burden
- security impact
- testability
- auditability

If a feature adds more complexity than clarity, it should not be added.

### 4. Predictable behavior over convenience magic

Convenience is valuable only when it remains understandable.

The library must avoid:

- hidden behavior
- surprising defaults
- ambiguous option interactions
- magical transformations
- silent fallbacks that conceal errors

It is better to be explicit and slightly stricter than to be flexible in ways that create uncertainty.

### 5. Modern runtimes only

This package targets modern environments with native `fetch` support.

It does not attempt to support older browsers or legacy Node.js environments through runtime shims or polyfills.

### 6. Secure by design

For this package, security primarily means:

- minimal attack surface
- no runtime dependencies
- no lifecycle scripts
- no hidden telemetry
- no dangerous defaults
- no implicit behavior that makes misuse easier
- a release process designed for trust and auditability

### 7. Strong TypeScript ergonomics

TypeScript support is part of the product.

The package should offer strong types for:

- request options
- client defaults
- hook contexts
- error classes
- response modes

Types should improve correctness and developer experience without pretending to provide guarantees the runtime cannot enforce.

---

## Scope

### In scope

The package includes the following capabilities:

- one-off requests
- reusable client instances
- HTTP method helpers
- client extension via merged defaults
- base URL support
- deterministic header merging
- query parameter serialization
- JSON request convenience
- response parsing modes
- request timeouts
- explicit lifecycle hooks
- typed error hierarchy
- optional conservative retry support

### Out of scope

The following are explicitly out of scope:

- support for legacy runtimes without native `fetch`
- adapter systems
- plugin ecosystems in core
- upload progress abstractions
- download progress abstractions
- cookie jar management
- automatic caching
- transform pipelines
- broad serialization frameworks
- XSRF-specific magic
- automatic retries for unsafe methods by default
- polyfills or environment shims
- hidden diagnostics or telemetry

These features are excluded intentionally to preserve simplicity and clarity.

---

## Runtime model

### Supported environments

This package is designed for modern JavaScript runtimes that provide native `fetch` and related web platform APIs.

The minimum supported Node.js version should be declared in `package.json` under `engines`. The implementation should target only runtimes that satisfy that requirement.

The published declaration surface supports TypeScript 5.0 through 7.x. CI must
compile a consumer fixture with the minimum supported TypeScript version, the
TypeScript 6 transition compiler, and the current TypeScript 7 compiler so
type-surface changes do not silently raise the floor or break a supported major
version. Future TypeScript major versions become supported only after explicit
validation.

The packed consumer runs with ES2022 and DOM declarations on all three
compilers. A separate ES2022 consumer loads only the locked Node declarations
on TypeScript 6 and 7. Those declarations require a newer compiler than
TypeScript 5.0, so the Node-only 5.0 combination is unverified. Both consumers
check declarations strictly and exercise accepted and rejected inputs.

### Module strategy

The package is designed as a modern module-first library. Export behavior must be explicit and restricted through `package.json` export maps.

The package should not expose internal implementation paths.

The npm artifact ships JavaScript source maps for mapped stack traces. It does
not ship declaration maps because TypeScript source files are not included in
the package. Unused internal declarations and empty runtime stubs for type-only
modules are excluded from the tarball while remaining in the development build.
Packed-artifact checks compile the installed public declarations with all three
supported TypeScript compiler versions without skipping declaration checks, and
verify source-map references and contents for shipped runtime modules.
Packed bytes, unpacked bytes, and file count are bounded by deliberate
package-smoke budgets of 50,000 bytes, 200,000 bytes, and 65 files, respectively,
so the small-package goal remains measurable with headroom for routine fixes.

### Performance evidence

Performance proposals should be supported by repeatable workload evidence.
The repository benchmark harness measures selected internal costs without
adding runtime or development dependencies. Recorded results must identify the
source and host environment and remain descriptive observations rather than
cross-platform guarantees. CI and release checks may smoke-test the harness but
must not enforce timing thresholds until stable variance and an explicit budget
justify doing so. Optimizations must preserve documented isolation,
replayability, hook ordering, and cancellation behavior.

---

## Public API philosophy

The public API should be small and unsurprising.

The package exposes two primary entry points:

- a one-off request function
- a reusable client factory

Conceptually:

- `request()` is for direct, stateless use
- `createClient()` is for shared defaults and repeated calls

The client produced by `createClient()` should support:

- `request()`
- `get()`
- `post()`
- `put()`
- `patch()`
- `delete()`
- `head()`
- `options()`
- `extend()`

### API goals

The public API should:

- be easy to learn in one sitting
- map closely to native fetch semantics
- avoid an oversized configuration object with poorly defined interactions
- remain stable over time

### API non-goals

The public API should not:

- attempt feature parity with Axios
- expose internal machinery unnecessarily
- create multiple competing ways to do the same thing
- hide important platform behavior behind vague abstractions

---

## Core abstractions

### Request function

The request function is the core execution path.

Responsibilities:

- validate request options
- resolve the final URL
- merge headers
- normalize the request body
- apply timeout and abort semantics
- construct a `Request`
- run lifecycle hooks
- perform the network call using `fetch`
- classify failures consistently
- parse the response according to configured behavior

### Client instance

A client instance represents a reusable set of defaults.

Responsibilities:

- store shared defaults
- expose HTTP method helpers
- merge request-level options with client defaults deterministically
- allow safe extension through `extend()`

A client instance should be lightweight and immutable in behavior from the perspective of consumers. Mutating shared defaults after creation should be avoided.

### Hooks

Hooks are explicit lifecycle points for cross-cutting behavior.

Supported lifecycle points:

- `beforeRequest`
- `afterResponse`
- `onError`

Hooks provide limited, well-defined extension points without turning the package into a general middleware framework.

### Errors

Errors are a first-class part of the design.

The package must distinguish clearly between:

- invalid configuration
- network failure
- timeout
- external abort
- HTTP failure
- parse failure

This distinction is important for correctness, observability, and developer ergonomics.

---

## Request lifecycle

The request lifecycle is defined as follows:

1. Merge and validate client defaults and request options, including headers.
2. Resolve the URL and query, fix the replayable payload at call time, and snapshot the attempt settings if retries are eligible.
3. Run the attempt's `beforeRequest` hooks.
4. Start the attempt timeout, compose the abort signal, and build the `Request` with the selected redirect policy. Apply the credential policy to the final URL and headers.
5. Call `fetch`, then run `afterResponse` hooks when a response arrives.
6. Evaluate the HTTP status. For a successful response, parse the selected mode or return the original raw `Response`.
7. On an eligible failure with attempts remaining, wait for backoff, rebuild from the snapshot, and return to step 3. On a terminal failure, run `onError` before rejecting the request.

This order is intentional and should remain stable unless there is a strong reason to change it.

---

## Configuration model

### General philosophy

Configuration should be explicit, narrow, and validated.

The library should prefer a small number of clear options over a large number of loosely interacting options.

### Request options

The request configuration supports only the options needed for the core use cases. These include:

- HTTP method
- headers
- query parameters
- raw body
- JSON body helper
- native redirect policy
- timeout
- signal
- response type
- retry configuration
- optional request-scoped hooks
- optional custom JSON parser

### Client defaults

Client defaults may include:

- base URL
- default headers
- default redirect policy
- default timeout
- default response type
- default retry behavior
- default hooks
- default JSON parser

Mutable default inputs are snapshotted when the client is created. This includes
`URL` values created in another browser realm.

### Validation rules

Client defaults are validated while `createClient()` or `extend()` constructs a
client. Request options are validated before the request is executed.

Invalid configurations must fail fast with a configuration error.

Examples of invalid configurations include:

- both `body` and `json` provided
- invalid option or default containers
- invalid header names or values
- negative timeout
- timeout or retry-delay values above the platform timer maximum of `2,147,483,647` milliseconds
- malformed base URL
- unsupported response type
- redirect mode other than `'follow'` or `'error'`
- invalid abort signal
- invalid retry values, including explicit `null` nested fields

Strict validation is desirable. Silent coercion should be avoided unless it is trivial and unsurprising.

---

## Merge semantics

Merge behavior is one of the most important parts of the design. It must be deterministic and well documented.

### Defaults precedence

When merging client defaults and request-level options:

- request-level options override client defaults
- request-scoped hooks are appended after client hooks
- request headers override default headers when keys collide

This allows shared defaults while preserving per-request control.

### Header merging

Headers are merged deterministically using the platform `Headers` model.

Rules:

- client default headers are applied first
- request-specific headers are applied second
- later values replace earlier values for the same normalized header name

The package should rely on the behavior of `Headers` for normalization wherever practical rather than implementing its own ad hoc casing logic.

### Hook merging

Hooks are merged by concatenation, not replacement.

Order:

- client hooks first
- request hooks second

This allows request-level hooks to override or refine behavior established by client-level hooks.

### Retry merging

Retry configuration follows the same precedence model:

- request-level retry configuration overrides client-level retry configuration

If retry is explicitly disabled at request level, request-level disablement wins.

### Base URL behavior

If a request input is an absolute URL, it must not be modified by `baseURL`.

If a request input is relative and `baseURL` is provided, the final URL is resolved against that base using the `URL` constructor.

The package should not implement custom URL concatenation logic beyond what is needed to produce correct and predictable results.

A client's `baseURL` scopes the built-in sensitive headers listed in
[Sensitive data handling](#sensitive-data-handling). After `beforeRequest`
hooks run, request construction removes those headers if the final URL's scheme,
host, or port differs from the base origin, or if the base origin is opaque.
This applies to default, per-request, and hook-supplied headers on every
attempt. Requests without a `baseURL` use their supplied headers. The
[redirect policy](#redirect-behavior) controls what happens after handoff.

During `extend()`, the parent origin governs inheritance of sensitive header
defaults. Remove those headers when crossing origins, then apply explicit child
headers. Hook inheritance follows the usual parent-then-child order. The
child's base origin governs the final request check.

---

## URL and query serialization

### URL resolution

Request inputs and base URLs must be strings or native URL objects, including
those from another browser realm. Validate the object brand before URL
construction so JavaScript values such as `null` cannot become relative paths.
Invalid inputs fail with `ConfigError` before fetch, regardless of retry policy.

The final request URL is determined by combining:

- the request input
- optional `baseURL`
- optional query parameters

Rules:

- absolute request input takes precedence over `baseURL`
- relative request input is resolved against `baseURL`
- if no `baseURL` exists, relative request input is invalid and must fail with `ConfigError`

### Query serialization philosophy

Query serialization should be conservative and easy to understand.

Supported values:

- object-record query inputs with string, number, boolean, null, arrays of those values, and `undefined` as “omit the key”
- native `URLSearchParams`

Unsupported structures, such as deeply nested objects, are intentionally out of scope.

`URLSearchParams` is accepted because it is a native web platform primitive. It preserves duplicate-key ordering for callers that need that behavior without requiring the package to invent custom complex-object serialization rules.

### Serialization rules

Default object-record rules:

- `undefined` values are omitted
- scalar values produce a single key-value pair
- array values produce repeated keys
- values are serialized via string conversion in a predictable way
- `null` is serialized as the literal string `null`

Recommended default for arrays:

- `tags: ['a', 'b']` becomes `tags=a&tags=b`

This is widely understood and avoids introducing custom query conventions by default.

For `URLSearchParams`, the package uses the platform serializer directly.

### Non-goal: deep object flattening

The package should not automatically flatten complex object graphs into query strings.

This introduces ambiguity and almost always leads to disagreement about “correct” behavior. Consumers who need specialized query encoding can pre-serialize it themselves.

---

## Request body handling

### Raw body

The `body` option allows callers to pass a valid fetch-compatible body directly.

The package should not reinterpret or transform raw bodies except where strictly necessary to construct the request.

Capture replayable contents before returning control to the caller. On a
single attempt with no `beforeRequest` hooks, construct the native `Request`
synchronously so it owns the data without another library copy. When hooks
or retries need a stable payload, capture mutable data once before the first
wait. Only copy the visible bytes of a binary view. A hook that reads mutable
data gets a private inspection copy on first access. Header-only hooks avoid
this additional inspection copy.

Capture the fields the native multipart encoder would submit. Some runtimes
use the form's iterator and others use the stored entries. Never run a
caller-supplied iterator just to detect which behavior applies.

When a snapshot is needed for `URLSearchParams`, let the runtime extract the
encoding once. Even a proxy that passes the brand check can supply a custom
stringifier. Treat unbranded inputs that Fetch converts to text as text.
The initial request, inspection copies and retries must match the
native bytes on that runtime, including noncanonical escapes and a leading
UTF-8 byte order mark. Preserve the native content type unless the caller
sets it. Native streams remain single-use and must be left unread and unlocked
by hooks.

### JSON body convenience

The `json` option exists to reduce boilerplate for the most common request-body use case.

Rules:

- `json` and `body` are mutually exclusive
- when `json` is provided, including through a prototype getter, the package serializes it with `JSON.stringify`
- if `Content-Type` is not already set, it is set to `application/json`
- values for which `JSON.stringify` returns `undefined` or throws `TypeError` fail with `ConfigError` before network execution; other caller-owned exceptions encountered during serialization, including from `toJSON` or property access, propagate as-is

The package should not perform schema validation or content introspection beyond what is necessary for consistent behavior.

### GET and HEAD bodies

Bodies on `GET` and `HEAD` requests are rejected.

Even though some systems tolerate them, they are unusual and frequently confusing. The package should prefer conservative behavior unless there is a compelling reason otherwise.

---

## Response parsing

### Response types

The package supports explicit response parsing modes:

- `json`
- `text`
- `blob`
- `arrayBuffer`
- `raw`

### Default response type

The default response type should be `json` unless explicitly changed. This reflects the most common modern use case and offers practical convenience.

This default must be clearly documented because it differs from raw fetch semantics.
Client types must track an explicitly configured default response type so calls
without a request-level override retain the correct result type.

### JSON parsing behavior

When parsing JSON:

1. Read response text
2. Parse using the configured JSON parser
3. Return parsed value
4. Throw a parse error if parsing fails

The configured parser may return a value or a promise. Synchronous throws and
asynchronous rejections are both classified as `ParseError`.

The package must not silently fall back from JSON to text.

Silent fallback hides data problems and makes failures harder to reason about.

### Empty-body JSON behavior

When `responseType` is `json`, an empty response body yields `undefined`.

For this purpose, a response body is considered empty if reading it yields an empty string.

This applies to `204`, `205`, and other successful responses whose body is empty. A `304` remains a non-2xx response and therefore throws `HttpError`.

As a result, JSON responses are typed as `T | undefined` rather than `T` alone.

### Raw response behavior

When `responseType` is `raw`, the original `Response` object is returned.

The attempt timer ends at this handoff, but caller cancellation remains connected
while the returned body is reachable, including through a reader. A weak-key
association ties the native request, abort controller, and any private dependent
signal to the body. The forwarder from the observed signal is weak. Clearfetch
removes that listener on abort or after the controller becomes unreachable.
Reading the returned body uses native error semantics and does not re-enter
the completed request's `onError` hooks.

This is important for advanced consumers and serves as an escape hatch when the convenience layer should get out of the way.

### Non-success responses

Non-2xx responses must throw an `HttpError` before response parsing is returned to the consumer in the normal success path.

This is a deliberate divergence from native fetch behavior and a major part of the package’s value proposition.

`HttpError` may include `bodyText` for diagnostics, but capture is bounded by
both size and a short diagnostic read budget so large or stalled payloads do not
cause avoidable memory pressure or delay HTTP classification indefinitely.

Diagnostic body capture may consume or cancel the `HttpError.response` body. Consumers that need to inspect a non-2xx response body should use `bodyText` or an `afterResponse` hook instead of assuming the retained `Response` body remains readable.

---

## Error model

### Philosophy

Errors should be:

- typed
- informative
- consistent
- suitable for control flow
- suitable for logging and debugging

The package must normalize low-level platform behavior into a small, explicit error model.

### Error categories

#### Configuration error

Represents invalid library usage or invalid request configuration.

Examples:

- mutually exclusive options
- invalid timeout
- malformed URL inputs where configuration is at fault

#### Network error

Represents transport failure where a response was not successfully received.

Examples:

- DNS resolution failure
- connection failure
- TLS negotiation failure
- generic fetch rejection not attributable to timeout or explicit abort

#### Timeout error

Represents a request aborted because the configured timeout elapsed.

This must be distinguishable from an externally triggered abort.

#### Abort error

Represents an externally canceled request through an abort signal.

This distinction matters because timeouts and user-initiated cancellation often imply different remediation paths.

#### HTTP error

Represents a non-2xx HTTP response.

It should carry:

- status code
- status text
- response object
- request object when available
- optionally captured response body text where helpful and safe

#### Parse error

Represents failure to parse a successful response according to the selected response type.

Most commonly this will be JSON parse failure.

### Error normalization

The library must normalize platform-level errors consistently.

Normalization rules must distinguish:

- timeout-triggered aborts
- caller-triggered aborts
- fetch transport failures
- configuration failures inside library code

### Error transparency

Where practical, original causes should be preserved.

The package should carry `cause` information when supported and appropriate, but the public contract should rely on the package’s own error classes rather than raw platform error shapes.

---

## Timeout and abort semantics

### Timeout model

Timeouts are implemented using `AbortController`.

A timeout means:

- the package creates an internal abort controller
- the controller aborts once the configured timeout elapses
- timeout expiration produces a `TimeoutError`
- after the timer starts, timeout classification remains authoritative through `afterResponse` hooks and response parsing
- asynchronous custom JSON parsing is raced against the active attempt signal so a pending parser cannot outlive timeout or external-abort classification
- each asynchronous `afterResponse` hook is also raced against the active attempt signal; cancellation exits the hook wait and prevents later hooks from running, even if the pending hook never settles; request rejection follows the awaited `onError` hooks
- racing a consumer callback does not stop its underlying work; late callback rejections are observed without replacing the cancellation error

### External abort model

If the caller provides an external `AbortSignal`, that signal must be respected.

External cancellation is observed before and during `beforeRequest` hooks. An
already-aborted signal skips these hooks; an abort during a pending hook exits
the hook wait with `AbortRequestError` and prevents later hooks and fetch execution. Request rejection follows the
awaited `onError` hooks.
Late hook rejections are observed, but cancellation cannot stop consumer work
already started. The per-attempt timeout still starts after these hooks complete.

If the external signal aborts first, the request must fail with an abort error rather than a timeout error.

Where the runtime exposes an external abort reason, the package should preserve that reason as the `AbortRequestError` cause.

On runtimes with `AbortSignal.any()`, clearfetch observes a private dependent
signal so a caller listener cannot suppress cancellation by stopping event
propagation. Runtimes without compatible native signal composition use an
abort listener on the original signal.

### Signal composition

If both timeout and external abort are present, the package must compose them so that either can cancel the request.

Signal-composition behavior must be deterministic and well tested. The first abort wins: an external abort that fires before the timeout must not later be reclassified as a timeout, and a timeout that fires first must remain a timeout.

### Cleanup

Timers created for timeouts must always be cleaned up, including in successful requests and early failures.

This is both a correctness and resource-management requirement.

---

## Hook system

### Purpose

Hooks provide a small and explicit mechanism for cross-cutting behavior such as:

- authentication header injection
- logging
- metrics
- centralized response handling
- structured error reporting

Hooks are not intended to become a general-purpose middleware framework.

### Supported hooks

#### `beforeRequest`

Runs after request normalization but before final `Request` construction and network execution.

Permitted uses:

- set or modify headers
- inspect resolved URL and request configuration
- inspect prepared, replayable payloads
- apply last-mile request policy
- replace the request URL with a final absolute URL

#### `afterResponse`

Runs immediately after a response is received and before success parsing is returned to the consumer.

Each `afterResponse` hook receives its own clone of the raw `Response`,
including non-2xx responses that may later be classified as `HttpError`.
A hook sampling a prefix should release the reader lock and return. Awaiting
cancellation of a cloned stream can wait for the original branch, blocking
the hook that must finish before the original is consumed. Clearfetch starts
clone cancellation without awaiting it. During hook cancellation, it starts
cancelling the original branch before aborting the native fetch.

Permitted uses:

- inspect status codes
- record metrics
- implement cross-cutting response handling

#### `onError`

Runs before a terminal failure is re-thrown to the caller. Intermediate failures that lead to a retry do not invoke this hook.

For transport, timeout, external abort, HTTP, and parse failures, `onError` receives the normalized package error after classification has occurred. This includes external aborts that occur during retry backoff.

For failures in request normalization, retry snapshot creation or rebuilding, and request construction, `onError` receives the error as thrown. Consumer hook failures also propagate as thrown unless cancellation wins during the hook.

Permitted uses:

- logging
- telemetry emitted by the consuming application
- centralized error observation

The package itself must not emit telemetry.

Each observer gets a shallow copy of the error context. Assigning or removing
a field is local to that observer. The underlying error, request and response
are shared so callers can correlate their identities without cloning streams.

`onError` hooks are awaited sequentially without an abort race. A pending
observer delays request rejection, including after cancellation. If an observer
throws, its error replaces the error delivered to the caller. Applications
should keep observers bounded and handle failures in their own logging code.

When a response hook fails, clearfetch starts cancellation of the abandoned
response before calling error observers. Observers can inspect response metadata.

### Hook ordering

Hook order must be stable and documented.

Order:

- client hooks first
- request hooks second

Within each list, hooks run in the order they are defined.

### Hook failures

If a hook throws, the request fails.

The package must not swallow hook errors silently.

This is consistent with the philosophy of explicit failure over hidden behavior.

### Hook mutability

`beforeRequest` may intentionally mutate the request context where documented, especially headers.

Hook mutation must remain constrained and explicit.

In particular:

- hooks may mutate headers
- hooks may replace the URL
- request construction and retry snapshots use the internally prepared body
- hooks may not mutate normalized execution options directly
- `afterResponse` and `onError` are observational-only apart from throwing
- hook metadata exposed through `context.options` is read-only and must not act as a hidden mutation surface
- hook metadata includes current attempt counts for application-owned logging and metrics

If a `beforeRequest` hook replaces the URL, the replacement must be a fully resolved absolute `URL`. URLs from another browser realm are valid; relative replacement URLs are invalid and must fail with `ConfigError`.

When a hook replaces the URL, that replacement becomes the final URL for the request and overrides any previously resolved URL, including query parameters.

The library does not reapply `baseURL`, re-resolve relative paths, or merge query parameters after URL replacement.

---

## Retry design

### Philosophy

Retries are useful but dangerous when overly permissive.

The package must treat retry behavior conservatively.

Retries should be:

- explicit
- bounded
- predictable
- safe by default

### Default posture

Retries should be disabled by default unless a future release has a compelling reason to enable a narrowly safe default.

### Safe retry scenarios

When enabled, retries should default to safe cases such as:

- `GET`
- `HEAD`
- optionally `OPTIONS`
- transient network failure
- selected HTTP statuses such as `429`, `502`, `503`, `504`
- replayable request bodies only

Retry execution must snapshot the initially normalized URL, headers, retry
policy, and body before the first attempt. JSON is serialized once so later
attempts replay the same payload rather than re-reading caller-owned state.
Query values are likewise read and validated once during request normalization,
and the resulting snapshot supplies both URL serialization and hook metadata.

### Unsafe scenarios

The package should not automatically retry unsafe methods such as `POST`, `PUT`, `PATCH`, or `DELETE` unless the caller explicitly configures that behavior.

The package must also reject retry-eligible execution for streaming request bodies. A configured retry policy does not make an excluded method retryable, and retries must not assume that all bodies can be replayed safely.

Form data files must be copied without coercing their contents or metadata. If
the current runtime cannot safely clone a file value from another realm or
implementation, normalization must reject requests that require a copy for
`beforeRequest` hooks or multiple attempts with `ConfigError`.

Form data replay guarantees equivalent field values and file contents, names,
and media types. Both retry snapshots and hook inspection copies preserve
`File.lastModified`, including zero. This guarantee applies to the local file
objects. It does not guarantee byte-identical multipart encoding because
the platform may generate a new boundary for each `Request`. Consumers that sign
exact request bytes must pre-serialize the body or disable retries for it.

### Backoff behavior

Retry delays should use bounded exponential backoff.

The strategy should be simple, deterministic, and documented.

The package should avoid introducing jitter unless there is a clear need and documentation story for it.

### Timeout semantics with retries

The package uses per-attempt timeout semantics.

This means:

- each retry attempt gets its own timeout window
- the timeout does not represent a single total deadline across all attempts
- the timeout window starts after that attempt's `beforeRequest` hooks complete
- retry backoff delays occur between attempts and do not consume an attempt timeout window

This is simpler to implement and reason about. If a future version introduces total deadline support, it must do so explicitly.

### Retry observability

Retry behavior should be visible to hook contexts where practical so consuming applications can log and understand repeated attempts.

Attempt metadata exposes the current attempt through `context.options.attempt` and the limit for the method through `context.options.maxAttempts`. A nonempty serialized `query` option appears in `context.options.queryString` without a leading `?`. The resolved URL, including preexisting search parameters, is available as `context.url` in `beforeRequest` and as `context.request.url` in `afterResponse`. Early failures can reach `onError` before request or attempt metadata is available.

### Retry classification

Retries require an enabled policy, an eligible method, and a remaining attempt.
An eligible `NetworkError` can be retried. An HTTP response is retryable only
when its status is in the policy's retryable status list.

Response bodies are not inspected for retry classification.

---

## Security posture

### Runtime security posture

The package’s runtime security posture is grounded in the following choices:

- zero runtime dependencies
- no lifecycle scripts
- no hidden network activity beyond the caller’s request
- no telemetry
- no dangerous convenience features by default
- no automatic retries for unsafe requests by default
- no custom protocol downgrades or transport hacks

### Sensitive data handling

The package must avoid logging or exposing sensitive headers automatically. The core package itself should avoid built-in logging.

Applications that own diagnostics may use the public `redactHeaders()` helper to copy headers and redact exactly matched sensitive header names. By default, the helper redacts:

- `authorization`
- `cookie`
- `set-cookie`
- `proxy-authorization`
- `x-api-key`
- `api-key`

Custom `headerNames` add to this list; they do not disable built-in redaction.

Diagnostic examples should select fields such as status, attempt number, or
error code. Never assume an error object, cause, body capture, or URL is safe
to log. Header redaction does not sanitize those values.

### Redirect behavior

Use native `Request.redirect`. The default is `'follow'`. Client defaults,
extensions and request options may select `'error'` to reject all redirects,
including same-origin ones. A request override takes precedence. Validate
the mode before fetch, expose it in read-only hook metadata and retain it
across attempts. Do not expose manual redirects or follow a redirect in
library code.

The base-origin header check runs before fetch. It cannot filter a second
request made by native redirect following. In particular, `X-API-Key` and
`Api-Key` can cross origins. With `'error'`, a redirect causes a fetch
rejection that follows normal network error classification. An eligible
retry may contact the original endpoint again with the same redirect policy.

### SSRF awareness

This package cannot prevent server-side request forgery by itself, but it must not make SSRF risks worse through hidden host rewriting, DNS tricks, or automatic request mutation.

### Release security

Release hygiene is part of the product.

The repository and release process should include:

- protected branches
- CI-based publishing
- npm 2FA
- signed tags where practical
- full-SHA GitHub Actions pins and non-persisted checkout credentials
- lockfile origin and integrity validation before dependency installation
- lifecycle-script-free dependency installation in automation
- dependency advisory, signature, and attestation checks
- publication of the exact verified tarball with npm provenance
- separate npm publication and GitHub Release privileges
- strict package export maps
- files whitelisting in published package artifacts
- a `SECURITY.md` disclosure policy

---

## TypeScript design

### Principles

Types should improve ergonomics without making false promises.

This package should use types to:

- make common use cases pleasant
- prevent obvious misuse
- model supported configuration accurately
- expose rich hook and error types

### Generic response typing

Generic response typing is consumer-directed, not runtime-validated.

For example:

```ts
import { createClient } from '@gavoryn/clearfetch'

type User = { id: string }
const client = createClient({ baseURL: 'https://api.example.com' })
const user = await client.get<User>('/users/123')
```

The inferred result is `User | undefined`. JSON mode returns `undefined`
for an empty body. The caller must validate a nonempty value if it needs
a runtime guarantee about the `id` field.

### Client response modes

`HttpClient` without a type argument means `HttpClient<'json'>`. A non-JSON
client must retain its mode, for example `HttpClient<'text'>`; a client with
dynamic defaults uses `HttpClient<ResponseType>`. `createClient()` and
`extend()` preserve this distinction. Assigning a non-JSON or dynamic client
to the JSON-default type is rejected.

Literal response modes infer precise results. Forwarded `RequestOptions` and
dynamic modes use a broad result type when the mode is not known statically.
Internal normalized execution options are not exported from the package;
consumer code uses `RequestOptions`, `ClientDefaults`, or `HookRequestOptions`.

### Type strictness

Where possible, incompatible option combinations should be discouraged or prevented through types.

Examples:

* discourage simultaneous `body` and `json`
* reject body shapes on `GET` and `HEAD`
* constrain response-type values
* preserve client-level default response types in method return types
* strongly type hook contexts and retry configuration

Runtime validation still remains necessary, especially for JavaScript callers and intentionally invalid test inputs. Invalid body combinations should be guarded both by public TypeScript types and runtime validation.

---

## Non-goals and boundaries

This section is intentionally repetitive because it protects the package from scope drift.

This package does not aim to:

* become Axios-compatible
* support every runtime environment
* provide a plugin ecosystem in core
* serialize arbitrary complex objects automatically
* perform content negotiation magic
* hide the semantics of fetch
* auto-detect what developers “meant”
* retry unsafe requests silently
* include broad transport abstractions
* become a framework for application networking policy

When in doubt, the design should favor restraint.

---

## Internal architecture

### General structure

The implementation should be organized into small, focused modules.

Recommended internal responsibilities include:

* option validation
* URL construction
* query serialization
* platform-native value detection and body snapshotting
* header merging
* request construction
* timeout and signal composition
* hook execution
* fetch execution
* error normalization
* response parsing
* retry orchestration

### Architectural rule

Internal modules should remain boring and explicit.

Avoid:

* deep inheritance
* hidden mutable global state
* dynamic module loading
* internal plugin systems
* overly clever abstractions

A new maintainer should be able to understand the request flow quickly.

### Source layout

`src/client.ts` constructs clients and binds method helpers to snapshotted
defaults. It and `src/request.ts` enter the same attempt loop in
`src/internal/execute-request.ts`. The retry policy owns eligibility.
The loop handles retries directly, observes terminal failures once and
cleans up each attempt in a `finally` block. Fetch and parsing failures are
classified at their boundaries so hook failures cannot trigger transport retries.

---

## Behavioral invariants

The following invariants are part of the design contract.

### Request invariants

* request-level options override client defaults
* header merging is deterministic
* retry attempts do not re-read caller-owned request configuration
* reusing mutable upload data immediately after the call cannot alter any attempt
* changing retry eligibility preserves the native raw payload, subject to multipart boundary generation
* `json` and `body` are mutually exclusive
* invalid configuration fails before network execution
* timeout timers are always cleaned up
* absolute URLs are not rewritten by `baseURL`

### Response invariants

* non-2xx responses throw `HttpError`
* response parsing follows explicit `responseType`
* JSON parse failures throw `ParseError`
* `raw` returns the original `Response`

### Hook invariants

* client hooks run before request hooks
* hooks run in definition order
* hook failures are not swallowed
* `onError` observes the terminal normalized or original error before re-throw
* retry-backoff aborts run through `onError` exactly once
* hook and request-construction failures are surfaced as thrown

### Retry invariants

* retries are bounded
* retries are conservative
* retries are never silently applied to unsafe methods by default
* per-attempt timeout semantics are documented and stable

---

## Observability philosophy

The package should make observability possible without performing observability itself.

That means:

* hooks expose the right context for application-level logging and metrics
* errors carry meaningful metadata
* retry behavior is inspectable where practical

It does not mean:

* built-in logging
* built-in telemetry
* outbound reporting
* analytics

Consumers own observability. The package provides clean surfaces for it.

---

## Documentation requirements

Every behavior that differs meaningfully from native fetch must be documented clearly.

At minimum, the documentation must explain:

* default response parsing behavior
* non-2xx throwing behavior
* timeout semantics
* abort semantics
* retry semantics
* hook order
* header merge precedence
* query serialization rules
* `baseURL` resolution rules
* error classes and when each is thrown

Good documentation is part of the design, not an afterthought.

---

## Versioning philosophy

The public contract includes exported TypeScript declarations. Incompatible
changes require a major release, even when they correct unsound declarations.
Version 3.0.0 scopes sensitive headers to the base origin and exposes query
metadata through readonly declarations. See [the migration guide](./MIGRATION.md).

Changes to the following behaviors should be treated with high caution because they are semantically significant:

* merge precedence
* hook order
* retry defaults
* default response type
* non-2xx throwing behavior
* timeout semantics
* query serialization rules
* error classification

Any change to these areas is likely breaking or at least behaviorally important and should be evaluated accordingly.

Review each candidate against the last published behavior and declarations.
Group incompatible changes into a planned major release. A compatible minor
release should explain observable fixes, any caller action and the opt-in
features in the changelog and link to the tagged migration guide.

---

## Decision framework for future features

Before adding a feature, answer the following:

1. Does it solve a real, common problem?
2. Can it be explained simply?
3. Does it preserve native-first design?
4. Does it introduce hidden behavior?
5. Does it increase attack surface?
6. Does it require runtime dependencies?
7. Does it complicate types significantly?
8. Does it create new ambiguous interactions?
9. Can it be tested thoroughly?
10. Would a careful user expect this package to own this responsibility?

If the answers reveal significant complexity, the feature probably does not belong in core.

---

## Summary

This package is intentionally narrow.

Its purpose is to provide the most valuable conveniences of a modern HTTP client while remaining:

* dependency-free
* modern
* explicit
* secure by design
* easy to audit
* easy to maintain

The design should always favor:

* clarity over cleverness
* explicitness over magic
* restraint over scope creep
* trustworthiness over feature count

That philosophy is the product.
