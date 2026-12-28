import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { afterEach, expect, it, vi } from 'vitest'

class Reader extends EventEmitter {
  connected = true
  requests: { id: string; path: string }[] = []
  disconnect() { this.connected = false }
  kill = vi.fn()
  send(message: { id: string; path: string }) { this.requests.push(message) }
  reply(index: number, body: string) { this.emit('message', { id: this.requests[index]!.id, body }) }
}

// Load the complete main module. Expose its local query entry point at the
// Electron ready boundary, without starting the UI, services or real children.
const main = new URL('../packages/desktop/src/main.mjs', import.meta.url)
const source = readFileSync(main, 'utf8')
  .replaceAll('import.meta.url', JSON.stringify(main.href))
  .replace('app.whenReady()', 'installation = runtime; directory = "."; expose(query); app.whenReady()')
const { outputText } = ts.transpileModule(source, {
  fileName: 'main.js',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, allowJs: true },
})

function setup() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const children: Reader[] = []
  const runtime = { entry: 'a/cli/dist/bin.js', source: true, state: { version: '1' }, root: '.', node: 'node' }
  const imports = new Map<string, unknown>([
    ['node:crypto', { randomUUID }], ['node:path', path], ['node:url', url],
    ['node:child_process', { spawn() { const child = new Reader(); children.push(child); return child } }],
    ['./dev-url.mjs', { desktopPageUrl: () => 'pulse://app/chat' }],
    ['./native-browser.mjs', { NativeBrowser: class {} }],
    ['electron', {
      app: { on() {}, requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}) },
      protocol: { registerSchemesAsPrivileged() {} },
    }],
  ])
  type Query = (path: string) => Promise<{ body: string }>
  let query!: Query
  runInNewContext(outputText, {
    URL, exports: {}, process: { env: {} }, setTimeout, clearTimeout, runtime,
    require: (name: string) => imports.get(name) ?? {},
    expose(fn: Query) { query = fn },
  })
  return {
    children, runtime,
    read: () => query('/api/projects').then(result => result.body, error => error.message),
  }
}

afterEach(() => { vi.useRealTimers() })

it.each(['exit', 'error', 'message'])('ignores retired Reader %s while its replacement has pending reads', async event => {
  const { children, runtime, read } = setup()
  const retired = read()
  await vi.advanceTimersByTimeAsync(0)
  runtime.entry = 'b/cli/dist/bin.js'
  const first = read(), second = read()
  await vi.advanceTimersByTimeAsync(0)
  expect(children).toHaveLength(2)
  const [old, current] = children as [Reader, Reader]
  expect(old.connected).toBe(false)
  expect(old.kill).toHaveBeenCalledWith('SIGTERM')
  await expect(retired).resolves.toBe('READER_RECONNECTING')
  if (event === 'message') old.emit(event, { id: current.requests[0]!.id, body: 'stale' })
  else if (event === 'error') old.emit(event, new Error('late'))
  else old.emit(event, 0)
  current.reply(1, 'second')
  current.reply(0, 'first')
  await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second'])
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['exit', 'error'])('settles all live reads on current Reader %s and reconnects after disconnection', async event => {
  const { children, read } = setup()
  const pending = [read(), read()]
  await vi.advanceTimersByTimeAsync(0)
  const child = children[0]!
  child.disconnect()
  child.emit(event, new Error('failed'))
  await expect(Promise.all(pending)).resolves.toEqual(['READER_DISCONNECTED', 'READER_DISCONNECTED'])
  expect(vi.getTimerCount()).toBe(0)
  const next = read()
  await vi.advanceTimersByTimeAsync(0)
  children[1]!.reply(0, 'recovered')
  await expect(next).resolves.toBe('recovered')
})

it('keeps the 64-read bound, expires at 5s and ignores late replies after reuse', async () => {
  const { children, read } = setup()
  const pending = Array.from({ length: 64 }, read)
  await expect(read()).resolves.toBe('LOCAL_QUERY_QUEUE_FULL')
  expect(children[0]!.requests).toHaveLength(64)
  await vi.advanceTimersByTimeAsync(4999)
  expect(vi.getTimerCount()).toBe(64)
  await vi.advanceTimersByTimeAsync(1)
  await expect(Promise.all(pending)).resolves.toEqual(Array(64).fill('LOCAL_QUERY_TIMEOUT'))
  const next = read()
  await vi.advanceTimersByTimeAsync(0)
  children[0]!.reply(0, 'late')
  children[0]!.reply(64, 'fresh')
  await expect(next).resolves.toBe('fresh')
  expect(vi.getTimerCount()).toBe(0)
})
