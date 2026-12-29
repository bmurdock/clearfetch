import assert from 'node:assert/strict'
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { createPackFixture } from './helpers/pack-fixture.js'

test('retaining a verified tarball preserves existing artifacts and root tarballs', {
  timeout: 60_000,
}, async (t) => {
  const { fixtureDir, check, run, assertClean } = await createBuiltFixture(t)
  const artifactDir = path.join(fixtureDir, 'release-artifact')
  await mkdir(artifactDir)
  const priorArtifact = path.join(artifactDir, 'prior-candidate.tgz')
  await writeFile(priorArtifact, 'prior candidate bytes')
  const manifest = JSON.parse(await readFile(path.join(fixtureDir, 'package.json'), 'utf8'))
  const filename = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`
  const existingRootTarball = path.join(fixtureDir, filename)
  await writeFile(existingRootTarball, 'existing root tarball bytes')

  await check(['--retain'])
  await assertClean()
  assert.equal(await readFile(priorArtifact, 'utf8'), 'prior candidate bytes')
  const tarballs = (await readdir(artifactDir)).filter((name) => name !== 'prior-candidate.tgz')
  assert.equal(tarballs.length, 1)
  const retainedPath = path.join(artifactDir, tarballs[0]!)
  const { stdout: packedFiles } = await run('tar', ['-tzf', retainedPath])
  assert.doesNotMatch(packedFiles, /^package\/dist\/internal\/[^\n]+\.d\.ts$/m)
  assert.doesNotMatch(packedFiles, /^package\/dist\/(?:types|internal\/normalized-request-options)\.js(?:\.map)?$/m)
  await writeFile(retainedPath, 'existing candidate must not be replaced')

  await assert.rejects(
    check(['--retain']),
    (error) => typeof error === 'object' && error !== null &&
      'stderr' in error && String(error.stderr).includes('EEXIST'),
  )
  await assertClean()
  assert.equal(await readFile(retainedPath, 'utf8'), 'existing candidate must not be replaced')
  assert.equal(await readFile(priorArtifact, 'utf8'), 'prior candidate bytes')
  assert.deepEqual((await readdir(fixtureDir)).filter((name) => name.endsWith('.tgz')), [filename])
  assert.equal(await readFile(existingRootTarball, 'utf8'), 'existing root tarball bytes')
})

for (const { label, excluded, expected } of [
  {
    label: 'required runtime module',
    excluded: ['dist/internal/retry-policy.js', 'dist/internal/retry-policy.js.map'],
    expected: /ERR_MODULE_NOT_FOUND/,
  },
  {
    label: 'runtime source map',
    excluded: ['dist/index.js.map'],
    expected: /missing source map for packed runtime file: dist\/index\.js/,
  },
]) {
  test(`check-pack-smoke rejects an excluded ${label}`, { timeout: 60_000 }, async (t) => {
    const { fixtureDir, check } = await createBuiltFixture(t)
    const manifestPath = path.join(fixtureDir, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.files.push(...excluded.map((filePath) => `!${filePath}`))
    await writeFile(manifestPath, JSON.stringify(manifest))

    await assert.rejects(
      check(),
      (error) => {
        assert.ok(error !== null && typeof error === 'object')
        assert.ok('stdout' in error && 'stderr' in error)
        assert.match(`${error.stdout}\n${error.stderr}`, expected)
        return true
      },
    )
    assert.deepEqual((await readdir(fixtureDir)).filter((name) => name.endsWith('.tgz')), [])
  })
}

test('check-pack-smoke rejects public declarations that need excluded internal types', { timeout: 60_000 }, async (t) => {
  const { fixtureDir, check } = await createBuiltFixture(t)
  const entryPath = path.join(fixtureDir, 'dist/index.d.ts')
  await writeFile(
    path.join(fixtureDir, 'dist/internal/packaging-dependency.d.ts'),
    'export interface PackagingDependency { value: string }\n',
  )
  await writeFile(
    entryPath,
    `${await readFile(entryPath, 'utf8')}\nexport type { PackagingDependency } from './internal/packaging-dependency.js';\n`,
  )

  await assert.rejects(
    check(),
    (error) => {
      assert.ok(error !== null && typeof error === 'object' && 'stdout' in error && 'stderr' in error)
      assert.match(`${error.stdout}\n${error.stderr}`, /TS2307.*packaging-dependency\.js/)
      return true
    },
  )
})

test('check-pack-smoke rejects an invalid runtime source map', { timeout: 60_000 }, async (t) => {
  const { fixtureDir, check } = await createBuiltFixture(t)
  const mapPath = path.join(fixtureDir, 'dist/index.js.map')
  const sourceMap = JSON.parse(await readFile(mapPath, 'utf8'))
  sourceMap.file = 'wrong.js'
  await writeFile(mapPath, JSON.stringify(sourceMap))

  await assert.rejects(
    check(),
    (error) => typeof error === 'object' && error !== null && 'stderr' in error &&
      String(error.stderr).includes('invalid packed source map: dist/index.js.map'),
  )
})

async function createBuiltFixture(t: TestContext) {
  const rootDir = fileURLToPath(new URL('../', import.meta.url))
  const fixture = await createPackFixture(t)
  const { fixtureDir, run } = fixture
  await cp(path.join(rootDir, 'src'), path.join(fixtureDir, 'src'), { recursive: true })
  for (const file of ['package.json', 'tsconfig.json', 'tsconfig.build.json']) {
    await copyFile(path.join(rootDir, file), path.join(fixtureDir, file))
  }
  await symlink(path.join(rootDir, 'node_modules'), path.join(fixtureDir, 'node_modules'), 'junction')
  await run(process.execPath, [
    path.join(rootDir, 'node_modules/typescript/bin/tsc'),
    '-p', 'tsconfig.build.json',
  ])
  return fixture
}

test('check-pack-smoke removes the tarball when package assertions fail', { timeout: 60_000 }, async (t) => {
  const { fixtureDir, check, assertClean } = await createPackFixture(t)
  await mkdir(path.join(fixtureDir, 'dist'))
  await writeFile(
    path.join(fixtureDir, 'package.json'),
    JSON.stringify({
      name: 'clearfetch-pack-failure-fixture',
      version: '1.0.0',
      files: ['dist', 'unexpected.txt'],
    }),
    'utf8',
  )
  await writeFile(path.join(fixtureDir, 'dist', 'index.js'), 'export {}\n')
  await writeFile(path.join(fixtureDir, 'unexpected.txt'), 'unexpected package content\n')

  await assert.rejects(
    check(),
    (error) =>
      typeof error === 'object' &&
      error !== null &&
      'stderr' in error &&
      String(error.stderr).includes('unexpected files in packed artifact'),
  )
  await assertClean()
})

test('fixture teardown stops a stalled npm pack and prevents later commands', {
  timeout: 10_000,
}, async (t) => {
  const { fixtureDir, check } = await createPackFixture(t)
  const bin = path.join(fixtureDir, 'npm', 'bin')
  const cli = path.join(bin, process.platform === 'win32' ? 'npm-cli.js' : 'npm')
  await mkdir(bin, { recursive: true })
  await writeFile(cli, [
    '#!/usr/bin/env node',
    "if (process.argv[2] !== 'pack') process.exit(1)",
    "require('node:fs').writeFileSync('started-' + process.pid, '')",
    'setTimeout(() => process.exit(1), 15_000)',
  ].join('\n'), { mode: 0o755 })

  const checking = check([], {
    ...process.env,
    PATH: bin + path.delimiter + path.dirname(process.execPath),
    npm_execpath: cli,
  })
  async function started() {
    while (true) {
      const file = (await readdir(fixtureDir)).find(name => /^started-\d+$/.test(name))
      if (file) return Number(file.slice('started-'.length))
      await delay(10, undefined, { signal: t.signal })
    }
  }

  const pid = await Promise.race([started(), checking.then(() => assert.fail('npm did not stall'))])
  assert.ok(process.kill(pid, 0))
  const cancelled = assert.rejects(checking, /fixture cancelled/)
  // Leave the command running. Check the real teardown hook after it finishes.
  t.after(async () => {
    await cancelled
    await assert.rejects(readdir(fixtureDir), { code: 'ENOENT' })
    await assert.rejects(check(), /fixture is closing/)
    // A killed grandchild can remain visible until the OS reaps it.
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH')
        return
      }
      await delay(10)
    }
    assert.fail('npm process survived fixture cleanup')
  })
})
