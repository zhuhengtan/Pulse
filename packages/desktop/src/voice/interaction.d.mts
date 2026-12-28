export function endSilenceMs(seconds: number, partial?: string, pauses?: number): number
export function voiceTaskConfirmation(text: string): boolean
export function voiceCommand(text: string): string | undefined
export function correctTerms(text: string, custom?: string[]): string
export function spokenText(text: string, mode?: string): string
export function finalVoiceReply(
  view: unknown,
  id: string,
  runId?: string,
): { failed?: boolean; text?: string } | undefined
export type VoiceTask = {
  requestId: string
  conversationId: string
  runId?: string
  title: string
  state: string
  notice: string
}
export class VoiceTaskTracker {
  requests: Set<string>
  observe(id: string): void
  update(items?: VoiceTask[]): VoiceTask[]
  clear(): void
}
export class VoiceMetrics {
  add(metric: string, ms: number): void
  snapshot(): { metric: string; last: number; count: number; p50: number; p95: number }[]
}
