import { prefixStats } from '../../packages/server/src/task-usage.js'
import { WorkSpend, confirmedSpend, compareWorkRound, phaseTargets, comparisonLimit } from '../helpers/work-spend.js'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { normalizeModelConfig, resolveModelReference, resolveModelSelection } from '../../packages/server/src/model-config.js'
import { resolveProviderApiKey } from '../../packages/server/src/providers/credentials.js'
import { resolveContextTokens } from '../../packages/server/src/model-settings.js'
import { scenarios } from '../../scripts/eval/work-scenarios.js'
import { runScenario } from '../helpers/work-scenarios.js'

// Load a single chat model. Never inherit workspace config, plugins, reviewer credentials or fallback routes.
async function selectedModel() {
  const path = resolve(process.env.PULSE_WORK_CONFIG ?? process.env.PULSE_CONFIG ??
    join(process.env.PULSE_HOME ?? join(homedir(), '.pulse'), 'config.json'))
  let selection
  try {
    const config = normalizeModelConfig(JSON.parse(await readFile(path, 'utf8')))
    const reference = process.env.PULSE_WORK_MODEL ?? config.activeModel
    if (reference) selection = resolveModelSelection(config, resolveModelReference(config, reference))
  } catch {
    throw new Error('Check PULSE_WORK_CONFIG and PULSE_WORK_MODEL (providerId/modelId)')
  }
  if (!selection) throw new Error('Select a model in Pulse or set PULSE_WORK_MODEL')
  const { id, providerId, provider: p, model: m } = selection
  const baseURL = 'https://api.openai.com/v1'
  if ((p.provider !== 'openai' && p.provider !== 'openai-compatible') ||
      (p.baseURL ?? (p.provider === 'openai' ? baseURL : '')).replace(/\/$/, '') !== baseURL)
    throw new Error('Only the official OpenAI v1 endpoint is enabled for this test')
  if (!m.modelCode || (m.purposes && !m.purposes.includes('chat')) || m.tools === 'unsupported')
    throw new Error('A chat model with tool support is required')
  const apiKey = await resolveProviderApiKey(p, path)
  if (!apiKey?.trim()) throw new Error('Missing API key for the selected Pulse provider')
  const effort = m.reasoningEffort ?? p.reasoningEffort
  const limits = {
    maxContextTokens: resolveContextTokens(m, p),
    maxOutputTokens: m.maxOutputTokens ?? p.maxOutputTokens ?? 4096,
    ...(effort && { reasoningEffort: effort }),
  }
  const provider = {
    provider: p.provider, baseURL, defaultModel: m.modelCode, apiKey, ...limits,
    ...(p.apiMode && { apiMode: p.apiMode }),
    ...(p.responsesTransport && { responsesTransport: p.responsesTransport }),
  }
  return {
    provider, activeModel: id, activeProviderCode: providerId,
    providerProfiles: { [providerId]: provider },
    providerModels: { [id]: { provider: providerId, model: m.modelCode, ...limits,
      ...(m.tools && { tools: m.tools }), ...(m.structuredOutput && { structuredOutput: m.structuredOutput }),
    } },
  }
}

const choice = process.env.PULSE_WORK_LIVE
it.skipIf(!choice)('runs one explicitly selected Work scenario', { timeout: 660_000, retry: 0 }, async () => {
  const scenario = scenarios.find(s => s.id === choice)
  if (!scenario && choice !== 'preflight') throw new Error('Use preflight or one exact scenario id')
  const options = await selectedModel()
  console.info('Selected model', options.activeModel, options.provider.defaultModel)
  if (!scenario) {
    console.info('Local configuration and credential present. No API call made.')
    return
  }
  const round = process.env.PULSE_WORK_EVAL_ROUND
  let spend: WorkSpend | undefined
  let prior: Parameters<typeof confirmedSpend>[1] = []
  let receipts: Parameters<typeof confirmedSpend>[0] = []
  if (round) {
    const sequence = ['reconcile','blocked','sources','repair','release']
    const i = sequence.indexOf(scenario.id)
    if (i < 0 || options.provider.apiMode !== 'responses' || options.provider.responsesTransport === 'websocket' ||
        options.provider.defaultModel !== 'gpt-6.2-sol') throw Error('UNPRICED_MODEL_OR_TRANSPORT')
    const previous = sequence.slice(0,i)
    const costs = await Promise.all(previous.map(async key => JSON.parse(await readFile(join(round,key+'.cost.json'),'utf8'))))
    const reports = await Promise.all(previous.map(async key => {
      const candidates = (await readdir(tmpdir())).filter(name=>name.startsWith('pulse-work-'+key+'-'))
      if (candidates.length !== 1) throw Error('PRIOR_COST_UNCONFIRMED')
      const report = JSON.parse(await readFile(join(tmpdir(),candidates[0]!,'report.json'),'utf8'))
      if (!report.passed || report.id !== key || report.model !== options.activeModel) throw Error('PRIOR_COST_UNCONFIRMED')
      return report.usage.details.requests
    }))
    prior = reports
    receipts = costs
    spend = new WorkSpend(confirmedSpend(costs,reports),comparisonLimit)
    await writeFile(join(round,scenario.id+'.started'),'started',{flag:'wx',mode:0o600})
  }
  const root = await mkdtemp(join(tmpdir(), 'pulse-work-' + scenario.id + '-'))
  console.info('Evaluation directory', root)
  vi.stubEnv('PULSE_HOME', join(root, 'home'))
  try {
    if (spend) vi.stubGlobal('fetch',spend.wrap(globalThis.fetch))
    const report = await runScenario(root, scenario, options)
    console.info(JSON.stringify(report, null, 2))
    if (round && spend && scenario.id==='release') {
      const current=report.usage.details?.requests?.map(r=>{
        const {phase,inputTokens,cachedInputTokens,cacheWriteInputTokens,outputTokens,standardSol,apiMode}=r
        if (inputTokens==null || cachedInputTokens==null || cacheWriteInputTokens==null || outputTokens==null ||
            !standardSol || !apiMode) throw Error('UNCONFIRMED_WORK_TOTALS')
        return {...r,phase,inputTokens,cachedInputTokens,cacheWriteInputTokens,outputTokens,standardSol,apiMode}
      })
      if (!current) throw Error('MISSING_WORK_TOTALS')
      const groups=[...prior,current]
      const units=confirmedSpend([...receipts,spend.summary],groups)
      const rows=groups.flat()
      const sum=(key:'inputTokens'|'cachedInputTokens'|'cacheWriteInputTokens'|'outputTokens')=>rows.reduce((total,r)=>total+r[key],0)
      const comparison=compareWorkRound({input:sum('inputTokens'),reads:sum('cachedInputTokens'),
        writes:sum('cacheWriteInputTokens'),output:sum('outputTokens'),calls:rows.length,units})
      const phases=Object.entries(phaseTargets).map(([phase,target])=>{
        const calls=rows.filter(r=>r.phase===phase)
        const input=calls.reduce((n,r)=>n+r.inputTokens,0), reads=calls.reduce((n,r)=>n+r.cachedInputTokens,0)
        const units=calls.reduce((n,r)=>n+20*(r.inputTokens-r.cachedInputTokens)+r.cachedInputTokens+5*r.cacheWriteInputTokens+100*r.outputTokens,0)
        return {phase,target,input,reads,units,hit:input ? reads/input : null,...prefixStats(calls)}
      })
      await writeFile(join(round,'comparison.json'),JSON.stringify({units,...comparison,...prefixStats(rows),phases,passed:report.passed && comparison.withinCost},null,2),{flag:'wx',mode:0o600})
      expect(comparison.withinCost,'Five-task comparison budget exceeded').toBe(true)
    }
    expect(report.passed, 'See report.json and answer.txt in the evaluation directory').toBe(true)
  } finally {
    vi.unstubAllEnvs()
    if (round && spend) {
      vi.unstubAllGlobals()
      await writeFile(join(round,scenario.id+'.cost.json'),JSON.stringify(spend.summary),{flag:'wx',mode:0o600})
      expect(spend.summary).toMatchObject({held:0,blocked:'',reports:spend.summary.attempts})
    }
  }
})
