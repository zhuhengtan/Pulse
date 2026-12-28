import type { Coverage } from './coverage.js'
import { z } from 'zod'
import type { ControlledTask, TaskControllerState } from './state.js'
import { contentHash } from '@hunterzhu/pulse-runtime'

// Keep the compact provider protocol. Final verdicts use the same issue codes
// as stage reviews, encoded in the existing rationale field.
export const issueType = z.enum(['missing_evidence','incorrect_artifact','missing_delivery','dependency_changed',
  'permission_blocked','environment_unavailable','user_decision_required','uncertain_effect'])
export const reviewIssue = z.object({
  type: issueType, criterionId:z.string().min(1).max(128),
  gap:z.string().trim().min(1).max(500), action:z.string().trim().min(1).max(500)
}).strict()
export const reviewGuide = 'On failure identify the criterion, specific gap and smallest authorized action. Use issue for stage failures or start final rationale with [code]. Codes: '+issueType.options.join(', ')+'. On passed stage reviews disclose unavailable optional checks in untested (browser, build, integration or environment). Do not mark unavailable optional coverage as missing evidence. Missing delivery means answer text only.'
export function issueCode(reason:string){
  const parsed=issueType.safeParse(/^\[([a-z_]+)\]/.exec(reason)?.[1])
  return parsed.success?parsed.data:undefined
}
export function correctionFor(code?:z.infer<typeof issueType>){
  switch(code){
    case 'missing_delivery':return 'report'
    case 'incorrect_artifact':return 'edit'
    case 'missing_evidence':case 'dependency_changed':return 'verify'
    case 'permission_blocked':case 'environment_unavailable':case 'user_decision_required':case 'uncertain_effect':return 'stop'
  }
}
// A reviewer can narrow the next action, never create write permission.
export function stageDecision(task:ControlledTask,issue?:z.infer<typeof reviewIssue>){
  if(!issue)return
  if(!task.criterionIds.includes(issue.criterionId))return 'stop'
  const action=correctionFor(issue.type)
  return action==='edit' && task.kind!=='edit'?'stop':action
}

/** Share the plan's known downstream write ownership with a read-only review.
 * Ownership narrows this review; the original task still governs final acceptance. */
export function downstreamDeliveries(task: ControlledTask, tasks: readonly ControlledTask[]) {
  if ((task.kind !== 'analyze' && task.kind !== 'verify') || task.scope?.writes.length) return []
  const successors = new Set([task.id])
  for (let i = 0; i < tasks.length; i++) {
    const before = successors.size
    for (const next of tasks)
      if (next.dependsOn.some(id => successors.has(id))) successors.add(next.id)
    if (successors.size === before) break
  }
  return tasks.filter(next => next.kind === 'edit' && successors.has(next.id) && (next.scope?.writes.length ?? 0) > 0 &&
      (next.status === 'pending' || next.status === 'running'))
    .map(next => ({ stageId:next.id, writes:next.scope!.writes, criteria:next.criterionIds.filter(id => task.criterionIds.includes(id)) }))
}
export function answerRepair(tasks:ControlledTask[],criteria:{criterionId:string;status:string;rationale:string}[]){
  const gaps=criteria.filter(c=>c.status!=='passed')
  if(!gaps.length || gaps.some(c=>issueCode(c.rationale)!=='missing_delivery') || tasks.some(t=>t.status!=='passed'))return
  const owners=tasks.filter(t=>gaps.every(c=>t.criterionIds.includes(c.criterionId)))
  if(owners.length===1)return owners[0]
  // Only a unique, complete replacement chain resolves overlapping ownership.
  const head = owners.filter(t=>!owners.some(other=>other.deliverableId &&
    other.deliverableId===t.deliverableId && other.supersedes?.includes(t.id)))
  if(head.length!==1 || !head[0]?.deliverableId || !owners.every(t=>t.deliverableId===head[0]?.deliverableId))return
  const covered = new Set([head[0].id])
  for(let n=-1;n!==covered.size;) {
    n=covered.size
    for(const t of owners) if(covered.has(t.id)) for(const id of t.supersedes??[])covered.add(id)
  }
  if(owners.every(t=>covered.has(t.id)))return head[0]
}

/** Plan labels, reviewer prose, receipt ids, cache hits and extra lookups do
 * not buy fresh replan attempts. Retain earlier scopes across alternating gaps. */
export function repairKey(state:TaskControllerState, facts:string[]) {
  return contentHash([state.recoveryScope, [...new Set(facts)].sort()])
}
export function reserveRepair(state:TaskControllerState,key:string) {
  const ledger=state.repairLedger??={}
  if((ledger[key]??0)>=2 || (ledger[key]===undefined && Object.keys(ledger).length>=256))return false
  ledger[key]=(ledger[key]??0)+1
  return true
}

export { missingRequiredCheck } from './coverage.js'
export function untestedLabels(tasks:ControlledTask[],zh:boolean){
  const labels:Record<Coverage,string>=zh ? {browser:'浏览器实测',build:'完整构建',integration:'集成测试',environment:'完整环境验证'} :
    {browser:'browser testing',build:'full build',integration:'integration tests',environment:'full environment validation'}
  return [...new Set(tasks.flatMap(t=>t.status==='passed'?t.untested??[]:[]))].map(k=>labels[k])
}
