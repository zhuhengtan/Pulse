// Caller-supplied sensitivity can only require more protection. A denied
// secret must never be put in the observation queue, even after confirmation.
export const credential =
  /(?:\bsk-[a-z0-9_-]{16,}|bearer\s+[a-z0-9._-]{10,}|(?:api[_ -]?key|password|access[_ -]?token|密码|密钥)\s*[:=：]\s*\S+)/i
export function requiresBoundConfirmation(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const call = value as Record<string, unknown>
  const name = call.toolName ?? call.name
  if (name === 'work.stop') return true
  if (name !== 'jarvis.observe') return false
  const input = (call.input ?? call.arguments) as Record<string, unknown> | undefined
  if (!input || typeof input.content !== 'string') return true
  return input.sensitive === true || input.title !== undefined || !publicPreferences.has(input.content)
}

// Closed values only. Never infer "safe" from a missing label, a short
// payload or a model-provided sensitive=false. No prefix matching.
const publicPreferences = new Set(
  ['红色','橙色','黄色','绿色','青色','蓝色','紫色','黑色','白色','深色模式','浅色模式','中文','英文','简短回答','详细回答']
    .flatMap(value => ['喜欢','我喜欢','偏好','我偏好'].map(prefix => prefix + value))
)
