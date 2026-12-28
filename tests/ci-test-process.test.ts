import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain ESM helper without declarations
import { inspectProcessGroup, parseProcessTable, runTestProcess } from '../scripts/ci/test-process.mjs'

type Member = { pid: number, ppid: number, pgid: number, state: string }
type Result = { status: number | null, signal: string | null, error?: Error }
const run = runTestProcess as (c: string, a: string[], o: object, i?: object) => Promise<Result>
const inspectGroup = inspectProcessGroup as (pgid: number) => Member[]
const parse = parseProcessTable as (text: string, pgid: number) => Member[]
const node = process.execPath
const opts = { stdio: 'ignore' }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const sleeper = 'setTimeout(()=>{},20000)'
// Main spawns a same-group grandchild and may run extra main code.
const withChild = (grandchild: string, main = '') => `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'ignore'}).unref();${main}`
const live = (state = 'S'): Member[] => [{ pid: 999999, ppid: 1, pgid: 999999, state }]

async function until(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (!await condition()) {
    if (Date.now() > deadline) throw Error('timed out waiting for ' + what)
    await sleep(10)
  }
}

async function liveMembers(pgid: number) {
  return inspectGroup(pgid).filter(member => !member.state.startsWith('Z'))
}

async function expectGroupGone(pgid: number) {
  await until(async () => (await liveMembers(pgid)).length === 0, 'owned group ' + pgid + ' to disappear', 5000)
  expect(await liveMembers(pgid)).toEqual([])
}

// Run while recording the owned group (the first negative pid the helper signals or probes).
async function runOwned(args: string[], internals?: object) {
  const original = process.kill
  const groups: number[] = []
  process.kill = ((pid: number, signal?: string | number) => { if (pid < 0) groups.push(-pid); return original(pid, signal as never) }) as typeof process.kill
  let result: Result | undefined, error: unknown
  try { result = await run(node, args, opts, internals) } catch (caught) { error = caught } finally { process.kill = original }
  if (groups[0] !== undefined) ownedGroups.add(groups[0])
  return { result, error, pgid: groups[0] }
}

// Exact owned groups observed by tests; killed in afterEach as a fail-safe.
const ownedGroups = new Set<number>()

const unrelated: { child: ChildProcess, exited: Promise<void> }[] = []
function spawnUnrelated() {
  const child = spawn(node, ['-e', sleeper], { detached: true, stdio: 'ignore' })
  const exited = new Promise<void>(resolve => { child.once('exit', () => resolve()); child.once('error', () => resolve()) })
  unrelated.push({ child, exited })
  return child
}
afterEach(async () => {
  const pending = unrelated.splice(0)
  for (const { child } of pending) try { child.kill('SIGKILL') } catch { /* gone */ }
  await Promise.all(pending.map(({ exited }) => exited))
  const groups = [...ownedGroups]
  ownedGroups.clear()
  for (const group of groups) try { process.kill(-group, 'SIGKILL') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  for (const group of groups) await until(async () => (await liveMembers(group)).length === 0, 'owned group ' + group + ' fail-safe cleanup', 5000)
})

// Interruptible run: always delivers the signal and awaits the pending run, even if the body throws.
async function withInterrupt(signal: 'SIGINT' | 'SIGTERM', start: () => Promise<Result>, ready: () => Promise<void>) {
  const saved = process.listeners(signal)
  process.removeAllListeners(signal)
  const pending = start()
  const settled = pending.then(() => undefined, () => undefined)
  try {
    await ready()
    process.emit(signal, signal)
    return await pending
  } finally {
    process.emit(signal, signal)
    await settled
    process.removeAllListeners(signal)
    for (const listener of saved) process.on(signal, listener as never)
  }
}

describe.skipIf(process.platform === 'win32')('runTestProcess', () => {
  it('passes a main with no descendants', async () => {
    const result = await run(node, ['-e', '0'], opts)
    expect(result.status).toBe(0)
    expect(result.error).toBeUndefined()
  })

  it('ignores zombie-only groups', async () => {
    const result = await run(node, ['-e', '0'], opts, { probe: () => {}, inspect: () => live('Z+'), graceMs: 200, pollMs: 5 })
    expect(result.error).toBeUndefined()
  })

  it('tolerates transient natural shutdown within grace', async () => {
    const started = Date.now()
    const result = await run(node, ['-e', withChild('setTimeout(()=>{},400)')], opts, { graceMs: 5000, pollMs: 20 })
    expect(result.status).toBe(0)
    expect(result.error).toBeUndefined()
    expect(Date.now() - started).toBeGreaterThanOrEqual(300)
  })

  it('tolerates a fixture that turns from live to gone', async () => {
    let calls = 0
    const result = await run(node, ['-e', '0'], opts, { probe: () => { if (calls > 3) throw Object.assign(Error('gone'), { code: 'ESRCH' }) }, inspect: () => (++calls, live()), graceMs: 5000, pollMs: 5 })
    expect(result.error).toBeUndefined()
    expect(calls).toBeGreaterThan(2)
  })

  it('fails on an overdue live leak with owned-only diagnostics, then cleans up', async () => {
    const { result, error, pgid } = await runOwned(['-e', withChild(sleeper)], { graceMs: 300, pollMs: 20 })
    expect(error).toBeUndefined()
    expect(result!.status).toBe(0)
    expect(result!.error?.message).toMatch(/^TEST_PROCESS_DESCENDANTS_REMAINED /)
    const details = JSON.parse(result!.error!.message.split(' ')[1]) as Member[]
    expect(details.length).toBeGreaterThan(0)
    for (const member of details) {
      expect(Object.keys(member).sort()).toEqual(['pgid', 'pid', 'ppid', 'state'])
      expect(member.pgid).toBe(pgid)
    }
    await expectGroupGone(pgid)
  })

  it('does not signal unrelated processes', async () => {
    const other = spawnUnrelated()
    const killed: number[] = []
    const original = process.kill
    process.kill = ((pid: number, signal?: string | number) => { killed.push(pid); return original(pid, signal as never) }) as typeof process.kill
    let pgid: number
    try { ({ pgid } = await runOwned(['-e', withChild(sleeper)], { graceMs: 100, pollMs: 20 })) } finally { process.kill = original }
    expect(killed.length).toBeGreaterThan(0)
    expect(killed.every(pid => pid < 0 && pid !== -other.pid! && pid !== -process.pid)).toBe(true)
    expect(alive(other.pid!)).toBe(true)
    await expectGroupGone(pgid)
  })

  it('preserves failing exit status and cleans leftovers', async () => {
    const { result, error, pgid } = await runOwned(['-e', withChild(sleeper, 'process.exit(3)')], { graceMs: 200, pollMs: 20 })
    expect(error).toBeUndefined()
    expect(result!.status).toBe(3)
    expect(result!.error).toBeUndefined()
    await expectGroupGone(pgid)
  })

  it('reports spawn errors', async () => {
    const result = await run('/nonexistent/pulse-command', [], opts)
    expect(result.error).toBeDefined()
  })

  for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    it(`maps ${signal} to ${status} and awaits cleanup`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'pulse-test-process-'))
      const ready = join(directory, 'ready')
      try {
        const original = process.kill
        const groups: number[] = []
        process.kill = ((pid: number, sig?: string | number) => { if (pid < 0) groups.push(-pid); return original(pid, sig as never) }) as typeof process.kill
        try {
          const result = await withInterrupt(signal, () => run(node, ['-e', withChild(sleeper, `require('fs').writeFileSync(${JSON.stringify(ready)},'1');setTimeout(()=>{},20000)`)], opts),
            () => until(async () => (await readFile(ready, 'utf8').catch(() => '')) === '1', 'main readiness'))
          expect(result).toMatchObject({ status, signal })
        } finally { process.kill = original }
        if (groups[0] !== undefined) ownedGroups.add(groups[0])
        expect(groups.length).toBeGreaterThan(0)
        await expectGroupGone(groups[0])
      } finally { await rm(directory, { recursive: true, force: true }) }
    })
  }

  it('awaits cleanup when interrupted while settling', async () => {
    let pgid = 0
    const result = await withInterrupt('SIGTERM', () => run(node, ['-e', withChild(sleeper)], opts, {
      graceMs: 60000, pollMs: 10,
      inspect: (group: number) => { pgid = group; ownedGroups.add(group); return inspectGroup(group) },
    }), () => until(() => pgid > 0, 'settle phase to start'))
    expect(result).toMatchObject({ status: 143, signal: 'SIGTERM' })
    await expectGroupGone(pgid)
  })

  for (const [name, internals, message] of [
    ['inspection fails', { inspect: () => { throw Error('boom') } }, 'TEST_PROCESS_INSPECTION_UNAVAILABLE'],
    ['probe fails with EPERM', { probe: () => { throw Object.assign(Error('denied'), { code: 'EPERM' }) } }, 'TEST_PROCESS_INSPECTION_UNAVAILABLE'],
    ['inspection output is malformed', { inspect: () => parse('garbage here', 1) }, 'TEST_PROCESS_INSPECTION_MALFORMED'],
  ] as const) {
    it(`fails closed and cleans the owned group when ${name}`, async () => {
      const { result, error, pgid } = await runOwned(['-e', withChild(sleeper)], { ...internals, graceMs: 200 })
      expect(result).toBeUndefined()
      expect((error as Error).message).toBe(message)
      await expectGroupGone(pgid)
    })
  }

  it('parses process tables portably and filters by group', () => {
    const table = '  10   1  10 Ss\n  11  10  10 Z+\n  12  10  10 S<l\n  20   1  20 S\n'
    expect(parse(table, 10)).toEqual([
      { pid: 10, ppid: 1, pgid: 10, state: 'Ss' },
      { pid: 11, ppid: 10, pgid: 10, state: 'Z+' },
      { pid: 12, ppid: 10, pgid: 10, state: 'S<l' },
    ])
    expect(parse(table, 99)).toEqual([])
    expect(() => parse('', 1)).toThrow('TEST_PROCESS_INSPECTION_MALFORMED')
    expect(() => parse('1 2 x S', 1)).toThrow('TEST_PROCESS_INSPECTION_MALFORMED')
    expect(() => parse('1 2 3', 1)).toThrow('TEST_PROCESS_INSPECTION_MALFORMED')
  })
})
