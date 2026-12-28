import { expect, it, vi } from 'vitest'
import { fiveTaskCeiling, WorkSpend } from './helpers/work-spend.js'
import { cacheWorkPrefix } from '../packages/adapters/src/providers/openai-cache.js'
import { namedReviewTool } from '../packages/server/src/task-controller/workspace-review.js'
import { checkSummary, orderedCheckRefs } from '../packages/server/src/task-controller/repair-receipts.js'
import { taskUsage } from '../packages/server/src/task-usage.js'

const body = JSON.stringify({model:'gpt-6.2-sol',input:[],store:false,max_output_tokens:4096})
const usage = {input_tokens:1000,output_tokens:30,input_tokens_details:{cached_tokens:400,cache_write_tokens:300}}
const url = 'https://api.openai.com/v1/responses'

it('keeps role and content intact across different workspaces and independent branches',()=>{
  const layout = {promptVersion:2,systemEnd:5,rules:0,contract:1,stage:2} as const
  const wire = (workspace:string,lane:string) => ({
    model:'gpt-6.2-sol',
    input:[{role:'system',content:'rules'+workspace},...['common','task','scope',lane].map(content=>({role:'user',content}))],
  })
  const a=wire('one','lane A'), b=wire('two','lane B')
  for (const request of [a,b]) {
    const diagnostic = cacheWorkPrefix(request,'openai',undefined,'work',layout)
    expect(diagnostic).toMatchObject({cacheBoundaryCount:3,cacheBreakpoints:[0,2,3],cacheMode:'implicit',promptVersion:2})
    expect(request.input[4]?.content).toBeTypeOf('string')
    expect(request.input[0]?.role).toBe('system')
    expect(request.input[0]?.content[0]).toEqual({type:'input_text',text:'rules',prompt_cache_breakpoint:{mode:'explicit'}})
    expect(request.input[0]?.content[1]).toEqual({type:'input_text',text:request===a?'one':'two'})
    expect(JSON.stringify(request)).not.toContain('cacheLayout')
  }
  expect(a.input.slice(1,4)).toEqual(b.input.slice(1,4))
})

it('separates tool lifetime schemas from actual cache lifetime and rejects non-text payloads',()=>{
  const request={...JSON.parse(body),tools:[{name:'shell.start',parameters:{properties:{lifetime:{type:'string'}}}}]}
  expect(new WorkSpend().reserve(JSON.stringify(request))).toBeTypeOf('function')
  for (const variant of [
    {prompt_cache_options:{mode:'implicit',lifetime:'12h'}},
    {input:[{content:[{type:'input_text',prompt_cache_breakpoint:{mode:'explicit',lifetime:'12h'}}]}]},
    {input:[{content:[{type:'input_image'}]}]},
  ]) expect(()=>new WorkSpend().reserve(JSON.stringify({...request,...variant}))).toThrow('UNPRICED_REQUEST')
})
it('reserves simultaneous requests before sending, settles one receipt once and prices unknown writes conservatively',()=>{
  const guard=new WorkSpend()
  const a=guard.reserve(body),b=guard.reserve(body)
  const amount=guard.summary.held/2
  a({usage});a({usage})
  expect(guard.summary).toMatchObject({spent:16900,held:amount,reports:1})
  b({usage:{...usage,input_tokens_details:{cached_tokens:400}}})
  expect(guard.summary).toMatchObject({spent:35300,held:0,reports:2})
  const limited=new WorkSpend(fiveTaskCeiling-amount)
  const settle=limited.reserve(body)
  expect(()=>limited.reserve(body)).toThrow('WORK_EVAL_COST_LIMIT')
  settle({usage})
  expect(limited.summary.attempts).toBe(1)
  expect(()=>limited.reserve(body)).toThrow('WORK_EVAL_COST_LIMIT')
})

it('checks split SSE without changing bytes and halts when terminal usage is missing',async()=>{
  const raw='event: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:{usage}})+'\n\n'
  for (const data of [raw,'data: [DONE]\n\n']) {
    const spend=new WorkSpend()
    const request=spend.wrap(async()=>new Response(new ReadableStream({start(c){
      for(const chunk of [data.slice(0,43),data.slice(43)]) c.enqueue(new TextEncoder().encode(chunk))
      c.close()
    }}),{headers:{'content-type':'text/event-stream'}}))
    expect(await (await request(url,{body})).text()).toBe(data)
    if (data===raw) expect(spend.summary).toMatchObject({reports:1,spent:16900,held:0})
    else await expect(request(url,{body})).rejects.toThrow('MISSING_USAGE')
  }
})
it('stops an unpriced request before dispatch and rejects invalid receipts', async()=>{
  const fetch=vi.fn()
  await expect(new WorkSpend().wrap(fetch)(url,{body:'{}'})).rejects.toThrow('UNPRICED_REQUEST')
  expect(fetch).not.toHaveBeenCalled()
  const guard=new WorkSpend()
  expect(()=>guard.reserve(body)({usage:{...usage,input_tokens:1}})).toThrow('UNPRICED_RECEIPT')
  expect(()=>guard.reserve(body)).toThrow('UNPRICED_RECEIPT')
})

it('restricts recovery details to administrators and recognized decision counters',()=>{
  const ledger={used:0,replanCount:1,recoveryDecisions:{'stop-no-progress':2,'repair-in-lane':1,private:10}}
  expect(taskUsage(ledger,false)).not.toHaveProperty('recoveryDecisions')
  expect(taskUsage(ledger)).toMatchObject({replanCount:1,preventedReplans:2})
  expect(taskUsage(ledger).recoveryDecisions).not.toHaveProperty('private')
})
it('accepts complete runner counts and rejects skipped, ambiguous and zero-test summaries',()=>{
  expect(checkSummary('vitest',['run'],'Tests  2 failed | 3 passed (5)','')).toEqual({total:5,fail:2})
  expect(checkSummary('jest',[],'','Tests:  1 failed, 3 passed, 4 total')).toEqual({total:4,fail:1})
  expect(checkSummary('python3',['-m','pytest'],'=== 2 failed, 3 passed in 0.20s ===','')).toEqual({total:5,fail:2})
  for (const text of ['0 passed in 0.1s','1 skipped, 4 passed in 0.1s','2 passed in 1s\n2 passed in 3s'])
    expect(checkSummary('pytest',[],text,'')).toBeUndefined()
  expect(checkSummary('vitest',['run'],'Tests  1 failed | 1 passed (3)','')).toBeUndefined()
  expect(checkSummary('node',['-e','--test'],'# tests 1','')).toBeUndefined()
})

it('allows only a fully reconciled local pre-dispatch rejection to continue',async()=>{
  const {confirmedSpend}=await import('./helpers/work-spend.js')
  const spend=new WorkSpend()
  spend.reserve(body)({usage})
  expect(()=>spend.reserve('{}')).toThrow('UNPRICED_REQUEST')
  const rows=[[{inputTokens:1000,cachedInputTokens:400,cacheWriteInputTokens:300,outputTokens:30,standardSol:true,apiMode:'responses'}]]
  expect(confirmedSpend([spend.summary],rows)).toBe(16900)
  for (const patch of [{blocked:'MISSING_USAGE'},{held:10},{spent:16899},{attempts:2},{blocked:'UNPRICED_RECEIPT'}])
    expect(()=>confirmedSpend([{...spend.summary,...patch}],rows)).toThrow('PRIOR_COST_UNCONFIRMED')
  expect(()=>confirmedSpend([spend.summary],[[]])).toThrow('PRIOR_COST_UNCONFIRMED')
})

it('resolves the rule boundary after a prepended schema instruction',()=>{
  const input=['schema','fixed-tail','policy','rules','contract','stage'].map((content,i)=>({role:i<3?'system':'user',content}))
  const result=cacheWorkPrefix({input,model:'gpt-6.2-sol'},'openai',undefined,'planning',
    {promptVersion:2,systemEnd:5,rules:0,contract:1,stage:2},1)
  expect(input[0]?.content).toBe('schema')
  expect(input[1]).toEqual({role:'system',content:'fixed'})
  expect(input[2]?.content[0]).toMatchObject({text:'rules',prompt_cache_breakpoint:{mode:'explicit'}})
  expect(input.slice(3).map(m=>m.content)).toEqual(['-tail','policy','contract','stage'])
  expect(result?.cacheBreakpoints).toEqual([2])
  expect(result?.prefixSegments?.[0]?.bytes).toBe(16)
})
it('keeps singular patches and glob reads visible to reviewers without exposing plugin names',()=>{
  for(const name of ['fs.apply_patch','fs.apply_patches','fs.glob','task.surface','task.delivery']) expect(namedReviewTool(name)).toBe(true)
  for(const name of ['fs.apply_patche','fs.glob.private','private.secret']) expect(namedReviewTool(name)).toBe(false)
})
it('does not treat a baseline cited last as the most recent test',()=>{
  expect(orderedCheckRefs(['result-13','result-15','result-9','result-13'])).toEqual(['result-9','result-13','result-15'])
  expect(orderedCheckRefs(['legacy-b','legacy-a'])).toEqual(['legacy-b','legacy-a'])
})

it('shares the planning breakpoint across workspaces without caching the objective or dropping policy',()=>{
  const request=(path:string,task:string)=>{
    const input=['schema','common'+path,'policy','rules',task,'constraints'].map((content,i)=>({role:i<3?'system':'user',content}))
    const metrics=cacheWorkPrefix({input,model:'gpt-6.2-sol'},'openai',undefined,'planning',
      {promptVersion:2,systemEnd:6,rules:0,contract:1,stage:2},1)
    expect(metrics?.cacheBreakpoints).toEqual([2])
    expect(input.slice(3)).toEqual([{role:'system',content:path},{role:'system',content:'policy'},
      {role:'user',content:task},{role:'user',content:'constraints'}])
    return input.slice(0,3)
  }
  expect(request('/one','first task')).toEqual(request('/two','second task'))
})

it('keeps the stage and strict final prefixes identical up to exactly the shared authorized receipts',()=>{
  const layout={promptVersion:2,systemEnd:0,rules:0,contract:1,stage:2,
    review:{results:4,groups:[['result-1'],['result-3','result-2']]}} as const
  const schema={format:{type:'json_schema',strict:true,name:'criteria',schema:{type:'object'}}}
  const object={format:{type:'json_object'}}
  const wire=(final:boolean,ids:number[],policy='policy',url?:string)=>{
    const receipts=ids.map(n=>({id:'result-'+n,value:{list:[3,1,2],n}}))
    const input=[...(final?[]:[{role:'system',content:'stage JSON schema'}]),{role:'system',content:policy},
      ...['rules','objective','plan',final?'accept':'stage',JSON.stringify(receipts),'instruction'].map(content=>({role:'user',content})),
      {role:'system',content:'live hashes'}]
    const req={input,model:'gpt-6.2-sol',store:false,text:final?schema:object}
    const d=cacheWorkPrefix(req,'openai',url,final?'final-verification':'verification',
      {...layout,review:{results:4,groups:layout.review.groups.map(group=>[...group])}},final?0:1)
    return {req,d}
  }
  const a=wire(false,[3,1,2,5]),b=wire(true,[1,2,3,4])
  expect(a.d?.cacheBreakpoints).toEqual([1,3,4,5])
  expect(b.d?.cacheBreakpoints).toEqual(a.d?.cacheBreakpoints)
  expect(a.req.input.slice(0,6)).toEqual(b.req.input.slice(0,6))
  expect(a.req.input[6]).toEqual({role:'system',content:'stage JSON schema'})
  expect(b.req.text).toEqual(object)
  expect(b.req.input[6]).toEqual({type:'configuration_update',text:schema})
  expect(b.req.input[7]?.role).toBe('user')
  expect(b.req.input.at(-1)?.content).toBe('live hashes')
  expect(JSON.stringify(b.req)).not.toContain('result-5')
  expect(JSON.stringify(b.req).match(/result-\d/g)?.sort()).toEqual(['result-1','result-2','result-3','result-4'])
  expect(JSON.stringify(b.req)).toContain('[3,1,2]')
  expect(wire(true,[3,1]).d?.cacheBreakpoints).toEqual([1,2,3,4])
  expect(wire(true,[1,2,3],'restricted').req.input.slice(0,6)).not.toEqual(a.req.input.slice(0,6))
  const other=wire(true,[1,2,3],'policy','https://example.org/v1')
  expect(other.req.text).toEqual(schema)
  expect(other.d).toBeUndefined()
  expect(other.req.store).toBe(false)
})
