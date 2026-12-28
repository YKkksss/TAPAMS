// 在隔离工作台中走真实 Vue 组件，所有素材、任务与授权均为本机替身。
import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'

const vite=await createServer({root:'renderer',configFile:false,plugins:[vue(),{
 name:'print-region-test',resolveId(id){if(id==='/vue-lib.js')return id},
 load(id){if(id==='/vue-lib.js')return "export * from 'vue'"}
}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
let browser
try{
 await vite.listen()
 const origin=vite.resolvedUrls.local[0]
 browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1366,height:830}})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.setDefaultTimeout(5500)
 await page.route('**/*',route=>{
  const url=route.request().url()
  if(!url.startsWith(origin))return route.abort()
  if(url===origin)return route.fulfill({contentType:'text/html',body:'<!doctype html><html class="workspace-shell-enabled" data-cockpit-theme="dark"><style>'+readFileSync("public/local/workspace-shell.css","utf8")+'</style><body><div id="app"></div><script type="module" src="/example.js"></script></body></html>'})
  if(url===origin+'example.js')return route.fulfill({contentType:'text/javascript',body:`
   import {createApp} from '/vue-lib.js'
   import Prints from '/PrintsPage.vue'
   import Composition from '/CompositionPage.vue'
   import Studio from '/StudioPage.vue'
   import '/style.css'
   const parts=['前胸大图','前下摆','左袖','右袖']
   const designs=Array.from({length:20},(_,i)=>({label:'印花'+i,origin:i<4?'extracted':'generated',id:'d'+i,version_id:'v'+i,face_mode:'front',
    state:i===3?'candidate':'approved',review_decision:i===3?'':'approve',print_code:i===3?'':String(100000+i),created_at:new Date().toISOString(),
    faces:[{id:'f'+i,art_asset_id:'a'+i,side:'front',region:{part:parts[i%4],revision:1,position:{box:[200,100,500,400],garment_box:[100,0,700,800],where:'居中'},link_group:'g'+Math.floor(i/4)}}]}))
   const style={name:'测试',id:'style',style_code:'DS01',style_version_id:'s1',price:80,variants:[{color_code:'red',color_label:'红',size_code:'100'}]}
   const regions=parts.slice(0,2).map((part,i)=>({part,side:'front',placement:{x:.3,y:.1+.45*i,width:.2,height:.2}}))
   const template={name:'仅前胸下摆',template_version_id:'t1',slots:['main','sku'].map(kind=>({id:kind,kind,slot_key:kind,base_asset_id:kind,color_code:kind==='sku'?'red':'',regions}))}
   const ok=value=>({ok:true,value})
   const image=()=>{const c=document.createElement('canvas');c.width=c.height=240;const g=c.getContext('2d');g.fillStyle='#32b997';g.fillRect(55,55,130,130);return ok(c.toDataURL())}
   const job={id:'retry',state:'partial',settings:{mode:'variation',style:'测试',model:'mock'},steps:[{id:'failed-one',state:'failed',input:{faces:designs[2].faces,variant_no:3,slot:3}},{id:'success',state:'succeeded',input:{faces:designs[4].faces,variant_no:2,slot:2},result:{faces:designs[4].faces,version_id:'v4',elapsed_ms:1200}}]}
   window.pod={assetPreview:image,canvasPreview:image,assetOriginal:image,creativePrompts:()=>ok({}),catalog:op=>ok(op==='listStyles'?[style]:[template]),source:(k,args)=>{
    if(k==='designs')return ok(designs)
    if(k==='updateDesign'){window.updated=args.body;return ok({})}
    if(k==='studio'){if(args.op==='retry')window.retried=args.body;return ok(job)}
    if(k==='policy')return ok({check_enabled:false,ip_enabled:false})
    return ok([])
   }}
   const mode=location.hash.slice(1)
   const app=createApp(({prints:Prints,compose:Composition,studio:Studio})[mode],{profile:{username:'sample',runtime:{imports:[]},permissions:[]},initial:[],batch:mode==='studio'?'retry':'',batches:[],onCreate:ids=>window.selected=ids})
   app.mount('#app')
  `})
  return route.continue()
 })
 const visit=async name=>{await page.goto('about:blank');await page.goto(origin+'#'+name)}
 await visit('prints')
 const first=page.locator('.design-card').first()
 await first.locator('button[aria-label="裂变印花"]').click({force:true})
 const dialog=page.locator('dialog.related-prints')
 await dialog.waitFor()
 assert.equal(await dialog.locator('.tiles label').count(),3)
 assert.equal(await dialog.locator('.tiles input:checked').count(),3)
 await dialog.locator('.tiles input').last().uncheck()
 await dialog.locator('.primary').click()
 assert.deepEqual(await page.evaluate(()=>window.selected),['v0','v1','v2'])
 await first.locator('.linked-count').click()
 await page.getByLabel('默认印花部位').selectOption('右前下摆')
 await page.getByText(/参考图定位.*50%/).click()
 const left=page.locator('.position-editor input').first()
 await left.fill('600')
 await page.getByText('保存印花资料',{exact:true}).click()
 await page.getByText(/定位框需填写/).waitFor()
 assert.equal(await page.evaluate(()=>window.updated),undefined)
 await left.fill('210')
 await page.getByLabel('保存时将当前印花移出关联组').check()
 await page.getByText('保存印花资料',{exact:true}).click()
 await page.waitForFunction(()=>window.updated)
 assert.deepEqual(await page.evaluate(()=>window.updated.regions),[{face_id:'f0',part:'右前下摆',revision:1,unlink:true,box:[210,100,500,400]}])
 await visit('compose')
 await page.locator('.print-tiles input').first().check()
 await dialog.waitFor()
 assert.equal(await dialog.locator('.tiles input:disabled').count(),2)
 assert.match(await dialog.innerText(),/模板未配置/)
 assert.match(await dialog.innerText(),/待审核/)
 await dialog.locator('.primary').click()
 assert.equal(await page.locator('.placement-grid input:checked').count(),2)
 assert.equal(await page.locator('.print-tiles input:checked').count(),1)
 await page.locator('.placement-grid input').first().uncheck()
 assert.equal(await page.locator('.placement-grid input:checked').count(),1)
 await page.locator('.placement-grid input').first().check()
 await page.getByRole('checkbox',{name:'前下摆',exact:true}).uncheck()
 assert.equal(await page.locator('.placement-grid input:checked').count(),1)
 await visit('studio')
 page.on('dialog',d=>d.accept())
 await page.getByText('仅重试此项').click()
 assert.deepEqual(await page.evaluate(()=>window.retried),{step_id:'failed-one'})
 await page.getByText('继续二创',{exact:true}).click()
 await dialog.waitFor()
 assert.equal(await dialog.locator('.tiles label').count(),3)
 assert.match(await dialog.innerText(),/100005/)
 assert.doesNotMatch(await dialog.innerText(),/100001/)
 await dialog.getByText('仅使用当前印花').click()
 await dialog.waitFor({state:'hidden'})
 assert.deepEqual(errors,[])
 console.log('印花关联弹窗、纠正、解除、缺位、未审核、多部位贴图、单张重试通过')
}finally{await browser?.close();await vite.close()}
