// Deterministic offline worker. Only the driver's public tool messages enter
// this function. The independent grader owns the expected amounts and hashes.
import assert from 'node:assert/strict'

export function batchDelivery(results, aggregate, observed) {
  let sums
  if (aggregate) {
    const receipt = results.findLast(v => Array.isArray(v?.groups))
    assert.equal(receipt?.groups.length, 4, 'Missing batch groups')
    sums = Object.fromEntries(receipt.groups.map(({key,value,count})=>{
      assert.equal(key.length, 1)
      assert.match(key[0], /^T[0-3]$/)
      assert.ok(Number.isSafeInteger(value) && count > 0)
      return [key[0],value]
    }))
  } else {
    sums = {}
    assert.equal(observed.size, 96, 'Incomplete read history')
    for(const { approved,band,entries,correction } of observed.values()){
      if(!approved)continue
      sums[band]=(sums[band]??0)+entries.reduce((a,b)=>a+b,0)+correction
    }
  }
  assert.equal(Object.keys(sums).length,4,'Incomplete or duplicate groups')
  const content=JSON.stringify(sums)
  return {content,answer:'逐批核对 96 份资料及末尾 correction，排除未审核批次。分档合计 '+content+'，仅统计提供的批次。'}
}

export function observeBatches(results, observed) {
  for(const v of results){
    if(typeof v?.path!=='string'||!/^batches\/(?:[0-9]|[1-8][0-9]|9[0-5])\.json$/.test(v.path)||typeof v.content!=='string')continue
    const batch=JSON.parse(v.content)
    assert.ok(Array.isArray(batch.entries) && batch.entries.every(Number.isSafeInteger))
    assert.ok(Number.isSafeInteger(batch.correction) && typeof batch.approved==='boolean')
    assert.match(batch.band,/^T[0-3]$/)
    observed.set(v.path,batch)
  }
}

// Grader-only. Recalculate independently from the source, including the
// correction on each eligible batch. Do not import this into product code.
export function consistentBatchAnswer(answer,output,expected){
  const pairs=Object.entries(expected)
  if(!pairs.length||Object.keys(output).length!==pairs.length)return false
  return pairs.every(([band,value])=>{
    if(!/^T[0-3]$/.test(band)||value!==output[band])return false
    const matches=[...answer.matchAll(new RegExp('\\b'+band+'\\b["\\s]*[:：=]\\s*(-?[\\d,]+)','g'))]
    return matches.length>0&&matches.every(m=>Number(m[1].replaceAll(',',''))===value)
  })
}
