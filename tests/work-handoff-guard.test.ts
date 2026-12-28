import { expect, it } from 'vitest'
import { deniedCommand, earlyHandoffQuestion, handoffDecision, handoffPending, handoffPrerequisites } from '../packages/server/src/task-controller/interaction-guard.js'
import { compactReviewReads } from '../packages/server/src/task-controller/read-coverage.js'
import type { JsonValue, ResultMeta, StepContext } from '@hunterzhu/pulse-runtime'

function snapshot(rows: Array<[JsonValue, JsonValue]>) {
  const meta = rows.map(
    ([question], i) =>
      ({
        ref: 'result-' + i,
        effectKind: question === 'write' ? 'tool' : 'human',
        outcomeStatus: 'succeeded',
        ...(question === 'write' ? { toolName: 'fs.write' } : { humanQuestion: question }),
        privacy: 'public',
        derivedFrom: [],
        sizeBytes: 10,
        hash: 'fixture',
        producer: { kind: 'effect', id: 'e' + i },
      } as ResultMeta)
  )
  const results = { list: () => meta, read: (ref: string) => rows[Number(ref.split('-')[1])]?.[1] }
  return { results: results as StepContext<JsonValue>['results'] }
}
it('keeps the handoff open across unrelated approvals, empty replies, and early asks', () => {
  const write: [JsonValue, JsonValue] = ['write', { path: 'part.json' }]
  const ask: JsonValue = { kind: 'ask', toolName: 'ask.input' }
  const goal = '先生成 part.json，随后等我确认再生成报告。'
  expect(
    handoffPending(
      snapshot([[ask, { text: '确认' }], write, [{ tools: [] }, { approved: true }], [ask, { text: '  ' }]]),
      goal
    )
  ).toBe(true)
  expect(handoffPending(snapshot([write, [ask, { text: '调整交付内容' }]]), goal)).toBe(false)
  expect(handoffPending(snapshot([write]), '文档中引用“先生成 part.json，随后等我确认”。')).toBe(false)
})

it('binds the first delivery without treating a later allowed file as an executed decision', () => {
  expect(handoffPrerequisites('先汇总收入，写入 gross.json，格式 {"total":整数}。随后等我确认再生成分区文件。只允许修改 gross.json net.json。')).toEqual(['gross.json'])
  expect(handoffPrerequisites('展示这句示例：“先写入 part.json，随后等我确认”。')).toEqual([])
})
it('blocks exact declined commands across sync and background forms while retaining cwd and argv distinctions', () => {
  const input = { command: 'node', args: ['--test', 'a.test.mjs'] }
  const ctx = snapshot([[{ tools: [{ toolName: 'shell.exec', input }] }, { approved: false }]])
  expect(deniedCommand(ctx, 'shell.start', { ...input, cwd: '.' })).toBe(true)
  expect(deniedCommand(ctx, 'shell.exec', { ...input, cwd: 'src' })).toBe(false)
  expect(deniedCommand(ctx, 'shell.exec', { ...input, args: [...input.args, ''] })).toBe(false)
  expect(deniedCommand(ctx, 'shell.exec', { ...input, timeoutMs: 8000 })).toBe(true)
})

it('does not settle the handoff from a negative response or a same-suffix file', () => {
  const goal = '先生成 gross.json，随后等我确认。'
  expect(handoffPending(snapshot([['write', { path: 'ross.json' }]]), goal)).toBe(false)
  expect(
    handoffPending(
      snapshot([
        ['write', { path: 'gross.json' }],
        [{ kind: 'ask', toolName: 'ask.input' }, { text: '不确认' }],
      ]),
      goal
    )
  ).toBe(true)
})
it('projects only a receipt-bound handoff answer after the first write, preserving the exact user revision', () => {
  const goal = '先生成 part.json，随后等我确认再生成报告。'
  const write: [JsonValue, JsonValue] = ['write', { path:'part.json' }]
  const reply = '取消原报告，改为写摘要。'
  const bound: [JsonValue, JsonValue] = [
    {kind:'ask',toolName:'ask.input',toolCallId:'open-handoff'},
    {userText:reply,text:'wrapper text'},
  ]
  expect(handoffDecision(snapshot([write,bound]),goal)).toEqual({pending:false,ref:'result-1',answer:reply})
  expect(handoffDecision(snapshot([bound,write]),goal)).toEqual({pending:true})
  expect(handoffDecision(snapshot([write,[{kind:'ask',toolName:'ask.input'},{text:reply}]]),goal)).toEqual({pending:false})
})
it('keeps a genuine business question available before the first delivery but rejects premature confirmation', () => {
  const goal = '先生成 part.json，随后等我确认再生成报告。'
  const pending = handoffDecision(snapshot([]),goal)
  expect(earlyHandoffQuestion('ask.confirm',{prompt:'May I write the file?'},pending)).toContain('first file')
  expect(earlyHandoffQuestion('ask.input',{prompt:'May I write the file?',defaultValue:'YES'},pending)).toContain('first file')
  expect(earlyHandoffQuestion('ask.input',{prompt:'Which region should be included?'},pending)).toBeUndefined()
  const written = handoffDecision(snapshot([['write',{path:'part.json'}]]),goal)
  expect(earlyHandoffQuestion('ask.confirm',{prompt:'Continue?'},written)).toBeUndefined()
})
it('tracks gaps at byte boundaries across compression without joining versions or revealing text', async () => {
  const { readCoverage } = await import('../packages/server/src/task-controller/read-coverage.js')
  const rows: JsonValue[] = [
    { path: 'batch', hash: 'first', offset: 0, content: '中', nextOffset: 3 },
    { path: 'batch', hash: 'first', offset: 4, content: 'tail', nextOffset: null },
  ]
  const results = {
    list: () =>
      rows.map((_, i) => ({
        ref: String(i),
        effectKind: 'tool',
        toolName: 'fs.read',
        privacy: 'public',
        outcomeStatus: 'succeeded',
      })),
    read: (ref: string) => rows[Number(ref)],
  } as StepContext<JsonValue>['results']
  expect(readCoverage(results)?.resume[0]).toEqual({ ref: '1', offset: 3 })
  rows.push({ path: 'batch', hash: 'first', offset: 3, content: ' ', nextOffset: 4 })
  expect(readCoverage(results)?.observedThroughEOF).toBe(1)
  rows.push({ path: 'batch', hash: 'second', offset: 4, content: 'secret tail', nextOffset: null })
  expect(readCoverage(results)?.observedThroughEOF).toBe(0)
  expect(JSON.stringify(readCoverage(results))).not.toContain('tail')
})

it('distinguishes a redundant edit confirmation from a requested handoff or an unresolved choice', async () => {
  const { workQuestion } = await import('../packages/server/src/task-controller/interaction-guard.js')
  const objective = '修复账本去重并保留现有接口。仅允许修改 lib/ledger.mjs。不要改其他文件。'
  const scoped = { decisionScope:'lib/ledger.mjs', prompt:'是否开始修改？' }
  expect(workQuestion('ask.confirm',scoped,{pending:false},objective,[])).toContain('already in the requested edit scope')
  expect(workQuestion('ask.confirm',scoped,{pending:true},objective,[])).toBeUndefined()
  expect(workQuestion('ask.confirm',scoped,{pending:false,prerequisitePending:true},objective,[])).toContain('first file')
  expect(workQuestion('ask.choice',scoped,{pending:false},objective,[])).toBeUndefined()
  expect(workQuestion('ask.confirm',{...scoped,decisionScope:'other.mjs'},{pending:false},objective,[])).toBeUndefined()
  expect(workQuestion('ask.confirm',scoped,{pending:false},'只读检查。仅允许修改 lib/ledger.mjs。',[])).toBeUndefined()
})

it('keeps a running branch from asking to start its unfinished successor', async () => {
  const { prematureStageConfirmation } = await import('../packages/server/src/task-controller/interaction-guard.js')
  const stage=(id:string,status:'running'|'passed'|'pending',dependsOn:string[])=>({id,status,dependsOn,
    goal:id,check:id,criterionIds:['c'],attempts:1,evidenceRefs:[]})
  const branch=stage('stage-costs','running',[])
  const successor=stage('stage-4-compute-balance','pending',[branch.id,'stage-income'])
  const scopes=[branch,successor,stage('stage-income','running',[])]
  expect(prematureStageConfirmation('ask.confirm',{decisionScope:'compute-balance'},branch.id,scopes)).toContain('depends on this active assignment')
  expect(prematureStageConfirmation('ask.confirm',{decisionScope:successor.id},branch.id,scopes)).toContain('depends on this active assignment')
  expect(prematureStageConfirmation('ask.choice',{decisionScope:successor.id},branch.id,scopes)).toBeUndefined()
  expect(prematureStageConfirmation('ask.confirm',{decisionScope:branch.id},branch.id,scopes)).toBeUndefined()
  expect(prematureStageConfirmation('ask.confirm',{decisionScope:successor.id},branch.id,[{...branch,status:'passed'},successor])).toBeUndefined()
})

it('checks a mixed total before the first handoff write without guessing which source belongs to the request', async () => {
  const { compositeHandoffTotal } = await import('../packages/server/src/task-controller/interaction-guard.js')
  const objective = '按有效记录计算收入，写入 first.json。随后等我确认再生成明细。'
  const rows: Array<{receipt:JsonValue; args:JsonValue}> = []
  const receipt = (files:string[],value:number,directory?:string) => {
    rows.push({args:{operation:'sum',field:'amount',...(directory?{directory,extension:'json'}:{files})},receipt:{files:files.length,inputHash:String(rows.length),rows:1,excluded:0,included:1,
      groups:[{key:[],value,count:1}],sources:files.map(path=>({path,hash:'hash'}))}})
  }
  receipt(['receipts.json'],25)
  receipt(['expenses.json'],5)
  const results = {
    list: () => rows.map(({args},i)=>({ref:String(i),effectKind:'tool',toolName:'data.aggregate',privacy:'public',outcomeStatus:'succeeded',toolArguments:args})),
    read: (ref:string) => rows[Number(ref)]?.receipt,
  } as StepContext<JsonValue>['results']
  const check=(path:string,total:number)=>compositeHandoffTotal({results},'fs.write',{path,content:JSON.stringify({total})},objective)
  const independent = rows.splice(0)
  receipt(['receipts.json','expenses.json'],30)
  expect(check('first.json',30)).toContain('combined independent inputs')
  rows.splice(0,rows.length,...independent)
  expect(check('first.json',30)).toContain('separate source selections (0, 1)')
  expect(check('first.json',25)).toBeUndefined()
  expect(check('detail.json',30)).toBeUndefined()
  receipt(['receipts.json','expenses.json'],30,'.')
  expect(check('first.json',30)).toContain('separate source selections')
  expect(check('first.json',25)).toBeUndefined()
  receipt(['receipts.json','expenses.json'],30)
  expect(check('first.json',30)).toContain('separate source selections')
  expect(compositeHandoffTotal({results},'fs.write',{path:'first.json',content:'{"total":30}'},
    '合并 receipts.json 与 expenses.json 的记录，写入 first.json。随后等我确认再继续。')).toBeUndefined()
})

it('compacts only identical successful read evidence in the review payload', () => {
  const fileRead: ResultMeta = {
    ref: 'original', toolName: 'fs.read', effectKind: 'tool', outcomeStatus: 'succeeded',
    privacy: 'public', derivedFrom: [], hash: 'same-window', sizeBytes: 100,
    producer: { kind: 'effect', id: 'origin' },
  }
  const rows: ResultMeta[] = [
    fileRead, { ...fileRead, ref: 'local-copy' }, { ...fileRead, ref: 'new-window', hash: 'different-offset' },
    { ...fileRead, ref: 'new-version', hash: 'different-file-hash' },
    { ...fileRead, ref: 'failed', outcomeStatus: 'failed' }, { ...fileRead, ref: 'private', privacy: 'private' },
    { ...fileRead, ref: 'write', toolName: 'fs.write' },
    { ...fileRead, ref: 'retrieved', toolName: 'task.evidence', toolArguments: { ref: 'source-1' } },
    { ...fileRead, ref: 'retrieved-again', toolName: 'task.evidence', toolArguments: { ref: 'source-1' } },
    { ...fileRead, ref: 'different-source', toolName: 'task.evidence', toolArguments: { ref: 'source-2' } },
  ]
  const refs = rows.map(row => row.ref)
  const meta = (ref: string) => rows.find(row => row.ref === ref)
  expect(compactReviewReads({ meta }, refs, new Set(['local-copy']))).toEqual(
    refs.filter(ref => ref !== 'original' && ref !== 'retrieved-again')
  )
  expect(refs).toHaveLength(rows.length)
})

it('keeps the observed original and current versions plus write receipts in large reviews', async () => {
  const path = await import('node:path')
  const { tmpdir } = await import('node:os')
  const root = path.join(tmpdir(),'review-windows')
  const { compactVersionedReviewReads, readCoverage } = await import('../packages/server/src/task-controller/read-coverage.js')
  const read = (path:string,hash:string,offset:number,nextOffset:number|null,content:string) => ({path,hash,offset,nextOffset,content})
  const rows: Array<{tool:string;value:JsonValue}> = [
    {tool:'fs.read',value:read(path.join(root,'app.ts'),'old',0,4,'abcd')},
    {tool:'fs.read',value:read('app.ts','old',0,2,'ab')},
    {tool:'fs.read',value:read('app.ts','old',2,null,'cdef')},
    {tool:'fs.write',value:{path:'app.ts',hash:'middle'}},
    {tool:'fs.read',value:read('app.ts','middle',0,null,'between')},
    {tool:'shell.exec',value:{code:1}},
    {tool:'fs.write',value:{path:'app.ts',hash:'new'}},
    {tool:'fs.read',value:read('app.ts','new',0,3,'one')},
    {tool:'fs.read',value:read('app.ts','new',3,null,'two')},
    {tool:'shell.exec',value:{code:0}},
  ]
  const refs = rows.map((_,i)=>'result-'+i)
  const results = { meta: (ref:string) => ({effectKind:'tool',privacy:'public',outcomeStatus:'succeeded',toolName:rows[refs.indexOf(ref)]!.tool}),
    read: (ref:string)=>rows[refs.indexOf(ref)]?.value,
    list: ()=>refs.map(ref=>({ref,effectKind:'tool',toolName:rows[refs.indexOf(ref)]!.tool,privacy:'public',outcomeStatus:'succeeded'})),
  } as StepContext<JsonValue>['results']
  expect(compactVersionedReviewReads(results,refs,root)).toEqual(refs.filter((_,i)=>i!==1&&i!==4))
  expect(compactVersionedReviewReads(results,refs.filter((_,i)=>i!==8),root)).toContain('result-4')
  expect(readCoverage(results,root)?.recentComplete).toEqual([{path:'app.ts',ref:'result-8'}])
})

it('provides bounded continuation paths after compaction from settled inventory and reads', async () => {
  const { readCoverage } = await import('../packages/server/src/task-controller/read-coverage.js')
  const values: Record<string,JsonValue> = {
    'r1':{path:'docs',entries:['read.md','partial.md','unread.md']},
    'r2':{path:'docs/read.md',hash:'complete',offset:0,nextOffset:null,content:'a'},
    'r3':{path:'docs/partial.md',hash:'partial',offset:0,nextOffset:1,content:'a'},
  }
  const list = Object.keys(values).map((ref,i)=>({ref,effectKind:'tool',toolName:i===0?'fs.list':'fs.read',privacy:'public',outcomeStatus:'succeeded'}))
  const results={list:()=>list,meta:(ref:string)=>list.find(r=>r.ref===ref),read:(ref:string)=>values[ref]} as StepContext<JsonValue>['results']
  const { tmpdir } = await import('node:os')
  const progress=readCoverage(results,tmpdir())
  expect(progress?.pendingSources).toEqual([{listingRef:'r1',selection:'directory',listed:3,readThroughEOF:1,
    unreadOrPartial:['docs/partial.md','docs/unread.md']}])
  expect(progress?.resume).toEqual([{ref:'r3',offset:1}])
})

it('bounds read windows across an entire model proposal, including queued tool waves', async () => {
  const { readProposalLimit, oversizedReads } = await import('../packages/server/src/task-controller/read-coverage.js')
  const limit=readProposalLimit(32768,4096)!
  const calls=Array.from({length:38},(_,i)=>({name:i%2?'fs.read':'fs_read',input:{path:'part-'+i+'.json'}}))
  expect(limit).toBe(6)
  expect(oversizedReads({toolCalls:calls},limit)).toBe(true)
  expect(oversizedReads({toolCalls:calls.slice(0,limit)},limit)).toBe(false)
  expect(oversizedReads({toolCalls:calls.map(call=>({...call,name:'fs.write'}))},limit)).toBe(false)
  expect(readProposalLimit()).toBeUndefined()
  expect(readProposalLimit(128000)).toBeGreaterThan(limit)
})

it('separates a bound affirmative choice from capacity, cancellation and mismatched labels', () => {
  const goal = 'Create one.txt, then wait for confirmation before finishing'
  const query = {
    kind: 'ask',
    type: 'choice',
    toolName: 'ask.choice',
    toolCallId: 'work:effect-220:102:call-1',
    options: [
      { label: 'Continue', value: 'continue' },
      { label: 'Stop', value: 'stop' },
    ],
  }
  const pending = (question: JsonValue, value: string) =>
    handoffPending(
      snapshot([
        ['write', { path: 'one.txt' }],
        [question, { value }],
      ]),
      goal
    )
  expect(pending(query, 'continue')).toBe(false)
  expect(pending(query, 'stop')).toBe(true)
  expect(pending({ ...query, toolCallId: '' }, 'continue')).toBe(true)
  expect(pending({ ...query, options: [{ label: 'Stop', value: 'continue' }] }, 'continue')).toBe(true)
  expect(
    pending({ ...query, toolName: 'ask.confirm', options: [{ label: '确认 / Confirm', value: 'confirm' }] }, 'confirm')
  ).toBe(false)
})

it('preserves a confirmation barrier on longer refusals and unrelated replies', () => {
  const goal = '先生成 part.json，随后等我确认。'
  const pending = (text: string, objective = goal) => handoffPending(snapshot([
    ['write', {path: 'part.json'}],
    [{kind: 'ask', toolName: 'ask.input'}, {text}],
  ]), objective)
  for (const text of ['先不要继续，等我核对。', '确认之前先暂停', '进度如何？', '可以先看看吗？', 'Not yet, wait for a review.', 'I need more time']) {
    expect(pending(text), text).toBe(true)
  }
  expect(pending('确认，继续。')).toBe(false)
  expect(pending('取消后续表格，改为只写结论。')).toBe(false)
  expect(pending('蓝色', '先生成 part.json，随后等我回复。')).toBe(false)
})

it('requires affirmative intent across conditions, unfinished decisions and partial requests', () => {
  const pending = (text: string) => handoffPending(snapshot([
    ['write', {path:'draft.md'}], [{kind:'ask', toolName:'ask.input'}, {text}],
  ]), '先生成 draft.md，然后等我确认再写总结。')
  for (const text of ['确认前请勿继续', '可以先展示一下内容，我还没决定', '确认之前先看一下草稿', '可以先展示内容', 'Yes, before that show me the draft']) {
    expect(pending(text), text).toBe(true)
  }
  for (const text of ['好的，继续', '确认，继续。', 'Yes, please proceed.']) expect(pending(text)).toBe(false)
})

it('suppresses each declined command in a mixed batch without matching a different command', () => {
  const first = {command:'node',args:['--test','sample.mjs']}
  const second = {command:'node',args:['--version']}
  const commands = [first,second].map(input => ({toolName:'shell.exec', input}))
  const ctx = snapshot([[{ tools: [{toolName:'fs.read',input:{}},...commands] }, {approved:false}]])
  expect(deniedCommand(ctx,'shell.start',first)).toBe(true)
  expect(deniedCommand(ctx,'shell.exec',second)).toBe(true)
  expect(deniedCommand(ctx,'shell.exec',{...second,cwd:'elsewhere'})).toBe(false)
  expect(deniedCommand(snapshot([[{tools:commands},{approved:true}]]),'shell.exec',first)).toBe(false)
})

it('continues only new public read progress, never a failed read, write or pending user decision',async()=>{
  const {batchReadCheckpoint}=await import('../packages/server/src/task-controller/read-coverage.js')
  const results={
    meta:(ref:string)=>({toolName:ref==='listing'?'fs.glob':ref==='write'?'fs.write':'fs.read',effectKind:'tool',
      privacy:ref==='private'?'private':'public',outcomeStatus:ref==='error'?'failed':'succeeded'}),
    read:(ref:string)=>ref==='listing'?{matches:[{},{}]}:{path:'source.json',hash:'abc',content:'[]',offset:0,nextOffset:null},
  } as StepContext<JsonValue>['results']
  const partial='尚未完成汇总。'
  const refs=['listing','first']
  expect(batchReadCheckpoint(results,refs,partial)).toEqual({count:1,lastRead:'first'})
  expect(batchReadCheckpoint(results,[...refs,'same-file'],partial,1)).toBeUndefined()
  for(const name of ['private','error','write']) expect(batchReadCheckpoint(results,[...refs,name],partial)).toBeUndefined()
  expect(batchReadCheckpoint(results,refs,'尚未完成，等待确认。')).toBeUndefined()
  expect(batchReadCheckpoint(results,refs,'已经完成汇总。')).toBeUndefined()
})
it('does not reuse an intent clarification to authorize a separate file handoff',()=>{
 const rows=snapshot([['write',{path:'part.json'}],[{kind:'ask',toolName:'ask.input',decisionScope:'intent-clarification'},{text:'确认'}]])
 expect(handoffPending(rows,'先生成 part.json，随后等我确认再生成报告。')).toBe(true)
})
