import { checkSummary } from './repair-receipts.js'
import { compileSource, optionalClause, joinConditions, explanatory, inspection, change } from './source-contract.js'
import type { ControlledTask } from './state.js'
export type Coverage = NonNullable<ControlledTask['untested']>[number]
// A missing optional check can never replace an explicitly requested one.
const required: Record<Coverage, RegExp> = {
  browser:
    /(?:必须|请|需要|务必|使用|在).{0,8}(?:浏览器|Chromium|Playwright).{0,8}(?:验证|检查|测试|实测)|\b(?:test|verify|validate) (?:it )?in (?:a |the )?browser\b/i,
  build:
    /构建.{0,10}(?:过不了|不通过|失败).{0,8}(?:别|不许|不可|不要|不得)交付|(?:必须|务必|请|需要|运行|执行|完成|通过|跑)(?:再|一次|完整|全量|项目|实际|一下|[ ]+){0,4}构建|\b(?:npm|pnpm|yarn|bun) (?:run )?build\b|\b(?:run|verify|pass) (?:the |a )?build\b/i,
  integration:
    /(?:需要|必须|请|执行|运行|完成|通过|跑).{0,6}(?:端到端|集成测试)|\b(?:run|pass) (?:the )?(?:integration|end-to-end) tests?\b/i,
  environment:
    /(?:需要|必须|请|执行|完成|通过).{0,6}(?:完整环境|真实环境|真机)(?:验证|测试|实测)|\b(?:verify|test) in (?:the )?real environment\b/i,
}

const targets: Record<Coverage, RegExp> = {
  browser: /浏览器|Chromium|Playwright|\bbrowser\b/i,
  build: /构建|\bbuild\b/i,
  integration: /端到端|集成测试|\b(?:integration|end-to-end) tests?\b/i,
  environment: /完整环境|真实环境|真机|\breal environment\b/i,
}
export const coverageKinds = Object.keys(targets) as readonly Coverage[]
export function namesCoverageTarget(text: string, kind: Coverage): boolean {
  return targets[kind].test(compileSource(text).visible)
}
// A downgrade must be a complete user directive for a single named check.
// The model cannot waive a requirement by selecting a substring from a
// question, quote, negation, or condition.
export function explicitCheckRevision(text: string, kind: Coverage) {
  const clause = text
    .normalize('NFKC')
    .trim()
    .replace(/[。.!]+$/u, '')
    .trim()
  if (!targets[kind].test(clause)) return false
  return (
    /^(?:请)?(?:把|将)?(?:完整|全量)?(?:构建|浏览器|Chromium|Playwright|端到端|集成测试|完整环境|真实环境|真机)(?:验证|测试|实测|检查)?(?:改成|改为|调整为|降为|设为)(?:建议项?|可选项?|有条件执行|非必需项?)$/i.test(
      clause
    ) ||
    /^(?:please )?(?:make|mark) (?:the )?(?:build|browser|integration|end-to-end|real environment)(?: tests?| check)? (?:optional|recommended|conditional)$/i.test(
      clause
    )
  )
}
export function requiredCoverage(text: string, initial: Coverage[] = []) {
  return compiledCoverage(compileSource(text), initial)
}
export function compiledCoverage(compiled: ReturnType<typeof compileSource>, initial: Coverage[] = []) {
  const checks = new Set(initial)
  const direct = compiled.visible
  if (compiled.commands.some((cmd) => isBuild(cmd.split(' ')))) checks.add('build')
  // Scope optional/negative language to its clause, including a leading
  // conditional followed by a comma. A negated waiver preserves the check.
  // Interpret whole-line revisions before splitting on commas. This keeps
  // conditional and negated changes from becoming unconditional waivers.
  for (const line of direct.split('\n')) {
    const clauses = joinConditions(line).split(
      /[，,。；;\n]|(?<=\.)\s+|但是|但(?!是)|不过|\b(?:but|however)\b|\band\s+(?=skip|do not|must|please|run\b)/i
    )
    for (const s of clauses)
      for (const k of coverageKinds) {
        const target = targets[k].exec(s)
        if (!target || explanatory.test(s.trim()) || s.trimEnd().endsWith('?') || s.trimEnd().endsWith('？')) continue
        if (explicitCheckRevision(compiled.source, k)) {
          checks.delete(k)
          continue
        }
        if (
          /(?:改成|改为|调整为|降为|设为)(?:建议|可选|有条件|非必需)|\b(?:make|mark)\b.*\b(?:optional|recommended|conditional)\b/i.test(
            s
          )
        )
          continue
        if (
          /(?:不要|请勿|不得|禁止|不能|不许|别)(?:跳过|忽略|省略|取消|撤销)|\b(?:do not|don't|never|must not) (?:skip|omit|cancel)\b/i.test(
            s
          )
        ) {
          checks.add(k)
          continue
        }
        const negation = /(?:不要|不必|无需|禁止|不需要|取消|不用|请勿|\b(?:do not|don't|no need|skip|cancel|omit)\b)/i.exec(s)
        if (negation) {
          // Only an opt-out governing the check itself can waive coverage.
          // An intervening predicate has unknown polarity. Require evidence.
          const end = negation.index + negation[0].length
          const operand = s.slice(end).trimStart()
          const predicate = s.slice(end, target.index).trim()
          const direct = end <= target.index && (!predicate || predicate === '做' || required[k].exec(operand)?.index === 0)
          // Silence about an earlier obligation cannot revoke it. A real
          // downgrade is handled once by explicitCheckRevision above.
          if (!direct) checks.add(k)
          continue
        }
        // Optional language only applies to a positive statement. In particular
        // a negated option is never a waiver.
        const optional = optionalClause.exec(s)
        const after = target.index + target[0].length
        if (
          optional &&
          (optional.index < target.index || ['', 'is', '是'].includes(s.slice(after, optional.index).trim().toLowerCase()))
        )
          continue
        if (
          required[k].test(s) ||
          /(?:必须|务必|要求|确保|需要).{0,18}(?:验证|测试|实测|构建|通过)|\b(?:must|shall|required to) (?:run|pass|succeed|be (?:tested|verified|built))\b/i.test(
            s
          )
        )
          checks.add(k)
        else if (k === 'build') {
          // A check name can be the object of inspection or modification.
          // Direct execution requirements above take precedence.
          const head = s.slice(0, target.index).trim()
          const tail = s.slice(after).trim()
          // A leading subject followed by a description is not itself an
          // imperative. The typed verify operation or an explicit demand
          // still owns the check. A disputed optional marker never waives it.
          if (!optional && ((!head && tail && tail !== '.') || inspection.test(head) || change.test(head))) continue
          // Missing model metadata is not affirmative evidence. Preserve an
          // otherwise unclassified build check unless it is a file reference.
          if (
            !compiled.operands.some((path) => path.includes(target[0]) && s.includes(path)) &&
            !['/', '\\', '_', '-'].includes(s[after] ?? '') &&
            !['/', '\\', '.', '-'].includes(s[target.index - 1] ?? '')
          )
            checks.add(k)
        }
      }
  }
  return [...checks]
}
export function missingRequiredCheck(objective: string, untested: Coverage[] = []) {
  const checks = requiredCoverage(objective)
  return untested.find((k) => checks.includes(k))
}

// Compare argv boundaries. Joining first would make a single argument like
// "run build" indistinguishable from two real arguments.
const nonExecution = new Set([
  '--help',
  '-h',
  '--version',
  '--dry-run',
  '--dry',
  '--if-present',
  '--list',
  '--listtests',
  '--collect-only',
  '--list-tests',
  '--collectonly',
  '--no-run',
  '--showconfig',
])
export function executionArgs(argv: string[]) {
  const runner = argv[0] === 'npx' ? argv.slice(1) : argv
  if (runner[0] === 'vitest' && runner[1] === 'list') return false
  if (runner[0] === 'go' && runner[1] === 'test' && runner.some((arg) => arg.split('=', 1)[0] === '-list')) return false
  if ((runner[0] === 'pytest' || (runner[1] === '-m' && runner[2] === 'pytest')) && runner.includes('--co')) return false
  return !argv.slice(1).some((arg) => arg === '-V' || nonExecution.has(arg.split('=', 1)[0]!.toLowerCase()))
}
// Reject negative runner summaries even when the wrapper exits zero.
const cleanReport = (log: string) => log.replace(/\x1b\[[0-9;]*m/g, '')
export function invalidTestReport(log: string) {
  log = cleanReport(log)
  if (
    /(?:^|\n)\s*(?:(?:#|ℹ)\s*)?(?:tests\s+0\b|pass\s+0\b|0 tests?\b|no tests? (?:found|ran)|collected 0 items|1\.\.0\b|0 passing\b)/im.test(
      log
    ) ||
    /^(?:ℹ|#)\s+(?:(?:tests|pass)\s+0|(?:fail|cancelled)\s+[1-9]\d*)\s*$/im.test(log)
  )
    return true
  for (const line of log.split('\n')) {
    const tokens = line.trim().split(/\s+/)
    if (
      !['Tests', 'Tests:', 'Test', 'Test:', 'test', '=', '==='].includes(tokens[0]!) &&
      !Number.isInteger(Number(tokens[0])) &&
      !line.trimStart().startsWith('===')
    )
      continue
    if (
      tokens.some(
        (token, i) => ['failed', 'cancelled', 'failed,', 'failed;', 'errors', 'error'].includes(token) && Number(tokens[i - 1]) > 0
      )
    )
      return true
  }
  return false
}
const managers = new Set(['npm', 'pnpm', 'yarn', 'bun'])
function script(argv: string[], name: string) {
  return managers.has(argv[0]!) && (argv[1] === name || (argv[1] === 'run' && argv[2] === name))
}
function buildCommand(argv: string[]) {
  const [bin, verb] = argv
  const tsc = bin === 'npx' ? argv.slice(1) : argv
  return (
    script(argv, 'build') ||
    (['cargo', 'go', 'vite', 'next', 'dotnet'].includes(bin!) && verb === 'build') ||
    (tsc[0] === 'tsc' && (tsc[1] === '-b' || tsc[1] === '--build')) ||
    (bin === 'cmake' && verb === '--build')
  )
}
export function testCommand(argv: string[]) {
  const [bin, verb, suite] = argv
  const command = bin === 'npx' ? verb : bin
  return (
    (bin === 'node' && verb === '--test') ||
    script(argv, 'test') ||
    command === 'vitest' ||
    command === 'jest' ||
    bin === 'pytest' ||
    (['python', 'python3'].includes(bin!) && verb === '-m' && (suite === 'pytest' || suite === 'unittest')) ||
    ((bin === 'cargo' || bin === 'go') && verb === 'test')
  )
}
export function isBuild(argv: string[]) {
  return buildCommand(argv) && executionArgs(argv) && !argv.some((a) => a.split('=', 1)[0]!.toLowerCase() === '--noemit')
}

// Identify the latest attempt independently of its result, including failed
// attempts without any test summary. Only then evaluate its evidence.
export function checkAttempt(kind: Coverage, argv: string[]) {
  if (kind === 'build') return buildCommand(argv)
  if (
    ![
      'node',
      'npm',
      'pnpm',
      'yarn',
      'bun',
      'npx',
      'vitest',
      'jest',
      'pytest',
      'python',
      'python3',
      'cargo',
      'go',
      'playwright',
      'dotnet',
      'gradle',
      'mvn',
    ].includes(argv[0]!)
  )
    return false
  const command = argv.join(' ')
  if (kind === 'browser') return /(?:^|[ /:.\\_-])(?:playwright|browser|chromium|cypress)(?:[ /:._-]|$)/i.test(command)
  if (kind === 'integration') return /(?:^|[ /:.\\_-])(?:integration|e2e|end-to-end)(?:[ /:._-]|$)/i.test(command)
  return /(?:^|[ /:.\\_-])(?:real-device|full-environment|real-environment)(?:[ /:._-]|$)/i.test(command)
}

// An explicit command receipt and evidence that a suite actually ran
// answer different questions. Prefer the same runner counts used for repair.
export function testRunProven(argv: string[], log: string) {
  if (!testCommand(argv) || !executionArgs(argv) || invalidTestReport(log)) return false
  const summary = checkSummary(argv[0]!, argv.slice(1), log, '')
  if (summary) return summary.total > 0 && summary.fail === 0
  const text = cleanReport(log)
  for (const line of text.split('\n')) {
    const tokens = line.trim().split(/\s+/)
    if (argv[0] === 'go' && tokens[0] === 'ok' && !!tokens[1] && !line.includes('[no tests to run]')) return true
    if (argv[2] === 'unittest' && tokens[0] === 'Ran' && Number(tokens[1]) > 0 && text.trimEnd().endsWith('OK')) return true
  }
  return positiveCounts.test(text)
}
const positiveCounts = /\b(?:[1-9]\d* (?:tests? )?passed|pass [1-9]\d*)\b/i

export function checkMatches(kind: Coverage, argv: string[], log: string) {
  if (kind === 'build') return isBuild(argv)
  if (!checkAttempt(kind, argv) || !executionArgs(argv) || argv.some((a) => ['-e', '-c', '--eval'].includes(a.split('=', 1)[0]!)))
    return false
  return (
    !invalidTestReport(log) &&
    (positiveCounts.test(cleanReport(log)) || /"(?:checks|measurements|assertions)"\s*:\s*(?:\[\s*[^\]\s]|\{\s*")/i.test(log))
  )
}
