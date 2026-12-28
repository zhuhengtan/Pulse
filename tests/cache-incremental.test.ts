import { expect, it } from 'vitest'
import { cacheWorkPrefix } from '../packages/adapters/src/providers/openai-cache.js'
import { RequestDiagnostics } from '../packages/adapters/src/providers/request-diagnostics.js'
import { taskUsage } from '../packages/server/src/task-usage.js'

const layout={promptVersion:2,sharedRules:true,systemEnd:5,rules:0,contract:1,stage:2} as const
const aliases=new Map([['fs_read','fs.read'],['shell_exec','shell.exec'],['web_search','web.search'],['code_references','code.references']])
const tool=(name:string)=>({type:'function',name,parameters:{type:'object',properties:{}}})
const history=[{type:'function_call',call_id:'a',name:'fs_read',arguments:'{}'},{type:'function_call_output',call_id:'a',output:'ok'}]
function request(extra:string[]=[],tail:unknown[]=[],model='gpt-6.2-sol',shared=true,url?:string) {
  const body={model,store:false,tools:['fs_read',...extra].map(tool),
    input:[{role:'system',content:'rules scoped'},...['common','task','request','operation'].map(content=>({role:'user',content})),...tail]}
  const data=cacheWorkPrefix(body,'openai',url,'work',{...layout,...(!shared?{sharedRules:undefined}:{})},0,aliases)
  return {body,data}
}
it('places authorized tool additions after stable worker context, before the operation, and preserves the pair on continuation',()=>{
  const normal=request(),extra=['web_search','shell_exec','code_references']
  const first=request(extra), next=request([...extra].reverse(),history)
  expect(first.body.tools).toEqual(normal.body.tools)
  expect(first.data?.cacheBoundaryReason).toBe('incremental-tools')
  expect(first.body.input.slice(0,5)).toEqual(normal.body.input.slice(0,5))
  expect(first.body.input[5]).toEqual({role:'developer',type:'additional_tools',tools:extra.sort().map(tool)})
  expect(first.body.input[6]).toMatchObject({content:'operation'})
  expect(next.body.input).toEqual([...first.body.input,...history])
  expect(request([],history).body.input).toEqual([...normal.body.input,...history])
  expect(JSON.stringify(request([],history))).not.toContain('shell_exec')
})
it('retains ordinary top-level declarations for unsupported endpoints and unshared scopes',()=>{
  for (const {body} of [request(['shell_exec'],[],'gpt-5.6'),request(['shell_exec'],[],undefined,false),
    request(['shell_exec'],[],undefined,true,'https://example.org/v1')]) {
    expect(body.tools).toHaveLength(2)
    expect(JSON.stringify(body)).not.toContain('additional_tools')
  }
})
it('compares authorized lanes locally without storing messages, crossing scopes or inventing token reads',()=>{
  const d=new RequestDiagnostics()
  const a=request(), b=request(['shell_exec'])
  const measure=(key:string,x:typeof a,group='run-a')=>d.measure(key,x.body,group,x.data?.prefixSegments)
  expect(measure('one',a)).toMatchObject({cacheMissCategory:'cold',sharedPrefixBytes:0})
  const next=measure('two',b)
  expect(next.sharedPrefixBytes).toBeGreaterThan(0)
  expect(next).toMatchObject({firstChangedSegment:'tools',toolSetDelta:{added:1,removed:0,changed:0}})
  expect(next).not.toHaveProperty('cachedInputTokens')
  expect(measure('two',b,'run-b')).toMatchObject({cacheMissCategory:'cold',sharedPrefixBytes:0})
  expect(measure('two',request(['shell_exec'],history))).toMatchObject({cacheMissCategory:'append'})
  expect(measure('two',a,'run-b').toolSetDelta?.removed).toBe(1)
  const different=request()
  different.body.tools[0]!.parameters.properties={key:{type:'string'}}
  expect(measure('one',different)).toMatchObject({firstChangedSegment:'tools',toolSetDelta:{changed:1}})
  expect(JSON.stringify([...Object.values(d)].map(x=>[...x]))).not.toMatch(/shell_exec|operation|common/)
})
it('whitelists the cache analysis on the private ledger and omits it from summary reads',()=>{
  const ledger={used:1,usageRows:[{phase:'work',model:'m',lane:'host',retry:false,firstChangedSegment:'secret',cacheBoundaryReason:'secret',
    sharedPrefixBytes:18,cacheMissCategory:'history',toolSetDelta:{added:1,removed:2,changed:3,other:'secret'}}]}
  const admin=taskUsage(ledger)
  expect(admin.requests?.[0]).toMatchObject({sharedPrefixBytes:18,cacheMissCategory:'history',toolSetDelta:{added:1,removed:2,changed:3}})
  expect(JSON.stringify(admin)).not.toContain('secret')
  expect(taskUsage(ledger,false)).not.toHaveProperty('requests')
})
