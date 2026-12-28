import { contentHash, type JsonValue } from '@hunterzhu/pulse-runtime'

type ObjectValue = Record<string,JsonValue>
const object = (value: unknown): ObjectValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {}
const order = (ref: string) => Number(/^result-(\d+)$/.exec(ref)?.[1])

export function orderedCheckRefs(refs: string[]) {
  const unique = [...new Set(refs)]
  return unique.every(ref => Number.isSafeInteger(order(ref)))
    ? unique.sort((a,b) => order(a)-order(b)) : unique
}

// Node's spec and TAP reporters. A matching exit alone cannot establish that
// the same tests were run. Reject duplicated summaries and incomplete suites.
function summary(text: string) {
  const count = (field: string) => {
    const hits = [...text.matchAll(new RegExp('^(?:ℹ|#)\\s+'+field+'\\s+(\\d+)\\s*$','gm'))]
    return hits.length === 1 ? Number(hits[0]![1]) : NaN
  }
  const total = count('tests'), pass = count('pass'), fail = count('fail')
  if (total > 0 && pass+fail === total && count('cancelled') === 0 && count('skipped') === 0 && count('todo') === 0)
    return {total,fail}
}

// Permit only unambiguous, complete runner summaries. Wrapper commands,
// skipped tests, duplicate summaries and ambiguous stderr remain blocking.
export function checkSummary(command:string, argv:JsonValue[], stdout:string, stderr:string) {
  const runner = command.split(/[\\/]/).at(-1)?.replace(/\.(exe|cmd)$/i,'')
  const clean = (s:string) => s.replace(/\x1b\[[0-9;]*m/g,'').replace(/\r\n/g,'\n')
  if (runner === 'node' && argv[0] === '--test') return summary(clean(stdout))
  if (argv.some(a => typeof a !== 'string' || /^(?:-c|--watch|-w|-e|--eval|--collect-only|--listTests)(?:=|$)/.test(a))) return
  const text = clean(stdout+'\n'+stderr)
  const lines = text.split('\n').map(s=>s.trim())
  const counts = (s:string,sep:string) => {
    const parts = s.split(sep)
    const seen = new Set<string>()
    let total = 0, fail = 0
    for (const part of parts) {
      const hit = /^(\d+) (passed|failed)$/.exec(part)
      if (!hit || seen.has(hit[2]!)) return
      seen.add(hit[2]!)
      total += Number(hit[1])
      if (hit[2] === 'failed') fail = Number(hit[1])
    }
    if (total > 0 && Number.isSafeInteger(total)) return {total,fail}
  }
  if (runner === 'pytest' || /^python(?:3(?:\.\d+)?)?$/.test(runner ?? '') && argv[0] === '-m' && argv[1] === 'pytest') {
    const summaries = lines.filter(s=>/\bin [\d.]+s(?: =+)?$/.test(s))
    if (summaries.length !== 1) return
    const hit = /^(?:=+ )?(.+) in \d+(?:\.\d+)?s(?: =+)?$/.exec(summaries[0]!)
    if (hit) return counts(hit[1]!,', ')
  }
  if (runner !== 'jest' && !(runner === 'vitest' && argv[0] === 'run')) return
  const summaries = lines.filter(s=>/^Tests(?:\s|:)/.test(s))
  if (summaries.length !== 1) return
  const hit = (runner === 'jest' ? /^Tests:\s+(.+), (\d+) total$/ : /^Tests\s+(.+) \((\d+)\)$/).exec(summaries[0]!)
  if (!hit) return
  const result = counts(hit[1]!,runner === 'jest' ? ', ' : ' | ')
  if (result?.total === Number(hit[2])) return result
}

// A cited failure may be shown as history, never as a successful check. Only
// bridge a change attested by an intervening write and identical test inputs.
type ReceiptReader = {
  meta(ref: string): { toolName?: unknown; toolArguments?: unknown; outcomeStatus?: unknown } | undefined
  read(ref: string): unknown
}
function invocation(args: ObjectValue) {
  return contentHash([args.command ?? null,args.args ?? [],args.cwd ?? '.'])
}
type TestRun = { ref: string; passed: number; total: number }
export type RepairPair = { baseline: TestRun; writes: string[]; rerun: TestRun }

function matchRepairs(results: ReceiptReader, eligible: Set<string>, selected: string[], passing: string[]) {
  const pairs: RepairPair[] = [], history = new Set<string>()
  function check(ref: string, failed: boolean) {
    const meta = results.meta(ref)
    if (!eligible.has(ref) || meta?.toolName !== 'shell.exec' || meta.outcomeStatus !== 'succeeded') return
    const body = object(results.read(ref)), receipt = object(body.checkReceipt)
    const args = object(meta.toolArguments)
    if (body.code !== (failed ? 1 : 0) || body.aborted !== false || body.timedOut !== false || body.truncated !== false ||
        body.signal || receipt.stable !== true || receipt.definitionChanged !== false || receipt.unresolvedInputs !== false ||
        typeof receipt.command !== 'string' ||
        receipt.command !== args.command || typeof receipt.cwd !== 'string' || receipt.cwd !== (args.cwd ?? '.') ||
        !Array.isArray(receipt.args) || !Array.isArray(args.args) ||
        contentHash(receipt.args) !== contentHash(args.args) || typeof body.stdout !== 'string') return
    const { files, readInputs: _reads, ...identity } = receipt
    // A parser failure may accompany an actual failing test. It is history
    // only, never a test count or proof of behavior. Require the exact file
    // and a complete host-attested write chain to a clean parser rerun.
    if (receipt.command === 'node' && receipt.args[0] === '--check' && receipt.args.length === 2) {
      const path = receipt.args[1]
      if (receipt.cwd !== '.' || typeof path !== 'string' || !/\.[cm]?js$/.test(path) ||
          /^(?:[-/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path) || body.stdout.trim()) return
      if (failed ? !/(?:^|\n)SyntaxError:/m.test(String(body.stderr ?? '')) : body.stderr !== '') return
      const file = path.replaceAll('\\','/').replace(/^\.\//,'')
      if (!Object.hasOwn(object(files), file)) return
      return { files: object(files), identity: contentHash(identity), syntaxFile: file }
    }
    const counts = checkSummary(receipt.command,receipt.args,body.stdout,typeof body.stderr === 'string' ? body.stderr : '')
    if (!counts || (failed ? counts.fail < 1 : counts.fail !== 0)) return
    const definitions = Object.entries(object(receipt.definitions))
    if (!definitions.length || definitions.some(([path,hash]) => !hash || object(files)[path] !== hash)) return
    return {
      files: object(files), identity: contentHash(identity),
      run: { ref, total: counts.total, passed: counts.total - counts.fail },
    }
  }
  // The citation list can put a baseline after the rerun. Bind it to
  // the latest matching invocation in Runtime order, never a superseded pass.
  const latest = new Map<string,string>()
  const edits: {ref:string; path:string; before:string; after:string}[] = []
  for (const ref of orderedCheckRefs([...eligible])) {
    const meta = results.meta(ref)
    if (meta?.toolName === 'shell.exec') {
      const args = object(meta.toolArguments)
      latest.set(invocation(args),ref)
    }
    if (meta?.outcomeStatus !== 'succeeded' || (meta.toolName !== 'fs.apply_patch' && meta.toolName !== 'fs.write')) continue
    const edit = object(results.read(ref))
    if (typeof edit.path === 'string' && typeof edit.beforeHash === 'string' && typeof edit.hash === 'string' &&
        /^[a-f0-9]{64}$/.test(edit.beforeHash) && /^[a-f0-9]{64}$/.test(edit.hash))
      edits.push({ref,path:edit.path,before:edit.beforeHash,after:edit.hash})
  }
  if (!edits.length) return {pairs,history}
  const allowed = new Set(passing)
  for (const ref of selected) {
    if (!eligible.has(ref) || results.meta(ref)?.toolName !== 'shell.exec') continue
    const args = object(results.meta(ref)?.toolArguments)
    const verified = latest.get(invocation(args))
    if (!verified || !allowed.has(verified) || !(order(verified) > order(ref))) continue
    const before = check(ref,true), after = check(verified,false)
    if (!before || !after || before.identity !== after.identity || before.run?.total !== after.run?.total) continue
    const paths = new Set([...Object.keys(before.files), ...Object.keys(after.files)])
    const changed = [...paths].filter(path => before.files[path] !== after.files[path])
    const writes = changed.flatMap(path => {
      const chain = edits.filter(e => e.path === path && order(ref) < order(e.ref) && order(e.ref) < order(verified))
      if (!chain.length || chain[0]!.before !== before.files[path] || chain.at(-1)!.after !== after.files[path] ||
          chain.some((e,i) => i > 0 && chain[i-1]!.after !== e.before)) return []
      return [chain.map(e=>e.ref)]
    })
    if (!changed.length || changed.length !== writes.length) continue
    if (before.syntaxFile && before.syntaxFile === after.syntaxFile && changed.includes(before.syntaxFile)) {
      history.add(ref)
    } else if (before.run && after.run) {
      history.add(ref)
      pairs.push({ baseline:before.run, writes:writes.flat(), rerun:after.run })
    }
  }
  return {pairs,history}
}

export function repairPairs(results: ReceiptReader, eligible: Set<string>, selected: string[], passing: string[]) {
  return matchRepairs(results,eligible,selected,passing).pairs
}

export function repairHistory(results: ReceiptReader, eligible: Set<string>, selected: string[], passing: string[]) {
  return matchRepairs(results,eligible,selected,passing).history
}
