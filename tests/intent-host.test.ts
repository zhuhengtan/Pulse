import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalHost } from '../packages/server/src/index.js'
import { acceptanceCriteriaFromObjective } from '../packages/server/src/task.js'
import { reservedWrite } from '../packages/server/src/task-controller/work-scope.js'
import { assertExplicitToolRestriction, filePolicy } from '../packages/server/src/task-controller/explicit-restrictions.js'
import { taskContract } from '../packages/server/src/task-controller/contract.js'
import { resolveStageIntents } from '../packages/server/src/task-controller/stage-intent.js'
import { currentRecoveryStages, mergePreparatoryStages, normalizePlanCriterionIds, resolvePlanDependencies, validatePlan, type PlannedTask } from '../packages/server/src/task-controller/state.js'
import { emptyIntent, fileContractOperands, bindIntent, initialPlanIntent, redundantDescriptions, inspectionCandidate, plansInspection } from '../packages/server/src/task-controller/intent.js'
import { currentRequestText, suppliedRequestResults } from './helpers/provider-request.js'

it('keeps start metadata normalization separate from revisions, checks and source validation', () => {
  const text = '创建 ui.ts，必须构建，不运行网络请求'
  const stages = [{ id: 'create', dependsOn: [], criterionIds: [] }]
  const start = { kind: 'start', quote: '创建 ui.ts', paths: ['ui.ts'], stageIds: ['create'], level: 'required' }
  const verify = { kind: 'verify', check: 'build', level: 'required', quote: '必须构建' }
  const restrict = { kind: 'restrict', scope: 'network', quote: '不运行网络请求' }
  const bind = (changes: object) => bindIntent(initialPlanIntent({
    operations: [{ ...start, ...changes }, verify, restrict],
  }), text, 'source', 0, stages)
  expect(bind({}).operations).toEqual([
    { kind: 'start', quote: start.quote, paths: start.paths, stageIds: start.stageIds }, verify, restrict,
  ])
  for (const kind of ['query','deliver']) {
    expect(bind({kind}).operations[0]).toEqual({kind, quote:start.quote, paths:start.paths, stageIds:start.stageIds})
  }
  for (const changes of [
    { check: 'build' }, { level: 'conditional' }, { quote: '删除 ui.ts' }, { paths: ['other.ts'] },
    { stageIds: ['unknown'] }, { kind: 'resume' },
  ]) expect(() => bind(changes)).toThrow('INTENT_INVALID_SOURCE_OR_TARGET')
  expect(() => bindIntent({ operations: [start] }, text, 'revision', 1, stages)).toThrow('INTENT_INVALID_SOURCE_OR_TARGET')
})

it('rejects ambiguous or expanded file roles during autonomous correction',()=>{
  const objective='读取 in.json，创建 out.json'
  const metadata=initialPlanIntent({operations:[{kind:'query',quote:'Read an input'}]})
  const stage:PlannedTask={id:'s',kind:'edit',goal:'transform',check:'read back',criterionIds:['a'],dependsOn:[],
    scope:{reads:['in.json'],writes:['out.json']}}
  expect(redundantDescriptions(metadata,objective,[stage])).toBe(true)
  for (const extra of [{kind:'pause'},{kind:'clarify'},{kind:'resume'},{kind:'confirm'},{paths:['other.json']},{scope:'write'}]){
    const op=initialPlanIntent({operations:[{kind:'query',quote:'Read an input',...extra}]})
    expect(redundantDescriptions(op,objective,[stage])).toBe(false)
  }
  for(const scope of [
    {reads:[],writes:['out.json']},{reads:['in.json'],writes:['other.json']},
    {reads:['in.json','unknown.json'],writes:['out.json']},{reads:['in.json'],writes:['in.json']},
  ])expect(redundantDescriptions(metadata,objective,[{...stage,scope}])).toBe(false)
  const question={operations:[{kind:'query' as const,quote:objective,paths:['in.json']}],question:'是否将 in.json 覆盖到 out.json？'}
  expect(inspectionCandidate(question,objective,[stage])).toBeUndefined()
  expect(plansInspection({operations:question.operations},'in.json',[stage,{id:'other',scope:{reads:[],writes:['in.json']}}])).toBe(false)
})

it('binds file recovery only to one original local source and destination',()=>{
  expect(fileContractOperands('读取 data/in.json，创建 out.txt')).toEqual({input:'data/in.json',output:'out.txt'})
  for(const text of [
    '读取 in.json，创建 in.json', '读取 in.json，创建 IN.json', '读取 in.json，创建 ../out.txt',
    '读取 in.json，创建 out.txt 或 b.txt', '读取 in.json 和 other.json，创建 out.txt',
    '读取 in.json，创建 out.txt。不要修改 out.txt', '读取 in.json，创建 out.txt。运行 npm run build',
    '读取 in.json，然后分析内容', '读取 ../in.json，创建 out.txt',
  ])expect(fileContractOperands(text),text).toBeUndefined()
})

it('treats a permission-only file list as a restriction without creating deliverables', () => {
  const policy = filePolicy('仅允许修改 out/a.ts out/b.ts。')
  expect(policy.source.outputs).toEqual([])
  expect(policy.source.actions).toEqual([])
  expect(policy.allows('out/a.ts')).toBe(true)
  expect(policy.allows('out/b.ts')).toBe(true)
  expect(policy.allows('out/c.ts')).toBe(false)
  const intersection = filePolicy('仅允许修改 out/a.ts out/b.ts。 仅允许修改 out/b.ts out/c.ts。')
  expect(intersection.allows('out/a.ts')).toBe(false)
  expect(intersection.allows('out/b.ts')).toBe(true)
  expect(intersection.allows('out/c.ts')).toBe(false)
})

it('never maps a foreign revision to a live acceptance criterion by numeric suffix',()=>{
  const stage={id:'s',goal:'read',check:'ok',dependsOn:[],criterionIds:['update-result-99-1']}
  for(const ids of [['criterion-1'],['update-result-12-1']]){
    expect(()=>validatePlan([structuredClone(stage)],ids)).toThrow('TASK_PLAN_CRITERIA_MISMATCH')
  }
  expect(normalizePlanCriterionIds([{...stage,criterionIds:['1']}],['criterion-1'])[0]?.criterionIds).toEqual(['criterion-1'])
  expect(()=>validatePlan([{...stage,criterionIds:['1']}],['update-result-12-1'])).toThrow('TASK_PLAN_CRITERIA_MISMATCH')
})

it('merges an unwritten draft into its sole writer while preserving handoffs and shared prerequisites', () => {
  const draft: PlannedTask = {
    id: 'draft', kind: 'edit', goal: '计算总量并生成 total.json 的草稿', check: '核对汇总口径',
    criterionIds: ['a'], dependsOn: [], scope: { reads: ['data/input.json'], writes: [] },
  }
  const writer: PlannedTask = {
    id: 'write', kind: 'edit', goal: '写入 total.json', check: '回读', criterionIds: ['b'],
    dependsOn: ['draft'], scope: { reads: [], writes: ['total.json'] },
  }
  expect(mergePreparatoryStages([draft, writer])).toMatchObject([{
    id: 'write', dependsOn: [], criterionIds: ['a', 'b'],
    scope: { reads: ['data/input.json'], writes: ['total.json'] },
  }])
  expect(mergePreparatoryStages([{ ...draft, check: '等待用户确认' }, writer])).toHaveLength(2)
  expect(mergePreparatoryStages([draft, writer, { ...writer, id: 'another' }], { preserveParallel: true })).toHaveLength(3)
})

it('grounds the writing stage in the exact original output criterion', () => {
  const objective = '写入 report.md，列出来源。仅允许修改 report.md。'
  const acceptanceCriteria = acceptanceCriteriaFromObjective(objective)
  const contract = taskContract({ objective, acceptanceCriteria })
  const task: PlannedTask = {
    id: 'report', goal: '整理已采纳的资料与排除理由', check: '逐项核对来源',
    dependsOn: [], criterionIds: [acceptanceCriteria[0]!.id],
    scope: { reads: ['sources.md'], writes: ['report.md'] },
  }
  expect(resolveStageIntents([task], objective, contract)[0]?.kind).toBe('edit')
  expect(resolveStageIntents([{ ...task, kind: 'verify' }], objective, contract)[0]?.kind).toBe('verify')
  expect(resolveStageIntents([{ ...task, scope: { reads: [], writes: ['elsewhere.md'] } }], objective, contract)[0]?.kind).toBe('verify')
})

it('treats absolute workspace targets as the same paths for planning, execution and ownership', () => {
  const root = join(tmpdir(), 'work')
  const outside = join(tmpdir(), 'work-other', 'src', 'matches.ts')
  const target = join(root, 'src', 'matches.ts')
  const objective = '把现有截取逻辑提取为共享模块。仅允许修改 src/matches.ts src/index.ts。'
  const acceptanceCriteria = acceptanceCriteriaFromObjective(objective)
  const task: PlannedTask = {
    id: 'extract', goal: 'Extract the existing logic into the SDK', check: 'Verify the implementation',
    dependsOn: [], criterionIds: [acceptanceCriteria[0]!.id],
    scope: { reads: [], writes: [target] },
  }
  const contract = taskContract({ objective, acceptanceCriteria })
  const context = { intent: emptyIntent(), runId: 'run', updates: [], workspaceRoots: [root] }
  expect(resolveStageIntents([task], objective, contract, context)[0]?.kind).toBe('edit')
  expect(resolveStageIntents([{ ...task, kind: 'verify' }], objective, contract, context)[0]?.kind).toBe('verify')
  expect(resolveStageIntents([{ ...task, goal: 'Inspect the implementation' }], objective, contract, context)[0]?.kind).toBe('verify')
  expect(resolveStageIntents([{ ...task, scope: { reads: [], writes: [outside] } }], objective, contract, context)[0]?.kind).toBe('verify')
  const allow = (path: string) => assertExplicitToolRestriction(objective, 'fs.write', { path }, undefined, [root])
  expect(() => allow(target)).not.toThrow()
  expect(() => allow('src/matches.ts')).not.toThrow()
  expect(() => allow(outside)).toThrow('restricted')
  const sibling = { ...task, id: 'sibling', scope: { reads: [], writes: ['src/index.ts'] } }
  expect(reservedWrite([task, sibling], sibling, 'src/matches.ts', [root])).toBe(true)
  expect(reservedWrite([task, sibling], sibling, outside, [root])).toBe(false)
})

it('recovers only a complete graph with unreferenced, read-only, out-of-contract review leaves',()=>{
  const owner:PlannedTask={id:'owner',kind:'edit',goal:'deliver',check:'verify',criterionIds:['criterion-1'],dependsOn:[]}
  const stale:PlannedTask={id:'old',kind:'verify',goal:'recheck',check:'read',criterionIds:['update-result-99-1'],dependsOn:['owner']}
  const ids=owner.criterionIds
  expect(currentRecoveryStages([owner,stale],ids,ids)).toEqual([owner])
  for(const patch of [
    {kind:'edit' as const}, {scope:{reads:[],writes:['out.json']}}, {supersedes:['owner']},
    {criterionIds:[...ids,...stale.criterionIds]}, {id:'owner'}, {criterionIds:['unknown']},
  ]){
    const graph=[owner,{...stale,...patch}]
    expect(currentRecoveryStages(graph,ids,ids)).toBe(graph)
  }
  const graph=[owner,stale]
  expect(currentRecoveryStages(graph,ids,[...ids,...stale.criterionIds])).toBe(graph)
  expect(currentRecoveryStages(graph,[...ids,'b'],[...ids,'b'])).toBe(graph)
  const referenced=[{...owner,dependsOn:['old']},stale]
  expect(currentRecoveryStages(referenced,ids,ids)).toBe(referenced)
})

it('resolves a unique deliverable dependency without guessing among stages or weakening settlement identity', () => {
  const branch = { id:'build', goal:'Write output', check:'Read back', criterionIds:['a'], dependsOn:[], deliverableId:'output' }
  const joiner = { id:'join', goal:'Integrate output', check:'Verify', criterionIds:['a'], dependsOn:['output'] }
  const valid = resolvePlanDependencies([branch,joiner])
  expect(valid[1]?.dependsOn).toEqual(['build'])
  expect(()=>validatePlan(valid,['a'])).not.toThrow()
  expect(resolvePlanDependencies([branch,{...branch,id:'other'},joiner]).at(-1)?.dependsOn).toEqual(['output'])
  expect(resolvePlanDependencies([branch,{...branch,id:'output'},joiner]).at(-1)?.dependsOn).toEqual(['output'])
  expect(resolvePlanDependencies([branch,{...joiner,settledDependencies:['output']}]).at(-1)?.dependsOn).toEqual(['output'])
})

// Exercise preflight, dispatch, the stage classifier and both verification
// boundaries. A scripted reviewer tries to pass every stage without a build.
it.each([
  ['release','先不要修改文件。之后创建 ui.ts','accepted'],
  ['release','先不要修改 ui.ts。之后创建 ui.ts','accepted'],
  ['quoted','请把“不要修改 ui.ts”这段话写入新文件 ui.ts','accepted'],
  ['required','创建 ui.ts 文件，写入 export {}，必须构建','incomplete'],
  ['reminder','创建 ui.ts 文件，写入 export {}，不要忘记构建','incomplete'],
  ['start-level','创建 ui.ts 文件，写入 export {}','accepted'],
  ['source-spacing','创建 ui.ts 文件，写入 export {}。 不要联网。','accepted'],
  ['source-allowlist','创建 ui.ts 文件，写入 export {}。 仅允许修改 ui.ts other.ts。','accepted'],
  ['malformed-question','创建 ui.ts 文件，写入 export {}。','accepted'],
  ['unbound-external-check','创建 ui.ts 文件，写入 export {}。请验证结果。','accepted'],
  ['required-level','创建 ui.ts 文件，写入 export {}，必须构建','incomplete'],
  ['stale-source','创建 ui.ts 文件，写入 export {}','accepted'],
  ['strategy','创建 ui.ts 文件，写入 export {}','accepted'],
  ['strategy-repeat','创建 ui.ts 文件，写入 export {}','cancelled'],
  ['path-repair','创建 ui.ts 文件，写入 export {}','accepted'],
  ['path-repeat','创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect','读取 input.json，然后创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-check','读取 input.json，然后创建 ui.ts 文件，写入 export {}，必须构建','incomplete'],
  ['inspect-noise','读取 input.json，然后创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-mixed','读取 input.json，然后创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-rule-drift','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-check-drift','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-readback','读取 input.json，创建 ui.ts 文件，写入 export {}，回读核对。','accepted'],
  ['inspect-direct','读取 input.json。创建 ui.ts 文件，写入 export {}。回读核对。只使用文件工具。','accepted'],
  ['inspect-direct-refusal','读取 input.json。创建 ui.ts 文件，写入 export {}。回读核对。','incomplete'],
  ['inspect-direct-early','读取 input.json。创建 ui.ts 文件，写入 export {}。回读核对。','accepted'],
  ['inspect-complete','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-unresolved','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-observable','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-unsure','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-decision','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-truncated','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-invalid-repeat','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-wrong-source','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-strict','读取 input.json，创建 ui.ts 文件，写入 export {}，必须构建','incomplete'],
  ['inspect-citation-choice','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-citation','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-path','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-write-path','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-denied','读取 input.json，创建 ui.ts 文件，写入 export {}','incomplete'],
  ['inspect-text','读取 input.json，创建 ui.ts 文件，写入 export {}。最后告诉我有几个导出项。','accepted'],
  ['inspect-ordinary','读取 input.json，创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-check-dispute','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-uncertain','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-other-output','读取 input.json，创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-wrong','读取 input.json，然后创建 ui.ts 文件，写入 export {}','cancelled'],
  ['reanchor','读取 input.json，然后创建 ui.ts 文件，写入 export {}','accepted'],
  ['absolute-plan-scope','把页面初始化逻辑提取为共享模块。仅允许修改 ui.ts。','accepted'],
  ['review-mislabels-a-missing-write','创建 ui.ts 文件，写入 export {}。仅允许修改 ui.ts。','accepted'],
  ['stale-review','创建 ui.ts 文件，写入 export {}','accepted'],
  ['empty-final','创建 ui.ts 文件，写入 export {}','accepted'],
  ['empty-again-final','创建 ui.ts 文件，写入 export {}','unverifiable'],
  ['stale-final','创建 ui.ts 文件，写入 export {}','accepted'],
  ['review-down','创建 ui.ts 文件，写入 export {}','unverifiable'],
  ['review-truncated','创建 ui.ts 文件，写入 export {}','unverifiable'],
  ['bad-review','创建 ui.ts 文件，写入 export {}','incomplete'],
  ['bad-final','创建 ui.ts 文件，写入 export {}','unverifiable'],
  ['restated','创建 ui.ts 文件，写入 export {}','accepted'],
  ['inspect-missing','读取 input.json，然后创建 ui.ts 文件，写入 export {}','cancelled'],
  ['inspect-repeat','读取 input.json，然后创建 ui.ts 文件，写入 export {}','cancelled'],
  ['decision','读取 input.json，然后创建 ui.ts 文件，写入 export {}','cancelled'],
  ['output-choice','创建 ui.ts 文件，写入 export {}','cancelled'],
  ['copied','创建 ui.ts 文件，写入 export {}','accepted'],
  ['misquoted-check','创建 ui.ts 文件，写入 export {}','accepted'],
  ['bound-check','创建 ui.ts 文件，写入 export {}，必须构建','cancelled'],
  ['missing','创建 ui.ts 文件，写入 export {}','cancelled'],
  ['repeated','创建 ui.ts 文件，写入 export {}','cancelled'],
  ['conflict','创建 ui.ts 文件，写入 export {}','cancelled'],
  ['optional','创建 ui.ts 文件，写入 export {}，构建可选','accepted']
] as const)('resolves %s through the real Host and a synthetic provider',async (mode,text,expected)=>{
  const root=await mkdtemp(join(tmpdir(),'pulse-intent-'))
  const provider={provider:'openai-compatible',baseURL:'http://127.0.0.1:12345/v1',defaultModel:'fixture'} as const
  const direct=mode.startsWith('inspect-direct')
  const denied=mode==='inspect-denied'||mode==='inspect-direct-refusal'
  const host=createLocalHost({cwd:root,dataDir:join(root,'data'),approvalMode:direct||denied?'ask':'auto',taskController:true,provider,
    providerProfiles:{fixture:provider},providerModels:{fixture:{provider:'fixture',model:'fixture'}},
    activeModel:'fixture',assistantModel:'fixture',maxModelCalls:16,jarvis:{enabled:false}})
  const content=mode==='quoted'?'不要修改 ui.ts':'export {}'
  const answer=mode==='restated'?text:mode==='stale-source'?'目录已存在，保持原要求。':'解除写文件限制，继续创建 ui.ts'
  const ids=new Set(acceptanceCriteriaFromObjective(text).map(c=>c.id))
  const reply=(value:unknown,tool=false)=>Response.json({choices:[{
    message:tool?value:{content:typeof value==='string'?value:JSON.stringify(value)},
    finish_reason:tool?'tool_calls':'stop'}],usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}})
  const inspection=mode.startsWith('inspect')||mode==='reanchor'
  const inspectPlan=inspection&&mode!=='inspect-missing'&&mode!=='inspect-repeat'
  if(inspection) await writeFile(join(root,'input.json'),'{}')
  let plans=0, sent=false, read=false, reviews=0, finals=0, drift=false, unwrittenReply=false
  vi.stubGlobal('fetch',async (_url:unknown,init:RequestInit)=>{
    const {messages}=JSON.parse(String(init.body))
    const request=currentRequestText(messages),refs=suppliedRequestResults(messages).map(r=>r.id)
    if(request.includes('Check the proposed need for user input')){
      plans++
      expect(plans).toBe(3)
      expect(request).toContain(text)
      expect(request).not.toContain('input.json 有哪些字段')
      expect(request).not.toContain('inputQuery')
      const remaining=['inspect-rule-drift','inspect-check-drift','inspect-readback','inspect-complete'].includes(mode)?'none':mode==='inspect-unresolved'?'uncertain':mode==='inspect-observable'?'file_contents_or_existence':mode==='inspect-decision'?'business_rule':'separate_check'
      return reply({
        ruleId:mode==='inspect-rule-drift'?99:1,
        verificationId:mode==='inspect-check-drift'?99:mode==='inspect-readback'?1:0,
        remaining,reply:'file_link',
      })
    }
    if (request.includes('Classify the original file contract in one value')) {
      plans++
      const malformed=mode==='inspect-citation'||mode==='inspect-citation-choice'
      expect(plans).toBe(malformed?2:3)
      expect(request).toContain(text)
      expect(request).not.toContain('generated goal')
      expect(request).not.toContain('input.json 有哪些字段')
      return reply({decision:mode==='inspect-truncated'||mode==='inspect-citation'?'file_link':'clarify'})
    }
    if (request.includes('Resolve the original file contract')) {
      plans++
      expect(plans).toBe(2)
      expect(request).toContain(text)
      expect(request).not.toContain('input.json 有哪些字段')
      if(mode==='inspect-text'||mode==='inspect-decision'||mode==='inspect-ordinary')expect(request).toContain('inputQuery')
      if(mode==='inspect-denied')expect(request).not.toContain('inputQuery')
      expect(request).toContain('candidatePaths')
      expect(request).not.toContain('generated goal')
      expect(request).not.toContain('必须构建')
      if(mode==='inspect-truncated'||mode==='inspect-invalid-repeat')return Response.json({
        choices:[{message:{content:''},finish_reason:'length'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}
      })
      return reply({
        missing:['inspect-complete','inspect-unresolved','inspect-decision','inspect-observable'].includes(mode)?'user_decision':mode==='inspect-unsure'?'uncertain':mode==='inspect-ordinary'?'none':'file_facts',
        reply:mode==='inspect-text'?'include_text':'file_link',
        inputRole:mode==='inspect-wrong-source'?'mismatch':'source',
        outputRole:mode==='inspect-other-output'?'mismatch':'destination',
        verification:['inspect-rule-drift','inspect-check-drift','inspect-readback','inspect-uncertain'].includes(mode)?'uncertain':mode==='inspect-check-dispute'?'separate_check':'file_only',
      })
    }
    if (request.includes('Create an executable plan')) {
      plans++
      if(mode==='absolute-plan-scope')
        return reply({tasks:[{id:'create',goal:'Extract initialization into a shared module',check:'Verify the implementation',
          criterionIds:[...ids],dependsOn:[],scope:{reads:[],writes:[join(root,'ui.ts')]}}]})
      if(mode==='review-mislabels-a-missing-write')
        return reply({tasks:[{id:'create',kind:'edit',goal:'创建 ui.ts',check:'验证 ui.ts 文件内容',
          criterionIds:[...ids],dependsOn:[],scope:{reads:[],writes:['ui.ts']}}]})
      for (const id of request.match(/update-result-\d+-\d+/g)??[]) ids.add(id)
      const start = mode==='start-level' || mode==='required-level'
        ? {kind:'start',quote:text,stageIds:['create'],level:'required'}
        : {kind:'start',quote:text}
      const repair = mode==='copied' || mode==='missing' || mode==='repeated'
      const query={kind:'query',quote:'读取 input.json',paths:['input.json']}
      const intent=
        mode==='source-spacing'?{operations:[{...start,quote:text.replace('。 ','。')}]}:
        mode==='malformed-question'&&plans===1?{operations:[{...start,stageIds:['not-in-graph']}],question:'Can I inspect the source files?'}:
        mode==='unbound-external-check'?{operations:[{kind:'verify',quote:'请验证结果。',check:'integration',level:'required'}]}:
        (mode==='strategy'&&plans===1)||mode==='strategy-repeat'?{operations:[start,{kind:'parallel',quote:'(同上)',stageIds:['create'],scope:'shell'}]}:
        mode==='restated'&&plans===1?{operations:[{kind:'clarify',quote:text}],question:'请重述要求'}:
        ['inspect-text','inspect-decision','inspect-complete','inspect-unresolved'].includes(mode)&&plans===1?{operations:[query],question:'input.json 有哪些字段？'}:
        (mode==='inspect-citation'||mode==='inspect-citation-choice')&&plans===1?{operations:[query,{kind:'deliver',quote:'generated goal'}]}:
        (mode==='inspect-ordinary'||mode==='inspect-check-dispute')&&plans===1?{operations:[query,{kind:'verify',quote:text,check:'build',level:'required'}],question:'input.json 有哪些字段？'}:
        (mode==='inspect-check'||mode==='inspect-strict')&&plans===1?{operations:[start,{kind:'verify',quote:'必须构建',check:'build',level:'required'}],question:'input.json 存在吗？'}:
        mode==='inspect-noise'&&plans===1?{operations:[{kind:'query',quote:text,check:'integration'}],question:'需要先检查 input.json'}:
        mode==='inspect-mixed'&&plans===1?{operations:[{kind:'deliver',quote:'generated goal'}],question:'准备读取 input.json 并创建 ui.ts'}:
        mode==='reanchor'?{operations:[{kind:'query',quote:'inspect the input'},{kind:'deliver',quote:'create code'}]}:
        (mode==='path-repair'&&plans===1)||mode==='path-repeat'?{operations:[{...start,paths:['workspace/ui.ts'],stageIds:['create']}]}:
        mode==='decision'?{operations:[{kind:'clarify',quote:text}],question:'选择 input.json 的哪个字段？'}:
        mode==='output-choice'?{operations:[start],question:'是否覆盖 ui.ts？'}:
        inspection && (plans===1||mode==='inspect-repeat'||mode==='inspect-invalid-repeat')?{operations:[start],question:'input.json 有哪些字段？'}:
        inspectPlan?{operations:[query,start]}:
        mode==='stale-source'?(
        plans===1?{operations:[{kind:'query',quote:text}],question:'目录存在吗？'}:
        plans===2?{operations:[{kind:'query',quote:text,paths:['ui.ts']}]}:
        {operations:[{kind:'append',quote:answer}]}
      ):(mode==='misquoted-check' || mode==='bound-check') && plans===1?{operations:[
          start,{kind:'deliver',quote:'stage 1 description',scope:'write'},
          {kind:'verify',quote:mode==='bound-check'?'必须构建':'confirm stage 1',check:'build',level:'required'},
        ]}:mode==='conflict'?{operations:[{kind:'restrict',scope:'write',quote:'禁止写入'}]}:
        repair && (plans===1 || mode==='repeated')?{operations:[{kind:'start',quote:'create a source file'}],question:''}:
        mode==='missing'?undefined:
        mode!=='release'?{operations:[start],question:mode==='copied'?'  ':undefined}:
        plans===1?{operations:[{kind:'restrict',scope:'write',quote:text}],question:'文件写入要继续吗？'}:
        plans===2?{operations:[{kind:'resume',scope:'write',quote:answer}]}:undefined
      return reply({tasks:[{id:'create',kind:'edit',...(inspectPlan?{scope:{reads:[mode==='inspect-wrong'?'another.json':'input.json'],writes:['ui.ts']}}:{}),goal:'创建 ui.ts 文件',check:'ui.ts 存在',criterionIds:mode==='source-spacing'||mode==='source-allowlist'?[...ids].slice(0,-1):[...ids],dependsOn:[]}],intent})
    }
    if(request.includes('Verify ONLY the active')){
      reviews++
      if(mode==='review-mislabels-a-missing-write'&&reviews===1)
        return reply({status:'needs_work',evidenceRefs:[],note:'Delivery missing',issue:{
          type:'missing_delivery',criterionId:[...ids][0],gap:'Missing delivery',action:'Provide your response'
        }})
      if(mode==='review-down') return Response.json({error:{message:'temporary'}},{status:503})
      if(mode==='review-truncated') return Response.json({
        choices:[{message:{content:''},finish_reason:'length'}],usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}
      })
      const stale=mode==='bad-review'||(mode==='stale-review'&&reviews===1)
      return reply({status:'passed',evidenceRefs:stale?['result-9999']:refs,note:'file',untested:['build']})
    }
    if(request.includes('Independently verify every ORIGINAL')){
      finals++
      const stale=mode==='bad-final'||(mode==='stale-final'&&finals===1)
      const missing=mode==='empty-again-final'||(mode==='empty-final'&&finals===1)
      return reply({criteria:[...ids].map(id=>({criterionId:stale?'update-result-99-1':id,status:'passed',evidenceRefs:missing?[]:refs,rationale:'file'}))})
    }
    if(denied && request.includes('final user-facing reply'))return reply('未获得读取许可。')
    if(direct && !read){
      const {tools}=JSON.parse(String(init.body))
      expect(tools.map((t:{function:{name:string}})=>t.function.name).sort()).toEqual(['ask_input','fs_read','fs_write'])
      if(mode==='inspect-direct-early'&&!drift){
        drift=true
        return reply({content:'',tool_calls:[{id:'early',function:{name:'fs_write',arguments:JSON.stringify({path:'ui.ts',content})}}]},true)
      }
    }
    if(!drift && (mode==='inspect-path'||mode==='inspect-write-path'&&read)){
      drift=true
      const write=mode==='inspect-write-path'
      return reply({content:'',tool_calls:[{id:'drift',function:{name:write?'fs_write':'fs_read',
        arguments:JSON.stringify(write?{path:'other.ts',content}:{path:'/workspace/input.json'})}}]},true)
    }
    if(inspectPlan&&!read){
      read=true
      return reply({content:'',tool_calls:[{id:'input',function:{name:'fs_read',arguments:JSON.stringify({path:'input.json'})}}]},true)
    }
    if(mode==='review-mislabels-a-missing-write'&&!unwrittenReply){
      unwrittenReply=true
      return reply('已准备好文件内容。')
    }
    if (sent) return reply(mode==='inspect-text'?'已写入 ui.ts，导出项为零。':'done')
    if(mode==='review-mislabels-a-missing-write')
      expect(JSON.parse(String(init.body)).tools.map((tool:{function:{name:string}})=>tool.function.name)).toContain('fs_write')
    sent=true
    return reply({content:'',tool_calls:[{id:'unique',function:{name:'fs_write',arguments:JSON.stringify({path:'ui.ts',content})}}]},true)
  })
  try {
    await host.init()
    const c=await host.createConversation({cwd:root})
    const run=await host.sendMessage(c.id,{text})
    let waits=0
    for await (const e of run.events) if(e.type==='waiting'){
      if(direct&&!denied){
        const [pending]=await run.pendingInteractions()
        expect(pending?.kind).toBe('approval')
        expect(pending!.items[0]!.input).toMatchObject({
          tools:[{toolName:waits++===0?'fs.read':'fs.write',input:{path:sent?'ui.ts':'input.json'}}]
        })
        await run.reply(pending!.items[0]!.effectId,{approved:true})
        continue
      }
      if(denied){
        expect(++waits).toBe(1)
        const [pending]=await run.pendingInteractions()
        expect(pending?.kind).toBe('approval')
        await run.reply(pending!.items[0]!.effectId,{approved:false,reason:'declined'})
        continue
      }
      if (expected==='cancelled') {
        expect(e.data).toMatchObject({input:{toolName:'ask.input'}})
        if(mode==='inspect-decision'||mode==='inspect-uncertain'){
          const question=(await run.pendingInteractions())[0]!.items[0]!.input
          expect(question).toMatchObject({prompt:mode==='inspect-decision'?'这次处理应采用哪条业务规则？':'除文件回读外，还需要完成哪项验证？'})
        }
        expect(sent).toBe(false)
        waits++
        await run.cancel('unresolved test intent')
        break
      }
      expect(['release','stale-source','restated']).toContain(mode)
      const tool=waits++===0?'ask.input':'ask.confirm'
      expect(e.data).toMatchObject({input:{toolName:tool}})
      expect(sent).toBe(false)
      const pending=await run.pendingInteractions()
      await run.reply(pending[0]!.items[0]!.effectId,tool==='ask.confirm'?{value:'confirm'}:{text:answer})
    }
    if (expected==='cancelled') {
      expect((await run.outcome()).status).toBe('cancelled')
      expect(waits).toBe(1)
      expect(plans).toBe(['conflict','bound-check','decision','output-choice'].includes(mode)?1:['inspect-invalid-repeat','inspect-rule-drift','inspect-check-drift','inspect-decision','inspect-unresolved','inspect-uncertain'].includes(mode)?3:2)
      if(inspection)expect(read).toBe(false)
      await expect(readFile(join(root,'ui.ts'))).rejects.toMatchObject({code:'ENOENT'})
      return
    }
    if(denied){
      expect({waits,plans,sent}).toEqual({waits:1,plans:direct?0:2,sent:false})
      expect(await run.taskOutcome()).toMatchObject({status:expected,replanCount:0})
      await expect(readFile(join(root,'ui.ts'))).rejects.toMatchObject({code:'ENOENT'})
      return
    }
    if (['copied','misquoted-check','inspect','path-repair','strategy'].includes(mode)) expect(plans).toBe(2)
    if(mode==='source-spacing'||mode==='source-allowlist'||mode==='absolute-plan-scope') expect(plans).toBe(1)
    if(mode==='malformed-question') expect(plans).toBe(2)
    expect((await run.outcome()).status).toBe('succeeded')
    if(mode==='stale-source'||mode==='inspect-truncated'||mode==='inspect-observable'||mode==='inspect-complete'||mode==='inspect-readback') expect(plans).toBe(3)
    if(mode==='inspect-ordinary'||mode==='inspect-citation'||mode==='inspect-strict') expect(plans).toBe(2)
    if(direct){
      expect({plans,reviews,finals,drift}).toEqual({plans:0,reviews:1,finals:1,drift:mode==='inspect-direct-early'})
      expect((await run.taskOutcome())?.criteria.map(c=>c.criterionId)).toEqual([...ids])
    }
    expect(waits).toBe(direct||mode==='release'?2:mode==='stale-source'||mode==='restated'?1:0)
    if(mode==='review-down'||mode==='review-truncated'){
      const status=JSON.parse(await readFile(join(root,'data','conversations',c.id,'runs',run.id,'task-controller.json'),'utf8'))
      expect({plans,reviews,finals}).toEqual({plans:1,reviews:2,finals:0})
      expect(status.tasks[0]).toMatchObject({status:'blocked',reviewStatus:'unavailable',attempts:1,
        failure:{phase:'verification',recoverable:false,code:mode==='review-down'?'PROVIDER_HTTP_503':'OUTPUT_TRUNCATED'}})
      expect(await run.taskOutcome()).toMatchObject({reviewStatus:'unavailable',replanCount:0})
    }
    if(['stale-review','bad-review','stale-final','bad-final','empty-final','empty-again-final'].includes(mode)){
      const status=JSON.parse(await readFile(join(root,'data','conversations',c.id,'runs',run.id,'task-controller.json'),'utf8'))
      expect(plans,JSON.stringify({attempts:status.recoveryAttempts,reviews,finals})).toBe(1)
      expect((await run.taskOutcome())?.replanCount).toBe(0)
      if(mode.endsWith('-review'))expect(reviews).toBe(2)
      if(mode.endsWith('-final'))expect(finals).toBe(2)
      if(mode==='bad-review'){
        expect(status.tasks[0].failure).toMatchObject({code:'REVIEW_CITATIONS_INVALID',phase:'verification',recoverable:false})
        expect((await run.taskOutcome())?.reviewStatus).toBe('needs_work')
      }
      if(mode==='bad-final'||mode==='empty-again-final')expect((await run.taskOutcome())?.reviewStatus).toBe('unavailable')
    }
    expect((await run.taskOutcome())?.status).toBe(expected)
    expect(await readFile(join(root,'ui.ts'),'utf8')).toBe(content)
    const dir=join(root,'data','conversations',c.id,'runs',run.id)
    if(mode==='absolute-plan-scope'){
      const controller=JSON.parse(await readFile(join(dir,'task-controller.json'),'utf8'))
      expect(controller.tasks[0]).toMatchObject({kind:'edit',scope:{writes:['ui.ts']}})
    }
    if(mode==='review-mislabels-a-missing-write')expect(reviews).toBe(2)
    const {operations}=JSON.parse(await readFile(join(dir,'operations.json'),'utf8'))
    if(mode==='inspect-path'||mode==='inspect-write-path'){
      expect(drift).toBe(true)
      expect(plans).toBe(2)
      expect((await run.taskOutcome())?.replanCount).toBe(0)
      await expect(readFile(join(root,'other.ts'))).rejects.toMatchObject({code:'ENOENT'})
    }
    if(mode==='inspect-text'||mode==='inspect-ordinary'){
      const record=JSON.parse(await readFile(join(dir,'task-record.json'),'utf8'))
      expect(record.intent.rules.map((r:{delivery:string})=>r.delivery)).toEqual(mode==='inspect-text'?['file','text']:['file'])
      if(mode==='inspect-text')expect((await run.outcome()).text).toContain('导出项为零')
    }
    if(mode==='restated'){
      const record=JSON.parse(await readFile(join(dir,'task-record.json'),'utf8'))
      expect(record.intent.decisions).toHaveLength(1)
      expect(record.acceptanceCriteria.map((c:{id:string})=>c.id)).toEqual(acceptanceCriteriaFromObjective(text).map(c=>c.id))
    }
    if(inspectPlan)expect(operations).toMatchObject([
      {tool:'fs.read',path:'input.json',status:'succeeded'},
      {tool:'fs.write',path:'ui.ts',status:'succeeded'},
      {tool:'fs.read',path:'ui.ts',status:'succeeded'},
    ])
    expect(operations.filter((op:{tool:string})=>op.tool==='fs.write')).toMatchObject([{status:'succeeded'}])
    if(expected==='incomplete'&&mode!=='bad-review')expect(await readFile(join(dir,'task-controller.json'),'utf8')).toContain('REQUIRED_CHECK_MISSING: build')
  } finally {
    try { await host.close() } finally { vi.unstubAllGlobals(); await rm(root,{recursive:true,force:true}) }
  }
},process.platform==='win32'?180_000:30_000)

it.each([false,true])('keeps exact output ownership when invalid graphs fall back (missing write: %s)', async (missingWrite) => {
  const root=await mkdtemp(join(tmpdir(),'pulse-fallback-delivery-'))
  const provider={provider:'openai-compatible',baseURL:'http://127.0.0.1:12345/v1',defaultModel:'fixture'} as const
  const host=createLocalHost({cwd:root,dataDir:join(root,'data'),approvalMode:'auto',taskController:true,provider,
    providerProfiles:{fixture:provider},providerModels:{fixture:{provider:'fixture',model:'fixture'}},
    activeModel:'fixture',assistantModel:'fixture',maxModelCalls:16,jarvis:{enabled:false}})
  const text='计算 19 加 22，把结果写入 sum.json 的 total 字段。回读验证，最后告诉我合计和文件名。'
  await writeFile(join(root,'facts.txt'),'19 and 22\n')
  const answer='合计 41，文件名为 sum.json。'
  const ids=acceptanceCriteriaFromObjective(text).map(c=>c.id)
  let plans=0,work=0,summaries=0
  const reply=(message:object)=>Response.json({choices:[{message,finish_reason:'tool_calls' in message?'tool_calls':'stop'}],
    usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}})
  const structured=(body:object)=>reply({content:JSON.stringify(body)})
  vi.stubGlobal('fetch',async (_url:unknown,init:RequestInit)=>{
    const {messages}=JSON.parse(String(init.body))
    const request=currentRequestText(messages),refs=suppliedRequestResults(messages).map(r=>r.id)
    if(request.includes("You write Pulse's final user-facing reply")) {
      summaries++
      return Response.json({error:{message:'unavailable'}},{status:503})
    }
    if(request.includes('Create an executable plan')){
      plans++
      return structured({tasks:[{id:'invalid',goal:'计算',check:'核对',criterionIds:['not-an-id'],dependsOn:[]}]})
    }
    if(request.includes('Verify ONLY the active'))return structured({status:'passed',evidenceRefs:refs,note:'已核实'})
    if(request.includes('Independently verify every ORIGINAL'))return structured({
      criteria:ids.map(criterionId=>({criterionId,status:'passed',evidenceRefs:refs,rationale:'已核实'})),
    })
    work++
    if(missingWrite) return work===1 ? reply({content:'',tool_calls:[{id:'read-facts',function:{
      name:'fs_read',arguments:JSON.stringify({path:'facts.txt'}),
    }}]}) : reply({content:answer})
    if(work>2)return reply({content:answer})
    const input=work===1?{path:'sum.json',content:'{"total":41}'}:{path:'sum.json'}
    return reply({content:'',tool_calls:[{id:'op'+work,function:{
      name:work===1?'fs_write':'fs_read',arguments:JSON.stringify(input),
    }}]})
  })
  try {
    await host.init()
    const c=await host.createConversation({cwd:root})
    const run=await host.sendMessage(c.id,{text})
    const visible=[]
    for await(const event of run.events) {
      if(event.type==='waiting') throw Error('unexpected intervention')
      if(event.type==='text') visible.push(event.data)
    }
    const result=await run.outcome()
    const dir=join(root,'data','conversations',c.id,'runs',run.id)
    if(missingWrite){
      expect((await run.taskOutcome())?.status).not.toBe('accepted')
      const controller=JSON.parse(await readFile(join(dir,'task-controller.json'),'utf8'))
      expect([...controller.tasks,...controller.priorTasks]).toEqual(expect.arrayContaining([
        expect.objectContaining({id:expect.stringMatching(/^scoped-fallback/),kind:'edit',scope:{reads:[],writes:['sum.json']}}),
      ]))
      await expect(readFile(join(root,'sum.json'),'utf8')).rejects.toMatchObject({code:'ENOENT'})
      return
    }
    expect((await run.taskOutcome())?.status).toBe('accepted')
    expect(plans).toBe(2)
    expect(work).toBe(3)
    expect(await readFile(join(root,'sum.json'),'utf8')).toBe('{"total":41}')
    expect(result.text).toContain(answer)
    expect(result.text).toContain('[sum.json]')
    expect(visible).toEqual([result.text])
    expect(summaries).toBe(0)
    expect(JSON.parse(await readFile(join(dir,'task-controller.json'),'utf8')).updates).toEqual([])
    expect(JSON.parse(await readFile(join(dir,'outcome.json'),'utf8')).text).toBe(result.text)
  } finally {
    try { await host.close() } finally { vi.unstubAllGlobals(); await rm(root,{recursive:true,force:true}) }
  }
},process.platform==='win32'?180_000:30_000)

it('reserves explicit file mutations for their declaring stage without locking out an ordered shared editor', () => {
  const first:PlannedTask={id:'read',kind:'edit',goal:'read',check:'read',criterionIds:['first'],dependsOn:[],scope:{reads:['input.csv'],writes:[]}}
  const second:PlannedTask={...first,id:'save',dependsOn:['read'],scope:{reads:[],writes:['docs/report.md','out']}}
  const tasks=[first,second]
  expect(reservedWrite(tasks,first,'docs/report.md')).toBe(true)
  expect(reservedWrite(tasks,first,'./out/result.md')).toBe(true)
  expect(reservedWrite(tasks,first,'other/report.md')).toBe(false)
  expect(reservedWrite(tasks,second,'docs/report.md')).toBe(false)
  expect(reservedWrite(tasks,{...first,scope:{reads:[],writes:['docs/report.md']}},'docs/report.md')).toBe(false)
})
