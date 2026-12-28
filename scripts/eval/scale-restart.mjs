// From a built Pulse checkout run node scripts/eval/scale-restart.mjs.
// No network provider or repository file access by the simulated tools.
import { strict as assert } from 'node:assert'
import { readdirSync, mkdtempSync, writeFileSync, readFileSync, statSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
const [mode, dir] = process.argv.slice(2)
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
if (!mode) {
  const root = mkdtempSync(join(tmpdir(), 'pulse-cold-'))
  try {
    mkdirSync(join(root, 'home'))
    for (const stage of ['before', 'after']) {
      const proc = spawnSync(process.execPath, [fileURLToPath(import.meta.url), stage, root], {
        env: { HOME: join(root, 'home'), TMPDIR: root, XDG_CONFIG_HOME: join(root, 'home'), PATH: '' },
        timeout: 60000,
        encoding: 'utf8',
        maxBuffer: 16384,
      })
      if (proc.status !== 0 || proc.signal || proc.error)
        throw new Error([stage, proc.error, proc.signal, proc.status, proc.stderr.slice(-1400)].join(' '))
    }
    const before = json(join(root, 'receipt.json')),
      after = json(join(root, 'done.json'))
    assert.notEqual(before.pid, after.pid)
    assert(after.used > before.used && after.used <= 256)
    assert.equal(after.writes, 1)
    assert.equal(after.summaries > 1, true)
    console.log(
      JSON.stringify({
        before: {
          reads: before.reads,
          writes: before.writes,
          summaries: before.summaries,
          used: before.used,
          bytes: before.bytes,
          serializeMs: before.serializeMs,
        },
        after,
      })
    )
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
} else {
  assert(['before', 'after'].includes(mode))
  const fromBuild = async (p) => import(pathToFileURL(resolve('packages', p)))
  const { checkpointLongWait } = await fromBuild('server/dist/run-persistence.js')
  const { PulseRuntime, contentHash, FileRuntimePersistenceBackend } = await fromBuild('runtime/dist/index.js')
  const { buildTaskControllerProgram } = await fromBuild('server/dist/task-controller/program.js')
  const { ModelAttemptBudget } = await fromBuild('server/dist/model-budget.js')
  const target = join(dir, 'one.txt'),
    save = join(dir, 'checkpoint.json'),
    first = join(dir, 'receipt.json')
  const ledger = await ModelAttemptBudget.open(join(dir, 'budget.json'), 256)
  let runtime,
    reads = 0,
    writes = 0,
    summaries = 0
  const stage = {
    id: 'deliver',
    kind: 'edit',
    goal: 'Read fixtures and create one.txt, then wait for confirmation before finishing',
    check: 'one.txt is present once',
    criterionIds: ['check'],
    dependsOn: [],
  }
  const program = buildTaskControllerProgram({
    version: '58',
    contextProtocolVersion: 2,
    system: 'Offline fixture',
    toolNames: ['fs.read', 'fs.write', 'ask.choice'],
    readOnlyToolNames: ['fs.read'],
    approvalMode: 'auto',
    maxTurns: 256,
    modelBudgetView: () => ledger.schedulingView(),
  })
  const call = (name, input) => ({ value: { text: '', finishReason: 'tool_calls', toolCalls: [{ name, input }] } })
  const executor = async (e) => {
    if (e.kind === 'tool') {
      const args = e.input.arguments
      if (e.input.name === 'fs.write') {
        assert.equal(mode, 'before')
        assert.equal(args.path, 'one.txt')
        writeFileSync(target, args.content, { flag: 'wx' })
        writes++
        return { value: { path: 'one.txt', hash: contentHash(args.content), changed: true } }
      }
      assert.equal(e.input.name, 'fs.read')
      reads++
      return {
        value: {
          path: args.path,
          offset: 0,
          nextOffset: null,
          hash: contentHash(args.path),
          content: ('fixture ' + args.path + ' ').repeat(30),
        },
      }
    }
    assert.equal(e.kind, 'llm')
    await ledger.reserve(
      e.key === '$compact-summary' ? 'compaction' : e.key.startsWith('verify') ? 'verification' : 'work'
    )
    if (e.key === '$compact-summary') {
      summaries++
      return {
        value: {
          text: 'Preserve prior receipt IDs. Read next local fixture, keep any settled write and user decision.',
          finishReason: 'stop',
          toolCalls: [],
        },
      }
    }
    if (e.key.startsWith('plan')) return { value: { tasks: [stage] } }
    const a = [...runtime.state.agents.values()][0]
    const s = a.globalVersions.get(a.latestGlobalVersion).taskController
    const refs = s.tasks[0]?.evidenceRefs?.slice(-4) ?? []
    if (e.key.startsWith('progress-review'))
      return { value: { status: 'ready', evidenceRefs: refs, note: 'Local ledger' } }
    if (e.key.startsWith('verify-stage'))
      return { value: { status: 'passed', note: 'Observed local output', evidenceRefs: refs } }
    if (e.key.startsWith('verify-task'))
      return {
        value: {
          criteria: [
            { criterionId: 'check', status: 'passed', rationale: 'Local output verified', evidenceRefs: refs },
          ],
        },
      }
    if (reads < 100) return call('fs.read', { path: 'fixtures/' + reads + '.txt' })
    if (!writes) return call('fs.write', { path: 'one.txt', content: 'once' })
    if (mode === 'before')
      return call('ask.choice', {
        prompt: 'Continue?',
        options: [
          { label: 'Continue', value: 'continue' },
          { label: 'Stop', value: 'stop' },
        ],
      })
    return { value: { text: 'Delivered one.txt', finishReason: 'stop', toolCalls: [] } }
  }
  const config = {
    builtinHumanEffects: true,
    effectExecutor: executor,
    historySoftTokens: 5000,
    historyHardTokens: 200000,
  }
  const signature = () => {
    const st = statSync(target, { bigint: true })
    return [st.ino.toString(), st.mtimeNs.toString(), readFileSync(target, 'utf8')]
  }
  if (mode === 'before') {
    runtime = new PulseRuntime(config)
    const objective = stage.goal
    const { agentId } = runtime.createAgent({
      goal: objective,
      program,
      initialGlobal: {
        taskRecord: {
          schemaVersion: 1,
          runId: 'offline',
          objective,
          acceptanceCriteria: [{ id: 'check', description: stage.check }],
          status: 'in_progress',
          replanCount: 0,
          attempts: [],
          evidenceRefs: [],
          excludedRefs: [],
        },
      },
    })
    const session = runtime.start(agentId)
    let ended = false
    const done = session.outcome().then(() => {
      ended = true
    })
    while (!ended) {
      await Promise.race([new Promise((r) => setTimeout(r, 30)), done])
      const pending = [...runtime.state.effects.values()].find((e) => e.kind === 'human' && !e.outcome)
      if (!pending) continue
      assert.equal(writes, 1)
      const start = performance.now()
      const eventCount = runtime.state.events.length
      await runtime.checkpointForRestart()
      assert(await checkpointLongWait(runtime, new FileRuntimePersistenceBackend(save)))
      assert.equal(runtime.state.events.length, eventCount)
      const elapsed = performance.now() - start
      const bytes = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((item) => item.isFile() && item.name !== 'budget.json' && item.name !== 'one.txt')
        .reduce((sum, item) => sum + statSync(join(item.parentPath, item.name)).size, 0)
      writeFileSync(
        first,
        JSON.stringify({
          eventCount,
          eventDigest: contentHash(runtime.state.events),
          pid: process.pid,
          agentId,
          id: pending.id,
          used: ledger.used,
          sig: signature(),
          reads,
          writes,
          summaries,
          bytes,
          serializeMs: elapsed,
        }),
        { flag: 'wx' }
      )
      process.exit(0)
    }
    throw Error('MISSING_HANDOFF')
  } else {
    const checkpoint = json(first)
    assert.deepEqual(signature(), checkpoint.sig)
    assert.equal(ledger.used, checkpoint.used)
    reads = checkpoint.reads
    writes = checkpoint.writes
    summaries = checkpoint.summaries
    const start = performance.now()
    runtime = new PulseRuntime({
      ...config,
      persistence: json(save),
      factInboxDedupeArchive: new FileRuntimePersistenceBackend(save).factInboxDedupeArchive,
      programs: [program],
    })
    assert.equal(contentHash(runtime.state.events.slice(0, checkpoint.eventCount)), checkpoint.eventDigest)
    const session = runtime.start(checkpoint.agentId)
    assert(runtime.state.effects.get(checkpoint.id)?.kind === 'human')
    const restoreMs = performance.now() - start
    await session.reply(checkpoint.id, { value: 'continue' })
    const out = await session.outcome()
    assert.equal(out.status, 'succeeded')
    assert.equal(reads, 100)
    assert.deepEqual(signature(), checkpoint.sig)
    assert.equal([...runtime.state.effects.values()].filter((e) => e.input?.name === 'fs.write').length, 1)
    assert.equal([...runtime.state.effects.values()].filter((e) => e.kind === 'llm').length, ledger.used)
    const a = [...runtime.state.agents.values()][0]
    assert.equal(a.globalVersions.get(a.latestGlobalVersion).taskOutcome.status, 'accepted')
    writeFileSync(
      join(dir, 'done.json'),
      JSON.stringify({ pid: process.pid, reads, writes, summaries, used: ledger.used, restoreMs }),
      { flag: 'wx' }
    )
    await runtime.shutdown()
  }
}
