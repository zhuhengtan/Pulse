import { createHash } from 'node:crypto'

export interface CacheComparison {
  comparisonType?: 'cache_hit'|'cache_miss'|'comparison_response_not_found'|'unavailable'
  comparisonScope?: 'lane'|'parallel'|'review'
  comparisonReusableTokens?: number
  estimatedMissedPrefixTokens?: number
  cacheMissReason?: string
  historyExtensionValid?: boolean
}
const reasons = new Set(['model_changed','prompt_cache_key_changed','service_tier_changed','tools_changed',
  'text_format_changed','reasoning_effort_changed','verbosity_changed','context_compacted','input_changed'])
export function cacheComparison(value:unknown): CacheComparison {
  const result:CacheComparison = {comparisonType:'unavailable'}
  if (!value || typeof value!=='object') return result
  const {type,reason,comparison_reusable_tokens:n,cache_missed_tokens:m} = value as Record<string,unknown>
  if (type==='comparison_response_not_found') return {comparisonType:type}
  if (type!=='cache_hit' && type!=='cache_miss') return result
  result.comparisonType=type
  if (type==='cache_miss' && typeof reason==='string' && reasons.has(reason)) result.cacheMissReason=reason
  const lost = type==='cache_hit' ? 0 : m
  if (typeof lost==='number' && Number.isSafeInteger(lost) && lost>=0 &&
      (n===undefined || typeof n==='number' && Number.isSafeInteger(n) && n>0 && lost<=n) &&
      (type!=='cache_hit' || m===undefined || m===0)) {
    result.estimatedMissedPrefixTokens=lost
    if (typeof n==='number') result.comparisonReusableTokens=n
  }
  return result
}

export interface PrefixComparison extends CacheComparison {
  firstChangedSegment?: string
  sharedPrefixBytes?: number
  toolSetDelta?: {added:number; removed:number; changed:number}
  cacheMissCategory?: string
  cacheBoundaryReason?: string
}

export interface RequestDiagnostic extends PrefixComparison {
  prefixSegments?: Array<{cacheSegment:string; bytes:number; cacheBoundary:number}>
  cacheBoundaryCount?: number
  promptVersion?: number
  cacheMode?: string
  cacheBreakpoints?: number[]
  standardSol?: boolean
  apiMode?: 'responses' | 'chat-completions'
  outputMode?: 'json_schema' | 'json_object' | 'local' | 'text'
  messageBytes: number
  toolBytes: number
  schemaBytes: number
  estimatedInputTokens: number
  outputReserveTokens?: number
  reusablePrefixBytes: number
  prefixChange: 'initial' | 'request-shape' | 'messages' | 'append' | 'identical'
  requestFingerprint: string
}

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex')
function estimateValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(estimateValue)
  if (!value || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  if (record.type === 'image' || record.type === 'image_url' || record.type === 'input_image') return 'x'.repeat(4096 * 4)
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, estimateValue(item)]))
}

type Fingerprint = { hash:string; bytes:number }
type Window = {
  scope?:string
  owner?:string
  expires?:number
  responseId?:string
  output?:Fingerprint[]
  phase?:string
  segment?:string
  shape:string
  messages:Fingerprint[]
  toolHash:string
  toolBytes:number
  tools:Map<string,string>
}
type Segment = NonNullable<RequestDiagnostic['prefixSegments']>[number]

function commonRows(prior:Window, shape:string, rows:Fingerprint[]) {
  let common = 0
  if (prior.shape === shape) while (common < rows.length && common < prior.messages.length && rows[common]!.hash === prior.messages[common]!.hash) common++
  return common
}

function toolDigests(tools:unknown, messages:unknown[]) {
  const result=new Map<string,string>()
  const add=(list:unknown) => {
    if (!Array.isArray(list)) return
    for (const item of list) {
      if (!item || result.size >= 512) break
      const name=item.name ?? item.function?.name
      if (typeof name==='string') result.set(digest(name),digest(item))
    }
  }
  add(tools)
  for (const item of messages) {
    const m=item as {type?:string; tools?:unknown}
    if (m?.type==='additional_tools') add(m.tools)
  }
  return result
}

// Compare only fingerprints. Cross-lane matches are local observations within
// one public authorization scope and never influence inference or tool access.
function compare(prior:Window|undefined, next:Window, segments:Segment[]):PrefixComparison {
  if (!prior) return {sharedPrefixBytes:0,firstChangedSegment:'initial',cacheMissCategory:'cold'}
  const n=commonRows(prior,next.shape,next.messages)
  const added=[...next.tools.keys()].filter(k=>!prior.tools.has(k)).length
  const changed=[...next.tools].filter(([k,h])=>prior.tools.has(k)&&prior.tools.get(k)!==h).length
  const removed=prior.tools.size+added-next.tools.size
  const toolSetDelta={added,removed,changed}
  const different=prior.shape!==next.shape
  const sharedPrefixBytes=different ? 0 : next.toolBytes+next.messages.slice(0,n).reduce((sum,r)=>sum+r.bytes,0)
  const segment=segments.find(s=>s.cacheBoundary>=n)?.cacheSegment
  const firstChangedSegment=different ? prior.toolHash!==next.toolHash ? 'tools' : 'request-shape'
    : n===prior.messages.length ? n===next.messages.length?'identical':'append'
    : segment ?? (added||removed||changed?'tools':'tail')
  const cacheMissCategory=firstChangedSegment==='tools' ? 'tools' : different ? 'request-shape'
    : n===prior.messages.length ? firstChangedSegment : segment?'prefix':'history'
  return {sharedPrefixBytes,firstChangedSegment,toolSetDelta,cacheMissCategory}
}

/** Stores only bounded fingerprints and sizes, never prompt text or credentials.
 * Matching message boundaries are a local diagnostic, NOT provider cache hits.
 */
export class RequestDiagnostics {
  private readonly previous = new Map<string,Window>()
  release(owner?:string) {
    for (const [key,entry] of this.previous) if (!owner || entry.owner===owner) this.previous.delete(key)
  }
  measure(key: string, body: Record<string, unknown>, scope?:string, segments:Segment[]=[]): RequestDiagnostic {
    const pending = this.prepare(key,body,scope,segments)
    pending.complete()
    return pending.diagnostic
  }
  // Only a completed transport may publish a baseline. The comparison ID is
  // appended after hashing and never enters a trace, continuation or ledger.
  prepare(key:string,body:Record<string,unknown>,scope?:string,segments:Segment[]=[],owner?:string,phase?:string,segment?:string) {
    const now=Date.now()
    for (const [k,v] of this.previous) if (v.expires!==undefined && v.expires<=now) this.previous.delete(k)
    const { messages: rawMessages, input, tools, response_format, text, stream: _stream, stream_options: _options, ...conditions } = body
    const messages = Array.isArray(rawMessages) ? rawMessages : Array.isArray(input) ? input : []
    const shape = digest([conditions, tools, response_format, text])
    const rows = messages.map(message => ({ hash: digest(message), bytes: bytes(message) }))
    const identity = digest([scope,key])
    const entry = this.previous.get(identity)
    const reset = entry && entry.segment!==segment
    const prior = reset ? undefined : entry
    const common = prior ? commonRows(prior,shape,rows) : 0
    let best=prior
    let matched=common
    if (!reset && scope && (!prior || common<prior.messages.length)) {
      for (const other of this.previous.values()) {
        if (other.scope!==scope || other.phase!==phase) continue
        const length=commonRows(other,shape,rows)
        if (!best || length>matched) { best=other; matched=length }
      }
    }
    const reusablePrefixBytes = rows.slice(0, common).reduce((total, row) => total + row.bytes, 0)
    const messageBytes = bytes(messages), toolBytes = bytes(tools), schemaBytes = bytes(response_format ?? text)
    const outputReserve = body.max_completion_tokens ?? body.max_output_tokens ?? body.max_tokens
    const snapshot:Window = {shape,messages:rows,toolBytes,toolHash:digest(tools),tools:toolDigests(tools,messages),...(scope?{scope}:{})}
    const comparison=compare(best,snapshot,segments)
    if (prior?.output && phase==='work') {
      comparison.historyExtensionValid=prior.shape===shape && common===prior.messages.length &&
        prior.output.every((r,i)=>rows[common+i]?.hash===r.hash)
      if (!comparison.historyExtensionValid && comparison.firstChangedSegment==='append') {
        comparison.firstChangedSegment='tail'
        comparison.cacheMissCategory='history'
      }
    }
    const baseline=prior ?? (matched>0 ? best : undefined)
    if (owner && baseline?.responseId && baseline.owner===owner && baseline.phase===phase && body.prompt_cache_options) {
      body.prompt_cache_options={...body.prompt_cache_options,comparison_response_id:baseline.responseId}
      comparison.comparisonScope=phase==='review'?'review':prior?'lane':'parallel'
    }
    const diagnostic:RequestDiagnostic={ ...comparison, messageBytes, toolBytes, schemaBytes, ...(typeof outputReserve === 'number' ? { outputReserveTokens: outputReserve } : {}), estimatedInputTokens: Math.ceil((bytes(estimateValue(messages)) + toolBytes + schemaBytes + bytes(conditions.system)) / 4), reusablePrefixBytes,
      prefixChange: !prior ? 'initial' : prior.shape !== shape ? 'request-shape' : common < prior.messages.length ? 'messages' : common < rows.length ? 'append' : 'identical', requestFingerprint: digest([shape,rows]) }
    return {diagnostic,complete:(id?:unknown,output?:unknown[])=>{
      if (rows.length>1024 || (output?.length ?? 0)>1024) return
      if (owner) {
        snapshot.owner=owner
        if (phase) snapshot.phase=phase
        if (segment) snapshot.segment=segment
        snapshot.expires=Date.now()+5*60_000
        if (typeof id==='string' && /^resp_[a-zA-Z0-9_-]{1,192}$/.test(id)) snapshot.responseId=id
        if (output) snapshot.output=output.map(item=>({hash:digest(item),bytes:bytes(item)}))
      }
      // Don't replace a more recent, longer continuation with a late sibling.
      const current=this.previous.get(identity)
      if (current && current!==entry && current.messages.length>=rows.length) return
      this.previous.delete(identity)
      this.previous.set(identity,snapshot)
      if (this.previous.size>128) this.previous.delete(this.previous.keys().next().value!)
    }}
  }
}
