import {expect,it,vi} from 'vitest'
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {createLocalHost} from '../packages/server/src/index.js'
import {acceptanceCriteriaFromObjective} from '../packages/server/src/task.js'
import {orderEvidenceGap,workOrderSchema} from '../packages/server/src/task-controller/work-order.js'
import {currentRequestText,suppliedRequestResults} from './helpers/provider-request.js'

const sha=(s:string)=>createHash('sha256').update(s).digest('hex')
const path='fixture.ts', before='export const n = 0', after='export const n = 1'
const order=(objective:string,operation:'patch'|'inspect')=>workOrderSchema.parse({
  version:1,objectiveHash:sha(objective),operation,targets:[{path,hash:sha(before)}],evidenceHash:sha('facts'),
})
it('requires identity, ordered read, net change and final readback',()=>{
  const binding=order('fix','patch')
  const read=(text:string)=>({tool:'fs.read',value:{path,hash:sha(text)}})
  const patch=(a:string,b:string)=>({tool:'fs.apply_patch',value:{path,beforeHash:sha(a),hash:sha(b),changed:true}})
  const ok=[read(before),patch(before,after),read(after)]
  expect(orderEvidenceGap(binding,ok)).toBeUndefined()
  const final='last version'
  expect(orderEvidenceGap(binding,[read(before),patch(before,after),patch(after,final),read(final)])).toBeUndefined()
  expect(orderEvidenceGap(binding,[read(before),patch(before,after),patch(before,final),read(final)])).toBeTruthy()
  expect(orderEvidenceGap(binding,[read(before),patch(before,after),patch(after,final),read(after)])).toBeTruthy()
  for(const bad of [[],[read(before)],ok.slice(1),ok.slice(0,2),[...ok,patch(after,before),read(before)]])
    expect(orderEvidenceGap(binding,bad)).toBeTruthy()
  expect(workOrderSchema.safeParse({...binding,targets:[{path:'../escape',hash:sha(before)}]}).success).toBe(false)
})
for(const mode of ['inspect','patch','reject','repair-reply'] as const)it('bound work '+mode+' uses the real Host and independent review',async()=>{
  const cwd=await mkdtemp(join(tmpdir(),'order-')), dataDir=join(cwd,'.host')
  const inspect=mode==='inspect'||mode==='reject'
  const objective=inspect?'Read fixture.ts and report the current number.':'Change fixture.ts from 0 to 1 and verify the saved result.'
  const ids=acceptanceCriteriaFromObjective(objective,undefined,2).map(c=>c.id)
  const host=createLocalHost({cwd,dataDir,workOrder:order(objective,inspect?'inspect':'patch'),
    provider:{provider:'openai-compatible',defaultModel:'fixture'},approvalMode:inspect?'read-only':'ask',
    taskController:true,jarvis:{enabled:false},maxModelCalls:14,persistenceBackend:'json'})
  let plans=0, final=0, stage=0, worker=0, writes=0
  const reply=(value:object|string)=>Response.json({choices:[{message:typeof value==='string'?{content:value}:value,finish_reason:typeof value==='string'?'stop':'tool_calls'}]})
  const tool=(name:string,args:object)=>reply({tool_calls:[{id:'t'+worker,type:'function',function:{name,arguments:JSON.stringify(args)}}]})
  vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{
    const m=JSON.parse(String(init.body)).messages
    const t=currentRequestText(m),refs=suppliedRequestResults(m).map(r=>r.id)
    if(t.includes('Create an executable plan'))plans++
    if(t.includes('Verify ONLY the active')){
      stage++
      return reply(JSON.stringify({status:'passed',note:'Checked',evidenceRefs:refs}))
    }
    if(t.includes('Independently verify every ORIGINAL')){
      final++
      const failed=mode==='reject'||mode==='repair-reply'&&final===1
      return reply(JSON.stringify({criteria:ids.map(criterionId=>({criterionId,status:failed?'not_met':'passed',
        evidenceRefs:refs,rationale:mode==='reject'?'[permission_blocked] denied':failed?'[missing_delivery] explain change':'Verified'}))}))
    }
    worker++
    if(worker===1 || (!inspect&&worker===3))return tool('fs_read',{path})
    if(!inspect&&worker===2){writes++;return tool('fs_apply_patch',{path,find:before,replace:after,expectedHash:sha(before)})}
    return reply(inspect?'Verified value is 0.':'Changed the value to 1. Verified by reading the file.')
  }))
  try{
    await writeFile(join(cwd,path),before)
    const c=await host.createConversation(),run=await host.sendMessage(c.id,{text:objective,qualityReviewEnabled:true})
    for await(const event of run.events)if(event.type==='waiting'){
      const groups=await run.pendingInteractions()
      for(const group of groups)for(const item of group.items){
        if(group.kind==='ask')throw Error('Unexpected clarification')
        await run.reply(item.effectId,{approved:true})
      }
    }
    const out=await run.outcome(), verdict=await run.taskOutcome()
    expect(plans).toBe(0)
    expect(stage,JSON.stringify(verdict)).toBeGreaterThan(0)
    expect(final).toBe(mode==='repair-reply'?2:1)
    expect(writes).toBe(inspect?0:1)
    expect(await readFile(join(cwd,path),'utf8')).toBe(inspect?before:after)
    if(mode==='reject'){expect(verdict?.status).not.toBe('accepted');return}
    expect(verdict?.status,JSON.stringify(verdict)).toBe('accepted')
    if(inspect){
      const saved=JSON.parse(await readFile(join(dataDir,'conversations',c.id,'runs',run.id,'completion-reply.json'),'utf8'))
      expect(saved.report.text).toBe(out.text)
      expect(saved.report.runId).toBe(run.id)
      expect(out.text).toBe('Verified value is 0.')
    }
  }finally{vi.unstubAllGlobals();await host.close();await rm(cwd,{recursive:true,force:true})}
},45000)

import { repairSet } from '../packages/server/src/task-controller/revision.js'
import { answerRepair } from '../packages/server/src/task-controller/review-decision.js'
import type { ControlledTask } from '../packages/server/src/task-controller/state.js'
const stage=(id:string,dependsOn:string[]=[]):ControlledTask=>({
  id, dependsOn, kind:'edit', goal:id, check:id, criterionIds:[id], status:'passed', attempts:1,
  investigationRounds:0, directedInvestigations:0, progressReviewed:false, evidenceRefs:[],
  scope:{reads:[],writes:[id+'.ts']},
})
const gap=(criterionId:string,code:string)=>({criterionId,status:'not_met',rationale:'['+code+'] gap'})
it('only reopens a defective branch for edits and its consumers for verification',()=>{
  const tasks=[stage('a'),stage('b'),stage('c'),stage('d'),stage('join',['b','c']),stage('last',['join'])]
  const fix=repairSet(tasks,[gap('b','incorrect_artifact'),gap('d','missing_delivery')])!
  expect(fix.edits).toEqual(new Set(['b']))
  expect(fix.reports).toEqual(new Set(['d']))
  expect(fix.affected).toEqual(new Set(['b','d','join','last']))
  expect(repairSet(tasks,[gap('b','missing_evidence')])?.edits.size).toBe(0)
  for(const issue of ['uncertain_effect','permission_blocked','user_decision_required','other'])
    expect(repairSet(tasks,[gap('b',issue)])).toBeUndefined()
  tasks[1]!.scope!.writes=[]
  expect(repairSet(tasks,[gap('b','incorrect_artifact')])).toBeUndefined()
})
it('requires explicit replacement before routing an overlapping report correction',()=>{
  const a={...stage('a'),deliverableId:'result'}
  const b={...stage('b',['a']),deliverableId:'result',criterionIds:['a']}
  const errors=[gap('a','missing_delivery')]
  expect(answerRepair([a,b],errors)).toBeUndefined()
  expect(answerRepair([a,{...b,supersedes:['a']}],errors)?.id).toBe('b')
  expect(answerRepair([a,{...b,deliverableId:'other',supersedes:['a']}],errors)).toBeUndefined()
})
