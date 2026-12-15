import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import process from 'node:process'

const files = readdirSync('test')
  .filter((name) => name.endsWith('.test.ts') && name !== 'check-pack-smoke.test.ts')
  .map((name) => `test/${name}`)

if (files.length === 0) throw new Error('No fast tests found')
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...files], {
  stdio: 'inherit',
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
