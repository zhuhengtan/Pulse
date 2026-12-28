import { ContextLengthControl } from './ContextLengthControl.js'
import {
  manualContextTokens,
  resolveContextTokens,
  reasoningEfforts,
  resolveReasoningSupport,
  routeModelId,
  type ModelRouteEntry,
  type ReasoningEffort,
} from '@hunterzhu/pulse-server/model-settings'
import { useEffect, useState } from 'react'
import { Input } from 'antd'
import { PulseButton, PulseSelect, usePulseDialogs } from './PulseControls.js'
import { SettingsRow, SettingsSection, SettingsDrawer, SettingsStatus, SettingsDisclosure } from './SettingsKit.js'
import { setPath, asObject, TextControl, NumberControl, SelectControl } from './SettingsControls.js'
import type { Obj } from './SettingsControls.js'
import { CheckOutlined } from '@ant-design/icons'
import { pluginTitles } from './BuiltinPlugins.js'
import { apiJson, jsonRequest, type PulseWebTransport } from './transport.js'
function modelRef(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}
function splitModelRef(value: unknown): { providerId: string; modelId: string } | undefined {
  if (typeof value !== 'string') return undefined
  const separator = value.indexOf('/')
  return separator > 0 && separator < value.length - 1
    ? { providerId: value.slice(0, separator), modelId: value.slice(separator + 1) }
    : undefined
}
function protocolWarning(provider: Obj, model: Obj) {
  return ['openai','openai-compatible'].includes(provider.provider) && provider.apiMode !== 'responses' &&
    String(provider.baseURL || 'https://api.openai.com/v1').replace(/\/$/, '') === 'https://api.openai.com/v1' &&
    model.modelCode === 'gpt-6.2-sol' && model.tools !== 'unsupported'
    ? '工具与推理同时使用时，请在服务商的高级编辑中切换至 Responses。' : ''
}
function DefaultModels({ config, onChange }: { config: Obj; onChange: (next: Obj) => void }) {
  const choices = Object.entries(asObject(config.providers)).flatMap(([providerId, raw]) => {
    const provider = asObject(raw)
    return Object.entries(asObject(provider.models)).flatMap(([modelId, value]) => {
      const model = asObject(value)
      if (model.purposes && !model.purposes.includes('chat')) return []
      return [
        {
          id: modelRef(providerId, modelId),
          label: (model.displayName || modelId) + ' · ' + (provider.name || providerId),
          tools: model.tools,
        },
      ]
    })
  })
  return (
    <SettingsSection title="默认模型" id="defaults">
      {(['activeModel', 'assistantModel'] as const).map((key) => {
        const work = key === 'activeModel'
        const title = work ? '工作模型' : '助理聊天模型'
        const value = config[key] ?? ''
        const options = choices.filter((item) => !work || item.tools !== 'unsupported')
        const missing = value && !options.some((item) => item.id === value)
        const selected = splitModelRef(value)
        const provider = asObject(asObject(config.providers)[selected?.providerId ?? ''])
        const warning = protocolWarning(provider, asObject(asObject(provider.models)[selected?.modelId ?? '']))
        return (
          <SettingsRow
            key={key}
            label={title}
            description={
              missing ? (
                <SettingsStatus tone="warn">请核对模型引用或能力</SettingsStatus>
              ) : warning ? (
                <SettingsStatus tone="warn">{warning}</SettingsStatus>
              ) : work ? (
                '未单独配置路由时使用'
              ) : (
                '用于助理聊天'
              )
            }
          >
            <PulseSelect aria-label={title} value={value} onChange={(id) => onChange({ ...config, [key]: id || undefined })}>
              <option value="">{work ? '选择模型' : '跟随默认模型'}</option>
              {missing && (
                <option value={value} disabled>
                  {String(value)}
                </option>
              )}
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </PulseSelect>
          </SettingsRow>
        )
      })}
    </SettingsSection>
  )
}
export function ModelPicker({
  providers,
  value,
  onChange,
  agentOnly = false,
}: {
  providers: Obj
  value: unknown
  onChange: (value: string | undefined) => void
  agentOnly?: boolean
}) {
  const current = splitModelRef(value)
  const [providerId, setProviderId] = useState(current?.providerId ?? '')
  useEffect(() => {
    if (current) setProviderId(current.providerId)
  }, [current?.providerId])
  const eligible = Object.entries(providers)
  const selectedProviderId = eligible.some(([id]) => id === providerId) ? providerId : ''
  const models = Object.fromEntries(
    Object.entries(asObject(asObject(providers[selectedProviderId]).models)).filter(
      ([, raw]) =>
        (!asObject(raw).purposes || asObject(raw).purposes.includes('chat')) &&
        (!agentOnly || asObject(raw).tools !== 'unsupported')
    )
  )
  const selectedModel = current && selectedProviderId === current.providerId && models[current.modelId] ? current.modelId : ''
  return (
    <div className="model-picker">
      <label className="field-control">
        <span>服务商</span>
        <PulseSelect
          value={selectedProviderId}
          onChange={(event) => {
            setProviderId(event)
            onChange(undefined)
          }}
        >
          <option value="">选择服务商</option>
          {eligible.map(([id, raw]) => (
            <option key={id} value={id}>
              {asObject(raw).name ?? id} · {id}
            </option>
          ))}
        </PulseSelect>
      </label>
      <label className="field-control">
        <span>模型</span>
        <PulseSelect
          value={selectedModel}
          disabled={!selectedProviderId}
          onChange={(event) => onChange(event ? modelRef(selectedProviderId, event) : undefined)}
        >
          <option value="">{selectedProviderId ? '选择模型' : '先选择服务商'}</option>
          {Object.entries(models).map(([id, raw]) => (
            <option key={id} value={id}>
              {asObject(raw).displayName ?? id} · {id}
            </option>
          ))}
        </PulseSelect>
      </label>
    </div>
  )
}
export function ModelsEditor({
  config,
  envStatus,
  onChange,
  transport,
  onConnect,
  onboardingBlocked,
}: {
  transport: PulseWebTransport
  config: Obj
  envStatus: Record<string, boolean>
  onChange: (next: Obj) => void
  onConnect: (providerId?: string) => void
  onboardingBlocked: boolean
}) {
  const dialogs = usePulseDialogs()
  const providers = asObject(config.providers)
  const [editing, setEditing] = useState<{ providerId: string; modelId?: string }>()
  const closeEditor = () => setEditing(undefined)
  const [modelSearch, setModelSearch] = useState('')
  const [modelFilter, setModelFilter] = useState('all')
  const [modelPages, setModelPages] = useState<Record<string, number>>({})
  const filteredModels = (models: Obj) =>
    Object.entries(models).filter(([id, raw]) => {
      const item = asObject(raw)
      return (
        `${id} ${item.displayName ?? ''} ${item.modelCode ?? ''}`.toLowerCase().includes(modelSearch.toLowerCase()) &&
        (modelFilter === 'all' ||
          (modelFilter === 'tools' && item.tools === 'supported') ||
          (modelFilter === 'vision' && item.imageInput === 'supported') ||
          (modelFilter === 'unknown' && (!item.verification || item.tools === 'unknown')))
      )
    })
  const updateProviders = (next: Obj) => onChange({ ...structuredClone(config), providers: next })
  const updateProvider = (providerId: string, update: (provider: Obj) => Obj) =>
    updateProviders({ ...providers, [providerId]: update(asObject(providers[providerId])) })
  const updateModel = (providerId: string, modelId: string, update: (model: Obj) => Obj) =>
    updateProvider(providerId, (provider) => {
      const previous = asObject(asObject(provider.models)[modelId]),
        next = update(previous)
      if (next.modelCode !== previous.modelCode) delete next.verification
      return { ...provider, models: { ...asObject(provider.models), [modelId]: next } }
    })
  const addProvider = () => {
    let id = `provider-${Object.keys(providers).length + 1}`
    while (providers[id]) id += '-new'
    updateProviders({
      ...providers,
      [id]: { provider: 'openai-compatible', name: '新服务商', baseURL: '', apiKeyEnv: '', models: {} },
    })
    setEditing({ providerId: id })
  }
  const addModel = (providerId: string) => {
    const models = asObject(asObject(providers[providerId]).models)
    let id = `model-${Object.keys(models).length + 1}`
    while (models[id]) id += '-new'
    updateModel(providerId, id, () => ({ displayName: '新模型', modelCode: '' }))
    setModelSearch('')
    setModelFilter('all')
    setModelPages((current) => ({ ...current, [providerId]: Math.floor(Object.keys(models).length / 10) }))
    setEditing({ providerId, modelId: id })
  }
  const references = (id: string) => {
    const refs: string[] = []
    if (config.activeModel === id) refs.push('默认模型')
    const plugins = asObject(config.builtinPlugins)
    for (const [plugin, raw] of Object.entries(plugins)) {
      const value = asObject(raw)
      if (
        asObject(value.connection).modelRef === id ||
        Object.values(asObject(value.modes)).some((mode) => asObject(mode).modelRef === id)
      )
        refs.push(pluginTitles[plugin] ?? plugin)
    }
    if (config.assistantModel === id) refs.push('助理聊天模型')
    for (const [task, route] of Object.entries(asObject(config.taskRouting)))
      if (Array.isArray(route) && route.some((item) => routeModelId(item) === id)) refs.push(`路由/${task}`)
    if (asObject(config.frontModel).model === id) refs.push('即时预回复')
    if (asObject(config.approvalReview).model === id) refs.push('审批复核')
    return refs
  }
  return (
    <div className="specialized-editor">
      <DefaultModels config={config} onChange={onChange} />
      <section data-setting="providers" className="editor-section">
        <header className="editor-section-head">
          <div>
            <h2>服务商与模型</h2>
            <p>展开服务商可查看模型能力与验证记录。</p>
          </div>
          <div className="sc-tools">
            <PulseButton
              type="button"
              className="settings-primary"
              disabled={onboardingBlocked}
              title={onboardingBlocked ? '请先保存或取消未保存修改' : '选择厂商自动接入'}
              onClick={() => onConnect()}
            >
              ＋ 添加服务商
            </PulseButton>
            <PulseButton type="button" className="settings-secondary" onClick={addProvider}>
              手动配置
            </PulseButton>
          </div>
        </header>
        {onboardingBlocked && <p className="field-note">请先保存或取消未保存修改，再打开接入向导。</p>}
        <div className="provider-model-toolbar">
          <Input
            aria-label="搜索已配置模型"
            placeholder="搜索模型名称或代码"
            value={modelSearch}
            onChange={(event) => {
              setModelSearch(event.target.value)
              setModelPages({})
            }}
          />
          <PulseSelect
            aria-label="筛选已配置模型能力"
            value={modelFilter}
            onChange={(value) => {
              setModelFilter(value)
              setModelPages({})
            }}
          >
            <option value="all">全部模型</option>
            <option value="tools">支持工具</option>
            <option value="vision">支持图像输入</option>
            <option value="unknown">待验证</option>
          </PulseSelect>
        </div>
        <div className="sc-panel">
          {Object.entries(providers).map(([id, raw]) => {
            const provider = asObject(raw),
              models = asObject(provider.models)
            const visible = filteredModels(models),
              pageCount = Math.max(1, Math.ceil(visible.length / 10)),
              page = Math.min(modelPages[id] ?? 0, pageCount - 1)
            const configured =
              provider.provider &&
              (provider.provider !== 'openai-compatible' || provider.baseURL) &&
              (provider.provider === 'mock' ||
                provider.credentialRef ||
                (provider.apiKeyEnv
                  ? envStatus[provider.apiKeyEnv] === true
                  : !['openai', 'anthropic'].includes(provider.provider)))
            if ((modelSearch || modelFilter !== 'all') && !visible.length && editing?.providerId !== id) return null
            return (
              <SettingsDisclosure
                key={id}
                label={provider.name || id}
                expanded={Boolean(modelSearch || modelFilter !== 'all' || editing?.providerId === id)}
                caption={
                  <>
                    <small>{visible.length} 个模型</small>
                    <SettingsStatus tone={configured ? 'info' : 'warn'}>{configured ? '已配置' : '待配置'}</SettingsStatus>
                  </>
                }
              >
                <article className="config-entity provider-list-section">
                  <header>
                    <div>
                      <strong>{provider.name || id}</strong>
                      <small>
                        {id} · {provider.provider || '未设置类型'}
                        {['openai', 'openai-compatible'].includes(provider.provider)
                          ? ` · ${provider.apiMode === 'responses' ? 'Responses' : 'Chat Completions'}`
                          : ''}
                        {provider.credentialRef ? ' · 使用本机凭据' : ''}
                      </small>
                    </div>
                    <PulseButton
                      type="button"
                      aria-label={`编辑服务商 ${provider.name || id}`}
                      disabled={onboardingBlocked}
                      onClick={() => (provider.provider === 'mock' ? setEditing({ providerId: id }) : onConnect(id))}
                    >
                      编辑
                    </PulseButton>
                    <PulseButton
                      type="button"
                      aria-label={`高级编辑服务商 ${provider.name || id}`}
                      onClick={() => setEditing({ providerId: id })}
                    >
                      高级编辑
                    </PulseButton>
                    <PulseButton
                      type="button"
                      className="settings-danger"
                      disabled={Object.keys(models).length > 0}
                      title={Object.keys(models).length ? '请先移除该服务商下的模型' : '删除服务商'}
                      onClick={() => {
                        const next = { ...providers }
                        delete next[id]
                        updateProviders(next)
                      }}
                    >
                      删除服务商
                    </PulseButton>
                  </header>
                  <SettingsDrawer
                    title={`编辑服务商 · ${provider.name || id}`}
                    open={editing?.providerId === id && !editing.modelId}
                    onClose={closeEditor}
                    rootClassName="settings-editor-drawer"
                    destroyOnHidden
                    extra={<PulseButton onClick={closeEditor}>完成编辑</PulseButton>}
                  >
                    <p className="field-note">修改保留在设置草稿中，关闭后请保存全部。</p>
                    <div className="field-grid">
                      <h3>基础信息</h3>
                      <TextControl
                        label="显示名称"
                        value={provider.name}
                        onChange={(value) => updateProvider(id, (item) => ({ ...item, name: value }))}
                      />
                      <SelectControl
                        label="协议类型"
                        value={provider.provider ?? ''}
                        options={[
                          'openai-compatible',
                          'openai',
                          'deepseek',
                          'anthropic',
                          'ollama',
                          'ollama-cloud',
                          'ollama-remote',
                          'mock',
                          'minimax',
                          'zhipu',
                          'gemini',
                          'bailian',
                          'volcengine',
                          'moonshot',
                          'siliconflow',
                          'openrouter',
                        ].map((value) => ({ value, label: value }))}
                        onChange={(value) =>
                          updateProvider(id, (item) => ({
                            ...item,
                            provider: value,
                            ...(!['openai', 'openai-compatible'].includes(value)
                              ? { apiMode: undefined, responsesTransport: undefined }
                              : {}),
                          }))
                        }
                      />
                      {['openai', 'openai-compatible'].includes(provider.provider) && (
                        <SelectControl
                          label="API 格式"
                          value={provider.apiMode ?? 'chat-completions'}
                          options={[
                            { value: 'chat-completions', label: 'Chat Completions（默认）' },
                            { value: 'responses', label: 'Responses' },
                          ]}
                          onChange={(value) =>
                            updateProvider(id, (item) => ({
                              ...item,
                              apiMode: value,
                              ...(value === 'responses' ? {} : { responsesTransport: undefined }),
                            }))
                          }
                        />
                      )}
                      <h3>连接配置</h3>
                      <TextControl
                        label="服务地址"
                        value={provider.baseURL}
                        placeholder="https://api.example.com/v1"
                        onChange={(value) => updateProvider(id, (item) => ({ ...item, baseURL: value }))}
                      />
                      <TextControl
                        label="API Key 环境变量"
                        value={provider.apiKeyEnv}
                        hint={
                          provider.credentialRef
                            ? '使用本机独立凭据；如需更换请使用接入向导'
                            : provider.apiKeyEnv
                            ? envStatus[provider.apiKeyEnv]
                              ? '环境变量已设置'
                              : '环境变量未设置'
                            : '此服务商无需密钥'
                        }
                        placeholder="PROVIDER_API_KEY"
                        onChange={(value) => updateProvider(id, (item) => ({ ...item, apiKeyEnv: value }))}
                      />
                      <h3>高级参数</h3>
                      <ContextLengthControl
                        label="默认上下文长度"
                        value={provider.maxContextTokens}
                        onChange={(value) => updateProvider(id, (item) => ({ ...item, maxContextTokens: value }))}
                      />
                      <NumberControl
                        label="默认输出上限"
                        value={provider.maxOutputTokens}
                        unit="tokens"
                        min={1}
                        onChange={(value) => updateProvider(id, (item) => ({ ...item, maxOutputTokens: value }))}
                      />
                    </div>
                  </SettingsDrawer>
                  <section className="provider-models">
                    <header className="editor-section-head">
                      <div>
                        <h3>模型</h3>
                        <p>模型代码是发送给该服务商的实际 ID。</p>
                      </div>
                      <PulseButton type="button" className="settings-secondary" onClick={() => addModel(id)}>
                        ＋ 添加模型
                      </PulseButton>
                    </header>
                    {visible.slice(page * 10, (page + 1) * 10).map(([modelId, rawModel]) => {
                      const model = asObject(rawModel),
                        ref = modelRef(id, modelId),
                        refs = references(ref)
                      return (
                        <article className="config-entity provider-model model-list-row" key={modelId}>
                          <header>
                            <div>
                              <strong>{model.displayName || modelId}</strong>
                              <small>
                                {ref} · {model.modelCode || '模型代码未设置'} ·{' '}
                                {model.verification?.chat?.status === 'passed'
                                  ? '聊天已验证'
                                  : model.verification?.chat?.status === 'failed'
                                  ? '验证失败'
                                  : '尚未测试'}
                                {model.tools === 'unsupported' ? ' · 仅聊天' : ''}
                              </small>
                            </div>
                            <PulseButton
                              type="button"
                              aria-label={`编辑模型 ${model.displayName || modelId}`}
                              onClick={() => setEditing({ providerId: id, modelId })}
                            >
                              编辑
                            </PulseButton>
                            <PulseButton
                              type="button"
                              className="settings-danger"
                              disabled={refs.length > 0}
                              title={refs.length ? `被配置引用：${refs.join('、')}` : '删除模型'}
                              onClick={() =>
                                updateProvider(id, (item) => {
                                  const next = { ...asObject(item.models) }
                                  delete next[modelId]
                                  return { ...item, models: next }
                                })
                              }
                            >
                              删除模型
                            </PulseButton>
                          </header>
                          <SettingsDrawer
                            title={`编辑模型 · ${model.displayName || modelId}`}
                            open={editing?.providerId === id && editing.modelId === modelId}
                            onClose={closeEditor}
                            rootClassName="settings-editor-drawer"
                            destroyOnHidden
                            extra={<PulseButton onClick={closeEditor}>完成编辑</PulseButton>}
                          >
                            <p className="field-note">修改保留在设置草稿中，关闭后请保存全部。</p>
                            <div className="field-grid">
                              <h3>基础信息</h3>
                              <TextControl
                                label="显示名称"
                                value={model.displayName}
                                onChange={(value) => updateModel(id, modelId, (item) => ({ ...item, displayName: value }))}
                              />
                              <TextControl
                                label="模型代码"
                                value={model.modelCode}
                                onChange={(value) => updateModel(id, modelId, (item) => ({ ...item, modelCode: value }))}
                              />
                              <h3>模型能力</h3>
                              {protocolWarning(provider, model) && <p role="status" className="field-note">{protocolWarning(provider, model)}</p>}
                              <SelectControl
                                label="模型用途"
                                value={model.purposes?.[0] ?? 'chat'}
                                options={Object.entries({
                                  chat: '聊天 / 推理',
                                  image: '图片生成',
                                  video: '视频生成',
                                  speech: '语音合成',
                                  music: '音乐生成',
                                  sound: '音效生成',
                                }).map(([value, label]) => ({ value, label }))}
                                onChange={(purpose) =>
                                  updateModel(id, modelId, (item) => ({
                                    ...item,
                                    purposes: [purpose],
                                    ...(purpose !== 'chat' ? { tools: 'unsupported' } : {}),
                                  }))
                                }
                              />
                              <ReasoningSelect
                                label="模型默认思考深度"
                                provider={provider}
                                model={model}
                                value={model.reasoningEffort}
                                onChange={(value) => updateModel(id, modelId, (item) => ({ ...item, reasoningEffort: value }))}
                              />
                              <SelectControl
                                label="图像输入"
                                value={model.imageInput ?? 'unknown'}
                                options={[
                                  { value: 'unknown', label: '待验证' },
                                  { value: 'supported', label: '支持' },
                                  { value: 'unsupported', label: '不支持' },
                                ]}
                                onChange={(value) => updateModel(id, modelId, (item) => ({ ...item, imageInput: value }))}
                              />
                              <PulseButton
                                type="button"
                                className="settings-secondary"
                                onClick={() => {
                                  void apiJson<{ accepted: boolean }>(
                                    transport,
                                    '/api/automation/vision-probe',
                                    jsonRequest('POST', { model: ref })
                                  )
                                    .then((result) => {
                                      if (result.accepted)
                                        updateModel(id, modelId, (item) => ({ ...item, imageInput: 'supported' }))
                                    })
                                    .catch((error) => dialogs.alert(`图像协议检测失败，请先保存配置：${String(error)}`))
                                }}
                              >
                                检测已保存模型的图像输入
                              </PulseButton>
                              <h3>高级参数</h3>
                              <ContextLengthControl
                                label="上下文长度"
                                value={manualContextTokens(model)}
                                automatic={resolveContextTokens({ ...model, maxContextTokens: undefined }, provider)}
                                onChange={(value) =>
                                  updateModel(id, modelId, (item) => ({
                                    ...item,
                                    maxContextTokens: value,
                                    maxContextTokensSource: value === undefined ? 'discovery' : 'manual',
                                  }))
                                }
                              />
                              <NumberControl
                                label="输出上限"
                                value={model.maxOutputTokens}
                                unit="tokens"
                                min={1}
                                onChange={(value) => updateModel(id, modelId, (item) => ({ ...item, maxOutputTokens: value }))}
                              />
                              <h3>价格</h3>
                              <NumberControl
                                label="每百万输入价格"
                                value={model.pricing?.inputPerMillion}
                                unit={model.pricing?.currency ?? 'USD'}
                                min={0}
                                onChange={(value) =>
                                  updateModel(id, modelId, (item) => ({
                                    ...item,
                                    pricing: { ...asObject(item.pricing), inputPerMillion: value },
                                  }))
                                }
                              />
                              <NumberControl
                                label="每百万输出价格"
                                value={model.pricing?.outputPerMillion}
                                unit={model.pricing?.currency ?? 'USD'}
                                min={0}
                                onChange={(value) =>
                                  updateModel(id, modelId, (item) => ({
                                    ...item,
                                    pricing: { ...asObject(item.pricing), outputPerMillion: value },
                                  }))
                                }
                              />
                            </div>
                            {refs.length > 0 && <small className="field-note">当前使用位置：{refs.join('、')}</small>}
                          </SettingsDrawer>
                          {refs.length > 0 && <small className="model-usage-label">{refs.join(' · ')}</small>}
                        </article>
                      )
                    })}
                    <div className="provider-pagination">
                      <span>
                        共 {visible.length} 个 · 第 {page + 1}/{pageCount} 页
                      </span>
                      <PulseButton
                        type="button"
                        disabled={page === 0}
                        onClick={() => setModelPages((current) => ({ ...current, [id]: page - 1 }))}
                      >
                        上一页
                      </PulseButton>
                      <PulseButton
                        type="button"
                        disabled={page + 1 >= pageCount}
                        onClick={() => setModelPages((current) => ({ ...current, [id]: page + 1 }))}
                      >
                        下一页
                      </PulseButton>
                    </div>
                  </section>
                </article>
              </SettingsDisclosure>
            )
          })}
          {!Object.keys(providers).length && <p className="editor-empty">暂无服务商配置。</p>}
          {Object.keys(providers).length > 0 &&
            (modelSearch || modelFilter !== 'all') &&
            !Object.values(providers).some((p) => filteredModels(asObject(asObject(p).models)).length) && (
              <p className="editor-empty">没有匹配的模型</p>
            )}
        </div>
      </section>
    </div>
  )
}
const effortLabels: Record<ReasoningEffort, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
}
function ReasoningSelect({
  label,
  provider,
  model,
  value,
  onChange,
  disabled = false,
}: {
  label: string
  provider: Obj
  model: Obj
  value?: ReasoningEffort | undefined
  onChange(value: ReasoningEffort | undefined): void
  disabled?: boolean
}) {
  const support = resolveReasoningSupport(
    provider.provider ?? 'openai-compatible',
    model.modelCode ?? '',
    model.discovery?.supportedReasoningEfforts
  )
  return (
    <label className="field-control route-effort">
      <span>思考深度</span>
      <PulseSelect
        aria-label={label}
        value={value ?? 'default'}
        disabled={disabled}
        classNames={{ popup: { root: 'reasoning-depth-menu' } }}
        menuItemSelectedIcon={<CheckOutlined aria-hidden />}
        onChange={(next) => onChange(next === 'default' ? undefined : (next as ReasoningEffort))}
      >
        <option value="default">默认</option>
        {reasoningEfforts.map((effort) => {
          const supported = support.levels.includes(effort)
          return (
            <option key={effort} value={effort} disabled={!supported}>
              {effortLabels[effort]}
              {supported ? '' : '（不支持）'}
            </option>
          )
        })}
      </PulseSelect>
      {!disabled && !support.verified && <small className="field-note">档位支持未验证</small>}
    </label>
  )
}
export function RoutingEditor({
  config,
  onChange,
  reasoningEnabled,
}: {
  config: Obj
  onChange: (next: Obj) => void
  reasoningEnabled: boolean
}) {
  const providers = asObject(config.providers),
    routing = asObject(config.taskRouting)
  const tasks = [
    { id: 'reason', label: '推理' },
    { id: 'plan', label: '规划' },
    { id: 'merge', label: '汇总' },
    { id: 'verify', label: '验收' },
    { id: 'vision', label: '视觉执行' },
  ]
  const setList = (task: string, value: ModelRouteEntry[]) =>
    onChange(setPath(config, `taskRouting.${task}`, value.length ? value : undefined))
  return (
    <div className="specialized-editor routing-editor">
      {!reasoningEnabled && <p className="field-note">升级后台后可为路由模型设置思考深度。</p>}
      {tasks.map((task) => {
        const list = Array.isArray(routing[task.id]) ? (routing[task.id] as ModelRouteEntry[]) : []
        const ids = list.map((item) => routeModelId(item))
        const issues = ids.map((ref, i) => {
          const split = splitModelRef(ref)
          const provider = asObject(providers[split?.providerId ?? ''])
          const model = asObject(provider.models)[split?.modelId ?? '']
          const entry = list[i]
          if (!model) return ref ? '模型引用失效' : '请选择模型'
          if (ids.indexOf(ref) < i) return '重复的候选模型'
          if (task.id === 'vision' && (model.imageInput ?? 'unknown') === 'unknown')
            return '图像输入待验证，请在模型与服务商中检测并保存。'
          if (protocolWarning(provider, model)) return protocolWarning(provider, model)
          if (model.tools === 'unsupported' || (task.id === 'vision' && model.imageInput === 'unsupported')) return '模型能力不匹配'
          if (
            entry &&
            typeof entry !== 'string' &&
            entry.reasoningEffort &&
            !resolveReasoningSupport(
              provider.provider ?? 'openai-compatible',
              model.modelCode ?? '',
              model.discovery?.supportedReasoningEfforts
            ).levels.includes(entry.reasoningEffort)
          )
            return '不支持当前思考深度'
          return ''
        })
        return (
          <SettingsDisclosure
            id={task.id}
            label={task.label}
            key={task.id}
            caption={
              <>
                <span>{ids[0] || '跟随默认模型'}</span>
                {issues.some(Boolean) ? (
                  <SettingsStatus tone="warn">{issues.find(Boolean)}</SettingsStatus>
                ) : (
                  list.length > 1 && <small>{list.length - 1} 个备用</small>
                )}
              </>
            }
          >
            <section className="route-card">
              <header>
                <div>
                  <h2>{task.label}</h2>
                  <p>按顺序尝试；首个模型为首选，其余为故障回退。</p>
                </div>
                <PulseButton type="button" className="settings-secondary" onClick={() => setList(task.id, [...list, ''])}>
                  ＋ 添加模型
                </PulseButton>
              </header>
              {list.length ? (
                list.map((entry, index) => {
                  const modelId = routeModelId(entry),
                    slash = modelId.indexOf('/')
                  const provider = asObject(providers[modelId.slice(0, slash)]),
                    model = asObject(asObject(provider.models)[modelId.slice(slash + 1)])
                  const rank = index === 0 ? '首选' : `回退 ${index}`
                  const replace = (next: ModelRouteEntry) =>
                    setList(
                      task.id,
                      list.map((item, i) => (i === index ? next : item))
                    )
                  const move = (to: number) => {
                    const next = [...list]
                    ;[next[to], next[index]] = [next[index]!, next[to]!]
                    setList(task.id, next)
                  }
                  return (
                    <div className="route-row route-row-with-effort" key={index}>
                      <span className="route-rank">
                        {rank}
                        {issues[index] && (
                          <small className="settings-error">
                            {modelId} · {issues[index]}
                          </small>
                        )}
                      </span>
                      <ModelPicker agentOnly providers={providers} value={modelId} onChange={(value) => replace(value ?? '')} />
                      <ReasoningSelect
                        label={`${task.label} ${rank} 思考深度`}
                        provider={provider}
                        model={model}
                        value={typeof entry === 'string' ? undefined : entry?.reasoningEffort}
                        disabled={!reasoningEnabled || !modelId}
                        onChange={(effort) => replace(effort ? { model: modelId, reasoningEffort: effort } : modelId)}
                      />
                      <PulseButton
                        type="button"
                        className="route-move-up"
                        disabled={index === 0}
                        aria-label="上移"
                        onClick={() => move(index - 1)}
                      >
                        ↑
                      </PulseButton>
                      <PulseButton
                        type="button"
                        className="route-move-down"
                        disabled={index === list.length - 1}
                        aria-label="下移"
                        onClick={() => move(index + 1)}
                      >
                        ↓
                      </PulseButton>
                      <PulseButton
                        type="button"
                        className="settings-danger"
                        aria-label="移除路由模型"
                        onClick={() =>
                          setList(
                            task.id,
                            list.filter((_, i) => i !== index)
                          )
                        }
                      >
                        移除
                      </PulseButton>
                    </div>
                  )
                })
              ) : (
                <p className="editor-empty">使用默认模型；添加后可指定首选和回退顺序。</p>
              )}
            </section>
          </SettingsDisclosure>
        )
      })}
    </div>
  )
}
