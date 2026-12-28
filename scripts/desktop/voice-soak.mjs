/** Local, opt-in synthetic audio soak. No chat, microphone, audio device or downloads. */
import { LocalSpeech } from '../../packages/desktop/src/voice/local-speech.mjs'
import { VoiceMetrics } from '../../packages/desktop/src/voice/interaction.mjs'
import { constants } from 'node:fs'
import { mkdtemp, cp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const path = process.env.PULSE_LOCAL_SPEECH_MODELS
assert(path, 'Set PULSE_LOCAL_SPEECH_MODELS to a verified local model directory')
const duration = Number(process.argv[2] ?? 7200)
assert(Number.isInteger(duration) && duration >= 0 && duration <= 86400)
const root = await mkdtemp(join(tmpdir(), 'pulse-voice-soak-'))
const engine = new LocalSpeech({ root, node: () => process.execPath })
const abort = new AbortController(),
  metrics = new VoiceMetrics()
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => abort.abort())
let cycles = 0
try {
  await cp(path, root, { recursive: true, mode: constants.COPYFILE_FICLONE })
  const init = performance.now()
  await engine.start()
  assert(engine.state.asr.ready && engine.state.tts.ready)
  const start = performance.now()
  console.log(JSON.stringify({ readyMs: Math.round(start - init), pid: engine.child.pid }))
  do {
    const before = performance.now()
    const audio = await engine.request('speech', { text: '你好，我是你的语音助手。', voice: '45', speed: 1 })
    const played = performance.now()
    const result = await engine.request('transcribe', { audio: audio.audio, language: 'zh' })
    assert.match(result.text, /语音|助手/)
    assert.equal(engine.pending.size, 0)
    metrics.add(cycles ? 'warmTTS' : 'coldTTS', played - before)
    metrics.add(cycles ? 'warmASR' : 'coldASR', performance.now() - played)
    const elapsed = Math.round((performance.now() - start) / 1000)
    const usage =
      process.platform === 'win32'
        ? undefined
        : execFileSync('ps', ['-p', String(engine.child.pid), '-o', 'rss=,%cpu='], { encoding: 'utf8' }).trim()
    console.log(
      JSON.stringify({ cycles: ++cycles, elapsed, usage, queue: engine.pending.size, metrics: metrics.snapshot() }),
    )
    if (elapsed >= duration) break
    await sleep(Math.min(cycles < 5 ? 100 : 30000, (duration - elapsed) * 1000), undefined, { signal: abort.signal })
  } while (!abort.signal.aborted)
} finally {
  const child = engine.child
  const exit = child && once(child, 'close')
  engine.close()
  if (exit) await exit
  await rm(root, { recursive: true, force: true })
}
assert(!abort.signal.aborted)
console.log(JSON.stringify({ completed: true, cycles, duration }))
