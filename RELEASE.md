# Release Policy

## Release flow

Releases should be cut only from `main` after CI is green.

Expected flow:

1. Prepare the version with `npm version X.Y.Z --no-git-tag-version` and promote the matching changelog entry out of `Unreleased`.
2. Merge reviewed changes into `main`.
3. Confirm `CI` and dependency review checks are passing, including the package guardrails.
4. Optionally run the `Release` workflow manually to exercise the non-publishing dry-run path.
5. Fast-forward local `main` to `origin/main`. Create the annotated `vX.Y.Z`
   tag on the verified release commit from the merged pull request.
6. Push the tag to GitHub.
7. Let the `Release` workflow verify and upload one exact tarball, publish that artifact to npm, and create or verify the matching GitHub Release record.
8. Confirm npm and GitHub Releases show the same current version, and check the consumer notes and migration link.

## Compatibility and release notes

Before choosing a version, compare public declarations and behavior with the
previous published package. Include working examples from existing consumers
when available. Group incompatible changes into a planned major release.
Keep compatible fixes and opt-in features together when practical.

Maintain a single `## Unreleased` section in `CHANGELOG.md` while work is in
progress. During release preparation, promote it to `## X.Y.Z` and update
`MIGRATION.md` with any caller actions. Keep the heading on its own line.
The verification job requires exactly one nonempty entry matching
`package.json`. Preview the matching entry from the prepared checkout with
`GITHUB_REPOSITORY=bmurdock/clearfetch node scripts/verify-release.mjs release-notes`.

The read-only job rewrites Markdown links whose targets start with `./`
to point to files at the release tag and appends the tagged migration
guide. It supplies the Markdown as a JSON
string in a job output. After successful publication, the release job passes
those notes as a quoted argument ahead of the generated change list. Reruns
verify existing releases without rewriting their descriptions.

### Earlier migration links

These references supplement the original generated release notes. Use them
when helping consumers upgrade. Published records remain unchanged.

| Version | Upgrade guidance |
| --- | --- |
| 3.0.0 | [Scope credentials to the base origin and review readonly query metadata](https://github.com/bmurdock/clearfetch/blob/v3.0.0/MIGRATION.md#migrate-from-2x-to-300) |
| 4.0.0 | [Review inherited credentials when changing a client's base origin](https://github.com/bmurdock/clearfetch/blob/v4.0.0/MIGRATION.md#migrate-from-3x-to-400) |
| 5.0.0 | [Prepare uploads before hooks and review error observers](https://github.com/bmurdock/clearfetch/blob/v5.0.0/MIGRATION.md#migrate-from-4x-to-500) |

## Publication and verification

Before publication, the dry-run and publish jobs look up the exact name and
version in the public npm registry. Only a 404 permits a new publication.
Transient failures use bounded retries. Authentication errors, malformed
metadata, exhausted retries and mismatched bytes stop the release.

After publication, the workflow allows up to six minutes of retry delays for
version metadata and another six minutes for the tarball to become available.
Each request has a separate five-second timeout. The workflow checks both
registry integrity and the downloaded tarball against the verified artifact
before installing the package. An integrity mismatch stops the release.
Metadata, tarball and attestation readiness requests use HTTPS on
`registry.npmjs.org` and reject redirects. The verifier rejects credentials
and other origins in registry-supplied download URLs before issuing a request
to those URLs. The attestation probe establishes availability only.
The publish job requires npm 11.12.0 or newer for
`npm audit signatures --json --include-attestations`. It checks the signed
subject, workflow, tag and commit in the matching package's verified bundle
from that successful audit. Missing, invalid or ambiguous audit evidence
stops the release before GitHub Release creation.

Local `npm publish` should not be used for normal releases.

The tag must match the package version exactly, for example package version
`1.2.3` must be released from tag `v1.2.3`. If a workflow rerun finds that exact
package version already published, it requires npm `dist.integrity` to match the
verified tarball byte-for-byte before it skips publishing and continues to the
GitHub Release record.

Before publishing, the workflow also verifies that the release tag is annotated
and that its commit is reachable from `origin/main`.

Post-release verification (replace `X.Y.Z` with the release version):

```bash
npm view @gavoryn/clearfetch@X.Y.Z version dist.integrity --json --registry=https://registry.npmjs.org
gh release view vX.Y.Z --json tagName,name,isDraft,isPrerelease,url
```

Compare registry integrity with the exact verified tarball and confirm the
Release workflow verified provenance for the expected workflow, tag, and commit.
Checking `latest` alone does not establish the identity of a particular release.

## Recovery

If validation fails before publication, fix the release candidate and repeat the
affected checks before tagging. Do not publish from a local machine to bypass
a failed workflow.

If npm publication succeeds but verification or GitHub Release creation fails,
inspect the failing job and exact-version registry state first. Rerun the failed
workflow jobs for the same tag and commit; the workflow checks artifact integrity
before accepting an existing publication. Stop on an integrity or provenance
mismatch. Never move the tag or replace a published version. A source correction
after publication requires a new version.

## Release dry-run

The `Release` workflow supports a manual, non-publishing validation path through
GitHub Actions `workflow_dispatch`.

That dry-run path should verify:

- lockfile validation before a lifecycle-script-free install
- preparation of the versioned consumer notes and migration link
- lint, unit and Node HTTP tests, browser-like tests, build, benchmark smoke, and TypeScript 5.0, 6.0, and 7.x declaration checks
- dependency advisory, registry-signature, and attestation checks
- root-only exports, built entry points, no runtime dependencies and no npm lifecycle hooks with `npm run check:package-metadata`
- packed artifact behavior with `npm run check:pack-smoke -- --retain`
- exact-artifact publishability with `npm run check:publish-dry-run -- release-artifact/gavoryn-clearfetch-X.Y.Z.tgz`, with `X.Y.Z` replaced by the candidate version, which uses the public npm registry explicitly, dry-runs unpublished versions, and compares byte integrity for an existing version
- upload of the verified tarball as a short-lived immutable workflow artifact

Manual dispatch never runs either privileged job. Tag-triggered publication
downloads the artifact by its immutable artifact ID, verifies its SHA-512
integrity again, compares the same integrity with npm after publication, and
requires verified SLSA provenance for the expected repository, workflow, tag,
and commit.

Use the dry-run path before relying on a first release or after making workflow
changes that affect packaging or publishing.

Before the first local real-browser test, install Chromium with
`node node_modules/playwright/cli.js install chromium` after installing dependencies.

Before committing release preparation, run the local confidence bundle:

```bash
npm run check:lockfile
npm ci --ignore-scripts --no-audit --registry=https://registry.npmjs.org
npm run lint
npm test
npm run test:node-integration
npm run benchmark:smoke
npm run test:browser-like
npm run test:browser-real
npm run test:types-compat
npm run build
npm run check:dependency-audit
npm run check:dependency-signatures
npm run check:package-metadata
npm run check:pack-smoke -- --retain
release_version=$(node -p "require('./package.json').version")
npm run check:publish-dry-run -- "release-artifact/gavoryn-clearfetch-${release_version}.tgz"
git diff --check
```

The pack smoke check creates its scratch tarball in a temporary directory.
With `--retain`, it copies the verified tarball into `release-artifact/`.
Use the exact candidate filename when retained artifacts from older versions
exist. A wildcard can select the wrong tarball; the identity check then fails.
Retention preserves existing artifacts and fails if the candidate filename
already exists. Move the existing candidate to an archive location before
retaining another build of the same version.

## Repository protections

The repository should enforce the following protections on `main` and any future release-bearing branches:

- require pull requests before merging
- require every current `CI` job context: `workflow-lint`, `verify (18)`,
  `verify (20)`, `verify (22)`, `verify (24)`, `verify (26)`, `browser-like`,
  `browser-real`, `windows-pack-smoke`, and `package-guardrails`
- require the `dependency-review` workflow context for pull requests
- block force pushes
- block branch deletion
- require full commit SHA pins for GitHub Actions
- restrict Actions to the GitHub-owned actions in use plus the pinned workflow linter
- enable secret push protection; enable validity checks and non-provider patterns when the repository plan supports them
- keep published releases immutable
- keep GitHub private vulnerability reporting enabled
- keep the `npm` environment and npm trusted publisher configuration aligned with `.github/workflows/release.yml`
- restrict the `npm` environment to release tags matching `v*`

Update the required-context list whenever a CI matrix entry or job name
changes. A check that runs and passes but is not required does not protect
`main` from a merge that omits that evidence.

## Tag policy

Release tags must be annotated. Sign them when practical.

If signed tags are not yet mandatory for every maintainer environment, they should still be treated as the target policy for official releases.

## npm account and trusted publishing requirements

The npm account used to administer the package should require 2FA.

Publishing from CI should use npm trusted publishing through GitHub Actions OIDC, not a long-lived write token.

The npm package settings for `@gavoryn/clearfetch` should define a trusted publisher with:

- organization or user: `bmurdock`
- repository: `clearfetch`
- workflow filename: `release.yml`
- environment name: `npm`
- allowed action: `npm publish`

When npm package administration is available, maintainers should also disable
traditional publish tokens. Staged publishing with a separate 2FA approval is a
strong additional option, but it must be adopted together with a deliberate
workflow change to `npm stage publish`; enabling it only in npm settings would
break the current release path.

## GitHub Actions configuration

The release workflow assumes:

- GitHub Actions is enabled for the repository
- an environment named `npm` exists
- the npm package has a matching trusted publisher configured on npmjs.com
- maintainers review changes to workflow files with the same care as runtime code

The release workflow separates authority across three jobs:

- `verify-release` has read-only repository access, disables dependency lifecycle scripts and caching, runs lint, unit tests, Node HTTP integration, browser-like tests, benchmark smoke, declaration compatibility, build, package, and dependency checks, and uploads the exact smoke-tested tarball
- `publish` has read-only repository access to the checked-in release-verification
  script, installs no repository development dependencies, and receives
  `contents: read` plus `id-token: write`; it downloads, re-verifies, and
  publishes the exact tarball, then verifies npm signatures and the expected
  provenance identity
- `github-release` receives only `contents: write` and creates or verifies the GitHub Release after npm publication succeeds

Real-Chromium coverage runs in `CI` and is a prerequisite for release; it is
not repeated by the tag-triggered verification job.

No job holds both npm publication authority and repository-write authority.
When trusted publishing is configured, npm binds provenance to the public
repository and workflow identity. Because tarball publication may omit npm
`gitHead`, release reruns use `dist.integrity` for byte identity and provenance
for the source-workflow association.

## Runtime and security expectations

The release process must preserve the package’s public claims:

- no runtime dependencies
- no lifecycle scripts
- no built-in telemetry
- no hidden network behavior beyond the caller's request
- package compatibility starting at Node.js `18+`, with security support limited to upstream-supported Node.js release lines
- modern browsers with the native web platform APIs documented in `README.md`
- strict browser-type checks with TypeScript 5.0, 6 and 7, and Node-only checks
  with TypeScript 6 and 7 using the locked Node declarations
