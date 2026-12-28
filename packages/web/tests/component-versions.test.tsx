import { testUpdatePlan } from './fixtures/update-plan.js'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { UpdateSettings } from '../src/Updates.js'
import { SettingsPage } from '../src/SettingsPage.js'
import { PulseDesignSystem } from '../src/PulseDesignSystem.js'
import type { PulseWebTransport } from '../src/transport.js'

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    configurable: true,
  })
  HTMLElement.prototype.scrollTo = vi.fn()
})
afterEach(() => {
  cleanup()
  document.querySelector('meta[name="pulse-frontend-version"]')?.remove()
})
function fixture(startReady = true) {
  const calls: string[] = []
  const status = {
    frontend: 'frontend-0.8.1',
    frontendVersion: '0.8.1',
    running: { backend: '0.8.0', shell: '0.7.0' },
    modules: [
      { name: '@hunterzhu/pulse-server', title: 'Server', version: '0.8.0' },
      { name: '@hunterzhu/pulse-data', title: 'Data', version: '0.7.9' },
    ],
    autoDownload: true,
    plan: testUpdatePlan({ staged: ['frontend'], previous: ['backend'], blocked: { frontend: ['SHELL_REQUIRED'] } }),
    staged: { frontend: { version: '0.8.2' } },
    previous: { backend: { version: '0.7.0' } },
    available: [{ component: 'frontend', version: '0.9.0', requires: { backend: '0.9.0', shell: '0.8.0' } }],
  }
  const downloadable = testUpdatePlan({ automatic: ['ui'], manual: ['ui'] })
  if (!startReady) {
    status.plan = testUpdatePlan()
    status.available = []
  }
  const transport: PulseWebTransport = {
    subscribe: () => () => {},
    request: vi.fn(async (path) => {
      calls.push(path)
      if (path === '/api/updates/check') {
        Object.assign(status, { plan: downloadable, available: [{ id: 'ui', component: 'frontend', version: '0.8.2' }] })
      }
      if (path === '/api/updates/download') status.plan = testUpdatePlan({ staged: ['frontend'] })
      if (path === '/api/updates/apply') status.plan = testUpdatePlan({ previous: ['backend'] })
      if (path === '/api/config')
        return Response.json({
          path: '/config.json',
          version: 'config',
          config: {},
          sources: {},
          environment: {},
          backupAvailable: false,
        })
      if (path.startsWith('/api/updates/')) return Response.json({ ...status, checkedAt: '2026-10-25T12:00:00Z' }, { status: 202 })
      if (path === '/api/updates') return Response.json(status)
      return Response.json({ error: 'NOT_FOUND' }, { status: 404 })
    }),
  }
  return { transport, calls }
}
describe('Pulse component versions', () => {
  it('shows versions and update actions in one settings page', async () => {
    const { transport, calls } = fixture(),
      navigate = vi.fn()
    render(
      <PulseDesignSystem>
        <SettingsPage transport={transport} canEditConfig category="updates" onCategoryChange={navigate} onClose={() => {}} />
      </PulseDesignSystem>
    )
    const title = await screen.findByText('用户界面', { selector: 'summary strong' })
    fireEvent.click(title)
    const frontend = title.closest('details')!
    fireEvent.click(within(frontend).getByText('查看兼容性要求'))
    fireEvent.click(screen.getByText('内部模块与运行环境'))
    expect(await within(frontend).findByText('0.8.1', { selector: 'dd' })).toBeTruthy()
    expect(within(frontend).getByText('0.9.0', { selector: 'dd' })).toBeTruthy()
    expect(within(frontend).getByText('0.8.2', { selector: 'dd' })).toBeTruthy()
    expect(within(frontend).getByText(/后台服务 ≥ 0.9.0/)).toBeTruthy()
    expect(screen.getByText('0.7.9')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '保存全部' })).toBeNull()
    expect(screen.getByRole('button', { name: '空闲时安装' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '下载更新' })).toBeNull()
    expect(screen.queryByRole('button', { name: '前往软件更新' })).toBeNull()
    expect(calls.some((path) => path.startsWith('/api/skill-marketplace'))).toBe(false)
  })
  it('distinguishes the open page version from the selected frontend', async () => {
    const meta = document.createElement('meta')
    meta.name = 'pulse-frontend-version'
    meta.content = '0.8.0'
    document.head.append(meta)
    render(
      <PulseDesignSystem>
        <UpdateSettings transport={fixture().transport} canManage />
      </PulseDesignSystem>
    )
    fireEvent.click(await screen.findByText('用户界面', { selector: 'summary strong' }))
    expect(screen.getByText('本页面版本').nextElementSibling?.textContent).toBe('0.8.0')
  })
  it('does not expose module inventory or update mutations to a paired device', async () => {
    render(
      <PulseDesignSystem>
        <UpdateSettings transport={fixture().transport} canManage={false} />
      </PulseDesignSystem>
    )
    await screen.findByText('请在本机管理页查看完整版本并管理更新。')
    expect(screen.getByText('用户界面 0.8.1')).toBeTruthy()
    expect(screen.queryByText('后台服务')).toBeNull()
    expect(screen.queryByText('@hunterzhu/pulse-data')).toBeNull()
    expect(screen.queryByRole('button', { name: '检查更新' })).toBeNull()
  })
  it('retains download, idle apply, rollback and automatic update controls in the merged page', async () => {
    const { transport, calls } = fixture(false)
    render(
      <PulseDesignSystem>
        <UpdateSettings transport={transport} canManage />
      </PulseDesignSystem>
    )
    for (const [name, endpoint] of [
      ['检查更新', 'check'],
      ['下载更新', 'download'],
      ['空闲时安装', 'apply'],
      ['回退到上一版本', 'rollback'],
    ] as const) {
      fireEvent.click(await screen.findByRole('button', { name }))
      if (endpoint === 'rollback') {
        const dialog = await screen.findByRole('dialog')
        expect(dialog.textContent).toContain('0.8.0 → 0.7.0')
        expect(calls).not.toContain('/api/updates/rollback')
        fireEvent.click(within(dialog).getByRole('button', { name: '确认回退' }))
      }
      await waitFor(() => expect(calls.filter((path) => path === '/api/updates/' + endpoint)).toHaveLength(1))
    }
    fireEvent.click(screen.getByRole('switch'))
    await waitFor(() => expect(calls.filter((path) => path === '/api/updates/settings')).toHaveLength(1))
    expect(transport.request).toHaveBeenCalledWith(
      '/api/updates/settings',
      expect.objectContaining({ body: JSON.stringify({ autoDownload: false }) })
    )
  })
})
