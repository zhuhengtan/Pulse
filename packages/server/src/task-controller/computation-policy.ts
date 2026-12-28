import {directText} from './directives.js'
/** Only call with direct user instructions or the reason on a human denial.
 * Model goals may narrow the scope of a stop, never grant permission. */
const calculation = /汇总|统计|计算|处理数据|数据处理|核算|对账|\b(?:aggregat\w*|calculat\w*|comput\w*|totals?|process data|summ?ing)\b/i
const stop = /(?:拒绝|不要|禁止|不得|不许|取消|停止|暂停|不允许|不能|别再|终止|不再|不用)(?:再|继续|任何|本次|上面|刚才|这个|之前|这项|整个|数据|批量|这批|这次|本轮|对|的|\s){0,12}(?:汇总|统计|计算(?!器)|处理数据|数据处理|核算|对账)|(?:别|不用|不要)(?:再)?算了|\b(?:cancel|stop|halt|pause|do not|never|don't|abort)\s+(?:(?:the|this|any|previous|batch|data|further)\s+){0,5}(?:aggregat\w*|calculat\w*|comput\w*|process(?:ing)? (?:this |the )?data)\b/i
// Only a direct, affirmative instruction can release an earlier stop.
const resume = /^(?:(?:请|现在|可以|麻烦|我|已|确认|同意|允许|你|再|\s){0,10}(?:重新授权|重新允许|恢复执行|恢复|重新开始|明确同意)(?:继续|这项|批量|数据|本次|的|\s){0,8}(?:汇总|统计|计算(?!器)|处理数据|核算|对账)|(?:please )?(?:reauthorize|resume) (?:the |batch ){0,2}(?:calculation|aggregation)\b)/i

export function calculationDecision(text:string):'stop'|'resume'|undefined {
  let decision:'stop'|'resume'|undefined
  const direct=directText(text.normalize('NFKC'))
  for(const part of direct.split(/[。!;,\n]|(?<=\.)\s+|(?:但是|但|\bbut\b)/i)){
    const clause=part.trim()
    const instruction=clause.replace(/(?:不要|别|无需|不必)(?:暂停|停止|取消|终止)|\b(?:don't|do not|never) (?:stop|cancel|pause|halt)\b/gi,' ')
    if(stop.test(instruction)||/(?:数据|计算|统计|核算).{0,8}(?:先放一放|等我确认再算|稍后再算)/.test(instruction))decision='stop'
    else if(resume.test(clause)&&!/[?吗么]|是否|能否|可否|如果|前提|条件|之前|之后|以后|再说|等我|暂缓|\b(?:if|unless|after|when)\b/i.test(clause))decision='resume'
  }
  return decision
}

type Stage = {id:string;goal:string;dependsOn:string[]}
export function stoppedStages(tasks:Stage[]){
  const ids=new Set(tasks.filter(t=>calculation.test(t.goal)).map(t=>t.id))
  // Unclear ownership must never allow a relabelled plan to execute a stopped goal.
  if(!ids.size) return new Set(tasks.map(t=>t.id))
  for(let i=0;i<tasks.length;i++){
    const before=ids.size
    for(const task of tasks)if(task.dependsOn.some(id=>ids.has(id)))ids.add(task.id)
    if(ids.size===before)break
  }
  return ids
}
