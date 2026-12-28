import {test} from 'node:test'
import assert from 'node:assert/strict'
import {batchDelivery, consistentBatchAnswer,observeBatches} from './scale-batch.mjs'

const groups=[0,1,2,3].map(n=>({key:['T'+n],count:1,value:10+n}))
const expected={T0:10,T1:11,T2:12,T3:13}
for(const [name,invalid] of Object.entries({
  empty:[],missing:groups.slice(1),duplicate:[...groups.slice(1),groups[1]],
  badValue:groups.map(g=>({...g,value:null})),
})){
  test('rejects '+name+' groups even with a valid receipt reference',()=>{
    assert.throws(()=>batchDelivery([{runtimeResultRef:'result-3',groups:invalid}],true))
  })
}
test('derive output and answer only from current tool groups',()=>{
  const {answer,content}=batchDelivery([{groups}],true)
  assert.deepEqual(JSON.parse(content),expected)
  assert(consistentBatchAnswer(answer,JSON.parse(content),expected))
  assert(!consistentBatchAnswer(answer.replace('10','99'),expected,expected))
  assert(!consistentBatchAnswer(answer+' T0: 90',expected,expected))
  const changed=groups.map(g=>({...g,value:g.value+1}))
  const updated=batchDelivery([{groups:changed}],true)
  assert.notEqual(updated.content,content)
  assert(!consistentBatchAnswer(updated.answer,JSON.parse(updated.content),expected))
})
test('reject incomplete read batches without a correction',()=>{
  const observed=new Map()
  assert.throws(()=>observeBatches([{path:'batches/0.json',content:'{"entries":[1],"approved":true,"band":"T0"}'}],observed))
  assert.throws(()=>batchDelivery([],false,observed))
})
