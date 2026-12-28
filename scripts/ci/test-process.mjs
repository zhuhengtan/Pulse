import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'

// Keep cancellation responsive while the one test invocation runs. Only its
// owned POSIX process group (or Windows process tree) is eligible for cleanup.
const DEFAULT_GRACE_MS = 3000
const DEFAULT_POLL_MS = 25

// PID/PPID/PGID/state only: `ps -A -o pid=,ppid=,pgid=,stat=` has the same
// meaning on Linux and macOS (unlike `ps -g`), and filtering happens here.
export function inspectProcessGroup(pgid) {
  const result = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat='], { encoding: 'utf8', timeout: 5000 })
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') throw Error('TEST_PROCESS_INSPECTION_UNAVAILABLE')
  return parseProcessTable(result.stdout, pgid)
}

export function parseProcessTable(text, pgid) {
  const members = []
  let rows = 0
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    const fields = line.trim().split(/\s+/)
    if (fields.length !== 4 || !fields.slice(0, 3).every(value => /^\d+$/.test(value))) throw Error('TEST_PROCESS_INSPECTION_MALFORMED')
    rows++
    const [pid, ppid, group] = fields.slice(0, 3).map(Number)
    if (group === pgid) members.push({ pid, ppid, pgid: group, state: fields[3] })
  }
  if (!rows) throw Error('TEST_PROCESS_INSPECTION_MALFORMED')
  return members
}

const isZombie = member => String(member.state).startsWith('Z')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function runTestProcess(command, args, options, internals = {}) {
  const windows = process.platform === 'win32'
  const inspect = internals.inspect ?? inspectProcessGroup
  const graceMs = internals.graceMs ?? DEFAULT_GRACE_MS
  const pollMs = internals.pollMs ?? DEFAULT_POLL_MS
  const probe = internals.probe ?? (pgid => process.kill(-pgid, 0))
  const child = spawn(command, args, { ...options, detached: !windows })
  let interrupted, cleanupError
  const stop = signal => {
    if (!child.pid) return
    try {
      if (windows) {
        const result = spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 })
        if (result.error) throw result.error
        if (result.status !== 0 && child.exitCode === null && child.signalCode === null) throw Error('TEST_PROCESS_TREE_CLEANUP_FAILED')
      } else process.kill(-child.pid, signal)
    } catch (error) { if (error.code !== 'ESRCH') cleanupError = error }
  }
  let cleanup
  const clean = () => {
    if (!cleanup) {
      stop('SIGTERM')
      cleanup = windows ? Promise.resolve() : new Promise(resolve => setTimeout(() => { stop('SIGKILL'); resolve() }, 1000))
    }
    return cleanup
  }
  const onInterrupt = signal => { interrupted ??= signal; void clean() }
  const onTerm = () => onInterrupt('SIGTERM')
  const onInt = () => onInterrupt('SIGINT')
  process.on('SIGTERM', onTerm); process.on('SIGINT', onInt)
  try {
    const result = await new Promise(resolve => {
      let error
      child.once('error', value => { error = value })
      child.once('close', (status, signal) => resolve({ status, signal, error }))
      // A killed test main may leave children holding inherited stdio open.
      child.once('exit', (status, signal) => { if (status !== 0 || signal) void clean() })
    })
    if (interrupted || result.error || result.signal || result.status !== 0) await clean()
    else if (!windows && child.pid) {
      // Natural teardown may lag the main exit: wait a bounded time for live
      // members to go away. Zombies are already dead and ignored.
      const deadline = Date.now() + graceMs
      let live = [], failure
      for (;;) {
        try {
          let present = true
          try { probe(child.pid) } catch (error) { if (error.code === 'ESRCH') present = false; else throw Error('TEST_PROCESS_INSPECTION_UNAVAILABLE') }
          live = present ? inspect(child.pid).filter(member => !isZombie(member)) : []
        } catch (error) { failure = error.message?.startsWith('TEST_PROCESS_INSPECTION_') ? error : Error('TEST_PROCESS_INSPECTION_UNAVAILABLE'); break }
        if (!live.length || interrupted || Date.now() >= deadline) break
        await sleep(pollMs)
      }
      if (failure) { await clean(); throw failure }
      if (interrupted) await clean()
      else if (live.length) {
        // Overdue live descendants fail even though cleanup below succeeds.
        await clean()
        result.error = Error('TEST_PROCESS_DESCENDANTS_REMAINED ' + JSON.stringify(live.map(({ pid, ppid, pgid, state }) => ({ pid, ppid, pgid, state }))))
      }
    }
    if (cleanupError) throw cleanupError
    return interrupted ? { ...result, status: interrupted === 'SIGINT' ? 130 : 143, signal: interrupted } : result
  } finally {
    process.off('SIGTERM', onTerm); process.off('SIGINT', onInt)
  }
}
