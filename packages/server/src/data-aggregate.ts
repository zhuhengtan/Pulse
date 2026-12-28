import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { resolve, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import { within } from './security.js'

const field = z.string().min(1).max(100)
function protectedField(key:string) {
  const words=key.normalize('NFKC').replace(/\p{Cf}/gu,'')
    .replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/)
  return words.some(w=>/^(?:passwords?|secrets?|tokens?|auth|authorization|credentials?|apikey|privatekey)$/.test(w)) ||
    /(?:password|secret|(?:refresh|access|session|bearer|auth)token|apikey|privatekey|authorization|credential)/.test(words.join(''))
}
const path = z.string().min(1).max(512).describe('A path relative to the primary workspace, using / separators. Do not use an absolute path.')
const scalar = z.union([z.number().finite(),z.string().max(128),z.boolean()])
export const aggregateInput = z.object({
  files:z.array(path).min(1).max(256).optional(),
  directory:path.optional(), extension:z.enum(['json','jsonl','csv']).optional(),
  where:z.array(z.object({field,op:z.enum(['eq','ne','gt','gte','lt','lte']),value:scalar}).strict()).max(12).optional(),
  groupBy:z.array(field).max(4).optional(), operation:z.enum(['sum','count','min','max','average']),
  field:field.optional(), correction:field.optional(), subtract:z.boolean().optional(),
  uniqueBy:z.array(field).min(1).max(4).optional()
}).strict()
type Input=z.infer<typeof aggregateInput>
const group=z.object({key:z.array(scalar),value:z.number().nullable(),count:z.number()})
export const aggregateOutput=z.object({
  files:z.number(),inputHash:z.string(),rows:z.number(),excluded:z.number(),included:z.number(),
  groups:z.array(group),sources:z.array(z.object({path:z.string(),hash:z.string()}))
})
const fail=(code:string):never=>{throw Object.assign(Error(code),{code,retryable:false})}
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex')
const sensitive=/(^|[\\/])(?:\.|id_(?:rsa|ed25519)|(?:credentials?|passwords?|tokens?|secrets?|private|auth|config)(?:\.|[\\/]|$))/i
const privateText=/-----BEGIN [^-\n]*PRIVATE KEY|(?:password|api[-_]?key|access[-_]?token|secret|client[-_]?secret|authorization)["']?\s*[:=,]|(?:sk-|ghp_)[a-zA-Z0-9_-]{18,}/i
async function checked(root:string,p:string,dir=false){
  if (p!=='.' && (sensitive.test(p)||isAbsolute(p)||p.includes('\\')||p.includes(':')||p.split('/').some(v=>!v))) fail('AGGREGATE_PATH_DENIED')
  const resolved=await within(root,p)
  if (resolved!==resolve(root,p) || sensitive.test(relative(root,resolved))) fail('AGGREGATE_PATH_DENIED')
  const info=await lstat(resolved)
  if (dir ? !info.isDirectory() : !info.isFile() || info.nlink!==1 || info.size>1_000_000 || !/\.(?:jsonl?|csv)$/i.test(p)) fail('AGGREGATE_INPUT_DENIED')
  return resolved
}
async function sources(root:string,q:Input){
  if (q.files && !q.directory && !q.extension) {
    if(new Set(q.files).size!==q.files.length) fail('AGGREGATE_DUPLICATE_FILE')
    return [...q.files].sort()
  }
  if(!q.directory || !q.extension || q.files) return fail('AGGREGATE_SELECT_ONE_SOURCE')
  const dir=await opendir(await checked(root,q.directory,true)),paths:string[]=[]
  let visited=0
  for await(const e of dir){
    if(++visited>2048 || paths.length>256) fail('AGGREGATE_LIMIT')
    if(e.name.endsWith('.'+q.extension)) paths.push(q.directory==='.'?e.name:q.directory+'/'+e.name)
  }
  if(!paths.length || paths.length>256)fail('AGGREGATE_EMPTY_OR_LIMIT')
  return paths.sort()
}
function csv(text:string){
  const rows:string[][]=[]
  let line:string[]=[],value='',quoted=false,closed=false
  for(let i=0;i<=text.length;i++){
    const c=text[i]??'\n'
    if(quoted){
      if(c!=='"')value+=c
      else if(text[i+1]==='"'){value+='"';i++}
      else{quoted=false;closed=true}
    }else if(c===','||c==='\n'||c==='\r'){
      if(c!==',' && !line.length && !value && !closed)continue
      line.push(value);value='';closed=false
      if(c!==','){rows.push(line);line=[]}
      if(rows.length>100001 || line.length>512) fail('AGGREGATE_LIMIT')
    }else if(closed)fail('AGGREGATE_INVALID_CSV')
    else if(c==='"'){if(value)fail('AGGREGATE_INVALID_CSV');quoted=true}
    else value+=c
  }
  const header=rows.shift()??[]
  if(header.some(h=>protectedField(h)))fail('AGGREGATE_PRIVATE_DATA')
  if(quoted||!header.length||header.some(h=>!h)||new Set(header).size!==header.length)fail('AGGREGATE_INVALID_CSV')
  return rows.map(row=>{
    if(row.length!==header.length)fail('AGGREGATE_INVALID_CSV')
    return Object.fromEntries(header.map((h,i)=>[h,row[i]]))
  })
}
// Check the original JSON numeral before using the rounded JS number.
function decodeJson(text:string):unknown{
  return JSON.parse(text,(_key:string,value:unknown,ctx?:{source?:string})=>{
    if(typeof value==='number'){
      const raw=ctx?.source
      if(!raw || !Number.isFinite(value) || !Number.isSafeInteger(Math.trunc(value)))fail('AGGREGATE_PRECISION')
      if(raw && /[.eE]/.test(raw) && (/[eE]/.test(raw) || fixed(raw)!==fixed(String(value))))fail('AGGREGATE_PRECISION')
    }
    if(value && typeof value==='object' && !Array.isArray(value) &&
      Object.keys(value).some(k=>protectedField(k) || privateText.test(k+':')))fail('AGGREGATE_PRIVATE_DATA')
    if(typeof value==='string' && privateText.test(value))fail('AGGREGATE_PRIVATE_DATA')
    return value
  })
}
function parseRows(name:string,text:string):unknown[]{
  try{
    if(/\.csv$/i.test(name))return csv(text)
    if(/\.jsonl$/i.test(name))return text.split(/\r?\n/).filter(s=>s.trim()).map(decodeJson)
    const json=decodeJson(text)
    return Array.isArray(json)?json:[json]
  }catch(e){if(e instanceof Error && e.message.startsWith('AGGREGATE_')) throw e;return fail('AGGREGATE_INVALID_DATA')}
}
// Six fixed decimal places. Reject rounding, unsafe values and unrepresentable means.
const scale=1_000_000
function fixed(value:unknown){
  if(typeof value!=='string' && typeof value!=='number')return fail('AGGREGATE_INVALID_NUMBER')
  const raw=String(value)
  if(!/^-?\d+(?:\.\d+)?$/.test(raw))return fail('AGGREGATE_INVALID_NUMBER')
  const [integer,decimal='']=raw.replace(/^-/,'').split('.')
  if(raw.length>40 || decimal.length>6)fail('AGGREGATE_PRECISION')
  const n=BigInt(integer!+decimal.padEnd(6,'0'))*(raw.startsWith('-')?-1n:1n)
  if(!Number.isSafeInteger(Number(n)) || Number(n)/scale!==Number(raw))fail('AGGREGATE_PRECISION')
  return n
}
function calculate(q:Input,sources:{path:string;hash:string;records:unknown[]}[]){
  const groups=new Map<string,{key:z.infer<typeof scalar>[];sum:bigint;min?:bigint;max?:bigint;count:number}>()
  let rows=0,included=0,values=0
  const unique=new Set<string>()
  for(const source of sources)for(const record of source.records){
    if(!record||typeof record!=='object'||Array.isArray(record))fail('AGGREGATE_INVALID_ROW')
    if(++rows>100000)fail('AGGREGATE_LIMIT')
    const get=(k:string):unknown=>{
      if(!record||typeof record!=='object'||Array.isArray(record)||!Object.hasOwn(record,k))return fail('AGGREGATE_MISSING_FIELD')
      return (record as Record<string,unknown>)[k]
    }
    const fieldValue=(k:string)=>{
      const parsed=scalar.safeParse(get(k))
      return parsed.success?parsed.data:fail('AGGREGATE_INVALID_FIELD')
    }
    const fields=(keys:string[])=>keys.map(fieldValue)
    if(q.uniqueBy){
      const id=JSON.stringify(fields(q.uniqueBy))
      if(unique.has(id))fail('AGGREGATE_DUPLICATE_RECORD')
      unique.add(id)
    }
    if(q.where?.some(({field,op,value})=>{
      let v=fieldValue(field)
      if(/\.csv$/i.test(source.path)&&typeof value==='number')v=Number(fixed(v))/scale
      if(typeof v!==typeof value)fail('AGGREGATE_FILTER_TYPE')
      if(op==='eq'||op==='ne')return (v===value)!==(op==='eq')
      if(typeof v!=='number'||typeof value!=='number')return fail('AGGREGATE_FILTER_TYPE')
      return !({gt:v>value,gte:v>=value,lt:v<value,lte:v<=value}[op])
    }))continue
    included++
    const key=fields(q.groupBy??[]),id=JSON.stringify(key)
    if(key.some(privateValue))fail('AGGREGATE_PRIVATE_DATA')
    const g=groups.get(id)??{key,sum:0n,count:0}
    groups.set(id,g)
    if(groups.size>128)fail('AGGREGATE_LIMIT')
    const raw=q.field?get(q.field):1
    for(const item of Array.isArray(raw)?raw:[raw]){
      if(++values>500000)fail('AGGREGATE_LIMIT')
      const v=q.operation==='count'?1n:fixed(item)
      g.count++;g.sum+=v
      if(g.min===undefined||v<g.min)g.min=v
      if(g.max===undefined||v>g.max)g.max=v
    }
    if(q.correction)g.sum+=fixed(get(q.correction))*(q.subtract?-1n:1n)
  }
  return {rows,included,excluded:rows-included,groups:[...groups.values()].map(({key,count,sum,min,max})=>{
    if(q.operation==='average'&&count&&sum%BigInt(count))fail('AGGREGATE_PRECISION')
    const result=q.operation==='count'?BigInt(count):q.operation==='min'?min:q.operation==='max'?max:q.operation==='average'?(count?sum/BigInt(count):undefined):sum
    if(result!==undefined&&!Number.isSafeInteger(Number(result)))fail('AGGREGATE_OVERFLOW')
    if(result!==undefined && q.operation!=='count' && fixed(Number(result)/scale)!==result)fail('AGGREGATE_PRECISION')
    return {key,count,value:result===undefined?null:Number(result)/(q.operation==='count'?1:scale)}
  })}
}

function privateValue(v:unknown){
  if(typeof v!=='string')return false
  const text=v.normalize('NFKC').replace(/\p{Cf}/gu,'')
  return privateText.test(text) || /(?:\bbearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+|github_pat_[\w-]{12,}|(?:refresh|session)[-_ ]?token\s*[:=])/i.test(text)
}

export function assertPublicSelection(q:Input){
  const keys=[q.field,q.correction,...(q.uniqueBy??[]),...(q.groupBy??[]),...(q.where??[]).map(w=>w.field)]
  if(keys.some(k=>k && protectedField(k)))fail('AGGREGATE_PRIVATE_DATA')
  if(q.where?.some(w=>privateValue(w.value)))fail('AGGREGATE_PRIVATE_DATA')
}

export function validateAggregateSourcePaths(q: Input) {
  const absoluteIndex = q.files?.findIndex(file => isAbsolute(file)) ?? -1
  const path = absoluteIndex >= 0 ? `files[${absoluteIndex}]` : q.directory && isAbsolute(q.directory) ? 'directory' : undefined
  if (!path) return
  const message = 'Use a path relative to the primary workspace. Choose the exact authorized file or directory without its workspace prefix.'
  throw Object.assign(Error(message), {
    code: 'INVALID_TOOL_INPUT', retryable: false,
    details: { tool: 'data.aggregate', diagnostics: [{ path, constraint: 'workspace-relative path', message }] }
  })
}

export function publicAggregate(result:z.infer<typeof aggregateOutput>){
  const {sources:_,...summary}=aggregateOutput.parse(result)
  if(summary.groups.some(g=>g.key.some(privateValue)))fail('AGGREGATE_PRIVATE_DATA')
  return summary
}

async function inspectSources(root:string,q:Input,signal?:AbortSignal,parse=false){
  signal?.throwIfAborted()
  // The tool SDK exports plain JSON Schema. Keep cross-field and access
  // validation at the actual read boundary, including freshness checks.
  assertPublicSelection(q)
  if(!q.field && q.operation!=='count'||q.correction && q.operation!=='sum'||q.subtract&&!q.correction)fail('AGGREGATE_INVALID_OPERATION')
  if(await realpath(root)!==root)fail('AGGREGATE_ROOT_CHANGED')
  const files=await sources(root,q), inputs=[]
  let total=0, rows=0
  const versions=new Set<string>()
  for(const path of files){
    signal?.throwIfAborted()
    const name=await checked(root,path)
    const before=await lstat(name)
    const handle=await open(name,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0))
    try{
      const info=await handle.stat()
      if(!info.isFile()||info.nlink!==1||info.size>1_000_000||(total+=info.size)>8_000_000)fail('AGGREGATE_LIMIT')
      if(before.dev!==info.dev||before.ino!==info.ino||await checked(root,path)!==name)fail('AGGREGATE_CHANGED')
      const identity=info.dev+':'+info.ino
      if(versions.has(identity))fail('AGGREGATE_DUPLICATE_FILE')
      versions.add(identity)
      const buffer=Buffer.alloc(info.size+1)
      const {bytesRead}=await handle.read(buffer,0,buffer.length,0)
      if(bytesRead!==info.size||await checked(root,path)!==name)fail('AGGREGATE_CHANGED')
      const after=await lstat(name)
      if(after.dev!==info.dev||after.ino!==info.ino||after.ctimeMs!==info.ctimeMs||after.size!==info.size)fail('AGGREGATE_CHANGED')
      const data=buffer.subarray(0,bytesRead)
      const text=new TextDecoder('utf8',{fatal:true}).decode(data)
      if(privateText.test(text))fail('AGGREGATE_PRIVATE_DATA')
      const records=parse?parseRows(path,text):[]
      if((rows+=records.length)>100000)fail('AGGREGATE_LIMIT')
      inputs.push({path,hash:sha(data),records})
    }finally{await handle.close()}
  }
  signal?.throwIfAborted()
  if(q.directory && JSON.stringify(files)!==JSON.stringify(await sources(root,q)))fail('AGGREGATE_CHANGED')
  const manifest=inputs.map(({path,hash})=>({path,hash}))
  return {inputs,manifest,inputHash:sha(JSON.stringify(manifest))}
}

// Reopen through the same restrictions and hash the full set, including
// excluded rows. Checking freshness never dispatches another computation.
export async function aggregateFingerprint(root:string,q:Input){
  return (await inspectSources(root,q)).inputHash
}
export async function aggregateData(root:string,q:Input,signal?:AbortSignal){
  const {inputs,manifest,inputHash}=await inspectSources(root,q,signal,true)
  const result={files:inputs.length,inputHash,sources:manifest,...calculate(q,inputs)}
  if(Buffer.byteLength(JSON.stringify(result))>64000)fail('AGGREGATE_OUTPUT_LIMIT')
  publicAggregate(result)
  return result
}
