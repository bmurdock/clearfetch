# Contributing

Thanks for the interest in improving `clearfetch`.

## Before opening a pull request

- read [PURPOSE.md](./PURPOSE.md) and [DESIGN.md](./DESIGN.md)
- keep the package small, explicit, and dependency-free at runtime
- avoid adding features that broaden scope without a clear payoff
- open an issue first for non-trivial changes

## Testing strategy

Start with a failure a caller could observe. Use [PURPOSE.md](./PURPOSE.md)
to check scope and [DESIGN.md](./DESIGN.md) to establish the contract. Compare
it with the public examples, types and existing tests. If they disagree,
resolve the intended behavior before changing an assertion. Record any
compatibility impact in the changelog and migration guide.

Use the smallest check that can distinguish the intended result from a
plausible failure. Prefer the public API for lifecycle behavior. Add a second
layer when it can catch a different failure.

| Risk | Evidence to collect |
|---|---|
| Invalid input or misplaced credentials | Inspect the final native request after hooks. For rejected input, verify that fetch never ran. Use only dummy markers and two loopback servers to check that a blocked redirect destination receives no request. |
| Caller reuse changes an upload | Mutate the input immediately after the call and compare hook views and server bytes with native Fetch. Include single attempts, excluded methods and retries. |
| A retry sends different data or repeats a write | Control successive failures and recovery. Assert the attempt count, payloads and terminal observations. Check that caller-owned data survives. |
| Cancellation leaves work running | Control the point of cancellation. Check the error and cause, absence of later attempts, and cleanup. Use the local HTTP suite for native streams, sockets and garbage collection. |
| A platform value fails across realms | Use browser-like tests for fast feedback and Chromium for native iframe values. State which environment ran. |
| A consumer loses an API or receives a broken package | Check positive and rejected type examples, then import the packed artifact in an isolated consumer. Exercise the compiler range for declaration changes. |
| Release checks accept the wrong evidence | Feed incomplete, conflicting and eventually available responses to the real verifier. Run the workflow shell steps with local command stubs and check their arguments and exit status. Local fixtures cannot establish publication or hosted permissions. |

Use focused unit tests for rules such as retry eligibility or query encoding.
For behavior changes, demonstrate the regression before the fix when practical.
During refactoring, keep checks for the observable guarantees and identify the
surviving check when replacing a regression test. Avoid assertions about
private call order unless that order has an observable consequence.

Prefer native APIs, the Node test runner and existing helpers. Use controlled
promises and injected clocks where available. Keep network tests local and
bound waits for failure. Register cleanup before waiting for startup. On
timeout, close browsers even if they launch late and stop child processes
and their descendants before removing temporary fixtures.

Benchmark smoke tests verify the harness. Compare
performance with representative workloads under matching conditions before
claiming a speedup.

In review, identify the risk, the check that would catch it, the result and
any limits on that evidence. A passing test count alone cannot establish
which failure paths were covered.

## Development

Use `npm run test:fast` during development to skip the packaging fixtures.
Run the full `npm test` suite before opening a pull request. CI and release
verification always include the packaging fixtures.

The packed consumer checks TypeScript 5.0, 6 and 7 with browser libraries.
It separately checks 6 and 7 with ES2022 and the locked Node types only.
Node-only 5.0 is unverified because those Node types require a newer compiler.
Keep declaration checking enabled in both configurations, and include invalid
input examples so a missing type cannot silently weaken checks.

- `npm run check:lockfile` before installing dependencies
- `npm ci --ignore-scripts --no-audit --registry=https://registry.npmjs.org`
- `npm run lint`
- `npm test`
- `npm run test:node-integration`
- `npm run benchmark:smoke`
- `npm run test:browser-like`
- `node node_modules/playwright/cli.js install chromium` once before the first real-browser test
- `npm run test:browser-real`
- `npm run test:types-compat`
- `npm run build`
- `npm run check:package-metadata`
- `npm run check:pack-smoke`
- for release-path changes, retain the artifact with `npm run check:pack-smoke -- --retain`,
  then pass that exact reported tarball path to `npm run check:publish-dry-run -- <tarball>`

The publish dry-run checks an unpublished version or compares the retained
artifact with an existing publication. Use `npm run check:publish-dry-run -- --allow-existing`
only for non-publishing validation that intentionally skips that comparison.
See [the release policy](./RELEASE.md) for the complete release-confidence bundle.

For dependency or lockfile changes, also run:

- `npm run check:dependency-audit`
- `npm run check:dependency-signatures`

Do not add a lockfile source outside the public npm registry or a new package
with an install script without an explicit security review. The automated
lockfile check deliberately fails those changes.

Changes should keep the public API, docs, tests, and runtime behavior aligned.

## Pull requests

- make the scope narrow and intentional
- include tests for behavior changes
- update docs when public behavior changes
- link the relevant issue when possible

## Security

Do not open public issues for suspected vulnerabilities. Follow [SECURITY.md](./SECURITY.md) instead.
