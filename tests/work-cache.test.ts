import { expect, it } from 'vitest'
import { cacheWorkPrefix } from '../packages/adapters/src/providers/openai-cache.js'
import { taskUsage,usageRow } from '../packages/server/src/task-usage.js'
import { normalizeOpenAIResponse } from '../packages/adapters/src/providers/normalize.js'
import { readFile } from 'node:fs/promises'
import { gradeAnswer } from './helpers/work-scenarios.js'
import { scenarios } from '../scripts/eval/work-scenarios.js'
const message=(content:string)=>({role:'user',content})
const payload=(state:string,model='gpt-6.2-sol')=>({
  model,store:false,input:[{role:'system',content:'Shared policy'},message('Read-only evidence'),
    message('{"originalObjective":"inspect"}'),message('{"currentRequest":"inspect"}'),message('{"hostOwnedChecks":[],"stage":"'+state+'"}')],
  tools:[{name:'z'},{name:'a'}],
})
it('keeps stable Work prefixes before changing evidence and leaves tool call pairs intact',()=>{
  const a=payload('a'),b=payload('b')
  b.input.push({role:'assistant',content:'ok'},{role:'tool',content:'result'})
  const config={cacheMode:'implicit',cacheBreakpoints:[1,2,3]}
  for(const p of [a,b]) expect(cacheWorkPrefix(p,'openai',undefined,'work')).toEqual(config)
  expect(a.input.slice(0,4)).toEqual(b.input.slice(0,4))
  expect(a.input[4]).not.toEqual(b.input[4])
  expect(b.input.slice(-2)).toEqual([{role:'assistant',content:'ok'},{role:'tool',content:'result'}])
  expect(a.tools.map(t=>t.name)).toEqual(['a','z'])
  const review=payload('review')
  expect(cacheWorkPrefix(review,'openai',undefined,'verification')?.cacheMode).toBe('explicit')
  expect(review.input[4]?.content).toContain('review')
  expect(review.store).toBe(false)
})
it('does not change third party endpoints, legacy models or unrelated messages',()=>{
  for(const [model,url] of [['gpt-5.5',undefined],['gpt-6.2-sol','https://example.org/v1']]){
    const p=payload('a',model),original=structuredClone(p)
    expect(cacheWorkPrefix(p,'openai',url,'work')).toBeUndefined()
    expect(p).toEqual(original)
  }
  expect(cacheWorkPrefix(payload('a'),'openai',undefined)).toBeUndefined()
})
it('bounds missing write cost without double counting and weights cached input',()=>{
  const dims={phase:'worker-first',lane:'lane-1',model:'fixture',standardSol:true,retry:false}
  const row=usageRow({inputTokens:1000,outputTokens:10,cachedInputTokens:500,cacheWriteInputTokens:300},undefined,dims)
  const a=taskUsage({used:1,usageRows:[row]})
  expect(a.estimatedCost?.min).toBeCloseTo(.0013,8)
  expect(a.estimatedCost?.max).toBe(a.estimatedCost?.min)
  const next={...dims,inputTokens:3000,outputTokens:5,cachedInputTokens:3000,phase:'verification'}
  const b=taskUsage({used:2,usageRows:[row,next],previousUsage:a})
  expect(b.cacheHitRate).toBe(.875)
  expect(b.cumulative.cacheHitRate).toBe(.8)
  expect(b.phaseUsage?.length).toBe(2)
  expect(taskUsage({used:2,usageRows:[row]}).cacheHitRate).toBeNull()
  expect(taskUsage({used:1,usageRows:[row]},false)).not.toHaveProperty('requests')
  const history=taskUsage({used:1,usageRows:[{...dims,inputTokens:1000,outputTokens:10,cachedInputTokens:500}]})
  expect(history.estimatedCost?.min).toBeCloseTo(.00115,8)
  expect(history.estimatedCost?.max).toBeCloseTo(.0014,8)
})
it('parses and checks both cache metrics',()=>{
  const parse=(writes:number)=>normalizeOpenAIResponse({choices:[{message:{content:'ok'},finish_reason:'stop'}],usage:{
    prompt_tokens:1000,completion_tokens:10,prompt_tokens_details:{cached_tokens:600,cache_write_tokens:writes},
  }},new Map())
  expect(parse(300).usage).toMatchObject({cachedInputTokens:600,cacheWriteInputTokens:300,uncachedInputTokens:400})
  expect(()=>parse(401)).toThrow()
})
it('keeps static review and worker instructions inside the DSL budget',async()=>{
  const program=await readFile(new URL('../packages/server/src/task-controller/program.ts',import.meta.url),'utf8')
  const strings=[...program.matchAll(/instruction: '([^'\n]+)'/g)]
  expect(strings.length).toBeGreaterThan(3)
  for(const [,instruction] of strings) expect(Buffer.byteLength(instruction!)).toBeLessThanOrEqual(2048)
})
it.each(scenarios)('cannot give $id credit for a generic completion',s=>{
  expect(gradeAnswer(s,'已完成这项任务。')).not.toEqual([])
})

it('uses the pass column of reported regression tables',()=>{
  const task=scenarios.find(s=>s.id==='repair')!
  const report='倍率为零错误回退。集成风险未覆盖。\n| 阶段 | 发现 | 通过 | 失败 |\n|---|---|---|---|\n| 修复前 | 6 | 3 | 3 |\n| 修复后 | 6 | 6 | 0 |'
  expect(gradeAnswer(task,report)).toEqual([])
  expect(gradeAnswer(task,report.replace('6 | 6 | 0','6 | 5 | 1'))).toEqual(['incomplete-repair'])
})
