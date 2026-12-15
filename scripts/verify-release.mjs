import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const REQUEST_TIMEOUT_MS = 5_000
const TRANSIENT_STATUSES = new Set([404, 408, 425, 429, 500, 502, 503, 504])

class TerminalRegistryError extends Error {}
class TerminalAttestationError extends Error {}

export function getPublishedIntegrity(options) {
  return pollRegistry(options, 'before')
}

export function waitForRegistryMetadata(options) {
  return pollRegistry(options, 'after')
}

function parsePublishedIntegrity(body, packageName, packageVersion) {
  let metadata
  try {
    metadata = JSON.parse(body)
  } catch (cause) {
    throw new TerminalRegistryError('Malformed npm registry metadata', { cause })
  }
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new TerminalRegistryError('Malformed npm registry metadata')
  }
  if (metadata.name !== packageName || metadata.version !== packageVersion) {
    throw new TerminalRegistryError('npm registry returned an unexpected package or version')
  }
  const integrity = metadata.dist?.integrity
  if (typeof integrity !== 'string' || !integrity.startsWith('sha512-') || integrity.length === 7) {
    throw new TerminalRegistryError('Published package has no SHA-512 integrity')
  }
  return integrity
}

async function pollRegistry({
  packageName,
  packageVersion,
  expectedIntegrity,
  fetchImpl = fetch,
  retryDelaysMs = [1_000, 2_000, 4_000, 8_000, 8_000, 8_000, 8_000],
  sleepImpl = sleep,
  createTimeoutSignal = (timeoutMs) => AbortSignal.timeout(timeoutMs),
  logError = console.error,
}, phase) {
  const registryURL = new URL(
    `${encodeURIComponent(packageName)}/${encodeURIComponent(packageVersion)}`,
    'https://registry.npmjs.org/',
  )
  let lastTransientFailure = 'registry metadata was not available'

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      const response = await fetchImpl(registryURL, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: createTimeoutSignal(REQUEST_TIMEOUT_MS),
      })

      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        if (phase === 'before' && response.status === 404) return undefined
        if (!TRANSIENT_STATUSES.has(response.status)) {
          throw new TerminalRegistryError(
            `npm registry metadata request failed with ${response.status}`,
          )
        }
        lastTransientFailure = `npm registry returned ${response.status}`
      } else if (phase === 'before') {
        // A failed body read can be retried. A complete but malformed response must stop publication.
        return parsePublishedIntegrity(await response.text(), packageName, packageVersion)
      } else {
        const metadata = await response.json()
        const integrity = metadata.dist?.integrity
        const attestationURL = metadata.dist?.attestations?.url

        if (integrity !== undefined && integrity !== expectedIntegrity) {
          throw new TerminalRegistryError(
            'Published integrity does not match the verified tarball',
          )
        }

        if (
          integrity === expectedIntegrity &&
          typeof attestationURL === 'string'
        ) {
          return attestationURL
        }

        lastTransientFailure = integrity === undefined
          ? 'published integrity is not visible yet'
          : 'published attestation URL is not visible yet'
      }
    } catch (error) {
      if (error instanceof TerminalRegistryError) {
        throw error
      }
      lastTransientFailure = error instanceof Error ? error.message : String(error)
    }

    if (attempt === retryDelaysMs.length) {
      break
    }

    const delayMs = retryDelaysMs[attempt]
    logError(
      `${lastTransientFailure}; retrying npm metadata in ${delayMs}ms`,
    )
    await sleepImpl(delayMs)
  }

  throw new Error(`npm metadata did not become ready: ${lastTransientFailure}`)
}

export async function waitForAttestationDocument({
  attestationURL,
  fetchImpl = fetch,
  retryDelaysMs = [1_000, 2_000, 4_000, 8_000],
  sleepImpl = sleep,
  createTimeoutSignal = (timeoutMs) => AbortSignal.timeout(timeoutMs),
  logError = console.error,
}) {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      const response = await fetchImpl(attestationURL, {
        signal: createTimeoutSignal(REQUEST_TIMEOUT_MS),
      })
      if (response.ok) {
        return await response.json()
      }
      await response.body?.cancel().catch(() => {})
      if (!TRANSIENT_STATUSES.has(response.status)) {
        throw new TerminalAttestationError(
          `npm attestation request failed with ${response.status}`,
        )
      }
      logError(`npm attestation returned ${response.status}`)
    } catch (error) {
      if (error instanceof TerminalAttestationError) {
        throw error
      }
      logError(error instanceof Error ? error.message : String(error))
    }

    if (attempt === retryDelaysMs.length) {
      break
    }

    const delayMs = retryDelaysMs[attempt]
    logError(`retrying npm attestation in ${delayMs}ms`)
    await sleepImpl(delayMs)
  }

  throw new Error('npm attestation did not become available')
}

export function verifyProvenance({
  auditReport,
  packageIntegrity,
  packageName,
  packageVersion,
  githubRepository,
  githubSha,
  tagName,
}) {
  // Only the successful npm audit process supplies these verified bundles.
  // Registry metadata and the propagation probe are not identity evidence.
  if (
    auditReport.invalid?.length !== 0 ||
    auditReport.missing?.length !== 0 ||
    !Array.isArray(auditReport.verified)
  ) {
    throw new Error('Expected a clean npm signature audit with verified attestations')
  }
  const matches = auditReport.verified.filter(
    (entry) => entry.name === packageName && entry.version === packageVersion,
  )
  if (matches.length !== 1) {
    throw new Error('Expected one verified package matching the release name and version')
  }
  const predicateType = 'https://slsa.dev/provenance/v1'
  const provenance = matches[0].attestationBundles?.filter(
    (entry) => entry.predicateType === predicateType,
  )
  if (provenance?.length !== 1) {
    throw new Error('Expected exactly one verified SLSA v1 provenance attestation')
  }
  const envelope = provenance[0].bundle?.dsseEnvelope
  if (!envelope?.signatures?.length) {
    throw new Error('Published package has no verified SLSA provenance attestation')
  }

  const statement = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'))
  if (statement.predicateType !== predicateType) {
    throw new Error('Unexpected signed provenance predicate type')
  }
  const expectedDigest = Buffer.from(
    packageIntegrity.slice('sha512-'.length),
    'base64',
  ).toString('hex')
  const expectedSubject = `pkg:npm/${packageName.replace(/^@/, '%40')}@${packageVersion}`
  const subject = statement.subject?.find((entry) => entry.name === expectedSubject)
  if (subject?.digest?.sha512 !== expectedDigest) {
    throw new Error('SLSA subject does not match the published package bytes')
  }

  const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow
  const expectedRepository = `https://github.com/${githubRepository}`
  const expectedRef = `refs/tags/${tagName}`
  if (
    workflow?.repository !== expectedRepository ||
    workflow?.path !== '.github/workflows/release.yml' ||
    workflow?.ref !== expectedRef
  ) {
    throw new Error('SLSA provenance does not identify the expected release workflow')
  }

  const expectedSource = `git+${expectedRepository}@${expectedRef}`
  const source = statement.predicate?.buildDefinition?.resolvedDependencies?.find(
    (entry) => entry.uri === expectedSource,
  )
  if (source?.digest?.gitCommit !== githubSha) {
    throw new Error('SLSA provenance does not identify the release commit')
  }

  if (
    statement.predicate?.buildDefinition?.internalParameters?.github?.event_name !== 'push'
  ) {
    throw new Error('SLSA provenance was not produced by a tag push')
  }
}

async function runCommand(command) {
  const { PACKAGE_NAME: packageName, PACKAGE_VERSION: packageVersion } = process.env
  if (command === 'publication-state') {
    const [major, minor] = (process.argv[3] ?? '').split('.').map(Number)
    if (!(major > 11 || (major === 11 && minor >= 12))) {
      throw new Error('Release verification requires npm 11.12.0 or newer')
    }
    const integrity = await getPublishedIntegrity({ packageName, packageVersion })
    if (integrity === undefined) {
      console.log('unpublished')
    } else if (integrity === process.env.EXPECTED_INTEGRITY) {
      console.log('verified')
    } else {
      throw new Error('Published integrity does not match the verified tarball')
    }
    return
  }

  if (command === 'registry-metadata') {
    const attestationURL = await waitForRegistryMetadata({
      packageName,
      packageVersion,
      expectedIntegrity: process.env.EXPECTED_INTEGRITY,
    })
    // Allow the attestation endpoint to propagate before running the audit.
    await waitForAttestationDocument({ attestationURL })
    return
  }

  if (command === 'attestation') {
    const auditReport = JSON.parse(await readFile(process.argv[3], 'utf8'))
    verifyProvenance({
      auditReport,
      packageIntegrity: process.env.PACKAGE_INTEGRITY,
      packageName,
      packageVersion,
      githubRepository: process.env.GITHUB_REPOSITORY,
      githubSha: process.env.GITHUB_SHA,
      tagName: process.env.TAG_NAME,
    })
    console.log('npm provenance matches the expected artifact, workflow, tag, and commit')
    return
  }

  throw new Error(`Unknown release verification command: ${String(command)}`)
}

function sleep(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs))
}

const isMain = process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await runCommand(process.argv[2])
}
