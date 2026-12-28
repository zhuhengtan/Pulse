import { useEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import type { PulseWebTransport } from './transport.js'
import { VoiceInputSession, type VoicePreferences } from './voice-input.js'

/** Explicit five-second recognition check. Never sends a chat message or persists the transcript. */
export function VoiceProbe({
  transport,
  config,
  disabled,
}: {
  transport: PulseWebTransport
  config: VoicePreferences
  disabled: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  const current = useRef<VoiceInputSession | undefined>(undefined)
  const [phase, setPhase] = useState(''),
    [level, setLevel] = useState(0),
    [result, setResult] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function cancel() {
    clearTimeout(timer.current)
    const old = current.current
    current.current = undefined
    old?.cancel()
    setPhase('')
    setResult('')
    setLevel(0)
  }
  useEffect(() => {
    const group = root.current?.closest('details')
    const fold = () => {
      if (!group?.open) cancel()
    }
    group?.addEventListener('toggle', fold)
    const hidden = () => {
      if (document.hidden) cancel()
    }
    const close = () => cancel()
    document.addEventListener('visibilitychange', hidden)
    for (const name of ['pagehide', 'pulse:voice-preempt', 'pulse:voice-call']) window.addEventListener(name, close)
    return () => {
      group?.removeEventListener('toggle', fold)
      document.removeEventListener('visibilitychange', hidden)
      for (const name of ['pagehide', 'pulse:voice-preempt', 'pulse:voice-call'])
        window.removeEventListener(name, close)
      clearTimeout(timer.current)
      current.current?.cancel()
    }
  }, [])
  function start() {
    window.dispatchEvent(new Event('pulse:voice-preempt'))
    const fragments = new Map<number, string>()
    const test = new VoiceInputSession({
      config,
      transport,
      desktop: Boolean(window.pulseDesktop),
      onPhase: (value) => {
        if (current.current !== test) return
        if (value === 'recording') {
          timer.current = setTimeout(() => test.stop(), 5000)
          setPhase('请说一句话，五秒后自动停止')
        } else if (value === 'preparing') setPhase('正在准备麦克风')
        else if (value === 'transcribing') setPhase('正在识别')
        else {
          current.current = undefined
          clearTimeout(timer.current)
          setPhase('')
          setResult((previous) => previous || '没有听清，请检查麦克风。')
        }
      },
      onError: (message) => {
        if (current.current === test) setResult(message)
      },
      onText: ({ segment, text }) => {
        if (current.current === test) {
          fragments.set(segment, text)
          setResult([...fragments.values()].join(' '))
        }
      },
      onLevel: setLevel,
    })
    current.current = test
    void test.start()
  }
  return (
    <div className="voice-probe" ref={root}>
      <p className="voice-hint">
        {config.asr.backend === 'local' ? '测试录音在本机识别。' : '测试录音将发给已配置的识别服务，可能计费。'}
        识别文字只在这里显示。
      </p>
      <div className="voice-actions">
        {phase ? (
          <>
            <Button onClick={cancel}>取消收音</Button>
            <meter min={0} max={1} value={Math.min(1, level * 8)} aria-label="测试输入强度" />
            {phase}
          </>
        ) : (
          <Button disabled={disabled} onClick={start}>
            测试收音与识别
          </Button>
        )}
        {result && !phase && (
          <Button type="text" onClick={cancel}>
            清除结果
          </Button>
        )}
      </div>
      <div role="status" style={{ overflowWrap: 'anywhere' }}>
        {result}
      </div>
    </div>
  )
}
