import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

const checkPackSmokePath = fileURLToPath(
  new URL('../../scripts/check-pack-smoke.mjs', import.meta.url),
)

function stopProcessTree(pid: number) {
  if (process.platform === 'win32') {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 5_000 })
    return
  }

  // Each command owns a separate process group, including nested npm and tsc.
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

export async function createPackFixture(t: TestContext) {
  // Keep the consumer beside the project so it cannot resolve project dependencies.
  const root = mkdtempSync(path.join(os.tmpdir(), 'cf-pack-'))
  const fixtureDir = path.join(root, 'project')
  let closing = false
  let stop: (() => Promise<void>) | undefined

  // On Node 18 the after hook can precede the test signal's abort event.
  t.after(async () => {
    closing = true
    await stop?.()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(fixtureDir)

  async function run(command: string, args: string[], env = process.env) {
    assert.ok(!closing, 'package fixture is closing')
    assert.equal(stop, undefined, 'fixture commands must run sequentially')
    const child = spawn(command, args, {
      cwd: fixtureDir,
      env: { ...env, TMPDIR: root, TMP: root, TEMP: root },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const closed = once(child, 'close')
    stop = async () => {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        stopProcessTree(child.pid)
      }
      await closed
    }
    try {
      const [code] = await closed
      if (closing) throw new Error('package fixture cancelled')
      if (code !== 0) {
        throw Object.assign(new Error(`${command} exited with ${code}\n${stderr}`), { stdout, stderr })
      }
      return { stdout, stderr }
    } finally {
      stop = undefined
    }
  }

  return {
    fixtureDir, run,
    check: (args: string[] = [], env = process.env) => run(process.execPath, [checkPackSmokePath, ...args], env),
    async assertClean() {
      const leftovers = (await readdir(root)).filter(name => name.startsWith('clearfetch-pack-'))
      assert.deepEqual(leftovers, [])
    },
  }
}
