import { projectSource, sourceLiterals } from './directives.js'

const holdVerb =
  /(?:取消|撤销|不要|禁止|不得|先别|do not|never|cancel)\s*(?:再|继续)?\s*(?:改动|写入|修改|创建|编辑|删除|生成|更新|write|edit|change|touch|create|delete)?\s*/gi
const genericFile = /^[\w./\\-]+\.[a-zA-Z0-9]+/
export const fileHold =
  /(?:禁止|不要|不许|不能|不得|先别|别)(?:修改|改动|写入|创建|编辑)(?:任何|所有)?文件(?:[，, ]|$)|\b(?:do not|never|don't) (?:modify|write|edit|change) (?:any )?files\b/i
const salutation = /^(?:请|帮我|\s|please\s+)*/i
const destination =
  /^(?:创建|新建|写入|写出|生成|输出到|保存到|(?:create|write|save to)\s+)\s*(?:(?:CLI\s*)?(?:脚本|文件|文档|file|script)\s+)?[`"“]?/i
// Consume the complete dotted operand. The suffix determines how a
// delivery can be read back, never which file the user protected.
const filename = /(?:[\w\p{Script=Han}.@-]+[\\/])*[\w\p{Script=Han}@.-]+\.[a-zA-Z][\w-]*(?:\.[0-9][\w-]*)*\b/gu
function scanPaths(text: string): string[] {
  const prose = text.replace(/(?:创建|写入|生成|修改|新建|保存到|输出到|检查|读取|修复|编辑|更新|查看)(?=[\w\p{Script=Han}])/gu, ' ')
  return [...new Set(Array.from(prose.matchAll(filename), (m) => m[0].replace(/^\.\//, '')))]
}
const negative =
  /^(?:请|先|暂时|本轮|本次|同时|但|但是|并|也|please\s+)*(?:不要|先别|别|不许|不能|禁止|不得|不用|无需|不需要|不可以|不允许|只读|仅分析|do not\b|don't\b|never\b|without\b|no\s|read[- ]only\b)/i
export const explanatory =
  /^(?:请|你|帮我|麻烦|先|可以|能否|一下|\s)*(?:解释|说明如何|讲解|看看.{0,80}(?:问题|正确|如何|合理)|怎么|如何|explain\b|how (?:do|can|would)\b)/i
export const inspection =
  /^(?:仅|只|请|先|只读|\s)*(?:检查|确认|审查|分析|验证|核对|读取|查看|回读|inspect\b|check\b|review\b|verify\b|read\b)/i
export const change =
  /(?:新增|修改|实现|修复|更新|创建|新建|写入|输出到|写出|保存到|生成|接入|编辑|补充|添加|改动|编写|重构|\b(?:implement|modify|fix|update|create|write|save|edit|add|refactor)\b)/i
// A leading condition governs both a concrete command and its abstract
// check. Keep the separator inside the clause for every consumer.
export const optionalClause = /若可用|可选|若有条件|如有条件|条件允许|尽量|如果可以|if available|if possible|optional/i
export function joinConditions(text: string) {
  return text.replace(/(若有条件|如有条件|若可用|条件允许|如果可以|if available|if possible)\s*[,，]/gi, '$1 ')
}
function splitClauses(text: string) {
  const parts = text
    .replace(
      /(?:检查|审查|核对|查看|分析|读取)([^，,；;。\n]{0,64}?)(?:之后|后|并且|并)(?:把结果|将结果)?(?=生成|保存到|输出到|写入|写出|创建)/g,
      '$&,'
    )
    .split(
      /[，,；;。\n]|(?=但(?:不|别)|同时(?:不|别)|并(?:运行|执行|保存|更新|修复|写入|修改)|\b(?:but|and)\s+(?:do not|run|write|save)\b)/i
    )
    .map((s) => s.trim().replace(/^(?:but|and)\s+/i, ''))
    .filter(Boolean)
  const constraints = parts.filter((s) => negative.test(s))
  const actions = parts.filter((s) => !negative.test(s) && !explanatory.test(s))
  return { actions, constraints }
}

export type FileHold = { path: string; quote: string; start: number; end: number }

// A literal may be the operand of a path or command directive. Never
// tokenize its contents as instructions. Use local, collision-free symbols
// for paths so punctuation and spaces survive clause splitting.
function pathView(source: string) {
  const spans = sourceLiterals(source)
  const paths = new Map<string, string>()
  let prefix = 'pulse_operand_'
  while (source.includes(prefix)) prefix += '_'
  const visible = projectSource(source, spans, () => undefined)
  const text = projectSource(source, spans, (span) => {
    if (span.marker.length !== 1 || span.body.includes('\n')) return
    const path = span.body.trim()
    const dot = path.lastIndexOf('.')
    if (dot < 0) {
      // A bare quoted identifier is a candidate only in operand position.
      // Never promote surrounding prose, command snippets, or fenced data.
      const head = source.slice(Math.max(0, span.start - 128), span.start).trimEnd()
      const verb = Array.from(head.matchAll(allChanges)).at(-1)
      if (!path || genericFile.exec(path + '.txt')?.[0] !== path + '.txt' || !verb || !head.endsWith(verb[0])) return
    } else if (dot === path.length - 1 || path.slice(dot + 1).includes(' ')) return
    const symbol = prefix + paths.size + '.txt'
    paths.set(symbol, path)
    return symbol
  })
  const decode = (s: string) => {
    if (!s.includes(prefix)) return s
    const [head, ...slots] = s.split(prefix)
    return (
      head! +
      slots
        .map((slot) => {
          const end = slot.indexOf('.txt') + 4
          const key = prefix + slot.slice(0, end)
          return (paths.get(key) ?? key) + slot.slice(end)
        })
        .join('')
    )
  }
  const references = (clause: string) => {
    // Operands are tokens even when adjacent to a Han character, which
    // would otherwise become part of the filename.
    if (clause.includes(prefix)) clause = clause.replaceAll(prefix, ' ' + prefix)
    return scanPaths(groupPathLists(clause, true)).map(decode)
  }
  return { visible, text, decode, spans, references }
}

// Keep a path opaque until scanning is complete. Scanning decoded prose
// would interpret the final word of a spaced path as a different file.
export function namedPaths(source: string) {
  const view = pathView(source)
  return view.references(view.text)
}

const allChanges = new RegExp(change.source, 'gi')
const firstFilename = new RegExp(filename.source, 'uy')
function pathAt(text: string, offset = 0) {
  firstFilename.lastIndex = offset
  return firstFilename.exec(text)?.[0]
}

function startsInstruction(path: string) {
  // The English directive words in e.g. update.ts are filename stems.
  const stem = path.split('.', 1)[0]!
  if (stem && Array.from(stem).every((c) => c.charCodeAt(0) < 128)) return false
  return inspection.test(path) || change.exec(path)?.index === 0 || negative.test(path)
}

function groupPathLists(text: string, referencesOnly = false) {
  if (![',', '，', '和', '与', '或'].some((c) => text.includes(c))) return text
  const parts = text.split('')
  for (const m of text.matchAll(filename)) {
    // Only split a compact conjunction between two complete filenames.
    // Quoted names were already interned and remain indivisible.
    let start = m.index!
    const end = start + m[0].length
    for (let j = start; j < end; j++) {
      if (text[j] !== '和' && text[j] !== '与' && text[j] !== '或') continue
      const head = text.slice(start, j)
      const width = text.startsWith('或者', j) ? 2 : 1
      if (pathAt(head) === head && pathAt(text, j + width)) {
        // Retain the distinction between alternatives and a conjunction.
        if (text[j] !== '或' || referencesOnly) parts.fill('、', j, j + width)
        start = j + width
      }
    }
    let i = end
    while (text[i] && !text[i]!.trim()) i++
    if (text[i] !== ',' && text[i] !== '，') continue
    let p = i + 1
    while (text[p] && !text[p]!.trim()) p++
    const conjunction = ['and ', 'or ', '或者', '或'].find((word) => text.slice(p, p + word.length).toLowerCase() === word)
    if (conjunction) {
      p += conjunction.length
      while (text[p] && !text[p]!.trim()) p++
    }
    const path = pathAt(text, p)
    if (path && !startsInstruction(path)) parts[i] = '、'
  }
  return parts.join('')
}

export function compileSource(source: string) {
  const { visible, text, decode, spans, references } = pathView(source)
  // Join only adjacent path operands. A comma preceding an instruction
  // remains a clause boundary. Keep the projection the same length.
  const grouped = groupPathLists(text)
  const { actions, constraints } = splitClauses(grouped)
  const holds: FileHold[] = []
  // Both permissions and delivery consume the same ordered operand list.
  // A new predicate ends the list. Do not search the rest of the clause
  // for incidental references (e.g. "read b.ts").
  const list = (input: string, restriction = false, whitespaceSeparated = false) => {
    const items: { path: string; end: number; alternative: boolean }[] = []
    let alternative = false
    let rest = input.trimStart()
    while (rest) {
      let token = pathAt(rest) ?? (restriction ? genericFile.exec(rest)?.[0] : undefined)
      if (token?.includes('或')) {
        const left = token.slice(0, token.indexOf('或'))
        if (left && pathAt(left) === left) token = left
      }
      if (!token) break
      rest = rest.slice(token.length)
      items.push({ path: decode(token), end: input.length - rest.length, alternative })
      const separated = rest.length > rest.trimStart().length
      rest = rest.trimStart()
      const comma = rest.startsWith('、')
      if (comma) rest = rest.slice(1).trimStart()
      const sep = ['和', '与', 'and ', '&', '或者', '或', 'or '].find((x) => rest.slice(0, x.length).toLowerCase() === x)
      if (!comma && !sep && !(whitespaceSeparated && separated && pathAt(rest))) break
      alternative = sep === '或者' || sep === '或' || sep === 'or '
      if (sep) rest = rest.slice(sep.length).trimStart()
      const next = pathAt(rest)
      if (next && startsInstruction(next)) break
    }
    return items
  }
  const holdList = (start: number, from: number) => {
    for (const { path, end } of list(grouped.slice(from), true)) {
      const stop = from + end
      if (!holds.some((h) => h.end === stop && h.path === path))
        holds.push({ path, quote: decode(text.slice(start, stop)), start, end: stop })
    }
  }
  for (const m of text.matchAll(holdVerb)) holdList(m.index!, m.index! + m[0].length)
  let cursor = 0
  for (const clause of constraints) {
    const pos = grouped.indexOf(clause, cursor)
    if (pos < 0) continue
    cursor = pos + clause.length
    const prefix = negative.exec(clause)?.[0] ?? ''
    const body = clause.slice(prefix.length).trimStart()
    const verb = change.exec(body)
    if (verb?.index === 0) holdList(pos, cursor - body.length + verb[0].length)
  }
  const exclusive: string[][] = []
  const filePermissions = new Set<string>()
  const choices: string[][] = []
  const outputs = actions.flatMap((action) => {
    const body = action.replace(salutation, '')
    const only = ['只', '仅', 'only '].find((prefix) => body.toLowerCase().startsWith(prefix))
    const s = only ? body.slice(only.length).replace(salutation, '') : body
    const permission = only && ['允许', 'allow '].find(prefix => s.toLowerCase().startsWith(prefix))
    if (permission) {
      const operation = s.slice(permission.length).trimStart()
      const verb = change.exec(operation)
      if (verb?.index !== 0) return []
      const operands = operation.slice(verb[0].length)
      const paths = list(operands, false, true)
      const end = paths.at(-1)?.end
      if (end !== undefined && !operands.slice(end).trim()) {
        exclusive.push(paths.map(({ path }) => normalizedTarget(path)))
        filePermissions.add(action)
      }
      return []
    }
    // In an object-first directive, the destination is the operand after
    // the write verb, not any filename mentioned in the object.
    const objectFirst = s.startsWith('将') || s.startsWith('把')
    const writeOffset = objectFirst ? s.indexOf('写入') : -1
    if (writeOffset > 1) {
      const before = s.slice(1, writeOffset).trimStart()
      const immediate = before.slice(-16)
      if (s.lastIndexOf('写入') !== writeOffset || s.endsWith('？') || s.endsWith('?') ||
          optionalClause.test(before) || before.endsWith('不') ||
          immediate.split('').some((_, offset) => negative.test(immediate.slice(offset))) ||
          [...before.matchAll(holdVerb)].length) return []
    }
    const operation = writeOffset > 1 ? s.slice(writeOffset) : s
    const target = destination.exec(operation)
    if (!target) return []
    const rest = operation.slice(target[0].length)
    const items = list(rest)
    const found = items.map(({ path }) => path.replace(/^\.\//, ''))
    if (only && found.length) exclusive.push(found)
    if (items.some((item) => item.alternative)) {
      // Consecutive disjunctions share one proof. Do not let a choice
      // discharge a separate mandatory item before or after it.
      const required: string[] = []
      for (let i = 0; i < items.length; ) {
        const start = i++
        while (items[i]?.alternative) i++
        if (i === start + 1) required.push(found[start]!)
        else choices.push(found.slice(start, i))
      }
      return required
    }
    return /(?:或者?|任选|\bor\b)/i.test(rest.slice(items.at(-1)?.end ?? 0)) ? [] : found
  })

  const quoted =
    /(?:运行|执行|跑一下|跑|\b(?:run|execute)\s+)\s*`((?:node\s+--test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck)|(?:npx\s+)?vitest|pytest)(?:\s+[\w./=:@-]+)*)`/gi
  // Only expose a literal to the command parser when an external verb
  // binds the entire span. A verb inside the sample cannot bind itself.
  const commandText = projectSource(source, spans, (span) => {
    if (span.marker !== '`') return
    const prefix = visible.slice(Math.max(0, span.start - 128), span.start)
    const literal = source.slice(span.start, span.end)
    const [match] = (prefix + literal).matchAll(quoted)
    if (match && match.index! < prefix.length && match[1] === span.body) return literal
    return
  })
  const commandContext = (s: string) => s.replace(quoted, '').replace(filename, '')
  const mandatoryActions = (input: string) =>
    splitClauses(joinConditions(input)).actions.filter((s) => !optionalClause.test(commandContext(s)))
  const commands = mandatoryActions(commandText).flatMap((s) => {
    if (/或者?|任选|如有|可选|\b(?:or|optional|if available)\b/i.test(commandContext(s))) return []
    const exact = Array.from(s.matchAll(quoted), (m) => m[1]!.replace(/\s+/g, ' '))
    return [
      ...exact,
      ...Array.from(
        s
          .replace(quoted, '')
          .matchAll(
            /(?:运行|执行|跑一下|跑|\b(?:run|execute)\s+)\s*`?((?:node\s+--test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck)|(?:npx\s+)?vitest(?:\s+run)?|pytest)(?:\s+[\w./-]+\.[\w.-]+)?)(?=[`\s。！.，,;；]|$)/gi
          ),
        (m) => m[1]!.replace(/\s+/g, ' ')
      ),
    ]
  })

  const operands = [...new Set([...references(text), ...outputs, ...choices.flat(), ...holds.map((h) => h.path)])]
  const taskActions = actions.filter(action => !filePermissions.has(action))
  const writePaths = taskActions.flatMap((s) =>
    change.test(s) && !/^(?:阅读|读取|查看|检查|核查|分析|read\b|inspect\b|review\b)/i.test(s) ? references(s) : []
  )
  const readonlyInputs = constraints.filter((c) => /只读|read[- ]only/i.test(c)).flatMap(references)
  return {
    source,
    visible,
    text,
    operands,
    holds,
    exclusive,
    choices,
    outputs,
    commands,
    writePaths,
    readonlyInputs,
    // The parser consumes only this view. Decoded strings are for
    // receipt matching and display, never for deriving new directives.
    syntax: { actions:taskActions, constraints: [...constraints, ...filePermissions], mandatory: mandatoryActions(text) },
    actions: taskActions.map(decode),
    constraints: [...constraints, ...filePermissions].map(decode),
  }
}
export function directiveText(source: string) {
  return pathView(source).text
}
export function intentClauses(source: string) {
  return splitClauses(groupPathLists(directiveText(source)))
}
export function directiveSyntax(source: string) {
  const text = directiveText(source)
  return { text, ...splitClauses(groupPathLists(text)) }
}

export function normalizedTarget(path: string) {
  return path
    .normalize('NFC')
    .replaceAll('\\', '/')
    .split('/')
    .filter((p) => p && p !== '.')
    .join('/')
}

export function sameOrNestedPath(path: string, target: string) {
  const parts = normalizedTarget(target).toLowerCase()
  const root = normalizedTarget(path).toLowerCase()
  return !!root && ('/' + parts + '/').includes('/' + root + '/')
}
