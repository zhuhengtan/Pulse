import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import {
  DEFAULT_IGNORED_DIRS,
  globToRegExp,
  isPathIgnored,
  parseGitignore,
  within,
  type GlobMatch,
  type SearchMatch,
} from './security.js'

type Query = {
  path: string
  cursor?: string | undefined
  include?: string | undefined
  exclude?: string | undefined
  limit?: number | undefined
  contextLines?: number | undefined
  includeHidden?: boolean | undefined
} & ({ query: string } | { pattern: string })
type Frame = { path: string; offset: number; line: number; version: string; ignoreHash?: string }
type Position = { key: string; expires: number; stack: Frame[]; visited: number; skipped: number; depth: boolean }
function stale(): never {
  throw Object.assign(new Error('Search cursor expired or scope changed. Restart without cursor.'), {
    code: 'SEARCH_CURSOR_INVALID',
  })
}

export async function boundedText(root: string, path: string, bytes = 1_000_000) {
  const abs = await within(root, path)
  if (abs !== resolve(root, path)) return
  const info = await lstat(abs)
  if (!info.isFile() || info.size > bytes) return
  const handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const st = await handle.stat()
    if (st.ino !== info.ino || st.dev !== info.dev || st.size > bytes || !st.isFile()) return
    const data = Buffer.alloc(st.size)
    const { bytesRead } = await handle.read(data, 0, st.size, 0)
    if (bytesRead !== st.size || data.includes(0) || (await handle.stat()).ctimeMs !== st.ctimeMs) return
    return data.toString('utf8')
  } finally {
    await handle.close()
  }
}

async function stamp(root: string, path: string) {
  const file = await within(root, path)
  if (file !== resolve(root, path)) throw Error('PATH_OUTSIDE_WORKSPACE')
  const info = await lstat(file, { bigint: true })
  return { info, version: [info.dev, info.ino, info.ctimeNs, info.size].join('-') }
}
async function ignore(root: string, dir: string) {
  const folders = dir === '.' ? [] : dir.split('/')
  const rules = []
  for (let i = 0; i <= folders.length; i++) {
    const base = i ? folders.slice(0, i).join('/') + '/' : ''
    const text = await boundedText(root, base + '.gitignore').catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
      return ''
    })
    if (text === undefined) throw Error('UNREADABLE_IGNORE_RULES')
    for (const rule of parseGitignore(text)) rules.push({ ...rule, base })
  }
  return rules
}

// One registry per run. Cursors store only traversal coordinates, never result bodies.
export class WorkspacePages {
  private readonly positions = new Map<string, Position>()
  // Continue only an empty visit-limited traversal. Never consume a result
  // which the caller cannot see or reuse a cursor across authorization scopes.
  async findPage(root: string, q: Query, scope: string, signal?: AbortSignal) {
    let page = await this.page(root, q, scope, signal)
    for (let i = 0; i < 2 && page.reason === 'visited' && page.nextCursor && !page.matches.length && !page.entries.length; i++) {
      const next = await this.page(root, { ...q, cursor: page.nextCursor }, scope, signal)
      page = { ...next, visited: page.visited + next.visited, skipped: page.skipped + next.skipped }
    }
    return page
  }
  async page(root: string, q: Query, scope: string, signal?: AbortSignal) {
    const { cursor, ...params } = q
    const key = JSON.stringify([root, scope, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))])
    const file = 'query' in q
    const limit = file ? 100 : Math.min(1000, Math.max(1, q.limit ?? 200))
    const include = file ? (q.include ? globToRegExp(q.include) : null) : globToRegExp(q.pattern)
    const exclude = q.exclude ? globToRegExp(q.exclude) : null
    const needle = file ? q.query.toLowerCase() : ''
    const start =
      relative(root, await within(root, q.path))
        .split(sep)
        .join('/') || '.'
    const frame = async (path: string): Promise<Frame> => ({
      path,
      line: 0,
      offset: 0,
      version: (await stamp(root, path)).version,
    })
    const current = cursor ? this.positions.get(cursor) : undefined
    if (cursor && (!current || current.key !== key || current.expires < Date.now())) stale()
    const state: Position = current
      ? structuredClone(current)
      : { key, stack: [await frame(start)], visited: 0, skipped: 0, depth: false, expires: 0 }
    const stack = state.stack
    const listing = new Map<string, Awaited<ReturnType<typeof readEntries>>>()
    async function readEntries(dir: string) {
      return (await readdir(resolve(root, dir), { withFileTypes: true })).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )
    }
    if (cursor)
      for (const f of stack) if ((await stamp(root, f.path).catch(() => stale())).version !== f.version) stale()
    const ruleCache = new Map<string, Awaited<ReturnType<typeof ignore>>>()
    async function checkIgnore(f: Frame) {
      const rules = ruleCache.get(f.path) ?? (await ignore(root, f.path))
      ruleCache.set(f.path, rules)
      const hash = createHash('sha256')
        .update(JSON.stringify(rules.map((r) => [r.base, r.pattern.source, r.negated, r.dirOnly])))
        .digest('hex')
      if (f.ignoreHash && hash !== f.ignoreHash) stale()
      f.ignoreHash = hash
      return rules
    }
    // Editing an existing .gitignore need not change the directory timestamp.
    if (cursor) for (const f of stack) if (f.ignoreHash) await checkIgnore(f)
    const matches: SearchMatch[] = [],
      entries: GlobMatch[] = []
    let visited = 0,
      skipped = 0,
      reason: 'visited' | 'depth' | 'results' | null = null
    const full = () => matches.length + entries.length >= limit
    const inspect = async (f: Frame) => {
      const text = await boundedText(root, f.path).catch(() => undefined)
      if (text === undefined) {
        skipped++
        return
      }
      const lines = text.split(/\r?\n/),
        n = q.contextLines ?? 0
      for (let i = f.line; i < lines.length; i++) {
        if (full()) {
          f.line = i
          return true
        }
        const line = lines[i]!
        const at = line.toLowerCase().indexOf(needle)
        if (at < 0) continue
        // A JSON line or generated source may contain the only match near EOF.
        const left = at + needle.length <= 500 ? 0 : Math.max(0, Math.min(at - Math.min(120, Math.max(0, 500 - needle.length)), line.length - 499))
        const clip = (s: string) => s.slice(0, 500)
        matches.push({
          path: f.path,
          line: i + 1,
          text: left ? '…' + line.slice(left, left + 499) : clip(line),
          ...(n
            ? {
                context: {
                  before: lines.slice(Math.max(0, i - n), i).map(clip),
                  after: lines.slice(i + 1, i + n + 1).map(clip),
                },
              }
            : {}),
        })
      }
    }
    while (stack.length) {
      if (signal?.aborted) throw Error('SEARCH_ABORTED')
      const top = stack.at(-1)!
      const { info, version } = await stamp(root, top.path)
      if (version !== top.version) stale()
      if (info.isFile() && file) {
        visited++
        if (await inspect(top)) {
          reason = 'results'
          break
        }
        stack.pop()
        continue
      }
      if (!info.isDirectory()) throw Error('NOT_A_DIRECTORY')
      const rules = await checkIgnore(top)
      const list = listing.get(top.path) ?? (await readEntries(top.path))
      listing.set(top.path, list)
      for (; top.offset < list.length; ) {
        if (signal?.aborted) throw Error('SEARCH_ABORTED')
        if (full()) {
          reason = 'results'
          break
        }
        if (visited >= (file ? 2000 : 5000)) {
          reason = 'visited'
          break
        }
        const item = list[top.offset++]!,
          name = item.name
        const path = top.path === '.' ? name : top.path + '/' + name
        visited++
        const dir = item.isDirectory()
        if (
          (name.startsWith('.') && !q.includeHidden) ||
          DEFAULT_IGNORED_DIRS.has(name) ||
          item.isSymbolicLink() ||
          isPathIgnored(path, dir, rules) ||
          (!dir && !item.isFile())
        ) {
          skipped++
          continue
        }
        if (!file && include!.test(path)) {
          const st = (await stamp(root, path)).info
          entries.push({ path, isDirectory: dir, size: Number(st.size), mtimeMs: Number(st.mtimeMs) })
        }
        if (dir) {
          if (stack.length > (file ? 8 : 16)) {
            state.depth = true
            skipped++
            continue
          }
          stack.push(await frame(path))
          break
        }
        if (!file || (include && !include.test(path)) || exclude?.test(path)) continue
        const next = await frame(path)
        if (await inspect(next)) {
          stack.push(next)
          reason = 'results'
          break
        }
      }
      if (reason) break
      if (top === stack.at(-1)) {
        stack.pop()
        listing.delete(top.path)
        ruleCache.delete(top.path)
      }
    }
    if (signal?.aborted) throw Error('SEARCH_ABORTED')
    state.visited += visited
    state.skipped += skipped
    let nextCursor: string | undefined
    if (stack.length) {
      nextCursor = randomUUID()
      if (this.positions.size >= 128) this.positions.delete(this.positions.keys().next().value!)
      state.expires = Date.now() + 600000
      this.positions.set(nextCursor, state)
    } else if (state.depth) reason = 'depth'
    return {
      matches,
      entries,
      truncated: !!reason,
      reason,
      visited,
      skipped,
      checked: state.visited,
      skippedTotal: state.skipped,
      ...(nextCursor ? { nextCursor } : {}),
    }
  }
}
