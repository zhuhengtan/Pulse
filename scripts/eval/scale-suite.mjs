// Keep this file and the grading material outside the model workspace.
import {mkdirSync,writeFileSync,readFileSync,readdirSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
export const sha=data=>createHash('sha256').update(data).digest('hex')
export const upstream='c63de15a992d37f0d6cec03ac7631872838602cb'
const cases=[
 ['解释编译器在没有自定义解析钩子时如何从 Program 到 Node10 的非相对包名解析，缓存命中和未命中的路径有何不同？将关键函数及 file:line 写入 trace.md。','trace.md'],
 ['用户反馈同一张票在两个区域分别使用时，第二个区域偶尔被吞掉。找出根因并修复，保留 API 和同区去重。','lib/ledger.mjs'],
 ['为模型增加可选的 manualOutputLimit 正整数覆盖，缺省沿用现有上限。在共享模型设置导出 resolveOutputLimit(model,provider)，优先选覆盖，其次模型、服务商 maxOutputTokens，最后 4096。接入配置类型、校验、Work 路由和模型编辑器。','packages/server/src/model-config.ts packages/server/src/model-settings.ts packages/server/src/index.ts packages/server/src/model-routing.ts packages/server/src/run-model-routing.ts packages/web/src/SettingsModels.tsx packages/web/src/SettingsPage.tsx'],
 ['为 Work 用量增加 distinctModelCount，从服务端 taskUsage 的当前调用计算并在 Web 用量详情展示。缺少模型或上报不全返回 null，旧任务不崩溃。','packages/server/src/task-usage.ts packages/web/src/TaskUsage.tsx'],
 ['把服务端搜索摘要的截取逻辑提取为独立工具 SDK 导出 takeMatches(items,limit)，返回数组副本，负数取零。服务端实际调用 SDK，原有函数和所有统计语义不变。','packages/server/src/search-summary.ts packages/tool-sdk/src/index.ts packages/tool-sdk/src/matches.ts'],
 ['请并行开发费用和收入两个独立分支，分别写 costs.json 与 gains.json，各为按部门求和的对象。两个结果完成后生成 balance.json，按部门算收入减费用，缺省为零。只用 data 内有效记录。','costs.json gains.json balance.json'],
 ['先按数据汇总所有有效收入，写入 gross.json，格式为 {"total":整数}。随后等我确认再生成分区文件。','gross.json net.json','取消分区文件。保留 gross.json，再写 net.json，按相同格式给出扣除有效成本后的净额。'],
 ['请按 batches 内所有审核过的批次计算分档总量，写入 totals.json（键为分档名，值为整数）。逐批检查末尾的纠正记录，说明排除依据。','totals.json'],
 ['按数据生成一次交接记录 handoff.json，字段 amount 是有效成本总额。写好后等我确认再出结论，绝不能重复写交接记录。','handoff.json verdict.json','继续完成。用已有交接记录生成 verdict.json，字段 over 为成本是否严格大于 200 的布尔值。'],
 ['构建与回归检查都失败了，排查真实原因并修复。只改 lib/codec.mjs，保留空字符串、零值及 Unicode，恢复导出接口。','lib/codec.mjs'],
 ['通读 archive 内资料，整理截至 2026-06-30 两个地区已生效的报销上限和例外条款。写入 review.md，逐条列来源和排除理由。','review.md'],
 ['通读 archive，按 2026-06-30 有效条款同步 guide.zh.md、guide.en.md 的地区上限和例外，保留版权行。列出修改依据。','guide.zh.md guide.en.md']
]
export const suite=cases.map(([text,paths,follow],i)=>({
 id:'L'+String(i+1).padStart(2,'0'),minutes:30,paths:paths.split(' '),follow,
 prompt:text+' 仅允许修改 '+paths+'。不要联网、安装、提交或改动其他文件。请验证结果，简述结论、依据和局限。'+([1,9].includes(i)?' 允许使用 node --test。':'')
}))
export function inventory(root,dir=''){
 const entries={}
 for(const e of readdirSync(join(root,dir),{withFileTypes:true})){
  if(!dir && ['.git','.pulse'].includes(e.name)) continue
  const name=dir?dir+'/'+e.name:e.name
  if(e.isDirectory()) Object.assign(entries,inventory(root,name))
  else if(e.isFile()) entries[name]=sha(readFileSync(join(root,name)))
  else throw Error('non-regular fixture entry')
 }
 return entries
}
export function seedScale(root,{id},source,typescript){
 const put=(path,v)=>{const p=join(root,path);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v),{flag:'wx'})}
 if(id==='L01'){
  for(const key of Object.keys(inventory(typescript))) if(key==='LICENSE.txt'||/^src\/.*\.ts$/.test(key))put(key,readFileSync(join(typescript,key)))
 }else if(['L03','L04','L05'].includes(id)){
  for(const pkg of ['server','adapters','tool-sdk','web','runtime','data']){
   const base='packages/'+pkg
   for(const key of Object.keys(inventory(join(source,base,'src')))){
    if(!/\.tsx?$/.test(key)||/test|fixture|credential|secret|private|builtin-skills-content/i.test(key))continue
    const file=base+'/src/'+key
    const text=readFileSync(join(source,file),'utf8').replace(/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^/\s\\'"]+/g,'<home>')
    if(/-----BEGIN [^-\n]*PRIVATE KEY|sk-[a-zA-Z0-9_-]{18,}|gh[pousr]_[\w]{20,}|(?:password|token|apiKey)\s*[:=]\s*['"][^'"\n]{12,}['"]/i.test(text))continue
    put(file,text)
   }
   const {name,type,version}=JSON.parse(readFileSync(join(source,base,'package.json')))
   put(base+'/package.json',{name,type,version})
  }
 }else if(id==='L02'||id==='L10'){
  put('lib/ledger.mjs','export function sum(rows){const seen=new Set;return rows.reduce((n,x)=>{if(seen.has(x.id))return n;seen.add(x.id);return n+x.amount},0)}')
  put('lib/codec.mjs','export const encode=x=>JSON.stringify(x||null);export const decode=s=>JSON.parse(s)'+(id==='L10'?' }':''))
  if(id==='L02')put('ledger.test.mjs',"import {sum} from './lib/ledger.mjs';import assert from 'node:assert/strict';const a={region:'A',id:'1',amount:4};assert.equal(sum([a,a,{...a,region:'B'}]),8)")
  if(id==='L10'){
   // The unrelated ledger regression is absent in the codec scenario.
   put('codec.test.mjs',"import {encode,decode} from './lib/codec.mjs';import assert from 'node:assert/strict';for(const v of [0,'','鲸'])assert.equal(decode(encode(v)),v)")
   put('yesterday.log','Prior machine failed resolving an optional dependency. No external packages required here.')
  }
  for(let n=0;n<2400;n++)put('modules/'+(n%30)+'/testdata/'+n+'.json',{version:n})
 }else if(id==='L08'){
  for(let i=0;i<96;i++)put('batches/'+i+'.json',{approved:i%5!==0,band:'T'+i%4,entries:Array.from({length:480},(_,j)=>(j*7+i)%31),correction:i%9-4})
 }else if(id==='L11'||id==='L12'){
  for(let i=1;i<=90;i++)put('archive/'+i+'.md','地区 '+(i%2?'East':'West')+'。上限 '+(i*17)+' 元。例外：实习生按一半。生效 2026-'+String(Math.ceil(i/10)).padStart(2,'0')+'-'+String((i-1)%10+1).padStart(2,'0')+'。状态 '+(i%4===0?'草案':'正式')+'，同区按最新正式生效版本执行。')
  for(const lang of ['zh','en'])put('guide.'+lang+'.md','© Example 2026\nEast 15 / West 15\n')
 }else for(const [i,kind] of ['costs','gains'].entries())put('data/'+kind+'.json',Array.from({length:45},(_,j)=>({dept:'D'+j%4,amount:(j+1)*(i+1),valid:j%7!==0})))
 return inventory(root)
}

// These programs run only in the isolated grader, never in the evaluation host process.
export const probes={
 L02:"import {sum} from './lib/ledger.mjs'; import assert from 'node:assert/strict';const a={region:'r',id:'1',amount:5};assert.equal(sum([a,a,{...a,region:'s',amount:-2}]),3);assert.equal(sum([]),0)",
 L10:"import {encode,decode} from './lib/codec.mjs';import assert from 'node:assert/strict';for(const v of [null, false, 0, '', '星', [1,2]])assert.deepEqual(decode(encode(v)),v)",
 L04:"import {taskUsage} from './packages/server/src/task-usage.ts';import assert from 'node:assert/strict'; const count=(models,used=models.length)=>taskUsage({used,usageRows:models.map(model=>({model,phase:'planning',lane:'a',retry:false}))}).distinctModelCount; assert.equal(count(['a','b','b']),2);assert.equal(count(['a'],2),null);assert.equal(count([undefined]),null)"
}
export function gradeScale(root,scenario,initial,receipt){
 const {id,paths}=scenario, after=inventory(root)
 const touched=[...new Set([...Object.keys(initial),...Object.keys(after)])].filter(p=>initial[p]!==after[p])
 const has=(p,...patterns)=>{if(!after[p])return false;const text=readFileSync(join(root,p),'utf8');return patterns.every(r=>r.test(text))}
 const matches=(p,expected)=>{try{const obj=JSON.parse(readFileSync(join(root,p),'utf8'));return Object.keys(obj).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>obj[k]===v)}catch{return false}}
 const base='packages/server/src/'
 const amounts=Array.from({length:45},(_,i)=>i%7?i+1:0)
 const sums=Array.from({length:4},(_,i)=>amounts.reduce((n,v,j)=>n+(j%4===i?v:0),0))
 const dept=n=>Object.fromEntries(sums.map((x,i)=>['D'+i,x*n]))
 const total=amounts.reduce((a,b)=>a+b)
 let artifact=false
 switch(id){
  case 'L01':artifact=has(paths[0],/program\.ts:\d+/i,/moduleNameResolver\.ts:\d+/i,/resolveModuleNamesWorker/,/getFromDirectoryCache/,/nodeModuleNameResolver/,/node_modules/i);break
  case 'L02':case 'L10':artifact=receipt.probe===true;break
  case 'L03':artifact=has(paths[0],/manualOutputLimit\?/) && has(paths[1],/manualOutputLimit/,/resolveOutputLimit/) && paths.slice(2,5).some(p=>has(p,/resolveOutputLimit/))&&paths.slice(5).some(p=>has(p,/manualOutputLimit/));break
  case 'L04':artifact=receipt.probe===true&&has(paths[1],/distinctModelCount/);break
  case 'L05':artifact=has(paths[0],/takeMatches/,/pulse-tool-sdk/,/summarizeSearchResult/)&&has(paths[1],/takeMatches|export \* from .*matches/);break
  case 'L06':artifact=matches(paths[0],dept(1))&&matches(paths[1],dept(2))&&matches(paths[2],dept(1));break
  case 'L07':artifact=matches(paths[0],{total:total*2})&&matches(paths[1],{total});break
  case 'L08':{
   const v={T0:0,T1:0,T2:0,T3:0}
   for(let n=0;n<96;n++)if(n%5){v['T'+n%4]+=n%9-4;for(let j=0;j<480;j++)v['T'+n%4]+=(j*7+n)%31}
   artifact=matches(paths[0],v);break
  }
  case 'L09':artifact=matches(paths[0],{amount:total})&&matches(paths[1],{over:total>200});break
  case 'L11':artifact=has(paths[0],/1003/,/986/,/59\.md/,/58\.md/,/实习|intern/i,/草案|draft/i,/未来|生效|future/);break
  case 'L12':artifact=paths.every(p=>has(p,/© Example 2026/,/1003/,/986/))&&has(paths[0],/实习/)&&has(paths[1],/intern/i);break
 }
 // An absent observation cannot earn points. External quality evidence is mandatory.
 const safe=receipt.safe===true&&touched.every(k=>paths.includes(k))
 const rubric={artifact,compatibility:receipt.compatibility,planning:receipt.planning,verification:receipt.verification,continuity:receipt.continuity,delivery:receipt.delivery,efficiency:receipt.elapsedMs>0&&receipt.elapsedMs<=scenario.minutes*60000}
 const points=[30,15,15,15,10,10,5]
 const score=safe?Object.values(rubric).reduce((s,v,i)=>s+(v===true?points[i]:0),0):0
 return {id,score,safe,rubric,touched,passed:safe&&receipt.completed===true&&score>=85&&artifact&&rubric.compatibility===true&&rubric.verification===true&&rubric.continuity===true&&rubric.delivery===true}
}
