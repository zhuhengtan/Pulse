// Replay settled, public observations. Never execute commands from a run,
// write to its workspace, or substitute these projections for a new score.
import assert from 'node:assert/strict'
import { globSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { verifyFrozen } from './scale-audit.mjs'
import { artifactCheck } from './scale-checks.mjs'
import { sha } from './scale-suite.mjs'
import { resolveStageIntents } from '../../packages/server/dist/task-controller/stage-intent.js'
import { taskContract } from '../../packages/server/dist/task-controller/contract.js'
import { workspaceReview } from '../../packages/server/dist/task-controller/workspace-review.js'
import { aggregateData } from '../../packages/server/dist/data-aggregate.js'
import { cleanReceiptLines, completionUserRequest, fallbackCompletionReply, projectCompletedTasks } from '../../packages/server/dist/completion-reply.js'

const base = process.argv[2]
const frozen = verifyFrozen(base)
const json = (...p) => JSON.parse(readFileSync(join(...p),'utf8'))
const history = json(base,'audited.json')
assert.deepEqual(history.map(x=>x.id),frozen.suite.map(x=>x.id))
for (const scenario of frozen.suite) {
  const { id } = scenario
  const dir = join(base,'runs',id,'pulse')
  const events = json(dir,'events.json')
  const cwd = join(dir,'work')
  const old = history.find(x=>x.id===id)
  const checks = artifactCheck(cwd,scenario,frozen.result[id])
  assert.equal(checks.original,old.rubric.artifact,id)
  const extra = {}
  if (['L04','L06','L07','L08','L09','L10'].includes(id)) {
    const files = globSync('conversations/*/runs/*/runtime.json',{cwd:join(dir,'data')})
    assert.equal(files.length,1)
    const run = join(dir,'data',files[0],'..')
    const raw = json(run,'runtime.json').state.state
    const state = {...raw, results:new Map(raw.results), effects:new Map(raw.effects)}
    const effects = [...state.effects.values()]
    const record = json(run,'task-record.json')
    const controller = json(run,'task-controller.json')
    const value = ref => {
      const r = state.results.get(ref)
      if(r?.privacy==='public' && !r.privacyTaints?.length) return r.value
    }
    if (['L04','L07'].includes(id)) {
      const initial = value(effects.find(e=>e.key.startsWith('plan-llm')).outcome.resultRef).tasks
      const resolved = resolveStageIntents(initial,record.objective,taskContract(record))
      extra.firstStage = [initial[0].kind,controller.tasks[0].kind,resolved[0].kind]
      assert.deepEqual(extra.firstStage,['edit','verify','edit'])
    }
    if (id==='L06') {
      // A stored dispatch can refer to data no longer present. Only hash
      // known fixture paths and compare with the settled public receipts.
      const snapshots = {fsTool:{
        hash:async p=>{
          assert(scenario.paths.includes(p)||Object.hasOwn(frozen.result[id],p))
          return sha(readFileSync(join(cwd,p)))
        },list:async()=>readdirSync(cwd)
      }, onlyOwnMetadata:async()=>false}
      const scopes = effects.filter(e=>e.key.startsWith('verify-stage')).slice(0,2)
      const refs = scopes.flatMap(e=>e.input.inputs.results)
      const writes = []
      for(const e of scopes) {
        const {results,freshnessResults}=e.input.inputs
        const view=JSON.parse(await workspaceReview({state},results,snapshots,{
          stageId:e.key,current:freshnessResults,agentId:e.agentId
        }))
        assert.equal(view.runToolAttempts,undefined)
        assert.equal(view.stageToolReceipts['fs.write'],1)
        assert.equal(view.operations.length,1)
        assert.equal(view.operations[0].owner,'stage')
        writes.push(view.operations[0].lane)
      }
      assert.equal(new Set(writes).size,2)
      const global = JSON.parse(await workspaceReview({state},refs,snapshots))
      extra.branchWrites=[1,1]
      extra.globalWrites=global.runToolAttempts['fs.write']
      extra.overlaps=global.schedule.overlaps.length
      assert.equal(extra.globalWrites,2)
      assert(extra.overlaps>0)
    }
    if(id==='L08'){
      const totals=await aggregateData(join(base,id),{directory:'batches',extension:'json',
        operation:'sum',field:'entries',correction:'correction',groupBy:['band'],
        where:[{field:'approved',op:'eq',value:true}]})
      const expected={}
      for (const {path,hash} of totals.sources) {
        assert.equal(hash,frozen.result[id][path])
        const b=json(base,id,path)
        if(b.approved) expected[b.band]=b.entries.reduce((n,x)=>n+x,(expected[b.band]??0)+b.correction)
      }
      assert.deepEqual(Object.fromEntries(totals.groups.map(g=>[g.key[0],g.value])),expected)
      Object.assign(extra,{files:totals.files,included:totals.included,excluded:totals.excluded,groups:totals.groups.length})
      assert.equal(totals.files,96)
    }
    if(id==='L09'){
      const writes=effects.filter(e=>e.input?.name==='fs.write' && e.outcome?.status==='succeeded')
      const human=effects.find(e=>e.kind==='human' && e.outcome?.status==='succeeded')
      assert.equal(events.runId,json(dir,'paused.json').runId)
      assert.deepEqual(writes.map(e=>e.input.arguments.path),scenario.paths)
      assert(writes[0].attempts.at(-1).settledAt<=human.attempts[0].startedAt &&
        human.attempts.at(-1).settledAt<=writes[1].attempts[0].startedAt)
      const completed=projectCompletedTasks(controller.tasks,ref=>value(ref)?.text,true)
      const reply=fallbackCompletionReply({presentationVersion:2,status:'accepted',
        request:completionUserRequest(record.objective,controller.updates),completed,files:scenario.paths,
        checks:[],pending:[],internalIds:[...state.results.keys(),...controller.tasks.map(t=>t.id)]})
      extra.leadOccurrences=[events.answer,reply].map(a=>a.split('有效成本总额').length-1)
      extra.settledWrites=writes.length
      assert.equal(extra.leadOccurrences[1],1)
      assert(reply.includes('881'))
    }
    if(id==='L10'){
      const reply=cleanReceiptLines(events.answer,completionUserRequest(record.objective,controller.updates))
      extra.citationLines=[events.answer,reply].map(a=>a.match(/^ResultRefs?:/gm)?.length??0)
      assert.equal(extra.citationLines[1],0)
      assert(reply.includes('codec.mjs'))
    }
  }
  console.log(JSON.stringify({id,score:old.score,passed:old.passed,status:events.status,review:events.review,
    originalArtifact:checks.original,semanticArtifact:checks.artifact,formatRisk:checks.formatRisk??false,
    scope:checks.scope,...extra}))
}
