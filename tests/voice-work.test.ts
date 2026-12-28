import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { it, expect } from 'vitest'
import { createLocalHost, H5Server } from '../packages/server/src/index.js'

it('links a voice request to the actual work.start tool, execution and result without replay on retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pulse-voice-work-'))
  const cwd = join(root, 'project'),
    dataDir = join(root, 'data')
  const mockToolCalls: Array<{ name: string; input: Record<string, string> }> = []
  const profile = { provider: 'mock' as const, defaultModel: 'mock' }
  const host = createLocalHost({
    cwd,
    dataDir,
    provider: profile,
    providerProfiles: { mock: profile },
    providerModels: { mock: { provider: 'mock', model: 'mock' } },
    activeModel: 'mock',
    assistantModel: 'mock',
    approvalMode: 'auto',
    jarvis: { enabled: false },
    mockToolCalls,
    mockResponse: '已收到。',
    mockAfterToolResponse: 'Created notes.txt with hello.',
    mockTaskAssessments: [
      {
        criteria: [
          { criterionId: 'criterion-1', status: 'passed', evidenceRefs: ['AUTO'], rationale: 'File was written' },
        ],
      },
    ],
  })
  const startWork = host.scheduleTask.bind(host)
  host.scheduleTask = (...args) => {
    mockToolCalls.splice(0, mockToolCalls.length, { name: 'fs.write', input: { path: 'notes.txt', content: 'hello' } })
    return startWork(...args)
  }
  const server = new H5Server(host, { host: '127.0.0.1', port: 0, dataDir })
  try {
    await mkdir(cwd)
    const git = (...args: string[]) => promisify(execFile)('git', args, { cwd })
    await git('init', '--quiet')
    await writeFile(join(cwd, 'base.txt'), 'base')
    await git('add', '.')
    await git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'fixture')
    await host.init()
    const base = 'http://127.0.0.1:' + (await server.start()).port
    const local = await fetch(base + '/api/session/local', { method: 'POST', headers: { Origin: base } })
    const headers = { Cookie: local.headers.get('set-cookie')!, Origin: base, 'Content-Type': 'application/json' }
    const api = async (path: string, body?: object) => {
      const res = await fetch(base + path, { headers, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
      expect(res.ok).toBe(true)
      return res.json()
    }
    const { id: projectId } = await api('/api/projects', { cwd, name: 'Voice fixture' })
    const task = 'Create notes.txt with the exact content hello.'
    mockToolCalls.push({ name: 'work.start', input: { projectId, task } })
    const requestId = 'voice-work-smoke-test'
    const submit = () =>
      api('/api/assistant/messages', {
        text: '调用 work.start 在 ' + projectId + ' 中创建任务。' + task,
        requestId,
        inputMode: 'voice',
        delivery: 'immediate',
      })
    await submit()
    await expect
      .poll(async () => (await api('/api/assistant')).voiceTasks, { timeout: 15000, interval: 100 })
      .toEqual([expect.objectContaining({ requestId, projectId, state: 'succeeded', runId: expect.any(String) })])
    const item = (await api('/api/assistant')).voiceTasks[0]
    expect(await readFile(join(cwd, 'notes.txt'), 'utf8')).toBe('hello')
    await submit()
    expect((await api('/api/assistant')).voiceTasks).toEqual([item])
  } finally {
    await server.stop()
    await host.close()
    await rm(root, { recursive: true, force: true })
  }
}, 25000)
