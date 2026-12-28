// Isolated HTTPS pairing. Only the disposable Chromium process trusts the test certificate.
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { cpSync, writeFileSync, rmSync, constants } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { readFileSync, mkdtempSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { request } from 'node:https'
import { createServer } from 'node:net'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const root = fileURLToPath(new URL('../../', import.meta.url)),
  imp = (p) => import(pathToFileURL(join(root, p)))
const { createLocalHost, H5Server } = await imp('packages/server/dist/index.js')
const { encodeWav } = await imp('packages/desktop/src/voice/engine.mjs')
const { LocalSpeech } = await imp('packages/desktop/src/voice/local-speech.mjs')
const WebSocket = createRequire(join(root, 'packages/desktop/package.json'))('ws')
assert(process.env.PULSE_LOCAL_SPEECH_MODELS, 'Set PULSE_LOCAL_SPEECH_MODELS to a verified model directory')
const v = mkdtempSync(join(tmpdir(), 'pulse-dictation-test-'))
try {
  const dir = mkdtempSync(join(v, 'tls-'))
  cpSync(process.env.PULSE_LOCAL_SPEECH_MODELS, join(v, 'models'), {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  })
  writeFileSync(
    join(v, 'openssl.cnf'),
    [
      '[req]',
      'distinguished_name=dn',
      'prompt=no',
      'x509_extensions=ext',
      '[dn]',
      'CN=127.0.0.1',
      '[ext]',
      'subjectAltName=IP:127.0.0.1',
    ].join('\n'),
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-config',
      join(v, 'openssl.cnf'),
      '-out',
      join(v, 'cert.pem'),
      '-keyout',
      join(v, 'key.pem'),
    ],
    { stdio: 'pipe', timeout: 15000 },
  )
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((r) => probe.close(r))
  Object.assign(process.env, {
    PULSE_H5_TLS_PORT: String(port),
    PULSE_H5_TLS_KEY: v + '/key.pem',
    PULSE_H5_TLS_CERT: v + '/cert.pem',
  })
  const profile = { provider: 'mock', defaultModel: 'mock' }
  const host = createLocalHost({
    cwd: dir,
    dataDir: dir,
    provider: profile,
    providerProfiles: { mock: profile },
    providerModels: { mock: { provider: 'mock', model: 'mock' } },
    activeModel: 'mock',
    assistantModel: 'mock',
    jarvis: { enabled: false },
  })
  const server = new H5Server(host, { host: '127.0.0.1', port: 0, dataDir: dir })
  const origin = 'https://127.0.0.1:' + port
  let cookie = '',
    socket
  const https = (path, body) =>
    new Promise((resolve, reject) => {
      const req = request(
        origin + path,
        {
          ca: readFileSync(v + '/cert.pem'),
          method: body ? 'POST' : 'GET',
          headers: { cookie, Origin: origin, 'Content-Type': 'application/json' },
        },
        (res) => {
          let data = ''
          res.on('data', (b) => (data += b))
          res.on('end', () => {
            if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0]
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} })
          })
        },
      )
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  const engine = new LocalSpeech({ root: join(v, 'models'), node: () => process.execPath })
  try {
    await host.init()
    const { port } = await server.start(),
      base = 'http://127.0.0.1:' + port
    const local = await fetch(base + '/api/session/local', {
      method: 'POST',
      headers: { Origin: base, 'X-Pulse-Client': 'electron' },
    })
    const headers = {
      Cookie: local.headers.get('set-cookie').split(';')[0],
      Origin: base,
      'X-Pulse-Client': 'electron',
      'Content-Type': 'application/json',
    }
    const admin = async (path, body) =>
      fetch(base + path, { headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined })
    const pair = await https('/api/pair', { code: server.createPairingCode().code })
    assert.equal(pair.status, 200)
    assert.equal((await https('/api/voice/dictation')).status, 403)
    assert.equal((await https('/api/voice/config')).status, 403)
    assert.equal((await https('/api/session/local', {})).status, 403)
    assert.equal((await admin('/api/devices/' + pair.body.deviceId + '/dictation', { enabled: true })).status, 200)
    assert.equal((await https('/api/voice/dictation')).body.allowed, true)
    assert.equal((await https('/api/voice/speech', { text: 'no' })).status, 403)
    assert.equal((await https('/api/voice/dictation', { audio: 'invalid' })).status, 400)
    socket = new WebSocket(base.replace('http:', 'ws:') + '/api/chat/socket', {
      headers: { ...headers, 'X-Pulse-Voice-Host': '1' },
    })
    socket.on('message', async (raw) => {
      const f = JSON.parse(raw)
      if (f.type !== 'voice-infer') return
      const body = await engine.request('transcribe', { language: 'zh', audio: f.input })
      socket.send(JSON.stringify({ type: 'voice-result', id: f.id, body }))
    })
    await once(socket, 'open')
    await engine.start()
    const speech = await engine.request('speech', { text: '你好，我是你的语音助手。', voice: '45', speed: 1 })
    const data = Buffer.from(speech.audio, 'base64')
    const rate = data.readUInt32LE(24),
      samples = Float32Array.from(
        { length: Math.floor((((data.length - 44) / 2) * 16000) / rate) },
        (_, i) => data.readInt16LE(44 + Math.floor((i * rate) / 16000) * 2) / 32768,
      )
    const result = await https('/api/voice/dictation', { audio: encodeWav(samples) })
    assert.equal(result.status, 200)
    assert.match(result.body.text, /语音|助手/)
    const { chromium } = createRequire(
      createRequire(join(root, 'packages/server/package.json')).resolve('@playwright/mcp'),
    )('playwright')
    const { createHash, X509Certificate } = await import('node:crypto')
    const hash = createHash('sha256')
      .update(new X509Certificate(readFileSync(v + '/cert.pem')).publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64')
    const browser = await chromium.launch({
      args: [
        '--ignore-certificate-errors-spki-list=' + hash,
        '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
      ],
    })
    try {
      const tab = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
      tab.setDefaultTimeout(8000)
      await tab.addInitScript((audio) => {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          value: async () => {
            const context = new AudioContext(),
              dest = context.createMediaStreamDestination()
            const source = context.createBufferSource()
            source.buffer = await context.decodeAudioData(Uint8Array.from(atob(audio), (x) => x.charCodeAt(0)).buffer)
            source.connect(dest)
            await context.resume()
            source.start(context.currentTime + 0.2)
            window.testTrack = dest.stream.getAudioTracks()[0]
            return dest.stream
          },
        })
      }, speech.audio)
      const posts = []
      tab.on('request', (r) => {
        if (r.url().endsWith('/api/assistant/messages')) posts.push(1)
      })
      try {
        await tab.goto(origin + '/?code=' + server.createPairingCode().code)
        const mic = tab.getByRole('button', { name: '按住说话', exact: true })
        await mic.waitFor()
        assert.equal(await tab.locator('.voice-call-button').count(), 0)
        const dev = await tab.evaluate(async () => await (await fetch('/api/session')).json())
        assert.equal(dev.localAdmin, false)
        assert.equal(await tab.evaluate(() => window.isSecureContext), true)
        assert.equal((await admin('/api/devices/' + dev.deviceId + '/dictation', { enabled: true })).status, 200)
        await tab.reload()
        await mic.waitFor()
        const cdp = await tab.context().newCDPSession(tab)
        const box = await mic.boundingBox()
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        const touch = (type, dy = 0) =>
          cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: type === 'touchEnd' ? [] : [{ x: point.x, y: point.y + dy }],
          })
        await touch('touchStart')
        const editor = tab.locator('.rich-composer [contenteditable]').first()
        await tab.waitForFunction(() => document.querySelector('.rich-composer')?.innerText.includes('语音'))
        await tab.waitForFunction(() =>
          document.querySelector('.rich-composer [contenteditable]')?.innerText.includes('助手'),
        )
        if (process.env.PULSE_LOCAL_SPEECH_ARTIFACTS)
          await tab.screenshot({ path: join(process.env.PULSE_LOCAL_SPEECH_ARTIFACTS, 'mobile-hold.png') })
        await touch('touchMove', -95)
        await touch('touchEnd')
        await tab.waitForFunction(() => window.testTrack?.readyState === 'ended')
        assert.equal((await editor.innerText()).trim(), '')
        await touch('touchStart')
        await tab.waitForFunction(() =>
          document.querySelector('.rich-composer [contenteditable]')?.innerText.includes('助手'),
        )
        await touch('touchEnd')
        await tab.waitForFunction(() => window.testTrack?.readyState === 'ended')
        await tab.waitForFunction(() => !document.querySelector('.rich-composer.is-dictating'))
        assert.match(await editor.innerText(), /助手/)
        await touch('touchStart')
        await tab.waitForFunction(() => window.testTrack?.readyState === 'live')
        assert.equal((await admin('/api/devices/' + dev.deviceId + '/dictation', { enabled: false })).status, 200)
        await tab.waitForFunction(() => window.testTrack?.readyState === 'ended')
        await touch('touchEnd')
        assert.equal(posts.length, 0)
        console.log('Touch simulation: paired TLS reload + ASR + swipe restore + release + live revoke OK')
      } catch (e) {
        console.error(
          'Last voice state',
          await tab
            .locator('.composer-voice-feedback')
            .textContent({ timeout: 500 })
            .catch(() => '(idle)'),
        )
        throw e
      }
    } finally {
      await browser.close()
    }
    await admin('/api/devices/' + pair.body.deviceId + '/dictation', { enabled: false })
    assert.equal((await https('/api/voice/dictation')).status, 403)
    console.log('TLS verified local paired ASR, permission grant, denial and revoke passed')
  } finally {
    socket?.close()
    const exit = engine.child && once(engine.child, 'close')
    engine.close()
    await Promise.all([exit, server.stop()])
    await host.close()
  }
} finally {
  rmSync(v, { recursive: true, force: true })
}
console.log('PASS paired dictation')
