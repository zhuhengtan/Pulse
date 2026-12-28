import { useEffect, useState } from 'react'
import { Button, Input } from 'antd'
import { PulseButton, PulseInput, PulseTextArea, PulseSelect } from './PulseControls.js'
import {
  SettingsRow,
  SettingsSection,
  SettingsOverview,
  SettingsDrawer,
  SettingsStatus,
  SettingsDisclosure,
  ChoiceRows,
} from './SettingsKit.js'
import {
  setPath,
  asObject,
  effectiveNetwork,
  MAX_GLOBAL_PROMPT_CHARS,
  TextControl,
  NumberControl,
  SelectControl,
  ToggleControl,
  ArrayControl,
} from './SettingsControls.js'
import { ModelPicker } from './SettingsModels.js'
import type { Obj } from './SettingsControls.js'
export function McpEditor({
  config,
  onChange,
  invalidServer,
}: {
  invalidServer?: string | undefined
  config: Obj
  onChange: (next: Obj) => void
}) {
  const [editing, setEditing] = useState<string>()
  useEffect(() => {
    if (invalidServer) setEditing(invalidServer)
  }, [invalidServer])
  const capabilities = asObject(config.capabilities),
    servers = asObject(capabilities.mcpServers)
  const patch = (id: string, key: string, value: unknown) =>
    onChange(setPath(config, `capabilities.mcpServers.${id}.${key}`, value))
  const patchMap = (id: string, key: 'env' | 'envFrom' | 'toolPolicies', name: string, value: string | undefined) => {
    const current = { ...asObject(asObject(servers[id])[key]) }
    if (value === undefined) delete current[name]
    else current[name] = value
    patch(id, key, current)
  }
  const add = () => {
    let id = `server-${Object.keys(servers).length + 1}`
    while (servers[id]) id += '-new'
    setEditing(id)
    onChange(
      setPath(config, `capabilities.mcpServers.${id}`, {
        command: '',
        args: [],
        timeoutMs: 30000,
        env: {},
        envFrom: {},
        toolPolicies: {},
      })
    )
  }
  return (
    <div data-setting="servers" className="editor-section sc-mcp">
      <header className="editor-section-head">
        <div>
          <h2>MCP 服务</h2>
          <p>每个服务会启动一个本机进程。环境值仅在保存后由后台使用。</p>
        </div>
        <PulseButton type="button" className="settings-secondary" onClick={add}>
          ＋ 添加服务
        </PulseButton>
      </header>
      {Object.entries(servers).map(([id, raw]) => {
        const server = asObject(raw)
        return (
          <article className="config-entity" key={id}>
            <header>
              <div>
                <strong>{id}</strong>
                <small>
                  {server.command ? '已配置启动命令' : '尚未设置启动命令'} ·{' '}
                  {Array.isArray(capabilities.enabled) ? (capabilities.enabled.includes(id) ? '已启用' : '未启用') : '跟随工具能力'}
                </small>
              </div>
              <PulseButton onClick={() => setEditing(id)}>编辑服务</PulseButton>
              <PulseButton
                type="button"
                className="settings-danger"
                onClick={() => {
                  const next = { ...servers }
                  delete next[id]
                  onChange(setPath(config, 'capabilities.mcpServers', next))
                }}
              >
                删除服务
              </PulseButton>
            </header>
            <SettingsDrawer
              title={'编辑 MCP 服务 · ' + id}
              open={editing === id}
              onClose={() => setEditing(undefined)}
              destroyOnHidden
            >
              {invalidServer === id && <p className="settings-error">配置校验未通过，请检查启动命令、环境引用和工具权限。</p>}
              <p>此服务将在本机执行命令。只使用可信来源，检查工作目录和工具权限后再保存。</p>
              <h3>启动配置</h3>
              <div className="field-grid">
                <TextControl label="启动命令" value={server.command} onChange={(value) => patch(id, 'command', value)} />
                <TextControl
                  label="工作目录"
                  value={server.cwd}
                  placeholder="留空使用 Pulse 工作目录"
                  onChange={(value) => patch(id, 'cwd', value)}
                />
                <NumberControl
                  label="启动超时"
                  value={server.timeoutMs}
                  unit="毫秒"
                  min={1000}
                  max={300000}
                  onChange={(value) => patch(id, 'timeoutMs', value)}
                />
              </div>
              <ArrayControl
                label="命令参数"
                value={server.args}
                placeholder="--option"
                onChange={(value) => patch(id, 'args', value)}
              />
              <MapControl title="环境变量" value={server.env} onChange={(key, value) => patchMap(id, 'env', key, value)} secret />
              <MapControl
                title="环境变量引用"
                value={server.envFrom}
                onChange={(key, value) => patchMap(id, 'envFrom', key, value)}
              />
              <MapControl
                title="工具权限"
                value={server.toolPolicies}
                onChange={(key, value) => patchMap(id, 'toolPolicies', key, value)}
                options={['read', 'write', 'external']}
              />
            </SettingsDrawer>
          </article>
        )
      })}
      {!Object.keys(servers).length && <p className="editor-empty">尚未登记 MCP 服务。</p>}
    </div>
  )
}
function MapControl({
  title,
  value,
  onChange,
  secret = false,
  options,
}: {
  title: string
  value: unknown
  onChange: (key: string, value: string | undefined) => void
  secret?: boolean
  options?: string[]
}) {
  const entries = Object.entries(asObject(value))
  const add = () => {
    let index = entries.length + 1,
      key = `NEW_${index}`
    while (Object.prototype.hasOwnProperty.call(asObject(value), key)) key = `NEW_${++index}`
    onChange(key, '')
  }
  return (
    <section className="map-control">
      <header>
        <strong>{title}</strong>
        <PulseButton type="button" onClick={add}>
          添加
        </PulseButton>
      </header>
      {entries.map(([key, val]) => {
        const retained = secret && val === '__PULSE_KEEP_SECRET__'
        return (
          <div className="map-row" key={key}>
            <PulseInput aria-label={`${title}变量名`} value={key} readOnly />
            <div>
              {options ? (
                <PulseSelect value={String(val)} onChange={(event) => onChange(key, event)}>
                  {options.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </PulseSelect>
              ) : (
                <>
                  <PulseInput
                    type={secret ? 'password' : 'text'}
                    autoComplete="new-password"
                    placeholder={secret ? (retained ? '已保存值会保留；输入新值可替换' : '输入环境变量值') : '值或源环境变量名'}
                    value={retained ? '' : String(val)}
                    onChange={(event) => onChange(key, event.target.value)}
                  />
                  {retained && <small className="secret-hint">已保存 · 留空保留</small>}
                </>
              )}
            </div>
            <PulseButton
              type="button"
              className="settings-danger"
              aria-label={`删除${title} ${key}`}
              onClick={() => onChange(key, undefined)}
            >
              删除
            </PulseButton>
          </div>
        )
      })}
    </section>
  )
}
export function ToolsEditor({ config, onChange }: { config: Obj; onChange: (next: Obj) => void }) {
  const caps = asObject(config.capabilities),
    enabled = Array.isArray(caps.enabled) ? (caps.enabled as string[]) : []
  const known = [
    ...new Set(['pdf', 'spreadsheet', 'browser', 'computer', 'skills', ...Object.keys(asObject(caps.mcpServers)), ...enabled]),
  ]
  const descriptions: Record<string, string> = {
    pdf: '读取工作区内 PDF 文档。',
    spreadsheet: '读取工作区内电子表格。',
    browser: '使用 Playwright 操作浏览器。',
    computer: '操作本机桌面，需要系统截屏和输入权限。',
    skills: '按需加载可信技能指引。',
    mcp: '连接本机登记的 MCP 服务。',
  }
  const toggle = (id: string, checked: boolean) =>
    onChange(
      setPath(config, 'capabilities.enabled', checked ? [...new Set([...enabled, id])] : enabled.filter((item) => item !== id))
    )
  return (
    <div className="specialized-editor">
      <section data-setting="capabilities" className="editor-section">
        <header className="editor-section-head">
          <div>
            <h2>工具能力</h2>
            <p>关闭能力会阻止新任务使用该工具。当前安装的扩展以配置的能力 ID 为准。</p>
          </div>
        </header>
        {known.map((id) => (
          <ToggleControl
            key={id}
            label={id}
            description={
              descriptions[id] ??
              (id === 'mcp' || asObject(caps.mcpServers)[id] ? `连接已登记的 MCP 服务“${id}”。` : '已配置的宿主扩展能力。')
            }
            checked={enabled.includes(id)}
            onChange={(value) => toggle(id, value)}
          />
        ))}
      </section>
      <SettingsSection title="浏览器与桌面" id="browser">
        <div className="sc-body">
          <SelectControl
            label="浏览器连接模式"
            value={asObject(caps.browser).mode ?? 'dedicated'}
            options={[
              { value: 'dedicated', label: '专用浏览器' },
              { value: 'existing', label: '现有 Chrome/Edge（扩展连接）' },
            ]}
            onChange={(value) => onChange(setPath(config, 'capabilities.browser.mode', value))}
          />
          <SelectControl
            label="专用浏览器"
            value={asObject(caps.browser).channel ?? 'chromium'}
            options={[
              { value: 'chromium', label: 'Chromium' },
              { value: 'chrome', label: 'Chrome' },
              { value: 'msedge', label: 'Edge' },
            ]}
            onChange={(value) => onChange(setPath(config, 'capabilities.browser.channel', value))}
          />
          <TextControl
            label="agent-desktop 路径（留空使用内置版本）"
            value={asObject(caps.computer).agentDesktopPath}
            onChange={(value) => onChange(setPath(config, 'capabilities.computer.agentDesktopPath', value))}
          />
        </div>
      </SettingsSection>
      <SettingsSection title="技能与信任" id="roots">
        <div className="sc-body">
          <ArrayControl
            label="技能选择"
            value={caps.skills}
            placeholder="技能名称（留空表示自动发现）"
            onChange={(value) => onChange(setPath(config, 'capabilities.skills', value))}
          />
          <ArrayControl
            label="受信任的技能目录"
            value={caps.trustedSkillRoots}
            placeholder="绝对目录路径"
            onChange={(value) => onChange(setPath(config, 'capabilities.trustedSkillRoots', value))}
          />
        </div>
      </SettingsSection>
    </div>
  )
}
export function NetworkEditor({
  config,
  saved,
  onChange,
  networkOverride = null,
  inheritedNetwork = false,
  networkSource = null,
}: {
  config: Obj
  saved: unknown
  onChange: (next: Obj) => void
  networkOverride?: boolean | null
  inheritedNetwork?: boolean
  networkSource?: string | null
}) {
  const checked = typeof config.allowNetwork === 'boolean' ? config.allowNetwork : inheritedNetwork
  const effective = effectiveNetwork(typeof saved === 'boolean' ? saved : inheritedNetwork, networkOverride)
  return (
    <div className="specialized-editor">
      <SettingsSection title="网络权限" id="network">
        <ToggleControl
          label="允许网络访问"
          description="允许网页访问与搜索。搜索服务使用单独配置的地址，网页读取使用主机列表。命令行或环境变量的强制优先于这个开关。"
          checked={checked}
          onChange={(value) => onChange({ ...config, allowNetwork: value })}
        />
        <SettingsRow
          label="当前生效状态"
          description={effective !== checked && networkOverride == null ? '保存后应用新的网络偏好。' : undefined}
        >
          <SettingsStatus tone={effective ? 'good' : 'quiet'}>{effective ? '已开启' : '已关闭'}</SettingsStatus>
        </SettingsRow>
        <div className="sc-body">
          {!checked && <small>关闭后网页读取、搜索和生成插件将不可用。保存时可处理在途请求。</small>}
          {networkOverride === true && (
            <p role="status">
              当前进程被命令行或环境变量强制开启网络访问。下面的开关只写入配置；在去掉该强制并重启前，网页读取和插件仍按开启处理。
            </p>
          )}
          {networkOverride === false && (
            <p role="status">当前进程使用 --no-network，网络访问被强制关闭。下面的开关只写入配置，不能打开网页读取或插件。</p>
          )}
          {networkOverride == null && networkSource === 'inherited' && typeof config.allowNetwork !== 'boolean' && (
            <p role="status">允许网络访问继承自更早的主机配置。关闭并保存会写入当前配置文件。</p>
          )}
        </div>
      </SettingsSection>
      <SettingsSection title="主机白名单" id="hosts">
        <div className="sc-body">
          <ArrayControl
            label="允许访问的主机"
            value={config.networkHosts}
            placeholder="example.com"
            onChange={(value) => onChange({ ...config, networkHosts: value })}
          />
        </div>
      </SettingsSection>
    </div>
  )
}
function SecretControl({
  label,
  value,
  onChange,
}: {
  label: string
  value: unknown
  onChange: (value: string | undefined) => void
}) {
  const retained = value === '__PULSE_KEEP_SECRET__'
  return (
    <label className="field-control secret-control">
      <span>
        {label}
        <small>{retained ? '当前有已保存值；留空保留，输入新值替换。' : '令牌不会回显到页面。'}</small>
      </span>
      <div className="secret-input">
        <Input.Password
          autoComplete="new-password"
          value={retained ? '' : typeof value === 'string' ? value : ''}
          placeholder={retained ? '已保存的访问令牌' : '输入访问令牌'}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button danger disabled={!retained && !value} onClick={() => onChange(undefined)}>
          删除
        </Button>
      </div>
    </label>
  )
}
export function InstructionsEditor({
  config,
  onChange,
  savedSystem,
  globalPrompt,
  globalPromptConfigured,
  globalPromptChanged,
  globalPromptTooLong,
  onGlobalPromptChange,
}: {
  config: Obj
  onChange: (next: Obj) => void
  savedSystem: unknown
  globalPrompt: string
  globalPromptConfigured: boolean
  globalPromptChanged: boolean
  globalPromptTooLong: boolean
  onGlobalPromptChange: (next: string) => void
}) {
  return (
    <div className="specialized-editor">
      <section data-setting="global" className="editor-section">
        {' '}
        <label className="prompt-editor">
          <span>
            <strong>全局提示词</strong>
            <small>
              对所有工作区生效，会附加到每次运行提示词的 Global Instructions
              一节。留空或仅含空白字符时不改变原有提示词；与项目规则冲突时以项目规则和系统指令为准。
            </small>
          </span>
          <PulseTextArea
            aria-label="全局提示词"
            rows={10}
            value={globalPrompt}
            onChange={(event) => onGlobalPromptChange(event.target.value)}
            placeholder="输入全局提示词（留空表示不使用）"
          />
        </label>{' '}
        <div
          className="field-note"
          data-global-prompt-status={globalPromptChanged ? 'dirty' : globalPromptConfigured ? 'saved' : 'unset'}
        >
          {globalPromptChanged
            ? '全局提示词有未保存的修改，保存后对所有工作区生效。'
            : globalPromptConfigured
            ? '全局提示词已保存，正在附加到每次运行。'
            : '尚未设置全局提示词。'}{' '}
          已输入 {globalPrompt.length} / {MAX_GLOBAL_PROMPT_CHARS} 字符{globalPromptTooLong ? '，超出上限，请精简后再保存。' : '。'}
        </div>{' '}
        <PulseButton
          type="button"
          className="settings-secondary"
          disabled={!globalPrompt || globalPromptTooLong}
          onClick={() => onGlobalPromptChange('')}
        >
          清空全局提示词
        </PulseButton>
      </section>
      <section className="editor-section" data-setting="system">
        {' '}
        <label className="prompt-editor">
          <span>
            <strong>系统指令</strong>
            <small>作为 Pulse 的基础工作指引。不要在此填写 API 密钥或认证信息。</small>
          </span>
          <PulseTextArea
            rows={12}
            value={typeof config.systemPrompt === 'string' ? config.systemPrompt : ''}
            onChange={(event) => onChange({ ...config, systemPrompt: event.target.value })}
            placeholder="输入系统指令"
          />
        </label>
        <small>
          {typeof config.systemPrompt === 'string' ? config.systemPrompt.length : 0} 字符 ·{' '}
          {config.systemPrompt !== savedSystem ? '未保存' : savedSystem ? '已保存' : '未设置'}
        </small>
      </section>
      <section className="editor-section" data-setting="file">
        {' '}
        <TextControl
          label="指令文件路径"
          hint="配置文件与指令文件同时存在时，由运行配置规则决定实际来源。"
          value={config.systemPromptFile}
          onChange={(value) => onChange({ ...config, systemPromptFile: value })}
        />
      </section>
    </div>
  )
}
export function jarvisRecordsImportantChanges(jarvis: {
  protocol?: unknown
  observationPolicy?: unknown
  autoCandidate?: unknown
}): boolean {
  if (jarvis.protocol === 'legacy') return jarvis.autoCandidate !== false
  if (jarvis.observationPolicy === 'explicit') return false
  if (jarvis.observationPolicy === 'important') return true
  return jarvis.autoCandidate !== false
}
export function jarvisWithRecording<T extends Record<string, unknown>>(
  jarvis: T,
  enabled: boolean
): T & { observationPolicy: 'important' | 'explicit'; autoCandidate: boolean } {
  return { ...jarvis, observationPolicy: enabled ? 'important' : 'explicit', autoCandidate: enabled }
}
export function FeatureEditor({ category, config, onChange }: { category: string; config: Obj; onChange: (next: Obj) => void }) {
  const patch = (path: string, value: unknown) => onChange(setPath(config, path, value))
  if (category === 'front') {
    const front = asObject(config.frontModel),
      providers = asObject(config.providers)
    return (
      <div className="specialized-editor">
        <SettingsOverview
          icon="activity"
          title={front.enabled ? '已启用即时预回复' : '即时预回复已关闭'}
          detail={'模型 · ' + (typeof front.model === 'string' ? front.model : '尚未选择')}
        />
        <div data-setting="front" className="sc-panel">
          <ToggleControl
            label="启用即时预回复"
            description="服务端在任务开始前生成简短回复。聊天预回复可在「消息发送」中单独设置。"
            checked={Boolean(front.enabled)}
            onChange={(value) => patch('frontModel.enabled', value)}
          />
        </div>
        {front.enabled && (
          <section className="editor-section">
            <h2>预回复模型</h2>
            <p>从已登记的供应商模型中选择。</p>
            <ModelPicker providers={providers} value={front.model} onChange={(value) => patch('frontModel.model', value)} />
            <NumberControl
              label="超时时间"
              value={front.timeoutMs ?? 15000}
              unit="毫秒"
              min={1000}
              max={120000}
              onChange={(value) => patch('frontModel.timeoutMs', value)}
            />
          </section>
        )}
      </div>
    )
  }
  if (category === 'approval') {
    const review = asObject(config.approvalReview),
      providers = asObject(config.providers)
    return (
      <div className="specialized-editor">
        <SettingsSection id="mode" title="全局审批模式">
          <ChoiceRows
            name="全局审批模式"
            value={config.approvalMode ?? 'ask'}
            options={[
              ['read-only', '只读', '限制写入等操作。'],
              ['ask', '人工审核', '需要批准时，由你确认操作。'],
              ['auto', '自动审核', '交由复核模型判断，风险不明时转回人工。'],
            ]}
            onChange={(value) => patch('approvalMode', value)}
          />
          <p className="sc-body">仅影响新任务。聊天栏的人工／自动审核选择全局生效并自动保存。</p>
        </SettingsSection>
        <div className="sc-panel" data-setting="quality">
          <ToggleControl
            label="任务质量复核"
            checked={config.qualityReviewEnabled !== false}
            description="默认对新任务进行计划、代码阶段和最终质量复核；关闭后标注未复核。工具授权和安全审批规则保持不变。"
            onChange={(value) => patch('qualityReviewEnabled', value)}
          />
        </div>
        <section className="editor-section" data-setting="review">
          <h2>审批复核模型</h2>
          <p>
            可选择“模型与服务商”中配置的聊天模型，沿用其连接和凭据。待审操作与任务上下文会发送到所选服务商；风险不明和模型错误会转回人工。
          </p>
          <ModelPicker providers={providers} value={review.model} onChange={(value) => patch('approvalReview.model', value)} />
          <NumberControl
            label="超时时间"
            value={review.timeoutMs ?? 15000}
            unit="毫秒"
            min={1000}
            max={60000}
            onChange={(value) => patch('approvalReview.timeoutMs', value)}
          />
        </section>
      </div>
    )
  }
  if (category === 'jarvis') {
    const jarvis = asObject(config.jarvis)
    const legacyJarvis = jarvis.protocol === 'legacy'
    return (
      <div className="specialized-editor">
        <SettingsOverview
          icon="spark"
          title={jarvis.enabled ? '已启用记忆' : '记忆未启用'}
          detail={
            (jarvis.apiUrl ? '已指定服务地址' : '默认本机服务') +
            ' · ' +
            (jarvis.token ? '已配置令牌' : '未设置令牌') +
            ' · 连接未检测'
          }
        />
        <SettingsSection title="记忆偏好" id="memory">
          <ToggleControl
            label="连接 Jarvis 记忆服务"
            description={
              legacyJarvis
                ? '开启后，任务准备阶段会查询并筛选相关记忆。'
                : '开启后可按需检索历史资料、记录重要变化；不会为每个任务强制开关记忆会话。'
            }
            checked={Boolean(jarvis.enabled)}
            onChange={(value) => patch('jarvis.enabled', value)}
          />
          <ToggleControl
            label="记录重要变化"
            description={
              legacyJarvis
                ? '任务结束时自动整理候选记忆，仍需审核后才成为长期记忆。'
                : '由主模型在重要变化时提交原话或证据；关闭后仅在明确要求时记录，长期偏好仍由 Jarvis 审核。'
            }
            checked={jarvisRecordsImportantChanges(jarvis)}
            onChange={(value) => onChange(setPath(config, 'jarvis', jarvisWithRecording(jarvis, value)))}
          />
          <div className="sc-body">
            <NumberControl
              label="上下文预算"
              value={jarvis.contextTokenBudget ?? 4000}
              unit="tokens"
              min={256}
              max={32000}
              onChange={(value) => patch('jarvis.contextTokenBudget', value)}
            />
          </div>
        </SettingsSection>
        <SettingsDisclosure label="连接设置" id="connection">
          <div className="field-grid">
            <TextControl
              label="服务地址"
              value={jarvis.apiUrl ?? 'http://127.0.0.1:7330'}
              onChange={(value) => patch('jarvis.apiUrl', value)}
            />
            <SecretControl label="访问令牌" value={jarvis.token} onChange={(value) => patch('jarvis.token', value)} />
          </div>
          <ToggleControl
            label="允许远程连接"
            description="仅在 Jarvis 服务部署在其他设备时开启。"
            checked={Boolean(jarvis.allowRemote)}
            onChange={(value) => patch('jarvis.allowRemote', value)}
          />
        </SettingsDisclosure>
      </div>
    )
  }
  if (category === 'runtime')
    return (
      <div className="specialized-editor">
        <section className="editor-section" data-setting="directories">
          <h2>工作区与存储</h2>
          <p>目录设置在服务重启后生效；修改数据目录不会在线迁移现有记录。</p>
          <div className="field-grid">
            <TextControl label="默认工作目录" value={config.cwd} onChange={(value) => patch('cwd', value)} />
            <TextControl label="数据目录" value={config.dataDir} onChange={(value) => patch('dataDir', value)} />
          </div>
          <div className="restart-note">更改数据目录后需重启 Pulse 才会生效。</div>
        </section>
        <section className="editor-section" data-setting="limits">
          <h2>执行限制</h2>
          <div className="field-grid">
            <NumberControl
              label="最大执行轮数"
              value={config.maxTurns ?? 32}
              unit="轮"
              min={1}
              max={200}
              onChange={(value) => patch('maxTurns', value)}
            />
            <NumberControl
              label="单次运行时限"
              value={config.maxRuntimeMs ?? 900000}
              unit="毫秒"
              min={1000}
              max={86400000}
              onChange={(value) => patch('maxRuntimeMs', value)}
            />
          </div>
        </section>
        <section className="editor-section" data-setting="compression">
          <h2>上下文管理</h2>
          <div className="field-grid">
            <NumberControl
              label="自动压缩阈值"
              value={config.autoCompactPercent ?? 90}
              unit="%"
              min={1}
              max={90}
              onChange={(value) => patch('autoCompactPercent', value)}
            />
          </div>
        </section>
      </div>
    )
  return null
}
