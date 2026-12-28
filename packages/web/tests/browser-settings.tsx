import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { PulseDesignSystem } from '../src/PulseDesignSystem.js'
import { SettingsPage } from '../src/SettingsPage.js'
import { ArchivePage } from '../src/ArchivePage.js'
import { settingsFixture } from './fixtures/settings.js'
import '../src/style.css'
import '../src/redesign.css'
import '../src/messages.css'
import '../src/workbench-theme.css'

const fixture = settingsFixture()
const params = new URLSearchParams(location.search)
const admin = !params.has('paired')
const theme = params.get('theme') || 'light'
document.documentElement.dataset.theme = theme
const scale = params.has('large') ? 'large' : 'standard'
localStorage.setItem('pulse-web-appearance', JSON.stringify({ theme, interfaceScale: scale, codeScale: scale }))
if (admin) Object.assign(window, { pulseDesktop: { installation: true } })
const plan = {
  enabled: true,
  trusted: true,
  revision: 'test',
  manual: [],
  automatic: [],
  staged: [],
  previous: [],
  blocked: {},
  applyBlocked: [],
  rollbackBlocked: [],
}
const responses: Record<string, unknown> = {
  '/api/conversations?archived=1': [
    {
      id: 'archived',
      title: '整理本周产品评审记录',
      projectId: '产品设计',
      cwd: '/example/workspace',
      archivedAt: '2026-12-12T02:43:00Z',
    },
  ],
  '/api/desktop/setup': {
    phase: 'ready',
    version: '0.14.0',
    steps: [
      { id: 'service', label: '后台服务', state: 'ready' },
      { id: 'cli', label: '终端命令', state: 'ready' },
    ],
    configPath: '/example/config.json',
    dataDirectory: '/example/data',
    service: { connected: true },
  },
  '/api/updates': {
    plan,
    frontend: 'bundled',
    frontendVersion: '0.14.0',
    running: { shell: '0.13.0', backend: '0.14.0' },
    autoDownload: true,
    checkedAt: '2026-12-14T04:50:00Z',
  },
  '/api/voice/config': { enabled: true, wakeEnabled: false, name: 'Pulse', asr: { backend: 'local' }, tts: { backend: 'local' } },
  '/api/desktop/voice/status': {
    paused: true,
    modelsReady: true,
    running: false,
    wakeEnabled: false,
    status: '按住说话时使用麦克风',
    devices: [],
  },
  '/api/device-use/status': { enabled: false, devices: [], commands: [], grants: [], permissionEvents: [] },
  '/api/builtin-plugins/jobs': { jobs: [] },
  '/api/skill-marketplace/installed': { skills: [] },
  '/api/devices': [
    { id: 'fixture-local', name: '我的电脑', clientType: 'electron', createdAt: 1700000000000, lastUsedAt: 1700000000000 },
  ],
}
const request = fixture.transport.request
fixture.transport.request = async (path, init) =>
  (init?.method ?? 'GET') === 'GET' && path in responses ? Response.json(responses[path]) : request(path, init)
Object.assign(window, { fixture })
function App() {
  const [category, set] = useState<string>()
  const [archive, open] = useState(false)
  return (
    <PulseDesignSystem>
      {archive ? (
        <ArchivePage transport={fixture.transport} onBack={() => open(false)} onChanged={() => {}} onOpen={() => {}} />
      ) : (
        <SettingsPage
          transport={fixture.transport}
          canEditConfig={admin}
          category={category}
          onCategoryChange={set}
          onClose={() => {}}
          onOpenArchive={() => open(true)}
        />
      )}
    </PulseDesignSystem>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
