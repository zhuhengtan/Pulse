import {originalWireIssue,reviewIssue} from './review-wire.js'
import { workCacheLayout } from './openai-cache.js'
import { permanentProviderFailure } from './normalize.js'
import { reviewEffort, type ReviewExecutionPolicy, type ReviewAttemptEvent } from './review-policy.js'
import { randomUUID } from 'node:crypto'
import type { EffectExecutor, EffectExecution, JsonValue, LLMRequestProjection, LLMResult, ModelCandidate, ModelRouteRequirements, ModelRouter } from '@hunterzhu/pulse-runtime'
import { assignRuntimeToolCallIds, contentHash, ModelFallbackController, OutputValidationError, estimateProjectionTokens, stableSerialize, validateAdapterResult, validateJsonSchema, modelFallbackError, runtimeErrorFromCause } from '@hunterzhu/pulse-runtime'
import type { ProviderAdapter } from './types.js'

/** Stop waiting even if a provider does not settle promptly after abort. */
function abortable<T>(run: () => Promise<T>, signal: AbortSignal, enabled: boolean): Promise<T> {
  if (!enabled) return run()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('EFFECT_CANCELLED'))
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(run).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

class AsyncSlot {
  private active = 0
  private readonly pending: Array<{ signal: AbortSignal | undefined; resolve: (release: () => void) => void; reject: (error: unknown) => void }> = []
  constructor(private readonly limit: number) {}
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.limit === Number.POSITIVE_INFINITY || this.active < this.limit) { this.active++; return () => this.release() }
    if (signal?.aborted) throw new Error('EFFECT_CANCELLED')
    return new Promise<() => void>((resolve, reject) => {
      const request = { signal, resolve, reject }
      const onAbort = (): void => { const index = this.pending.indexOf(request); if (index >= 0) this.pending.splice(index, 1); reject(new Error('EFFECT_CANCELLED')) }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      this.pending.push(request)
    })
  }
  private release(): void {
    const next = this.pending.shift()
    if (!next) { this.active = Math.max(0, this.active - 1); return }
    if (next.signal?.aborted) { next.reject(new Error('EFFECT_CANCELLED')); this.release(); return }
    next.resolve(() => this.release())
  }
}

class SlotPool {
  private readonly slots = new Map<string, AsyncSlot>()
  constructor(private readonly limits: Readonly<Record<string, number>> = {}) {}
  get(key: string): AsyncSlot { let slot = this.slots.get(key); if (!slot) { slot = new AsyncSlot(this.limits[key] ?? Number.POSITIVE_INFINITY); this.slots.set(key, slot) }; return slot }
}

function jsonCandidates(text: string): unknown[] {
  const found: unknown[] = []
  const push = (value: string): void => {
    try {
      const parsed = JSON.parse(value)
      found.push(parsed)
      if (typeof parsed === 'string' && parsed !== value) push(parsed)
    } catch { /* keep scanning */ }
  }
  const trimmed = text.trim()
  if (trimmed) push(trimmed)
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let end = start; end < text.length; end++) {
      const char = text[end]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') inString = true
      else if (char === '{') depth++
      else if (char === '}') {
        depth--
        if (depth === 0) { push(text.slice(start, end + 1)); start = end; break }
      }
    }
  }
  return found
}

function toJson(value: unknown, seen = new Set<object>()): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('LLM_OUTPUT_NOT_SERIALIZABLE'); return value }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('LLM_OUTPUT_NOT_SERIALIZABLE')
    seen.add(value)
    try { return value.map((item) => toJson(item, seen)) } finally { seen.delete(value) }
  }
  if (typeof value === 'object') {
    if (value instanceof Uint8Array || value instanceof ArrayBuffer || value instanceof Date || Object.getPrototypeOf(value) !== Object.prototype || seen.has(value)) throw new Error('LLM_OUTPUT_NOT_SERIALIZABLE')
    seen.add(value)
    try { return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, toJson(item, seen)])) } finally { seen.delete(value) }
  }
  throw new Error('LLM_OUTPUT_NOT_SERIALIZABLE')
}

function candidateMetadata(candidate: ModelCandidate, attempts: Array<{ effectId: string; attemptId: string; attemptNo: number; candidate: ModelCandidate }>, usage: ReadonlyMap<string, NonNullable<LLMResult['usage']>>, slotWaitMs: ReadonlyMap<string, number>, routes: JsonValue): JsonValue {
  return { selected: { id: candidate.id, providerId: candidate.providerId }, routes, attempts: attempts.map((attempt) => {
    const recorded = usage.get(attempt.attemptId)
    const usageJson = recorded === undefined ? undefined : { ...(recorded.inputTokens === undefined ? {} : { inputTokens: recorded.inputTokens }), ...(recorded.outputTokens === undefined ? {} : { outputTokens: recorded.outputTokens }), ...(recorded.reasoningTokens === undefined ? {} : { reasoningTokens: recorded.reasoningTokens }), ...(recorded.visibleOutputChars === undefined ? {} : { visibleOutputChars: recorded.visibleOutputChars }), ...(recorded.cachedInputTokens === undefined ? {} : { cachedInputTokens: recorded.cachedInputTokens }), ...(recorded.cacheWriteInputTokens === undefined ? {} : { cacheWriteInputTokens: recorded.cacheWriteInputTokens }), ...(recorded.uncachedInputTokens === undefined ? {} : { uncachedInputTokens: recorded.uncachedInputTokens }), ...(recorded.latencyMs === undefined ? {} : { latencyMs: recorded.latencyMs }), ...(recorded.cost === undefined ? {} : { cost: recorded.cost }) }
    const waited = slotWaitMs.get(attempt.attemptId)
    return { effectId: attempt.effectId, attemptId: attempt.attemptId, attemptNo: attempt.attemptNo, modelId: attempt.candidate.id, providerId: attempt.candidate.providerId, ...(waited === undefined ? {} : { slotWaitMs: waited }), ...(usageJson === undefined ? {} : { usage: usageJson }) }
  }) }
}

import type { PrefixComparison } from './request-diagnostics.js'
export interface AttemptDimensions extends PrefixComparison {
  contextEstimate?:number
  contextLimit?:number
  contextReserve?:number
  queueWaitMs?: number
  contextBuildMs?: number
  providerLatencyMs?: number
  firstTokenLatencyMs?: number
  lane: string
  model: string
  phase: string
  retry: boolean
  standardSol?: boolean
  apiMode?: string
  prefixSegments?: Array<{cacheSegment:string; bytes:number; cacheBoundary:number}>
  cacheBoundaryCount?: number
  promptVersion?: number
  cacheMode?: string
  cacheBreakpoints?: number[]
  prefixChange?: string
  reusablePrefixBytes?: number
}

export function createModelEffectExecutor(config: { reviewPolicy?: ReviewExecutionPolicy; resolveImage?: (ref: string, agentId: string, privacy: LLMRequestProjection['privacy']) => string | Promise<string>; router: ModelRouter; providers: ReadonlyMap<string, ProviderAdapter>; requirements?: ModelRouteRequirements; maxConcurrentByProvider?: Readonly<Record<string, number>>; maxConcurrentByModel?: Readonly<Record<string, number>>; modelBudget?: () => { limit: number; used: number }; beforeProviderAttempt?: (purpose?: string) => Promise<void>; afterProviderAttempt?: (usage: LLMResult['usage'], receiptId?: string, purpose?: string, dimensions?: AttemptDimensions) => Promise<void> }): EffectExecutor & { dispose(): void; forkConnectionScope(): EffectExecutor & { dispose(): void } } {
  const fallback = new ModelFallbackController()
  const providerSlots = new SlotPool(config.maxConcurrentByProvider)
  const modelSlots = new SlotPool(config.maxConcurrentByModel)
  const scoped = (scope: string, rejected = new Map<string, Error>()): EffectExecutor => async (effect, signal, emitObservation): Promise<EffectExecution> => {
    if (effect.kind !== 'llm') throw new Error(`UNSUPPORTED_EFFECT_KIND:${effect.kind}`)
    const input = effect.input && typeof effect.input === 'object' && !Array.isArray(effect.input) ? effect.input as Record<string, JsonValue> : {}
    const task = (input.request as unknown as LLMRequestProjection | undefined)?.images?.length ? 'vision' : input.task
    const request = input.request
    if (typeof task !== 'string' || !request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_LLM_EFFECT_INPUT')
    const projection = request as unknown as LLMRequestProjection
    const purpose = effect.key?.startsWith('$compact') ? 'compaction' : effect.key?.startsWith('verify-sources') ? 'source-verification' : effect.key?.startsWith('verify-claims') ? 'claim-verification' : effect.key?.startsWith('progress-review') ? 'progress-review' : effect.key === 'safety-review' ? 'approval' : effect.key?.startsWith('verify-task') ? 'final-verification' : effect.key?.startsWith('verify-stage') || task === 'verify' ? 'verification' : task === 'plan' ? 'planning' : 'work'
    let providerAttempts = 0
    const protocol: Record<string, string> = {}
    const observations: NonNullable<EffectExecution['observations']> = []
    const usage = new Map<string, NonNullable<LLMResult['usage']>>()
    const slotWaitMs = new Map<string, number>()
    let lastSchemaViolation: JsonValue | undefined
    let failedForSchema = false
    const dynamicRequirements = input.requirements && typeof input.requirements === 'object' && !Array.isArray(input.requirements) ? input.requirements as Record<string, JsonValue> : {}
    const reviewKey = task === 'verify' && config.reviewPolicy && typeof dynamicRequirements.reviewKey === 'string' ? dynamicRequirements.reviewKey : undefined
    let reviewAudit: Omit<ReviewAttemptEvent, 'elapsedMs' | 'status' | 'code'> | undefined
    let reviewStartedAt = 0
    const structuredRequirement = dynamicRequirements.structuredOutput
    const structuredSchema = structuredRequirement && typeof structuredRequirement === 'object' && !Array.isArray(structuredRequirement) ? (structuredRequirement as Record<string, JsonValue>).schema : undefined
    if (structuredSchema !== undefined && (input.outputSchema === undefined || stableSerialize(structuredSchema) !== stableSerialize(input.outputSchema))) return { value: null, status: 'failed', executionState: 'failed', privacy: projection.privacy, error: { code: 'STRUCTURED_OUTPUT_CONTRACT_MISMATCH', message: 'requirements.structuredOutput.schema must equal outputSchema.' } }
    const routeRequirements: ModelRouteRequirements = { ...(projection.images?.length ? { imageInput: true } : {}), ...config.requirements, ...(typeof dynamicRequirements.toolCalling === 'boolean' ? { toolCalling: dynamicRequirements.toolCalling } : {}), ...(typeof dynamicRequirements.structuredOutput === 'boolean' ? { structuredOutput: dynamicRequirements.structuredOutput } : structuredSchema === undefined ? {} : { structuredOutput: true }), ...(dynamicRequirements.reasoning === 'low' || dynamicRequirements.reasoning === 'medium' || dynamicRequirements.reasoning === 'high' ? { reasoning: dynamicRequirements.reasoning } : {}), ...(typeof dynamicRequirements.maxOutputTokens === 'number' ? { maxOutputTokens: dynamicRequirements.maxOutputTokens } : {}), ...(typeof dynamicRequirements.contextSize === 'number' ? { contextSize: dynamicRequirements.contextSize } : {}) }
    if (reviewKey) delete routeRequirements.maxOutputTokens
    const routeDiagnostics = config.router.diagnostics(task, projection.privacy, routeRequirements, estimateProjectionTokens(projection) + (typeof routeRequirements.maxOutputTokens === 'number' ? routeRequirements.maxOutputTokens : 0))
    const candidates = config.router.routeProjection(task, projection, routeRequirements)
    const attemptNo = Math.max(1, effect.attemptNo)
    const retryIndex = effect.retryPolicy?.sameModel === false && candidates.length ? Math.min(attemptNo - 1, candidates.length - 1) : attemptNo - 1
    const candidate = candidates[effect.retryPolicy?.sameModel ? 0 : retryIndex]
    const maxAttempts = effect.retryPolicy?.maxAttempts ?? candidates.length
    const canFallback = candidate !== undefined && attemptNo < Math.max(0, maxAttempts) && (effect.retryPolicy?.sameModel !== undefined || candidates[attemptNo] !== undefined)
    const contextExhausted = projection.contextSpec?.contextProtocolVersion === 2 && routeDiagnostics.some(route => route.reasons.length > 0 && route.reasons.every(reason => reason === 'CONTEXT_WINDOW_TOO_SMALL'))
    if (candidate === undefined) return { value: null, status: 'failed', executionState: 'failed', privacy: projection.privacy, error: { code: candidates.length === 0 ? contextExhausted ? 'CONTEXT_BUDGET_EXCEEDED' : 'NO_ELIGIBLE_MODEL' : 'MODEL_ATTEMPT_LIMIT_REACHED', message: candidates.length === 0 ? contextExhausted ? 'Required context exceeds the model window. Settled evidence and checkpoint are retained; reduce context or select a larger model before resuming.' : 'No model candidate satisfies the task, privacy, capability, and context requirements.' : 'No additional routed model candidate is available for this Effect.' }, metadata: { routes: routeDiagnostics as unknown as JsonValue, attempts: [] } }
    // Scoped to this run, including its parallel lanes. Never retain prompts or key material.
    const providerStop = 'provider:' + candidate.providerId
    const modelStop = 'model:' + JSON.stringify([candidate.providerId, candidate.id])
    const signature = contentHash([candidate.providerId, candidate.id, task, config.router.reasoningEffort(task, candidate.id) ?? candidate.reasoningEffort ?? dynamicRequirements.reasoningEffort ?? null,
      input.outputSchema ?? null, projection.blocks.filter(b => b.kind === 'tools'), projection.images?.length ?? 0])
    const result = await fallback.execute(effect.id, [candidate], async (attempt) => {
      failedForSchema = false
      const provider = config.providers.get(attempt.candidate.providerId)
      if (!provider) throw modelFallbackError({ retryable: false, localClosed: true, sideEffectState: 'none', cause: new Error(`UNKNOWN_PROVIDER:${attempt.candidate.providerId}`) })
      const slotStartedAt = Date.now()
      let providerRelease: (() => void)
      try { providerRelease = await providerSlots.get(attempt.candidate.providerId).acquire(signal) } catch (cause) {
        if (signal.aborted) throw modelFallbackError({ retryable: false, localClosed: true, sideEffectState: 'none', cause })
        throw cause
      }
      let modelRelease: (() => void) | undefined
      try { modelRelease = await modelSlots.get(attempt.candidate.id).acquire(signal) } catch (cause) { providerRelease(); if (signal.aborted) throw modelFallbackError({ retryable: false, localClosed: true, sideEffectState: 'none', cause }); throw cause }
      slotWaitMs.set(attempt.attemptId, Math.max(0, Date.now() - slotStartedAt))
      const releases = [providerRelease, modelRelease]
      const parentSignal = signal
      let reviewTimer: ReturnType<typeof setTimeout> | undefined
      let reviewTimedOut = false
      let requestSignal = signal
      let providerStartedAt: number | undefined
      let feedbackRecorded = false
      const recordFeedback = (outcome: 'succeeded' | 'failed' | 'refused' | 'schema_rejected', quality: number): void => {
        if (feedbackRecorded) return
        feedbackRecorded = true
        config.router.recordFeedback({ modelId: attempt.candidate.id, providerId: attempt.candidate.providerId, outcome, quality, ...(usage.get(attempt.attemptId) === undefined ? {} : { usage: usage.get(attempt.attemptId)! }) })
      }
      try {
        const startedAt = Date.now()
        const usageReceiptId = randomUUID()
        let requestAt: number | undefined, firstVisibleAt: number | undefined
        const streamAttempt = { no: attemptNo, emitted: false }
        const onObservation = (chunk: string): void => {
          if (reviewKey && requestSignal.aborted) return
          streamAttempt.emitted = true
          if (chunk && requestAt !== undefined) firstVisibleAt ??= Date.now()
          const observation = { type: 'chunk' as const, data: chunk }
          if (emitObservation) emitObservation(observation)
          else observations.push(observation)
        }
        const onReasoning = emitObservation === undefined ? undefined : (chunk: string): void => {
          if (reviewKey && requestSignal.aborted) return
          streamAttempt.emitted = true
          emitObservation({ type: 'chunk', data: { kind: 'reasoning', text: chunk, task, modelId: attempt.candidate.id, providerId: attempt.candidate.providerId, attemptNo: streamAttempt.no } })
        }
        emitObservation?.({ type: 'trace', data: { kind: 'llm.attempt', task, purpose, modelId: attempt.candidate.id, providerId: attempt.candidate.providerId, attemptNo, fallback: attemptNo > 1 } })
        const images = projection.images === undefined ? undefined : await Promise.all(projection.images.map(async image => {
          if (image.data) return image
          if (!projection.contextSpec.artifactRefs?.includes(image.ref) || !config.resolveImage) throw Object.assign(new Error('IMAGE_RESOLVER_REQUIRED'), { retryable: false })
          return { ...image, data: await config.resolveImage(image.ref, effect.agentId, projection.privacy) }
        }))
        const hydrated = images === undefined ? projection : { ...projection, images }
        signal.throwIfAborted()
        const prior = rejected.get(providerStop) ?? rejected.get(modelStop) ?? rejected.get(signature)
        if (prior) throw prior
        const localOllamaReview = task === 'verify' && attempt.candidate.capabilities.local &&
          (provider.providerKind ?? provider.id) === 'ollama'
        const review = reviewKey ? await config.reviewPolicy!.claim(reviewKey, localOllamaReview) : undefined
        if (review) {
          const controller = new AbortController()
          reviewTimer = setTimeout(() => { reviewTimedOut = true; controller.abort() }, review.timeoutMs)
          signal = AbortSignal.any([parentSignal, controller.signal])
          requestSignal = signal
        }
        await config.beforeProviderAttempt?.(purpose)
        const override = config.router.reasoningEffort(task, attempt.candidate.id)
        const configuredEffort = review ? reviewEffort(provider.providerKind ?? provider.id, attempt.candidate, override) : override ?? attempt.candidate.reasoningEffort
        const reasoningEffort = configuredEffort ?? (dynamicRequirements.reasoningEffort === 'low' ? 'low' : undefined)
        const maxOutputTokens = review ? Math.max(1, Math.min(review.attempt === 1 ? 8192 : 16384, attempt.candidate.capabilities.maxOutputTokens ?? 4096, attempt.candidate.capabilities.maxContextTokens - estimateProjectionTokens(projection))) : routeRequirements.maxOutputTokens ?? attempt.candidate.capabilities.maxOutputTokens
        if (review && reviewKey) { reviewStartedAt = Date.now(); reviewAudit = { reviewKey, attempt: review.attempt, model: attempt.candidate.id, ...(reasoningEffort ? { reasoningEffort } : {}), maxOutputTokens: maxOutputTokens!, timeoutMs: review.timeoutMs } }

        providerStartedAt = Date.now()
        providerAttempts++
        const budget = config.modelBudget?.()
        const blocks = budget && projection.contextSpec?.contextProtocolVersion !== 2 ? [...hydrated.blocks, { kind: 'lane' as const, content: `Host model-call ledger: limit=${budget.limit}, used=${budget.used} (including this request), remaining=${Math.max(0, budget.limit - budget.used)}. This is shared by planning, tools' approval reviews, retries, compaction and final verification. Reserve at least two requests for verification. Produce an incremental usable deliverable now; do not spend the remaining allowance on discovery or start another run.` }] : hydrated.blocks
        const reviewBlocks = review && review.attempt > 1 ? [...blocks, { kind: 'lane' as const, content: 'Final bounded verification attempt: return concise visible JSON matching the requested schema. Preserve every material finding. No tools, invented evidence, or execution authorization.' }] : blocks
        const budgeted = budget || review ? { ...hydrated, blocks: reviewBlocks, projectionHash: contentHash(reviewBlocks) } : hydrated
        const dimensions: AttemptDimensions = {
          queueWaitMs: slotWaitMs.get(attempt.attemptId)!,
          lane: effect.ownerLaneId, model: attempt.candidate.id, retry: attemptNo > 1,
          phase: purpose === 'work' && /-turn-\d+$/.test(effect.key)
            ? (effect.key.endsWith('-turn-1') ? 'worker-first' : 'worker-follow') : purpose,
        }
        const normalizedOutput = validateAdapterResult(await abortable(() => provider.executeAttempt({
          ...(projection.contextSpec?.contextProtocolVersion === 2 ? { diagnosticScope: scope, workPhase: purpose, cacheLayout: workCacheLayout(input.inputs,projection) } : {}), request: budgeted, connectionKey: `${scope}:${effect.agentId}:${effect.ownerLaneId}`, signal, model: attempt.candidate.id, onComparison: comparison => { Object.assign(dimensions,comparison) }, onRequest: diagnostic => {
          requestAt ??= Date.now()
          dimensions.contextEstimate=diagnostic.estimatedInputTokens
          dimensions.contextLimit=attempt.candidate.capabilities.maxContextTokens
          dimensions.contextReserve=diagnostic.outputReserveTokens ?? routeRequirements.maxOutputTokens ?? 4096
          dimensions.contextBuildMs = Math.max(0,requestAt-providerStartedAt!)
          const { apiMode, standardSol, cacheMode, cacheBreakpoints, prefixChange, reusablePrefixBytes } = diagnostic
          Object.assign(dimensions, { apiMode, standardSol, cacheMode, cacheBreakpoints, prefixChange, reusablePrefixBytes,
            historyExtensionValid:diagnostic.historyExtensionValid, comparisonScope:diagnostic.comparisonScope, firstChangedSegment:diagnostic.firstChangedSegment, sharedPrefixBytes:diagnostic.sharedPrefixBytes,
            toolSetDelta:diagnostic.toolSetDelta, cacheBoundaryReason:diagnostic.cacheBoundaryReason, cacheMissCategory:diagnostic.cacheMissCategory,
            prefixSegments:diagnostic.prefixSegments, cacheBoundaryCount:diagnostic.cacheBoundaryCount, promptVersion:diagnostic.promptVersion })
          if (diagnostic.apiMode) protocol.apiMode = diagnostic.apiMode
          if (diagnostic.outputMode) protocol.outputMode = diagnostic.outputMode
          const observation = { type: 'trace' as const, data: { kind: 'context.request', protocol: projection.contextSpec?.contextProtocolVersion ?? 1, segment: projection.contextSpec?.journal?.segment ?? null, reason: projection.contextSpec?.journal?.reason ?? null, ...diagnostic } }
          if (emitObservation) emitObservation(observation); else observations.push(observation)
          if (projection.contextSpec?.contextProtocolVersion === 2 && diagnostic.estimatedInputTokens + (diagnostic.outputReserveTokens ?? routeRequirements.maxOutputTokens ?? 4096) > attempt.candidate.capabilities.maxContextTokens) throw Object.assign(new Error('Prepared provider payload exceeds the model context budget. Checkpoint and settled receipts are retained.'), { code: 'CONTEXT_BUDGET_EXCEEDED', retryable: false })
        }, ...(review ? { ignoreConfiguredReasoning: true } : {}), ...(reasoningEffort === undefined ? {} : { reasoningEffort }), ...(configuredEffort === undefined ? {} : { strictReasoning: true }), ...(attempt.candidate.supportedReasoningEfforts === undefined ? {} : { supportedReasoningEfforts: attempt.candidate.supportedReasoningEfforts }), ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }), ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }), onObservation, ...(onReasoning === undefined ? {} : { onReasoning }), ...(config.beforeProviderAttempt === undefined && !review ? {} : { beforeRetryAttempt: async () => {
          if (review) throw Object.assign(new Error('Provider retry is owned by the bounded review policy.'), { code: 'PROVIDER_NETWORK_ERROR', retryable: true })
          await config.beforeProviderAttempt?.(purpose)
          providerAttempts++
          if (!streamAttempt.emitted) return
          streamAttempt.no += 1
          streamAttempt.emitted = false
          emitObservation?.({ type: 'trace', data: { kind: 'llm.attempt', task, purpose, modelId: attempt.candidate.id, providerId: attempt.candidate.providerId, attemptNo: streamAttempt.no, fallback: true } })
        } }) }), signal, Boolean(review)))
        const output=assignRuntimeToolCallIds(normalizedOutput,effect.id)
        // onRequest follows request lowering. Adapters without that signal
        // have no measured wire/first-visible-chunk split.
        if (requestAt!==undefined) {
          dimensions.providerLatencyMs = Math.max(0,Date.now()-requestAt)
          if (firstVisibleAt!==undefined) dimensions.firstTokenLatencyMs = Math.max(0,firstVisibleAt-requestAt)
        }
        const measuredUsage = { ...(output.usage ?? {}), outputTruncated: output.finishReason === 'length', visibleOutputChars: output.text.length, latencyMs: output.usage?.latencyMs ?? Math.max(0, Date.now() - startedAt), ...(output.usage?.uncachedInputTokens === undefined && output.usage?.inputTokens !== undefined && output.usage.cachedInputTokens !== undefined ? { uncachedInputTokens: Math.max(0, output.usage.inputTokens - output.usage.cachedInputTokens) } : {}) }
        await config.afterProviderAttempt?.(measuredUsage, usageReceiptId, purpose, dimensions)
        usage.set(attempt.attemptId, measuredUsage)
        if (output.finishReason === 'length' && input.outputSchema !== undefined) throw Object.assign(new OutputValidationError('adapter', 'OUTPUT_TRUNCATED', 'Model output reached its token limit; incomplete output was rejected.', { outputTokens: output.usage?.outputTokens ?? null, reasoningTokens: output.usage?.reasoningTokens ?? null, visibleOutputChars: output.text.length, maxOutputTokens: routeRequirements.maxOutputTokens ?? config.requirements?.maxOutputTokens ?? null }), { retryable: false })
        if (output.finishReason === 'refusal') { recordFeedback('refused', 0); throw new OutputValidationError('adapter', 'MODEL_REFUSAL', output.refusal ?? 'Provider refused the request.') }
        if (input.outputSchema !== undefined) {
          const candidates = output.structured === undefined ? jsonCandidates(output.text) : [output.structured, ...jsonCandidates(output.text)]
          const matched = candidates.find((candidate) => validateJsonSchema(candidate, input.outputSchema as JsonValue))
          if (matched === undefined) {
            const issue=reviewIssue(normalizedOutput)??originalWireIssue(candidates[0],input.outputSchema)
            const event={type:'trace' as const,data:{kind:'output.schema_rejected',...issue}}
            if(emitObservation)emitObservation(event);else observations.push(event)
            lastSchemaViolation = reviewIssue(normalizedOutput)?toJson(issue):toJson(candidates[0] ?? output.text)
            failedForSchema = true
            recordFeedback('schema_rejected', 0)
            throw new OutputValidationError('structured', 'OUTPUT_SCHEMA_VIOLATION', 'Provider output did not match the declared schema')
          }
          output.structured = matched as LLMResult['structured']
        }
        failedForSchema = false
        recordFeedback('succeeded', 1)
        return output
      } catch (cause) {
        if (reviewTimedOut && !parentSignal.aborted) cause = Object.assign(new Error('Review request timed out; evidence retained.'), { code: 'REVIEW_REQUEST_TIMEOUT', retryable: true })
        // Transport failure still consumed time. Preserve measured timing, but
        // never invent token counts or costs when the provider returned none.
        if (providerStartedAt !== undefined) {
          const measured = usage.get(attempt.attemptId) ?? { latencyMs: Math.max(1, Date.now() - providerStartedAt) }
          usage.set(attempt.attemptId, measured)
          usage.set(effect.attemptId, measured)
        }
        const stopped = cause && typeof cause === 'object' && 'code' in cause && /^(?:TASK_MODEL_CALL_BUDGET_|AI_APPROVAL_DENIED|APPROVAL_DENIED|TOOL_CANCELLED)/.test(String(cause.code))
        if (!stopped) recordFeedback('failed', 0)
        if (signal.aborted && !reviewTimedOut) throw modelFallbackError({ retryable: false, localClosed: true, sideEffectState: 'none', cause })
        if (cause instanceof Error && 'code' in cause && permanentProviderFailure(String(cause.code)) && rejected.size < 64)
          rejected.set(/^(PROVIDER_HTTP_40[12]|PROVIDER_QUOTA_EXHAUSTED)$/.test(String(cause.code))
            ? providerStop : /^PROVIDER_HTTP_40[34]$/.test(String(cause.code)) ? modelStop : signature, cause)
        const retryable = cause && typeof cause === 'object' && 'retryable' in cause && typeof (cause as { retryable?: unknown }).retryable === 'boolean' ? (cause as { retryable: boolean }).retryable : true
        throw modelFallbackError({ retryable, localClosed: true, sideEffectState: 'none', cause })
      } finally { if (reviewTimer) clearTimeout(reviewTimer); signal = parentSignal; for (const release of releases.reverse()) release() }
    }, 1).then((value) => {
      const providerAttempt = value.attempts.at(-1)
      const measuredUsage = providerAttempt === undefined ? undefined : usage.get(providerAttempt.attemptId)
      if (measuredUsage !== undefined) usage.set(effect.attemptId, measuredUsage)
      const waited = providerAttempt === undefined ? undefined : slotWaitMs.get(providerAttempt.attemptId)
      if (waited !== undefined) slotWaitMs.set(effect.attemptId, waited)
      return { ...value, attempts: value.attempts.map((attempt) => ({ ...attempt, effectId: effect.id })) }
    }).catch((cause) => {
      if (failedForSchema && lastSchemaViolation !== undefined) return { result: { text: '', toolCalls: [], finishReason: 'error' as const }, candidate, attempts: [{ effectId: effect.id, attemptId: effect.attemptId, attemptNo, candidate }], schemaRejected: lastSchemaViolation }
      const inner = cause && typeof cause === 'object' && 'modelFallback' in cause ? (cause as { modelFallback?: { cause?: unknown } }).modelFallback?.cause : cause
      if (inner instanceof OutputValidationError && inner.code === 'MODEL_REFUSAL') return { result: { text: '', refusal: inner.message, toolCalls: [], finishReason: 'refusal' as const }, candidate, attempts: [{ effectId: effect.id, attemptId: effect.attemptId, attemptNo, candidate }], refused: true, retryable: canFallback }
      const fallbackError = cause && typeof cause === 'object' && 'modelFallback' in cause ? (cause as { modelFallback?: { retryable?: boolean; cause?: unknown } }).modelFallback : undefined
      const error = runtimeErrorFromCause(fallbackError?.cause ?? cause, 'MODEL_EXECUTION_FAILED')
      return { result: { text: '', toolCalls: [], finishReason: 'error' as const }, candidate, attempts: [{ effectId: effect.id, attemptId: effect.attemptId, attemptNo, candidate }], failed: { ...error, ...(reviewKey && error.code === 'OUTPUT_TRUNCATED' ? { retryable: canFallback } : canFallback && fallbackError?.retryable !== false && error.retryable !== false ? { retryable: true } : {}) } }
    })
    if (reviewAudit) {
      const code = 'schemaRejected' in result ? 'OUTPUT_SCHEMA_VIOLATION' : 'refused' in result ? 'MODEL_REFUSAL' : 'failed' in result ? result.failed.code : result.result.finishReason === 'length' ? 'OUTPUT_TRUNCATED' : undefined
      await config.reviewPolicy!.record({ ...reviewAudit, elapsedMs: Math.max(0, Date.now() - reviewStartedAt), status: code ? 'unavailable' : 'completed', ...(code ? { code } : {}) })
    }
    if ('schemaRejected' in result) return { value: null, status: 'failed', executionState: 'failed', privacy: projection.privacy, error: { code: 'OUTPUT_SCHEMA_VIOLATION', message: 'Provider output did not match the declared schema.', ...(canFallback ? { retryable: true } : {}) }, metadata: { ...(candidateMetadata(result.candidate, result.attempts, usage, slotWaitMs, routeDiagnostics as unknown as JsonValue) as Record<string, JsonValue>), ...protocol, providerAttempts }, rejectedOutput: { value: result.schemaRejected, privacy: projection.privacy, derivedFrom: [...(effect.derivedFrom ?? [])] } }
    if ('refused' in result) return { value: null, status: 'failed', executionState: 'failed', privacy: projection.privacy, error: { code: 'MODEL_REFUSAL', message: result.result.refusal ?? 'Provider refused the request.', ...(result.retryable ? { retryable: true } : {}) }, metadata: { ...(candidateMetadata(result.candidate, result.attempts, usage, slotWaitMs, routeDiagnostics as unknown as JsonValue) as Record<string, JsonValue>), ...protocol, providerAttempts } }
    if ('failed' in result) return { value: null, status: 'failed', executionState: 'failed', privacy: projection.privacy, error: result.failed, metadata: { ...(candidateMetadata(result.candidate, result.attempts, usage, slotWaitMs, routeDiagnostics as unknown as JsonValue) as Record<string, JsonValue>), ...protocol, providerAttempts } }
    const modelValue = input.outputSchema !== undefined || typeof input.schema === 'string' ? (result.result.structured ?? result.result.text) : result.result
    const value = toJson(modelValue)
    return { value, privacy: projection.privacy, sideEffectState: 'none', executionState: 'succeeded', metadata: { ...(candidateMetadata(result.candidate, result.attempts, usage, slotWaitMs, routeDiagnostics as unknown as JsonValue) as Record<string, JsonValue>), ...protocol, providerAttempts }, ...(observations.length ? { observations } : {}) }
  }
  const fork = () => { const scope = randomUUID(); return Object.assign(scoped(scope), { dispose: () => { for (const provider of config.providers.values()) provider.releaseConnectionScope?.(scope) } }) }
  return Object.assign(fork(), { forkConnectionScope: fork })
}
