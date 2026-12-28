import { compileSource, namedPaths, fileHold, normalizedTarget, sameOrNestedPath } from './source-contract.js'
import { directText, directQuote } from './directives.js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { PlannedTask } from './state.js'
import type { JsonValue } from '@hunterzhu/pulse-runtime'
import { explicitCheckRevision, type Coverage } from './coverage.js'

const opSchema = z
  .object({
    kind: z.enum([
      'start',
      'append',
      'modify',
      'replace',
      'withdraw',
      'restrict',
      'pause',
      'resume',
      'cancel',
      'query',
      'prioritize',
      'confirm',
      'record',
      'clarify',
      'verify',
      'deliver',
      'parallel',
      'reproduce',
    ]),
    quote: z.string().trim().min(1).max(512),
    stageIds: z.array(z.string().min(1).max(64)).max(8).optional(),
    scope: z.enum(['all', 'write', 'shell', 'network', 'calculation', 'memory', 'tests']).optional(),
    paths: z.array(z.string().min(1).max(512)).max(16).optional(),
    check: z.enum(['build', 'browser', 'integration', 'environment']).optional(),
    delivery: z.enum(['text', 'file', 'exact', 'schedule']).optional(),
    level: z.enum(['required', 'conditional', 'recommended']).optional(),
  })
  .strict()
export const intentProposalSchema = z
  .object({
    operations: z.array(opSchema).min(1).max(16),
    question: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
export type IntentProposal = z.infer<typeof intentProposalSchema>
type Stage = { id: string; dependsOn: string[]; criterionIds: string[] }
const deltaSchema = intentProposalSchema.extend({
  version: z.literal(1),
  sourceMessageId: z.string().min(1).max(256),
  baseRevision: z.number().int().nonnegative(),
  sourceHash: z.string().length(64),
})
export type IntentDelta = z.infer<typeof deltaSchema>
const ruleSchema = opSchema.extend({
  criteria: z.array(z.string()),
  supersededBy: z.number().int().positive().optional(),
  revision: z.number().int().positive(),
})
export const intentStateSchema = z
  .object({
    version: z.literal(1),
    revision: z.number().int().nonnegative(),
    sources: z.array(deltaSchema.pick({ sourceHash: true, sourceMessageId: true })),
    rules: z.array(ruleSchema),
    decisions: z.array(
      z.object({
        id: z.string(),
        ref: z.string(),
        revision: z.number().int(),
        released: ruleSchema.optional(),
        questionHash: z.string().optional(),
        runId: z.string().optional(),
      })
    ),
    question: z.string().optional(),
    releaseIndex: z.number().int().nonnegative().optional(),
  })
  .strict()
export type IntentState = z.infer<typeof intentStateSchema>
export function emptyIntent(): IntentState {
  return { version: 1, revision: 0, sources: [], rules: [], decisions: [] }
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const intentGuidance =
  'Include intent:{operations:[{kind,quote,stageIds?,scope?,paths?,check?,level?,delivery?}],question?} for actionable input. Copy quote verbatim from current user, punctuation included. Never paraphrase. Ordered kinds start/append/modify/replace/withdraw/restrict/pause/resume/cancel/query/prioritize/confirm/record/clarify/verify/deliver/parallel/reproduce. Scope all/write/shell/network/calculation/memory/tests. Use stageIds only for known affected stages. Only verify has check (build/browser/integration/environment) and level (required/conditional/recommended). Quote the complete user message for any downgrade. deliver: delivery text/file/exact/schedule. Preserve negations. Conditions, examples and questions never release holds. Ask one question if ambiguous. No permissions.'
// Some structured decoders emit an empty string for an absent question.
// Only the planner transport accepts it. A clarify operation still asks.
const plannerOperation = opSchema.extend({
  quote: opSchema.shape.quote.describe('Exact contiguous substring of the user request, copied verbatim, not a goal or summary.'),
})
// Advertise check and level together only for verification. Preserve extra
// fields from older decoders for strict validation instead of stripping them.
const planDescription = plannerOperation.omit({ check: true, level: true })
  .extend({ kind: opSchema.shape.kind.exclude(['verify']) }).passthrough()
  .superRefine((value, ctx) => {
    const result = opSchema.safeParse(value)
    if (!result.success) for (const issue of result.error.issues) ctx.addIssue(issue)
  })
export const plannerIntentSchema = intentProposalSchema.extend({
  operations: z.array(z.union([
    planDescription,
    plannerOperation.extend({ kind: z.literal('verify') }).required({ check: true, level: true })
      .describe('Use only for explicitly named build, browser, integration or environment checks. Ordinary verification and file readback belong in tasks[].check.'),
  ])).min(1).max(16),
  question: z.string().trim().max(500).describe('Only for a missing user decision. Omit for facts obtainable by permitted tools. Plan the inspection yourself.').optional(),
})

// These initial operation kinds describe work, never a change in authority.
export function isPlanDescription(op: IntentProposal['operations'][number]) {
  return op.kind === 'start' || op.kind === 'query' || op.kind === 'deliver'
}

// Recover a source span when the initial planner changed only whitespace in
// descriptive metadata. Strict binding still checks the exact source span,
// references and graph. Policy changes and user revisions never use this.
export function alignPlanDescriptions(proposal: IntentProposal, objective: string): IntentProposal {
  const offsets: number[] = []
  let compact = ''
  for (let i = 0; i < objective.length; i++) {
    const unit = objective[i]!
    if (!unit.trim()) continue
    offsets.push(i)
    compact += unit
  }
  return {
    ...proposal,
    operations: proposal.operations.map(op => {
      if (!isPlanDescription(op) || objective.includes(op.quote)) return op
      const quote = Array.from(op.quote).filter(unit => unit.trim()).join('')
      const start = compact.indexOf(quote)
      if (!quote || start < 0 || compact.indexOf(quote, start + 1) !== -1) return op
      const from = offsets[start]!
      const to = offsets[start + quote.length - 1]!
      return { ...op, quote: objective.slice(from, to + 1) }
    }),
  }
}

// A planning annotation unsupported by the source is a model binding
// error. It may be proposed again, but it cannot authorize a tool, erase
// an actual requirement, or enter the description-only fallback.
export function canRequotePlan(proposal: IntentProposal, objective: string, stages: Stage[]) {
  if (proposal.question) return false
  const grounded = (op: IntentProposal['operations'][number]) => objective.includes(op.quote)
  return proposal.operations.every(op => {
    if (op.kind === 'verify') return !grounded(op) && !op.paths?.length && !op.stageIds?.length
    if (op.check || op.level) return false
    if (isPlanDescription(op)) return true
    return !grounded(op) && (op.kind === 'parallel' || op.kind === 'reproduce')
  }) && proposal.operations.some(op => !grounded(op) ||
    op.paths?.some(path => !op.quote.includes(path)) ||
    op.stageIds?.some(id => !stages.some(stage => stage.id === id)))
}

// Only the user's source can identify input and output operands. A proposed
// question, a plan scope and a tool suggestion cannot create a new path.
function fileRoles(objective: string) {
  const source = compileSource(objective)
  const writes = new Set([...source.outputs, ...source.writePaths])
  const reads = new Set(source.actions.flatMap(namedPaths).filter(path =>
    !writes.has(path) && !source.holds.some(hold => hold.path === path)))
  return { source, reads, writes }
}

// File roles come from the immutable request, never a rejected planner
// message. Only a single, explicit, local input -> output contract can be
// resolved without asking the planner to generate another graph.
export function fileContractOperands(objective: string) {
  const { source, reads, writes } = fileRoles(objective)
  if (objective.length > 512 || reads.size !== 1 || writes.size !== 1 || source.outputs.length !== 1 ||
      source.choices.length || source.commands.length || source.holds.length || source.operands.length !== 2) return
  const [input] = reads, [output] = writes
  if (!input || !output || source.outputs[0] !== output || source.readonlyInputs.includes(output)) return
  for (const path of [input, output]) {
    if (!objective.includes(path) || !source.operands.includes(path) || path.includes(':') ||
        path.replaceAll('\\', '/').split('/').some(part => !part || part === '..' || part === '.')) return
  }
  if (input.toLowerCase() === output.toLowerCase()) return
  return { input, output }
}

export const fileResolutionSchema = z.object({
  missing: z.enum(['none', 'file_facts', 'user_decision', 'uncertain']),
  inputRole: z.enum(['source', 'mismatch', 'uncertain']),
  outputRole: z.enum(['destination', 'mismatch', 'uncertain']),
  verification: z.enum(['file_only', 'separate_check', 'uncertain']),
  reply: z.enum(['file_link', 'include_text']),
}).strict()

// A recheck is not a user answer. A standalone clarify, restriction or
// decision stays on the human path. Keep independently bound checks even
// when the replacement planner omits them.
export function inspectionCandidate(proposal: IntentProposal, objective: string, stages: Stage[]) {
  const question = proposal.question
  if (!question || !proposal.operations.every(op => isPlanDescription(op) || op.kind === 'verify')) return
  const { source, reads, writes } = fileRoles(objective)
  if (source.choices.length) return
  const mentioned = new Set(namedPaths(question))
  const candidates = [...reads].filter(path => mentioned.has(path))
  const path = candidates[0]
  if (candidates.length !== 1 || !path || path.length > 512 || path.replaceAll('\\', '/').split('/').includes('..')) return
  const checks = proposal.operations.filter(op => op.kind === 'verify')
  if (checks.length) {
    try { bindIntent({ operations: checks }, objective, 'inspection', 0, stages) } catch { return }
  }
  // Multiple file mentions may describe a user choice. Only send malformed
  // annotations for correction. A valid question about an output stays put.
  if ([...writes].some(output => mentioned.has(output))) {
    try { bindIntent(proposal, objective, 'inspection', 0, stages); return } catch { /* invalid model metadata */ }
  }
  // Preserve only the fact of a matching read query. The generated question
  // can contain arbitrary prose and must not become a new instruction.
  const sourceQuery = proposal.operations.some(op => op.kind === 'query' &&
    op.paths?.length === 1 && op.paths[0] === path && objective.includes(op.quote) &&
    op.quote.includes(path) && !op.scope && !op.check && !op.level)
  return { question, path, ...(sourceQuery ? {sourceQuery:true as const} : {}), ...(checks.length ? { checks } : {}) }
}

// A second misquoted description can be discarded only when every file
// role is independently established, no control/check is involved and the
// complete graph agrees. Do not turn model prose into a user instruction.
export function redundantDescriptions(proposal: IntentProposal, objective: string, stages: PlannedTask[]) {
  if (proposal.question || !proposal.operations.every(op => isPlanDescription(op) && !op.paths?.length &&
      !op.stageIds?.length && !op.check && !op.level && !op.scope && !op.delivery)) return false
  const { source, reads, writes } = fileRoles(objective)
  if (source.choices.length || source.commands.length || source.holds.length || reads.size !== 1 || writes.size !== 1) return false
  const plannedReads = new Set<string>(), plannedWrites = new Set<string>()
  for (const stage of stages) {
    if (!stage.scope || !stage.kind || stage.supersedes?.length || stage.settledDependencies?.length) return false
    for (const path of stage.scope.reads) {
      if (!reads.has(path) && !writes.has(path)) return false
      plannedReads.add(path)
    }
    for (const path of stage.scope.writes) {
      if (stage.kind !== 'edit' || !writes.has(path) || plannedWrites.has(path)) return false
      plannedWrites.add(path)
    }
  }
  return plannedWrites.size === 1 && [...reads].every(path => plannedReads.has(path))
}

// Merely dropping a question does not resolve it. Bind both the new query
// and its planned read to the same source. Actual tools still need approval.
export function plansInspection(proposal: IntentProposal, path: string,
  stages: readonly Pick<PlannedTask, 'id' | 'scope'>[]) {
  return !proposal.question && !stages.some(stage => stage.scope?.writes.includes(path)) &&
    proposal.operations.some(op => op.kind === 'query' &&
    op.paths?.length === 1 && op.paths[0] === path &&
    stages.some(stage => (!op.stageIds?.length || op.stageIds.includes(stage.id)) &&
      stage.scope?.reads.includes(path) && !stage.scope.writes.includes(path)))
}

// A redundant required level has no check to qualify on a description.
// Normalize only that redundant metadata before strict binding. Never infer
// a waiver, touch a user revision, or discard a named verification target.
export function initialPlanIntent(input: unknown): IntentProposal {
  const { operations, question } = plannerIntentSchema.parse(input)
  const proposal = intentProposalSchema.parse({ operations, ...(question ? { question } : {}) })
  return {
    ...proposal,
    operations: proposal.operations.map((op) => {
      if (!isPlanDescription(op) || op.check !== undefined || op.level !== 'required') return op
      const { level: _unused, ...description } = op
      return description
    }),
  }
}

export function bindIntent(proposal: unknown, text: string, id: string, baseRevision: number, stages: Stage[] = []): IntentDelta {
  const parsed = intentProposalSchema.parse(proposal)
  const visible = directText(text)
  for (const op of parsed.operations) {
    // A single concrete file hold can be bound even if a proposal omitted
    // paths. Never narrow a generic or compound hold to a guessed subset.
    const source = compileSource(op.quote)
    if (op.scope === 'write' && !op.paths?.length && isRestriction(op.kind)) {
      const hold = source.holds[0]
      if (
        hold &&
        source.holds.length === 1 &&
        source.constraints.length === 1 &&
        source.constraints[0]!.endsWith(hold.path) &&
        !source.text.split(/[。！？;；\n]/).some((s) => fileHold.test(s))
      )
        op.paths = [hold.path]
    }
    if (
      !text.includes(op.quote) ||
      ((op.kind === 'verify' || op.kind === 'resume' || isRestriction(op.kind)) && !directQuote(text, visible, op.quote)) ||
      (op.kind === 'resume' && source.operands.length > 0 && op.paths?.some((path) => !source.operands.includes(path))) ||
      op.paths?.some((path) => !op.quote.includes(path) || path.split(/[\\/]/).includes('..')) ||
      op.stageIds?.some((key) => !stages.some((t) => t.id === key)) ||
      (op.kind === 'verify') !== !!(op.check && op.level) ||
      (op.kind !== 'verify' && (op.check || op.level))
    )
      throw Error('INTENT_INVALID_SOURCE_OR_TARGET')
  }
  const delta = deltaSchema.parse({ ...parsed, version: 1, sourceMessageId: id, baseRevision, sourceHash: hash(text) })
  if (Buffer.byteLength(JSON.stringify(delta)) > 8192) throw Error('INTENT_TOO_LARGE')
  return delta
}
export function readDelta(value: unknown, text: string, id: string, stages: Stage[]) {
  const parsed = deltaSchema.safeParse(value)
  if (!parsed.success || parsed.data.sourceHash !== hash(text) || parsed.data.sourceMessageId !== id) return
  const { operations, question, baseRevision } = parsed.data
  return bindIntent({ operations, ...(question ? { question } : {}) }, text, id, baseRevision, stages)
}
export function affectedStages(stages: Stage[], ids: string[]) {
  const result = new Set(ids)
  for (let pass = 0; pass < stages.length; pass++) {
    const size = result.size
    for (const t of stages) if (t.dependsOn.some((dep) => result.has(dep))) result.add(t.id)
    if (size === result.size) break
  }
  return result
}
function releaseQuestion(rule: IntentState['rules'][number]) {
  const scope = [rule.scope, ...(rule.paths ?? []), ...(rule.stageIds ?? [])].filter(Boolean).join(' · ')
  return (
    '是否解除这项限制并继续工作？原要求为「' +
    rule.quote +
    '」。' +
    (scope ? '适用范围为 ' + scope + '。' : '') +
    '其他限制及工具审批保持有效。'
  )
}
const sameSet = (a: string[] = [], b: string[] = []) =>
  JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort())
export function applyIntent(current: IntentState, delta: IntentDelta, stages: Stage[] = []): IntentState {
  const previous = current.sources.find((s) => s.sourceMessageId === delta.sourceMessageId)
  if (previous?.sourceHash === delta.sourceHash) return current
  if (previous || current.revision !== delta.baseRevision) throw Error('INTENT_STALE')
  const next = structuredClone(current)
  next.revision++
  // An intervening message invalidates the pending decision binding.
  if (next.releaseIndex !== undefined) {
    delete next.releaseIndex
    next.question = '上次确认已失效，请确认当前要继续的范围。'
  }
  next.sources.push({ sourceHash: delta.sourceHash, sourceMessageId: delta.sourceMessageId })
  if (delta.question) next.question = delta.question
  for (const op of delta.operations) {
    if (op.kind === 'query') continue
    if (op.kind === 'resume') {
      const { operands } = compileSource(op.quote)
      const matches = next.rules.flatMap((rule, i) =>
        isRestriction(rule.kind) &&
        rule.revision < next.revision &&
        rule.scope === op.scope &&
        sameSet(rule.stageIds, op.stageIds) &&
        (sameSet(rule.paths, op.paths) ||
          (!op.paths?.length && rule.paths?.length === 1 && operands.length === 1 && operands[0] === rule.paths[0]))
          ? [i]
          : []
      )
      if (matches.length === 1 && !next.question && delta.operations.length === 1) {
        next.releaseIndex = matches[0]!
        next.question = releaseQuestion(next.rules[next.releaseIndex]!)
      } else if (next.rules.some((r) => isRestriction(r.kind))) {
        delete next.releaseIndex
        next.question = '请说明要解除的具体限制和对象。其他限制将保持有效。'
      }
    }
    const ids = affectedStages(stages, op.stageIds ?? [])
    const criteria = [...new Set(stages.filter((t) => ids.has(t.id)).flatMap((t) => t.criterionIds))]
    // Unknown scope remains global, even after the planner renames a stage.
    if (op.kind === 'verify' && op.check) {
      let disputed = false
      for (const old of next.rules) {
        if (
          old.kind !== 'verify' ||
          old.check !== op.check ||
          old.supersededBy ||
          old.revision >= next.revision ||
          old.scope !== op.scope ||
          !sameSet(old.stageIds, op.stageIds) ||
          !sameSet(old.paths, op.paths)
        )
          continue
        if (
          old.level === 'required' &&
          op.level !== 'required' &&
          (delta.sourceHash !== hash(op.quote) || !explicitCheckRevision(op.quote, op.check))
        ) {
          disputed = true
          next.question ??= '是否要将原先的必做检查改为可选？请明确检查项目与要求。'
          continue
        }
        old.supersededBy = next.revision
      }
      if (disputed) continue
    }
    next.rules.push({ ...op, revision: next.revision, criteria })
    if (op.kind === 'clarify' && !next.question) next.question = '请明确本次要处理的对象和范围。'
  }
  if (Buffer.byteLength(JSON.stringify(next)) > 65536) throw Error('INTENT_CAPACITY')
  return next
}
export function intentProjection(state: IntentState, stage?: Stage) {
  return {
    revision: state.revision,
    instructions: state.rules
      .filter((r) => relevantRule(r, stage))
      .map(({ quote, criteria, kind, scope, paths, check, level, delivery }) => ({
        kind,
        quote,
        scope,
        paths,
        check,
        level,
        delivery,
        ...(criteria.length ? { criteria } : {}),
      })),
    pending: state.question,
  }
}
export function mandatoryChecks(state: IntentState | undefined): Coverage[] {
  return [
    ...new Set(
      state?.rules.flatMap((r) => (!r.supersededBy && r.kind === 'verify' && r.check && r.level === 'required' ? [r.check] : [])) ?? []
    ),
  ]
}
export function isRestriction(kind: string) {
  return ['restrict', 'pause', 'cancel', 'withdraw'].includes(kind)
}
export function relevantRule(rule: IntentState['rules'][number], stage?: Stage) {
  return (
    !rule.supersededBy &&
    (!stage ||
      !rule.criteria.length ||
      rule.criteria.some((id) => stage.criterionIds.includes(id)) ||
      !!rule.stageIds?.includes(stage.id))
  )
}
export function disjointPaths(root: string, target: string, subtree: boolean) {
  const protectedPath = normalizedTarget(root),
    path = normalizedTarget(target)
  if (
    !path ||
    !protectedPath ||
    path.split('/').includes('..') ||
    protectedPath.split('/').includes('..') ||
    /[?*]/.test(protectedPath) ||
    /^(?:[\\/]|[a-z]:)/i.test(root)
  )
    return false
  return !sameOrNestedPath(protectedPath, path) && (!subtree || !sameOrNestedPath(path, protectedPath))
}

export type IntentBoundary = { intent: IntentState; stage?: Stage | undefined; sourceId: string; runId: string }
export function intentBoundary(intent: IntentState, runId: string, stage?: Stage, sourceId = runId): IntentBoundary {
  return { intent, runId, sourceId, stage }
}

export function intentSourceId(intent: IntentState, text: string) {
  const digest = hash(text)
  const matches = intent.sources.filter((s) => s.sourceHash === digest)
  return matches.length === 1 ? matches[0]!.sourceMessageId : ''
}
export function fileTargets(name: string, args: Record<string, JsonValue>): string[] {
  const values =
    name === 'fs.move'
      ? [args.source, args.destination]
      : [
          'fs.write',
          'fs.apply_patch',
          'fs.apply_patches',
          'fs.overwrite',
          'docx.write',
          'pptx.write',
          'spreadsheet.xlsx.write',
          'plan.write',
          'fs.read',
          'fs.list',
          'fs.stat',
        ].includes(name) ||
        (name === 'fs.stage' && !args.draftId && (args.operation ?? args.op ?? 'begin') === 'begin')
      ? [args.path]
      : []
  return values.every((v): v is string => typeof v === 'string' && !!v.trim() && !v.replaceAll('\\', '/').split('/').includes('..'))
    ? values
    : []
}

// Only a settled human release can retire a matching compatibility guard.
// Decisions consume revisions too, but do not append a source message.
export function releasedGuard(
  boundary: IntentBoundary | undefined,
  request: string,
  scope: 'write' | 'shell',
  match: string,
  path?: string
) {
  if (!boundary || !match) return false
  const { intent, stage, sourceId } = boundary
  return intent.decisions.some((d) => {
    const r = d.released
    if (
      !r ||
      !d.id ||
      !d.ref ||
      !d.runId ||
      d.runId !== boundary.runId ||
      !d.questionHash ||
      d.revision >= intent.revision ||
      !isRestriction(r.kind) ||
      r.scope !== scope ||
      r.revision >= d.revision
    )
      return false
    const source = intent.sources[r.revision - 1 - intent.decisions.filter((x) => x.revision < r.revision).length]
    if (source?.sourceMessageId !== sourceId || source.sourceHash !== hash(request)) return false
    if (r.stageIds?.length && (!stage || !r.stageIds.includes(stage.id))) return false
    if (r.paths?.length && (!path || !r.paths.includes(path))) return false
    if (path) {
      const bound = compileSource(r.quote)
      if (!r.paths?.length && bound.text.trim() !== match.trim()) return false
      const refers = (h: { path: string; quote: string }) => h.path === path && h.quote === match
      return bound.holds.some(refers) && compileSource(request).holds.filter(refers).length === 1
    }
    const clause = directText(r.quote)
    const text = directText(request)
    return clause.includes(match) && text.indexOf(match) >= 0 && text.indexOf(match) === text.lastIndexOf(match)
  })
}

// Apply file discovery conventions to all endpoints, including moves.
// Python unittest discovers test*.py, without requiring an underscore.
function testTarget(target: string) {
  const path = target.normalize('NFC').toLowerCase().replaceAll('\\', '/')
  const leaf = path.split('/').at(-1)!
  return (
    (leaf.startsWith('test') && leaf.endsWith('.py')) ||
    /(?:^|[\\/._-])(?:__tests__|tests?|specs?|fixtures?|testdata|snapshots?|__snapshots__)(?:[\\/._-]|$)/i.test(path)
  )
}

// This check is subtractive. Passing it never grants an operation or skips approval.
export function assertIntentLimits(
  state: IntentState,
  name: string,
  args: Record<string, JsonValue>,
  policy: string | undefined,
  stage?: Stage
) {
  const shell = name.startsWith('shell.')
  const write =
    policy === 'write' ||
    policy === 'external' ||
    shell ||
    ['fs.write', 'fs.apply_patch', 'fs.apply_patches', 'fs.stage', 'fs.overwrite', 'fs.move', 'plan.write'].includes(name)
  const safeRead = [
    'fs.read',
    'fs.search',
    'fs.glob',
    'fs.list',
    'fs.stat',
    'project.overview',
    'project.impact',
    'project.dependencies',
    'project.rules',
    'task.recall',
  ].includes(name)
  const deny = () => {
    throw Object.assign(Error('APPROVAL_DENIED: pending decision or active user restriction'), {
      code: 'APPROVAL_DENIED',
      retryable: false,
    })
  }
  if (name.startsWith('ask.')) return
  if (state.question) deny()
  const targets = fileTargets(name, args)
  for (const rule of state.rules) {
    if (!isRestriction(rule.kind)) continue
    const scoped = relevantRule(rule, stage)
    if (!scoped && !rule.paths?.length && !(rule.scope === 'calculation' && name === 'data.aggregate')) continue
    if (rule.scope === 'shell' && !shell) continue
    if (rule.scope === 'memory' && name !== 'jarvis.observe') continue
    if (rule.scope === 'network' && (safeRead || name.startsWith('fs.'))) continue
    if (rule.scope === 'tests' && !rule.paths?.length && targets.length && targets.every((path) => !testTarget(path))) continue
    if (rule.scope === 'calculation' && safeRead) continue
    if ((rule.scope === 'write' || rule.scope === 'tests') && !write) continue
    if (rule.paths?.length && !shell) {
      if (
        targets.length &&
        targets.every(
          (target) => typeof target === 'string' && rule.paths!.every((root) => disjointPaths(root, target, name === 'fs.move'))
        )
      )
        continue
    }
    if (
      rule.kind === 'pause' ||
      rule.kind === 'cancel' ||
      rule.kind === 'withdraw' ||
      rule.scope === 'all' ||
      rule.paths?.length ||
      !safeRead
    )
      deny()
  }
}
