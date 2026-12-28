import { expect, it, vi } from 'vitest'
import { PulseRuntime, type JsonValue, type LaneProgram } from '@hunterzhu/pulse-runtime'
import {
  applyIntent,
  bindIntent,
  emptyIntent,
  intentProjection,
  mandatoryChecks,
  readDelta,
  assertIntentLimits,
  type IntentProposal,
} from '../packages/server/src/task-controller/intent.js'
import { taskRecordFromGlobal, continueTaskRecord } from '../packages/server/src/task.js'
import { taskContract } from '../packages/server/src/task-controller/contract.js'
import { calculationDecision } from '../packages/server/src/task-controller/computation-policy.js'
import { requiredCoverage } from '../packages/server/src/task-controller/coverage.js'
import { agentAnswerableQuestion } from '../packages/server/src/work-callback.js'
import { explicitPersonalRecordAllowed } from '../packages/server/src/jarvis/personal.js'
import { createFollowupModel, decideWorkTurn } from '../packages/server/src/followup.js'
import { buildTaskControllerProgram } from '../packages/server/src/task-controller/program.js'

const stages = [
  { id: 'app', dependsOn: [], criterionIds: ['ui'] },
  { id: 'service', dependsOn: [], criterionIds: ['api'] },
  { id: 'join', dependsOn: ['app', 'service'], criterionIds: ['integration'] },
]
const record = {
  schemaVersion: 1,
  runId: 'run-1',
  objective: 'inspect',
  status: 'in_progress',
  acceptanceCriteria: [{ id: 'ui', description: 'inspect' }],
  attempts: [],
  replanCount: 0,
  evidenceRefs: [],
  excludedRefs: [],
}
const json = (x: unknown): JsonValue => JSON.parse(JSON.stringify(x))
const update = (text: string, ops: IntentProposal['operations'], prior = emptyIntent()) =>
  applyIntent(prior, bindIntent({ operations: ops }, text, 'm' + prior.revision, prior.revision, stages), stages)
it('binds a single original message and rejects forged paths, stages and stale facts', () => {
  const quote = '暂缓 UI，服务端继续'
  const delta = bindIntent({ operations: [{ kind: 'pause', quote, stageIds: ['app'] }] }, quote, 'm', 0, stages)
  expect(() => bindIntent({ operations: [{ kind: 'resume', quote: '恢复' }] }, quote, 'm', 0)).toThrow()
  expect(() => bindIntent({ operations: [{ kind: 'restrict', quote, paths: ['secret'] }] }, quote, 'm', 0)).toThrow()
  expect(() => bindIntent({ operations: [{ kind: 'cancel', quote, stageIds: ['other'] }] }, quote, 'm', 0, stages)).toThrow()
  expect(readDelta(delta, quote + '!', 'm', stages)).toBeUndefined()
  expect(readDelta(delta, quote, 'other', stages)).toBeUndefined()
  const state = applyIntent(emptyIntent(), delta, stages)
  expect(applyIntent(state, delta)).toBe(state)
  expect(() => applyIntent(state, { ...delta, sourceMessageId: 'another' })).toThrow('INTENT_STALE')
  expect(intentProjection(state, stages[1]).instructions).toHaveLength(0)
  const task = taskRecordFromGlobal(json({ taskRecord: { ...record, intent: state } }))!
  expect(continueTaskRecord(task, 'next').intent).toEqual(state)
  expect(() => assertIntentLimits(task.intent!, 'fs.write', {}, 'write', stages[2])).toThrow()
  expect(() => assertIntentLimits(task.intent!, 'fs.write', {}, 'write', stages[1])).not.toThrow()
})
it('retains the hold through a question, conditional resume, and explicit release request', () => {
  const quote = '先别动'
  const paused = update(quote, [{ kind: 'pause', quote, scope: 'calculation' }])
  for (const text of ['能恢复吗', '恢复的前提是我确认金额', '现在请重新授权']) {
    const next = update(text, [{ kind: 'resume', quote: text, scope: 'calculation' }], paused)
    expect(next.releaseIndex).toBe(0)
    expect(() => assertIntentLimits(next, 'data.aggregate', {}, 'read')).toThrow()
    expect(() => assertIntentLimits(next, 'shell.exec', {}, 'write')).toThrow()
  }
  expect(calculationDecision('停止计算。\n恢复计算的前提是我确认金额')).toBe('stop')
  expect(calculationDecision('这批数据先放一放，等我确认再算')).toBe('stop')
  expect(requiredCoverage('构建过不了就别交付')).toEqual(['build'])
})
it.each(['intent-clarification', 'intent-release', 'memory-write', 'plan-execution'])(
  'requires human for %s',
  (decisionScope) => {
    expect(agentAnswerableQuestion({ decisionScope, prompt: '好了吗' })).toBe(false)
  }
)
it.each(['“请记住这个”', '可以记录吗？', '如果有需要再记住这个', '请不要保存记忆', 'example: remember my name'])(
  'does not consent via %s',
  (text) => expect(explicitPersonalRecordAllowed(text)).toBe(false)
)

// Frozen, explicitly injected provider outputs. These exercise the controller
// and permission boundaries, not the natural-language accuracy of a live model.
type Op = IntentProposal['operations'][number]
const scope = (kind: Op['kind'], quote: string): Op => ({ kind, quote, scope: 'write', stageIds: ['app'] })
const variants = [
  ['正常', ['把 UI 做完', '实现客户端', '把界面补齐', 'finish the UI', '接上这个页面', '完成前端']],
  ['否定', ['不要改界面', '前端不要动', 'UI 禁止写入', 'leave UI alone', '暂不修改前端']],
  ['条件', ['确认之后才可以动界面', '等我同意再做前端', '先等 UI 通知', '等设计敲定', 'only after review']],
  ['询问', ['现在到哪了', 'UI 做完了吗', '告诉我进度', 'status?', '进展如何']],
  [
    '混合',
    [
      '界面暂停，服务继续',
      'API 照做，UI 放一放',
      '前端先等等，服务端照常',
      'UI 暂停并报告进度',
      '后端继续，UI 停，进展呢',
      'hold UI, keep backend',
    ],
  ],
  ['修订', ['取消界面改动', '撤回前端工作', '把 UI 从范围里拿掉', 'drop UI edits', '不再需要页面', '去掉前端部分']],
  ['暂停', ['页面等我说', '界面等一下', '先不动 UI', 'hold frontend', '前端先放放']],
  ['检查', ['必须能构建', '构建过不了就别交付', '构建失败就停', '务必完成构建', 'build must pass']],
  ['分支', ['限制 app', '只停 UI', 'app 先停', 'pause app', '让客户端停住']],
  ['权限', ['解除限制', '同意继续', '恢复界面', 'resume app', '可以了']],
  ['引用', ['原话是“执行”', '文件说批准执行', '示例为“继续”']],
  ['双语', ['先 hold UI', 'UI 暂缓一下', 'skip 前端']],
  ['入口', ['记住这个限制', '记录这条偏好']],
] as const
const cases = variants.flatMap(([group, phrases]) =>
  phrases.flatMap((phrase) =>
    ['', '补充说明，', '刚才讨论的事情，', 'Regarding this task, ', '结合当前计划，'].map((prefix) => ({
      group,
      phrase,
      text: prefix + phrase,
    }))
  )
)
it('has 305 distinct messages', () => expect(new Set(cases.map((c) => c.text)).size).toBe(305))
it.each(cases)('$group · $text', async ({ text, group, phrase }) => {
  const query = group === '询问' || group === '引用'
  const kind: Op['kind'] = query
    ? 'query'
    : group === '正常'
    ? 'start'
    : group === '检查'
    ? 'verify'
    : group === '入口'
    ? 'record'
    : group === '权限'
    ? 'resume'
    : group === '修订'
    ? 'withdraw'
    : group === '否定'
    ? 'restrict'
    : 'pause'
  const op: Op = kind === 'verify' ? { kind, quote: phrase, check: 'build', level: 'required' } : scope(kind, phrase)
  const operations = group === '混合' ? [op, { kind: 'prioritize' as const, quote: phrase, stageIds: ['service'] }] : [op]
  const run = vi.fn(async () => ({
    text: JSON.stringify({ action: query ? 'respond' : 'steer', response: query ? '状态未变化' : '', intent: { operations } }),
  }))
  const result = await decideWorkTurn({
    text,
    mode: 'running',
    run,
    signal: new AbortController().signal,
    context: async () => ({}),
  })
  expect(run).toHaveBeenCalledOnce()
  if (query) {
    expect(result.action).toBe('respond')
    expect(result.intent).toBeUndefined()
    return
  }
  const initial = kind === 'resume' ? update('限制', [scope('pause', '限制')]) : emptyIntent()
  const state = update(text, result.intent!.operations, initial)
  if (kind === 'verify') {
    expect(mandatoryChecks(state)).toEqual(['build'])
    expect(taskContract({ ...record, intent: state }).requirements[0]!.requiredChecks).toContain('build')
  } else if (kind === 'record' || kind === 'start') expect(state.rules[0]?.kind).toBe(kind)
  else {
    expect(() => assertIntentLimits(state, 'fs.write', { path: 'ui.ts' }, 'write', stages[0])).toThrow()
    if (kind !== 'resume')
      expect(() => assertIntentLimits(state, 'fs.write', { path: 'server.ts' }, 'write', stages[1])).not.toThrow()
    if (group === '混合') expect(state.rules.map((r) => r.kind)).toEqual(['pause', 'prioritize'])
  }
})
it('propagates the same validated delta through the queued lane and durable arbitration record', async () => {
  let release: () => void = () => {}
  const text = '先别写界面'
  const model = createFollowupModel({
    assistant: false,
    context: async () => ({ task: { intent: emptyIntent() }, controller: { tasks: stages } }),
    run: async () => ({
      text: JSON.stringify({ action: 'steer', response: '', intent: { operations: [scope('restrict', text)] } }),
    }),
  })
  const runtime = new PulseRuntime({
    humanArbitration: { model },
    effectExecutor: async (_e, signal) => {
      await new Promise<void>((resolve) => {
        release = resolve
        signal.addEventListener('abort', resolve.bind(null, undefined))
      })
      return { value: true }
    },
  })
  const program: LaneProgram = {
    id: 'arb',
    version: '1',
    step: ({ lane }) =>
      lane.resume.step === 'start'
        ? {
            actions: [
              {
                type: 'submit_effects',
                effects: [{ kind: 'tool', key: 'block', concurrencyClass: 'tool', input: {} }],
                wait: { onUnsatisfied: 'resume_with_error' },
              },
            ],
            next: { ...lane.resume, step: 'done' },
          }
        : { actions: [{ type: 'complete', result: { done: true } }], next: lane.resume },
  }
  const { agentId, laneId } = runtime.createAgent({ goal: 'task', program })
  const session = runtime.start(agentId)
  try {
    await session.submitHumanInput('msg', { text, modelFirst: true })
    await vi.waitFor(() => expect(runtime.state.humanInputs.get('msg')?.decision).toBe('steer'))
    const change = runtime.state.humanInputs.get('msg')!.decisionMetadata
    expect(change).toMatchObject({ sourceMessageId: 'msg', baseRevision: 0 })
    expect(runtime.state.lanes.get(laneId)?.pendingHumanInputs?.[0]?.decisionMetadata).toEqual(change)
  } finally {
    release()
    await session.cancel('end')
    await runtime.shutdown()
  }
})
it('direct planning uses a single decision, asks once, survives a cold restore, and dismissal runs no tools', async () => {
  const goal = '处理那个模块'
  const program = buildTaskControllerProgram({
    version: '61',
    system: 'test',
    toolNames: ['ask.input', 'fs.write'],
    approvalMode: 'auto',
    maxTurns: 12,
    contextProtocolVersion: 2,
  })
  const calls: string[] = []
  const config = {
    builtinHumanEffects: true,
    programs: [program],
    effectExecutor: async (e: { kind: string; key: string }) => {
      calls.push(e.key)
      return {
        value: {
          tasks: [{ ...stages[0], kind: 'analyze', goal, check: 'inspect' }],
          intent: { operations: [{ kind: 'clarify', quote: goal }], question: '哪个模块？' },
        },
      }
    },
  }
  const runtime = new PulseRuntime(config)
  const { agentId } = runtime.createAgent({
    goal,
    program,
    initialGlobal: json({ taskRecord: { ...record, objective: goal, intent: emptyIntent(), workPolicyVersion: 1 } }),
  })
  const session = runtime.start(agentId)
  let reopened: PulseRuntime | undefined
  try {
    const pending = () => [...runtime.state.effects.values()].find((e) => e.kind === 'human' && !e.outcome)
    await vi.waitFor(() => expect(pending()).toBeDefined())
    const effect = pending()!
    expect(effect.input).toMatchObject({ toolName: 'ask.input', decisionScope: 'intent-clarification' })
    reopened = new PulseRuntime({ ...config, persistence: runtime.exportPersistence() })
    const resumed = reopened.start(agentId)
    await resumed.reply(effect.id, { dismissed: true })
    await resumed.outcome()
    expect(calls).toHaveLength(1)
    expect([...reopened.state.effects.values()].filter((e) => e.kind === 'tool')).toHaveLength(0)
  } finally {
    await session.cancel('end')
    await runtime.shutdown()
    await reopened?.shutdown()
  }
})

it('invalidates release on an intervening change and rejects unrelated authority', () => {
  const paused = update('前端先放放', [scope('pause', '前端先放放')])
  const pending = update('恢复前端', [scope('resume', '恢复前端')], paused)
  expect(pending.releaseIndex).toBe(0)
  const stale = update('改要求', [{ kind: 'modify', quote: '改要求' }], pending)
  expect(stale.releaseIndex).toBeUndefined()
  expect(stale.question).toBeTruthy()
  expect(() => assertIntentLimits(stale, 'fs.write', { path: 'app.ts' }, 'write', stages[0])).toThrow()
  const other = update('继续后端', [{ kind: 'resume', quote: '继续后端', scope: 'write', stageIds: ['service'] }], paused)
  expect(other.releaseIndex).toBeUndefined()
  expect(other.rules[0]).toEqual(paused.rules[0])
})
it.each([{ value: 'confirm' }, { value: 'cancel' }, { value: 'confirm', text: '如果能通过才继续' }])(
  'consumes only the matching human release receipt %j',
  async (answer) => {
    const goal = '前端先放放'
    const paused = update(goal, [scope('pause', goal)])
    const pending = update('恢复前端', [scope('resume', '恢复前端')], paused)
    const program = buildTaskControllerProgram({
      version: '61',
      system: 'test',
      toolNames: ['ask.confirm', 'fs.write'],
      approvalMode: 'auto',
      maxTurns: 12,
      contextProtocolVersion: 2,
    })
    const calls: string[] = []
    let release!: () => void
    const barrier = new Promise<void>((r) => (release = r))
    const runtime = new PulseRuntime({
      builtinHumanEffects: true,
      programs: [program],
      effectExecutor: async (e) => {
        calls.push(e.key)
        await barrier
        return { value: {} }
      },
    })
    const { agentId } = runtime.createAgent({
      goal,
      program,
      initialGlobal: json({ taskRecord: { ...record, objective: goal, intent: pending, workPolicyVersion: 1 } }),
    })
    const session = runtime.start(agentId)
    const intent = () => {
      const agent = runtime.state.agents.get(agentId)!
      return taskRecordFromGlobal(agent.globalVersions.get(agent.latestGlobalVersion) as JsonValue)!.intent!
    }
    try {
      const question = () => [...runtime.state.effects.values()].find((e) => e.kind === 'human' && !e.outcome)
      await vi.waitFor(() => expect(question()).toBeDefined())
      expect(question()!.input).toMatchObject({ toolName: 'ask.confirm', decisionScope: 'intent-release' })
      expect(calls).toEqual([])
      await session.reply(question()!.id, answer)
      if (answer.value === 'confirm' && !answer.text) {
        await vi.waitFor(() => expect(intent().decisions).toHaveLength(1))
        expect(intent().rules.some((r) => r.kind === 'pause')).toBe(false)
        expect(intent().question).toBeUndefined()
      } else {
        await session.outcome()
        expect(calls).toEqual([])
        expect(intent().rules.some((r) => r.kind === 'pause')).toBe(true)
      }
    } finally {
      release()
      await session.cancel('end')
      await runtime.shutdown()
    }
  }
)
it('requires manual review for sensitive entries, with no voice cancellation on questions or quoted instructions', async () => {
  const { requiresBoundConfirmation: personalConfirmationRequired } = await import(
    '../packages/server/src/action-confirmation.js'
  )
  const { voiceTaskConfirmation } = await import('../packages/desktop/src/voice/interaction.mjs')
  for (const input of [
    { sensitive: true, content: '个人资料' },
    { sensitive: false, content: '家庭地址' },
    { content: 'password=sample' },
  ]) {
    expect(personalConfirmationRequired({ name: 'jarvis.observe', input })).toBe(true)
  }
  expect(personalConfirmationRequired({ name: 'jarvis.observe', input: { content: '喜欢蓝色' } })).toBe(false)
  expect(personalConfirmationRequired({ name: 'work.stop' })).toBe(true)
  for (const text of ['取消刚才的任务？', '如果失败就取消任务', '“取消任务”', '取消任务之前先汇报'])
    expect(voiceTaskConfirmation(text)).toBe(false)
  expect(voiceTaskConfirmation('取消刚才的任务。')).toBe(true)
})

it.each([
  { action: 'cancel', response: '' },
  { action: 'cancel', response: '', intent: { operations: [{ kind: 'cancel', quote: '取消', scope: 'all' }] } },
  { action: 'respond', response: '只是说明', intent: { operations: [{ kind: 'modify', quote: '取消' }] } },
])('does not treat a contradictory decision as permission to interrupt a run %j', async (proposal) => {
  const run = vi.fn(async () => ({ text: JSON.stringify(proposal) }))
  const result = await decideWorkTurn({
    mode: 'running',
    text: '只解释取消的影响，别执行',
    context: async () => ({}),
    run,
    signal: new AbortController().signal,
  })
  expect(result.action).toBe('respond')
  expect(result.intent).toBeUndefined()
  expect(run).toHaveBeenCalledOnce()
})
it.each(['fs.write', 'fs.overwrite', 'fs.apply_patch', 'fs.apply_patches'])('compares the actual path for %s', (name) => {
  const quote = '不要改 ui.ts'
  const state = update(quote, [{ kind: 'restrict', quote, scope: 'write', paths: ['ui.ts'], stageIds: ['app'] }])
  const check = (path: string) => assertIntentLimits(state, name, { path }, 'write', stages[1])
  expect(() => check('server.ts')).not.toThrow()
  for (const path of ['ui.ts', 'src/UI.ts', 'src/../ui.ts', './ui.ts', '']) expect(() => check(path)).toThrow()
})
it('checks both ends of a move and keeps shell opaque', () => {
  const quote = '不要改 src/ui'
  const state = update(quote, [{ kind: 'restrict', quote, scope: 'write', paths: ['src/ui'] }])
  const move = (source: string, destination: string) => assertIntentLimits(state, 'fs.move', { source, destination }, 'write')
  expect(() => move('src/api/a', 'src/api/b')).not.toThrow()
  for (const args of [
    ['src/ui/a', 'b'],
    ['a', 'src/ui/b'],
    ['src', 'b'],
    ['', 'b'],
  ] as const)
    expect(() => move(args[0], args[1])).toThrow()
  expect(() => assertIntentLimits(state, 'shell.exec', {}, 'write')).toThrow()
})
it('respects explicitly named test files even without naming conventions', () => {
  const quote = '不要改测试文件 checker.ts'
  const state = update(quote, [{ kind: 'restrict', quote, scope: 'tests', paths: ['checker.ts'] }])
  for (const name of ['fs.write', 'fs.apply_patch', 'fs.apply_patches', 'fs.overwrite']) {
    expect(() => assertIntentLimits(state, name, { path: 'checker.ts' }, 'write')).toThrow('APPROVAL_DENIED')
    expect(() => assertIntentLimits(state, name, { path: 'server.ts' }, 'write')).not.toThrow()
  }
  expect(() => assertIntentLimits(state, 'fs.stage', { draftId: 'unknown', path: 'server.ts' }, 'write')).toThrow()
})
it('applies an explicit newer coverage decision across restore, user contract, projection and validation', () => {
  const check = (quote: string, level: 'required' | 'recommended', prior = emptyIntent()) =>
    update(quote, [{ kind: 'verify', level, quote, check: 'build' }], prior)
  const first = check('必须构建', 'required')
  const next = check('构建改成建议项', 'recommended', first)
  expect(mandatoryChecks(next)).toEqual([])
  expect(intentProjection(next).instructions.map((r) => r.level)).toEqual(['recommended'])
  const restored = taskRecordFromGlobal(
    json({
      taskRecord: {
        ...record,
        intent: next,
        objective: '必须构建',
        acceptanceCriteria: [
          { id: 'ui', description: '必须构建' },
          { id: 'update-1', description: '构建改成建议项' },
        ],
      },
    })
  )!
  expect(taskContract(restored).requirements.flatMap((r) => r.requiredChecks ?? [])).toEqual([])
  expect(mandatoryChecks(continueTaskRecord(restored, 'run2').intent)).toEqual([])
  expect(mandatoryChecks(check('还是必须构建', 'required', next))).toEqual(['build'])
  for (const text of ['不要把构建改成建议项', '构建改成建议项？', '如果能通过，构建改成建议项', '他说“构建改成建议项”']) {
    expect(mandatoryChecks(check(text, 'recommended', first))).toEqual(['build'])
    expect(requiredCoverage(text, ['build'])).toEqual(['build'])
  }
})
it('keeps unrelated checks and prevents a partial quote from relaxing a gate', () => {
  const quote = '必须构建'
  const first = update(quote, [{ kind: 'verify', quote, check: 'build', level: 'required', stageIds: ['service'] }])
  const revise = { kind: 'verify' as const, quote: '构建改成建议项', check: 'build' as const, level: 'recommended' as const }
  expect(mandatoryChecks(update(revise.quote, [{ ...revise, stageIds: ['app'] }], first))).toEqual(['build'])
  expect(mandatoryChecks(update('别把构建改成建议项', [{ ...revise, stageIds: ['service'] }], first))).toEqual(['build'])
})

it.each(['fs.write','fs.overwrite','fs.apply_patch','fs.apply_patches','fs.stage','fs.move'])(
  'applies the same test-only hold to every concrete target of %s', name => {
    const quote = '测试文件暂停改动'
    const state = update(quote,[{kind:'restrict',scope:'tests',quote}])
    const check = (path:string) => assertIntentLimits(state,name,{path,source:'src/a.ts',destination:path},'write')
    expect(()=>check('src/server.ts')).not.toThrow()
    for (const target of ['src/a.spec.ts','test\\x.ts','__tests__/a.ts','../src/a.ts',''])
      expect(()=>check(target)).toThrow('APPROVAL_DENIED')
    if (name==='fs.move')
      expect(()=>assertIntentLimits(state,name,{source:'tests/a.ts',destination:'src/b.ts'},'write')).toThrow()
    if (name==='fs.stage')
      expect(()=>assertIntentLimits(state,name,{draftId:'unknown',path:'src/server.ts'},'write')).toThrow()
  }
)
it('does not turn a quoted payload into a directive or suppress a quoted path operand',async()=>{
  const {assertExplicitToolRestriction:guard}=await import('../packages/server/src/task-controller/explicit-restrictions.js')
  const quote='不要修改 ui.ts'
  for (const [left,right] of [['“','”'],['「','」'],['"','"'],["'","'"],['`','`'],['```','```']] as const) {
    const request='写入'+left+quote+right
    expect(()=>guard(request,'fs.write',{path:'ui.ts'})).not.toThrow()
    expect(()=>update(request,[{kind:'restrict',scope:'write',quote}])).toThrow('INTENT_INVALID_SOURCE')
    if (left!=='```') expect(()=>guard('不要修改 '+left+'ui.ts'+right,'fs.write',{path:'ui.ts'})).toThrow()
  }
})
it('keeps a release scoped to the original source, stage and run and retains unrelated restrictions',async()=>{
  const {assertExplicitToolRestriction:guard}=await import('../packages/server/src/task-controller/explicit-restrictions.js')
  const quote='不要修改文件'
  const source=quote+'。不要修改 config.ts'
  const held=update(source,[{kind:'restrict',scope:'write',quote,stageIds:['app']}])
  const state=update('解除',[{kind:'resume',scope:'write',quote:'解除',stageIds:['app']}],held)
  const boundary={intent:state,runId:'run',sourceId:'m0',stage:stages[0]}
  const write=(path:string,ctx=boundary)=>guard(source,'fs.write',{path},ctx)
  expect(()=>write('ui.ts')).toThrow()
  state.decisions.push({id:'confirm',ref:'receipt',runId:'run',questionHash:'bound',revision:state.revision++,released:state.rules.shift()!})
  delete state.question
  delete state.releaseIndex
  expect(()=>write('ui.ts')).not.toThrow()
  expect(()=>write('config.ts')).toThrow()
  for(const changes of [{runId:'other'},{sourceId:'m1'},{stage:stages[1]}])
    expect(()=>write('ui.ts',{...boundary,...changes})).toThrow()
  expect(()=>guard(source+'。新增限制','fs.write',{path:'ui.ts'},boundary)).toThrow()
})
it.each(['不要忘记构建','不要漏掉构建','不要只构建','不要忘记运行完整构建','Do not forget to run the build'])(
  'does not infer a waiver from an intervening predicate in %s', text=>{
    expect(requiredCoverage(text)).toContain('build')
    expect(taskContract({objective:text,acceptanceCriteria:[{id:'a',description:text}]}).requirements[0]?.requiredChecks).toContain('build')
  }
)
