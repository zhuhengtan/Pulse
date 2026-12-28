import { afterEach, expect, it } from 'vitest'
import { mkdtemp, realpath, writeFile, symlink, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WorkspacePages } from '../packages/server/src/workspace-pages.js'
import { ProjectIndex } from '../packages/server/src/project-index.js'
import {
  controllerReplanCount,
  changeKind,
  revisionScope,
  repairSet,
  recordRevision,
} from '../packages/server/src/task-controller/revision.js'
import { assertExplicitToolRestriction } from '../packages/server/src/task-controller/explicit-restrictions.js'
import { coordinateStages } from '../packages/server/src/task-controller/work-scope.js'
import type { ControlledTask } from '../packages/server/src/task-controller/state.js'
import { initialController, controllerFromGlobal } from '../packages/server/src/task-controller/state.js'
import { taskUsage } from '../packages/server/src/task-usage.js'
const dirs: string[] = []
async function create() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pulse-paged-')))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 5 })
})
it('resumes at the precise next line, scoped to query, root and owner', async () => {
  const root = await create(),
    other = await create()
  await writeFile(join(root, 'a.txt'), 'ok\n'.repeat(242))
  const pages = new WorkspacePages(),
    q = { path: '.', query: 'ok' }
  const one = await pages.page(root, q, 'lane')
  expect(one.reason).toBe('results')
  const next = { ...q, cursor: one.nextCursor }
  for (const [dir, scope, query] of [
    [root, 'other', 'ok'],
    [root, 'lane', 'no'],
    [other, 'lane', 'ok'],
  ] as const)
    await expect(pages.page(dir, { ...next, query }, scope)).rejects.toMatchObject({
      code: 'SEARCH_CURSOR_INVALID',
    })
  const two = await pages.page(root, next, 'lane')
  const three = await pages.page(root, { ...q, cursor: two.nextCursor }, 'lane')
  expect(three.nextCursor).toBeUndefined()
  expect([...one.matches, ...two.matches, ...three.matches].map((m) => m.line)).toEqual(
    Array.from({ length: 242 }, (_, i) => i + 1),
  )
  await writeFile(join(root, 'a.txt'), 'changed')
  await expect(pages.page(root, next, 'lane')).rejects.toMatchObject({ code: 'SEARCH_CURSOR_INVALID' })
})
it('paginates nested globs without duplicates and detects directory drift', async () => {
  const root = await create()
  await mkdir(join(root, 'src'))
  for (const name of ['a', 'b', 'c', 'x']) await writeFile(join(root, 'src', name + '.ts'), '')
  await writeFile(join(root, '.gitignore'), 'x.ts')
  const pages = new WorkspacePages(),
    q = { path: '.', pattern: '**/*.ts', limit: 2 }
  const one = await pages.page(root, q, 'scope')
  const two = await pages.page(root, { ...q, cursor: one.nextCursor }, 'scope')
  expect([...one.entries, ...two.entries].map((m) => m.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts'])
  await writeFile(join(root, '.gitignore'), 'c.ts')
  await expect(pages.page(root, { ...q, cursor: one.nextCursor }, 'scope')).rejects.toMatchObject({
    code: 'SEARCH_CURSOR_INVALID',
  })
  await writeFile(join(root, '.gitignore'), 'x.ts')
  await writeFile(join(root, 'src', 'z.ts'), '')
  await expect(pages.page(root, { ...q, cursor: one.nextCursor }, 'scope')).rejects.toThrow(/cursor/)
})
it('skips credentials, hidden inputs and external links and invalidates changed symbols', async () => {
  const root = await create(),
    project = new ProjectIndex()
  await writeFile(join(root, 'core.ts'), 'export function oldName(){}')
  await writeFile(join(root, 'core.test.ts'), "import {oldName} from './core.js'")
  await writeFile(join(root, 'secret.ts'), 'export const credential = 123')
  await writeFile(join(root, 'package.json'), '{"name":"foo","scripts":{"build":"never emit this script"}}')
  if (process.platform !== 'win32') await symlink(await create(), join(root, 'external'))
  const snapshot = await project.query('impact', root, 'core.ts', 'a')
  expect(snapshot).toMatchObject({
    partial: true,
    target: { symbols: ['oldName'] },
    tests: ['core.test.ts'],
    references: ['core.test.ts'],
  })
  expect(JSON.stringify(snapshot)).not.toContain('never emit')
  await writeFile(join(root, 'core.ts'), 'export function newName(){}')
  expect(await project.query('impact', root, 'core.ts', 'a')).toMatchObject({ target: { symbols: ['newName'] } })
  await expect(project.query('dependencies', root, 'secret.ts', 'a')).rejects.toThrow()
})
it('resolves scoped rules by priority and binds acknowledgement to a lane and current hash', async () => {
  const root = await create(),
    p = new ProjectIndex()
  await mkdir(join(root, 'pkg'))
  await writeFile(join(root, 'AGENTS.md'), 'root')
  await writeFile(join(root, 'pkg', 'AGENTS.md'), 'local')
  await writeFile(join(root, 'pkg', 'PULSE.md'), 'priority')
  const check = (lane: string) => p.rules(root, 'pkg/x.ts', lane, true)
  await expect(check('A')).rejects.toMatchObject({ code: 'PROJECT_RULES_REQUIRED' })
  expect((await p.rules(root, 'pkg/x.ts', 'A')).map((r) => r.text)).toEqual(['root', 'priority'])
  await check('A')
  await expect(check('B')).rejects.toThrow()
  await writeFile(join(root, 'pkg', 'PULSE.md'), 'changed')
  await expect(check('A')).rejects.toThrow()
})
const task = (id: string, dependsOn: string[] = []): ControlledTask => ({
  id,
  criterionIds: [id],
  dependsOn,
  attempts: 1,
  status: 'passed',
  evidenceRefs: [],
  goal: 'edit ' + id + '.ts',
  scope: { writes: [id + '.ts'], reads: [] },
  check: 'validate output',
  kind: 'edit',
})
const tasks = [task('core'), task('docs'), task('view', ['core']), task('client', ['view'])]
it('retains disjoint work, invalidates downstream dependents and fails closed on ambiguous edits', () => {
  const change = revisionScope(tasks, '请修改 core.ts')
  expect(change.retained.map((t) => t.id)).toEqual(['docs'])
  expect(revisionScope(tasks, '换成另一个框架').retained).toHaveLength(0)
  expect(revisionScope(tasks, '请顺便新增说明').retained).toHaveLength(4)
  expect(changeKind('现在进度如何？')).toBe('progress')
  expect(changeKind('优先处理客户端')).toBe('priority')
  expect(changeKind('取消 core.ts')).toBe('withdraw')
  expect(changeKind('不要改动配置')).toBe('restrict')
  expect(() => assertExplicitToolRestriction('取消 core.ts', 'fs.apply_patch', { path: 'core.ts' })).toThrow()
  const scope = repairSet(tasks, [
    { criterionId: 'view', status: 'not_met', rationale: 'EVIDENCE_REQUIRED: tests' },
  ])
  expect([...scope!.affected]).toEqual(['view', 'client'])
  expect(repairSet(tasks, [{ criterionId: 'view', status: 'not_met', rationale: 'unresolved' }])).toBeUndefined()
})
it('preserves compatible revision events without exposing paths to the usage UI', () => {
  const state = initialController(32)
  recordRevision(state, 'modify', new Set(['core']), 3)
  expect(controllerFromGlobal(JSON.parse(JSON.stringify({ taskController: state })))?.changes).toEqual(
    state.changes,
  )
  const ledger = {
    used: 0,
    workDiagnostics: {
      version: 1,
      stages: [{ state: 'running', lane: 3, dependencies: [1], path: '/private' }],
      changes: [],
      text: 'secret',
    },
  }
  expect(taskUsage(ledger).work?.stages).toEqual([{ state: 'running', lane: 3, dependencies: [1] }])
  expect(JSON.stringify(taskUsage(ledger))).not.toContain('private')
  expect(taskUsage(ledger, false).work).toBeUndefined()
})
it('orders conflicting readers and writers but keeps four independent branches', () => {
  const group = ['a', 'b', 'c', 'd'].map((id) => task(id))
  const joiner = task('result')
  joiner.scope = { reads: group.map((t) => t.id + '.ts'), writes: ['out.ts'] }
  const plan = coordinateStages([...group, joiner])
  expect(plan.slice(0, 4).every((t) => !t.dependsOn.length)).toBe(true)
  expect(plan.at(-1)?.dependsOn).toEqual(['a', 'b', 'c', 'd'])
})

it('performs only explicitly scoped project discovery before planning', async () => {
  const { PulseRuntime } = await import('@hunterzhu/pulse-runtime')
  const { buildTaskControllerProgram } = await import('../packages/server/src/task-controller/program.js')
  for (const [objective, expected] of [
    ['分析整个仓库的依赖', true],
    ['分析整个仓库，但只读 a.ts', false],
    ['更新 a.ts', false],
  ] as const) {
    const names: string[] = []
    const runtime = new PulseRuntime({
      effectExecutor: async (effect) => {
        if (effect.kind === 'tool') {
          names.push((effect.input as { name: string }).name)
          return { value: { scope: '.', partial: true }, summary: { scope: '.', partial: true } }
        }
        names.push(effect.key ?? '')
        return {
          value: {
            tasks: [
              {
                id: 'inspect',
                kind: 'analyze',
                goal: objective,
                criterionIds: ['c'],
                dependsOn: [],
                check: 'Verify',
              },
            ],
          },
        }
      },
    })
    try {
      const program = buildTaskControllerProgram({
        system: 'local',
        toolNames: ['project.overview'],
        readOnlyToolNames: ['project.overview'],
        approvalMode: 'auto',
        maxTurns: 8,
      })
      const { agentId } = runtime.createAgent({
        goal: objective,
        program,
        initialGlobal: {
          taskRecord: {
            schemaVersion: 1,
            workPolicyVersion: 1,
            runId: 't',
            objective,
            acceptanceCriteria: [{ id: 'c', description: objective }],
            status: 'in_progress',
            replanCount: 0,
            attempts: [],
            evidenceRefs: [],
            excludedRefs: [],
          },
        },
      })
      await runtime.start(agentId).outcome()
      expect(names.filter((name) => name === 'project.overview')).toHaveLength(expected ? 1 : 0)
      expect(names[expected ? 1 : 0]).toMatch(/^plan/)
      if (expected) {
        const agent = runtime.state.agents.get(agentId)!
        const controller = controllerFromGlobal(agent.globalVersions.get(agent.latestGlobalVersion)!)
        expect(controller?.discoveryRef).toBeTruthy()
      }
    } finally {
      await runtime.shutdown()
    }
  }
})
it('indexes language manifests and excludes credential-like values from facts', async () => {
  const root = await create()
  for (const [name, body] of Object.entries({
    'Cargo.toml': '[package]\nname="processor"\n[dependencies]\nserde = "1"',
    'pyproject.toml': '[project]\nname = "service"\ndependencies = ["tomli>=2"]',
    'go.mod': 'module example.com/go\nrequire example.com/pkg v1.0.0',
    'tsconfig.json': '{"references":[{"path":"./sub"}]}',
    'package.json': '{"apiKey":"private-demo-value","name":"should-be-hidden"}',
  }))
    await writeFile(join(root, name), body)
  const page = await new ProjectIndex().query('overview', root, '.', 'A')
  const text = JSON.stringify(page)
  for (const dep of ['serde', 'tomli', 'example.com/pkg', './sub']) expect(text).toContain(dep)
  expect(text).not.toContain('private-demo-value')
  expect(text).not.toContain('should-be-hidden')
})

it('streams broad source identities including trailing changes, without skipping frozen checks', async () => {
  const { captureCheck, finishCheck, freezeCheckDefinitions } = await import(
    '../packages/server/src/check-receipt.js'
  )
  const { createHash } = await import('node:crypto')
  const root = await create(),
    store = await create()
  const large = '// ' + 'x'.repeat(1_250_000)
  await writeFile(join(root, 'verify.ts'), large)
  await freezeCheckDefinitions(root, store, false, false, 4)
  const receipt = await captureCheck(root, root, 'node', ['--test'], false, 4)
  expect(receipt.definitions['verify.ts']).toBe(createHash('sha256').update(large).digest('hex'))
  expect((await finishCheck(root, receipt, store)).definitionChanged).toBe(false)
  await writeFile(join(root, 'verify.ts'), large.slice(0, -1) + 'y')
  expect((await finishCheck(root, receipt, store)).stable).toBe(false)
  expect(
    (await finishCheck(root, await captureCheck(root, root, 'node', ['--test'], false, 4), store))
      .definitionChanged,
  ).toBe(true)
  await expect(captureCheck(root, root, 'node', ['verify.ts'], false, 4)).rejects.toMatchObject({
    code: 'CHECK_SCOPE_TOO_LARGE',
  })
  await writeFile(join(root, 'package.json'), large)
  await expect(captureCheck(root, root, 'node', ['--test'], false, 4)).rejects.toMatchObject({
    code: 'CHECK_SCOPE_TOO_LARGE',
  })
})
it('charges full large source size to the project manifest budget', async () => {
  const { captureCheck } = await import('../packages/server/src/check-receipt.js')
  const { truncate } = await import('node:fs/promises')
  const root = await create(),
    path = join(root, 'large.js')
  await writeFile(path, '')
  await truncate(path, 64 * 1024 * 1024 + 1)
  await expect(captureCheck(root, root, 'node', ['--test'], false, 4)).rejects.toMatchObject({
    code: 'CHECK_SCOPE_TOO_LARGE',
  })
})

it('signals explicit handoffs and stops proposing rejected scripts in read-only inventory', async () => {
  const { PulseRuntime } = await import('@hunterzhu/pulse-runtime')
  const { buildTaskControllerProgram } = await import('../packages/server/src/task-controller/program.js')
  const objective = '检查模块，等我确认再继续。'
  const tools: string[] = []
  const workers: Array<{ toolDiscovery?: { exclude?: string[] }; inputs?: unknown }> = []
  const runtime = new PulseRuntime({
    effectExecutor: async (effect) => {
      if (effect.kind === 'tool') {
        tools.push((effect.input as { name: string }).name)
        return { value: { path: 'info.txt', content: 'inventory', hash: '1'.repeat(64) } }
      }
      if (effect.key.startsWith('plan'))
        return {
          value: {
            tasks: [
              {
                id: 'inspect',
                kind: 'analyze',
                criterionIds: ['c'],
                dependsOn: [],
                goal: '检查模块目录',
                check: '列出模块',
              },
            ],
          },
        }
      if (!effect.key.startsWith('work-'))
        return { value: { status: 'blocked', note: 'User confirmation pending', evidenceRefs: [] } }
      workers.push(effect.input as (typeof workers)[number])
      if (workers.length < 3)
        return {
          value: {
            finishReason: 'tool_calls',
            toolCalls: [
              {
                name: 'shell.exec',
                input: { command: 'python3', args: ['-c', 'print(0)'] },
              },
            ],
          },
        }
      if (workers.length === 3)
        return {
          value: { finishReason: 'tool_calls', toolCalls: [{ name: 'fs.read', input: { path: 'info.txt' } }] },
        }
      return { value: { finishReason: 'stop', text: 'Inventory checked.', toolCalls: [] } }
    },
  })
  try {
    const program = buildTaskControllerProgram({
      system: 'offline',
      toolNames: ['fs.read', 'shell.exec', 'ask.input'],
      readOnlyToolNames: ['fs.read'],
      approvalMode: 'auto',
      maxTurns: 9,
    })
    const { agentId } = runtime.createAgent({
      goal: objective,
      program,
      initialGlobal: {
        taskRecord: {
          schemaVersion: 1,
          workPolicyVersion: 1,
          runId: 'offline',
          objective,
          acceptanceCriteria: [{ id: 'c', description: objective }],
          status: 'in_progress',
          replanCount: 0,
          attempts: [],
          evidenceRefs: [],
          excludedRefs: [],
        },
      },
    })
    await runtime.start(agentId).outcome()
    expect(JSON.stringify(workers[0]?.inputs)).toContain('explicit user pause')
    expect(JSON.stringify(workers[1]?.inputs)).toContain('No inline scripts')
    expect(workers[2]?.toolDiscovery?.exclude).toContain('shell.exec')
    expect(tools).toContain('fs.read')
    expect(tools).not.toContain('shell.exec')
  } finally {
    await runtime.shutdown()
  }
})

it('counts actual scope replans on interrupted runs but excludes in-lane verification and old records', () => {
  const state = initialController(80)
  state.revision = 2
  state.goalRecoveries = 3
  state.recoveryDecisions = { 'replan-scope': 2, 'verify-only': 1 }
  expect(controllerReplanCount(state)).toBe(3)
  expect(controllerReplanCount(undefined, 5)).toBe(5)
})

it('locates a long-line correction and follows an empty traversal without swallowing its first match', async () => {
  const root = await create()
  await writeFile(join(root,'batch.json'), JSON.stringify({ entries: Array(600).fill(12), correction:-31 }))
  const pages = new WorkspacePages()
  const result = await pages.findPage(root, { path:'.',query:'correction' },'lane')
  expect(result.matches[0]?.text).toContain('"correction":-31')
  expect(result.matches[0]!.text.length).toBeLessThanOrEqual(500)
})

it('uses declared aliases and streams large sources without returning raw lines or credentials', async () => {
  const root = await create(), index = new ProjectIndex()
  await mkdir(join(root,'src'))
  await writeFile(join(root,'tsconfig.json'), JSON.stringify({compilerOptions:{paths:{'@app/*':['src/*']}}}))
  const code = '// padding\n'.repeat(100000)+'export function nearEnd(){}'
  await writeFile(join(root,'src','feature.ts'),code)
  await writeFile(join(root,'feature.test.ts'),"import {nearEnd} from '@app/feature'")
  expect(await index.query('impact',root,'src/feature.ts','A')).toMatchObject({
    target:{symbols:['nearEnd'],sampled:true},references:['feature.test.ts'],tests:['feature.test.ts']
  })
  await writeFile(join(root,'src','feature.ts'),code+'\nconst password="sensitive-fixture"')
  expect(await index.query('impact',root,'src/feature.ts','A')).not.toHaveProperty('target')
})

it('keeps all frozen test definitions but does not confuse admission with execution coverage', async () => {
  const {freezeCheckDefinitions,captureCheck}=await import('../packages/server/src/check-receipt.js')
  const {readFile}=await import('node:fs/promises')
  const root = await create(),store=await create()
  await mkdir(join(root,'pkg'))
  await writeFile(join(root,'pkg','package.json'),JSON.stringify({scripts:{test:'node --test'}}))
  await writeFile(join(root,'pkg','module.test.ts'),'export const n=1')
  await writeFile(join(root,'pkg','module.ts'),'export const n=2')
  await freezeCheckDefinitions(root,store,false,true,4)
  const frozen=JSON.parse(await readFile(join(store,'original.json'),'utf8'))
  const full=await captureCheck(root,root,'node',['--test'],true,4)
  expect(frozen).toEqual(full.definitions)
  expect(Object.keys(frozen)).toEqual(expect.arrayContaining(['pkg/module.test.ts','pkg/package.json#scripts:test']))
  expect(full.files['pkg/module.ts']).toBeTruthy()
})
