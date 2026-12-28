import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createComposition} from '../../workbench/composition.cjs'

const style=randomUUID(),version=randomUUID()
const front={side:'front',x:0.3,y:0.3,width:0.4,height:0.4}
const slot={id:randomUUID(),base_asset_id:randomUUID(),kind:'sku',color_code:'black',regions:{placements:[front]}}
const designs=['101','102'].map(print_code=>({print_code,state:'approved',version_id:randomUUID(),faces:[{side:'front',placement:front,art_asset_id:randomUUID()}]}))
const templates=['A','B'].map(name=>({name,template_version_id:randomUUID(),slots:[slot]}))
const shops=['1','2','3'].map((shop,i)=>({shop,name:'门店'+shop,colors:['black'],sizes:['100'],cid:'91',template:templates[i===2?1:0].template_version_id,
 title:shop+' 版 {print_code}',description:'详情 {print_code}'}))
const doc={revision:3,shops,templates:[]}
const input={op:'create',style,version,stores:shops.map(p=>p.shop),catalogRevision:3,includeIds:true,
 pairs:designs.flatMap(d=>templates.map(t=>({design:d.version_id,template:t.template_version_id}))),
 colors:['black'],adjust:{original:true,x:0,y:0,scale:100}}
function setup(allow=true,catalog=doc){
 const jobs=[]
 const api=async route=>{
  if(route.startsWith('/styles/'))return templates
  if(route.startsWith('/designs?'))return designs
  if(route==='/publication-drafts/shop-catalog?style='+style)return catalog
  throw Error('不允许发送 '+route)
 }
 const run=createComposition({api,allowed:name=>allow||name!=='manageCatalog',signal:AbortSignal.abort()},jobs,()=>{})
 return {run,jobs}
}
test('同一印花三店同版，按选择顺序保留默认店铺，只生成一份稿和一个标题任务',async()=>{
 const {run,jobs}=setup(true,{...doc,shops:shops.map((p,i)=>({...p,template:shops[0].template,priceTHB:String(88+i),stock:i+1,description:p.name+' 详情'}))})
 const result=await run({...input,stores:['3','1','2'],pairs:[input.pairs[0]],generateTitle:true,categoryNames:{91:'女童短袖'}})
 assert.equal(result.count,1)
 assert.equal(result.ids.length,1)
 assert.equal(jobs.length,1)
 assert.equal(jobs[0].titleSpec.plans.length,1)
 assert.equal(jobs[0].children.length,1)
 const [only]=jobs[0].children
 assert.equal(only.description_th,'门店3 详情')
 assert.deepEqual(only.shop_product.targets,['3','1','2'])
 assert.equal(only.shop_product.shop,'3')
})
test('本次换套图可合并不同默认和未设默认的三店，原方案不变',async()=>{
 const catalog=structuredClone(doc)
 delete catalog.shops[0].template
 const before=structuredClone(catalog)
 const {run,jobs}=setup(true,catalog)
 const storeTemplate=templates[1].template_version_id
 const request={...input,storeTemplate,pairs:[input.pairs[1]]}
 assert.equal((await run({...request,storeTemplate:undefined})).error,'stale')
 assert.equal((await run({...request,storeTemplate:templates[0].template_version_id})).error,'stale')
 const unknown=randomUUID()
 assert.equal((await run({...request,storeTemplate:unknown,pairs:[{...request.pairs[0],template:unknown}]})).error,'stale')
 assert.equal(jobs.length,0)
 assert.equal((await run(request)).count,1)
 assert.equal(jobs[0].draft.template_version_id,storeTemplate)
 assert.deepEqual(jobs[0].children[0].shop_product.targets,['1','2','3'])
 assert.deepEqual(catalog,before)
})
test('两印花三店两种模板，共四稿六个投递目标',async()=>{
 const {run,jobs}=setup()
 const result=await run(input)
 assert.equal(result.count,4)
 assert.equal(result.ids.length,4)
 const children=jobs.flatMap(t=>t.children)
 assert.equal(new Set(children.map(c=>c.id)).size,4)
 assert.deepEqual(children.map(c=>c.shop_product.targets),[['1','2'],['3'],['1','2'],['3']])
 assert.equal(new Set(children.map(c=>c.shop_product.group)).size,2)
 assert.ok(children.every(c=>c.picture_order===undefined))
 assert.ok(children.every(c=>!('title_th' in c)))
 assert.ok(jobs.every(j=>j.draft.title_th===''))
 for(const job of jobs)for(const child of job.children){
  assert.equal(child.description_th,'详情 '+job.draft.print_code)
  assert.equal(child.shop_product.revision,3)
  assert.equal(job.draft.template_version_id,shops.find(s=>s.shop===child.shop_product.shop).template)
 }
})
test('同一批次每份共享稿单独保留插图排列',async()=>{
 const layout=[{kind:'asset',id:randomUUID()},{kind:'chart'},{kind:'asset',id:randomUUID()}]
 const {run,jobs}=setup(true,{...doc,shops:shops.map(s=>({...s,layout}))})
 const materials=layout.map(b=>({asset_id:b.id||randomUUID(),kind:b.id?'detail':'size'}))
 assert.equal((await run({...input,materials,shufflePictures:true})).count,4)
 const children=jobs.flatMap(j=>j.children)
 assert.equal(children.length,4)
 for(const c of children)assert.deepEqual(c.picture_order,{inserts:[1,0]})
 assert.equal(new Set(children.map(c=>c.picture_order)).size,4)
 assert.ok(jobs.every(j=>!j.draft.picture_order))
})
test('按印花和刊登信息复用标题，跨类目独立生成',async()=>{
 const {run,jobs}=setup(true,{...doc,shops:shops.map((s,i)=>({...s,cid:i===1?'92':'91'}))})
 await run({...input,generateTitle:true,categoryNames:{91:'女童短袖',92:'男童短袖'}})
 assert.equal(new Set(jobs.flatMap(t=>t.titleSpec.plans.map(p=>p.group))).size,4)
 for(const t of jobs){
  assert.equal(t.titleSpec.auto,true)
  assert.deepEqual(t.titleSpec.plans.map(p=>p.facts.category_name),t.children[0].shop_product.shop==='2'?['男童短袖']:['女童短袖'])
 }
})
test('首选店提供共享插图，按方案投递，不重复选店',async()=>{
 const asset=randomUUID(),scheme=randomUUID()
 const other={...shops[0],scheme,description:'新稿 {print_code}',layout:[{kind:'asset',id:asset}]}
 const {run,jobs}=setup(true,{...doc,shops:[...shops,other]})
 const key='1:'+scheme
 const v={...input,stores:[key,'2'],materials:[{asset_id:asset,kind:'detail'}]}
 await assert.rejects(run({...v,stores:['1',key]}),/invalid/)
 assert.equal((await run({...v,materials:[]})).error,'stale')
 assert.equal(jobs.length,0)
 assert.equal((await run(v)).count,2)
 for(const job of jobs){
  const child=job.children.find(c=>c.shop_product.scheme===scheme)
  assert.equal(child.product_detail.description,'新稿 '+job.draft.print_code)
  assert.deepEqual(child.product_detail.asset_ids,[asset])
  assert.equal(job.children.length,1)
  assert.deepEqual(child.shop_product.targets,[key,'2'])
 }
})
test('陈旧版本、缺失模板及无权保存都不会排队',async()=>{
 const {run,jobs}=setup(false)
 assert.equal((await run({...input,catalogRevision:2})).error,'stale')
 assert.equal((await run({...input,pairs:[input.pairs[0]]})).error,'stale')
 await assert.rejects(run({op:'saveShopCatalog',style,document:doc}),/denied/)
 assert.equal(jobs.length,0)
})
