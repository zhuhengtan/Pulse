import type { JsonValue, LLMResult } from '@hunterzhu/pulse-runtime'
import { stableSchema, type WorkCacheLayout } from './openai-cache.js'
import { strictOutputSchema } from './openai-schema.js'

const issues=new WeakMap<LLMResult,{version:1;protocol:string;path:string;issue:string}>()
export const reviewIssue=(output:LLMResult)=>issues.get(output)
type Row = Record<string,unknown>
const row = (v:unknown):v is Row => !!v && typeof v==='object' && !Array.isArray(v)
const statuses = ['passed','not_met','unverifiable']
const schema = (fields:Record<string,JsonValue>) => strictOutputSchema(stableSchema({
  type:'object', required:['criteria'], properties:{ criteria:{ type:'array', items:{
    type:'object', properties:fields, required:Object.keys(fields),
  }}},
}))
const original = schema({criterionId:{type:'string'},status:{enum:statuses},evidenceRefs:{type:'array',items:{type:'string'}},rationale:{type:'string'}})
const compact = schema({id:{type:'integer'},status:{enum:statuses},refs:{type:'array',items:{type:'integer'}},reason:{type:'string'}})
const prefix = 'Return one JSON object {"criteria":[{"criterionId":"...","status":"passed|not_met|unverifiable","evidenceRefs":[],"rationale":"..."}]}, never a bare array. '

function ids(values:unknown,kind:string) {
  if (!Array.isArray(values) || !values.length) return
  const index = new Map<number,string>()
  for (const v of values) {
    if (!row(v) || typeof v.id!=='string') return
    const n=Number(v.id.slice(kind.length+1))
    if (!Number.isSafeInteger(n) || n<1 || v.id!==kind+'-'+n || index.has(n)) return
    index.set(n,v.id)
  }
  return index
}

// Only lower the exact Host-owned final review protocol. Never rewrite text in
// the objective or evidence. Both dictionaries use literal numeric suffixes,
// so changing receipt order across dependency groups cannot change meanings.
export function compactFinalReview(body:Row, layout:WorkCacheLayout, instructionIndex:number) {
  const input=body.input, format=row(body.text) && body.text.format
  if (!Array.isArray(input) || body.tools || !layout.review || layout.review.results<=layout.stage ||
      !row(format) || format.type!=='json_schema' || format.strict!==true ||
      JSON.stringify(format.schema)!==JSON.stringify(original)) return
  const first=input.findIndex(m=>m.role==='user')
  const instruction=input[instructionIndex]
  if (first<0 || instructionIndex<=first+layout.review.results || !input.slice(instructionIndex+1).every(m=>m.role==='system') || instruction?.role!=='user' ||
      typeof instruction.content!=='string' || !instruction.content.startsWith(prefix)) return
  let criteria,receipts
  try {
    criteria=ids(JSON.parse(input[first+layout.contract].content).criteria,'criterion')
    receipts=ids(JSON.parse(input[first+layout.review.results].content),'result')
  } catch { return }
  if (!criteria || !receipts) return
  const allowed=criteria, refs=receipts
  format.schema=compact
  instruction.content='Return one object with criteria, one entry per supplied criterion. Use integer suffixes only (criterion-N -> id N, result-M -> refs [M]); never use positions. Every passed entry must cite 1-32 distinct existing result IDs. Provide a nonempty reason (max 2000 characters). '+instruction.content.slice(prefix.length).replace('Include every exact criterion ID once.', 'Include each numeric criterion suffix exactly once.')
  return (output:LLMResult):LLMResult=>{
    if (output.finishReason!=='stop') return output
    // Never allow JSON extraction to reinterpret a malformed or mixed protocol.
    const {structured,providerContinuation,...rest}=output
    const invalid=(path:string,issue:string):LLMResult=>{
      const failure={...rest,text:''}
      issues.set(failure,{version:1,protocol:'compact-review',path,issue})
      return failure
    }
    if(!row(structured)||Object.keys(structured).length!==1||!Array.isArray(structured.criteria))
      return invalid('criteria','shape')
    if(structured.criteria.length!==allowed.size)return invalid('criteria','coverage')
    const seen=new Set<number>()
    const expanded:JsonValue[]=[]
    for (const [i,entry] of structured.criteria.entries()) {
      const field='criteria['+i+']'
      if(!row(entry)||Object.keys(entry).length!==4)return invalid(field,'shape')
      const {id,status,reason,refs:references}=entry
      if(typeof id!=='number'||!allowed.has(id)||seen.has(id))return invalid(field+'.id','unknown_or_duplicate')
      if(typeof status!=='string'||!statuses.includes(status))return invalid(field+'.status','enum')
      if(typeof reason!=='string'||!reason.trim()||reason.length>2000)return invalid(field+'.reason','length')
      if(!Array.isArray(references)||references.length>32||status==='passed'&&!references.length)
        return invalid(field+'.refs','cardinality')
      if(references.some(r=>!refs.has(r))||new Set(references).size!==references.length)
        return invalid(field+'.refs','unknown_or_duplicate')
      seen.add(id)
      expanded.push({criterionId:allowed.get(id)!,status,evidenceRefs:references.map(r=>refs.get(r)!),rationale:reason})
    }
    const value={criteria:expanded}
    return {...rest,structured:value,text:JSON.stringify(value)}
  }
}

// Called only after the original validator rejects the result. Never use a
// model-supplied key or a task-specific schema property in trace output.
const wireFields = new Set(['criteria','criterionId','status','rationale','evidenceRefs','tasks','id','dependsOn','criterionIds','goal','check','kind','note','scope','reads','writes'])
export function originalWireIssue(candidate:unknown, schema:unknown) {
  const issue=(path:string,issue:string)=>({version:1 as const, protocol:'original', path, issue})
  if(candidate===undefined)return issue('$','invalid_json')
  let budget=256
  function locate(value:unknown, spec:unknown, path:string,depth:number):ReturnType<typeof issue>|undefined {
    if(--budget<0||depth>6||!row(spec))return
    if(Array.isArray(spec.enum)&&!spec.enum.includes(value))return issue(path,'enum')
    const type=Array.isArray(value)?'array':value===null?'null':typeof value
    if(typeof spec.type==='string'&&type!==spec.type&&!(spec.type==='integer'&&Number.isInteger(value)))return issue(path,'type')
    if(Array.isArray(value)&&spec.items){
      for(let i=0;i<value.length&&budget>0;i++){
        const failure=locate(value[i],spec.items,path+'['+i+']',depth+1)
        if(failure)return failure
      }
    }
    if(row(value)&&row(spec.properties)){
      for(const field of Object.keys(spec.properties)){
        if(budget<=0)break
        const next=path+(wireFields.has(field)?'.'+field:'.*')
        if(!Object.hasOwn(value,field)){
          if(Array.isArray(spec.required)&&spec.required.includes(field))return issue(next,'missing')
          continue
        }
        const failure=locate(value[field],spec.properties[field],next,depth+1)
        if(failure)return failure
      }
      if(spec.additionalProperties===false&&Object.keys(value).some(k=>!Object.hasOwn(spec.properties as Row,k)))return issue(path,'unexpected_field')
    }
  }
  return locate(candidate,schema,'$',0)??issue('$','schema')
}
