import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'

import {plan,render} from '../../workbench/composition.cjs'
import sharp from 'sharp'
const vite=await createServer({root:'renderer',configFile:false,plugins:[vue(),{name:'vue-test',resolveId(id){if(id==='/vue-lib.js')return id},load(id){if(id==='/vue-lib.js')return "export * from 'vue'"}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
let browser
try{
 await vite.listen()
 const origin=vite.resolvedUrls.local[0]
 browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1366,height:820}})
 page.setDefaultTimeout(7000)
 const errors=[]
 page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 await page.route('**/*',route=>{
   const url=route.request().url()
   if(!url.startsWith(origin))return route.abort()
   if(url===origin)return route.fulfill({contentType:'text/html',body:'<!doctype html><html class="workspace-shell-enabled" data-cockpit-theme="light"><style>'+readFileSync("public/local/workspace-shell.css","utf8")+'</style><body><div id="app"></div><script type="module" src="/test.js"></script></body></html>'})
   if(url===origin+'test.js')return route.fulfill({contentType:'text/javascript',body:`
    import {createApp,reactive} from '/vue-lib.js'
    import Composition from '/CompositionPage.vue'
    import '/style.css'
    const colors=['杏色','黑色','宝蓝','咖啡色','绿色','浅灰','粉色','紫色','红色','白色']
    const variants=colors.map((color_label,i)=>({color_code:'c'+i,color_label,size_code:'100',garment_code:'D'+i}))
    const style={name:'短袖',id:'style',style_code:'DS01',style_version_id:'style1',price:80,variants}
    const region={side:'front',x:.35,y:.31,width:.30,height:.30}
    const slot=(slot_key,kind,color_code)=>({slot_key,kind,color_code,base_asset_id:slot_key,regions:[region]})
    const template={name:'经典短袖',template_version_id:'template',slots:[slot('main','main'),...variants.map(v=>slot(v.color_code,'sku',v.color_code)),slot('detail','detail')]}
    template.slots[0].regions.push({...region,side:'back',x:.8,width:.15})
    const design={label:'AI 创作 · 印花裂变',print_code:'100024',version_id:'flower',face_mode:'front',state:'approved',origin:'generated',review_decision:'approve',faces:[{side:'front',art_asset_id:'art'}]}
    const back={...design,label:'海边日落与椰子树夏季限定系列背面印花.png',version_id:'reverse',face_mode:'back',print_code:'100030',faces:[{side:'back',art_asset_id:'reverse'}]}
    const extra=Array.from({length:18},(_,i)=>({...design,version_id:'extra'+i,print_code:i?String(100100+i):'00001234567890123456',label:i?'':'LongUnbrokenPrintNameToCheckWrapping.png'}))
    extra[2].label='AI 抠图 · 这是一张名称很长的复古夏季限定款短袖印花示例图'.repeat(3)
    const ok=value=>({ok:true,value})
    const photo=id=>{
      const c=document.createElement('canvas')
      c.width=500;c.height=id==='art'?250:500
      const ctx=c.getContext('2d')
      if(id==='art'){
        ctx.fillStyle='#ef131b';ctx.fillRect(0,0,500,250)
        ctx.font='bold 90px sans-serif';ctx.fillStyle='white';ctx.fillText('POD',140,155)
      }else{
        ctx.fillStyle='#edf1f2';ctx.fillRect(0,0,500,500)
        ctx.fillStyle=['#ffc698','#373b43','#77a7ed','#bb9180','#a9c391','#adb8c4','#eca6bc','#9f86ce','#c84141','#fff'][Number(id.slice(1))]||'#fff'
        ctx.fill(new Path2D('M 120 66 L 197 41 Q 250 115 303 41 L 380 66 L 465 175 L 391 215 L 379 190 L 379 455 L 120 455 L 120 190 L 109 215 L 35 175 Z'))
      }
      return c.toDataURL()
    }
    window.testData={template,design,art:photo('art'),base:photo('main'),calls:[]}
    let unavailable=true
    const second={...template,name:'衣架展示',template_version_id:'other'}
    window.pod={catalog:async op=>ok(op==='listStyles'?[style]:[template,second]),assetPreview:async id=>ok(photo(id)),canvasPreview:async id=>{
        if(id==='detail'&&unavailable){unavailable=false;return {ok:false}}
        return ok(photo(id))
      },
      source:async(k,input)=>{
        if(k==='designs')return ok([design,back,...extra])
        if(input.op==='templateUsage')return ok(window.testData.history||[])
        window.testData.calls.push(input)
        return ok({count:1,ids:['mock']})
      }}
    const runtime=reactive({imports:[]})
    window.complete=()=>runtime.imports.push({key:'mock',kind:'compose',state:'saved'})
    createApp(Composition,{profile:{username:'test',runtime,permissions:[]},initial:[]}).mount('#app')
   `})
   return route.continue()
 })
 await page.goto(origin)
 await page.getByRole('heading',{name:'组合贴图',exact:true}).waitFor()
 assert.equal(await page.locator('.compose-tabs').count(),0)
 const button=name=>page.getByRole('button',{name,exact:true})
 const grid=page.locator('.print-tiles')
 await grid.locator('.print-name').first().waitFor()
 const checkCards=async()=>{
  const layout=await grid.evaluate(el=>{
   const cards=[...el.children]
   return {
    height:el.clientHeight,scroll:el.scrollHeight>el.clientHeight,width:el.firstElementChild.clientWidth,
    fits:el.scrollWidth<=el.clientWidth&&[...el.querySelectorAll('.print-meta,.print-meta b,.print-meta em')].every(v=>
     v.scrollWidth<=v.clientWidth+1&&v.scrollHeight<=v.clientHeight+1&&v.clientHeight<=parseFloat(getComputedStyle(v).lineHeight)+1),
    even:cards.every(card=>card.clientHeight===cards[0].clientHeight),
    names:cards.every(card=>{
     const name=card.querySelector('.print-name')
     return name.clientHeight<=2*parseFloat(getComputedStyle(name).lineHeight)+1&&
      name.scrollWidth<=name.clientWidth+1&&card.title===name.textContent
    }),
   }
  })
  assert.equal(layout.height,386)
  assert.ok(layout.scroll&&layout.width>=128&&layout.fits&&layout.even&&layout.names,JSON.stringify(layout))
 }
 await checkCards()
 assert.equal(await grid.locator('.print-name').nth(1).innerText(),'海边日落与椰子树夏季限定系列背面印花.png')
 assert.equal(await grid.locator('.print-name').nth(3).innerText(),'未命名印花')
 assert.ok(await grid.locator('.print-name').nth(4).evaluate(name=>name.scrollHeight>name.clientHeight))
 assert.equal(await grid.locator('b').nth(2).innerText(),'00001234567890123456')
 for(const width of [390,768,1024,1440]){
  await page.setViewportSize({width,height:820})
  await checkCards()
 }
 await page.setViewportSize({width:2560,height:1369})
 await page.evaluate(()=>{document.querySelector('.compose').style.maxWidth='2060px';document.documentElement.dataset.cockpitTheme='dark'})
 await checkCards()
 assert.equal(await grid.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),5)
 assert.ok(await grid.locator('label').first().evaluate(el=>el.clientWidth>=150))
 await page.evaluate(()=>{document.querySelector('.compose').style.maxWidth='';document.documentElement.dataset.cockpitTheme='light'})
 await page.setViewportSize({width:1366,height:820})
 await grid.locator('.print-name').first().click()
 assert.ok(await grid.locator('input').first().isChecked())
 const sets=page.locator('.template-tiles input')
 await sets.nth(1).click()
 assert.equal(await sets.nth(1).isChecked(),false)
 assert.match(await page.locator('.limit-note').first().innerText(),/100024.*经典短袖/)
 await page.locator('.print-tiles input').nth(1).check()
 await page.getByLabel('选择 100030 经典短袖').uncheck()
 await sets.nth(1).check()
 assert.ok(await page.getByLabel('选择 100024 衣架展示').isDisabled())
 assert.ok(await page.getByLabel('选择 100030 衣架展示').isChecked())
 assert.ok(await page.getByLabel('选择 100024 经典短袖').isChecked())
 await page.locator('.combinations-section button').first().click()
 await button('全选可用').click()
 assert.equal(await page.locator('.combination-row input:checked').count(),2)
 assert.equal(await page.locator('.combination-row input:disabled').count(),2)
 await button('清空模板').click()
 await sets.nth(0).check()
 await page.locator('.print-tiles input').nth(1).uncheck()
 const layer=page.locator('.large .layer').first()
 await layer.waitFor()
 assert.equal(await page.locator('.strip button').count(),12)
 const canvas=page.locator('.large canvas')
 const pixels=async()=>canvas.evaluate(el=>{
  const {width:w,height:h}=el,buf=el.getContext('2d').getImageData(0,0,w,h).data
  let x=0,y=0,n=0
  for(let i=0;i<w*h;i++)if(buf[4*i]>190&&buf[4*i+1]<70){x+=i%w;y+=Math.floor(i/w);n++}
  return {x:x/n/w,y:y/n/h,n}
 })
 assert.ok((await pixels()).n>200)
 const screenshot=async n=>{if(process.env.TAPAMS_UI_DIR)await page.screenshot({path:process.env.TAPAMS_UI_DIR+'/preview'+n+'.png'})}
 await screenshot(1)
 const legacy=page.locator('.placement-grid')
 assert.equal(await legacy.getByRole('checkbox').count(),10)
 assert.equal(await legacy.locator('input:disabled').count(),8)
 assert.ok(await legacy.getByRole('checkbox',{name:'前胸大图'}).isChecked())
 assert.ok(await legacy.getByRole('checkbox',{name:'左胸小标'}).isDisabled())
 async function drag(target,dx,dy){
  const b=await target.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2
  await page.mouse.move(x,y);await page.mouse.down()
  await page.mouse.move(x+dx,y+dy,{steps:8})
  await page.mouse.up()
 }
 const start=await pixels()
 await drag(layer,22,15)
 assert.ok((await pixels()).x>start.x+.025)
 await button('撤销').click()
 assert.ok(Math.abs((await pixels()).x-start.x)<.001)
 await button('重做').click()
 await drag(page.locator('.large .br'),12,10)
 assert.ok((await pixels()).n>start.n*1.1)
 await drag(page.locator('.large .rotate'),30,5)
 const after=await pixels()
 await button('下一张').click()
 await layer.waitFor()
 assert.ok(Math.abs((await pixels()).x-start.x)<.001)
 await button('上一张').click()
 await layer.waitFor()
 assert.ok(Math.abs((await pixels()).x-after.x)<.001)
 await page.getByLabel('批量调整').click()
 await button('应用到全部同面区域').click()
 assert.equal(await page.locator('.strip [title="已调整"]').count(),11)
 await button('撤销').click()
 assert.equal(await page.locator('.strip [title="已调整"]').count(),1)
 await page.locator('.strip button').last().click()
 await button('重新加载图片').click()
 await canvas.waitFor()
 assert.equal(await layer.count(),0)
 await page.locator('.strip button').first().click()
 await layer.waitFor()
 assert.equal(await page.evaluate(()=>window.testData.calls.length),0)
 await button('放大编辑').click()
 await page.locator('.studio.full').waitFor()
 await button('退出放大').click()
 await button('添加背面印花').click()
 assert.match(await grid.locator('button').innerText(),/海边日落与椰子树夏季限定系列背面印花.png/)
 assert.equal(await grid.locator('button').getAttribute('title'),'海边日落与椰子树夏季限定系列背面印花.png')
 await page.locator('.print-tiles button').click()
 await page.locator('.large .layer').nth(1).waitFor()
 await button('取消配对').click()
 await button('生成 2 份发布稿').waitFor()
 await button('合为双面款').click()
 await page.getByText('正面 100024 · 背面 100030',{exact:false}).waitFor()
 await page.locator('.large .layer').nth(1).waitFor()
 assert.ok(Math.abs((await pixels()).x-after.x)<.001)
 assert.equal(await page.evaluate(()=>window.testData.calls.length),0)
 await page.setViewportSize({width:390,height:800})
 await checkCards()
 await page.evaluate(()=>document.documentElement.dataset.cockpitTheme='dark')
 await canvas.scrollIntoViewIfNeeded()
 await screenshot(2)
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1))
 await page.getByLabel('AI 生成泰语标题').uncheck()
 await button('确认双面并生成 1 份发布稿').click()
 await page.evaluate(()=>window.complete())
 const link=page.getByRole('link',{name:'查看发布稿'})
 await link.waitFor()
 assert.equal(await link.getAttribute('href'),'#/drafts')
 assert.ok(await canvas.isVisible())
 const {calls,template,design,art,base}=await page.evaluate(()=>window.testData)
 assert.equal(calls.length,1)
 const job=calls[0],pair=job.pairs[0]
 assert.equal(job.op,'create')
 assert.equal(job.confirmPair,true)
 assert.equal(pair.back,'reverse')
 assert.equal(job.pairs.length,1)
 assert.equal(pair.adjust.original,false)
 assert.equal(pair.adjustments.length,1)
 assert.ok(Math.abs(pair.adjustments[0].placement.rotation_deg)>5)
 const first=plan(template,design,job.colors,pair.adjust,pair.adjustments)[0]
 const png=url=>Buffer.from(url.split(',')[1],'base64')
 const jpg=await render(png(base),png(art),first.transforms,'main')
 const buf=await sharp(jpg).removeAlpha().raw().toBuffer()
 let x=0,y=0,n=0
 for(let i=0;i<1e6;i++)if(buf[i*3]>190&&buf[i*3+1]<70){x+=i%1000;y+=Math.floor(i/1000);n++}
 assert.ok(n>1000&&Math.abs(x/n/1000-after.x)<.003&&Math.abs(y/n/1000-after.y)<.003)
 await button('取消配对').click()
 await page.locator('.print-tiles input').nth(1).uncheck()
 await page.evaluate(()=>window.testData.history=[{code:'100024',template:'other',name:'衣架展示'}])
 await button('刷新商品与素材').click()
 await page.getByText(/已用于「衣架展示」/).waitFor()
 assert.ok(await page.getByLabel('选择 100024 经典短袖').isDisabled())
 assert.equal(await page.getByLabel('选择 100024 经典短袖').isChecked(),false)
 await sets.nth(1).check()
 assert.ok(await page.getByLabel('选择 100024 衣架展示').isChecked())
 await button('清空模板').click()
 await sets.first().click()
 assert.equal(await sets.first().isChecked(),false)
 assert.match(await page.locator('.limit-note').first().innerText(),/100024.*衣架展示/)
 // 同一张底图上有大图和小标。选择部位应立即改变预览，并将每个部位的版本传到生成任务。
 await page.evaluate(()=>{
  window.testData.history=[]
  for(const s of window.testData.template.slots){
   s.regions[0].part='前胸大图'
   s.regions.push({side:'front',part:'左胸小标',x:.56,y:.30,width:.11,height:.1})
   s.regions.push({side:'front',part:'袖口',x:.14,y:.30,width:.08,height:.08})
   if(s.color_code==='c1')s.regions.push({side:'front',part:'右袖',x:.8,y:.35,width:.1,height:.1})
  }
 })
 await button('刷新商品与素材').click()
 // 手动清空的模板刷新后仍为空。解除占用后，再明确选回经典短袖。
 await page.locator('button[aria-label="刷新商品与素材"]:enabled').waitFor()
 assert.equal(await page.locator('.template-tiles input:checked').count(),0)
 await sets.first().check()
 const picker=page.locator('.placement-picker')
 await picker.waitFor()
 assert.equal(await picker.getByRole('checkbox',{name:'前胸大图'}).isChecked(),true)
 assert.equal(await page.locator('.large .layer').count(),1)
 await picker.getByRole('checkbox',{name:'前胸大图'}).uncheck()
 await page.getByText(/请选择要贴图的部位/).waitFor()
 await picker.getByRole('checkbox',{name:'左胸小标'}).check()
 await layer.waitFor()
 await picker.getByRole('checkbox',{name:'袖口'}).check()
 assert.equal(await picker.locator('.placement-option').count(),11)
 assert.ok(await picker.getByRole('checkbox',{name:'右袖'}).isDisabled())
 await picker.getByRole('button',{name:'袖口的印花'}).click()
 const chooser=page.getByRole('dialog',{name:'选择部位印花'})
 await chooser.getByRole('searchbox').fill('100030')
 await chooser.getByRole('button',{name:/100030/}).click()
 assert.ok(await chooser.isHidden())
 await button('定位左胸小标').click()
 assert.ok(await page.locator('.large .layer').first().evaluate(el=>el.classList.contains('selected')))
 await page.locator('.layer-tools').getByRole('button',{name:/袖口/}).click()
 assert.ok(await page.locator('.large .layer').nth(1).evaluate(el=>el.classList.contains('selected')))
 await page.locator('.large .layer').nth(1).waitFor()
 assert.equal(await page.locator('.large .layer').count(),2)
 assert.ok(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await page.setViewportSize({width:1440,height:960})
 await picker.scrollIntoViewIfNeeded()
 await screenshot('部位选择')
 await page.getByRole('button',{name:/生成.*1.*发布稿/}).click()
 await page.waitForFunction(()=>window.testData.calls.length===2)
 const req=await page.evaluate(()=>window.testData.calls[1].pairs[0].parts)
 assert.deepEqual(req.map(c=>[c.part,c.version_id,c.source_side]),[['左胸小标','flower','front'],['袖口','reverse','back']])
 assert.deepEqual(errors,[])
 console.log('通过：选完即预览、12 张缩略图、拖动、撤回重做、缩放旋转、单图隔离、窄屏、仅生成一次、高清成品位置核对')
}finally{
 await browser?.close()
 await vite.close()
}
