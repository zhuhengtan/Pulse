import { expect, it, vi } from 'vitest'
import { RequestDiagnostics, cacheComparison } from '../packages/adapters/src/providers/request-diagnostics.js'
import { ToolTimeline } from '../packages/adapters/src/providers/tool-timeline.js'
import { ResponsesAdapter } from '../packages/adapters/src/providers/responses.js'
import { cacheWorkPrefix } from '../packages/adapters/src/providers/openai-cache.js'
import { compactFinalReview, reviewIssue, originalWireIssue } from '../packages/adapters/src/providers/review-wire.js'
import { stableSchema } from '../packages/adapters/src/providers/openai-cache.js'
import { strictOutputSchema } from '../packages/adapters/src/providers/openai-schema.js'
import { taskUsage } from '../packages/server/src/task-usage.js'
import { comparisonLimit, comparisonUpper, WorkSpend, compareWorkRound } from './helpers/work-spend.js'

const payload=(...input:unknown[])=>({input,prompt_cache_options:{mode:'implicit'}})
it('compares completed windows only, checks confirmed items and isolates compaction and owners',()=>{
  const d=new RequestDiagnostics()
  const start=(input:string[],segment='s')=>d.prepare('k',payload(...input),'g',[],'owner','work',segment)
  const a=start(['a']),late=start(['a'])
  expect(late.diagnostic.comparisonScope).toBeUndefined()
  a.complete('resp_first',['answer'])
  const b=start(['a','answer','result'])
  expect(b.diagnostic).toMatchObject({historyExtensionValid:true,comparisonScope:'lane'})
  expect(JSON.stringify(b.diagnostic)).not.toContain('resp_')
  expect(start(['a','result']).diagnostic.historyExtensionValid).toBe(false)
  expect(start(['a'],'compacted').diagnostic.comparisonScope).toBeUndefined()
  b.complete('resp_second')
  late.complete('resp_late')
  const body=payload('a','answer','result')
  d.prepare('k',body,'g',[],'owner','work','s')
  expect(body.prompt_cache_options).toHaveProperty('comparison_response_id','resp_second')
  expect(d.prepare('other',payload('a'),'g',[],'owner','work').diagnostic.comparisonScope).toBe('parallel')
  d.release('owner')
  expect(start(['a']).diagnostic.comparisonScope).toBeUndefined()
})
it('compares HTTP and streaming terminals, without leaking ids or sending a comparison outside public Work',async()=>{
  const adapter=new ResponsesAdapter('fixture',{provider:'openai',defaultModel:'gpt-6.2-sol'})
  const bodies:any[]=[], seen:unknown[]=[]
  const request:any={privacy:'public',privacyRefs:[],toolSetVersion:'tools',policyVersion:'a',contextSpec:{contextProtocolVersion:2,providerHistory:['rules','contract','stage','action'].map(content=>({role:'user',content}))},
    blocks:[{kind:'system',content:'fixed scope'},{kind:'provider_history',content:[]}]}
  vi.stubGlobal('fetch',async(_url,init)=>{
    bodies.push(JSON.parse(init.body))
    const response={status:'completed',output:[],id:'resp_'+bodies.length,prompt_cache_diagnostics:{
      type:'cache_miss',reason:'tools_changed',comparison_reusable_tokens:2000,cache_missed_tokens:23,private:'secret'}}
    if(bodies.length===2)return new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\n',{headers:{'content-type':'text/event-stream'}})
    return Response.json(response)
  })
  try {
    for (const privacy of ['public','public','public','local_only']) await adapter.executeAttempt({
      cacheLayout:{promptVersion:2,systemEnd:5,contract:1,rules:0,stage:2,sharedRules:true},diagnosticScope:'scope',
      workPhase:'work',connectionKey:'lane',request:{...request,privacy},signal:new AbortController().signal,
      onObservation:()=>{},onComparison:c=>seen.push(c)})
    expect(bodies.map(b=>b.prompt_cache_options?.comparison_response_id)).toEqual([undefined,'resp_1','resp_2',undefined])
    expect(seen).toHaveLength(2)
    expect(seen[0]).toEqual({comparisonType:'cache_miss',cacheMissReason:'tools_changed',comparisonReusableTokens:2000,estimatedMissedPrefixTokens:23})
  } finally {adapter.dispose();vi.unstubAllGlobals()}
})
it('keeps new tools after the settled input and drops revoked definitions without reordering history',()=>{
  const timeline=new ToolTimeline()
  const tool=(name:string)=>({name,type:'function'})
  const base=tool('fs_read'),extra=tool('code_lookup'),fresh=tool('shell_exec')
  const first={input:['a',{type:'additional_tools',role:'developer',tools:[extra]},'b'],tools:[base]}
  timeline.prepare('run','lane',first)!(['call'])
  const next={input:['a',{type:'additional_tools',role:'developer',tools:[fresh,extra]},'b','call','output'],tools:[base]}
  timeline.prepare('run','lane',next)!(['reply'])
  expect(next.input).toEqual([...first.input,'call','output',{type:'additional_tools',role:'developer',tools:[fresh]}])
  const again={input:['a',{type:'additional_tools',role:'developer',tools:[extra,fresh]},'b','call','output','reply','next'],tools:[base]}
  timeline.prepare('run','lane',again)
  expect(again.input).toEqual([...next.input,'reply','next'])
  const revoked={input:['a','b','call','output','reply','next'],tools:[base]}
  timeline.prepare('run','lane',revoked)
  expect(JSON.stringify(revoked)).not.toMatch(/code_lookup|shell_exec/)
})
it('weights only measured pairs, treats missing denominators as unknown, and excludes private fields',()=>{
  const row={phase:'work',lane:'lane-1',model:'test',retry:false,comparisonScope:'lane' as const,inputTokens:4000,cachedInputTokens:100}
  const miss={...row,...cacheComparison({type:'cache_miss',comparison_reusable_tokens:1000,cache_missed_tokens:100,reason:'secret'})}
  const hit={...row,...cacheComparison({type:'cache_hit',comparison_reusable_tokens:3000})}
  const ledger={used:2,usageRows:[miss,hit]}
  const data=taskUsage(ledger)
  expect(data.cacheHitRate).toBe(.025)
  expect(data.prefixDiagnostics?.prefixUtilization).toBe(.975)
  expect(JSON.stringify(data)).not.toContain('secret')
  expect(taskUsage(ledger,false)).not.toHaveProperty('prefixDiagnostics')
  for (const value of [{type:'cache_hit'},{type:'unavailable'},{type:'comparison_response_not_found'},
    {type:'cache_miss',comparison_reusable_tokens:10,cache_missed_tokens:12}]) {
    const sample=taskUsage({used:2,usageRows:[miss,{...row,...cacheComparison(value)}]})
    expect(sample.prefixDiagnostics).toMatchObject({tokenCoverage:.5,prefixUtilization:null})
  }
})
it('expands only valid compact verdicts and keeps live Host checks separate',()=>{
  const layout={promptVersion:2,systemEnd:0,rules:0,contract:1,stage:2,review:{groups:[['result-31']],results:3,candidates:['result-31']}} as const
  const instruction='Return one JSON object {"criteria":[{"criterionId":"...","status":"passed|not_met|unverifiable","evidenceRefs":[],"rationale":"..."}]}, never a bare array. Verify.'
  const fields={criterionId:{type:'string'},status:{enum:['passed','not_met','unverifiable']},evidenceRefs:{type:'array',items:{type:'string'}},rationale:{type:'string'}}
  const body={model:'gpt-6.2-sol',text:{format:{type:'json_schema',strict:true,schema:strictOutputSchema(stableSchema({type:'object',required:['criteria'],properties:{criteria:{type:'array',items:{type:'object',properties:fields,required:Object.keys(fields)}}}}))}},
    input:[{role:'system',content:'policy'},...['rules','{"criteria":[{"id":"criterion-7"}]}','plan',JSON.stringify([
      {id:'result-31',value:{text:'answer',toolCalls:[],finishReason:'stop',usage:{cost:2}},summarized:false},
      {id:'result-4',value:{usage:'tool-data'}}]),instruction].map(content=>({role:'user',content})),{role:'system',content:'live'}]}
  const mutable=structuredClone(layout) as any
  const expand=compactFinalReview(body,mutable,5)!
  cacheWorkPrefix(body,'openai',undefined,'final-verification',mutable)
  expect(JSON.stringify(body.input)).not.toContain('cost')
  expect(JSON.stringify(body.input)).toContain('tool-data')
  expect(body.input.at(-1)?.content).toBe('live')
  const pass={id:7,status:'passed',reason:'verified',refs:[31]}
  const decode=(...criteria:unknown[])=>expand({text:'json',structured:{criteria},finishReason:'stop',toolCalls:[]})
  expect(decode(pass).structured).toEqual({criteria:[{criterionId:'criterion-7',status:'passed',rationale:'verified',evidenceRefs:['result-31']}]})
  expect(reviewIssue(decode({...pass,refs:[404]}))).toEqual({version:1,protocol:'compact-review',path:'criteria[0].refs',issue:'unknown_or_duplicate'})
  const issue=originalWireIssue({criteria:[{private_user_key:7}]},{properties:{criteria:{items:{properties:{private_user_key:{type:'string'}}}}}})
  expect(issue).toEqual({version:1,protocol:'original',path:'$.criteria[0].*',issue:'type'})
  for(const invalid of [[pass,pass],[{...pass,id:6}],[{...pass,refs:[1]}],[{...pass,refs:[]}],[{...pass,refs:[31,31]}],[{...pass,reason:''}]])
    expect(decode(...invalid).structured).toBeUndefined()
})
it('freezes the measured Codex interval, permits only a short comparison id at request level',()=>{
  expect([comparisonLimit,comparisonUpper]).toEqual([2298987,2462557])
  expect(compareWorkRound({input:100,reads:97,writes:0,output:0,calls:1,units:157})).toMatchObject({ultimate:true})
  const options={mode:'explicit',comparison_response_id:'resp_test'}
  const reserve=(value:object)=>new WorkSpend().reserve(JSON.stringify({model:'gpt-6.2-sol',input:[],store:false,max_output_tokens:1,prompt_cache_options:options,...value}))
  expect(reserve({})).toBeTypeOf('function')
  expect(()=>reserve({input:[{prompt_cache_breakpoint:options}]})).toThrow('UNPRICED_REQUEST')
  expect(()=>reserve({prompt_cache_options:{...options,lifetime:'12h'}})).toThrow('UNPRICED_REQUEST')
})
it('removes only identical repeated read payloads within the same visible history and keeps correlations',()=>{
  const text='a'.repeat(500)
  const read=(n:number,content:string)=>[{type:'function_call',call_id:String(n),name:'read'},
    {type:'function_call_output',call_id:String(n),output:JSON.stringify({runtimeResultRef:'result-'+n,result:{path:'input',hash:'h',content}})}]
  const wire=(start:number)=>{
    const body={model:'gpt-6.2-sol',tools:[{name:'read',type:'function'}],input:[{role:'system',content:'fixed scope'},
      ...['rules','goal','stage','task'].map(content=>({role:'user',content})),...(start===1?read(1,text):[]),...read(2,text),...read(3,text+'x')]}
    cacheWorkPrefix(body,'openai',undefined,'work',{promptVersion:2,systemEnd:5,sharedRules:true,rules:0,contract:1,stage:2},0,new Map([['read','fs.read']]))
    return body.input.filter(m=>'output' in m).map(m=>JSON.parse(m.output!))
  }
  const rows=wire(1)
  expect(rows).toHaveLength(3)
  expect(rows[0].result.content).toBe(text)
  expect(rows[1]).toEqual({runtimeResultRef:'result-2',identicalReadResultRef:'result-1'})
  expect(rows[2].result.content).toBe(text+'x')
  expect(wire(2)[0].result.content).toBe(text)
})
it('reconciles the price components and suppresses unknown amounts',()=>{
  const row={phase:'work',lane:'lane-1',model:'sol',standardSol:true,retry:false,inputTokens:1000,
    outputTokens:10,cachedInputTokens:500,cacheWriteInputTokens:300}
  const usage=taskUsage({used:1,usageRows:[row]})
  expect(usage.costBreakdown).toEqual({input:.0004,read:.00005,write:.00075,output:.0001})
  expect(Object.values(usage.costBreakdown!).reduce((n,v)=>n+v,0)).toBeCloseTo(usage.estimatedCost!.max,10)
  expect(taskUsage({used:2,usageRows:[row]}).costBreakdown).toBeUndefined()
})
