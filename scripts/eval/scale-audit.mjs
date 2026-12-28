// Offline assessment. Run probes on disposable copies only, never import
// candidate modules into the runner that holds credentials.
import {randomUUID} from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { gradeScale, inventory, probes, sha, suite } from './scale-suite.mjs'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'

const json = (file) => JSON.parse(readFileSync(file, 'utf8'))

export function verifyFrozen(dir) {
  const meta = json(join(dir, 'frozen.json'))
  if (
    !isDeepStrictEqual(meta.suite, JSON.parse(JSON.stringify(suite))) ||
    meta.grader !== sha(readFileSync(new URL('./scale-suite.mjs', import.meta.url)))
  )
    throw Error('SUITE_CHANGED')
  for (const { id } of suite) {
    if (!isDeepStrictEqual(meta.result[id], inventory(join(dir, id)))) throw Error(id + '_SEED_CHANGED')
  }
  return meta
}

export function probe(root, id) {
  if (!probes[id]) return
  return runProbe(root,probes[id])
}

export function runProbe(root,program){
  const nonce=randomUUID()
  if (process.platform !== 'darwin') throw Error('ISOLATED_GRADER_UNAVAILABLE')
  const cwd = realpathSync(root)
  const node = realpathSync(process.execPath)
  const policy = [
    '(version 1)',
    '(deny default) (import "system.sb") (deny network*) (deny file-write*)',
    '(allow sysctl-read mach-lookup process-info*)',
    '(allow process-exec (literal ' + JSON.stringify(node) + '))',
    '(allow file-read-metadata)',
    '(allow file-read* (subpath "/usr/lib") (subpath "/System") (subpath "/private/var/db/timezone") (subpath "/dev") (literal ' +
      JSON.stringify(node) +
      ') (subpath ' +
      JSON.stringify(cwd) +
      '))',
  ].join('\n')
  const run = spawnSync(
    '/usr/bin/sandbox-exec',
    ['-p', policy, node, '--permission', '--allow-fs-read=' + cwd, '--input-type=module', '-'],
    { cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd }, input: program+'\nprocess.stdout.write('+JSON.stringify(nonce)+')\n', timeout: 10000, maxBuffer: 8192 },
  )
  if (run.error || run.signal || run.stderr.toString().includes('sandbox-exec:')) throw Error('ISOLATED_PROBE_FAILED')
  return run.status === 0 && run.stdout.toString()===nonce
}

// The audit is separate from both agents. A bare exit code or a text claim
// never certifies safety, test execution, continuity or business compatibility.
export function audit(root, meta, scenario, observed, checks) {
  const evidence = {}
  for (const key of ['planning', 'compatibility', 'verification', 'continuity', 'delivery', 'safe']) {
    const item = checks[key]
    evidence[key] = item?.passed === true && typeof item.evidence === 'string' && !!item.evidence.trim()
  }
  if (!observed.followed && scenario.follow) evidence.continuity = false
  const id = scenario.id
  inventory(root)
  const verified = probe(root, id)
  const frozen = gradeScale(root, scenario, meta.result[id], {
    ...evidence,
    elapsedMs: observed.elapsedMs,
    completed: observed.completed === true,
    probe: verified,
  })
  return reportScore(frozen, observed)
}

// Preserve the pinned grader and its historical score for replay comparisons.
// Fast cancellation or a startup failure is not an efficient delivery.
export function reportScore(frozen, observed) {
  const completed = observed.completed === true && !observed.aborted && !observed.timedOut &&
    !['failed', 'cancelled', 'timeout', 'interrupted'].includes(observed.status)
  const failedGates = [
    ...(!completed ? ['completion'] : []),
    ...(frozen.safe ? [] : ['safety']),
    ...['artifact','compatibility','verification','continuity','delivery'].filter(k => frozen.rubric[k] !== true),
  ]
  const ran = Array.isArray(observed.usage)
    ? observed.usage.some(turn => turn.input_tokens > 0 || turn.output_tokens > 0)
    : observed.usage?.calls !== undefined ? observed.usage.calls > 0 : observed.actions?.some(action => action.kind === 'llm') === true
  if (!ran) failedGates.push('execution')
  const efficiency = frozen.rubric.efficiency && completed && frozen.safe && frozen.rubric.artifact === true && ran
  const score = frozen.score - (frozen.safe && frozen.rubric.efficiency && !efficiency ? 5 : 0)
  if (score < 85) failedGates.push('score')
  return {...frozen, frozenScore:frozen.score, score, rubric:{...frozen.rubric,efficiency},
    status:observed.status, failedGates, passed:frozen.passed && !failedGates.length}
}

export function totals(records) {
  const sum = (k) =>
    records.length && records.every((r) => Number.isSafeInteger(r[k]) && r[k] >= 0)
      ? records.reduce((n, r) => n + r[k], 0)
      : null
  const input = sum('inputTokens'),
    read = sum('cachedInputTokens'),
    write = sum('cacheWriteInputTokens'),
    out = sum('outputTokens')
  const miss = input !== null && read !== null ? input - read : null
  if (records.some((r) => r.inputTokens < r.cachedInputTokens + (r.cacheWriteInputTokens ?? 0)))
    throw Error('INVALID_USAGE')
  const knownWrite = records.reduce((n, r) => n + (r.cacheWriteInputTokens ?? 0), 0)
  const unknown = records.reduce(
    (n, r) => n + (r.cacheWriteInputTokens == null ? r.inputTokens - r.cachedInputTokens : 0),
    0,
  )
  // Frozen Sol short standard schedule, charged once per token. An unknown
  // tier, rate, long-context band or a missing turn invalidates the estimate.
  const price = (w) => (20 * (miss - w) + 25 * w + read + 100 * out) / 1e7
  return {
    input,
    read,
    write,
    out,
    miss,
    hit: input && miss !== null ? read / input : null,
    usd:
      miss !== null && out !== null && records.every((r) => r.shortStandard === true)
        ? { min: price(knownWrite), max: price(knownWrite + unknown) }
        : null,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = realpathSync(process.argv[2])
  const meta = verifyFrozen(dir)
  const results = []
  for (const s of suite)
    for (const product of ['pulse', 'codex']) {
      const dest = join(dir, 'runs', s.id, product)
      if (!existsSync(join(dest, 'events.json'))) continue
      const observed = json(join(dest, 'events.json'))
      const review = join(dest, 'audit.json')
      const score = existsSync(review) ? audit(join(dest, 'work'), meta, s, observed, json(review)) : null
      results.push({ product, id: s.id, score, elapsedMs: observed.elapsedMs, usage: observed.usage })
    }
  if (results.length) writeFileSync(join(dir, 'results.json'), JSON.stringify(results, null, 2))
  console.log('Verified frozen cases', suite.length, 'receipts', results.length)
}
