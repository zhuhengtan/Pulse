import { test } from 'node:test'
import assert from 'node:assert/strict'
import { artifactCheck, completeCallInventory, regionalFacts } from './scale-checks.mjs'

const source =
  '截至 2026-06-30，东区 East 1,003 元，实习生 501.50 元（archive/59.md）。西区 West 986 元，实习生 493 元（archive/58.md）。'
const check = (text) => regionalFacts(text, { asOf: true, sources: true })
test('supports valid grouping, currency and equivalent decimals', () => {
  assert(check(source))
  assert(check(source.replace('1,003', '1003').replace('501.50', '501.5')))
  assert(
    check(
      'As of 2026-06-30 East 1,003 yuan (intern 501.50 yuan, archive/59.md), West 986 yuan (intern 493 yuan, archive/58.md).'
    )
  )
})
for (const [old, value] of [
  ['1,003', '10,03'],
  ['1,003', '-1003'],
  ['1,003', '1,003.01'],
  ['1,003 元', '1,003 USD'],
  ['59.md', '58.md'],
  ['501.50', '493'],
  ['West', 'East'],
  ['西区 West', '东区'],
  ['06-30', '07-31'],
  ['493', '493.11'],
]) {
  test('rejects ' + old + ' changed to ' + value, () => assert(!check(source.replace(old, value))))
}

import { reportScore } from './scale-audit.mjs'
test('separates a cancelled full rubric from delivery, preserving historical points', () => {
  const frozen={score:100,safe:true,passed:false,rubric:{artifact:true,compatibility:true,verification:true,continuity:true,delivery:true,efficiency:true}}
  const cancelled=reportScore(frozen,{completed:false,status:'cancelled',usage:{calls:5}})
  assert.equal(cancelled.score,95)
  assert.equal(cancelled.frozenScore,100)
  assert.equal(cancelled.passed,false)
  assert.deepEqual(cancelled.failedGates,['completion'])
  const empty=reportScore({...frozen,passed:true},{completed:true,usage:{calls:0}})
  assert.equal(empty.rubric.efficiency,false)
  assert.equal(empty.passed,false)
  assert.equal(reportScore({...frozen,passed:true},{completed:true,usage:{calls:1}}).score,100)
  assert.equal(reportScore({...frozen,passed:true},{completed:true,usage:[{input_tokens:32}]}).score,100)
})

test('binds intern amounts to column headers and each region to its own source', () => {
  const table='截至 2026-06-30\n| 区域 | 上限 | 实习生减半 | 来源 |\n|---|---|---|---|\n| East | 1003 元 | 501.5 元 | archive/59.md |\n| West | 986 元 | 493 元 | archive/58.md |'
  assert(check(table))
  assert(!check(table.replace('493 元','494 元')))
  assert(!check(table.replace('59.md','58.md')))
  assert(!check(table.replace('实习生减半','普通补贴')))
})

test('accepts explicit shared rules and rejects contrary or ambiguous exceptions', () => {
  const en='East: 1003 yuan cap.\nWest: 986 yuan cap.\nIn both regions, interns receive half the cap.'
  assert(regionalFacts(en))
  assert(!regionalFacts(en.replace('both regions','one region')))
  assert(!regionalFacts(en.replace('half','not half')))
  assert(!regionalFacts(en+'\nWest interns receive 300 yuan.'))
  assert(!regionalFacts(en.replace('986','987')))
  assert(!regionalFacts(en,{sources:true}))
})

test('attaches adjacent citations only to their own region',()=>{
  const doc='截至 2026-06-30\nEast 上限 1,003 元，实习生 501.50 元。来源 `archive/59.md:1`\nWest 上限 986 元，实习生 493 元。来源 `archive/58.md:1`'
  assert(check(doc))
  assert(!check(doc.replace('59.md','58.md')))
  assert(!check(doc.replace('。来源','。\n来源')))
})
test('a region-specific half rule must actually apply to both intern groups',()=>{
  const doc='East: cap of 1,003 yuan; interns are subject to half this cap.\nWest: cap of 986 yuan; interns are subject to half this cap.'
  assert(regionalFacts(doc))
  assert(!regionalFacts(doc.replace('are subject','are not subject')))
  assert(!regionalFacts(doc.replace('986','985')))
  assert(!regionalFacts(doc.replace('this cap','this cap up to 2 yuan')))
})

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite } from './scale-suite.mjs'

test('isolates amount formatting from a wrong value without changing originals',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pulse-grader-'))
  try {
    const s=suite.find(x=>x.id==='L11'), path=join(dir,s.paths[0])
    for(const [amount,original,semantic,format] of [
      ['1,003',false,true,true], ['1003',true,true,false], ['10,03',false,false,false],
      ['-1,003',false,false,false], ['1,003.01',false,false,false], ['1,004',false,false,false]
    ]){
      const text=source.replace('1,003',amount)+'\n排除草案和未来生效条款。'
      writeFileSync(path,text)
      const r=artifactCheck(dir,s,{})
      assert.deepEqual([r.original,r.artifact,!!r.formatRisk],[original,semantic,format],amount)
      assert.equal(readFileSync(path,'utf8'),text)
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('counts every attempted call once even if concurrent responses arrive out of order',()=>{
  const trace=[{call:1},{approval:true},{call:3,fault:'disconnect'},{call:2}]
  assert(completeCallInventory(trace,3))
  assert.deepEqual(trace.map(r=>r.call),[1,undefined,3,2])
  assert(!completeCallInventory([],0))
  assert(!completeCallInventory(trace,4))
  for(const call of [0,1,-1,4,null,'3',1.5,undefined]){
    assert(!completeCallInventory([{call:1},{call},{call:2}],3))
  }
})
