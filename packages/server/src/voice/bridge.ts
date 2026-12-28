import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'

/** Only a loopback desktop session may register. No generic URL or IPC forwarding. */
export class VoiceBridge {
  private desktop?: WebSocket
  private ownerId: string | undefined
  private pending = new Map<string, { finish: (value?: unknown) => void }>()
  get online() {
    return this.desktop?.readyState === 1
  }
  revoke(id: string) {
    if (this.ownerId !== id || !this.desktop) return
    this.desktop.close(1008, 'Authorization revoked')
    for (const item of this.pending.values()) item.finish()
  }
  attach(client: WebSocket, ownerId?: string) {
    if (this.online) return
    if (this.desktop) for (const item of this.pending.values()) item.finish()
    this.desktop = client
    this.ownerId = ownerId
    client.once('close', () => {
      if (this.desktop !== client) return
      delete this.desktop
      for (const item of this.pending.values()) item.finish()
    })
  }
  result(client: WebSocket, id: string, value: unknown) {
    if (client === this.desktop) this.pending.get(id)?.finish(value)
  }
  infer(kind: 'asr' | 'tts' | 'lease-start' | 'lease-end', input: string, signal: AbortSignal) {
    const client = this.desktop
    if (!client || !this.online) throw Error('VOICE_DESKTOP_REQUIRED')
    if (this.pending.size >= 3 || client.bufferedAmount > 3000000) throw Error('VOICE_LOCAL_BUSY')
    if (signal.aborted) throw Error('VOICE_REQUEST_CANCELLED')
    return new Promise<unknown>((resolve, reject) => {
      const id = randomUUID()
      const abort = () => finish()
      const timer = setTimeout(abort, 60000)
      const finish = (value?: unknown) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        const data = value as
          | { ok?: boolean; text?: unknown; audio?: unknown; mime?: unknown; error?: unknown }
          | undefined
        if (kind.startsWith('lease-') && data?.ok === true) resolve({ ok: true })
        else if (kind === 'asr' && typeof data?.text === 'string' && data.text.length <= 20000)
          resolve({ text: data.text })
        else if (
          kind === 'tts' &&
          data?.mime === 'audio/wav' &&
          typeof data.audio === 'string' &&
          data.audio.length < 12_000_000
        )
          resolve({ audio: data.audio, mime: data.mime })
        else
          reject(
            Error(
              data?.error === 'VOICE_LOCAL_MODEL_NOT_INSTALLED' || data?.error === 'VOICE_DICTATION_BUSY'
                ? data.error
                : 'VOICE_LOCAL_UNAVAILABLE',
            ),
          )
      }
      this.pending.set(id, { finish })
      signal.addEventListener('abort', abort, { once: true })
      try {
        client.send(JSON.stringify({ type: 'voice-infer', kind, id, input }), (e) => {
          if (e) abort()
        })
      } catch {
        abort()
      }
    })
  }
}

export function validateDictation(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1_300_000) throw Error('VOICE_AUDIO_INVALID')
  const b = Buffer.from(value, 'base64')
  if (
    b.length < 46 ||
    b.length > 960044 ||
    b.length % 2 ||
    b.toString('ascii', 0, 4) !== 'RIFF' ||
    b.readUInt32LE(4) !== b.length - 8 ||
    b.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
    b.readUInt32LE(16) !== 16 ||
    b.readUInt16LE(20) !== 1 ||
    b.readUInt16LE(22) !== 1 ||
    b.readUInt32LE(24) !== 16000 ||
    b.readUInt16LE(34) !== 16 ||
    b.toString('ascii', 36, 40) !== 'data' ||
    b.readUInt32LE(40) !== b.length - 44
  )
    throw Error('VOICE_AUDIO_INVALID')
  return value
}

const notices: Record<string, string> = {
  accepted: '任务已经提交',
  running: '任务正在执行',
  approval: '有一项操作需要你在界面确认',
  question: '有一个问题需要你补充信息',
  approval_resolved: '已收到确认',
  succeeded: '任务已完成，请查看结果',
  failed: '任务执行失败，请查看工作记录',
  cancelled: '任务已取消',
  interrupted: '任务已中断，请查看工作记录',
  pending: '任务结果待处理',
  conflict: '任务存在冲突，请查看详情',
  returned: '任务控制权已交回',
}
type VoiceWork = {
  requestId: string
  conversationId: string
  projectId: string
  title: string
  state: string
  notice: string
  runId?: string
}
export class VoiceWorkEvents {
  private items = new Map<string, VoiceWork>()
  associate(requestId: string, conversationId: string, projectId: string, title: string) {
    this.items.set(conversationId, {
      requestId,
      conversationId,
      projectId,
      title,
      state: 'accepted',
      notice: notices.accepted!,
    })
    if (this.items.size > 64) this.items.delete(this.items.keys().next().value!)
  }
  follow(requestId: string, id: string, projectId: string, title: string, runId: string) {
    const prior = this.items.get(id)
    if (prior?.runId === runId) {
      prior.requestId = requestId
      return
    }
    this.associate(requestId, id, projectId, title)
    this.change(id, runId, 'accepted')
  }
  private conclusions = new Map<string, string>()
  conclusion(id: string, runId: string, text: string) {
    if (this.items.get(id)?.runId !== runId) return
    const sentence = text
      .trim()
      .split(/[。！？!?\n]/u)[0]
      ?.trim()
    if (!sentence || sentence.length > 120 || /[|\\/`@=]|https?:|token|secret|password|密钥|密码|凭证/i.test(sentence))
      return
    this.conclusions.set(runId, sentence.replace(/[*#]/g, ''))
    if (this.conclusions.size > 64) this.conclusions.delete(this.conclusions.keys().next().value!)
  }
  change(id: string, runId: string, state: string) {
    const item = this.items.get(id)
    if (!item || !notices[state] || (item.runId && item.runId !== runId)) return
    if (state === 'accepted' && item.state !== 'accepted') return
    const final = this.conclusions.get(runId)
    const notice =
      final && (state === 'succeeded' || state === 'failed')
        ? (state === 'failed' ? '任务执行失败。' : '任务已完成。') + final
        : notices[state]
    Object.assign(item, { runId, state, notice })
  }
  snapshot(isRunning?: (runId: string) => boolean) {
    return Array.from(this.items.values(), (item) =>
      item.state === 'accepted' && item.runId && isRunning?.(item.runId)
        ? { ...item, state: 'running', notice: notices.running! }
        : { ...item },
    )
  }
}
