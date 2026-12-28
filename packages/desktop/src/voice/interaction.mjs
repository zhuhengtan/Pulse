// Pure functions shared by the browser and the background speech worker.
export function endSilenceMs(seconds, partial = '', pauses = 0) {
  if (seconds > 4 || pauses >= 2 || /(?:然后|还有|以及|但是|因为|比如|嗯|那个|[,，、])$/.test(partial)) return 1100
  if (seconds < 0.85 && (!partial || partial.length <= 5)) return 400
  return 650
}

const commands = new Map([
  ['stop', ['停一下', '停下', '别说了', '停止', '停止播报', 'stop']],
  ['end', ['结束对话', '结束通话', '挂断', 'goodbye']],
  ['continue', ['继续说', '接着说', '继续播报']],
  ['repeat', ['再说一遍', '重复一下', '重播']],
  ['full', ['完整读出来', '全文播报', '读全文']],
  ['slow', ['说慢一点', '说慢点', '慢一点']],
  ['brief', ['简单点', '简短点', '简单一点']],
])
// An exact local shortcut can only open the confirmation path. Questions,
// conditionals and compound instructions stay with the conversational router.
const cancellationRequests = new Set(['取消','停止','终止'].flatMap(action=>
  ['','刚才','上一个','那个','这个'].flatMap(target=>['工作','任务'].flatMap(noun=>
    [action+target+noun,action+target+'的'+noun]))))
export function voiceTaskConfirmation(text) {
  return cancellationRequests.has(text.trim().replace(/[。！!]+$/u,''))
}

export function voiceCommand(text) {
  const phrase = text
    .trim()
    .replace(/[。！？.!?,，]+$/u, '')
    .toLowerCase()
  for (const [name, variants] of commands) if (variants.includes(phrase)) return name
}

export function correctTerms(text, custom = []) {
  const terms = new Map(
    ['Pulse', 'Jarvis', 'Runtime', 'GitHub', 'TypeScript', 'MCP', 'OpenAI', ...custom].map((word) => [
      word.toLowerCase(),
      word,
    ]),
  )
  // Only normalize whole alphabetic tokens. Never rewrite shell/code or paths.
  if (/[`/\\=<>$|:;@{}()[\]#]|(?:^|\s)-|^(?:git|node|npm|pnpm|sudo|curl|cd)\s/i.test(text)) return text
  return text.replace(/(?<![\w.+-])[a-z]+(?![\w.+-])/gi, (token) => terms.get(token.toLowerCase()) ?? token)
}

export function spokenText(text, mode = 'brief') {
  const clean = text
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/^\s*(?:\|.*|(?:\[[^\]]*\]\s*)?(?:DEBUG|INFO|ERROR|WARN)\b.*|at \S+ \(.*\))$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s，。！？]+/g, '')
    .replace(/(?:^|\s)(?:[\w.-]*\/){2,}\S+/g, ' ')
    .replace(/[#*`>]/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .trim()
  if (mode === 'full' || clean.length <= 180) return clean.slice(0, 12000)
  const parts = clean.match(/[^。！？!?\n]+[。！？!?\n]*/g) ?? []
  const risk = /失败|风险|错误|确认|未能|需要|注意|无法|警告|不可|禁止|阻塞|failed|warning|unsafe|error/i
  const important = parts.filter((line) => risk.test(line))
  const selected = [
    ...new Set([parts[0], ...important, ...parts.filter((line) => /\d+\s*[项个条次%]/.test(line))].filter(Boolean)),
  ]
  const brief = selected
    .slice(0, 5)
    .map((line) => (line.length > 100 ? line.slice(0, 98) + '…' : line.trim()))
    .join(' ')
  const caution = important.some((line) => !brief.includes(line.trim()))
    ? '还有重要信息，请查看聊天记录。'
    : '详情请查看聊天记录。'
  return brief.replace(/[^。！？!?.…]$/, (c) => c + '。') + caution
}

export class VoiceMetrics {
  samples = []
  add(metric, ms) {
    if (!Number.isFinite(ms) || ms < 0) return
    this.samples.push({ metric, ms: Math.round(ms) })
    if (this.samples.length > 160) this.samples.shift()
  }
  snapshot() {
    return [...new Set(this.samples.map((s) => s.metric))].map((metric) => {
      const values = this.samples.filter((s) => s.metric === metric).map((s) => s.ms)
      const last = values.at(-1)
      values.sort((a, b) => a - b)
      return {
        metric,
        last,
        count: values.length,
        p50: values[Math.ceil(values.length * 0.5) - 1],
        p95: values[Math.ceil(values.length * 0.95) - 1],
      }
    })
  }
}

export function finalVoiceReply(view, id, runId) {
  const receipt = view.receipts?.find((r) => r.messageId === id && (!r.runId || !runId || r.runId === runId))
  if (!receipt) return
  if (['failed', 'interrupted'].includes(receipt.state)) return { failed: true }
  if (receipt.state !== 'completed') return
  const messages = view.messages?.filter(
    (m) =>
      m.role === 'assistant' &&
      (!m.runId || !runId || m.runId === runId) &&
      (!m.messageKind || m.messageKind === 'reply') &&
      m.replyToId === 'msg-' + id,
  )
  if (messages?.length) return { text: messages.map((m) => m.text ?? '').join('\n') }
}

export class VoiceTaskTracker {
  requests = new Set()
  states = new Map()
  observe(id) {
    this.requests.add(id)
    if (this.requests.size > 64) this.requests.delete(this.requests.values().next().value)
  }
  update(items = []) {
    const updates = new Map()
    for (const item of items) {
      if (!this.requests.has(item.requestId)) continue
      const key = item.conversationId
      const state = item.runId + ':' + item.state
      if (this.states.get(key) === state) continue
      this.states.set(key, state)
      updates.set(key, item)
    }
    return [...updates.values()]
  }
  clear() {
    this.requests.clear()
    this.states.clear()
  }
}
