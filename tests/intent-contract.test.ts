import { it, expect } from 'vitest'
import { stageRequiresFileChange } from '../packages/server/src/task-controller/state.js'
import { acceptanceCriteriaFromObjective } from '../packages/server/src/task.js'
import { taskContract, stageObligations, namedPaths } from '../packages/server/src/task-controller/contract.js'
import { assertExplicitToolRestriction } from '../packages/server/src/task-controller/explicit-restrictions.js'
import { assertIntentLimits, bindIntent, applyIntent, emptyIntent } from '../packages/server/src/task-controller/intent.js'
import { verifyRequirement } from '../packages/server/src/task-controller/quality.js'
import { bindPlannedWorkspacePaths, resolveStageIntents } from '../packages/server/src/task-controller/stage-intent.js'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const contract = (objective: string) => taskContract({ objective, acceptanceCriteria: acceptanceCriteriaFromObjective(objective) })
const check = (text: string, path: string) => assertExplicitToolRestriction(text, 'fs.write', { path })

it('binds a stage whose declared output and check name the same authorized file', () => {
  const request='请并行处理两个独立分支，分别写 part-a.json 和 part-b.json。仅允许修改 part-a.json part-b.json。'
  const spec=contract(request)
  const criterion=spec.requirements.find(req=>req.actions.some(action=>namedPaths(action).includes('part-a.json')))!
  const branch={id:'a',goal:'计算 A 组的数值',check:'生成 part-a.json',criterionIds:[criterion.criterionId],dependsOn:[],
    scope:{reads:['inputs'],writes:['part-a.json']}}
  const context={runId:'scoped-outputs',intent:emptyIntent(),updates:[]}
  expect(resolveStageIntents([branch],request,spec,context)[0]?.kind).toBe('edit')
  expect(resolveStageIntents([{...branch,kind:'verify'}],request,spec,context)[0]?.kind).toBe('verify')
  expect(resolveStageIntents([{...branch,scope:{reads:['inputs'],writes:['unrelated.json']}}],request,spec,context)[0]?.kind).toBe('verify')
})

it.each(['中文目录/界面.ts', 'new ui.ts', 'résumé final.ts', '界面.ts', 'ui.ts'])(
  'binds a quoted filename as a single operand: %s',
  (path) => {
    const text = '只检查现有代码。不要创建 “' + path + '”'
    expect(() => check(text, path)).toThrow('USER_TOOL_RESTRICTION')
    expect(() => check(text, 'other.ts')).not.toThrow()
    const request = '创建 “' + path + '”'
    expect(namedPaths(request)).toEqual([path])
    const requirement = contract(request).requirements[0]
    expect(requirement?.outputs).toEqual([path])
    expect(requirement?.paths).toEqual([path])
    expect(() => check('只读 “' + path + '”', path)).toThrow()
    expect(() => check('只读“' + path + '”', path)).toThrow()
    expect(namedPaths('请创建“' + path + '”')).toEqual([path])
  }
)
it('keeps an exclusive output as a mandatory delivery even when the reviewer passes another file', () => {
  const text = '只创建 app.ts，不要创建或修改任何测试文件。'
  const req = contract(text).requirements[0]!
  expect(req.outputs).toEqual(['app.ts'])
  expect(verifyRequirement(req, { paths: new Map(), checks: [] }, false)?.status).toBe('unverifiable')
  expect(() => check(text, 'other.ts')).toThrow()
  expect(() => check(text, 'app.ts')).not.toThrow()
})

it('binds the destination of an object-first write to its unique producing stage', () => {
  const request = '将 config.ts 中的流转说明写入 flow.md。仅允许修改 flow.md。'
  const spec = contract(request)
  const requirement = spec.requirements[0]!
  expect(requirement.outputs).toEqual(['flow.md'])
  const writer = { id:'writing', goal:'记录配置的流转过程', check:'核对名称', criterionIds:[requirement.criterionId], dependsOn:[] }
  const review = { ...writer, id:'review', goal:'验证 flow.md 的内容', dependsOn:[writer.id] }
  const context = { intent:emptyIntent(), runId:'intent', updates:[], inferUnscopedOutputs:true }
  const stages = resolveStageIntents([writer, review], request, spec, context)
  expect(stages[0]).toMatchObject({ kind:'edit', scope:{ writes:['flow.md'] } })
  expect(stages[1]?.kind).toBe('verify')
  expect(stages[1]?.scope).toBeUndefined()
  const competing = resolveStageIntents([writer,{...writer,id:'other'},review], request, spec, context)
  expect(competing.every(stage => !stage.scope)).toBe(true)
  const explicitRead = resolveStageIntents([{...writer,scope:{reads:['config.ts'],writes:[]}},review], request, spec, context)
  expect(explicitRead[0]?.scope?.writes).toEqual([])
  expect(contract('将流转说明暂不写入 flow.md。').requirements[0]?.outputs).toEqual([])
})

it('binds root-style planner names to the exact relative deliverables while preserving branch ownership', () => {
  const goal = '请并行开发费用和收入两个独立分支，分别写 left.json 与 right.json。两个结果完成后生成 combined.json。仅允许修改 left.json right.json combined.json。'
  const [branches, merge] = acceptanceCriteriaFromObjective(goal)
  const root = join(tmpdir(),'planned-paths')
  const plan = [
    { id:'left',kind:'edit' as const,goal:'Summarize left',check:'Write left.json',deliverableId:'left',
      criterionIds:[branches!.id],dependsOn:[],scope:{reads:['/source/input.json'],writes:['/left.json']} },
    { id:'right',kind:'edit' as const,goal:'Summarize right',check:'Write right.json',deliverableId:'right',
      criterionIds:[branches!.id],dependsOn:[],scope:{reads:[],writes:['/right.json']} },
    { id:'integrate',kind:'edit' as const,goal:'Merge outputs',check:'Write combined.json',deliverableId:'combined',
      criterionIds:[merge!.id],dependsOn:['left','right'],scope:{reads:['/left.json',join(root,'right.json')],writes:['/combined.json']} },
  ]
  const proposed = bindPlannedWorkspacePaths(plan,goal,[root],true)
  expect(proposed.map(t => [t.id,t.scope?.writes,t.dependsOn])).toEqual([
    ['left',['left.json'],[]],['right',['right.json'],[]],['integrate',['combined.json'],['left','right']],
  ])
  expect(proposed[0]?.scope?.reads).toEqual(['/source/input.json'])
  expect(proposed[2]?.scope?.reads).toEqual(['left.json','right.json'])
  const ctx = {intent:emptyIntent(),runId:'intent',updates:[],workspaceRoots:[root]}
  expect(resolveStageIntents(proposed,goal,contract(goal),ctx).every(t=>t.kind==='edit')).toBe(true)
  expect(bindPlannedWorkspacePaths(plan,goal,[root],false)[0]?.scope?.writes).toEqual(['/left.json'])
  expect(bindPlannedWorkspacePaths(plan,goal+'不要修改 left.json。',[root],true)[0]?.scope?.writes).toEqual(['/left.json'])
  expect(bindPlannedWorkspacePaths(plan,goal+' `/left.json` 是外部示例。',[root],true)[0]?.scope?.writes).toEqual(['/left.json'])
  if (process.platform !== 'win32') expect(() => assertExplicitToolRestriction(goal,'fs.write',{path:'/left.json'},undefined,[root])).toThrow()
})
it('applies test discovery conventions at both move endpoints', () => {
  const quote = '不要修改测试文件'
  const intent = applyIntent(emptyIntent(), bindIntent({ operations: [{ kind: 'restrict', scope: 'tests', quote }] }, quote, 'm', 0))
  for (const file of ['tests/a.ts', 'testcalc.py', 'src/TestCalc.py', 'src/a.spec.ts']) {
    expect(() => assertIntentLimits(intent, 'fs.move', { source: 'src/app.ts', destination: file }, 'write')).toThrow()
    expect(() => assertIntentLimits(intent, 'fs.overwrite', { path: file }, 'write')).toThrow()
  }
})
it.each(['交付前一定要构建成功', 'A successful build is mandatory.', '请重新构建并验证', '构建不是可选项，必须做'])(
  'keeps an unresolved build obligation: %s',
  (text) => {
    expect(contract(text).requirements[0]?.requiredChecks).toContain('build')
  }
)
it.each(['这次不要做构建', '文档中举例说明 `npm run build` 即可，无须执行命令', '把以下内容写入 ui.ts：“第一条。必须构建。第二条。”'])(
  'does not manufacture an obligation: %s',
  (text) => {
    expect(contract(text).requirements.flatMap((r) => r.requiredChecks ?? [])).toEqual([])
  }
)
it('retains literal offsets and sentence boundaries when compiling a checklist', () => {
  const text = '请写入 ui.ts：“第一条。不要修改文件。第二条。”。然后检查。'
  const criteria = acceptanceCriteriaFromObjective(text)
  expect(criteria).toHaveLength(2)
  for (const c of criteria) expect(text.slice(c.source!.start, c.source!.end)).toBe(c.description)
})

it('retains a multiline quotation as one data span with no active obligations', () => {
  const task = contract('创建 ui.ts，内容是“第一段。\n不要修改文件。\n必须构建。”')
  expect(task.requirements).toHaveLength(1)
  expect(task.requirements[0]?.requiredChecks).toBeUndefined()
})
it('never offers a release based on a suffix of another target', () => {
  const hold = '先不要修改 ui.ts'
  const pending = applyIntent(
    emptyIntent(),
    bindIntent({ operations: [{ kind: 'restrict', scope: 'write', quote: hold }] }, hold, 'm', 0)
  )
  const quote = '继续创建 notui.ts'
  const next = applyIntent(pending, bindIntent({ operations: [{ kind: 'resume', scope: 'write', quote }] }, quote, 'a', 1))
  expect(next.releaseIndex).toBeUndefined()
  expect(() => bindIntent({ operations: [{ kind: 'resume', scope: 'write', quote, paths: ['ui.ts'] }] }, quote, 'a', 1)).toThrow(
    'INTENT_INVALID_SOURCE_OR_TARGET'
  )
  expect(next.rules[0]?.paths).toEqual(['ui.ts'])
})

it('projects checks to their owner while preserving optional gaps and final verification', () => {
  const task = contract('创建 ui.ts。请重新构建并验证。')
  const create = stageObligations(task, { id: 'create', criterionIds: ['criterion-1'] })
  const build = stageObligations(task, { id: 'build', criterionIds: ['criterion-2'] })
  expect(create.missing(['build'])).toBeUndefined()
  expect(create.local(['build', 'browser'])).toEqual(['browser'])
  expect(build.missing(['build'])).toBe('build')
  expect(task.requirements[1]?.requiredChecks).toEqual(['build'])
})

it.each(['只检查构建日志', '修复构建脚本', '阅读 build.ts。', '解释构建过程'])(
  'does not require running the object of another action: %s',
  (text) => {
    expect(contract(text).requirements.flatMap((r) => r.requiredChecks ?? [])).toEqual([])
  }
)

it('distinguishes a symptom from a request to perform a fresh check', () => {
  expect(contract('构建和检查都出错了，调查原因。').requirements.flatMap((r) => r.requiredChecks ?? [])).toEqual([])
  expect(contract('构建和检查都出错了，请重新构建并验证。').requirements[0]?.requiredChecks).toEqual(['build'])
})
it('retains only the new owner after withdrawing and reinstating a requirement', () => {
  const objectives = ['必须构建', '构建改成建议项', '请重新构建并验证']
  const owner = (lines: string[]) =>
    taskContract({
      objective: lines[0]!,
      acceptanceCriteria: lines.map((description, i) => ({
        id: i ? 'update-' + i : 'a',
        description,
      })),
    })
      .requirements.filter((r) => r.requiredChecks?.includes('build'))
      .map((r) => r.criterionId)
  expect(owner(objectives)).toEqual(['update-2'])
  expect(owner(['必须构建', '“我没有授权” 构建改成建议项'])).toEqual(['a'])
})

it('binds a quoted command only to an execution verb outside the literal', () => {
  const example = contract('将 `运行 npm run build` 原样写入文档。')
  expect(example.requirements[0]?.commands).toEqual([])
  expect(example.requirements[0]?.requiredChecks).toBeUndefined()
  const requested = contract('运行 `npm run build`。')
  expect(requested.requirements[0]?.commands).toEqual(['npm run build'])
  expect(requested.requirements[0]?.requiredChecks).toEqual(['build'])
})

it.each(['“写入 output.md”', '「并修改 ui.ts」', '“运行测试 archive.ts”'])(
  'does not interpret a decoded file-shaped literal as a directive: %s', sample => {
    const goal = '检查日志，' + sample + ' 是原始内容'
    expect(stageRequiresFileChange(goal, '检查', 'edit', true, true, true, true, true)).toBe(false)
    const req = contract(goal).requirements[0]!
    expect(req.outputs).toEqual([])
    expect(req.behavior).toBeUndefined()
  }
)
it('retains an actual directive whose operand contains an apparent negative', () => {
  const goal = '创建 “不要修改文件.ts”'
  expect(stageRequiresFileChange(goal, '核对', 'edit', true, true, true, true, true)).toBe(true)
  expect(contract(goal).requirements[0]?.outputs).toEqual(['不要修改文件.ts'])
})
