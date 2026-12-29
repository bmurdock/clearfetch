import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  getPublishedIntegrity,
  verifyProvenance,
  waitForAttestationDocument,
  waitForRegistryMetadata,
} from '../scripts/verify-release.mjs'

interface MockRegistryResponse {
  status: number
  body?: unknown
}

const releaseWorkflowURL = new URL('../.github/workflows/release.yml', import.meta.url)

const lookup = {
  packageName: '@gavoryn/clearfetch',
  packageVersion: '1.0.8',
  retryDelaysMs: [0],
  sleepImpl: async () => {},
  logError: () => {},
}

test('only an explicit missing version permits a new publication', async () => {
  const absent = createRegistryHarness([{ status: 404 }])
  assert.equal(await getPublishedIntegrity({ ...lookup, fetchImpl: absent.fetch }), undefined)
  assert.equal(absent.fetchCalls(), 1)
  for (const status of [401, 403, 500, 503, 429, 200]) {
    const harness = createRegistryHarness([{ status, body: {} }, { status, body: {} }])
    await assert.rejects(getPublishedIntegrity({ ...lookup, fetchImpl: harness.fetch }))
    assert.equal(harness.fetchCalls(), [500, 503, 429].includes(status) ? 2 : 1)
  }
})

for (const [kind, body] of [
  ['invalid JSON', '{'],
  ['null', 'null'],
  ['an array', '[]'],
  ['a scalar', '"unexpected"'],
] as const) {
  test(`publication lookup stops on ${kind} even if the next response would be 404`, async () => {
    let calls = 0
    await assert.rejects(getPublishedIntegrity({
      ...lookup,
      fetchImpl: async () => ++calls === 1 ? new Response(body) : new Response(null, { status: 404 }),
    }))
    assert.equal(calls, 1)
  })
}

test('registry lookup retries connection and body read failures and requires the requested version', async () => {
  let calls = 0
  const metadata = { name: lookup.packageName, version: lookup.packageVersion, dist: { integrity: 'sha512-test' } }
  const result = await getPublishedIntegrity({
    ...lookup,
    retryDelaysMs: [0, 0],
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://registry.npmjs.org/%40gavoryn%2Fclearfetch/1.0.8')
      assert.ok(init?.signal)
      if (++calls === 1) throw new DOMException('timed out', 'TimeoutError')
      if (calls === 2) {
        return new Response(new ReadableStream({
          start(controller) { controller.error(new TypeError('connection reset')) },
        }))
      }
      return new Response(JSON.stringify(metadata))
    },
  })
  assert.equal(result, metadata.dist.integrity)
  assert.equal(calls, 3)
  const wrong = createRegistryHarness([{ status: 200, body: { ...metadata, version: 'other' } }])
  await assert.rejects(getPublishedIntegrity({ ...lookup, fetchImpl: wrong.fetch }), /unexpected package/)
  assert.equal(wrong.fetchCalls(), 1)
})

const tarballURL = 'https://registry.npmjs.org/@gavoryn/clearfetch/-/clearfetch-1.0.8.tgz'
const tarball = 'verified package bytes'
const expectedIntegrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64')
const attestationURL = 'https://registry.npmjs.org/-/npm/v1/attestations/@gavoryn%2fclearfetch@1.0.8'
const dist = {
  integrity: expectedIntegrity,
  tarball: tarballURL,
  attestations: { url: attestationURL },
}

for (const [metadataDelay, tarballDelay] of [[260_000, 0], [0, 120_000], [260_000, 120_000]] as const) {
  test(`release waits for metadata after ${metadataDelay}ms and tarball after another ${tarballDelay}ms`, async () => {
    let elapsed = 0
    let metadataReadyAt: number | undefined
    let downloads = 0
    const result = await waitForRegistryMetadata({
      packageName: lookup.packageName,
      packageVersion: lookup.packageVersion,
      logError: lookup.logError,
      expectedIntegrity,
      sleepImpl: async (ms: number) => { elapsed += ms },
      fetchImpl: async (url: string | URL) => {
        if (String(url) === tarballURL) {
          downloads++
          if (metadataReadyAt === undefined || elapsed < metadataReadyAt + tarballDelay) {
            return new Response(null, { status: 404 })
          }
          return new Response(tarball)
        }
        if (elapsed < metadataDelay) return new Response(null, { status: 404 })
        metadataReadyAt ??= elapsed
        return Response.json({ dist })
      },
    })
    assert.equal(result, dist.attestations.url)
    assert.ok(downloads >= (tarballDelay ? 2 : 1))
    assert.ok(elapsed >= metadataDelay + tarballDelay)
    assert.ok(elapsed <= metadataDelay + tarballDelay + 30_000)
  })
}

test('release retries incomplete metadata and stops when the tarball remains unavailable', async () => {
  const harness = createRegistryHarness([
    { status: 200, body: { dist: { integrity: expectedIntegrity } } },
    { status: 200, body: { dist } },
    { status: 404 },
    { status: 404 },
  ])
  await assert.rejects(
    waitForRegistryMetadata({ ...lookup, expectedIntegrity, fetchImpl: harness.fetch }),
    /npm tarball did not become ready.*404/,
  )
  assert.equal(harness.fetchCalls(), 4)
})

test('release never downloads a tarball from a different registry', async () => {
  const harness = createRegistryHarness([{
    status: 200,
    body: { dist: { ...dist, tarball: 'https://other.example/package.tgz' } },
  }])
  await assert.rejects(
    waitForRegistryMetadata({ ...lookup, expectedIntegrity, fetchImpl: harness.fetch }),
    /Unexpected npm tarball URL/,
  )
  assert.equal(harness.fetchCalls(), 1)
})

test('release rejects invalid attestation locations before sending a request', async () => {
  const harness = createRegistryHarness([{ status: 200, body: { attestations: [] } }])
  for (const url of [
    'not a URL',
    'http://registry.npmjs.org/a',
    'https://other.example/a',
    'https://registry.npmjs.org:8443/a',
    'https://user:pass@registry.npmjs.org/a',
  ]) {
    await assert.rejects(waitForAttestationDocument({
      attestationURL: url,
      fetchImpl: harness.fetch,
      retryDelaysMs: [],
    }), /(?:Invalid|Unexpected) npm attestation URL/)
  }
  assert.equal(harness.fetchCalls(), 0)
})

test('attestation readiness cannot follow a redirect to another destination', async () => {
  let calls = 0
  await assert.rejects(waitForAttestationDocument({
    attestationURL,
    retryDelaysMs: [],
    logError: () => {},
    fetchImpl: async (url, init) => {
      calls++
      if (String(url) === attestationURL && init?.redirect === 'error') {
        throw new TypeError('redirect rejected')
      }
      return Response.json({ attestations: [] })
    },
  }), /attestation did not become available/)
  assert.equal(calls, 1)
})

test('release rejects wrong tarball bytes without retrying', async () => {
  const harness = createRegistryHarness([
    { status: 200, body: { dist } },
    { status: 200, body: 'other bytes' },
  ])
  await assert.rejects(
    waitForRegistryMetadata({ ...lookup, expectedIntegrity, fetchImpl: harness.fetch }),
    /tarball integrity mismatch/,
  )
  assert.equal(harness.fetchCalls(), 2)
})

test('release metadata verification treats integrity mismatches as terminal', async () => {
  const harness = createRegistryHarness([{
    status: 200,
    body: {
      dist: {
        integrity: 'sha512-wrong',
        attestations: { url: 'https://registry.example/attestation' },
      },
    },
  }])

  await assert.rejects(
    () => waitForRegistryMetadata({
      packageName: '@gavoryn/clearfetch',
      packageVersion: '1.0.8',
      expectedIntegrity: 'sha512-expected',
      fetchImpl: harness.fetch,
      retryDelaysMs: [0, 0],
      sleepImpl: async () => {},
      logError: () => {},
    }),
    /Published integrity does not match the verified tarball/,
  )
  assert.equal(harness.fetchCalls(), 1)
})

test('release polling fetches forward deadline signals and observe expiration', { timeout: 2_000 }, async () => {
  for (const phase of ['metadata', 'attestation'] as const) {
    const controller = new AbortController()
    const reason = new DOMException('deadline expired', 'TimeoutError')
    const requestedTimeouts: number[] = []
    let aborts = 0
    const options = {
      fetchImpl: async (_input: string | URL, init?: RequestInit) => {
        assert.equal(init?.signal, controller.signal)
        return new Promise<Response>((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => {
            aborts += 1
            reject(controller.signal.reason)
          }, { once: true })
          queueMicrotask(() => controller.abort(reason))
        })
      },
      retryDelaysMs: [],
      createTimeoutSignal: (timeoutMs: number) => {
        requestedTimeouts.push(timeoutMs)
        return controller.signal
      },
      logError: () => {},
    }

    await assert.rejects(
      phase === 'metadata'
        ? waitForRegistryMetadata({
            ...options,
            packageName: '@gavoryn/clearfetch',
            packageVersion: '1.0.8',
            expectedIntegrity: 'sha512-expected',
          })
        : waitForAttestationDocument({
            ...options,
            attestationURL,
          }),
      phase === 'metadata'
        ? /npm metadata did not become ready: deadline expired/
        : /npm attestation did not become available/,
    )
    assert.deepEqual(requestedTimeouts, [5_000])
    assert.equal(aborts, 1)
  }
})

test('release attestation verification retries transient propagation gaps', async () => {
  const harness = createRegistryHarness([
    { status: 404 },
    { status: 200, body: { attestations: [] } },
  ])

  const result = await waitForAttestationDocument({
    attestationURL,
    fetchImpl: harness.fetch,
    retryDelaysMs: [0],
    sleepImpl: async () => {},
    logError: () => {},
  })

  assert.deepEqual(result, { attestations: [] })
  assert.equal(harness.fetchCalls(), 2)
})

test('release attestation verification retries successful responses with failed body reads', async () => {
  let fetchCalls = 0
  const delays: number[] = []
  const document = { attestations: [] }

  const result = await waitForAttestationDocument({
    attestationURL,
    fetchImpl: async () => {
      fetchCalls += 1
      if (fetchCalls === 1) {
        return new Response(new ReadableStream({
          start(controller) {
            controller.error(new TypeError('response body connection reset'))
          },
        }))
      }
      return new Response(JSON.stringify(document))
    },
    retryDelaysMs: [17],
    sleepImpl: async (delay) => { delays.push(delay) },
    logError: () => {},
  })

  assert.deepEqual(result, document)
  assert.equal(fetchCalls, 2)
  assert.deepEqual(delays, [17])
})

test('release attestation body failures stop when the retry budget is exhausted', async () => {
  let fetchCalls = 0
  const delays: number[] = []

  await assert.rejects(
    () => waitForAttestationDocument({
      attestationURL,
      fetchImpl: async () => {
        fetchCalls += 1
        return new Response(new ReadableStream({
          start(controller) {
            controller.error(new DOMException('body read timed out', 'TimeoutError'))
          },
        }))
      },
      retryDelaysMs: [11, 23],
      sleepImpl: async (delay) => { delays.push(delay) },
      logError: () => {},
    }),
    /npm attestation did not become available/,
  )

  assert.equal(fetchCalls, 3)
  assert.deepEqual(delays, [11, 23])
})

test('release provenance verification binds artifact, workflow, tag, and commit', () => {
  const inputs = createProvenanceInputs()

  assert.doesNotThrow(() => verifyProvenance(inputs))
  for (const [overrides, message] of [
    [{ packageIntegrity: 'sha512-d3Jvbmc=' }, /SLSA subject does not match/],
    [{ packageName: '@other/package' }, /verified package/],
    [{ packageVersion: '9.9.9' }, /verified package/],
    [{ githubRepository: 'other/repository' }, /expected release workflow/],
    [{ tagName: 'v9.9.9' }, /expected release workflow/],
    [{ githubSha: 'wrong-commit' }, /release commit/],
  ] as const) {
    assert.throws(() => verifyProvenance({ ...inputs, ...overrides }), message)
  }
  assert.throws(
    () => verifyProvenance(createProvenanceInputs({ workflowPath: '.github/workflows/other.yml' })),
    /expected release workflow/,
  )
  assert.throws(
    () => verifyProvenance(createProvenanceInputs({ eventName: 'workflow_dispatch' })),
    /not produced by a tag push/,
  )
})

test('only the verified npm bundle establishes release identity', () => {
  const correct = createProvenanceInputs()
  const wrong = createProvenanceInputs({ workflowPath: 'other.yml' })
  const document = { attestations: correct.auditReport.verified[0]!.attestationBundles }
  assert.throws(() => verifyProvenance({ ...wrong, ...{ document } }), /expected release workflow/)
  for (const auditReport of [
    document,
    { ...correct.auditReport, invalid: [{}] },
    { ...correct.auditReport, missing: [{}] },
    { ...correct.auditReport, verified: [] },
    { ...correct.auditReport, verified: [{ ...correct.auditReport.verified[0], attestationBundles: [] }] },
  ]) {
    assert.throws(() => verifyProvenance({ ...correct, auditReport }))
  }
})

test('release verification rejects conflicting SLSA bundles in either order', () => {
  const inputs = createProvenanceInputs()
  const other = createProvenanceInputs({ workflowPath: '.github/workflows/other.yml' })
  const bundles = inputs.auditReport.verified[0]!.attestationBundles
  bundles.push(...other.auditReport.verified[0]!.attestationBundles)
  assert.throws(() => verifyProvenance(inputs), /exactly one verified SLSA/)
  bundles.reverse()
  assert.throws(() => verifyProvenance(inputs), /exactly one verified SLSA/)
})

test('release verification allows other predicates alongside one SLSA bundle', () => {
  const inputs = createProvenanceInputs()
  const bundles = inputs.auditReport.verified[0]!.attestationBundles
  bundles.unshift({ ...bundles[0]!, predicateType: 'https://example.com/other' })
  assert.doesNotThrow(() => verifyProvenance(inputs))
})

test('release notes select one exact changelog entry and link to the tagged guide', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'clearfetch-notes-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ version: '5.1.0' }))
  const script = fileURLToPath(new URL('../scripts/verify-release.mjs', import.meta.url))
  const generate = async (changelog: string) => {
    await writeFile(join(cwd, 'CHANGELOG.md'), changelog)
    return spawnSync(process.execPath, [script, 'release-notes'], {
      cwd, encoding: 'utf8', env: { GITHUB_REPOSITORY: 'owner/clearfetch' },
    })
  }
  const entry = '## 5.1.0\n\n### Added\n\n- See [usage](./README.md#usage).\n- Preserve `$HOME`.\n'
  const result = await generate(('## Unreleased\n- Later\n' + entry + '## 5.0.0\n- Older').replaceAll('\n', '\r\n'))
  assert.equal(result.status, 0, result.stderr)
  const output = result.stdout.trim()
  assert.match(output, /^notes_json=.+$/)
  const notes = JSON.parse(output.slice('notes_json='.length)) as string
  assert.ok(notes.includes('[usage](https://github.com/owner/clearfetch/blob/v5.1.0/README.md#usage)'))
  assert.ok(notes.includes('https://github.com/owner/clearfetch/blob/v5.1.0/MIGRATION.md'))
  assert.ok(notes.includes('Preserve `$HOME`.'))
  assert.doesNotMatch(notes, /Later|Older|Unreleased/)
  for (const invalid of ['## 5.1.01\n- Wrong', '## 5.1.0\n\n## 5.0.0\n- Older', entry + entry]) {
    const failure = await generate(invalid)
    assert.notEqual(failure.status, 0)
    assert.match(failure.stderr, /changelog entry/)
  }
})

test('GitHub Release requires verified notes and a successful publish job', async () => {
  const workflow = (await readFile(releaseWorkflowURL, 'utf8')).replaceAll('\r\n', '\n')
  const release = workflow.match(/^  github-release:\s*\n((?:    .*\n|\n)+)/m)?.[1]
  assert.ok(release)
  assert.match(release, /^    needs: \[verify-release, publish\]\s*$/m)
  assert.match(release, /^    if: github\.event_name == 'push'\s*$/m)
  assert.match(workflow, /node scripts\/verify-release\.mjs release-notes >> "\$GITHUB_OUTPUT"/)
  assert.match(release, /fromJSON\(needs\.verify-release\.outputs\.notes_json\)/)
  assert.doesNotMatch(workflow, /^ +npm view .*\|\| true/m)
})

function releaseStepScript(job: string, marker: string): string {
  const step = job.split(/^      - /m).find(part => part.includes(marker))
  assert.ok(step)
  assert.doesNotMatch(step, /^        (?:if:|continue-on-error: true)/m)
  const block = step.match(/^        run: \|\n((?:          .*\n|\n)+)/m)?.[1]
  assert.ok(block)
  return block.replace(/^          /gm, '')
}

test('GitHub Release creates or verifies the tagged release without contacting GitHub', {
  skip: process.platform === 'win32' && 'The release job runs under Bash on Linux',
}, async (t) => {
  const workflow = (await readFile(releaseWorkflowURL, 'utf8')).replaceAll('\r\n', '\n')
  const release = workflow.match(/^  github-release:\s*\n((?:    .*\n|\n)+)/m)?.[1]
  assert.ok(release)
  const script = releaseStepScript(release, 'gh release view')
  const stubs = await readFile(new URL('./helpers/github-release-fixture.sh', import.meta.url), 'utf8')
  const cwd = await mkdtemp(join(tmpdir(), 'clearfetch-release-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const tag = 'v5.1.0'
  const notes = '### Added\n\n- Preserve `$HOME`, "quotes" and %0A.\n--another-line\n'

  const published = { tagName: tag, name: tag, isDraft: false, isPrerelease: false, url: 'https://example.test/release' }
  const missing = /Missing verified release notes/
  const invalid = /published, non-prerelease/
  for (const { scenario, input, existing, error } of [
    { scenario: 'create', input: notes },
    { scenario: 'missing notes', error: missing },
    { scenario: 'empty notes', input: '', error: missing },
    { scenario: 'published', input: notes, existing: published },
    { scenario: 'draft', input: notes, existing: { ...published, isDraft: true }, error: invalid },
    { scenario: 'prerelease', input: notes, existing: { ...published, isPrerelease: true }, error: invalid },
  ]) {
    await t.test(scenario, () => {
      const result = spawnSync('/bin/bash', ['-e', '-c', stubs + '\n' + script], {
        cwd,
        encoding: 'utf8',
        timeout: 5_000,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        env: {
          PATH: '',
          NODE_EXE: process.execPath,
          TAG_NAME: tag,
          RELEASE_NOTES: input,
          EXISTING_RELEASE: JSON.stringify(existing),
        },
      })
      assert.ifError(result.error)
      const calls = result.output[3]?.split('\0')
      assert.ok(calls)
      assert.deepEqual(calls.slice(0, 4), ['release', 'view', tag, '--json'])
      const fields = calls[4]?.split(',')
      assert.ok(fields?.includes('isDraft') && fields.includes('isPrerelease'))
      const create = ['release', 'create', tag, '--title', tag, '--notes', notes, '--generate-notes', '--verify-tag']
      assert.deepEqual(calls.slice(5), scenario === 'create' ? [...create, ''] : [''])
      assert.equal(result.status, error ? 1 : 0, result.stderr)
      if (error) assert.match(result.stderr, error)
    })
  }
})

test('publish runs provenance verification and propagates a failed audit', {
  skip: process.platform === 'win32' && 'The release job runs under Bash on Linux',
}, async (t) => {
  const workflow = (await readFile(releaseWorkflowURL, 'utf8')).replaceAll('\r\n', '\n')
  const publish = workflow.match(/^  publish:\n((?:    .*\n|\n)+)/m)?.[1]
  assert.ok(publish)
  assert.match(publish, /^    if: github\.event_name == 'push'\s*$/m)
  assert.doesNotMatch(publish, /^    continue-on-error: true/m)
  const script = releaseStepScript(publish, 'verify-release.mjs publication-state')
  const start = script.indexOf('\nexport PACKAGE_NAME PACKAGE_VERSION\n')
  assert.notEqual(start, -1)

  // Run the actual job after artifact validation. Only the final verifier runs
  // real Node code. The shell has no npm, credentials or network commands.
  const stubs = await readFile(new URL('./helpers/publish-fixture.sh', import.meta.url), 'utf8')
  for (const scenario of ['success', 'failed audit', 'wrong workflow']) {
    const fixture = scenario === 'wrong workflow'
      ? createProvenanceInputs({ workflowPath: 'wrong.yml' })
      : createProvenanceInputs()
    const cwd = await mkdtemp(join(tmpdir(), 'clearfetch-publish-'))
    t.after(() => rm(cwd, { recursive: true, force: true }))
    const result = spawnSync('/bin/bash', ['-e', '-c', stubs + script.slice(start)], {
      cwd,
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        PATH: '',
        NODE_EXE: process.execPath,
        VERIFY_SCRIPT: fileURLToPath(new URL('../scripts/verify-release.mjs', import.meta.url)),
        TARBALL: 'fixture.tgz',
        ACTUAL_INTEGRITY: fixture.packageIntegrity,
        PACKAGE_NAME: fixture.packageName,
        PACKAGE_VERSION: fixture.packageVersion,
        TAG_NAME: fixture.tagName,
        GITHUB_REPOSITORY: fixture.githubRepository,
        GITHUB_SHA: fixture.githubSha,
        AUDIT_REPORT: JSON.stringify(fixture.auditReport),
        AUDIT_STATUS: scenario === 'failed audit' ? '1' : '0',
      },
    })
    assert.ifError(result.error)
    const steps = ['publication-state', 'publish', 'registry-metadata', 'audit']
    if (scenario === 'failed audit') {
      assert.equal(result.status, 1)
      assert.deepEqual(result.stderr.trim().split('\n'), steps)
      continue
    }
    assert.deepEqual(result.stderr.split('\n').slice(0, 5), [...steps, 'attestation'])
    if (scenario === 'success') {
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /npm provenance matches/)
    } else {
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /expected release workflow/)
    }
  }
})

function createRegistryHarness(responses: MockRegistryResponse[]) {
  let calls = 0
  return {
    fetch: async () => {
      const mock = responses[calls]
      calls += 1
      if (mock === undefined) {
        throw new Error('unexpected registry request')
      }
      return new Response(JSON.stringify(mock.body), { status: mock.status })
    },
    fetchCalls: () => calls,
  }
}

function createProvenanceInputs({
  workflowPath = '.github/workflows/release.yml',
  eventName = 'push',
} = {}) {
  const packageName = '@gavoryn/clearfetch'
  const packageVersion = '1.0.8'
  const githubRepository = 'bmurdock/clearfetch'
  const githubSha = 'abc123'
  const tagName = 'v1.0.8'
  const digestBytes = Buffer.from('verified artifact')
  const packageIntegrity = `sha512-${digestBytes.toString('base64')}`
  const expectedRepository = `https://github.com/${githubRepository}`
  const expectedRef = `refs/tags/${tagName}`
  const statement = {
    predicateType: 'https://slsa.dev/provenance/v1',
    subject: [{
      name: 'pkg:npm/%40gavoryn/clearfetch@1.0.8',
      digest: { sha512: digestBytes.toString('hex') },
    }],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: {
            repository: expectedRepository,
            path: workflowPath,
            ref: expectedRef,
          },
        },
        resolvedDependencies: [{
          uri: `git+${expectedRepository}@${expectedRef}`,
          digest: { gitCommit: githubSha },
        }],
        internalParameters: {
          github: { event_name: eventName },
        },
      },
    },
  }

  return {
    auditReport: {
      invalid: [],
      missing: [],
      verified: [{
        name: packageName,
        version: packageVersion,
        attestationBundles: [{
          predicateType: statement.predicateType,
          bundle: {
            dsseEnvelope: {
              payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
              signatures: [{ sig: 'fixture' }],
            },
          },
        }],
      }],
    },
    packageIntegrity,
    packageName,
    packageVersion,
    githubRepository,
    githubSha,
    tagName,
  }
}
