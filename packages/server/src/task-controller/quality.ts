import {checkAttempt,checkMatches,executionArgs,testCommand,invalidTestReport,testRunProven} from './coverage.js'
import type { JsonValue, StepContext } from '@hunterzhu/pulse-runtime'
import { inPlaceChanges } from './inplace-evidence.js'
import { copyChanges } from './copy-evidence.js'
import type { Checkpoint } from './checkpoint.js'
import type { EvidenceRequirement } from './contract.js'
import { namedPaths } from './source-contract.js'
import { workspaceRelativePath } from '../workspace-access.js'

type Context = Pick<StepContext<JsonValue>, 'results'>
type Row = Record<string, JsonValue>
function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}
const normalized = (path: string) => path.replace(/^\.\//, '')
const readers: Record<string, string> = { docx: 'docx.read', pptx: 'pptx.read', xlsx: 'spreadsheet.inspect', pdf: 'pdf.read' }
const textual = /\.(?:[cm]?[jt]sx?|py|go|rs|cpp|java|css|html|json|md|txt|csv|ya?ml|toml)$/i
export type EvidenceCoverage = {
  browserObservation?:string
  paths: Map<string, { hash: string; reader: string; content: string; next: number | null; slide?: number; sheets?: string[]; refs: string[] }>
  checks: Array<{ ref: string; argv: string[]; success: boolean; tests: boolean; log: string; inputs: string[] }>
  sourceLines?: Map<string, { hash: string; ranges: Array<[number, number]> }>
}
export interface QualityAssessment { status: 'not_met' | 'unverifiable'; reason: string }

/** Only settled receipts can establish facts. Do not infer execution from the candidate or planner. */
export function evidenceCoverage(ctx: Context, refs: string[], output: (ref: string) => string[], prior?: Checkpoint, sourceRoots?: readonly string[]): EvidenceCoverage {
  const launched = new Map<string, Row>()
  const paths: EvidenceCoverage['paths'] = new Map(), checks: EvidenceCoverage['checks'] = []
  const sourceLines: NonNullable<EvidenceCoverage['sourceLines']> | undefined = sourceRoots && new Map()
  const sourcePath = (path: string) => normalized(workspaceRelativePath(path, sourceRoots ?? [])).replaceAll('\\', '/')
  let browserObservation:string|undefined
  const ordered = [...new Set(refs)].sort((a,b) => Number(a.match(/\d+$/)?.[0]) - Number(b.match(/\d+$/)?.[0]))
  for (const ref of ordered) {
    const meta = ctx.results.meta(ref)
    if (meta?.effectKind !== 'tool') continue
    const value = row(ctx.results.read(ref) ?? ctx.results.summary(ref))
    const args = row(meta.toolArguments)
    // Only the Host's revalidated recall can bridge a prior write. It can
    // never supply a current test, or stand in for a new complete read.
    if (prior?.originScope && meta.toolName === 'task.recall' && meta.outcomeStatus === 'succeeded'
        && value.valid === true && value.sourceRunId === prior.sourceRunId && Array.isArray(value.facts)) {
      for (const raw of value.facts) {
        const fact = row(raw), file = row(fact.result)
        if (!['fs.write','fs.apply_patch','fs.apply_patches'].includes(String(fact.tool)) ||
            typeof file.path !== 'string' || !textual.test(file.path) || typeof file.hash !== 'string' ||
            !prior.facts?.some(f => f.stageId === fact.stageId && f.sourceRef === fact.sourceRef && f.tool === fact.tool &&
              row(f.result).path === file.path && row(f.result).hash === file.hash)) continue
        const key = normalized(file.path)
        if (!paths.has(key)) paths.set(key,{hash:file.hash,reader:'fs.read',content:'',next:0,refs:[ref]})
      }
    }
    if(meta.toolName==='browser.observe' && meta.outcomeStatus==='succeeded' && Object.keys(value).length)browserObservation=ref
    if (meta.toolName === 'shell.start' && meta.outcomeStatus === 'succeeded' && typeof value.processId === 'string') launched.set(value.processId, args)
    if (['shell.exec','shell.poll'].includes(meta.toolName ?? '')) {
      if (meta.toolName === 'shell.poll' && value.status !== 'exited') continue
      const completed = meta.toolName === 'shell.poll' ? row(value.result) : value
      if(meta.toolName==='shell.exec' && meta.outcomeStatus==='succeeded'){
        for(const edit of inPlaceChanges(completed)){
          const current=paths.get(normalized(edit.path))
          if(current?.reader!=='fs.read'||current.hash!==edit.beforeHash)continue
          // Refresh exactly the observed preimage. The mutation invalidates
          // earlier tests and still requires a fresh, complete readback.
          checks.length=0
          browserObservation=undefined
          paths.set(normalized(edit.path),{hash:edit.hash,reader:'fs.read',content:'',next:0,refs:[ref]})
        }
      }
      const invocation = meta.toolName === 'shell.poll' ? launched.get(String(value.processId)) ?? row(completed.checkReceipt) : args
      if (typeof invocation.command === 'string' && Array.isArray(invocation.args) && invocation.args.every(a => typeof a === 'string')) {
        const argv = [invocation.command.split(/[\\/]/).at(-1)!.replace(/\.(?:exe|cmd)$/i,''), ...invocation.args as string[]]
        const log = [completed.stdout, completed.stderr, value.output].filter(x => typeof x === 'string').join('\n')
        const invalidReport = invalidTestReport(log)
        const receipt = row(completed.checkReceipt)
        const tests = testCommand(argv)
        const codes = [meta.toolExitCode, completed.code, completed.exitCode].filter(c => c !== undefined)
        const success = meta.outcomeStatus === 'succeeded' && codes.length > 0 && codes.every(c => c === 0)
          && !completed.timedOut && executionArgs(argv) && !completed.cancelled && !completed.canceled && !completed.aborted && !completed.truncated && !completed.signal && !invalidReport && (!tests || !!log.trim()) && receipt.stable !== false && !receipt.definitionChanged
        if (checkAttempt('browser', argv)) browserObservation = undefined
        const inputs = Array.isArray(receipt.readInputs) ? receipt.readInputs.filter((p): p is string => typeof p === 'string') : []
        checks.push({ ref, argv, success, tests, inputs, log: log.slice(-16384) })
      }
    }
    if (meta.outcomeStatus !== 'succeeded') continue
    if (sourceLines && meta.toolName === 'fs.read' && meta.privacy === 'public' &&
        typeof value.path === 'string' && typeof value.hash === 'string' && typeof value.content === 'string') {
      const first = value.offset === 0 ? 1 : args.startLine
      if (typeof first === 'number' && Number.isSafeInteger(first) && first > 0) {
        const name = sourcePath(value.path)
        const last = first + value.content.split('\n').length - 1 -
          Number(value.content.endsWith('\n') || value.nextOffset !== null || !value.content)
        const previous = sourceLines.get(name)
        const ranges = previous?.hash === value.hash ? previous.ranges : []
        if (last >= first) ranges.push([first, last])
        sourceLines.set(name, { hash:value.hash, ranges })
      }
    }
    for (const path of output(ref)) {
      sourceLines?.delete(sourcePath(path))
      const reader = textual.test(path) ? 'fs.read' : readers[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? ''
      const hash = typeof value.hash === 'string' ? value.hash : copyChanges(value).find(entry => entry.path === path)?.hash ?? ''
      if (!hash || paths.get(normalized(path))?.hash !== hash) {
        // A successful baseline cannot prove a later edit. Documentation-only
        // changes leave the executable checks intact.
        if (/\.(?:[cm]?[jt]sx?|py|go|rs|cpp|java|css|html|json|toml)$/i.test(path)) { checks.length = 0; browserObservation=undefined }
        paths.set(normalized(path), { hash, reader, content: '', next: 0, refs: [] })
      }
    }
    if (typeof value.path !== 'string') continue
    const entry = paths.get(normalized(value.path))
    if (!entry || entry.reader !== meta.toolName || entry.next === null || !entry.hash || value.hash !== entry.hash) continue
    if (entry.reader === 'fs.read') {
      if (typeof value.content !== 'string' || value.offset !== entry.next) continue
      const next = value.nextOffset
      if (!(next === null && value.truncated !== true || typeof next === 'number' && next > entry.next)) continue
      entry.next = next
      entry.content += value.content
    } else if (entry.reader === 'pptx.read') {
      const slide = entry.slide ?? 1
      if (value.startSlide !== slide || (args.offset ?? 0) !== entry.next) continue
      if (value.nextSlide === null && value.truncated === false) entry.next = null
      else {
        if (typeof value.nextSlide !== 'number' || typeof value.nextOffset !== 'number' ||
            value.nextSlide < slide || value.nextSlide === slide && value.nextOffset <= entry.next) continue
        entry.slide = value.nextSlide
        entry.next = value.nextOffset
      }
    } else if (entry.reader === 'spreadsheet.inspect') {
      if (value.truncated !== false || !Array.isArray(value.worksheets)) continue
      if (!entry.sheets) {
        if (args.sheet || !value.sheetCount || value.worksheets.length !== value.sheetCount) continue
        const names = value.worksheets.map(s => row(s).name)
        if (!names.every((name): name is string => typeof name === 'string')) continue
        entry.sheets = names
      } else {
        const sheet = row(value.worksheets[0])
        if (sheet.name !== args.sheet || !Array.isArray(sheet.preview) || sheet.preview.length !== sheet.rowCount || (args.startRow ?? 1) !== 1) continue
        entry.sheets = entry.sheets.filter(name => name !== sheet.name)
        if (!entry.sheets.length) entry.next = null
      }
    } else {
      if (value.truncated !== false) continue
      entry.next = null
    }
    entry.refs.push(ref)
  }
  return { paths, checks, ...(browserObservation?{browserObservation}:{}), ...(sourceLines ? {sourceLines} : {}) }
}

/** Literal local references only. An unobserved line or a citation to the
 * report itself cannot witness an external source location. */
function checkLocations(text: string, output: string, facts: EvidenceCoverage) {
  let found = false
  const candidates = new Set(namedPaths(text).map(operand => {
    // The path tokenizer preserves a quoted operand whole. In an inline
    // citation its trailing :line is the locator, not part of the filename.
    const colon = operand.lastIndexOf(':')
    return colon > 0 && colon + 1 < operand.length && '0123456789'.includes(operand[colon+1]!) ? operand.slice(0,colon) : operand
  }))
  if (candidates.size > 256) return 'The source-location list exceeds the verification bound.'
  for (const name of candidates) {
    const path = normalized(name).replaceAll('\\','/')
    const marker = name + ':'
    let index = text.indexOf(marker)
    while (index >= 0) {
      const from = index + marker.length
      const pathStart = text.slice(index-2,index) === './' ? index-2 : index
      const previous = text[pathStart-1] ?? ''
      index = text.indexOf(marker, from)
      if (previous && (previous.toUpperCase() !== previous.toLowerCase() || '0123456789_-/\\.'.includes(previous))) continue
      let end = from
      while (end < text.length && '0123456789'.includes(text[end]!)) end++
      if (end === from) continue
      const line = Number(text.slice(from,end))
      found = true
      if (path === output || !Number.isSafeInteger(line) ||
          !facts.sourceLines?.get(path)?.ranges.some(([first,last]) => first <= line && line <= last))
        return 'Read the exact cited source location ' + path + ':' + line + ' before accepting ' + output + '.'
    }
  }
  if (!found) return 'Add the required file:line locations to ' + output + ' using actual source reads.'
}

export function readbackBatch(coverage: EvidenceCoverage, tools: readonly string[], objective: string) {
  if (/(?:不要|不得|禁止|别|不允许|do not|don't|never).{0,24}(?:读|检查|查看|\bread\b|inspect)/i.test(objective)) return []
  return [...coverage.paths].flatMap(([path, file]) => {
    if (!file.hash || !file.reader || file.next === null || !tools.includes(file.reader)) return []
    const args: Row = file.reader === 'fs.read' ? { path, offset: file.next, maxBytes: 8192 } : { path }
    if (file.slide) Object.assign(args, { startSlide: file.slide, offset: file.next })
    if (file.sheets?.length) Object.assign(args, { sheet: file.sheets[0], maxRows: 100, maxColumns: 50 })
    if (file.reader === 'docx.read') args.maxChars = 50000
    return [{ name: file.reader, arguments: args }]
  })
}

export function verifyRequirement(req: EvidenceRequirement, facts: EvidenceCoverage, frozen: boolean): QualityAssessment | undefined {
  const missing = (reason: string): QualityAssessment => ({ status: 'unverifiable', reason: 'EVIDENCE_REQUIRED: ' + reason })
  const chosen: string[] = []
  for (const group of req.choices ?? []) {
    const committed = group.filter(path => facts.paths.has(path))
    if (!committed.length) return missing('No committed delivery from the allowed alternatives: ' + group.join(', '))
    chosen.push(...committed)
  }
  for (const path of [...req.outputs,...chosen]) {
    const file = facts.paths.get(path)
    if (!file) return missing('No committed write to ' + path)
    if (file.reader && (!file.hash || file.next !== null)) return missing('Read the current delivery at ' + path + ' and check its contents.')
    if (req.sourceLocations) {
      const gap = checkLocations(file.content,path,facts)
      if (gap) return missing(gap)
    }
  }
  for(const kind of req.requiredChecks??[]){
    if(kind==='browser'&&facts.browserObservation)continue
    const latest=facts.checks.findLast(c=>checkAttempt(kind,c.argv))
    if(!latest?.success || !checkMatches(kind,latest.argv,latest.log))return missing('Missing current required check: '+kind)
  }
  for (const command of req.commands) {
    const tokens = command.split(/\s+/)
    const found = facts.checks.findLast(c => c.argv.length === tokens.length && tokens.every((t,i) => t === c.argv[i]))
    if (!found?.success) return missing('No current successful execution of ' + command)
  }
  if (req.behavior === 'tests') {
    const latest = facts.checks.findLast(c => c.tests)
    if (!latest?.success || !testRunProven(latest.argv,latest.log)) return missing('Run the requested test suite and retain the result.')
  }
  if (req.behavior === 'cli-rejection' && !frozen) {
    const entry = req.paths.find(p => /\.(?:[cm]?[jt]s|py)$/i.test(p))
    const targeted = facts.checks.findLast(c => c.tests &&
      (!entry || c.inputs.includes(entry) || c.log.includes(entry)) &&
      /(?:invalid|unknown|malformed|reject|bad (?:option|arg)|无效|拒绝|错误参数|非法)/i.test(c.log))
    const current = targeted && facts.checks.findLast(c => c.argv.length === targeted.argv.length && c.argv.every((arg,i)=>arg===targeted.argv[i]))
    if (!targeted?.success || current !== targeted) return missing('Verify rejection of invalid arguments through the requested CLI entry point.')
  }
  if (req.literal !== undefined) {
    const path = req.outputs[0] ?? chosen[0] ?? req.paths[0] ?? (facts.paths.size === 1 ? [...facts.paths.keys()][0] : undefined)
    const file = path && facts.paths.get(path)
    if (!file || file.reader !== 'fs.read' || file.next !== null) return missing('Read the complete current text of ' + (path ?? 'the requested file'))
    if (file.content.replace(/\r?\n$/,'') !== req.literal)
      return { status: 'not_met', reason: 'CONTENT_MISMATCH: ' + path + ' differs from the required literal. Repair the content, then verify it again.' }
  }
  return undefined
}
