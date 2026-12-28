import { mkdtemp, writeFile, mkdir, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { WorkspacePages } from '../../packages/server/dist/workspace-pages.js'
import { freezeCheckDefinitions, captureCheck } from '../../packages/server/dist/check-receipt.js'
import { ProjectIndex } from '../../packages/server/dist/project-index.js'

for (const count of [10_000, 50_000]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pulse-search-scale-')))
  const start = performance.now()
  try {
    for (let i = 0; i < count; i += 100) {
      const folder = join(root, 'group' + i)
      await mkdir(folder)
      await Promise.all(
        Array.from({ length: 100 }, (_, n) =>
          writeFile(join(folder, n + '.ts'), 'export const unique' + (n + i) + '=true\n')
        )
      )
    }
    const began = performance.now(),
      pager = new WorkspacePages()
    const scan = async (q) => {
      let cursor,
        pages = 0,
        items = 0,
        checked = 0
      do {
        const result = await pager.page(root, { ...q, path: '.', cursor }, 'scale')
        assert(result.checked > checked)
        assert(++pages < 200)
        cursor = result.nextCursor
        checked = result.checked
        items += result.entries.length + result.matches.length
      } while (cursor)
      assert.equal(checked, count + count / 100)
      return { items, pages, checked }
    }
    const search = await scan({ query: 'unique' + (count - 1) + '=' })
    assert.equal(search.items, 1)
    const glob = await scan({ pattern: '**/*.ts', limit: 1000 })
    assert.equal(glob.items, count)
    const store = await mkdtemp(join(tmpdir(), 'pulse-checks-'))
    const admissionStart = performance.now()
    try {
      await freezeCheckDefinitions(root, store, false, true, 4)
      const scoped = await captureCheck(root, root, 'node', ['--check', 'group0/0.ts'], false, 4)
      assert.equal(scoped.scope.mode, 'explicit')
      assert(scoped.files['group0/0.ts'])
      if (count > 20000)
        await assert.rejects(captureCheck(root, root, 'node', ['--test'], false, 4), { code: 'CHECK_SCOPE_TOO_LARGE' })
    } finally {
      await rm(store, { recursive: true, force: true })
    }
    const admissionAndCheckMs = performance.now() - admissionStart
    const index = new ProjectIndex()
    const before = await index.query('impact', root, 'group0/0.ts', 'A')
    await writeFile(join(root, 'group0/0.ts'), 'export const revision=true')
    const after = await index.query('impact', root, 'group0/0.ts', 'A')
    assert(before.target?.hash && after.target?.hash && after.target.hash !== before.target.hash)
    const scanMs = performance.now() - began
    const data = await mkdtemp(join(tmpdir(), 'pulse-scale-host-'))
    let host
    try {
      host = await verifyHost(root, data, count)
    } finally {
      await rm(data, { recursive: true, force: true })
    }
    console.log(
      JSON.stringify({
        count,
        host,
        admissionAndCheckMs,
        search,
        glob,
        scanMs,
        totalMs: performance.now() - start,
        maxRss: process.resourceUsage().maxRSS,
      })
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// Same sandbox, admission, paging, stage and independent review entry points
// as Work. Only the model is replaced. The callback never opens a socket.
async function verifyHost(cwd, dataDir, count) {
  const { createLocalHost } = await import('../../packages/server/dist/index.js')
  const { acceptanceCriteriaFromObjective } = await import('../../packages/server/dist/task.js')
  const { currentRequestText, retainedRequestResults, suppliedRequestResults } = await import(
    '../../tests/helpers/provider-request.ts'
  )
  const { readFile } = await import('node:fs/promises')
  const provider = {
    provider: 'openai-compatible',
    baseURL: 'http://127.0.0.1:1/v1',
    defaultModel: 'offline',
    maxContextTokens: 500000,
    maxOutputTokens: 4096,
  }
  const query = 'unique' + (count - 1) + '='
  const path = 'group' + (count - 100) + '/99.ts'
  const goal = '查找 ' + query + ' 的位置，检查对应文件和影响范围，只读，不修改。'
  const ids = acceptanceCriteriaFromObjective(goal, undefined, 2).map((c) => c.id)
  const host = createLocalHost({
    cwd,
    dataDir,
    logDir: join(dataDir, 'logs'),
    taskAdmissionDirectory: join(dataDir, 'admission'),
    provider,
    activeModel: 'offline',
    activeProviderCode: 'offline',
    providerProfiles: { offline: provider },
    providerModels: {
      offline: { provider: 'offline', model: 'offline', maxContextTokens: 500000, maxOutputTokens: 4096 },
    },
    taskController: true,
    allowNetwork: false,
    approvalMode: 'auto',
    jarvis: { enabled: false },
    persistenceBackend: 'json',
  })
  const previous = globalThis.fetch
  let calls = 0,
    checked = 0,
    pages = 0,
    hits = 0,
    phase = 'search',
    unexpected = false
  const start = performance.now()
  globalThis.fetch = async (url, init) => {
    if (String(url) !== provider.baseURL + '/chat/completions') {
      unexpected = true
      throw Error('Unexpected request')
    }
    assert(++calls <= 30)
    const m = JSON.parse(init.body).messages,
      text = currentRequestText(m)
    const evidence = retainedRequestResults(m),
      refs = [...new Set(suppliedRequestResults(m).map((r) => r.id))]
    const say = (content, tools) =>
      Response.json({
        choices: [
          {
            message: { content: typeof content === 'string' ? content : JSON.stringify(content), tool_calls: tools },
            finish_reason: tools ? 'tool_calls' : 'stop',
          },
        ],
      })
    const tool = (name, args) =>
      say('', [{ id: 'c' + calls, type: 'function', function: { name, arguments: JSON.stringify(args) } }])
    if (text.includes('Create an executable plan') || text.includes('Return only JSON {"tasks"'))
      return say({
        tasks: [
          { id: 'scan', kind: 'analyze', goal, check: '核对源码位置与影响范围', criterionIds: ids, dependsOn: [] },
        ],
      })
    if (text.includes('Verify ONLY the active'))
      return say({ status: 'passed', note: '已检查文件及定位结果', evidenceRefs: refs })
    if (text.includes('Independently verify every ORIGINAL'))
      return say({
        criteria: ids.map((criterionId) => ({
          criterionId,
          status: 'passed',
          rationale: '核对只读检索',
          evidenceRefs: refs,
        })),
      })
    if (text.includes('bounded progress checkpoint'))
      return say({ status: 'continue', note: '继续覆盖剩余目录', nextAction: '续查', evidenceRefs: refs })
    if (phase === 'search') {
      const page = evidence
        .map((r) => r.value)
        .filter((v) => v?.checked > checked && v.matches)
        .sort((a, b) => b.checked - a.checked)[0]
      if (pages > 0) assert(page, 'Missing cursor receipt')
      if (page) {
        checked = page.checked
        hits += page.matches.length
      }
      if (!page || page.nextCursor) {
        pages++
        return tool('fs_search', { query, path: '.', cursor: page?.nextCursor })
      }
      phase = 'read'
    }
    if (phase === 'read') {
      phase = 'impact'
      return tool('fs_read', { path })
    }
    if (phase === 'impact') {
      phase = 'answer'
      return tool('project_impact', { path })
    }
    return say(query + ' 位于 ' + path + '。已读取该文件，依赖检查仅覆盖当前页。')
  }
  try {
    await host.init()
    const c = await host.createConversation()
    const run = await host.sendMessage(c.id, { text: goal, qualityReviewEnabled: true })
    for await (const e of run.events)
      if (e.type === 'waiting') {
        unexpected = true
        await run.cancel('Unexpected approval')
      }
    const result = await run.outcome(),
      task = await run.taskOutcome()
    assert.equal(unexpected, false)
    assert.equal(result.status, 'succeeded')
    if (task?.status !== 'accepted') {
      console.error(
        'Review',
        task?.criteria.map((c) => [c.status, c.rationale?.slice(0, 300)])
      )
      const st = JSON.parse(
        await readFile(join(dataDir, 'conversations', c.id, 'runs', run.id, 'runtime.json'), 'utf8')
      ).state.state
      console.error(st.effects.map(([, e]) => [e.input?.name ?? e.key, e.outcome?.status, e.outcome?.error?.code]))
    }
    assert.equal(task?.status, 'accepted', JSON.stringify({ calls, phase, pages, checked, reason: task?.reason }))
    assert.equal(task.reviewStatus, 'passed')
    const runtime = JSON.parse(
      await readFile(join(dataDir, 'conversations', c.id, 'runs', run.id, 'runtime.json'), 'utf8')
    ).state.state
    const tools = runtime.effects.map(([, e]) => e).filter((e) => e.kind === 'tool')
    assert.deepEqual(
      tools.map((e) => e.input.name),
      [...Array(pages).fill('fs.search'), 'fs.read', 'project.impact']
    )
    assert(tools.every((e) => e.outcome?.status === 'succeeded'))
    assert.equal(checked, count + count / 100)
    assert.equal(hits, 1)
    assert(result.text.includes(path))
    return { calls, pages, checked, hits, ms: performance.now() - start }
  } finally {
    try {
      await host.close()
    } finally {
      globalThis.fetch = previous
    }
  }
}
