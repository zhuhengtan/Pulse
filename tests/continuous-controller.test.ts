import { workStoragePolicy } from '../packages/server/src/task-controller/contract.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PulseRuntime, contentHash, defineLaneProgram, type EffectExecutor } from '@hunterzhu/pulse-runtime'
import { buildTaskControllerProgram } from '../packages/server/src/task-controller/program.js'
import { ModelAttemptBudget } from '../packages/server/src/model-budget.js'
import { LocalHost } from '@hunterzhu/pulse-server'

beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('UNEXPECTED_MODEL_OR_NETWORK_REQUEST')) })
const directories: string[] = []
const sessions: ReturnType<PulseRuntime['start']>[] = []
const executions = new Set<Promise<unknown>>()
afterEach(async () => {
  try { expect(globalThis.fetch).not.toHaveBeenCalled() }
  finally {
    try {
      await Promise.all(sessions.splice(0).map(async session => { await session.cancel('fixture cleanup'); await session.outcome() }))
      await Promise.allSettled([...executions])
    } finally {
      vi.restoreAllMocks()
      await Promise.all(directories.splice(0).map(p => rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
    }
  }
})
async function directory() { const p = await mkdtemp(join(tmpdir(), 'pulse-continuous-')); directories.push(p); return p }
const globalState = (r: PulseRuntime): any => { const agent = [...r.state.agents.values()][0]!; return agent.globalVersions.get(agent.latestGlobalVersion) }

async function scenario(options: { rounds: number; partialReports?: boolean; batchSize?: number; version?: '56' | '57' | '58'; contextProtocolVersion?: 2; pause?: boolean; summariesInvalid?: number; category?: string }) {
  const dir = await directory(), ledgerPath = join(dir, 'model-budget.json')
  let ledger = await ModelAttemptBudget.open(ledgerPath, 256)
  let runtime: PulseRuntime, modelCalls = 0, reads = 0, writes = 0, summaries = 0, work = 0, reviews = 0
  const startMs=performance.now()
  const began = Date.now(), nativeTiming = process.platform === 'win32' && options.rounds === 100
  let ledgerMs = 0
  const profile = options.version === '58' && !!process.env.PULSE_OFFLINE_SOAK
  const sample = (boundary:string) => {
    if (profile) console.info('SOAK_PHASE',JSON.stringify({boundary,reads,used:ledger.used,ms:performance.now()-startMs,rss:process.memoryUsage().rss,heap:process.memoryUsage().heapUsed}))
  }
  const timing = (phase: string) => { if(phase!=='work')sample(phase); if (nativeTiming) console.info('CONTINUOUS_TIMING ' + JSON.stringify({ phase, elapsedMs: Date.now() - began, reads, writes, summaries, work, used: ledger.used, ledgerMs, effects: runtime?.state.effects.size })) }
  const owners = new Set<string>(), calls: string[] = []
  const stage = { id: 'deliver', kind: 'edit', goal: 'Read the required local fixtures and create result.txt', check: 'result.txt contains the requested result', criterionIds: ['result'], dependsOn: [] }
  const program = buildTaskControllerProgram({ ...(options.contextProtocolVersion ? { contextProtocolVersion: options.contextProtocolVersion } : {}), ...(options.version === '58' ? { executionEfficiencyVersion:1 as const } : {}), version: options.version ?? '57', system: 'Offline scripted test', toolNames: ['fs.read', 'fs.write', 'ask.choice'], readOnlyToolNames: ['fs.read'], approvalMode: 'auto', maxTurns: 256, modelBudgetView: () => ledger.schedulingView() })
  const execute: EffectExecutor = async effect => {
    if (effect.kind === 'llm') modelCalls++
    calls.push(effect.key ?? '')
    if (calls.length > (options.batchSize ? 350 + options.rounds : 350)) throw new Error('SIMULATION_EFFECT_LIMIT')
    if (effect.kind === 'tool') {
      const input = effect.input as any
      if (input.name === 'fs.write') { writes++; return { value: { path: 'result.txt', hash: contentHash('delivered'), changed: true } } }
      if (options.batchSize && input.arguments.path === 'result.txt') return { value: { path: 'result.txt', hash: contentHash('delivered'), content: 'delivered', offset: 0, nextOffset: null, truncated: false } }
      reads++
      return { value: { path: input.arguments.path, offset: input.arguments.offset ?? 0, nextOffset: null, hash: contentHash(input.arguments.path), content: `${options.category ?? 'source'} ${input.arguments.path} `.repeat(30) } }
    }
    const reserveBegan = Date.now()
    await ledger.reserve(effect.key === '$compact-summary' ? 'compaction' : effect.key.startsWith('verify') ? 'verification' : 'work')
    ledgerMs += Date.now() - reserveBegan
    if (effect.key === '$compact-summary') { summaries++; if (summaries > 200) throw Object.assign(new Error('SUMMARY_LOOP'), { code: 'SUMMARY_LOOP' }); return { value: { text: summaries <= (options.summariesInvalid ?? 0) ? '' : 'Original contract: inspect fixtures and deliver result.txt. Settled reads retained; continue the next unread fixture. Do not repeat writes.', finishReason: 'stop', toolCalls: [] } } }
    if (effect.key.startsWith('plan')) return { value: { tasks: [stage] } }
    const controller = globalState(runtime).taskController, active = controller.tasks.find((t: any) => t.id === controller.activeId)
    if (effect.key.startsWith('progress-review')) { reviews++; return { value: { status: 'ready', evidenceRefs: active.evidenceRefs, note: 'Review checkpoint' } } }
    if (effect.key.startsWith('verify-stage')) { reviews++; return { value: { status: writes ? 'passed' : 'blocked', evidenceRefs: active.evidenceRefs.slice(-4), note: writes ? 'Delivered' : 'Missing deliverable' } } }
    if (effect.key.startsWith('verify-task')) { reviews++; return { value: { criteria: [{ criterionId: 'result', status: writes ? 'passed' : 'not_met', evidenceRefs: controller.tasks[0].evidenceRefs.slice(-4), rationale: writes ? 'Settled output' : 'No output' }] } } }
    owners.add(effect.ownerLaneId); work++
    if (work===1 || work%25===0) sample('working')
    if (work === 1 || work % 10 === 0) timing('work')
    const call = (name: string, input: any) => ({ value: { text: '', finishReason: 'tool_calls', toolCalls: [{ name, input }] } })
    if (options.partialReports && !writes && reads && reads < options.rounds && work % 2 === 0)
      return {value:{text:'本批已经核对，剩余数据尚未完成汇总。',finishReason:'stop',toolCalls:[]}}
    if (options.pause && reads === 35 && ![...runtime.state.results.values()].some(r => (r.value as any)?.value === 'continue')) return call('ask.choice', { prompt: 'Continue this local fixture?', options: [{ label: 'Continue', value: 'continue' }, { label: 'Stop', value: 'stop' }] })
    if (options.batchSize && reads < options.rounds) return { value: { text: '', finishReason: 'tool_calls', toolCalls: Array.from({ length: Math.min(options.batchSize, options.rounds - reads) }, (_, i) => ({ name: 'fs.read', input: { path: `fixtures/${reads+i}.txt` } })) } }
    if (reads < options.rounds) return call('fs.read', { path: `fixtures/${reads}.txt` })
    if (!writes) return call('fs.write', { path: 'result.txt', content: 'delivered' })
    return { value: { text: 'Delivered result.txt', finishReason: 'stop', toolCalls: [] } }
  }
  const executor: EffectExecutor = (...args) => {
    const pending = Promise.resolve(execute(...args))
    executions.add(pending)
    void pending.finally(() => executions.delete(pending)).catch(() => undefined)
    return pending
  }
  const config = { ...(options.batchSize ? { storagePolicy: workStoragePolicy } : {}), builtinHumanEffects: true, effectExecutor: executor, historySoftTokens: 5000, historyHardTokens: 200_000 }
  runtime = new PulseRuntime(config)
  const { agentId } = runtime.createAgent({ goal: 'Read local fixtures and deliver result.txt', program, initialGlobal: { taskRecord: { schemaVersion: 1, ...(options.batchSize ? { workPolicyVersion: 1 } : {}), runId: 'offline', objective: 'Read local fixtures and deliver result.txt', acceptanceCriteria: [{ id: 'result', description: 'Create result.txt after reading the required fixtures' }], status: 'in_progress', replanCount: 0, attempts: [], evidenceRefs: [], excludedRefs: [] } } })
  const session = runtime.start(agentId)
  sessions.push(session)
  const original = session.outcome()
  if (options.pause) {
    // expect.poll retains its assertion callback until the entire test finishes.
    // Wait on the actual unsettled effect without retaining a previous Runtime.
    await vi.waitFor(() => {
      if (![...runtime.state.effects.values()].some(e => e.kind === 'human' && !e.outcome)) throw Error('AWAITING_HUMAN_EFFECT')
    }, { timeout: 60_000 })
    const pending = [...runtime.state.effects.values()].find(e => e.kind === 'human' && !e.outcome)!
    timing('export-start')
    const saved = runtime.exportPersistence(), used = ledger.used
    timing('export-finish')
    ledger = await ModelAttemptBudget.open(ledgerPath, 256)
    expect(ledger.used).toBe(used)
    timing('restore-start')
    runtime = new PulseRuntime({ ...config, persistence: saved, programs: [program] })
    timing('restore-finish')
    const resumed = runtime.start(agentId)
    sessions.push(resumed)
    await resumed.reply(pending.id, { value: 'continue' })
    const outcome = await resumed.outcome()
    await session.cancel('simulated process replacement'); await original
    return { runtime, outcome, reads, writes, summaries, work, reviews, owners, calls, modelCalls, used: ledger.used }
  }
  return { runtime, outcome: await original, reads, writes, summaries, work, reviews, owners, calls, get modelCalls() { return modelCalls }, get used() { return ledger.used } }
}

it('settles 300 batched observations under one durable budget without duplicate writes', async () => {
  const result = await scenario({ rounds: 300, batchSize: 3, contextProtocolVersion: 2 })
  expect(result.outcome.status, JSON.stringify({reads:result.reads, writes:result.writes, used:result.used, error:result.outcome.error, last:result.calls.slice(-5)})).toBe('succeeded')
  const outcome = globalState(result.runtime).taskOutcome
  expect(outcome.status, JSON.stringify({ reads: result.reads, writes: result.writes, used: result.used, reason: outcome.criteria?.[0]?.rationale })).toBe('accepted')
  expect(result.runtime.storagePolicy.snapshot().limits.maxTotalMemoryBytes).toBe(4_000_000)
  expect(result.reads).toBe(300)
  const paths = [...result.runtime.state.effects.values()].filter(e => e.kind === 'tool' && (e.input as any).name === 'fs.read').map(e => (e.input as any).arguments.path).filter(path => path.startsWith('fixtures/'))
  expect(new Set(paths).size).toBe(300)
  expect(result.writes).toBe(1)
  expect(result.summaries).toBeGreaterThan(1)
  expect(result.used).toBeLessThanOrEqual(256)
}, 240000)

it('runs 100 tool rounds across local checkpoints and multiple compactions on one lane', async () => {
  const result = await scenario({ rounds: 100 })
  expect(result.outcome.status, JSON.stringify(result.outcome)).toBe('succeeded')
  expect(globalState(result.runtime).taskOutcome.status).toBe('accepted')
  expect(result.reads).toBe(100); expect(result.writes).toBe(1); expect(result.owners.size).toBe(1)
  expect(result.summaries).toBeGreaterThan(1)
  expect(globalState(result.runtime).taskController.tasks[0]).toMatchObject({ attempts: 1, executionSlices: 6 })
  expect(result.calls.filter(k => k.startsWith('progress-review'))).toHaveLength(0)
  expect(result.used).toBeLessThan(256)
  expect(globalThis.fetch).not.toHaveBeenCalled()
}, 240000)

it('resumes a 100-round chain with the original durable budget and no repeated writes', async () => {
  const result = await scenario({ rounds: 100, pause: true })
  expect(result.outcome.status).toBe('succeeded')
  expect(globalState(result.runtime).taskOutcome.status).toBe('accepted')
  expect(result.reads).toBe(100); expect(result.writes).toBe(1); expect(result.owners.size).toBe(1)
  expect(result.used).toBe(result.calls.filter(k => !k.includes('-tool-')).length)
}, 240000)

it.each([false, true])('keeps protocol 2 stable for 100 rounds and one write (restore=%s)', async pause => {
  const result = await scenario({ rounds: 100, contextProtocolVersion: 2, pause })
  expect(result.outcome.status, JSON.stringify(result.outcome)).toBe('succeeded')
  expect(globalState(result.runtime).taskOutcome.status).toBe('accepted')
  expect(result.reads).toBe(100); expect(result.writes).toBe(1); expect(result.owners.size).toBe(1)
  expect(result.summaries).toBeGreaterThan(1)
  expect(result.used).toBeLessThan(256)
  expect(globalThis.fetch).not.toHaveBeenCalled()
}, 240000)

it.each(['coding', 'research', 'document', 'file-organization', 'browser-fixture', 'multi-tool'])('continues necessary discovery for %s without a progress-review detour', async category => {
  const result = await scenario({ rounds: 20, category })
  expect(globalState(result.runtime).taskOutcome.status).toBe('accepted')
  expect(result.reads).toBe(20); expect(result.writes).toBe(1)
  expect(result.calls.some(k => k.startsWith('progress-review'))).toBe(false)
}, 20000)

it('uses continuous execution for an obsolete caller label as well as the default', async () => {
  for (const version of ['56', '57'] as const) {
    const result = await scenario({ rounds: 20, version })
    expect(result.reads).toBe(20); expect(result.writes).toBe(1)
    expect(result.calls.some(key => key.startsWith('progress-review'))).toBe(false)
    expect(globalState(result.runtime).taskOutcome.status).toBe('accepted')
  }
})

it('repairs an invalid summary twice without accepting or executing its proposals', async () => {
  const result = await scenario({ rounds: 30, summariesInvalid: 2 })
  expect(globalState(result.runtime).taskOutcome.status).toBe('accepted')
  expect(result.runtime.state.events.filter(e => e.type === 'lane.trace' && JSON.stringify(e.data).includes('context.compaction_retry')).length).toBeLessThanOrEqual(2)
  expect(result.writes).toBe(1)
}, 20000)

it('gives repeated unchanged tools one 4-round recovery window and stops by eight repeats', async () => {
  let calls = 0
  const program = defineLaneProgram({ id: 'stall', version: '1' }, b => b.addReActLoopStep('work', {
    instruction: 'Use settled evidence', maxTurns: 40, continuousExecution: true, onFinish: () => ({ complete: {} }),
  }))
  const runtime = new PulseRuntime({ effectExecutor: async e => e.kind === 'tool' ? { value: { path: 'same', offset: 0, hash: 'unchanged', content: 'same' } } : (calls++, { value: { finishReason: 'tool_calls', toolCalls: [{ name: 'fs.read', input: { path: 'same' } }] } }) })
  expect(await runtime.start(runtime.createAgent('inspect', program).agentId).outcome()).toMatchObject({ status: 'failed', error: { code: 'NO_PROGRESS' } })
  expect(calls).toBe(9)
})

it('persists the current Host policy with isolated mock configuration', async () => {
  const dir = await directory()
  const host = new LocalHost({ cwd: dir, dataDir: join(dir, 'data'), taskController: true, taskControllerPolicy: 'continuous', approvalMode: 'auto', provider: { provider: 'mock' }, qualityReviewEnabled: false, mockParallelPlan: { tasks: [{ id: 'hello', kind: 'analyze', goal: 'Say hello', check: 'Response provided', criterionIds: ['criterion-1'], dependsOn: [] }] }, jarvis: { enabled: false } })
  await host.init()
  const conversation = await host.createConversation(), run = await host.sendMessage(conversation.id, { text: 'Say hello' })
  await run.outcome()
  const input = JSON.parse(await readFile(join(dir, 'data', 'conversations', conversation.id, 'runs', run.id, 'input.json'), 'utf8'))
  expect(input).toMatchObject({ controllerVersion: '61', taskControllerPolicy: 'continuous', provider: 'mock' })
  await host.close()
  expect(buildTaskControllerProgram({ system: '', toolNames: [], approvalMode: 'auto', maxTurns: 10 }).version).toBe('60')
  expect(() => new LocalHost({ taskControllerPolicy: 'invalid' as any })).toThrow('INVALID_TASK_CONTROLLER_POLICY')
})

// Explicit soak mode uses the same controller fixture and the same assertions on
// each admission. Release each trial before taking the next memory sample.
if (process.env.PULSE_OFFLINE_SOAK === '2h') it('sustains isolated controller work for two hours',async()=>{
  const began=performance.now()
  let trials=0, peak=0
  do {
    const run=await scenario({rounds:100,version:'58',contextProtocolVersion:2,pause:trials%2===1})
    expect(run.outcome.status).toBe('succeeded')
    expect(globalState(run.runtime).taskOutcome.status).toBe('accepted')
    expect(run.used).toBe(run.modelCalls)
    expect(run.reads).toBe(100)
    expect(run.writes).toBe(1)
    expect(run.summaries).toBeGreaterThan(1)
    expect(globalThis.fetch).not.toHaveBeenCalled()
    await Promise.all(sessions.splice(0).map(s=>s.outcome()))
    await Promise.allSettled([...executions])
    expect(executions.size).toBe(0)
    await Promise.all(directories.splice(0).map(p=>rm(p,{recursive:true,force:true})))
    const mem=process.memoryUsage()
    peak=Math.max(peak,mem.rss)
    console.info('SOAK_SAMPLE',JSON.stringify({trial:++trials,elapsed:performance.now()-began,rss:mem.rss,heap:mem.heapUsed,external:mem.external,cpu:process.cpuUsage(),effects:run.runtime.state.effects.size,peak,used:run.used,summaries:run.summaries,resources:process.getActiveResourcesInfo().length}))
  }while(performance.now()-began<7200000)
  expect(trials).toBeGreaterThan(1)
},7500000)

it('retains all 300 unique observations on one v58 task with incremental context', async()=>{
  const run=await scenario({rounds:300,version:'58',contextProtocolVersion:2,batchSize:3})
  expect(run.outcome.status).toBe('succeeded')
  expect(globalState(run.runtime).taskOutcome.status).toBe('accepted')
  expect(run.writes).toBe(1)
  expect(run.reads).toBe(300)
  const paths=[...run.runtime.state.effects.values()].flatMap(e=>{
    const arg=e.input as {name?:string;arguments?:{path?:string}}
    const path=arg.arguments?.path
    return arg.name==='fs.read'&&path?.startsWith('fixtures/')&&e.outcome?.status==='succeeded'?[path]:[]
  })
  expect(new Set(paths).size).toBe(300)
  const readbacks = [...run.runtime.state.effects.values()].filter(e => {
    const input = e.input as { name?: string; arguments?: { path?: string } }
    return input.name === 'fs.read' && input.arguments?.path === 'result.txt' && e.outcome?.status === 'succeeded'
  })
  expect(readbacks).toHaveLength(1)
  expect(run.summaries).toBeGreaterThan(1)
  expect(run.used).toBeLessThanOrEqual(256)
  expect(run.used).toBe(run.modelCalls)
},240000)

it('continues a real read batch in one attempt without verifying interim reports', async () => {
  const run = await scenario({rounds:12,batchSize:3,partialReports:true,version:'58',contextProtocolVersion:2})
  const state = globalState(run.runtime)
  expect(state.taskOutcome.status).toBe('accepted')
  expect(run.reads).toBe(12)
  expect(run.writes).toBe(1)
  expect(run.reviews).toBe(2)
  expect(state.taskController.tasks[0].batchReadCount).toBe(9)
  expect(state.taskController.tasks[0].attempts).toBe(1)
})
