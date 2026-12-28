import { z } from 'zod'
import { correctionFor, issueCode } from './review-decision.js'
import { namedPaths } from './contract.js'
import { stageScope } from './work-scope.js'
import type { ControlledTask, TaskControllerState } from './state.js'

export const revisionEvent = z.object({
  version: z.literal(1),
  kind: z.enum([
    'add',
    'modify',
    'withdraw',
    'restrict',
    'priority',
    'progress',
    'replace',
    'verify',
    'repair',
    'replan',
  ]),
  revision: z.number().int().nonnegative(),
  affected: z.array(z.string()).max(256),
  retained: z.number().int().nonnegative(),
  evidence: z.number().int().nonnegative(),
})
type Event = z.infer<typeof revisionEvent>
export function changeKind(text: string): Event['kind'] {
  const msg = text.trim()
  if (
    /^(?:现在|目前|当前)?(?:任务)?(?:进行到哪[里了]*|进度(如何|怎么样|怎样)?|做到哪[里了]*|还要多久|status|progress|how is it going)[?？。!！\s]*$/i.test(
      msg,
    )
  )
    return 'progress'
  if (/推倒重来|改为全新任务|放弃原(?:任务|目标)|replace (?:the )?entire task/i.test(msg)) return 'replace'
  if (/取消|撤销|不再需要|去掉|撤回|\b(?:cancel|withdraw|drop)\b/i.test(msg)) return 'withdraw'
  if (/不要|不得|禁止|不许|仅限|先别|不能|do not|never |don't /i.test(msg)) return 'restrict'
  if (/优先|先处理|先做|prioriti[sz]e/i.test(msg)) return 'priority'
  if (/修改|替换|换成|改成|改为|instead|replace|change /i.test(msg)) return 'modify'
  if (
    /另外|同时|也要|追加|还要|还需|再加|再做|再写|补充|此外|新增|增加|加上|顺便|\b(?:also|add|additionally|in addition)\b/i.test(
      msg,
    )
  )
    return 'add'
  return 'modify'
}
export function downstream(tasks: ControlledTask[], seeds: string[]) {
  const affected = new Set(seeds)
  for (let size = -1; size !== affected.size; ) {
    size = affected.size
    for (const t of tasks) if (t.dependsOn.some((id) => affected.has(id))) affected.add(t.id)
  }
  return affected
}
export function revisionScope(tasks: ControlledTask[], message: string) {
  const kind = changeKind(message)
  const paths = namedPaths(message.replace(/取消|撤销|不再需要|去掉|先别/g, ' ')).map((x) => x.toLowerCase())
  const hit = tasks.filter((t) => {
    const p = stageScope(t)
    return [...p.writes, ...p.reads].some((x) => paths.includes(x))
  })
  const global = kind === 'replace' || (!hit.length && !['add', 'priority', 'progress'].includes(kind))
  const affected = downstream(
    tasks,
    tasks.filter((t) => global || t.status !== 'passed' || (kind !== 'priority' && hit.includes(t))).map((t) => t.id),
  )
  return { kind, affected, retained: tasks.filter((t) => !affected.has(t.id)) }
}
export function recordRevision(
  state: TaskControllerState,
  kind: Event['kind'],
  affected: Set<string>,
  retained: number,
) {
  state.changes = [
    ...(state.changes ?? []),
    {
      version: 1 as const,
      kind,
      revision: state.revision,
      affected: [...affected],
      retained,
      evidence: state.evidenceIndex?.length ?? 0,
    },
  ].slice(-32)
}

// Only repair an unambiguous gap against existing stage ownership. Reopen
// downstream verifications without granting them authority to rewrite inputs.
export function repairSet(
  tasks: ControlledTask[],
  criteria: Array<{ criterionId: string; status: string; rationale: string }>,
) {
  const failed = criteria.filter((c) => c.status !== 'passed')
  if (
    !failed.length ||
    tasks.some((t) => t.status !== 'passed') ||
    failed.some(c => !c.rationale.startsWith('EVIDENCE_REQUIRED:') && !['report','verify','edit'].includes(correctionFor(issueCode(c.rationale)) ?? ''))
  )
    return
  const ids = new Set<string>()
  const edits = new Set<string>(), reports = new Set<string>(), checks = new Set<string>()
  for (const c of failed) {
    const owner = tasks.filter((t) => t.criterionIds.includes(c.criterionId))
    if (owner.length !== 1) return
    const task=owner[0]!
    const action=correctionFor(issueCode(c.rationale))
    if (action==='edit') {
      if (task.kind!=='edit' || !task.scope?.writes.length) return
      edits.add(task.id)
    } else if (action==='report') reports.add(task.id)
    else checks.add(task.id)
    ids.add(task.id)
  }
  const verify=downstream(tasks,[...edits,...checks])
  for (const id of verify) reports.delete(id)
  const affected = new Set([...ids,...verify])
  return {
    affected, edits, reports,
    note: failed
      .map((c) => c.rationale)
      .join('\n')
      .slice(0, 700),
  }
}

export function checkpointView(state: TaskControllerState) {
  return {
    version: 1,
    revision: state.revision,
    latest: state.changes?.at(-1),
    remaining: Math.max(0, state.maxTurns - state.usedTurns),
    stages: state.tasks
      .slice(-12)
      .map((t) => ({
        id: t.id,
        status: t.status,
        dependsOn: t.dependsOn,
        criteria: t.criterionIds,
        refs: t.evidenceRefs.slice(-4),
        next: t.nextAction?.slice(0, 240),
        failure: t.failure?.code,
      })),
    previous: state.recoveryAttempts
      ?.slice(-3)
      .map((a) => ({ result: a.result, codes: a.failures.slice(0, 3).map((f) => f.code) })),
  }
}

// Automatic discovery is deliberately narrower than the tool's availability.
// Never infer repo-wide read permission from the number of requested files.
export function discoverBeforePlan(goal: string) {
  return (
    /(?:分析|梳理|调查|检查|理解|探索|调研|重构)(?:一下)?(?:整个|全量|当前|这个|大型)?(?:代码库|仓库|项目结构|项目依赖)|全仓(?:库)?(?:搜索|分析)|\b(?:inspect|survey|map|analy[sz]e|explore|refactor) (?:the )?(?:whole |entire )?(?:repo(?:sitory)?|monorepo|codebase)\b/i.test(
      goal,
    ) &&
    !/不要|不得|不许|只[能读看]|仅|禁止|不能|排除|限于|不允许|除外|跳过|\b(?:skip|except|exclude|avoid|only|never|not|without|don't|restricted)\b/i.test(
      goal,
    )
  )
}

// A cancelled run may have settled replans before the final TaskOutcome exists.
export function controllerReplanCount(state: TaskControllerState | undefined, fallback = 0) {
  if (!state) return fallback
  const retries = state.recoveryDecisions?.['replan-scope'] ?? (state.recoveryDecisions ? 0 : state.goalRecoveries)
  return Math.max(fallback, state.revision - 1 + retries)
}
