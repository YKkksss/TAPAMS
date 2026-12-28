import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {collectTasks,recoveryInput} from '../../renderer/collectTasks.ts'
import {createComposition} from '../../workbench/composition.cjs'
import {buildSKUMap,sampleVariants,configForDraft,suggest} from '../../renderer/catalog/tk.ts'

import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'

test('只匹配同义泰语颜色，不替用户选近似值、歧义值或覆盖手选',()=>{
 const draft={variants:['红色','black','杏色','粉色','绿色'].map((color_label,i)=>({color_code:String(i),color_label}))}
 const values=['สีแดง','สีดำ','สีเบจ','สีชมพู','Pink','สีเขียว'].map((name,i)=>({id:'x'+i,name}))
 const mapping={attr:'',values:{4:'manual'}}
 suggest(draft,'color',[{attrId:'100000',name:'สี',values}],mapping)
 assert.deepEqual(mapping.values,{0:'x0',1:'x1',4:'manual'})
})

test('生产编码与模板售价在渲染前检查，不截断或改写生产码',async()=>{
 const source=stripTypeScriptTypes(readFileSync(new URL('../../renderer/catalog/listing.ts',import.meta.url),'utf8')).replace("'./tk'","'"+new URL('../../renderer/catalog/tk.ts',import.meta.url).href+"'")
 .replace("'../../workbench/composition-layout.mjs'","'"+new URL('../../workbench/composition-layout.mjs',import.meta.url).href+"'")
 const {compositionIssue}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
 const pairs=[{code:'123456',name:'春款',template:'one'}]
 const check=(garment_code,price,rules={})=>compositionIssue([{garment_code,color_label:'深蓝'}],pairs,price,rules)
 assert.match(check('DS+dark blue+100',88),/深蓝/)
 assert.match(check('x'.repeat(43),88),/50/)
 assert.equal(check('x'.repeat(42),88),'')
 assert.match(check('DS+blue+100',0),/春款/)
 assert.match(check('DS+blue+100',88,{one:{mode:'delta',amount:'-88'}}),/春款/)
 assert.equal(check('DS+blue+100',0,{one:{mode:'fixed',amount:'88'}}),'')
})

const attrs=[{attrId:'100000',attrName:'Color',attrValueList:[{attrValueId:'bba45cffeb',attrValue:'black',imgUrl:'private'}]},
 {attrId:'100007',attrName:'Size',attrValueList:[{attrValueId:'112',attrValue:'100'}]}]
const choices={color:{attr:'100000',values:{BK:'bba45cffeb'}},size:{attr:'100007',values:{100:'112'}}}
const rows=[{color_code:'BK',size_code:'100',sku:'DS+BK+100+@1'}]
const key=';112;bba45cffeb;'
 test('同店样板可沿用官方销售值，切店时映射失效必须阻断',()=>{
 const sample=sampleVariants({cid:'1201296',shopId:12,skuMap:{[key]:{price:99}},skuPropertyList:attrs})
 assert.ok(sample)
 assert.doesNotMatch(JSON.stringify(sample),/private|price/)
 const meta={version:2,sales_mapping_source:'miaoshou_category',stock:0,choices,warehouses:{12:'9876543210987654321'},...sample}
 const config={miaoshou:{cid:'1201296',skuPropertyList:attrs},miaoshou_metadata:meta}
 assert.deepEqual(Object.keys(configForDraft(config,rows,88,0.3).skuMap),[key])
 meta.sample_shop='13'
  assert.throws(()=>configForDraft(config,rows,88,0.3),/官方颜色和尺码 ID/)
  assert.throws(()=>buildSKUMap(rows,choices,meta.warehouses,0,88,0.3,[]),/官方颜色和尺码 ID/)
 for(const keys of [[';100;200;'],[key,';bba45cffeb;112;']]){
   assert.throws(()=>buildSKUMap(rows,choices,meta.warehouses,0,88,0.3,keys))
 }
})
test('创建前规则变化只提示明确的拦截原因，未知冲突按原路径核查回执',async()=>{
 const request={op:'collectOne',confirm:true,target:{draft_id:randomUUID(),shop_id:randomUUID(),revision:1,expected_digest:'a'.repeat(64)}}
 let code='WAREHOUSE_INVALID'
 const send=createComposition({allowed:()=>true,api:async()=>{throw Object.assign(Error('conflict'),{status:409,code,detail:'原发货仓库不可用'})}},[],()=>{})
 const result=await send(request)
 assert.equal(result.state,'not_submitted')
 assert.match(result.message,/原发货仓库不可用/)
 code='DUPLICATE'
 await assert.rejects(send(request),/conflict/)
})
test('上架必须显式勾选并确认，只按当前目标提交，回查不会再次发布',async()=>{
 const target={revision:2,draft_id:randomUUID(),shop_id:randomUUID(),expected_digest:'a'.repeat(64)}
 const calls=[]
 const send=createComposition({allowed:()=>true,api:async(...args)=>{calls.push(args);return {}}},[],()=>{})
 const request={op:'collectOne',target,confirm:true}
 for(const publish of ['true',1,null])await assert.rejects(send({...request,publish}))
 await assert.rejects(send({...request,publish:true,confirm:false}))
 assert.equal(calls.length,0)
 await send({...request,target:{...target,publish:true,shopIds:[1]}})
 await send({...request,publish:false})
 await send({...request,publish:true,detailIds:[2]})
 const id=randomUUID()
 await send({op:'publishResult',id,draft_id:target.draft_id,publish:true})
 assert.equal(calls[0][2].publish,undefined)
 assert.equal(calls[0][2].target.publish,undefined)
 assert.equal(calls[1][2].publish,undefined)
 assert.equal(calls[2][2].publish,true)
 assert.equal(calls[2][2].detailIds,undefined)
 assert.deepEqual(calls[3],['/collect-box-items/publish-result','POST',{id,draft_id:target.draft_id}])
})
test('同稿勾选两店只发送一个请求，各店保留各自摘要，禁止错误分组',async()=>{
 const first={revision:2,draft_id:randomUUID(),shop_id:randomUUID(),expected_digest:'a'.repeat(64),price_thb:'88'}
 const second={...first,shop_id:randomUUID(),expected_digest:'b'.repeat(64),price_thb:'92'}
 const calls=[]
 const send=createComposition({allowed:()=>true,api:async(...args)=>{calls.push(args);return {}}},[],()=>{})
 const req={op:'collectOne',targets:[first,second],confirm:true}
 for(const other of [first,{...second,revision:1},{...second,draft_id:randomUUID()},{...second,expected_digest:''}]){
  await assert.rejects(send({...req,targets:[first,other]}))
 }
 await assert.rejects(send({...req,target:first}))
 await assert.rejects(send({...req,confirm:false}))
 await send({...req,publish:true,targets:[{...first,shopIds:[3],publish:false},second]})
 assert.equal(calls.length,1)
 assert.equal(calls[0][0],'/publication-drafts/collect-one')
 assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])),{targets:[first,second],confirm:true,publish:true})
})
test('单稿创建必须再次确认，断线不重发，不透传外来字段',async()=>{
 const target={revision:2,draft_id:randomUUID(),shop_id:randomUUID(),stock:1,price:'17.28',cny_thb_rate:'5.099',expected_digest:'a'.repeat(64)}
 const calls=[]
 const make=deny=>createComposition({allowed:k=>k!==deny,api:async(...args)=>{calls.push(args);throw Error('断线')}},[],()=>{})
 const send=make('')
 const request={op:'collectOne',target,confirm:true}
 await assert.rejects(send({...request,confirm:false}))
 await assert.rejects(make('authorizeSubmission')(request))
 await assert.rejects(send({...request,target:{...target,stock:-1}}))
 await assert.rejects(send({...request,target:{...target,expected_digest:''}}))
 assert.equal(calls.length,0)
 await assert.rejects(send({...request,target:{...target,shopIds:[1,2]}}),/断线/)
 assert.deepEqual(calls,[['/publication-drafts/collect-one','POST',{target,confirm:true}]])
 const direct={...target,price:undefined,price_thb:'88'}
 delete direct.cny_thb_rate
 await assert.rejects(send({...request,target:direct}),/断线/)
 assert.deepEqual(calls[1][2],{target:direct,confirm:true})
})

test('后台任务一次确认整批入队，拒绝重复、跨稿和隐式上架',async()=>{
 const target={revision:1,draft_id:randomUUID(),shop_id:randomUUID(),expected_digest:'a'.repeat(64)}
 const rows=[target,{...target,shop_id:randomUUID()},{...target,shop_id:randomUUID()}]
 const other={...target,draft_id:randomUUID()}
 const request={op:'collectJobs',confirm:true,groups:[rows,[other]]}
 const calls=[]
 const submit=createComposition({allowed:()=>true,api:async(...args)=>{calls.push(args);return {state:'queued'}}},[],()=>{})
 for(const patch of [{confirm:false},{publish:'true'},{groups:[rows,rows]},{groups:[[target,other]]},{groups:[]}])await assert.rejects(submit({...request,...patch}))
 await submit(request)
 await submit({...request,publish:true})
 assert.equal(calls.length,2)
 assert.equal(calls[0][0],'/publication-drafts/collect-jobs')
 assert.deepEqual(calls.map(c=>c[2].publish),[false,true])
 assert.deepEqual(calls[0][2].groups.map(g=>g.length),[3,1])
})

test('任务中心按任务分组，区分图片进度、上架受理和逐店失败',()=>{
 const job_id=randomUUID()
 const items=['甲','乙','丙'].map(shop_name=>({id:randomUUID(),job_id,shop_name,print_code:'100001',state:'submitting',phase:'uploading',image_done:11,image_total:29}))
 const tasks=collectTasks(items)
 assert.equal(tasks.length,1)
 assert.match(tasks[0].progressLabel,/11 \/ 29/)
 assert.equal(tasks[0].status,'active')
 items.forEach(r=>Object.assign(r,{state:'created',verified:true,publish_requested:true,publish_status:'accepted'}))
 assert.equal(collectTasks(items)[0].status,'active')
 items.forEach(r=>Object.assign(r,{published:true,publish_status:'published'}))
 assert.equal(collectTasks(items)[0].status,'done')
 Object.assign(items[2],{published:false,publish_status:'failed',publish_error:'类目不支持'})
 const task=collectTasks(items)[0]
 assert.equal(task.status,'attention')
 assert.match(task.error,/类目不支持/)
 assert.match(task.progressLabel,/已上架 2 \/ 3/)
})

test('旧三店回执只能整组确认未创建，不携带商品体也不触发投递',async()=>{
 const draft_id=randomUUID(),shop_ids=[randomUUID(),randomUUID(),randomUUID()]
 const items=shop_ids.map(shop_id=>({id:randomUUID(),draft_id,shop_id,shop_ids,created_at:'2026-01-01T01:00:00Z',state:'uncertain',row_version:2,print_code:'110001',can_confirm_absent:true}))
 const tasks=collectTasks(items)
 assert.equal(tasks.length,1)
 const data=recoveryInput(tasks[0].raw)
 assert.equal(Object.keys(data.versions).length,3)
 assert.equal(recoveryInput(items.slice(1)),undefined)
 for(const patch of [{state:'created'},{detail_id:'77'},{can_confirm_absent:false},{row_version:0}]){
  assert.equal(recoveryInput([{...items[0],...patch},...items.slice(1)]),undefined)
 }
 const calls=[]
 const send=createComposition({allowed:()=>true,api:async(...args)=>calls.push(args)},[],()=>{})
 const input={...data,op:'confirmCollectAbsent',confirmed_absent:true}
 for(const patch of [{confirmed_absent:false},{versions:{}},{versions:{[items[0].id]:0}}])await assert.rejects(send({...input,...patch}))
 await send({...input,publish:true,groups:[[]]})
 assert.deepEqual(calls,[['/collect-box-items/confirm-absent','POST',{...data,confirmed_absent:true}]])
})
