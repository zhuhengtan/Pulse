import { expect, it } from 'vitest'
import { acceptanceCriteriaFromObjective } from '../packages/server/src/task.js'
import { intentClauses, taskContract } from '../packages/server/src/task-controller/contract.js'
import { evidenceCoverage, readbackBatch, verifyRequirement } from '../packages/server/src/task-controller/quality.js'
import { coordinateStages, WriteCoordinator } from '../packages/server/src/task-controller/work-scope.js'
import { diagnoseRecovery, failureRecord, recoveryAttemptSchema } from '../packages/server/src/task-controller/recovery.js'
import { assertExplicitToolRestriction, assertWindowObservationScope } from '../packages/server/src/task-controller/explicit-restrictions.js'
import { sourceClaims } from '../packages/server/src/task-controller/source-claim-audit.js'
import { buildSystemPrompt, indexedRules } from '../packages/server/src/prompt.js'
import { selectGuides, workGuides } from '../packages/server/src/work-guides.js'
import type { PlannedTask } from '../packages/server/src/task-controller/state.js'

const contract = (objective: string) => taskContract({ objective, acceptanceCriteria: acceptanceCriteriaFromObjective(objective, undefined, 2) })
const requirement = (objective: string) => contract(objective).requirements[0]!
type Receipt = { tool: string; value: Record<string, unknown>; args?: Record<string, unknown>; failed?: boolean; write?: string }
function facts(...rows: Receipt[]) {
  const byId = new Map(rows.map((r,i) => ['result-' + i, r]))
  const results = {
    meta(id: string) {
      const r = byId.get(id)!
      return { effectKind: 'tool', toolName: r.tool, toolArguments: r.args, outcomeStatus: r.failed ? 'failed' : 'succeeded', privacy:'public' }
    },
    read: (id: string) => byId.get(id)?.value,
    summary: () => undefined,
  }
  return evidenceCoverage({ results } as Parameters<typeof evidenceCoverage>[0], [...byId.keys()].reverse(), id => {
    const path = byId.get(id)?.write
    return path ? [path] : []
  }, undefined, [])
}
const hash = 'a'.repeat(64)
const write = (path: string): Receipt => ({ tool: 'fs.write', write: path, value: { path, hash } })
const read = (path: string, content: string, extra = {}): Receipt => ({ tool: 'fs.read', value: { path, hash, content, offset: 0, nextOffset: null, truncated: false, ...extra } })
it('requires a real observed source location for a report expressly requesting file:line', () => {
  const req = requirement('将调用链和 file:line 写入 report.md。')
  expect(req).toMatchObject({ outputs:['report.md'], sourceLocations:true })
  const source: Receipt = {
    ...read('src/service.ts','function observed() {}\npartial', {offset:400,nextOffset:430,truncated:true}),
    args:{path:'src/service.ts',startLine:40},
  }
  const report = (text: string, ...receipts: Receipt[]) => facts(...receipts,write('report.md'),read('report.md',text))
  expect(verifyRequirement(req, report('约 40 行', source), false)?.reason).toContain('file:line')
  expect(verifyRequirement(req, report('定位到 `./src/service.ts:40`', source), false)).toBeUndefined()
  expect(verifyRequirement(req, report('定位到 `src/service.ts:41`', source), false)?.reason).toContain('src/service.ts:41')
  expect(verifyRequirement(req, report('定位到 `src/service.ts:40`', source,
    read('src/service.ts','export const other = true', {hash:'b'.repeat(64)})), false)?.reason).toContain('src/service.ts:40')
})
function check(command: string, extra = {}): Receipt {
  const [executable, ...args] = command.split(' ')
  return { tool: 'shell.exec', args: { command: executable, args }, value: { code: 0, stdout: '1 test passed', ...extra } }
}

const prohibitions = ['不要安装工具', '禁止修改配置', '别跑测试', '先别提交', '不许打开浏览器', '不用真实 API', '不得修改其他文件', '请不要发布', 'do not run commands', 'never change settings']
const goals = ['修复 main.ts', '检查 README.md', '解释如何重构', '运行 node --test', '创建 result.csv', 'read file.txt']
it.each(goals.flatMap(goal => prohibitions.map(rule => [goal, rule])))('intent separates %s from %s', (goal, rule) => {
  expect(intentClauses(goal + '，' + rule)).toEqual({ actions: goal.startsWith('解释') ? [] : [goal], constraints: [rule] })
  expect(intentClauses(rule + '；' + goal).constraints).toEqual([rule])
})
const commands = ['node --test','node --test test.mjs','npm test','pnpm test','npm run build','yarn lint','bun test','pytest','vitest run','npx vitest run']
it.each(commands.flatMap(cmd => ['correct','omitted','wrong'].map(mode => [cmd,mode])))('software requires %s (%s)', (cmd,mode) => {
  const req = requirement('运行 ' + cmd)
  expect(req.commands).toEqual([cmd])
  const result = verifyRequirement(req, mode === 'omitted' ? facts() : facts(check(mode === 'correct' ? cmd : 'node --check src.js')), false)
  expect(!result).toBe(mode === 'correct')
})
it.each(['txt','csv','md','json','yaml'].flatMap(ext => ['complete','partial','changed','wrong path'].map(mode => [ext,mode])))('file %s delivery %s', (ext,mode) => {
  const path = 'data/report.' + ext
  const req = requirement('创建 ' + path)
  const target = mode === 'wrong path' ? 'other.' + ext : path
  const coverage = facts(write(target), read(target, '中文', { hash: mode === 'changed' ? 'b'.repeat(64) : hash, truncated: mode === 'partial' }))
  expect(!verifyRequirement(req,coverage,false)).toBe(mode === 'complete')
})
const formats = [['docx','docx.read','docx.write'], ['xlsx','spreadsheet.inspect','spreadsheet.xlsx.write'], ['pptx','pptx.read','pptx.write']]
it.each(formats.flatMap(([ext,reader,writer]) => ['current','stale','partial','denied','other file'].map(mode => [ext,reader,writer,mode])))('office %s %s %s %s', (ext, reader, writer, mode) => {
  const path = 'report.' + ext
  const output = { ...write(path), tool: writer }
  const delivery = facts(output)
  expect(readbackBatch(delivery,[reader], '检查产物')[0]?.name).toBe(reader)
  expect(readbackBatch(delivery,[reader], '不要读取产物')).toEqual([])
  const receipt = { tool: reader, failed: mode === 'denied', value: { path: mode === 'other file' ? 'decoy' : path, hash: mode === 'stale' ? 'old' : hash, truncated: mode === 'partial', startSlide: 1, nextSlide: null, worksheets: [{name:'Sheet1'}], sheetCount: 1 } }
  const sheet = { tool: reader, args: { sheet: 'Sheet1' }, value: { path, hash, truncated: false, worksheets: [{name:'Sheet1',rowCount:1,preview:[{row:1,cells:['ok']}]}] } }
  expect(!verifyRequirement(requirement('创建 ' + path),facts(output,receipt,...(ext === 'xlsx' ? [sheet] : [])),false)).toBe(mode === 'current')
})
it.each(['2025年收入','Growth reached 3.7%','降低 3％','累计 4 亿元','营收 50','达 3 万元','花费 15 美元','It cost 5 million','In 2024 the team left.','价格为 9.99','公司的利润为 1','revenue rose to 45','每次均不会失败','No errors.','Always succeeds.'])('research audits %s', text => {
  expect(sourceClaims([{ ref: 'report', text }]).targets[0]?.text).toBe(text)
  expect(sourceClaims([{ ref: 'report', text: '~~~\n' + text + '\n~~~' }]).targets).toEqual([])
})
it.each(['browser.act','computer.act'].flatMap(tool => [['click','不要点击'],['type','不要输入'],['key','禁止键入'],['drag','不要交互'],['element','不要点击']].map(([type,request]) => [tool,type,request])))('action %s %s %s', (tool,type,request) => {
  expect(() => assertExplicitToolRestriction(request,tool,{ action: { type, operation: 'click' } })).toThrow(/USER_TOOL_RESTRICTION/)
  expect(() => assertExplicitToolRestriction(request,tool.replace('act','observe'),{})).not.toThrow()
})
it.each(['看看当前窗口','观察这个窗口','读取目标窗口','inspect the window','capture these windows'])('window target %s', request => {
  expect(() => assertWindowObservationScope(request,'computer.observe',{})).toThrow(/windowId/)
  expect(() => assertWindowObservationScope(request,'computer.observe',{ windowId: 'target' })).not.toThrow()
})

it.each(['EVIDENCE_CHANGED','NO_ELIGIBLE_MODEL','ENOENT','INVALID_TOOL_INPUT','OPERATION_UNKNOWN','APPROVAL_DENIED','CHECK_FAILED','OUTPUT_TRUNCATED','SOURCE_CLAIM_UNAVAILABLE','ENVIRONMENT_ERROR'].flatMap(code => [true,false].map(changed => ({ code, changed }))))('recovery $code changed=$changed', ({code,changed}) => {
  const failures = [failureRecord(code, 'first actionable error result-1')]
  const attempt = recoveryAttemptSchema.parse({ id: 1, failures, progressKey: 'v1', result: 'no-progress', method: 'old' })
  const diagnosis = diagnoseRecovery([attempt], [failureRecord(code,'first actionable error result-2')], changed ? 'v2' : 'v1')
  expect(diagnosis?.changeMethod).toBe(!changed)
  expect(diagnosis?.next).toBe(failures[0]!.action)
  expect(diagnoseRecovery([attempt],[failureRecord(code,'different cause')],'v1')?.changeMethod).toBe(false)
  expect(recoveryAttemptSchema.parse(JSON.parse(JSON.stringify({ ...attempt, diagnosis }))).diagnosis).toEqual(diagnosis)
})
function stage(id: string, path: string, edit: boolean, dependsOn: string[] = []): PlannedTask {
  return { id, goal: 'operate', check: 'verified', criterionIds: [id], kind: edit ? 'edit' : 'analyze', dependsOn, scope: { reads: edit ? [] : [path], writes: edit ? [path] : [] } }
}
it.each(['./a.ts','A.ts','src/../a.ts','src\\..\\a.ts','b.ts'].flatMap(path => [true,false].flatMap(left => [true,false].map(right => ({path,left,right})))))('lane $path writes $left $right', ({path,left,right}) => {
  const pair = [stage('a','a.ts',left),stage('b',path,right)]
  expect(coordinateStages(pair)[1]?.dependsOn).toEqual((left || right) && path !== 'b.ts' ? ['a'] : [])
  expect(coordinateStages([{...pair[0]!,dependsOn:['b']},pair[1]!])[1]?.dependsOn).toEqual([])
})
it('keeps unrelated writes concurrent, releases on failure and rejects overlap',async () => {
  const guard = new WriteCoordinator()
  await expect(guard.run(['a'],async () => {
    await expect(guard.run(['A'],async () => 0)).rejects.toThrow(/WORKSPACE_WRITE_CONFLICT/)
    await expect(guard.run([],async () => 0)).rejects.toThrow(/WORKSPACE_WRITE_CONFLICT/)
    expect(await guard.run(['b'],async () => 1)).toBe(1)
    throw new Error('original')
  })).rejects.toThrow('original')
  expect(await guard.run(['a'],async () => 2)).toBe(2)
})
it.each(['不要运行命令','禁止执行命令','先别跑命令','不许使用终端','不得调用 shell','不要运行测试','先别跑测试','do not run commands','never execute tests','不要运行脚本'].flatMap(rule => ['shell.exec','shell.start','shell.stdin'].map(tool => [rule,tool])))('restriction %s on %s', (rule,tool) => {
  expect(() => assertExplicitToolRestriction(rule,tool,{ command: 'node', args: ['--test'] })).toThrow(/USER_TOOL_RESTRICTION/)
  expect(() => assertExplicitToolRestriction('“' + rule + '”',tool,{ command: 'node', args: ['--test'] })).not.toThrow()
})
const invalid = [{code: 1},{signal:'SIGTERM'},{aborted:true},{timedOut:true},{stdout:'# tests 0'},{stdout:'1..0'},{stderr:'no tests found'},{stdout:'collected 0 items'},{checkReceipt:{stable:false}},{checkReceipt:{definitionChanged:true}}]
it.each(['node --test','pnpm test','vitest run','pytest'].flatMap(cmd => invalid.map(extra => ({cmd,extra}))))('rejects false success $cmd $extra', ({cmd,extra}) => {
  const req = requirement('运行 '+cmd)
  expect(verifyRequirement(req,facts(check(cmd),check(cmd,extra)),false)?.status).toBe('unverifiable')
  expect(verifyRequirement(req,facts(check(cmd),write('src/main.ts')),false)?.status).toBe('unverifiable')
})
it('binds explicit command flags and Chinese delivery names to receipts', () => {
  const req = requirement('创建 总结.md 并运行 `pnpm test --filter client`。')
  expect(req.outputs).toEqual(['总结.md'])
  expect(req.commands).toEqual(['pnpm test --filter client'])
  const receipts = [write('总结.md'), read('总结.md', '完成')]
  expect(verifyRequirement(req, facts(...receipts,check('pnpm test')),false)?.status).toBe('unverifiable')
  expect(verifyRequirement(req, facts(...receipts,check(req.commands[0]!)),false)).toBeUndefined()
})
it('requires a settled shell process, not the admission or a running poll', () => {
  const req = requirement('执行 node --test')
  const start = {tool:'shell.start',args:{command:'node',args:['--test']},value:{processId:'p'}}
  const poll = {tool:'shell.poll',value:{processId:'p',status:'running'}}
  expect(verifyRequirement(req,facts(start,poll),false)?.status).toBe('unverifiable')
  expect(verifyRequirement(req,facts(start,poll,{tool:'shell.poll',value:{processId:'p',status:'exited', result:{code:0,stdout:'# tests 3'}}}),false)).toBeUndefined()
})
it('requires a targeted behavioral result for a CLI even when other tests passed', () => {
  const req = requirement('创建 CLI 脚本 cli.mjs，让错误参数报错。')
  const saved = [write('cli.mjs'),read('cli.mjs','main()')]
  expect(verifyRequirement(req,facts(...saved,check('node --test')),false)?.status).toBe('unverifiable')
  expect(verifyRequirement(req,facts(...saved,check('node --test',{stdout:'ok 1 - rejects invalid arguments',checkReceipt:{readInputs:['cli.mjs'],stable:true}})),false)).toBeUndefined()
})
it('continues on the exact PPTX cursor and does not skip a page', () => {
  const path = 'slides.pptx'
  const first = {tool:'pptx.read',value:{path,hash,startSlide:1,nextSlide:2,nextOffset:8,truncated:true}}
  const last = {tool:'pptx.read',args:{path,startSlide:2,offset:8},value:{path,hash,startSlide:2,nextSlide:null,nextOffset:null,truncated:false}}
  const partial = facts(write(path),first,{...last,args:{...last.args,offset:7}})
  expect(readbackBatch(partial,['pptx.read'],'review')[0]?.arguments).toEqual(last.args)
  expect(verifyRequirement(requirement('创建 slides.pptx'),facts(write(path),first,last),false)).toBeUndefined()
})
it('limits default instructions and retains relevant late rules and discoverable omissions', () => {
  expect(buildSystemPrompt({workspace:'.'}).length).toBeLessThan(4524)
  const text = '# 全局\n保留工作树\n## UI\n' + 'large\n'.repeat(6000) + '## 测试预算\n验证阶段'
  const rules = indexedRules(text,'测试')
  expect(rules.selected).toContain('验证阶段')
  expect(rules.selected).toContain('保留工作树')
  expect(rules.index).toContain('omitted 1: ## UI')
  expect(selectGuides('浏览器 PPTX 报表 测试 代码分析')).toHaveLength(3)
  expect(workGuides).toHaveLength(12)
})

it('keeps shared inputs independent without discarding actual writer conflicts',()=>{
  const branch = (id:string) => ({
    ...stage(id,id+'.json',true,['read']),
    goal:'按 rules.md 创建 '+id+'.json',
    scope:{reads:['./rules.md',id+'.json'],writes:[id+'.json']},
  })
  const a=branch('a'), b=branch('b')
  const read=stage('read','rules.md',false)
  const targets=(right:typeof b) => coordinateStages([read,a,right])[2]!.dependsOn
  expect(targets(b)).toEqual(['read'])
  expect(targets({...b,dependsOn:['a','read']})).toEqual(['a','read'])
  expect(targets({...b,scope:{...b.scope,reads:[...b.scope.reads,'./A.json']}})).toContain('a')
  expect(targets({...b,scope:{...b.scope,writes:['b.json','rules.md']}})).toContain('a')
  expect(targets({...b,scope:{...b.scope,writes:['sub/../a.json']}})).toContain('a')
  expect(targets({...b,scope:{reads:[],writes:[]}})).toContain('a')
})
