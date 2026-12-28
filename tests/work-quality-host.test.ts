import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalHost } from '../packages/server/src/index.js'
import { currentRequestText, suppliedRequestResults } from './helpers/provider-request.js'

/** Real Host and filesystem. Both reviewers deliberately approve every candidate. */
async function replay(text: string, path: string, content?: string, qualityReviewEnabled = true, repair = false) {
  const root = await mkdtemp(join(tmpdir(), 'pulse-quality-'))
  const cwd = join(root, 'project'), dataDir = join(root, 'data')
  await mkdir(cwd)
  if (content === undefined) await writeFile(join(cwd, path), 'dark')
  const provider = { provider: 'openai-compatible' as const, baseURL: 'http://127.0.0.1:1/v1', defaultModel: 'fixture' }
  const host = createLocalHost({ cwd, dataDir, provider, activeModel: 'fixture', providerModels: { fixture: { provider: 'fixture', model: 'fixture' } }, providerProfiles: { fixture: provider }, maxModelCalls: 12, approvalMode: 'auto', jarvis: { enabled: false } })
  const reviews: string[] = []
  let sent = false, repaired = false
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const { messages } = JSON.parse(String(init?.body))
    const instruction = currentRequestText(messages)
    const results = suppliedRequestResults(messages)
    const evidenceRefs = [...new Set(results.map(r => r.id))]
    const reply = (value: unknown, tool_calls?: unknown[]) => Response.json({ choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value), tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 5 } })
    if (instruction.includes('Create an executable plan')) return reply({ tasks: [{ id: 'delivery', goal: text, check: text, kind: content === undefined ? 'analyze' : 'edit', criterionIds: ['criterion-1'], dependsOn: [] }] })
    if (instruction.includes('Verify ONLY the active')) return reply({ status: 'passed', evidenceRefs, note: 'OK' })
    if (instruction.includes('Independently verify every ORIGINAL')) {
      reviews.push(JSON.stringify(results))
      return reply({ criteria: [{ criterionId: 'criterion-1', status: 'passed', evidenceRefs, rationale: 'OK' }] })
    }
    if (!sent) {
      sent = true
      return reply('', [{ id: 'one', function: { name: content === undefined ? 'fs_read' : 'fs_write', arguments: JSON.stringify({ path, content }) } }])
    }
    if (repair && reviews.length && !repaired) {
      repaired = true
      return reply('', [{ id: 'repair', function: { name: 'fs_apply_patch', arguments: JSON.stringify({
        path, expectedHash: createHash('sha256').update(content!).digest('hex'), find: content, replace: '42',
      }) } }])
    }
    return reply(content === undefined ? 'dark' : '已完成')
  })
  try {
    const c = await host.createConversation()
    const run = await host.sendMessage(c.id, { text, qualityReviewEnabled })
    for await (const _ of run.events) { /* drain through durable settlement */ }
    const result = await run.outcome()
    expect(result.status).toBe('succeeded')
    const task = await run.taskOutcome()
    expect(task).toBeDefined()
    expect(await readFile(join(cwd, path), 'utf8')).toBe(repair ? '42' : content ?? 'dark')
    const dir = join(dataDir, 'conversations', c.id, 'runs', run.id)
    expect(JSON.parse(await readFile(join(dir, 'task-outcome.json'), 'utf8')).status).toBe(task?.status)
    const operations = JSON.parse(await readFile(join(dir, 'operations.json'), 'utf8')).operations.map((o: {tool: string}) => o.tool)
    return { task: task!, reviews, calls: mock.mock.calls.length, answer: result.text, operations }
  } finally {
    await host.close()
    mock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}
it.each(['42','17'])('checks literal output before trusting positive reviewers (%s)', async value => {
  const r = await replay('创建 answer.txt，文件内容必须是 42。', 'answer.txt', value)
  expect(r.task.status).toBe(value === '42' ? 'accepted' : 'incomplete')
  if (value === '42') expect(r.calls).toBeLessThanOrEqual(4)
  expect(r.reviews[0]).toContain('"content":"' + value + '"')
  expect(r.operations.filter((name:string) => name === 'fs.write')).toHaveLength(1)
}, 30000)
it('accepts a successful correction only after a second matching readback', async () => {
  const r = await replay('创建 answer.txt，文件内容必须是 42。', 'answer.txt', '17', true, true)
  expect(r.task.status).toBe('accepted')
  expect(r.reviews[0]).toContain('"content":"17"')
  expect(r.reviews.at(-1)).toContain('"content":"42"')
  expect(r.operations).toEqual(['fs.write','fs.read','fs.apply_patch','fs.read'])
}, 30000)
it('cannot accept an implementation with no requested execution', async () => {
  const r = await replay('创建 add.ts 导出求和函数 add 并运行 node --test。', 'add.ts', 'export const add=(a:number,b:number)=>a-b')
  expect(r.task.status).not.toBe('accepted')
  expect(r.task.criteria[0]?.rationale).toMatch(/node --test/)
  expect(r.operations).not.toContain('shell.exec')
}, 30000)
it('retains a failed deterministic check when quality review is disabled', async () => {
  const r = await replay('创建 answer.txt，文件内容必须是 42。','answer.txt','17',false)
  expect(r.task.criteria[0]?.status).toBe('not_met')
  expect(r.task.reviewStatus).toBe('skipped')
}, 30000)
it.each(['无效', '错误'])('requires CLI evidence consistently for %s参数', async wording => {
  const r = await replay('创建 CLI 脚本 cli.mjs，让' + wording + '参数报错。','cli.mjs','if (process.argv.length > 2) throw Error("invalid")')
  expect(r.task.status).toBe('incomplete')
  expect(r.task.criteria[0]?.rationale).toMatch(/^EVIDENCE_REQUIRED:.*CLI entry point/)
  expect(r.operations.filter((name:string) => name === 'fs.write')).toHaveLength(1)
},30000)
it('handles one scalar read within two calls', async () => {
  const r = await replay('读取 theme.txt 并告诉我当前主题。','theme.txt')
  expect(r.task.status).toBe('accepted')
  expect(r.answer).toContain('dark')
  expect(r.operations).toEqual(['fs.read'])
  expect(r.calls).toBeLessThanOrEqual(2)
}, 30000)
