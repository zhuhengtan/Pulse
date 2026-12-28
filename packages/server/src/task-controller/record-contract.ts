import { credential } from '../action-confirmation.js'
import { literalPayload, sourceSentences } from './directives.js'
import { compileSource } from './source-contract.js'

// Explicit mode only accepts a direct request to record. A noun such as
// "聊天记录" or an instruction embedded in quoted material carries no consent.
const directRequest =
  /^(?:请你?|麻烦你?|帮我|替我|给我|请帮我|请替我|请给我|请你帮我)?\s*(?:记住|记一下|记录(?![里中上簿是的有]|表格|显示|[。！？\s]*$)(?:一下)?|((?:把|将).{1,120}保存到(?:长期|个人)?记忆)|保存到(?:长期|个人)?记忆|保存(?:这条|这份|这个)(?:记忆|资料))/
const englishRequest =
  /^(?:please\s+)?(?:remember|record(?=\s+(?:this|that|my|our|the following)\b)|(save\b.{0,64}\b(?:to|in) (?:my )?memory))\b/i
const explicitRecordNegation =
  /(?:请勿|不用|不准|不能|不可|别再|不要|别|禁止|不必|无需|勿|do not|don't|never).{0,48}(?:记|存|record|remember|save)/i
const indirectRequest =
  /(?:如果|假如|能否|可否|是否|吗|前提|示例|例子|比如|说过|原文|转述|翻译|讨论|意思是|了没有|先问|先确认|[?？]|(?:说|写|提到|表示|要求)[,:，：\s]*请|\b(?:example|if|unless|can you|could you)\b)/i

/** Only the current user text may request a personal record. Quoted examples
 * cannot grant consent, but a direct instruction can have a quoted payload. */
export function recordDecision(userText: string) {
  const source = userText.normalize('NFKC')
  const { visible, constraints } = compileSource(source)
  const denied = { kind: 'deny' } as const
  if (!source.trim() || credential.test(source) || explicitRecordNegation.test(visible)) return denied
  const candidates = new Set<string>()
  if (constraints.some((c) => c.toLowerCase().includes('jarvis'))) return denied
  // Bind the complete payload to a single current-user request. A phrase
  // match can nominate a span, never authorize a summary or a different fact.
  for (const { direct, end } of sourceSentences(source, visible)) {
    const clause = direct.trimStart()
    const match = directRequest.exec(clause) ?? englishRequest.exec(clause) ?? /请(?:你|帮我)?(?:记住|记一下)/.exec(clause)
    if (!match) continue
    // Only a complete directive owns an automatic write. A suffix of
    // background prose may be proposed verbatim for *manual* review.
    const embedded = match.index !== 0 || match[1] !== undefined
    const tail = source.slice(end).trim()
    if (tail || indirectRequest.test(clause.slice(0, match.index + match[0].length))) return denied
    const start = end - clause.length + match.index
    if (constraints.some((c) => visible.lastIndexOf(c) >= start)) return denied
    const full = source
      .slice(start, end)
      .trim()
      .replace(/[。.!;]+$/u, '')
      .trim()
    const payload = full.slice(match[0].length).trim()
    if (clause.trimEnd().endsWith('?') || clause.trimEnd().endsWith('？')) return denied
    candidates.add(full)
    // The trigger is part of an infix request. In that case only the
    // verbatim request can be submitted, with human confirmation.
    if (!embedded && payload) {
      candidates.add(payload)
      const literal = literalPayload(payload)
      if (literal) candidates.add(literal)
    }
    return {
      kind: 'candidate',
      candidates,
      direct: !embedded && !source.slice(0, start).trim() && !indirectRequest.test(clause),
    } as const
  }
  return { kind: 'candidate', candidates, direct: false } as const
}
export function explicitPersonalRecordAllowed(userText: string): boolean {
  const decision = recordDecision(userText)
  return decision.kind === 'candidate' && decision.candidates.size > 0
}
