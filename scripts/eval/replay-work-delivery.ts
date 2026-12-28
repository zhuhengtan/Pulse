// Run under vite-node with vitest.config.ts and PULSE_WORK_REPLAY_ROOT pointing
// at one isolated round's tmp folder. This path never loads a provider profile,
// opens a Host or executes recorded tools. Report only aggregate data and codes.
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PulseRuntime } from '@hunterzhu/pulse-runtime'
import { scenarios, gradeFiles, promptFor } from './work-scenarios.js'
import { workReference as baseline } from '../../tests/helpers/work-spend.js'
import { gradeAnswer, gradeTrace } from '../../tests/helpers/work-scenarios.js'
import { cachedCompletionReply, completionFilePaths, completionUserRequest, projectCompletedTasks,
  projectCompletionDelivery, supportingWriteRefs } from '../../packages/server/src/completion-reply.js'
import { taskUsage } from '../../packages/server/src/task-usage.js'
import type { ControlledTask } from '../../packages/server/src/task-controller/state.js'

const root = process.env.PULSE_WORK_REPLAY_ROOT
if (!root) throw Error('PULSE_WORK_REPLAY_ROOT_REQUIRED')

const directories = async (dir:string, prefix:string) => {
  const matches=(await readdir(dir,{withFileTypes:true})).filter(item=>item.isDirectory() && item.name.startsWith(prefix))
  if (matches.length!==1) throw Error('AMBIGUOUS_OR_MISSING_REPLAY_INPUT')
  return join(dir,matches[0]!.name)
}
const read = async (file:string)=>JSON.parse(await readFile(file,'utf8'))
const scratch=await mkdtemp(join(tmpdir(),'pulse-replay-'))
const results = []
const rows = []
try {
  for (const s of scenarios) {
    const dir=await directories(root,'pulse-work-'+s.id+'-'), workspace=join(dir,'workspace')
    const run=await directories(join(await directories(join(dir,'data','conversations'),'conv-'),'runs'),'run-')
    const snapshot=(await read(join(run,'runtime.json'))).state.state
    const persisted=await read(join(run,'outcome.json')), report=await read(join(dir,'report.json'))
    const previous=await read(join(run,'completion-reply.json'))
    const {taskController,taskRecord,taskOutcome}=snapshot.agents[0][1].globalVersions.at(-1)[1]
    const tasks:ControlledTask[]=taskController.tasks
    const ledger=await read(join(run,'model-budget.json'))
    const usage=taskUsage(ledger)
    if (report.id!==s.id || taskRecord.objective!==promptFor(s) || report.callLimit!==s.limit ||
        report.interrupted || persisted.status!=='succeeded' || taskOutcome.status!=='accepted' ||
        taskOutcome.reviewStatus!=='passed' || usage.calls!==report.usage.modelCalls || !usage.calls ||
        usage.calls>s.limit || usage.unreported || usage.estimatedCost?.min!==usage.estimatedCost?.max ||
        !usage.estimatedCost || usage.cacheWriteInputTokens==null) throw Error('UNVERIFIED_HISTORY_'+s.id)
    rows.push(...ledger.usageRows)
    const runtime=new PulseRuntime()
    for (const [id,e] of snapshot.effects) runtime.state.effects.set(id,e)
    for (const [id,r] of snapshot.results) runtime.state.results.set(id,r)
    runtime.state.events.push(...snapshot.events)
    const refs=tasks.flatMap(t=>t.evidenceRefs)
    const files=completionFilePaths(runtime,[...refs,...await supportingWriteRefs(runtime,tasks,taskOutcome,workspace)],workspace)
    const projection=projectCompletionDelivery(runtime,{
      presentationVersion:2,request:completionUserRequest(taskRecord.objective,taskController.updates),status:taskOutcome.status,
      completed:projectCompletedTasks(tasks,ref=>{
        const r=runtime.state.results.get(ref),v=r?.value
        if (r?.privacy==='public' && !r.privacyTaints?.length && v && typeof v==='object' && !Array.isArray(v) && typeof v.text==='string') return v.text
      }),pending:[],checks:(taskController.acceptanceResults ?? []),files,
      internalIds:[...tasks.map(t=>t.id),...taskOutcome.criteria.map((c:{criterionId:string})=>c.criterionId),...taskOutcome.evidenceRefs,
        ...tasks.flatMap(t=>[...t.evidenceRefs,...(t.contextRefs??[])])],
    },tasks,taskRecord,taskOutcome)
    const file=join(scratch,s.id+'.json'), goals=tasks.map(t=>t.goal)
    const before=gradeAnswer(s,await readFile(join(dir,'answer.txt'),'utf8'),{goals,copies:[persisted.text,previous.text]})
    const reply=await cachedCompletionReply(file,projection)
    const restored=await cachedCompletionReply(file,projection)
    const after=gradeAnswer(s,reply.text,{goals,copies:[(await read(file)).text,restored.text]})
    if (reply.reason!=='verified-deliveries' || restored.reason!==reply.reason) after.push('unverified-delivery')
    const code=s.editable ? await readFile(join(workspace,s.editable),'utf8') : ''
    const issues=[...await gradeFiles(workspace,s),...gradeTrace(s,snapshot,code).issues]
    results.push({id:s.id,calls:usage.calls,before,after,issues,replans:taskOutcome.replanCount,
      priorCharacters:persisted.text.length,characters:reply.text.length})
  }
  const totals=taskUsage({used:rows.length,usageRows:rows})
  const {calls,inputTokens:input,outputTokens:output,cachedInputTokens:reads,cacheWriteInputTokens:writes}=totals
  const history={calls,input,output,reads,writes,units:Math.round((totals.estimatedCost?.max ?? NaN)*1e7)}
  const matchesBaseline=JSON.stringify(history)===JSON.stringify(baseline)
  console.log(JSON.stringify({baseline,history,matchesBaseline,results},null,2))
  if (!matchesBaseline || results.some(r=>r.after.length || r.issues.length)) process.exitCode=1
} finally { await rm(scratch,{recursive:true,force:true}) }
