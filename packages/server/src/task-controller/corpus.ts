import { posix } from 'node:path'
import type { JsonValue, StepContext } from '@hunterzhu/pulse-runtime'
import type { PlannedTask } from './state.js'

type Ledger = Pick<StepContext<JsonValue>['results'], 'meta' | 'read'>
type Criterion = { id: string; description: string }
const recursiveSuffixes = ['/**/*','/**']
const maxFiles = 128
const maxFileBytes = 3072
const maxBodyBytes = 24576
export const corpusListLimit = maxFiles + 1
export const corpusReadBytes = maxFileBytes

function relativeName(name: string) {
  return name === posix.normalize(name) && name.split('/').every(part => part && part !== '.' && part !== '..') &&
    ![...name].some(char => char === '\\' || char === ':' || char.charCodeAt(0) < 32)
}

export function mentionsCorpusPath(text: string, directory: string) {
  const pathCharacter = (char: string) => char !== '' && ('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ./\\_:-'.includes(char))
  for (let at=text.indexOf(directory); at>=0; at=text.indexOf(directory,at+directory.length)) {
    const start=text.slice(Math.max(0,at-2),at)==='./' ? at-2 : at
    const end=at+directory.length, following=text[end] ?? ''
    const punctuation=(following==='.' || following===':') && !pathCharacter(text[end+1] ?? '')
    if (!pathCharacter(text[start-1] ?? '') && (!pathCharacter(following) || punctuation)) return true
  }
  return false
}

/** A model opts in by citing the user's request for the source set. This
 * binds scope only. Each operation still goes through the normal tool guard. */
export function boundCorpus(task: PlannedTask | undefined, criteria: readonly Criterion[]) {
  const corpus = task?.corpus
  if (!corpus || !task.criterionIds.includes(corpus.criterionId) ||
      !task.scope?.reads.some(path=>path===corpus.directory || recursiveSuffixes.some(suffix=>path===corpus.directory+suffix)) ||
      !relativeName(corpus.directory) || corpus.directory.split('/').some(part => part.startsWith('.')) ||
      !mentionsCorpusPath(corpus.quote, corpus.directory)) return
  if (criteria.some(criterion => criterion.id === corpus.criterionId && criterion.description.includes(corpus.quote) &&
      mentionsCorpusPath(criterion.description,corpus.directory))) return corpus.directory
}

export function boundSourceAccounting(task: PlannedTask, criteria: readonly Criterion[]) {
  const accounting = task.corpus?.accounting
  return !!accounting && !!boundCorpus(task,criteria) && task.criterionIds.includes(accounting.criterionId) &&
    criteria.some(criterion => criterion.id === accounting.criterionId && criterion.description.includes(accounting.quote))
}

/** A recursive read scope carries the same inventory obligation as a
 * dedicated corpus declaration. Keep discovery and synthesis together when
 * the plan is a linear read-only chain with a single output owner. */
export function bindCorpusOwner(tasks: PlannedTask[], criteria: readonly Criterion[], requiredOutputs: ReadonlySet<string>) {
  const candidates = tasks.flatMap(task => {
    const declared = boundCorpus(task,criteria)
    if (declared) return [{task, corpus:task.corpus!}]
    const reads = task.scope?.reads ?? []
    if (reads.length !== 1) return []
    const suffix = recursiveSuffixes.find(value=>reads[0]!.endsWith(value))
    const directory = suffix ? reads[0]!.slice(0,-suffix.length) : reads[0]!
    const users = tasks.filter(candidate=>candidate.dependsOn.includes(task.id))
    const sharedDirectory = task.kind==='analyze' && !task.scope?.writes.length && users.length===1 &&
      users[0]!.scope?.reads.includes(directory) && !posix.extname(directory)
    if (!suffix && !sharedDirectory) return []
    if (!relativeName(directory)) return []
    const criterion = criteria.find(c => task.criterionIds.includes(c.id) && mentionsCorpusPath(c.description,directory) && c.description.length<=500)
    if (!criterion) return []
    const corpus = {directory,criterionId:criterion.id,quote:criterion.description,...(!suffix ? {prefetchOnly:true as const} : {})}
    return boundCorpus({...task,scope:{reads:[directory],writes:task.scope!.writes},corpus},criteria) ? [{task,corpus}] : []
  })
  const byId = new Map(tasks.map(task=>[task.id,task]))
  const roots = candidates.filter(({task,corpus})=>{
    const pending=[...task.dependsOn], visited=new Set<string>();
    for (const id of pending) {
      if (visited.has(id)) continue
      visited.add(id)
      if (candidates.some(candidate=>candidate.task.id===id && candidate.corpus.directory===corpus.directory)) return false
      pending.push(...(byId.get(id)?.dependsOn ?? []))
    }
    return true
  })
  if (roots.length !== 1) return tasks
  const {task,corpus} = roots[0]!
  const analyze = (stage: PlannedTask | undefined): stage is PlannedTask & {kind:'analyze'; scope:NonNullable<PlannedTask['scope']>} =>
    !!stage && stage.kind==='analyze' && !!stage.scope && !stage.scope.writes.length &&
    !stage.deliverableId && !stage.supersedes?.length && !stage.settledDependencies?.length
  const chain = [task], ids = new Set([task.id])
  let owner = task
  while (analyze(owner)) {
    if (owner.dependsOn.length>1) return tasks
    const users = tasks.filter(t=>t.dependsOn.includes(owner.id))
    if (users.length!==1 || users[0]!.dependsOn.length!==1 || ids.has(users[0]!.id)) return tasks
    owner = users[0]!
    chain.push(owner)
    ids.add(owner.id)
  }
  if (owner.kind!=='edit' || owner.scope?.writes.length!==1 || !requiredOutputs.has(owner.scope.writes[0]!) ||
      owner.settledDependencies?.length || owner.supersedes?.length) return tasks
  while (chain[0]!.dependsOn.length===1) {
    const prior = tasks.find(t=>t.id===chain[0]!.dependsOn[0])
    if (!analyze(prior) || ids.has(prior.id) || tasks.filter(t=>t.dependsOn.includes(prior.id)).length!==1 ||
        prior.scope?.reads.some(path=>path!==corpus.directory)) break
    chain.unshift(prior)
    ids.add(prior.id)
  }
  if (tasks.some(t=>t.settledDependencies?.some(id=>ids.has(id)) || t.supersedes?.some(id=>ids.has(id)))) return tasks
  const goal=chain.map(t=>t.goal).join('; '), check=chain.map(t=>t.check).join('; ')
  const criterionIds=[...new Set(chain.flatMap(t=>t.criterionIds))]
  const accounting = chain.flatMap(stage=>stage.corpus?.directory===corpus.directory && stage.corpus.accounting ? [stage.corpus.accounting] : [])
    .find(proposal=>criterionIds.includes(proposal.criterionId) &&
      criteria.some(criterion=>criterion.id===proposal.criterionId && criterion.description.includes(proposal.quote)))
  const reads=[...new Set([corpus.directory,...chain.flatMap(t=>t.scope?.reads ?? [])])]
    .filter(path=>!recursiveSuffixes.some(suffix=>path===corpus.directory+suffix))
  if (goal.length>700 || check.length>500 || criterionIds.length>32 || reads.length>32 ||
      chain[0]!.dependsOn.some(id=>ids.has(id))) return tasks
  return tasks.filter(t=>t.id===owner.id || !ids.has(t.id)).map(t=>t.id===owner.id
    ? {...t, goal, check, criterionIds, scope:{reads,writes:owner.scope!.writes},
        corpus:{...corpus,...(accounting ? {accounting} : {})}, dependsOn:chain[0]!.dependsOn}
    : t)
}

function body(results: Ledger, ref: string, name: string) {
  const meta = results.meta(ref)
  if (meta?.effectKind !== 'tool' || meta.toolName !== name || meta.outcomeStatus !== 'succeeded' ||
      meta.privacy !== 'public') return
  const value = results.read(ref)
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
}

export function corpusManifest(results: Ledger, listing: string, directory: string) {
  const value = body(results, listing, 'fs.glob')
  const args = results.meta(listing)?.toolArguments
  if (!args || typeof args !== 'object' || Array.isArray(args) || args.path !== directory ||
      args.pattern !== '**/*' || args.cursor || args.includeHidden === true ||
      !value || value.truncated !== false || value.nextCursor || value.skippedTotal !== 0 ||
      !Array.isArray(value.matches) || value.matches.length !== value.total ||
      value.matches.length > maxFiles) return
  const members = new Set<string>(), files: string[] = []
  let bytes = 0
  for (const item of value.matches) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.path !== 'string' ||
        !relativeName(item.path) || !item.path.startsWith(directory + '/') || members.has(item.path)) return
    members.add(item.path)
    if (item.isDirectory === true) continue
    if (item.isDirectory !== false || typeof item.size !== 'number' || !Number.isSafeInteger(item.size) ||
        item.size < 0 || item.size > maxFileBytes) return
    bytes += item.size
    files.push(item.path)
  }
  if (bytes <= maxBodyBytes) return files
}

/** Use the latest receipt for each path. An incomplete newer observation
 * invalidates an older completion until the ordinary read path settles it. */
export function corpusObservations(results: Ledger, refs: readonly string[], paths: readonly string[]) {
  const expected = new Set(paths)
  const found = new Map<string, {path:string; ref:string; content:string}>()
  for (const ref of refs) {
    const value = body(results, ref, 'fs.read')
    if (!value || typeof value.path !== 'string' || !expected.has(value.path)) continue
    const args = results.meta(ref)?.toolArguments
    if (!args || typeof args!=='object' || Array.isArray(args) || args.path!==value.path) continue
    if (typeof value.hash === 'string' && value.hash && value.offset === 0 && value.nextOffset === null &&
        value.truncated === false && typeof value.content === 'string') {
      found.set(value.path, {path:value.path, ref, content:value.content})
    } else found.delete(value.path)
  }
  if ([...found.values()].reduce((n, row) => n + Buffer.byteLength(row.content), 0) > maxBodyBytes) return
  return found
}
