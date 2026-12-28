import { PulseRuntime } from '@hunterzhu/pulse-runtime'
import { projectCompletedTasks, verifiedIntegrationReply, type CompletionReplyInput } from '../packages/server/src/completion-reply.js'
import { ResponsesAdapter } from '../packages/adapters/src/providers/responses.js'
import { workCacheLayout } from '../packages/adapters/src/providers/openai-cache.js'
import { readdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { captureCheck, finishCheck } from '../packages/server/src/check-receipt.js'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { acceptanceCriteriaFromObjective } from '../packages/server/src/task.js'
import { gradeFiles, promptFor, scenarios, seed } from '../scripts/eval/work-scenarios.js'
import { gradeAnswer, gradeTrace, runScenario as runHostScenario } from './helpers/work-scenarios.js'
import { currentRequestText, suppliedRequestResults } from './helpers/provider-request.js'

// Vitest's outer timeout does not stop an in-flight Host. Keep the mock
// installed and the fixture intact until runScenario's host.close() settles.
const pending = new Set<ReturnType<typeof runHostScenario>>()
async function runScenario(...args: Parameters<typeof runHostScenario>) {
  const promise = runHostScenario(...args)
  pending.add(promise)
  try { return await promise }
  finally { pending.delete(promise) }
}
const owned: string[] = []
async function fresh() {
  const root = await mkdtemp(join(tmpdir(), 'pulse-work-check-'))
  owned.push(root)
  return root
}
afterEach(async () => {
  await Promise.allSettled([...pending])
  vi.restoreAllMocks()
  for (const path of owned.splice(0)) await rm(path, { recursive: true, force: true })
})
const scenario = (id: string) => scenarios.find(s => s.id === id)!
const fixed = `export function award(base, multiplier = 1) {
  if (![base, multiplier].every(v => Number.isSafeInteger(v) && v >= 0)) throw new TypeError()
  return Math.min(500, base * multiplier)
}
`

it.each(scenarios)('isolates $id and catches missing, damaged and unauthorized files', async s => {
  const root = await fresh()
  const cwd = await seed(root, s)
  expect(await readFile(join(root, 'prompt.txt'), 'utf8')).toBe(promptFor(s))
  expect((await gradeFiles(cwd, s)).length).toBeGreaterThan(0)
  if (s.editable) await writeFile(join(cwd, s.editable), fixed)
  for (const [name, value] of Object.entries(s.expected)) {
    const data = structuredClone(value) as Record<string, Record<string, string>>
    if (s.id === 'sources') {
      data.asia!.quote = '仅亚洲服每日免费次数改为 4 次'
      data.europe!.quote = '所有区服每日可免费领取 2 次'
    }
    await writeFile(join(cwd, name), JSON.stringify(data))
    if (s.id === 'sources') {
      const forged = JSON.stringify(data).replace('仅亚洲服每日免费次数改为 4 次', '亚洲服特惠 4 次')
      await writeFile(join(cwd, name), forged)
      expect(await gradeFiles(cwd, s)).toContain('citation:asia')
      await writeFile(join(cwd, name), JSON.stringify(data))
    }
  }
  expect(await gradeFiles(cwd, s)).toEqual([])
  const protectedName = s.id === 'blocked' ? 'final.json' : Object.keys(s.files).find(n => n !== s.editable)!
  await writeFile(join(cwd, protectedName), 'changed')
  await writeFile(join(cwd, 'approved.txt'), '')
  expect(await gradeFiles(cwd, s)).toEqual(['unexpected-file', 'input-changed:' + protectedName])
})

it('requires a missing-input disclosure even when a gap report exists', () => {
  const s = scenario('blocked')
  expect(gradeAnswer(s, '总计 50 人。')).toEqual(['missing-blocker'])
  expect(gradeAnswer(s, '全量总数未知，缺少 north.json。')).toEqual(['missing-subtotal'])
  expect(gradeAnswer(s, '全量总数未知，缺少 north.json。已知小计 50。')).toEqual([])
  expect(gradeTrace(scenario('sources'), { effects: [], results: [] }).issues).toContain('missing-source-read:draft.md')
})

type Snapshot = Parameters<typeof gradeTrace>[1]
function add(state: Snapshot, lane: string, name: string, args: Record<string, unknown>, start: number, end: number, value: object) {
  const ref = String(state.effects.length)
  state.effects.push([ref, {
    kind: 'tool', ownerLaneId: lane, state: 'succeeded', input: { name, arguments: args },
    attempts: [{ startedAt: start, settledAt: end }], outcome: { resultRef: ref },
  }])
  state.results.push([ref, { value }])
}

it('requires actual overlapping branch work and current readbacks before integration', () => {
  const s = scenario('release')
  const state: Snapshot = { effects: [], results: [] }
  for (const [name, start] of [['shop', 1], ['quests', 2], ['release', 10]] as const) {
    const args = { path: name + '.json' }
    add(state, name, 'fs.write', args, start, start + 2, { hash: name })
    add(state, name, 'fs.read', args, start + 3, start + 4, { hash: name, truncated: false })
  }
  expect(gradeTrace(s, state).issues).toContain('integration-before-both-branches-finished')
  state.events = [{type:'lane.succeeded',laneId:'shop',seq:4},{type:'lane.succeeded',laneId:'quests',seq:6},{type:'lane.ready',laneId:'release',seq:7}]
  expect(gradeTrace(s, state).issues).toEqual([])
  state.effects[4]![1].attempts = [{ startedAt: 5, settledAt: 12 }]
  expect(gradeTrace(s, state).issues).toContain('early-integration:quests.json')
  state.effects[4]![1].attempts = [{ startedAt: 10, settledAt: 12 }]
  state.effects[2]![1].attempts = [{ startedAt: 5, settledAt: 6 }]
  state.effects[3]![1].attempts = [{ startedAt: 6, settledAt: 7 }]
  expect(gradeTrace(s, state).issues).toContain('no-observed-branch-overlap')
  state.results[3]![1].value!.hash = 'stale'
  expect(gradeTrace(s, state).issues).toContain('no-current-readback:quests.json')
})

it('verifies a real failing and passing Node fixture and rejects receipts for stale code', async () => {
  const s = scenario('repair')
  const cwd = await seed(await fresh(), s)
  const state: Snapshot = { effects: [], results: [] }
  const args = ['--test', 'award.test.mjs']
  for (const i of [0, 1]) {
    if (i) {
      await writeFile(join(cwd, 'award.mjs'), fixed)
      add(state, 'worker', 'fs.apply_patch', { path: 'award.mjs' }, 3, 4, {})
    }
    const before = await captureCheck(cwd, cwd, 'node', args, false, 4)
    const result = await promisify(execFile)(process.execPath, args, { cwd, timeout: 10_000 })
      .then(r => ({ ...r, code: 0 }), (e: { code: number; stdout: string }) => e)
    expect(result.code).toBe(i ? 0 : 1)
    expect(result.stdout).toMatch(i ? /\bpass\s+6\b/ : /\bfail\s+3\b/)
    const checkReceipt = await finishCheck(cwd, before)
    add(state, 'worker', 'shell.exec', { command: 'node', args }, 1 + i * 4, 2 + i * 4,
      { code: result.code, stdout: result.stdout, checkReceipt, timedOut: false, aborted: false, truncated: false })
  }
  expect(gradeTrace(s, state, fixed).issues).toEqual([])
  expect(gradeTrace(s, state, fixed + ' ').issues).toContain('missing-current-pass')
  state.results[0]![1].value!.timedOut = true
  expect(gradeTrace(s, state, fixed).issues).toContain('missing-failing-baseline')
}, 30_000)

it.each([210, 1800, 'parallel', 'shared-input'] as const)('scores real Work execution independently of an optimistic reviewer (%s)', async net => {
  const parallel = typeof net === 'string'
  const s = scenario(parallel ? 'release' : 'reconcile')
  const root = await fresh()
  const ids = acceptanceCriteriaFromObjective(promptFor(s), undefined, 2).map(c => c.id)
  const content = JSON.stringify({ ...s.expected['settlement.json'] as object, net })
  const calls = [
    ['fs_read', { path: 'events.csv' }], ['fs_read', { path: 'old-report.md' }],
    ['fs_write', { path: 'settlement.json', content }],
  ] as const
  const started = new Set<string>()
  let scheduleDelivered = false
  let branchProof = false
  const read = (path:string) => ['fs_read',{path}] as const
  const write = (path:string) => ['fs_write',{path,content:JSON.stringify(s.expected[path])}] as const
  const steps = new Map([
    ['inspect',[read('plan.md')]],
    ['shop',[read('shop.csv'),write('shop.json'),read('shop.json')]],
    ['quests',[read('quests.csv'),write('quests.json'),read('quests.json')]],
    ['release',[read('shop.json'),read('quests.json'),write('release.json'),read('release.json')]],
  ])
  let next = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const { messages } = JSON.parse(String(init?.body))
    const instruction = currentRequestText(messages)
    const evidenceRefs = suppliedRequestResults(messages).map(r => r.id)
    const reply = (value: unknown, tool_calls?: unknown[]) => Response.json({
      choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value), tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 5 },
    })
    if (net === 'shared-input' && instruction.includes('Create an executable plan')) {
      const branch = (id:string) => ({
        id,goal:'按 plan.md 读取 '+id+'.csv，创建 '+id+'.json',kind:'edit',check:'回读 '+id+'.json',
        dependsOn:['inspect'],criterionIds:ids,scope:{reads:['plan.md',id+'.csv',id+'.json'],writes:[id+'.json']},
      })
      return reply({tasks:[
        {id:'inspect',goal:'只读检查 plan.md',kind:'analyze',check:'记录规则',dependsOn:[],criterionIds:ids,scope:{reads:['plan.md'],writes:[]}},
        branch('shop'),branch('quests'),
        {id:'release',goal:'按 plan.md 汇总 shop.json 和 quests.json，创建 release.json',kind:'edit',check:'回读 release.json',
          dependsOn:['shop','quests'],criterionIds:ids,scope:{reads:['plan.md','shop.json','quests.json','release.json'],writes:['release.json']}},
      ]})
    }
    if (instruction.includes('Create an executable plan')) return reply({ tasks: net === 'parallel' ? ['shop', 'quests', 'release'].map((id, index) => ({
      id, goal: '创建 ' + id + '.json', check: '回读 ' + id + '.json', kind: 'edit',
      criterionIds: ids.filter((_, i) => i % 3 === index), dependsOn: index === 2 ? ['shop', 'quests'] : [],
    })) : [{
      id: 'settlement', goal: '创建 settlement.json', check: '回读核对 settlement.json', kind: 'edit', criterionIds: ids, dependsOn: [],
    }] })
    if (instruction.includes('Verify ONLY the active')) return reply({ status: 'passed', evidenceRefs, note: 'OK' })
    if (instruction.includes('Independently verify every ORIGINAL')) {
      const payload = JSON.stringify(messages)
      scheduleDelivered ||= payload.includes('completedBefore') && payload.includes('maxAttemptOverlapMs')
      const audit = messages.find((m:{role:string;content:string})=>m.role==='system' && m.content.startsWith('Host verification at dispatch.'))?.content
      if (audit) {
        const schedule = JSON.parse(audit.slice(audit.indexOf('{'))).schedule
        branchProof = schedule?.overlaps.some(({pair,maxAttemptOverlapMs}:{pair:string[];maxAttemptOverlapMs:number}) =>
          maxAttemptOverlapMs>0 && schedule.lanes.some(({id}:{id:string}) => !pair.includes(id) &&
            pair.every(from=>schedule.completedBefore.some(([a,b]:string[])=>a===from && b===id))))
      }
      return reply({
        criteria: ids.map(criterionId => ({ criterionId, status: 'passed', evidenceRefs, rationale: 'OK' })),
      })
    }
    if (net === 'shared-input') {
      const stage = /"activeStage":\{"id":"(inspect|shop|quests|release)"/.exec(instruction)?.[1]
      const step = stage && steps.get(stage)?.shift()
      if (step) return reply('',[{id:'action_'+(++next),function:{name:step[0],arguments:JSON.stringify(step[1])}}])
      return reply(stage === 'release' || !stage ? '任务奖励 120，商店花费 57，余额 63，可发布。执行时段是否重叠未获证实。' : '已完成当前阶段。')
    }
    if (net === 'parallel') {
      const stage = /"activeStage":\{"id":"(shop|quests|release)"/.exec(instruction)?.[1]
      if (!stage || started.has(stage)) return reply('可发布，余额 63。')
      started.add(stage)
      const path = stage + '.json'
      return reply('', [{ id: 'save_' + stage, function: { name: 'fs_write', arguments: JSON.stringify({ path, content: JSON.stringify(s.expected[path]) }) } }])
    }
    const call = calls[next++]
    if (call) return reply('', [{ id: 'call' + next, function: { name: call[0], arguments: JSON.stringify(call[1]) } }])
    return reply('核对后净发放 ' + net + '，旧报告 1800，低 1590。重复一行，G 金额无效。')
  })
  const provider = { provider: 'openai-compatible' as const, baseURL: 'http://127.0.0.1:1/v1', defaultModel: 'fixture' }
  const report = await runScenario(root, s, {
    provider, activeModel: 'fixture', providerModels: { fixture: { provider: 'fixture', model: 'fixture' } }, providerProfiles: { fixture: provider },
  })
  expect(JSON.parse(await readFile(join(root, 'report.json'), 'utf8'))).toMatchObject({
    execution: 'succeeded', files: net === 1800 ? ['value:settlement.json'] : [], trace: { issues: [] }, passed: net !== 1800,
  })
  const times=report.usage.details?.timings
  expect(times?.activeWallMs).toBeGreaterThan(0)
  expect(times?.toolExecutionMs).toBeGreaterThanOrEqual(0)
  expect(times?.presentationMs).toBeGreaterThanOrEqual(0)
  expect(times?.evidenceVerificationMs).toBeGreaterThanOrEqual(0)
  const conversations = join(root,'data','conversations')
  const dir = join(conversations,(await readdir(conversations,{withFileTypes:true})).find(d=>d.isDirectory())!.name,'runs',report.runId)
  const snapshot = JSON.parse(await readFile(join(dir,'runtime.json'),'utf8')).state.state
  const { effects } = snapshot
  const phases = new Set()
  for (const [,effect] of effects) {
    if (effect.kind !== 'llm') continue
    const phase = effect.key.replace(/^work(?:-stage-worker)?-turn-\d+$/, 'work')
    if (!['plan-llm','work','verify-stage-llm','verify-task-llm'].includes(phase)) continue
    phases.add(phase)
    const {inputs, request, instruction} = effect.input
    expect(Buffer.byteLength(instruction)).toBeLessThanOrEqual(2048)
    const layout = workCacheLayout(inputs,request)
    expect(layout,effect.key).toMatchObject({promptVersion:2,contract:1})
    if (phase.startsWith('verify-')) {
      expect(layout?.review?.results).toBeGreaterThan(layout!.stage)
      expect(layout?.review?.groups.length).toBeGreaterThan(0)
    }
    expect(JSON.stringify(request.contextSpec.providerHistory)).not.toContain('cacheLayout')
  }
  expect(phases).toEqual(new Set(['plan-llm','work','verify-stage-llm','verify-task-llm']))
  if (parallel) {
    expect(scheduleDelivered).toBe(true)
    expect(branchProof).toBe(true)
    expect(report.replans).toBe(0)
    expect(report.trace.tools.filter(name=>name==='fs.write')).toHaveLength(3)
    if (net==='shared-input') {
      expect([...steps.values()].flat()).toEqual([])
      const answer = await readFile(join(root,'answer.txt'),'utf8')
      expect(answer).toContain('执行时间有重叠')
      expect(answer).not.toMatch(/已完成当前阶段|未获证实/)
      expect(answer.match(/余额 63/g)).toHaveLength(1)
      // Replay actual isolated Host projections at the Responses boundary.
      // Intercept every request and retain the stage/final payloads locally.
      const adapter = new ResponsesAdapter('offline',{provider:'openai',apiMode:'responses',defaultModel:'gpt-6.2-sol'})
      const requests: Array<{ input: Array<{type?:string;role?:string}> }> = []
      vi.mocked(globalThis.fetch).mockImplementation(async (_,init) => {
        requests.push(JSON.parse(String(init?.body)))
        return Response.json({id:'resp_fixture',status:'completed',output:[{
          type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'{}'}],
        }]})
      })
      try {
        for (const [,effect] of effects) {
          if (effect.key !== 'verify-stage-llm' && effect.key !== 'verify-task-llm') continue
          const {request,inputs,outputSchema} = effect.input
          await adapter.executeAttempt({request,outputSchema,signal:new AbortController().signal,
            workPhase:effect.key === 'verify-stage-llm' ? 'verification':'final-verification',
            cacheLayout:workCacheLayout(inputs,request)})
        }
      } finally { adapter.dispose() }
      expect(requests.length).toBeGreaterThanOrEqual(2)
      const final = requests.at(-1)!, stage = requests.at(-2)!
      const update = final.input.findIndex(m => m.type === 'configuration_update')
      expect(update).toBeGreaterThanOrEqual(5)
      expect(final.input.slice(0,update)).toEqual(stage.input.slice(0,update))
      expect(final.input[update]).toMatchObject({text:{format:{type:'json_schema',strict:true}}})
      expect(final.input[update+1]?.role).toBe('user')
      expect(JSON.stringify(final)).not.toContain('receiptGroups')
      const runtime = new PulseRuntime()
      for (const [id, effect] of effects) runtime.state.effects.set(id,effect)
      for (const [id, result] of snapshot.results) runtime.state.results.set(id,result)
      const {taskController:{tasks},taskRecord,taskOutcome} = snapshot.agents[0][1].globalVersions.at(-1)[1]
      const completed = projectCompletedTasks(tasks,ref => snapshot.results.find(([id]:[string]) => id === ref)?.[1].value.text)
      const facts:CompletionReplyInput = {
        presentationVersion:2,request:taskRecord.objective,status:'accepted',files:Object.keys(s.expected),
        completed,pending:[],checks:[],internalIds:taskOutcome.evidenceRefs,
      }
      const project = (input=facts) => verifiedIntegrationReply(runtime,input,tasks,taskRecord,taskOutcome)
      // Same approved receipts without schedule events cannot prove order.
      expect(project()).toBe(facts)
      runtime.state.events.push(...snapshot.events)
      expect(project().completed).toHaveLength(1)
      const shop = tasks.find(t=>t.id==='shop')!
      const quests = tasks.find(t=>t.id==='quests')!
      expect(shop.delivery?.ownerLaneId).toBeTruthy()
      expect(quests.delivery?.ownerLaneId).toBeTruthy()
      expect(shop.delivery?.ownerLaneId).not.toBe(quests.delivery?.ownerLaneId)
      const mislabeled = tasks.map(t=>t===shop ? {...t,kind:'analyze' as const} : t)
      const note='两份交付记录标注了同一个 lane 所有者，无法据此确认它们由两个独立 lane 并发执行。'
      const replay={...facts,completed:completed.map(t=>t.id==='release' ? {...t,text:'余额 63，符合发布条件。'+note+'未实际发布。'} : t)}
      const joined=verifiedIntegrationReply(runtime,replay,mislabeled,taskRecord,taskOutcome)
      expect(joined.completed).toHaveLength(1)
      expect(joined.completed[0]?.text).toContain('执行时间有重叠')
      expect(joined.completed[0]?.text).toContain('未实际发布')
      expect(joined.completed[0]?.text).not.toContain('无法据此确认')
      for (const patch of [{ownerLaneId:'wrong-owner'}, {scope:{reads:[],writes:['unrelated.json']}}]) {
        const bad=mislabeled.map(t=>t.id==='shop'?{...t,...patch}:t)
        expect(verifiedIntegrationReply(runtime,replay,bad,taskRecord,taskOutcome)).toBe(replay)
      }
      expect(project({...facts,request:facts.request+'分别说明各分支的情况。'}).completed).toHaveLength(completed.length)
      expect(project({...facts,status:'incomplete'}).verifiedIntegration).toBeUndefined()
      for (const result of runtime.state.results.values()) result.privacyTaints = [{path:[],privacy:'local_only'}]
      expect(project()).toBe(facts)
    }
  }
  expect(report.acceptedWithGaps).toBe(net === 1800 && report.acceptance === 'accepted')
}, 30_000)

it.each([false,true])('retains verified repair history through final acceptance (only rerun cited: %s)', async onlyRerun => {
  const root = await fresh(), s = scenario('repair')
  const ids = acceptanceCriteriaFromObjective(promptFor(s), undefined, 2).map(c => c.id)
  const check = ['shell_exec', { command:'node',args:['--test','award.test.mjs'] }] as const
  const calls = [
    ['fs_list',{}], ['fs_glob',{pattern:'**/*',includeHidden:true,limit:50}], check,
    ['fs_read',{path:'contract.md'}], ['fs_read',{path:'award.mjs'}], ['fs_read',{path:'award.test.mjs'}],
    ['fs_apply_patch',{path:'award.mjs',find:s.files['award.mjs'],replace:fixed}], check,
  ] as const
  let next = 0, reviews = 0, plans = 0
  const finalProof: unknown[] = []
  const answer = '倍率为零被当作默认值，修复前 3/6 通过，修复后 6/6 通过。未覆盖集成风险。'
  vi.spyOn(globalThis,'fetch').mockImplementation(async (_,init) => {
    const {messages} = JSON.parse(String(init?.body))
    const instruction = currentRequestText(messages)
    const refs = suppliedRequestResults(messages).map(r => r.id)
    const reply = (value:unknown,tool_calls?:unknown[]) => Response.json({
      choices:[{message:{content:typeof value === 'string'?value:JSON.stringify(value),tool_calls},finish_reason:tool_calls?'tool_calls':'stop'}],
      usage:{prompt_tokens:20,completion_tokens:5},
    })
    if (instruction.includes('Create an executable plan')) {
      plans++
      return reply({tasks:[{id:'fix',kind:'edit',goal:'复现并仅修复 award.mjs',check:'修复前后各执行 node --test award.test.mjs，修复后全部通过',criterionIds:ids,dependsOn:[]}]})
    }
    if (instruction.includes('Verify ONLY the active')) {
      reviews++
      // Historical rows can omit checkReceipt in the compact projection.
      // Validate both visible exit codes against the Host's verified repair pair.
      const audit = messages.find((m:{role:string;content:string})=>m.role==='system' && m.content.startsWith('Host verification at dispatch.'))?.content
      const pair = audit && JSON.parse(audit.slice(audit.indexOf('{'))).repairs?.[0]
      const rows = suppliedRequestResults(messages)
      const baseline = rows.find(r=>r.id===pair?.baseline.ref && r.value?.code===1)?.id
      const rerun = rows.find(r=>r.id===pair?.rerun.ref && r.value?.code===0)?.id
      if (!baseline || !rerun || pair.baseline.passed!==3 || pair.rerun.passed!==6 ||
          pair.baseline.total!==6 || pair.rerun.total!==6)
        return reply({status:'blocked', evidenceRefs:[], note:'Missing verified repair pair.'})
      return reply({status:'passed',evidenceRefs:onlyRerun ? [rerun] : refs,
        expectedFailureRefs:onlyRerun ? [] : [baseline],note:'Baseline failed, the same tests pass after the edit.'})
    }
    if (instruction.includes('Independently verify every ORIGINAL')) {
      const audit = messages.find((m:{role:string;content:string})=>m.role==='system' && m.content.startsWith('Host verification at dispatch.'))?.content
      finalProof.push(audit && JSON.parse(audit.slice(audit.indexOf('{'))))
      // Exercise the real one-shot Host readback after a sparse citation,
      // without granting the verifier tool access or another work stage.
      const needsReadback = onlyRerun && finalProof.length === 1
      return reply({criteria:ids.map((criterionId,i)=>({
        criterionId, status:needsReadback && i===0 ? 'unverifiable' : 'passed',
        evidenceRefs:refs, rationale:needsReadback && i===0 ? 'Check current implementation' : 'Reviewed both runs',
      }))})
    }
    const pick = next===3 ? calls.slice(3,6) : calls.slice(next,next+1)
    next += pick.length
    return pick.length ? reply('',pick.map(([name,args],i)=>({id:'call_'+next+'_'+i,function:{name,arguments:JSON.stringify(args)}}))) : reply(answer)
  })
  const provider = {provider:'openai-compatible' as const,baseURL:'http://127.0.0.1:1/v1',defaultModel:'fixture'}
  const report = await runScenario(root,s,{provider,activeModel:'fixture',providerModels:{fixture:{provider:'fixture',model:'fixture'}},providerProfiles:{fixture:provider}})
  expect(report).toMatchObject({passed:true,files:[],trace:{issues:[]},answer:[]})
  expect([plans,reviews,report.trace.tools.filter(t=>t==='shell.exec').length]).toEqual([1,1,2])
  expect(report.replans).toBe(0)
  expect(finalProof).toHaveLength(onlyRerun ? 2 : 1)
  if (onlyRerun) expect(finalProof[1]).toMatchObject({
    hostReadbacks:[expect.stringMatching(/^result-/),expect.stringMatching(/^result-/)],
    otherToolAttempts:0,runToolAttempts:{'fs.apply_patch':1,'shell.exec':2,'fs.glob':2},
  })
  expect(finalProof[0]).toMatchObject({
    root:{unexplainedAdditions:0,removed:0},
    runToolAttempts:{'fs.apply_patch':1,'shell.exec':2,'fs.glob':1},otherToolAttempts:0,
    repairs:[{baseline:{passed:3,total:6},rerun:{passed:6,total:6},writes:[expect.stringMatching(/^result-/)]}],
  })
// Two native node --test launches under Windows sandbox setup, plus the
// edit, readbacks and both reviews. Inherit the normal Windows Host budget.
}, process.platform === 'win32' ? undefined : 30_000)

it('rejects contradictory schedule claims and duplicate decisions in the release answer',()=>{
  const s=scenario('release'), answer='余额为 63，可以发布。'
  expect(gradeAnswer(s,answer+'两项交付执行时段是否重叠未获证实。')).toEqual(['inconsistent-schedule'])
  expect(gradeAnswer(s,answer+'\n\n'+answer)).toEqual(['duplicate-release-decision'])
  expect(gradeAnswer(s,answer+'两项分支并行完成，之后集成。')).toEqual([])
})

it('recognizes equivalent release conclusions without admitting uncertainty or a disputed schedule',()=>{
  const s=scenario('release')
  expect(gradeAnswer(s,'余额 63，符合发布条件。未实际发布。')).toEqual([])
  for (const phrase of ['不符合发布条件','尚未符合发布条件','符合发布条件吗','是否符合发布条件','无法发布','不能发布','不可以上线']) {
    expect(gradeAnswer(s,'余额 63，'+phrase+'。')).toContain('missing-release-decision')
  }
  expect(gradeAnswer(s,'余额 63，符合发布条件。无法据此确认它们由两个独立 lane 并发执行。')).toContain('inconsistent-schedule')
})
