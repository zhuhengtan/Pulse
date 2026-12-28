import { expect, it } from 'vitest'
import type { JsonValue, ResultMeta } from '@hunterzhu/pulse-runtime'
import { boundGroupedAggregation, matchesGroupedAggregation } from '../packages/server/src/task-controller/aggregation-evidence.js'

it('binds a grouped result to an owned original criterion and a scoped JSON delivery', () => {
  const criterion = {id:'amounts',description:'Sum the approved amounts by team and write totals.json.'}
  const task = {
    id:'grouping',goal:'Group amounts',check:'Read current totals',dependsOn:[],criterionIds:[criterion.id],
    scope:{reads:['input'],writes:['totals.json']},
    groupedAggregation:{criterionId:criterion.id,quote:'Sum the approved amounts by team',operation:'sum' as const},
  }
  expect(boundGroupedAggregation(task,[criterion])).toBe(task.groupedAggregation)
  expect(boundGroupedAggregation(task,[{...criterion,description:'Write a report about the inputs.'}])).toBeUndefined()
  expect(boundGroupedAggregation({...task,criterionIds:[]},[criterion])).toBeUndefined()
})

it('rejects unproved, stale, wrong-source and wrong-value grouped outputs', () => {
  const rows=new Map<string,{meta:ResultMeta;value:JsonValue}>()
  function record(ref:string,name:string,args:JsonValue,value:JsonValue,privacy:ResultMeta['privacy']='public') {
    rows.set(ref,{meta:{ref,toolName:name,toolArguments:args,effectKind:'tool',outcomeStatus:'succeeded',
      privacy,derivedFrom:[],sizeBytes:0,hash:'fixture',producer:{kind:'effect',id:ref}},value})
  }
  const ledger={meta:(ref:string)=>rows.get(ref)?.meta,read:(ref:string)=>rows.get(ref)?.value}
  const scoped='input/received.json'
  const args={operation:'sum',files:[scoped],field:'amount',groupBy:['team'],where:[{field:'approved',op:'eq',value:true}]}
  const value={files:1,inputHash:'manifest',rows:5,excluded:1,included:4,
    groups:[{key:['Red'],value:8,count:2},{key:['Blue'],value:16,count:2}],sources:[{path:scoped,hash:'read-hash'}]}
  record('source','fs.read',{path:scoped},{path:scoped,hash:'read-hash'})
  record('changed','fs.read',{path:scoped},{path:scoped,hash:'newer'})
  record('sum','data.aggregate',args,value)
  record('wrong-scope','data.aggregate',{...args,files:['other/received.json']},value)
  record('private','data.aggregate',args,value,'private')
  const exact='{"Blue":16,"Red":8}'
  const check=(refs:string[],content=exact)=>matchesGroupedAggregation(ledger,refs,content,'sum',['input'])
  expect(check(['source','sum'])).toBe(true)
  expect(check(['source','sum'],'{"Blue":17,"Red":8}')).toBe(false)
  expect(check(['source','sum','changed'])).toBe(false)
  for (const receipts of [['sum'],['source'],['source','wrong-scope'],['source','private']])
    expect(check(receipts)).toBe(false)
})
