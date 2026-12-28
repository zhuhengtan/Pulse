import {afterEach,describe,it,expect} from 'vitest'
import {mkdtemp,writeFile,rm,realpath,symlink,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {resolveStageIntents} from '../packages/server/src/task-controller/stage-intent.js'
import {controllerFromGlobal,initialController,type PlannedTask,type ControlledTask} from '../packages/server/src/task-controller/state.js'
import {assertExplicitToolRestriction} from '../packages/server/src/task-controller/explicit-restrictions.js'
import {missingRequiredCheck,untestedLabels,answerRepair,repairKey,reserveRepair,stageDecision,reviewIssue} from '../packages/server/src/task-controller/review-decision.js'
import {aggregateFingerprint,aggregateData,aggregateInput,validateAggregateSourcePaths} from '../packages/server/src/data-aggregate.js'
import {completionUserRequest,cleanReceiptLines,fallbackCompletionReply} from '../packages/server/src/completion-reply.js'

const task:PlannedTask={id:'edit-source',goal:'检查调用来源，从当前调用计算模型数，未上报返回 null',kind:'edit',check:'检查缺省值',criterionIds:['a'],dependsOn:[],scope:{reads:['data.ts'],writes:['data.ts']},deliverableId:'count'}
const stage:ControlledTask={...task,status:'passed',attempts:1,evidenceRefs:['result-1']}
describe('v59 intent and review',()=>{
  it.each([
    ['新增模型数，修改 data.ts',task.goal,'edit'],
    ['增加模型数',task.goal,'edit'],
    ['汇总后写入 data.ts','只读检查本地数据，汇总后仅写入 data.ts','edit'],
    ['Review only. Do not change any files.','Check existing data.ts','verify'],
    ['只读检查，不要修改任何文件。','检查数据并修改 data.ts','verify'],
    ['Read inputs and write data.ts','Read only the inputs and write data.ts','edit'],
  ])('%s',(request,goal,kind)=>expect(resolveStageIntents([{...task,goal}],request)[0]?.kind).toBe(kind))
  it('binds corrections to a criterion, preserving the read-only gate',()=>{
    const issue=reviewIssue.parse({type:'missing_delivery',criterionId:'a',gap:'explain',action:'write answer'})
    expect(stageDecision(stage,issue)).toBe('report')
    expect(stageDecision(stage,{...issue,criterionId:'other'})).toBe('stop')
    expect(stageDecision({...stage,kind:'verify'},{...issue,type:'incorrect_artifact'})).toBe('stop')
    expect(stageDecision(stage,{...issue,type:'uncertain_effect'})).toBe('stop')
    const gap={criterionId:'a',status:'not_met',rationale:'[missing_delivery] clarify limits'}
    expect(answerRepair([stage],[gap])).toBe(stage)
    expect(answerRepair([stage,stage],[gap])).toBeUndefined()
    expect(answerRepair([stage],[gap,{...gap,rationale:'test failed'}])).toBeUndefined()
  })
  it('does not replenish unchanged scope after restart, changed labels or a detour',()=>{
    const state=initialController(128)
    state.recoveryScope='one'
    const key=repairKey(state,['a','b'])
    expect(reserveRepair(state,key)).toBe(true)
    state.recoveryScope='two'
    expect(reserveRepair(state,repairKey(state,['a']))).toBe(true)
    state.recoveryScope='one'
    const restored=controllerFromGlobal(JSON.parse(JSON.stringify({taskController:state})))!
    expect(reserveRepair(restored,repairKey(restored,['b','a','a']))).toBe(true)
    expect(reserveRepair(restored,key)).toBe(false)
    expect(reserveRepair(restored,repairKey(restored,['c']))).toBe(true)
  })
  it('removes citation-only residue even after partial masking while preserving code, requests and facts',()=>{
    const user='展示 result-19'
    const recovery='Continue the ORIGINAL objective from existing artifacts and settled evidence. Diagnose the failed method and choose a materially different authorized approach. Failure facts: result-24'
    expect(completionUserRequest('说明',[recovery,user])).toBe('说明\n'+user)
    const body='总额 77。\nResultRefs: , result-19, ,\n\n依据 3/4。'
    expect(cleanReceiptLines(body,'说明')).not.toContain('ResultRefs')
    expect(cleanReceiptLines(body,'显示 result-19')).toBe(body)
    expect(cleanReceiptLines('~~~\n'+body+'\n~~~','说明')).toContain(body)
    expect(cleanReceiptLines('ResultRefs: 价格 77','说明')).toContain('价格')
    const lead='本月一共核对了 456 个样本。'
    const reply=fallbackCompletionReply({presentationVersion:2,request:'简述结论和局限',status:'accepted',files:['report.txt'],pending:[],checks:[],internalIds:[],completed:[
      {goal:'a',text:lead+'甲未通过。'},{goal:'b',text:lead+'乙已通过。'}
    ]})
    expect(reply.split(lead)).toHaveLength(2)
    expect(reply).toContain('甲未通过')
    expect(reply).toContain('乙已通过')
  })
})
const roots:string[]=[]
const fixture=async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'pulse-aggregate-')))
  roots.push(root)
  return root
}
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true})})
describe('read-only local aggregate',()=>{
  const q=aggregateInput.parse({directory:'.',extension:'json',operation:'sum',field:'items',groupBy:['band'],where:[{field:'allowed',op:'eq',value:true}],correction:'delta'})
  it('identifies the absolute source argument without relaxing the read boundary',async()=>{
    const root=await fixture()
    const data=join(root,'sum.json')
    await writeFile(data,'{"amount":2}')
    const relative=aggregateInput.parse({files:['sum.json'],operation:'sum',field:'amount'})
    const absolute={...relative,files:[data]}
    expect(()=>validateAggregateSourcePaths(relative)).not.toThrow()
    expect(()=>validateAggregateSourcePaths(absolute)).toThrow(expect.objectContaining({
      code:'INVALID_TOOL_INPUT',
      details:{tool:'data.aggregate',diagnostics:[expect.objectContaining({path:'files[0]'})]},
    }))
    await expect(aggregateData(root,absolute)).rejects.toThrow('AGGREGATE_PATH_DENIED')
    expect((await aggregateData(root,relative)).included).toBe(1)
  })
  it('includes each correction once, tracks excluded files and new directory entries',async()=>{
    const root=await fixture()
    for(let i=0;i<96;i++)await writeFile(join(root,i+'.json'),JSON.stringify({allowed:i%3!==0,band:'A',items:[0.1,0.2],delta:-0.1}))
    const r=await aggregateData(root,q)
    expect(r).toMatchObject({files:96,rows:96,included:64,excluded:32,groups:[{key:['A'],value:12.8,count:128}]})
    await writeFile(join(root,'0.json'),JSON.stringify({allowed:false}))
    expect(await aggregateFingerprint(root,q)).not.toBe(r.inputHash)
    const changed=await aggregateData(root,q)
    expect(changed.groups).toEqual(r.groups)
    expect(changed.inputHash).not.toBe(r.inputHash)
    await writeFile(join(root,'extra.json'),'{"allowed":true}')
    await expect(aggregateData(root,q)).rejects.toThrow('MISSING_FIELD')
  })
  it('checks CSV quoting, JSONL, scalar predicates, duplicates and precision',async()=>{
    const root=await fixture()
    await writeFile(join(root,'test.csv'),'id,qty\r\n"x,y",1\r\n"x,y",2\r\n')
    const input=aggregateInput.parse({files:['test.csv'],operation:'average',field:'qty',groupBy:['id']})
    expect((await aggregateData(root,input)).groups).toEqual([{key:['x,y'],count:2,value:1.5}])
    await expect(aggregateData(root,{...input,uniqueBy:['id']})).rejects.toThrow('DUPLICATE_RECORD')
    const numbers={...input,files:['n.jsonl'],groupBy:[]}
    await writeFile(join(root,'n.jsonl'),'{"qty":-7}\n{"qty":2}\n')
    for(const [op,v] of [['min',-7],['max',2],['count',2],['sum',-5]] as const)
      expect((await aggregateData(root,{...numbers,operation:op})).groups[0]?.value).toBe(v)
    await writeFile(join(root,'n.jsonl'),'{"qty":0.0000001}')
    await expect(aggregateData(root,numbers)).rejects.toThrow('PRECISION')
  })
  it('never reads escaped, protected, linked or unauthorized files',async()=>{
    const root=await fixture()
    await mkdir(join(root,'.pulse'))
    await writeFile(join(root,'.pulse','data.json'),'{}')
    await symlink(join(root,'.pulse','data.json'),join(root,'link.json'))
    for(const p of ['../data.json','.pulse/data.json','link.json','credentials.json'])
      await expect(aggregateData(root,{files:[p],operation:'count'})).rejects.toThrow()
    await expect(aggregateData(root,q,AbortSignal.abort())).rejects.toThrow()
    expect(()=>assertExplicitToolRestriction('不要再计算','data.aggregate',{})).toThrow()
    expect(()=>assertExplicitToolRestriction('不要执行命令','data.aggregate',{})).not.toThrow()
    expect(aggregateInput.safeParse({...q,script:'arbitrary'}).success).toBe(false)
  })
})


it('preserves optional coverage in the public reply, without weakening required checks',()=>{
  const untested=untestedLabels([{...stage,untested:['browser','build']}],true)
  expect(missingRequiredCheck('请验证，如有条件执行构建',['build'])).toBeUndefined()
  expect(missingRequiredCheck('必须运行 pnpm build',['build'])).toBe('build')
  expect(missingRequiredCheck('请在浏览器验证',['browser'])).toBe('browser')
  const text=fallbackCompletionReply({untested, presentationVersion:2,request:'请验证结果',status:'accepted',files:[],pending:[],checks:[],internalIds:[],completed:[{goal:'修改代码',text:'已通过单元测试。'}]})
  expect(text).toContain('浏览器实测')
  expect(text).toContain('完整构建')
  expect(text).toContain('单元测试')
})
