import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { UpdateManager } from '../packages/server/src/updates/manager.js'
import { protocols, releaseId } from '../packages/server/src/updates/contracts.js'
import { statePath } from '../packages/server/src/updates/store.js'
import { explain, publicVersions, safeCode, summary, targets, type UpdateStatus } from '../packages/web/src/update-view.js'
import { updateFixture } from './update-fixtures.js'

// Staging verifies signed bytes and inventory. The coordinator suite separately boots a real Node runtime.
const backendFiles = {
  [process.platform === 'win32' ? 'node.exe' : 'node']: 'fixture',
  'app/node_modules/@hunterzhu/pulse-cli/dist/bin.js': 'fixture',
  'app/node_modules/@hunterzhu/pulse-server/dist/updates/coordinator.js': 'fixture',
  'app/node_modules/@hunterzhu/pulse-server/dist/updates/reader.js': 'fixture',
}
const owned: Array<Awaited<ReturnType<typeof updateFixture>>> = []
afterEach(async () => {
  for (const f of owned.splice(0)) { await f.close(); await rm(f.root, { recursive: true, force: true }) }
})
async function setup() {
  const f = await updateFixture()
  owned.push(f)
  const frontendDirectory = join(f.root, 'web')
  await mkdir(frontendDirectory)
  await writeFile(join(frontendDirectory, 'version.json'), '{"version":"0.8.0"}')
  const manager = new UpdateManager({ root: f.root, dataDir: f.dataDir, backendVersion: '0.8.0', shellVersion: '0.8.0',
    frontendDirectory, development: true, indexUrl: f.base + 'index.json', keys: f.keys })
  const snapshot = async (): Promise<UpdateStatus> => JSON.parse(JSON.stringify(await manager.status()))
  const raw = () => readFile(statePath(f.root, f.dataDir), 'utf8')
  return { ...f, manager, snapshot, raw }
}

it('previews only the compatible pair and resolves the identical pair during download', async () => {
  const f = await setup()
  await f.add('1.1.0', 'backend', {}, { requires: { ...protocols, shell: '2.0.0' } })
  await f.add('1.0.0', 'frontend', undefined, { requires: { ...protocols, backend: '1.1.0' } })
  const back = await f.add('0.9.0', 'backend', backendFiles)
  const front = await f.add('0.9.0', 'frontend', undefined, { requires: { ...protocols, backend: '0.9.0' } })
  f.index()
  await f.manager.check()
  const original = await f.raw()
  const s = await f.snapshot()
  expect(await f.raw()).toBe(original)
  expect(s.plan?.manual).toEqual([releaseId(back), releaseId(front)])
  expect(s.plan?.blocked).toEqual({})
  expect(targets(s).downloads.map(r => r.bytes)).toEqual([back.artifact.bytes, front.artifact.bytes])
  expect(summary(s, false)).toMatchObject({ title: '发现 2 项更新', action: 'download' })
  await f.manager.download(true)
  const ready = await f.snapshot()
  expect(ready.error).toBeUndefined()
  expect(ready.staged?.frontend?.id).toBe(releaseId(front))
  expect(ready.staged?.backend?.id).toBe(releaseId(back))
  expect(ready.plan?.staged).toEqual(['backend', 'frontend'])
  expect(summary(ready, false).action).toBe('apply')
})

it('does not offer a downgrade or a same-version package, including bundled assets', async () => {
  const f = await setup()
  expect(summary(await f.snapshot(), false).title).toBe('检查是否有可用更新')
  await f.add('0.7.0', 'frontend')
  await f.add('0.8.0', 'backend')
  f.index()
  await f.manager.check()
  expect(summary(await f.snapshot(), false)).toMatchObject({ title: 'Pulse 已是最新版本', action: 'check' })
  await f.manager.download(true)
  expect((await f.snapshot()).staged).toBeUndefined()
})

it('detects a changed approval under lock, allows rollback to bundled and distinguishes manual retries', async () => {
  const f = await setup()
  const target = await f.add()
  f.index()
  await f.manager.check(); await f.manager.download()
  const first = (await f.snapshot()).plan!
  await f.manager.registerShell('1.0.0', 140)
  const before = await f.raw()
  await expect(f.manager.requestApply(false, true, first.revision)).rejects.toThrow('UPDATE_TARGET_CHANGED')
  expect(await f.raw()).toBe(before)
  await f.manager.requestApply(false, false, (await f.snapshot()).plan!.revision)
  expect(await f.manager.applyFrontend()).toBe(true)
  const next = (await f.snapshot()).plan!
  expect(next.previous).toEqual(['frontend'])
  await f.manager.requestApply(true, false, next.revision)
  expect(await f.manager.applyFrontend()).toBe(true)
  const s = await f.snapshot()
  expect(s.plan?.manual).toEqual([releaseId(target)])
  expect(s.plan?.automatic).toEqual([])
  expect(targets(s).retry).toBe(true)
  await f.manager.download()
  expect((await f.snapshot()).staged).toBeUndefined()
  await f.manager.download(true)
  expect((await f.snapshot()).plan?.staged).toEqual(['frontend'])
})

it('counts only differences in staged selections and keeps public device status minimal', async () => {
  const f = await setup()
  await f.add(); f.index()
  await f.manager.check(); await f.manager.download(); await f.manager.requestApply(); await f.manager.applyFrontend()
  await f.add('0.9.0', 'backend', backendFiles); f.index(2)
  await f.manager.check(); await f.manager.download()
  const s = await f.snapshot()
  expect(s.staged?.frontend).toEqual(s.active?.frontend)
  expect(s.plan?.staged).toEqual(['backend'])
  expect(await f.manager.status(false)).not.toHaveProperty('plan')
})

const base: UpdateStatus = {
  frontend: 'bundled', frontendVersion: '0.8.0', running: { backend: '0.8.0', shell: '0.8.0' },
  plan: { revision: 'r', enabled: true, trusted: true, manual: [], automatic: [], blocked: {}, previous: [], staged: [], applyBlocked: [], rollbackBlocked: [] },
}
it('reserves installer links for desktop releases and explains desktop requirements', () => {
  const s: UpdateStatus = { ...base, plan: { ...base.plan!, desktop: 's' },
    available: [{ id: 's', component: 'shell', version: '1.0.0', downloadUrl: 'https://example.invalid', notes: '' }] }
  expect(summary(s, false)).toMatchObject({ action: 'desktop', title: '桌面客户端有新版本' })
  s.plan!.blocked.backend = ['SHELL_REQUIRED']
  expect(summary(s, false)).toMatchObject({ action: 'desktop', title: '需要新版桌面客户端' })
  delete s.plan!.desktop
  expect(summary(s, false).action).toBe('diagnostics')
})

it('preserves read-only fallback, redacts raw diagnostics and copies only public versions', () => {
  expect(summary({ frontend: 'bundled' }, false).action).toBe('versions')
  expect(summary(base, true).action).toBe('refresh')
  expect(safeCode('private /home/user key=abcd')).toBe('UNKNOWN_ERROR')
  expect(explain('UPDATE_SIGNATURE_INVALID')).toContain('安全校验')
  expect(explain('fetch failed')).toContain('网络')
  expect(publicVersions({ ...base, environment: { node: 'v24.0.0' }, modules: [
    { name: '@hunterzhu/pulse-cli', version: '0.9.0', title: '/private/path' },
    { name: 'unknown', version: '1.2.3', title: 'private' },
  ] })).toBe('桌面客户端 0.8.0\n后台服务 0.8.0\n用户界面 0.8.0\n@hunterzhu/pulse-cli 0.9.0\nNode.js v24.0.0')
})

it.each<[Partial<UpdateStatus>, string]>([
  [{ phase: 'checking' }, '正在检查更新'],
  [{ phase: 'downloading', progress: { component: 'backend', received: 45, total: 100 } }, '正在下载后台服务 · 45%'],
  [{ phase: 'applying' }, '正在安装更新'],
  [{ phase: 'failed', error: 'UPDATE_SIGNATURE_INVALID' }, '更新未完成'],
  [{ pending: true, blocked: ['TERMINAL_ACTIVE'] }, '后台空闲'],
  [{ pending: true, serviceOffline: true }, '更新已安排'],
  [{ previewPinned: true }, '预览版本'],
  [{ plan: { ...base.plan!, enabled: false } }, '开发版本'],
  [{ plan: { ...base.plan!, trusted: false } }, '无法验证'],
])('reports update state %j', (patch, title) => {
  expect(summary({ ...base, ...patch }, false).title).toContain(title)
})
it('surfaces a bad signature while retaining the previously verified releases', async () => {
  const f = await setup()
  await f.add(); f.index()
  await f.manager.check()
  const signed = JSON.parse(f.content.get('/index.json')!.toString())
  f.content.set('/index.json', Buffer.from(JSON.stringify({ ...signed, signature: 'invalid' })))
  await f.manager.check()
  const s = await f.snapshot()
  expect(s.available).toHaveLength(1)
  expect(summary(s, false)).toMatchObject({ title: '更新未完成', detail: '更新包未通过安全校验，已停止安装。', action: 'check' })
  f.index(2)
  await f.manager.check()
  expect(summary(await f.snapshot(), false).action).toBe('download')
})

it('exposes early asynchronous errors to the admin only, then clears them on success', async () => {
  const f = await setup()
  delete f.manager.options.indexUrl
  await expect(f.manager.check()).rejects.toThrow('UPDATE_DEVELOPMENT_DISABLED')
  expect((await f.snapshot()).error).toBe('UPDATE_DEVELOPMENT_DISABLED')
  expect(await f.manager.status(false)).not.toHaveProperty('error')
  f.manager.options.indexUrl = f.base + 'index.json'
  f.index()
  await f.manager.check()
  expect((await f.snapshot()).error).toBeUndefined()
})
