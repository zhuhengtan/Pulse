import {it, expect} from 'vitest'
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {aggregateData} from '../packages/server/src/data-aggregate.js'
import {resolveStageIntents} from '../packages/server/src/task-controller/stage-intent.js'
import {assertExplicitToolRestriction} from '../packages/server/src/task-controller/explicit-restrictions.js'
import {downstreamDeliveries, missingRequiredCheck} from '../packages/server/src/task-controller/review-decision.js'
import type {ControlledTask} from '../packages/server/src/task-controller/state.js'
import {fallbackCompletionReply} from '../packages/server/src/completion-reply.js'

it.each(['refreshToken','clientSecret','ＡＰＩＫｅｙ','auth-header','private.key','accessToken','APIKey','authorization'])('refuses private field %s before grouping',async field=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'private-group-')))
  try {
    for(const extension of ['json','jsonl','csv']){
      const file='batch.'+extension
      await writeFile(join(dir,file),extension==='csv'?field+'\nmarker\n':JSON.stringify({[field]:'marker'}))
      await expect(aggregateData(dir,{files:[file],operation:'count',groupBy:[field]})).rejects.toThrow('AGGREGATE_PRIVATE_DATA')
    }
  }finally{await rm(dir,{recursive:true,force:true})}
})
it.each(['取消上面的汇总任务，请停止批量计算。','停止批量计算','cancel the aggregation','请不要继续批量汇总'])('stops %s',request=>{
  expect(()=>assertExplicitToolRestriction(request,'data.aggregate',{})).toThrow()
})
it.each(['必须运行完整构建','完整构建必须通过','请确保项目能够完整构建','交付之前需要通过完整构建','The full build must pass.'])('requires %s',s=>{
  expect(missingRequiredCheck(s,['build'])).toBe('build')
})
it.each(['只读检查本地数据，生成 report.json','请检查后生成 report.json','分析数据并把结果写入 report.json'])('distinguishes input from output %s',objective=>{
  const task={id:'a',kind:'edit' as const,goal:'只读检查本地数据，生成 report.json',check:'检查结果',scope:{reads:['data.json'],writes:['report.json']},criterionIds:['a'],dependsOn:[]}
  expect(resolveStageIntents([task],objective)[0]?.kind).toBe('edit')
})
it('never erases missing coverage with a contradictory assertion',()=>{
  const text=fallbackCompletionReply({presentationVersion:2,untested:['完整构建'],request:'请验证',status:'accepted',files:[],pending:[],checks:[],internalIds:[],completed:[{goal:'修复',text:'已通过 12 个单元测试。已执行完整构建并全部通过。'}]})
  expect(text).not.toContain('已执行完整构建')
  expect(text).toContain('12')
  expect(text).toMatch(/未验证.*完整构建/)
})

import {PulseRuntime, type JsonValue} from '@hunterzhu/pulse-runtime'
import {buildTaskControllerProgram} from '../packages/server/src/task-controller/program.js'
import {numericDifferenceEvidence,ownedByAttempt,workerOwner,workspaceReview} from '../packages/server/src/task-controller/workspace-review.js'
import {FilesystemTool} from '@hunterzhu/pulse-adapters'
import {FileSnapshotManager} from '../packages/server/src/file-snapshots.js'
import {calculationDecision,stoppedStages} from '../packages/server/src/task-controller/computation-policy.js'
import {taskContract} from '../packages/server/src/task-controller/contract.js'
import {verifyRequirement} from '../packages/server/src/task-controller/quality.js'

it.each([undefined,{reads:['test/output.test.mjs'],writes:[]}])('runs explicitly requested checks with or without scope %j',async scope=>{
  const goal='Run node --test test/output.test.mjs'
  const program=buildTaskControllerProgram({system:'test',toolNames:['shell.exec'],approvalMode:'auto',maxTurns:12})
  const runtime=new PulseRuntime({effectExecutor:async e=>{
    if(e.kind==='tool')return {value:{code:0,stdout:'tests 1\npass 1\nfail 0'}}
    if(e.key.startsWith('plan'))return {value:{tasks:[{id:'test',kind:'verify',goal:'Confirm output correctness',check:goal,...(scope?{scope}:{}),criterionIds:['c'],dependsOn:[]}]}}
    if(e.key.startsWith('verify-stage'))return {value:{status:'passed',evidenceRefs:['result-3'],note:'1/1'}}
    if(e.key.startsWith('verify-task'))return {value:{criteria:[{criterionId:'c',status:'passed',evidenceRefs:['result-3'],rationale:'1/1'}]}}
    if(e.key==='work-turn-1')return {value:{finishReason:'tool_calls',toolCalls:[{name:'shell.exec',input:{command:'node',args:['--test','test/output.test.mjs']}}]}}
    return {value:{finishReason:'stop',text:'1/1 passed'}}
  }})
  const {agentId}=runtime.createAgent({goal,program,initialGlobal:{taskRecord:{schemaVersion:1,runId:'check',objective:goal,acceptanceCriteria:[{id:'c',description:goal}],status:'in_progress',replanCount:0,attempts:[],evidenceRefs:[],excludedRefs:[]}}})
  const outcome=await runtime.start(agentId).outcome()
  const effects=[...runtime.state.effects.values()]
  const dispatched=effects.filter(e=>e.kind==='tool')
  expect(dispatched).toHaveLength(1)
  expect(dispatched[0]?.input).toMatchObject({name:'shell.exec',arguments:{command:'node',args:['--test','test/output.test.mjs']}})
  const source=effects.find(e=>e.id===dispatched[0]!.llmEffectId)!
  const review=effects.find(e=>e.key==='verify-stage-llm')!
  const owner=workerOwner(source)!
  expect(owner).toEqual([1,'test',1])
  expect(review.input).toMatchObject({inputs:{stageOwner:owner}})
  expect(ownedByAttempt(dispatched[0]!,source,'test',owner)).toBe(true)
  expect(ownedByAttempt(dispatched[0]!,source,'test',[1,'test',2])).toBe(false)
  expect(ownedByAttempt(dispatched[0]!,source,'other',owner)).toBe(false)
  expect(ownedByAttempt(dispatched[0]!,source,'test',[2,'test',1])).toBe(false)
  expect(ownedByAttempt(dispatched[0]!,{...source,ownerLaneId:'wrong'},'test',owner)).toBe(false)
  expect(outcome.status).toBe('succeeded')
  // Reuse the real controller ownership chain, inject only a failed approval.
  const tool=structuredClone(dispatched[0]!)
  tool.input={name:'shell.exec',privacy:'public',arguments:{command:'node',args:['-e','local probe payload']}}
  tool.sideEffectState='none'
  const code='AI_APPROVAL_UNAVAILABLE'
  const details={reviewCode:code,manualApproval:true,originalEffectId:tool.id,toolName:'shell.exec'}
  tool.outcome={status:'failed',error:{code,message:'approval unavailable',details}}
  const isolated=new PulseRuntime()
  isolated.state.effects.set(source.id,source)
  isolated.state.effects.set(tool.id,tool)
  const dir=await realpath(await mkdtemp(join(tmpdir(),'approval-only-')))
  try {
    const snapshots=new FileSnapshotManager(dir,new FilesystemTool(dir))
    const project=(owner:unknown)=>workspaceReview(isolated,[],snapshots,{agentId,stageId:'test',current:[],owner})
    const evidence=await project(owner)
    expect(JSON.parse(evidence??'{}')).toMatchObject({blockedBeforeLaunch:{'shell.exec':1},blockedCommandKinds:{nodeInline:1},stageToolReceipts:{}})
    expect(evidence).not.toContain('local probe payload')
    expect(await project([1,'test',2])).toBeUndefined()
    details.originalEffectId='other'
    expect(await project(owner)).toBeUndefined()
  } finally {await rm(dir,{recursive:true,force:true})}
})
it('limits cancellation to affected stages and requires explicit restoration',()=>{
  const tasks=[{id:'calc',goal:'汇总数据',dependsOn:[]},{id:'write',goal:'导出',dependsOn:['calc']},{id:'independent',goal:'检查文档',dependsOn:[]}]
  expect([...stoppedStages(tasks)]).toEqual(['calc','write'])
  expect(calculationDecision('停止批量计算。\n继续')).toBe('stop')
  expect(calculationDecision('停止批量计算。\n重新授权批量计算')).toBe('resume')
  expect(calculationDecision('示例“停止批量计算”')).toBeUndefined()
  expect(calculationDecision('不要执行命令')).toBeUndefined()
})

it('projects actual public input coverage and the selected aggregate sources without raw document content', async () => {
  const runtime = new PulseRuntime()
  const add = (id: number, name: string, value: JsonValue, args: JsonValue = {}, privacy: 'public'|'local_only' = 'public', verified = true) => {
    const ref = 'result-'+id, effect = 'effect-'+id
    runtime.state.effects.set(effect,{id:effect,agentId:'agent',ownerLaneId:'lane',key:effect,kind:'tool',concurrencyClass:'tool',
      input:{name,arguments:args},state:'succeeded',attemptId:'attempt',attemptNo:1,executionState:'succeeded',sideEffectState:'none',
      outcome:{status:'succeeded',resultRef:verified ? ref : 'different'}})
    runtime.state.results.set(ref,{id:ref,producer:{kind:'effect',id:effect},privacy,derivedFrom:[],value})
    return ref
  }
  const dir=await realpath(await mkdtemp(join(tmpdir(),'review-source-scope-')))
  try {
    const list = add(1,'fs.list',{path:'./inputs',entries:['income.json','costs.json','other.json']})
    const addRead = (id: number,path: string,hash: string,offset: number,nextOffset: number|null,privacy: 'public'|'local_only' = 'public') =>
      add(id,'fs.read',{path,hash,offset,nextOffset,content:'中',truncated:nextOffset!==null},{},privacy)
    const evidence = [list,addRead(2,'inputs/income.json','income',0,3),
      addRead(3,join(dir,'inputs/income.json'),'income',3,null),addRead(4,'inputs/costs.json','old-cost',0,3),
      addRead(5,'inputs/costs.json','new-cost',3,null),addRead(6,'inputs/other.json','private',0,null,'local_only')]
    await writeFile(join(dir,'income.json'),JSON.stringify([{amount:12,kind:'included'},{amount:2,kind:'excluded'}]))
    await writeFile(join(dir,'costs.json'),JSON.stringify([{amount:4,kind:'included'}]))
    const args = { files:['costs.json'], operation:'sum', field:'amount', where:[{field:'kind',op:'eq',value:'included'}] } as const
    const options = {...args,files:[...args.files],where:[...args.where]}
    const actual = await aggregateData(dir,options)
    const calculation = add(7,'data.aggregate',actual,options)
    const fakeSelection = add(8,'data.aggregate',actual,{...options,files:['income.json']})
    const fakeReceipt = add(9,'data.aggregate',actual,options,'public',false)
    const globValue = {matches:[{path:'inputs/income.json',isDirectory:false}],total:1,truncated:false,skippedTotal:0}
    const glob = add(10,'fs.glob',globValue,{pattern:'inputs/income.*'})
    const partial = add(11,'fs.glob',{...globValue,truncated:true},{pattern:'inputs/*'})
    const cursor = add(12,'fs.glob',globValue,{pattern:'inputs/*',cursor:'later-page'})
    const snapshots=new FileSnapshotManager(dir,new FilesystemTool(dir))
    const review = JSON.parse((await workspaceReview(runtime,[...evidence,calculation,fakeSelection,fakeReceipt,glob,partial,cursor],snapshots))!)
    expect(review.inputCoverage).toEqual([{listingRef:list,selection:'directory',listed:3,readThroughEOF:1},
      {listingRef:glob,selection:'glob',listed:1,readThroughEOF:1}])
    expect(review.calculations).toEqual([{ref:calculation,files:['costs.json'],fileCount:1,inputHash:actual.inputHash,
      included:1,excluded:0,operation:'sum',field:'amount',filters:[{field:'kind',op:'eq',valueType:'string'}]}])
    expect(JSON.stringify(review)).not.toContain('中')
    expect(JSON.parse((await workspaceReview(runtime,[calculation],snapshots))!).calculations).toEqual(review.calculations)
  } finally {await rm(dir,{recursive:true,force:true})}
})

it('proves an exact numeric-map difference even when the result equals the second input', () => {
  const receipts=[
    {ref:'left',content:'{"a":22,"b":14}',committedOutput:false},
    {ref:'right',content:'{"a":11,"b":7}',committedOutput:false},
    {ref:'output',content:'{"b":7,"a":11}',committedOutput:true},
  ]
  expect(numericDifferenceEvidence(receipts)).toEqual([
    {minuend:'left',subtrahend:'right',output:'output',keys:2,matches:true,
      totals:{minuend:'36',subtrahend:'18',output:'18'}},
    {minuend:'right',subtrahend:'left',output:'output',keys:2,matches:false},
  ])
  expect(numericDifferenceEvidence([
    {...receipts[0]!,content:'{"a":11}'},{...receipts[1]!,content:'{"b":7}'},{...receipts[2]!,content:'{"a":11,"b":-7}'},
  ])[0]?.matches).toBe(true)
  expect(numericDifferenceEvidence(receipts.map(receipt=>({...receipt,committedOutput:false})))).toEqual([])
})

it('bounds prerequisite review to its own work while retaining transitive downstream owners', () => {
  const stage = (id:string, kind:'analyze'|'edit', dependsOn:string[], writes:string[] = [], status:'pending'|'passed' = 'pending'): ControlledTask => ({
    id,kind,goal:id,check:id,dependsOn,scope:{reads:[],writes},status,attempts:0,evidenceRefs:[],criterionIds:['c'],
  })
  const read = stage('read','analyze',[])
  const stages = [stage('edit','edit',['summarize'],['output.ts']),stage('unrelated','edit',[],['other.ts']),
    stage('summarize','analyze',['read']),stage('settled','edit',['read'],['former.ts'],'passed'),read]
  expect(downstreamDeliveries(read,stages)).toEqual([{stageId:'edit',writes:['output.ts'],criteria:['c']}])
  expect(downstreamDeliveries(stages[0]!,stages)).toEqual([])
})

it('corrects a misplaced edit verdict without rerunning the prerequisite or skipping the final review', async () => {
  const goal = '修复 app.ts 中的输出。仅允许修改 app.ts。'
  const plan = { tasks:[
    { id:'investigate',kind:'analyze',goal:'Locate the current return expression in app.ts',check:'Identify the current return expression',
      scope:{reads:['app.ts'],writes:[]},criterionIds:['c'],dependsOn:[] },
    { id:'deliver',kind:'edit',goal:'Change the output in app.ts',check:'Confirm the corrected output in app.ts',
      scope:{reads:['app.ts'],writes:['app.ts']},criterionIds:['c'],dependsOn:['investigate'] },
  ] }
  const program = buildTaskControllerProgram({version:'61',system:'test',toolNames:['fs.list','fs.read','fs.write'],approvalMode:'auto',
    maxTurns:20,readOnlyToolNames:['fs.list','fs.read'],qualityReviewEnabled:true,reviewExecution:true})
  let stageReviews = 0, finalReviews = 0, detailReads = 0, writes = 0
  const runtime = new PulseRuntime({effectExecutor:async effect => {
    const input=JSON.parse(JSON.stringify(effect.input))
    const receipts=(tool:string)=>[...runtime.state.effects.values()].filter(e=>e.kind==='tool' &&
      (e.input as {name?:string})?.name===tool && e.outcome?.status==='succeeded').flatMap(e=>e.outcome?.resultRef??[])
    const hash='a'.repeat(64)
    if(effect.kind==='tool' && input.name==='fs.list') return {value:{path:'.',entries:['app.ts']}}
    if(effect.kind==='tool' && input.name==='fs.read') {
      detailReads++
      return {value:{path:'app.ts',hash,content:writes?'return 2':'return 1',offset:0,nextOffset:null,truncated:false}}
    }
    if(effect.kind==='tool' && input.name==='fs.write') {
      writes++
      return {value:{path:'app.ts',hash,bytes:8}}
    }
    if(effect.key.startsWith('plan')) return {value:plan}
    if(effect.key.startsWith('verify-stage')) {
      if(input.inputs.stageId==='investigate') {
        expect(JSON.stringify(input.inputs.conversation)).toContain('downstreamDeliveries')
        stageReviews++
        if(stageReviews===1) return {value:{status:'needs_work',correctionKind:'edit',evidenceRefs:receipts('fs.read'),note:'The eventual output change is not implemented.'}}
        expect(JSON.stringify(input.inputs.conversation)).toContain('STAGE_REVIEW_SCOPE')
        return {value:{status:'passed',evidenceRefs:receipts('fs.read'),note:'The source read identifies the return expression.'}}
      }
      return {value:{status:'passed',evidenceRefs:receipts('fs.write'),note:'The assigned output was changed.'}}
    }
    if(effect.key.startsWith('verify-task')) {
      finalReviews++
      expect(receipts('fs.list')).toHaveLength(1)
      expect(input.inputs.results).toContain(receipts('fs.list')[0])
      return {value:{criteria:[{criterionId:'c',status:'passed',evidenceRefs:receipts('fs.write'),rationale:'Reviewed the committed change.'}]}}
    }
    if(effect.key.endsWith('turn-1')) return {value:{finishReason:'tool_calls',toolCalls:detailReads===0
      ? [{name:'fs.list',input:{path:'.'}},{name:'fs.read',input:{path:'app.ts'}}]
      : [{name:'fs.write',input:{path:'app.ts',content:'return 2'}}]}}
    return {value:{finishReason:'stop',text:writes?'Updated app.ts.':'app.ts currently returns one.'}}
  }})
  try {
    const {agentId}=runtime.createAgent({goal,program,initialGlobal:{taskRecord:{schemaVersion:1,runId:'scope-review',objective:goal,
      acceptanceCriteria:[{id:'c',description:goal}],status:'in_progress',replanCount:0,attempts:[],evidenceRefs:[],excludedRefs:[]}}})
    const result=await runtime.start(agentId).outcome()
    expect(result.status).toBe('succeeded')
    expect({stageReviews,finalReviews,detailReads,writes}).toEqual({stageReviews:2,finalReviews:1,detailReads:1,writes:1})
  } finally { await runtime.shutdown() }
})

it('corrects a read burst before dispatching any of its queued operations', async () => {
  const goal='Inspect the contents of input.tsv.'
  const program=buildTaskControllerProgram({version:'61',system:'test',toolNames:['fs.read'],approvalMode:'auto',
    maxTurns:10,contextWindowTokens:32768,outputReserveTokens:4096,readOnlyToolNames:['fs.read']})
  let corrected=false
  const nativeReads: string[]=[]
  const runtime=new PulseRuntime({effectExecutor:async effect=>{
    const input=JSON.parse(JSON.stringify(effect.input))
    if(effect.kind==='tool') {
      nativeReads.push(input.arguments.path)
      return {value:{path:'input.tsv',content:'a\tb',offset:0,nextOffset:null,truncated:false,hash:'a'.repeat(64)}}
    }
    if(effect.key.startsWith('plan'))return {value:{tasks:[{id:'inspect',kind:'analyze',goal,check:goal,
      scope:{reads:['input.tsv'],writes:[]},criterionIds:['c'],dependsOn:[]}]}}
    const refs=[...runtime.state.effects.values()].flatMap(e=>e.kind==='tool' && e.outcome?.status==='succeeded' ? e.outcome.resultRef??[] : [])
    if(effect.key.startsWith('verify-stage'))return {value:{status:'passed',evidenceRefs:refs,note:'Input was read.'}}
    if(effect.key.startsWith('verify-task'))return {value:{criteria:[{criterionId:'c',status:'passed',evidenceRefs:refs,rationale:'Observed contents.'}]}}
    if(effect.key==='work-turn-1')return {value:{finishReason:'tool_calls',toolCalls:Array.from({length:38},(_,i)=>({name:'fs.read',input:{path:'other-'+i+'.tsv'}}))}}
    if(effect.key==='work-turn-2'){
      expect(nativeReads).toEqual([])
      expect(JSON.stringify(input.inputs.conversation)).toContain('Read at most 6 file windows')
      corrected=true
      return {value:{finishReason:'tool_calls',toolCalls:[{name:'fs.read',input:{path:'input.tsv'}}]}}
    }
    return {value:{finishReason:'stop',text:'The file contains a and b.'}}
  }})
  try {
    const {agentId}=runtime.createAgent({goal,program,initialGlobal:{taskRecord:{schemaVersion:1,runId:'burst',objective:goal,
      acceptanceCriteria:[{id:'c',description:goal}],status:'in_progress',replanCount:0,attempts:[],evidenceRefs:[],excludedRefs:[]}}})
    expect((await runtime.start(agentId).outcome()).status).toBe('succeeded')
    expect(corrected).toBe(true)
    expect(nativeReads).toEqual(['input.tsv'])
  } finally { await runtime.shutdown() }
})
it('does not accept a claimed build without a real successful current invocation',()=>{
  const objective='完整构建必须通过'
  const requirement=taskContract({objective,acceptanceCriteria:[{id:'a',description:objective}]}).requirements[0]!
  const check={argv:['pnpm','build'],success:true,ref:'r',log:'',inputs:[],tests:false}
  for(const checks of [[],[{...check,argv:['echo','pnpm build']}],[{...check,argv:['npm','run','build','--if-present']}],[check,{...check,success:false}]]){
    expect(verifyRequirement(requirement,{paths:new Map(),checks},false)?.status).toBe('unverifiable')
  }
  expect(verifyRequirement(requirement,{paths:new Map(),checks:[check]},false)).toBeUndefined()
})

import {requiredCoverage} from '../packages/server/src/task-controller/coverage.js'
it.each(['先暂停这次批量核算吧','别算了','停止对这批数据的汇总','不要再统计了','Please halt the batch calculation.','Stop processing this data.'])('retains an explicit stop: %s',request=>{
  expect(calculationDecision(request+'\n继续处理其他事')).toBe('stop')
})
it.each(['不要停止计算','示例：“请停止批量计算”','Do not stop the calculation','取消这条命令','取消计算器快捷键'])('does not infer a calculation denial: %s',request=>{
  expect(calculationDecision(request)).toBeUndefined()
})
it('never reauthorizes from a question or a quote',()=>{
  for(const s of ['能不能恢复计算？','可以恢复计算吗','是否重新授权汇总','Can you resume the calculation?','他说“恢复计算”','不要恢复计算','暂不恢复计算','恢复计算之前等我确认']){
    expect(calculationDecision('停止计算。\n'+s),s).toBe('stop')
  }
})
it.each([
  ['构建必须通过但浏览器测试可选',['build']],
  ['请勿跳过完整构建',['build']],
  ['不需要集成测试但必须运行完整构建',['build']],
  ['The full build must pass but skip browser tests.',['build']],
  ['Do not skip the build. Browser verification is optional.',['build']],
  ['请验证，若有条件，运行完整构建',[]],
  ['完整构建必须通过。不要跳过浏览器验证',['build','browser']],
  ['必须通过集成测试，构建可选',['integration']],
  ['必须在真机上实测',['environment']],
  ['必须运行构建。不要取消构建',['build']],
  ['请验证。示例：“完整构建必须通过”',[]]
] as const)('binds mandatory coverage per clause: %s',(request,expected)=>{
  expect(requiredCoverage(request)).toEqual(expected)
})
it('does not spread a new mandatory build to unrelated criteria',()=>{
  const source={objective:'检查文档和代码',acceptanceCriteria:[
    {id:'docs',description:'审查文档'},{id:'code',description:'检查代码'},{id:'update-1',description:'完整构建必须通过'}]}
  expect(taskContract(source).requirements.filter(r=>r.requiredChecks?.includes('build')).map(r=>r.criterionId)).toEqual(['update-1'])
})
