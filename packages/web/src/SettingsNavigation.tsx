import { useRef, useState, type ComponentProps } from 'react'
import { Icon } from './Icon.js'
import { PulseButton, PulseInput } from './PulseControls.js'
import { SettingsEmpty } from './SettingsKit.js'
import type { settingsCategories } from './routing.js'

type Id = (typeof settingsCategories)[number]
export type Destination = { id: string; target?: string }
const groups: [string, Id[]][] = [
  ['通用', ['appearance', 'messages', 'voice', 'archive']],
  ['模型', ['models', 'routing', 'front']],
  ['能力与扩展', ['tools', 'builtin-plugins', 'mcp', 'jarvis', 'instructions']],
  ['安全与设备', ['approval', 'network', 'devices', 'device-use']],
  ['系统', ['runtime', 'desktop', 'updates', 'advanced']],
]
const icons: Record<Id, ComponentProps<typeof Icon>['name']> = {
  appearance: 'palette',
  messages: 'message',
  voice: 'microphone',
  archive: 'archive',
  models: 'server',
  routing: 'routes',
  front: 'activity',
  tools: 'tool',
  'builtin-plugins': 'plugin',
  mcp: 'code',
  jarvis: 'spark',
  instructions: 'file',
  approval: 'shield',
  network: 'web',
  devices: 'mobile',
  'device-use': 'control',
  runtime: 'folder',
  desktop: 'desktop',
  updates: 'download',
  advanced: 'settings',
}
// Search static labels only. Never build this index from the configuration or rendered page text.
const fields: Record<Id, Record<string, string>> = {
  appearance: { theme: '主题 浅色 深色 跟随系统', scale: '界面字号 代码字号 文字大小' },
  messages: { reply: '聊天预回复', followup: '任务执行时发送消息 加入队列 立即发送' },
  voice: {
    'voice-wake': '名字唤醒 助手名字 麦克风',
    'voice-print': '主人声纹 录入 声纹验证',
    'voice-service': '语音识别 语音合成 自动播报 ASR TTS API Key',
  },
  archive: { archive: '恢复归档 永久删除 历史对话' },
  models: {
    defaults: '默认模型 工作模型 助理聊天模型',
    providers: '服务商 API Key 密钥 环境变量 上下文长度 输出上限 价格 协议 服务地址',
  },
  routing: { reason: '推理 思考深度 首选 回退顺序', plan: '规划', merge: '汇总', verify: '验收', vision: '视觉执行 图像' },
  front: { front: '预回复模型 超时时间' },
  tools: {
    skills: '技能市场 已安装',
    capabilities: '工具能力 PDF 电子表格 浏览器 电脑',
    browser: '浏览器连接模式 桌面路径',
    roots: '技能选择 受信任的技能目录',
  },
  'builtin-plugins': {
    web_search: '网页搜索 搜索服务地址 Bearer Token',
    image_gen: '图片生成 图片服务地址 API Key',
    video_gen: '视频生成 视频服务地址 API Key',
    audio_gen: '音频生成 语音 音乐 音效 API Key',
    jobs: '生成任务',
  },
  mcp: { servers: 'MCP 服务 启动命令 工作目录 参数 环境变量 工具权限' },
  jarvis: { memory: '上下文预算 记忆 记录重要变化', connection: '服务地址 访问令牌 远程连接 Token' },
  instructions: { global: '全局提示词 Global Instructions', system: '系统指令 系统提示词', file: '指令文件路径' },
  approval: {
    mode: '全局审批模式 人工审核 自动审核 只读',
    quality: '任务质量复核',
    review: '审批复核模型 超时',
    policy: '命令授权 白名单 匹配规则 受信程序路径 命令策略测试器',
  },
  network: { network: '允许网络访问 联网', hosts: '允许访问的主机 白名单 域名' },
  devices: { paired: '连接手机 H5 二维码 已授权设备 撤销授权' },
  'device-use': { gateway: '网关 Home Assistant 模拟器', grants: '控制授权 灯具 亮度', evidence: '命令与结果证据 未决命令' },
  runtime: { directories: '工作目录 数据目录', limits: '最大执行轮数 单次运行时限', compression: '上下文管理 自动压缩阈值' },
  desktop: { paths: 'CLI 后台服务 运行环境 配置目录 数据目录', repair: '检查修复 重启后台 启动诊断' },
  updates: { versions: '组件版本 内部模块 运行环境', diagnostics: '更新诊断 任务恢复', updates: '自动更新 安装 下载 回退' },
  advanced: { json: '完整配置 JSON 校验 格式化草稿', backup: '备份恢复 变更预览' },
}

export function SettingsNavigation({
  categories,
  current,
  dirty,
  voiceDirty,
  canManage,
  select,
}: {
  categories: { id: string; label: string; description: string }[]
  current: string
  dirty: boolean
  voiceDirty: boolean
  canManage: boolean
  select: (destination: Destination) => void
}) {
  const nav = useRef<HTMLElement>(null)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const results = groups.map(([group, ids]) => {
    const matches = ids.flatMap((id) => {
      if (id === 'desktop' && (!canManage || !window.pulseDesktop?.installation)) return []
      const item = categories.find((c) => c.id === id)!
      const terms = Object.entries(fields[id]).filter(([, label]) => needle && label.toLowerCase().includes(needle))
      const hits = terms.length
        ? terms
        : (group + ' ' + item.label + ' ' + item.description).toLowerCase().includes(needle)
        ? [['', '']]
        : []
      return hits.map(([target, label]) => (
        <PulseButton
          key={id + target}
          className={current === id ? 'active' : ''}
          aria-current={current === id ? 'page' : undefined}
          onClick={() => select({ id, ...(target && { target }) })}
        >
          <Icon name={icons[id]} size={16} />
          <span>
            {item.label}
            {label && <small>{label}</small>}
          </span>
          {((id === 'advanced' && dirty) || (id === 'voice' && voiceDirty)) && <i title="有未保存的修改" />}
        </PulseButton>
      ))
    })
    return matches.length ? (
      <div key={group} className="sc-group">
        <h2>{group}</h2>
        {matches}
      </div>
    ) : null
  })
  return (
    <>
      <PulseInput
        className="sc-search"
        aria-label="搜索设置"
        placeholder="搜索设置"
        allowClear
        prefix={<Icon name="search" size={15} />}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && query) {
            e.stopPropagation()
            setQuery('')
          }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing)
            nav.current?.querySelector<HTMLButtonElement>('.sc-group button')?.click()
        }}
      />
      <nav ref={nav} aria-label="设置分类">
        {results.some(Boolean) ? results : <SettingsEmpty>没有匹配的设置</SettingsEmpty>}
      </nav>
    </>
  )
}
