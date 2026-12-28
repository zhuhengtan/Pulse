/** Portable professional guidance. Never enables a capability or expands authority. */
export const workGuides = [
  ['engineering','软件工程',/代码|编程|开发|重构|接口|模块|实现|\b(?:code|refactor|implement|api|module)\b/i,
    'Trace the public entry through callers and data formats with search or LSP. Preserve local conventions, unrelated edits and compatibility. Make the smallest coherent patch. Exercise the changed behavior through the project runner and check a neighboring case.'],
  ['debug','故障诊断',/故障|修复|报错|异常|崩溃|\b(?:bug|debug|fix|crash)\b/i,
    'Reproduce the first actionable failure before editing. Separate user input, environment, fixture and product errors. Test one falsifiable cause at a time. Repeat the original failing case on the repaired version and verify recovery after restart if relevant.'],
  ['review','代码审查',/代码审查|审查代码|代码评审|\bcode review\b/i,
    'Review without editing unless separately asked. Follow changed data across call sites. Rank actionable regressions by impact and likelihood. Cite file and line, trigger, expected behavior and missing regression. Separate confirmed defects from open questions.'],
  ['ui','前端与交互',/页面|界面|前端|交互设计|\b(?:UI|frontend|layout)\b/i,
    'Use existing visual tokens and real content. Exercise keyboard, pointer and relevant touch paths. Check small and large viewports, focus, loading, error and empty states. Inspect rendered output for overlap and clipping. Report any unobserved state.'],
  ['tests','测试设计',/测试|回归|用例|\b(?:tests?|regression|pytest|vitest)\b/i,
    'Test the public behavior using a positive control, a relevant failure and a boundary. Keep independent assertions and existing fixtures intact. Verify actual discovery, counts and exit status. Distinguish a simulated adapter from a real integration.'],
  ['data','数据分析',/数据分析|统计|清洗|报表|分析数据|\b(?:csv|dataset|analytics)\b/i,
    'Inspect schema, units, time zones, nulls, duplicates and sampling. Preserve raw inputs. Reconcile input and output counts and totals. Spot-check derived values using a second method. Document exclusions and uncertainty.'],
  ['sheets','电子表格',/表格|公式|工作簿|excel|xlsx/i,
    'Inspect sheet names, ranges and types. Preserve formulas and styles outside scope. Verify references, totals, number formats and error cells after reopening. Cached values alone cannot prove recalculation.'],
  ['documents','文档制作',/文档|排版|docx|\bword\b/i,
    'Organize for the intended reader with consistent headings, lists and tables. Reopen the file, reconcile requested sections and references, and inspect rendered pages for wrapping, clipping and orphan headings when available.'],
  ['slides','演示文稿',/幻灯片|演示文稿|pptx?|\bslides\b/i,
    'Build a narrative with one takeaway per slide, legible text and meaningful illustrations. Reopen in slide order. Inspect every available rendered slide for overlap, cropping and contrast. Distinguish text extraction from visual review.'],
  ['research','资料研究',/研究|调研|来源|引用|\b(?:research|citations?|sources?)\b/i,
    'Prefer primary sources. Check dates, scope, numbers and contradictory evidence directly against retrieved text. Attach a relevant citation to each material factual claim. Distinguish inference from observation and flag evidence gaps.'],
  ['browser','浏览器自动化',/浏览器|网页|browser|playwright/i,
    'Check capability.status and use the internal browser by default. Observe the current target before interacting. Use stable labels, then observe the resulting state without reloading or replaying a one-time action. Preserve sessions and pending forms.'],
  ['files','文件整理',/整理文件|文件整理|归档|批量重命名|重名|organize files|rename files/i,
    'Inventory before changes. Check collisions and ambiguous destinations, preserve originals and metadata, and never silently overwrite. Reconcile paths, counts and hashes. Describe any skipped items and how the mapping can be reversed.'],
] as const

export function selectGuides(goal: string) {
  return workGuides.filter(([, , pattern]) => pattern.test(goal)).slice(0, 3)
}
export const professionalSkills = workGuides.map(([key, title, , guidance]) => {
  const name = 'pulse-' + key
  return { name, title, description: title + '工作方法与交付检查', content: '---\nname: ' + name + '\ndescription: ' + title + '工作方法与交付检查\n---\n# ' + title + '\n' + guidance }
})
