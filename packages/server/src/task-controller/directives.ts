// Preserve UTF-16 offsets so source quotes and legacy guards refer to the
// same spans. Only balanced literals are data. The source compiler can bind
// a whole literal as an operand without exposing its contents as instructions.
const pairs = new Map([
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
])
export function literalPayload(text: string) {
  const [literal] = sourceLiterals(text)
  if (literal?.start === 0 && literal.end === text.length && literal.marker.length === 1) return literal.body
}

export type Literal = { start: number; end: number; body: string; marker: string }

function escaped(text: string, offset: number) {
  let p = offset
  while (p && text[p - 1] === '\\') p--
  return (offset - p) % 2 === 1
}

// Match complete delimiter runs, not individual characters inside a longer
// fence. Maintain a stack for nested asymmetric quotation marks. Each opener
// and closer is indexed once, even in a malformed, very long example.
export function sourceLiterals(source: string): Literal[] {
  const ends = new Map<number, number>()
  const stacked = new Map<string, number[]>()
  const singles = new Map<string, number>()
  const fences = new Map<string, { width: number; start: number }[]>()
  const paired = new Set(pairs.values())
  for (let i = 0; i < source.length; i++) {
    const token = source[i]!
    if (token === '\n') singles.delete("'")
    if (!pairs.has(token) && !paired.has(token) && token !== '~') continue
    if (escaped(source, i)) continue
    if (token === '`' || token === '~') {
      const start = i
      while (source[i + 1] === token) i++
      const marker = source.slice(start, i + 1)
      if (token === '~' && marker.length < 3) continue
      if (marker.length >= 3) {
        const pending = fences.get(token) ?? []
        while (pending.length && pending.at(-1)!.width <= marker.length) ends.set(pending.pop()!.start, i + 1)
        pending.push({ width: marker.length, start })
        fences.set(token, pending)
        continue
      }
      const last = singles.get(marker)
      if (last !== undefined) ends.set(last, i + 1)
      singles.set(marker, start)
      continue
    }
    const close = pairs.get(token)
    if (close === token) {
      if (token === "'" && /[a-z]/i.test(source[i - 1] ?? '') && (!singles.has(token) || /[a-z]/i.test(source[i + 1] ?? ''))) continue
      const last = singles.get(token)
      if (last !== undefined) ends.set(last, i + 1)
      singles.set(token, i)
    } else if (close) {
      const stack = stacked.get(close) ?? []
      stack.push(i)
      stacked.set(close, stack)
    } else {
      const start = stacked.get(token)?.pop()
      if (start !== undefined) ends.set(start, i + 1)
    }
  }
  const literals: Literal[] = []
  for (let start = 0; start < source.length; start++) {
    const end = ends.get(start)
    if (!end) continue
    let from = start + 1
    if (source[start] === '`' || source[start] === '~') while (source[from] === source[start]) from++
    let to = end - (from - start)
    if (from - start >= 3) while (to > from && source[to - 1] === source[start]) to--
    literals.push({ start, end, marker: source.slice(start, from), body: source.slice(from, to) })
    start = end - 1
  }
  return literals
}

export function projectSource(source: string, literals: Literal[], render: (literal: Literal) => string | undefined) {
  let start = 0
  const parts: string[] = []
  for (const span of literals) {
    parts.push(source.slice(start, span.start), render(span) ?? ' '.repeat(span.end - span.start))
    start = span.end
  }
  return parts.join('') + source.slice(start)
}

export function directText(source: string): string {
  return projectSource(source, sourceLiterals(source), () => undefined)
}

// Split the original using positions from its literal-free view, never split
// inside the user's examples. Offsets are UTF-16 throughout the task record.
export function* sourceSentences(text: string, visible = directText(text)) {
  let start = 0
  // Test whitespace on the source. A hidden literal looks like whitespace
  // in the projection but still belongs to its preceding directive.
  for (let i = 0; i < visible.length; i++) {
    const char = visible[i]!
    if (!'。！？；\n'.includes(char) && (!'.!?;'.includes(char) || text[i + 1]?.trim())) continue
    const end = i + 1
    yield { start, end, raw: text.slice(start, end), direct: visible.slice(start, end) }
    start = end
  }
  if (start < text.length) yield { start, end: text.length, raw: text.slice(start), direct: visible.slice(start) }
}

export function directQuote(source: string, direct: string, quote: string) {
  let offset = source.indexOf(quote)
  while (offset >= 0) {
    if (direct.slice(offset, offset + quote.length).trim()) return true
    offset = source.indexOf(quote, offset + quote.length)
  }
  return false
}
