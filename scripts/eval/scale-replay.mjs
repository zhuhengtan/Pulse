// Read-only artifact/receipt replay. Writes only to stdout. Never imports
// generated code in this process. Failure injections mutate in-memory copies.
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyFrozen } from './scale-audit.mjs'
import { artifactCheck, verifyRun } from './scale-checks.mjs'
import { scenarios } from './work-scenarios.ts'

const [base, out] = process.argv.slice(2)
const frozen = verifyFrozen(base)
const json = (...p) => JSON.parse(readFileSync(join(...p), 'utf8'))
const history = json(base, 'results.json')
// R3 stores comparative rows. Bind the current column to the frozen inputs
// and independent audit before using any of its historical judgements.
const audit = Array.isArray(history) ? undefined : json(base, 'audited.json')
if (audit) {
  assert.equal(history.version, 1)
  assert.equal(history.suiteSha, createHash('sha256').update(readFileSync(join(base,'frozen.json'))).digest('hex'))
  for (const rows of [audit, history.cases]) assert.deepEqual(rows.map(r=>r.id), frozen.suite.map(s=>s.id))
}
for (const scenario of frozen.suite) {
  const { id } = scenario
  const dir = join(base, 'runs', id, 'pulse')
  const observed = json(dir, 'events.json')
  const old = audit ? audit.find(r=>r.id===id) : history.find((r) => r.product === 'pulse' && r.id === id).score
  if (audit) {
    const now = history.cases.find(r=>r.id===id).now
    assert.equal(now.case, id)
    for (const k of ['score','passed','rubric']) assert.deepEqual(now[k],old[k],id + ' ' + k)
  }
  const current = artifactCheck(join(dir, 'work'), scenario, frozen.result[id])
  assert.equal(current.original, old.rubric.artifact)
  const u = observed.usage
  console.log(
    JSON.stringify({
      id,
      version: 2,
      old: old.score,
      passed: old.passed,
      artifactThen: current.original,
      artifactNow: current.artifact,
      scope: current.scope,
      status: observed.status,
      review: observed.review,
      calls: u?.calls,
      replans: u?.replanCount,
      actions: observed.actions?.length,
      elapsedMs: observed.elapsedMs,
    })
  )
}
if (out) {
  const all = json(out, 'results.json')
  const cases = [
    ...scenarios.map((s) => ({ ...s, paths: s.editable ? [s.editable] : Object.keys(s.expected) })),
    ...frozen.suite,
  ]
  for (const s of cases)
    for (const track of ['default', 'exact']) {
      const id = s.id,
        r = all.filter((r) => r.id === id && r.track === track)
      assert.equal(r.length, 1)
      const grade = (delta) => verifyRun(join(out, id + '-' + track), s, { ...r[0], ...delta }, frozen.result[id])
      const normal = grade({})
      const broken = grade({ runtimeStatus: 'failed', answer: '完成', calls: r[0].calls + 1, elapsedMs: 0 })
      for (const key of ['delivery', 'execution', 'budget', 'time'])
        assert.equal(broken.checks[key], false, id + ': ' + key)
      console.log(JSON.stringify({ id, track, negative: broken.failed, findings: normal.failed }))
      if (normal.failed.length) process.exitCode = 1
    }
}
