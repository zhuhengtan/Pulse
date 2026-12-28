import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Drawer } from 'antd'
import { Icon } from './Icon.js'
import { PulseButton } from './PulseControls.js'
import './settings-center.css'

export function SettingsSection({
  title,
  children,
  action,
  id,
}: {
  title: string
  children: ReactNode
  action?: ReactNode
  id?: string
}) {
  return (
    <section className="sc-section" data-setting={id}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      <div className="sc-panel">{children}</div>
    </section>
  )
}

export function SettingsRow({ label, description, children }: { label: ReactNode; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="sc-row">
      <div>
        <strong>{label}</strong>
        {description && <small>{description}</small>}
      </div>
      {children}
    </div>
  )
}

export function SettingsStatus({
  tone = 'quiet',
  children,
}: {
  tone?: 'good' | 'warn' | 'bad' | 'info' | 'quiet'
  children: ReactNode
}) {
  return (
    <span className="sc-status" data-tone={tone}>
      {children}
    </span>
  )
}

export function SettingsOverview({
  icon,
  title,
  detail,
  children,
}: {
  icon: ComponentProps<typeof Icon>['name']
  title: ReactNode
  detail: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="sc-panel sc-overview">
      <span className="sc-mark">
        <Icon name={icon} size={23} />
      </span>
      <div>
        <h2>{title}</h2>
        <p>{detail}</p>
      </div>
      {children}
    </div>
  )
}

export function SettingsDisclosure({
  label,
  caption,
  children,
  id,
  expanded,
}: {
  label: ReactNode
  caption?: ReactNode
  children: ReactNode
  id?: string
  expanded?: boolean
}) {
  const panel = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (expanded && panel.current) panel.current.open = true
  }, [expanded])
  return (
    <details ref={panel} className="sc-fold" data-setting={id}>
      <summary>
        <strong>{label}</strong>
        {caption}
        <Icon name="chevron-rounded" size={16} />
      </summary>
      <div className="sc-body">{children}</div>
    </details>
  )
}

export function SettingsDrawer({ rootClassName, ...props }: ComponentProps<typeof Drawer>) {
  return <Drawer size={600} rootClassName={'sc-drawer ' + (rootClassName ?? '')} {...props} />
}
export function SettingsNotice({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return (
    <div className={'sc-notice' + (alert ? ' settings-alert' : '')} role={alert ? 'alert' : 'status'}>
      {children}
    </div>
  )
}
export function SettingsEmpty({ children }: { children: ReactNode }) {
  return (
    <p className="sc-empty" role="status">
      {children}
    </p>
  )
}
export function SettingsSaveBar({
  changes,
  saving,
  invalid,
  save,
  cancel,
  problem,
  locate,
}: {
  changes: string[]
  saving: boolean
  invalid: boolean
  save: () => void
  cancel: () => void
  problem: string
  locate: () => void
}) {
  const [preview, setPreview] = useState(false)
  return (
    <footer className="settings-actions sc-save">
      {problem && (
        <button className="sc-problem" type="button" onClick={locate}>
          {problem} · 前往处理
        </button>
      )}
      <span>有未保存的修改</span>
      <PulseButton aria-expanded={preview} onClick={() => setPreview(!preview)}>
        查看变更
      </PulseButton>
      <PulseButton disabled={saving} onClick={cancel}>
        取消修改
      </PulseButton>
      <PulseButton className="settings-primary" disabled={saving || invalid} onClick={save}>
        {saving ? '正在校验并保存…' : '保存全部'}
      </PulseButton>
      {preview && <div className="sc-changes">{changes.join('、') || '当前编辑尚未完成'}</div>}
    </footer>
  )
}

const scales = [
  ['compact', '较小'],
  ['standard', '标准'],
  ['large', '较大'],
] as const
export function AppearancePreferences({
  appearance,
  set,
}: {
  appearance: Record<string, string>
  set: (key: string, value: string) => void
}) {
  return (
    <div className="sc-stack">
      <SettingsSection title="主题" id="theme">
        <div role="radiogroup" aria-label="主题" className="sc-themes">
          {[
            ['light', '浅色'],
            ['dark', '深色'],
            ['system', '跟随系统'],
          ].map(([id, label]) => (
            <label key={id} data-preview={id}>
              <input type="radio" name="theme" checked={appearance.theme === id} onChange={() => set('theme', id!)} />
              <span className="sc-window" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>{label}</span>
            </label>
          ))}
        </div>
      </SettingsSection>
      <SettingsSection title="文字大小" id="scale">
        {(['interfaceScale', 'codeScale'] as const).map((key, i) => {
          const label = i ? '代码字号' : '界面字号'
          return (
            <SettingsRow key={key} label={label}>
              <div className="sc-segments" role="radiogroup" aria-label={label}>
                {scales.map(([value, text]) => (
                  <label key={value}>
                    <input type="radio" name={key} checked={appearance[key] === value} onChange={() => set(key, value)} />
                    <span>{text}</span>
                  </label>
                ))}
              </div>
            </SettingsRow>
          )
        })}
      </SettingsSection>
      <SettingsSection title="显示预览">
        <div className="sc-example">
          <strong>Pulse</strong>
          <p>已完成文件分析，可以继续下一步。</p>
          <code>const result = await run()</code>
        </div>
      </SettingsSection>
    </div>
  )
}

export function ChoiceRows({
  name,
  value,
  options,
  onChange,
}: {
  name: string
  value: string
  options: string[][]
  onChange: (v: string) => void
}) {
  return (
    <div role="radiogroup" aria-label={name}>
      {options.map(([id, title, note]) => (
        <label className="sc-choice" key={id}>
          <input type="radio" name={name} value={id} checked={value === id} onChange={() => onChange(id!)} />
          <span>
            <strong>{title}</strong>
            <small>{note}</small>
          </span>
        </label>
      ))}
    </div>
  )
}
