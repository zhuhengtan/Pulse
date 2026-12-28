import type { ControlledTask } from './state.js'

/** Layout hints only. Selection and freshness checks remain with the Host.
 * Group public file evidence retained across reviews, leaving transient
 * lookups and reviewer-only citations in the changing tail. */
export function reviewReceiptGroups(tasks: ControlledTask[], tool: (ref: string) => string | undefined, dependencies: string[], activeId?:string) {
  if (!tasks.length) return []
  if (tasks.length===1) return 'all'
  // Scope the prefix to the reviewed dependency closure, even for plans
  // whose array isn't topological. The adapter intersects with actual rows.
  const consumed = new Set(tasks.flatMap(t=>t.dependsOn))
  const leaves = tasks.filter(t=>!consumed.has(t.id))
  const active = tasks.find(t=>t.id===activeId && t.candidateRef && t.status!=='passed')
  const target = active ?? (leaves.length===1 ? leaves[0] : undefined)
  if (!target?.candidateRef) return []
  const byId = new Map(tasks.map(t=>[t.id,t]))
  const ordered: ControlledTask[] = [], seen = new Set([target.id])
  function visit(id:string) {
    if (seen.has(id)) return
    seen.add(id)
    const task = byId.get(id)
    if (!task || task.status!=='passed') return
    task.dependsOn.forEach(visit)
    ordered.push(task)
  }
  target.dependsOn.forEach(visit)
  ordered.push(target)
  const group = (task:ControlledTask) => [...new Set([...task.evidenceRefs,...(task.contextRefs ?? []),
    ...(task===target ? dependencies : [])])].filter(ref=>['fs.read','fs.write','fs.apply_patch','shell.exec'].includes(tool(ref) ?? ''))
  const groups = [group(ordered[0]!)]
  if (ordered.length>1) groups.push([...ordered.slice(1).flatMap(group),target.candidateRef])
  return groups.filter(g=>g.length>0)
}
