export const components = ['shell', 'backend', 'frontend'] as const
export type Component = typeof components[number]
export const labels = { shell: '桌面客户端', backend: '后台服务', frontend: '用户界面' }
type Selection = Partial<Record<Component, { version: string; id?: string }>>
export interface Release {
  id?: string
  component: Component
  version: string
  notes: string
  downloadUrl: string
  bytes?: number
  requires?: { backend?: string; shell?: string; chromium?: number }
}
export interface UpdateStatus {
  frontend: string; frontendVersion?: string; enabled?: boolean; trusted?: boolean; autoDownload?: boolean
  running?: { backend: string; shell?: string }; active?: Selection
  previous?: Selection; staged?: Selection
  phase?: string; pending?: boolean; force?: boolean
  recovery?: Array<{ conversationId: string; runId: string; status: string; error?: string }>
  error?: string; checkedAt?: string; blocked?: string[]
  lastFailure?: { version: string; code: string; at: string }
  serviceOffline?: boolean; previewPinned?: boolean
  progress?: { component?: Component; received: number; total: number }
  modules?: Array<{ name: string; title: string; version?: string }>
  environment?: { node: string; chromium?: number }
  available?: Release[]
  plan?: {
    enabled: boolean; trusted: boolean; revision: string
    manual: string[]; automatic: string[]; desktop?: string
    blocked: Partial<Record<Component, string[]>>
    staged: Component[]; previous: Component[]
    applyBlocked: string[]; rollbackBlocked: string[]
  }
}

export const phases: Record<string,string> = {
  idle: '空闲', checking: '检查中', downloading: '下载中', ready: '等待安装',
  waiting: '等待后台空闲', applying: '正在安装', failed: '更新未完成',
}
const messages: Record<string,string> = {
  TASKS_OR_MESSAGES_ACTIVE: '当前任务或消息处理完成后将自动安装。',
  DATA_REQUESTS_ACTIVE: '正在处理数据请求，完成后将继续安装。',
  TERMINAL_ACTIVE: '请结束正在运行的终端任务。',
  AUTOMATION_ACTIVE: '请结束正在使用的浏览器或自动化会话。',
  UPDATE_OTHER_DATA_CLIENTS: '请关闭正在使用本机数据的其他 CLI 或服务。',
  MANAGED_SERVICE_REQUIRED: '请从托管启动器重启一次后台。',
  BACKEND_REQUIRED: '需要先升级后台服务。',
  SHELL_REQUIRED: '请先升级桌面客户端。',
  CHROMIUM_REQUIRED: '请升级桌面客户端以更新浏览器内核。',
  MANUAL_DATA_MIGRATION_REQUIRED: '数据需要手动迁移，请先完成维护升级。',
  UPDATE_DEVELOPMENT_DISABLED: '开发环境未启用在线更新。',
  PREVIEW_RUNTIME_PINNED: '请安装新的预览包进行升级。',
  LOCAL_ADMIN_REQUIRED: '请在本机管理页操作。',
  UPDATE_TARGET_CHANGED: '更新目标已变化，请重新核对版本后再操作。',
  UPDATE_ROLLBACK_INCOMPATIBLE: '上一版本与当前运行环境不兼容。',
  UPDATE_ALREADY_SCHEDULED: '已安排安装，无需重复操作。',
  UPDATE_BUSY: '已有更新正在进行，请稍后查看。',
  UPDATE_INDEX_STALE: '发布信息已过期，请重新检查更新。',
  UPDATE_FETCH_FAILED: '暂时无法获取更新，请检查网络后重试。',
  UPDATE_STATUS_UNAVAILABLE: '暂时无法读取更新状态，正在自动重试。',
  UPDATE_STORAGE_FAILED: '无法保存更新状态，请检查存储空间和目录权限。',
  UPDATE_LOCK_DAMAGED: '更新锁异常，请检查本机后台状态后重试。',
  UPDATE_NOT_DOWNLOADED: '待安装版本已变化，请重新检查更新。',
  UPDATE_NO_PREVIOUS_VERSION: '上一版本已不可用，请重新检查版本信息。',
  SCHEDULED_TASK_ACTIVE: '定时任务结束后会继续安装。',
  UPDATE_COMPONENT_DAMAGED: '本地组件已损坏，请检查并修复桌面环境。',
}
export function explain(code?: string) {
  if (code && Object.hasOwn(messages, code)) return messages[code]!
  if (/^UPDATE_.*(?:INVALID|INCOMPLETE|TOO_LARGE)$/.test(code ?? '')) return '更新包未通过安全校验，已停止安装。'
  if (/PROTOCOL_REQUIRED|INCOMPATIBLE|PLATFORM_MISMATCH/.test(code ?? '')) return '此版本与当前环境不兼容。'
  if (/fetch failed|network|ENOTFOUND|ETIMEDOUT|ECONN|socket|aborted/i.test(code ?? '')) return messages.UPDATE_FETCH_FAILED!
  return '请打开更新诊断查看详情。'
}
export function safeCode(value?: string) {
  return value && /^[A-Z][A-Z0-9_]{2,95}$/.test(value) ? value : 'UNKNOWN_ERROR'
}
export function fileSize(bytes?: number) {
  if (bytes === 0) return '0 KB'
  if (!bytes || !Number.isFinite(bytes)) return ''
  const [scale, unit] = bytes >= 1024 ** 3 ? [1024 ** 3, 'GB'] as const : bytes >= 1024 ** 2 ? [1024 ** 2, 'MB'] as const : [1024, 'KB'] as const
  return Math.max(0.1, Math.round(bytes / scale * 10) / 10) + ' ' + unit
}
export function versions(s: UpdateStatus) {
  return { shell: s.running?.shell, backend: s.running?.backend, frontend: s.frontendVersion }
}
export function publicVersions(s: UpdateStatus) {
  const entries = [
    ...components.map(key => [labels[key], versions(s)[key]] as const),
    ...(s.modules ?? []).filter(m => /^@hunterzhu\/pulse-(server|cli|runtime|data|adapters|tool-sdk)$/.test(m.name))
      .map(m => [m.name, m.version] as const),
    ['Node.js', s.environment?.node] as const, ['Chromium', s.environment?.chromium] as const,
  ]
  return entries.filter(([, value]) => value && /^v?\d+(\.\d+){0,3}$/.test(String(value)))
    .map(([name, value]) => name + ' ' + value).join('\n')
}
export function targets(s: UpdateStatus) {
  const plan = s.plan
  const byId = new Map(s.available?.filter(r => r.id).map(r => [r.id, r]))
  const downloads = plan?.manual.flatMap(id => byId.get(id) ?? []) ?? []
  const desktop = plan?.desktop ? byId.get(plan.desktop) : undefined
  const pending = plan?.staged ?? []
  const retry = plan?.manual.some(id => !plan.automatic.includes(id)) ?? false
  const blocked = Object.values(plan?.blocked ?? {}).flat()
  const requiresDesktop = blocked.some(code => code === 'SHELL_REQUIRED' || code === 'CHROMIUM_REQUIRED')
  return { downloads, desktop, pending, retry, blocked, requiresDesktop }
}

type Action = 'check' | 'download' | 'apply' | 'refresh' | 'desktop' | 'diagnostics' | 'versions' | 'reload'
export type Summary = { title: string; detail: string; action?: Action; label?: string; tone?: 'good' | 'warn' | 'bad' | 'info'; percent?: number }
export function summary(s: UpdateStatus, refresh: boolean, error = ''): Summary {
  const { plan, phase, progress } = s
  const { downloads, desktop, pending, retry, blocked, requiresDesktop } = targets(s)
  const check = { action: 'check', label: '检查更新' } as const
  const diagnose = { action: 'diagnostics', label: '查看原因' } as const
  const inspect = { action: 'versions', label: '查看版本信息' } as const
  const installer = desktop ? { action: 'desktop', label: '下载安装包' } as const : diagnose
  if (error === 'UPDATE_STATUS_UNAVAILABLE') return { title: '无法连接更新服务', detail: explain(error), action: 'reload', label: '重新连接', tone: 'warn' }
  if (s.previewPinned) return { title: '当前使用预览版本', detail: explain('PREVIEW_RUNTIME_PINNED'), ...inspect }
  if (phase === 'applying' || s.pending && s.force && !s.serviceOffline && !s.blocked?.length) return { title: phase === 'applying' ? '正在安装更新…' : '正在保存任务并准备安装…', detail: '请保持客户端开启。', tone: 'info' }
  if (phase === 'checking') return { title: '正在检查更新…', detail: '正在核对发布信息和本机兼容性。', tone: 'info' }
  if (phase === 'downloading') {
    const percent = progress && progress.total > 0 ? Math.min(100, Math.max(0, Math.floor(progress.received / progress.total * 100))) : undefined
    return { title: '正在下载' + (progress?.component ? labels[progress.component] : '更新') + (percent == null ? '…' : ' · ' + percent + '%'),
      detail: progress ? fileSize(progress.received) + ' / ' + fileSize(progress.total) : '正在准备下载…', tone: 'info', ...(percent != null && { percent }) }
  }
  if (refresh) return { title: '新版界面已准备好', detail: '刷新后使用新界面，当前草稿会保留。', action: 'refresh', label: '保留草稿并刷新', tone: 'info' }
  if (!plan) return { title: '当前组件版本', detail: '此后台暂未提供可安装版本判断，请在本机确认更新状态。', ...inspect }
  if (s.pending && s.blocked?.includes('MANAGED_SERVICE_REQUIRED')) return { title: '等待托管后台启动', detail: explain('MANAGED_SERVICE_REQUIRED'), ...diagnose, tone: 'warn' }
  if (s.pending) return { title: s.serviceOffline ? '更新已安排' : '更新将在后台空闲后安装',
    detail: s.serviceOffline ? '托管后台启动后会继续处理。' : s.blocked?.length ? explain(s.blocked[0]) : '无需保持此页面开启。', ...diagnose, tone: 'warn' }
  if (!plan.enabled) return { title: '当前使用开发版本', detail: '此环境未启用自动更新。', ...inspect }
  if (!plan.trusted) return { title: '无法验证发布信息', detail: '尚未配置发布公钥，将继续使用当前版本。', ...diagnose, tone: 'warn' }
  if (s.error || phase === 'failed') return { title: '更新未完成', detail: explain(s.error), tone: 'bad',
    ...(s.error === 'UPDATE_COMPONENT_DAMAGED' ? diagnose : check) }
  if (pending.length) {
    if (plan.applyBlocked.length) return { title: '暂时无法安装', detail: explain(plan.applyBlocked[0]), ...diagnose, tone: 'warn' }
    return { title: '更新已就绪', detail: pending.map(key => labels[key]).join('、') + '已下载完成。', action: 'apply', label: '空闲时安装', tone: 'info' }
  }
  if (downloads.length) {
    const size = downloads.every(item => item.bytes) ? fileSize(downloads.reduce((sum,item) => sum + item.bytes!, 0)) : ''
    return { title: '发现 ' + downloads.length + ' 项更新', detail: downloads.map(item => labels[item.component]).join('和') +
      (retry ? '包含曾失败或回退的版本，请确认后重试。' : '有新版本。'), action: 'download',
      label: (retry ? '重新下载' : '下载更新') + (size ? ' · ' + size : ''), tone: retry ? 'warn' : 'info' }
  }
  if (requiresDesktop) return { title: '需要新版桌面客户端', detail: '其他组件需要更高版本的桌面环境。', ...installer, tone: 'warn' }
  if (desktop) return { title: s.running?.shell ? '桌面客户端有新版本' : '桌面安装包可用', detail: '版本 ' + desktop.version + '，安装后重新打开 Pulse。', ...installer, tone: 'info' }
  if (blocked.length) return { title: '暂时没有兼容更新', detail: explain(blocked[0]), ...diagnose, tone: 'warn' }
  if (!s.checkedAt) return { title: '检查是否有可用更新', detail: '获取本机可用的最新版本。', ...check }
  if (s.serviceOffline || !s.frontendVersion || !s.running?.backend || !s.available?.length)
    return { title: '暂无可用更新', detail: '目前没有可供本机安装的新版本。', ...check }
  return { title: 'Pulse 已是最新版本', detail: '本机组件已是最新兼容版本。', ...check, tone: 'good' }
}
