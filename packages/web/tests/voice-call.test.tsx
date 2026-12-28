import type { WebRunEvent } from '../src/transport.js'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceCall, emptyCall } from '../src/voice-call.js'
import { dictationAudio } from './fixtures/dictation-audio.js'

const sessions: VoiceCall[] = []
afterEach(() => {
  sessions.splice(0).forEach((c) => c.end())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function fixture() {
  const audio = dictationAudio()
  let runEvent: ((event: WebRunEvent) => void) | undefined
  let current = emptyCall(),
    id = '',
    onChange = () => {},
    pending = true
  const player = { pause: vi.fn(), play: vi.fn(async () => {}), volume: 1, onended: null as (() => void) | null }
  vi.stubGlobal(
    'Audio',
    class {
      constructor() {
        return player
      }
    },
  )
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith('config')) return Response.json({ asr: { model: 'local' }, tts: { model: 'test' } })
    if (path.endsWith('transcribe')) return Response.json({ text: '检查 GitHub' })
    if (path.endsWith('messages')) {
      id = JSON.parse(String(init!.body)).requestId
      return Response.json({ runId: 'r' })
    }
    if (path.endsWith('speech')) return Response.json({ audio: 'YQ==', mime: 'audio/wav' })
    if (path === '/api/assistant')
      return Response.json({
        receipts: [{ messageId: id, state: pending ? 'replying' : 'completed', runId: 'r' }],
        voiceTasks: [
          { requestId: 'another', conversationId: 'unrelated', state: 'accepted' },
          { requestId: id, conversationId: 'work', notice: '任务正在执行', state: 'running', title: '工作' },
        ],
        messages: [
          { role: 'assistant', replyToId: 'msg-' + id, messageKind: 'pre_reply', text: '请稍等' },
          { role: 'assistant', replyToId: 'msg-' + id, messageKind: 'reply', text: '任务已提交。' },
        ],
      })
    throw Error('unexpected ' + path)
  })
  const call = new VoiceCall(
    {
      request,
      subscribe: () => () => {},
      subscribeChat: (_id, _after, fn) => {
        runEvent = fn
        return () => {
          runEvent = undefined
        }
      },
      onChange: (cb) => {
        onChange = cb
        return () => {
          onChange = () => {}
        }
      },
    },
    (s) => {
      current = s
    },
  )
  sessions.push(call)
  const say = () => {
    audio.speech(3)
    audio.emit(new Float32Array(16000))
  }
  return {
    audio,
    request,
    call,
    player,
    say,
    state: () => current,
    approval: () =>
      runEvent?.({
        type: 'interactions',
        runId: 'r',
        seq: 1,
        data: { interactions: [{ groupId: 'group', kind: 'approval', items: [] }] },
      }),
    finish: () => {
      pending = false
      onChange()
    },
  }
}
it('plays one correlated final, tracks the right work and ducks then restores for a short noise', async () => {
  const f = fixture()
  await f.call.start()
  f.say()
  await vi.waitFor(() => expect(f.state().tasks.map((t) => t.conversationId)).toEqual(['work']))
  expect(f.player.play).not.toHaveBeenCalled()
  f.finish()
  f.finish()
  await vi.waitFor(() => expect(f.player.play).toHaveBeenCalledOnce())
  expect(f.state().reply).toBe('任务已提交。')
  f.audio.emit(new Float32Array(1000).fill(0.1))
  expect(f.player.volume).toBeLessThan(0.5)
  f.audio.emit(new Float32Array(8000))
  expect(f.player.volume).toBe(1)
  f.audio.speech(1)
  expect(f.player.pause).toHaveBeenCalledOnce()
  f.call.end()
  expect(f.audio.stop).toHaveBeenCalledOnce()
  expect(f.request.mock.calls.filter(([path]) => path.endsWith('messages'))).toHaveLength(1)
})
it('suppresses stale replies after stopping playback without a task cancellation', async () => {
  const f = fixture()
  await f.call.start()
  f.say()
  await vi.waitFor(() => expect(f.state().tasks.length).toBe(1))
  f.call.stopPlayback()
  f.finish()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(f.player.play).not.toHaveBeenCalled()
  expect(f.request.mock.calls.every(([path]) => !path.includes('cancel'))).toBe(true)
})
it('mutes, warns after 105 seconds and closes the idle call after 120 seconds', async () => {
  vi.useFakeTimers()
  const f = fixture()
  await f.call.start()
  f.call.toggleMute()
  f.say()
  await vi.advanceTimersByTimeAsync(105000)
  expect(f.state().remaining).toBe(15)
  expect(f.request.mock.calls.some(([path]) => path.endsWith('messages'))).toBe(false)
  await vi.advanceTimersByTimeAsync(15000)
  expect(f.state().ended).toBe(true)
  expect(f.audio.stop).toHaveBeenCalledOnce()
})
it('does not post after hangup during recognition', async () => {
  const f = fixture()
  await f.call.start()
  let complete!: (response: Response) => void
  f.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  f.say()
  await vi.waitFor(() => expect(complete).toBeDefined())
  f.call.end()
  complete(Response.json({ text: 'late' }))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(f.request.mock.calls.filter(([path]) => path.endsWith('messages'))).toHaveLength(0)
})
it('commits a long turn only once after a thinking pause', async () => {
  const f = fixture()
  await f.call.start()
  f.audio.speech(17)
  f.audio.emit(new Float32Array(4500))
  f.audio.speech(2)
  await vi.waitFor(() => expect(f.state().partial).toBe('检查 GitHub'))
  expect(f.request.mock.calls.filter(([path]) => path.endsWith('messages'))).toHaveLength(0)
  f.audio.emit(new Float32Array(20000))
  await vi.waitFor(() => expect(f.state().user).toBe('检查 GitHub检查 GitHub'))
  expect(f.request.mock.calls.filter(([path]) => path.endsWith('messages'))).toHaveLength(1)
})
it('leases desktop capture from the browser before opening and releases the same lease', async () => {
  const f = fixture()
  f.request
    .mockImplementationOnce(async () => Response.json({ asr: { model: 'sense', backend: 'local' } }))
    .mockImplementationOnce(async () => Response.json({ capabilities: { voiceSession: 1, desktopSpeech: true } }))
    .mockImplementationOnce(async () => {
      expect(f.audio.getUserMedia).not.toHaveBeenCalled()
      return Response.json({ ok: true })
    })
    .mockImplementationOnce(async () => Response.json({ ok: true }))
  await f.call.start()
  f.call.end()
  await vi.waitFor(() => expect(f.request.mock.calls.filter(([path]) => path === '/api/voice/capture')).toHaveLength(2))
  const actions = f.request.mock.calls
    .filter(([path]) => path.endsWith('capture'))
    .map(([, init]) => JSON.parse(String(init?.body)))
  expect(actions.map((a) => a.action)).toEqual(['start', 'end'])
  expect(actions[0].id).toBe(actions[1].id)
})
it('does not retry an ambiguous send and reconciles via a real receipt event', async () => {
  const f = fixture()
  await f.call.start()
  const send = f.request.getMockImplementation()!
  f.request.mockImplementation(async (path, init) => {
    const result = await send(path, init)
    if (path.endsWith('/messages')) throw new Error('connection closed after admission')
    return result
  })
  f.say()
  await vi.waitFor(() => expect(f.state().phase).toContain('请勿重复发送'))
  f.finish()
  await vi.waitFor(() => expect(f.state().reply).toBe('任务已提交。'))
  expect(f.request.mock.calls.filter(([path]) => path.endsWith('messages'))).toHaveLength(1)
})
it('does not submit a spoken task cancellation or mistake it for hangup', async () => {
  const f = fixture()
  await f.call.start()
  f.request.mockImplementationOnce(async () => Response.json({ text: '取消刚才的任务。' }))
  f.say()
  await vi.waitFor(() => expect(f.player.play).toHaveBeenCalledOnce())
  expect(f.request.mock.calls.some(([path]) => path.endsWith('messages') || path.includes('cancel'))).toBe(false)
  expect(f.state().ended).toBe(false)
})

it('announces one approval cue per group without dropping the final receipt', async () => {
  const f = fixture()
  await f.call.start()
  f.say()
  await vi.waitFor(() => expect(f.state().tasks.length).toBe(1))
  f.approval()
  f.approval()
  await vi.waitFor(() => expect(f.player.play).toHaveBeenCalledOnce())
  f.player.onended?.()
  await vi.waitFor(() => expect(f.state().phase).toContain('界面确认'))
  f.finish()
  await vi.waitFor(() => expect(f.player.play).toHaveBeenCalledTimes(2))
  expect(f.state().reply).toBe('任务已提交。')
  expect(f.request.mock.calls.every(([path]) => !path.includes('approve'))).toBe(true)
})
