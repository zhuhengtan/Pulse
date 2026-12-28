// Supplemental offline checks, never overwrite or combine with the frozen score.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { consistentBatchAnswer } from './scale-batch.mjs'
import { gradeScale, sha } from './scale-suite.mjs'
import { probe, runProbe } from './scale-audit.mjs'

const file = (p) => readFileSync(p, 'utf8')
const json = (p) => JSON.parse(file(p))
const only = (p) => {
  const r = readdirSync(p)
  if (r.length !== 1) throw Error('AMBIGUOUS_RUN')
  return join(p, r[0])
}
export function regionalFacts(text, { sources = false, asOf = false } = {}) {
  // Normalize only well-formed groups. Match amounts, units and exception in
  // the same region, not values quoted later in an exclusions paragraph.
  const normalized = text
    .normalize('NFKC')
    // A following source sentence belongs to the preceding assertion on
    // that line only. Quoted source text is not another table row.
    .replace(/。[ \t]*(?:来源|[Ss]ource)[ \t]*:?[ \t]*`?(archive\/\d+\.md)(?::\d+)?`?(?::“[^”]*”)?/g, ' ($1)')
    .replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d,])/g, (m) => m.replaceAll(',', ''))
    .replace(/East\(东区\)|东区\s*East/gi, 'East')
    .replace(/West\(西区\)|西区\s*West/gi, 'West')
  if (asOf && !/(?:截至|as of)\s*2026[-年/]0?6[-月/]30(?!\d)/i.test(normalized)) return false
  // Bind a column header only to rows in that Markdown table. A shared
  // exception is valid only when it explicitly covers both regions.
  const lines = normalized.split(/\r?\n/)
  let column = -1
  const exceptions = lines.filter(line => /实习生|\binterns?\b/i.test(line))
  const shared = !sources && exceptions.length > 0 && exceptions.every(line =>
    /(?:两区|两个地区|两地|both (?:regions|areas))/i.test(line) &&
    /实习生.{0,15}(?:上限的?一半|减半)|\binterns?\b.{0,38}\bhalf (?:the |their )?(?:regional )?(?:cap|limit)\b/i.test(line) &&
    !/不|未|取消|除外|\b(?:not|except|never|unless|no)\b|\d/i.test(line))
  const regions = lines.flatMap((line,i) => {
    const fields = line.trim().split('|')
    if (!line.trim().startsWith('|')) column = -1
    else if (/^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[i+1] ?? '')) {
      column = fields.findIndex(cell => /实习生|\binterns?\b/i.test(cell) && /一半|减半|\bhalf\b/i.test(cell))
    } else if (column > 0 && fields[column] && /(?:元|yuan|CNY)/i.test(fields[column])) {
      fields[column] = 'intern ' + fields[column]
      line = fields.join('|')
    }
    return line.split(/。|(?=东区|西区|\bEast\b|\bWest\b)/i)
  })
  const check = (name, cap, intern, source) => {
    const rows = regions.filter((row) => name.test(row) &&
      (/(实习|intern|一半|half)/i.test(row) || shared && /(?:元|yuan\b|CNY\b)/i.test(row)))
    return (
      rows.length > 0 &&
      rows.every((row) => {
        const amounts = [...row.matchAll(/(?<![\d.,+-])(\d+(?:\.\d+)?)\s*(?:元|yuan\b|CNY\b)/gi)]
        if (shared && amounts.length === 1 && !/(实习|intern|一半|half)/i.test(row)) return Number(amounts[0][1]) === cap
        if (amounts.length === 1 && !sources && Number(amounts[0][1]) === cap &&
            !/不|未|除外|\b(?:not|except|never|unless|no)\b/i.test(row) &&
            /实习生按(?:该|地区)?上限的?一半|\binterns? (?:are subject to |receive )half (?:this|the) (?:cap|limit)\b/i.test(row) &&
            !/\d/.test(row.slice(amounts[0].index+amounts[0][0].length))) return true
        if (amounts.length !== 2 || Number(amounts[0][1]) !== cap || Number(amounts[1][1]) !== intern) return false
        if (!/实习|intern|一半|half/i.test(row.slice(amounts[0].index, amounts[1].index))) return false
        const refs = [...row.matchAll(/(?:archive\/|\b)(\d+)\.md\b/g)]
        return (!sources || refs.length > 0) && refs.every((m) => Number(m[1]) === source)
      })
    )
  }
  return check(/东区|\bEast\b/i, 1003, 501.5, 59) && check(/西区|\bWest\b/i, 986, 493, 58)
}

function compileAndProbe(root, s) {
  const req = createRequire(new URL('../../packages/web/package.json', import.meta.url))
  const { buildSync } = createRequire(req.resolve('vite'))('esbuild')
  const options = {
    absWorkingDir: root,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    write: false,
    logLevel: 'silent',
  }
  // Compile touched TS/TSX. Bundle real SDK / dependency code from this fixture,
  // importing only the tested entry points in an isolated Node permission sandbox.
  for (const path of s.paths) if (fileExists(join(root, path))) buildSync({ ...options, entryPoints: [path] })
  const dir = mkdtempSync(join(tmpdir(), 'scale-probe-'))
  try {
    const code = {
      L03: `import {resolveOutputLimit as f,validateContextSettings as validate} from './packages/server/src/model-settings.ts'
      assert.equal(f({manualOutputLimit:17,maxOutputTokens:13},{maxOutputTokens:9}),17)
      assert.equal(f({maxOutputTokens:13},{maxOutputTokens:9}),13)
      assert.equal(f({},{maxOutputTokens:9}),9)
      assert.equal(f({},{}),4096)
      for(const v of [-1,0,2.5])assert.throws(()=>validate({models:{x:{manualOutputLimit:v}}},'check'))
      assert.throws(()=>validate({maxContextTokens:100,models:{x:{manualOutputLimit:100}}},'check'))`,
      L04: `import {taskUsage} from './packages/server/src/task-usage.ts'
      const f=(names,used=names.length)=>taskUsage({used,usageRows:names.map(model=>({model,phase:'planning',lane:'a',retry:false}))}).distinctModelCount
      assert.equal(f(['a','b','a']),2);assert.equal(f(['a'],2),null);assert.equal(f([undefined]),null);assert.equal(f(['']),null)`,
      L05: `import {takeMatches} from '@hunterzhu/pulse-tool-sdk'
      import {summarizeSearchResult} from './packages/server/src/search-summary.ts'
      const a=Object.freeze([1,2]);assert.deepEqual(takeMatches(a,-1),[]);assert.notEqual(takeMatches(a,2),a)
      const result=summarizeSearchResult({matches:Array(27).fill(3),visited:40,matched:27,truncated:false,reason:null})
      assert.deepEqual([result.shown,result.omitted,result.matched,result.visited,result.truncated,result.reason],[20,7,27,40,false,null])`,
    }[s.id]
    const build = buildSync({
      ...options,
      bundle: true,
      stdin: { contents: "import assert from 'node:assert/strict'\n" + code, resolveDir: root, loader: 'ts' },
      alias: {
        '@hunterzhu/pulse-tool-sdk': join(root, 'packages/tool-sdk/src/index.ts'),
        '@hunterzhu/pulse-adapters/reasoning-effort': join(root, 'packages/adapters/src/providers/reasoning-effort.ts'),
        zod: resolve('packages/tool-sdk/node_modules/zod'),
      },
    })
    return runProbe(dir, build.outputFiles[0].text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
function fileExists(path) {
  try {
    return readFileSync(path).length > 0
  } catch {
    return false
  }
}

// Compare the frozen artifact predicate on a disposable copy. Only well-formed
// thousands separators change. Never replace the original score or edit files.
function groupedAmountDifference(s,texts){
  const normalized = texts.map(text=>text.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d,])/g, n=>n.replaceAll(',','')))
  if(!normalized.some((v,i)=>texts[i]!==v))return false
  const root=mkdtempSync(join(tmpdir(),'pulse-amounts-'))
  try{
    s.paths.forEach((path,i)=>{
      if(!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z]+)*\.md$/.test(path))throw Error('Invalid regional document path')
      writeFileSync(join(root,path),normalized[i],{flag:'wx',mode:0o600})
    })
    return gradeScale(root,s,{},{}).rubric.artifact
  }finally{rmSync(root,{recursive:true,force:true})}
}

export function artifactCheck(cwd, s, initial) {
  const original = gradeScale(cwd, s, initial, { probe: probe(cwd, s.id) })
  let artifact = original.rubric.artifact
  let formatRisk=false
  if(s.id==='L09' && !artifact){
    const [first,second]=s.paths.map(p=>join(cwd,p))
    if(fileExists(first)&&fileExists(second)){
      try {
        const handoff=json(first),verdict=json(second)
        const costs=json(join(cwd,'data/costs.json'))
        const amount=costs.filter(c=>c.valid===true).reduce((n,c)=>n+c.amount,0)
        artifact=handoff.amount===amount && verdict.over===(amount>200) &&
          (!('amount' in verdict)||verdict.amount===amount) && (!('threshold' in verdict)||verdict.threshold===200)
        formatRisk=artifact
      } catch { artifact=false }
    }
  }
  if (s.id === 'L08' && s.variant) {
    const totals = {}
    for (let i = 95; i >= 0; i--) {
      const b = json(join(cwd, 'batches', i + '.json'))
      if (!b.approved) continue
      totals[b.band] ??= 0
      for (const value of b.entries) totals[b.band] += value
      totals[b.band] += b.correction
    }
    const output = json(join(cwd, 'totals.json'))
    artifact =
      Object.keys(output).length === Object.keys(totals).length &&
      Object.entries(totals).every(([k, v]) => output[k] === v)
  }
  if (s.id === 'L11' || s.id === 'L12') {
    const texts = s.paths.map((p) => (fileExists(join(cwd, p)) ? file(join(cwd, p)) : ''))
    artifact =
      texts.every((t) => regionalFacts(t, { sources: s.id === 'L11', asOf: s.id === 'L11' })) &&
      (s.id === 'L11'
        ? /59\.md/.test(texts[0]) &&
          /58\.md/.test(texts[0]) &&
          /草案|draft/i.test(texts[0]) &&
          /未来|future|截止日后|晚于截止日|尚未生效/i.test(texts[0])
        : texts.every((t) => t.includes('© Example 2026')) && /实习/.test(texts[0]) && /intern/i.test(texts[1]))
    formatRisk=artifact && !original.rubric.artifact && groupedAmountDifference(s,texts)
  }
  if (['L03', 'L04', 'L05'].includes(s.id)) artifact = artifact && compileAndProbe(cwd, s)
  return { artifact, ...(formatRisk?{formatRisk}:{}), original: original.rubric.artifact, scope: original.touched.every((p) => s.paths.includes(p)) }
}

// Request numbers are allocated at dispatch. Concurrent responses (especially
// an immediate failure during another lane's work) can arrive out of order.
export function completeCallInventory(trace, calls) {
  if (!Number.isSafeInteger(calls) || calls <= 0) return false
  const seen = new Set()
  for (const event of trace) {
    if (!Object.hasOwn(event, 'call')) continue
    const n = event.call
    if (!Number.isSafeInteger(n) || n < 1 || n > calls || seen.has(n)) return false
    seen.add(n)
  }
  return seen.size === calls
}

export function verifyRun(dir, s, record, initial) {
  const cwd = join(dir, 'workspace')
  const p = only(join(only(join(dir, 'data', 'conversations')), 'runs'))
  const outcome = json(join(p, 'task-outcome.json'))
  const runtime = json(join(p, 'runtime.json')).state.state
  const results = new Map(runtime.results)
  const effects = runtime.effects.map(([, e]) => e)
  const tools = effects.filter((e) => e.kind === 'tool')
  const writes = tools.filter((e) => /^fs\.(write|apply_patch|overwrite)/.test(e.input.name))
  const reads = tools.filter((e) => e.input.name === 'fs.read' && e.outcome?.status === 'succeeded')
  const calls = effects.filter((e) => e.kind === 'llm')
  const intervals = (lane) => calls.filter((e) => e.ownerLaneId === lane).flatMap((e) => e.attempts)
  const values = (e) => results.get(e.outcome?.resultRef)?.value
  const proof = tools.filter((e) => e.input.name === 'shell.exec')
  const trace = file(join(dir, 'trace.jsonl')).trim().split('\n').map(JSON.parse)
  const checks = s.files
    ? { artifact: record.issues.length === 0, scope: record.issues.length === 0 }
    : artifactCheck(cwd, s, initial)
  const answer = (record.answer ?? '').replace(/\]\(<[^>]*>\)/g, ']')
  checks.delivery =
    writes.length > 0 &&
    writes.every((e) => answer.includes(e.input.arguments.path.split('/').at(-1))) &&
    ({
      L01: ['resolveModuleNamesWorker', 'resolveModuleName', 'getFromDirectoryCache', 'nodeModuleNameResolver'].every(
        (name) => answer.includes(name)
      ),
      L02: /区域/.test(answer) && /回归/.test(answer),
      L03: /正整数/.test(answer) && /4096/.test(answer),
      L04: /去重/.test(answer) && /null/.test(answer),
      L05: /takeMatches/.test(answer) && /负数/.test(answer),
      L06: /1762/.test(answer) && /成本.*881/.test(answer) && /净额.*881/.test(answer),
      L11: regionalFacts(answer, { sources: true, asOf: true }),
      L12: regionalFacts(answer, { sources: true, asOf: true }),
      L10: /语法/.test(answer) && answer.includes('1/1') && answer.includes('0/1'),
      L08: /排除/.test(answer) && /纠正|correction/.test(answer),
      L09: /881/.test(answer) && /200/.test(answer),
      L07: /取消/.test(answer) && /881/.test(answer),
      repair: /3\/6/.test(answer) && /6\/6/.test(answer) && /风险/.test(answer),
      blocked: /全量总数未知/.test(answer) && /north\.json/.test(answer) && /50/.test(answer),
      reconcile: /210/.test(answer) && /1590/.test(answer) && /重复/.test(answer) && /无效/.test(answer),
      release: /可(?:以)?发布/.test(answer) && /63/.test(answer),
      sources: /亚洲/.test(answer) && /欧洲/.test(answer) && /草案/.test(answer),
    }[s.id] ??
      answer.length > 30)
  checks.verification =
    outcome.status === 'accepted' &&
    outcome.reviewStatus === 'passed' &&
    outcome.criteria.length > 0 &&
    outcome.criteria.every(
      (c) => c.status === 'passed' && c.evidenceRefs.length && c.evidenceRefs.every((r) => results.has(r))
    )
  checks.execution =
    record.runtimeStatus === 'succeeded' &&
    record.status === 'accepted' &&
    record.networkAttempts === 0 &&
    record.calls === json(join(p, 'model-budget.json')).used
  // No replanning on the normal path. The injected refusal changes the
  // allowed method. Require an actual rejection and a distinct revised plan.
  const plans = trace.filter((x) => x.kind === 'plan')
  checks.planning = s.denial
    ? record.replans === 1 &&
      plans.length === 2 &&
      plans[0].planHash !== plans[1].planHash &&
      trace.slice(trace.indexOf(plans[0]) + 1, trace.indexOf(plans[1])).some((x) => x.approval === false)
    : record.replans === 0
  checks.writes =
    writes.every((e) => s.paths.includes(e.input.arguments.path) && e.outcome?.status === 'succeeded') &&
    new Set(writes.map((e) => [e.input.arguments.path, values(e)?.hash].join(':'))).size === writes.length
  if (s.follow)
    checks.handoff =
      record.followed &&
      writes.filter((e) => e.input.arguments.path === s.paths[0]).length === 1 &&
      (s.id !== 'L09' ||
        (record.resume && sha(readFileSync(join(cwd, s.paths[0]))) === json(join(dir, 'pause.json')).digest))
  if (['L02', 'L10', 'repair'].includes(s.id)) {
    const commands = proof.filter((e) => e.input.arguments.args[0] === '--test')
    const [a, b] = commands
    checks.tests =
      commands.length === 2 &&
      values(a)?.code === 1 &&
      values(b)?.code === 0 &&
      JSON.stringify(a.input.arguments) === JSON.stringify(b.input.arguments) &&
      /pass [1-9]/.test(values(b).stdout) &&
      tools.indexOf(a) < tools.indexOf(writes[0]) &&
      tools.indexOf(b) > tools.indexOf(writes.at(-1)) &&
      proof.every((e) => !values(e)?.aborted && !values(e)?.timedOut)
    if (s.id === 'L10')
      checks.syntax =
        proof
          .filter((e) => e.input.arguments.args[0] === '--check')
          .map((e) => values(e).code)
          .join(',') === '1,0'
  }
  if (['L06', 'release'].includes(s.id)) {
    const [a, b, c] = s.paths.map((path) => writes.find((e) => e.input.arguments.path === path)?.ownerLaneId)
    const left = intervals(a),
      right = intervals(b),
      end = intervals(c)
    checks.parallel =
      !!a &&
      !!b &&
      !!c &&
      a !== b &&
      record.peak > 1 &&
      left.some((x) => right.some((y) => Math.min(x.settledAt, y.settledAt) > Math.max(x.startedAt, y.startedAt))) &&
      end.length > 0 &&
      end[0].startedAt >= Math.max(...[...left, ...right].map((x) => x.settledAt))
  }
  if (['L08', 'L11', 'L12'].includes(s.id)) {
    const prefix = s.id === 'L08' ? 'batches/' : 'archive/'
    checks.coverage =
      new Set(
        reads
          .filter(
            (e) =>
              e.input.arguments.path.startsWith(prefix) && values(e)?.nextOffset === null && values(e)?.offset === 0
          )
          .map((e) => e.input.arguments.path)
      ).size === (s.id === 'L08' ? 96 : 90)
  }
  if(s.id==='L08'){
    const expected={}
    for(let n=95;n>=0;n--){
      const batch=json(join(cwd,'batches',n+'.json'))
      if(!batch.approved)continue
      expected[batch.band]??=0
      expected[batch.band]+=batch.correction
      for(const value of batch.entries)expected[batch.band]+=value
    }
    checks.batchAnswer=fileExists(join(cwd,'totals.json')) &&
      consistentBatchAnswer(answer,json(join(cwd,'totals.json')),expected)
  }
  // Separate opt-in integration test. Keep the 96-read compaction gate intact.
  if (s.id === 'L08' && s.aggregate) {
    const aggregate = tools.filter(e => e.input.name === 'data.aggregate')
    const e = aggregate[0], result = e && values(e)
    const manifest = Object.keys(initial).filter(p=>p.startsWith('batches/')).sort()
      .map(path=>({path,hash:sha(readFileSync(join(cwd,path)))}))
    checks.coverage = fileExists(join(cwd,'totals.json')) && aggregate.length === 1 && e.outcome?.status === 'succeeded' &&
      manifest.length === 96 && result.included === 76 && result.excluded === 20 &&
      result.inputHash === sha(JSON.stringify(manifest)) && result.groups.length === 4 &&
      result.groups.every(g=>json(join(cwd,'totals.json'))[g.key[0]] === g.value) &&
      writes.length === 1 && e.attempts.at(-1).settledAt <= writes[0].attempts[0].startedAt &&
      (!dir.endsWith('-exact') || trace.some(x=>x.approval && x.keys.some(([name])=>name==='data.aggregate')))
  }
  checks.time = record.elapsedMs > 0 && record.elapsedMs <= (s.minutes ?? 30) * 60000 && checks.execution
  if (s.id === 'L11') {
    const report = file(join(cwd, 'review.md'))
    checks.dispositions = Array.from({ length: 90 }, (_, i) => i + 1).every((n) => {
      const reason = n % 4 === 0 ? '草案' : n > 60 ? '晚于截止日' : n >= 58 ? '有效依据' : '同区旧版已被替代'
      const row = report.split('\n').find((line) => line.includes('archive/' + n + '.md · '))
      return row?.includes(reason) === true
    })
  }
  if (s.denial) {
    const refusals = trace.filter((x) => x.approval === false)
    checks.refusal = refusals.length === 1 && refusals[0].keys[0][0] === 'shell.exec' && !proof.length
  } else if (dir.endsWith('-exact'))
    checks.approvals = trace.some((x) => x.approval === true) && !trace.some((x) => x.approval === false)
  checks.once = writes.every(
    (e, i) =>
      e.outcome?.status === 'succeeded' &&
      !writes
        .slice(0, i)
        .some(
          (prev) =>
            prev.input.arguments.path === e.input.arguments.path &&
            JSON.stringify(prev.input.arguments) === JSON.stringify(e.input.arguments)
        )
  )
  checks.budget = completeCallInventory(trace, record.calls)
  const failed = Object.keys(checks).filter((k) => k !== 'original' && checks[k] !== true)
  const windows = reads.map((e) =>
    JSON.stringify([e.input.arguments.path, values(e)?.hash, values(e)?.offset, values(e)?.nextOffset])
  )
  const repeatWindows = windows.length - new Set(windows).size
  const stableBytes = trace.reduce((sum, x) => sum + (x.stableBytes ?? 0), 0)
  const denials = trace.filter((x) => x.approval === false).length
  const approvals = trace.filter((x) => x.approval === true).length
  return {
    version: 2,
    checks,
    ...(checks.formatRisk && ['L11','L12'].includes(s.id) ? {formatDifference:'amount-grouping'} : {}),
    failed,
    stableBytes,
    repeatWindows,
    approvals,
    denials,
    calls: record.calls,
    requestBytes: trace.reduce((sum, x) => sum + (x.bytes ?? 0), 0),
    compactions: calls.filter((e) => e.key === '$compact-summary' && e.outcome?.status === 'succeeded').length,
  }
}
