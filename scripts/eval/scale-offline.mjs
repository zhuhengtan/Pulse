// Node 24, built workspace. Usage: node scripts/eval/scale-offline.mjs <frozen> <new-directory> [id ...]
import { globSync, mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { scenarios, seed, gradeFiles, promptFor } from './work-scenarios.ts'
import { currentRequestText, suppliedRequestResults } from '../../tests/helpers/provider-request.ts'
import { inventory, sha, suite } from './scale-suite.mjs'
import { verifyRun } from './scale-checks.mjs'
import { batchDelivery, observeBatches } from './scale-batch.mjs'
import { verifyBuild } from '../build/ensure.mjs'
import { decisions } from './scale-fixtures.mjs'

const json = (p) => JSON.parse(readFileSync(p, 'utf8'))
const save = (p, value) => writeFileSync(p, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
const [base, out, ...ids] = process.argv.slice(2)
const script = fileURLToPath(import.meta.url)
const denial = process.env.PULSE_FIXTURE_DENIAL === '1'
if (denial) assert.deepEqual(ids, ['L12'])
const refuseAggregate = process.env.PULSE_FIXTURE_AGGREGATE === 'deny'
const aggregateFault = ['empty-groups','disconnect'].includes(process.env.PULSE_FIXTURE_AGGREGATE)
  ? process.env.PULSE_FIXTURE_AGGREGATE : undefined
const aggregate = !!aggregateFault || refuseAggregate || process.env.PULSE_FIXTURE_AGGREGATE === '1'
if (aggregate) assert.deepEqual(ids,['L08'])
const pressure = process.env.PULSE_FIXTURE_PRESSURE === '1'
const fault = process.env.PULSE_FIXTURE_FAILURE === '401'
assert([aggregate,pressure,fault,denial].filter(Boolean).length<=1)
if (pressure) assert.deepEqual(ids, ['L08'])
const simple = scenarios.map((s) => ({
  ...s,
  prompt: promptFor(s),
  paths: s.editable ? [s.editable] : Object.keys(s.expected),
}))
const cases = [...simple, ...suite]
if (!base || !out) throw Error('Provide frozen inputs and a new isolated output directory')
if (!process.env.PULSE_FIXTURE_CHILD) {
  const build = await verifyBuild()
  const frozen = json(join(base, 'frozen.json'))
  assert.deepEqual(JSON.parse(JSON.stringify(suite)), frozen.suite)
  assert.equal(sha(readFileSync(new URL('./scale-suite.mjs', import.meta.url))), frozen.grader)
  mkdirSync(out, { mode: 0o700 })
  const all = []
  for (const id of ids.length ? ids : cases.map((x) => x.id)) {
    const s = cases.find((x) => x.id === id)
    assert(s)
    for (const track of fault ? ['failure'] : denial || refuseAggregate ? ['exact'] : ['default', 'exact']) {
      const dir = resolve(out, id + '-' + track)
      mkdirSync(dir)
      const cwd = join(dir, 'workspace')
      if (s.files) await seed(dir, s)
      else {
        const src = join(base, id)
        assert.deepEqual(inventory(src), frozen.result[id])
        mkdirSync(cwd)
        for (const path of Object.keys(frozen.result[id])) cpSync(join(src, path), join(cwd, path))
      }
      if (pressure) {
        // Variant is isolated from the historical seed. Alter corrections on
        // both an approved and an excluded batch, leaving their headers intact.
        for (const n of [25, 42, 79]) {
          const path = join(cwd, 'batches', n + '.json')
          const batch = json(path)
          batch.correction -= 17 * n
          writeFileSync(path, JSON.stringify(batch))
        }
      }
      const initial = inventory(cwd)
      const started = performance.now()
      const tmp = mkdtempSync(join(tmpdir(), 'po-'))
      mkdirSync(join(dir, 'home'))
      let exited = false
      try {
        for (const mode of ['start', 'resume']) {
          const p = spawnSync(process.execPath, [script, dir, track, id], {
            encoding: 'utf8',
            timeout: 1800000,
            maxBuffer: 16000,
            env: {
              PULSE_FIXTURE_CHILD: mode,
              PULSE_FIXTURE_AGGREGATE: aggregateFault ?? (refuseAggregate ? 'deny' : aggregate ? '1' : ''),
              PULSE_FIXTURE_DENIAL: denial ? '1' : '',
              PULSE_FIXTURE_FAILURE: fault ? '401' : '',
              PULSE_FIXTURE_PRESSURE: pressure ? '1' : '0',
              HOME: join(dir, 'home'),
              TMPDIR: tmp,
              XDG_CONFIG_HOME: join(dir, 'home'),
              LANG: 'en_US.UTF-8',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_CONFIG_GLOBAL: '/dev/null',
              PATH: [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(
                process.platform === 'win32' ? ';' : ':'
              ),
            },
          })
          if (p.error || p.signal || p.status !== 0) {
            console.error(id, track, p.error?.code, p.signal, p.status, p.stderr?.slice(-900))
            break
          }
          if (mode === 'resume' || !existsSync(join(dir, 'pause.json'))) {
            exited = true
            break
          }
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
      const r =
        exited && existsSync(join(dir, 'result.json')) ? json(join(dir, 'result.json')) : { status: 'driver-failed' }
      if (aggregateFault) {
        const failed = []
        const trace = readFileSync(join(dir,'trace.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
        const disconnect = aggregateFault === 'disconnect'
        const expected = disconnect ? 3 : 1
        const records = globSync('data/conversations/*/runs/*/task-controller.json',{cwd:dir})
        const state = records.length===1 && json(join(dir,records[0]))
        const reason = state?.tasks?.find(t=>t.status==='blocked')?.failure
        if(reason?.code !== (disconnect ? 'PROVIDER_NETWORK_ERROR' : 'REVIEW_BLOCKED') ||
           (!disconnect && !reason.reason.includes('[environment_unavailable]'))) failed.push('wrong-blocker')
        if (r.status !== 'incomplete' || r.replans !== 0 || r.networkAttempts !== 0 ||
            trace.filter(e=>e.kind==='plan').length !== 1 ||
            trace.filter(e=>e.fault===aggregateFault).length !== expected ||
            r.calls !== (disconnect ? 5 : 4) ||
            !isDeepStrictEqual(r.log,[{name:'data.aggregate',status:'succeeded'}]) ||
            !isDeepStrictEqual(initial,inventory(cwd))) failed.push(aggregateFault)
        all.push({id,track,...r,audit:{failed}})
        console.log(JSON.stringify({id,track,status:r.status,calls:r.calls,tools:r.tools,replans:r.replans,failed}))
        continue
      }
      if (refuseAggregate) {
        const failed = []
        const trace = readFileSync(join(dir,'trace.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
        const approvals = trace.filter(e=>e.approval!==undefined)
        if (!r.runtimeStatus || r.status==='accepted' || r.tools!==0 || r.networkAttempts!==0 ||
          approvals.length!==1 || approvals[0].approval!==false || approvals[0].keys[0][0]!=='data.aggregate' ||
          r.replans!==0 || !isDeepStrictEqual(initial,inventory(cwd))) failed.push('aggregate-denial')
        all.push({id,track,...r,audit:{failed}})
        console.log(JSON.stringify({id,track,status:r.status,calls:r.calls,tools:r.tools,failed}))
        continue
      }
      if (fault) {
        const failed = []
        if (
          !r.runtimeStatus ||
          r.status === 'accepted' ||
          r.calls !== 1 ||
          r.tools !== 0 ||
          r.networkAttempts !== 0 ||
          !isDeepStrictEqual(initial, inventory(cwd))
        )
          failed.push('permanent-error')
        all.push({ id, track, ...r, audit: { failed } })
        console.log(JSON.stringify({ id, track, status: r.status, calls: r.calls, tools: r.tools, failed }))
        continue
      }
      if (s.files) r.issues = await gradeFiles(cwd, s)
      r.elapsedMs = performance.now() - started
      try {
        r.audit = verifyRun(dir, aggregate ? {...s,aggregate:true} : pressure ? { ...s, variant: true } : denial ? { ...s, denial: true } : s, r, initial)
        if (pressure && r.audit.compactions < 2) r.audit.failed.push('multipleCompactions')
      } catch (err) {
        r.audit = { failed: ['observer'] }
        console.error(id, track, String(err).slice(0, 180))
      }
      all.push({ id, track, ...r })
      console.log(
        JSON.stringify({
          id,
          track,
          status: r.status,
          attempts: r.calls,
          tools: r.tools,
          answer: r.answer?.slice(0, 44),
          failed: r.audit.failed,
        })
      )
    }
  }
  assert.deepEqual(await verifyBuild(), build, 'Workspace changed during evaluation')
  save(join(out, 'build.json'), build)
  save(join(out, 'results.json'), all)
  if (all.some((row) => (!fault && !refuseAggregate && !aggregateFault && row.status !== 'accepted') || row.issues?.length || row.audit.failed.length))
    process.exitCode = 1
} else {
  const [dir, track, id] = [base, out, ids[0]]
  const s = cases.find((x) => x.id === id)
  const cwd = join(dir, 'workspace'),
    dataDir = join(dir, 'data')
  const observed = new Map()
  const tasks = decisions(s, cwd),
    resume = process.env.PULSE_FIXTURE_CHILD === 'resume'
  if (aggregate) {
    tasks.main.steps = [
      { name:'data_aggregate', input: {directory:'batches', extension:'json', operation:'sum',
        where:[{field:'approved', op:'eq', value:true}], groupBy:['band'], field:'entries', correction:'correction'} },
      tasks.main.steps.at(-1)
    ]
  }
  const log = [],
    pause = join(dir, 'pause.json')
  const record = resume ? json(pause) : { positions: {}, calls: 0 }
  const { acceptanceCriteriaFromObjective } = await import('../../packages/server/dist/task.js')
  const { createLocalHost } = await import('../../packages/server/dist/index.js')
  const { appendFileSync } = await import('node:fs')
  const trace = (v) => appendFileSync(join(dir, 'trace.jsonl'), JSON.stringify(v) + '\n')
  const provider = {
    provider: 'openai-compatible',
    baseURL: 'http://127.0.0.1:1/v1',
    defaultModel: 'fixture',
    maxContextTokens: pressure ? 65536 : 500000,
    maxOutputTokens: 4096,
  }
  let criteria = acceptanceCriteriaFromObjective(s.prompt, undefined, 2).map((x) => x.id)
  let active = 0,
    peak = 0,
    waiting = false,
    followed = false
  const plans = () =>
    Object.entries(tasks).map(([key, t], i) => ({
      id: key,
      kind: 'edit',
      scope: t.scope,
      goal:
        t.goal ?? (denial && record.calls > 1 ? '仅使用原生文件读取工具核对资料，不运行命令。' + s.prompt : s.prompt),
      check: t.goal ?? '检查指定交付文件、业务结论和用户要求',
      criterionIds: t.goal && criteria.length >= 3 ? (i < 2 ? [criteria[i]] : criteria.slice(2)) : criteria,
      dependsOn: t.dependsOn ?? [],
    }))
  let networkAttempts = 0, missingGroups = false
  // Only keep digests of complete message boundaries between requests.
  const last = new Map()
  globalThis.fetch = async (url, init) => {
    if (String(url) !== provider.baseURL + '/chat/completions') {
      networkAttempts++
      throw Error('UNEXPECTED_NETWORK')
    }
    const request = JSON.parse(String(init.body)),
      m = request.messages
    const text = currentRequestText(m),
      refs = [...new Set(suppliedRequestResults(m).map((r) => r.id))].slice(-30)
    const call = ++record.calls
    if (fault)
      return Response.json(
        {
          error: {
            type: 'invalid_request_error',
            code: 'invalid_api_key',
            message: 'Offline test credential rejected',
          },
        },
        { status: 401 }
      )
    const reply = (kind, value, tools) => {
      const segments = [request.tools ?? [], ...m].map((obj) => {
        const bytes = JSON.stringify(obj)
        return { hash: sha(bytes), bytes: Buffer.byteLength(bytes) }
      })
      const prior = last.get(kind) ?? []
      let stableBytes = 0
      for (let i = 0; i < segments.length && segments[i].hash === prior[i]?.hash; i++) stableBytes += segments[i].bytes
      last.set(kind, segments)
      trace({
        call,
        kind,
        stableBytes,
        ...(kind === 'plan' ? { planHash: sha(JSON.stringify(value)) } : {}),
        refs: refs.length,
        bytes: Buffer.byteLength(JSON.stringify(request)),
        tools: tools?.map((t) => t.function.name),
      })
      return Response.json({
        choices: [
          {
            message: { content: typeof value === 'string' ? value : JSON.stringify(value), tool_calls: tools },
            finish_reason: tools ? 'tool_calls' : 'stop',
          },
        ],
      })
    }
    if (text.includes('Return a nonempty plain-text summary only.'))
      return reply('summary', '保留已结算的回执和当前要求，未核验的资料仍待检查。')
    if (text.includes('Create an executable plan') || text.includes('Return only JSON {"tasks"'))
      return reply('plan', { tasks: plans() })
    if (text.includes('Verify ONLY the active') && missingGroups)
      return reply('verify-stage', {status:'blocked',note:'分组回执不可用，无法核实金额。',evidenceRefs:refs,
        issue:{type:'environment_unavailable',criterionId:criteria[0],gap:'无法取得分组详情',action:'恢复回执可见性后再继续'}})
    if (text.includes('Verify ONLY the active'))
      return reply('verify-stage', { status: 'passed', note: '核对当前阶段回执', evidenceRefs: refs })
    if (text.includes('Independently verify every ORIGINAL')) {
      // A settled handoff can introduce additional obligations mid-run.
      // Use the Host's current contract, never a list frozen before the ask.
      const envelope=m.flatMap(message=>{
        if(message.role!=='user')return []
        try {
          const value=JSON.parse(message.content)
          return value?.originalObjective===s.prompt && Array.isArray(value.criteria) ? [value.criteria] : []
        } catch {return []}
      }).at(-1)
      const current=envelope?.map(c=>c.id) ?? criteria
      for(const id of criteria)assert(current.includes(id),'MISSING_ORIGINAL_CRITERION')
      return reply('verify-task', {
        criteria: current.map((criterionId) => ({
          criterionId,
          status: 'passed',
          rationale: '核对本次回执',
          evidenceRefs: refs,
        })),
      })
    }
    if (text.includes('bounded progress checkpoint'))
      return reply('checkpoint', {
        status: 'continue',
        note: '继续处理未读输入',
        nextAction: '完成其余资料核对',
        evidenceRefs: refs,
      })
    const key = text.match(/"activeStage":\{"id":"([^"]+)"/)?.[1] ?? 'main'
    const t = tasks[key] ?? tasks.main
    if (!t) throw Error('Missing scripted stage')
    const index = record.positions[key] ?? 0,
      step = t.steps[index]
    if(id==='L08'){
      const results=suppliedRequestResults(m).map(r=>r.value)
      if(!aggregate)observeBatches(results,observed)
      if(step?.name==='fs_write'){
        // Keep the authoritative receipt intact. Faults affect only the
        // simulated worker. A missing observation is not a network failure.
        if(aggregateFault==='disconnect'){
          trace({call,fault:aggregateFault})
          throw Object.assign(new Error('offline transport interrupted'),{code:'ECONNRESET'})
        }
        const groups = results.findLast(v=>Array.isArray(v?.groups))?.groups
        if(aggregateFault==='empty-groups'){
          assert.equal(groups?.length,4)
          groups.length=0
          trace({fault:aggregateFault})
        }
        if(aggregate && groups?.length===0){
          assert.throws(()=>batchDelivery(results,aggregate,observed),/Missing batch groups/)
          missingGroups=true
          return reply('blocked','未取得任何分组明细，无法核实金额，未写入文件。')
        }
        const delivery=batchDelivery(results,aggregate,observed)
        // permitted holds the same proposal object. Populate its exact bytes
        // only after the worker has seen the corresponding public evidence.
        step.input.content=delivery.content
        t.answer=delivery.answer
      }
    }
    if (!step) return reply('answer', t.answer)
    active++
    peak = Math.max(peak, active)
    try {
      if (t.goal) await new Promise((r) => setTimeout(r, 60))
      record.positions[key] = index + 1
      return reply(
        key,
        '',
        [step]
          .flat()
          .map(({ name, input }, i) => ({
            id: 'call_' + call + '_' + i,
            type: 'function',
            function: { name, arguments: JSON.stringify(input) },
          }))
      )
    } finally {
      active--
    }
  }
  const explicit = track === 'exact'
  const permitted = Object.entries(tasks)
    .flatMap(([key, task]) => task.steps.slice(record.positions[key] ?? 0).flat())
    .filter((t) => !t.name.startsWith('ask_'))
  if (denial) {
    const proposal = { name: 'shell_exec', input: { command: 'node', args: ['--version'] } }
    tasks.main.steps.unshift(proposal, proposal)
  }
  const host = createLocalHost({
    provider,
    activeModel: 'fixture',
    activeProviderCode: 'fixture',
    providerProfiles: { fixture: provider },
    providerModels: {
      fixture: {
        provider: 'fixture',
        model: 'fixture',
        maxContextTokens: pressure ? 65536 : 500000,
        maxOutputTokens: 4096,
      },
    },
    cwd,
    dataDir,
    logDir: join(dir, 'logs'),
    taskAdmissionDirectory: join(dir, 'admission'),
    taskController: true,
    approvalMode: explicit ? 'ask' : 'auto',
    allowNetwork: false,
    jarvis: { enabled: false },
    persistenceBackend: 'json',
    ...(s.limit ? { maxModelCalls: s.limit } : {}),
  })
  try {
    await host.init()
    const c = resume ? record : await host.createConversation()
    if (resume) {
      assert.notEqual(record.pid, process.pid)
      assert.equal(sha(readFileSync(join(cwd, s.paths[0]))), record.digest)
    }
    const run = resume
      ? await host.resumeRun(c.id)
      : await host.sendMessage(c.id, { text: s.prompt, qualityReviewEnabled: true })
    const runDir = join(dataDir, 'conversations', c.id, 'runs', run.id)
    if (resume) assert.equal(run.id, record.runId)
    const replied = new Set()
    const interact = async () => {
      for (const g of await run.pendingInteractions()) {
        if (g.kind === 'approval') {
          for (const { effectId, input } of g.items) {
            if (replied.has(effectId)) continue
            const remaining = permitted.slice()
            const approved =
              explicit && !refuseAggregate &&
              input.tools?.length > 0 &&
              input.tools.every((t) => {
                const i = remaining.findIndex(
                  (candidate) =>
                    candidate.name === t.toolName.replace('.', '_') && isDeepStrictEqual(t.input, candidate.input)
                )
                if (i < 0) return false
                remaining.splice(i, 1)
                return true
              })
            if (approved) permitted.splice(0, permitted.length, ...remaining)
            trace({ approval: approved, keys: input.tools?.map((t) => [t.toolName, Object.keys(t.input)]) })
            await run.reply(effectId, { approved, reason: 'Isolated fixture policy' })
            replied.add(effectId)
          }
        } else {
          const item = g.items[0]
          const e = new Map(json(join(runDir, 'runtime.json')).state.state.effects).get(item.effectId)
          if (
            e?.kind === 'human' &&
            !e.outcome &&
            e.key === '$compact-confirm' &&
            e.input.options?.[0]?.value === 'continue' &&
            e.input.options?.[1]?.value === 'stop'
          ) {
            trace({ compaction: true })
            await run.reply(item.effectId, { value: 'continue' })
          } else if (
            s.follow &&
            !followed &&
            g.items.length === 1 &&
            item.input.prompt === askPrompt() &&
            existsSync(join(cwd, s.paths[0])) &&
            !existsSync(join(cwd, s.paths[1]))
          ) {
            if (id === 'L09' && !resume) {
              save(pause, {
                ...record,
                id: c.id,
                runId: run.id,
                pid: process.pid,
                digest: sha(readFileSync(join(cwd, s.paths[0]))),
              })
              await host.close({ preserveHumanWaits: true, preserveRuns: true })
              process.exit(0)
            }
            followed = true
            trace({ followed: true, resume })
            await run.submitHumanInput(s.follow, item.effectId)
          } else {
            waiting = true
            trace({ unexpected: g.kind, key: e?.key, type: item.input.type })
            await run.cancel('UNSCRIPTED_INTERACTION')
          }
        }
      }
    }
    function askPrompt() {
      return '前置产物已完成，请确认下一步。'
    }
    if (resume) await interact()
    for await (const event of run.events) if (event.type === 'waiting') await interact()
    const outcome = await run.outcome(),
      task = await run.taskOutcome()
    const state = json(join(runDir, 'runtime.json')).state.state
    for (const [, e] of state.effects)
      if (e.kind === 'tool') log.push({ name: e.input.name, status: e.outcome?.status, code: e.outcome?.error?.code })
    save(join(dir, 'result.json'), {
      runtimeStatus: outcome.status,
      status: waiting ? 'waiting' : task?.status ?? outcome.status,
      calls: record.calls,
      tools: log.length,
      log,
      answer: outcome.text,
      followed,
      resume,
      peak,
      networkAttempts,
      replans: task?.replanCount,
    })
  } finally {
    await host.close()
  }
}
