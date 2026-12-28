import { ModelsEditor, RoutingEditor } from './SettingsModels.js'
import { asObject, effectiveNetwork, MAX_GLOBAL_PROMPT_CHARS } from './SettingsControls.js'
import { DeviceUseSettings } from './DeviceUseSettings.js'
import { VoiceSettings } from './VoiceSettings.js'
import { McpEditor, ToolsEditor, NetworkEditor, InstructionsEditor, FeatureEditor } from './SettingsEditors.js'
export { jarvisRecordsImportantChanges, jarvisWithRecording } from './SettingsEditors.js'
import { SettingsNavigation, type Destination } from './SettingsNavigation.js'
import {
  AppearancePreferences,
  SettingsOverview,
  SettingsNotice,
  SettingsSection,
  SettingsRow,
  SettingsDisclosure,
  SettingsSaveBar,
  ChoiceRows,
} from './SettingsKit.js'
import { readChatPreReply, saveChatPreReply } from './chat-preferences.js'
import { ExecPolicyEditor, execPolicyDraftValid } from './ExecPolicyEditor.js'
import { BuiltinPlugins, pluginErrorText, pluginTitles, type HostPluginSurface } from './BuiltinPlugins.js'
import { webSearchError } from './WebSearchSettings.js'
import { ProviderWizard } from './ProviderWizard.js'
import { SkillManager } from './SkillManager.js'
import { UpdateSettings } from './Updates.js'
import { DesktopEnvironment } from './DesktopSetup.js'
import { DeviceManagement } from './DeviceManagement.js'
import { readFollowupBehavior, saveFollowupBehavior } from './MessageQueue.js'
import { PulseButton, PulseDisclosure, PulseTextArea, usePulseDialogs } from './PulseControls.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Switch } from 'antd'

import { ApiError, apiJson, jsonRequest } from './transport.js'
import { Icon } from './Icon.js'
import type { PulseWebTransport } from './transport.js'

type JsonObject = Record<string, unknown>
interface GlobalPromptState {
  prompt: string
  configured: boolean
  path: string
  version: string
}
interface ConfigEnvelope {
  path: string
  version: string
  globalPrompt?: GlobalPromptState
  config: JsonObject
  features?: { routeReasoningEffort?: boolean }
  host?: HostPluginSurface
  sources: Record<string, unknown>
  environment: Record<string, boolean>
  backupAvailable: boolean
  launchNetwork?: { override: boolean | null }
  active?: { model?: string; provider?: string }
}
interface Category {
  id: string
  label: string
  description: string
  paths: string[]
}

const categories: Category[] = [
  { id: 'device-use', label: 'Device Use', description: '模拟器、Home Assistant、逐设备纳管和有限授权。默认关闭。', paths: [] },
  { id: 'voice', label: '语音助手', description: '名字唤醒、主人声纹、本地或线上语音服务。', paths: [] },
  { id: 'appearance', label: '外观', description: '自定义 Pulse 的显示方式，更改在当前客户端即时生效。', paths: [] },
  { id: 'updates', label: '软件更新', description: '管理 Pulse 的版本与自动更新偏好。', paths: [] },
  { id: 'desktop', label: '桌面环境', description: '查看运行组件、终端命令和后台连接，修复安装问题。', paths: [] },
  { id: 'devices', label: '设备管理', description: '连接手机，管理 Web、H5 和 Electron 客户端。', paths: [] },
  { id: 'messages', label: '消息发送', description: '设置任务执行时的默认发送行为，仅保存在当前前端。', paths: [] },
  {
    id: 'models',
    label: '模型与服务商',
    description: '管理模型连接与默认使用的模型。',
    paths: ['providers', 'models', 'activeModel', 'assistantModel'],
  },
  { id: 'routing', label: '模型路由', description: '按任务配置首选模型和回退顺序。', paths: ['taskRouting'] },
  { id: 'front', label: '即时预回复', description: '选择已登记的服务商和模型作为即时预回复模型。', paths: ['frontModel'] },
  {
    id: 'approval',
    label: '审批与代审',
    description: '工具审批策略和复核模型；聊天栏的审核方式全局保存。',
    paths: ['approvalMode', 'approvalReview', 'qualityReviewEnabled', 'execPolicy'],
  },
  {
    id: 'jarvis',
    label: 'Jarvis',
    description: '记忆服务、连接地址、上下文预算和候选记忆策略。访问令牌会脱敏。',
    paths: ['jarvis'],
  },
  {
    id: 'tools',
    label: '工具与技能',
    description: '已启用能力、技能选择及受信任的技能目录。',
    paths: ['capabilities.enabled', 'capabilities.skills', 'capabilities.trustedSkillRoots'],
  },
  {
    id: 'mcp',
    label: 'MCP',
    description: '服务命令和参数会启动本机进程。环境变量值默认保留为脱敏占位。',
    paths: ['capabilities.mcpServers'],
  },
  {
    id: 'builtin-plugins',
    label: '内置插件',
    description: '网页搜索、图片、视频、语音、音乐和音效生成；支持云与本地服务。',
    paths: ['builtinPlugins', 'webSearch'],
  },
  { id: 'network', label: '网络', description: '网络访问开关和允许访问的主机列表。', paths: ['allowNetwork', 'networkHosts'] },
  { id: 'instructions', label: '指令', description: '系统提示词及其文件来源。', paths: ['systemPrompt', 'systemPromptFile'] },
  {
    id: 'runtime',
    label: '运行与存储',
    description: '工作目录、数据目录、运行轮数和自动压缩阈值。数据目录变更需重启后生效。',
    paths: ['cwd', 'dataDir', 'maxTurns', 'maxRuntimeMs', 'autoCompactPercent'],
  },
  { id: 'archive', label: '归档对话', description: '搜索、恢复或永久删除已归档对话。', paths: [] },
  { id: 'advanced', label: '高级配置', description: '完整 JSON 草稿、校验、变更预览与备份恢复。', paths: [] },
]

const defaultAppearance = { theme: 'system', interfaceScale: 'standard', codeScale: 'standard' }
const configLabels: Record<string, string> = {
  providers: '服务商配置',
  models: '模型配置',
  activeModel: '当前模型',
  assistantModel: '助理聊天模型',
  taskRouting: '模型路由',
  frontModel: '即时预回复',
  enabled: '启用',
  provider: '服务商',
  model: '模型',
  baseURL: '服务地址',
  timeoutMs: '超时时间（毫秒）',
  execPolicy: '命令授权',
  builtinPlugins: '内置插件',
  webSearch: '网页搜索',
  qualityReviewEnabled: '任务质量复核',
  approvalMode: '审批模式',
  approvalReview: '审批复核模型',
  cwd: '工作目录',
  dataDir: '数据目录',
  maxTurns: '最大执行轮数',
  maxRuntimeMs: '单次运行时限（毫秒）',
  autoCompactPercent: '自动压缩阈值（%）',
  allowNetwork: '允许网络访问',
  networkHosts: '允许访问的主机',
  systemPrompt: '系统指令',
  systemPromptFile: '系统指令文件',
  jarvis: 'Jarvis 配置',
  apiUrl: '服务地址',
  token: '访问令牌',
  contextTokenBudget: '上下文预算（Token）',
  autoCandidate: '记录重要变化',
  allowRemote: '允许远程连接',
  capabilities: '能力配置',
  mcpServers: 'MCP 服务',
  skills: '可用技能',
  trustedSkillRoots: '受信任的技能目录',
  command: '启动命令',
  args: '命令参数',
  env: '环境变量',
  envFrom: '环境变量引用',
  toolPolicies: '工具权限',
  name: '名称',
  apiKeyEnv: 'API Key 环境变量',
  maxContextTokens: '上下文上限',
  maxOutputTokens: '输出上限',
  reasoningEffort: '推理强度',
  modelCode: '模型代码',
  displayName: '显示名称',
  pricing: '价格',
  currency: '货币',
  inputPerMillion: '每百万输入 Token 价格',
  outputPerMillion: '每百万输出 Token 价格',
  version: '价格版本',
  reason: '推理任务',
  plan: '规划任务',
  merge: '汇总任务',
  verify: '验收任务',
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
function describeValidationError(detail?: string): string {
  if (detail?.startsWith('MODEL_ROUTE_REASONING_UNSUPPORTED:'))
    return `该模型不支持所选思考深度，请检查路由设置（${detail.slice('MODEL_ROUTE_REASONING_UNSUPPORTED:'.length)}）`
  if (detail?.startsWith('MODEL_REASONING_EFFORT_INVALID')) return '思考深度无效，请选择模型支持的档位。'
  if (detail?.startsWith('MODEL_TOKEN_LIMIT_INVALID:')) return `Token 上限必须为正整数：${detail.split(':')[1]}`
  if (detail?.startsWith('MODEL_CONTEXT_OUTPUT_CONFLICT:')) return `上下文长度必须大于输出上限，请调整：${detail.split(':')[1]}`
  if (detail?.startsWith('WEB_SEARCH_')) return webSearchError(detail)
  const route = detail?.match(/^INVALID_TASK_MODEL_ROUTE:(.+)$/)
  if (route) {
    const taskNames: Record<string, string> = { reason: '推理', plan: '规划', merge: '汇总', verify: '验收' }
    const task = route[1] ?? ''
    return `“${taskNames[task] ?? task}”模型路由无效，请选择已登记的模型。`
  }
  const duplicateRoute = detail?.match(/^DUPLICATE_TASK_MODEL_ROUTE_CANDIDATE:(.+)$/)
  if (duplicateRoute) {
    const taskNames: Record<string, string> = { reason: '推理', plan: '规划', merge: '汇总', verify: '验收' }
    const task = duplicateRoute[1] ?? ''
    return `“${taskNames[task] ?? task}”路由中有重复模型，请移除重复项。`
  }
  const mcp = detail?.match(/^INVALID_MCP_SERVER_CONFIG:(.+)$/)
  if (mcp) return `MCP 服务“${mcp[1]}”配置不完整，请检查命令和参数。`
  const policy = detail?.match(/^INVALID_MCP_TOOL_POLICY:(.+)$/)
  if (policy) return `MCP 服务“${policy[1]}”的工具权限无效，请重新选择权限。`
  const env = detail?.match(/^INVALID_MCP_ENV_REFERENCE:(.+)$/)
  if (env) return `MCP 服务“${env[1]}”的环境变量引用格式无效。`
  const requiredEnv = detail?.match(/^MCP_ENVIRONMENT_REQUIRED:([^:]+):(.+)$/)
  if (requiredEnv) return `MCP 服务“${requiredEnv[1]}”需要环境变量“${requiredEnv[2]}”，请设置或移除该引用。`
  if (detail?.startsWith('UNKNOWN_MODEL_DISPLAY_NAME:')) return '默认模型或任务路由引用了未登记的模型，请重新选择。'
  if (detail?.startsWith('AMBIGUOUS_MODEL_REFERENCE:')) return '存在同名模型，请明确选择所属服务商。'
  if (detail?.startsWith('UNKNOWN_MODEL_REFERENCE:')) return '有配置引用了未登记的模型，请重新选择供应商和模型。'
  if (detail === 'APPROVAL_REVIEW_MODEL_UNSUPPORTED') return '审批复核请选择已配置的聊天模型。'
  if (detail?.startsWith('PLUGIN_') || detail === 'MODEL_PURPOSE_INVALID' || detail === 'MODEL_CHAT_PURPOSE_REQUIRED')
    return detail.startsWith('PLUGIN_') ? pluginErrorText(detail) : '请检查模型用途：聊天模型和媒体生成模型不能混用。'
  if (detail?.startsWith('MODEL_PROVIDER_NOT_FOUND:')) return '有模型引用了不存在的服务商，请为该模型重新选择服务商。'
  if (detail?.startsWith('PROVIDER_PROTOCOL_REQUIRED:')) return '有服务商未选择协议类型。'
  if (detail?.startsWith('DUPLICATE_MODEL_DISPLAY_NAME:')) return '模型显示名称重复，请使用不同名称。'
  if (detail?.startsWith('INVALID_MODEL_PRICING:')) return '模型价格配置无效，请检查货币代码和价格数值。'
  if (detail === 'SKILL_TRUSTED_ROOT_MUST_BE_ABSOLUTE') return '受信任技能目录必须使用绝对路径。'
  if (detail === 'INVALID_ENABLED_CAPABILITY_LIST') return '能力列表包含无效或重复项目。'
  if (detail === 'INVALID_SKILL_SELECTION') return '技能列表格式无效。'
  return '请检查当前分类中的必填项、格式和模型引用。'
}

export function SettingsPage({
  refreshFrontend,
  openWork,
  transport,
  canEditConfig,
  onClose,
  onOpenArchive,
  category,
  onCategoryChange,
  onDirtyChange,
}: {
  refreshFrontend?: () => void
  openWork?: (id: string) => void
  transport: PulseWebTransport
  canEditConfig: boolean
  onClose: () => void
  onOpenArchive?: () => void
  category?: string | undefined
  onCategoryChange?: (category?: string) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const dialogs = usePulseDialogs()
  const [localCategoryId, setCategoryId] = useState('appearance')
  const categoryId = onCategoryChange ? category ?? 'appearance' : localCategoryId
  const [envelope, setEnvelope] = useState<ConfigEnvelope>()
  const [draft, setDraft] = useState<JsonObject>()
  const [advancedText, setAdvancedText] = useState('')
  const [advancedError, setAdvancedError] = useState('')
  const [invalidServer, setInvalidServer] = useState<string>()
  const [requestError, setRequestError] = useState('')
  const [execPolicyValid, setExecPolicyValid] = useState(true)
  const [policyRevision, setPolicyRevision] = useState(0)
  const [policyLocalDirty, setPolicyLocalDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [providerWizard, setProviderWizard] = useState<{ providerId?: string }>()
  const [dirty, setDirty] = useState(false)
  const [voiceDirty, setVoiceDirty] = useState(false)
  const [globalPromptDraft, setGlobalPromptDraft] = useState('')
  const [localMobileDetail, setMobileDetail] = useState(false)
  const mobileDetail = onCategoryChange ? Boolean(category) : localMobileDetail
  const globalPromptChanged = Boolean(envelope) && globalPromptDraft !== (envelope?.globalPrompt?.prompt ?? '')
  const globalPromptTooLong = globalPromptDraft.length > MAX_GLOBAL_PROMPT_CHARS
  const formDirty = dirty || policyLocalDirty || voiceDirty || globalPromptChanged
  useEffect(() => {
    onDirtyChange?.(formDirty || Boolean(advancedError))
  }, [formDirty, advancedError, onDirtyChange])
  const contentEl = useRef<HTMLElement>(null)
  useEffect(() => {
    contentEl.current?.scrollTo({ top: 0 })
  }, [categoryId, mobileDetail])
  const [chatPreReply, setChatPreReply] = useState(readChatPreReply)
  const [followupBehavior, setFollowupBehavior] = useState(readFollowupBehavior)
  const [appearance, setAppearance] = useState(() => {
    try {
      return { ...defaultAppearance, ...JSON.parse(localStorage.getItem('pulse-web-appearance') ?? '{}') }
    } catch {
      return defaultAppearance
    }
  })
  const selectedCategory = categories.find((item) => item.id === categoryId) ?? categories[0]!

  const load = async () => {
    setRequestError('')
    setInvalidServer(undefined)
    if (!canEditConfig) return
    try {
      const value = await apiJson<ConfigEnvelope>(transport, '/api/config')
      setAdvancedError('')
      setEnvelope(value)
      setDraft(value.config)
      setGlobalPromptDraft(value.globalPrompt?.prompt ?? '')
      setAdvancedText(JSON.stringify(value.config, null, 2))
      setDirty(false)
      setExecPolicyValid(execPolicyDraftValid(value.config))
      setPolicyRevision((revision) => revision + 1)
    } catch (error) {
      setRequestError(
        error instanceof ApiError && error.status === 403
          ? '只有本机管理会话可以读取完整配置。'
          : '配置暂时无法加载，请检查本机 Pulse 连接。'
      )
    }
  }
  useEffect(() => {
    void load()
  }, [canEditConfig, transport])
  useEffect(() => {
    const listener = (event: BeforeUnloadEvent) => {
      if (formDirty) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', listener)
    return () => window.removeEventListener('beforeunload', listener)
  }, [formDirty])

  const configChanged = (next: JsonObject) => {
    setDraft(next)
    setAdvancedText(JSON.stringify(next, null, 2))
    setAdvancedError('')
    setDirty(!deepEqual(next, envelope?.config))
  }

  const changedPaths = useMemo(() => {
    if (!envelope || !draft) return []
    return [...new Set([...Object.keys(envelope.config), ...Object.keys(draft)])].filter(
      (key) => !deepEqual(envelope.config[key], draft[key])
    )
  }, [envelope, draft])

  const confirmPluginDisable = async (next: JsonObject): Promise<Record<string, 'cancel' | 'finish'> | undefined> => {
    const filePlugins = asObject(envelope?.config.builtinPlugins),
      hostPlugins = asObject(envelope?.host?.builtinPlugins),
      plugins = asObject(next.builtinPlugins)
    const networkOn = effectiveNetwork(
      typeof next.allowNetwork === 'boolean' ? next.allowNetwork : envelope?.host?.allowNetwork,
      envelope?.launchNetwork?.override
    )
    const turnedOn = (source: JsonObject, id: string, explicit: boolean) => {
      const entry = asObject(explicit ? source[id] : hostPlugins[id])
      return id === 'web_search' ? entry.enabled !== false : entry.enabled === true
    }
    const ids = Object.keys(pluginTitles).filter(
      (id) =>
        turnedOn(filePlugins, id, Object.hasOwn(filePlugins, id)) &&
        (!networkOn || !turnedOn(plugins, id, Object.hasOwn(plugins, id)))
    )
    if (!ids.length) return {}
    const { jobs } = await apiJson<{ jobs: Array<{ pluginId: string; state: string }> }>(transport, '/api/builtin-plugins/jobs')
    const running = jobs.filter((job) => ids.includes(job.pluginId) && ['running', 'submitting', 'unknown'].includes(job.state))
    if (!running.length) return {}
    const decision = await dialogs.pluginDisable(running.length)
    if (!decision) return undefined
    return Object.fromEntries(ids.map((id) => [id, decision]))
  }
  // Re-read only the host's effective model. Never replace a newer draft with the result.
  const refreshActive = async (version: string) => {
    const latest = await apiJson<ConfigEnvelope>(transport, '/api/config').catch(() => undefined)
    setEnvelope((current) => {
      if (!current || current.version !== version) return current
      const { active, ...previous } = current
      return latest?.version === version && latest.active
        ? { ...current, active: latest.active, sources: latest.sources, environment: latest.environment }
        : previous
    })
  }
  const save = async () => {
    if (
      !envelope ||
      !draft ||
      advancedError ||
      policyLocalDirty ||
      saving ||
      globalPromptTooLong ||
      !execPolicyValid ||
      !execPolicyDraftValid(draft)
    )
      return
    setSaving(true)
    setRequestError('')
    setInvalidServer(undefined)
    try {
      if (
        envelope.features?.routeReasoningEffort !== true &&
        Object.values(asObject(draft.taskRouting)).some(
          (route) => Array.isArray(route) && route.some((entry) => typeof entry === 'object' && entry !== null)
        )
      ) {
        throw new Error('升级后台后可保存包含思考深度的模型路由。')
      }
      const validation = await apiJson<{ valid: boolean; restartRequired: string[] }>(
        transport,
        '/api/config/validate',
        jsonRequest('POST', { config: draft })
      )
      if (!validation.valid) throw new Error('配置校验未通过。')
      const pluginDisableDecisions = await confirmPluginDisable(draft)
      if (!pluginDisableDecisions) return
      const result = await apiJson<{
        ok: boolean
        path: string
        version: string
        applied: boolean
        restartRequired: string[]
        cancellationWarnings?: string[]
        config: JsonObject
        host?: HostPluginSurface
        globalPrompt?: GlobalPromptState
      }>(
        transport,
        '/api/config',
        jsonRequest('PUT', {
          version: envelope.version,
          config: draft,
          pluginDisableDecisions,
          ...(globalPromptChanged && envelope.globalPrompt
            ? { globalPrompt: globalPromptDraft, globalPromptVersion: envelope.globalPrompt.version }
            : {}),
        })
      )
      setEnvelope((current) => {
        if (!current) return current
        const host = result.host ?? current.host
        return {
          ...current,
          path: result.path,
          version: result.version,
          config: result.config,
          ...(result.globalPrompt ? { globalPrompt: result.globalPrompt } : {}),
          ...(host ? { host } : {}),
          backupAvailable: true,
        }
      })
      setDraft(result.config)
      setGlobalPromptDraft(result.globalPrompt?.prompt ?? globalPromptDraft)
      setAdvancedText(JSON.stringify(result.config, null, 2))
      setDirty(false)
      setExecPolicyValid(execPolicyDraftValid(result.config))
      setPolicyRevision((revision) => revision + 1)
      if (changedPaths.some((key) => ['providers', 'models', 'activeModel', 'assistantModel'].includes(key)))
        void refreshActive(result.version)
      const status = result.cancellationWarnings?.length
        ? '配置已保存，后续调用已禁用；部分在途请求未能发送停止信号，请检查生成任务状态。'
        : result.restartRequired.length
        ? `已保存；${result.restartRequired.join('、')}将在重启后生效。`
        : result.applied
        ? '已保存；插件配置从下一次工具调用生效。'
        : '已保存；配置将在服务重启后生效。'
      window.dispatchEvent(new CustomEvent('pulse-toast', { detail: status }))
    } catch (error) {
      const message =
        error instanceof ApiError && error.status === 409
          ? error.detail === 'PLUGIN_ACTIVE_JOBS'
            ? '保存时新增了在途生成请求，请再次保存并选择处理方式。'
            : error.detail === 'GLOBAL_PROMPT_CONFLICT'
            ? '全局提示词已被其他窗口修改，本次未保存任何内容。请重新加载后再编辑。'
            : '配置文件已被外部修改。为避免覆盖新内容，请重新加载后再编辑。'
          : error instanceof ApiError &&
            error.status === 500 &&
            ['GLOBAL_PROMPT_WRITE_FAILED', 'CONFIG_SAVE_PARTIAL_GLOBAL_PROMPT'].includes(error.detail ?? '')
          ? error.detail === 'GLOBAL_PROMPT_WRITE_FAILED'
            ? '全局提示词写入失败，本次未保存任何内容。'
            : '配置保存失败且全局提示词未能还原，请重新加载并检查全局提示词。'
          : error instanceof ApiError && error.status === 400
          ? `配置校验未通过：${describeValidationError(error.detail)}`
          : error instanceof Error
          ? error.message
          : '保存失败；原文件保持不变。'
      setRequestError(message)
      if (error instanceof ApiError && error.status === 400) {
        const code = error.detail ?? ''
        const route = code.split(':').find((x) => ['reason', 'plan', 'merge', 'verify', 'vision'].includes(x))
        if (/ROUTE/.test(code)) void selectCategory('routing', route)
        else if (/MCP/.test(code)) {
          setInvalidServer(code.split(':')[1])
          void selectCategory('mcp', 'servers')
        } else if (/APPROVAL|EXEC_POLICY/.test(code))
          void selectCategory('approval', code.includes('EXEC_POLICY') ? 'policy' : 'review')
        else if (/GLOBAL_PROMPT/.test(code)) void selectCategory('instructions', 'global')
        else if (/PLUGIN|WEB_SEARCH/.test(code))
          void selectCategory(
            'builtin-plugins',
            code.startsWith('WEB_SEARCH_') ? 'web_search' : Object.keys(pluginTitles).find((id) => code.includes(id))
          )
        else if (/JARVIS/.test(code)) void selectCategory('jarvis', 'connection')
        else if (/MODEL|PROVIDER/.test(code)) void selectCategory('models', 'providers')
        else if (/SKILL/.test(code)) void selectCategory('tools', 'roots')
      }
    } finally {
      setSaving(false)
    }
  }
  const restore = async () => {
    if (!envelope || !(await dialogs.confirm('用上一份备份替换当前配置？'))) return
    setSaving(true)
    try {
      let pluginDisableDecisions: Record<string, 'cancel' | 'finish'> = {}
      let result: { version: string; config: JsonObject; host?: HostPluginSurface; cancellationWarnings?: string[] }
      try {
        result = await apiJson(transport, '/api/config/restore', jsonRequest('POST', { version: envelope.version }))
      } catch (error) {
        if (!(error instanceof ApiError) || error.detail !== 'PLUGIN_ACTIVE_JOBS') throw error
        const { jobs } = await apiJson<{ jobs: Array<{ state: string }> }>(transport, '/api/builtin-plugins/jobs')
        const decision = await dialogs.pluginDisable(
          jobs.filter((job) => ['running', 'submitting', 'unknown'].includes(job.state)).length
        )
        if (!decision) return
        pluginDisableDecisions = Object.fromEntries(Object.keys(pluginTitles).map((id) => [id, decision]))
        result = await apiJson(
          transport,
          '/api/config/restore',
          jsonRequest('POST', { version: envelope.version, pluginDisableDecisions })
        )
      }
      setEnvelope((current) => {
        if (!current) return current
        const host = result.host ?? current.host
        return { ...current, version: result.version, config: result.config, ...(host ? { host } : {}), backupAvailable: true }
      })
      void refreshActive(result.version)
      setDraft(result.config)
      setAdvancedText(JSON.stringify(result.config, null, 2))
      setDirty(false)
      setExecPolicyValid(execPolicyDraftValid(result.config))
      setPolicyRevision((revision) => revision + 1)
      window.dispatchEvent(
        new CustomEvent('pulse-toast', {
          detail: result.cancellationWarnings?.length
            ? '已恢复备份配置；部分在途请求未能发送停止信号，请检查生成任务状态。'
            : '已恢复备份配置。',
        })
      )
    } catch (error) {
      setRequestError(
        error instanceof ApiError && error.status === 409
          ? '配置已被外部修改，请重新加载后再恢复。'
          : '备份无法恢复；当前配置保持不变。'
      )
    } finally {
      setSaving(false)
    }
  }
  const cancelChanges = async () => {
    if (formDirty && !(await dialogs.confirm('放弃所有未保存修改？'))) return
    setRequestError('')
    setInvalidServer(undefined)
    if (envelope) {
      setDraft(envelope.config)
      setGlobalPromptDraft(envelope.globalPrompt?.prompt ?? '')
      setAdvancedText(JSON.stringify(envelope.config, null, 2))
      setAdvancedError('')
      setDirty(false)
      setPolicyLocalDirty(false)
      setExecPolicyValid(execPolicyDraftValid(envelope.config))
      setPolicyRevision((revision) => revision + 1)
    }
  }

  const shared = selectedCategory.paths.length > 0 || categoryId === 'advanced'
  const [destination, setDestination] = useState<Destination>()
  const selectCategory = async (id: string, target?: string) => {
    if (voiceDirty && categoryId === 'voice' && id !== categoryId) {
      if (!(await dialogs.confirm('放弃未保存的语音设置？'))) return
      setVoiceDirty(false)
    }
    setDestination({ id, ...(target && { target }) })
    if (onCategoryChange) {
      if (id !== category) onCategoryChange(id)
    } else {
      setCategoryId(id)
      setMobileDetail(true)
    }
  }
  useEffect(() => {
    const root = contentEl.current
    if (!root || destination?.id !== categoryId) return
    const target = destination.target
    const reveal = () => {
      const el = target
        ? root.querySelector<HTMLElement>('[data-setting="' + target + '"], #' + target)
        : root.querySelector<HTMLElement>('h1')
      if (!el) return false
      if (target === 'providers') {
        const provider = el.querySelector<HTMLDetailsElement>('details')
        if (provider) provider.open = true
      }
      if (target === 'voice-service') {
        const service = el.querySelector<HTMLDetailsElement>('details')
        if (service) service.open = true
      }
      for (let node: HTMLElement | null = el; node; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement) node.open = true
      }
      const focus = el.querySelector<HTMLElement>(':scope > summary') ?? el
      if (focus.tagName !== 'SUMMARY') focus.tabIndex = -1
      focus.focus({ preventScroll: true })
      el.scrollIntoView?.({ block: 'nearest' })
      setDestination(undefined)
      return true
    }
    if (reveal()) return
    const observer = new MutationObserver(() => {
      if (reveal()) observer.disconnect()
    })
    observer.observe(root, { subtree: true, childList: true })
    return () => observer.disconnect()
  }, [destination, categoryId, mobileDetail])
  const problem = advancedError
    ? 'JSON 格式错误'
    : globalPromptTooLong
    ? '全局提示词超长'
    : policyLocalDirty || !execPolicyValid || !execPolicyDraftValid(draft)
    ? '命令授权规则无效'
    : ''
  const changes = [
    ...changedPaths.map((key) => {
      const label = Object.hasOwn(configLabels, key) ? configLabels[key]! : key
      if (!['maxTurns', 'maxRuntimeMs', 'autoCompactPercent', 'allowNetwork', 'qualityReviewEnabled'].includes(key)) return label
      const display = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? '开启' : '关闭') : '默认')
      return label + ' ' + display(envelope?.config[key]) + ' → ' + display(draft?.[key])
    }),
    ...(globalPromptChanged ? ['全局提示词'] : []),
  ]

  const setAppearanceValue = (key: string, value: string) => {
    const next = { ...appearance, [key]: value }
    try {
      localStorage.setItem('pulse-web-appearance', JSON.stringify(next))
      setAppearance(next)
    } catch {
      setRequestError('设置未保存，请检查浏览器存储权限。')
      return
    }
    document.documentElement.dataset.theme = next.theme
    document.documentElement.dataset.interfaceScale = next.interfaceScale
    document.documentElement.dataset.codeScale = next.codeScale
  }
  useEffect(() => {
    document.documentElement.dataset.theme = appearance.theme
    document.documentElement.dataset.interfaceScale = appearance.interfaceScale
    document.documentElement.dataset.codeScale = appearance.codeScale
  }, [appearance])

  return (
    <main className={`settings-shell ${mobileDetail ? 'settings-mobile-detail' : ''}`}>
      <aside className="settings-nav">
        <div className="settings-nav-header">
          <PulseButton
            className="icon-button"
            onClick={async () => {
              if (!onDirtyChange && formDirty && !(await dialogs.confirm('放弃未保存修改并返回聊天？'))) return
              onClose()
            }}
            aria-label="返回聊天"
          >
            <Icon name="back" />
          </PulseButton>
          <strong>设置</strong>
        </div>
        <SettingsNavigation
          categories={categories}
          current={categoryId}
          dirty={dirty || globalPromptChanged || policyLocalDirty}
          voiceDirty={voiceDirty}
          canManage={canEditConfig}
          select={({ id, target }) => void selectCategory(id, target)}
        />
      </aside>
      <section className="settings-content" ref={contentEl}>
        <header className="settings-content-header">
          <PulseButton
            className="settings-back"
            onClick={() => {
              if (onCategoryChange) onCategoryChange()
              else setMobileDetail(false)
            }}
          >
            <Icon name="back" /> 分类
          </PulseButton>
          <div>
            <h1>{selectedCategory.label}</h1>
            <p>{selectedCategory.description}</p>
          </div>
          <PulseButton
            className="icon-button settings-close"
            onClick={async () => {
              if (!onDirtyChange && formDirty && !(await dialogs.confirm('放弃未保存修改并返回聊天？'))) return
              onClose()
            }}
            aria-label="返回聊天"
          >
            <Icon name="close" />
          </PulseButton>
        </header>
        {categoryId !== 'device-use' &&
          categoryId !== 'voice' &&
          categoryId !== 'updates' &&
          categoryId !== 'desktop' &&
          categoryId !== 'devices' &&
          requestError && (
            <div className="settings-alert" role="alert">
              {requestError}
              {(requestError.includes('外部修改') || requestError.includes('其他窗口修改')) && (
                <PulseButton
                  onClick={async () => {
                    if (!formDirty || (await dialogs.confirm('重新加载会放弃当前配置草稿，确定继续？'))) void load()
                  }}
                >
                  重新加载
                </PulseButton>
              )}
            </div>
          )}
        {categoryId === 'device-use' && <DeviceUseSettings transport={transport} canManage={canEditConfig} />}
        {/* A history change can bypass the category button. Keep the independent voice draft, without polling or playing audio. */}
        {(categoryId === 'voice' || (voiceDirty && canEditConfig)) && (
          <VoiceSettings
            active={categoryId === 'voice'}
            destination={categoryId === 'voice' ? destination : undefined}
            transport={transport}
            canManage={canEditConfig}
            onDirtyChange={setVoiceDirty}
          />
        )}
        {categoryId === 'updates' && (
          <UpdateSettings refresh={refreshFrontend} openWork={openWork} transport={transport} canManage={canEditConfig} />
        )}
        {categoryId === 'desktop' &&
          (canEditConfig && window.pulseDesktop?.installation ? (
            <DesktopEnvironment transport={transport} onConfigureModels={() => selectCategory('models')} />
          ) : (
            <div className="settings-card">请在 Electron 客户端中查看和修复桌面环境。</div>
          ))}
        {categoryId === 'devices' && <DeviceManagement transport={transport} localAdmin={canEditConfig} />}
        {categoryId === 'messages' && (
          <div className="sc-stack">
            <SettingsSection title="聊天" id="reply">
              <SettingsRow label="聊天预回复" description="需要等待时，先简短回应，再发送完整答案。">
                <Switch
                  aria-label="聊天预回复"
                  checked={chatPreReply}
                  onChange={(enabled) => {
                    try {
                      saveChatPreReply(enabled)
                      setChatPreReply(enabled)
                    } catch {
                      setRequestError('设置未保存，请检查浏览器存储权限。')
                    }
                  }}
                />
              </SettingsRow>
            </SettingsSection>
            <SettingsSection title="任务执行时发送消息" id="followup">
              <ChoiceRows
                name="任务执行时发送消息"
                value={followupBehavior}
                options={[
                  ['queue', '加入队列', '例如补充下一项任务，等当前任务完成后逐条发送。'],
                  ['immediate', '立即发送', '例如修正当前要求，优先交给主线程，由模型判断如何处理。'],
                ]}
                onChange={(value) => {
                  try {
                    const next = value === 'immediate' ? 'immediate' : 'queue'
                    saveFollowupBehavior(next)
                    setFollowupBehavior(next)
                  } catch {
                    setRequestError('设置未保存，请检查浏览器存储权限。')
                  }
                }}
              />
            </SettingsSection>
            <small>提问和审批的回答仍单独提交。</small>
          </div>
        )}
        {categoryId === 'appearance' && <AppearancePreferences appearance={appearance} set={setAppearanceValue} />}
        {categoryId === 'archive' && (
          <SettingsSection id="archive" title="对话管理">
            <SettingsRow label="归档对话" description="可恢复到原项目，永久删除后无法撤销。">
              <PulseButton className="settings-primary" onClick={onOpenArchive}>
                打开归档对话
              </PulseButton>
            </SettingsRow>
          </SettingsSection>
        )}
        {shared && !canEditConfig && (
          <SettingsNotice>完整后台配置只在本机管理页开放。手机仍可更改外观并管理归档对话。</SettingsNotice>
        )}
        {shared && canEditConfig && (
          <>
            {categoryId === 'advanced' ? (
              <div className="settings-card advanced-editor">
                <SettingsOverview
                  icon="code"
                  title={advancedError ? 'JSON 格式错误' : draft ? 'JSON 格式有效' : '正在读取…'}
                  detail={<code>{envelope?.path}</code>}
                />
                <SettingsSection title="配置文件" id="json">
                  <div className="sc-body">
                    <p>
                      API Key 使用本机独立凭据或环境变量提供。已保存的 Jarvis 与 MCP
                      环境变量以“保留已保存值”显示；替换为新值或删除对应字段即可修改。
                    </p>
                    <PulseTextArea
                      disabled={!draft || saving || policyLocalDirty}
                      aria-label="完整配置 JSON"
                      spellCheck={false}
                      value={advancedText}
                      onChange={(event) => {
                        const text = event.target.value
                        setAdvancedText(text)
                        try {
                          const parsed = JSON.parse(text) as unknown
                          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                            throw new Error('顶层必须是 JSON 对象')
                          setDraft(parsed as JsonObject)
                          setAdvancedError('')
                          setExecPolicyValid(execPolicyDraftValid(parsed))
                          setDirty(!deepEqual(parsed, envelope?.config))
                        } catch (error) {
                          setDirty(true)
                          const pos = Number(/position (\d+)/.exec(String(error))?.[1] ?? text.length)
                          const lines = text.slice(0, pos).split('\n')
                          setAdvancedError(
                            error instanceof SyntaxError
                              ? 'JSON 格式错误，请检查第 ' + lines.length + ' 行，第 ' + (lines.at(-1)!.length + 1) + ' 列附近。'
                              : '顶层必须是 JSON 对象'
                          )
                        }
                      }}
                    />
                    {advancedError && (
                      <p role="alert" className="settings-error">
                        {advancedError}
                      </p>
                    )}
                    <PulseButton
                      disabled={!draft || !!advancedError || saving}
                      onClick={() => {
                        setAdvancedText(JSON.stringify(draft ?? {}, null, 2))
                        setAdvancedError('')
                        setDirty(!deepEqual(draft, envelope?.config))
                      }}
                    >
                      格式化草稿
                    </PulseButton>
                  </div>
                </SettingsSection>
                <SettingsSection title="变更与备份" id="backup">
                  <SettingsDisclosure label="变更预览" caption={changes.length + ' 项'}>
                    {changes.join('、') || '暂无变更'}
                  </SettingsDisclosure>
                  <SettingsRow label="上一份备份" description={envelope?.backupAvailable ? '恢复会替换当前配置。' : '暂无备份'}>
                    <PulseButton disabled={!envelope?.backupAvailable || saving || formDirty} onClick={() => void restore()}>
                      恢复上一份备份
                    </PulseButton>
                  </SettingsRow>
                </SettingsSection>
              </div>
            ) : advancedError ? (
              <SettingsNotice>请先修复高级配置中的 JSON 格式错误或取消修改。</SettingsNotice>
            ) : (
              <div className="settings-card sc-stack" inert={saving}>
                {categoryId === 'models' && draft && (
                  <SettingsOverview
                    icon="server"
                    title={envelope?.active?.model || '尚无生效模型信息'}
                    detail={
                      <>
                        当前生效模型 · {envelope?.active?.provider || '未提供服务商'}
                        <br />
                        来源覆盖：{Object.keys(envelope?.sources ?? {}).join('、') || '未检测到环境覆盖'}
                      </>
                    }
                  />
                )}
                {draft && categoryId === 'models' ? (
                  <ModelsEditor
                    transport={transport}
                    config={draft}
                    envStatus={envelope?.environment ?? {}}
                    onChange={configChanged}
                    onboardingBlocked={formDirty || saving}
                    onConnect={(providerId) => setProviderWizard(providerId ? { providerId } : {})}
                  />
                ) : draft && categoryId === 'routing' ? (
                  <RoutingEditor
                    config={draft}
                    onChange={configChanged}
                    reasoningEnabled={envelope?.features?.routeReasoningEffort === true}
                  />
                ) : draft && categoryId === 'mcp' ? (
                  <McpEditor invalidServer={invalidServer} config={draft} onChange={configChanged} />
                ) : draft && categoryId === 'tools' ? (
                  <>
                    <div data-setting="skills">
                      <SkillManager
                        transport={transport}
                        configVersion={envelope?.version}
                        blocked={formDirty || saving}
                        onChanged={load}
                      />
                    </div>
                    <ToolsEditor config={draft} onChange={configChanged} />
                  </>
                ) : draft && categoryId === 'builtin-plugins' ? (
                  <BuiltinPlugins
                    config={draft}
                    onChange={configChanged}
                    transport={transport}
                    dirty={formDirty || saving}
                    networkOverride={envelope?.launchNetwork?.override ?? null}
                    host={envelope?.host ?? null}
                  />
                ) : draft && categoryId === 'network' ? (
                  <NetworkEditor
                    saved={envelope?.config.allowNetwork}
                    config={draft}
                    onChange={configChanged}
                    networkOverride={envelope?.launchNetwork?.override ?? null}
                    inheritedNetwork={envelope?.host?.allowNetwork === true}
                    networkSource={envelope?.host?.allowNetworkSource ?? null}
                  />
                ) : draft && categoryId === 'instructions' ? (
                  <InstructionsEditor
                    config={draft}
                    onChange={configChanged}
                    savedSystem={envelope?.config.systemPrompt}
                    globalPrompt={globalPromptDraft}
                    globalPromptConfigured={envelope?.globalPrompt?.configured === true}
                    globalPromptChanged={globalPromptChanged}
                    globalPromptTooLong={globalPromptTooLong}
                    onGlobalPromptChange={setGlobalPromptDraft}
                  />
                ) : draft && ['front', 'approval', 'jarvis', 'runtime'].includes(categoryId) ? (
                  <FeatureEditor category={categoryId} config={draft} onChange={configChanged} />
                ) : null}
                <PulseDisclosure className="settings-config-info" label="配置与保存说明">
                  <div className="settings-meta">
                    <strong>配置文件</strong>
                    <code>{envelope?.path ?? '正在读取…'}</code>
                    <span>修改保存在同一份草稿中。一般设置用于新任务；内置插件从下一次工具调用生效，已提交请求保留原配置。</span>
                  </div>
                </PulseDisclosure>
              </div>
            )}
          </>
        )}
        {canEditConfig && draft && ((categoryId === 'approval' && !advancedError) || policyLocalDirty) && (
          <div inert={saving} hidden={categoryId !== 'approval' || Boolean(advancedError)} className="sc-policy">
            <SettingsDisclosure id="policy" label="命令授权" caption={(asObject(draft.execPolicy).rules?.length ?? 0) + ' 条规则'}>
              <ExecPolicyEditor
                config={draft}
                revision={policyRevision}
                onChange={configChanged}
                transport={transport}
                onValidityChange={setExecPolicyValid}
                onLocalDraftChange={setPolicyLocalDirty}
              />
            </SettingsDisclosure>
          </div>
        )}
        {canEditConfig && draft && categoryId !== 'voice' && (dirty || globalPromptChanged || policyLocalDirty) && (
          <SettingsSaveBar
            changes={changes}
            saving={saving}
            problem={problem}
            locate={() =>
              void (advancedError
                ? selectCategory('advanced', 'json')
                : globalPromptTooLong
                ? selectCategory('instructions', 'global')
                : selectCategory('approval', 'policy'))
            }
            invalid={Boolean(problem) || (!dirty && !globalPromptChanged)}
            save={() => void save()}
            cancel={cancelChanges}
          />
        )}
      </section>
      {providerWizard && envelope && draft && (
        <ProviderWizard
          transport={transport}
          version={envelope.version}
          config={draft}
          {...providerWizard}
          onClose={() => setProviderWizard(undefined)}
          onConnected={load}
        />
      )}
    </main>
  )
}
