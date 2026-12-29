import { constants, existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const rootDir = process.cwd()
const npmCliPath = process.platform === 'win32' ? resolveWindowsNpmCliPath() : undefined
const compilerPaths = [
  'typescript-v5/bin/tsc',
  '@typescript/typescript6/bin/tsc6',
  'typescript/bin/tsc',
].map((compiler) => path.join(rootDir, 'node_modules', compiler))
const retainTarball = process.argv.includes('--retain')
const unexpectedArguments = process.argv.slice(2).filter((argument) => argument !== '--retain')
const MAX_PACKED_BYTES = 50_000
const MAX_UNPACKED_BYTES = 200_000
const MAX_PACKED_FILES = 65

if (unexpectedArguments.length > 0) {
  throw new Error(`unexpected arguments: ${unexpectedArguments.join(', ')}`)
}

const packageName = '@gavoryn/clearfetch'
const tempDir = await mkdtemp(path.join(os.tmpdir(), 'clearfetch-pack-'))

try {
  const { stdout } = await runNpm(
    ['pack', '--json', '--ignore-scripts', '--pack-destination', tempDir],
    { cwd: rootDir },
  )
  const packResult = selectPackResult(JSON.parse(stdout))
  const tarballPath = path.join(tempDir, packResult.filename)

  assertPackedFiles(packResult.files)
  assertPackedSize(packResult)

  const importSmokeFile = path.join(tempDir, 'smoke-import.mjs')
  await writeFile(
    importSmokeFile,
    [
      `import * as mod from '${packageName}'`,
      '',
      'const expectedFunctionExports = [',
      "  'AbortRequestError',",
      "  'ConfigError',",
      "  'HttpClientError',",
      "  'HttpError',",
      "  'NetworkError',",
      "  'ParseError',",
      "  'TimeoutError',",
      "  'createClient',",
      "  'isHttpClientError',",
      "  'isHttpError',",
      "  'redactHeaders',",
      "  'request',",
      ']',
      '',
      'for (const exportName of expectedFunctionExports) {',
      "  if (typeof mod[exportName] !== 'function') {",
      "    throw new Error(`missing ${exportName} export`)",
      '  }',
      '}',
      '',
      'const abortError = new mod.AbortRequestError()',
      "if (!mod.isHttpClientError(abortError)) throw new Error('error predicate rejected public error')",
      "const result = await mod.request('data:application/json,%7B%22ok%22%3Atrue%7D')",
      "if (result?.ok !== true) throw new Error('packed request did not parse JSON')",
      '',
    ].join('\n'),
    'utf8',
  )

  const subpathSmokeFile = path.join(tempDir, 'smoke-subpath.mjs')
  await writeFile(
    subpathSmokeFile,
    [
      `const packageName = '${packageName}'`,
      '',
      'try {',
      "  await import(`${packageName}/internal/normalize-error`)",
      "  throw new Error('internal subpath unexpectedly resolved')",
      '} catch (error) {',
      "  if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') {",
      '    throw error',
      '  }',
      '}',
      '',
    ].join('\n'),
    'utf8',
  )

  const smokeFile = path.join(tempDir, 'smoke.mts')
  await writeFile(
    smokeFile,
    [
      'import {',
      '  AbortRequestError,',
      '  ConfigError,',
      '  HttpClientError,',
      '  HttpError,',
      '  NetworkError,',
      '  ParseError,',
      '  TimeoutError,',
      '  createClient,',
      '  isHttpClientError,',
      '  isHttpError,',
      '  redactHeaders,',
      '  request,',
      '  type HttpClient,',
      '  type QueryInput,',
      '  type RedactHeadersOptions,',
      '  type RequestOptions,',
      '  type ResponseType,',
      `} from '${packageName}'`,
      '',
      "const rawPromise: Promise<Response> = request('https://api.example.com', { responseType: 'raw' })",
      'void rawPromise',
      '',
      "const requestOptions: RequestOptions = { headers: { Accept: 'application/json' } }",
      'void requestOptions',
      "const protectedClient = createClient({ redirect: 'error', headers: new Headers() })",
      "void protectedClient.post('/upload', { body: new Uint8Array([1]) })",
      "void protectedClient.post('/upload', { body: new ReadableStream<Uint8Array>() })",
      "void protectedClient.post('/upload', { body: new FormData() })",
      "void protectedClient.post('/upload', { body: new URLSearchParams() })",
      '// @ts-expect-error headers must be a supported input',
      'createClient({ headers: 123 })',
      '// @ts-expect-error arbitrary objects are not raw fetch bodies',
      "void protectedClient.post('/upload', { body: { unexpected: true } })",
      '// @ts-expect-error iterable chunks are not replayable request data',
      "void protectedClient.post('/upload', { body: [new Uint8Array([1])] })",
      '// @ts-expect-error manual redirects are outside the public contract',
      "void protectedClient.get('/items', { redirect: 'manual' })",
      '',
      "const queryInput: QueryInput = new URLSearchParams('tag=a&tag=b')",
      'void queryInput',
      '',
      'const redactionOptions: RedactHeadersOptions = {',
      "  headerNames: ['authorization'],",
      '}',
      'void redactionOptions',
      '',
      "const safeHeaders = redactHeaders({ Authorization: 'secret' })",
      "if (safeHeaders.get('authorization') !== '[redacted]') {",
      "  throw new Error('redactHeaders did not redact Authorization')",
      '}',
      '',
      '// @ts-expect-error internal execution options are not public in v2',
      "import type { NormalizedRequestOptions } from '@gavoryn/clearfetch'",
      "const client: HttpClient = createClient({ baseURL: 'https://api.example.com' })",
      'const jsonPromise: Promise<{ ok: boolean } | undefined> = client.get<{ ok: boolean }>(\'/users\')',
      'void jsonPromise',
      '',
      "const textClient = createClient({ baseURL: 'https://api.example.com', responseType: 'text' })",
      "const defaultTextPromise: Promise<string> = textClient.get('/health')",
      'void defaultTextPromise',
      '',
      "const rawClient = textClient.extend({ responseType: 'raw' })",
      "const defaultRawPromise: Promise<Response> = rawClient.get('/download')",
      'void defaultRawPromise',
      '',
      '// @ts-expect-error raw clients cannot promise JSON results',
      'const invalidJsonClient: HttpClient = rawClient',
      'void invalidJsonClient',
      'const dynamicClient: HttpClient<ResponseType> = rawClient',
      '// @ts-expect-error a dynamic client cannot promise JSON results',
      'const invalidDynamicClient: HttpClient = dynamicClient',
      'void invalidDynamicClient',
      '// @ts-expect-error extracted methods cannot narrow a dynamic default',
      "const invalidDynamicGet: HttpClient['get'] = dynamicClient.get",
      'void invalidDynamicGet',
      '',
      'function forwardOptions(options: RequestOptions) {',
      '  const direct = request<{ ok: boolean }>(\'https://api.example.com\', options)',
      '  const shared = client.request<{ ok: boolean }>(\'/users\', options)',
      '  // @ts-expect-error forwarded options may select a non-JSON mode',
      '  const invalid: Promise<{ ok: boolean } | undefined> = shared',
      '  void direct',
      '  void invalid',
      '}',
      'void forwardOptions',
      '',
      "const explicitJsonPromise: Promise<{ ok: boolean } | undefined> = textClient.get<{ ok: boolean }>('/users', { responseType: 'json' })",
      'void explicitJsonPromise',
      '',
      '// @ts-expect-error an explicit client mode requires a matching runtime default',
      "createClient<'text'>()",
      '',
      '// @ts-expect-error an explicit extended mode requires a matching runtime default',
      "textClient.extend<'raw'>({})",
      '',
      'async function smokeRequestBodies() {',
      "  await request('https://api.example.com/create', {",
      "    method: 'POST',",
      '    json: { ok: true },',
      '  })',
      '',
      "  await client.post('/create', {",
      '    json: { ok: true },',
      '  })',
      '}',
      'void smokeRequestBodies',
      '',
      'const publicErrors = [',
      "  new AbortRequestError('aborted'),",
      "  new ConfigError('bad config'),",
      "  new HttpClientError('base', 'BASE_ERROR'),",
      '  new HttpError({',
      '    status: 404,',
      "    statusText: 'Not Found',",
      "    response: new Response('missing', { status: 404, statusText: 'Not Found' }),",
      '  }),',
      "  new NetworkError('failed'),",
      '  new ParseError({',
      "    response: new Response('not json'),",
      "    responseType: 'json',",
      '  }),',
      '  new TimeoutError(100),',
      ']',
      '',
      'for (const error of publicErrors) {',
      "  if (!isHttpClientError(error)) throw new Error('public error was not recognized')",
      '}',
      '',
      "const httpError = publicErrors.find((error) => error instanceof HttpError)",
      'if (!(httpError instanceof HttpError) || !isHttpError(httpError)) {',
      "  throw new Error('isHttpError did not recognize HttpError')",
      '}',
      '',
    ].join('\n'),
    'utf8',
  )

  await writeFile(
    path.join(tempDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          types: [],
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        include: ['smoke.mts'],
      },
      null,
      2,
    ),
    'utf8',
  )

  await writeFile(
    path.join(tempDir, 'tsconfig.node.json'),
    JSON.stringify({
      extends: './tsconfig.json',
      compilerOptions: {
        lib: ['ES2022'],
        types: ['node'],
        typeRoots: [path.join(rootDir, 'node_modules', '@types')],
      },
    }),
  )

  await writeFile(
    path.join(tempDir, 'package.json'),
    JSON.stringify({ private: true }),
    'utf8',
  )
  await runNpm(
    ['install', '--ignore-scripts', tarballPath],
    { cwd: tempDir },
  )
  await execFileAsync(process.execPath, ['smoke-import.mjs'], { cwd: tempDir })
  await execFileAsync(process.execPath, ['smoke-subpath.mjs'], { cwd: tempDir })
  for (const compiler of compilerPaths) {
    await execFileAsync(process.execPath, [compiler, '-p', 'tsconfig.json'], {
      cwd: tempDir,
    })
  }
  // The locked Node declarations require a newer compiler than our TS 5.0 floor.
  for (const compiler of compilerPaths.slice(1)) {
    await execFileAsync(process.execPath, [compiler, '-p', 'tsconfig.node.json'], {
      cwd: tempDir,
    })
  }

  await assertPackedSourceMaps(
    packResult.files,
    path.join(tempDir, 'node_modules', packageName),
  )

  if (retainTarball) {
    const artifactDir = path.join(rootDir, 'release-artifact')
    const artifactPath = path.join(artifactDir, packResult.filename)
    await mkdir(artifactDir, { recursive: true })
    await copyFile(tarballPath, artifactPath, constants.COPYFILE_EXCL)
    console.log(`retained verified tarball at ${artifactPath}`)
  }
} finally {
  await rm(tempDir, { recursive: true, force: true })
}

console.log('packed artifact smoke checks passed')

function selectPackResult(output) {
  const candidates = Array.isArray(output)
    ? output
    : [output, ...(isRecord(output) ? Object.values(output) : [])]
  const packResult = candidates.find((candidate) => {
    return (
      isRecord(candidate) &&
      typeof candidate.filename === 'string' &&
      Array.isArray(candidate.files)
    )
  })

  if (packResult === undefined) {
    throw new Error('npm pack did not return a usable package result')
  }

  return packResult
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertPackedFiles(files) {
  const unexpectedFiles = files
    .map((entry) => entry.path)
    .filter((filePath) => {
      return (
        !filePath.startsWith('dist/') &&
        filePath !== 'LICENSE' &&
        filePath !== 'README.md' &&
        filePath !== 'package.json'
      )
    })

  if (unexpectedFiles.length > 0) {
    throw new Error(`unexpected files in packed artifact: ${unexpectedFiles.join(', ')}`)
  }

  const declarationMaps = files
    .map((entry) => entry.path)
    .filter((filePath) => filePath.endsWith('.d.ts.map'))
  if (declarationMaps.length > 0) {
    throw new Error(
      `declaration maps must not ship without their TypeScript sources: ${declarationMaps.join(', ')}`,
    )
  }

  const packedPaths = new Set(files.map((entry) => entry.path))
  for (const filePath of packedPaths) {
    if (filePath.endsWith('.js') && !packedPaths.has(`${filePath}.map`)) {
      throw new Error(`missing source map for packed runtime file: ${filePath}`)
    }
    if (filePath.endsWith('.js.map') && !packedPaths.has(filePath.slice(0, -4))) {
      throw new Error(`source map has no packed runtime file: ${filePath}`)
    }
  }
}

async function assertPackedSourceMaps(files, packageDir) {
  for (const { path: filePath } of files) {
    if (!filePath.endsWith('.js')) {
      continue
    }

    const javascript = await readFile(path.join(packageDir, filePath), 'utf8')
    const expectedMap = `${path.basename(filePath)}.map`
    if (!javascript.trimEnd().endsWith(`//# sourceMappingURL=${expectedMap}`)) {
      throw new Error(`packed runtime file must reference its source map: ${filePath}`)
    }

    const sourceMap = JSON.parse(await readFile(path.join(packageDir, `${filePath}.map`), 'utf8'))
    if (
      sourceMap.version !== 3 ||
      sourceMap.file !== path.basename(filePath) ||
      !Array.isArray(sourceMap.sources) ||
      sourceMap.sources.length === 0 ||
      typeof sourceMap.mappings !== 'string'
    ) {
      throw new Error(`invalid packed source map: ${filePath}.map`)
    }
  }
}

function assertPackedSize(packResult) {
  if (!Number.isFinite(packResult.size) || !Number.isFinite(packResult.unpackedSize)) {
    throw new Error('npm pack did not report finite packed and unpacked byte counts')
  }

  const fileCount = packResult.files.length
  const violations = []

  if (packResult.size > MAX_PACKED_BYTES) {
    violations.push(`packed bytes ${packResult.size} > ${MAX_PACKED_BYTES}`)
  }
  if (packResult.unpackedSize > MAX_UNPACKED_BYTES) {
    violations.push(
      `unpacked bytes ${packResult.unpackedSize} > ${MAX_UNPACKED_BYTES}`,
    )
  }
  if (fileCount > MAX_PACKED_FILES) {
    violations.push(`file count ${fileCount} > ${MAX_PACKED_FILES}`)
  }

  if (violations.length > 0) {
    throw new Error(`packed artifact exceeds its size budget: ${violations.join('; ')}`)
  }
}

function runNpm(args, options) {
  if (process.platform !== 'win32') {
    return execFileAsync('npm', args, options)
  }

  return execFileAsync(process.execPath, [npmCliPath, ...args], options)
}

function resolveWindowsNpmCliPath() {
  const executableDir = path.dirname(process.execPath)
  const candidates = [
    isNpmCliPath(process.env.npm_execpath) ? process.env.npm_execpath : undefined,
    path.join(executableDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  const npmCliPath = candidates.find(
    (candidate) => typeof candidate === 'string' && existsSync(candidate),
  )

  if (npmCliPath === undefined) {
    throw new Error(
      'Could not locate npm-cli.js. Run this script through npm or use a Node installation that includes npm.',
    )
  }

  return npmCliPath
}

function isNpmCliPath(candidate) {
  return (
    typeof candidate === 'string' &&
    path.basename(candidate) === 'npm-cli.js' &&
    candidate.includes(`${path.sep}npm${path.sep}bin${path.sep}`)
  )
}
