import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskUsage } from '../src/TaskUsage.js'
afterEach(cleanup)

it('loads metrics only on demand and distinguishes missing writes from zero',async()=>{
  const total={calls:2,cacheHitRate:.75,inputTokens:100,cachedInputTokens:75,cacheWriteInputTokens:null,estimatedCost:{min:.001,max:.002,version:'test'}}
  const request=vi.fn(async()=>Response.json({usage:{...total,cumulative:{...total,calls:4},phaseUsage:[{...total,id:'verification'}]}}))
  render(<TaskUsage runId="run-x" running={false} transport={{request,subscribe:()=>()=>{}}}/>)
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('任务用量'))
  expect(await screen.findByText('分阶段消耗')).toBeTruthy()
  expect(screen.getByText('跨轮累计')).toBeTruthy()
  expect(screen.getAllByText('75.00%').length).toBeGreaterThan(0)
  expect(screen.getAllByText('缓存写入 —').length).toBeGreaterThan(0)
  expect(screen.queryByText('高级诊断')).toBeNull()
})
it('keeps a legacy trace readable when its ledger has no detail',async()=>{
  render(<TaskUsage runId="run-x" running={false} transport={{request:async()=>Response.json({usage:null}),subscribe:()=>()=>{}}}/>)
  fireEvent.click(screen.getByText('任务用量'))
  expect(await screen.findByText('暂无数据')).toBeTruthy()
})

it('distinguishes replans from local corrections and labels prefix estimates',async()=>{
  const usage={calls:2,replanCount:1,preventedReplans:2,recoveryDecisions:{'repair-in-lane':3},
    requests:[{phase:'work',firstChangedSegment:'contract',cacheBoundaryReason:'incremental-tools',sharedPrefixBytes:500,
      cacheMissCategory:'prefix',toolSetDelta:{added:5,removed:0,changed:0},prefixSegments:[{cacheSegment:'rules',bytes:123}]}]}
  render(<TaskUsage runId="run-x" running={false} transport={{request:async()=>Response.json({usage}),subscribe:()=>()=>{}}}/>)
  fireEvent.click(screen.getByText('任务用量'))
  fireEvent.click(await screen.findByText('任务恢复'))
  expect(screen.getByText(/重新规划 1 次 · 阻止无进展恢复 2 次/)).toBeTruthy()
  expect(screen.getByText(/原阶段修复 3 次/)).toBeTruthy()
  fireEvent.click(screen.getByText('高级诊断'))
  expect(screen.getByText(/共享前缀 500 B/)).toBeTruthy()
  expect(screen.getByText(/工具新增 5/)).toBeTruthy()
  expect(screen.getByText(/增量工具/)).toBeTruthy()
  expect(screen.getByText(/公共规则 123 B/)).toBeTruthy()
})

it('explains overlapping time and shows unknown rather than zero for absent text streams',async()=>{
  const usage={calls:2,timings:{reported:2,activeWallMs:100,providerLatencyMs:140,firstTokenSamples:0,queueWaitMs:0}}
  render(<TaskUsage runId="run-x" running={false} transport={{request:async()=>Response.json({usage}),subscribe:()=>()=>{}}}/>)
  fireEvent.click(screen.getByText('任务用量'))
  fireEvent.click(await screen.findByText('耗时分析'))
  expect(screen.getByText('排队 0 ms')).toBeTruthy()
  expect(screen.getByText('模型与工具活跃时间 100 ms')).toBeTruthy()
  expect(screen.getByText('平均首段文字 —（0 次）')).toBeTruthy()
  expect(screen.getByText(/合并并行区间/)).toBeTruthy()
})
it('does not confuse diagnostic coverage with paid cache reuse',async()=>{
  const usage={calls:3,cacheHitRate:.75,prefixDiagnostics:{comparisons:2,conclusive:2,hits:1,measurable:1,tokenCoverage:.5,
    prefixUtilization:null,comparisonReusableTokens:1000,estimatedMissedPrefixTokens:120},
    requests:[{phase:'worker-follow',comparisonScope:'lane',comparisonType:'cache_miss',cacheMissReason:'tools_changed',historyExtensionValid:false}]}
  render(<TaskUsage runId="run-x" running={false} transport={{request:async()=>Response.json({usage}),subscribe:()=>()=>{}}}/>)
  fireEvent.click(screen.getByText('任务用量'))
  fireEvent.click(await screen.findByText(/可复用前缀利用率 · 数据不足/))
  expect(screen.getByText(/覆盖率 50.00%/)).toBeTruthy()
  expect(screen.getByText('75.00%')).toBeTruthy()
  fireEvent.click(screen.getByText('高级诊断'))
  expect(screen.getByText(/服务商诊断 · 同一 Lane · 前缀失配 · 工具变化/)).toBeTruthy()
})
it('shows a measured weighted prefix ratio separately from the cost categories',async()=>{
  const usage={calls:3,cacheHitRate:.75,costBreakdown:{input:.002,read:.001,write:.00002,output:.01},
    prefixDiagnostics:{comparisons:2,conclusive:2,hits:1,measurable:2,tokenCoverage:1,
      prefixUtilization:.975,comparisonReusableTokens:4000,estimatedMissedPrefixTokens:100}}
  render(<TaskUsage runId="run-x" running={false} transport={{request:async()=>Response.json({usage}),subscribe:()=>()=>{}}}/>)
  fireEvent.click(screen.getByText('任务用量'))
  fireEvent.click(await screen.findByText('费用构成'))
  expect(screen.getByText(/可复用前缀利用率 · 97.50%/)).toBeTruthy()
  expect(screen.getByText('缓存写入 $0.000020')).toBeTruthy()
})
it('shows measured context, dependencies and recovery without fabricated estimates',async()=>{
 const usage={calls:1,context:{estimated:912,limit:2048,reserve:256},work:{version:1,
   stages:[{state:'verifying',lane:2,dependencies:[1]}],changes:[{reason:'verify',affected:1,retained:2,evidence:4}],readWindows:17,readFiles:9,continuations:2,approvalDenied:1,unknownEffects:1,compactions:3,intentRevisions:2,intentRestrictions:1,intentRequired:1,intentConditional:2,intentRecommended:3,intentQuestions:1,intentDecisions:1}}
 render(<TaskUsage runId="run-a" running={false} transport={{request:async()=>Response.json({usage}),subscribe:()=>()=>{}}}/>)
 fireEvent.click(screen.getByText('任务用量'))
 fireEvent.click(await screen.findByText('执行阶段与上下文'))
 expect(screen.getByText(/阶段 1 · 待验证/).textContent).toContain('Lane 2')
 expect(screen.getByText(/已读取 9 个文件/)).toBeTruthy()
 expect(screen.getByText(/授权未通过 1 项/)).toBeTruthy()
 expect(screen.getByText(/1 项操作结果未知/)).toBeTruthy()
 fireEvent.click(screen.getByText(/任务理解 · 第 2 版/))
 expect(screen.getByText(/有效限制 1 项 · 已确认决定 1 项/)).toBeTruthy()
 expect(screen.getByText(/必要 1 项 · 有条件 2 项 · 建议 3 项/)).toBeTruthy()
 expect(screen.getByText(/等待确认任务范围/)).toBeTruthy()
 expect(screen.getByText(/历史压缩 3 次/)).toBeTruthy()
 expect(screen.getByText(/保留 2 个阶段/)).toBeTruthy()
})
