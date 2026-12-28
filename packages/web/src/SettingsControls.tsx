import { Input, InputNumber, Select, Switch } from 'antd'
import { PulseButton, PulseInput } from './PulseControls.js'
type JsonObject = Record<string, unknown>
export const MAX_GLOBAL_PROMPT_CHARS = 16_384
export function effectiveNetwork(fileAllow: unknown, override: boolean | null | undefined): boolean {
  return override === true || override === false ? override : fileAllow === true
}
export function setPath(source: JsonObject, path: string, next: unknown): JsonObject {
  const keys = path.split('.')
  const root = structuredClone(source)
  let current = root
  for (const key of keys.slice(0, -1)) {
    const existing = current[key]
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) current[key] = {}
    current = current[key] as JsonObject
  }
  current[keys.at(-1)!] = next
  return root
}

export type Obj = Record<string, any>
export function asObject(value: unknown): Obj {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {}
}
export function TextControl({
  label,
  value,
  hint,
  placeholder,
  onChange,
}: {
  label: string
  value: unknown
  hint?: string
  placeholder?: string
  onChange: (value: string) => void
}) {
  return (
    <label className="field-control">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <Input
        value={typeof value === 'string' ? value : ''}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}
export function NumberControl({
  label,
  value,
  unit,
  min,
  max,
  onChange,
}: {
  label: string
  value: unknown
  unit?: string
  min?: number
  max?: number
  onChange: (value: number) => void
}) {
  return (
    <label className="field-control">
      <span>{label}</span>
      <div className="number-control">
        <InputNumber<number>
          {...(min === undefined ? {} : { min })}
          {...(max === undefined ? {} : { max })}
          value={typeof value === 'number' ? value : null}
          onChange={(next) => next !== null && onChange(Number(next))}
        />
        {unit && <small>{unit}</small>}
      </div>
      {min != null && max != null && (
        <small>
          范围 {min} – {max} {unit}
        </small>
      )}
    </label>
  )
}
export function SelectControl({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: Array<{ value: string; label: string }>
  onChange: (value: string) => void
}) {
  return (
    <label className="field-control">
      <span>{label}</span>
      <Select value={value} options={options} onChange={onChange} />
    </label>
  )
}
export function ToggleControl({
  label,
  description,
  checked,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="toggle-control">
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <Switch aria-label={label} checked={checked} onChange={onChange} />
    </label>
  )
}
export function ArrayControl({
  label,
  value,
  onChange,
  placeholder = '输入内容',
}: {
  label: string
  value: unknown
  onChange: (value: string[]) => void
  placeholder?: string
}) {
  const items = Array.isArray(value) ? (value.filter((item) => typeof item === 'string') as string[]) : []
  return (
    <section className="array-control">
      <header>
        <strong>{label}</strong>
        <PulseButton type="button" onClick={() => onChange([...items, ''])}>
          添加
        </PulseButton>
      </header>
      {items.length ? (
        items.map((item, index) => (
          <div className="array-row" key={`${index}-${item}`}>
            <PulseInput
              value={item}
              placeholder={placeholder}
              onChange={(event) => onChange(items.map((entry, i) => (i === index ? event.target.value : entry)))}
            />
            <PulseButton
              type="button"
              aria-label={`删除${label}第 ${index + 1} 项`}
              onClick={() => onChange(items.filter((_, i) => i !== index))}
            >
              删除
            </PulseButton>
          </div>
        ))
      ) : (
        <p className="editor-empty">尚未添加。点击“添加”创建第一项。</p>
      )}
    </section>
  )
}
