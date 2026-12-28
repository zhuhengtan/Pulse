// Live fixtures only. Integer units of $0.0000001. Reservations are made
// synchronously before fetch, shared by every concurrent lane and HTTP retry.
export const fiveTaskCeiling = 10_444_907
// The upper envelope for concurrent reservations is not the acceptance
// baseline. Keep the measured reference unrounded and compare integer units.
export const priorWorkReference = Object.freeze({calls:49,input:259430,output:9774,reads:195066,writes:45255,units:2686021})
export const workReference = Object.freeze({calls:49,input:257422,output:10000,reads:199871,writes:42105,units:2561416})
// Same Sol standard, low effort, five tasks including both nested branches.
// Codex did not report writes. Require Pulse to beat the lower bound.
export const codexReference = Object.freeze({calls:41,input:1257621,reads:1224907,output:4198})
const misses = codexReference.input - codexReference.reads
export const comparisonLimit = 20*misses + codexReference.reads + 100*codexReference.output
export const comparisonUpper = comparisonLimit + 5*misses
export const phaseTargets = Object.freeze({planning:55,'worker-first':65,'worker-follow':95,verification:40,'final-verification':80})
export function compareWorkRound(totals:Record<keyof typeof workReference,number>) {
  const {input,reads,writes,output,units,calls}=totals
  if (![calls,input,reads,writes,output,units].every(n=>Number.isSafeInteger(n) && n>=0) ||
      !calls || !input || reads+writes>input || units!==20*(input-reads)+reads+5*writes+100*output)
    throw Error('UNCONFIRMED_WORK_TOTALS')
  return {hit:reads/input,misses:input-reads,withinCost:units<=comparisonLimit,
    interim:100*reads>=80*input,ultimate:100*reads>=97*input,comparisonLimit,comparisonUpper,deltaCodexUnits:units-comparisonLimit,deltaUnits:units-workReference.units}
}
// Inspect protocol fields only. A tool may itself declare e.g. a
// lifetime parameter, which is unrelated to the cache lifetime.
function pricedTextOnly(body:Record<string,unknown>):boolean {
  function modeOnly(value:unknown, top=false) {
    if (value === undefined) return true
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const {mode,comparison_response_id:id,...rest} = value as Record<string,unknown>
    if (id !== undefined && (!top || typeof id !== 'string' || !/^resp_[a-zA-Z0-9_-]{1,192}$/.test(id))) return false
    return (mode === 'explicit' || mode === 'implicit') && !Object.keys(rest).length
  }
  if (!modeOnly(body.prompt_cache_options,true) || !Array.isArray(body.input)) return false
  return body.input.every(item => item && typeof item === 'object' && modeOnly(item.prompt_cache_breakpoint) &&
    !['input_image','input_audio','input_file'].includes(item.type) &&
    [item.content,item.output].every(parts => !Array.isArray(parts) || parts.every(part =>
      part && ['input_text','output_text','refusal'].includes(part.type) && modeOnly(part.prompt_cache_breakpoint))))
}
export class WorkSpend {
  private held = 0
  private blocked = ''
  private attempts = 0
  private reports = 0
  constructor(private spent = 0,private readonly stopAt = fiveTaskCeiling) {
    if (!Number.isSafeInteger(spent) || spent < 0 || spent > fiveTaskCeiling) throw Error('INVALID_STARTING_COST')
  }
  get summary() { return { spent:this.spent, held:this.held, attempts:this.attempts, reports:this.reports, blocked:this.blocked } }
  private stop(code:string): never {
    this.blocked ||= code
    throw Object.assign(new Error(this.blocked),{code:this.blocked,retryable:false})
  }
  reserve(raw:string) {
    if (this.blocked) this.stop(this.blocked)
    if (this.spent>=this.stopAt) this.stop('WORK_EVAL_COMPARISON_LIMIT')
    let body
    try { body = JSON.parse(raw) } catch { this.stop('UNPRICED_REQUEST') }
    if (!body || typeof body !== 'object') this.stop('UNPRICED_REQUEST')
    if (body.model !== 'gpt-6.2-sol' || body.store !== false || !Number.isSafeInteger(body.max_output_tokens) || body.max_output_tokens < 1 ||
        (body.service_tier && !['default','auto'].includes(body.service_tier)) || body.prompt_cache_retention ||
        !pricedTextOnly(body)) this.stop('UNPRICED_REQUEST')
    // Upper envelope for these text-only fixtures, including framing.
    // Never assume a hit or rely on a character/4 heuristic to admit a call.
    const input = Buffer.byteLength(raw) + 2048
    if (input > 128000) this.stop('UNPRICED_CONTEXT')
    const hold = input*25 + body.max_output_tokens*100
    if (this.spent+this.held+hold > fiveTaskCeiling) this.stop('WORK_EVAL_COST_LIMIT')
    this.held += hold
    this.attempts++
    let settled = false
    return (receipt: any) => {
      if (settled) return
      settled = true
      const usage = receipt?.usage
      const n = usage?.input_tokens, o = usage?.output_tokens, read = usage?.input_tokens_details?.cached_tokens
      if (receipt?.service_tier && receipt.service_tier !== 'default' || ![n,o,read].every(v=>Number.isSafeInteger(v)&&v>=0) ||
          read>n || n>128000) this.stop('UNPRICED_RECEIPT')
      const write = usage.input_tokens_details.cache_write_tokens ?? (n-read)
      if (!Number.isSafeInteger(write) || write < 0 || write+read>n) this.stop('UNPRICED_RECEIPT')
      const cost = 20*(n-read)+read+5*write+100*o
      this.spent += cost
      this.held -= hold
      this.reports++
      if (cost>hold) this.stop('UNEXPECTED_COST')
    }
  }
  wrap(original:typeof fetch): typeof fetch {
    return async (url,init) => {
      if (String(url) !== 'https://api.openai.com/v1/responses' || typeof init?.body !== 'string')
        this.stop('WORK_EVAL_UNEXPECTED_ENDPOINT')
      const settle = this.reserve(init.body)
      try {
        const response = await original(url,{...init,redirect:'error'})
        if (!response.ok || !response.body) {
          this.blocked ||= 'WORK_EVAL_HTTP_'+response.status
          return response
        }
        if (!response.headers.get('content-type')?.includes('text/event-stream')) {
          settle(await response.clone().json())
          return response
        }
        // Forward the original bytes. Only inspect terminal usage, never log SSE.
        const decoder = new TextDecoder()
        let line = '', terminal = false
        const consume = (data:string) => {
          if (!data.startsWith('data:') || !data.includes('"response.')) return
          let event
          try { event = JSON.parse(data.slice(5)) } catch { this.stop('MALFORMED_STREAM') }
          if (event.type === 'response.completed' || event.type === 'response.incomplete') {
            settle(event.response)
            terminal = true
          }
        }
        const observer = new TransformStream<Uint8Array,Uint8Array>({
          transform(chunk,c) {
            const lines = (line + decoder.decode(chunk,{stream:true})).split('\n')
            line = lines.pop()!
            for (const item of lines) consume(item)
            c.enqueue(chunk)
          },
          flush: () => {
            consume(line+decoder.decode())
            if (!terminal) this.blocked ||= 'MISSING_USAGE'
          },
        })
        void response.body.pipeTo(observer.writable).catch(() => {
          if (!terminal) this.blocked ||= 'UNCERTAIN_BILLING'
        })
        return new Response(observer.readable,{status:response.status,headers:response.headers})
      } catch (err) {
        this.blocked ||= 'UNCERTAIN_BILLING'
        throw err
      }
    }
  }
}

// A rejected local request never reached fetch. Permit a subsequent case
// only after reconciling every sent request against the independent ledger.
// Network/HTTP failures, unresolved reservations and unpriced receipts stop.
export function confirmedSpend(receipts:readonly WorkSpend['summary'][], groups:readonly (readonly {
  comparisonScope?: 'review'|'lane'|'parallel'; comparisonType?:'cache_hit'|'cache_miss'|'comparison_response_not_found'|'unavailable'
  comparisonReusableTokens?:number;estimatedMissedPrefixTokens?:number
  phase?:string;inputTokens:number;cachedInputTokens:number;cacheWriteInputTokens:number;outputTokens:number;standardSol:boolean;apiMode:string
}[])[]) {
  if (receipts.length !== groups.length) throw Error('PRIOR_COST_UNCONFIRMED')
  let running = 0
  for (const [i,r] of receipts.entries()) {
    const rows = groups[i]!
    if (!r || r.held !== 0 || !r.attempts || r.attempts !== r.reports || rows.length !== r.reports ||
        !['','UNPRICED_REQUEST'].includes(r.blocked)) throw Error('PRIOR_COST_UNCONFIRMED')
    for (const row of rows) {
      const {inputTokens:n,cachedInputTokens:c,cacheWriteInputTokens:w,outputTokens:o}=row
      if (!row.standardSol || row.apiMode !== 'responses' || ![n,c,w,o].every(v=>Number.isSafeInteger(v)&&v>=0) ||
          c+w>n || n>128000) throw Error('PRIOR_COST_UNCONFIRMED')
      running += 20*(n-c-w)+c+25*w+100*o
    }
    if (r.spent !== running || running>fiveTaskCeiling) throw Error('PRIOR_COST_UNCONFIRMED')
  }
  return running
}
