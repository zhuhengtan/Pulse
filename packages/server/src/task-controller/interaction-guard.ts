import { calculationDecision } from './computation-policy.js'
import { explicitEditIntent } from './contract.js'
import { filePolicy } from './explicit-restrictions.js'
import { compileSource, normalizedTarget } from './source-contract.js'
import { aggregateInput, aggregateOutput, assertPublicSelection } from '../data-aggregate.js'
import type { ControlledTask } from './state.js'
import { contentHash, type JsonValue, type StepContext } from '@hunterzhu/pulse-runtime'

type Context = Pick<StepContext<JsonValue>, 'results'>
function fields(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

// Proposal suppression only. No result here can grant permission or substitute
// for the normal approval checks. Compare argv as an array, including empty args.
function commandKey(name: string, value: unknown) {
  const input = fields(value)
  if (!['shell.exec', 'shell.start'].includes(name) || typeof input.command !== 'string') return
  return contentHash([input.command, input.args ?? [], input.cwd ?? '.', input.env ?? {}])
}
export function deniedCommand(ctx: Context, name: string, input: JsonValue) {
  const key = commandKey(name, input)
  if (!key) return false
  return (
    ctx.results.list?.().some((meta) => {
      if (meta.effectKind !== 'human' || meta.privacy !== 'public' || meta.outcomeStatus !== 'succeeded') return false
      const tools = fields(meta.humanQuestion).tools
      return (
        Array.isArray(tools) &&
        fields(ctx.results.read(meta.ref)).approved === false &&
        tools.some(tool => commandKey(fields(tool).toolName as string, fields(tool).input) === key)
      )
    }) ?? false
  )
}

function handoffBoundary(objective:string) {
  const text = objective.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|“[^”]*”|「[^」]*」|"[^"\n]*"/g, '')
  const match =
    /(?:随后|然后|之后|完成后|写好后|再|接着|并)\s*等(?:待)?我(?:的)?(?:确认|同意|回复)|\bthen wait for (?:my |user )?(?:confirmation|approval|reply)\b/i.exec(
      text
    )
  if (match && /(?:创建|写入|写好|生成|保存|write|save|create)/i.test(text.slice(0, match.index + 3))) return { text,match }
}

export function handoffPrerequisites(objective: string) {
  const boundary = handoffBoundary(objective)
  return boundary ? [...new Set(compileSource(boundary.text.slice(0,boundary.match.index)).outputs)] : []
}

// A narrow, ordered handoff. A random approval, a compaction prompt or a
// question asked before the requested first file cannot settle the wait.
export function handoffDecision(ctx: Context, objective: string): { pending: boolean; prerequisitePending?: true; ref?: string; answer?: string } {
  const boundary = handoffBoundary(objective)
  if (!boundary) return { pending:false }
  const {text,match}=boundary
  let delivered = false
  for (const meta of ctx.results.list?.() ?? []) {
    if (meta.privacy !== 'public' || meta.outcomeStatus !== 'succeeded') continue
    if (
      meta.effectKind === 'tool' &&
      /^fs\.(write|apply_patch|apply_patches|overwrite|stage)$/.test(meta.toolName ?? '')
    ) {
      const value = fields(ctx.results.read(meta.ref))
      if (meta.toolName === 'fs.stage' && value.committed !== true) continue
      const path = value.path ?? value.target
      if (typeof path === 'string' && path && value.changed !== false) {
        const prefix = text.slice(0, match.index)
        const needle = path.replace(/^\.\//, '')
        for (let i = prefix.indexOf(needle); needle && i >= 0; i = prefix.indexOf(needle, i + 1)) {
          const left = prefix.slice(0, i).replace(/\.\/$/, '').slice(-1)
          const right = prefix.charAt(i + needle.length)
          if (!/[a-zA-Z0-9_./-]/.test(left) && !/[a-zA-Z0-9_./-]/.test(right)) delivered = true
        }
      }
    }
    if (delivered && meta.effectKind === 'human') {
      const q = fields(meta.humanQuestion)
      if (q.kind !== 'ask' || ['intent-clarification','intent-release','memory-write','plan-execution'].includes(String(q.decisionScope))) continue
      const value = fields(ctx.results.read(meta.ref))
      // Runtime capacity prompts also offer "continue". They do not belong
      // to a user-facing ask tool and carry no tool call identity.
      if (
        q.type === 'choice' &&
        (q.toolName === 'ask.choice' || q.toolName === 'ask.confirm') &&
        typeof q.toolCallId === 'string' &&
        q.toolCallId &&
        Array.isArray(q.options) &&
        typeof value.value === 'string' &&
        /^(?:confirm|continue|yes|确认|继续|同意)$/i.test(value.value)
      ) {
        const selected = q.options.filter((o) => fields(o).value === value.value)
        const label = fields(selected[0]).label
        if (
          selected.length === 1 &&
          typeof label === 'string' &&
          /^(?:确认(?: \/ Confirm)?|继续|同意|Continue|Confirm|Yes)$/i.test(label.trim())
        )
          return { pending: false, ref: meta.ref }
      }
      if (q.toolName !== 'ask.input') continue
      const reply = String(value.userText ?? value.text ?? '').trim()
      // An answer to an open question need not be affirmative. A requested
      // confirmation, however, needs an affirmative answer or a new directive.
      if (!reply || hasPauseOrRefusal(reply)) continue
      const accepted = typeof q.toolCallId === 'string' && q.toolCallId
        ? { pending: false, ref: meta.ref, answer: reply } : { pending: false }
      if (/(?:回复|\breply\b)/i.test(match[0])) return accepted
      if (/[?？]|^(?:是否|能否|可以吗)/.test(reply)) continue
      if (confirmsOrRevises(reply)) return accepted
    }
  }
  return delivered ? { pending: true } : { pending: false, prerequisitePending: true }
}

/** A disputed directly delivered total needs a calculation over its actual
 * source selection before the file becomes the basis of a human handoff. */
export function compositeHandoffTotal(ctx: Context, name: string, input: JsonValue, objective: string) {
  if (name !== 'fs.write') return
  const {path,content}=fields(input)
  if (typeof path !== 'string' || typeof content !== 'string' || content.length>128) return
  const boundary = handoffBoundary(objective)
  if (!boundary) return
  const original = compileSource(boundary.text.slice(0,boundary.match.index))
  if (!original.outputs.some(output=>normalizedTarget(output)===normalizedTarget(path))) return
  let proposed: unknown[]
  try { proposed=Object.values(fields(JSON.parse(content))) } catch { return }
  if (proposed.length !== 1 || typeof proposed[0]!=='number' || !Number.isSafeInteger(proposed[0])) return
  const total=BigInt(proposed[0])
  const metrics=new Map<string,Array<{ref:string;sum:bigint;paths:string[]}>>()
  const seen=new Set<string>()
  const named = new Set(original.operands.map(normalizedTarget))
  let unbound: {ref:string;paths:string[]} | undefined
  const receipts = ctx.results.list?.() ?? []
  for (const meta of receipts.filter(m=>m.effectKind==='tool' && m.toolName==='data.aggregate' &&
    m.privacy==='public' && m.outcomeStatus==='succeeded').slice(-24)) {
    const query=aggregateInput.safeParse(meta.toolArguments), result=aggregateOutput.safeParse(ctx.results.read(meta.ref))
    if (!query.success || query.data.operation!=='sum' || !result.success || result.data.groups.length!==1 || !result.data.sources.length) continue
    try { assertPublicSelection(query.data) } catch { continue }
    const group=result.data.groups[0]!
    if (group.key.length || typeof group.value!=='number' || !Number.isSafeInteger(group.value)) continue
    const sum=BigInt(group.value)
    if (sum===total) {
      if (result.data.sources.length===1) return
      const paths=result.data.sources.map(source=>source.path)
      const exactNames=paths.every(path=>named.has(normalizedTarget(path)))
      const category=query.data.where?.some(filter=>filter.op==='eq' && typeof filter.value==='string' &&
        !!filter.value.trim() && original.visible.toLowerCase().includes(filter.value.trim().toLowerCase()))
      if (exactNames || category) return
      unbound={ref:meta.ref,paths}
    }
    const metric=contentHash([query.data.field??null,query.data.correction??null,query.data.subtract??false,
      query.data.uniqueBy??[],(query.data.where??[]).map(condition=>contentHash(condition)).sort()])
    const key=contentHash([metric,result.data.inputHash])
    if (seen.has(key)) continue
    seen.add(key)
    const parts=metrics.get(metric) ?? []
    parts.push({ref:meta.ref,sum,paths:result.data.sources.map(source=>source.path)})
    metrics.set(metric,parts)
  }
  // The first delivered scalar becomes the basis of a user decision. A
  // multi-file wildcard proves the arithmetic, but not which inputs were
  // chosen for that quantity. Require an explicit observed selection.
  // Only flag arithmetic that actually matches a sum of different observed
  // inputs. Repeating the same arithmetic over the union proves no new fact
  // about whether both sources represent the requested quantity.
  for (const parts of metrics.values()) for (let a=0; a<parts.length; a++) for (const b of parts.slice(a+1)) {
    const left=parts[a]!
    if (left.sum+b.sum!==total || left.paths.some(path=>b.paths.includes(path))) continue
    return `The proposed total combines separate source selections (${left.ref}, ${b.ref}). Repeating the same sum over both inputs does not verify their business role. Use the observed selection that matches the original requested quantity. If both belong together, establish that from the user's named inputs or an observed category filter before using the total.`
  }
  if (unbound)
    return `Calculation ${unbound.ref} combined independent inputs (${unbound.paths.slice(0,8).join(', ')}). Inspect their business roles and select the source for the requested quantity. A shared amount field and validity flag do not establish a common quantity. A combined total needs user-named inputs or an observed category filter bound to the request.`
}

export function handoffPending(ctx: Context, objective: string) {
  return handoffDecision(ctx, objective).pending
}

export function earlyHandoffQuestion(name: string, input: JsonValue, decision: ReturnType<typeof handoffDecision> | undefined) {
  if (!decision?.prerequisitePending) return
  // A business question remains available. Free-form questions must not
  // preselect a response for the user while the initial delivery is absent.
  if (name === 'ask.confirm' || name === 'ask.input' && fields(input).defaultValue !== undefined)
    return 'The user requested the first file before confirmation. Complete and check that file first. The Host handles tool approvals; ask an open business question without a default only if a necessary decision cannot be obtained.'
}

/** A model's redundant confirmation is proposal feedback, never approval. */
export function workQuestion(name: string, input: JsonValue, decision: ReturnType<typeof handoffDecision> | undefined,
  objective: string, roots: readonly string[]) {
  const early = earlyHandoffQuestion(name,input,decision)
  if (early || !decision || decision.prerequisitePending || decision.pending || decision.ref || name !== 'ask.confirm') return early
  const scope = fields(input).decisionScope
  if (typeof scope !== 'string' || !explicitEditIntent(objective)) return
  const policy = filePolicy(objective,undefined,roots)
  if (!policy.explicitlyLists(scope) || !policy.allows(scope)) return
  return 'This file is already in the requested edit scope. Follow the original constraints and let the Host handle tool approval. If an unresolved business decision would change the result, ask for that decision with ask.choice or ask.input, or report the blocker.'
}

/** A worker cannot advance the successor while it still owes its own result. */
export function prematureStageConfirmation(name:string,input:JsonValue,activeId:string|undefined,tasks:readonly ControlledTask[]) {
  const scope=fields(input).decisionScope
  if (name!=='ask.confirm' || !activeId || typeof scope!=='string' || !scope) return
  const active=tasks.find(task=>task.id===activeId)
  const exact=tasks.find(task=>task.id===scope)
  const matches=exact ? [exact] : tasks.filter(task=>task.id.endsWith('-'+scope))
  if (!active || active.status==='passed' || active.status==='blocked' || matches.length!==1) return
  const next=matches[0]!
  if (next.id===activeId || !next.dependsOn.includes(activeId) || next.status!=='pending') return
  return 'That stage still depends on this active assignment. Complete and verify this stage first. The coordinator will open successor stages when their dependencies settle. Preserve any confirmation the user requested for the later stage.'
}

function hasPauseOrRefusal(reply: string) {
  return (
    /勿|别动|暂不|还没|尚未|未决定|没同意|不行|不必|等到|再等等|(?:确认|同意|批准)(?:之)?前|\b(?:before|until|later|unsure|undecided)\b/i.test(reply) ||
    /先别|暂缓|暂停|停止|等一等|等一下|等等|稍等|等我|不要|不同意|不确认|别继续|不继续|未确认|不批准|不允许|不可以|拒绝/.test(reply) ||
    /^(?:否|不)(?:[。，！,.!\s]|$)/.test(reply) ||
    /\b(?:no|not|never|stop|wait|pause|hold on|don't|don’t)\b/i.test(reply)
  )
}

function confirmsOrRevises(reply: string) {
  // An affirmative prefix can introduce an unrelated request or a condition.
  // Match the entire confirmation. Scope changes still go through the planner.
  const text = reply.replace(/[。.!！,，\s]+$/u, '')
  const change = /^(?:请|好的[，, ]*)?(?:调整|改为|改成|修改|替换|新增|追加|取消.+(?:改|写|保留|增加))\s*\S|^(?:change|replace|instead)\s+\S/i
  if (change.test(text)) return true
  if (/^(?:请)?继续(?:完成|执行|进行|下一步)?[。！]\s*(?:请|用|按|根据|将|把|生成|写入)/.test(text)) return true
  return (
    /^(?:(?:我)?(?:确认|同意|批准|可以|好[的啊]?)[，,。！! ]*)?(?:请)?继续(?:执行|进行|完成|下一步|吧)?$/.test(text) ||
    /^(?:我)?(?:确认|同意|批准|可以|好[的啊]?)$/.test(text) ||
    /^(?:(?:yes|ok(?:ay)?|confirmed|approved)[,.! ]+)?(?:please )?(?:yes|ok(?:ay)?|proceed|continue|confirmed|approved|go ahead)$/i.test(text)
  )
}

/** Denial of the command method leaves other authorized tools available.
 * Denial of the computation itself must not be retried with a different tool. */
export function calculationRefused(ctx: Context) {
  return ctx.results.list?.().some(meta=>{
    if(meta.effectKind!=='human'||meta.outcomeStatus!=='succeeded'||meta.privacy!=='public')return false
    const answer=fields(ctx.results.read(meta.ref))
    if(answer.approved!==false)return false
    const tools=fields(meta.humanQuestion).tools
    return Array.isArray(tools) && (tools.some(t=>fields(t).toolName==='data.aggregate') ||
      typeof answer.reason==='string' && calculationDecision(answer.reason)==='stop')
  })??false
}
