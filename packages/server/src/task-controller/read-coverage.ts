import { contentHash, type JsonValue, type StepContext } from '@hunterzhu/pulse-runtime'
import { isAbsolute, posix, sep } from 'node:path'
import { workspaceRelativePath } from '../workspace-access.js'

type Results = StepContext<JsonValue>['results']
type ReadReceipts = Pick<Results, 'read'> & {
  meta(ref: string): Pick<NonNullable<ReturnType<Results['meta']>>, 'effectKind'|'privacy'|'outcomeStatus'|'toolName'> & { toolArguments?:unknown } | undefined
}
type FileState = { hash: string; ref: string; ranges: Array<[number, number | null]> }
type ReadWindow = { ref:string; from:number; end:number|null }

export function readProposalLimit(contextTokens?:number, outputTokens=4096) {
  if (!contextTokens || !Number.isFinite(contextTokens)) return
  // The dispatcher may finish several tool waves before returning to the
  // model. Bound the whole proposal, leaving room for tools and history.
  return Math.min(32,Math.max(3,Math.floor((contextTokens-outputTokens-8192)/3072)))
}

export function oversizedReads(proposal:JsonValue|undefined, limit:number) {
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal) || !Array.isArray(proposal.toolCalls)) return false
  return proposal.toolCalls.filter(call=>call && typeof call==='object' && !Array.isArray(call) &&
    (call.name==='fs.read' || call.name==='fs_read')).length>limit
}

/** Reduce review payloads without removing receipts from the work ledger.
 * Keep every different window and outcome, and prefer the caller's explicitly
 * selected stage evidence when an inherited copy is identical. */
export function compactReviewReads(results: Pick<Results, 'meta'>, refs: string[], preferred: ReadonlySet<string> = new Set()) {
  const keyByRef = new Map<string, string>()
  const representatives = new Map<string, string>()
  for (const ref of refs) {
    const meta = results.meta(ref)
    if (meta?.effectKind !== 'tool' || meta.privacy !== 'public' || meta.outcomeStatus !== 'succeeded' ||
        (meta.toolName !== 'fs.read' && meta.toolName !== 'task.evidence')) continue
    if (!meta.hash) continue
    const key = contentHash([meta.toolName, meta.toolName === 'task.evidence' ? meta.toolArguments ?? null : null,
      meta.hash, meta.summary ?? null])
    keyByRef.set(ref, key)
    const existing = representatives.get(key)
    if (!existing || !preferred.has(existing) && preferred.has(ref)) representatives.set(key, ref)
  }
  return refs.filter(ref => {
    const key = keyByRef.get(ref)
    return key === undefined || representatives.get(key) === ref
  })
}

function receiptWindow(v: JsonValue | undefined) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.path !== 'string' ||
      typeof v.hash !== 'string' || !v.hash || typeof v.content !== 'string' ||
      typeof v.offset !== 'number' || !Number.isSafeInteger(v.offset) || v.offset < 0 ||
      (v.nextOffset === null ? v.truncated === true :
       typeof v.nextOffset !== 'number' || v.nextOffset <= v.offset ||
       v.nextOffset !== v.offset + Buffer.byteLength(v.content))) return
  return {path:v.path,hash:v.hash,from:v.offset,end:v.nextOffset as number|null}
}

function fileWindows(results: Pick<Results,'read'>, refs: readonly string[], pathKey = (path: string) => path) {
  const files = new Map<string, FileState>()
  let unavailable = 0
  for (const ref of refs) {
    const v = receiptWindow(results.read(ref))
    if (!v) {
      unavailable++
      continue
    }
    const path = pathKey(v.path)
    const prior = files.get(path)
    const ranges = prior?.hash === v.hash ? prior.ranges : []
    ranges.push([v.from,v.end])
    files.delete(path)
    files.set(path, {hash:v.hash, ref, ranges})
  }
  return {files,unavailable}
}

function completeCover(windows: ReadWindow[]) {
  const sorted = [...windows].sort((a,b)=>a.from-b.from)
  const selected = new Set<string>()
  let offset = 0, i = 0
  while (i < sorted.length) {
    let furthest: ReadWindow | undefined
    while (i < sorted.length && sorted[i]!.from <= offset) {
      const next = sorted[i++]!
      if (next.end === null) { selected.add(next.ref); return selected }
      if (next.end > (furthest?.end ?? offset)) furthest = next
    }
    if (!furthest) return
    selected.add(furthest.ref)
    offset = furthest.end!
  }
}

/** Keep original and current bytes, plus every write/check. Intermediate
 * readbacks of this task's own edits need not compete with final evidence. */
export function compactVersionedReviewReads(results: ReadReceipts, refs: string[], root: string) {
  const paths = new Map<string,{versions:Map<string,ReadWindow[]>; writes:Set<string>; lastWrite?:{hash:string;index:number}}>()
  const ordered = [...new Set(refs)].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))
  const order = new Map(ordered.map((ref,index)=>[ref,index]))
  for (const [index,ref] of ordered.entries()) {
    const meta = results.meta(ref)
    if (meta?.effectKind !== 'tool' || meta.privacy !== 'public' || meta.outcomeStatus !== 'succeeded') continue
    const edit = ['fs.write','fs.overwrite','fs.apply_patch','fs.apply_patches'].includes(meta.toolName ?? '')
    if (!edit && meta.toolName !== 'fs.read') continue
    const value = results.read(ref)
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.path!=='string' || typeof value.hash!=='string') continue
    const path=primaryPath(value.path,root)
    if (!insidePrimary(path)) continue
    const seen=paths.get(path) ?? {versions:new Map<string,ReadWindow[]>(),writes:new Set<string>()}
    paths.set(path,seen)
    if (edit) { seen.writes.add(value.hash); seen.lastWrite={hash:value.hash,index}; continue }
    const read=receiptWindow(value)
    if (!read) continue
    const windows=seen.versions.get(read.hash) ?? []
    windows.push({ref,from:read.from,end:read.end})
    seen.versions.set(read.hash,windows)
  }
  const redundant=new Set<string>()
  for (const {versions,writes,lastWrite} of paths.values()) {
    const original=versions.keys().next().value
    const current=lastWrite && versions.get(lastWrite.hash)
    const confirmed=current && completeCover(current.filter(window=>order.get(window.ref)!>lastWrite!.index))
    for (const [hash,windows] of versions) {
      const selected=hash===lastWrite?.hash ? confirmed : completeCover(windows)
      if (!selected) continue
      if (confirmed && hash!==original && hash!==lastWrite!.hash && writes.has(hash)) {
        for (const window of windows) redundant.add(window.ref)
      } else for (const window of windows) if (!selected.has(window.ref)) redundant.add(window.ref)
    }
  }
  return refs.filter(ref=>!redundant.has(ref))
}

function contiguousEnd(ranges: FileState['ranges']) {
  let end: number | null = 0
  for (const [start,next] of ranges.sort(([a],[b])=>a-b)) {
    if (end === null || start > end) break
    end = next === null ? null : Math.max(next,end)
  }
  return end
}

// Rebuild from the permissions-filtered receipts after compaction. This is a
// navigation aid about past observations, never a current validity verdict.
export function readCoverage(results: Results, primaryRoot?: string) {
  const publicTools = results.list?.().filter(r => r.effectKind === 'tool' && r.privacy === 'public' && r.outcomeStatus === 'succeeded') ?? []
  const reads = publicTools.filter(r=>r.toolName==='fs.read')
  if (!reads.length) return undefined
  const {files,unavailable} = fileWindows(results, reads.slice(-512).map(({ref}) => ref),
    primaryRoot === undefined ? undefined : path => primaryPath(path,primaryRoot))
  let observed = 0
  const gaps: Array<{ref:string;offset:number}> = []
  const recentComplete: Array<{path:string;ref:string}> = []
  for (const [path,f] of files) {
    const end = contiguousEnd(f.ranges)
    if (end === null) {
      observed++
      if (primaryRoot && path.length <= 256 && insidePrimary(path)) recentComplete.push({path,ref:f.ref})
    }
    else gaps.push({ref:f.ref, offset:end})
  }
  const listings = primaryRoot ? publicTools.filter(r=>r.toolName==='fs.list' || r.toolName==='fs.glob').slice(-8) : []
  const pendingSources = primaryRoot && listings.length ? directoryReadEvidence(results,[...listings,...reads.slice(-512)].map(r=>r.ref),primaryRoot,true)
    .filter(selection=>selection.listed>selection.readThroughEOF).slice(-4) : []
  return { version:1, observedThroughEOF:observed, incomplete:gaps.length,
    omittedWindows:Math.max(0,reads.length-512)+unavailable, resume:gaps.slice(-8),
    ...(recentComplete.length ? { recentComplete:recentComplete.slice(-8) } : {}),
    ...(pendingSources.length ? { pendingSources, instruction:'Resume these entries only when needed by the assigned source scope. Check hashes again if input changed.' } : {}),
    lastRead:reads.at(-1)!.ref }
}

const primaryPath = (path: string,root: string) => posix.normalize(workspaceRelativePath(path,[root]).split(sep).join('/'))
const insidePrimary = (path: string) => path !== '.' && path !== '..' && !path.startsWith('../') && !isAbsolute(path) && !posix.isAbsolute(path)

/** Compare native listing membership with public same-version read windows.
 * Listing an entry, hitting it in search or holding a partial page is not
 * full coverage. The caller decides whether the listed scope is required. */
export function directoryReadEvidence(results: ReadReceipts, refs: readonly string[], root: string, navigation = false) {
  const publicRefs = [...new Set(refs)].sort((a,b) => a.localeCompare(b,'en',{numeric:true})).flatMap(ref => {
    const meta = results.meta(ref)
    return meta?.effectKind === 'tool' && meta.privacy === 'public' && meta.outcomeStatus === 'succeeded'
      ? [{ref,tool:meta.toolName,args:meta.toolArguments}] : []
  })
  const key = (path: string) => primaryPath(path,root)
  const readRefs = publicRefs.filter(({tool}) => tool === 'fs.read').map(({ref}) => ref)
  const {files} = fileWindows(results,readRefs.slice(-512),key)
  const complete = new Set([...files.entries()].filter(([,f]) => contiguousEnd(f.ranges) === null).map(([path]) => path))
  const coverage = (listingRef:string,selection:'directory'|'glob',paths:string[]) => {
    const pending = paths.filter(path=>!complete.has(path))
    return { listingRef,selection,listed:paths.length,readThroughEOF:paths.length-pending.length,
      ...(navigation && pending.length ? { unreadOrPartial:pending.filter(path=>path.length<=256).slice(0,8) } : {}) }
  }
  const observations = new Map<string,ReturnType<typeof coverage>>()
  for (const {ref,tool,args} of publicRefs) {
    if (tool !== 'fs.list' && tool !== 'fs.glob') continue
    const listing = results.read(ref)
    if (!listing || typeof listing !== 'object' || Array.isArray(listing)) continue
    if (tool === 'fs.glob') {
      if (!args || typeof args !== 'object' || !('pattern' in args) || typeof args.pattern !== 'string' ||
        ('cursor' in args && args.cursor !== undefined) || listing.nextCursor || listing.truncated !== false ||
        listing.skippedTotal !== 0 || !Array.isArray(listing.matches) || listing.matches.length > 512 || listing.total !== listing.matches.length) continue
      const paths = listing.matches.flatMap(match => match && typeof match === 'object' && !Array.isArray(match) &&
        match.isDirectory === false && typeof match.path === 'string' ? [key(match.path)] : [])
      if (paths.length !== listing.matches.length || new Set(paths).size !== paths.length || !paths.every(insidePrimary)) continue
      observations.set(JSON.stringify(['glob',args.pattern,'path' in args ? args.path : '.', 'includeHidden' in args && args.includeHidden === true]),coverage(ref,'glob',paths))
      continue
    }
    if (typeof listing.path !== 'string' ||
        !Array.isArray(listing.entries) || listing.entries.length > 512 || !listing.entries.every((entry): entry is string =>
          typeof entry === 'string' && entry.length > 0 && !entry.includes('/') && !entry.includes(sep) && entry !== '..' && entry !== '.')) continue
    const path = key(listing.path)
    if (!insidePrimary(path)) continue
    const entries = [...new Set(listing.entries)]
    observations.set(JSON.stringify(['directory',path]),coverage(ref,'directory',entries.map(entry=>posix.join(path,entry))))
  }
  return [...observations.values()].slice(-8)
}

// Partial read reports are progress, not completed deliveries. Only advance on
// new full-file observations from this stage. Never treat history as proof of
// current contents, and never turn a failed operation into a retry.
export function batchReadCheckpoint(results: Results, refs: string[], text: string, previous = 0) {
  if (!/(?:尚未|未完成|还需|仍需|还有|待继续|继续读|尚余|remaining|not yet|still need|incomplete)/i.test(text) ||
      /(?:请(?:你|您)|需要(?:用户|你|您)|等待(?:确认|审批|授权)|无法继续|已阻塞|结果未知|pending approval|need your|cannot continue|blocked by)/i.test(text)) return
  const paths = new Set<string>()
  let hasBatch = false
  let lastRead: string | undefined
  for (const ref of refs.slice(-512)) {
    const meta = results.meta(ref)
    if (!meta || meta.effectKind !== 'tool' || meta.privacy !== 'public' || meta.outcomeStatus !== 'succeeded') return
    if (!/^(?:fs\.(?:glob|list|search|read)|task\.(?:audit|evidence|recall))$/.test(meta.toolName ?? '')) return
    if (meta.toolName === 'fs.glob') {
      const listing = results.read(ref)
      if (listing && typeof listing === 'object' && !Array.isArray(listing) &&
          Array.isArray(listing.matches) && listing.matches.length > 1) hasBatch = true
    }
    if (meta.toolName !== 'fs.read') continue
    const row = results.read(ref)
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.path !== 'string' ||
        typeof row.hash !== 'string' || !row.hash || typeof row.content !== 'string' || row.offset !== 0 ||
        row.truncated === true || row.nextOffset !== null) continue
    paths.add(row.path)
    lastRead = ref
  }
  if ((!hasBatch && paths.size < 2) || paths.size <= previous || !lastRead) return
  return { count: paths.size, lastRead }
}
