// Generated from CHANGELOG.md and CHANGELOG.en.md by scripts/release/sync-cli-highlights.mjs. Do not edit manually.
export const releaseHighlights: Record<string, Array<{ zh: string; en: string }>> = {
  "0.14.0": [
    {
      "zh": "设置中心支持按名称和关键词查找选项，软件更新页集中显示各组件的兼容版本、更新进度和回退操作。",
      "en": "Search settings by name or keyword and see compatible component versions, progress and rollback actions in Software Update."
    },
    {
      "zh": "新增连续语音对话、实时字幕与打断播报，支持为已配对设备单独授权听写。",
      "en": "Start continuous voice conversations with live captions and interruptible playback, and grant dictation access to individual paired devices."
    },
    {
      "zh": "工作任务可按需查询项目结构、依赖和影响范围，分页检索大型目录，并在任务用量中查看各阶段的缓存读取和估算费用。",
      "en": "Explore project structure, dependencies and affected files on demand, page through large searches and inspect cache reads and estimated costs by task phase."
    },
    {
      "zh": "改进补充要求、跨阶段交接、任务恢复和独立复核，减少重复规划，保留交付结论及未验证事项。",
      "en": "Improve follow-up instructions, handoffs, recovery and independent review to reduce redundant planning and retain conclusions and outstanding checks."
    },
    {
      "zh": "改善模型请求的公共前缀复用及结构化输出兼容性，修复流式响应中空字段的处理。",
      "en": "Improve prompt prefix reuse and structured output compatibility, and handle null fields in streaming responses."
    },
    {
      "zh": "修复终端文本选择、文件差异展示和电子表格预览截断等问题。",
      "en": "Fix terminal text selection, file diff rendering and truncated spreadsheet previews."
    }
  ],
  "0.13.0": [
    {
      "zh": "桌面新增常驻托盘、未读通知、按住说话和可选本地语音识别与播报，并支持选择扬声器输出。",
      "en": "Add a resident desktop tray, unread notifications, hold-to-talk dictation, optional local speech recognition and synthesis, and speaker selection."
    },
    {
      "zh": "新增全局指令设置、可配置的任务质量检查和审批模型，保留已回答问题及后续消息。",
      "en": "Add global instructions, configurable task quality checks and approval models, and retain answered questions and follow-up messages."
    },
    {
      "zh": "新增带时区的日历定时任务，明确处理错过执行、夏令时和重启恢复，避免自动重放结果不确定的操作。",
      "en": "Add timezone-aware calendar schedules with explicit missed-run, daylight-saving and restart handling, without automatically replaying operations whose outcome is uncertain."
    },
    {
      "zh": "新增可选设备工具和场景模拟界面，以设备及动作授权、持久回执和状态核验约束控制；真实设备连接仍需用户单独配置。",
      "en": "Add optional device tools and a simulated scene interface with scoped device/action grants, durable receipts and state verification; real devices still require separate user setup."
    },
    {
      "zh": "项目可固定额外的只读文件夹；隔离开发胶囊可校验来源、保护文件历史，并实验性地在新建隔离运行实例之间切换。",
      "en": "Pin additional read-only project folders; verify isolated development capsules, protect file history, and experimentally switch between newly created isolated runtime instances."
    },
    {
      "zh": "加强跨进程任务准入、工作线程清理和启动所有权持久化，减少重复启动及中断后的状态歧义。",
      "en": "Harden cross-process task admission, worker cleanup and persisted startup ownership to reduce duplicate starts and ambiguous recovery state."
    },
    {
      "zh": "任务恢复保留原始检查、有效证据、审批边界和累计预算；上下文压缩与容量续接不丢失尚未完成的义务。",
      "en": "Retain original checks, valid evidence, approval boundaries and cumulative budgets during recovery; preserve unfinished obligations through history compaction and capacity continuation."
    },
    {
      "zh": "加固隔离工作区的合入锁、中断处理和内部数据保护，拒绝不兼容数据库的可写打开，并正确处理特殊文件名和额外目录边界。",
      "en": "Harden isolated-workspace merge locks, interruption handling and internal-data protection, reject writable opens of incompatible databases, and handle special filenames and additional-folder boundaries correctly."
    },
    {
      "zh": "修复更新启动器的校验与修复、开发环境组件重载、Windows 后台控制台及局域网聊天入口问题。",
      "en": "Fix update-launcher validation and repair, development-component reloads, Windows background consoles and LAN chat access."
    },
    {
      "zh": "改进语音播放的停止、恢复与回复关联，统一聊天、工作任务和通知中的终态显示。",
      "en": "Improve speech playback cancellation, recovery and reply correlation, and reconcile terminal states across chat, work tasks and notifications."
    }
  ],
  "0.12.0": [
    {
      "zh": "聊天模式使用简洁气泡和输入动画，可先发送简短回复，再给出详细答复。工作任务可通过聊天回报进度，等待确认时可直接在聊天中处理。",
      "en": "Chat uses simple message bubbles and a typing indicator, with an optional short reply before the full answer. Work tasks can report progress and receive decisions in chat."
    },
    {
      "zh": "供应商可设置默认上下文长度，模型可单独覆盖。模型路由的首选和回退候选可分别设置原生思考深度，任务恢复时保留启动时的选择。",
      "en": "Set a provider context-window default and override it per model. Choose native reasoning effort for each primary and fallback route candidate, with the choice retained when a task resumes."
    },
    {
      "zh": "支持立即安装后台更新，重启后自动恢复被更新中断的任务。异常终止的会话不再阻塞重启和更新。",
      "en": "Install backend updates immediately and automatically resume interrupted tasks on restart. Abnormally terminated sessions no longer block restarts or updates."
    },
    {
      "zh": "分离聊天与工作模式。修复重复置顶图标、规划状态位置和执行中补充消息的显示顺序。",
      "en": "Separate chat from work. Fix duplicate pin icons, planning-status alignment, and the order of updates after a follow-up message."
    },
    {
      "zh": "待发消息可预览图片并回到主输入框编辑，任务终止后可直接发送新消息。",
      "en": "Preview images in queued messages and return drafts to the main composer for editing. Send new messages directly after a work run ends."
    },
    {
      "zh": "整理任务验证前仍在运行的后台命令，减少因遗留进程导致的验证失败。",
      "en": "Settle background commands before task verification to reduce failures caused by lingering processes."
    },
    {
      "zh": "Windows 桌面使用与应用同色的沉浸式标题栏，保留系统窗口按钮，并为底部输入区和设置入口留出完整空间。",
      "en": "Use a theme-matched Windows title bar, retain native window controls, and leave room for the composer and Settings entry at the bottom."
    },
    {
      "zh": "提高深色主题开关的区分度，更新工作侧栏按钮图标，并统一输入框格式菜单及思考深度选中态。",
      "en": "Improve dark-theme switch contrast, clarify the work sidebar icon, and refine the composer formatting menu and reasoning selection state."
    }
  ],
  "0.11.3": [
    {
      "zh": "Windows 安装器改用原生进程检测，区分进程存在、未运行及检测错误，并保留配置与会话。",
      "en": "Use native Windows installer process detection, distinguish running, absent, and inspection-error states, and retain configuration and conversations."
    }
  ],
  "0.11.2": [
    {
      "zh": "新增本地 Office 文档读取与生成、PDF 分页渲染及受限图片读取，支持 PPTX、DOCX、XLSX 与相关产物预览。",
      "en": "Added local Office document reading and generation, paged PDF rendering, and bounded image reading, covering PPTX, DOCX, XLSX, and related artifact previews."
    },
    {
      "zh": "Jarvis 默认接入个人记忆检索和 observation，保留脱敏本地 outbox、稳定提交身份与旧会话协议恢复。",
      "en": "Use personal-memory retrieval and observations for Jarvis by default, retaining a redacted local outbox, stable submission identities, and recovery of legacy session protocols."
    },
    {
      "zh": "新增只读 LSP 定义、引用、符号与诊断工具，以及显式信任、版本绑定的命令型生命周期 Hook。",
      "en": "Added read-only LSP definitions, references, symbols, and diagnostics, plus explicitly trusted, version-bound command lifecycle hooks."
    },
    {
      "zh": "新增可选 Responses WebSocket 传输、连接复用和安全增量请求，以及 macOS、Linux 和 Windows Agent PTY 支持。",
      "en": "Added optional Responses WebSocket transport with connection reuse and safe incremental requests, plus Agent PTY support on macOS, Linux, and Windows."
    },
    {
      "zh": "支持记住有界命令放行规则、展示可搜索的放行列表，并在模型调用额度耗尽时由用户明确续增 256 次调用。",
      "en": "Remember bounded command grants, show them in a searchable list, and let users explicitly add another 256 model calls when the current allowance is exhausted."
    },
    {
      "zh": "新增宿主级网页搜索配置、媒体工具及任务管理；每轮任务结束后折叠公开过程，保留固定耗时、总结、产物和恢复入口。",
      "en": "Added host-level web-search settings, media tools, and job management; fold public progress after each task round while retaining fixed elapsed time, summaries, artifacts, and recovery actions."
    },
    {
      "zh": "改进任务上下文稳定性和提示缓存复用，并修复 Windows 安装时运行文件的保留。",
      "en": "Improve task context stability and prompt cache reuse, and preserve Windows runtime files during installation."
    },
    {
      "zh": "默认在用户选择的当前目录工作，不再自动创建 Git 工作区；同文件合批补丁在最新内容上重新定位，保留无关改动并拒绝歧义和冲突。",
      "en": "Work in the user-selected current directory by default without automatically creating a Git workspace; relocate batched same-file patches against current content, preserving unrelated edits and rejecting ambiguity or conflicts."
    },
    {
      "zh": "加固整文件写入、编辑日志和条件恢复，完整绑定会话、运行与 Effect 身份，保护已确认写入、原始字节和路径边界；修复 Windows 临时文件占用导致生成任务及 Hook 回执保存失败的问题，并避免原生同步操作后将已排队的数据回执误判为超时。",
      "en": "Harden whole-file writes, edit journals, and conditional recovery with complete conversation, run, and Effect ownership, protecting confirmed writes, original bytes, and path boundaries; fix generation-ticket and hook-receipt persistence failures caused by transient file sharing violations on Windows, and avoid timing out data acknowledgements already queued behind synchronous native work."
    },
    {
      "zh": "将 Windows 沙箱准备和清理移至宿主 I/O worker，避免卡住宿主；让交互程序就绪和新输出及时唤醒轮询，同时保留原有硬期限、取消和未知结果约束。",
      "en": "Move Windows sandbox preparation and cleanup to a host I/O worker to keep the host responsive; wake polls on interactive readiness and new output while retaining existing hard deadlines, cancellation, and unknown-result safeguards."
    },
    {
      "zh": "修复直接使用 Node 执行 Vitest 时缺少验收回执的问题，让同一套测试换启动器后的真实复验更新旧证据，同时保留失败检查和外部变更保护。",
      "en": "Record acceptance receipts when Vitest runs directly through Node, allowing an actual rerun of the same suite through another launcher to refresh old evidence while retaining failed-check and external-change protections."
    },
    {
      "zh": "降低自动审批卡片闪烁与重复打断，保留必要的人为授权；继续发送、停止、恢复和预算续额保持原有会话与检查点。",
      "en": "Reduce automatic-approval card flashes and repeated interruptions while retaining required human authorization; preserve conversations and checkpoints when sending follow-ups, stopping, recovering, or extending budgets."
    },
    {
      "zh": "修复会话置顶更新、失败回滚和列表去重；置顶会话使用独立可折叠区块，并统一中性色主题和圆润折叠箭头。",
      "en": "Fix conversation pin updates, failure rollback, and duplicate rows; give pinned conversations an independently collapsible section and unify neutral colors and rounded disclosure arrows."
    },
    {
      "zh": "修复 preview 桌面包的运行环境、版本及数据目录绑定，避免加载其他环境的后台或混用生产数据。",
      "en": "Fix preview desktop package bindings for runtime, version, and data directories to avoid loading another environment's backend or mixing production data."
    },
    {
      "zh": "发布检查复用经过哈希验证的构建产物；Windows 后端测试分配到四台独立标准虚拟机，并逐项核对完整覆盖与真实平台结果。",
      "en": "Release checks reuse hash-verified build outputs; Windows backend tests run on four independent standard virtual machines with complete coverage and native-platform result checks."
    }
  ],
  "0.11.1": [
    {
      "zh": "新增本地 Office 文档读取与生成、PDF 分页渲染及受限图片读取，支持 PPTX、DOCX、XLSX 与相关产物预览。",
      "en": "Added local Office document reading and generation, paged PDF rendering, and bounded image reading, covering PPTX, DOCX, XLSX, and related artifact previews."
    },
    {
      "zh": "Jarvis 默认接入个人记忆检索和 observation，保留脱敏本地 outbox、稳定提交身份与旧会话协议恢复。",
      "en": "Use personal-memory retrieval and observations for Jarvis by default, retaining a redacted local outbox, stable submission identities, and recovery of legacy session protocols."
    },
    {
      "zh": "新增只读 LSP 定义、引用、符号与诊断工具，以及显式信任、版本绑定的命令型生命周期 Hook。",
      "en": "Added read-only LSP definitions, references, symbols, and diagnostics, plus explicitly trusted, version-bound command lifecycle hooks."
    },
    {
      "zh": "新增可选 Responses WebSocket 传输、连接复用和安全增量请求，以及 macOS、Linux 和 Windows Agent PTY 支持。",
      "en": "Added optional Responses WebSocket transport with connection reuse and safe incremental requests, plus Agent PTY support on macOS, Linux, and Windows."
    },
    {
      "zh": "支持记住有界命令放行规则、展示可搜索的放行列表，并在模型调用额度耗尽时由用户明确续增 256 次调用。",
      "en": "Remember bounded command grants, show them in a searchable list, and let users explicitly add another 256 model calls when the current allowance is exhausted."
    },
    {
      "zh": "新增宿主级网页搜索配置、媒体工具及任务管理；每轮任务结束后折叠公开过程，保留固定耗时、总结、产物和恢复入口。",
      "en": "Added host-level web-search settings, media tools, and job management; fold public progress after each task round while retaining fixed elapsed time, summaries, artifacts, and recovery actions."
    },
    {
      "zh": "改进任务上下文稳定性和提示缓存复用，并修复 Windows 安装时运行文件的保留。",
      "en": "Improve task context stability and prompt cache reuse, and preserve Windows runtime files during installation."
    },
    {
      "zh": "默认在用户选择的当前目录工作，不再自动创建 Git 工作区；同文件合批补丁在最新内容上重新定位，保留无关改动并拒绝歧义和冲突。",
      "en": "Work in the user-selected current directory by default without automatically creating a Git workspace; relocate batched same-file patches against current content, preserving unrelated edits and rejecting ambiguity or conflicts."
    },
    {
      "zh": "加固整文件写入、编辑日志和条件恢复，完整绑定会话、运行与 Effect 身份，保护已确认写入、原始字节和路径边界；修复 Windows 临时文件占用导致生成任务及 Hook 回执保存失败的问题，并避免原生同步操作后将已排队的数据回执误判为超时。",
      "en": "Harden whole-file writes, edit journals, and conditional recovery with complete conversation, run, and Effect ownership, protecting confirmed writes, original bytes, and path boundaries; fix generation-ticket and hook-receipt persistence failures caused by transient file sharing violations on Windows, and avoid timing out data acknowledgements already queued behind synchronous native work."
    },
    {
      "zh": "将 Windows 沙箱准备和清理移至宿主 I/O worker，避免卡住宿主；让交互程序就绪和新输出及时唤醒轮询，同时保留原有硬期限、取消和未知结果约束。",
      "en": "Move Windows sandbox preparation and cleanup to a host I/O worker to keep the host responsive; wake polls on interactive readiness and new output while retaining existing hard deadlines, cancellation, and unknown-result safeguards."
    },
    {
      "zh": "修复直接使用 Node 执行 Vitest 时缺少验收回执的问题，让同一套测试换启动器后的真实复验更新旧证据，同时保留失败检查和外部变更保护。",
      "en": "Record acceptance receipts when Vitest runs directly through Node, allowing an actual rerun of the same suite through another launcher to refresh old evidence while retaining failed-check and external-change protections."
    },
    {
      "zh": "降低自动审批卡片闪烁与重复打断，保留必要的人为授权；继续发送、停止、恢复和预算续额保持原有会话与检查点。",
      "en": "Reduce automatic-approval card flashes and repeated interruptions while retaining required human authorization; preserve conversations and checkpoints when sending follow-ups, stopping, recovering, or extending budgets."
    },
    {
      "zh": "修复会话置顶更新、失败回滚和列表去重；置顶会话使用独立可折叠区块，并统一中性色主题和圆润折叠箭头。",
      "en": "Fix conversation pin updates, failure rollback, and duplicate rows; give pinned conversations an independently collapsible section and unify neutral colors and rounded disclosure arrows."
    },
    {
      "zh": "修复 preview 桌面包的运行环境、版本及数据目录绑定，避免加载其他环境的后台或混用生产数据。",
      "en": "Fix preview desktop package bindings for runtime, version, and data directories to avoid loading another environment's backend or mixing production data."
    },
    {
      "zh": "发布检查复用经过哈希验证的构建产物；Windows 后端测试分配到四台独立标准虚拟机，并逐项核对完整覆盖与真实平台结果。",
      "en": "Release checks reuse hash-verified build outputs; Windows backend tests run on four independent standard virtual machines with complete coverage and native-platform result checks."
    }
  ],
  "0.11.0": [
    {
      "zh": "新增本地 Office 文档读取与生成、PDF 分页渲染及受限图片读取，支持 PPTX、DOCX、XLSX 与相关产物预览。",
      "en": "Added local Office document reading and generation, paged PDF rendering, and bounded image reading, covering PPTX, DOCX, XLSX, and related artifact previews."
    },
    {
      "zh": "Jarvis 默认接入个人记忆检索和 observation，保留脱敏本地 outbox、稳定提交身份与旧会话协议恢复。",
      "en": "Use personal-memory retrieval and observations for Jarvis by default, retaining a redacted local outbox, stable submission identities, and recovery of legacy session protocols."
    },
    {
      "zh": "新增只读 LSP 定义、引用、符号与诊断工具，以及显式信任、版本绑定的命令型生命周期 Hook。",
      "en": "Added read-only LSP definitions, references, symbols, and diagnostics, plus explicitly trusted, version-bound command lifecycle hooks."
    },
    {
      "zh": "新增可选 Responses WebSocket 传输、连接复用和安全增量请求，以及 macOS、Linux 和 Windows Agent PTY 支持。",
      "en": "Added optional Responses WebSocket transport with connection reuse and safe incremental requests, plus Agent PTY support on macOS, Linux, and Windows."
    },
    {
      "zh": "支持记住有界命令放行规则、展示可搜索的放行列表，并在模型调用额度耗尽时由用户明确续增 256 次调用。",
      "en": "Remember bounded command grants, show them in a searchable list, and let users explicitly add another 256 model calls when the current allowance is exhausted."
    },
    {
      "zh": "新增宿主级网页搜索配置、媒体工具及任务管理；每轮任务结束后折叠公开过程，保留固定耗时、总结、产物和恢复入口。",
      "en": "Added host-level web-search settings, media tools, and job management; fold public progress after each task round while retaining fixed elapsed time, summaries, artifacts, and recovery actions."
    },
    {
      "zh": "默认在用户选择的当前目录工作，不再自动创建 Git 工作区；同文件合批补丁在最新内容上重新定位，保留无关改动并拒绝歧义和冲突。",
      "en": "Work in the user-selected current directory by default without automatically creating a Git workspace; relocate batched same-file patches against current content, preserving unrelated edits and rejecting ambiguity or conflicts."
    },
    {
      "zh": "加固整文件写入、编辑日志和条件恢复，完整绑定会话、运行与 Effect 身份，保护已确认写入、原始字节和路径边界；修复 Windows 临时文件占用导致生成任务及 Hook 回执保存失败的问题，并避免原生同步操作后将已排队的数据回执误判为超时。",
      "en": "Harden whole-file writes, edit journals, and conditional recovery with complete conversation, run, and Effect ownership, protecting confirmed writes, original bytes, and path boundaries; fix generation-ticket and hook-receipt persistence failures caused by transient file sharing violations on Windows, and avoid timing out data acknowledgements already queued behind synchronous native work."
    },
    {
      "zh": "将 Windows 沙箱准备和清理移至宿主 I/O worker，避免卡住宿主；让交互程序就绪和新输出及时唤醒轮询，同时保留原有硬期限、取消和未知结果约束。",
      "en": "Move Windows sandbox preparation and cleanup to a host I/O worker to keep the host responsive; wake polls on interactive readiness and new output while retaining existing hard deadlines, cancellation, and unknown-result safeguards."
    },
    {
      "zh": "修复直接使用 Node 执行 Vitest 时缺少验收回执的问题，让同一套测试换启动器后的真实复验更新旧证据，同时保留失败检查和外部变更保护。",
      "en": "Record acceptance receipts when Vitest runs directly through Node, allowing an actual rerun of the same suite through another launcher to refresh old evidence while retaining failed-check and external-change protections."
    },
    {
      "zh": "降低自动审批卡片闪烁与重复打断，保留必要的人为授权；继续发送、停止、恢复和预算续额保持原有会话与检查点。",
      "en": "Reduce automatic-approval card flashes and repeated interruptions while retaining required human authorization; preserve conversations and checkpoints when sending follow-ups, stopping, recovering, or extending budgets."
    },
    {
      "zh": "修复会话置顶更新、失败回滚和列表去重；置顶会话使用独立可折叠区块，并统一中性色主题和圆润折叠箭头。",
      "en": "Fix conversation pin updates, failure rollback, and duplicate rows; give pinned conversations an independently collapsible section and unify neutral colors and rounded disclosure arrows."
    },
    {
      "zh": "修复 preview 桌面包的运行环境、版本及数据目录绑定，避免加载其他环境的后台或混用生产数据。",
      "en": "Fix preview desktop package bindings for runtime, version, and data directories to avoid loading another environment's backend or mixing production data."
    },
    {
      "zh": "发布检查复用经过哈希验证的构建产物；Windows 后端测试分配到四台独立标准虚拟机，并逐项核对完整覆盖与真实平台结果。",
      "en": "Release checks reuse hash-verified build outputs; Windows backend tests run on four independent standard virtual machines with complete coverage and native-platform result checks."
    }
  ],
  "0.10.0": [
    {
      "zh": "在桌面和本机 Web 中新增模型厂商接入向导，支持主流官方厂商、SiliconFlow、OpenRouter 及自定义 OpenAI 兼容接口，分别管理站点、账号和套餐。",
      "en": "Added a provider connection wizard on desktop and local Web, supporting major official providers, SiliconFlow, OpenRouter, and custom OpenAI-compatible endpoints with separate sites, accounts, and plans."
    },
    {
      "zh": "自动获取并导入全部对话模型，提供搜索、分页、能力筛选和单模型连接验证；刷新目录保留人工修改及已有模型引用。",
      "en": "Discover and import all conversation models, with search, pagination, capability filters, and single-model connection checks; directory refresh preserves manual edits and existing model references."
    },
    {
      "zh": "支持本机 Ollama 免密接入、官方 Ollama Cloud 和远程自托管 Ollama，读取原生模型目录并排除可识别的向量模型。",
      "en": "Support key-free local Ollama, official Ollama Cloud, and remote self-hosted Ollama, using native model discovery and filtering recognizable embedding models."
    },
    {
      "zh": "API Key 可通过本机独立凭据文件管理，配置仅保存引用；CLI、聊天、任务路由、预回复和现有审批模型共用凭据解析，继续兼容环境变量。",
      "en": "Manage API keys in a separate local credential file while storing only references in configuration; CLI, chat, task routing, instant replies, and existing approval models share credential resolution and retain environment-variable compatibility."
    },
    {
      "zh": "保留 MiniMax、Gemini、OpenRouter 和 Anthropic 连续工具调用所需的推理内容与协议签名，正确处理流式片段，并按厂商和模型能力发送参数。",
      "en": "Preserve reasoning content and protocol signatures required for consecutive tool calls on MiniMax, Gemini, OpenRouter, and Anthropic; assemble streamed fragments correctly and send parameters according to provider and model capabilities."
    },
    {
      "zh": "将远程 Ollama 和本机转发的云模型排除在纯本地模型及本机审批复核之外；连接探测的兼容重试计入三次请求上限，并避免思考内容耗尽 Ollama 探测额度。",
      "en": "Exclude remote Ollama and locally relayed cloud models from local-only model routing and local approval review; count compatibility retries toward the three-request probe limit and prevent reasoning from exhausting Ollama probe budgets."
    },
    {
      "zh": "前端更新包声明匹配的最低后台版本，防止新的模型接入界面连接不具备对应接口的旧后台。",
      "en": "Declare the matching minimum backend version in frontend update packages so the new provider connection interface cannot be applied over a backend without the required endpoints."
    }
  ],
  "0.9.0": [
    {
      "zh": "桌面壳、后台和 Web/H5 支持独立版本与签名更新；设置中可查看版本、下载进度、兼容性、空闲应用和回退状态，前端刷新保留编辑草稿。",
      "en": "Added independent versions and signed updates for the desktop shell, backend, and Web/H5; settings show versions, download progress, compatibility, idle application, and rollback status, while frontend refresh preserves composer drafts."
    },
    {
      "zh": "新增技能市场与已安装技能管理，支持搜索、安装、比较上游修订和更新，并在每次运行中保留所需技能资源。",
      "en": "Added a skill marketplace and installed-skill management with search, installation, upstream revision comparison, updates, and per-run skill resources."
    },
    {
      "zh": "桌面和 CLI 统一通知任务完成、失败、提问与审批，支持通知设置和点击返回对应会话。",
      "en": "Unified desktop and CLI notifications for task completion, failures, questions, and approvals, with notification settings and navigation back to the relevant conversation."
    },
    {
      "zh": "新增任务恢复前置检查与本地启动诊断，帮助定位后台启动失败和无法恢复的运行。",
      "en": "Added run-recovery preflight checks and local startup diagnostics to investigate backend startup failures and runs that cannot resume."
    },
    {
      "zh": "任务结束时生成一份共用的简洁回复，保留原始审计报告和真实交付链接；额度不足或生成失败时使用事实兜底，未完成状态不会被改写为成功。",
      "en": "Generate one concise final reply across clients while retaining the original audit report and verified delivery links; use factual fallbacks when budget or generation fails, without turning incomplete work into a success claim."
    },
    {
      "zh": "修复已展开长消息在最终正文修订后仍显示或复制旧内容的问题，通过全文身份校验忽略晚到的旧响应，并兼容局域网 HTTP 页面；合并本地保存记录与晚到文字事件，避免同一轮回复短暂重复显示。",
      "en": "Fixed expanded long messages showing or copying stale final text after a revision; full-body identity checks reject late responses and also work on local-network HTTP pages. Merge saved records with late text events to avoid transient duplicate replies in one run."
    },
    {
      "zh": "助理发送与重发保留完整正文、附件、技能及项目和会话引用；服务端拒绝失败或不完整的模型流，避免将截断输出当作成功。",
      "en": "Preserve complete text, attachments, skills, project references, and conversation references when sending or replaying assistant messages; reject failed or incomplete provider streams instead of accepting truncated output."
    },
    {
      "zh": "并行任务等待所有活动效果结算后再结束，改善诊断范围、已批准文件证据和阶段替代关系的保留。",
      "en": "Wait for active parallel effects to settle before ending a task, and preserve diagnostic scope, approved file evidence, and explicit stage replacement relationships."
    },
    {
      "zh": "缩减桌面运行包并校验最终 macOS 安装包的签名和运行文件清单，修复损坏前端的恢复与原生权限应用名称；macOS 安装包继续仅提供 Apple Silicon 版本。",
      "en": "Reduce desktop runtime size and verify final macOS installer signatures and runtime manifests; fix damaged-frontend recovery and native permission-app branding, while continuing to offer macOS installers for Apple Silicon only."
    },
    {
      "zh": "改善手机端会话详情和推理内容宽度，以及组件版本、软件更新和技能设置的展示。",
      "en": "Improve mobile conversation details and reasoning width, plus component-version, software-update, and skill settings."
    }
  ],
  "0.8.0": [
    {
      "zh": "新增 Pulse 桌面客户端，支持本地会话存储、模型设置、设备管理与原生浏览器，并复用现有项目和会话数据。",
      "en": "Added the Pulse desktop client with local conversation storage, model settings, device management, and a native browser, reusing existing projects and conversation data."
    },
    {
      "zh": "新增统一标签页面板，预览文档、图片、代码差异与浏览器页面；计划确认中的文件可直接点击预览，首次启动默认保持面板关闭。",
      "en": "Added a unified tabs panel for documents, images, code diffs, and browser pages; plan confirmation links open previews directly, and the panel stays closed on first launch."
    },
    {
      "zh": "新增可排队的后续消息和模型驱动的中途指正，保留用户输入顺序并将提问答复与消息队列分开处理。",
      "en": "Added queued follow-up messages and model-directed steering, preserving input order while keeping question replies separate from the message queue."
    },
    {
      "zh": "新增 Pulse 产品主页与仓库下载入口，正式 Release 提供 macOS、Windows、Linux 客户端、版本对应的下载链接及 SHA-256 校验文件。",
      "en": "Added the Pulse product website and repository download entry points, with macOS, Windows, and Linux clients, version-specific downloads, and SHA-256 checksums in public releases."
    },
    {
      "zh": "新增开发诊断、代码快照及自主任务回归工具，支持监督修复过程并检查实际产物与验收证据。",
      "en": "Added development diagnostics, code snapshots, and autonomous-task regression tools to supervise repairs and check actual deliverables and acceptance evidence."
    },
    {
      "zh": "提问卡片直接显示输入框，并允许关闭而不作答；关闭不会提交草稿、猜测选项或授予执行权限。",
      "en": "Question cards show text inputs directly and can be closed without answering; dismissal does not submit drafts, infer choices, or grant execution permission."
    },
    {
      "zh": "改善任务计划的准则标识容错、纯分析阶段证据判定、并发 Lane 的中断恢复，以及读取和验证失败后的续执行；修复并发任务在等待其他请求时停止推进的问题，以及 Windows 状态快照替换的瞬时文件占用，保留后台落盘失败的诊断与显式错误。",
      "en": "Improved plan criterion identifier normalization, analysis-stage evidence handling, interrupted parallel Lane restoration, and continuation after read or verification failures; keep ready parallel work progressing while other requests wait, and retry transient Windows snapshot sharing violations while retaining background persistence diagnostics and explicit errors."
    },
    {
      "zh": "数据服务改用有界启动就绪握手，保留退出与启动失败的诊断；重连前确认 writer 可用，最后一个客户端显式关闭时释放数据库文件，避免关闭竞态、冷启动误判与 Windows 文件占用。",
      "en": "Data services use a bounded startup-readiness handshake, retain exit and startup diagnostics, confirm writer readiness before reconnecting, and release database files when the last client explicitly closes, avoiding shutdown races, premature cold-start failures, and locked files on Windows."
    },
    {
      "zh": "修复 macOS 沙箱中 npm 默认脚本 shell 受 PATH 隔离影响的启动问题，并保留工作区和环境中的显式 shell 设置；Windows 沙箱向实际命令传递受控执行环境，避免 pnpm 隐式重装依赖。",
      "en": "Fixed npm lifecycle startup through isolated PATH entries in the macOS sandbox while retaining explicit workspace and environment script-shell settings; forward controlled execution settings to the actual Windows sandbox command to prevent implicit pnpm dependency reinstalls."
    },
    {
      "zh": "复用消息时间格式化器与 Markdown 解析器，缓存有界语法树并延迟创建未打开的消息菜单，减少长历史切换的渲染开销；修复虚拟列表首次挂载的滚动监听和高度变化后的定位。",
      "en": "Reuse message date formatters and Markdown parsers, bound cached syntax trees, and defer unopened message menus to reduce rendering work when switching long histories; fix initial scroll listeners and position restoration after virtual-row height changes."
    },
    {
      "zh": "加快桌面客户端首次安装和修复时的运行环境校验，保留完整文件与链接检查，并显示准备进度；修复时保持现有后台服务和用户数据。",
      "en": "Speed up runtime verification during first desktop installation and repair while retaining full file and link checks and showing preparation progress; preserve the running background service and user data during repair."
    },
    {
      "zh": "统一文件复制凭据的跨平台路径，保留二进制哈希、源与目标新鲜度检查及工作区边界。",
      "en": "Normalize cross-platform paths in file-copy receipts while preserving binary hashes, source/destination freshness checks, and workspace boundaries."
    },
    {
      "zh": "修复工作区合入对已忽略数据目录的处理，收紧 Git 读取和配对设备权限，并阻止 pnpm 隐式重装依赖。",
      "en": "Fixed merging ignored data directories from workspaces, tightened Git reads and paired-device permissions, and prevented implicit pnpm dependency reinstalls."
    },
    {
      "zh": "修复 CLI 内联参数中等号被截断的问题，改善富文本输入、项目侧栏、审批菜单与执行过程展示。",
      "en": "Fixed truncated equals signs in inline CLI arguments and refined rich-text composition, project navigation, approval menus, and execution progress display."
    }
  ],
  "0.7.0": [
    {
      "zh": "新增富文本输入框，支持技能与文件标签、粘贴及拖放附件，并按会话保存编辑草稿。",
      "en": "Added a rich-text composer with skill and file mentions, pasted and dropped attachments, and conversation-specific drafts."
    },
    {
      "zh": "附件内容可通过工具分页读取，支持文本与代码、PDF、XLSX 和 DOCX 正文；PNG/JPEG 沿用图像输入链路，并加强格式、大小与解析限额校验。",
      "en": "Added paginated attachment reading for text, code, PDF, XLSX, and DOCX text; PNG/JPEG continue through image input, with stronger format, size, and parsing limits."
    },
    {
      "zh": "Web 页面、会话和工作区位置使用独立地址，支持浏览器前进后退及刷新恢复；移动端可选择宿主机文件或目录并新建项目文件夹。",
      "en": "Added addressable Web pages, conversations, and workspace positions with browser history and refresh restoration; mobile clients can select host files or directories and create project folders."
    },
    {
      "zh": "桌面 Web 支持导入导出工作会话，携带附件与恢复所需状态，清理敏感配置并在迁移后重新校验任务恢复条件。",
      "en": "Added desktop Web import and export for work conversations, including attachments and recovery state, with sensitive configuration removed and recovery prerequisites rechecked after transfer."
    },
    {
      "zh": "计划修改后复核完整文档的一致性，将确认绑定到当前计划内容，减少局部修订造成的矛盾与重复返工。",
      "en": "Review the complete plan for consistency after edits and bind confirmation to its current content, reducing contradictions and repeated revisions."
    },
    {
      "zh": "发送消息后立即清空已提交草稿，失败时保留重试入口并恢复原会话草稿；切换会话、附件异步读取及连续聊天排队不再相互覆盖。",
      "en": "Clear submitted drafts immediately, retain retry controls and restore the originating draft on failure, and prevent session switches, asynchronous attachment reads, and queued chat messages from overwriting one another."
    },
    {
      "zh": "修复审批在上下文压缩与任务恢复时丢失、移动端确认操作异常、工具超时配置及工作进程漏传附件和引用信息的问题。",
      "en": "Fixed approval loss during context compaction and task recovery, mobile confirmation failures, tool timeout handling, and missing attachment and reference fields in worker messages."
    },
    {
      "zh": "改善移动端顶部留白、路径导航、侧栏文字和项目折叠布局，优化停止按钮，并隐藏手机端会话导入导出入口。",
      "en": "Improved mobile header spacing, breadcrumbs, sidebar labels and project folding, refined the stop button, and hid conversation transfer controls on phones."
    },
    {
      "zh": "移除工作聊天顶部重复的任务面板，在消息列表中保留 Lane 活动及任务恢复操作；交付文件改为按轮次紧凑展示，完整路径按需展开。",
      "en": "Removed the duplicate task panel above work chats while retaining Lane activity and recovery actions in the message list; delivery files now appear compactly below their own turns, with full paths expandable on demand."
    },
    {
      "zh": "修复 Windows 路径与检查清单格式、迁移工作区换行转换、状态文件短暂占用导致的发送失败，以及服务关闭时的结果清理竞态，并提前执行跨平台专项回归。",
      "en": "Fixed Windows path and check-inventory formats, line-ending changes in transferred workspaces, send failures caused by briefly locked state files, and result-cleanup races during shutdown; run platform-specific regressions early in CI."
    }
  ],
  "0.6.0": [
    {
      "zh": "新增受管理的浏览器与桌面自动化，支持页面观察、截图操作、上传下载、暂停及人工接管，并在 CLI 和 H5 中提供入口。",
      "en": "Added managed browser and desktop automation with page observation, screenshot actions, uploads and downloads, pause, and human takeover through CLI and H5 controls."
    },
    {
      "zh": "Web 工作台展示任务执行过程、阶段进度和工具调用详情，便于查看运行状态与审批内容。",
      "en": "The Web workbench displays task execution traces, stage progress, and tool-call details to make run status and approval requests easier to inspect."
    },
    {
      "zh": "改善长任务的上下文压缩、工具输入恢复、循环检测和预算处理，保留中断续跑的状态及调用记录。",
      "en": "Improved context compaction, tool-input recovery, loop detection, and budget handling for long tasks, preserving state and call accounting across interrupted runs."
    },
    {
      "zh": "按明确的并行要求调度独立阶段，修复并行工作单元的状态访问与依赖证据传递。",
      "en": "Schedule independent stages in parallel when explicitly requested, and fix worker state access and dependency evidence propagation."
    },
    {
      "zh": "保存计划后执行与内容绑定的确认，计划变更需重新确认；审批继续保留人工回退和操作范围限制。",
      "en": "Bind execution confirmation to the saved plan and require confirmation again after changes; approvals retain human fallback and operation scope checks."
    },
    {
      "zh": "保护原有测试与验收命令，在修改前阻止破坏性补丁，同时允许授权的新测试补充和修正。",
      "en": "Protect original tests and acceptance commands by rejecting destructive patches before writes, while allowing authorized additions and corrections to new tests."
    },
    {
      "zh": "修复验证证据的新鲜度、无效引用恢复及已通过测试覆盖先前失败子集的判定，减少重复验证与错误阻塞。",
      "en": "Fix evidence freshness, recovery from invalid citations, and recognition of passing test supersets that cover earlier failed subsets, reducing redundant checks and false blocks."
    },
    {
      "zh": "修复 Windows 安装依赖只读隔离、相邻源码的读取边界、脚本审批路径显示及沙箱权限分批初始化，减少无关脚本的递归依赖授权开销，完善跨平台回归验证。",
      "en": "Fix Windows read-only isolation for installed dependencies, read boundaries for adjacent source, script approval path display, and batched sandbox permission initialization; reduce recursive dependency grants for unrelated scripts and improve cross-platform regression checks."
    },
    {
      "zh": "H5 停止服务时等待正在启动的助理运行完成清理，保留后续排队消息；会话文件统一原子写入，修复并发读取异常和请求挂起。",
      "en": "H5 shutdown waits for assistant launches already in progress to settle and preserves later queued messages; atomic conversation writes prevent concurrent read errors and hanging requests."
    }
  ],
  "0.5.1": [
    {
      "zh": "模型目录按供应商管理，支持不同供应商登记同名模型；默认模型、助理聊天、任务路由、即时预回复和审批复核统一选择已登记模型。",
      "en": "Models are managed under providers, allowing different providers to register the same model name; defaults, assistant chat, task routing, instant replies, and approval review all select registered models."
    },
    {
      "zh": "项目侧栏支持组织会话与项目，并完善工作区信任边界及模型配置迁移。",
      "en": "Added project sidebar organization and improved workspace trust boundaries and model configuration migration."
    },
    {
      "zh": "即时预回复按所选供应商模型读取协议与连接配置；审批复核继续限制为本机 Ollama，并在异常时交回人工。",
      "en": "Instant replies use the selected provider's protocol and connection settings; approval review remains restricted to local Ollama and falls back to human review on errors."
    },
    {
      "zh": "改善 Jarvis 经验记录、上下文筛选和持久化交付流程。",
      "en": "Improved Jarvis experience recording, context filtering, and durable delivery workflows."
    }
  ],
  "0.5.0": [
    {
      "zh": "新增独立 Web 工作台，统一助理聊天、项目工作会话、历史记录、设置与本地终端。",
      "en": "Added a standalone Web workbench for assistant chats, project work sessions, history, settings, and local terminals."
    },
    {
      "zh": "项目任务使用独立工作进程和 Git 工作区，继承当前项目改动，验收通过后合入结果；非 Git 项目使用互斥锁串行执行。",
      "en": "Project tasks run in separate worker processes and Git worktrees that inherit current project edits and merge accepted results; non-Git projects use exclusive locks for serial execution."
    },
    {
      "zh": "支持助理调用项目、工作会话及 Jarvis 工具，跟踪任务状态，并通过持久化消息队列恢复中断交互。",
      "en": "The assistant can invoke project, work-session, and Jarvis tools, track task status, and recover interrupted interactions through a persistent message inbox."
    },
    {
      "zh": "多个澄清问题可分组一次回答；Jarvis 检索结果按当前请求筛选后进入执行上下文。",
      "en": "Related clarification questions can be answered as one group; retrieved Jarvis context is selected for the current request before execution."
    },
    {
      "zh": "工作区交付比较任务起始快照，正确合入已提交成果，并支持解决冲突后重试；非 Git 失败重试保留共享目录锁语义。",
      "en": "Workspace delivery compares against the task's starting snapshot, merges already committed results, and supports retries after conflict resolution; non-Git retries retain shared-directory locking."
    },
    {
      "zh": "Jarvis 同步保留观察与结果事件类型，兼容旧队列；队列满时保留未送达和待审核记录，明确拒绝无法接纳的新请求。",
      "en": "Jarvis synchronization preserves observation and result event types and supports older queues; full queues retain undelivered writes and candidates under review, explicitly rejecting new requests that cannot be accepted."
    },
    {
      "zh": "改善 H5 实时消息、工具审批、设备认证和工作进程配置传递，打包时包含完整 Web 资源。",
      "en": "Improved H5 live messages, tool approvals, device authentication, and worker configuration transfer, and included the complete Web assets in packages."
    },
    {
      "zh": "修复任务接收确认和服务状态提示，兼容已有运行记录及工具定义。",
      "en": "Fixed task acknowledgement and service status messages while retaining compatibility with existing run records and tool definitions."
    }
  ],
  "0.4.7": [
    {
      "zh": "新增 H5 手机助理：支持扫码配对、设备管理、实时会话与工具审批，以及 macOS 和 Linux 后台服务。",
      "en": "Added an H5 mobile assistant with QR pairing, device management, live conversations, tool approvals, and background services on macOS and Linux."
    },
    {
      "zh": "支持本地 Ollama 即时回复与任务意图整理，并结合最近对话处理澄清回答。",
      "en": "Added local Ollama instant replies and structured task briefs that use recent dialogue to interpret clarification answers."
    },
    {
      "zh": "Jarvis 事件、候选记忆和会话关闭增加持久化待发送队列及幂等请求标识，失败后可恢复重试，收到确认后才推进状态。",
      "en": "Jarvis events, candidate memories, and session completion use a durable outbox and idempotency keys; failed writes can be retried after restoration, and state advances only after acknowledgement."
    },
    {
      "zh": "执行中的用户补充输入可记录为 Jarvis 观察事件；候选记忆使用 Jarvis 可解析的会话来源。",
      "en": "Mid-run user input is recorded as Jarvis observation events; candidate memories reference sessions that Jarvis can resolve as evidence."
    },
    {
      "zh": "H5 默认端口改为 7332，避免与 Jarvis MCP 冲突；后台服务保留自定义端口并拒绝随机端口。",
      "en": "Changed the default H5 port to 7332 to avoid conflicts with Jarvis MCP; background services preserve custom ports and reject random ports."
    },
    {
      "zh": "修复手机页事件与审批流程、会话工作目录限制、Host 校验和标题转义；网络服务默认保持人工审批。",
      "en": "Fixed mobile event and approval flows, session workspace restrictions, Host validation, and title escaping; network services keep manual approval by default."
    }
  ],
  "0.4.6": [
    {
      "zh": "支持通过 CLI、环境变量或用户配置启用 Jarvis 会话、项目上下文、执行事件和候选记忆；默认关闭，服务不可用时继续独立运行。",
      "en": "Jarvis sessions, project context, execution events, and candidate memories can be enabled through CLI flags, environment variables, or user configuration; integration is off by default and execution continues independently if the service is unavailable."
    },
    {
      "zh": "工具事件仅发送执行标识、工具名称和状态，避免参数、文件内容和输出中的凭据进入记忆；发送的文本增加常见凭据脱敏。",
      "en": "Tool events send only execution identifiers, tool names, and statuses to keep credentials in arguments, file contents, and outputs out of memory; outbound text redacts common credential forms."
    },
    {
      "zh": "持久化每次运行的 Jarvis 会话、上下文和已记录事件，恢复运行时保留上下文并避免重放已记录事件。",
      "en": "Persist each run's Jarvis session, context, and recorded events so restored runs retain context without replaying recorded events."
    },
    {
      "zh": "事件记录不再依赖界面消费，结束前等待本次运行的写入完成；并行运行不会互相等待记忆写入。",
      "en": "Event recording no longer depends on UI consumption, and completion waits for the current run's writes; concurrent runs do not wait for each other's memory writes."
    },
    {
      "zh": "候选记忆标题统一为单行并限制长度；仅验收通过的任务可记录为成功，工作区配置不能启用 Jarvis 或覆盖其端点。",
      "en": "Candidate memory titles are normalized to a single line and capped in length; only accepted tasks are recorded as successful, and workspace configuration cannot enable Jarvis or override its endpoint."
    }
  ],
  "0.4.5": [
    {
      "zh": "复杂任务不再受全局模型调用次数上限截断，继续通过阶段、运行时限和循环检测控制执行；旧会话保持原有预算语义。",
      "en": "Complex tasks are no longer cut off by a run-wide model-call ceiling; stage limits, runtime limits, and loop detection still bound execution, while older sessions retain their original budget semantics."
    },
    {
      "zh": "大任务上下文从当前目标和阶段出发，沿依赖、证据和文件路径按需展开，同时保留用户要求及最近对话。",
      "en": "Large-task context expands on demand from the current objective and stage along dependencies, evidence, and file paths, while preserving user requirements and the latest exchange."
    },
    {
      "zh": "CLI 展示每次工具调用的状态、文件修改 diff 和命令或读取预览，便于查看并行执行与审批内容。",
      "en": "The CLI displays each tool call's status, file-edit diff, and command or read preview to make parallel execution and approval contents easier to inspect."
    },
    {
      "zh": "上下文展开支持继续访问此前已到达的节点，并在恢复会话后保留展开范围；剩余消息和目标中的文件路径可以正确检索。",
      "en": "Context expansion can continue from previously reached nodes after session restoration; remaining messages and file paths in the objective can be retrieved correctly."
    },
    {
      "zh": "最终验收引用无效证据时，将具体错误反馈给重试，避免重复提交相同结果。",
      "en": "Final acceptance feeds invalid evidence-reference errors back into retries to avoid repeatedly submitting the same result."
    },
    {
      "zh": "暂存写入和追加内容可在审批中预览；长 diff 保留尾部修改，隐藏内容和空行正确标记为截断。",
      "en": "Staged writes and appends include approval previews; long diffs retain tail edits, and hidden content and blank lines are correctly marked as truncated."
    }
  ],
  "0.4.4": [
    {
      "zh": "多阶段任务获得完整工具定义，并保留重试和依赖阶段的验收证据；补验证或补报告不再强制重复修改文件。",
      "en": "Multi-stage tasks receive complete tool definitions and retain verified evidence across retries and dependencies; verification or report corrections no longer force redundant file edits."
    },
    {
      "zh": "验证阶段增加进度检查点，减少重复运行已完成检查；新文件优先小步创建，未提交草稿不能算作完成。",
      "en": "Added validation progress checkpoints to reduce repeated completed checks; new files favor small creation steps, and uncommitted drafts do not count as finished work."
    },
    {
      "zh": "最终验收不再将无法验证的结果视为成功，缺失交付可恢复处理，最终报告保留实际交付内容。",
      "en": "Final acceptance no longer treats unverifiable results as success, missing deliverables can recover, and final reports retain the actual delivered content."
    },
    {
      "zh": "改善 DeepSeek 工具调用与结构化输出恢复、只读任务识别以及修改前基线测试流程。",
      "en": "Improved DeepSeek tool-call and structured-output recovery, read-only task recognition, and baseline testing before edits."
    },
    {
      "zh": "`pulse resume` 继承原任务，追问上轮结果时保留只读语义；支持通过 `--max-runtime-ms`、环境变量或配置设置运行时限。",
      "en": "`pulse resume` inherits the original task and keeps previous-run summaries read-only; runtime limits can be set through `--max-runtime-ms`, an environment variable, or configuration."
    }
  ],
  "0.4.3": [
    {
      "zh": "OpenAI 兼容接口会按配置发送 reasoning effort；o1 与 o3 系列改用 `max_completion_tokens`。某个模型拒绝该参数时，只停用这一模型并重试。",
      "en": "OpenAI-compatible requests send the configured reasoning effort, and o1/o3 models use `max_completion_tokens`. If one model rejects that parameter, only that model is disabled and the request is retried."
    },
    {
      "zh": "DeepSeek 协议仍使用 JSON object 和 schema 提示。其他协议即使模型名包含 deepseek，也继续使用 JSON schema。",
      "en": "The DeepSeek protocol still uses JSON object mode with schema guidance. Other protocols keep JSON schema even when the model name contains deepseek."
    }
  ],
  "0.4.2": [
    {
      "zh": "阶段验收要求每条引用都有效；涉及文件、命令或测试的阶段必须有成功的工具证据，纯写作阶段仍可凭候选结果通过。",
      "en": "Stage acceptance requires every cited reference to be valid. Stages that touch files, commands, or tests need successful tool evidence, while pure writing stages can still pass on the candidate result."
    },
    {
      "zh": "DeepSeek 不再把未命名 JSON 当成文件写入或命令执行；回复后的附加文本保持为正文，损坏的 DSML 参数按截断处理。",
      "en": "DeepSeek recovery no longer treats unnamed JSON as a file write or shell command. Trailing text stays text, and invalid DSML parameters are treated as truncation."
    },
    {
      "zh": "暂存写入和提交会拒绝 `.pulse` 路径；列出不存在的目录会返回 ENOENT，已存在的空目录仍返回空列表。",
      "en": "Staged writes and commits reject `.pulse` paths. Listing a missing directory returns ENOENT, while an existing empty directory still returns an empty list."
    },
    {
      "zh": "命令拆分能识别引号；通过 `sh -c`、`bash -c` 等启动器执行的命令会被拒绝。",
      "en": "Command splitting respects quotes. Commands launched through shells such as `sh -c` or `bash -c` are rejected."
    },
    {
      "zh": "`pulse resume` 在终端重新进入交互界面；已有任务的非交互运行不再因空闲标准输入一直等待，显式 mock 参数可以覆盖 `PULSE_MODEL`。",
      "en": "`pulse resume` returns to the interactive screen on a terminal. A non-interactive run that already has a task no longer waits on idle stdin, and explicit mock flags can override `PULSE_MODEL`."
    }
  ],
  "0.4.1": [
    {
      "zh": "新增按需发现与调用 Skill 的能力，减少无关指令进入任务上下文。",
      "en": "Added on-demand Skill discovery and invocation to keep unrelated instructions out of task context."
    },
    {
      "zh": "美化安装欢迎界面和版本页，提供中英双语介绍及版本亮点。",
      "en": "Polished the installation welcome screen and version page with bilingual product information and release highlights."
    },
    {
      "zh": "提供中英文分离的更新日志和双语用户文档，并校验版本亮点来源。",
      "en": "Added separate Chinese and English changelogs and bilingual user documentation, with validation for version highlights."
    },
    {
      "zh": "为全部五个 npm 包采用 PolyForm Noncommercial 1.0.0，并随包提供许可证说明。",
      "en": "Licensed all five npm packages under PolyForm Noncommercial 1.0.0 and included package-level license notices."
    }
  ],
  "0.4.0": [
    {
      "zh": "默认使用异步并行 event loop，让模型请求、工具调用等副作用并发推进。",
      "en": "Uses an asynchronous, parallel event loop by default so model requests, tool calls, and other effects can progress concurrently."
    }
  ],
  "0.3.0": [
    {
      "zh": "增强 CLI 交互体验，支持内容选择与复制、推理用量归因、任务进度流式展示和可恢复会话。",
      "en": "Improved CLI interaction with text selection and copying, reasoning-usage attribution, streamed task progress, and resumable sessions."
    }
  ],
  "0.2.1": [
    {
      "zh": "增加安装后的欢迎界面，并完善跨平台本地与云端 CI 验证入口。",
      "en": "Added the post-install welcome screen and improved the shared cross-platform local and cloud CI entry point."
    }
  ],
  "0.2.0": [
    {
      "zh": "扩展 CLI 与 Host 能力，完善会话恢复、人机协作、工具调用和 Windows 沙箱及发布验证。",
      "en": "Expanded CLI and Host capabilities with resumable sessions, human interaction, tool calls, and improved Windows sandbox and release validation."
    }
  ],
  "0.1.11": [
    {
      "zh": "修复 Windows 下打包 CLI 入口加载问题，并改进跨平台安装与发布验证。",
      "en": "Fixed loading the packaged CLI entry point on Windows and improved cross-platform installation and release validation."
    }
  ],
  "0.1.10": [
    {
      "zh": "维护性版本发布；未单独记录用户可见更新。",
      "en": "Maintenance release; no separate user-facing changes were recorded."
    }
  ],
  "0.1.9": [
    {
      "zh": "维护性版本发布；未单独记录用户可见更新。",
      "en": "Maintenance release; no separate user-facing changes were recorded."
    }
  ],
  "0.1.8": [
    {
      "zh": "增加 npm 安装后的首次配置初始化流程。",
      "en": "Added first-run configuration initialization after npm installation."
    }
  ],
  "0.1.7": [
    {
      "zh": "增加完整屏幕 CLI 工作区、模型配置与会话交互能力。",
      "en": "Added a full-screen CLI workspace, model configuration, and interactive session capabilities."
    }
  ],
  "0.1.6": [
    {
      "zh": "增加人类输入仲裁和主动 CLI 交互，并强化上下文、持久化与流式工具调用。",
      "en": "Added human-input arbitration and active CLI interaction, while strengthening context, persistence, and streamed tool calls."
    }
  ],
  "0.1.5": [
    {
      "zh": "改进 Provider 工具名称兼容性。",
      "en": "Improved compatibility of tool names across providers."
    }
  ],
  "0.1.4": [
    {
      "zh": "修复 Provider 安全工具名称的适配问题。",
      "en": "Fixed adapter handling for provider-safe tool names."
    }
  ],
  "0.1.3": [
    {
      "zh": "完善 CLI 工具暴露、用户文件目录和 Provider 错误反馈。",
      "en": "Improved CLI tool exposure, user-file locations, and provider error reporting."
    }
  ],
  "0.1.2": [
    {
      "zh": "修复 CLI 显示已安装包版本的问题。",
      "en": "Fixed CLI reporting of the installed package version."
    }
  ],
  "0.1.1": [
    {
      "zh": "完善首次运行配置创建及基础 npm 工作区使用体验。",
      "en": "Improved first-run configuration setup and basic npm workspace usage."
    }
  ],
  "0.1.0": [
    {
      "zh": "建立 Pulse CLI 初始 npm 发布包和仓库发布元数据。",
      "en": "Established the initial Pulse CLI npm package and repository release metadata."
    }
  ]
}
