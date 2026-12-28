import { execFileSync } from 'node:child_process'
import { it } from 'vitest'

it('requires explicit review of changes to literal and dynamic intent candidates', () => {
  execFileSync(process.execPath, ['scripts/ci/intent-audit.mjs', '--check'], { timeout: 30_000 })
}, 35_000)
