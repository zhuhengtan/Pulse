import { taskRecordFromGlobal } from './task.js'
import { isRestriction, mandatoryChecks } from './task-controller/intent.js'
import type { AttemptDimensions } from '@hunterzhu/pulse-adapters'

type Metrics = { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; latencyMs?: number }
export type UsageRow = AttemptDimensions & Metrics
const requestTimes = ['queueWaitMs','contextBuildMs','providerLatencyMs','firstTokenLatencyMs'] as const
const runTimes = ['toolExecutionMs','activeWallMs','presentationMs','evidenceVerificationMs'] as const
export type RunTimings = Partial<Record<typeof runTimes[number],number>>
export function safeRunTimings(value:unknown):RunTimings {
  const result:RunTimings = {}
  if (value && typeof value==='object') for (const k of runTimes) {
    const ms = number((value as RunTimings)[k])
    if (ms!==undefined) result[k]=ms
  }
  return result
}

/** Wall time covered by settled model/tool attempts. Gaps are idle or
 * unobserved. Concurrent intervals contribute only once to activeWallMs. */
export function executionTimings(effects: Iterable<{kind:string;attempts?:readonly {startedAt?:number;settledAt?:number}[]}>):RunTimings {
  const spans:Array<[number,number]> = []
  let tools = 0, hasTool = false
  for (const e of effects) {
    if (e.kind!=='tool' && e.kind!=='llm') continue
    for (const a of e.attempts ?? []) {
      const from = number(a.startedAt), to = number(a.settledAt)
      if (from===undefined || to===undefined || to<from) continue
      spans.push([from,to])
      if (e.kind==='tool') { tools+=to-from; hasTool=true }
    }
  }
  let active = 0, end = 0
  for (const [from,to] of spans.sort((a,b)=>a[0]-b[0])) {
    active+=Math.max(0,to-Math.max(end,from))
    end=Math.max(end,to)
  }
  return {...(spans.length ? {activeWallMs:Math.round(active)} : {}),...(hasTool ? {toolExecutionMs:Math.round(tools)} : {})}
}

function requestTimings(rows: UsageRow[]) {
  const samples = (key:typeof requestTimes[number])=>rows.flatMap(r=>r[key]===undefined ? [] : [r[key]])
  const sum = (key:typeof requestTimes[number])=>{
    const ms = samples(key)
    return ms.length && ms.length===rows.length ? ms.reduce((a,b)=>a+b,0) : null
  }
  const first = samples('firstTokenLatencyMs')
  return {queueWaitMs:sum('queueWaitMs'),contextBuildMs:sum('contextBuildMs'),providerLatencyMs:sum('providerLatencyMs'),
    firstTokenSamples:first.length, firstTokenMeanMs:first.length ? Math.round(first.reduce((a,b)=>a+b,0)/first.length) : null}
}

const number = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
const label = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9._:/-]{1,160}$/.test(s) ? s : 'unknown'

// Whitelist both on write and on read of the persisted ledger. No request content,
// raw headers, account credentials, timestamps or local paths belong in the UI.
export function usageRow(usage: Metrics, purpose?: string, d?: AttemptDimensions): UsageRow {
  const row: UsageRow = {
    phase: label(purpose ?? d?.phase), model: label(d?.model), lane: /^lane-\d+$/.test(d?.lane ?? '') ? d!.lane : 'host',
    retry: d?.retry === true, standardSol: d?.standardSol === true,
  }
  for (const key of ['inputTokens','outputTokens','cachedInputTokens','cacheWriteInputTokens','latencyMs'] as const) {
    const n = number(usage[key])
    if (n !== undefined) row[key] = n
  }
  for(const k of ['contextEstimate','contextLimit','contextReserve'] as const) {
    const v=number(d?.[k])
    if(v!==undefined) row[k]=v
  }
  for (const k of requestTimes) {
    const ms = number(d?.[k])
    if (ms!==undefined) row[k]=ms
  }
  if (d?.apiMode === 'responses' || d?.apiMode === 'chat-completions') row.apiMode = d.apiMode
  if (d?.cacheMode === 'explicit' || d?.cacheMode === 'implicit') row.cacheMode = d.cacheMode
  if (Array.isArray(d?.cacheBreakpoints)) row.cacheBreakpoints = d.cacheBreakpoints.filter(n => Number.isSafeInteger(n) && n >= 0).slice(0,4)
  if (d?.promptVersion === 2) {
    row.promptVersion = 2
    row.cacheBoundaryCount = row.cacheBreakpoints?.length ?? 0
    if (Array.isArray(d.prefixSegments)) row.prefixSegments = d.prefixSegments.slice(0,4).flatMap(segment =>
      segment && ['rules','contract','stage','evidence'].includes(segment.cacheSegment) && Number.isSafeInteger(segment.bytes) && segment.bytes >= 0 &&
      row.cacheBreakpoints?.includes(segment.cacheBoundary) ? [{
        cacheSegment:segment.cacheSegment,bytes:segment.bytes,cacheBoundary:segment.cacheBoundary,
      }] : [])
  }
  if (typeof d?.historyExtensionValid==='boolean') row.historyExtensionValid=d.historyExtensionValid
  if (d?.comparisonScope && ['lane','parallel','review'].includes(d.comparisonScope)) {
    row.comparisonScope=d.comparisonScope
    const type=d.comparisonType
    row.comparisonType=type && ['cache_hit','cache_miss','comparison_response_not_found'].includes(type) ? type : 'unavailable'
    if (type==='cache_miss' && d.cacheMissReason && ['model_changed','prompt_cache_key_changed','service_tier_changed',
        'tools_changed','text_format_changed','reasoning_effort_changed','verbosity_changed','context_compacted','input_changed'].includes(d.cacheMissReason))
      row.cacheMissReason=d.cacheMissReason
    const n=d.comparisonReusableTokens, m=d.estimatedMissedPrefixTokens
    if ((type==='cache_hit' || type==='cache_miss') && m!==undefined && Number.isSafeInteger(m) && m>=0 &&
        (type!=='cache_hit' || m===0) && (n===undefined || Number.isSafeInteger(n) && n>0 && m<=n)) {
      row.estimatedMissedPrefixTokens=m
      if (n!==undefined) row.comparisonReusableTokens=n
    }
  }
  if (d?.firstChangedSegment && ['initial','request-shape','tools','rules','contract','stage','evidence','tail','identical','append'].includes(d.firstChangedSegment)) row.firstChangedSegment=d.firstChangedSegment
  if (d?.cacheMissCategory && ['cold','tools','request-shape','prefix','history','append','identical'].includes(d.cacheMissCategory)) row.cacheMissCategory=d.cacheMissCategory
  if (d?.cacheBoundaryReason && ['review-evidence','planning-rules','worker-history','incremental-tools','task-contract'].includes(d.cacheBoundaryReason)) row.cacheBoundaryReason=d.cacheBoundaryReason
  if (d?.sharedPrefixBytes!==undefined && Number.isSafeInteger(d.sharedPrefixBytes) && d.sharedPrefixBytes>=0) row.sharedPrefixBytes=d.sharedPrefixBytes
  if (d?.toolSetDelta) {
    const {added,removed,changed}=d.toolSetDelta
    if ([added,removed,changed].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=512)) row.toolSetDelta={added,removed,changed}
  }
  if (d?.prefixChange && ['initial','request-shape','messages','append','identical'].includes(d.prefixChange)) row.prefixChange = d.prefixChange
  if (number(d?.reusablePrefixBytes) !== undefined) row.reusablePrefixBytes = d!.reusablePrefixBytes!
  return row
}

// USD per million tokens. OpenAI standard short-context Responses, default 30m
// writes only. Missing write counts are bounded by all non-read input.
export const solRates = { version: 'openai-standard-2026-12-15', input: 2, read: 0.10, write: 2.50, output: 10 }
function price(r: UsageRow) {
  const { inputTokens: n, outputTokens: o, cachedInputTokens: c, cacheWriteInputTokens: w } = r
  if (!r.standardSol || n === undefined || o === undefined || c === undefined || n > 128000 || c > n || (w ?? 0) > n-c) return
  const base = (n-c)*solRates.input + c*solRates.read + o*solRates.output
  const usd = (writes: number) => (base + writes*(solRates.write-solRates.input))/1e6
  return { min: usd(w ?? 0), max: usd(w ?? (n-c)) }
}

function total(rows: UsageRow[], calls = rows.length) {
  const sum = (k: keyof Metrics) => calls && calls === rows.length && rows.every(r => r[k] !== undefined)
    ? rows.reduce((s,r) => s+r[k]!,0) : null
  const inputTokens = sum('inputTokens'), cachedInputTokens = sum('cachedInputTokens')
  const costs = rows.map(price)
  return {
    calls, inputTokens, outputTokens: sum('outputTokens'), cachedInputTokens, cacheWriteInputTokens: sum('cacheWriteInputTokens'),
    uncachedInputTokens: inputTokens !== null && cachedInputTokens !== null ? inputTokens-cachedInputTokens : null,
    cacheHitRate: inputTokens && cachedInputTokens !== null ? cachedInputTokens/inputTokens : null,
    estimatedCost: calls && costs.length === calls && costs.every(Boolean) ? {
      currency:'USD', version:solRates.version,
      min:costs.reduce((s,c) => s+c!.min,0), max:costs.reduce((s,c) => s+c!.max,0),
    } : null,
    retryCount: rows.filter(r => r.retry).length, latencyMs: sum('latencyMs'),
  }
}
// Compare only provider-assessed pairs. A hit lacking its denominator
// counts toward request coverage, never toward the weighted token estimate.
export function prefixStats(rows:ReadonlyArray<Pick<UsageRow,'comparisonScope'|'comparisonType'|'comparisonReusableTokens'|'estimatedMissedPrefixTokens'>>) {
  const pairs=rows.filter(r=>r.comparisonScope)
  if (!pairs.length) return {}
  const conclusive=pairs.filter(r=>r.comparisonType==='cache_hit'||r.comparisonType==='cache_miss')
  const numeric=conclusive.filter(r=>r.comparisonReusableTokens!==undefined && r.estimatedMissedPrefixTokens!==undefined)
  const base=numeric.reduce((sum,r)=>sum+r.comparisonReusableTokens!,0)
  const missed=numeric.reduce((sum,r)=>sum+r.estimatedMissedPrefixTokens!,0)
  const coverage=numeric.length/pairs.length
  return { prefixDiagnostics:{
    comparisons:pairs.length, conclusive:conclusive.length, measurable:numeric.length,
    hits:conclusive.filter(r=>r.comparisonType==='cache_hit').length,
    diagnosticCoverage:conclusive.length/pairs.length, tokenCoverage:coverage,
    prefixUtilization:coverage>=.9 && base>0 && Number.isSafeInteger(base) ? 1-missed/base : null,
    comparisonReusableTokens:base, estimatedMissedPrefixTokens:missed,
  } }
}

export type UsageTotal = ReturnType<typeof total>
const decisions = ['reuse-evidence','repair-citation','repair-answer','verify-only','repair-in-lane','replan-scope','stop-no-progress','stop-blocked'] as const
export function cleanRecoveryCounts(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const selected:Record<string, number> = {}
  for (const key of decisions) {
    const n = (value as Record<string,unknown>)[key]
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) selected[key]=n
  }
  return selected
}
export interface RecoveryCounts { recoveryDecisions?: Record<string,number> | undefined; replanCount?:number|undefined; verificationReuses?:number|undefined }
type Ledger = RecoveryCounts & { workDiagnostics?:unknown; timings?:unknown; used: number; usageRows?: UsageRow[] | undefined; previousUsage?: UsageTotal | undefined }
export function taskUsage(ledger: Ledger, details = true) {
  const rows = (ledger.usageRows ?? []).map(r => usageRow(r,undefined,r))
  const current = total(rows, ledger.used)
  const grouped = (key: 'lane'|'model'|'phase') => {
    const map = new Map<string,UsageRow[]>()
    for (const row of rows) {
      const group = map.get(row[key]) ?? []
      group.push(row)
      map.set(row[key],group)
    }
    return [...map].map(([id,items]) => ({ id,...total(items),...breakdown(items),...prefixStats(items),timings:requestTimings(items) }))
  }
  const breakdown = (list:UsageRow[]) => {
    if (!list.length || list.some(r=>!price(r) || r.cacheWriteInputTokens===undefined)) return {}
    const costBreakdown={input:0,read:0,write:0,output:0}
    for (const r of list) {
      const read=r.cachedInputTokens!, write=r.cacheWriteInputTokens!
      costBreakdown.input+=(r.inputTokens!-read-write)*solRates.input/1e6
      costBreakdown.read+=read*solRates.read/1e6
      costBreakdown.write+=write*solRates.write/1e6
      costBreakdown.output+=r.outputTokens!*solRates.output/1e6
    }
    return {costBreakdown}
  }
  const old = ledger.previousUsage
  const plus = (k: keyof Metrics|'uncachedInputTokens') => old && number(old[k]) !== undefined && current[k] !== null ? old[k]!+current[k]! : null
  const input = plus('inputTokens'), reads = plus('cachedInputTokens')
  const cost = current.estimatedCost, prior = old?.estimatedCost
  const cumulative = old ? {
    calls:(number(old.calls) ?? 0)+current.calls, inputTokens:input, outputTokens:plus('outputTokens'),
    cachedInputTokens:reads, cacheWriteInputTokens:plus('cacheWriteInputTokens'), uncachedInputTokens:plus('uncachedInputTokens'),
    cacheHitRate:input && reads !== null ? reads/input : null,
    retryCount:(number(old.retryCount) ?? 0)+current.retryCount, latencyMs:plus('latencyMs'),
    estimatedCost:cost && prior?.version === cost.version && number(prior.min) !== undefined && number(prior.max) !== undefined
      ? { ...cost,min:prior.min+cost.min,max:prior.max+cost.max } : null,
  } : current
  const recoveryDecisions = cleanRecoveryCounts(ledger.recoveryDecisions)
  const recovery = details && recoveryDecisions ? {
    recoveryDecisions, replanCount:number(ledger.replanCount) ?? null,
    preventedReplans: recoveryDecisions['stop-no-progress'] ?? 0,
    evidenceReuseCount: recoveryDecisions['reuse-evidence'] ?? 0,
    verificationReuseCount:number(ledger.verificationReuses) ?? 0,
    cacheBoundaryCount:rows.reduce((sum,r)=>sum+(r.cacheBreakpoints?.length ?? 0),0),
  } : {}
  const work=cleanWorkDiagnostics(ledger.workDiagnostics)
  const last=rows.findLast(row=>row.contextEstimate!==undefined)
  return { ...current, ...recovery, ...(details&&work?{work}:{}),
    ...(details&&last?{context:{estimated:last.contextEstimate,limit:last.contextLimit,reserve:last.contextReserve}}:{}), cumulative, unreported: Math.max(0,ledger.used-rows.length),
    ...(details ? { ...(current.estimatedCost ? breakdown(rows) : {}), ...prefixStats(rows), timings:{ ...safeRunTimings(ledger.timings), ...requestTimings(rows), reported:rows.length },phaseUsage:grouped('phase'),laneUsage:grouped('lane'),modelUsage:grouped('model'),requests:rows.slice(-64).map(row=>({...row,prefixInvalidationReason:row.prefixChange})) } : {}) }
}

const dimensionNames=['intentRevisions','intentRestrictions','intentRequired','intentConditional','intentRecommended','intentDecisions','intentQuestions','readWindows','readFiles','continuations','approvalDenied','approvalPending','unknownEffects','compactions','repeatedReads','retrievals','residentBytes','storageBytes','flushMs','restoreMs','revisions','checkpoints'] as const
const stages=['pending','running','verifying','passed','blocked']
const reasons=['progress','add','withdraw','modify','priority','replace','restrict','repair','verify','replan']
type WorkDiagnostics={version:1;stages:Array<{state:string;dependencies:number[];lane:number|null}>;changes:Array<{reason:string;affected:number;retained:number;evidence:number}>}&Partial<Record<typeof dimensionNames[number],number>>
export function cleanWorkDiagnostics(value:unknown):WorkDiagnostics|undefined{
  if(!value||typeof value!=='object')return
  const source=value as Partial<WorkDiagnostics>
  if(source.version!==1||!Array.isArray(source.stages)||!Array.isArray(source.changes))return
  const result:WorkDiagnostics={version:1,stages:[],changes:[]}
  for(const k of dimensionNames){const n=number(source[k]);if(n!==undefined)result[k]=n}
  for(const t of source.stages.slice(0,256))if(t&&stages.includes(t.state)&&Array.isArray(t.dependencies)){
    result.stages.push({state:t.state,dependencies:t.dependencies.filter(x=>Number.isInteger(x)&&x>0&&x<=256).slice(0,8),lane:number(t.lane)??null})
  }
  for(const t of source.changes.slice(-32))if(t&&reasons.includes(t.reason)){
    result.changes.push({reason:t.reason,affected:number(t.affected)??0,retained:number(t.retained)??0,evidence:number(t.evidence)??0})
  }
  return result
}
export function workDiagnostics(runtime:import('@hunterzhu/pulse-runtime').PulseRuntime,state?:import('./task-controller/state.js').TaskControllerState){
  let compactions=0,repeatedReads=0,retrievals=0
  const reads=new Set<string>(), files=new Set<string>()
  let readWindows=0,continuations=0,approvalDenied=0,approvalPending=0,unknownEffects=0
  for(const e of runtime.state.effects.values()){
    if(e.kind==='human' && Array.isArray((e.input as {tools?:unknown[]})?.tools)){
      if(!e.outcome)approvalPending++
      else if((runtime.state.results.get(e.outcome.resultRef??'')?.value as {approved?:boolean}|undefined)?.approved===false)approvalDenied++
    }
    if(e.kind==='tool' && e.sideEffectState==='unknown')unknownEffects++
    if(e.outcome?.status!=='succeeded')continue
    if(e.kind==='llm'&&e.key==='$compact-summary')compactions++
    if(e.kind!=='tool')continue
    const input=e.input as {name?:string;arguments?:Record<string,unknown>}
    if(/^task\.(history|evidence|delivery|surface|decisions)$/.test(input.name??''))retrievals++
    if(input.arguments?.cursor && /^(fs\.(search|glob)|project\.)/.test(input.name??''))continuations++
    if(input.name!=='fs.read')continue
    readWindows++
    if(typeof input.arguments?.path==='string')files.add(input.arguments.path)
    const args=input.arguments
    const body=runtime.state.results.get(e.outcome.resultRef??'')?.value as {hash?:string;offset?:number;nextOffset?:number|null}|undefined
    if(!body?.hash)continue
    const id=JSON.stringify([e.agentId,args?.path,body.hash,body.offset??args?.offset??0,body.nextOffset??null])
    if(reads.has(id))repeatedReads++
    reads.add(id)
  }
  const tasks=state?.tasks??[]
  const root=runtime.state.agents?.values().next().value
  const global=root?.globalVersions.get(root.latestGlobalVersion)
  const intent=global?taskRecordFromGlobal(global)?.intent:undefined
  const counts=intent ? {
    intentRevisions:intent.revision, intentRestrictions:intent.rules.filter(r=>isRestriction(r.kind)).length,
    intentRequired:mandatoryChecks(intent).length, intentConditional:intent.rules.filter(r=>!r.supersededBy&&r.level==='conditional').length,
    intentRecommended:intent.rules.filter(r=>!r.supersededBy&&r.level==='recommended').length,
    intentDecisions:intent.decisions.length,intentQuestions:Number(Boolean(intent.question)),
  } : {}
  return cleanWorkDiagnostics({version:1,...counts,readWindows,readFiles:files.size,approvalDenied,approvalPending,unknownEffects,continuations,compactions,repeatedReads,retrievals,
    revisions:state?.revision,checkpoints:tasks.reduce((v,t)=>v+(t.executionSlices??0),0),
    stages:tasks.map(t=>({state:t.status,lane:/^lane-\d+$/.test(t.ownerLaneId??'')?Number(t.ownerLaneId!.slice(5)):null,
      dependencies:t.dependsOn.map(dep=>tasks.findIndex(item=>item.id===dep)+1)})),
    changes:state?.changes?.map(t=>({reason:t.kind,affected:t.affected.length,retained:t.retained,evidence:t.evidence}))??[]})
}
