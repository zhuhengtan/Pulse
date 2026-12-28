import type { JsonValue } from '@hunterzhu/pulse-runtime'
import type { CanonicalLLMRequest, ModelCapabilityProfile } from './canonical/types.js'

export function officialOpenAI(provider: string, baseURL?: string) {
  return (provider === 'openai' || provider === 'openai-compatible') &&
    (baseURL ?? 'https://api.openai.com/v1').replace(/\/$/, '') === 'https://api.openai.com/v1'
}

const object = (v: JsonValue | undefined): v is Record<string, JsonValue> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// Compile only the closed, lossless subset of the DSL. Optional, defaulted and
// open-ended properties retain omission semantics in the original local schema.
export function strictOutputSchema(value: JsonValue, depth = 0): JsonValue | undefined {
  if (!object(value) || depth > 9 || (!depth && value.type !== 'object')) return
  const { type, description, properties, required, additionalProperties, items, anyOf, ...rest } = value
  const desc = typeof description === 'string' ? { description } : {}
  if (Object.keys(rest).some(k => k !== 'enum' && k !== 'const')) return
  if (anyOf !== undefined && (type !== undefined || Object.keys(rest).length || !Array.isArray(anyOf) || !anyOf.length)) return
  if (type !== 'object' && (properties !== undefined || required !== undefined || additionalProperties !== undefined)) return
  if (type !== 'array' && items !== undefined) return
  if (Object.keys(rest).length) {
    if (Object.keys(rest).length !== 1) return
    const values = Object.hasOwn(rest, 'const') ? [rest.const!] : rest.enum
    if (!Array.isArray(values) || !values.length) return
    const kind = typeof values[0]
    if (!['number','string','boolean'].includes(kind) || !values.every(x => typeof x === kind) || (type && type !== kind)) return
    return { type: kind, enum: values, ...desc }
  }
  if (Array.isArray(anyOf) && anyOf.length && type === undefined) {
    const options = anyOf.map(item => strictOutputSchema(item, depth + 1))
    if (options.every((s): s is JsonValue => s !== undefined)) return { anyOf: options, ...desc }
    return
  }
  if (type === 'object') {
    if (!object(properties) || additionalProperties !== undefined && additionalProperties !== false) return
    const keys = Object.keys(properties)
    if (!Array.isArray(required) || keys.length !== required.length || keys.some(k => !required.includes(k))) return
    const fields = Object.create(null) as Record<string, JsonValue>
    for (const key of keys) {
      const child = strictOutputSchema(properties[key]!, depth + 1)
      if (child === undefined) return
      fields[key] = child
    }
    return { type, properties: fields, required: keys, additionalProperties: false, ...desc }
  }
  if (type === 'array' && items) {
    const child = strictOutputSchema(items, depth + 1)
    if (child !== undefined) return { type, items: child, ...desc }
  }
  if (typeof type === 'string' && ['string','number','integer','boolean','null'].includes(type)) return { type, ...desc }
}

export function prepareOpenAIOutput(request: CanonicalLLMRequest, capability: ModelCapabilityProfile, provider: string, baseURL?: string): ModelCapabilityProfile {
  const format = request.structuredOutput
  if (!format || !officialOpenAI(provider, baseURL) || capability.structuredOutput !== 'native_strict') return capability
  const schema = strictOutputSchema(format.schema)
  if (schema !== undefined) {
    request.structuredOutput = { ...format, schema }
    return capability
  }
  return { ...capability, structuredOutput: object(format.schema) && format.schema.type === 'object' ? 'json_object_only' : 'unsupported' }
}
