import type { PlannedTask } from './state.js'
import { namedPaths } from './contract.js'
import { posix } from 'node:path'
import { workspaceRelativePath } from '../workspace-access.js'

export interface StageWorkScope { reads: string[]; writes: string[] }
const canonical = (path: string) => posix.normalize(path.replaceAll('\\','/')).normalize('NFC').toLowerCase()

// Enforce ownership when a different stage explicitly owns a write. A
// shared target is legitimate when both stages declare it and are ordered.
export function reservedWrite(stages: PlannedTask[], current: PlannedTask, target: string, workspaceRoots: readonly string[] = []): boolean {
  const key = canonical(workspaceRelativePath(target, workspaceRoots))
  const owns = (stage: PlannedTask) => stage.scope?.writes.some(path => {
    const root = canonical(workspaceRelativePath(path, workspaceRoots))
    return key === root || key.startsWith(root + '/')
  })
  return !owns(current) && stages.some(stage => stage.id !== current.id && owns(stage))
}

export function stageScope(task: PlannedTask): StageWorkScope {
  const paths = namedPaths(task.goal)
  // A file named as input to an edit is not necessarily a target. Never
  // discard explicit writes or infer independence for an unscoped edit.
  const inputs = new Set(task.scope?.writes.length ? task.scope.reads.map(canonical) : [])
  const inferred = task.kind === 'edit' ? paths.map(canonical).filter(path => !inputs.has(path)) : []
  const writes = [...new Set([...(task.scope?.writes ?? []).map(canonical), ...inferred])]
  const reads = [...new Set([...(task.scope?.reads ?? []), ...paths, ...namedPaths(task.check)].map(canonical))]
  return { reads: reads.filter(path => !writes.includes(path)), writes }
}

/** Order conflicting stages after graph validation. Respect reverse dependencies,
 * never turn a failed prerequisite into a settlement-only dependency. */
export function coordinateStages(tasks: PlannedTask[]): PlannedTask[] {
  const pending = [...tasks], ordered: PlannedTask[] = []
  while (pending.length) {
    const index = pending.findIndex(t => !t.dependsOn.some(id => pending.some(other => other.id === id)))
    if (index < 0) throw new Error('TASK_PLAN_CYCLE')
    ordered.push(pending.splice(index, 1)[0]!)
  }
  const scoped = new Map<string, StageWorkScope>()
  const dependencies = new Map<string,string[]>()
  for (const task of ordered) {
    const paths = stageScope(task)
    const deps = new Set(task.dependsOn)
    for (const [id, earlier] of scoped) {
      if (earlier.writes.some(path => paths.reads.includes(path) || paths.writes.includes(path)) ||
          earlier.reads.some(path => paths.writes.includes(path))) deps.add(id)
    }
    if (deps.size > 8) throw new Error('TASK_PLAN_CONFLICT_CAPACITY')
    dependencies.set(task.id,[...deps])
    scoped.set(task.id,paths)
  }
  return tasks.map(t => ({ ...t, dependsOn: dependencies.get(t.id)! }))
}

/** Host-local, fail before the second mutation. Unknown write sets exclude
 * competing file writes until settlement. Never wait while holding an approval. */
export class WriteCoordinator {
  private readonly owners = new Set<string>()
  async run<T>(targets: string[], operation: () => Promise<T>): Promise<T> {
    const keys = targets.length ? targets.map(canonical) : ['*']
    if (this.owners.has('*') || keys.some(key => this.owners.has(key) || key === '*' && this.owners.size > 0)) {
      throw Object.assign(new Error('WORKSPACE_WRITE_CONFLICT: another operation is changing the target. Recheck its settled version before editing.'), { code: 'WORKSPACE_WRITE_CONFLICT', retryable: false })
    }
    for (const key of keys) this.owners.add(key)
    try { return await operation() } finally { for (const key of keys) this.owners.delete(key) }
  }
}
