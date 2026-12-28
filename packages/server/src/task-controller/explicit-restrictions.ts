import { directText } from './directives.js'
import { disjointPaths, fileTargets, releasedGuard, type IntentBoundary } from './intent.js'
import { calculationDecision } from './computation-policy.js'
import type { JsonValue } from '@hunterzhu/pulse-runtime'
import { isAbsolute } from 'node:path'

import { compileSource, fileHold, normalizedTarget } from './source-contract.js'
import { workspaceRelativePath } from '../workspace-access.js'
// A release retires one source span only, never a subsequent restriction.
export function filePolicy(request: string, boundary?: IntentBoundary, workspaceRoots: readonly string[] = []) {
  const source = compileSource(request)
  let text = source.text
  const barred: string[] = []
  for (const hold of [...source.holds].sort((a, b) => b.start - a.start)) {
    if (releasedGuard(boundary, request, 'write', hold.quote, hold.path))
      text = text.slice(0, hold.start) + ' '.repeat(hold.end - hold.start) + text.slice(hold.end)
    else barred.push(hold.path)
  }
  if (boundary?.intent.decisions.some((d) => d.released)) {
    text = text
      .split(/([。！？;；\n])/)
      .map((part) =>
        part.replace(fileHold, (match) => (releasedGuard(boundary, request, 'write', match.trim().replace(/[,，]$/, '')) ? '' : match))
      )
      .join('')
  }
  const relativePath = (path: string) => workspaceRelativePath(path, workspaceRoots)
  const protectedPaths = [...barred, ...source.readonlyInputs].map(relativePath)
  const identity = (path: string) => {
    const relative = relativePath(path)
    return (workspaceRoots.length && isAbsolute(relative) ? '/' : '') + normalizedTarget(relative)
  }
  const allowlists = source.exclusive.map(paths => paths.map(identity))
  const explicitlyLists = (target: string) =>
    allowlists.length > 0 && allowlists.every(paths => paths.includes(identity(target)))
  const allows = (target: string, subtree = false) =>
    protectedPaths.every((p) => disjointPaths(p, relativePath(target), subtree)) &&
    (!allowlists.length || explicitlyLists(target))
  return { text, allows, explicitlyLists, restricted: !!(protectedPaths.length || allowlists.length), source }
}

/** Resolve an explicitly window-scoped request before proposing a display capture.
 * This is a parameter diagnostic, never an approval or a target selector. */
export function assertWindowObservationScope(request: string, name: string, input: JsonValue): void {
  if (name !== 'computer.observe') return
  const text = directText(request)
  if (!/(?:窗口|\bwindows?\b)/i.test(text) || /(?:全屏|整屏|整个屏幕|\b(?:entire|whole|full)[ -](?:screen|display)\b)/i.test(text))
    return
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  if (typeof args.windowId === 'string' && args.windowId.trim()) return
  const message =
    'This request names a window. Missing windowId would capture the selected target or entire display. Enumerate computer.windows and supply the matching windowId for read-only capture; do not select or activate a window unless authorized. If no matching window exists, report the blocker.'
  throw Object.assign(new Error(`INVALID_TOOL_INPUT: ${message}`), {
    code: 'INVALID_TOOL_INPUT',
    retryable: false,
    details: { tool: name, diagnostics: [{ path: 'windowId', constraint: 'explicit window observation target', message }] },
  })
}

/** Only direct prohibitions in the caller-owned request. Never scan tool/file evidence. */
export function assertExplicitToolRestriction(request: string, name: string, input: JsonValue, boundary?: IntentBoundary, workspaceRoots?: readonly string[]): void {
  const interactiveInput = name === 'shell.stdin'
  if (name === 'shell.start' || interactiveInput) name = 'shell.exec'
  // Quoted/code examples are data; this deliberately does not interpret them as policy.
  const policy = filePolicy(request, boundary, workspaceRoots)
  const text = policy.text
  const clauses = text.split(/[。！？;；\n]/).flatMap((s) => {
    const start = s.search(/不要|不得|禁止|不能|不可以|不许|先别|别再|别跑|别动|\b(?:do not|don't|never)\b/i)
    if (start < 0) return []
    const negative = s.slice(start).split(/(?:但是|不过|然而|然后|随后|但允许|但可以|请|\b(?:but|then|instead|unless|except)\b)/i)[0]!
    // Conditional exceptions require contextual review, not a blanket prohibition.
    return /除.+(?:外|以外)|仅可|except|unless/i.test(s) ? [] : [negative]
  })
  const denied = (pattern: RegExp, scope?: 'write' | 'shell') =>
    clauses.some((s) => {
      const found = s.match(pattern)
      return found && !(scope && releasedGuard(boundary, request, scope, found[0].trim().replace(/[,，]$/, '')))
    })
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const command =
    String(args.command ?? (interactiveInput ? 'sh' : ''))
      .replaceAll('\\', '/')
      .split('/')
      .at(-1)
      ?.toLowerCase() ?? ''
  let reason: string | undefined
  if (name === 'data.aggregate' && calculationDecision(request) === 'stop') reason = 'Data processing is explicitly prohibited.'
  if (
    name === 'shell.exec' &&
    denied(
      /(?:不可以|禁止|不许|不要|不能|不得|先别|别再|别)\s*(?:跑|使用|调用|运行|执行)\s*(?:任何)?\s*(?:命令行|命令|shell|终端)/i,
      'shell'
    )
  )
    reason = 'Command execution is explicitly prohibited.'
  if (
    name === 'shell.exec' &&
    denied(
      /(?:禁止|不要|不许|不能|不得|先别|别)\s*(?:跑|运行|执行)(?:任何)?测试|\b(?:do not|never|don't) (?:run|execute) (?:any )?tests?\b/i
    )
  ) {
    const argv = Array.isArray(args.args) ? args.args.map(String) : []
    if (
      interactiveInput ||
      /^(?:vitest|jest|pytest)$/.test(command) ||
      argv.some((a) => /^(?:test|--test|vitest|jest|pytest|unittest)$/.test(a))
    )
      reason = 'Running tests is explicitly prohibited.'
  }
  if (
    /^(?:fs\.(?:write|overwrite|move|apply_patch(?:es)?|stage)|plan\.write|docx\.write|pptx\.write|spreadsheet\.xlsx\.write)$/.test(
      name
    )
  ) {
    if (denied(fileHold, 'write')) reason = 'File changes are explicitly prohibited.'
    const targets = fileTargets(name, args)
    if ((policy.restricted && !targets.length) || targets.some((t) => !policy.allows(t, name === 'fs.move')))
      reason = 'This target was withdrawn or restricted by the user.'
    const config = /(?:^|[\\/])(?:\.env(?:\..*)?|[^\\/]*(?:config|settings|配置)[^\\/]*|(?:package|tsconfig)\.json)$/i
    if (
      denied(/(?:动|修改|改动|编辑|写入)(?:任何|其他|项目)?配置|(?:modify|edit|change|touch) (?:the )?config/i) &&
      (!targets.length || targets.some((path) => config.test(path)))
    )
      reason = 'Configuration edits are explicitly prohibited.'
  }
  if (
    name === 'shell.exec' &&
    denied(
      /(?:不要|不得|禁止|不能)(?:运行|执行|调用)(?:任何)?(?:命令|shell)|\b(?:do not|don't|never)\s+(?:run|execute)\s+(?:any\s+)?(?:shell\s+)?commands?\b/i,
      'shell'
    )
  )
    reason = 'Command execution is explicitly prohibited.'
  if (
    name === 'shell.exec' &&
    denied(/(?:执行|运行)(?:系统)?脚本|\b(?:run|execute)\s+(?:system\s+)?scripts?\b/i) &&
    (/^(?:env|command|sudo|xcrun|osascript|powershell(?:\.exe)?|pwsh(?:\.exe)?|cmd(?:\.exe)?|bash|zsh|sh|fish|python[\d.]*|node(?:\.exe)?|ruby|perl|wscript(?:\.exe)?|cscript(?:\.exe)?)$/.test(
      command
    ) ||
      /\.(?:sh|command|ps1|vbs|js|mjs|cjs|py|rb|pl)$/i.test(command))
  )
    reason = 'Script execution is explicitly prohibited.'
  if (name === 'shell.exec' && denied(/安装(?:软件|工具)|\binstall\s+(?:software|tools?|packages?)\b/i)) {
    // An arbitrary interpreter input has no bounded argv we can verify against
    // an explicit no-install constraint. Prefer the existing exact argv tool.
    if (interactiveInput) reason = 'Interactive input cannot establish the explicit no-install boundary; use a bounded command.'
    const argv = Array.isArray(args.args) ? args.args.map(String) : []
    if (
      /^(?:brew|apt|apt-get|yum|dnf|pip[\d.]*|npm|pnpm|yarn|bun|uv|cargo|winget|choco|npx|uvx)$/.test(command) &&
      (argv.some((a) => /^(?:install|add|i|dlx|x|tool)$/.test(a)) || /^(?:npx|uvx)$/.test(command))
    )
      reason = 'Software installation is explicitly prohibited.'
  }
  if (/^(?:computer|browser)\.act$/.test(name)) {
    const action = args.action && typeof args.action === 'object' && !Array.isArray(args.action) ? args.action : {}
    const clicks = ['click', 'drag'].includes(String(action.type)) || (action.type === 'element' && action.operation === 'click')
    const types = ['type', 'key'].includes(String(action.type)) || (action.type === 'element' && action.operation !== 'click')
    if (denied(/交互|\binteract\b/i) || (clicks && denied(/点击|\bclick\b/i)) || (types && denied(/键入|输入|\btype\b/i)))
      reason = 'This UI interaction is explicitly prohibited; read-only observations remain available.'
  }
  if (
    name === 'computer.selectWindow' &&
    denied(
      /(?:切换|置前|选择)(?:任何|其他)?(?:窗口|应用)|\b(?:switch|focus|select)\s+(?:(?:any|other)\s+)?(?:windows?|apps?|applications?)\b/i
    )
  )
    reason = 'Window selection is explicitly prohibited.'
  if (reason)
    throw Object.assign(new Error(`USER_TOOL_RESTRICTION: ${reason} Choose an allowed method or report the authorization blocker.`), {
      code: 'USER_TOOL_RESTRICTION',
      retryable: false,
    })
}
