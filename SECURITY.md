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

For a client with a `baseURL`, clearfetch scopes its built-in sensitive headers
to that client's origin on the final request passed to fetch. In 3.0.0,
changing the origin with `extend()` carries the parent's header defaults to
the child. Use separate clients for separate authenticated services. Version
4.0.0 drops inherited sensitive header defaults across origins.
Authentication hooks still run on child clients. Native fetch handles
redirects and browser-managed credentials. Applications own destination
validation and the handling of custom credential headers. See
[extended client defaults](./README.md#extended-client-defaults).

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
