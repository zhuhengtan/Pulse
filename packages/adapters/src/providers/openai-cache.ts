import type { LLMRequestProjection, JsonValue } from '@hunterzhu/pulse-runtime'
import { officialOpenAI } from './openai-schema.js'

type Row = Record<string, unknown>

// Normalize object keys on the wire, never user prose or ordered arrays.
export function stableSchema<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stableSchema) as T
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(k => [k,stableSchema((value as Row)[k])])) as T
}
const eligible = /^gpt-(?:5\.6(?:-terra)?|6(?:\.[0123])?(?:-astra|-sol|-terra|-luna)?)(?:-\d{4}-\d\d-\d\d)?$/
const incremental = /^gpt-6\.2-(?:sol|astra)(?:-\d{4}-\d\d-\d\d)?$/

// Only partition the current, already authorized catalog. Never remember
// declarations across attempts or reconstruct names from lossy wire aliases.
function appendSpecializedTools(body: Row, input: Row[], stage: number, aliases: ReadonlyMap<string,string>) {
  if (!Array.isArray(body.tools) || !incremental.test(String(body.model)) ||
      (body.tool_choice !== undefined && body.tool_choice !== 'auto') ||
      input[stage+1]?.role !== 'user' || !input.slice(0,stage+1).every(m=>m.role==='system'||m.role==='user')) return
  const base: Row[] = [], extra: Row[] = []
  for (const tool of body.tools) {
    const original = aliases.get(tool.name)
    if (!original || tool.type !== 'function') return
    if (/^(?:artifact|ask|capability|fs|plan|task)\./.test(original)) base.push(tool)
    else extra.push(tool)
  }
  if (!base.length || !extra.length) return
  body.tools = base
  input.splice(stage+1,0,{type:'additional_tools',role:'developer',tools:extra})
}

// Factoring is local to this projection. The referenced full result must be
// present earlier, so a checkpoint or scope change never leaves a dangling
// reference. Keep both call IDs and distinct receipts even on exact rereads.
function factorRepeatedReads(input:Row[], aliases:ReadonlyMap<string,string>) {
  const reads=new Set<string>(), originals=new Map<string,string>()
  for(const item of input) {
    if (item.type==='function_call' && typeof item.call_id==='string' &&
        typeof item.name==='string' && aliases.get(item.name)==='fs.read') reads.add(item.call_id)
    if (item.type!=='function_call_output'||typeof item.call_id!=='string'||!reads.delete(item.call_id)||
        typeof item.output!=='string'||item.output.length<256) continue
    let value
    try { value=JSON.parse(item.output) } catch { continue }
    if (!value || typeof value!=='object' || Object.keys(value).length!==2 ||
        typeof value.runtimeResultRef!=='string' || !/^result-[0-9]+$/.test(value.runtimeResultRef) ||
        typeof value.result?.content!=='string' || typeof value.result.hash!=='string' ||
        typeof value.result.path!=='string' || JSON.stringify(value)!==item.output) continue
    const full=JSON.stringify(value.result)
    const first=originals.get(full)
    if (!first) {originals.set(full,value.runtimeResultRef);continue}
    if (value.runtimeResultRef===first) continue
    const shorter=JSON.stringify({runtimeResultRef:value.runtimeResultRef,identicalReadResultRef:first})
    // Even a cache read has a cost. Require a meaningful byte saving and
    // never insert a separate model-generated summary or extra call.
    if (shorter.length+128<item.output.length) item.output=shorter
  }
}

// Only the host supplies this positional sidecar. Do not interpret text in
// a user message as a cache instruction or serialize the sidecar to the API.
export type WorkCacheLayout = { promptVersion: 2; sharedRules?: true; systemEnd: number; rules: number; contract: number; stage: number; review?: { results:number; groups:string[][]; candidates?:string[] } }
export function workCacheLayout(inputs:JsonValue|undefined, projection:LLMRequestProjection): WorkCacheLayout|undefined {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs) || !Array.isArray(inputs.conversation)) return
  const rules = inputs.conversation[0]
  const layout = inputs.cacheLayout ?? (rules && typeof rules === 'object' && !Array.isArray(rules) ? rules.cacheLayout : undefined)
  if (!layout || typeof layout !== 'object' || Array.isArray(layout) || layout.promptVersion !== 2 ||
      layout.rules !== 0 || layout.contract !== 1 || typeof layout.systemEnd !== 'number' || !Number.isSafeInteger(layout.systemEnd) ||
      layout.systemEnd < 0 || typeof layout.stage !== 'number' || !Number.isSafeInteger(layout.stage) ||
      layout.stage < 1 || layout.stage >= inputs.conversation.length) return
  const conversation = inputs.conversation
  const history = projection.contextSpec?.providerHistory
  const matches = (i:number) => {
    const item = conversation[i]
    return !!item && typeof item === 'object' && !Array.isArray(item) && item.role === 'user' &&
      history?.[i]?.role === 'user' && history[i].content === item.content
  }
  if (!matches(0) || !matches(1)) return
  const stage = matches(layout.stage) ? layout.stage : 1
  const results = history?.findIndex(m => m.role === 'user' && m.name === 'results') ?? -1
  const groups = layout.receiptGroups === 'all' ? [inputs.results] : layout.receiptGroups
  const review = projection.privacy === 'public' && stage > 1 && Array.isArray(groups) && groups.length <= 2 &&
    groups.every((group): group is string[] => Array.isArray(group) && group.every(id => typeof id === 'string' && /^result-\d+$/.test(id))) &&
    conversation.every((_,i) => matches(i)) && (results < 0 || results === conversation.length)
    ? { results, groups:groups.map(group=>group.filter(ref=>Array.isArray(inputs.results) && inputs.results.includes(ref))).filter(group=>group.length) } : undefined
  // The sidecar is generated from Host producer metadata, never receipt text.
  if (review && Array.isArray(layout.candidates) && Array.isArray(inputs.results)) {
    const visible=new Set(inputs.results)
    Object.assign(review,{candidates:layout.candidates.filter(ref=>typeof ref==='string' && visible.has(ref))})
  }
  return { ...(layout.sharedRules===true && projection.privacy==='public' && stage>1 ? {sharedRules:true as const} : {}), promptVersion:2, rules:0, contract:1, systemEnd:layout.systemEnd, stage, ...(review ? {review} : {}) }
}

// Only re-group the Host receipt registry, never a user-provided JSON message.
// Require an exact round trip, including all nested values, before splitting it.
function sharedEvidence(text: string, groups: string[][], candidates?:string[]) {
  let rows: Row[]
  try { rows = JSON.parse(text) } catch { return }
  if (!Array.isArray(rows) || JSON.stringify(rows) !== text || rows.some(r => typeof r?.id !== 'string')) return
  // Billing and timings of a candidate response are already in the ledger.
  // Keep its complete visible text, status and calls, and all tool payloads.
  const replies=new Set(candidates)
  for (const r of rows) {
    if (!replies.has(String(r.id)) || r.summarized!==false || !r.value || typeof r.value!=='object' || Array.isArray(r.value)) continue
    const v=r.value as Row
    if (typeof v.text==='string' && Array.isArray(v.toolCalls) && v.finishReason==='stop') delete v.usage
  }
  const byId = new Map(rows.map(r => [r.id, r]))
  if (byId.size !== rows.length) return
  const selected = new Set<string>()
  const common: Row[] = []
  for (const group of groups) {
    const ids = [...new Set(group)].filter(id => !selected.has(id))
      .sort((a,b) => a.localeCompare(b,'en',{numeric:true}))
    if (!ids.length || !ids.every(id => byId.has(id))) break
    common.push({role:'user',content:JSON.stringify(ids.map(id => byId.get(id)))})
    ids.forEach(id => selected.add(id))
  }
  if (!common.length) return
  const rest = rows.filter(r => !selected.has(String(r.id)))
  return {common,tail:rest.length ? [{role:'user',content:JSON.stringify(rest)}] : []}
}

// Keep the stage JSON fallback and the final strict schema. GPT-6.2 accepts
// a format change before the next user message. Nothing after this point
// (including the live dispatch checks) is deliberately written to cache.
function alignReview(body: Row, input: Row[], phase:string, layout: WorkCacheLayout, offset:number) {
  const review = layout.review
  if (!review || layout.systemEnd !== 0 || review.groups.length > 2 || typeof body.model !== 'string' || !/^gpt-6\.2-(?:sol|astra)(?:-\d{4}-\d\d-\d\d)?$/.test(body.model) ||
      body.tools || input.some(m => m.type || !['system','user'].includes(String(m.role)) || typeof m.content !== 'string')) return
  const first = input.findIndex(m => m.role === 'user')
  const stage = first + layout.stage
  if (first < 1 || layout.stage < 2 || !input.slice(first,stage+2).every(m => m.role === 'user') || !input[stage+1]) return
  const format = (body.text as {format?:Row} | undefined)?.format
  let update:Row
  if (phase === 'verification' && format?.type === 'json_object' && offset === 1 && input[0]?.role === 'system') {
    update = input[0]
  } else if (phase === 'final-verification' && format?.type === 'json_schema' && format.strict === true && offset === 0) {
    update = {type:'configuration_update',text:body.text}
    body.text = {format:{type:'json_object'}}
  } else return
  const index = first + review.results
  const receipt = input[index]
  const groups = index > stage && receipt?.role === 'user' && typeof receipt.content === 'string'
    ? sharedEvidence(receipt.content, review.groups, review.candidates) : undefined
  if (groups) input.splice(index,1)
  // The stage schema prompt is still a system message, and no data is
  // promoted to a higher role. Keep the current request after the receipts.
  input.splice(stage+1,0,...(groups?.common ?? []),update,...(groups?.tail ?? []))
  if (offset) input.shift()
  return groups?.common.map((_,i) => stage+1-offset+i)
}

// The provider decides whether a prefix meets its tokenizer's minimum.
// Never extend/pad input to reach it. Native reasoning and tool items are opaque.
export function cacheWorkPrefix(body: Row, provider: string, baseURL: string | undefined, phase?: string, layout?:WorkCacheLayout, systemIndex=0, aliases?:ReadonlyMap<string,string>) {
  if (!phase || !officialOpenAI(provider, baseURL) || typeof body.model !== 'string' ||
    !eligible.test(body.model) || !Array.isArray(body.input)) return
  const input: Row[] = body.input
  const evidence = layout ? alignReview(body,input,phase,layout,systemIndex) : undefined
  // A planner's workspace suffix and methods vary by task. Put the
  // invariant Host rules before them, preserving the order and authority
  // of every system instruction and every user message.
  const rulesIndex = input.findIndex(m => m.role === 'user')
  const original = input[systemIndex]
  const split = layout?.systemEnd ?? 0
  const worker = phase==='work' && layout?.sharedRules===true
  const movedRules = (worker || phase==='planning' && !body.tools) && split > 0 && original?.role === 'system' &&
    typeof original.content === 'string' && original.content.length > split &&
    rulesIndex > systemIndex && input.slice(0,rulesIndex).every(m => m.role === 'system') &&
    typeof input[rulesIndex]?.content === 'string' && input[rulesIndex+1]?.role === 'user' &&
    typeof input[rulesIndex+1]?.content === 'string'
  if (movedRules && original && typeof original.content === 'string') {
    const [rules] = input.splice(rulesIndex,1)
    input.splice(systemIndex,1,{...original,content:original.content.slice(0,split)},rules!,
      {...original,content:original.content.slice(split)})
  }
  const end = input.findIndex(m => m.role === 'assistant' || m.type === 'function_call' || m.type === 'reasoning')
  const prefix = input.slice(0, end < 0 ? input.length : end)
  const users = prefix.flatMap((m,i) => m.role === 'user' && typeof m.content === 'string' ? [i] : [])
  const first = users[0]
  if (first === undefined) return
  // Older saved effects do not carry the sidecar. Retain the v1 wire policy
  // only for those snapshots, never move a boundary past a tool or assistant.
  const origin = movedRules ? rulesIndex+1 : first
  const contract = layout ? origin + layout.contract : users.find(i => String(prefix[i]!.content).startsWith('{"originalObjective":'))
  if (contract === undefined || !users.includes(contract)) return
  const dynamic = layout ? undefined : users.find(i => i > contract && String(prefix[i]!.content).startsWith('{"hostOwnedChecks":'))
  const stage = layout ? origin + layout.stage : dynamic === undefined ? contract : dynamic - 1
  const points = new Set<number>()
  const system = prefix[systemIndex]
  const systemEnd = movedRules ? 0 : layout?.systemEnd ?? 0
  if (systemEnd && system?.role === 'system' && typeof system.content === 'string' && system.content.length > systemEnd) {
    const fixed = system.content.slice(0, systemEnd)
    const tail = system.content.slice(systemEnd)
    input[systemIndex] = { ...system, content: [
      { type:'input_text', text:fixed, prompt_cache_breakpoint:{mode:'explicit'} },
      { type:'input_text', text:tail },
    ] }
    points.add(systemIndex)
  } else if (first < contract) points.add(first)
  // The first plan generally runs once. Its task-specific suffix is
  // neither common to other workspaces nor shared with tool-enabled workers.
  if (!movedRules || worker) {
    // Preserve both dependency receipts when all four explicit slots are
    // needed. The plan boundary already covers the contract in that case.
    if (evidence?.length !== 2 || !points.size) points.add(contract)
    if (stage > contract && users.includes(stage)) points.add(stage)
    for (const index of evidence ?? []) points.add(index)
  }
  if (Array.isArray(body.tools)) {
    // Work function declarations have unique names. Never sort tool calls,
    // history, enum values or any ordered argument array.
    body.tools = body.tools.map(tool => stableSchema(tool)).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    if (worker && movedRules && aliases && users.includes(stage)) {
      appendSpecializedTools(body,input,stage,aliases)
      if (incremental.test(String(body.model))) factorRepeatedReads(input,aliases)
    }
  }
  const mode = phase === 'work' ? 'implicit' : 'explicit'
  body.prompt_cache_options = { mode }
  for (const i of points) {
    const item = input[i]!
    if (typeof item.content !== "string") continue
    input[i] = { ...item, content: [{ type: 'input_text', text: item.content, prompt_cache_breakpoint: { mode: 'explicit' } }] }
  }
  const cacheBreakpoints = [...points]
  if (!layout) return { cacheMode:mode,cacheBreakpoints }
  let offset = 0
  const prefixSegments = cacheBreakpoints.map(i => {
    const end = prefix.slice(0,i+1).reduce((n,m,j) => {
      const str = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? null)
      return n + Buffer.byteLength(j === i && i === systemIndex && systemEnd ? str.slice(0,systemEnd) : str)
    },0)
    const bytes = end-offset
    offset = end
    return {
      cacheSegment:i === systemIndex || i === first ? 'rules' : i === contract ? 'contract' : evidence?.includes(i) ? 'evidence' : 'stage',
      bytes,cacheBoundary:i,
    }
  })
  const cacheBoundaryReason = evidence?.length ? 'review-evidence' : phase==='planning' && movedRules
    ? 'planning-rules' : worker && input[stage+1]?.type==='additional_tools' ? 'incremental-tools'
    : phase==='work' ? 'worker-history' : 'task-contract'
  return {cacheMode:mode,cacheBreakpoints,cacheBoundaryCount:points.size,prefixSegments,promptVersion:layout.promptVersion,cacheBoundaryReason}
}
