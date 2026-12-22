import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const check = fileURLToPath(new URL('../scripts/check-package-metadata.mjs', import.meta.url))
const exec = promisify(execFile)

test('metadata checks reject automatic npm hooks and additional package entry points', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'clearfetch-metadata-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  await mkdir(join(cwd, 'dist'))
  for (const file of [manifest.main, manifest.types]) await writeFile(join(cwd, file), '')
  const verify = async (changes: object) => {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ ...manifest, ...changes }))
    await exec(process.execPath, [check], { cwd })
  }

  await verify({})
  for (const name of ['preprepare', 'postprepare', 'publish', 'postpublish', 'version', 'dependencies', 'pretest']) {
    await t.test(name, async () => {
      await assert.rejects(verify({ scripts: { ...manifest.scripts, [name]: 'echo unexpected' } }), /lifecycle script/)
    })
  }
  await t.test('internal subpath outside the smoke-test example', async () => {
    await assert.rejects(verify({
      exports: { ...manifest.exports, './dist/*': './dist/*' },
    }), /root export/)
  })
})
