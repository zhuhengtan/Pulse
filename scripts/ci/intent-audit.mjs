// Run from the workspace root. No input text, secret values or regex bodies
// are stored. The review baseline changes only via an explicit --freeze.
import ts from 'typescript'
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 20)
const scopes = [
  [/task-controller\/record-contract\.ts$/, 'memory', 'bound observation', 'tests/jarvis-personal.test.ts'],
  [/task-controller\/source-contract\.ts$/, 'work', 'shared source and operands', 'tests/intent-contract.test.ts'],
  [/program-v\d+\.ts$/, 'compatibility', 'historical replay', 'tests/task-controller-takeover.test.ts'],
  [
    /action-confirmation|exec-policy|plan-confirmation|verification-policy|interaction-guard|plan-consistency|check-receipt|constraint-baseline|explicit-restrictions|computation-policy|question-policy|work-callback|InteractionPanel|jarvis\/personal/,
    'permissions',
    'Host and human receipt',
    'tests/work-handoff-guard.test.ts',
  ],
  [
    /task-controller\/(state|revision|contract|program|stage-intent|continuation-plan|intent)\.ts|server\/src\/(task|followup|work-guides|prompt|index)\.ts/,
    'work',
    'typed task or conservative fallback',
    'tests/intent-v61.test.ts',
  ],
  [/task-controller|completion-reply/, 'verification', 'receipts and independent review', 'tests/controller-v60.test.ts'],
  [
    /h5\/(server|work-worker)|runtime\/src\/scheduler\/human-arbitration/,
    'handoff',
    'bound interaction or worker protocol',
    'tests/work-callbacks.test.ts',
  ],
  [/jarvis\//, 'memory', 'recording policy', 'tests/jarvis-personal.test.ts'],
  [/voice/, 'voice', 'local control or delegated work', 'tests/voice-session.test.ts'],
  [/runtime\/src\/dsl\/program/, 'interaction', 'decision identity and legacy fallback', 'tests/followup.test.ts'],
  [/web\/src|desktop\/src|cli\/src/, 'presentation', 'display or local syntax', 'packages/web/tests'],
]
const keywords =
  /[\p{Script=Han}]|\b(?:pause|cancel|stop|resume|remember|never|must|approve|confirm|permission|only|verify|parallel|edit|implement|change|write|build|deliver|review|test|fix|modify|update|replace|requested?|revoke|allow|continue|status|order|replay|explain|run|execute|ignore|proceed|ask|deny|refuse|restrict|forbid|instead|optional)\b/iu
const comparison = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
])
const files = globSync('packages/*/src/**/*.{ts,tsx,mts,cts,mjs,cjs,js,jsx}')
  .filter((p) => !/[.](?:spec|test|generated|d)\.[a-z]+$/.test(p))
  .sort()
const rows = []
for (const filename of files) {
  const file = relative(process.cwd(), resolve(filename)).replaceAll('\\', '/')
  const source = ts.createSourceFile(file, readFileSync(filename, 'utf8').replace(/\r\n/g, '\n'), ts.ScriptTarget.Latest, true)
  const entry = scopes.find(([pattern]) => pattern.test(file))
  function visit(n, owner = 'module') {
    if ((ts.isFunctionLike(n) || ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && n.name && ts.isIdentifier(n.name))
      owner = n.name.text
    let kind
    if (ts.isRegularExpressionLiteral(n)) kind = 'regex'
    if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && ts.isIdentifier(n.expression) && n.expression.text === 'RegExp')
      kind = 'dynamic'
    if (ts.isStringLiteralLike(n)) {
      const p = n.parent
      if (
        ts.isCallExpression(p) &&
        ts.isPropertyAccessExpression(p.expression) &&
        ['includes', 'startsWith', 'endsWith', 'indexOf', 'test', 'match', 'matchAll', 'search', 'split', 'has', 'get'].includes(
          p.expression.name.text
        )
      )
        kind = 'match'
      if (ts.isBinaryExpression(p) && comparison.has(p.operatorToken.kind)) kind = 'compare'
      if (ts.isArrayLiteralExpression(p) || ts.isCaseClause(p)) kind = 'lookup'
    }
    if (kind) {
      const value = n.getText(source)
      const candidate = kind === 'dynamic' || keywords.test(value)
      const line = source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1
      const [, area, authority, tests] = entry ?? [null, 'other', 'manual triage', 'tests']
      rows.push({
        file,
        line,
        owner,
        kind,
        area,
        authority,
        tests,
        candidate,
        id: hash(JSON.stringify([file, owner, kind, value])),
      })
    }
    ts.forEachChild(n, (child) => visit(child, owner))
  }
  visit(source)
}
const file = new URL('./intent-baseline.json', import.meta.url)
const selected = rows.filter((row) => row.candidate)
const signatures = Object.fromEntries(
  [...new Set(selected.map((r) => r.file))].sort().map((key) => {
    const ids = selected
      .filter((r) => r.file === key)
      .map((r) => r.id)
      .sort()
    return [key, [ids.length, hash(ids.join(','))]]
  })
)
if (process.argv.includes('--freeze')) {
  if (process.argv.includes('--check')) throw Error('Use --freeze independently of --check')
  const lines = Object.entries(signatures).map(([k, v]) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v))
  writeFileSync(file, '{\n' + lines.join(',\n') + '\n}\n')
}
if (process.argv.includes('--list')) for (const row of rows) console.log(JSON.stringify(row))
if (process.argv.includes('--check')) {
  const prior = JSON.parse(readFileSync(file, 'utf8'))
  for (const key of new Set([...Object.keys(signatures), ...Object.keys(prior)])) {
    if (JSON.stringify(signatures[key]) !== JSON.stringify(prior[key])) {
      console.error('Review changed intent candidates:', key)
      process.exitCode = 1
    }
  }
}
console.error(
  JSON.stringify({
    files: files.length,
    sites: rows.length,
    candidates: selected.length,
    byArea: Object.fromEntries(
      [...new Set(selected.map((x) => x.area))].map((area) => [area, selected.filter((r) => r.area === area).length])
    ),
  })
)
