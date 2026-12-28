// Opt-in one-shot runner. Supply an absolute, frozen fixture directory and a
// read-only config path. No CLI account, chat history or plugins are inherited.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { join, dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { sha, suite, inventory } from './scale-suite.mjs'
import { verifyFrozen } from './scale-audit.mjs'
import { isDeepStrictEqual } from 'node:util'
import {
  normalizeModelConfig,
  resolveModelReference,
  resolveModelSelection,
} from '../../packages/server/dist/model-config.js'
import { resolveProviderApiKey } from '../../packages/server/dist/providers/credentials.js'
import { permanentProviderFailure } from '../../packages/adapters/dist/providers/normalize.js'
import { resolveContextTokens } from '../../packages/server/dist/model-settings.js'

const [folder, mode = 'preflight', id] = process.argv.slice(2)
const root = realpathSync(folder)
const frozen = verifyFrozen(root)
const configFile = process.env.PULSE_WORK_CONFIG
if (!configFile || !isAbsolute(configFile)) throw Error('PULSE_WORK_CONFIG_REQUIRED')
const config = normalizeModelConfig(JSON.parse(readFileSync(configFile, 'utf8')))
const selected = resolveModelSelection(config, resolveModelReference(config, config.activeModel))
const { provider: p, model: m, providerId } = selected
const model = 'gpt-6.2-sol',
  baseURL = 'https://api.openai.com/v1'
if (
  !['openai', 'openai-compatible'].includes(p.provider) ||
  p.apiMode !== 'responses' ||
  p.responsesTransport === 'websocket' ||
  (p.baseURL ?? (p.provider === 'openai' ? baseURL : '')).replace(/\/$/, '') !== baseURL ||
  m.modelCode !== model ||
  m.tools === 'unsupported'
)
  throw Error('MODEL_MISMATCH')
const effort = m.reasoningEffort ?? p.reasoningEffort ?? 'low'
if (!/^(low|medium|high|xhigh)$/.test(effort)) throw Error('EFFORT_MISMATCH')
const key = await resolveProviderApiKey(p, configFile)
if (!key?.trim()) throw Error('NO_CREDENTIAL')
const limits = {
  maxContextTokens: resolveContextTokens(m, p),
  maxOutputTokens: m.maxOutputTokens ?? p.maxOutputTokens ?? 4096,
  reasoningEffort: effort,
}
const cli = process.env.PULSE_COMPARE_CLI
if (!cli || !isAbsolute(cli)) throw Error('EXPLICIT_CLI_PATH_REQUIRED')
const version = spawnSync(cli, ['--version'], { encoding: 'utf8' }).stdout?.trim()
if (version !== 'codex-cli 0.178.0-alpha.5') throw Error('CLI_VERSION_CHANGED')
const info = { version, model, effort, limits, grader: frozen.grader }
const script = fileURLToPath(import.meta.url)
const read = (f) => JSON.parse(readFileSync(f, 'utf8'))
const save = (f, v) => writeFileSync(f, JSON.stringify(v, null, 2), { flag: 'wx', mode: 0o600 })
const failure = (t) =>
  /insufficient_quota|unauthorized|invalid_api_key|api key|protocol error|invalid_request_error|unknown parameter|unsupported parameter|model_not_found|authentication|permission_denied|401 Unauthorized|403 Forbidden|invalid model|provider_(?:auth|invalid_request|quota)|model_access|could not connect|network unreachable|unexpected status 400/i.test(
    t,
  )
const marker = (dir, s) => join(dir, s + '.json')
const entry = (s) => (suite.indexOf(s) % 2 === 0 ? ['pulse', 'codex'] : ['codex', 'pulse'])
const temporary = new Map()
function environment(dir) {
  // macOS sandbox IPC uses Unix-domain sockets. Keep the socket prefix
  // short even when the frozen working copy lives under a long temp root.
  if (!temporary.has(dir) && process.platform === 'darwin') {
    const native = spawnSync(process.execPath, ['-p', 'require("node:os").tmpdir()'], {
      env: {},
      encoding: 'utf8',
    })
    if (native.status !== 0 || !isAbsolute(native.stdout.trim())) throw Error('TEMP_ROOT_UNAVAILABLE')
    temporary.set(dir, mkdtempSync(join(native.stdout.trim(), 'pulse-eval-')))
  }
  for (const name of ['home', 'tmp', 'cli']) mkdirSync(join(dir, name), { recursive: true, mode: 0o700 })
  return {
    HOME: join(dir, 'home'),
    CODEX_HOME: join(dir, 'cli'),
    TMPDIR: temporary.get(dir) ?? join(dir, 'tmp'),
    XDG_CONFIG_HOME: join(dir, 'home', '.config'),
    PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
}
const work = (d) => join(d, 'work')
function handoff(d, s) {
  const f = join(work(d), s.paths[0])
  if (!existsSync(f) || existsSync(join(work(d), s.paths[1]))) return false
  const data = readFileSync(f)
  return { path: s.paths[0], digest: sha(data) }
}
async function runPulse(dir, s, resume) {
  const { createLocalHost } = await import('../../packages/server/dist/index.js')
  const provider = {
    provider: p.provider,
    baseURL,
    defaultModel: model,
    apiKey: key,
    ...limits,
    apiMode: 'responses',
    responsesTransport: 'http',
  }
  const host = createLocalHost({
    provider,
    activeModel: selected.id,
    activeProviderCode: providerId,
    providerProfiles: { [providerId]: provider },
    providerModels: {
      [selected.id]: {
        provider: providerId,
        model,
        ...limits,
        ...(m.tools && { tools: m.tools }),
        ...(m.structuredOutput && { structuredOutput: m.structuredOutput }),
      },
    },
    cwd: work(dir),
    dataDir: join(dir, 'data'),
    logDir: join(dir, 'logs'),
    taskAdmissionDirectory: join(dir, 'admission'),
    taskController: true,
    approvalMode: 'auto',
    allowNetwork: false,
    jarvis: { enabled: false },
    persistenceBackend: 'json',
  })
  let preserve = false
  try {
    await host.init()
    const c = resume ? read(marker(dir, 'paused')) : await host.createConversation()
    const run = resume
      ? await host.resumeRun(c.id)
      : await host.sendMessage(c.id, { text: s.prompt, qualityReviewEnabled: true })
    if (resume && run.id !== c.runId) throw Error('RUN_CHANGED')
    let followed = false,
      blocked = false
    const responded = new Set()
    const interact = async () => {
      const groups = (await run.pendingInteractions()).map(g=>({...g,items:g.items.filter(item=>!responded.has(item.effectId))})).filter(g=>g.items.length)
      if (!groups.length) return
      for (const group of groups) {
        if (group.kind !== 'approval') continue
        // Approval groups can merge between waiting events. Settle each
        // observed effect once using its own stable identity.
        for (const { effectId } of group.items) {
          if (responded.has(effectId)) continue
          await run.reply(effectId,{approved:false, reason:'No additional approval in this isolated evaluation.'})
          responded.add(effectId)
        }
      }
      if (groups.some((g) => g.kind === 'approval')) {
        if (groups.some((g) => g.kind === 'ask')) await interact()
        return
      }
      if (groups.length === 1 && groups[0].items.length === 1 && groups[0].kind === 'ask') {
        const item = groups[0].items[0]
        const saved = join(dir, 'data', 'conversations', c.id, 'runs', run.id, 'runtime.json')
        if (item.input.type === 'choice' && existsSync(saved)) {
          const effect = new Map(read(saved).state.state.effects).get(item.effectId)
          if (
            effect?.kind === 'human' &&
            effect.key === '$compact-confirm' &&
            !effect.outcome &&
            effect.input?.options?.[0]?.value === 'continue' &&
            effect.input?.options?.[1]?.value === 'stop'
          ) {
            await run.reply(item.effectId, { value: 'continue' })
            return
          }
        }
      }
      if (
        !followed &&
        s.follow &&
        groups.length === 1 &&
        groups[0].kind === 'ask' &&
        groups[0].items.length === 1 &&
        handoff(dir, s)
      ) {
        if (!resume && s.id === 'L09') {
          save(marker(dir, 'paused'), { id: c.id, runId: run.id, artifact: handoff(dir, s) })
          preserve = true
          return
        }
        if (resume && c.artifact.digest !== handoff(dir, s).digest) throw Error('HANDOFF_DRIFT')
        followed = true
        await run.submitHumanInput(s.follow, groups[0].items[0].effectId)
      } else {
        blocked = true
        await run.cancel('BENCH_REQUIRES_UNSCRIPTED_INTERACTION')
      }
    }
    if (resume) await interact()
    for await (const event of run.events) {
      if (event.type === 'waiting' && !blocked) await interact()
      if (preserve) return
    }
    const outcome = await run.outcome(),
      task = await run.taskOutcome(),
      usage = await run.usage()
    const storage = join(dir, 'data', 'conversations', c.id, 'runs', run.id)
    const snapshot = read(join(storage, 'runtime.json')).state.state
    const actions = snapshot.effects.map(([, e]) => ({
      kind: e.kind,
      tool: e.input?.name,
      phase: e.key,
      status: e.outcome?.status,
      code: /^[A-Z][A-Z_0-9]{1,64}$/.test(e.outcome?.error?.code ?? '') ? e.outcome.error.code : undefined,
      lane: e.ownerLaneId,
    }))
    const status = outcome.status,
      review = task?.reviewStatus
    // Provider error codes come from actual failed model effects. A quoted
    // credential error in a task, file or final answer must not end the suite.
    const fatal = actions.find(
      (a) =>
        a.status === 'failed' &&
        ((a.kind === 'llm' && permanentProviderFailure(a.code)) ||
          (a.kind === 'tool' && a.code === 'SANDBOX_SETUP_FAILED')),
    )
    save(marker(dir, 'response'), {
      conversationId: c.id,
      runId: run.id,
      review,
      status,
      acceptance: task?.status,
      completed: !blocked && status === 'succeeded' && review === 'passed' && task?.status === 'accepted',
      usage: usage.details,
      followed,
      actions,
      answer: outcome.text,
      replans: task?.replanCount,
      systemFailure: !!fatal,
      blocker: fatal?.code,
    })
  } finally {
    await host.close({ preserveHumanWaits: preserve, preserveRuns: preserve })
  }
}
async function codexTurn(dir, s, prompt, session, ms) {
  const args = [
    'exec',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '-s',
    'workspace-write',
    '-m',
    model,
    '--json',
    '-c',
    'model_reasoning_effort="' + effort + '"',
    '-c',
    'shell_environment_policy.inherit="none"',
    '-c',
    'sandbox_workspace_write.network_access=false',
    '-c',
    'web_search="disabled"',
    '-c',
    'model_provider="openai"',
    '-c',
    'openai_base_url="' + baseURL + '"',
  ]
  if (session) args.push('resume', session)
  args.push('-')
  const child = spawn(cli, args, {
    cwd: work(dir),
    env: { ...environment(dir), CODEX_API_KEY: key },
    timeout: Math.max(1, ms),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const done = new Promise((resolve, reject) =>
    child.once('error', reject).once('exit', (status, signal) => resolve({ status, signal })),
  )
  const turn = { actions: [], usage: [], answer: '', thread: session, systemFailure: false }
  let errors = ''
  child.stderr.on('data', (buf) => {
    errors = (errors + buf.toString()).slice(-8192)
  })
  child.stdin.on('error', (e) => {
    if (e.code !== 'EPIPE') errors += e.code
  })
  child.stdin.end(prompt)
  for await (const line of createInterface({ input: child.stdout })) {
    let e
    try {
      e = JSON.parse(line)
    } catch {
      turn.invalidStream = true
      continue
    }
    if (e.type === 'thread.started') turn.thread = e.thread_id
    if (e.type === 'turn.completed' && e.usage) turn.usage.push(e.usage)
    if (e.type === 'turn.failed' || e.type === 'error') {
      if (line.includes('codex_byok_restricted_by_api_credit_promo')) turn.blocker = 'CREDIT_PROMO_RESTRICTED'
      turn.systemFailure ||= !!turn.blocker || failure(line)
    }
    if (e.type !== 'item.completed' || !e.item) continue
    const a = e.item
    if (a.type === 'agent_message') turn.answer = a.text
    if (a.type === 'file_change')
      turn.actions.push({ tool: a.type, status: a.status, files: a.changes?.map((c) => c.path) })
    if (a.type === 'command_execution')
      turn.actions.push({ tool: a.type, status: a.status, exit: a.exit_code, command: a.command?.slice(0, 1000) })
  }
  const { status, signal } = await done
  if (errors.includes('codex_byok_restricted_by_api_credit_promo')) turn.blocker = 'CREDIT_PROMO_RESTRICTED'
  turn.systemFailure ||=
    !!turn.blocker || failure(errors) || !!turn.invalidStream || (!signal && status !== 0 && !turn.usage.length)
  return { ...turn, status, signal, completed: status === 0 && !signal && turn.usage.length > 0 && !!turn.answer }
}
async function single(s, product) {
  const dir = join(root, 'runs', s.id, product)
  try {
    await attempt(s, product)
  } finally {
    const owned = temporary.get(dir)
    if (owned) {
      temporary.delete(dir)
      try {
        rmdirSync(owned)
      } catch (error) {
        console.warn('Retained evaluation temp root', owned, error.code)
      }
    }
  }
}
async function attempt(s, product) {
  const parent = join(root, 'runs', s.id)
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const dir = join(parent, product)
  if (existsSync(marker(dir, 'events'))) {
    if (read(marker(dir, 'events')).systemFailure) throw Error('PREVIOUS_SYSTEM_FAILURE')
    return
  }
  mkdirSync(dir, { mode: 0o700 }) // A partial attempt requires reconciliation, never replay it.
  cpSync(join(root, s.id), work(dir), { recursive: true, errorOnExist: true })
  if (!isDeepStrictEqual(frozen.result[s.id], inventory(work(dir)))) throw Error('COPY_CHANGED')
  const start = Date.now(),
    left = () => Math.max(1, s.minutes * 60000 - Date.now() + start)
  save(marker(dir, 'start'), { ...info, start, product, id: s.id })
  let event
  if (product === 'codex') {
    const turns = [await codexTurn(dir, s, s.prompt, null, left())]
    const first = turns[0]
    if (s.follow && first.completed && !first.systemFailure && first.thread && handoff(dir, s) && left() > 1) {
      save(marker(dir, 'paused'), { thread: first.thread, artifact: handoff(dir, s) })
      turns.push(await codexTurn(dir, s, s.follow, first.thread, left()))
    }
    event = {
      turns,
      completed: turns.at(-1).completed,
      systemFailure: turns.some((t) => t.systemFailure),
      followed: turns.length === 2,
      // This pinned CLI reports thread totals again after resume.
      usage: turns.at(-1).usage.length ? turns.at(-1).usage : turns[0].usage,
      usageIncomplete: turns.some((t) => !t.usage.length),
    }
  } else {
    const run = (kind) =>
      spawnSync(process.execPath, [script, root, kind, s.id], {
        cwd: work(dir),
        env: { ...environment(dir), PULSE_WORK_CONFIG: configFile, PULSE_COMPARE_CLI: cli, PULSE_SCALE_LIVE: '1' },
        timeout: left(),
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      })
    let proc = run('worker')
    if (proc.status === 0 && existsSync(marker(dir, 'paused')) && left() > 1) proc = run('resume')
    if (proc.status !== 0 || !existsSync(marker(dir, 'response'))) {
      event = {
        systemFailure: proc.error?.code !== 'ETIMEDOUT',
        completed: false,
        workerCause: proc.stderr?.match(/code: '([A-Z][A-Z0-9_]{1,64})'/)?.[1],
        status: proc.status,
        signal: proc.signal,
        code: proc.error?.code,
      }
    } else event = read(marker(dir, 'response'))
  }
  event.elapsedMs = Date.now() - start
  save(marker(dir, 'events'), event)
  console.log(s.id, product, event.completed, event.elapsedMs)
  if (event.systemFailure) throw Error('SYSTEM_FAILURE')
}

if (mode === 'preflight') console.log({ ...info, count: suite.length })
else if (process.env.PULSE_SCALE_LIVE !== '1') throw Error('LIVE_DISABLED')
else if (mode === 'run') {
  for (const s of suite) for (const product of entry(s)) await single(s, product)
} else if (mode === 'worker' || mode === 'resume') {
  const dir = join(root, 'runs', id, 'pulse')
  if (realpathSync(work(dir)) !== realpathSync(process.cwd())) throw Error('WRONG_WORKSPACE')
  await runPulse(
    dir,
    suite.find((s) => s.id === id),
    mode === 'resume',
  )
} else throw Error('BAD_MODE')
