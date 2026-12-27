import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createComposition} from '../../workbench/composition.cjs'
import {buildSKUMap,sampleVariants,configForDraft} from '../../renderer/catalog/tk.ts'

const attrs=[{attrId:'100000',attrName:'Color',attrValueList:[{attrValueId:'bba45cffeb',attrValue:'black',imgUrl:'private'}]},
 {attrId:'100007',attrName:'Size',attrValueList:[{attrValueId:'112',attrValue:'100'}]}]
const choices={color:{attr:'100000',values:{BK:'bba45cffeb'}},size:{attr:'100007',values:{100:'112'}}}
const rows=[{color_code:'BK',size_code:'100',sku:'DS+BK+100+@1'}]
const key=';112;bba45cffeb;'
test('同店样板只导入销售值与原组合键，切店、重复或缺键阻断',()=>{
 const sample=sampleVariants({cid:'1201296',shopId:12,skuMap:{[key]:{price:99}},skuPropertyList:attrs})
 assert.ok(sample)
 assert.doesNotMatch(JSON.stringify(sample),/private|price/)
 const meta={version:2,stock:0,choices,warehouses:{12:'9876543210987654321'},...sample}
 const config={miaoshou:{cid:'1201296',skuPropertyList:attrs},miaoshou_metadata:meta}
 assert.deepEqual(Object.keys(configForDraft(config,rows,88,0.3).skuMap),[key])
 meta.sample_shop='13'
 assert.throws(()=>configForDraft(config,rows,88,0.3))
 for(const keys of [[],[';100;200;'],[key,';bba45cffeb;112;']]){
   assert.throws(()=>buildSKUMap(rows,choices,meta.warehouses,0,88,0.3,keys))
 }
})
test('单稿创建必须再次确认，断线不重发，不透传外来字段',async()=>{
 const target={revision:2,draft_id:randomUUID(),shop_id:randomUUID(),stock:0,price:'88',expected_digest:'a'.repeat(64)}
 const calls=[]
 const make=deny=>createComposition({allowed:k=>k!==deny,api:async(...args)=>{calls.push(args);throw Error('断线')}},[],()=>{})
 const send=make('')
 const request={op:'collectOne',target,confirm:true}
 await assert.rejects(send({...request,confirm:false}))
 await assert.rejects(make('authorizeSubmission')(request))
 await assert.rejects(send({...request,target:{...target,stock:1}}))
 await assert.rejects(send({...request,target:{...target,expected_digest:''}}))
 assert.equal(calls.length,0)
 await assert.rejects(send({...request,target:{...target,shopIds:[1,2]}}),/断线/)
 assert.deepEqual(calls,[['/publication-drafts/collect-one','POST',{target,confirm:true}]])
})
