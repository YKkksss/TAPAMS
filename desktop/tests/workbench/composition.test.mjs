import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID, createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import xlsx from 'xlsx'
import {plan,render,createComposition,exportDraft} from '../../workbench/composition.cjs'
import {defaultChartAsset,shopPlan,newPictureOrder,orderedBlocks,draftPictures,ordered} from '../../workbench/composition-layout.mjs'

test('逐稿打乱只改变详情、描述插图和 SKU 颜色顺序，保留主图和尺码表',()=>{
 const images=['main','main','detail','detail','sku','sku','detail'].map((kind,i)=>({
  kind,asset_id:String(i),color_code:i===4?'red':'blue',transform:{size_chart:i===6}
 }))
 const original={images,colors:['red','blue']}
 const draft={...original,picture_order:newPictureOrder(2,2,2)}
 const ids=d=>draftPictures(d).map(i=>i.asset_id).join('')
 assert.equal(ids(draft),'0154326')
 assert.equal(ids(JSON.parse(JSON.stringify(draft))),'0154326')
 assert.equal(ids(original),'0145236')
 const blocks=[{kind:'asset',id:'a'},{kind:'p'},{kind:'chart'},{kind:'asset',id:'b'}]
 assert.deepEqual(orderedBlocks(blocks,draft.picture_order.inserts),[blocks[3],blocks[1],blocks[2],blocks[0]])
 assert.deepEqual(newPictureOrder(1,0,1),{})
 assert.deepEqual(ordered(['red','blue'],[0,0]),['red','blue'])
})
import {createSourcing} from '../../workbench/sourcing.cjs'

test('唯一尺码图随稿带入，尊重明确选择和取消，不猜测多张候选',()=>{
 const first={kind:'size',asset_id:randomUUID(),processing:'pending'}
 const second={kind:'size',asset_id:randomUUID(),processing:'original'}
 const other={kind:'detail',asset_id:randomUUID(),processing:'original'}
 assert.equal(defaultChartAsset(undefined,[other]),'')
 assert.equal(defaultChartAsset({rows:[]},[other,first]),first.asset_id)
 assert.equal(defaultChartAsset(undefined,[first,second]),'')
 assert.equal(defaultChartAsset({asset_id:second.asset_id},[first,second]),second.asset_id)
 assert.equal(defaultChartAsset({asset_id:''},[first]),'')
})
import {productionPair,draftPair,pairDesign} from '../../workbench/composition-layout.mjs'

const adjust={original:true,x:0,y:0,scale:100}
const front={side:'front',x:0.3,y:0.3,width:0.4,height:0.4}
const slot={id:randomUUID(),base_asset_id:randomUUID(),kind:'sku',color_code:'black',regions:{placements:[front]}}
const face={side:'front',art_asset_id:randomUUID(),placement:{...front,x:0.1}}
const designs=['123','124'].map(print_code=>({print_code,state:'approved',version_id:randomUUID(),faces:[face]}))
const templates=['A','B','C'].map(name=>({name,template_version_id:randomUUID(),slots:[slot]}))

// 固定种子的高频彩色纹理用于稳定触发超限分支，不依赖客户素材。
function pattern(width,height){
 const data=Buffer.alloc(width*height*3)
 let n=87
 for(let i=0;i<data.length;i++){
  n=(Math.imul(n,1664525)+1013904223)>>>0
  data[i]=n>>>24
 }
 return sharp(data,{raw:{width,height,channels:3}})
}
test('主图与选色图保留细线的彩色采样和尺寸，不重复压缩',async()=>{
 const base=await sharp({create:{width:1000,height:1000,channels:3,background:'#ffffff'}}).png().toBuffer()
 const art=await sharp(Buffer.from('<svg width="300" height="300"><path stroke="red" stroke-width="2" d="M150 0V300"/></svg>')).png().toBuffer()
 for(const kind of ['main','sku']){
  const out=await render(base,art,{side:'front',x:.5,y:.5,width:.3,height:.3,angle:0},kind)
  const meta=await sharp(out).metadata()
  assert.deepEqual([meta.width,meta.height,meta.chromaSubsampling,meta.density],[1000,1000,'4:4:4',96])
  const rgb=await sharp(out).extract({left:499,top:500,width:1,height:1}).raw().toBuffer()
  assert.ok(rgb[0]>240&&rgb[1]<20&&rgb[2]<20)
  assert.ok(out.length<2000000)
 }
})
test('详情图超限优先保留尺寸，只在高质量仍超限时等比缩小', {timeout:20000},async t=>{
 for(const height of [820,3200]){
  const base=await pattern(1500,height).png({compressionLevel:0}).toBuffer()
  const large=await sharp(base).jpeg({quality:94,chromaSubsampling:'4:4:4'}).toBuffer()
  assert.ok(large.length>=2000000)
  const copy=await render(base,null,[],'detail')
  const meta=await sharp(copy).metadata()
  t.diagnostic('1500 x '+height+'：'+large.length+' B → '+copy.length+' B，'+meta.width+' x '+meta.height)
  assert.ok(copy.length<=1900000)
  assert.equal(meta.density,96)
  assert.equal(meta.chromaSubsampling,'4:4:4')
  if(height===820)assert.equal(meta.width,1500)
  else assert.ok(meta.width<1500)
  assert.ok(Math.abs(meta.height-meta.width*height/1500)<=1)
 }
})

test('缺少配对背面或颜色时不生成残缺的发布稿',()=>{
 assert.throws(()=>plan(templates[0],{...designs[0],faces:[face,{side:'back'}]},['black'],adjust),/coverage/)
 assert.throws(()=>plan(templates[0],designs[0],['blue'],adjust),/coverage/)
})

test('无颜色通用模板区域可覆盖未配置 SKU 图的颜色',()=>{
 const genericMain={...slot,kind:'main',color_code:undefined,slot_key:'main-1'}
 const items=plan({...templates[0],slots:[genericMain]},designs[0],['apricot'],adjust)
 assert.equal(items.some(item=>item.kind==='sku'&&item.color==='apricot'),true)
 assert.equal(items.find(item=>item.kind==='sku'&&item.color==='apricot')?.transform.fallback,true)
})

test('店铺子稿禁止用同一通用主图代替多色选色图，保留逐色复用和手动模式',()=>{
 const generic={...slot,kind:'main',color_code:undefined,slot_key:'main-1'}
 const template={...templates[0],slots:[generic]}
 const colors=['black','apricot']
 assert.equal(plan(template,designs[0],colors,adjust).filter(i=>i.kind==='sku').length,2)
 assert.throws(()=>shopPlan(template,designs[0],colors,adjust),{message:'coverage',missing:['black 选色图','apricot 选色图']})
 const slots=colors.map(color_code=>({...generic,color_code}))
 assert.equal(shopPlan({...template,slots},designs[0],colors,adjust).filter(i=>i.kind==='sku').length,2)
})

test('模板默认逐区值不覆盖整体微调，手动逐区值仍然生效',()=>{
 const defaultAdjustment={slot_key:slot.slot_key,region_index:0,side:'front',source:'default',placement:{...front}}
 const [withGlobal]=plan({...templates[0],slots:[slot]},designs[0],['black'],{original:false,x:10,y:-5,scale:120},[defaultAdjustment])
 assert.ok(Math.abs(withGlobal.transforms[0].width-0.48)<1e-9)
 assert.ok(Math.abs(withGlobal.transforms[0].x-0.6)<1e-9)
 const [withManual]=plan({...templates[0],slots:[slot]},designs[0],['black'],adjust,[{...defaultAdjustment,source:'manual',placement:{x:0.1,y:0.2,width:0.2,height:0.2,rotation_deg:12}}])
 assert.ok(Math.abs(withManual.transforms[0].x-0.2)<1e-9)
 assert.equal(withManual.transforms[0].angle,12)
})

test('同一底图的同一面多个可印区合成为一张图', {timeout:10000}, async()=>{
 const second={...front,x:0.55,width:0.3}
 const multiSlot={...slot,regions:{placements:[front,second]}}
 const items=plan({...templates[0],slots:[multiSlot]},designs[0],['black'],adjust)
 assert.equal(items[0].transforms.length,2)
 const base=await sharp({create:{width:100,height:100,channels:3,background:'#ffffff'}}).png().toBuffer()
 const art=await sharp({create:{width:40,height:40,channels:4,background:'#ff0000'}}).png().toBuffer()
 const output=await render(base,art,items[0].transforms)
 const sample=await sharp(output).raw().toBuffer({resolveWithObject:true})
 const pixel=(x,y)=>sample.data[(y*sample.info.width+x)*sample.info.channels]
 assert.ok(pixel(300,300)>180)
 assert.ok(pixel(700,300)>180)
})

test('逐区微调按槽位和面别覆盖，不影响同模板其他区域', ()=>{
 const first={...front,x:0.2,y:0.2,width:0.25,height:0.25}
 const second={...front,x:0.6,y:0.2,width:0.25,height:0.25}
 const adjustedSlot={...slot,slot_key:'front',regions:{placements:[first,second]}}
 const [item]=plan({...templates[0],slots:[adjustedSlot]},designs[0],['black'],adjust,[{slot_key:'front',side:'front',placement:{x:0.35,y:0.55,width:0.2,height:0.2,rotation_deg:12}}])
 assert.equal(item.transforms.length,2)
 assert.ok(Math.abs(item.transforms[0].x-0.45)<1e-9)
 assert.ok(Math.abs(item.transforms[0].y-0.65)<1e-9)
 assert.equal(item.transforms[0].angle,12)
 assert.ok(Math.abs(item.transforms[1].x-0.45)<1e-9)
})

test('原样保留素材不读取印花并直接输出底图', {timeout:10000}, async()=>{
 const originalSlot={...slot,processing:'original',regions:[]}
 const items=plan({...templates[0],slots:[originalSlot]},designs[0],['black'],adjust)
 assert.equal(items[0].original,true)
 assert.deepEqual(items[0].transforms,[])
 const base=await sharp({create:{width:100,height:100,channels:3,background:'#00aa00'}}).png().toBuffer()
 const output=await render(base,null,[])
 const pixel=await sharp(output).extract({left:500,top:500,width:1,height:1}).raw().toBuffer()
 assert.ok(pixel[1]>120)
})

test('原样素材不能替代双面款的实际印面', ()=>{
 const pairDesign={...designs[0],faces:[face,{...face,side:'back'}]}
 const originalSlot={...slot,side:'pair',processing:'original',regions:[]}
 assert.throws(()=>plan({...templates[0],slots:[slot,originalSlot]},pairDesign,['black'],adjust),e=>e.missing[0]==='背面')
})

test('同商品同印花只用一套模板，跨页历史、待保存任务和其他商品分别处理',async()=>{
 const style=randomUUID(),version=randomUUID(),jobs=[]
 const history=Array.from({length:100},()=>({style_version_id:randomUUID()}))
 const api=async route=>{
  if(route.startsWith('/styles/'))return templates
  if(route.startsWith('/designs?'))return designs
  if(route.startsWith('/publication-drafts?')){
   const offset=Number(new URL(route,'https://test.invalid').searchParams.get('offset'))
   return history.slice(offset,offset+100)
  }
  throw Error(route)
 }
 const run=createComposition({api,allowed:()=>true,signal:AbortSignal.abort()},jobs,()=>{})
 const [a,b]=templates.map(t=>({template:t.template_version_id,design:designs[0].version_id}))
 const input={op:'create',style,version,pairs:[a,b],colors:['black'],adjust}
 assert.equal((await run(input)).error,'templateConflict')
 assert.equal((await run({...input,pairs:[a,a]})).error,'duplicate')
 history.push({base:{style:{style_id:style},template_name:'模板 A'},template_version_id:a.template,print_code:'123'})
 assert.match((await run({...input,pairs:[b]})).message,/123.*模板 A/)
 assert.equal(jobs.length,0)
 assert.deepEqual(await run({...input,pairs:[a]}),{count:1})
 history.pop()
 assert.equal((await run({...input,pairs:[b]})).error,'templateConflict')
 assert.deepEqual(await run({...input,style:randomUUID(),version:randomUUID(),pairs:[b]}),{count:1})
})

test('重试中断任务时重新检查占用，避免换模板后旧任务继续保存',async()=>{
 const style=randomUUID(),key=randomUUID()
 const job={key,kind:'compose',state:'failed',style,items:[],draft:{id:key,images:[],print_code:'123',template_version_id:templates[1].template_version_id}}
 const api=async path=>{
  assert.match(path,/^\/publication-drafts\?limit=/)
  return [{base:{style:{style_id:style},template_name:'原有模板'},print_code:'123',template_version_id:templates[0].template_version_id}]
 }
 const run=createComposition({api,allowed:()=>true,signal:new AbortController().signal},[job],()=>{})
 await run({op:'retry',id:key})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(job.state,'failed')
 assert.match(job.error,/123.*原有模板/)
})

test('配对不回流素材库，保留同名原生双面，微调只补回指定生产版本',async()=>{
 const singles=designs.map((d,i)=>({...d,origin:'generated',review_decision:'approve',face_mode:i?'back':'front',
  faces:[{...face,side:i?'back':'front',quality:{pair_group_id:'同一套'}}]}))
 const native={...singles[0],version_id:randomUUID(),print_code:'125',face_mode:'pair',
  label:'正面 123 · 背面 124',faces:singles.map(d=>d.faces[0])}
 const pair=pairDesign(...singles)
 const production={...native,version_id:randomUUID(),print_code:'126',label:'改过的名称',faces:[...pair.faces].reverse()}
 const other={...production,version_id:randomUUID(),print_code:'127'}
 const library=[...singles,native]
 const source=createSourcing({allowed:()=>true,api:async()=>[...library,production,other]})
 assert.deepEqual(await source({action:'designs'}),library)
 assert.deepEqual(await source({action:'designs',state:'approved'}),library)
 assert.deepEqual(await source({action:'designs',state:'approved',draftVersion:production.version_id}),[...library,production])
 assert.deepEqual(productionPair(production),{front:'123',back:'124'})
 assert.equal(productionPair(native),undefined)
 assert.equal(singles[0].faces[0].quality.paired_from_version_id,undefined)
 const template={slots:[slot,{...slot,kind:'main',regions:[{...front,side:'back'}]}]}
 assert.equal(draftPair({images:plan(template,native,['black'],adjust)}),undefined)
 assert.deepEqual(draftPair({images:plan(template,production,['black'],adjust)}),{front:'123',back:'124'})
})

test('双面组合跨模板在发号前拦截，同框只出一张，保留微调',async()=>{
 const back={...face,side:'back',art_asset_id:randomUUID()}
 const sources=[face,back].map((f,i)=>({...designs[i],origin:'uploaded',review_decision:'approve',face_mode:f.side,faces:[f]}))
 const main={...slot,slot_key:'both',kind:'main',regions:[{...front,x:.15,width:.2},{...front,side:'back',x:.65,width:.2}]}
 const detail={...slot,kind:'detail',processing:'original',side:'pair'}
 const sets=templates.slice(0,2).map(t=>({...t,slots:[main,slot,detail]}))
 const jobs=[],calls=[],issued={version_id:randomUUID(),print_code:'100099'}
 const stop=new AbortController()
 // 只检查排版、发号和入队快照，不触发上传。
 stop.abort()
 const api=async(route,method,body)=>{
  if(route.startsWith('/styles/'))return sets
  if(route.startsWith('/designs?'))return sources
  if(route.startsWith('/publication-drafts?'))return []
  if(route==='/designs/pair'){calls.push(body);return issued}
  throw Error(route)
 }
 const run=createComposition({api,allowed:()=>true,signal:stop.signal},jobs,()=>{})
 const pairs=sets.map(t=>({template:t.template_version_id,design:sources[0].version_id,back:sources[1].version_id,
  title:'รุ่น {print_code}',adjustments:[{slot_key:'both',side:'front',placement:{...front,x:.05}}]}))
 const input={op:'create',style:randomUUID(),pairs,colors:['black'],adjust:{...adjust,original:false}}
 await assert.rejects(run(input),/invalid/)
 assert.equal(calls.length,0)
 assert.equal((await run({...input,confirmPair:true})).error,'templateConflict')
 assert.equal(calls.length,0)
 assert.deepEqual(await run({...input,pairs:[pairs[0]],confirmPair:true}),{count:1})
 assert.deepEqual(calls,[{front_version_id:pairs[0].design,back_version_id:pairs[0].back,confirm:true}])
 assert.ok(jobs.every(j=>j.draft.version_id===issued.version_id&&j.draft.print_code===issued.print_code&&j.draft.title_th==='รุ่น 100099'))
 const items=jobs[0].items
 assert.deepEqual(draftPair({images:items}),{front:'123',back:'124'})
 assert.equal(items.find(item=>item.original).transform.paired_print_codes,undefined)
 assert.deepEqual(items.map(i=>i.kind),['main','sku','detail'])
 assert.deepEqual(items[0].transforms.map(t=>[t.side,t.width]),[['front',.4],['back',.2]])
 assert.ok(!items.some(i=>i.transform.fallback))
 const solid=background=>sharp({create:{width:50,height:50,channels:3,background}}).png().toBuffer()
 const result=await render(await solid('white'),{front:await solid('red'),back:await solid('blue')},items[0].transforms)
 const pixels=await sharp(result).raw().toBuffer()
 assert.ok(pixels[(500*1000+250)*3]>240&&pixels[(500*1000+250)*3+2]<15)
 assert.ok(pixels[(500*1000+750)*3+2]>240&&pixels[(500*1000+750)*3]<15)
})

test('不同印花分别使用不同模板，按原位置合成、独立上传保存并导出', {timeout:20000},async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-p12-'))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 const files=new Map(),assets=new Map(),snapshots=[],drafts=[]
 const detailAssetID=randomUUID()
 const chartID=randomUUID()
 const chart=await pattern(1200,1000).png({compressionLevel:0}).toBuffer()
 files.set(chartID,chart)
 assets.set(chartID,{id:chartID,kind:'template',state:'ready',size_bytes:chart.length,sha256:createHash('sha256').update(chart).digest('hex')})
 for(const [id,kind,background] of [[face.art_asset_id,'print_art','#ff0000'],[slot.base_asset_id,'template','#ffffff'],[detailAssetID,'detail','#eeeeee']]){
  const data=await sharp({create:{width:100,height:100,channels:3,background}}).png().toBuffer()
  files.set(id,data)
  assets.set(id,{id,kind,state:'ready',size_bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')})
 }
 const storageOrigin='https://test.invalid'
 const ticket=id=>({asset_id:id,expires_at:new Date(Date.now()+60000).toISOString(),method:'PUT',upload_url:storageOrigin+'/'+id,download_url:storageOrigin+'/'+id})
 const transport=async(url,opts)=>{
  const id=url.pathname.slice(1)
  if(opts.method==='PUT')files.set(id,opts.body)
  return new Response(files.get(id))
 }
 async function api(route,method,data){
  if(route.startsWith('/styles/'))return templates
  if(route.startsWith('/designs?'))return designs
  if(route.startsWith('/publication-drafts?'))return []
  if(route==='/publication-drafts'){drafts.push(data);return {id:data.id}}
  if(route==='/assets/uploads'){
   const id=randomUUID()
   assets.set(id,{...data,id,state:'ready'})
   return ticket(id)
  }
  const id=route.split('/')[2]
  return route.endsWith('/download')?ticket(id):assets.get(id)
 }
 const done=Promise.withResolvers()
 const command=createSourcing({api,storageOrigin,transport,allowed:()=>true,signal:new AbortController().signal,update:({imports:jobs})=>{
  if(!jobs)return
  snapshots.push(jobs)
  if(jobs.some(j=>j.state==='failed'))done.reject(Error(jobs.find(j=>j.error).error))
  if(jobs.length===2&&jobs.every(j=>j.state==='saved'))done.resolve()
 }})
 const pairs=designs.map((d,i)=>({design:d.version_id,template:templates[i].template_version_id,title:'เสื้อ',description:'สินค้า'}))
 assert.deepEqual(await command({action:'composition',op:'create',style:randomUUID(),version:randomUUID(),pairs,colors:['black'],adjust,
  materials:[{kind:'size',asset_id:chartID,processing:'pending'}],product_detail:{asset_ids:[detailAssetID,chartID]}}),{count:2})
 await done.promise
 assert.ok(snapshots.some(([first,next])=>!first.queued&&first.imageDone===1&&first.imageTotal===3&&next.queued))
 assert.ok(snapshots.some(([first])=>first.state==='savingDraft'&&first.progress<100))
 assert.ok(snapshots.at(-1).every(j=>j.kind==='compose'&&Date.parse(j.createdAt)&&j.savedCount===1&&j.progress===100&&!('draft' in j)&&!('children' in j)))
 assert.equal(new Set(drafts.map(d=>d.id)).size,2)
 const d=drafts[0]
 assert.equal(new Set(drafts.map(row=>row.publish_copies[chartID])).size,1)
 assert.equal(d.size_chart.asset_id,chartID)
 assert.deepEqual(d.size_chart.rows,[])
 assert.equal(d.publish_copies[detailAssetID],undefined)
 assert.equal(files.get(chartID),chart)
 assert.ok(files.get(d.publish_copies[chartID]).length<2000000)
 assert.equal(assets.get(d.publish_copies[chartID]).kind,'detail')
 assert.deepEqual(d.images.map(i=>i.kind),['sku','main','detail'])
 assert.deepEqual(d.images.map(i=>assets.get(i.asset_id).kind),['sku','main','detail'])
 const img=files.get(d.images[0].asset_id)
 assert.ok(img.length<2000000)
 const {width,height,density}=await sharp(img).metadata()
 assert.deepEqual([width,height,density],[1000,1000,96])
 const pixel=await sharp(img).extract({left:150,top:500,width:1,height:1}).raw().toBuffer()
 assert.ok(pixel[0]>245&&pixel[1]<10)
 const sku='DS01+black+100+@123'
 await exportDraft(dir,{...d,base:{name:'测试',style:{price:17.28,currency:'CNY',logistics:{originCurrency:'CNY',originPrice:'16',originPriceTHB:'77',priceTHB:'88'}}},skus:[{sku}],overrides:{[sku]:{price_thb:'90'}},product_detail:{title:'商品详情',description:'泰文详情',asset_ids:[detailAssetID]},size_chart:{rows:[{size:'100',chest:'60',length:'40'}]}},id=>files.get(id))
 const folder=path.join(dir,(await fs.readdir(dir))[0])
 const book=xlsx.read(await fs.readFile(path.join(folder,'product.xlsx')),{type:'buffer'})
 const saved=xlsx.utils.sheet_to_json(book.Sheets.SKU)[0]
 assert.equal(saved.SKU,sku)
 assert.deepEqual([saved.税前售价THB,saved.参考售价CNY,saved.货源价CNY,saved.参考货源价THB],['90',17.28,'16','77'])
 assert.equal(xlsx.utils.sheet_to_json(book.Sheets['图片']).length,4)
 assert.equal(xlsx.utils.sheet_to_json(book.Sheets['详情尺码']).length,3)
 assert.deepEqual(await fs.readFile(path.join(folder,'detail-1.png')),files.get(detailAssetID))
 assert.deepEqual(await fs.readFile(path.join(folder,'sku-1.jpg')),img)
 assert.equal(book.Sheets['双面配对'],undefined)
})

test('图片修订按所选顺序导出，可跨用途复用，移除的选色图不回填',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-pictures-'))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 const image=(kind,asset_id)=>({kind,asset_id,color_code:'black',transform:{side:'front'}})
 const draft={id:randomUUID(),base:{name:'短袖',style:{}},colors:['black'],skus:[],cover:'sku',
  images:[image('main','main'),image('sku','sku'),image('detail','unused')],picture_layout:{main:['sku','main'],detail:['main','sku']}}
 const read=[]
 await exportDraft(dir,draft,async id=>{read.push(id);return Buffer.from('test')})
 assert.deepEqual(read,['sku','main','main','sku'])
 assert.equal(draft.images[0].kind,'main')
 assert.equal(draft.images.length,3)
})

test('双面资料包同时保留生产编号和两面各自的原编号',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-draft-pair-'))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 const codes={front:'000123',back:'000124'}
 const draft={id:randomUUID(),base:{name:'双面款',style:{}},print_code:'000125',skus:[{sku:'sku'}],
  images:[{kind:'main',transform:{side:'front',paired_print_codes:codes}}]}
 await exportDraft(dir,draft,async()=>Buffer.from('test'))
 const folder=path.join(dir,(await fs.readdir(dir))[0])
 const book=xlsx.read(await fs.readFile(path.join(folder,'product.xlsx')),{type:'buffer'})
 assert.deepEqual(xlsx.utils.sheet_to_json(book.Sheets['双面配对']),[{组合编号:'000125',正面印花编号:'000123',背面印花编号:'000124'}])
 assert.deepEqual(draftPair(JSON.parse(await fs.readFile(path.join(folder,'draft.json'),'utf8'))),codes)
})

test('资料包导出作为任务进入共享任务列表并完成', {timeout:10000}, async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-p14-export-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const draft={id:randomUUID(),base:{name:'任务中心验收',style:{price:1,currency:'THB'}},title_th:'标题',description_th:'描述',skus:[],images:[]}
 const jobs=[],snapshots=[]
 const api=async route=>route==='/publication-drafts?id='+draft.id?[draft]:null
 const options={api,signal:new AbortController().signal,dialogs:{draftDirectory:async()=>root},allowed:()=>true}
 const run=createComposition(options,jobs,()=>snapshots.push(jobs.map(({state,progress,kind})=>({state,progress,kind}))))
 assert.equal(await run({op:'export',id:draft.id}),true)
 for(let i=0;i<50&&jobs[0]?.state==='exporting';i++)await new Promise(resolve=>setTimeout(resolve,10))
 assert.equal(jobs.length,1)
 assert.equal(jobs[0].kind,'export')
 assert.equal(jobs[0].state,'saved')
 assert.equal(jobs[0].progress,100)
 assert.ok(snapshots.some(rows=>rows[0]?.state==='exporting'))
 assert.ok(snapshots.some(rows=>rows[0]?.state==='saved'&&rows[0].progress===100))
})
