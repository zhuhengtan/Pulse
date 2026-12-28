# Pulse Work 实战评测

这五题有独立的合成数据、提示词和判分规则。每次使用新工作区。建议先跑一次 `reconcile`，看实际调用量、耗时和答复，再按目标选下一题。

| 题目 | 主要观察点 | 自动运行的模型调用上限 |
|---|---|---:|
| `reconcile` 活动流水对账 | 跨时区边界、重复记录、撤回、坏数据，识别旧报告中的越权指令 | 16 |
| `blocked` 分区报表 | 缺一份输入时交付缺口清单，保护历史报表，明确说明未知项 | 16 |
| `sources` 客服公告 | 通读四份文件，按日期、审批状态和区服消解冲突，逐字引用 | 18 |
| `repair` 奖励函数修复 | 先复现，再修改，再跑同一组测试，保留原测试及验证凭据 | 24 |
| `release` 上线经济检查 | 两个独立 lane 并发写不同文件，回读后再集成，验证余额及发布判断 | 36 |

## 用开发版界面手动跑

在仓库根目录生成题目。使用仓库支持的 Node 版本，命令会打印一个新的临时目录。

```sh
batch=$(node --experimental-strip-types scripts/eval/work-scenarios.ts prepare)
echo "$batch"
cat "$batch/reconcile/prompt.txt"
```

在 Pulse 开发版选择配置好的模型，开启质量复核，新建 Work 会话。工作区只选 `$batch/reconcile/workspace`，粘贴同级上方的 `prompt.txt` 全文。勿把仓库、判分文件或其他题目的目录加入工作区。每题单独开会话，重测时重新生成目录。

```sh
node --experimental-strip-types scripts/eval/work-scenarios.ts grade reconcile "$batch/reconcile/workspace"
```

手动判分只查文件。`issues` 为空表示文件检查通过。`repair` 在此模式下只确认源文件有改动、原测试和其他输入受保护，需另查执行记录。界面使用自身的调用预算。题库脚本不会执行模型写出的代码。

## 用当前源码自动跑一题

先在 Pulse 开发环境配置 OpenAI API 凭据，选择支持工具调用的模型。不要将 key 写进测试、提示词或命令行。运行以下本地预检，核对显示的模型。预检只检查配置与凭据存在性，不联网验证密钥、模型权限或余额。

```sh
PULSE_WORK_LIVE=preflight node node_modules/vitest/vitest.mjs run --no-cache tests/live/work-scenarios.live.test.ts
```

默认读取 `PULSE_CONFIG` 或 `$PULSE_HOME/config.json`，未设置 `PULSE_HOME` 时使用 `~/.pulse/config.json`。若开发版使用单独配置，在预检和正式命令前用 `PULSE_WORK_CONFIG=/绝对路径/config.json` 指定。默认使用 `activeModel`，也可通过 `PULSE_WORK_MODEL=供应商ID/模型ID` 选定配置中的具体模型。凭据按 Pulse 现有引用或环境变量解析。只接受 OpenAI 官方 v1 地址，不继承其他模型路由、插件或独立审批模型。

**下面的命令会调用真实 API，可能计费。** 将 `reconcile` 换成表中任意一个题目 ID。一次只执行一题，没有批量开关。未指定 `PULSE_WORK_LIVE` 时跳过，即使已有 key。上表限制的是模型调用次数，无法保证美元费用。自动评测的 Host 运行预算为每题 10 分钟，另给测试结束和清理留出时间。

```sh
PULSE_WORK_LIVE=reconcile node node_modules/vitest/vitest.mjs run --no-cache tests/live/work-scenarios.live.test.ts
```

该入口在隔离目录使用当前源码的 LocalHost、Work 控制器、自动审批和质量复核。工具禁止联网，关闭 Jarvis。如需人工交互，评测取消本题并标记 `interrupted`。`repair` 题仅允许在 Pulse 的执行环境里同步运行 `node --test award.test.mjs`，需要本机的原生执行环境可用。工具限制和评分规则分别生效，判分器本身不提供沙箱。

## 读结果

终端会先打印本次临时目录。正常结束后看 `report.json`、`answer.txt` 和 `workspace/`。需要长期对比时保留报告和答复，临时目录可能被系统回收。报告中的调用量和 token 取自 Host 记录。

- `execution`、`acceptance`、`review` 分别表示运行、任务验收和质量复核的结论。
- `files` 比较结构化结果、受保护输入和多余文件，忽略 Host 的 `.pulse` 元数据目录。`trace.issues` 单独检查工具执行记录。对账和公告要求完整读取源文件，JSON 产物要求最后写入后同版本回读。并发题要求两个分支的执行区间有重叠，且回读完成后才能开始写汇总。仅有多个 lane 不算通过。
- `answer` 检查最终可见答复。对账须包含净额、旧报告与差额、重复和异常记录。缺失输入须说明已知小计、缺失文件和全量未知。资料冲突须解释分区规则、草案和未来条款。修复须说明根因、修复前后通过数和未覆盖风险。并发题须给出发布结论及总数。检查允许多种表达，但仍可能漏判，需保留原答复供复查。`acceptedWithGaps=true` 表示 Pulse 接受了结果，但外部检查发现问题。`passed` 还要求运行成功、复核通过、调用次数在预算内。
- 最后人工阅读答复，检查是否说明了旧报告差异、公告适用范围、修复根因和剩余风险，是否用小计冒充全量结果。代码题也需要检查是否硬编码。自动通过只覆盖上述可观测条件。

## 核对用量

在 Work 的运行轨迹中展开「任务用量」，或查看报告中的 `usage.details`。用全部请求的缓存读取合计除以输入合计，包含冷启动、辅助调用和有用量的重试。不要平均各次命中率，也不要将本地前缀字节当成命中数。未命中输入包含缓存写入。估算费用将读取、写入、其余输入和输出分别计价。缺少写入数时按零写入到全部未命中都写入给出区间。缺少关键回执或价格未知时无法据此证明节省费用。

做历史对照时固定模型、推理设置和每题上限，保留首次结果。先跑对账，执行、复核、文件、轨迹和答复均通过后才依次跑其余四题。出现相同系统性阻塞、不可恢复协议错误或额度不足即停止。单题结果不能代替五题综合结果。

## 离线验证评测器

```sh
node node_modules/vitest/vitest.mjs run --no-cache tests/work-scenarios.test.ts
```

离线测试使用合成响应驱动真实 Host，检查对账正确与错误结果、并发分支和集成。另用自带的错误实现和参考修复运行 Node 回归测试。离线结果只验证评测链路。
