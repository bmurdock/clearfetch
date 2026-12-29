# Changelog

Entries describe repository versions. For current releases, completion requires
the matching `vX.Y.Z` tag to publish to npm and a GitHub Release to exist.
Versions `1.0.0` and `1.0.1` predate the GitHub Release record requirement;
their npm publications and Git tags remain the historical release evidence.

## Unreleased

### Added

- Reject redirects with `redirect: 'error'` on clients, extensions and
  individual requests. Native following remains the default. Use blocking
  for API keys that must never reach a redirect destination.

### Fixed

- Capture replayable uploads when the request is called. Prepare the final
  payload before calling clearfetch. Reusing a buffer or editing form fields
  afterward can no longer change the upload or a later hook's view.
- Preserve native `FormData` field selection and `URLSearchParams` encoding
  across hooks and retries. Forms that Fetch treats as text stay text in
  hooks. Reject unsafe multipart file copies before sending any data.
- Remove DOM-only header and body type names from the published declarations.
  Strict Node-only consumers are tested with TypeScript 6 and 7.

### Documentation and verification

- Show selective diagnostic logging, describe credential forwarding on
  redirects and compare JSON handling with native fetch.
- Benchmark single-attempt uploads with and without request hooks. Include
  consumer changes and a tagged migration guide in new GitHub Releases.

## 5.0.0

### Breaking changes

- Give each `beforeRequest` hook its own inspection copy of mutable replayable
  body data. In-place edits no longer change the upload. Prepare the final
  payload before calling clearfetch. Native streams remain single-use.
  See the [migration guide](./MIGRATION.md#migrate-from-4x-to-500).
- Reject non-string request targets and base URLs unless they are native
  URL objects, including those from other browser realms.
- Isolate `onError` context field assignments between observers while
  preserving the original error, request and response objects.

### Fixes

- Preserve `File.lastModified`, including zero, in form data copies on every attempt.
- Match hook inspection to the native encoding of custom `URLSearchParams`
  bodies on single-attempt requests.

### Maintenance

- Handle retries directly in the attempt loop and move client construction
  into the public client module. Keep hook failures outside transport retries.
- Wait separately for npm metadata and tarball availability after publishing.
- Restrict attestation readiness requests to the public npm registry over
  HTTPS and reject redirects. Enforce root-only package exports and check
  additional npm lifecycle events.
- Document how to [choose tests by risk](./CONTRIBUTING.md#testing-strategy).

## 4.0.1

### Fixes

- Read request options and client defaults once during normalization so getters
  cannot change the values between validation and use. Honor inherited `json`
  getters and apply the same body conflict checks as for own properties.
- Preserve the original `onError` observers when request preparation fails.
- Cancel the original response body before aborting a pending `afterResponse`
  hook to prevent unhandled stream rejections on Node.js 22.
- Reuse the serialized query and its read-only snapshot across retry attempts
  while preserving the order of duplicate parameters.

### Release and development

- Stop publication on malformed registry metadata and require one verified
  SLSA provenance attestation for the exact package version.
- Update the development-only `ws` override to 8.23.1.
- Add `npm run test:fast` for local development. The full suite still runs
  packaging checks and now exercises the release workflow with local fixtures.

## 4.0.0

### Breaking changes

- Drop inherited sensitive header defaults when an extended client changes base
  origin. See the [migration guide](./MIGRATION.md#migrate-from-3x-to-400).
- Preserve a bodyless request across hooks and retry attempts.

### Fixes

- Report initial retry snapshot failures through `onError`.
- Run packed-artifact checks without a Unix shell.

## 3.0.0

### Breaking changes

- scope sensitive request headers to the `baseURL` origin after request hooks.
  Requests to another origin that require these headers need a client for that
  origin or a one-off request. See [client defaults](./README.md#extended-client-defaults)
- expose deeply readonly query metadata to TypeScript hooks

See [Migrating to 3.0.0](./MIGRATION.md#migrate-from-2x-to-300).

### Fixes

- observe cancellation through native dependent signals when available
- cancel abandoned response bodies before awaiting error observers
- preserve inherited and non-enumerable options in HTTP method helpers
- reject retry counts beyond the safe integer range
- pack smoke-test tarballs in a temporary location to preserve existing artifacts

## 2.0.3

- exclude unused internal declarations and empty runtime stubs for type-only
  modules from the npm package while preserving public types and runtime source maps
- validate installed package declarations with TypeScript 5, 6, and 7 without
  skipping declaration checks, and reject missing runtime files or invalid source maps
- add packaging regressions for exclusions that would break runtime imports,
  public declaration dependencies, or source-map availability
- raise the unpacked package budget to 200,000 bytes to leave room for routine fixes

## 2.0.2

- keep built-in credential headers redacted when custom `headerNames` are supplied;
  custom names now add to the default list instead of replacing it
- stop failed-attempt timeout timers before retry backoff while preserving caller
  cancellation during the delay
- remove redundant tests and strengthen cancellation-phase, release-deadline,
  provenance, and immutable hook-metadata coverage
- adjust the unpacked package budget to accommodate the fixes and public option
  documentation

## 2.0.1

- preserve primitive caller abort reasons with native Node 18 fetch before
  response headers arrive
- retain active requests so garbage collection cannot break timeout or caller
  cancellation forwarding
- preserve existing retained release artifacts and reject filename collisions
- update the development-only Happy DOM dependency to 21.0.4 to address known
  security advisories

## 2.0.0

### Breaking changes

- correct client response-mode types: non-JSON and dynamic clients no longer
  satisfy the JSON-default `HttpClient` type; use `HttpClient<'text'>`, the
  corresponding literal mode, or `HttpClient<ResponseType>` for dynamic defaults
- remove the deprecated `NormalizedRequestOptions` public export; use
  `RequestOptions`, `ClientDefaults`, or `HookRequestOptions` for consumer code

See [Migrating to 2.0.0](./MIGRATION.md#migrate-from-1x-to-200) for examples
and behavioral boundaries.

### Fixes and improvements

- retain caller cancellation for raw response bodies after the request returns,
  including when the caller retains only a reader; the attempt timeout still
  ends when the response is returned
- race pending `afterResponse` hooks against timeout and external cancellation,
  prevent later hooks after cancellation, and observe late hook rejections
- honor external cancellation before and during `beforeRequest` hooks without
  changing the per-attempt timeout start point
- preserve valid client `onError` hooks when request options or hook configuration
  are malformed
- accept forwarded `RequestOptions` and dynamic response modes through public
  overloads with appropriately broad result types
- classify cancellation with a clearfetch error as its reason as
  `AbortRequestError`, preserving that reason as the cause
- retry transient response-body failures while verifying npm attestation documents
- clarify raw-body ownership, bounded HTTP diagnostics, and awaited error observers

## 1.0.9

- route option-materialization failures from method helpers through configured
  `onError` hooks before rethrowing, matching direct `request()` behavior
- build with TypeScript 7 while preserving the TypeScript 5.0 declaration
  floor, add TypeScript 6 transition coverage, and broaden emitted-declaration
  compatibility checks across the public type contract
- add a dependency-free benchmark harness for large query objects,
  retry-context rebuilding, response hooks, and retryable bodies, with
  environment-labeled baselines and threshold-free CI smoke coverage

## 1.0.8

- validate all supplied client defaults during `createClient()` and `extend()`
  construction, including malformed string base URLs and invalid scalar default
  values
- consolidate reusable-client response-mode overloads so all client methods
  preserve explicit `json`, `text`, `blob`, `arrayBuffer`, and `raw` return
  types in the declaration surface
- bound non-2xx diagnostic body reads by size and time, preserve valid Unicode
  while truncating, and keep stalled error bodies from delaying `HttpError`
  classification indefinitely
- classify asynchronous custom JSON parser rejections as `ParseError` and keep
  timeout or external-abort signals authoritative while a parser is pending
- reject invalid request abort signals with `ConfigError` while preserving
  cross-realm native signal support
- retry post-publish npm integrity and attestation visibility checks during
  bounded registry propagation windows
- clean up root tarballs when packed-artifact assertions fail

## 1.0.7

- reject timeout and retry-delay values above the maximum reliable platform timer delay and preserve timeout classification through `afterResponse` hooks
- reject invalid option/default containers, headers, and nested retry values with `ConfigError` instead of silently inheriting defaults or leaking platform errors
- accept absolute `URL` replacements created in another browser realm from `beforeRequest` hooks and snapshot cross-realm `baseURL` defaults
- snapshot accessor-backed query values once so request URLs and hook metadata cannot diverge
- snapshot retry inputs and serialize JSON once so every eligible attempt replays stable request values without copying bodies for excluded methods
- preserve retryable `FormData` file contents and metadata, reject files that cannot be cloned safely, and limit stream rejection to methods with multiple effective attempts
- clarify that retried multipart bodies preserve values but do not guarantee byte-identical boundary encoding
- reflect client-level response type defaults in TypeScript return types, including extended clients, and deprecate the internal `NormalizedRequestOptions` export
- route aborts during retry backoff through `onError` before rethrowing
- give every `afterResponse` hook an independently readable response clone and cancel abandoned bodies on hook failure or before retry
- keep internal execution options out of the public `beforeRequest` hook context
- preserve special query keys such as `__proto__` as ordinary own properties in retry and hook snapshots
- reject invalid query containers and JSON values for which `JSON.stringify` returns `undefined` or throws `TypeError` with `ConfigError`
- recognize `URLSearchParams`, `ArrayBuffer`, `FormData`, and request streams across browser realm boundaries
- isolate browser-only dependencies from the Node.js compatibility suite, add real Chromium cross-realm coverage, and verify published declarations with TypeScript 5.0
- split query serialization and web-platform value handling into focused internal modules
- omit declaration maps that reference unshipped source files and enforce packed artifact size budgets
- add Node.js 26 compatibility coverage plus workflow concurrency and timeout limits
- require release tags to be annotated and reachable from `main` before publishing
- keep release verification rerunnable when the package version already exists for the same commit
- distinguish Node.js package compatibility from upstream-backed security support
- lock all executed TypeScript compilers and validate dependency origins, integrity, and install-script scope before installation
- disable dependency lifecycle scripts and persisted checkout credentials throughout CI and release automation
- audit advisories, registry signatures, and attestations in CI, before release, and on a weekly schedule
- publish the exact smoke-tested tarball from an OIDC-only job, verify its registry provenance, and isolate GitHub Release write authority in a separate job

## 1.0.6

- validate hook configuration consistently for client defaults and request options
- report invalid methods and hook lists as `ConfigError` instead of raw runtime errors
- route request normalization and retry rebuild failures through `onError` before rethrowing
- cap retained `ParseError.bodyText` diagnostics for large invalid JSON responses

## 1.0.5

- add `redactHeaders()` for safe application-owned diagnostics without built-in logging
- have the release workflow create or verify GitHub Release records after npm publish
- expose retry attempt and serialized query metadata to hooks through `context.options`
- allow native `URLSearchParams` as `query` input while preserving duplicate-key ordering
- tighten public TypeScript request option shapes for body/json and GET/HEAD misuse

## 1.0.4

Failure-observability, retry-timeout, diagnostic, and package-guardrail hardening.

Highlights:

- route hook and request-construction failures through `onError` before re-throwing them as-is
- clarify that retry backoff waits do not consume per-attempt timeout windows
- bound `HttpError.bodyText` capture for large error payloads
- avoid decoding oversized streamed error-body chunks before truncation and cancel truncated error streams
- expand package metadata checks across runtime dependency fields
- extend packed-artifact smoke coverage for public errors and blocked internal subpaths
- document the refined hook, timeout, retry, and `HttpError.response` body behavior

## 1.0.3

Abort classification and release-guardrail hardening.

Highlights:

- preserve custom external abort reasons as `AbortRequestError.cause`
- keep external aborts from being reclassified as timeouts when they win the race
- preserve custom abort reasons during retry backoff cancellation
- document advanced timeout, abort, retry, and hook URL behavior
- replace the dependency-review placeholder with enforced dependency review
- expand release and package smoke checks for metadata, exports, types, and blocked internal subpaths
- block package lifecycle scripts in package metadata validation

## 1.0.2

Internal efficiency and maintainability release.

Highlights:

- avoid unnecessary response cloning when no `afterResponse` hooks are registered
- retry eligible HTTP responses before reading error bodies
- reuse initial request normalization and per-attempt hook option snapshots where possible
- reduce request execution complexity by extracting retry policy, timeout control, client defaults, and hook option handling into focused helpers
- expand regression coverage for retries, hooks, timeout behavior, abort behavior, and fetch test helpers

## 1.0.1

Documentation and release follow-up.

Highlights:

- document retry usage, runtime validation, and explicit no-default-timeout behavior
- add clearer positioning around when to use clearfetch and when not to
- add examples for JSON bodies, raw body payloads, aborting requests, and text or raw responses
- migrate the release workflow and release policy toward npm trusted publishing
- small internal TypeScript cleanup with no behavior change

## 1.0.0

Initial stable release.

Highlights:

- dependency-free runtime built on native `fetch`
- one-off `request()` and reusable `createClient()` APIs
- typed errors for configuration, network, timeout, abort, HTTP, and parse failures
- deterministic URL, header, query, and JSON request handling
- conservative opt-in retries
- constrained lifecycle hooks with explicit mutation boundaries
- ESM-only package with TypeScript types, CI validation, and package smoke checks
