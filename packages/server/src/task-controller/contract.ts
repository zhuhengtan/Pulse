import { compileSource, namedPaths, intentClauses, explanatory, change } from './source-contract.js'
import { isBuild, compiledCoverage, coverageKinds, explicitCheckRevision, type Coverage } from './coverage.js'
import type { AcceptanceCriterion, TaskRecord } from '../task.js'

// New controlled runs share the existing 4 MB total memory envelope. A long
// lane can pin more than 1 MB of receipts and their provenance even after
// history compaction. Storage snapshots restore their original limits.
export const workStoragePolicy = { maxResultBytes: 2_000_000, maxEventLogBytes: 1_500_000 } as const

export type ExecutionProfile = 'lookup' | 'local' | 'project' | 'extended'
export interface EvidenceRequirement {
  requiredChecks?: Coverage[]
  criterionId: string
  paths: string[]
  outputs: string[]
  choices?: string[][]
  commands: string[]
  sourceLocations?: true
  literal?: string
  behavior?: 'cli-rejection' | 'tests'
  constraints: string[]
  actions: string[]
}
export interface TaskContract {
  version: 1
  profile: ExecutionProfile
  lookupPath?: string
  requirements: EvidenceRequirement[]
}
type Source = Pick<TaskRecord, 'intent' | 'objective' | 'acceptanceCriteria' | 'acceptanceChecks' | 'continuedFromRunId'>

export { namedPaths, intentClauses } from './source-contract.js'
/** Resolve only clear mixed/quoted cases. A planning hint never grants authority. */
export function explicitEditIntent(goal: string, clauses = intentClauses(goal)): boolean | undefined {
  const { actions, constraints } = clauses
  if (explanatory.test(goal) && !actions.some((s) => change.test(s))) return false
  if (actions.some((s) => /(?:保存|写入|写出|输出|生成)(?:到|为|至)\s*/.test(s) && namedPaths(s).length)) return true
  if (
    constraints.length &&
    actions.some((s) => /^(?:请|帮我|先|\s)*(?:修复|实现|创建|修改|新增|更新|fix\b|implement\b|create\b|update\b)/i.test(s)) &&
    !constraints.some((s) => /(?:修改|编辑|写入)(?:任何|所有)?(?:文件|代码)|只读|read[- ]only|(?:edit|change) (?:any )?files/i.test(s))
  )
    return true
  return undefined
}

// Narrow allowlist. Anything requiring interpretation, another file or an action uses the full planner.
export function scalarLookup(source: Source): string | undefined {
  if (source.acceptanceCriteria.length !== 1 || source.acceptanceChecks?.length || source.continuedFromRunId) return
  const match =
    /^(?:请\s*)?(?:读取|查看|read)\s*`?([a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.txt)`?\s*(?:(?:并|，)?告诉我(?:当前)?(?:主题|值|内容)|and (?:show|return) (?:its )?(?:value|contents))?[。.!！]?$/i.exec(
      source.objective.trim()
    )
  return match?.[1]
}
export function literalDelivery(source: Source): string | undefined {
  if (source.continuedFromRunId || source.acceptanceChecks?.length || source.acceptanceCriteria.length !== 1) return
  const request =
    /^(?:请\s*)?(?:创建|新建|create\s+)\s*([a-zA-Z0-9_-]+\.txt)[,，]\s*(?:文件内容|内容|contents?)\s*(?:必须|must\s*)?(?:为|是|等于|be|is|=)\s*(?:exactly\s+)?(?:[+-]?\d+|["“][\p{L}\d_-]{1,64}["”])[。.!！]?$/iu.exec(
      source.objective.trim()
    )
  if (!request) return
  const req = requirement(source.acceptanceCriteria[0]!, source.objective)
  return req.literal !== undefined && req.outputs[0] === request[1] ? request[1] : undefined
}

function requirement(c: AcceptanceCriterion, objective: string): EvidenceRequirement {
  const compiled = compileSource(c.description)
  const { actions, constraints } = compiled
  const text = compiled.syntax.mandatory.join(' ')
  const paths = compiled.writePaths
  const { outputs, commands } = compiled
  const literal =
    /(?:文件内容|内容|content(?:s)?)\s*(?:必须|应当|应|must\s*)?(?:为|是|等于|be|is|=)\s*(?:exactly\s+)?(?:[`"“「]([^`"”」\n]+)[`"”」]|([+-]?\d+(?:\.\d+)?))\s*[。.!！]?\s*$/i.exec(
      c.description
    )
  const cli =
    /命令行|\bCLI\b/i.test(objective) &&
    /(?:错误|无效|非法)参数|invalid (?:arguments?|options?)/i.test(text) &&
    /拒绝|报错|失败|\b(?:reject|fail|error)\b/i.test(text)
  const tests = /(?:运行|执行|跑一下|跑)(?:相关|单元|全部|所有|回归)?测试|\brun (?:the |all )?tests\b/i.test(text)
  const requiredChecks = compiledCoverage(compiled)
  return {
    ...(requiredChecks.length ? { requiredChecks } : {}),
    criterionId: c.id,
    paths: [...new Set(paths)],
    outputs: [...new Set(outputs)],
    ...(compiled.choices.length ? { choices: compiled.choices } : {}),
    commands: [...new Set(commands)],
    ...(outputs.length && actions.some(action => action.includes('file:line')) ? { sourceLocations: true as const } : {}),
    actions,
    constraints,
    ...(literal && (outputs.length || paths.length) ? { literal: (literal[1] ?? literal[2])! } : {}),
    ...(cli ? { behavior: 'cli-rejection' as const } : tests ? { behavior: 'tests' as const } : {}),
  }
}
export function taskContract(source: Source): TaskContract {
  const lookupPath = scalarLookup(source)
  const requirements = source.acceptanceCriteria.map((c) => requirement(c, source.objective))
  // Apply user revisions in order. Planning suggestions and recovery notes never
  // upgrade a check or waive an existing obligation.
  // A waiver belongs to the complete revision, never a masked excerpt.
  // Replay the owners in order so a later new requirement cannot silently
  // re-activate a retired requirement in a previously completed stage.
  const original = compiledCoverage(compileSource(source.objective))
  const originalOwners = requirements.filter((req) => !req.criterionId.startsWith('update-'))
  for (const kind of original) {
    if (originalOwners[0] && !originalOwners.some((r) => r.requiredChecks?.includes(kind)))
      (originalOwners[0].requiredChecks ??= []).push(kind)
  }
  const revisions = source.acceptanceCriteria.filter((c) => c.id.startsWith('update-'))
  const retired = new Set<Coverage>()
  const descriptions = new Map(revisions.map((c) => [c.id, c.description]))
  for (const req of [...requirements].reverse()) {
    if (req.requiredChecks?.length && retired.size) {
      if (retired.has('build') && req.requiredChecks.includes('build'))
        req.commands = req.commands.filter((cmd) => !isBuild(cmd.split(/\s+/)))
      req.requiredChecks = req.requiredChecks.filter((kind) => !retired.has(kind))
      if (!req.requiredChecks.length) delete req.requiredChecks
    }
    const revision = descriptions.get(req.criterionId)
    if (revision) for (const kind of coverageKinds) if (explicitCheckRevision(revision, kind)) retired.add(kind)
  }
  // A proposal may add evidence obligations. It cannot weaken an existing one.
  for (const rule of source.intent?.rules ?? []) {
    const kind = rule.check
    if (!kind || rule.supersededBy || rule.kind !== 'verify' || rule.level !== 'required') continue
    const owners = requirements.filter((r) => rule.criteria.includes(r.criterionId))
    const candidates = owners.length ? owners : requirements
    if (candidates.some((r) => r.requiredChecks?.includes(kind))) continue
    const req =
      candidates.find((r) => source.acceptanceCriteria.some((c) => c.id === r.criterionId && c.description.includes(rule.quote))) ??
      candidates[0]
    if (req) (req.requiredChecks ??= []).push(kind)
  }
  const profile = lookupPath
    ? 'lookup'
    : requirements.length > 4 || /并行|长期|跨模块|\bparallel\b/i.test(source.objective)
    ? 'extended'
    : requirements.length === 1 &&
      requirements[0]?.paths.length === 1 &&
      !requirements[0].commands.length &&
      !requirements[0].behavior &&
      !source.acceptanceChecks?.length
    ? 'local'
    : 'project'
  return { version: 1, profile, ...(lookupPath ? { lookupPath } : {}), requirements }
}

// A local reviewer can report missing coverage only for its own part of
// the contract. Final verification still consumes every requirement.
export function stageObligations(contract: TaskContract, stage: { id: string; criterionIds: string[] }, intent?: Source['intent']) {
  const checks = new Set<Coverage>()
  const global = new Set<Coverage>()
  for (const rule of intent?.rules ?? []) {
    if (rule.kind === 'verify' && rule.check && rule.level === 'required' && !rule.supersededBy && rule.stageIds?.includes(stage.id))
      checks.add(rule.check)
  }
  for (const req of contract.requirements) {
    for (const kind of req.requiredChecks ?? []) global.add(kind)
    if (!stage.criterionIds.includes(req.criterionId)) continue
    for (const kind of req.requiredChecks ?? []) {
      const owners = intent?.rules.filter(
        (r) =>
          r.kind === 'verify' && !r.supersededBy && r.level === 'required' && r.check === kind && r.criteria.includes(req.criterionId)
      )
      if (owners?.length && owners.every((r) => r.stageIds?.length && !r.stageIds.includes(stage.id))) continue
      checks.add(kind)
    }
  }
  return {
    missing: (reported: Coverage[] = []) => reported.find((kind) => checks.has(kind)),
    // Unknown optional checks remain visible. A mandatory check owned by
    // another stage must not leak into the final list of skipped checks.
    local: (reported: Coverage[] = []) => reported.filter((kind) => !global.has(kind) || checks.has(kind)),
  }
}
