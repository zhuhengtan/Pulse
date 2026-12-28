import { expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { VoiceBridge, validateDictation, VoiceWorkEvents } from '../packages/server/src/voice/bridge.js'
import { VoiceEngine, encodeWav, sampleIssue } from '../packages/desktop/src/voice/engine.mjs'
import {
  voiceCommand,
  correctTerms,
  spokenText,
  endSilenceMs,
  finalVoiceReply,
  VoiceTaskTracker,
} from '../packages/desktop/src/voice/interaction.mjs'

it('requires clear voice commands, protects code and prioritizes negative conclusions', () => {
  expect(voiceCommand('停一下。')).toBe('stop')
  expect(voiceCommand('停止上一个任务')).toBeUndefined()
  expect(correctTerms('帮我检查 github 和 myGame', ['MyGame'])).toBe('帮我检查 GitHub 和 MyGame')
  expect(correctTerms('git clone /github/123')).toBe('git clone /github/123')
  const text = '完成 12 项。' + '过程。'.repeat(100) + '2 项失败。\n|表格|详情|\nhttps://example.org\n'
  expect(spokenText(text)).toContain('2 项失败')
  expect(spokenText(text)).not.toMatch(/表格|example/)
  expect(spokenText(text, 'full').length).toBeGreaterThan(spokenText(text).length)
  expect([endSilenceMs(0.4), endSilenceMs(2), endSilenceMs(5), endSilenceMs(0.8, '然后')]).toEqual([
    400, 650, 1100, 1100,
  ])
})
it('keeps single-vector compatibility and rejects noisy and inconsistent training samples', () => {
  const samples = new Float32Array(40000).fill(0.1)
  expect(sampleIssue(samples, 0.05)).toMatch(/噪声/)
  expect(sampleIssue(samples.slice(0, 4000), 0)).toMatch(/两秒/)
  expect(sampleIssue(new Float32Array(40000).fill(1), 0)).toMatch(/音量/)
  const engine = Object.assign(Object.create(VoiceEngine.prototype), {
    config: { speakerThreshold: 0.6 },
    speaker: [0, 1],
    emit: vi.fn(),
    embedding: () => [1, 0],
  })
  expect(engine.matches([0, 1])).toBe(true)
  engine.enroll(samples)
  engine.embedding = () => [0, 1]
  engine.enroll(samples)
  expect(engine.vectors).toHaveLength(1)
  engine.embedding = () => [1, 0]
  engine.enroll(samples)
  engine.enroll(samples)
  const value = engine.emit.mock.calls.at(-1)[0]
  expect(value.type).toBe('enrolled')
  expect(value.vector).toHaveLength(3)
  engine.speaker = value.vector
  expect(engine.matches([1, 0])).toBe(true)
  expect(engine.matches([0, 1])).toBe(false)
})
it('binds task notices to the initiating request and work run', () => {
  const events = new VoiceWorkEvents(),
    tracker = new VoiceTaskTracker()
  events.associate('v1', 'c', 'p', '任务')
  events.change('c', 'r', 'accepted')
  expect(events.snapshot(() => false)[0]?.state).toBe('accepted')
  expect(events.snapshot((id) => id === 'r')[0]?.state).toBe('running')
  events.change('c', 'r', 'running')
  events.change('c', 'another', 'succeeded')
  expect(tracker.update(events.snapshot())).toEqual([])
  tracker.observe('v1')
  expect(tracker.update(events.snapshot())[0].state).toBe('running')
  expect(tracker.update(events.snapshot())).toEqual([])
  events.change('c', 'r', 'approval')
  expect(tracker.update(events.snapshot())[0].notice).toContain('确认')
  tracker.clear()
  events.change('c', 'r', 'failed')
  expect(tracker.update(events.snapshot())).toEqual([])
  expect(
    finalVoiceReply(
      {
        receipts: [{ messageId: 'v1', state: 'completed', runId: 'bad' }],
        messages: [{ role: 'assistant', replyToId: 'msg-v1', text: 'no' }],
      },
      'v1',
      'r',
    ),
  ).toBeUndefined()
})
it('bounds PCM, ignores forged results and cancels pending inference on revoke', async () => {
  const bridge = new VoiceBridge()
  const client = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, send: vi.fn() })
  const pcm = encodeWav(new Float32Array(8000))
  expect(validateDictation(pcm)).toBe(pcm)
  expect(() => validateDictation('invalid')).toThrow()
  const abort = new AbortController()
  expect(() => bridge.infer('asr', pcm, abort.signal)).toThrow('VOICE_DESKTOP_REQUIRED')
  bridge.attach(client as any)
  const result = bridge.infer('asr', pcm, abort.signal)
  const id = JSON.parse(client.send.mock.calls[0]![0]).id
  bridge.result({} as any, id, { text: 'spoof' })
  bridge.result(client as any, id, { text: 'hello', private: 'drop' })
  await expect(result).resolves.toEqual({ text: 'hello' })
  const next = bridge.infer('asr', pcm, abort.signal)
  abort.abort()
  await expect(next).rejects.toThrow('UNAVAILABLE')
  client.emit('close')
  expect(bridge.online).toBe(false)
})
it('retries short wake words at the VAD boundary without accepting another speaker', () => {
  const events: any[] = []
  const clip = new Float32Array(10000)
  const engine = Object.assign(Object.create(VoiceEngine.prototype), {
    emit: (value: unknown) => events.push(value),
    config: { speakerThreshold: 0.6, followupSeconds: 30 },
    embedding: () => [1, 0],
    speaker: [0, 1],
    segmentAudio: () => new Float32Array(13200),
    detectKeyword: (samples: Float32Array) => (samples === clip ? { keyword: 'wake', timestamps: [0.45] } : undefined),
  })
  engine.dispatch({ samples: clip })
  expect(events).toEqual([{ type: 'status', status: expect.stringContaining('未匹配') }])
  engine.speaker = [1, 0]
  engine.dispatch({ samples: clip })
  expect(events.at(-1)).toEqual({ type: 'wake' })
})
it('only interrupts background playback early after speaker verification', () => {
  const events: any[] = []
  const engine = Object.assign(Object.create(VoiceEngine.prototype), {
    emit: (data: unknown) => events.push(data),
    config: { speakerThreshold: 0.6, followupSeconds: 30 },
    speaker: [1, 0],
    embedding: () => [0, 1],
    playbackActive: true,
    historySamples: 0,
    vad: { isDetected: () => true },
  })
  const data = new Float32Array(1024).fill(0.1)
  const feed = () => {
    engine.rememberAudio(data)
    engine.monitor(data)
  }
  feed()
  expect(events[0]).toEqual({ type: 'duck', active: true })
  for (let i = 0; i < 10; i++) feed()
  expect(events.at(-1)).toEqual({ type: 'duck', active: false })
  expect(engine.playbackActive).toBe(true)
  engine.embedding = () => [1, 0]
  for (let i = 0; i < 11; i++) feed()
  expect(events.at(-1)).toEqual({ type: 'owner-interrupt' })
  expect(engine.playbackActive).toBe(false)
})
