import { contentHash, type EffectRecord, type JsonValue, type PulseRuntime } from '@hunterzhu/pulse-runtime'
import { posix } from 'node:path'
import { repairPairs } from './repair-receipts.js'
import { directoryReadEvidence } from './read-coverage.js'
import { aggregateInput, aggregateOutput, assertPublicSelection } from '../data-aggregate.js'
import { isBuild, testCommand } from './coverage.js'
import type { FileSnapshotManager } from '../file-snapshots.js'

function row(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

type IntegerMapReceipt = {ref:string; content:string; committedOutput:boolean}

export function numericDifferenceEvidence(receipts: readonly IntegerMapReceipt[]) {
  const maps = receipts.flatMap(receipt=>{
    if (Buffer.byteLength(receipt.content)>8192) return []
    let value:unknown
    try { value=JSON.parse(receipt.content) } catch { return [] }
    const entries=Object.entries(row(value))
    if (!entries.length || entries.length>128 || entries.some(([,amount])=>!Number.isSafeInteger(amount))) return []
    return [{...receipt, amounts:new Map(entries.map(([key,amount])=>[key,BigInt(amount as number)]))}]
  })
  if (maps.length!==3) return []
  return maps.flatMap(output=>{
    if (!output.committedOutput) return []
    const [first,second]=maps.filter(input=>input!==output)
    if (!first || !second) return []
    const keys=new Set([...first.amounts.keys(),...second.amounts.keys()])
    const orientations = [[first,second],[second,first]] as const
    return orientations.map(([left,right])=>{
      const matches = output.amounts.size===keys.size && [...keys].every(key=>
        output.amounts.get(key)===((left.amounts.get(key)??0n)-(right.amounts.get(key)??0n)))
      const total = (amounts:Map<string,bigint>) => [...amounts.values()].reduce((sum,value)=>sum+value,0n).toString()
      return { minuend:left.ref, subtrahend:right.ref, output:output.ref, keys:keys.size, matches,
        ...(matches ? {totals:{minuend:total(left.amounts),subtrahend:total(right.amounts),output:total(output.amounts)}} : {}) }
    })
  })
}

type ScheduleEvent = { laneId?: string; type: string; seq: number }
type ScheduleEffect = Pick<EffectRecord, 'ownerLaneId' | 'kind'> & {
  attempts?: { startedAt?: number; settledAt?: number }[]
}

// A ready lane can sit queued. Only intersect settled work intervals, never the
// outer lane lifetimes, when reporting actual parallel execution to the reviewer.
export function writerSchedule(writers: Map<string, string[]>, events: ScheduleEvent[], effects: Iterable<ScheduleEffect>) {
  if (writers.size < 2 || writers.size > 8) return
  const lanes = [...writers].map(([id, refs]) => {
    const ready = events.find(e => e.laneId === id && e.type === 'lane.ready')?.seq
    const succeeded = events.find(e => e.laneId === id && e.type === 'lane.succeeded')?.seq
    return { id, writes: refs.slice(0, 6), ready, succeeded }
  })
  const intervals = new Map(lanes.map(l => [l.id, [] as [number, number][]]))
  for (const effect of effects) {
    const lane = intervals.get(effect.ownerLaneId)
    if (!lane || (effect.kind !== 'llm' && effect.kind !== 'tool')) continue
    for (const { startedAt, settledAt } of effect.attempts ?? []) {
      if (lane.length === 128) break
      if (startedAt !== undefined && settledAt !== undefined && settledAt > startedAt)
        lane.push([startedAt, settledAt])
    }
  }
  const overlaps = [], completedBefore = []
  for (const [i, a] of lanes.entries()) for (const [j, b] of lanes.entries()) {
    if (a.succeeded !== undefined && b.ready !== undefined && a.succeeded < b.ready && i !== j)
      completedBefore.push([a.id, b.id])
    if (i >= j) continue
    let ms = 0
    for (const [start, end] of intervals.get(a.id)!) for (const [otherStart, otherEnd] of intervals.get(b.id)!)
      ms = Math.max(ms, Math.min(end, otherEnd) - Math.max(start, otherStart))
    if (ms > 0) overlaps.push({ pair: [a.id, b.id], maxAttemptOverlapMs: ms })
  }
  return { lanes, overlaps, completedBefore }
}

// Fixed public categories only. Never echo arbitrary plugin names.
export function namedReviewTool(name:unknown):name is string {
  return typeof name === 'string' && /^(data\.aggregate|fs\.(read|write|overwrite|stage|list|glob|search|move|delete|apply_patch(?:es)?)|shell\.(exec|start)|web\.(fetch|search)|project\.(overview|dependencies|impact|rules)|task\.(audit|history|evidence|surface|delivery|recall))$/.test(name)
}

// ReAct projects a closed set of fields into Effect.input. Read only the
// controller-owned current request/stage pair, never results or model output.
export function workerOwner(source:EffectRecord){
  if(source.kind!=='llm'||!/^work(?:-stage-worker)?-turn-\d+$/.test(source.key))return
  const messages=row(row(source.input).inputs).conversation
  if(!Array.isArray(messages))return
  for(let i=messages.length-1;i>0;i--){
    const previous=row(messages[i-1]), current=row(messages[i])
    if(previous.role!=='user'||current.role!=='user'||typeof previous.content!=='string'||
       !previous.content.startsWith('{"currentRequest":')||typeof current.content!=='string')continue
    try{
      const stage=row(row(JSON.parse(current.content)).activeStage)
      if(typeof stage.id==='string' && Number.isSafeInteger(stage.revision) && Number.isSafeInteger(stage.attempt))
        return [stage.revision,stage.id,stage.attempt]
    }catch{ /* no reliable owner */ }
    return
  }
}

export function ownedByAttempt(effect:EffectRecord,source:EffectRecord|undefined,stageId:string,owner:unknown){
  if(!source || source.kind!=='llm'||source.id!==effect.llmEffectId||source.agentId!==effect.agentId||
    source.ownerLaneId!==effect.ownerLaneId||!Array.isArray(owner)||owner.length!==3||owner[1]!==stageId||
    !Number.isSafeInteger(owner[0])||!Number.isSafeInteger(owner[2])||owner[2]<1)return false
  const origin=workerOwner(source)
  return Array.isArray(origin)&&origin.length===3&&owner.every((v,i)=>v===origin[i])
}

// Expose counts and public receipt metadata, never commands or private input.
// A final reviewer needs citeable receipts for negative tool constraints.
// Never project a subset as complete. No names, arguments or file contents
// from an unreviewed effect may cross this boundary.
export function fileRunReceipts(runtime: PulseRuntime, visible: ReadonlySet<string>) {
  const evidenceRefs: string[] = []
  for (const effect of runtime.state.effects.values()) {
    if (effect.kind !== 'tool') continue
    const name = row(effect.input).name
    const ref = effect.outcome?.resultRef
    if ((name !== 'fs.read' && name !== 'fs.write') || effect.outcome?.status !== 'succeeded' ||
        !ref || !visible.has(ref) || evidenceRefs.length >= 32 || evidenceRefs.includes(ref)) return
    const result = runtime.state.results.get(ref)
    if (result?.privacy !== 'public' || result.privacyTaints?.length ||
        result.producer?.kind !== 'effect' || result.producer.id !== effect.id) return
    evidenceRefs.push(ref)
  }
  if (evidenceRefs.length) return {evidenceRefs}
}

function aggregateEvidence(ref: string, args: unknown, value: unknown) {
  const selection = aggregateInput.safeParse(args), receipt = aggregateOutput.safeParse(value)
  if (!selection.success || !receipt.success) return
  const query = selection.data, result = receipt.data
  try { assertPublicSelection(query) } catch { return }
  const paths = result.sources.map(source => source.path)
  const relative = (path: string) => path.length <= 512 && posix.normalize(path) === path &&
    !posix.isAbsolute(path) && !path.includes('\\') && !path.includes(':') && path !== '..' && !path.startsWith('../')
  if (!paths.length || paths.length !== result.files || new Set(paths).size !== paths.length ||
    !paths.every(relative) || (query.directory !== undefined && !relative(query.directory))) return
  const aligned = query.files
    ? query.files.length === paths.length && query.files.every(path => paths.includes(path))
    : query.directory && query.extension && paths.every(path => posix.dirname(path) === query.directory && posix.extname(path) === '.'+query.extension)
  if (!aligned) return
  return { ref, fileCount: result.files, inputHash: result.inputHash, included: result.included, excluded: result.excluded,
    ...(paths.length <= 8 ? { files: paths } : {}), directory: query.directory, extension: query.extension,
    operation: query.operation, field: query.field, correction: query.correction, subtract: query.subtract,
    groupBy: query.groupBy, uniqueBy: query.uniqueBy, filters: query.where?.map(({field,op,value}) => ({field,op,
      ...(typeof value === 'string' ? { valueType:'string' } : { value }) })) }
}

function commandFamily(args: unknown) {
  const input=row(args)
  if (typeof input.command!=='string' || !Array.isArray(input.args) || !input.args.every((arg):arg is string=>typeof arg==='string')) return
  const executable=input.command.replaceAll('\\','/').split('/').at(-1)!.toLowerCase()
  const stem=['.exe','.cmd'].some(ext=>executable.endsWith(ext)) ? executable.slice(0,-4) : executable
  const argv=[stem,...input.args]
  if (testCommand(argv)) return 'tests'
  if (isBuild(argv)) return 'build'
  if (stem==='node' && ['-e','--eval','-p','--print'].includes(input.args[0] ?? '')) return 'nodeInline'
  if (stem==='node' && input.args[0]==='--check') return 'syntax'
}

export async function workspaceReview(runtime: PulseRuntime, refs: string[], snapshots: FileSnapshotManager,
  scope?: { stageId: string; owner?: unknown; current: string[]; agentId: string }) {
  const files = new Map<string, { ref: string; hash: string; operation: string }[]>()
  const writers = new Map<string, string[]>()
  const receipts = new Map<string,{toolName:string; toolArguments:unknown; outcomeStatus:string; value:unknown}>()
  const hostReadbacks: string[] = []
  const coverageInputs = new Map<string, { toolName:string; effectKind:'tool'; privacy:'public'; outcomeStatus:'succeeded'; toolArguments:unknown; value:JsonValue }>()
  const calculations: NonNullable<ReturnType<typeof aggregateEvidence>>[] = []
  let inventory: { ref: string; names: Set<string> } | undefined
  const tools = new Map<string, number>()
  const absentReads = new Set<string>()
  const beforeLaunch: Record<string,number> = {}
  const blockedCommandKinds: Record<string,number> = {}
  const visibleReceipts = new Set(refs)
  const currentRefs = new Set(scope?.current)
  const operations: { lane:string; ref:string; tool:string; owner:'stage'|'dependency' }[] = []
  // A coordinator can run many sequential stages on one lane. Neither
  // ownerLaneId alone nor the run-wide attempt counter identifies a stage.
  const belongs = (ref: string | undefined) => {
    if (!ref || !visibleReceipts.has(ref)) return false
    const r=runtime.state.results.get(ref)
    return r?.privacy==='public' && !r.privacyTaints?.length
  }
  // Legacy dedicated workers can prove ownership via their current receipts.
  // v60 binds unreferenced failures to the originating LLM and exact attempt.
  const workerLanes = new Set<string>()
  if(scope) for(const ref of currentRefs) {
    const source=runtime.state.results.get(ref)?.producer
    const e=source?.kind==='effect'?runtime.state.effects.get(source.id):undefined
    if(e && e.agentId===scope.agentId && belongs(ref) && e.key.startsWith('work-stage-worker-'))
      workerLanes.add(e.ownerLaneId)
  }
  let other = 0
  for (const effect of runtime.state.effects.values()) {
    if (effect.kind !== 'tool') continue
    const ownFailure = scope && effect.outcome?.status==='failed' && !effect.outcome.resultRef &&
      (scope.owner===undefined ? workerLanes.has(effect.ownerLaneId) :
        ownedByAttempt(effect,effect.llmEffectId ? runtime.state.effects.get(effect.llmEffectId) : undefined,scope.stageId,scope.owner)) &&
      row(effect.input).privacy==='public'
    if (scope && (effect.agentId !== scope.agentId || !(ownFailure || belongs(effect.outcome?.resultRef)))) continue
    const name = row(effect.input).name
    if (name === 'fs.read' && effect.outcome?.status === 'failed' && effect.outcome.error?.code === 'ENOENT' && row(effect.input).privacy === 'public') {
      const file = row(row(effect.input).arguments).path
      if (typeof file === 'string' && /^[a-zA-Z0-9_\u3400-\u9fff][a-zA-Z0-9_.\u3400-\u9fff-]{0,127}$/.test(file) && absentReads.size < 32)
        absentReads.add(file)
    }
    if (!namedReviewTool(name)) { other++; continue }
    if (scope && !ownFailure && !currentRefs.has(effect.outcome?.resultRef ?? '')) continue
    if (!ownFailure) tools.set(name, (tools.get(name) ?? 0) + 1)
    // Only the Host's original approval failure can witness a non-launch.
    // Any subsequent approved dispatch is counted as a separate attempt.
    if ((name === 'shell.exec' || name === 'shell.start') && row(effect.input).privacy === 'public' &&
        effect.outcome?.status === 'failed' && effect.sideEffectState === 'none') {
      const failure = effect.outcome.error
      const details = row(failure?.details)
      if (failure?.code === 'AI_APPROVAL_UNAVAILABLE' && details.reviewCode === failure.code &&
          details.manualApproval === true && details.originalEffectId === effect.id && details.toolName === name) {
        beforeLaunch[name] = (beforeLaunch[name] ?? 0) + 1
        const family=commandFamily(row(effect.input).arguments)
        if (family) blockedCommandKinds[family]=(blockedCommandKinds[family] ?? 0)+1
      }
    }
  }
  for (const ref of [...refs].sort((a,b) => a.localeCompare(b,'en',{numeric:true}))) {
    const result = runtime.state.results.get(ref)
    if (result?.privacy !== 'public' || result.privacyTaints?.length || result.producer?.kind !== 'effect') continue
    const effect = runtime.state.effects.get(result.producer.id)
    if (effect?.kind !== 'tool' || effect.outcome?.status !== 'succeeded' || effect.outcome.resultRef !== ref) continue
    if (scope && (effect.agentId !== scope.agentId || !belongs(effect.outcome?.resultRef))) continue
    const name = row(effect.input).name, value = row(result.value)
    if ((name === 'fs.list' || name === 'fs.read' || name === 'fs.glob') && result.value !== undefined) {
      coverageInputs.set(ref, { toolName:name, effectKind:'tool', privacy:'public', outcomeStatus:'succeeded', toolArguments:row(effect.input).arguments, value:result.value })
    }
    if (name === 'data.aggregate') {
      const selected = aggregateEvidence(ref,row(effect.input).arguments,result.value)
      if (selected) calculations.push(selected)
    }
    if (scope && typeof name === 'string' && /^(?:fs\.(?:write|stage|apply_patches|apply_patch|move|overwrite|delete)|shell\.(?:exec|start))$/.test(name)) {
      operations.push({lane:effect.ownerLaneId, ref, tool:name, owner:currentRefs.has(ref)?'stage':'dependency'})
    }
    if (name === 'shell.exec' || name === 'fs.write' || name === 'fs.apply_patch' || name==='fs.apply_patches') {
      receipts.set(ref,{toolName:name, toolArguments:row(effect.input).arguments, outcomeStatus:effect.outcome.status, value})
    }
    if ((name === 'fs.read' || name === 'fs.glob') && effect.key.startsWith('final-readback:'))
      hostReadbacks.push(ref)
    if (name === 'fs.list' && value.path === '.' && !inventory && Array.isArray(value.entries) && value.entries.length <= 512 && value.entries.every(n => typeof n === 'string'))
      inventory = { ref, names: new Set(value.entries) }
    if (typeof name !== 'string' || !/^fs\.(read|write|overwrite|apply_patch|apply_patches|stage)$/.test(name)) continue
    const path = value.path ?? (value.committed === true ? value.target : undefined), hash = value.hash ?? value.contentHash
    if (typeof path !== 'string' || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) continue
    if (!files.has(path)) files.set(path, [])
    files.get(path)!.push({ ref, hash, operation: name })
    if (name !== 'fs.read' && (name !== 'fs.stage' || value.committed === true)) {
      const refs = writers.get(effect.ownerLaneId) ?? []
      refs.push(ref)
      writers.set(effect.ownerLaneId, refs)
    }
  }
  // An approval stop may be the only observation and has no resultRef.
  const inputCoverage = directoryReadEvidence({meta: ref => coverageInputs.get(ref), read: ref => coverageInputs.get(ref)?.value},
    [...coverageInputs.keys()],snapshots.root)
  if (!inventory && !files.size && !operations.length && !inputCoverage.length && !calculations.length && !Object.keys(beforeLaunch).length) return
  // ENOENT has no resultRef. Reconfirm absence against the authorized root;
  // cite an existing public receipt that named the path, never a synthetic ref.
  const absent: { declaredBy: string; entry: string }[] = []
  const entries = inventory || absentReads.size ? await snapshots.fsTool.list('.').catch(() => undefined) : undefined
  const current = []
  const numericCandidates: IntegerMapReceipt[] = []
  const latestWrite = new Map<string, string>()
  const fileVersions = [...files].map(entry => ({ entry, written:entry[1].some(version=>version.operation!=='fs.read') }));
  // A large source corpus must not consume the slots used to establish
  // whether the actual deliverables still match their committed versions.
  if (fileVersions.length > 24) fileVersions.sort((a,b)=>Number(b.written)-Number(a.written));
  for (const {entry:[path, versions]} of fileVersions.slice(0, 24)) {
    const digest = await snapshots.fsTool.hash(path).catch(() => undefined)
    const first = versions[0]!, last = versions.at(-1)!
    if (absentReads.size && entries && last.operation === 'fs.read' && digest === last.hash) {
      const content = row(runtime.state.results.get(last.ref)?.value).content
      if (typeof content === 'string') for (const file of absentReads) {
        if (!entries.includes(file) && content.includes(JSON.stringify(file))) {
          absent.push({ declaredBy: last.ref, entry: file })
          absentReads.delete(file)
        }
      }
    }
    const write = versions.findLast(v => v.operation !== 'fs.read')
    if (write && digest === write.hash && digest === last.hash) latestWrite.set(path,write.ref)
    if (last.operation==='fs.read' && digest===last.hash) {
      const observed=row(runtime.state.results.get(last.ref)?.value)
      if (observed.offset===0 && observed.nextOffset===null && observed.truncated===false && typeof observed.content==='string')
        numericCandidates.push({ref:last.ref, content:observed.content, committedOutput:!!write && digest===write.hash && (!scope || currentRefs.has(write.ref))})
    }
    current.push({ first: first.ref, latest: last.ref, matchesFirst: digest ? digest === first.hash : null,
      matchesLatest: digest ? digest === last.hash : null, writes: versions.filter(x => x.operation !== 'fs.read').map(x => x.ref).slice(-6) })
  }
  let root
  if (inventory) {
    if (entries && entries.length <= 512) {
      const added = entries.filter(name => !inventory!.names.has(name))
      const own = added.includes('.pulse') && await snapshots.onlyOwnMetadata()
      const created = added.flatMap(name => files.get(name)?.find(x => x.operation !== 'fs.read')?.ref ?? [])
      root = { baseline: inventory.ref, created: created.slice(0, 24), pulseSnapshotStoreCreated: own,
        ...(scope ? {} : { unexplainedAdditions: added.length - created.length - Number(own),
        removed: [...inventory.names].filter(name => !entries.includes(name)).length }) }
    }
  }
  // Share the controller's exact receipt pairing. Only expose counts and
  // references; command arguments, local paths and output stay out of this block.
  const visible = [...receipts.keys()]
  const repairs = repairPairs({
    meta: ref => receipts.get(ref), read: ref => receipts.get(ref)?.value,
  }, new Set(visible), visible, visible).filter(pair => {
    const touched = new Map<string,string>()
    for (const ref of pair.writes) {
      const path = row(receipts.get(ref)?.value).path
      if (typeof path !== 'string') return false
      touched.set(path,ref)
    }
    return [...touched].every(([path,ref]) => latestWrite.get(path) === ref)
  })
  const schedule = writerSchedule(writers, runtime.state.events, runtime.state.effects.values())
  const differences = numericDifferenceEvidence(numericCandidates)
  return JSON.stringify({ root, schedule, ...(repairs.length ? { repairs:repairs.slice(-8) } : {}), ...(hostReadbacks.length ? {hostReadbacks} : {}), ...(absent.length ? { confirmedAbsent: absent } : {}), ...(inputCoverage.length ? { inputCoverage } : {}), ...(calculations.length ? { calculations:calculations.slice(-8) } : {}), ...(differences.length ? { numericDifferences:differences } : {}), current, omittedFiles: files.size - current.length, ...(scope ? {stageId:scope.stageId, stageToolReceipts:Object.fromEntries(tools), operations:operations.slice(-48), omittedOperations:Math.max(0,operations.length-48)} :
      {runToolAttempts:Object.fromEntries(tools), otherToolAttempts:other, fileRunReceipts:fileRunReceipts(runtime,visibleReceipts)}), ...(Object.keys(beforeLaunch).length ? { blockedBeforeLaunch:beforeLaunch } : {}),
      ...(Object.keys(blockedCommandKinds).length ? { blockedCommandKinds } : {}) })
}

export function includeWorkspaceReview(effect: EffectRecord, evidence?: string): EffectRecord {
  if (!evidence) return effect
  const input = row(effect.input), request = row(input.request)
  if (!Array.isArray(request.blocks)) return effect
  const scheduleHint = evidence.includes('"schedule":') ? 'Schedule ties write receipts to their owner lanes. ready/succeeded are event sequences. overlaps proves concurrent LLM or tool attempts. completedBefore [A,B] proves A succeeded before B first became ready. Cite the associated write receipts. Missing pairs are unknown. ' : ''
  const repairHint = evidence.includes('"repairs":')
    ? 'Repairs pair a failed baseline with intervening hash-linked edits and the same synchronous test command, directory and test definitions. Baseline counts are historical. Use the rerun for the post-change test result. '
    : ''
  const counts = (evidence.includes('"stageToolReceipts":') ? 'Stage scope only. Counts are visible stage receipts, not global attempts. Dependency receipts are context only. Global changes and sibling writes are checked in final review. ' : 'Tool counts cover recorded attempts in this run, including Host verification reads (hostReadbacks). ')
  const rules = 'Cite the referenced receipts. matchesFirst/Latest compare current SHA-256 with the referenced versions. confirmedAbsent records public file reads that failed with ENOENT and were independently rechecked absent in the root now. Cite declaredBy for this check. A missing file has no successful read receipt; do not demand one. Root differences cover direct entries since the cited listing only. pulseSnapshotStoreCreated=true proves the new .pulse directory contains only Host snapshot metadata; exclude only that verified metadata from deliverables. shell.exec is synchronous, shell.start is asynchronous. Counts alone do not attest what happens inside commands; assess the command receipts and inspected sources. An empty independent assertion list imposes no extra checks. Do not infer unrecorded activity from the absence of an assertion. Missing or null checks are unknown. Do not demand another tool call to establish facts already verified. '
  const stops = evidence.includes('"blockedBeforeLaunch":') ? 'blockedBeforeLaunch records attempts denied before execution. blockedCommandKinds identifies known denied invocation families without exposing arguments. Attribute a denial only to the observed invocation. Check the actual command and exit receipt before claiming tests ran or were denied. Any later dispatch counts separately. task.audit and task.history inspect local records only. ' : ''
  const proof = evidence.includes('"fileRunReceipts":')
    ? 'Host verified all recorded tool calls in this run were successful fs.read or fs.write. For tool restrictions cite the result IDs in fileRunReceipts.evidenceRefs, never a field name. Check actual paths and effects in the receipts. '
    : ''
  const coverage = evidence.includes('"inputCoverage":')
    ? 'Input coverage compares entries from the cited directory listing or complete single-page glob with same-version reads through EOF. A glob only covers its own selection. Listings, repeated reads, and partial reads are insufficient for full coverage. Check the contract for its required scope. '
    : ''
  const calculation = evidence.includes('"calculations":')
    ? 'Calculation receipts identify the actual selected inputs, operation, fields, and filters. A successful calculation proves only that selection. Match each requested quantity to the source definitions and actual selection before accepting it. '
    : ''
  const arithmetic = evidence.includes('"numericDifferences":')
    ? 'numericDifferences independently compares the current numeric maps against subtraction, treating absent input keys as zero. Match minuend, subtrahend and output receipts to the requested operation. When matches is true for that operation, equality to an input is a valid result. Do not infer copying from equality. Require formula or code only when the user requested it. ' +
      (effect.key==='verify-stage-llm' ? 'When passing a producing stage whose original criterion requests this verified subtraction, also return arithmeticDelivery={kind,quote,minuend,subtrahend,output}. Use kind financial for income minus expenses or difference otherwise. Quote an exact phrase from the assigned criterion requiring the subtraction and use the three ResultRefs in the matching proof. This identifies the published arithmetic without copying totals or speculative prose from a worker. ' : '')
    : ''
  const detail = counts + proof + repairHint + scheduleHint + stops + coverage + calculation + arithmetic + evidence
  const blocks = [...request.blocks]
  // The interpretation rules are fixed Host policy. Live evidence remains
  // at dispatch, after all requests, with its original system authority.
  const first = row(blocks[0])
  if (row(input.inputs).cacheLayout && row(request.contextSpec).contextProtocolVersion === 2 &&
      first.kind === 'system' && typeof first.content === 'string') {
    blocks[0] = { ...first, content: first.content + '\n' + rules }
    blocks.push({ kind: 'system', content: 'Host verification at dispatch. ' + detail })
  } else blocks.push({ kind: 'system', content: 'Host verification at dispatch. ' + rules + detail })
  return { ...effect, input: { ...input, request: { ...request, blocks, projectionHash: contentHash(blocks) } } as JsonValue }
}
