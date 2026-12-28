import { expect, it } from 'vitest'
import type { JsonValue, ResultMeta } from '@hunterzhu/pulse-runtime'
import { bindCorpusOwner, boundCorpus, boundSourceAccounting, corpusManifest, corpusObservations, mentionsCorpusPath } from '../packages/server/src/task-controller/corpus.js'
import type { PlannedTask } from '../packages/server/src/task-controller/state.js'
import { controllerFromGlobal, initialController } from '../packages/server/src/task-controller/state.js'

function ledger() {
  const rows = new Map<string, { meta: ResultMeta; value: JsonValue }>()
  const record = (ref: string, name: string, args: JsonValue, value: JsonValue, privacy: ResultMeta['privacy'] = 'public') => {
    rows.set(ref, { meta: {ref, toolName:name, toolArguments:args, effectKind:'tool',
      outcomeStatus:'succeeded', privacy, derivedFrom:[], sizeBytes:0, hash:'fixture', producer:{kind:'effect', id:ref}}, value })
  }
  return { record, meta:(ref:string)=>rows.get(ref)?.meta, read:(ref:string)=>rows.get(ref)?.value }
}

it('binds corpus discovery to a criterion the stage owns and a literal requested directory', () => {
  const criteria = [{id:'one', description:'通读 policies 内资料，列出每份资料的处理结果。'}]
  const task = {id:'check', goal:'Review sources', check:'All items accounted for', dependsOn:[], criterionIds:['one'],
    scope:{reads:['policies'],writes:[]}, corpus:{directory:'policies', criterionId:'one',quote:'通读 policies 内资料'}}
  expect(boundCorpus(task,criteria)).toBe('policies')
  expect(boundCorpus({...task,criterionIds:['other']},criteria)).toBeUndefined()
  expect(boundCorpus({...task,corpus:{...task.corpus,quote:'通读 policies 全盘'}},criteria)).toBeUndefined()
  expect(boundCorpus({...task,corpus:{...task.corpus,quote:'通读 policies'}},
    [{id:'one',description:'通读 policies/approved 内资料。'}])).toBeUndefined()
  expect(boundCorpus({...task,corpus:{...task.corpus,quote:'通读 ./policies'}},
    [{id:'one',description:'通读 ./policies 内资料。'}])).toBe('policies')
  expect(boundCorpus({...task,scope:{reads:['../policies'],writes:[]},corpus:{...task.corpus,directory:'../policies'}},criteria)).toBeUndefined()
})

it('accepts only an exhaustive bounded inventory of the declared directory', () => {
  const evidence = ledger()
  const args = {path:'policies',pattern:'**/*'}
  const value = {truncated:false, skippedTotal:0, total:3, matches:[
    {path:'policies/a.md',isDirectory:false,size:20},
    {path:'policies/2025',isDirectory:true,size:64},
    {path:'policies/2025/b.md',isDirectory:false,size:22},
  ]}
  evidence.record('inventory','fs.glob',args,value)
  evidence.record('partial','fs.glob',args,{...value,nextCursor:'next'})
  evidence.record('skipped','fs.glob',args,{...value,skippedTotal:1})
  evidence.record('other-directory','fs.glob',{...args,path:'decoys'},value)
  evidence.record('outside','fs.glob',args,{...value,matches:[...value.matches.slice(0,2),{path:'decoys/b.md',isDirectory:false,size:22}]})
  evidence.record('private','fs.glob',args,value,'private')
  expect(corpusManifest(evidence,'inventory','policies')).toEqual(['policies/a.md','policies/2025/b.md'])
  for (const ref of ['partial','skipped','other-directory','outside','private'])
    expect(corpusManifest(evidence,ref,'policies')).toBeUndefined()
})

it('keeps a linear recursive inspection with its output owner without merging shared or independent stages', () => {
  const criteria = [{id:'source',description:'Read every file in manuals.'},{id:'report',description:'Write notes.md.'}]
  const tasks: PlannedTask[] = [
    {id:'list',kind:'analyze',goal:'List sources',check:'Recorded inventory',criterionIds:['source'],dependsOn:[],scope:{reads:['manuals'],writes:[]}},
    {id:'read',kind:'analyze',goal:'Inspect sources',check:'Full corpus read',criterionIds:['source'],dependsOn:['list'],scope:{reads:['manuals/**'],writes:[]}},
    {id:'derive',kind:'analyze',goal:'Compare versions',check:'Resolved versions',criterionIds:['source'],dependsOn:['read'],scope:{reads:[],writes:[]}},
    {id:'deliver',kind:'edit',goal:'Write notes.md',check:'Report saved',criterionIds:['source','report'],dependsOn:['derive'],scope:{reads:['manuals/**/*'],writes:['notes.md']}},
    {id:'check',kind:'verify',goal:'Check notes.md',check:'Validate retained findings',criterionIds:['report'],dependsOn:['deliver'],scope:{reads:['notes.md'],writes:[]}},
  ]
  const outputs = new Set(['notes.md'])
  const planned = bindCorpusOwner(tasks,criteria,outputs)
  expect(planned.map(t=>t.id)).toEqual(['deliver','check'])
  expect(planned[0]).toMatchObject({criterionIds:['source','report'],dependsOn:[],scope:{reads:['manuals'],writes:['notes.md']}})
  expect(boundCorpus(planned[0],criteria)).toBe('manuals')
  const shared = [...tasks,{...tasks[4]!,id:'branch',dependsOn:['read']}]
  expect(bindCorpusOwner(shared,criteria,outputs)).toBe(shared)
  expect(bindCorpusOwner(tasks,criteria,new Set())).toBe(tasks)
  const literal = [tasks[0]!, {...tasks[3]!, dependsOn:['list'], scope:{reads:['manuals'],writes:['notes.md']}}]
  expect(bindCorpusOwner(literal,criteria,outputs)).toMatchObject([
    {id:'deliver',corpus:{directory:'manuals',prefetchOnly:true}},
  ])
})

it('keeps duplicate paths distinct from other members and rejects a newer incomplete version', () => {
  const evidence = ledger()
  const path = 'policies/a.md'
  const value = {path,hash:'v1',offset:0,nextOffset:null,truncated:false,content:'Policy'}
  evidence.record('a','fs.read',{path},value)
  evidence.record('a-again','fs.read',{path},value)
  evidence.record('b-private','fs.read',{path:'policies/b.md'},{...value,path:'policies/b.md'},'private')
  evidence.record('a-changed','fs.read',{path},{...value,hash:'v2',nextOffset:6,truncated:true})
  const expected = [path,'policies/b.md']
  expect([...corpusObservations(evidence,['a','a-again','b-private'],expected)!.keys()]).toEqual([path])
  expect(corpusObservations(evidence,['a','a-changed'],expected)?.size).toBe(0)
})

it('requires exact cited paths when checking source coverage in a read-back report', () => {
  const report=['| manuals/a.md | 历史版本 |','manuals/b.md.bak · 备份','manuals/c.md · 生效'].join('\n')
  expect(mentionsCorpusPath(report,'manuals/a.md')).toBe(true)
  expect(mentionsCorpusPath(report,'manuals/b.md')).toBe(false)
  expect(mentionsCorpusPath(report,'manuals/c.md')).toBe(true)
})

it('retains the contracted and independently established reporting obligations across a checkpoint', () => {
  const task = {
    id:'report', kind:'edit', goal:'Review sources', check:'Save each decision', dependsOn:[], criterionIds:['source'],
    scope:{reads:['manuals'],writes:['review.md']},
    corpus:{directory:'manuals', criterionId:'source',quote:'Read every file in manuals.',
      accounting:{criterionId:'reporting',quote:'List a disposition for every source.'}},
    status:'running', attempts:1, evidenceRefs:['result-1'], sourceAccounting:'per_source',
    sourceCoverageGap:{fingerprint:'remaining-sources',attempts:1},
  } as const
  const taskController = JSON.parse(JSON.stringify({...initialController(8),tasks:[task]})) as JsonValue
  const restored = controllerFromGlobal({taskController})
  expect(restored?.tasks[0]).toMatchObject({
    corpus:task.corpus, sourceAccounting:task.sourceAccounting, sourceCoverageGap:task.sourceCoverageGap,
  })
  const criteria = [
    {id:'source',description:'Read every file in manuals.'},
    {id:'reporting',description:'List a disposition for every source.'},
  ]
  const plan = {...restored!.tasks[0]!,criterionIds:['source','reporting']}
  expect(boundSourceAccounting(plan,criteria)).toBe(true)
  expect(boundSourceAccounting({...plan,criterionIds:['source']},criteria)).toBe(false)
  expect(boundSourceAccounting(plan,[criteria[0]!,{id:'reporting',description:'Write a brief report.'}])).toBe(false)
})
