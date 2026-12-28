import type { JsonValue, StepContext } from '@hunterzhu/pulse-runtime'
import { aggregateInput, aggregateOutput, assertPublicSelection } from '../data-aggregate.js'
import type { PlannedTask } from './state.js'

type Ledger = Pick<StepContext<JsonValue>['results'],'meta'|'read'>

export function boundGroupedAggregation(task:PlannedTask|undefined,criteria:readonly {id:string;description:string}[]) {
  const plan=task?.groupedAggregation
  if (!task || !plan || task.scope?.writes.length!==1 || !task.scope.writes[0]!.endsWith('.json') || !task.scope.reads.length ||
      !task.criterionIds.includes(plan.criterionId) ||
      !criteria.some(c=>c.id===plan.criterionId && c.description.includes(plan.quote))) return
  return plan
}

/** A numeric output can be grounded only by the same grouped operation on
 * observed inputs within the stage's read scope. Match the full written map. */
export function matchesGroupedAggregation(results:Ledger,refs:readonly string[],content:string,
  operation:NonNullable<PlannedTask['groupedAggregation']>['operation'],reads:readonly string[]) {
  if (Buffer.byteLength(content)>65536) return false
  let output:unknown
  try { output=JSON.parse(content) } catch { return false }
  if (!output || typeof output!=='object' || Array.isArray(output)) return false
  const entries=Object.entries(output)
  const observed=new Map<string,string>()
  const relative=(path:string)=>path.startsWith('./') ? path.slice(2) : path
  const allowed=reads.map(relative)
  const inScope=(path:string)=>allowed.some(scope=>scope===path || path.startsWith(scope+'/'))
  for (const ref of refs) {
    const meta=results.meta(ref)
    if (meta?.effectKind!=='tool' || meta.outcomeStatus!=='succeeded' || meta.privacy!=='public') continue
    if (meta.toolName==='fs.read') {
      const body=results.read(ref)
      if (body && typeof body==='object' && !Array.isArray(body) && typeof body.path==='string' &&
          typeof body.hash==='string') observed.set(relative(body.path),body.hash)
      continue
    }
  }
  for (const ref of refs) {
    const meta=results.meta(ref)
    if (meta?.toolName!=='data.aggregate' || meta.effectKind!=='tool' || meta.outcomeStatus!=='succeeded' || meta.privacy!=='public') continue
    const query=aggregateInput.safeParse(meta.toolArguments), receipt=aggregateOutput.safeParse(results.read(ref))
    if (!query.success || !receipt.success || query.data.operation!==operation || query.data.groupBy?.length!==1 ||
        !query.data.files || query.data.directory || query.data.files.length!==receipt.data.sources.length) continue
    try { assertPublicSelection(query.data) } catch { continue }
    const selected=new Set(query.data.files.map(relative))
    const sourcePaths=new Set(receipt.data.sources.map(source=>relative(source.path)))
    if (sourcePaths.size!==selected.size || !receipt.data.sources.every(source=>{
      const path=relative(source.path)
      return selected.has(path) && inScope(path) && observed.get(path)===source.hash
    })) continue
    const groups=new Map<string,number>()
    for (const group of receipt.data.groups) {
      if (group.key.length!==1 || group.value===null) break
      groups.set(String(group.key[0]),group.value)
    }
    if (groups.size===receipt.data.groups.length && groups.size===entries.length &&
        entries.every(([key,value])=>groups.get(key)===value)) return true
  }
  return false
}
