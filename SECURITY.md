# Security Policy

## Supported runtimes

Package compatibility starts at Node.js `18.x`, as declared in `package.json`.
Security support covers these environments:

- upstream-supported Node.js release lines
- modern browsers with native `fetch`, `Request`, `Response`, `Headers`, `URL`, and `AbortController`

See the [official Node.js release status](https://nodejs.org/en/about/previous-releases)
for the current lifecycle. Vulnerabilities caused by EOL Node.js releases,
legacy runtimes, polyfill-driven environments, and unsupported platform shims
are out of scope.

## Reporting a vulnerability

Please do not open a public GitHub issue for a suspected security vulnerability.

Instead, use GitHub's private vulnerability reporting for this repository:

1. Open the repository on GitHub.
2. Go to the `Security` tab.
3. Use the private vulnerability reporting flow to submit the report.

Please include:

- a short description of the issue
- the affected versions or commit range if known
- reproduction details or a proof of concept
- any suggested remediation if available

## Disclosure policy

The goal is coordinated disclosure:

- acknowledge receipt promptly
- confirm severity and impact
- prepare and validate a fix before public disclosure when feasible
- publish remediation guidance once a fix or mitigation is ready

## Security posture

This package is intentionally designed to reduce attack surface:

- zero runtime dependencies
- no lifecycle scripts
- no built-in telemetry
- no hidden network behavior beyond the caller's request
- a narrow public API and explicit runtime support policy

These choices reduce risk, but they do not eliminate the need for careful review, secure release practices, and responsible disclosure.

### Credentials, redirects and logging

For clients with a `baseURL`, clearfetch checks the destination after hooks
run and removes built-in sensitive headers on a different origin. Extensions
that switch an established origin drop inherited sensitive header defaults.
Inherited authentication hooks still run. Use a separate client for each
authenticated service.

This check covers only the request handed to native fetch. With the default
`redirect: 'follow'`, API keys such as `X-API-Key` and `Api-Key` can reach a
different origin on a redirect. Set `redirect: 'error'` to reject redirects
before the next hop. This blocks same-origin redirects too. Requests and
extensions can override that default, so keep control of the options you pass.
Versions through 5.0.0 do not expose redirect blocking. For those versions,
use native fetch with `redirect: 'error'` when blocking is required.

Validate the original destination and any hook replacements. Applications
own custom credential headers. Browsers manage their own credentials.
See [credentials and redirects](./README.md#credentials-and-redirects).

Log selected metadata such as HTTP status and attempt count. Whole errors,
causes and diagnostic bodies can reveal credentials, query values or private
response data. `redactHeaders()` only sanitizes a copy of the supplied headers.
Specify additional sensitive header names for your application.

### Development and publication

The development and release path adds several supply-chain controls without
changing the consumer package:

- every locked package must resolve from the public npm registry with SHA-512 integrity
- CI installs dependencies with lifecycle scripts disabled
- package metadata checks reject additional export paths, npm install, preparation, packaging, publication, version and dependency-change hooks, and pre/post hooks for declared scripts
- the minimum supported TypeScript compiler is an exact lockfile dependency, not a dynamically downloaded tool
- dependency advisories, registry signatures, and attestations are checked in CI, on a weekly schedule, and before release
- GitHub Actions are pinned to full commit SHAs and checkout credentials are not persisted
- release verification hands one smoke-tested tarball to an OIDC-authenticated publish job with read-only repository access and verifies the registry provenance identifies the expected workflow, tag, and commit
- npm publication authority and GitHub Release write authority are held by separate jobs

The release verifier restricts metadata, tarball and attestation readiness
requests to the public npm registry over HTTPS with redirects disabled.
Only the successful signature audit's verified bundle supplies provenance
evidence. The readiness probe checks availability.

These controls limit opportunities to execute or replace unreviewed tooling.
They do not prove that reviewed source is benign: integrity verifies bytes,
signatures verify registry identity, provenance binds a published artifact to a
workflow, and audits cover only known advisories. Maintainers must still review
dependency, lockfile, workflow, and release-policy changes as security-sensitive
code.

The npm trusted-publisher configuration is an external prerequisite. Maintainers
must verify it in npm settings as described in [the release policy](./RELEASE.md).
