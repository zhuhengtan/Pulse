import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import type { LLMRequestProjection } from '@hunterzhu/pulse-runtime'
import { createProviderAdapter, FilesystemTool, providerHttpErrorFromResponse } from '@hunterzhu/pulse-adapters'
import { createLocalHost } from '@hunterzhu/pulse-server'
import { FileSnapshotManager } from '../packages/server/src/file-snapshots.js'
import { strictOutputSchema } from '../packages/adapters/src/providers/openai-schema.js'

const request: LLMRequestProjection = {
  contextSpec: { globalSnapshotVersion: 0, laneSnapshotVersion: 0, resultRefs: [], eventIds: [], toolSetId: 'probe', instruction: 'Read a file', privacy: 'public', privacyRefs: [] },
  blocks: [{kind:'system',content:'Fixture'}, {kind:'tools',content:[{name:'fs.read',description:'Read',inputSchema:{type:'object',properties:{}}}]}, {kind:'instruction',content:'Read a file'}],
  prefixHash:'',projectionHash:'',builderVersion:'1',policyVersion:'1',toolSetVersion:'1',privacy:'public',privacyRefs:[],
}

it('closes nested array and union objects without mutating the original schema', () => {
  const nested = {type:'object',properties:{flag:{type:'boolean'}},required:['flag']}
  const schema = {type:'object',properties:{items:{type:'array',items:{anyOf:[nested,{type:'null'}]}}},required:['items']}
  expect(strictOutputSchema(schema)).toMatchObject({additionalProperties:false,properties:{items:{items:{anyOf:[{additionalProperties:false},{type:'null'}]}}}})
  expect(strictOutputSchema({...nested,anyOf:[nested]})).toBeUndefined()
  expect(nested).not.toHaveProperty('additionalProperties')
  expect(strictOutputSchema({...nested,required:[]})).toBeUndefined()
  expect(strictOutputSchema({...nested,additionalProperties:true})).toBeUndefined()
})

it.each(['responses','chat-completions'] as const)('uses local validation for optional fields on %s', async apiMode=>{
  const adapter=createProviderAdapter({provider:'openai',apiMode,defaultModel:'fixture'})
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify(apiMode==='responses'
    ? {status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'{}'}]}]}
    : {choices:[{message:{content:'{}'},finish_reason:'stop'}]})))
  try {
    await adapter.executeAttempt({request,signal:new AbortController().signal,outputSchema:{type:'object',properties:{optional:{type:'string'}}}})
    const body=JSON.parse(String(fetch.mock.calls[0]![1]!.body))
    expect((body.text?.format??body.response_format).type).toBe('json_object')
    expect(JSON.stringify(body)).toContain('optional')
  } finally {fetch.mockRestore();adapter.dispose?.()}
})

it('prevents incompatible tool requests before HTTP while preserving explicit reasoning',async()=>{
  const adapter=createProviderAdapter({provider:'openai',defaultModel:'gpt-6.2-sol'})
  const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('unexpected request'))
  try {
    await expect(adapter.executeAttempt({request,signal:new AbortController().signal,reasoningEffort:'medium',strictReasoning:true})).rejects.toMatchObject({code:'PROVIDER_PROTOCOL_INCOMPATIBLE',retryable:false})
    expect(fetch).not.toHaveBeenCalled()
  } finally {fetch.mockRestore()}
})

it('distinguishes exhausted quota from throttling',async()=>{
  const error=(code:string)=>providerHttpErrorFromResponse(new Response(JSON.stringify({error:{code}}),{status:429}))
  expect(await error('insufficient_quota')).toMatchObject({code:'PROVIDER_QUOTA_EXHAUSTED',retryable:false})
  expect(await error('rate_limit_exceeded')).toMatchObject({code:'PROVIDER_HTTP_429',retryable:true})
})

it('does not hide extra files, tampered metadata or a preexisting store',async()=>{
  const root=await mkdtemp(join(tmpdir(),'review-store-'))
  try {
    const manager=new FileSnapshotManager(root,new FilesystemTool(root))
    await manager.beginJournal({effectId:'e',runId:'r',laneId:'l',agentId:'a',conversationId:'c',path:'a.txt',before:null,next:Buffer.from('hi')})
    expect(await manager.onlyOwnMetadata()).toBe(true)
    expect(await new FileSnapshotManager(root,new FilesystemTool(root)).onlyOwnMetadata()).toBe(false)
    const owner={effectId:'e',runId:'r',laneId:'l',agentId:'a',conversationId:'c'}
    await manager.markLanded(owner)
    await new FileSnapshotManager(root,new FilesystemTool(root)).settleConfirmed([owner])
    expect(await manager.onlyOwnMetadata()).toBe(true)
    const history=join(root,'.pulse','file-snapshots','history')
    const archive=join(history,(await readdir(history))[0]!)
    const original=await readFile(archive)
    const changed=Buffer.from(original)
    changed[0]=32
    await writeFile(archive,changed)
    expect(await manager.onlyOwnMetadata()).toBe(false)
    await writeFile(archive,original)
    expect(await manager.onlyOwnMetadata()).toBe(true)
    await writeFile(join(history,'foreign.json'),'{}')
    expect(await manager.onlyOwnMetadata()).toBe(false)
  } finally {await rm(root,{recursive:true,force:true})}
})

it('a non-retryable planning rejection ends Work without another plan or summary',async()=>{
  const root=await mkdtemp(join(tmpdir(),'work-rejection-'))
  const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({error:{message:'invalid schema',code:'invalid_json_schema'}}),{status:400}))
  const host=createLocalHost({cwd:root,dataDir:join(root,'state'),taskAdmissionDirectory:join(root,'admission'),provider:{provider:'openai',apiMode:'responses',defaultModel:'fixture',apiKey:'fixture'},taskController:true,maxModelCalls:12,approvalMode:'auto',allowNetwork:false,jarvis:{enabled:false}})
  try {
    const c=await host.createConversation()
    const run=await host.sendMessage(c.id,{text:'Inspect the workspace and summarize the files in a new report.json. Do not run commands.',qualityReviewEnabled:true})
    for await(const event of run.events) if(event.type==='waiting') await run.cancel()
    const outcome=await run.taskOutcome()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(outcome?.status).not.toBe('accepted')
    expect(outcome?.replanCount).toBe(0)
    expect((await run.usage()).modelCalls).toBe(1)
  } finally {fetch.mockRestore();await host.close();await rm(root,{recursive:true,force:true})}
})

it('stops a refused Work call after planning and keeps a redacted diagnostic',async()=>{
  const root=await mkdtemp(join(tmpdir(),'work-stage-rejection-'))
  const fetch=vi.spyOn(globalThis,'fetch')
    .mockImplementationOnce(async()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',
      content:[{type:'output_text',text:JSON.stringify({tasks:[{id:'report',goal:'Read a.txt and report the value',check:'Read the source',dependsOn:[],criterionIds:['criterion-1']}]})}]}]})))
    .mockImplementation(async()=>new Response(JSON.stringify({error:{code:'insufficient_quota'}}),{status:429}))
  const host=createLocalHost({cwd:root,dataDir:join(root,'state'),taskAdmissionDirectory:join(root,'admission'),provider:{provider:'openai',apiMode:'responses',defaultModel:'fixture',apiKey:'fixture'},taskController:true,maxModelCalls:12,approvalMode:'auto',allowNetwork:false,jarvis:{enabled:false}})
  try {
    const c=await host.createConversation()
    const run=await host.sendMessage(c.id,{text:'Read a.txt and report the value',qualityReviewEnabled:true})
    for await(const event of run.events) if(event.type==='waiting') await run.cancel()
    const outcome=await run.taskOutcome()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(outcome?.replanCount).toBe(0)
    expect(outcome?.status).not.toBe('accepted')
    const {inspectConversationRun}=await import('../packages/server/src/conversation-diagnostics.js')
    const diag=await inspectConversationRun(join(root,'state','conversations',c.id,'runs',run.id))
    expect(diag.modelDiagnostics.requests).toHaveLength(2)
    expect(diag.modelDiagnostics.requests[0]).toMatchObject({apiMode:'responses',outputMode:'json_object'})
    expect(diag.modelDiagnostics.failedEffects).toBe(1)
    expect(JSON.stringify(diag.modelDiagnostics)).not.toContain('Read a.txt')
  } finally {fetch.mockRestore();await host.close();await rm(root,{recursive:true,force:true})}
})

it('keeps an ordered failure reproduction and its repair together without merging other gates',async()=>{
  const { mergePreparatoryStages,normalizeStageKinds } = await import('../packages/server/src/task-controller/state.js')
  const prep={id:'baseline',kind:'verify' as const,goal:'修改前同步运行原测试，记录是否复现及基线通过数。',check:'保留实际用例结果和退出状态',criterionIds:['c1'],dependsOn:[],scope:{reads:['test.js'],writes:[]}}
  const fix={id:'repair',kind:'edit' as const,goal:'修复实现，运行原测试验证。',check:'所有测试通过',criterionIds:['c2'],dependsOn:['baseline'],scope:{reads:['src.js'],writes:['src.js']}}
  const task=normalizeStageKinds([prep,fix],true,true,true,true,true)
  const merged=mergePreparatoryStages(task,{reproduceBeforeRepair:true})
  expect(merged).toHaveLength(1)
  expect(merged[0]).toMatchObject({id:'repair',kind:'edit',criterionIds:['c1','c2'],dependsOn:[],scope:{reads:['test.js','src.js'],writes:['src.js']}})
  expect(merged[0]?.goal).toBe(prep.goal+'; '+fix.goal)
  expect(merged[0]?.check).toBe(prep.check+'; '+fix.check)
  expect(mergePreparatoryStages(task)).toHaveLength(2)
  for(const check of ['必须通过','退出码必须为0','需要用户确认'])
    expect(mergePreparatoryStages([{...prep,check},fix],{reproduceBeforeRepair:true})).toHaveLength(2)
  expect(mergePreparatoryStages([...task,{...fix,id:'parallel'}],{reproduceBeforeRepair:true})).toHaveLength(3)
})

it('proves overlap only for settled work and ordering only for observed lane transitions',async()=>{
  const {writerSchedule}=await import('../packages/server/src/task-controller/workspace-review.js')
  const writers=new Map([['a',['result-3']],['b',['result-4']],['join',['result-10']]])
  const events=[
    {laneId:'a',type:'lane.ready',seq:1},{laneId:'b',type:'lane.ready',seq:2},
    {laneId:'a',type:'lane.succeeded',seq:3},{laneId:'b',type:'lane.succeeded',seq:4},
    {laneId:'join',type:'lane.ready',seq:5},
  ]
  const work=(ownerLaneId:string,startedAt:number,settledAt?:number)=>({
    kind:'llm' as const,ownerLaneId,attempts:[{startedAt,settledAt}],
  })
  const attempts=[work('a',3,8),work('b',6,10),work('outside',4,7)]
  expect(writerSchedule(writers,events,attempts)).toEqual({
    lanes:[{id:'a',writes:['result-3'],ready:1,succeeded:3},{id:'b',writes:['result-4'],ready:2,succeeded:4},{id:'join',writes:['result-10'],ready:5}],
    overlaps:[{pair:['a','b'],maxAttemptOverlapMs:2}],completedBefore:[['a','join'],['b','join']],
  })
  expect(writerSchedule(writers,events,[work('a',1,5),work('b',5,10),work('a',6)])?.overlaps).toEqual([])
  expect(writerSchedule(writers,events.slice(0,-1),attempts)?.completedBefore).toEqual([])
  expect(writerSchedule(new Map([['a',['result-3']]]),events,attempts)).toBeUndefined()
})

it('reopens private per-run metadata proof and rejects tampered or unrelated history',async()=>{
  const root=await mkdtemp(join(tmpdir(),'review-root-'))
  const state=await mkdtemp(join(tmpdir(),'review-run-'))
  try {
    const open=async(run='r')=>{
      const m=new FileSnapshotManager(root,new FilesystemTool(root))
      await m.bindRunProof(state,'c',run)
      return m
    }
    const owner={effectId:'effect-1',runId:'r',laneId:'l',agentId:'a',conversationId:'c'}
    const manager=await open()
    await manager.beginJournal({...owner,path:'a.txt',before:null,next:Buffer.from('hi')})
    await manager.markLanded(owner)
    await new FileSnapshotManager(root,new FilesystemTool(root)).settleConfirmed([owner])
    expect(await (await open()).onlyOwnMetadata()).toBe(true)
    expect(await (await open('other')).onlyOwnMetadata()).toBe(false)
    const history=join(root,'.pulse','file-snapshots','history')
    const file=join(history,(await readdir(history))[0]!)
    await writeFile(file,(await readFile(file,'utf8')).replace('a.txt','x.txt'))
    expect(await (await open()).onlyOwnMetadata()).toBe(false)
    await writeFile(join(state,'snapshot-proof.json'),'{')
    expect(await (await open()).onlyOwnMetadata()).toBe(false)
  } finally { for(const d of [root,state]) await rm(d,{recursive:true,force:true}) }
})
