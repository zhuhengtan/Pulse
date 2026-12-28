import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { mergeAnswerStage, type PlannedTask, type ControlledTask } from '../packages/server/src/task-controller/state.js'
import { supportingWriteRefs, projectCompletionDelivery, completionReplyPrompt, composeCompletionReply, type CompletionReplyInput } from '../packages/server/src/completion-reply.js'
import { reviewReceiptGroups } from '../packages/server/src/task-controller/review-prefix.js'
import { executionTimings, taskUsage } from '../packages/server/src/task-usage.js'
import { cacheWorkPrefix } from '../packages/adapters/src/providers/openai-cache.js'
import { compareWorkRound, workReference, comparisonLimit, WorkSpend } from './helpers/work-spend.js'
import { gradeAnswer } from './helpers/work-scenarios.js'
import { scenarios } from '../scripts/eval/work-scenarios.js'
import { fileRunReceipts } from '../packages/server/src/task-controller/workspace-review.js'
import { PulseRuntime } from '@hunterzhu/pulse-runtime'
import type { TaskRecord, TaskOutcome } from '../packages/server/src/task.js'

const change:PlannedTask={id:'fix',kind:'edit',goal:'修正条件',check:'复跑原测试',criterionIds:['a'],dependsOn:[]}
const answer:PlannedTask={id:'say',kind:'verify',goal:'根据两次测试输出，报告修复前后通过数',check:'从已保存的输出说明结果，不额外运行命令',criterionIds:['b'],dependsOn:['fix'],scope:{reads:[],writes:[]}}
it('publishes the reviewed difference from current receipts and omits provisional stage prose',async()=>{
  const root=await mkdtemp(join(tmpdir(),'pulse-arithmetic-reply-'))
  try {
    const runtime=new PulseRuntime()
    const quote='按组计算进账减去开支'
    const objective=quote+'，简述结论、依据和局限。'
    const paths=['received.json','paid.json','remaining.json']
    const contents=['{"a":36,"b":310}','{"a":18,"b":155}','{"a":18,"b":155}']
    const tasks:ControlledTask[]=paths.map((path,i)=>({
      id:'quantity-'+i,kind:'edit',goal:'交付 '+path,check:'核对一份计算文件',
      criterionIds:['criterion-1'],dependsOn:i===2?['quantity-0','quantity-1']:[],
      scope:{reads:[],writes:[path]},status:'passed',attempts:1,
      ownerLaneId:'lane-'+i,evidenceRefs:['read-'+i,'write-'+i],contextRefs:['write-'+i,'read-'+i],
    }))
    tasks[2]!.arithmeticDelivery={kind:'financial',quote,minuend:'read-0',subtrahend:'read-1',output:'read-2'}
    for(const [i,path] of paths.entries()){
      const content=contents[i]!
      await writeFile(join(root,path),content)
      const hash=createHash('sha256').update(content).digest('hex')
      for(const [method,ref] of [['fs.write','write-'+i],['fs.read','read-'+i]]){
        const id='effect-'+ref
        runtime.state.effects.set(id,JSON.parse(JSON.stringify({kind:'tool',ownerLaneId:'lane-'+i,
          input:{name:method},outcome:{status:'succeeded',resultRef:ref}})))
        runtime.state.results.set(ref,JSON.parse(JSON.stringify({privacy:'public',producer:{kind:'effect',id},
          value:method==='fs.write'?{path,hash,changed:true}:{path,hash,content,offset:0,nextOffset:null,truncated:false}})))
      }
    }
    const record:TaskRecord={schemaVersion:1,runId:'arithmetic',objective,status:'accepted',attempts:[],evidenceRefs:[],
      replanCount:0,excludedRefs:[],acceptanceCriteria:[{id:'criterion-1',description:quote}]}
    const refs=tasks.flatMap(task=>task.evidenceRefs)
    const outcome:TaskOutcome={schemaVersion:1,verifier:'llm',status:'accepted',reviewStatus:'passed',replanCount:0,completedAt:'',
      evidenceRefs:refs,criteria:[{criterionId:'criterion-1',status:'passed',rationale:'verified',evidenceRefs:refs}]}
    const input:CompletionReplyInput={presentationVersion:2,status:'accepted',request:objective,pending:[],checks:[],
      files:paths.map(p=>join(root,p)),internalIds:[],completed:tasks.map(task=>({goal:task.goal,text:'前期估算结果为 999。'}))}
    const writes=await supportingWriteRefs(runtime,tasks,outcome,root)
    const projected=projectCompletionDelivery(runtime,input,tasks,record,outcome,writes,root)
    const generate=vi.fn()
    const result=await composeCompletionReply(projected,generate)
    expect(result.text).toContain('收入合计 346，成本合计 173，净额 173')
    expect(result.text).not.toContain('999')
    expect(generate).not.toHaveBeenCalled()
    await writeFile(join(root,paths[2]!),'{"a":30,"b":155}')
    const stale=await supportingWriteRefs(runtime,tasks,outcome,root)
    expect(projectCompletionDelivery(runtime,input,tasks,record,outcome,stale,root).settledReceiptReply).toBeUndefined()
  } finally {await rm(root,{recursive:true,force:true})}
})

it('folds only a pure handoff into a fresh single owner and preserves every requirement',()=>{
  const source=structuredClone([change,answer])
  const result=mergeAnswerStage(source,'修复后报告通过数')
  expect(result).toEqual([{...change,criterionIds:['a','b'],goal:change.goal+'; '+answer.goal,check:change.check+'; '+answer.check}])
  expect(source).toEqual([change,answer])
  expect(mergeAnswerStage(source,'独立报告')).toEqual(source)
  expect(mergeAnswerStage([...source,{...change,id:'other'}],'')).toHaveLength(3)
})
it.each([{goal:'根据规则重跑测试并报告'},{check:'等待审批'},{deliverableId:'report'},
  {scope:{reads:['x'],writes:[]}},{scope:{reads:[],writes:['y']}},{supersedes:['fix']},{status:'passed'}])('keeps independent obligations %o',patch=>{
  const plan=[change,{...answer,...patch}]
  expect(mergeAnswerStage(plan,'')).toEqual(plan)
})

function fixture(first='本阶段仅核对，结果留待下一阶段。') {
  const tasks:ControlledTask[]=[change,answer].map((t,i)=>({...t,status:'passed',attempts:1,candidateRef:'result-'+(i+1),evidenceRefs:['result-3']}))
  const input:CompletionReplyInput={presentationVersion:2,status:'accepted',request:'修复并在答复中说明结果',pending:[],checks:[],files:['/root/module.ts'],internalIds:[],
    completed:tasks.map((t,i)=>({id:t.id,goal:t.goal,resultRef:t.candidateRef!,text:i?'修复前 1 项失败，修复后 3 项通过。':first}))}
  const runtime=new PulseRuntime()
  for(const t of tasks) {
    runtime.state.results.set(t.candidateRef!,JSON.parse(JSON.stringify({privacy:'public',producer:{kind:'effect',id:t.id},value:{text:input.completed.find(c=>c.id===t.id)?.text}})))
    runtime.state.effects.set(t.id,JSON.parse(JSON.stringify({kind:'llm',outcome:{status:'succeeded',resultRef:t.candidateRef}})))
  }
  const record:TaskRecord={schemaVersion:1,objective:input.request,runId:'run-x',status:'accepted',attempts:[],replanCount:0,excludedRefs:[],evidenceRefs:[],
    acceptanceCriteria:[{id:'a',description:'修复'},{id:'b',description:'答复中说明结果'}]}
  const outcome:TaskOutcome={schemaVersion:1,verifier:'llm',status:'accepted',reviewStatus:'passed',replanCount:0,completedAt:'',evidenceRefs:['result-2','result-3'],
    criteria:['a','b'].map(criterionId=>({criterionId,status:'passed',rationale:'',evidenceRefs:['result-2','result-3']}))}
  return {input,record,outcome,tasks,runtime,project:()=>projectCompletionDelivery(runtime,input,tasks,record,outcome)}
}
it('uses the reviewed terminal text independent of array order and skips a paid rewrite',async()=>{
  const {tasks,project,input}=fixture()
  tasks.reverse()
  const projected=project(), generate=vi.fn()
  const result=await composeCompletionReply(projected,generate)
  expect(result.text).toContain('修复前 1 项失败，修复后 3 项通过。')
  expect(result.text).not.toMatch(/留待|两次测试输出/)
  expect(generate).not.toHaveBeenCalled()
  expect(input.completed).toHaveLength(2)
  expect(completionReplyPrompt(projected)).not.toContain('result-')
})
it('retains independent warnings, exact requested text and additional answer criteria',()=>{
  const {input,project,record,tasks}=fixture()
  for (const text of ['警告，仍有一项风险。','另有 19 个未检查的样本。','具体数量未知。','提交 SHA 为 abcdef789。']) {
    const result=fixture(text).project()
    expect(result.delivery?.find(d=>d.stageId==='fix')?.visibility).toBe('reply')
    expect(result.completed).toHaveLength(2)
  }
  tasks[0]!.criterionIds.push('b')
  expect(project().completed).toHaveLength(2)
  tasks[0]!.criterionIds.pop()
  input.request=record.objective='请逐字答复'
  expect(project().completed).toHaveLength(2)
})
it('rejects stale, disconnected, private or uncited projections',()=>{
  const {input,project,outcome,tasks,runtime}=fixture()
  tasks[1]!.candidateAttempt=0
  expect(project()).toBe(input)
  tasks[1]!.candidateAttempt=1
  tasks[1]!.dependsOn=[]
  expect(project()).toBe(input)
  tasks[1]!.dependsOn=['fix']
  outcome.criteria[1]!.evidenceRefs=[]
  expect(project()).toBe(input)
  outcome.criteria[1]!.evidenceRefs=['result-2']
  runtime.state.results.delete('result-2')
  expect(project()).toBe(input)
})

it('keeps dependency evidence ordered and excludes unrelated branches',()=>{
  const {tasks:[a,b]}=fixture()
  expect(reviewReceiptGroups([{...b!,evidenceRefs:['result-4']},{...a!,id:'other',evidenceRefs:['result-5']},a!],()=> 'fs.read',[], 'say')).toEqual([])
  expect(reviewReceiptGroups([{...b!,status:'verifying',evidenceRefs:['result-4']},{...a!,id:'other',evidenceRefs:['result-5']},a!],()=> 'fs.read',[], 'say'))
    .toEqual([['result-3'],['result-4','result-2']])
})
it('preserves worker history, native tool items, role order and tool boundaries with the opt-in',()=>{
  const tail=[{type:'function_call',call_id:'x'},{type:'function_call_output',call_id:'x',output:'ok'}]
  const request=(workspace:string)=>{
    const input=[{role:'system',content:'rules'+workspace},...['fixed','objective','stage','lane'].map(content=>({role:'user',content})),...tail]
    const body={input,store:false,model:'gpt-6.2-sol',tools:[{name:'read'}]}
    const diagnostics=cacheWorkPrefix(body,'openai',undefined,'work',{promptVersion:2,systemEnd:5,sharedRules:true,rules:0,contract:1,stage:2})
    expect(diagnostics).toMatchObject({cacheBreakpoints:[1,3,4],cacheMode:'implicit'})
    expect(input.slice(-2)).toEqual(tail)
    expect(input[2]).toMatchObject({role:'system',content:workspace})
    return input.slice(0,2)
  }
  expect(request('A')).toEqual(request('B'))
})
it('does not double count parallel time or expose admin diagnostics in a summary',()=>{
  const timings=executionTimings([{kind:'tool',attempts:[{startedAt:3,settledAt:8},{startedAt:12,settledAt:14}]},
    {kind:'llm',attempts:[{startedAt:1,settledAt:6},{startedAt:17}]}])
  expect(timings).toEqual({toolExecutionMs:7,activeWallMs:9})
  const ledger={used:2,timings:{...timings,private:'hidden'},usageRows:[{lane:'lane-1',model:'x',phase:'work',retry:false,queueWaitMs:0,firstTokenLatencyMs:7},
    {lane:'lane-2',model:'x',phase:'work',retry:false,queueWaitMs:3,providerLatencyMs:-20}]}
  expect(taskUsage(ledger)).toMatchObject({timings:{...timings,queueWaitMs:3,firstTokenMeanMs:7,firstTokenSamples:1,providerLatencyMs:null}})
  expect(JSON.stringify(taskUsage(ledger))).not.toContain('hidden')
  expect(taskUsage(ledger,false)).not.toHaveProperty('timings')
})
it('grades stale and contradictory text, repeated decisions and persistence independently of numbers in tables',()=>{
  const scenario=scenarios.find(s=>s.id==='blocked')!
  const answer='全量总数未知，缺少 north.json，已知小计 50。\n\n[gaps.json](</tmp/gaps.json>)'
  const proof={goals:['先检查资料'],copies:[answer]}
  expect(gradeAnswer(scenario,answer,proof)).toEqual([])
  const text='先检查资料\n本阶段仅核查，未创建 gaps.json。\n全量总数未知。\n'+answer+'\n已实际部署。'
  expect(gradeAnswer(scenario,text,proof)).toEqual(expect.arrayContaining(['stale-stage-status','contradictory-artifact-state','planner-instruction-leak','duplicate-conclusion','unsupported-final-claim','persisted-reply-mismatch']))
  expect(gradeAnswer(scenario,answer+'\n|小计|50|')).toEqual([])
})
it('keeps actual spend, reservation ceiling and weighted targets separate',()=>{
  expect(compareWorkRound(workReference)).toMatchObject({misses:57551,withinCost:false,deltaCodexUnits:262429,ultimate:false,interim:false,deltaUnits:0})
  expect(compareWorkRound({input:100,reads:98,writes:1,calls:2,output:1,units:243})).toMatchObject({ultimate:true,withinCost:true})
  expect(()=>new WorkSpend(comparisonLimit,comparisonLimit).reserve('{}')).toThrow('WORK_EVAL_COMPARISON_LIMIT')
})

it('keeps the reviewed response and current file when a sparse verdict cites only readback and answer', async () => {
  const {input,record,outcome,tasks,runtime,project}=fixture()
  const root=await mkdtemp(join(tmpdir(),'pulse-reviewed-output-'))
  const path='totals.json', bytes='{"total":47}', hash=createHash('sha256').update(bytes).digest('hex')
  const report='共 47，见 totals.json。'
  const receipt=(ref:string,name:string,lane='lane-1',privacy='public',version=hash)=>{
    runtime.state.results.set(ref,JSON.parse(JSON.stringify({privacy,producer:{kind:'effect',id:ref},value:{path,hash:version}})))
    runtime.state.effects.set(ref,JSON.parse(JSON.stringify({id:ref,kind:'tool',ownerLaneId:lane,input:{name},outcome:{status:'succeeded',resultRef:ref}})))
  }
  try {
    await writeFile(join(root,path),bytes)
    tasks.shift()
    const stage=tasks[0]!
    Object.assign(stage,{kind:'edit',ownerLaneId:'lane-1',criterionIds:['a','b'],dependsOn:[],contextRefs:['write','read'],evidenceRefs:['read']})
    input.completed.shift()
    input.completed[0]!.text=report
    input.request=record.objective='创建 totals.json，回读验证，告诉我总数。'
    record.acceptanceCriteria[1]!.description='回读验证，告诉我总数。'
    outcome.candidateResultRef='result-2'
    outcome.evidenceRefs=['read','result-2']
    outcome.criteria[0]!.evidenceRefs=['read']
    outcome.criteria[1]!.evidenceRefs=['read','result-2']
    runtime.state.results.get('result-2')!.value={text:report}
    runtime.state.effects.get(stage.id)!.ownerLaneId='lane-1'
    receipt('write','fs.write')
    receipt('read','fs.read')
    const visible=new Set(['write','read'])
    expect(fileRunReceipts(runtime,visible)).toEqual({evidenceRefs:['write','read']})
    expect(fileRunReceipts(runtime,new Set(['read']))).toBeUndefined()
    receipt('read','fs.read','lane-1','private')
    expect(fileRunReceipts(runtime,visible)).toBeUndefined()
    receipt('read','shell.exec')
    expect(fileRunReceipts(runtime,visible)).toBeUndefined()
    receipt('read','fs.read')
    const refs=(excluded:string[]=[])=>supportingWriteRefs(runtime,tasks,outcome,root,excluded)
    expect(await refs()).toEqual(['write'])
    input.files=[join(root,path)]
    const generate=vi.fn().mockRejectedValue(Error('unavailable'))
    const reply=await composeCompletionReply(project(),generate)
    expect(generate).not.toHaveBeenCalled()
    expect(reply.text).toContain(report)
    expect(reply.text).toContain('](<'+join(root,path)+'>)')
    // The planning pass can name a file and miss the accompanying answer.
    // Keep the independent review's actual cited answer through presentation.
    record.intent={version:1,revision:1,sources:[],decisions:[],rules:[
      {kind:'deliver',delivery:'file',quote:record.objective,paths:[path],criteria:[],revision:1},
    ]}
    input.requestedDelivery={text:false,schedule:false}
    const cited=await composeCompletionReply(project(),generate)
    expect(cited.text).toContain(report)
    expect(generate).not.toHaveBeenCalled()
    input.request=record.objective='创建 totals.json，只返回链接'
    expect(project()).toBe(input)
    input.request=record.objective='创建 totals.json，回读验证，告诉我总数。'
    outcome.criteria[1]!.evidenceRefs=['read']
    expect(project()).toBe(input)
    delete record.intent
    delete input.requestedDelivery
    // Both stages and the final review cite the same concrete tool results.
    // Only the terminal response is selected, never the earlier findings.
    const original=structuredClone(stage)
    tasks.unshift({...original,id:'before',candidateRef:'result-1',criterionIds:['a'],evidenceRefs:['write','read']})
    stage.dependsOn=['before']
    stage.criterionIds=['b']
    stage.candidateAttempt=1
    stage.evidenceRefs=['write','read']
    outcome.evidenceRefs=['write','read']
    input.completed.unshift({id:'before',resultRef:'result-1',goal:'核算',text:'阶段过程'})
    const projectReceipts=async()=>projectCompletionDelivery(runtime,input,tasks,record,outcome,await refs())
    expect(project()).toBe(input)
    const terminal=await composeCompletionReply(await projectReceipts(),generate)
    expect(terminal.reason).toBe('settled-receipt-reply')
    expect(terminal.text).toContain(report)
    expect(terminal.text).not.toContain('阶段过程')
    expect(generate).not.toHaveBeenCalled()
    input.request=[record.objective,record.objective].join('\n')
    expect(await projectReceipts()).toBe(input)
    record.intent={version:1,revision:2,sources:[],rules:[],decisions:[{id:'decision',revision:1,ref:'reply',runId:record.runId}]}
    runtime.state.results.set('reply',JSON.parse(JSON.stringify({privacy:'public',producer:{kind:'effect',id:'clarification'},value:{text:record.objective}})))
    runtime.state.effects.set('clarification',JSON.parse(JSON.stringify({kind:'human',input:{decisionId:'decision',decisionScope:'intent-clarification'},outcome:{status:'succeeded',resultRef:'reply'}})))
    expect((await projectReceipts()).settledReceiptReply).toBe(true)
    runtime.state.results.get('reply')!.value={text:'另有要求'}
    expect(await projectReceipts()).toBe(input)
    input.request=record.objective
    stage.candidateAttempt=0
    expect(await projectReceipts()).toBe(input)
    stage.candidateAttempt=1
    record.excludedRefs=['read']
    expect(await projectReceipts()).toBe(input)
    record.excludedRefs=[]
    tasks[0]!.ownerLaneId='other'
    expect(await projectReceipts()).toBe(input)
    tasks.shift()
    input.completed.shift()
    stage.dependsOn=[]
    input.request=record.objective='创建 totals.json，只返回链接'
    expect(await projectReceipts()).toBe(input)
    expect(project()).toBe(input)
    outcome.evidenceRefs=['read','result-2']
    stage.evidenceRefs=['read']
    expect(await refs(['write'])).toEqual([])
    expect(await refs(['read'])).toEqual([])
    stage.contextRefs=['read','write']
    expect(await refs()).toEqual([])
    stage.contextRefs=['write','read']
    receipt('read','fs.read','lane-2')
    expect(await refs()).toEqual([])
    receipt('read','fs.read','lane-1','private')
    expect(await refs()).toEqual([])
    receipt('read','fs.read','lane-1','public','e'.repeat(64))
    expect(await refs()).toEqual([])
    receipt('read','fs.read')
    await writeFile(join(root,path),'{}')
    expect(await refs()).toEqual([])
  } finally { await rm(root,{recursive:true,force:true}) }
})
