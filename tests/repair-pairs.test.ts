import { expect, it } from 'vitest'
import { repairPairs, repairHistory } from '../packages/server/src/task-controller/repair-receipts.js'

function fixture() {
  const hash = (letter:string) => letter.repeat(64)
  const check = (version:string, failures:number) => ({
    code:failures ? 1 : 0, aborted:false,timedOut:false,truncated:false,
    stdout:['tests 2','pass '+(2-failures),'fail '+failures,'cancelled 0','skipped 0','todo 0'].map(s=>'# '+s).join('\n'),
    checkReceipt:{
      command:'node',args:['--test','calc.test.js'],cwd:'.',
      stable:true,definitionChanged:false,unresolvedInputs:false,
      definitions:{'calc.test.js':hash('f')},files:{'calc.js':hash(version),'calc.test.js':hash('f')},
    },
  })
  const patch = (a:string,b:string) => ({path:'calc.js',beforeHash:hash(a),hash:hash(b)})
  const entries = {
    'result-8':check('a',1),'result-9':patch('a','b'),'result-10':patch('b','c'),
    'result-11':check('c',0),'result-12':check('c',1),
  }
  const rows = new Map<string,unknown>(Object.entries(entries))
  const reader = {
    read:(ref:string)=>rows.get(ref),
    meta:(ref:string)=>({
      toolName:['result-9','result-10'].includes(ref)?'fs.apply_patch':'shell.exec',outcomeStatus:'succeeded',
      toolArguments:{command:'node',args:['--test','calc.test.js']},
    }),
  }
  const eligible=new Set(['result-11','result-10','result-8','result-9'])
  const pairs=()=>repairPairs(reader,eligible,[...eligible],['result-11'])
  return {entries,eligible,pairs}
}
it('requires an uninterrupted write chain between matching baseline and rerun',()=>{
  const {pairs,entries}=fixture()
  expect(pairs()).toEqual([{
    baseline:{ref:'result-8',passed:1,total:2},writes:['result-9','result-10'],
    rerun:{ref:'result-11',passed:2,total:2},
  }])
  entries['result-10'].beforeHash='e'.repeat(64)
  expect(pairs()).toEqual([])
})
it('never reuses a passing pair after another failure of the same check',()=>{
  const {eligible,pairs}=fixture()
  eligible.add('result-12')
  expect(pairs()).toEqual([])
})
it.each(['missing','timeout','cwd','argv','definition','incomplete','unresolved'])('rejects %s repair evidence',issue=>{
  const {pairs,entries,eligible}=fixture(), after=entries['result-11']
  if(issue==='missing') eligible.delete('result-9')
  if(issue==='timeout') after.timedOut=true
  if(issue==='cwd') after.checkReceipt.cwd='elsewhere'
  if(issue==='argv') after.checkReceipt.args.push('--watch')
  if(issue==='definition') after.checkReceipt.definitionChanged=true
  if(issue==='incomplete') after.stdout=after.stdout.replace('pass 2','pass 1')
  if(issue==='unresolved') after.checkReceipt.unresolvedInputs=true
  expect(pairs()).toEqual([])
})

it('keeps a proven parser baseline separate from test totals and rejects stale or ambiguous results',()=>{
  const {entries, eligible}=fixture()
  const args=['--check','calc.js']
  const check=(old:boolean)=>({
    ...entries[old?'result-8':'result-11'],stdout:'',stderr:old?'file:1\nSyntaxError: bad token':'',
    checkReceipt:{...entries['result-8'].checkReceipt,args, definitions:{},files:{'calc.js':(old?'a':'c').repeat(64)}},
  })
  const before=check(true), after=check(false)
  const reader = {
    read:(ref:string)=>ref==='result-8'?before:ref==='result-11'?after:entries[ref as keyof typeof entries],
    meta:(ref:string)=>({toolName:['result-9','result-10'].includes(ref)?'fs.apply_patch':'shell.exec',outcomeStatus:'succeeded',toolArguments:{command:'node',args}}),
  }
  const history=()=>[...repairHistory(reader,eligible,[...eligible],['result-11'])]
  expect(history()).toEqual(['result-8'])
  expect(repairPairs(reader,eligible,[...eligible],['result-11'])).toEqual([])
  after.timedOut=true
  expect(history()).toEqual([])
  after.timedOut=false
  before.stderr='Permission denied'
  expect(history()).toEqual([])
  before.stderr='SyntaxError: bad token'
  eligible.delete('result-9')
  expect(history()).toEqual([])
})
