import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const source=path=>readFileSync(new URL(path,import.meta.url),'utf8')
import {requiredCertificates,requiredAttributes,buildAttributes,buildSKUMap,suggest} from '../../renderer/catalog/tk.ts'
test('多来源必填和联动认证按所有已选项重算，不因撤回一个来源解除',()=>{
 const attr=id=>({attrId:id,valueIdAndRequiredAttrIdsMap:{1:['33']},valueIdAndRequiredCertificationIdsMap:{1:['54']}})
 const choices={product:{11:['1'],22:['1']}}
 const attrs=[attr('11'),attr('22')]
 for(const key of ['11','22']){
  assert.deepEqual([...requiredAttributes(attrs,choices)],['33'])
  assert.deepEqual(requiredCertificates(attrs,choices),['54'])
  choices.product[key]=[]
 }
 assert.deepEqual(requiredCertificates(attrs,choices),[])
 assert.equal(requiredAttributes(attrs,choices).size,0)
})
test('两个白色销售选项不能共用同一编号，主动清空不会被建议值覆盖',()=>{
 const product={attributes:{excluded_variants:['BK+M']},variants:['WH','PL','BK'].map(color_code=>({color_code,color_label:'白色',size_code:'M'}))}
 const sales=[{attrId:'11',name:'Color',values:[{id:'31',name:'白色'}]},{attrId:'12',name:'Size',values:[{id:'8',name:'M'}]}]
 const choices={color:{attr:'11',values:{WH:'',PL:'31'}},size:{attr:'12',values:{M:'8'}},product:{}}
 suggest(product,'color',sales,choices.color)
 assert.equal(choices.color.values.WH,'')
  assert.throws(()=>buildAttributes(product,sales,[],choices),/未匹配妙手官方销售规格/)
 choices.color.values.WH='31'
 assert.throws(()=>buildAttributes(product,sales,[],choices),/重复/)
  assert.throws(()=>buildSKUMap([{sku:'demo',color_code:'WH',size_code:'M'}],{...choices,size:{values:{M:'31'}}},{},0,1,1),/官方颜色和尺码 ID/)
})
test('贴图中断恢复：隔离成员，仅继续原稿未完成步骤，保存完成后清账',async t=>{
 const {recovery}=require('../../workbench/compose-recovery.cjs')
 const {createComposition}=require('../../workbench/composition.cjs')
 const fs=require('node:fs'),path=require('node:path')
 const directory=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'listing-recover-'))
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}))
 const config={directory,origin:'test',safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}}
 const member={organization_id:'a',member_id:'b'}
 const key=randomUUID(),draft={id:key,images:[{asset_id:randomUUID()}]}
 const job={key,items:[{},{}],draft,name:'sample',progress:40}
 const store=recovery(config,member)
 store.save(job)
 assert.equal(recovery(config,{...member,member_id:'c'}).restore().length,0)
 const [partial]=recovery(config,member).restore()
 assert.equal(partial.draft.images.length,1)
 assert.equal(partial.state,'failed')
 partial.draft.images.push({asset_id:randomUUID()})
 store.save(partial)
 const calls=[],jobs=[]
 const run=createComposition({signal:new AbortController().signal,allowed:()=>true,recovery:store,api:async(path,method,payload)=>{calls.push([path,method,payload.id]);return {id:key}}},jobs,()=>{})
 assert.equal(calls.length,0)
 await run({op:'retry',id:key})
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(calls,[['/publication-drafts','POST',key]])
 assert.equal(store.restore().length,0)
})
const colors=['white','black','red','blue','yellow','grey','purple','pink','green','brown']
const rows=colors.flatMap(color_code=>Array.from({length:7},(_,i)=>({color_code,size_code:String(100+i*10)})))
const samples={
  S1:rows.slice(2), S2:[...rows,...rows.slice(0,7).map(r=>({...r,plain:true}))],
  S3:['A1','A2','B1','B2','B3'],S4:['1a','1b','2b','3a','3c'],
  S5:Array.from({length:400},(_,i)=>({draft:Math.floor(i/8),shop:i%8}))
}
test('S1-S5 受控样本及桌面外发边界',()=>{
 assert.deepEqual(Object.values(samples).map(x=>x.length),[68,77,5,5,400])
 assert.doesNotMatch(source('../../workbench/composition.cjs'),/t\.stock!==0/)
 assert.match(source('../../../server/internal/httpapi/collect_box.go'),/PREVIEW_ONLY/)
})
const ts=stripTypeScriptTypes(source('../../renderer/catalog/listing.ts')).replace("'./tk'","'"+new URL('../../renderer/catalog/tk.ts',import.meta.url).href+"'")
 .replace("'../../workbench/composition-layout.mjs'","'"+new URL('../../workbench/composition-layout.mjs',import.meta.url).href+"'")
import {titleCandidates} from '../../workbench/listing-title.cjs'
const {previewListing,resolvePrice,thaiPrice}=await import('data:text/javascript;base64,'+Buffer.from(ts).toString('base64'))
const title='เสื้อแขนสั้นสำหรับเด็กพิมพ์ลายกราฟิก'
test('AI 标题要求三个候选且拒绝违规和重复',()=>{
 assert.throws(()=>titleCandidates('{"titles":[]}',[],'123'))
 assert.deepEqual(titleCandidates(JSON.stringify({titles:[title,title,'Nike']}),[],'123'),[title+' 123'])
 assert.throws(()=>titleCandidates(JSON.stringify({titles:[title,title,title]}),[title+' 124'],'123'))
})
test('人民币最终价按分换算一次，泰铢不重复折算',()=>{
 assert.equal(thaiPrice('17.28','CNY','5.099'),88.11)
 assert.equal(thaiPrice('1.005','CNY','5'),5.03)
 assert.equal(thaiPrice('88','THB','5'),88)
 for(const rate of ['','0','-2','1e2','5.1234567'])assert.throws(()=>thaiPrice('17.28','CNY',rate))
})
test('正式上架允许非 THB/CNY 的三位货币代码',()=>{
 assert.equal(resolvePrice('88',undefined,undefined,undefined,'USD').currency,'USD')
 assert.equal(resolvePrice('17.28',undefined,undefined,undefined,'EUR').amount,'17.28')
 assert.throws(()=>resolvePrice('88',undefined,undefined,undefined,'US'))
})
test('单店草稿预览保留 0 库存、消除跨店数据、转义图文与主图排序',()=>{
 const shop={external_shop_id:'1',site:'TH',platform:'tiktok',enabled:true,provider:'miaoshou',auth_state:'active'}
 const images=['main','sku','main','detail'].map(kind=>({kind,asset_id:randomUUID(),color_code:'BK',transform:{}}))
 const choices={color:{values:{BK:'31'}},size:{values:{M:'8'}}}
 const attrs={miaoshou_metadata:{version:2,sales_mapping_source:'miaoshou_category',choices,stock:1,warehouses:{1:'200',2:'300'},fetched_at:new Date().toISOString()},
 miaoshou:{cid:'10',skuImageColorByValue:{31:'BK'},deliveryOptionSetType:'default',
 skuPropertyList:['31','8'].map(id=>({attrValueList:[{attrValueId:id}]})),collectBoxDetailShopList:[{shopId:1,site:'TH'},{shopId:2,site:'TH'}],editModel:'shop',version:1}}
 const d={title_th:title,images,cover:images[2].asset_id,description_th:'<script>',base:{style:{attributes:attrs,price:88,weight_g:100,currency:'THB',logistics:{packageLength:1,packageWidth:2,packageHeight:3}}},skus:[{color_code:'BK',size_code:'M',sku:'DS01+BK+M+@1'}]}
 const issues=[]
 const {itemDetail:i}=previewListing(d,shop,{stock:'0',price:'89.2'},issues)
 assert.equal(issues.length,1)
 assert.doesNotMatch(issues.join('；'),/试点|样板|零库存/)
 assert.equal(i.imgUrls[0],'asset:'+images[2].asset_id)
 assert.match(i.notes,/&lt;script&gt;/)
 const previewNotes=detail=>previewListing({...d,base:{style:{...d.base.style,attributes:{...attrs,product_detail:detail}}}},shop,{},[]).itemDetail.notes
 const layout=[{kind:'p',runs:[{text:'旧段落'}]}]
 assert.equal(previewNotes({layout}),i.notes)
 assert.equal(layout.length,1)
 assert.equal(previewNotes({layout:[...layout,{kind:'template'}]}),i.notes)
 assert.match(previewNotes({layout:[{kind:'template'},...layout]}),/^<img /)
 assert.doesNotMatch(previewNotes({layout,omit_template_images:true}),/<img /)
 assert.equal(i.skuMap[';8;31;'].price,89.2)
 assert.deepEqual(i.skuMap[';8;31;'].shopIdToWarehouseIdAndStockMap,{1:{200:'0'}})
 assert.equal(i.collectBoxDetailShopList.length,1)
 assert.equal(i.editModel,'shop')
 assert.equal(i.version,1)
 assert.equal(i.shopIds[0],1)
 assert.equal(previewListing(d,{...shop,enabled:false},{},[]),undefined)
 const reused=['BK','WH'].map(color_code=>({...images[1],slot_id:'same',asset_id:randomUUID(),color_code,transform:{fallback:true}}))
 const warnings=[]
 previewListing({...d,images:[images[0],...reused,images[2],images[3]]},shop,{},warnings)
 assert.ok(warnings.some(w=>w.includes('备用选色图')))
 assert.ok(!issues.some(w=>w.includes('备用选色图')))
 assert.doesNotMatch(source('../../renderer/CompositionPage.vue'),/publications\('(collectBox|matrix)'/)
})
test('同面多区域独立微调，长详情不强制方形',async()=>{
 const {plan,render}=require('../../workbench/composition.cjs')
 const placement={x:0,y:0,width:.2,height:.2},region={side:'front',placement}
 const slot={kind:'sku',slot_key:'s',regions:[region,region]}
 const [first]=plan({slots:[slot]},{print_code:'123',state:'approved',faces:[{side:'front'}]},['BK'],{scale:100,x:0,y:0},[{region_index:1,side:'front',slot_key:'s',placement:{...placement,x:.5}}])
 assert.deepEqual(first.transforms.map(t=>t.x),[.1,.6])
 const sharp=require('sharp')
 const image=await sharp({create:{width:400,height:900,channels:3,background:'white'}}).png().toBuffer()
 const meta=await sharp(await render(image,null,[],'detail')).metadata()
 assert.deepEqual([meta.width,meta.height],[400,900])
})
