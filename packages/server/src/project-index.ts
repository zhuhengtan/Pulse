import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute, posix, relative, resolve, sep } from 'node:path'
import { boundedText, WorkspacePages } from './workspace-pages.js'
import { readOnlySystemGit } from './system-git.js'
import { within } from './security.js'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const sensitive =
  /(^|\/)(?:\.|id_(?:rsa|ed25519)|(?:credentials?|passwords?|tokens?|secrets?|private)(?:\.|\/|$))|\.(?:pem|key|p12|pfx|crt|der|keystore)$/i
const privateText =
  /-----BEGIN [^-\n]*PRIVATE KEY|(?:password|api[-_]?key|access[-_]?token|secret|client[-_]?secret|authorization)["']?\s*[:=]\s*["'][^'"\n]{6,}|(?:sk-|ghp_)[a-zA-Z0-9_-]{18,}/i
const manifest =
  /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|Cargo\.toml|go\.mod|pyproject\.toml|pnpm-workspace\.yaml|(?:vite|jest|vitest)\.config\.[cm]?[jt]s)$/
const source = /\.(?:[cm]?[jt]sx?|py|go|rs)$/
const testing = /(?:^|[/.])(?:tests?|spec|__tests__)(?:[/.]|$)/i
type Fact = { path: string; hash: string; imports: string[]; symbols: string[]; scripts: string[]; module?: string; aliases?: Array<{ prefix: string; base: string }>; sampled?: boolean }
const unique = (a: string[]) => [...new Set(a)].slice(0, 80)
function describe(path: string, body: string): Fact {
  const fact: Fact = { path, hash: digest(body), imports: [], symbols: [], scripts: [] }
  if (path.endsWith('package.json')) {
    try {
      const pkg = JSON.parse(body)
      if (typeof pkg.name === 'string' && /^[@\w./-]{1,128}$/.test(pkg.name)) fact.module = pkg.name
      fact.scripts = Object.keys(pkg.scripts ?? {})
        .filter((s) => /^[\w:.-]{1,64}$/.test(s))
        .slice(0, 24)
      fact.imports = unique(
        [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]
          .flatMap((v) => Object.keys(v ?? {}))
          .filter((s) => /^[@\w./-]{1,160}$/.test(s)),
      )
    } catch {
      /* malformed manifests still have an identity */
    }
  } else if (/(?:^|\/)tsconfig[^/]*\.json$/.test(path)) {
    // Read declarative mappings only. Never load a project's configuration as code.
    try {
      const cfg = JSON.parse(body)?.compilerOptions
      const aliases: NonNullable<Fact['aliases']> = []
      const valid = (p: unknown): p is string => typeof p === 'string' && /^[@.\w/-]{0,160}$/.test(p)
      for (const [pattern, destinations] of Object.entries(cfg?.paths ?? {})) {
        const prefix = pattern.slice(0, -1)
        if (!pattern.endsWith('*') || !valid(prefix) || !Array.isArray(destinations) || !valid(cfg.baseUrl ?? '.')) continue
        for (const dest of destinations) {
          if (aliases.length >= 32 || typeof dest !== 'string' || !dest.endsWith('*') || !valid(dest.slice(0,-1))) continue
          const base = posix.join(posix.dirname(path), cfg.baseUrl ?? '.', dest.slice(0,-1))
          if (!base.startsWith('..') && !posix.isAbsolute(base) && !sensitive.test(base)) aliases.push({ prefix, base })
        }
      }
      if (aliases.length) fact.aliases = aliases
    } catch { /* JSONC and inherited paths require language service confirmation */ }
    fact.imports = unique(Array.from(body.matchAll(/"(?:path|extends)"\s*:\s*"([@.\w/-]{1,200})"/g), (m) => m[1]!))
  } else if (path.endsWith('go.mod')) {
    const name = body.match(/^module\s+([\w./-]{1,180})/m)?.[1]
    if (name) fact.module = name
    // Read declarative mappings only. Never load a project's configuration as code.
    try {
      const cfg = JSON.parse(body)?.compilerOptions
      const aliases: NonNullable<Fact['aliases']> = []
      const valid = (p: unknown): p is string => typeof p === 'string' && /^[@.\w/-]{0,160}$/.test(p)
      for (const [pattern, destinations] of Object.entries(cfg?.paths ?? {})) {
        const prefix = pattern.slice(0, -1)
        if (!pattern.endsWith('*') || !valid(prefix) || !Array.isArray(destinations) || !valid(cfg.baseUrl ?? '.')) continue
        for (const dest of destinations) {
          if (aliases.length >= 32 || typeof dest !== 'string' || !dest.endsWith('*') || !valid(dest.slice(0,-1))) continue
          const base = posix.join(posix.dirname(path), cfg.baseUrl ?? '.', dest.slice(0,-1))
          if (!base.startsWith('..') && !posix.isAbsolute(base) && !sensitive.test(base)) aliases.push({ prefix, base })
        }
      }
      if (aliases.length) fact.aliases = aliases
    } catch { /* JSONC and inherited paths require language service confirmation */ }
    fact.imports = unique(Array.from(body.matchAll(/^\s*(?:require\s+)?([\w./-]{1,180})\s+v\d/gm), (m) => m[1]!))
  } else if (path.endsWith('.toml')) {
    const name = body.match(/^name\s*=\s*["']([\w.-]{1,128})["']/m)?.[1]
    if (name) fact.module = name
    const deps = body.match(/^\[(?:project\.)?dependencies\]([^\[]*)/m)?.[1] ?? ''
    fact.imports = unique([
      ...Array.from(deps.matchAll(/^\s*([\w.-]+)\s*=/gm), (m) => m[1]!),
      ...Array.from(
        (body.match(/^\s*dependencies\s*=\s*\[([^\]]*)\]/m)?.[1] ?? '').matchAll(/["']([\w.-]{1,128})/g),
        (m) => m[1]!,
      ),
    ])
  } else {
    const imports = body.matchAll(
      /(?:\b(?:from|require|import)\s*\(?\s*|^\s*)["']([@.\w/-]{1,200})["']|^\s*(?:from|import|use|mod)\s+([.\w:]{1,180})/gm,
    )
    fact.imports = unique(Array.from(imports, (m) => m[1] ?? m[2]!))
    fact.symbols = unique(
      Array.from(
        body.matchAll(/(?:^|\s)(?:function|class|interface|type|def|fn|func|struct|enum|const)\s+(\w{1,100})/gm),
        (m) => m[1]!,
      ),
    )
  }
  return fact
}
export async function scopedRules(root: string, target: string) {
  const rel = relative(root, resolve(root, target)).split(sep).join('/')
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) throw Error('PROJECT_PATH_RESTRICTED')
  const isDir = await lstat(resolve(root, target))
    .then((s) => s.isDirectory())
    .catch(() => false)
  const parts = (rel ? rel.split('/') : []).slice(0, isDir ? undefined : -1)
  if (parts.length > 64) throw Error('PROJECT_RULE_DEPTH')
  const rules: Array<{ path: string; hash: string; text: string; truncated: boolean }> = []
  let remaining = 24000
  for (let i = 0; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join('/')
    for (const candidate of ['PULSE.md', '.pulse/rules.md', 'CLAUDE.md', 'AGENTS.md']) {
      const path = posix.join(dir, candidate)
      const text = await boundedText(root, path, 1024 * 1024).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
        return ''
      })
      if (text === undefined || privateText.test(text)) throw Error('PROJECT_RULE_UNREADABLE')
      if (!text.trim()) continue
      const snippet = text.slice(0, Math.max(0, Math.min(i ? 6000 : 3000, remaining)))
      remaining -= snippet.length
      rules.push({ path, hash: digest(text), text: snippet, truncated: snippet.length < text.length })
      break
    }
  }
  return rules
}
// Fixed Git reads only. Report flags for this page's already admitted paths,
// never arbitrary filenames from the index or a parent repository.
async function worktreeChanges(root: string, paths: string[]) {
  if (
    !(await lstat(resolve(root, '.git')).then(
      (s) => s.isDirectory(),
      () => false,
    ))
  )
    return
  try {
    const result = await readOnlySystemGit(
      root,
      ['ls-files', '--modified', '--deleted', '--others', '--exclude-standard', '-z', '--', '.'],
      { timeout: 2000, maxBuffer: 1024 * 1024 },
    )
    const changed = new Set(result.stdout.split('\0'))
    return paths.filter((p) => changed.has(p)).slice(0, 40)
  } catch {
    return
  }
}

// For large sources scan bounded chunks, keeping only symbols and imports.
async function scanSource(name: string, path: string, version: string, size: number) {
  if (size > 8_000_000 || !source.test(path)) return
  const handle = await open(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  const valid = async () => {
    const info = await handle.stat({ bigint: true })
    return info.isFile() && [info.dev, info.ino, info.size, info.ctimeNs].join(':') === version
  }
  try {
    if (!await valid()) return
    const sum = createHash('sha256'), buf = Buffer.alloc(128 * 1024)
    const fact: Fact = { path, hash:'', symbols:[], imports:[], scripts:[], sampled:true }
    let carry = ''
    for (let start = 0; start < size;) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length,size-start), start)
      if (!bytesRead) return
      const block = buf.subarray(0, bytesRead)
      if (block.includes(0)) return
      sum.update(block)
      const body = carry + block.toString('utf8')
      if (privateText.test(body)) return
      carry = body.slice(-1024)
      const page = describe(path, body)
      fact.imports = unique([...fact.imports,...page.imports])
      fact.symbols = unique([...fact.symbols,...page.symbols])
      start += bytesRead
    }
    if (!await valid()) return
    fact.hash = sum.digest('hex')
    return fact
  } finally { await handle.close() }
}

export class ProjectIndex {
  private pages = new WorkspacePages()
  private cache = new Map<string, { version: string; fact: Fact }>()
  private seen = new Map<string, string>()
  async rules(root: string, path: string, lane: string, check = false) {
    const rules = await scopedRules(root, path)
    for (const rule of rules) {
      const key = JSON.stringify([root, lane, rule.path])
      if (!check) {
        if (this.seen.size >= 512) this.seen.delete(this.seen.keys().next().value!)
        this.seen.set(key, rule.hash)
      } else if (
        posix.dirname(rule.path.replace(/\.pulse\/rules\.md$/, 'PULSE.md')) !== '.' &&
        this.seen.get(key) !== rule.hash
      )
        throw Object.assign(
          Error('Before editing read project.rules for this target. Nested instructions are new or changed.'),
          { code: 'PROJECT_RULES_REQUIRED' },
        )
    }
    return rules
  }
  private async read(root: string, path: string) {
    if (sensitive.test(path) || (!source.test(path) && !manifest.test(path))) return
    const name = await within(root, path)
    if (name !== resolve(root, path)) return
    const st = await lstat(name, { bigint: true })
    if (!st.isFile()) return
    const version = [st.dev, st.ino, st.size, st.ctimeNs].join(':')
    const known = this.cache.get(name)
    if (known?.version === version) return known.fact
    this.cache.delete(name)
    const body = st.size <= 1000000n ? await boundedText(root, path) : undefined
    const fact = st.size > 1000000n ? await scanSource(name, path, version, Number(st.size))
      : body !== undefined && !privateText.test(body) ? describe(path, body) : undefined
    if (!fact) return
    if (this.cache.size >= 2048) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(name, { version, fact })
    return fact
  }
  async query(mode: string, root: string, path: string, lane: string, cursor?: string, signal?: AbortSignal) {
    if (mode !== 'rules' && sensitive.test(path) && path !== '.') throw Error('PROJECT_PATH_RESTRICTED')
    if (mode === 'rules') return { rules: await this.rules(root, path, lane), scope: path }
    const dir = (await lstat(await within(root, path))).isDirectory()
    const target = dir ? undefined : await this.read(root, path)
    const page = await this.pages.page(
      root,
      { path: dir ? path : '.', pattern: '**/*', limit: 300, cursor },
      JSON.stringify([lane, mode, path, target?.hash]),
      signal,
    )
    const files: Fact[] = [],
      languages: Record<string, number> = {}
    let excluded = 0
    for (const item of page.entries) {
      signal?.throwIfAborted()
      if (item.isDirectory || sensitive.test(item.path)) {
        excluded++
        continue
      }
      const ext = posix.extname(item.path).slice(1)
      if (/^[a-z0-9]{1,12}$/i.test(ext)) languages[ext] = (languages[ext] ?? 0) + 1
      if (!manifest.test(item.path) && (mode === 'overview' || !source.test(item.path))) continue
      const f = await this.read(root, item.path).catch(() => undefined)
      if (f) files.push(f)
      else excluded++
    }
    const normalize = (p: string) => p.replace(/\.[cm]?[jt]sx?$|\.(py|go|rs)$/, '').replace(/\/index$/, '')
    const mappings = files.filter(f => f.aliases)
    if (mode !== 'overview' && !mappings.some(f => f.path === 'tsconfig.json')) {
      const config = await this.read(root,'tsconfig.json').catch(() => undefined)
      if (config?.aliases) mappings.push(config)
    }
    const hits = files.filter(
      (f) =>
        f.path !== path &&
        f.imports.some((spec) => {
          const ref = spec.startsWith('.') ? posix.join(posix.dirname(f.path), spec) : spec.replace(/::|\./g, '/')
          return (
            normalize(ref) === normalize(path) ||
            mappings.some(cfg => (posix.dirname(cfg.path) === '.' || f.path.startsWith(posix.dirname(cfg.path)+'/')) &&
              cfg.aliases?.some(({prefix,base}) => spec.startsWith(prefix) &&
                normalize(posix.join(base,spec.slice(prefix.length))) === normalize(path))) ||
            (!!target?.module && spec === target.module) ||
            (!dir && normalize(path).endsWith('/' + normalize(ref))) ||
            (dir && ref.startsWith(path + '/'))
          )
        }),
    )
    const changed =
      mode === 'overview' && !cursor
        ? await worktreeChanges(
            root,
            page.entries
              .filter(
                (e) => !e.isDirectory && !sensitive.test(e.path) && (manifest.test(e.path) || source.test(e.path)),
              )
              .map((e) => e.path),
          )
        : undefined
    const modules = files.filter((f) => manifest.test(f.path))
    const tests = files.filter(
      (f) =>
        testing.test(f.path) &&
        (dir || hits.includes(f) || posix.basename(f.path).startsWith(posix.basename(normalize(path)) + '.')),
    )
    return {
      scope: path,
      ...(changed ? { modifiedOrUntracked: changed } : {}),
      languages: Object.entries(languages).map(([language, count]) => ({ language, count })),
      modules: modules.slice(0, 16),
      ...(target ? { target } : {}),
      references: hits.slice(0, 40).map((f) => f.path),
      tests: tests.slice(0, 32).map((f) => f.path),
      ...(mode === 'dependencies' && dir
        ? { dependencies: files.slice(0, 20).map((f) => ({ path: f.path, imports: f.imports.slice(0, 16) })) }
        : {}),
      checked: page.checked,
      skipped: page.skippedTotal + excluded,
      partial: true,
      omitted: Math.max(0, hits.length - 40) + Math.max(0, modules.length - 16) + Math.max(0, tests.length - 32),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      guidance: 'Page of static candidates, not proof of absence. Confirm via code.references, search and tests.',
    }
  }
}
