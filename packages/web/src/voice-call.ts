import { apiJson, jsonRequest, type PulseWebTransport } from './transport.js'
import { VoiceInputSession, dictationError, type VoicePreferences } from './voice-input.js'
import {
  finalVoiceReply,
  spokenText,
  voiceCommand,
  voiceTaskConfirmation,
  VoiceMetrics,
  VoiceTaskTracker,
  type VoiceTask,
} from '../../desktop/src/voice/interaction.mjs'
import { speechSentences } from '../../desktop/src/voice/sentences.mjs'

// Read the actual PCM envelope without opening another device or AudioContext.
function waveform(base64: string) {
  const raw = atob(base64)
  if (raw.length < 46 || !raw.startsWith('RIFF') || raw.slice(36, 40) !== 'data') return
  const byte = (i: number) => raw.charCodeAt(i)
  const rate = byte(24) + byte(25) * 256 + byte(26) * 65536
  if (byte(20) !== 1 || byte(34) !== 16 || rate <= 0 || byte(22) < 1) return
  return (time: number) => {
    const start = 44 + 2 * Math.floor(time * rate) * byte(22)
    let energy = 0,
      n = 0
    for (let i = start; i + 1 < Math.min(raw.length, start + 2048); i += 8) {
      const value = ((byte(i) + byte(i + 1) * 256) << 16) >> 16
      energy += (value / 32768) ** 2
      n++
    }
    return Math.min(1, Math.sqrt(energy / Math.max(1, n)) * 6)
  }
}

export type CallState = {
  phase: string
  partial: string
  user: string
  reply: string
  muted: boolean
  level: number
  remaining: number
  tasks: VoiceTask[]
  ended: boolean
}
type Pending = { id: string; runId?: string; since: number; unsure?: boolean; interaction?: string }
type View = { receipts?: { messageId: string; runId: string }[]; voiceTasks?: VoiceTask[] }
export const voiceMetrics = new VoiceMetrics()
export const emptyCall = (): CallState => ({
  phase: '正在准备麦克风',
  partial: '',
  user: '',
  reply: '',
  muted: false,
  level: 0,
  remaining: 120,
  tasks: [],
  ended: false,
})

// A call owns only its capture, playback and observers. Ending it never cancels Work.
export class VoiceCall {
  private state = emptyCall()
  private capture?: VoiceInputSession
  private config!: VoicePreferences
  private playback = 0
  private routed = false
  private lastPoll = 0
  private audio: HTMLAudioElement | undefined
  private releaseAudio: (() => void) | undefined
  private synthesis = new AbortController()
  private lifetime = new AbortController()
  private lastActivity = Date.now()
  private cleanup: (() => void)[] = []
  private pending: Pending | undefined
  private tasks = new VoiceTaskTracker()
  private notices = new Map<string, VoiceTask>()
  private busy = false
  private refreshAgain = false
  private talking = false
  private lines: string[] = []
  private played = 0
  private speed = 1
  private speaking = false
  private connected = false
  private ducked = false
  private unsub: (() => void) | undefined
  private sendTail = Promise.resolve()
  private lastSpeech = 0
  private lastTurn = 0
  private replyAt = 0
  private playingLine = ''
  private interruption = ''
  private meter?: ReturnType<typeof waveform>
  constructor(
    private transport: PulseWebTransport,
    private render: (state: CallState) => void,
    private levelChanged?: (value: number) => void,
  ) {}
  private update(change: Partial<CallState>) {
    if (this.state.ended) return
    this.state = { ...this.state, ...change }
    this.render(this.state)
  }
  private watch() {
    const close = () => this.end(),
      hidden = () => {
        if (document.hidden) close()
      }
    for (const name of ['pagehide', 'pulse:voice-preempt']) {
      window.addEventListener(name, close)
      this.cleanup.push(() => window.removeEventListener(name, close))
    }
    document.addEventListener('visibilitychange', hidden)
    this.cleanup.push(() => document.removeEventListener('visibilitychange', hidden))
    const preference = (event: Event) => {
      if (!this.config) return
      this.config.autoSpeak = Boolean((event as CustomEvent).detail)
      if (!this.config.autoSpeak && this.speaking) this.stopPlayback()
    }
    window.addEventListener('pulse:auto-speak', preference)
    this.cleanup.push(() => window.removeEventListener('pulse:auto-speak', preference))
    const disconnect = this.transport.onConnection?.((online) => {
      this.connected = online
      if (!online) this.end('服务连接中断，已结束通话')
    })
    const changes = this.transport.onChange?.(() => {
      this.connected = true
      void this.refresh()
    })
    if (disconnect) this.cleanup.push(disconnect)
    if (changes) this.cleanup.push(changes)
    const timer = setInterval(() => {
      if (this.talking || this.speaking) this.lastActivity = Date.now()
      const remaining = 120 - Math.floor((Date.now() - this.lastActivity) / 1000)
      if (remaining <= 0) {
        this.end('长时间未交互，通话已结束')
        return
      }
      if (remaining !== this.state.remaining) this.update({ remaining })
      if ((!this.connected || this.pending?.unsure) && Date.now() - this.lastPoll >= 2000) {
        this.lastPoll = Date.now()
        void this.refresh()
      }
      this.announce()
    }, 500)
    this.cleanup.push(() => clearInterval(timer))
  }
  async start() {
    this.watch()
    try {
      this.config = await apiJson(this.transport, '/api/voice/config', { signal: this.lifetime.signal })
      if (this.state.ended) return
      if (!this.config.asr.model) throw Error('VOICE_ASR_MODEL_REQUIRED')
      if (!this.state.ended) await this.listen()
    } catch (error) {
      this.end(dictationError(error))
    }
  }
  private listen() {
    const session = new VoiceInputSession({
      transport: this.transport,
      desktop: Boolean(window.pulseDesktop),
      call: true,
      config: this.config,
      onPhase: (phase) => {
        if (phase === 'transcribing') this.update({ phase: '正在识别' })
        if (phase === 'recording') this.update({ phase: '正在聆听' })
      },
      onError: (message) => this.end(message),
      onLevel: (level) => {
        if (this.state.ended) return
        const value = Math.max(
          this.audio && this.meter ? this.meter(this.audio.currentTime) : 0,
          Math.min(1, level * 8),
        )
        if (this.levelChanged) this.levelChanged(value)
        else this.update({ level: value })
      },
      acceptSpeech: () => !this.speaking || this.config.bargeIn !== false,
      onSpeaking: (duration) => {
        this.lastSpeech = Date.now()
        if (!this.ducked && (this.audio || this.routed)) this.duck(true)
        if (duration >= 200 && !this.talking) {
          this.talking = true
          this.lastActivity = Date.now()
          this.interruption = this.playingLine
          this.stopPlayback(false)
          this.update({ phase: '正在聆听', partial: '' })
        }
      },
      onQuiet: () => this.duck(false),
      onText: ({ text }) => this.update({ partial: text }),
      onFinal: (text, ms, silence) => {
        voiceMetrics.add('收音与断句', silence)
        voiceMetrics.add('语音识别', ms)
        this.talking = false
        this.lastTurn = this.lastSpeech
        this.update({ partial: '' })
        const normalize = (s: string) => s.toLowerCase().replace(/[\s\p{P}]/gu, '')
        const echo = normalize(text)
        if (echo.length >= 5 && normalize(this.interruption).includes(echo) && !voiceCommand(text)) {
          this.interruption = ''
          if (this.lines.length > this.played && this.config.autoSpeak !== false)
            void this.play(this.lines.slice(this.played), true)
          else this.update({ phase: '可以继续说' })
          return
        }
        this.interruption = ''
        if (!text) {
          this.update({ phase: '没有听清，请再说一次' })
          return
        }
        this.sendTail = this.sendTail
          .then(() => this.submit(text))
          .catch(() => this.end('连接中断，请查看聊天中的消息状态'))
      },
    })
    this.capture = session
    return session.start()
  }
  private duck(active: boolean) {
    this.ducked = active
    if (this.audio) this.audio.volume = active ? 0.18 : 1
    if (this.routed)
      void this.transport.request('/api/desktop/voice/preview-duck', jsonRequest('POST', { active })).catch(() => {})
  }
  toggleMute() {
    if (!this.config || this.state.ended) return
    if (!this.state.muted) {
      this.capture?.mute(true)
      this.levelChanged?.(0)
      this.duck(false)
      this.talking = false
      this.update({ muted: true, level: 0, partial: '' })
    } else {
      this.capture?.mute(false)
      this.update({ muted: false })
    }
  }
  private async submit(text: string) {
    if (this.state.ended || this.state.muted) return
    this.lastActivity = Date.now()
    this.update({ user: text })
    const command = voiceCommand(text)
    if (command === 'end') {
      this.end()
      return
    }
    if (command === 'stop') {
      this.stopPlayback()
      return
    }
    if (command) {
      this.replyAt = 0
      if (command === 'slow') this.speed = Math.max(0.6, this.speed - 0.15)
      if (command === 'full' || command === 'brief') this.lines = speechSentences(spokenText(this.state.reply, command))
      if (command !== 'continue' && command !== 'slow') this.played = 0
      if (this.lines.length > this.played) void this.play(this.lines.slice(this.played), true)
      else this.update({ phase: '暂无可继续播放的内容' })
      return
    }
    if (voiceTaskConfirmation(text)) {
      const active = this.state.tasks.filter((t) => ['accepted', 'running', 'approval', 'question'].includes(t.state))
      const prompt =
        active.length > 1
          ? '有多个任务，请选择要停止的工作会话，在界面确认。'
          : active.length === 1
            ? '请打开下方的任务卡，在工作会话中确认停止。'
            : '请在工作会话中选择并确认需要停止的任务。'
      this.update({ phase: prompt })
      if (this.config.autoSpeak !== false) void this.play([prompt], false)
      return
    }
    this.update({ phase: '正在思考' })
    const id = 'voice-' + crypto.randomUUID()
    const pending: Pending = { id, since: Date.now() }
    this.pending = pending
    this.tasks.observe(id)
    try {
      const receipt = await apiJson<{ runId: string }>(this.transport, '/api/assistant/messages', {
        ...jsonRequest('POST', { text, requestId: id, inputMode: 'voice', delivery: 'immediate' }),
        signal: this.lifetime.signal,
      })
      if (this.pending !== pending || this.state.ended) return
      pending.runId = receipt.runId
      this.unsub?.()
      this.unsub = this.transport.subscribeChat?.(
        receipt.runId,
        0,
        (event) => {
          if (this.pending !== pending || this.state.ended) return
          if (event.type === 'interactions' || event.type === 'resync') {
            const group = event.data.interactions?.[0]
            if (group && pending.interaction !== group.groupId) {
              pending.interaction = group.groupId
              const cue = group.kind === 'approval' ? '有一项操作需要你在界面确认' : '有一个问题需要你补充信息'
              this.update({ phase: cue })
              if (this.config.autoSpeak !== false && !this.talking) void this.play([cue], false, true)
            } else if (!group && pending.interaction) {
              delete pending.interaction
              this.update({ phase: '正在思考' })
            }
          }
          if (['run_finished', 'resync', 'complete', 'error'].includes(event.type)) void this.refresh()
        },
        () => {
          this.connected = false
        },
      )
    } catch {
      pending.unsure = true
      this.update({ phase: '提交状态待核对，请勿重复发送' })
    }
    await this.refresh()
  }
  private async refresh() {
    if (this.state.ended || !this.tasks.requests.size) return
    if (this.busy) {
      this.refreshAgain = true
      return
    }
    this.busy = true
    const pending = this.pending
    try {
      const view = await apiJson<View>(this.transport, '/api/assistant', { signal: this.lifetime.signal })
      if (this.state.ended) return
      for (const item of this.tasks.update(view.voiceTasks)) {
        this.notices.set(item.conversationId, item)
        this.update({
          tasks: [item, ...this.state.tasks.filter((t) => t.conversationId !== item.conversationId)].slice(0, 6),
        })
      }
      if (!pending || pending !== this.pending) return
      const result = finalVoiceReply(view, pending.id, pending.runId)
      if (!result) {
        if (Date.now() - pending.since > 600000) {
          this.stopPlayback()
          this.update({ phase: '请在聊天中查看回复' })
        }
        return
      }
      this.pending = undefined
      this.unsub?.()
      this.unsub = undefined
      if (result.failed) {
        this.update({ phase: '回复中断，请查看聊天' })
        return
      }
      this.replyAt = Date.now()
      voiceMetrics.add('模型响应', this.replyAt - pending.since)
      const reply = result.text ?? ''
      this.update({ reply, phase: '可以继续说' })
      this.lines = speechSentences(spokenText(reply, this.config.speechMode))
      this.played = 0
      if (this.config.autoSpeak !== false && !this.talking) void this.play(this.lines, true)
    } catch {
      this.connected = false
    } finally {
      this.busy = false
      if (this.refreshAgain) {
        this.refreshAgain = false
        void this.refresh()
      }
    }
  }
  private announce() {
    if (this.pending || this.speaking || this.talking || this.state.ended || Date.now() - this.lastSpeech < 900) return
    const item = this.notices.values().next().value
    if (!item) return
    this.notices.delete(item.conversationId)
    this.update({ phase: item.notice })
    if (this.config.autoSpeak !== false) void this.play([item.notice], false)
  }
  private async play(lines: string[], track: boolean, cue = false) {
    if (!lines.length || !this.config.tts?.model || this.state.ended) return
    this.stopPlayback(false, cue)
    const generation = this.playback,
      signal = this.synthesis.signal
    this.speaking = true
    if (track && this.replyAt) voiceMetrics.add('回复至请求合成', Date.now() - this.replyAt)
    this.update({ phase: '正在合成语音' })
    const speech = (text: string) =>
      apiJson<{ audio: string; mime: string }>(this.transport, '/api/voice/speech', {
        ...jsonRequest('POST', { text, backend: this.config.tts?.backend }),
        signal,
      }).catch(() => undefined)
    try {
      let next = speech(lines[0]!)
      for (const [i] of lines.entries()) {
        const started = Date.now()
        const value = await next
        if (generation !== this.playback) return
        if (!value) throw Error('语音合成失败')
        if (!i) voiceMetrics.add('首句语音合成', Date.now() - started)
        this.playingLine = lines[i]!
        if (window.pulseDesktop && this.config.speakerId) {
          if (lines[i + 1]) next = speech(lines[i + 1]!)
          this.routed = true
          this.update({ phase: '正在播报' })
          await apiJson(this.transport, '/api/desktop/voice/preview-output', {
            ...jsonRequest('POST', { ...value, rate: this.speed }),
            signal,
          })
          if (generation !== this.playback) return
          this.routed = false
          if (track) this.played++
          continue
        }
        this.meter = waveform(value.audio)
        const audio = (this.audio = new Audio('data:' + value.mime + ';base64,' + value.audio))
        audio.playbackRate = this.speed
        if (lines[i + 1]) next = speech(lines[i + 1]!)
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => finish(false), 180000)
          const finish = (ok: boolean) => {
            clearTimeout(timer)
            audio.onended = audio.onerror = null
            this.releaseAudio = undefined
            ok ? resolve() : reject(Error('播放中断'))
          }
          this.releaseAudio = () => finish(true)
          audio.onended = () => finish(true)
          audio.onerror = () => finish(false)
          void audio
            .play()
            .then(() => {
              if (generation !== this.playback) return
              this.update({ phase: '正在播报' })
              if (!i && track && this.replyAt) {
                voiceMetrics.add('回复至首声', Date.now() - this.replyAt)
                if (this.lastTurn) voiceMetrics.add('说完至首声', Date.now() - this.lastTurn)
                this.replyAt = 0
              }
            })
            .catch(() => {
              if (this.audio === audio) finish(false)
            })
        })
        if (generation !== this.playback) return
        if (track) this.played++
        this.audio = undefined
      }
      this.playingLine = ''
      this.meter = undefined
      this.update({ phase: cue && this.pending?.interaction ? lines[0]! : '可以继续说' })
    } catch {
      if (generation === this.playback) {
        this.stopPlayback(true, cue)
        this.update({ phase: '播放失败，请检查扬声器或语音服务' })
      }
    } finally {
      if (generation === this.playback) this.speaking = false
    }
  }
  stopPlayback(clearNotices = true, keepReceipt = false) {
    if (clearNotices) this.notices.clear()
    this.playingLine = ''
    this.meter = undefined
    this.playback++
    this.speaking = false
    this.ducked = false
    this.synthesis.abort()
    this.synthesis = new AbortController()
    if (this.routed) {
      this.routed = false
      void this.transport.request('/api/desktop/voice/preview-stop', jsonRequest('POST', {})).catch(() => {})
    }
    if (!keepReceipt) {
      this.pending = undefined
      this.unsub?.()
      this.unsub = undefined
    }
    this.audio?.pause()
    this.releaseAudio?.()
    this.audio = undefined
    this.update({ phase: '可以继续说' })
  }
  end(message = '语音对话已结束') {
    if (this.state.ended) return
    this.pending = undefined
    this.capture?.cancel()
    this.stopPlayback()
    this.lifetime.abort()
    this.unsub?.()
    this.cleanup.splice(0).forEach((fn) => fn())
    this.tasks.clear()
    this.notices.clear()
    this.update({ ...emptyCall(), ended: true, phase: message })
  }
}
