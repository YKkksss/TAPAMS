import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'

// 全程使用脱敏替身，拒绝本地组件以外的网络请求。
const vite=await createServer({root:'renderer',configFile:false,plugins:[vue(),{name:'test-vue',resolveId(id){if(id==='/vue-lib.js')return id},load(id){if(id==='/vue-lib.js')return "export * from 'vue'"}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
let browser
try{
 await vite.listen()
 const origin=vite.resolvedUrls.local[0]
 browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:900}})
 const errors=[]
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
 let cancelNext=false
 page.on('dialog',dialog=>{
  if(cancelNext){cancelNext=false;return dialog.dismiss()}
  return dialog.accept()
 })
 page.setDefaultTimeout(7000)
 await page.route('**/*',route=>{
  const url=route.request().url()
  if(!url.startsWith(origin))return route.abort()
  if(url===origin||url.startsWith(origin+'?'))return route.fulfill({contentType:'text/html',body:'<div id="app"></div><script type="module" src="/test.js"></script>'})
  if(url!==origin+'test.js')return route.continue()
  return route.fulfill({contentType:'text/javascript',body:`
   import {createApp,h,reactive,ref} from '/vue-lib.js'
   import Inbox from '/InboxPage.vue'
   import Notice from '/CompositionNotice.vue'
   import {compositionProgressKey,createCompositionProgress} from '/compositionProgress.ts'
   import '/style.css'
   import Drafts from '/ProductDraftPage.vue'
   import {useDraftChecks} from '/catalog/draftChecks.ts'
   import Compose from '/CompositionPage.vue'
   import Settings from '/SettingsPage.vue'
   import Products from '/catalog/ShopProducts.vue'
   const ok=value=>({ok:true,value})
   const data=data=>ok({source:'cache',data,fetched_at:new Date().toISOString()})
   const shops=['11','12'].map(id=>({id:crypto.randomUUID(),external_shop_id:id,name:'示例店'+id,site:'TH',enabled:true,provider:'miaoshou',platform:'tk',auth_state:'active'}))
   const group=crypto.randomUUID(),template=crypto.randomUUID()
   const items=shops.map(({name,external_shop_id:shop},i)=>({name,shop,template,chart:'',title:'เสื้อยืดแขนสั้นสำหรับเด็กผู้ชาย {print_code}',description:'คำอธิบาย',cid:String(91+i),colors:['black'],sizes:['100'],price:'17.28',cost:'15.28',stock:0,brand:'0',warehouse:'9'+shop,weight:300,length:36,width:28,height:2,cod:false,attributes:{1:['3']}}))
   const categories=items.map(p=>({cid:p.cid,name:'类别'+p.cid,path:'儿童时尚 / 女童服装 / 上衣 / 女童 T 恤',disabled:false,parents:[]}))
   const doc={revision:1,templates:[],shops:items}
   if(location.search==='?copy-existing'){
    shops[0].auth_expires_at='2020-01-01T00:00:00Z'
    doc.templates.push({...items[1],shop:crypto.randomUUID(),name:'男童短袖 · 200g',warehouse:'',brand:'',weight:200,
      description:'เสื้อเด็กผู้ชาย',layout:[{kind:'p',runs:[{text:'เสื้อเด็กผู้ชาย',bold:true}]},{kind:'template'}]})
    Object.assign(items[1],{brand:'7',sales_ref:'f'.repeat(64),source:{detail:'123',review:[],title:'示例',notes:'',prices:['15.28'],stocks:[10],count:1}})
   }
   if(location.search==='?empty')doc.shops=[]
   if(['?plans','?links','?compose'].includes(location.search))doc.templates.push({...items[0],shop:crypto.randomUUID(),name:'女童短袖 · 样板 1',warehouse:'',brand:''})
   if(location.search==='?links'){doc.shops[0].price='19.50';doc.shops[0].brand='7';doc.shops[0].sales_ref='f'.repeat(64)}
   if(location.search==='?compose'){
    window.secondary='11:'+crypto.randomUUID()
    doc.shops=[...items,{...items[0],scheme:window.secondary.slice(3),name:'女童短袖'}]
   }
   if(location.search==='?plans')Object.assign(doc.shops[0],{plan:doc.templates[0].shop,inherit:['text','title']})
   const templates=[{name:'共用模板',set_key:'key',version_no:1,template_version_id:template,slots:['main','sku','detail'].map(kind=>({kind,slot_key:kind,base_asset_id:'base',color_code:'black',side:'front',regions:{placements:[{side:'front',x:0.3,y:0.3,width:0.4,height:0.4}]}}))}]
   const product={id:crypto.randomUUID(),name:'短袖',style_code:'TEST',style_version_id:crypto.randomUUID(),templates,price:17.28,currency:'CNY',category_id:'91',weight_g:200,attributes:{product_detail:{title:'เสื้อใหม่',layout:[{kind:'p',runs:[{text:'ข้อมูลใหม่',bold:true}]},{kind:'template'}]}},logistics:{originCurrency:'CNY',originPrice:'12.00',priceTHB:'88',originPriceTHB:'72'},variants:[{color_code:'black',color_label:'黑',size_code:'100',garment_code:'TEST+black+100'}]}
   const drafts=items.map(p=>({id:crypto.randomUUID(),revision:1,shop_product:{name:p.name,shop:p.shop,group,revision:1},title_th:p.title.replace('{print_code}','22'),description_th:p.description,print_code:'22',template_version_id:template,
    base:{name:p.name,style_code:'TEST',template_name:'共用模板',style:{price:17.28,currency:'CNY',weight_g:300,logistics:{originCurrency:'CNY',originPrice:15.28,packageLength:36,packageWidth:28,packageHeight:2},attributes:{miaoshou:{cid:p.cid},pending_tk:{cid:p.cid,version:2,stock:0,shop_ids:[p.shop],warehouses:{[p.shop]:p.warehouse},choices:{product:{},color:{attr:'100000',values:{}},size:{attr:'100007',values:{}}}}}}},
    skus:[{sku:'TEST+black+100+@22',color_code:'black',size_code:'100'}],images:['main','sku','detail'].map(kind=>({kind,transform:{},asset_id:crypto.randomUUID(),color_code:'black'}))}))
   for(const d of drafts)d.base.style.logistics.priceTHB='88'
   if(location.search==='?issues'){
    drafts[0].base.style.attributes.pending_tk.warehouses['11']='旧仓库'
    drafts[0].title_th=''
   }
   if(location.search==='?protected')drafts[0].revision=3
   window.saved=[];window.calls=[]
   if(location.search==='?compose')for(const slot of templates[0].slots){
    slot.regions.placements[0].part='前胸大图'
    slot.regions.placements.push({side:'front',part:'左胸小标',x:.55,y:.3,width:.12,height:.12})
   }
   const design={version_id:crypto.randomUUID(),origin:'uploaded',state:'approved',print_code:'22',review_decision:'approve',face_mode:'front',faces:[{side:'front',art_asset_id:'art'}]}
   window.liveTemplate=templates[0]
   if(location.search==='?compose'){
    window.otherTemplate=crypto.randomUUID()
    templates.push({...structuredClone(templates[0]),name:'本次平铺图',template_version_id:window.otherTemplate})
    const red=structuredClone(templates[0])
    for(const slot of red.slots)slot.color_code='red'
    templates.push({...red,name:'仅红色',template_version_id:crypto.randomUUID()})
    delete items[0].template
   }
   window.pod={
    catalog:async op=>ok(op==='listStyles'?[product]:templates),shops:async()=>ok(shops),assetPreview:async()=>({ok:false}),
    publications:async op=>ok(op==='collectBoxList'?{items:location.search==='?protected'?
     [{id:'box',draft_id:drafts[1].id,shop_id:shops[1].id,state:'created',verified:true}]:[]}:[]),
    miaoshouCategoryTree:async()=>data({cateTree:Object.fromEntries(categories.map(c=>[c.cid,{...c,isLastLevel:true}]))}),
    miaoshouTkWarehouses:async({shop_ids})=>data({shopWarehouseList:shop_ids.map(shopId=>({shopId,warehouseList:[{warehouseName:'本店仓库',warehouseId:'9'+shopId,warehouseEffectStatus:'1',isDefault:window.noDefault===shopId?'0':'1'}]}))}),
    miaoshouTkBrands:async()=>data({brandList:[]}),
    miaoshouCollectBoxDetail:async({detail_id,shop_id})=>ok({shopCollectItemInfo:{
     shopId:detail_id===101?12:shop_id,detailId:detail_id,site:'TH',cid:'91',skuMap:{one:{itemNum:'TEST+black+100'}},
     weight:0.25,packageLength:36,packageWidth:28,packageHeight:2,productAttributes:[]}}),
    miaoshouCategoryMetadata:async({shop_ids,cid})=>{
     const shop=shop_ids[0]
     const attrs=[{attrId:'1',attributeNameAlias:'材质',name:'วัสดุ',values:[{id:'3',name:'ฝ้าย'}]},{attrId:'2',attributeNameAlias:'袖型',name:'ประเภทของแขนเสื้อ',values:[]}]
     return data({categoryMetadata:{categoryProductAttrList:attrs,categorySaleAttrList:[{attrId:'100000',name:'สี'},{attrId:'100007',name:'ขนาด'}]},
       shopSalesOptions:Object.fromEntries(shop_ids.filter(id=>id!==window.unsupported).map(shop=>[shop,[{ref:(shop==='11'?'f':'a').repeat(64),status:'matched',detail:'200',attributes:{},sales:{shop,style:'TEST',cid:String(cid),colors:{black:{id:'a'+shop,name:'สีดำ'}},sizes:{100:{id:'b'+shop,name:'100'}},keys:[';a'+shop+';b'+shop+';']}}]]))})
    },
    source:async(action,v)=>{
     if(action==='designs')return ok([design])
     window.calls.push(v.op)
     if(v.op==='shopCatalog')return ok(structuredClone(doc))
     if(v.op==='saveShopCatalog'&&window.rejectSave)return {ok:false,detail:'版本冲突，请重新核对'}
     if(v.op==='saveShopCatalog'){window.config=structuredClone(v.document);return ok({...v.document,revision:2})}
     if(v.op==='templateUsage')return ok([])
     if(v.op==='list'&&!v.id&&location.search==='?race'&&!window.releaseList){
      const before=structuredClone(drafts)
      return new Promise(resolve=>window.releaseList=()=>resolve(ok(before)))
     }
     if(v.op==='preflight'&&location.search==='?race'&&v.targets[0].draft_id===drafts[0].id)return ok([])
     if(v.op==='preflight')return ok(v.targets.map(t=>({...t,collect_only:true,digest:'test',
      ...location.search==='?issues'?{reasons:['INVALID_ASSETS'],findings:[{code:'INVALID_ASSETS',message:'展示图未就绪'}]}:{reasons:[]}})))
     if(v.op==='list')return ok(structuredClone(drafts.filter(d=>!v.id||v.id===d.id)))
     if(v.op==='revision'){
      window.saved.push(v.revision)
      Object.assign(drafts.find(d=>d.id===v.revision.id),v.revision,{revision:2})
      return ok({id:v.revision.id,revision:2})
     }
     if(v.op==='create'){
      window.intent=v
      if(window.hold)return new Promise(resolve=>window.accept=()=>resolve(ok({count:2,ids:['shared']})))
      return ok({error:'stale'})
     }
     return ok([])
    }}
   const profile={permissions:['confirmSources','manageCatalog'],runtime:{},username:'test'}
   if(location.search==='?settings'){
    profile.permissions.push('saveIntegrationSettings')
    const unavailable=async()=>({ok:false})
    Object.assign(window.pod,{integrations:async()=>ok([]),miaoshouBrowser:unavailable,collectionSettings:unavailable,imageCache:unavailable,
     creativePrompts:async()=>ok({cutout_prompt:'提取',variation_prompt:'裂变',title_prompt:'组织设置',default_title_prompt:'默认提示词'}),
     saveCreativePrompts:async input=>{window.prompts=input;return ok(input)}})
    createApp(Settings,{profile,look:{}}).mount('#app')
   }
   else if(location.search==='?pending'){
    profile.runtime.imports=[{kind:'compose',key:'test-title',state:'needsTitle',name:'待补测试'}]
    createApp(Compose,{profile,initial:[]}).mount('#app')
   }
   else if(['?draft','?issues','?background','?protected','?race'].includes(location.search)){
    window.pod.assetPreview=async()=>ok('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==')
    const station=reactive(profile),visible=ref(location.search!=='?background')
    window.openDrafts=()=>visible.value=true
    createApp({setup(){
     const {CheckHost}=useDraftChecks(()=>station)
     window.complete=(state='saved')=>station.runtime.imports=[{kind:'compose',state,savedShopDrafts:drafts.map(d=>d.id)}]
     return ()=>[h(CheckHost),visible.value?h(Drafts,{profile:station}):null]
    }}).mount('#app')
   }
   else if(location.search==='?compose'){
    const runtime=profile.runtime=reactive({imports:[]})
    const feedback=createCompositionProgress(()=>runtime.imports)
    const inbox=ref(false)
    window.onhashchange=()=>inbox.value=location.hash==='#/inbox'
    window.stage=(state,patch={})=>runtime.imports=[{key:'shared',kind:'compose',name:'印花 22',draftTotal:2,state,imageDone:12,imageTotal:29,progress:39,createdAt:new Date().toISOString(),...patch}]
    const rows=[{id:'old',kind:'generate',state:'succeeded',created_at:new Date().toISOString(),counts:{total:1,succeeded:1,cancelled:0,failed:0}}]
    createApp({render:()=>[h(Notice),inbox.value?h(Inbox,{runtime,rows,busy:false,error:false,canRead:true}):h(Compose,{profile,initial:[design.version_id]})]}).provide(compositionProgressKey,feedback).mount('#app')
   }
   else createApp(Products,{product,categories,loading:false}).mount('#app')
  `})
 })
 // 工作台侧栏会挤占实际表单宽度，同一窗口内分别验证宽、窄容器。
 async function checkCategory(width){
  await page.locator('#app').evaluate((app,w)=>{app.style.width=w+'px'},width)
  const picker=page.getByLabel('商品类目',{exact:true})
  const refresh=page.getByRole('button',{name:'刷新类目',exact:true})
  await picker.waitFor()
  const a=await picker.boundingBox(),b=await refresh.boundingBox()
  assert.ok(a.width>240&&a.height<90,'类目路径应横向显示 '+JSON.stringify(a))
  if(width>440)assert.ok(a.x+a.width<=b.x&&Math.abs(a.y+a.height-b.y-b.height)<1,'刷新按钮应在右侧与选择框对齐')
  else assert.ok(a.y+a.height<=b.y,'窄窗口刷新按钮应在选择框下方')
  const overflow=await page.locator('#app').evaluate(el=>el.scrollWidth<=el.clientWidth+1?[]:
    [...el.querySelectorAll('*')].filter(n=>n.getBoundingClientRect().right>el.getBoundingClientRect().right+1).slice(0,6).map(n=>n.tagName+'.'+n.className))
  assert.deepEqual(overflow,[],'表单不能横向溢出 '+width+' '+overflow.join(','))
  await picker.click()
  const menu=page.getByRole('dialog',{name:'选择商品类目'})
  await menu.waitFor()
  assert.ok((await menu.boundingBox()).width>230,'下拉菜单应有足够宽度')
  await page.keyboard.press('Escape')
  await menu.waitFor({state:'hidden'})
 }
 const button=name=>page.getByRole('button',{name,exact:typeof name==='string'})
 const saveConfig=async check=>{
  await page.evaluate(()=>{window.config=null})
  await button('保存本款配置').click()
  await page.waitForFunction(()=>window.config!==null)
  check(await page.evaluate(()=>window.config))
 }
 const library=button(/^公共模板库/)
 const shopView=button(/^店铺方案/)
 const shopButton=id=>page.locator('.shop-entry').filter({hasText:'示例店'+id})
 const modal=page.getByRole('dialog',{name:'新增刊登方案'})
 const add=button('新增刊登方案')
 async function copyFrom(type,index){
  await add.click()
  await modal.getByLabel(type).check()
  await modal.getByLabel('复制来源').selectOption({index})
  await button('创建并编辑').click()
  await modal.waitFor({state:'hidden'})
 }
 await page.goto(origin+'?empty')
 await add.waitFor()
 for(const width of [1773,780,360]){
  await page.locator('#app').evaluate((el,w)=>{el.style.width=w+'px'},width)
  const box=await add.boundingBox()
  assert.ok(box.height>=32&&box.height<=48,'新增刊登方案须保持单行，实际高度 '+box.height)
  assert.ok(await page.locator('#app').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'搜索和选店控件不能横向溢出')
  await add.click()
  await modal.getByLabel('空白创建').waitFor()
  await modal.getByLabel('从公共模板复制').check()
  assert.ok(await button('创建并编辑').isDisabled())
  await button('取消').click()
 }
 await add.click()
 await button('创建并编辑').click()
 await page.getByLabel('方案名称').fill('男童短袖')
 await button('保存本款配置').click()
 await page.getByText(/请核对包裹重量和长宽高/).waitFor()
 await page.getByLabel('长（厘米）').fill('36')
 await page.getByLabel('宽（厘米）').fill('28')
 await page.getByLabel('高（厘米）').fill('2')
 await saveConfig(({shops})=>{
  assert.equal(shops.length,1)
  assert.equal(shops[0].name,'男童短袖')
  assert.equal(shops[0].warehouse,'911')
 })
 await add.click()
 await modal.getByLabel('从妙手采集箱读取').check()
 await modal.getByLabel('本店采集箱详情编号').fill('101')
 await button('创建并编辑').click()
 await modal.getByText(/请确认样板属于本店/).waitFor()
 assert.equal(await page.locator('.scheme-list button').count(),1)
 await modal.getByLabel('本店采集箱详情编号').fill('102')
 await button('创建并编辑').click()
 await page.getByLabel('重量（克）').waitFor()
 assert.equal(await page.getByLabel('重量（克）').inputValue(),'250')
 await button('放弃新方案').click()
 assert.equal(await page.locator('.scheme-list button').count(),1)
 // 在当前公共模板中复制，不能生成多余方案、带入来源店绑定或改动不可用店铺。
 await page.goto(origin+'?copy-existing')
 await shopButton('11').click()
 await page.getByText(/店铺暂不可用，原方案只读/).waitFor()
 assert.ok(await page.locator('.scheme-fields').evaluate(el=>el.inert))
 await library.click()
 await button('新建公共模板').click()
 await button('一键复制全部商品资料').click()
 await page.getByLabel('模板名称').fill('男童短袖标准款')
 const fillDialog=page.getByRole('dialog',{name:'复制现有刊登模板数据'})
 const copyButton=button('复制现有刊登模板数据')
 const pickExisting=fillDialog.getByLabel('复制来源',{exact:true})
 await copyButton.click()
 assert.equal(await pickExisting.locator('option').count(),2)
 await pickExisting.selectOption({index:1})
 await fillDialog.getByText(/类目将从 类别91 改为 类别92/).waitFor()
 await button('取消').click()
 assert.equal(await page.getByLabel('模板名称').inputValue(),'男童短袖标准款')
 await copyButton.click()
 await pickExisting.selectOption({index:1})
 await button('确认复制').click()
 await page.locator('.ql-editor strong',{hasText:'เสื้อเด็กผู้ชาย'}).first().waitFor()
 assert.equal(await page.getByLabel('模板名称').inputValue(),'男童短袖标准款')
 assert.equal(await page.getByLabel('重量（克）').inputValue(),'200')
 assert.ok(!await page.evaluate(()=>window.calls.includes('saveShopCatalog')))
 await saveConfig(({templates,shops})=>{
  assert.equal(templates.length,2)
  assert.notEqual(templates[0].shop,templates[1].shop)
  assert.equal(templates[1].cid,'92')
  assert.equal(templates[1].layout[1].kind,'template')
  assert.equal(shops[0].shop,'11')
  assert.equal(shops[0].warehouse,'911')
 })
 await page.getByLabel('默认套图模板（可选）').selectOption('')
 await saveConfig(({templates})=>assert.ok(!('template' in templates[1])))
 assert.equal(await page.getByLabel('默认套图模板（可选）').inputValue(),'')
 await copyButton.click()
 await fillDialog.getByLabel('从店铺方案复制').check()
 await fillDialog.getByLabel('搜索复制来源').fill('示例店12')
 assert.equal(await pickExisting.locator('option').count(),2)
 await pickExisting.selectOption({index:1})
 await button('确认复制').click()
 assert.equal(await page.getByLabel('模板名称').inputValue(),'男童短袖标准款')
 await saveConfig(({templates,shops})=>{
  assert.equal(templates.length,2)
  assert.equal(templates[0].weight,200)
  assert.equal(templates[1].weight,300)
  assert.equal(templates[1].description,shops[1].description)
  assert.equal(templates[1].brand,'')
  assert.equal(templates[1].warehouse,'')
  assert.ok(!templates[1].sales_ref&&!templates[1].source)
  assert.equal(shops[1].sales_ref,'f'.repeat(64))
 })
 await copyButton.click()
 await pickExisting.selectOption({index:1})
 await fillDialog.getByLabel('同时复制名称').check()
 await button('确认复制').click()
 assert.equal(await page.getByLabel('模板名称').inputValue(),'男童短袖 · 200g')
 await copyButton.click()
 assert.equal(await fillDialog.getByLabel('同时复制名称').isChecked(),false)
 await button('取消').click()
 // 在已有店铺方案内替换资料，核验采用目标店的规格映射与仓库。
 await page.goto(origin+'?links')
 await shopButton('12').click()
 await page.evaluate(()=>{window.unsupported='12'})
 await copyButton.click()
 await fillDialog.getByLabel('从店铺方案复制').check()
 const otherShop=pickExisting.locator('option').filter({hasText:'缺少该类目'})
 await otherShop.waitFor({state:'attached'})
 assert.ok(await otherShop.isDisabled())
 await button('取消').click()
 await page.evaluate(()=>{window.unsupported=''})
 await copyButton.click()
 await fillDialog.getByLabel('从店铺方案复制').check()
 await pickExisting.selectOption({index:1})
 await button('确认复制').click()
 await saveConfig(({shops})=>{
  assert.equal(shops.length,2)
  assert.equal(shops[1].name,'示例店12')
  assert.equal(shops[1].cid,'91')
  assert.equal(shops[1].price,'19.50')
  assert.equal(shops[1].sales_ref,'a'.repeat(64))
  assert.equal(shops[1].warehouse,'912')
  assert.equal(shops[1].brand,'0')
  assert.equal(shops[0].sales_ref,'f'.repeat(64))
 })
 await page.goto(origin+'?plans')
 await library.click()
 for(const width of [1330,780,360])await checkCategory(width)
 assert.equal(await page.getByLabel(/泰语标题/).count(),0)
 await page.getByRole('button',{name:'复制商品资料',exact:true}).first().click()
 await page.locator('.ql-editor strong',{hasText:'ข้อมูลใหม่'}).first().waitFor()
 assert.equal(await page.getByLabel('模板名称').inputValue(),'女童短袖 · 样板 1')
 await page.getByRole('button',{name:'一键复制全部商品资料'}).click()
 cancelNext=true
 await button('保存本款配置').click()
 assert.equal(cancelNext,false)
 assert.ok(!await page.evaluate(()=>window.calls.includes('saveShopCatalog')))
 assert.equal(await page.getByLabel('模板名称').inputValue(),'短袖')
 await page.getByRole('button',{name:'保存本款配置'}).click()
 await page.waitForFunction(()=>window.config)
 const copied=await page.evaluate(()=>window.config.templates[0])
 assert.equal(copied.name,'短袖')
 assert.ok(!('title' in copied))
 const linked=await page.evaluate(()=>window.config.shops[0])
 assert.ok(!linked.inherit&&!linked.plan)
 assert.equal(linked.description,'คำอธิบาย')
 assert.ok(!('title' in linked))
 assert.equal(copied.description,'ข้อมูลใหม่')
 assert.equal(copied.layout[0].runs[0].bold,true)
 assert.equal(copied.layout[1].kind,'template')
 assert.equal(copied.cost,'12.00')
 assert.equal(copied.priceTHB,'88.00')
 assert.equal(copied.costTHB,'72.00')
 assert.equal(copied.weight,200)
 assert.equal(copied.warehouse,'')
 const auto=page.getByRole('checkbox',{name:'自动插入模板详情图'})
 await auto.uncheck()
 await button('保存本款配置').click()
 await page.waitForFunction(()=>window.config.templates[0].omit_template_images===true)
 assert.equal(await page.evaluate(()=>window.config.templates[0].layout.some(b=>b.kind==='template')),false)
 assert.ok(!await page.evaluate(()=>window.config.shops[0].omit_template_images))
 assert.equal(await auto.isChecked(),false)
 await page.getByRole('button',{name:'复制商品资料',exact:true}).first().click()
 assert.ok(await auto.isChecked())
 await saveConfig(({templates,shops})=>{
  assert.equal(templates[0].layout.filter(b=>b.kind==='template').length,1)
  assert.equal(shops[0].description,'คำอธิบาย')
 })
 await page.goto(origin)
 await checkCategory(1230)
 await page.getByRole('button',{name:/示例店12/}).click()
 await page.getByLabel('税前售价 · CNY').fill('19.50')
 const editor=page.getByRole('textbox',{name:'商品详情正文'})
 await editor.focus()
 await page.keyboard.press('Control+a')
 await editor.evaluate(el=>{
  const clipboardData=new DataTransfer()
  clipboardData.setData('text/plain','ทดสอบการแทนที่ข้อความ')
  el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
 })
 await page.getByLabel('税前售价 · THB').fill('98')
 await button('另存为公共模板').click()
 await page.getByRole('button',{name:'保存本款配置'}).click()
 await page.waitForFunction(()=>window.config)
 const config=await page.evaluate(()=>window.config)
 const states=await page.evaluate(async()=>{
  const {resolveReference}=await import('/catalog/salesLibrary.ts')
  const row={color_code:'black',size_code:'100'}
  const candidate=(id,status='matched')=>({ref:id.repeat(64),detail:id,status,sales:{shop:'12',cid:'92',style:'TEST',colors:{black:{name:'สีดำ',id}},sizes:{100:{id:'s',name:'100'}},keys:[';'+id+';s;']}})
  const pick=(a,b,ref='')=>resolveReference({shopSalesOptions:{12:[a,b]}},'12','92','TEST',[row],ref)
  const a=candidate('a'),b=candidate('b')
  return [pick(a,b).state,pick(a,b,b.ref).choice,pick(a,candidate('b','verified')).choice,pick(a,b,'c'.repeat(64)).state,pick(a,{...b,sales:{...b.sales,cid:'91'}}).choice]
 })
 assert.deepEqual(states,['ambiguous','b'.repeat(64),'b'.repeat(64),'missing','a'.repeat(64)])
 assert.equal(config.shops[0].price,'17.28')
 assert.equal(config.shops[1].price,'19.50')
 assert.equal(config.shops[1].priceTHB,'98')
 assert.equal(config.shops[1].description,'ทดสอบการแทนที่ข้อความ')
 assert.equal(config.shops[1].layout.filter(b=>b.kind==='template').length,1)
 assert.equal(config.templates[0].warehouse,'')
 assert.equal(config.templates[0].brand,'')
 await shopView.click()
 await shopButton('12').click()
 await copyFrom('从店铺方案复制',2)
 await page.getByLabel('店铺规格样板').selectOption('a'.repeat(64))
 await saveConfig(({shops})=>{
  assert.ok(shops[2].scheme)
  assert.equal(shops[2].shop,'12')
  assert.equal(shops[2].sales_ref,'a'.repeat(64))
 })
 await page.goto(origin+'?links')
 await shopButton('12').click()
 await copyFrom('从店铺方案复制',1)
 await page.getByLabel('方案名称').fill('男童短袖')
 await page.getByLabel('重量（克）').fill('280')
 await saveConfig(({shops})=>{
  assert.equal(shops[0].warehouse,'911')
  assert.equal(shops[0].brand,'7')
  assert.equal(shops[0].sales_ref,'f'.repeat(64))
  assert.equal(shops[0].weight,300)
  assert.equal(shops[1].cid,'92')
  assert.equal(shops[2].shop,'12')
  assert.equal(shops[2].warehouse,'912')
  assert.equal(shops[2].brand,'0')
  assert.equal(shops[2].weight,280)
  assert.equal(shops[2].price,'19.50')
  assert.ok(!shops[2].source&&!shops[2].plan&&!shops[2].inherit)
  assert.equal(shops[2].sales_ref,'a'.repeat(64))
 })
 await copyFrom('从公共模板复制',1)
 await page.getByLabel('税前售价 · THB').fill('108')
 await page.getByLabel('方案名称').fill('女童短袖')
 await checkCategory(780)
 await checkCategory(360)
 await checkCategory(1220)
 await saveConfig(({shops,templates})=>{
  assert.ok(shops[3].scheme&&shops[2].scheme!==shops[3].scheme)
  assert.equal(shops[3].priceTHB,'108')
  assert.equal(templates[0].priceTHB,undefined)
 })
 await library.click()
 await page.getByLabel('重量（克）').fill('330')
 const transfer=page.getByRole('dialog',{name:'复制到店铺'})
 await button('复制到店铺').click()
 await transfer.getByLabel(/示例店11/).check()
 await button('复制为新方案').click()
 await saveConfig(({shops,templates})=>{
  assert.equal(shops.length,5)
  assert.equal(shops[0].weight,300)
  assert.equal(shops[3].weight,300)
  assert.equal(shops[4].weight,330)
  assert.equal(shops[4].warehouse,'911')
  assert.equal(shops[4].brand,'0')
  assert.equal(templates[0].weight,330)
 })
 await library.click()
 await button('复制到店铺').click()
 await button('更新已有方案').click()
 await transfer.getByLabel(/男童短袖/).check()
 assert.ok(await button('更新所选资料').isDisabled())
 await transfer.getByLabel('包装与货到付款').check()
 cancelNext=true
 await button('更新所选资料').click()
 assert.ok(await transfer.isVisible())
 await button('更新所选资料').click()
 await saveConfig(({shops})=>{
  assert.equal(shops[2].weight,330)
  assert.equal(shops[2].price,'19.50')
  assert.equal(shops[2].warehouse,'912')
  assert.equal(shops[3].weight,300)
 })
 await library.click()
 cancelNext=true
 await button('删除模板').click()
 assert.ok(await button('删除模板').isVisible())
 assert.equal(cancelNext,false)
 await button('删除模板').click()
 await page.evaluate(()=>{window.rejectSave=true})
 await button('保存本款配置').click()
 await page.getByText(/版本冲突/).waitFor()
 assert.ok(await button('保存本款配置').isEnabled())
 assert.equal(await page.evaluate(()=>window.config.templates.length),1)
 await page.evaluate(()=>{window.rejectSave=false})
 await saveConfig(({shops,templates})=>{
  assert.equal(templates.length,0)
  assert.equal(shops.length,5)
  assert.ok(shops.every(p=>!p.plan&&!p.inherit))
  assert.equal(shops[2].weight,330)
 })
 await page.goto(origin+'?links')
 await page.evaluate(()=>{window.unsupported='12'})
 await shopButton('12').click()
 await add.click()
 await modal.getByLabel('从公共模板复制').check()
 const blockedSource=modal.getByLabel('复制来源').locator('option').filter({hasText:'规格样板'})
 await blockedSource.waitFor({state:'attached'})
 assert.ok(await blockedSource.isDisabled())
 await modal.getByRole('button',{name:'取消'}).click()
 await library.click()
 await button('复制到店铺').click()
 await transfer.getByRole('button',{name:'全选当前'}).click()
 assert.equal(await transfer.locator('.stores input:checked').count(),1)
 assert.ok(await transfer.getByLabel(/示例店12/).isDisabled())
 await transfer.getByRole('button',{name:'取消'}).click()
 await page.goto(origin+'?links')
 await page.evaluate(()=>{window.noDefault='12'})
 await library.click()
 await button('复制到店铺').click()
 await transfer.getByRole('button',{name:'全选当前'}).click()
 await button('复制为新方案').click()
 await page.getByText(/有 1 套需手选发货仓库/).waitFor()
 assert.equal(await page.getByLabel('发货仓库').inputValue(),'')
 await button('保存本款配置').click()
 await page.getByText(/示例店12 .*请核对发货仓库/).waitFor()
 await page.getByLabel('发货仓库').selectOption('912')
 await saveConfig(({shops})=>{
  assert.deepEqual(shops.map(p=>p.warehouse),['911','912','911','912'])
  assert.equal(shops[2].name,shops[3].name)
  assert.notEqual(shops[2].scheme,shops[3].scheme)
 })
 await page.goto(origin+'?compose')
 await button('按店铺生成').click()
 await page.locator('.store-options label').first().waitFor()
 const filter=page.getByPlaceholder('搜索店铺或方案')
 // 窄屏时搜索框和两个操作一起换行，宽屏时多余空间留在按钮右侧。
 for(const width of [2560,390,1440]){
  await page.setViewportSize({width,height:900})
  const layout=await page.locator('.shop-heading').evaluate(row=>{
   const [search,recheck,select]=[...row.querySelectorAll('input,button')].map(el=>el.getBoundingClientRect())
   return {
    gaps:[recheck.left-search.right,select.left-recheck.right],
    aligned:[recheck,select].every(rect=>Math.abs(rect.top+rect.height/2-search.top-search.height/2)<1),
    fits:row.scrollWidth<=row.clientWidth&&search.width>=120,
   }
  })
  assert.ok(layout.aligned&&layout.fits&&layout.gaps.every(gap=>gap>=6&&gap<=12),width+'px '+JSON.stringify(layout))
 }
 await filter.fill('女童短袖')
 assert.equal(await page.getByLabel('示例店11的刊登方案').inputValue(),await page.evaluate(()=>window.secondary))
 await button('全选可用').click()
 await filter.fill('示例店11')
 assert.equal(await page.getByLabel('示例店11的刊登方案').inputValue(),await page.evaluate(()=>window.secondary))
 assert.equal(await page.locator('.store-options label').count(),1)
 assert.equal(await page.locator('.store-options input:checked').inputValue(),'11')
 await page.getByLabel('示例店11的刊登方案').selectOption('11')
 assert.equal(await page.locator('.store-options input:checked').count(),1)
 const tile=name=>page.locator('.template-tiles label').filter({hasText:name}).locator('input')
 assert.ok(await tile('仅红色').isDisabled())
 await page.locator('.template-tiles').getByText('缺少选色图：黑').waitFor()
 assert.equal(await page.locator('.template-tiles input:checked').count(),0)
 assert.ok(await page.locator('.composition-actions .primary').isDisabled())
 await tile('本次平铺图').check()
 assert.ok(await page.locator('.composition-actions .primary').isEnabled())
 await button('恢复店铺默认').click()
 assert.equal(await page.locator('.template-tiles input:checked').count(),0)
 await page.getByLabel('示例店11的刊登方案').selectOption({label:'女童短袖'})
 assert.equal(await page.locator('.store-options input:checked').count(),1)
 await filter.fill('示例店12')
 assert.equal(await page.locator('.store-options input:checked').count(),0)
 assert.equal(await page.locator('.store-options input').inputValue(),'12')
 await button('全选可用').click()
 await filter.fill('')
 assert.equal(await page.locator('.store-options input:checked').count(),2)
 assert.ok(await tile('共用模板').isChecked())
 await tile('本次平铺图').check()
 assert.equal(await page.locator('.store-choice:has(input:checked)').getByText(/本次平铺图/).count(),2)
 await button('恢复店铺默认').click()
 assert.ok(await tile('共用模板').isChecked())
 await page.getByRole('checkbox',{name:'前胸大图',exact:true}).uncheck()
 await page.getByRole('checkbox',{name:'左胸小标',exact:true}).check()
 // 另一窗口原位更新后，回到组合贴图和手动刷新都保留两家店及已指定的印花部位。
 await page.evaluate(()=>{
  Object.assign(window.liveTemplate,{name:'更新后的共用模板',row_version:2})
  window.dispatchEvent(new Event('focus'))
 })
 await page.locator('.store-options').getByText(/更新后的共用模板/).first().waitFor()
 assert.equal(await page.locator('.store-options input:checked').count(),2)
 await page.getByRole('button',{name:'刷新商品与素材'}).click()
 await page.waitForFunction(()=>!document.querySelector('[aria-label="刷新商品与素材"]').disabled)
 assert.equal(await page.locator('.store-options input:checked').count(),2)
 assert.equal(await page.getByRole('checkbox',{name:'左胸小标',exact:true}).isChecked(),true)
 await page.getByRole('button',{name:/生成 2 份发布稿/}).click()
 assert.deepEqual(await page.evaluate(()=>window.intent.pairs.map(p=>p.parts.map(c=>c.part))),[['左胸小标']])
 assert.deepEqual(await page.evaluate(()=>window.intent.stores),[await page.evaluate(()=>window.secondary),'12'])
 assert.equal(await page.evaluate(()=>window.intent.generateTitle),true)
 assert.ok(await page.evaluate(()=>window.intent.pairs.every(p=>!p.title)))
 const notice=page.locator('.composition-notice')
 await notice.getByText('发布稿提交失败').waitFor()
 await tile('本次平铺图').check()
 await page.evaluate(()=>window.hold=true)
 await page.getByLabel('AI 生成泰语标题').uncheck()
 await page.getByRole('button',{name:/生成 2 份发布稿/}).click()
 assert.equal(await page.evaluate(()=>window.intent.generateTitle),false)
 assert.ok(await page.evaluate(()=>window.intent.storeTemplate===window.otherTemplate&&window.intent.pairs.every(p=>p.template===window.otherTemplate)))
 assert.ok(!await page.evaluate(()=>window.calls.includes('saveShopCatalog')))
 await notice.getByText('发布稿贴图生成中，请稍后').waitFor()
 assert.ok(await button('正在生成…').isDisabled())
 await page.evaluate(()=>window.accept())
 await notice.getByText('正在同步任务进度，请勿重复提交').waitFor()
 assert.ok(await button('正在生成…').isDisabled())
 await page.evaluate(()=>window.stage('composing',{queued:true,imageDone:0,progress:0}))
 await notice.getByText('排队中').waitFor()
 await page.evaluate(()=>window.stage('composing'))
 await notice.getByText(/图片 12 \/ 29 张 · 已保存 0 \/ 2 份/).waitFor()
 assert.ok(await button('正在生成…').isDisabled())
 await notice.getByText('查看任务进度').click()
 const first=page.locator('.task-card').first()
 await first.getByText('印花 22').waitFor()
 assert.match(await first.innerText(),/12 \/ 29 张 · 39%/)
 await page.evaluate(()=>window.stage('generatingTitle',{imageDone:29,progress:95}))
 await first.getByText('生成泰语标题中').waitFor()
 await page.evaluate(()=>window.stage('savingDraft',{savedCount:1,imageDone:29,progress:98}))
 await first.getByText('已保存 1 / 2 份').waitFor()
 await page.evaluate(()=>window.stage('failed',{error:'保存中断',savedCount:1}))
 await notice.getByText('保存中断').waitFor()
 await page.getByRole('button',{name:'重试',exact:true}).waitFor()
 await page.evaluate(()=>window.stage('saved',{savedCount:2,pendingTitles:1,progress:100,imageDone:29}))
 await notice.getByText('已保存 2 份发布稿').waitFor()
 await notice.getByText('1 份待补泰语标题').waitFor()
 await page.getByRole('link',{name:'查看发布稿',exact:true}).waitFor()
 await page.goto(origin+'?pending')
 const fill=page.getByPlaceholder('补充泰语标题')
 await fill.fill('短标题')
 assert.ok(await button('保存发布稿').isDisabled())
 cancelNext=true
 await button('仅重试标题').click()
 assert.ok(!await page.evaluate(()=>window.calls.includes('retryTitle')))
 await button('仅重试标题').click()
 await page.waitForFunction(()=>window.calls.includes('retryTitle'))
 await fill.fill('เสื้อยืดแขนสั้นสำหรับเด็กพิมพ์ลายกราฟิก')
 await button('保存发布稿').click()
 await page.waitForFunction(()=>window.calls.includes('completeTitle'))
 await button('先存为待补标题').click()
 await page.waitForFunction(()=>window.calls.includes('saveUntitled'))
 await page.goto(origin+'?settings')
 await page.getByText('AI 创作提示词',{exact:true}).click()
 const titleInput=page.getByLabel('泰语标题生成',{exact:true})
 assert.equal(await titleInput.inputValue(),'组织设置')
 await button('恢复默认').click()
 assert.equal(await titleInput.inputValue(),'默认提示词')
 await titleInput.fill('自定义标题规则')
 await button('保存提示词').click()
 assert.deepEqual(await page.evaluate(()=>window.prompts),{cutout_prompt:'提取',variation_prompt:'裂变',title_prompt:'自定义标题规则'})
 await page.goto(origin+'?draft')
 await page.locator('.draft-pick').first().waitFor()
 assert.equal(await page.locator('.draft-shop').count(),2)
 assert.equal(await page.locator('.shop-group').count(),0)
 await page.locator('.draft-state[data-status="可选店"]').nth(1).waitFor()
 await page.getByLabel('全选当前结果').check()
 const saved=await page.evaluate(()=>window.saved)
 assert.deepEqual(saved.map(s=>s.settings.category_id),['91','92'])
 assert.equal(saved[1].settings.attributes.miaoshou_metadata.shop_sales['12'].colors.black.id,'a12')
 assert.deepEqual(saved.map(s=>s.settings.attributes.miaoshou_metadata.warehouses),[{'11':'911'},{'12':'912'}])
 await page.getByRole('button',{name:'批量选择店铺'}).click()
 assert.equal(await page.locator('.matrix-cell input:checked').count(),2)
 assert.equal(await page.locator('.matrix-cell input').count(),4)
 assert.equal(await page.locator('.matrix-cell input:disabled').count(),2)
 assert.equal((await page.evaluate(()=>window.calls)).includes('collectOne'),false)
 await page.goto(origin+'?issues')
 const status=page.locator('.draft-state button')
 await status.first().hover()
 const tip=page.getByRole('tooltip')
 await tip.getByText('请补充泰语标题').waitFor()
 await tip.getByText('原仓库已变化，请手动核对').waitFor()
 assert.ok(!(await tip.innerText()).includes('库存'))
 await status.first().click()
 await page.getByRole('dialog',{name:'发布稿预览'}).getByText('原仓库已变化，请手动核对').waitFor()
 await button('关闭预览').click()
 await status.nth(1).focus()
 await tip.getByText('展示图未就绪').waitFor()
 assert.equal(await page.evaluate(()=>window.saved.length),1)
 await page.goto(origin+'?background')
 await page.evaluate(()=>window.complete())
 await page.waitForFunction(()=>window.calls.filter(op=>op==='preflight').length===2)
 await page.evaluate(()=>{window.complete();window.openDrafts()})
 await page.locator('.draft-state[data-status="可选店"]').nth(1).waitFor()
 assert.equal(await page.evaluate(()=>window.saved.length),2)
 assert.ok(await page.evaluate(()=>!window.calls.includes('collectOne')))
 await page.goto(origin+'?protected')
 await page.locator('.draft-state[data-status="已创建采集箱"]').waitFor()
 assert.equal(await page.evaluate(()=>window.saved.length),0)
 await page.goto(origin+'?race')
 await page.waitForFunction(()=>!!window.releaseList)
 await page.evaluate(()=>window.complete('savingDraft'))
 await page.waitForFunction(()=>window.calls.filter(op=>op==='preflight').length===2)
 await page.evaluate(()=>window.releaseList())
 await page.locator('.draft-state[data-status="可选店"]').waitFor()
 await page.locator('.draft-state[data-status="待核对"] button').hover()
 await tip.getByText(/店铺预检未确认/).waitFor()
 await page.evaluate(()=>window.complete())
 await page.waitForFunction(()=>window.calls.filter(op=>op==='list').length===4)
 await page.locator('.draft-state[data-status="可选店"]').waitFor()
 assert.equal(await page.evaluate(()=>window.saved.length),2)
 assert.deepEqual(errors,[])
 console.log('店铺方案、公共模板复制、按店选方案、跨店拦截、生成后自动核对、问题提示、旧稿保护和并发刷新通过')
}catch(e){if(browser){const page=browser.contexts()[0]?.pages()[0];console.log((await page?.locator('body').innerText())?.slice(0,390))}throw e}
finally{await browser?.close();await vite.close()}
