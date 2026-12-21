import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import {samples} from './sourcing.mjs'
import {classify} from '../../workbench/classify.cjs'

test('透明、白底印花与上衣、裤子按内容二分类',async()=>{
  const files=await samples()
  for (const [i,data] of files.entries()) {
    const pixels=await sharp(data).resize(96,96).ensureAlpha().raw().toBuffer()
    const result=classify(pixels)
    assert.equal(result.auto_category,i<2?'print':'garment')
    assert.ok(result.confidence>=50 && result.confidence<=100)
  }
})
test('特征不足仍二选一并提示复核，拒绝错误的像素长度',()=>{
  assert.throws(()=>classify(Buffer.alloc(8)),/integrity/)
  const result=classify(Buffer.alloc(96*96*4,255))
  assert.ok(['print','garment'].includes(result.auto_category))
  assert.ok(result.confidence<75)
})
