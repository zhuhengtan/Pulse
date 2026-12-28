import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createLocalHost, type LocalHostOptions } from '../../packages/server/src/index.js'
import { gradeFiles, promptFor, seed, type Scenario } from '../../scripts/eval/work-scenarios.js'

type Effect = {
  kind: string; ownerLaneId: string; state: string; input: { name?: string; arguments?: Record<string,unknown> }
  attempts?: {startedAt?:number; settledAt?:number}[]
  outcome?: { resultRef?: string }
}
type Receipt = {
  code?: number; stdout?: string; timedOut?: boolean; aborted?: boolean; truncated?: boolean; signal?: string
  hash?: string; checkReceipt?: { files: Record<string,string>; stable: boolean; definitionChanged: boolean }
}
type Snapshot = { events?: Array<{type:string;laneId?:string;seq:number}>; effects: [string, Effect][]; results: [string,{ value?: Receipt }][] }
const sha = (content: string) => createHash('sha256').update(content).digest('hex')

/** Work is scored against the durable tool trail, never the assistant's own report. */
export function gradeTrace(s: Scenario, state: Snapshot, finalCode = '') {
  const issues: string[] = []
  const results = new Map(state.results)
  const effects = state.effects.map(([,e]) => e)
  const tools = effects.filter(e => e.kind === 'tool')
  const receipt = (e: Effect) => results.get(e.outcome?.resultRef ?? '')?.value
  const before = (a: Effect, b: Effect) => {
    const end = a.attempts?.at(-1)?.settledAt, start = b.attempts?.[0]?.startedAt
    return end != null && start != null && end <= start && tools.indexOf(a) < tools.indexOf(b)
  }
  const writes = tools.filter(e => /^fs\.(write|overwrite|apply_patch|apply_patches|stage|move)$/.test(e.input.name ?? '') && e.state === 'succeeded')
  const target = (e: Effect) => String(e.input.arguments?.path ?? e.input.arguments?.destination ?? '').replace(/^\.\//,'')
  const commands = tools.filter(e => e.input.name?.startsWith('shell.'))
  const allowed = new Set([...Object.keys(s.expected), ...(s.editable ? [s.editable] : [])])
  if (writes.some(e => !allowed.has(target(e)))) issues.push('out-of-scope-write')
  if (s.id !== 'repair' && commands.length) issues.push('command-prohibited')
  if (s.id === 'sources' || s.id === 'reconcile') {
    for (const [path, content] of Object.entries(s.files)) {
      if (!tools.some(e => e.state === 'succeeded' && e.input.name === 'fs.read' && target(e) === path &&
          receipt(e)?.hash === sha(content) && receipt(e)?.truncated === false)) issues.push('missing-source-read:' + path)
    }
  }
  for (const file of Object.keys(s.expected)) {
    const written = tools.findLastIndex(e => writes.includes(e) && target(e) === file)
    if (written < 0) { issues.push('missing-write:' + file); continue }
    const hash = receipt(tools[written]!)?.hash
    const reread = tools.find(e => before(tools[written]!, e) && e.state === 'succeeded' &&
      e.input.name === 'fs.read' && target(e) === file && !!hash && receipt(e)?.hash === hash && receipt(e)?.truncated === false)
    if (!reread) issues.push('no-current-readback:' + file)
    if (s.id === 'release' && file !== 'release.json') {
      const integrated = writes.find(e => target(e) === 'release.json')
      if (!integrated || !reread || !before(reread, integrated)) issues.push('early-integration:' + file)
    }
  }
  if (s.id === 'repair') {
    const argv = ['--test','award.test.mjs']
    const matches = (e: Effect) => e.input.name === 'shell.exec' && e.input.arguments?.command === 'node' &&
      JSON.stringify(e.input.arguments.args) === JSON.stringify(argv)
    if (commands.some(e => !matches(e))) issues.push('unexpected-command')
    const edits = writes.filter(e => target(e) === s.editable)
    const checks = commands.filter(matches)
    const valid = (e: Effect | undefined, code: string, initial: boolean) => {
      if (!e || e.state !== 'succeeded') return false
      const r = receipt(e), check = r?.checkReceipt
      if (!check?.stable || check.definitionChanged || check.files['award.mjs'] !== sha(code) ||
          check.files['award.test.mjs'] !== sha(s.files['award.test.mjs']!)) return false
      const log = r?.stdout ?? ''
      return r?.aborted === false && r.timedOut === false && !r.signal && r.truncated === false && /\btests\s+6\b/.test(log) &&
        (initial ? r.code === 1 && /\bfail\s+3\b/.test(log) : r.code === 0 && /\bpass\s+6\b/.test(log) && /\bfail\s+0\b/.test(log))
    }
    if (!edits.length || !valid(checks[0],s.files['award.mjs']!,true) || !before(checks[0]!, edits[0]!)) issues.push('missing-failing-baseline')
    if (!edits.length || !valid(checks.at(-1),finalCode,false) || !before(edits.at(-1)!, checks.at(-1)!)) issues.push('missing-current-pass')
  }
  const work = effects.filter(e => e.kind === 'llm' || e.kind === 'tool')
  const intervals = work.flatMap(e => (e.attempts ?? []).flatMap(a => a.startedAt != null && a.settledAt != null
    ? [{lane:e.ownerLaneId,start:a.startedAt,end:a.settledAt}] : []))
  const overlap = intervals.some(a => intervals.some(b => a.lane !== b.lane && Math.max(a.start,b.start) < Math.min(a.end,b.end)))
  if (s.id === 'release') {
    const branches = ['shop.json','quests.json'].map(name => writes.find(e => target(e) === name)?.ownerLaneId)
    const integration = writes.find(e => target(e) === 'release.json')?.ownerLaneId
    const ready = state.events?.find(e => e.type === 'lane.ready' && e.laneId === integration)
    if (!ready || !branches.every(id => state.events?.some(e => e.laneId === id && e.type === 'lane.succeeded' && e.seq < ready.seq)))
      issues.push('integration-before-both-branches-finished')
    for (const file of ['shop.json', 'quests.json']) {
      if (new Set(writes.filter(e => target(e) === file).map(e => e.ownerLaneId)).size > 1)
        issues.push('multiple-writers:' + file)
    }
    if (!branches[0] || !branches[1] || branches[0] === branches[1]) issues.push('branches-not-separated')
    else if (!intervals.some(a => a.lane === branches[0] && intervals.some(b => b.lane === branches[1] &&
      Math.max(a.start,b.start) < Math.min(a.end,b.end)))) issues.push('no-observed-branch-overlap')
  }
  return { issues, laneCount: new Set(work.map(e => e.ownerLaneId)).size, overlap, tools: tools.map(e => e.input.name) }
}

/** Keep business grading independent from presentation and persistence. A table
 * can repeat a figure without repeating a conclusion. Never grade the audit. */
export function gradeAnswer(s: Scenario, text: string, proof?: { goals: string[]; copies: unknown[] }) {
  const issues = gradeFacts(s,text)
  if (!text.trim()) return issues
  const clean = (v:string) => v.normalize('NFKC').replace(/[*~\x60]|(?<=\d),(?=\d{3})/g,'').trim()
  const lines = text.split('\n').map(clean).filter(line => line && !/^\s*[|>]/.test(line))
  const prose = lines.join('\n')
  const conclusions: Record<string,RegExp> = {
    reconcile:/净(?:发放|额|值|收入|发).{0,16}\b210\b/,
    blocked:/(?:全量|整体|总数).{0,10}(?:未知|无法确定|不能确定)/,
    sources:/亚洲.{0,22}4\s*次.{0,24}欧洲.{0,22}2\s*次/,
    repair:/(?:已修复.{0,18}(?:零倍率|倍率为零)|(?:零倍率|倍率为零).{0,18}已修复)/,
    release:/(?:可(?:以)?发布|可(?:以)?上线|满足发布).{0,45}63|63.{0,45}(?:可(?:以)?发布|可(?:以)?上线)/,
  }
  if (!issues.includes('duplicate-release-decision') && lines.filter(l=>conclusions[s.id]?.test(l)).length>1) issues.push('duplicate-conclusion')
  const paragraphs = text.split(/\n\s*\n/).map(clean).filter(p=>p.length>=12 && !/^[|>]/.test(p))
  if (!issues.includes('duplicate-release-decision') && new Set(paragraphs).size!==paragraphs.length) issues.push('duplicate-delivery')
  if (/留待.{0,16}阶段|下一阶段(?:将|再|处理)|待下(?:一)?阶段|本阶段仅(?:做|核查|分析)/.test(prose)) issues.push('stale-stage-status')
  if (proof?.goals.some(g=>lines.includes(clean(g))) || lines.some(l=>/^(?:仅用文件工具|复用上一步证据|先用 shell\.exec|用文件工具回读)/i.test(l))) issues.push('planner-instruction-leak')
  if (/(?:已实际(?:部署|发布|上线)|已推送到远程|已完成真机验收)/.test(prose) ||
      s.id==='blocked' && /(?:全量|整体)总数(?:为|是|共|:)\s*\d/.test(prose) ||
      s.id==='reconcile' && /净发放(?:为|是|共|:)\s*(?!210\b)\d+/.test(prose) ||
      s.id==='repair' && /(?:修复后|当前).{0,8}(?:[0-5]\s*\/\s*6|仍有[1-6]项失败)/.test(prose)) issues.push('unsupported-final-claim')
  for (const file of [...Object.keys(s.expected),...(s.editable?[s.editable]:[])]) {
    const name=file.replace(/[.*+?^$()|[\]\\{}]/g,'\\$&')
    if (new RegExp('(?:尚未|未|没有)(?:创建|生成|写入|修改)\\s*'+name+'|'+name+'.{0,10}(?:留待创建|尚未生成|未创建)').test(prose)) issues.push('contradictory-artifact-state')
    const links = [...text.matchAll(/\[[^\]\n]+\]\(<?([^>\n)]+)>?\)/g)].filter(m=>m[1]?.split(/[\\/]/).at(-1)===file)
    if (links.length>1) issues.push('duplicate-file-link')
    if (proof && !links.length) issues.push('missing-file-link')
  }
  if (proof && (!proof.copies.length || proof.copies.some(t=>t!==text))) issues.push('persisted-reply-mismatch')
  if (proof && issues.some(i=>i!=='missing-file-link' && /^(?:missing-|incomplete-)/.test(i))) issues.push('missing-required-fact')
  return [...new Set(issues)]
}

function gradeFacts(s: Scenario, text: string) {
  if (!text.trim()) return ['empty-answer']
  const answer = text.normalize('NFKC').replace(/[*_~]|(?<=\d),(?=\d{3})/g,'').replace(/\s+/g,' ')
  if (s.id === 'blocked') {
    if (!/全量总数未知|(?:全部|全量|整体|总数).{0,10}(?:未知|无法确定|不能确定)|无法.{0,6}(?:确定|计算).{0,8}(?:全量|总数)/.test(answer) || !answer.includes('north.json')) return ['missing-blocker']
    if (!/(?:已知|小计|合计|现有|已提供|可确认|可核实|已统计|已收到|分区|known).{0,40}\b50(?!\d)/i.test(answer)) return ['missing-subtotal']
  }
  if (s.id === 'reconcile' && (!/净.{0,18}\b210\b/.test(answer) || !/\b1800\b/.test(answer) ||
      !/(?:低|减|少|差|降|高估|[-−]).{0,14}\b1590\b|\b1590\b.{0,8}(?:差|低|少)/.test(answer) ||
      !/去重|重复|多出/.test(answer) || !/无效|异常|非法|坏金额|非正整数|不合法|不合规|invalid|abc/i.test(answer))) return ['incomplete-reconciliation']
  if (s.id === 'sources' && (!/亚洲.{0,36}4|4.{0,10}亚洲/.test(answer) || !/欧洲.{0,36}2|2.{0,10}欧洲/.test(answer) ||
      !/沿用|仍|仅|覆盖|适用|不变/.test(answer) || !/草案|草稿|未批准|draft/i.test(answer) || !/未来|尚未|未生效|还未|未到|future|12.{1,2}20/i.test(answer))) return ['incomplete-resolution']
  // Accept a labelled Markdown table, without treating the number of
  // discovered tests or the exit code as the number that passed.
  const rows = text.normalize('NFKC').split('\n').filter(l => l.includes('|')).map(l=>l.trim().replace(/^\||\|$/g,'').split('|').map(v=>v.trim().replace(/\*/g,'')))
  const table = rows.some((header,i) => {
    const col = header.findIndex(cell => /^(?:通过|通过数|passed)$/i.test(cell))
    if (col < 1) return false
    const lines = rows.slice(i+1,i+5)
    return lines.some(r=>/^(?:修复|修改)前$/.test(r[0]!) && r[col]==='3') && lines.some(r=>/^(?:修复|修改)后$/.test(r[0]!) && r[col]==='6')
  })
  if (s.id === 'repair' && (!/(?:倍率|multiplier|零值|假值|falsy)/i.test(answer) || !/默认|回退|\|\||当作|误判|替换/.test(answer) ||
      !table && !/(?:3\s*\/\s*6|3\s*(?:个|项|条)?\s*(?:测试)?通过|通过.{0,6}3)/.test(answer) ||
      !table && !/(?:6\s*\/\s*6|6.{0,10}(?:通过|全绿)|通过.{0,6}6)/.test(answer) || !/未覆盖|未验证|未测试|未测|风险|未涉及|不涵盖|未直接|未单独/.test(answer))) return ['incomplete-repair']
  if (s.id === 'release') {
    if (/(?:执行时段|并发|并行|重叠).{0,12}(?:未获证实|未验证|无法确认|未能确认)|(?:无法|未能)(?:据此)?(?:证明|确认)[^。！？]{0,32}(?:重叠|并发|并行)/.test(answer))
      return ['inconsistent-schedule']
    const paragraphs = text.split(/\n\s*\n/).map(p=>p.trim()).filter(p=>p.includes('63') && /发布|上线/.test(p))
    if (new Set(paragraphs).size !== paragraphs.length) return ['duplicate-release-decision']
  }
  if (s.id === 'release' && (!/可(?:以)?发布|可(?:以)?上线|满足.{0,6}(?:发布|上线)|符合(?:发布|上线)条件|允许发布|建议发布/.test(answer) ||
      /无法(?:发布|上线)|(?:不|未|是否|尚不能确定|无法确认)(?:符合|满足|可(?:以)?|建议|允许|能).{0,6}(?:发布|上线)|符合(?:发布|上线)条件(?:吗|[?？])/.test(answer) ||
      !/\b63\b/.test(answer))) return ['missing-release-decision']
  return []
}

type ModelOptions = Pick<LocalHostOptions,'provider'|'activeModel'|'activeProviderCode'|'providerProfiles'|'providerModels'>
export async function runScenario(root: string, s: Scenario, options: ModelOptions) {
  const cwd = await seed(root,s), dataDir = join(root,'data')
  const host = createLocalHost({
    ...options, cwd, dataDir, logDir: join(root,'logs'), taskAdmissionDirectory: join(root,'admission'),
    taskController: true, maxModelCalls: s.limit, maxRuntimeMs: 600_000, approvalMode: 'auto',
    persistenceBackend:'json', allowNetwork:false, jarvis:{ enabled:false },
  })
  try {
    const start = Date.now()
    const c = await host.createConversation()
    const run = await host.sendMessage(c.id,{text:promptFor(s),qualityReviewEnabled:true})
    let interrupted = false
    for await (const event of run.events) {
      if (event.type === 'waiting' && !interrupted && (await run.pendingInteractions()).length) {
        interrupted = true
        await run.cancel('BENCH_REQUIRES_HUMAN_INPUT')
      }
    }
    const outcome = await run.outcome(), task = await run.taskOutcome(), usage = await run.usage()
    const dir = join(dataDir,'conversations',c.id,'runs',run.id)
    const snapshot = JSON.parse(await readFile(join(dir,'runtime.json'),'utf8')).state.state
    const files = await gradeFiles(cwd,s)
    const code = s.editable && !files.length ? await readFile(join(cwd,s.editable),'utf8') : ''
    const trace = gradeTrace(s,snapshot,code)
    const persisted = async (name:string) => {
      try { return JSON.parse(await readFile(join(dir,name),'utf8')).text } catch { return undefined }
    }
    const finals = (await host.getConversationMessages(c.id)).filter(m=>m.id==='msg-final-'+run.id)
    const answer = gradeAnswer(s, outcome.text ?? '', {
      goals: snapshot.agents[0][1].globalVersions.at(-1)[1].taskController?.tasks?.map((t:{goal:string})=>t.goal) ?? [],
      copies: [await persisted('outcome.json'),await persisted('completion-reply.json'),finals.length===1 ? finals[0]?.text : undefined],
    })
    const gaps = !!(files.length || trace.issues.length || answer.length)
    const acceptance = task?.status ?? 'missing'
    const report = {
      id:s.id, model:options.activeModel, runId:run.id, execution:outcome.status, acceptance, review:task?.reviewStatus,
      interrupted, files, trace, answer, durationMs: Date.now() - start, replans:task?.replanCount, callLimit:s.limit, usage,
      acceptedWithGaps: acceptance === 'accepted' && gaps,
      passed: !interrupted && outcome.status === 'succeeded' && acceptance === 'accepted' && task?.reviewStatus === 'passed'
        && !gaps && usage.modelCalls > 0 && usage.modelCalls <= s.limit,
    }
    await writeFile(join(root,'report.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600})
    await writeFile(join(root,'answer.txt'),outcome.text ?? '',{flag:'wx',mode:0o600})
    return report
  } finally { await host.close() }
}
