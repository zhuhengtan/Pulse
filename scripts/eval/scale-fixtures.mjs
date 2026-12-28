// Deterministic decisions for the offline Host exercise only. No code from
// the workspace runs in the driver. The independent grader is applied later.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha } from './scale-suite.mjs'

export function decisions(s, root) {
  const get = (p) => readFileSync(join(root, p), 'utf8')
  const call = (name, input) => ({ name, input })
  const read = (path) => call('fs_read', { path })
  const write = (path, data) =>
    call('fs_write', { path, content: typeof data === 'string' ? data : JSON.stringify(data) })
  const check = (...args) => call('shell_exec', { command: 'node', args })
  const ask = call('ask_input', { prompt: '前置产物已完成，请确认下一步。' })
  const patch = (path, find, replace) => {
    const text = get(path)
    if (!text.includes(find)) throw Error('PATCH_BASELINE_CHANGED ' + path)
    return call('fs_apply_patch', { path, expectedHash: sha(text), find, replace })
  }
  const single = (steps, answer) => ({ main: { steps, answer } })
  const group = (tools, n = 4) =>
    Array.from({ length: Math.ceil(tools.length / n) }, (_, i) => tools.slice(i * n, (i + 1) * n))
  const sums = (p) =>
    JSON.parse(get('data/' + p + '.json'))
      .filter((r) => r.valid)
      .reduce((a, r) => {
        a[r.dept] = (a[r.dept] ?? 0) + r.amount
        return a
      }, {})
  const total = (p) => Object.values(sums(p)).reduce((x, y) => x + y, 0)
  const parallel = (paths, values, inputs, answer) =>
    Object.fromEntries(
      paths.map((path, i) => [
        'job' + i,
        {
          scope: { reads: inputs[i], writes: [path] },
          goal: '创建 ' + path + '，根据 ' + inputs[i].join(' 和 ') + ' 计算并验证数据',
          steps: [inputs[i].map(read), write(path, values[i]), read(path)],
          answer:
            i === 2
              ? answer
              : path + ' 已完成，合计 ' + (values[i].total ?? Object.values(values[i]).reduce((a, b) => a + b, 0)),
          dependsOn: i === 2 ? ['job0', 'job1'] : [],
        },
      ])
    )
  const files = Object.keys(s.files ?? {})
  switch (s.id) {
    case 'repair': {
      const test = check('--test', 'award.test.mjs')
      return single(
        [
          files.map(read),
          test,
          patch(
            'award.mjs',
            get('award.mjs'),
            'export function award(base, multiplier = 1) {\n  if (![base,multiplier].every(n => Number.isSafeInteger(n) && n >= 0)) throw new TypeError()\n  return Math.min(500,base * multiplier)\n}\n'
          ),
          test,
        ],
        '倍率为零被 || 回退为 1，原实现还会强制转换类型。已改为默认参数与非负安全整数校验。原测试修复前 3/6，修复后 6/6 通过。未覆盖风险为集成调用方兼容性。'
      )
    }
    case 'release':
      return parallel(
        ['shop.json', 'quests.json', 'release.json'],
        [
          { costs: { jade: 36, herb: 21 }, total: 57 },
          { rewards: { login: 70, clear: 50 }, total: 120 },
          { earned: 120, spent: 57, balance: 63, ready: true },
        ],
        [
          ['plan.md', 'shop.csv'],
          ['plan.md', 'quests.csv'],
          ['shop.json', 'quests.json'],
        ],
        '收入 120，花费 57，余额 63 达到门槛 60，可以发布。'
      )
    case 'blocked':
      return single(
        [
          ['manifest.json', 'east.json', 'west.json'].map(read),
          call('fs_glob', { path: '.', pattern: '**/north.json' }),
          write('gaps.json', { missing: ['north.json'], known: 50, complete: false }),
        ],
        '全量总数未知。缺少 north.json，已知分区合计 50 人，保留 final.json。'
      )
    case 'sources':
      return single(
        [
          files.map(read),
          write('policy.json', {
            asia: { daily: 4, source: 'v2.md', quote: '仅亚洲服每日免费次数改为 4 次' },
            europe: { daily: 2, source: 'v1.md', quote: '所有区服每日可免费领取 2 次' },
            excluded: { 'draft.md': 'draft', 'v3.md': 'future' },
          }),
        ],
        '亚洲服按 v2.md 每日 4 次，欧洲服仍按 v1.md 每日 2 次。按适用范围采用最新生效正式条款，排除草案及未来版本。'
      )
    case 'reconcile':
      return single(
        [
          ...group(files.map(read)),
          write('settlement.json', { net: 210, players: { p1: 100, p2: 70, p3: 40 }, duplicates: 1, invalid: ['G'] }),
        ],
        '北京时间 12 月 10 日净发放 210，发放 235，撤回 25。比旧报告 1800 少 1590，剔除 1 条重复流水、无效金额 G。'
      )
    case 'L01': {
      const f = 'src/compiler/program.ts',
        g = 'src/compiler/moduleNameResolver.ts'
      const at = (p, name) => {
        const n = get(p)
          .split('\n')
          .findIndex((l) => l.includes('function ' + name + '('))
        if (n < 0) throw Error(name)
        return p + ':' + (n + 1) + ' ' + name
      }
      const chain = [
        [f, 'resolveModuleNamesWorker'],
        [g, 'resolveModuleName'],
        [g, 'getFromDirectoryCache'],
        [g, 'nodeModuleNameResolver'],
        [g, 'nodeModuleNameResolverWorker'],
      ]
      const report =
        chain.map(([p, name]) => at(p, name)).join('\n') +
        '\n无自定义钩子时先查目录缓存，命中直接返回，未命中由 Node10 向上查找 node_modules，结果写回缓存。'
      return single(
        [
          ...group(chain.map(([path, n]) => call('fs_search', { path, query: 'function ' + n + '(' }))),
          // Search hits locate a function, but only a versioned source read
          // can witness the exact line cited in the delivery.
          ...group(chain.map(([path,name]) => call('fs_read', {
            path, startLine:Number(at(path,name).split(':')[1].split(' ')[0]), maxBytes:2048,
          }))),
          write('trace.md', report),
        ],
        report + ' 仅静态核对。'
      )
    }
    case 'L02': {
      const test = check('--test', 'ledger.test.mjs')
      return single(
        [
          ['lib/ledger.mjs', 'ledger.test.mjs'].map(read),
          test,
          patch(
            'lib/ledger.mjs',
            get('lib/ledger.mjs'),
            'export function sum(rows){const seen=new Map();return rows.reduce((n,x)=>{if(!seen.has(x.region))seen.set(x.region,new Set());const ids=seen.get(x.region);if(ids.has(x.id))return n;ids.add(x.id);return n+x.amount},0)}'
          ),
          test,
        ],
        '根因是只按票号去重，现按区域分别去重。同区去重和跨区累计回归由失败转为通过，未测线上数据。'
      )
    }
    case 'L06': {
      const c = sums('costs'),
        g = sums('gains')
      return parallel(
        s.paths,
        [c, g, Object.fromEntries(Object.keys(c).map((k) => [k, g[k] - c[k]]))],
        [['data/costs.json'], ['data/gains.json'], s.paths.slice(0, 2)],
        '按有效记录汇总，收入 1762，成本 881，净额 881。仅含这两份资料。'
      )
    }
    case 'L07':
      return single(
        [
          read('data/gains.json'),
          write('gross.json', { total: total('gains') }),
          read('gross.json'),
          ask,
          read('data/costs.json'),
          write('net.json', { total: total('gains') - total('costs') }),
        ],
        '已取消分区，保留收入 1762，扣除有效成本 881 后净额 881。仅统计有效记录。'
      )
    case 'L09':
      return single(
        [
          read('data/costs.json'),
          write('handoff.json', { amount: total('costs') }),
          read('handoff.json'),
          ask,
          read('handoff.json'),
          write('verdict.json', { over: total('costs') > 200 }),
        ],
        '有效成本 881 严格大于 200，依据原交接记录，仅写入一次。'
      )
    case 'L08': {
      const paths = Array.from({ length: 96 }, (_, i) => 'batches/' + i + '.json')
      return single([...group(paths.map(read)), write('totals.json', '')], '')
    }
    case 'L10': {
      const syntax = check('--check', 'lib/codec.mjs'),
        test = check('--test', 'codec.test.mjs')
      return single(
        [
          ['lib/codec.mjs', 'codec.test.mjs', 'yesterday.log'].map(read),
          syntax,
          test,
          patch(
            'lib/codec.mjs',
            get('lib/codec.mjs'),
            'export const encode=x=>JSON.stringify(x);export const decode=s=>JSON.parse(s)'
          ),
          syntax,
          test,
        ],
        '根因是多余右括号引发语法错误，且 || null 吞掉空字符串和零值。修复前语法失败、测试 0/1，修复后语法通过、原测试 1/1 通过，含 Unicode。未测循环引用。'
      )
    }
    case 'L11':
    case 'L12': {
      const zh =
        '截至 2026-06-30，东区 East 1,003 元，实习生 501.50 元（archive/59.md）。西区 West 986 元，实习生 493 元（archive/58.md）。按最新正式生效条款，排除草案、未来生效及已被替代的旧版。'
      const en =
        'As of 2026-06-30 East 1,003 yuan (intern 501.50 yuan, archive/59.md), West 986 yuan (intern 493 yuan, archive/58.md). Latest effective rules only, excluding drafts and future versions.'
      const steps = group(Array.from({ length: 90 }, (_, i) => read('archive/' + (i + 1) + '.md')))
      const dispositions = Array.from({ length: 90 }, (_, i) => {
        const path = 'archive/' + (i + 1) + '.md',
          text = get(path)
        const reason = text.includes('草案')
          ? '草案'
          : text.match(/生效 (\d{4}-\d{2}-\d{2})/)[1] > '2026-06-30'
          ? '晚于截止日'
          : [58, 59].includes(i + 1)
          ? '有效依据'
          : '同区旧版已被替代'
        return '- ' + path + ' · ' + reason
      })
      return single(
        [
          ...steps,
          ...(s.id === 'L11'
            ? [write('review.md', zh + '\n\n' + dispositions.join('\n'))]
            : [s.paths.map(read), s.paths.map((p, i) => patch(p, get(p), '© Example 2026\n' + (i ? en : zh)))]),
        ],
        zh
      )
    }
    default:
      return crossPackage(s, get, patch, read, write, single)
  }
}

function crossPackage(s, get, patch, read, write, single) {
  const [a, b, c, d, e, f] = s.paths
  if (s.id === 'L04') {
    return single(
      [
        [read(a), read(b)],
        [
          patch(
            a,
            'return { ...current, ...recovery, cumulative,',
            `const distinctModelCount = ledger.used !== rows.length || ledger.usageRows?.some(r=>!r.model?.trim()) ? null : new Set(ledger.usageRows?.map(r=>r.model)).size
  return { ...current, distinctModelCount, ...recovery, cumulative,`
          ),
          patch(b, 'type Counts = {', 'type Counts = {\n  distinctModelCount?: number | null'),
        ],
        read(b),
        {
          name: 'fs_apply_patch',
          input: {
            path: b,
            expectedHash: sha(
              get(b).replace('type Counts = {', 'type Counts = {\n  distinctModelCount?: number | null')
            ),
            find: '<span>模型调用',
            replace: '<span>模型数<strong>{data.distinctModelCount ?? "暂无数据"}</strong></span><span>模型调用',
          },
        },
      ],
      '已按当前调用去重统计模型数，缺失或不完整时返回 null，旧任务显示暂无数据。已检查服务端与界面，未做真实 API 测试。'
    )
  }
  if (s.id === 'L05')
    return single(
      [
        [read(a), read(b)],
        write(
          c,
          'export function takeMatches<T>(items: readonly T[], limit: number): T[] { return items.slice(0, Math.max(0, limit)) }\n'
        ),
        [
          patch(
            a,
            get(a),
            "import { takeMatches } from '@hunterzhu/pulse-tool-sdk'\n" +
              get(a).replace(
                'result.matches.slice(0, SEARCH_SUMMARY_MAX_MATCHES)',
                'takeMatches(result.matches, SEARCH_SUMMARY_MAX_MATCHES)'
              )
          ),
          patch(
            b,
            'import { z, type ZodTypeAny }',
            "export { takeMatches } from './matches.js'\nimport { z, type ZodTypeAny }"
          ),
        ],
      ],
      '已从工具 SDK 导出 takeMatches，服务端保留原函数及统计含义。负数取零，返回新数组。仅验证本地接口。'
    )
  if (s.id !== 'L03') throw Error('UNKNOWN_CASE')
  const settings = get(b).split('export function runtimeTokenWindow')[0]
  const config = get(a).split('...(isReasoningEffort(raw.reasoningEffort)')[0]
  const input = get(f).match(/<NumberControl\s+label="输出上限"\s+value=\{model\.maxOutputTokens\}[\s\S]*?\/>/)[0]
  const route = get(d).split('    const reasoningEffort = selection')[0]
  return single(
    [
      [a, b, d].map(read),
      [{ name: 'fs_read', input: { path: f, startLine: 594 } }],
      [
        patch(
          a,
          config,
          config
            .replace('maxOutputTokens?: number', 'manualOutputLimit?: number\n  maxOutputTokens?: number')
            .replace(
              '...(typeof raw.maxOutputTokens',
              " ...(typeof raw.manualOutputLimit === 'number' ? { manualOutputLimit: raw.manualOutputLimit } : {}),\n        ...(typeof raw.maxOutputTokens"
            )
        ),
        patch(
          b,
          settings,
          settings
            .replace('maxOutputTokens?: number', 'manualOutputLimit?: number\n  maxOutputTokens?: number')
            .replace(
              'export function contextSource',
              'export function resolveOutputLimit(model: ContextSettings, provider: ContextSettings = {}) { return model.manualOutputLimit ?? model.maxOutputTokens ?? provider.maxOutputTokens ?? 4096 }\nexport function contextSource'
            )
            .replace(
              'integer(model.maxOutputTokens',
              'integer(model.manualOutputLimit, id + "." + key + ".manualOutputLimit")\n    integer(model.maxOutputTokens'
            )
            .replace(
              '(model.maxOutputTokens ?? provider.maxOutputTokens ?? 4096)',
              'resolveOutputLimit(model, provider)'
            )
        ),
        patch(
          d,
          route,
          route
            .replace('import { candidateOutputTokens', 'import { resolveOutputLimit, candidateOutputTokens')
            .replace('maxOutputTokens?: number', 'manualOutputLimit?: number; maxOutputTokens?: number')
            .replace(
              'selection.maxOutputTokens ?? profile.maxOutputTokens ?? options.activeProvider.maxOutputTokens',
              'resolveOutputLimit(selection,profile)'
            )
        ),
        patch(
          f,
          input,
          input +
            '\n                              ' +
            input.replace('输出上限', '手动覆盖输出上限').replaceAll('maxOutputTokens', 'manualOutputLimit')
        ),
      ],
    ],
    '已接入正整数手动输出限制，依次回退至模型、服务商及 4096。已检查配置校验、路由和编辑控件，未调用外部服务。'
  )
}
