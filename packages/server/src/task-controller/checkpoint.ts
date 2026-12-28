import { createHash } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
import { resolve, relative, isAbsolute } from 'node:path'
import type { PulseRuntime, JsonValue } from '@hunterzhu/pulse-runtime'
import { controllerFromGlobal, type TaskControllerState } from './state.js'
import { readOnlySystemGit } from '../system-git.js'
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
/** A bounded serialized window. Offsets are UTF-16 positions, always at code-point boundaries. */
export function textWindow(text: string, offset = 0): { content: string; nextOffset: number | null } {
  let content = ''; let end = offset
  for (const char of text.slice(offset)) {
    if (Buffer.byteLength(JSON.stringify(content + char)) > 2800) break
    content += char; end += char.length
  }
  return { content, nextOffset: end < text.length ? end : null }
}
async function boundedHash(path: string): Promise<string | undefined> {
  const file = await open(path, 'r')
  try {
    const before = await file.stat()
    if (!before.isFile() || before.size > 8_000_000) return undefined
    const hash = createHash('sha256'); const buffer = Buffer.alloc(64 * 1024); let bytes = 0
    while (true) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      bytes += bytesRead
      if (bytes > 8_000_000) return undefined
      hash.update(buffer.subarray(0, bytesRead))
    }
    const after = await file.stat()
    return before.size === bytes && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs ? hash.digest('hex') : undefined
  } finally { await file.close() }
}
export interface WorkspaceStamp { available: boolean; files: Record<string, string>; digest?: string }
export async function workspaceStamp(root: string): Promise<WorkspaceStamp> {
  try {
    const { stdout } = await readOnlySystemGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { timeout: 5000, maxBuffer: 1_000_000 })
    const paths = [...new Set(stdout.split('\0').filter(path => path && !path.split(/[\\/]/).includes('node_modules')))].sort()
    if (paths.length > 5000) return { available: false, files: {} }
    const realRoot = await realpath(root)
    const files: Record<string, string> = {}; let bytes = 0
    for (const path of paths) {
      const target = resolve(root, path)
      const rel = relative(root, target)
      if (isAbsolute(rel) || rel.startsWith('..')) return { available: false, files: {} }
      const info = await lstat(target).catch(() => undefined)
      if (!info) { files[path] = 'missing'; continue }
      if (!info.isFile() || info.isSymbolicLink()) return { available: false, files: {} }
      bytes += info.size
      if (info.size > 8_000_000 || bytes > 64_000_000) return { available: false, files: {} }
      const physical = await realpath(target); const physicalRel = relative(realRoot, physical)
      if (isAbsolute(physicalRel) || physicalRel.startsWith('..')) return { available: false, files: {} }
      const hash = await boundedHash(physical)
      if (!hash) return { available: false, files: {} }
      files[path] = hash
    }
    return { available: true, files, digest: digest(JSON.stringify(files)) }
  } catch { return { available: false, files: {} } }
}
export interface Checkpoint {
  schemaVersion: 1; sourceRunId: string; objective: string; controller: TaskControllerState
  stamp: WorkspaceStamp; fileHashes: Record<string, string>; reusableIds: string[]
  evidence: Record<string, JsonValue[]>
  stageFileHashes?: Record<string, Record<string, string>>
  facts?: Array<{ stageId: string; sourceRef: string; tool: string; result: JsonValue }>
  originScope?: string
  continuationVersion?: 2
  completedCommands?: Array<{ stageId: string; sourceRef: string; command: string; args: string[]; cwd: string; scriptHashes: Record<string, string>; exitCode: 0 }>
}
const object = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
async function fileHash(root: string, path: string): Promise<string | undefined> {
  try {
    const realRoot = await realpath(root); const target = await realpath(resolve(root, path)); const rel = relative(realRoot, target)
    if (isAbsolute(rel) || rel.startsWith('..')) return undefined
    const info = await lstat(target)
    if (!info.isFile() || info.size > 8_000_000) return undefined
    return await boundedHash(target)
  } catch { return undefined }
}
export async function checkpointScope(root: string, conversationId: string, sourceRunId: string) {
  return digest(JSON.stringify([await realpath(root), conversationId, sourceRunId]))
}
export async function createCheckpoint(runtime: Pick<PulseRuntime, 'state'>, root: string, runId: string, global: JsonValue, prior?: Checkpoint, options?: { continuationCommands: true; conversationId?: string }): Promise<Checkpoint | undefined> {
  const controller = controllerFromGlobal(global); const objective = object(object(global).taskRecord).objective
  if (!controller || typeof objective !== 'string') return undefined
  const inherited = prior ? await validateCheckpoint(root, prior, objective) : undefined
  const stamp = await workspaceStamp(root); const fileHashes: Record<string,string> = {}; const stageFileHashes: Record<string, Record<string, string>> = {}; const evidence: Record<string,JsonValue[]> = {}; const reusableIds: string[] = []
  const facts: NonNullable<Checkpoint['facts']> = []
  for (const task of controller.tasks) for (const ref of task.evidenceRefs) {
    const result = runtime.state.results.get(ref); const effect = result?.producer?.kind === 'effect' ? runtime.state.effects.get(result.producer.id) : undefined
    const input = object(effect?.input); const value = object(result?.value ?? result?.summary)
    if (result?.privacy !== 'public' || result.privacyTaints?.length || effect?.outcome?.status !== 'succeeded' || !['fs.read','fs.write','fs.apply_patch','fs.apply_patches'].includes(input.name)) continue
    if (typeof value.path !== 'string' || typeof value.hash !== 'string' || await fileHash(root, value.path) !== value.hash) continue
    const args = object(input.arguments); const content = typeof value.content === 'string' ? value.content : input.name === 'fs.write' && typeof args.content === 'string' ? args.content : undefined
    const window = content === undefined ? undefined : textWindow(content)
    const fact = { stageId: task.id, sourceRef: ref, tool: input.name as string, result: { path: value.path, hash: value.hash, offset: value.offset ?? 0, ...(window === undefined ? {} : { content: window.content, nextOffset: window.nextOffset === null ? value.nextOffset ?? null : (value.offset ?? 0) + window.nextOffset }) } }
    if (Buffer.byteLength(JSON.stringify([...facts, fact])) <= 32000) facts.push(fact)
  }
  for (const task of controller.tasks) {
    if (task.status !== 'passed' || !task.evidenceRefs.length) continue
    let valid = true; const values: JsonValue[] = []; const hashes: Record<string, string> = {}
    for (const ref of task.evidenceRefs) {
      const result = runtime.state.results.get(ref); const effect = result?.producer?.kind === 'effect' ? runtime.state.effects.get(result.producer.id) : undefined
      const input = object(effect?.input); const value = object(result?.value)
      if (input.name === 'task.recall' && inherited?.reusableIds.includes(task.id) && result?.privacy === 'public' && !result.privacyTaints?.length && effect?.outcome?.status === 'succeeded' && value.valid === true && Array.isArray(value.reusableIds) && value.reusableIds.includes(task.id) && !object(input.arguments).stageId) {
        values.push(...inherited.evidence[task.id]!); Object.assign(hashes, inherited.stageFileHashes?.[task.id] ?? inherited.fileHashes); continue
      }
      // External calls and commands may depend on state outside the workspace.
      // They are never automatically cached as fresh checks.
      if (result?.privacy !== 'public' || result.privacyTaints?.length || effect?.outcome?.status !== 'succeeded' || !['fs.read','fs.write','fs.apply_patch','fs.apply_patches'].includes(input.name)) { valid = false; break }
      if (['fs.read','fs.write','fs.apply_patch','fs.apply_patches'].includes(input.name)) {
        const path = value.path
        if (typeof path !== 'string' || typeof value.hash !== 'string' || await fileHash(root, path) !== value.hash) { valid = false; break }
        hashes[path] = value.hash
      }
      values.push({ sourceRef: ref, tool: input.name, result: result?.summary ?? result?.value ?? null })
    }
    if (valid && stamp.available && Buffer.byteLength(JSON.stringify(values)) <= 32_000) { reusableIds.push(task.id); evidence[task.id] = values; stageFileHashes[task.id] = hashes; Object.assign(fileHashes, hashes) }
  }
  const completedCommands: NonNullable<Checkpoint['completedCommands']> = []
  if (options?.continuationCommands && stamp.available) for (const effect of runtime.state.effects.values()) {
    const input = object(effect.input), args = object(input.arguments)
    const ref = effect.outcome?.resultRef, result = ref ? runtime.state.results.get(ref) : undefined
    const value = object(result?.value ?? result?.summary)
    if (input.name !== 'shell.exec' || effect.outcome?.status !== 'succeeded' || result?.privacy !== 'public' || result.privacyTaints?.length || value.code !== 0 || value.aborted || value.timedOut || value.truncated) continue
    // Carry only bounded local script invocations. Never echo arbitrary argv,
    // network credentials, inline code, or a successful command as a fresh check.
    if (!['node', 'python', 'python3'].includes(args.command) || !Array.isArray(args.args) || !args.args.length || args.args.length > 8 || args.args.some((arg: unknown) => typeof arg !== 'string' || arg.length > 256 || !/^[\w./-]+$/.test(arg) || !(arg in stamp.files) && !['--test', '--check'].includes(arg))) continue
    const scriptHashes: Record<string, string> = {}
    for (const path of args.args as string[]) {
      if (!/\.(?:mjs|cjs|js|py)$/.test(path) || !(path in stamp.files)) continue
      const before = [...runtime.state.results.values()].filter(record => {
        const origin = record.producer?.kind === 'effect' ? runtime.state.effects.get(record.producer.id) : undefined
        const body = object(record.value ?? record.summary), call = object(origin?.input)
        return record.privacy === 'public' && !record.privacyTaints?.length && origin?.outcome?.status === 'succeeded' && ['fs.read', 'fs.write', 'fs.apply_patch', 'fs.apply_patches'].includes(call.name) && Number(origin.id.split('-').at(-1)) < Number(effect.id.split('-').at(-1)) && body.path === path && body.hash === stamp.files[path]
      })
      if (before.length) scriptHashes[path] = stamp.files[path]!
    }
    if (!Object.keys(scriptHashes).length) continue
    const stageId = controller.tasks.find(task => ref && task.evidenceRefs.includes(ref))?.id
    if (!stageId || !ref) continue
    const command = { stageId, sourceRef: ref, command: args.command as string, args: args.args as string[], cwd: typeof args.cwd === 'string' ? args.cwd : '.', scriptHashes, exitCode: 0 as const }
    if (completedCommands.length < 16 && Buffer.byteLength(JSON.stringify([...completedCommands, command])) <= 12000) completedCommands.push(command)
  }
  return { ...(options?.conversationId ? { originScope: await checkpointScope(root,options.conversationId,runId) } : {}), schemaVersion: 1, sourceRunId: runId, objective, controller, stamp, fileHashes, stageFileHashes, reusableIds, evidence, facts, ...(options?.continuationCommands ? { continuationVersion: 2 as const, completedCommands } : {}) }
}
export function checkpointReceipt(checkpoint: Checkpoint) {
  const stages: Array<{ id: string; goal: string; check: string; note: string; evidence: string }> = []
  for (const task of checkpoint.controller.tasks) {
    if (!checkpoint.reusableIds.includes(task.id)) continue
    const item = { id: task.id, goal: task.goal, check: task.check, note: task.note ?? '', evidence: JSON.stringify(checkpoint.evidence[task.id]) }
    if (Buffer.byteLength(JSON.stringify([...stages, item])) <= 2800) stages.push(item)
  }
  return { valid: true, sourceRunId: checkpoint.sourceRunId, reusableIds: stages.map((stage) => stage.id), stages, facts: checkpoint.facts ?? [], ...(checkpoint.continuationVersion === 2 ? { completedCommands: checkpoint.completedCommands ?? [], fileInventory: Object.entries(checkpoint.stamp.files).slice(0, 128).map(([path, hash]) => ({ path, hash })) } : {}), verification: 'Workspace and referenced hashes match. These are historical filesystem facts, not fresh shell or external checks.' }
}
export async function validateCheckpoint(root: string, checkpoint: Checkpoint, objective: string): Promise<Checkpoint | undefined> {
  try {
    if (!checkpoint || checkpoint.schemaVersion !== 1 || checkpoint.objective !== objective || !checkpoint.stamp || typeof checkpoint.sourceRunId !== 'string') return undefined
    const controller = controllerFromGlobal({ taskController: JSON.parse(JSON.stringify(checkpoint.controller)) })
    if (!controller || !Array.isArray(checkpoint.reusableIds) || !checkpoint.fileHashes || !checkpoint.evidence) return undefined
    if (checkpoint.reusableIds.some((id) => typeof id !== 'string' || !controller.tasks.some((task) => task.id === id && task.status === 'passed') || !Array.isArray(checkpoint.evidence[id]))) return undefined
    const current = await workspaceStamp(root)
    if (!current.available && !(checkpoint.facts?.length)) return undefined
    const valid = new Set<string>()
    const stageFileHashes: Record<string, Record<string, string>> = {}
    for (const id of current.available && checkpoint.stamp.available ? checkpoint.reusableIds : []) {
      // Legacy checkpoints cannot attribute files to individual stages, so
      // keep their conservative all-referenced-files check.
      const hashes = checkpoint.stageFileHashes?.[id] ?? checkpoint.fileHashes
      if (!hashes || !Object.keys(hashes).length) continue
      if ((await Promise.all(Object.entries(hashes).map(async ([path, hash]) => typeof hash === 'string' && await fileHash(root, path) === hash))).every(Boolean)) {
        valid.add(id); stageFileHashes[id] = hashes
      }
    }
    // A dependent stage must be revalidated when its prerequisite is stale.
    let changed = true
    while (changed) {
      changed = false
      for (const task of controller.tasks) if (valid.has(task.id) && task.dependsOn.some(id => !valid.has(id))) { valid.delete(task.id); changed = true }
    }
    const facts: NonNullable<Checkpoint['facts']> = []
    for (const fact of checkpoint.facts ?? []) {
      const value = object(fact.result)
      if (controller.tasks.some(t => t.id === fact.stageId) && typeof value.path === 'string' && typeof value.hash === 'string' && await fileHash(root, value.path) === value.hash && Buffer.byteLength(JSON.stringify([...facts, fact])) <= 32000) facts.push(fact)
    }
    if (!valid.size && !facts.length) return undefined
    const reusableIds = checkpoint.reusableIds.filter(id => valid.has(id))
    const completedCommands: NonNullable<Checkpoint['completedCommands']> = []
    if (checkpoint.continuationVersion === 2) for (const command of checkpoint.completedCommands ?? []) {
      if (command.exitCode !== 0 || !controller.tasks.some(t => t.id === command.stageId) || !Object.keys(command.scriptHashes ?? {}).length) continue
      if ((await Promise.all(Object.entries(command.scriptHashes).map(async ([path, hash]) => typeof hash === 'string' && await fileHash(root, path) === hash))).every(Boolean)) completedCommands.push(command)
    }
    return { ...checkpoint, facts, stamp: current, reusableIds, ...(checkpoint.continuationVersion === 2 ? { completedCommands } : {}), stageFileHashes: Object.fromEntries(reusableIds.map(id => [id, stageFileHashes[id]!])), fileHashes: Object.assign({}, ...reusableIds.map(id => stageFileHashes[id])), evidence: Object.fromEntries(reusableIds.map(id => [id, checkpoint.evidence[id]!])) }
  } catch { return undefined }
}

export function operationAudit(runtime: PulseRuntime, laneId?: string): JsonValue {
  const operations = [...runtime.state.effects.values()].filter((effect) => effect.kind === 'tool' && (laneId === undefined || effect.ownerLaneId === laneId)).map((effect) => {
    const input = object(effect.input); const args = object(input.arguments)
    const result = effect.outcome?.resultRef ? runtime.state.results.get(effect.outcome.resultRef) : undefined
    const value = object(result?.value)
    return { effectId: effect.id, tool: String(input.name ?? 'unknown'), status: effect.outcome?.status ?? effect.state,
      ...(typeof args.path === 'string' ? { path: args.path } : {}),
      ...(input.name === 'shell.exec' ? { command: String(args.command ?? ''), opaqueSideEffects: true, exitCode: typeof value.code === 'number' ? value.code : null } : {}),
      ...(effect.outcome?.resultRef ? { resultRef: effect.outcome.resultRef } : {}) }
  })
  return { scope: 'Only operations submitted by this Runtime. Git dirty files may predate this task or belong to other processes. Shell effects require reviewing their result; this is not proof of absence of all external changes.', operations }
}
