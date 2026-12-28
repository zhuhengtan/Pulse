import { expect, it } from 'vitest'
import { PulseRuntime, type JsonValue } from '@hunterzhu/pulse-runtime'
import { buildTaskControllerProgram } from '../packages/server/src/task-controller/program.js'

async function runReview(options: { replyOnly?:boolean; untested?:'build'|'browser'; objective?:string; version?: '18' | '19'; verdict?: 'passed' | 'not_met' | 'unverifiable'; repeated?: boolean; changing?: boolean; reason?: string; exhausted?: boolean; frozen?: boolean } = {}) {
  let agentId = '', plans = 0, finals = 0, calls = 0
  // Repeated failures retry the same settled correction, rather than inventing
  // a new artifact/hash on each plan. Changing rationale alone is not progress.
  const correctionPath = () => `correction-${options.repeated || options.changing ? 2 : plans}.mjs`
  const writes: string[] = [], turns = new Map<string, number>()
  const program = buildTaskControllerProgram({ version: options.version ?? '19', system: 'offline fixture', approvalMode: 'auto', maxTurns: 96, toolNames: ['fs.write', 'fs.read', 'host.check'], modelBudgetView: () => ({ limit: 96, used: calls, workAllowed: calls < 92 && !(options.exhausted && finals > 0), verificationAllowed: calls < 94, finalAllowed: calls < 96 }) })
  const global = (): any => { const agent = runtime.state.agents.get(agentId)!; return agent.globalVersions.get(agent.latestGlobalVersion) }
  const runtime: PulseRuntime = new PulseRuntime({ effectExecutor: async effect => {
    if (effect.kind === 'tool') {
      const input = effect.input as any
      if (input.name === 'host.check') return { value: { checks: [{ id: 'reject-invalid', passed: writes.includes('correction-2.mjs'), detail: 'Validation must reject invalid input' }] } }
      if (input.name === 'fs.read') return { value: { path: 'module.mjs', content: 'export const validation = true', hash: 'hash-module.mjs', nextOffset: null } }
      const path = input.arguments.path as string
      writes.push(path)
      return { value: { path, hash: `hash-${path}`, changed: true } }
    }
    calls++
    if (effect.key?.startsWith('plan')) {
      plans++
      return { value: { tasks: [{ id: `delivery-${plans}`, kind: 'edit', goal: `Create ${plans === 1 ? 'module.mjs' : correctionPath()}`, check: 'File saved', dependsOn: [], criterionIds: ['c1'] }] } }
    }
    const lane = runtime.state.lanes.get(effect.ownerLaneId)!
    const state = (lane.context.state as any)?.taskControllerChain ?? global().taskController
    if (effect.key?.startsWith('verify-stage')) {
      const task = state.tasks.find((t: any) => t.id === state.activeId)
      return { value: { status: 'passed', evidenceRefs: task.evidenceRefs, note: 'Stage contribution verified', ...(options.untested?{untested:[options.untested]}:{}) } }
    }
    if (effect.key?.startsWith('verify-task')) {
      finals++
      const status = options.replyOnly && finals>1 ? 'passed' : options.verdict ?? (plans > 1 && !options.repeated && !options.changing ? 'passed' : 'not_met')
      return { value: { criteria: [{ criterionId: 'c1', status, evidenceRefs: state.tasks.flatMap((t: any) => t.evidenceRefs), rationale: options.reason ?? `Missing input validation${options.changing ? ` ${finals}` : ''}` }] } }
    }
    const taskId = (lane.resume.locals as any).taskControllerTaskId ?? state.activeId
    const turn = (turns.get(taskId) ?? 0) + 1; turns.set(taskId, turn)
    return { value: turn === 1 ? { finishReason: 'tool_calls', toolCalls: [{ name: plans > 1 && options.reason?.startsWith('EVIDENCE_CHANGED') ? 'fs.read' : 'fs.write', input: { path: plans === 1 || options.reason?.startsWith('EVIDENCE_CHANGED') ? 'module.mjs' : correctionPath(), content: 'export const validation = true\n' } }] } : { text: 'Stage done', finishReason: 'stop' } }
  } })
  const record: JsonValue = { schemaVersion: 1, runId: 'review', objective: options.objective??'Create module and reject invalid input', acceptanceCriteria: [{ id: 'c1', description: 'Invalid input is rejected' }], status: 'in_progress', replanCount: 0, attempts: [], evidenceRefs: [], excludedRefs: [], ...(options.frozen ? { acceptanceChecks: [{ id: 'validation', description: 'Caller-owned invalid-input check', criterionIds: ['c1'], toolName: 'host.check', input: {}, expectedChecks: ['reject-invalid'], covers: [] }] } : {}) }
  agentId = runtime.createAgent({ goal: 'Create module and reject invalid input', program, initialGlobal: { taskRecord: record } }).agentId
  try {
    const outcome = await runtime.start(agentId).outcome()
    expect(outcome.status, JSON.stringify(outcome)).toBe('succeeded')
    return { plans, finals, calls, writes, controller: global().taskController, outcome: global().taskOutcome }
  } finally { await runtime.shutdown() }
}

it('repairs a final unmet requirement without replaying the passed delivery', async () => {
  const result = await runReview()
  expect(result.outcome.status, JSON.stringify(result)).toBe('accepted')
  expect(result.plans).toBe(2)
  expect(result.controller.goalRecoveries).toBe(1)
  expect(result.outcome.replanCount).toBe(1)
  expect(result.writes).toEqual(['module.mjs', 'correction-2.mjs'])
  expect(result.controller.tasks[0]).toMatchObject({ id: 'delivery-1', status: 'passed', attempts: 1 })
})

it('runs an old caller label through the current recovery policy', async () => {
  const result = await runReview({ version: '18' })
  expect(result.outcome.status).toBe('accepted')
  expect(result.plans).toBe(2)
})

it.each([false, true])('stops repeated final failures on unchanged evidence (vary wording=%s)', async changing => {
  const result = await runReview(changing ? { changing: true } : { repeated: true })
  expect(result.outcome.status).toBe('incomplete')
  expect(result.outcome.criteria[0].status).toBe('not_met')
  expect(result.plans).toBe(3)
  expect(result.finals).toBe(3)
  expect(result.calls).toBe(15)
  expect(result.controller.goalRecoveries).toBe(2)
  expect(result.controller.budgetStopped).toBeUndefined()
  expect(result.controller.actualBudget).toMatchObject({ limit: 96, used: 15, workAllowed: true })
  expect(result.controller.reliability.cycles.c1.noProgress).toBe(2)
  expect(result.controller.reliability.cycles.c1.seen).toHaveLength(2)
  expect(result.controller.recoveryDecisions).toMatchObject({ 'replan-scope': 2, 'stop-no-progress': 1 })
  expect(result.writes).toEqual(['module.mjs', 'correction-2.mjs', 'correction-2.mjs'])
  expect(result.controller.recoveryAttempts.map((attempt: any) => attempt.failures[0].reason)).toEqual(
    [1, 2].map(i => changing ? `Missing input validation ${i}` : 'Missing input validation'))
})

it.each([
  { reason: 'APPROVAL_DENIED: choose another authorized operation' },
  { reason: 'EVIDENCE_CHANGED: original check is stale' },
])('diagnoses a failed method and completes through another approach: %j', async options => {
  const result = await runReview(options)
  expect(result.outcome.status).toBe('accepted')
  expect(result.plans).toBe(2)
  expect(result.controller.recoveryAttempts[0].failures.length).toBeGreaterThan(0)
})
it('retains unresolved verification while trying alternatives within the original budget', async () => {
  const result = await runReview({ verdict: 'unverifiable' })
  expect(result.outcome.status).not.toBe('accepted')
  expect(result.plans).toBeGreaterThan(1)
  expect(result.calls).toBeLessThanOrEqual(96)
})
it('preserves the exhausted budget without launching another plan', async () => {
  const result = await runReview({ exhausted: true })
  expect(result.outcome.status).toBe('incomplete')
  expect(result.plans).toBe(1)
})

it('repairs a failed frozen assertion even when the final model optimistically passes it', async () => {
  const result = await runReview({ frozen: true, verdict: 'passed' })
  expect(result.outcome.status, JSON.stringify(result)).toBe('accepted')
  expect(result.plans).toBe(2)
  expect(result.controller.acceptanceResults[0].status).toBe('passed')
})


it('repairs a missing explanation with the same evidence without planning or writing again', async () => {
  const r=await runReview({replyOnly:true,reason:'[missing_delivery] explain the invalid input policy'})
  expect(r.outcome.status).toBe('accepted')
  expect(r.finals).toBe(2)
  expect(r.plans).toBe(1)
  expect(r.writes).toEqual(['module.mjs'])
  expect(r.controller.recoveryDecisions['repair-answer']).toBe(1)
})

it('retains unavailable optional coverage but blocks missing required validation',async()=>{
  const ok=await runReview({untested:'build',verdict:'passed'})
  expect(ok.outcome.status).toBe('accepted')
  expect(ok.controller.tasks[0].untested).toEqual(['build'])
  const blocked=await runReview({untested:'build',verdict:'passed',objective:'Create module and run the build'})
  expect(blocked.outcome.status).not.toBe('accepted')
  expect(blocked.writes).toEqual(['module.mjs'])
  expect(blocked.plans).toBe(1)
})

it('stops on uncertainty rather than using a different writer',async()=>{
  const r=await runReview({reason:'[uncertain_effect] reconcile the original request'})
  expect(r.outcome.status).not.toBe('accepted')
  expect(r.plans).toBe(1)
  expect(r.writes).toEqual(['module.mjs'])
})
