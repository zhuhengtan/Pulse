import { posix } from 'node:path'
import { compileSource, inspection } from './source-contract.js'
import { intentClauses, namedPaths, type TaskContract } from './contract.js'
import { normalizeStageKinds, type PlannedTask } from './state.js'
import { intentBoundary, intentSourceId, type IntentState } from './intent.js'
import { assertExplicitToolRestriction, filePolicy } from './explicit-restrictions.js'
import { workspaceRelativePath } from '../workspace-access.js'

const mutation =
  /增加|修改|生成|编辑|创建|写入|保存到|修复|新增|实现|更新|重构|接入|扩展|写出|提取为|\b(?:write|edit|fix|implement|create|add|update|refactor|modify|save)\b/i

const readOnly =
  /(?:只读|仅(?:检查|分析|审查)|不(?:要|得|允许|许)|禁止|无需).{0,8}(?:任何文件|所有文件|改动代码|修改文件|写入文件)|\bread[- ]only\b|\b(?:never|do not|don't) (?:edit|modify|change|write) (?:any )?files/i
const same = (a: string, b: string) => a.replace(/^\.\//, '') === b.replace(/^\.\//, '')

/** Resolve planner spelling only. A real absolute path remains governed by
 * the tool boundary. A proposed /file can bind to an explicitly listed file
 * when the original contract names it relative to the workspace. The normal
 * intent and tool guards still decide whether any operation is permitted. */
export function bindPlannedWorkspacePaths(tasks: PlannedTask[], objective: string, roots: readonly string[], bindListedAliases: boolean) {
  if (!roots.length) return tasks
  const policy = bindListedAliases ? filePolicy(objective,undefined,roots) : undefined
  const paths = (values: string[]) => [...new Set(values.map(path => {
    const scoped = workspaceRelativePath(path,roots)
    if (!policy || scoped !== path || !path.startsWith('/') || objective.includes(path)) return scoped
    const target = path.slice(1)
    if (!target || posix.isAbsolute(target) || target.includes('\\') || target.includes(':') ||
        posix.normalize(target) !== target || target === '..' || target.startsWith('../')) return scoped
    return policy.explicitlyLists(target) && policy.allows(target) ? target : scoped
  }))]
  return tasks.map(task=>task.scope ? {...task,scope:{reads:paths(task.scope.reads),writes:paths(task.scope.writes)}} : task)
}

/** A declared destination is not authority. Require an actionable user request
 * and distinguish the scope of an inspection from a promised deliverable. */
export function resolveStageIntents(
  tasks: PlannedTask[],
  objective: string,
  contract?: TaskContract,
  context?: { intent: IntentState; runId: string; updates: string[]; workspaceRoots?: readonly string[]; inferUnscopedOutputs?: boolean }
) {
  const sources = [objective, ...(context?.updates ?? [])]
  const inferred = new Map<string, Set<string>>()
  // A missing scope can be recovered only for an exact original deliverable
  // with one producing stage. Keep explicit read-only scopes and revisions.
  if (context?.inferUnscopedOutputs && !context.updates.length && contract) {
    const possibleOwners = new Map<string, Set<string>>()
    for (const req of contract.requirements) {
      for (const path of req.outputs) {
        if (tasks.some(task => task.scope?.writes.some(target => same(target, path)))) continue
        const owners = possibleOwners.get(path) ?? new Set<string>()
        for (const task of tasks)
          if (!task.scope && task.criterionIds.includes(req.criterionId) &&
              (task.kind === undefined || task.kind === 'edit') && !inspection.test(task.goal))
            owners.add(task.id)
        possibleOwners.set(path, owners)
      }
    }
    for (const [path, owners] of possibleOwners) {
      if (owners.size !== 1) continue
      const [id] = owners
      const paths = inferred.get(id!) ?? new Set<string>()
      paths.add(path)
      inferred.set(id!, paths)
    }
  }
  return tasks.map((task) => {
    const policies = sources.map((request, i) => {
      const boundary =
        context &&
        intentBoundary(context.intent, context.runId, task, i === 0 ? context.runId : intentSourceId(context.intent, request))
      return { request, boundary, view: filePolicy(request, boundary, context?.workspaceRoots) }
    })
    const paths = inferred.get(task.id)
    const candidate = paths ? { ...task, scope: { reads: [], writes: [...paths] } } : task
    return classify([candidate], policies.map((p) => p.view.text).join('\n'), contract, (path) => {
      for (const p of policies) assertExplicitToolRestriction(p.request, 'fs.write', { path }, p.boundary, context?.workspaceRoots)
    }, path => policies.some(p => p.view.explicitlyLists(path)))[0]!
  })
}

function classify(tasks: PlannedTask[], objective: string, contract: TaskContract | undefined, check: (path: string) => void, listsWrite: (path: string) => boolean) {
  const classified = normalizeStageKinds(tasks, true, true, true, true, true)
  const clauses = intentClauses(objective)
  const requested = clauses.actions.filter((s) => !inspection.test(s) && mutation.test(s))
  const restricted =
    clauses.constraints.some((s) => readOnly.test(s)) ||
    /^(?:请)?(?:全程只读|整个任务只读|只读[。。，,！]|review only[.,!])/i.test(objective.trim()) ||
    (!requested.length && /^(?:请)?(?:只读|仅检查|仅分析|仅审查|read[- ]only\b)/i.test(objective.trim()))
  return tasks.map((task, index) => {
    const fallback = classified[index]!
    const writes = task.scope?.writes ?? []
    if (restricted) return { ...task, kind: 'verify' as const, scope: { reads: task.scope?.reads ?? [], writes: [] } }
    // Do not invent an empty file scope for an ordinary execution check.
    if (!writes.length) return fallback
    if (
      !requested.length &&
      !contract?.requirements.some((r) => r.outputs.length) &&
      clauses.actions.every((s) => inspection.test(s)) &&
      !mutation.test(objective)
    )
      return { ...task, kind: 'verify' as const, scope: { reads: task.scope?.reads ?? [], writes: [] } }
    for (const path of writes) {
      try {
        check(path)
      } catch {
        return { ...task, kind: 'verify' as const }
      }
    }
    const requirements = contract?.requirements.filter(r => task.criterionIds.includes(r.criterionId)) ?? []
    const outputs = requirements.flatMap(r => r.outputs)
    const ownsOutput = writes.some(path => outputs.some(output => same(output, path)))
    const checkOutputs = compileSource(task.check).outputs
    const ownsDeclaredOutput = writes.every(path => listsWrite(path) && checkOutputs.some(output=>same(output,path)) &&
      requirements.some(requirement=>requirement.actions.some(action=>namedPaths(action).some(operand=>same(operand,path)))))
    const ownsListedChange = writes.every(listsWrite) &&
      requirements.some(r => r.actions.some(action => requested.includes(action)))
    const target = ownsOutput || writes.some(path => requested.some(clause => namedPaths(clause).some(operand => same(operand, path))))
    const action = intentClauses(task.goal).actions.some((s) => !inspection.test(s) && mutation.test(s))
    // A scope grounded in this stage's original output criterion is sufficient
    // for delivery even if the model describes the transformation without a
    // write verb. This inference does not reclassify an explicit verifier.
    if ((ownsOutput || ownsListedChange || ownsDeclaredOutput) && task.kind !== 'verify' && !inspection.test(task.goal)) return { ...task, kind: 'edit' as const }
    // A path mentioned only for inspection is not an instruction to edit it.
    if (!action && inspection.test(task.goal) && !task.deliverableId && !target) return { ...task, kind: 'verify' as const }
    if ((task.kind === 'edit' && (requested.length || target) && (action || task.deliverableId || target)) || (target && action))
      return { ...task, kind: 'edit' as const }
    return fallback
  })
}

export const reviewBoundary =
  'Only requested deliverables, explicit checks, safety and evidence needed to establish correct behavior are mandatory. When validation is unspecified, accept relevant sufficient checks and disclose unavailable optional coverage. Do not require an absent build system, browser or external environment just because a planner suggested it. Missing critical behavior evidence still blocks. Identify the unmet original criterion, risk and smallest authorized correction. Review only assigned writes and dependencies. Never ask a branch to account for sibling writes.'
