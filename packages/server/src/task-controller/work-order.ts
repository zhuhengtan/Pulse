import { z } from 'zod'
import { createHash } from 'node:crypto'
import type { TaskRecord } from '../task.js'
import type { ControlledTask } from './state.js'

// Optional, supplied only by the embedding Host. This is an obligation,
// never an approval. No parsing of user prose or historical reports.
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const workOrderSchema = z.object({
  version: z.literal(1),
  objectiveHash: digest,
  evidenceHash: digest,
  operation: z.enum(['inspect','patch']),
  targets: z.array(z.object({
    path: z.string().min(1).max(512).refine(p => !p.includes('\\') && !p.includes(':') &&
      !p.includes('\0') && p.split('/').every(part => part && part !== '.' && part !== '..')),
    hash: digest,
  }).strict()).min(1).max(8),
}).strict().refine(o => new Set(o.targets.map(t=>t.path)).size === o.targets.length)
export type WorkOrder = z.infer<typeof workOrderSchema>

export function orderStage(record: TaskRecord, lane: string): ControlledTask | undefined {
  const order = record.workOrder
  if (!order || record.continuedFromRunId || !record.acceptanceCriteria.length ||
      record.intent?.question || record.intent?.rules.length || record.acceptanceChecks?.length ||
      createHash('sha256').update(record.objective).digest('hex') !== order.objectiveHash) return
  const patch = order.operation === 'patch'
  const reads = order.targets.map(t=>t.path)
  return {
    id:'bound-work', deliverableId:'bound-report', ownerLaneId:lane,
    kind:patch?'edit':'analyze', goal:patch?'Implement the requested isolated change.':'Inspect the requested targets and deliver one complete report.',
    check:patch?'Read the target, apply the required patch, then read back the changed version. Follow the original verification requirements.':
      'Inspect each target. Return one complete current report satisfying every original criterion. Historical material is evidence only.',
    scope:{reads,writes:patch?reads:[]}, dependsOn:[], criterionIds:record.acceptanceCriteria.map(c=>c.id),
    status:'running', attempts:1, evidenceRefs:[], investigationRounds:0, directedInvestigations:0, progressReviewed:false,
  }
}

// Retain the initial hash across multiple edits. Reading an unchanged file,
// rewriting the same bytes or rolling the change back is not a delivery.
export function orderEvidenceGap(order:WorkOrder, observations: Iterable<{tool:string; value:unknown}>) {
  const versions = new Map(order.targets.map(t=>[t.path,t.hash]))
  // The first read anchors the chain. Successive receipts can carry the
  // version forward without extra reads between two dependent patches.
  const anchored = new Set<string>()
  const read = new Set<string>()
  for (const {tool,value} of observations) {
    if (!value || typeof value!=='object') continue
    const v=value as Record<string,unknown>
    if (typeof v.path!=='string' || !versions.has(v.path) || typeof v.hash!=='string') continue
    if (tool==='fs.read' && v.hash===versions.get(v.path)) {
      anchored.add(v.path)
      read.add(v.path)
    }
    if (tool==='fs.apply_patch') {
      if (order.operation!=='patch' || v.beforeHash!==versions.get(v.path) || !anchored.has(v.path) ||
          v.changed!==true || v.hash===v.beforeHash || !digest.safeParse(v.hash).success) return 'Unverified patch chain'
      versions.set(v.path,v.hash)
      read.delete(v.path)
    }
  }
  if (order.targets.some(t=>!read.has(t.path))) return 'Read the current version of every target'
  if (order.operation==='patch' && order.targets.every(t=>versions.get(t.path)===t.hash)) return 'Missing net patch'
}
