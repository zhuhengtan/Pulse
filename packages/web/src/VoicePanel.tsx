import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AudioMutedOutlined, AudioOutlined, DownOutlined, PhoneFilled, SoundOutlined } from '@ant-design/icons'
import { VoiceCall, emptyCall, type CallState } from './voice-call.js'
import type { PulseWebTransport } from './transport.js'
import { PulseBrand } from './PulseBrand.js'
import './voice-call.css'

export function startVoiceCall() {
  window.dispatchEvent(new Event('pulse:voice-call'))
}
export function useVoicePanel(transport: PulseWebTransport, allowed: boolean, openWork: (id: string) => void) {
  const [state, setState] = useState<CallState>()
  const [small, collapse] = useState(false)
  const wave = useRef<HTMLDivElement>(null)
  const call = useRef<VoiceCall | undefined>(undefined)
  useEffect(() => {
    if (!allowed) return
    const start = () => {
      collapse(false)
      if (call.current) return
      setState(emptyCall())
      const next = new VoiceCall(
        transport,
        (s) => {
          if (call.current !== next) return
          setState(s)
          if (s.ended) {
            call.current = undefined
            collapse(false)
          }
        },
        (level) => wave.current?.style.setProperty('--voice-level', String(level)),
      )
      call.current = next
      void next.start()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && call.current) collapse(true)
    }
    window.addEventListener('pulse:voice-call', start)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pulse:voice-call', start)
      window.removeEventListener('keydown', escape)
      const previous = call.current
      call.current = undefined
      previous?.end()
      setState(undefined)
    }
  }, [transport, allowed])
  if (!state || !allowed) return null
  const status = state.muted ? '麦克风已静音' : state.phase
  const hangup = (
    <button type="button" className="vp-end" aria-label="挂断" onClick={() => call.current?.end()}>
      <PhoneFilled rotate={135} />
    </button>
  )
  return createPortal(
    <aside className={'voice-panel' + (small ? ' vp-small' : '')} aria-label="Pulse 语音通话">
      <header>
        <button type="button" onClick={() => collapse(!small)} disabled={state.ended}>
          <PulseBrand variant="app" />
          {small ? status : 'Pulse 语音'}
        </button>
        {state.remaining <= 15 && <small>{state.remaining} 秒后结束</small>}
        {state.ended ? (
          <button onClick={() => setState(undefined)}>关闭</button>
        ) : small ? (
          hangup
        ) : (
          <button aria-label="收起通话" onClick={() => collapse(true)}>
            <DownOutlined />
          </button>
        )}
      </header>
      {!small && (
        <>
          {!state.ended && (
            <div ref={wave} className="vp-wave" aria-hidden>
              {Array.from({ length: 21 }, (_, i) => (
                <i
                  key={i}
                  style={{
                    height:
                      'calc(6px + var(--voice-level, 0) * ' +
                      (1 - Math.abs(i - 10) / 12) * (30 + 20 * Math.abs(Math.sin(i * 5))) +
                      'px)',
                  }}
                />
              ))}
            </div>
          )}
          <strong role="status">{status}</strong>
          <div className="vp-caption">
            {(state.partial || state.user) && (
              <p>
                <small>你</small>
                <span className={state.partial ? 'vp-interim' : ''}>{state.partial || state.user}</span>
              </p>
            )}
            {state.reply && (
              <p>
                <small>Pulse</small>
                {state.reply}
              </p>
            )}
            {state.tasks.map((t) => (
              <button
                key={t.conversationId}
                onClick={() => {
                  collapse(true)
                  openWork(t.conversationId)
                }}
              >
                {t.title} · {t.notice} ›
              </button>
            ))}
          </div>
          {!state.ended && (
            <footer>
              <button
                aria-label={state.muted ? '取消静音' : '静音'}
                aria-pressed={state.muted}
                onClick={() => call.current?.toggleMute()}
              >
                {state.muted ? <AudioMutedOutlined /> : <AudioOutlined />}
              </button>
              {hangup}
              <button aria-label="停止播报" title="停止播报" onClick={() => call.current?.stopPlayback()}>
                <SoundOutlined />
              </button>
            </footer>
          )}
        </>
      )}
    </aside>,
    document.body,
  )
}
