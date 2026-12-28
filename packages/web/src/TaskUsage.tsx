import { useEffect, useState } from 'react'
import { apiJson, type PulseWebTransport } from './transport.js'
import './task-usage.css'

type Counts = {
  costBreakdown?: {input:number;read:number;write:number;output:number}
  prefixDiagnostics?: {comparisons:number;conclusive:number;hits:number;measurable:number;tokenCoverage:number;
    prefixUtilization:number|null;estimatedMissedPrefixTokens:number;comparisonReusableTokens:number}
  calls: number; inputTokens: number | null; outputTokens: number | null; cachedInputTokens: number | null
  uncachedInputTokens: number | null; cacheWriteInputTokens: number | null; cacheHitRate: number | null
  estimatedCost: { min: number; max: number; version: string } | null; retryCount: number; latencyMs: number | null
}
type Times = {reported?:number;providerLatencyMs?:number|null;queueWaitMs?:number|null;contextBuildMs?:number|null;
  firstTokenMeanMs?:number|null;firstTokenSamples?:number;toolExecutionMs?:number;activeWallMs?:number;evidenceVerificationMs?:number;presentationMs?:number}
const ms=(n?:number|null)=>n==null?'—':count(n)+' ms'
function Timing({times:t}:{times:Times}) {
  return <div className="usage-numbers">
    <span>排队 {ms(t.queueWaitMs)}</span><span>请求构建 {ms(t.contextBuildMs)}</span>
    <span>服务响应 {ms(t.providerLatencyMs)}</span>
    <span>平均首段文字 {ms(t.firstTokenMeanMs)}（{t.firstTokenSamples ?? 0} 次）</span>
    {t.toolExecutionMs!=null && <span>工具执行 {ms(t.toolExecutionMs)}</span>}
    {t.evidenceVerificationMs!=null && <span>证据核验 {ms(t.evidenceVerificationMs)}</span>}
    {t.presentationMs!=null && <span>答复整理 {ms(t.presentationMs)}</span>}
    {t.activeWallMs!=null && <span>模型与工具活跃时间 {ms(t.activeWallMs)}</span>}
  </div>
}
type Group = Counts & { id: string; timings?: Times }
type Work = { version:1;intentRevisions?:number;intentRestrictions?:number;intentRequired?:number;
  intentConditional?:number;intentRecommended?:number;intentDecisions?:number;intentQuestions?:number;
  readFiles?:number;readWindows?:number;continuations?:number
  approvalPending?:number;approvalDenied?:number;unknownEffects?:number
  compactions?:number; repeatedReads?:number; retrievals?:number; checkpoints?:number
  residentBytes?:number;storageBytes?:number;flushMs?:number;restoreMs?:number
  stages:{state:string;lane:number|null;dependencies:number[]}[]
  changes:{reason:string;affected:number;retained:number;evidence:number}[] }
type Details = Counts & { work?:Work;context?:{estimated:number;limit:number;reserve:number}; timings?:Times; cumulative: Counts; unreported: number; phaseUsage?: Group[]; laneUsage?: Group[]; modelUsage?: Group[]
  replanCount?:number;recoveryDecisions?:Record<string,number>;preventedReplans?:number;verificationReuseCount?:number;evidenceReuseCount?:number
  requests?: Array<{phase:string; comparisonType?:string; comparisonScope?:string;cacheMissReason?:string;historyExtensionValid?:boolean;
    comparisonReusableTokens?:number;estimatedMissedPrefixTokens?:number; firstChangedSegment?:string; sharedPrefixBytes?:number; cacheBoundaryReason?:string;
    cacheMissCategory?:string; toolSetDelta?:{added:number;removed:number;changed:number};prefixSegments?:Array<{cacheSegment:string; bytes:number}>;apiMode?:string;cacheMode?:string;cacheBreakpoints?:number[];prefixChange?:string;reusablePrefixBytes?:number}> }
const names: Record<string,string> = {
  cache_hit:'未发现失配',cache_miss:'前缀失配',comparison_response_not_found:'参考记录过期或缺失',unavailable:'无诊断结果',
  lane:'同一 Lane',parallel:'跨 Lane',review:'复核',tools_changed:'工具变化',model_changed:'模型变化',
  prompt_cache_key_changed:'缓存标识变化',service_tier_changed:'服务等级变化',text_format_changed:'输出格式变化',
  verbosity_changed:'详略设置变化',reasoning_effort_changed:'推理深度变化',input_changed:'输入变化',context_compacted:'上下文压缩',
  cold:'首次观察',tools:'工具定义',prefix:'前缀变化',history:'历史变化',tail:'动态内容',
  'review-evidence':'复核证据','planning-rules':'规划规则','worker-history':'执行历史','incremental-tools':'增量工具','task-contract':'任务契约',
  rules:'公共规则',contract:'任务契约',stage:'阶段上下文',evidence:'共有证据',initial:'首次请求','request-shape':'请求结构变化',messages:'历史变化',append:'追加历史',identical:'输入相同',
  'work-intent':'意图理解',planning:'任务规划',work:'工作执行','worker-first':'工作首轮','worker-follow':'连续执行',
  verification:'阶段复核','final-verification':'最终验收','source-verification':'来源核查','claim-verification':'事实核查',
  'completion-summary':'最终答复',compaction:'上下文压缩',approval:'审批','front-model':'预回复',host:'后台服务',unknown:'未归类',
}
const count = (n?:number|null) => n == null ? '—' : n.toLocaleString('zh-CN',{maximumFractionDigits:0})
const rate = (n:number|null) => n == null ? '—' : (100*n).toFixed(2)+'%'
function price(c:Counts['estimatedCost']) {
  if (!c) return '—'
  const usd = (n:number) => '$'+n.toFixed(4)
  return c.min === c.max ? usd(c.min) : usd(c.min)+' – '+usd(c.max)
}
function Totals({ data }: { data:Counts }) {
  const stats=data.prefixDiagnostics
  return <>
    <div className="usage-figures">
      <span>缓存命中率<strong>{rate(data.cacheHitRate)}</strong></span>
      <span>模型调用<strong>{count(data.calls)} 次</strong></span>
      <span>预估费用<strong>{price(data.estimatedCost)}</strong></span>
    </div>
    {data.cacheHitRate != null && <progress aria-label="输入缓存命中率" value={data.cacheHitRate} max={1}/>}
    <div className="usage-numbers">
      <span>输入 {count(data.inputTokens)}</span><span>缓存读取 {count(data.cachedInputTokens)}</span>
      <span>输出 {count(data.outputTokens)}</span><span>缓存写入 {count(data.cacheWriteInputTokens)}</span>
      <span>未命中 {count(data.uncachedInputTokens)}</span><span>已记录重试 {count(data.retryCount)}</span>
    </div>
    {data.costBreakdown && <details><summary>费用构成</summary>
      <div className="usage-numbers">
        <span>普通输入 ${data.costBreakdown.input.toFixed(6)}</span><span>缓存读取 ${data.costBreakdown.read.toFixed(6)}</span>
        <span>缓存写入 ${data.costBreakdown.write.toFixed(6)}</span><span>输出 ${data.costBreakdown.output.toFixed(6)}</span>
      </div>
    </details>}
    {stats && <details><summary>可复用前缀利用率 · {stats.prefixUtilization==null?'数据不足':rate(stats.prefixUtilization)}</summary>
      <p>服务商诊断 {stats.conclusive} / {stats.comparisons} 次有效，其中 {stats.hits} 次未发现失配。</p>
      <p>可计量 {stats.measurable} 次 · 覆盖率 {rate(stats.tokenCoverage)}{stats.measurable>0 &&
        <> · 参考前缀 {count(stats.comparisonReusableTokens)} · 估计损失 {count(stats.estimatedMissedPrefixTokens)}</>}</p>
      <small>仅按服务商提供的可比前缀估算。覆盖率低于 90% 时隐藏比例，费用以实际用量计算。</small>
    </details>}
    {data.estimatedCost && <small>按 {data.estimatedCost.version} 估算，写入量未知时显示范围。</small>}
  </>
}
function Groups({label,rows}:{label:string;rows:Group[]|undefined}) {
  if (!rows?.length) return null
  return <details><summary>{label}</summary>{rows.map(row =>
    <details key={row.id}><summary><span>{Object.hasOwn(names,row.id) ? names[row.id] : row.id}</span>
      <span>{row.calls} 次 · {rate(row.cacheHitRate)}</span></summary><Totals data={row}/>{row.timings && <Timing times={row.timings}/>}</details>)}</details>
}
const workLabels:Record<string,string>={pending:'等待执行',running:'执行中',verifying:'待验证',passed:'已通过',blocked:'遇到阻塞',
  progress:'询问进度',add:'增加要求',withdraw:'撤销要求',priority:'优先级变化',restrict:'新增限制',modify:'修订要求',replace:'目标调整',repair:'局部修正',verify:'补充验证',replan:'重新规划'}
function WorkSummary({work,context}:Pick<Details,'work'|'context'>){
  if(!context&&work?.version!==1)return null
  return <details><summary>执行阶段与上下文</summary>
    {context&&<p>最近请求估算 {count(context.estimated)} / {count(context.limit)} tokens · 输出预留 {count(context.reserve)}</p>}
    {work?.version===1&&<>
      <div className="usage-numbers"><span>历史压缩 {count(work.compactions)} 次</span><span>执行检查点 {count(work.checkpoints)} 次</span>
        <span>同版本重复读取 {count(work.repeatedReads)} 次</span><span>历史回取 {count(work.retrievals)} 次</span></div>
      {work.readWindows!=null&&<div className="usage-numbers">
        <span>已读取 {count(work.readFiles)} 个文件</span><span>读取 {count(work.readWindows)} 次</span>
        <span>搜索续页 {count(work.continuations)} 次</span>
      </div>}
      {!!work.intentRevisions&&<details><summary>任务理解 · 第 {count(work.intentRevisions)} 版</summary>
        <p>有效限制 {count(work.intentRestrictions)} 项 · 已确认决定 {count(work.intentDecisions)} 项</p>
        <p>环境检查 · 必要 {count(work.intentRequired)} 项 · 有条件 {count(work.intentConditional)} 项 · 建议 {count(work.intentRecommended)} 项</p>
        {!!work.intentQuestions&&<p role="status">等待确认任务范围</p>}
      </details>}
      {!!work.approvalPending&&<p>等待授权 {count(work.approvalPending)} 项</p>}
      {!!work.approvalDenied&&<p>授权未通过 {count(work.approvalDenied)} 项</p>}
      {!!work.unknownEffects&&<p role="status">有 {count(work.unknownEffects)} 项操作结果未知，请先核实执行状态。</p>}
      {work.stages.map((stage,i)=><p key={i}>阶段 {i+1} · {workLabels[stage.state]??'状态未知'}
        {stage.lane!=null&&' · Lane '+stage.lane}{stage.dependencies.length>0&&' · 依赖阶段 '+stage.dependencies.join('、')}</p>)}
      {work.changes.map((item,i)=><p key={i}>{workLabels[item.reason]??'任务变化'} · 影响 {item.affected} 个阶段，保留 {item.retained} 个阶段，证据索引 {item.evidence} 条</p>)}
      {work.residentBytes!=null&&<p>结束时服务进程内存 {(work.residentBytes/1048576).toFixed(1)} MB
        {work.storageBytes!=null&&' · 运行快照 '+(work.storageBytes/1048576).toFixed(2)+' MB'}
        {work.flushMs!=null&&' · 持久化等待 '+ms(work.flushMs)}
        {work.restoreMs!=null&&' · 恢复 '+ms(work.restoreMs)}</p>}
    </>}
  </details>
}
export function TaskUsage({transport,runId,running}:{transport:PulseWebTransport;runId:string;running:boolean}) {
  const [open,setOpen] = useState(false)
  const [value,setValue] = useState<{id:string;data:Details|null;failed?:boolean}>()
  useEffect(() => {
    if (!open) return
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const {usage} = await apiJson<{usage:Details|null}>(transport,'/api/runs/'+encodeURIComponent(runId)+'/usage',{signal:controller.signal})
        if (!controller.signal.aborted) setValue({id:runId,data:usage})
      } catch {
        if (!controller.signal.aborted) setValue({id:runId,data:null,failed:true})
      }
      if (running && !controller.signal.aborted) timer = setTimeout(refresh,4000)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  },[transport,runId,open,running])
  const data = value?.id === runId ? value.data : undefined
  return <details className="task-usage" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>任务用量</summary>
    {open && (data ? <>
      <Totals data={data}/>
      <WorkSummary {...data}/>
      {!!data.unreported && <p>还有 {data.unreported} 次调用缺少用量回执，汇总暂不完整。</p>}
      {data.cumulative?.calls > data.calls && <details><summary>跨轮累计</summary><Totals data={data.cumulative}/></details>}
      {data.timings && <details><summary>耗时分析</summary>
        <Timing times={data.timings}/>
        <small>按 {data.timings.reported ?? 0} 条回执统计。活跃时间合并并行区间，各项耗时可能重叠。首段文字仅统计收到文字流的请求。</small>
      </details>}
      <Groups label="分阶段消耗" rows={data.phaseUsage}/>
      <Groups label="分 Lane 消耗" rows={data.laneUsage}/>
      <Groups label="分模型消耗" rows={data.modelUsage}/>
      {data.recoveryDecisions && <details><summary>任务恢复</summary>
        <p>重新规划 {count(data.replanCount)} 次 · 阻止无进展恢复 {count(data.preventedReplans)} 次</p>
        <p>原阶段修复 {data.recoveryDecisions['repair-in-lane'] ?? 0} 次 · 补充验证 {data.recoveryDecisions['verify-only'] ?? 0} 次</p>
        <p>引用纠正 {data.recoveryDecisions['repair-citation'] ?? 0} 次 · 答复修正 {data.recoveryDecisions['repair-answer'] ?? 0} 次</p>
        <p>证据复用 {count(data.evidenceReuseCount)} 次 · 复核复用 {count(data.verificationReuseCount)} 次</p>
      </details>}
      {!!data.requests?.length && <details><summary>高级诊断</summary>
        <p>最近 {data.requests.length} 条回执。前缀字节数是本地估算，命中率取自服务商。</p>
        {data.requests.map((r,i) => <p key={i}>{names[r.phase] ?? r.phase} · {r.apiMode ?? '—'} · {r.cacheMode ?? '默认策略'} · 断点 {r.cacheBreakpoints?.join(' / ') || '—'} · {names[r.prefixChange ?? ''] ?? '—'} · {count(r.reusablePrefixBytes)} B
          {r.cacheBoundaryReason && <span> · {names[r.cacheBoundaryReason]}</span>}
          {r.firstChangedSegment && <span><br/>本地推断 · {names[r.cacheMissCategory ?? ''] ?? '—'} · 分叉位置 {names[r.firstChangedSegment]} · 共享前缀 {count(r.sharedPrefixBytes)} B</span>}
          {r.historyExtensionValid!=null && <span> · {r.historyExtensionValid?'完整追加':'历史或配置变化'}</span>}
          {r.comparisonScope && <span><br/>服务商诊断 · {names[r.comparisonScope]} · {names[r.comparisonType ?? 'unavailable']}
            {r.cacheMissReason && ' · '+names[r.cacheMissReason]}
            {r.comparisonReusableTokens!=null && ' · 参考前缀 '+count(r.comparisonReusableTokens)}
            {r.estimatedMissedPrefixTokens!=null && ' · 估计损失 '+count(r.estimatedMissedPrefixTokens)}</span>}
          {r.toolSetDelta && <span> · 工具新增 {r.toolSetDelta.added} / 移除 {r.toolSetDelta.removed} / 变更 {r.toolSetDelta.changed}</span>}
          {r.prefixSegments?.map((s,j)=><span key={j}> · {names[s.cacheSegment]} {count(s.bytes)} B</span>)}</p>)}
      </details>}
    </> : <p>{value?.id !== runId ? '正在读取用量…' : value?.failed ? '暂时无法读取用量，重新展开可重试。' : '暂无数据'}</p>)}
  </details>
}
