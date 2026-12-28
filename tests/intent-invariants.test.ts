import { expect, it } from 'vitest'
import { compileSource } from '../packages/server/src/task-controller/source-contract.js'
import { recordDecision } from '../packages/server/src/task-controller/record-contract.js'
import { directText } from '../packages/server/src/task-controller/directives.js'
import { assertExplicitToolRestriction as guard } from '../packages/server/src/task-controller/explicit-restrictions.js'
import { stageObligations, taskContract } from '../packages/server/src/task-controller/contract.js'
import { emptyIntent } from '../packages/server/src/task-controller/intent.js'
import { evidenceCoverage, verifyRequirement } from '../packages/server/src/task-controller/quality.js'

const request = (description: string) =>
  taskContract({ objective: description, acceptanceCriteria: [{ id: 'c', description }] }).requirements[0]!
const deny = (s: string, path: string) => expect(() => guard(s, 'fs.write', { path })).toThrow()
it.each(['请只创建', '仅生成', 'Please only create'])('one list of destinations shared by guard and evidence: %s', (verb) => {
  const s = verb + ' a.ts、 “文件 b.ts” 和 ./c.ts，读取 input.ts'
  const outputs = ['a.ts', '文件 b.ts', 'c.ts']
  expect(request(s).outputs).toEqual(outputs)
  for (const path of outputs) guard(s, 'fs.write', { path })
  deny(s, 'input.ts')
})
it.each(['不要修改', '禁止删除', "Don't modify", 'Never edit'])('all and only the listed targets: %s', (verb) => {
  const s = verb + ' “new file.ts” 和 src/界面.ts、b.ts，读取 c.ts'
  for (const path of ['new file.ts', 'src/界面.ts', 'b.ts']) deny(s, path)
  guard(s, 'fs.write', { path: 'c.ts' })
})
it('a directory move or invalid operand must not bypass the same restriction', () => {
  const s = '不要修改 src/ui.ts'
  expect(() => guard(s, 'fs.move', { source: 'src', destination: 'backup' })).toThrow()
  deny(s, 'folder/../src/ui.ts')
  expect(() => guard('只读 src/ui.ts', 'fs.stage', { draftId: 'opaque', operation: 'commit' })).toThrow()
})
it.each([
  '~~~txt\n不要创建 ui.ts\n~~~',
  '````md\n```\n不要创建 ui.ts\n````',
  '“示例“标题”。不要创建 ui.ts。”',
  '``a` 不要创建 ui.ts `b``',
])('examples are opaque %s', (sample) => {
  const s = '摘录 ' + sample + '。不要创建 real.ts'
  expect(directText(s)).toHaveLength(s.length)
  expect(compileSource(s).holds.map((h) => h.path)).toEqual(['real.ts'])
})
it('an infix request cannot auto-submit an unrelated suffix', () => {
  const d = recordDecision('请把我的偏好保存到长期记忆我喜欢绿色')
  expect(d.kind === 'candidate' && d.candidates.has('我喜欢绿色')).toBe(false)
})
it.each(['如果可以，运行 `npm run build`', '条件允许，执行测试', 'If possible, run `npm test`', '若有条件，运行 npm run build'])(
  'optional evidence stays optional %s',
  (s) => {
    expect(request(s).commands).toEqual([])
    expect(request(s).behavior).toBeUndefined()
    expect(request(s).requiredChecks).toBeUndefined()
    expect(request(s + '；必须构建').requiredChecks).toEqual(['build'])
  }
)
it('typed requirements follow their own stage even without a lexical check in the plan', () => {
  const intent = emptyIntent()
  intent.rules.push({
    revision: 1,
    kind: 'verify',
    level: 'required',
    check: 'browser',
    quote: '以页面实测为准',
    stageIds: ['view'],
    criteria: ['b'],
  })
  const contract = taskContract({
    objective: '以页面实测为准',
    intent,
    acceptanceCriteria: [
      { id: 'a', description: '整理资料' },
      { id: 'b', description: '验证界面' },
    ],
  })
  expect(stageObligations(contract, { id: 'prep', criterionIds: ['a'] }, intent).missing(['browser'])).toBeUndefined()
  expect(stageObligations(contract, { id: 'view', criterionIds: ['b'] }, intent).missing(['browser'])).toBe('browser')
})

function evidence(...runs: [string[], number, string, boolean?][]) {
  const results: Parameters<typeof evidenceCoverage>[0]['results'] = {
    meta(id: string) {
      const [command, ...args] = runs[Number(id)]![0]
      return {
        ref: id,
        privacy: 'local_only',
        derivedFrom: [],
        sizeBytes: 1,
        hash: id,
        producer: { kind: 'effect', id },
        effectKind: 'tool',
        toolName: 'shell.exec',
        toolArguments: { command: command!, args },
        outcomeStatus: 'succeeded',
      }
    },
    read(id: string) {
      const [, code, stdout, cancelled] = runs[Number(id)]!
      return { code, stdout, cancelled: !!cancelled }
    },
    summary: () => undefined,
  }
  return evidenceCoverage(
    { results },
    runs.map((_, i) => String(i)),
    () => []
  )
}
it('later failure takes precedence even if its output has no positive proof', () => {
  const req = request('必须运行集成测试')
  const argv = ['pnpm', 'run', 'test:integration']
  expect(verifyRequirement(req, evidence([argv, 0, '3 tests passed']), false)).toBeUndefined()
  expect(verifyRequirement(req, evidence([argv, 0, '3 tests passed'], [argv, 1, 'error']), false)).toBeDefined()
})
it.each([
  ['运行测试', ['node', '--test', '--help']],
  ['运行测试', ['npm', 'test', '--dry-run=true']],
  ['必须构建', ['pnpm', 'run build']],
  ['必须构建', ['npm', 'run', 'build', '--if-present=true']],
] as const)('non-execution cannot prove %s %j', (s, args) => {
  expect(verifyRequirement(request(s), evidence([[...args], 0, 'ok']), false)).toBeDefined()
})
it('cancelled result is not a receipt even with a zero exit', () => {
  expect(verifyRequirement(request('运行 npm test'), evidence([['npm', 'test'], 0, '1 test passed', true]), false)).toBeDefined()
})
it.each(['a.ts, update.ts', 'a.ts和update.ts', 'a.ts，update.ts', '“a.ts”和“update.ts”'])(
  'path tokens outrank verb fragments %s',
  (list) => {
    const s = '请只创建 ' + list + '，读取 b.ts'
    expect(request(s).outputs).toEqual(['a.ts', 'update.ts'])
    for (const path of ['a.ts', 'update.ts']) deny('不要修改 ' + list, path)
    deny(s, 'b.ts')
  }
)
it('protects an explicitly named extensionless target', () => {
  deny('不要修改 “Makefile”', 'Makefile')
  expect(request('请只创建 `Makefile`').outputs).toEqual(['Makefile'])
})
it('preserves the next instruction after a longer closing fence', () => {
  const text = '~~~\n不要修改 a.ts\n~~~~\n不要修改 b.ts'
  guard(text, 'fs.write', { path: 'a.ts' })
  deny(text, 'b.ts')
})
it('does not waive an exact command because of its filename', () => {
  expect(request('运行 `node --test optional.test.ts`').commands).toEqual(['node --test optional.test.ts'])
})
it('a draft id and an untrusted path cannot stand in for a verified configuration destination', () => {
  expect(() => guard('禁止修改配置', 'fs.stage', { operation: 'commit', draftId: 'opaque', path: 'ok.ts' })).toThrow()
})
it('a later run without the diagnostic supersedes an earlier CLI proof', () => {
  const argv = ['node', '--test']
  const req = request('命令行必须拒绝错误参数')
  expect(req.behavior).toBe('cli-rejection')
  const before: [string[], number, string] = [argv, 0, 'invalid argument']
  expect(verifyRequirement(req, evidence(before), false)).toBeUndefined()
  expect(verifyRequirement(req, evidence(before, [argv, 1, 'aborted']), false)).toBeDefined()
})

it.each([
  'src/ui.ts.bak',
  'src/ui.ts.1',
  'src\\ui.ts.bak',
  'src/界面.ts.bak',
  'src/ui.ts-old',
  'src/ui.ts.map',
  'data.sqlite',
  'asset.JS',
  'src/ui.ts.d/types.lock',
])('resolves a full path independently of the known suffixes: %s', (path) => {
  for (const operand of [path, '“' + path + '”']) {
    const protect = '不要修改 ' + operand
    deny(protect, path)
    guard(protect, 'fs.write', { path: 'src/ui.ts' })
    deny('只读 ' + operand, path)
    const only = '请只创建 ' + operand
    guard(only, 'fs.write', { path })
    deny(only, 'src/ui.ts')
    expect(request(only).outputs).toEqual([path])
  }
})
it.each(['只创建 a.ts 或 b.ts', '只创建 a.ts，或 b.ts', 'Only create a.ts or b.ts', '只创建 a.ts或者b.ts'])(
  'limits a choice to the declared set: %s',
  (text) => {
    deny(text, 'c.ts')
    expect(compileSource(text).operands).toEqual(['a.ts', 'b.ts'])
    const req = request(text)
    expect(verifyRequirement(req, evidence(), false)).toBeDefined()
    for (const path of ['a.ts', 'b.ts']) {
      guard(text, 'fs.write', { path })
      const facts = evidence()
      facts.paths.set(path, { hash: 'abc', reader: 'fs.read', next: null, content: 'ok', refs: ['result-1'] })
      expect(verifyRequirement(req, facts, false)).toBeUndefined()
    }
  }
)
it('keeps a final coordinated item and stops before a verb', () => {
  const text = 'Please only create a.ts, b.ts, and c.ts, and read d.ts'
  expect(request(text).outputs).toEqual(['a.ts', 'b.ts', 'c.ts'])
  deny(text, 'd.ts')
})
it.each([
  [['npx', 'vitest', 'list'], 'adds.test.ts > adds'],
  [['vitest', 'list', '--filesOnly'], 'adds.test.ts'],
  [['pytest', '--co'], '1 test collected'],
  [['python3', '-m', 'pytest', '--co', '-q'], '1 test collected'],
  [['go', 'test', '-list', '.'], 'TestOne'],
  [['cargo', 'test', '--no-run'], 'Compiled'],
  [['node', '--test'], ''],
  [['node', '--test'], '# tests 3\n# pass 2\n# fail 1'],
  [['node', '--test'], '# tests 3\n# pass 2\n# cancelled 1'],
  [['npm', 'test'], 'no tests found'],
  [['vitest', 'run'], 'Tests  2 failed | 4 passed (6)'],
] as const)('does not count %j as a passing test suite', (args, log) => {
  const req = request('运行测试')
  const valid: [string[], number, string] = [['node', '--test'], 0, '# tests 1\n# pass 1']
  expect(verifyRequirement(req, evidence(valid), false)).toBeUndefined()
  expect(verifyRequirement(req, evidence(valid, [[...args], 0, log]), false)).toBeDefined()
})
it.each([['npm', 'test'], ['node', '--test'], ['pytest'], ['vitest', 'run']])(
  'requires evidence of execution for a generic suite: %s',
  (...argv) => {
    expect(verifyRequirement(request('运行测试'), evidence([argv, 0, 'runner initialized']), false)).toBeDefined()
    expect(verifyRequirement(request('运行测试'), evidence([argv, 0, '3 tests passed']), false)).toBeUndefined()
  }
)
it('keeps an independent required output outside an alternative pair', () => {
  const req = request('只创建 a.ts 和 b.ts 或 c.ts')
  expect(req.outputs).toEqual(['a.ts'])
  expect(req.choices).toEqual([['b.ts', 'c.ts']])
})
