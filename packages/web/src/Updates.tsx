import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Drawer, Modal, Switch } from 'antd'
import { Icon } from './Icon.js'
import { PulseBrand } from './PulseBrand.js'
import { ApiError, apiJson, jsonRequest, type PulseWebTransport } from './transport.js'
import {
  components, explain, fileSize, labels, phases, publicVersions, safeCode, summary, targets, versions,
  type Component, type Release, type UpdateStatus,
} from './update-view.js'
import './updates.css'

export type { UpdateStatus } from './update-view.js'

const when = (value: string) => new Date(value).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const inFlight = (s?: UpdateStatus) => ['checking','downloading','applying'].includes(s?.phase ?? '')
const generation = () => document.querySelector<HTMLMetaElement>('meta[name="pulse-frontend"]')?.content
const readStatus = (transport: PulseWebTransport) => apiJson<UpdateStatus>(transport, '/api/updates')

// A read started before an action must never replace the action response.
export function useUpdateStatus(transport: PulseWebTransport, enabled = true) {
  const [status, setStatus] = useState<UpdateStatus>()
  const [error, setError] = useState('')
  const [operation, setOperation] = useState('')
  const [busy, setBusy] = useState(false)
  const generationId = useRef(0), writing = useRef(false)
  const refresh = useCallback(async () => {
    if (writing.current) return
    const id = ++generationId.current
    try {
      const value = await readStatus(transport)
      if (id === generationId.current) { setStatus(value); setError('') }
    } catch {
      if (id === generationId.current) setError('UPDATE_STATUS_UNAVAILABLE')
    }
  }, [transport])
  const fast = inFlight(status) || status?.pending
  useEffect(() => {
    if (!enabled) return
    void refresh()
    return () => { generationId.current++ }
  }, [enabled, refresh])
  useEffect(() => {
    if (!enabled || busy) return
    let stopped = false
    const poll = async () => {
      await refresh()
      if (!stopped) timer = setTimeout(poll, delay)
    }
    const delay = fast ? 1200 : 5000
    let timer = setTimeout(poll, delay)
    return () => { stopped = true; clearTimeout(timer) }
  }, [enabled, busy, fast, refresh])
  const action = async (name: string, body?: { autoDownload?: boolean; expectedRevision?: string; force?: boolean }) => {
    if (writing.current) return
    writing.current = true
    const id = ++generationId.current
    setBusy(true); setOperation('')
    try {
      if (body?.expectedRevision) {
        const current = await readStatus(transport)
        if (id !== generationId.current) return
        setStatus(current)
        if (current.plan?.revision !== body.expectedRevision || inFlight(current) || current.previewPinned ||
            current.serviceOffline !== status?.serviceOffline || !current.plan.enabled || !current.plan.trusted)
          throw new ApiError(409, 'UPDATE_TARGET_CHANGED')
      }
      const value = await apiJson<UpdateStatus>(transport, '/api/updates/' + name, jsonRequest('POST', body))
      if (generationId.current === id) { setStatus(value); setError('') }
    } catch (e) {
      if (id === generationId.current) setOperation(e instanceof ApiError ? e.detail || 'UPDATE_FAILED' : 'UPDATE_FETCH_FAILED')
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  return { status, error, operation, busy, refresh, action }
}

function Requirements({ release }: { release: Release }) {
  const r = release.requires
  const items = [r?.backend && '后台服务 ≥ ' + r.backend, r?.shell && '桌面客户端 ≥ ' + r.shell,
    r?.chromium && 'Chromium ≥ ' + r.chromium].filter(Boolean)
  return items.length ? <details className="uc-require"><summary>查看兼容性要求</summary>{items.join(' · ')}</details> : null
}

function Notes({ release }: { release: Release }) {
  return <>{release.notes && <p className="uc-notes">{release.notes}</p>}<Requirements release={release}/></>
}

const icons = { backend: 'server', frontend: 'web', shell: 'desktop' } as const
const methods = { backend: '后台空闲时安装，服务会短暂重启', frontend: '安装后刷新页面', shell: '下载安装包并重新打开客户端' }

function componentView(s: UpdateStatus, key: Component) {
  const { downloads, desktop, pending } = targets(s)
  const current = versions(s)[key]
  const staged = pending.includes(key) ? s.staged?.[key] : undefined
  const target = staged ? s.available?.find(r => r.id && r.id === staged.id) :
    key === 'shell' ? desktop : downloads.find(r => r.component === key)
  const changed = pending.includes(key)
  const version = changed ? staged?.version ?? '内置版本' : target?.version
  const blocked = s.plan?.blocked[key]
  const known = s.available?.some(r => r.component === key)
  const canCheck = s.plan?.enabled && s.plan.trusted && !s.previewPinned && !s.error
  const label = !canCheck ? current ? '当前版本' : '未连接' :
    changed ? s.pending ? '待安装' : '已下载' : target ? key === 'shell' ? '安装包' : s.plan?.automatic.includes(target.id!) ? '可更新' : '可重试' :
    blocked?.length ? '需升级环境' : !current ? '未检测到' : !s.checkedAt ? '未检查' :
    !known || s.error || s.serviceOffline ? '当前版本' : '已是最新'
  return { current, version, target, staged, label, blocked, canCheck }
}

function ComponentList({ status: s }: { status: UpdateStatus }) {
  const page = document.querySelector<HTMLMetaElement>('meta[name="pulse-frontend-version"]')?.content
  return <section><h2>组件版本</h2><div className="uc-panel">
    {components.map(key => {
      const { current, target, version, staged, label, blocked, canCheck } = componentView(s, key)
      const previous = s.previous?.[key]?.version
      const latest = s.available?.find(r => r.component === key)
      const tone = !canCheck ? '' : label === '已是最新' ? 'good' : blocked?.length ? 'warn' : version ? 'info' : ''
      return <details className="uc-row" key={key}>
        <summary><Icon name={icons[key]} size={19}/><strong>{labels[key]}</strong>
          <span className="uc-version">{current ?? '—'}{canCheck && version && current !== version && <> → <b>{version}</b></>}</span>
          <span className="uc-state" data-tone={tone}>{label}</span><Icon name="chevron-rounded" className="uc-chevron" size={16}/>
        </summary>
        <div className="uc-expanded">
          <dl>
            {current && <><dt>当前版本</dt><dd>{current}</dd></>}
            {key === 'frontend' && page && page !== current && <><dt>本页面版本</dt><dd>{page}</dd></>}
            {latest && latest.version !== version && latest.version !== current && <><dt>最新发布</dt><dd>{latest.version}</dd></>}
            {staged && <><dt>已下载版本</dt><dd>{staged.version}</dd></>}
            {!staged && target && <><dt>{key === 'shell' ? '安装包版本' : '最新兼容版本'}</dt><dd>{target.version}</dd></>}
            {target?.bytes && <><dt>下载大小</dt><dd>{fileSize(target.bytes)}</dd></>}
            <dt>生效方式</dt><dd>{methods[key]}</dd>
            {previous && previous !== current && <><dt>上一版本</dt><dd>{previous}</dd></>}
          </dl>
          {blocked?.length && !staged ? <p>{explain(blocked[0])}</p> : null}
          {target ? <Notes release={target}/> : latest && blocked?.length ? <Requirements release={latest}/> : null}
          {key === 'shell' && canCheck && target && <Installer release={target}/>}
        </div>
      </details>
    })}
  </div></section>
}

function Installer({ release }: { release: Release }) {
  return <a href={release.downloadUrl} target="_blank" rel="noreferrer">下载安装包</a>
}

function ReleaseDrawer({ status, close }: { status: UpdateStatus; close: () => void }) {
  return <Drawer open title="更新内容" onClose={close} size={480} styles={{ wrapper: { maxWidth: '100vw' } }}>
    {components.map(key => {
      const { current, target } = componentView(status, key)
      const other = status.available?.filter(r => r.component === key && r !== target)
      return !target && !other?.length ? null : <section key={key} className="uc-log">
        <h3>{labels[key]}</h3>
        {target && <><strong>{current && current + ' → '}{target.version}</strong><Notes release={target}/></>}
        {!!other?.length && <details><summary>{target ? '其他发布记录' : '发布记录'} · {other.length}</summary>
          {other.map((r,i) => <article key={r.id ?? i}><strong>{r.version}</strong><Notes release={r}/></article>)}
        </details>}
      </section>
    })}
  </Drawer>
}

function Fold({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return <details className="uc-row" id={id}>
    <summary><strong>{title}</strong><Icon className="uc-chevron" name="chevron-rounded" size={16}/></summary>
    <div className="uc-expanded">{children}</div>
  </details>
}
type WorkLink = ((id: string) => void) | undefined
function Diagnostics({ status: s, problem, openWork }: { status: UpdateStatus; problem: string; openWork: WorkLink }) {
  const codes = new Set([problem, s.error, ...(s.blocked ?? []), ...targets(s).blocked, ...(s.plan?.applyBlocked ?? []), ...(s.plan?.rollbackBlocked ?? [])])
  return <>
    <dl>
      <dt>更新阶段</dt><dd>{phases[s.phase ?? ''] ?? '未知'}</dd>
      {s.checkedAt && <><dt>上次检查</dt><dd>{when(s.checkedAt)}</dd></>}
      {s.lastFailure && <><dt>上次失败</dt><dd>{when(s.lastFailure.at)} · {s.lastFailure.version} · {safeCode(s.lastFailure.code)}</dd></>}
    </dl>
    {[...codes].map(code => code ? <p key={code}>{explain(code)} <code>{safeCode(code)}</code></p> : null)}
    {s.recovery?.map((run, i) => <p key={run.runId}>任务 {i + 1} · {run.status === 'resumed' ? '已恢复' : run.status === 'finished' ? '已结束' :
      run.status === 'blocked' ? '需要手动继续' : '等待恢复'} {run.error && safeCode(run.error)}{' '}
      {openWork && <button className="uc-link" onClick={() => openWork(run.conversationId)}>打开原会话</button>}</p>)}
  </>
}

function Environment({ status }: { status: UpdateStatus }) {
  const [message, setMessage] = useState('')
  return <>
    <p>内部模块随后台服务一起更新。</p>
    <dl>{status.modules?.map(m => <div className="uc-pair" key={m.name}><dt>{m.title}{m.name !== m.title && <small>{m.name}</small>}</dt><dd>{m.version ?? '未声明版本'}</dd></div>)}
      {status.environment && <><dt>Node.js</dt><dd>{status.environment.node}</dd>
        {status.environment.chromium && <><dt>Chromium</dt><dd>{status.environment.chromium}</dd></>}</>}
    </dl>
    <button className="uc-link" onClick={async () => {
      try { await navigator.clipboard.writeText(publicVersions(status)); setMessage('已复制') }
      catch { setMessage('复制失败，请手动复制版本号') }
    }}>复制版本信息</button> <span role="status">{message}</span>
  </>
}
function reveal(id: string) {
  const section = document.getElementById(id)
  if (section instanceof HTMLDetailsElement) {
    section.open = true
    section.querySelector('summary')?.focus({ preventScroll: true })
    section.scrollIntoView({ block: 'nearest' })
  }
}

type Confirmation = { rollback: boolean; snapshot: UpdateStatus }
function ConfirmUpdate({ choice, cancel, confirm, busy }: {
  choice: Confirmation; cancel: () => void; confirm: () => void; busy: boolean
}) {
  const { snapshot: s, rollback } = choice
  const changes = rollback ? s.plan!.previous : s.plan!.staged
  const target = rollback ? s.previous : s.staged
  return <Modal open centered title={rollback ? '回退到上一版本？' : '立即安装更新？'}
    onCancel={cancel} onOk={confirm} okText={rollback ? '确认回退' : '立即安装'} cancelText="取消"
    okButtonProps={{ danger: rollback }} confirmLoading={busy} closable={!busy} cancelButtonProps={{ disabled: busy }}>
    {changes.map(key => <p key={key}>{labels[key]}　{versions(s)[key] ?? '内置版本'} → {target?.[key]?.version ?? '内置版本'}</p>)}
    {rollback && <p>将替换当前版本组合，并在后台空闲时应用。手动重试前，自动更新会跳过被回退的版本。</p>}
    {changes.includes('backend') && <p>后台服务将短暂重启。{!rollback && 'Pulse 会尝试保存任务进度并在更新后恢复，部分任务可能需要手动继续。'}</p>}
    {changes.includes('frontend') && <p>界面切换后需要刷新页面。</p>}
  </Modal>
}

export function UpdateSettings({ transport, canManage, refresh, openWork }: {
  transport: PulseWebTransport; canManage: boolean; refresh?: (() => void) | undefined; openWork?: WorkLink
}) {
  const { status: s, error, operation, busy, action, refresh: reload } = useUpdateStatus(transport)
  const [logs, setLogs] = useState(false)
  const [choice, setChoice] = useState<Confirmation>()
  if (!s) return error ? <div role="alert">{explain(error)} <Button onClick={reload}>重新连接</Button></div> : <p role="status">正在读取更新状态…</p>
  const current = generation()
  const needsRefresh = Boolean(refresh && current && s.frontend && current !== s.frontend)
  if (!canManage) return <div data-setting="updates" className="update-center"><section className="uc-panel uc-public">
    <h2>用户界面 {s.frontendVersion}</h2><p>请在本机管理页查看完整版本并管理更新。</p>
    {error && <p role="alert">{explain(error)}</p>}
    {needsRefresh && <Button onClick={refresh}>保留草稿并刷新</Button>}
  </section></div>
  const view = summary(s, needsRefresh, error)
  const plan = s.plan
  const { desktop, pending } = targets(s)
  const locked = busy || inFlight(s) || !!error
  const enabled = plan?.enabled && plan.trusted && !s.previewPinned
  const canForce = enabled && !!pending.length && !plan.applyBlocked.length && !s.force && !s.serviceOffline && !s.blocked?.includes('MANAGED_SERVICE_REQUIRED') && !s.error && !locked
  const canRollback = enabled && !!plan.previous.length && !plan.rollbackBlocked.length && !s.pending && !locked
  const blockedRuns = s.recovery?.filter(run => run.status === 'blocked') ?? []
  const primary = () => {
    switch (view.action) {
      case 'versions': case 'diagnostics': return reveal(view.action)
      case 'refresh': return refresh?.()
      case 'reload': return void reload()
      case 'check': case 'download': return void action(view.action)
      case 'apply': return void action('apply', { expectedRevision: plan!.revision })
    }
  }
  const confirm = async () => {
    if (!choice || busy) return
    await action(choice.rollback ? 'rollback' : 'apply', { expectedRevision: choice.snapshot.plan!.revision, force: !choice.rollback })
    setChoice(undefined)
  }
  return <div data-setting="updates" className="update-center">
    <section className="uc-panel uc-hero" data-tone={view.tone}>
      <PulseBrand variant="app"/>
      <div>
        <div role="status"><h2>{view.title}</h2><p>{view.detail}</p></div>
        {view.percent !== undefined && <progress value={view.percent} max={100} aria-label="下载进度"/>}
        {s.checkedAt && <small>上次检查 · {when(s.checkedAt)}</small>}
        {view.action && <div className="uc-actions">
          {view.action === 'desktop' && desktop ? <Installer release={desktop}/> :
            <Button type="primary" loading={busy} disabled={!!choice} onClick={primary}>{view.label}</Button>}
          {canForce && <button className="uc-link" onClick={() => setChoice({ rollback: false, snapshot: s })}>立即安装</button>}
          {enabled && !locked && !s.pending && !pending.length && (view.action === 'download' || view.action === 'desktop' || view.action === 'diagnostics') &&
            <button className="uc-link" onClick={() => void action('check')}>检查更新</button>}
          {desktop && view.action === 'download' && <Installer release={desktop}/>}
          {view.tone === 'bad' && view.action === 'check' && <button className="uc-link" onClick={() => reveal('diagnostics')}>查看诊断</button>}
        </div>}
        {!!s.available?.length && <button className="uc-link uc-log-link" onClick={() => setLogs(true)}>查看本次更新内容 <Icon name="chevron-rounded" size={13}/></button>}
      </div>
    </section>
    {s.serviceOffline && <aside role="status">后台未连接，当前显示已保存的版本信息。安排的更新将在托管后台启动后应用。</aside>}
    {operation && <aside role="alert">{explain(operation)} <button className="uc-link" onClick={() => reveal('diagnostics')}>查看诊断</button></aside>}
    {!!blockedRuns.length && <aside role="alert">{blockedRuns.length} 个任务需要手动继续。{' '}
      {openWork && blockedRuns.length === 1 ? <button className="uc-link" onClick={() => openWork(blockedRuns[0]!.conversationId)}>打开原会话</button> :
        <button className="uc-link" onClick={() => reveal('diagnostics')}>查看任务</button>}</aside>}
    <ComponentList status={s}/>
    {enabled && <section><h2>更新偏好</h2><div className="uc-panel uc-pref">
      <div><strong>自动更新</strong><p>自动下载后台和界面更新，在后台空闲时安装。</p></div>
      <Switch aria-label="自动更新" checked={!!s.autoDownload} disabled={locked || s.autoDownload === undefined}
        onChange={autoDownload => void action('settings', { autoDownload })}/>
    </div></section>}
    <section><h2>高级选项</h2><div className="uc-panel">
      <Fold title="内部模块与运行环境" id="versions"><Environment status={s}/></Fold>
      <Fold title="更新诊断" id="diagnostics"><Diagnostics status={s} problem={error || operation} openWork={openWork}/></Fold>
      {enabled && !!plan.previous.length && <button className="uc-rollback" disabled={!canRollback} onClick={() => setChoice({ rollback: true, snapshot: s })}>
        {plan.rollbackBlocked.length ? '上一版本与当前环境不兼容' : '回退到上一版本'}<Icon className="uc-chevron" name="chevron-rounded" size={16}/>
      </button>}
    </div></section>
    {logs && <ReleaseDrawer status={s} close={() => setLogs(false)}/>}
    {choice && <ConfirmUpdate choice={choice} cancel={() => { if (!busy) setChoice(undefined) }} confirm={() => void confirm()} busy={busy}/>}
  </div>
}

export function FrontendUpdateNotice({ transport, enabled, refresh }: { transport: PulseWebTransport; enabled: boolean; refresh: () => void }) {
  const current = generation()
  const { status } = useUpdateStatus(transport, enabled && Boolean(current))
  if (!current || !status?.frontend || status.frontend === current) return null
  return <aside className="pulse-update-notice" role="status"><span>界面已有新版本，刷新后使用。</span><Button size="small" onClick={refresh}>保留草稿并刷新</Button></aside>
}
