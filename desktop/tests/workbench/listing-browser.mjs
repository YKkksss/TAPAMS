import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'

const vite=await createServer({root:'renderer',configFile:false,plugins:[vue(),{name:'vue-test',resolveId(id){if(id==='/vue-lib.js')return id},load(id){if(id==='/vue-lib.js')return `export * from 'vue'`}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
let browser
try{
 await vite.listen()
 const origin=vite.resolvedUrls.local[0]
 browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'})
 const page=await browser.newPage({viewport:{width:360,height:800}})
 page.setDefaultTimeout(5000)
 const errors=[]
 page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 page.on('response',r=>{if(r.status()>=400)console.error(r.url(),r.status())})
 await page.route('**/*',route=>{
   const url=route.request().url()
   if(url===origin)return route.fulfill({contentType:'text/html',body:'<style>*{box-sizing:border-box}</style><div id="app"></div><script type="module" src="/test.js"></script>'})
   if(url===origin+'test.js')return route.fulfill({contentType:'text/javascript',body:`
    import {createApp,reactive} from '/vue-lib.js'
    import TK from '/catalog/TkPublish.vue'
    const success=data=>({ok:true,value:{source:'remote',data,fetched_at:new Date().toISOString()}})
    const shops=['1','2'].map(id=>({id,name:'店铺'+id,enabled:true,external_shop_id:id,site:'TH',provider:'miaoshou',platform:'tiktok',auth_state:'active'}))
    window.pod={
      shops:async()=>({ok:true,value:shops}),
      miaoshouCategoryMetadata:async({shop_ids})=>{
        const status=window.mode
        if(status==='slow')await new Promise(r=>window.resume=r)
        if(status==='超时'||status==='限流')return {ok:false,detail:status}
        const name='属性'+shop_ids.join('')
        return success({categoryMetadata:{categorySaleAttrList:[],categoryProductAttrList:[{attrId:'1',name,valueIdAndRequiredCertificationIdsMap:{1:['C']},values:Array.from({length:88},(_,i)=>({id:String(i+1),name:'长选项'.repeat(35)+i}))}]}})
      },
      miaoshouTkWarehouses:async()=>success({shopWarehouseList:[]}),
      miaoshouTkBrands:async({next_page_token})=>success({brandList:[],nextPageToken:'T'})
    }
    window.openCatalog=async()=>{
      const {default:Catalog}=await import('/CatalogPage.vue')
      const draft=window.original??={id:crypto.randomUUID(),style_version_id:crypto.randomUUID(),style_code:'DS01',name:'测试短袖',category_id:'20',platform:'Tiktok shop',site:'TH',price:'88',currency:'THB',weight_g:100,attributes:{fabric:"棉"},logistics:{},variants:[{color_code:'white',size_code:'M',color_label:'白',size_label:'M'}]}
      window.pod.catalog=async(action,payload)=>{
       if(action==='listStyles')return {ok:true,value:[structuredClone(draft)]}
       if(action==='listTemplates')return {ok:true,value:[]}
       if(action==='updateStyle'){
        if(window.mode==='失败')return {ok:false}
        await new Promise(r=>window.respond=r)
        Object.assign(draft,payload,{style_version_id:crypto.randomUUID()})
        return {ok:true,value:structuredClone(draft)}
       }
       return {ok:false}
      }
      window.vueApp?.unmount()
      window.vueApp=createApp(Catalog,{profile:{username:'test',permissions:['listCatalog','manageCatalog'],runtime:{}}})
      window.vueApp.mount('#app')
    }
    window.vueApp=createApp(TK,{draft:reactive({category_id:'20',variants:[],attributes:{},logistics:{}}),categories:[{cid:'20',path:'短袖'}]})
    window.vueApp.mount('#app')
   `})
   return url.startsWith(origin)?route.continue():route.abort()
 })
 await page.goto(origin)
 await page.getByLabel('店铺1').check()
 const select=page.getByLabel('属性1',{exact:true})
 await select.waitFor()
 assert.equal(await select.locator('option').count(),41)
 await page.getByText('更多选项').click()
 assert.equal(await select.locator('option').count(),81)
 await select.focus()
 await page.keyboard.press('ArrowDown')
 await page.getByText(/所选属性需要/).waitFor()
 await page.getByText('清空',{exact:true}).click()
 await page.getByText(/所选属性需要/).waitFor({state:'hidden'})
 await page.getByText('撤销清空').click()
 await page.getByText(/所选属性需要/).waitFor()
 assert.equal(await select.inputValue(),'1')
 await page.getByText('查找更多品牌').click()
 await page.getByText('更多',{exact:true}).click()
 await page.getByText('更多',{exact:true}).waitFor({state:'hidden'})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.evaluate(()=>window.mode='slow')
 await page.getByLabel('店铺2').check()
 await page.waitForFunction(()=>!!window.resume)
 await page.evaluate(()=>window.mode='')
 await page.getByLabel('店铺1').uncheck()
 await page.getByLabel('属性2',{exact:true}).waitFor()
 await page.evaluate(()=>window.resume())
 for(const mode of ['超时','限流']){
  await page.evaluate(mode=>window.mode=mode,mode)
  await page.getByText('刷新妙手资料').click()
  await page.getByText(mode,{exact:false}).first().waitFor()
  assert.ok(await page.getByText('保存发布配置').isDisabled())
 }
 await page.setViewportSize({width:1350,height:850})
 await page.evaluate(()=>window.openCatalog())
 const name=page.getByLabel('商品名称',{exact:true})
 await name.fill('保存失败稿')
 await page.evaluate(()=>window.mode='失败')
 const save=page.getByText('保存商品',{exact:true})
 await save.click()
 await page.getByText(/服务器保存失败/).first().waitFor()
 await page.evaluate(()=>window.openCatalog())
 assert.equal(await name.inputValue(),'保存失败稿')
 await page.evaluate(()=>window.mode='慢')
 await save.click()
 await page.waitForFunction(()=>!!window.respond)
 await name.fill('提交之后的新内容')
 await page.evaluate(()=>window.respond())
 await page.getByText(/后续修改尚未保存/).first().waitFor()
 await page.evaluate(()=>window.openCatalog())
 assert.equal(await name.inputValue(),'提交之后的新内容')
 await page.evaluate(()=>{window.original.style_version_id=crypto.randomUUID();return window.openCatalog()})
 await save.click()
 await page.getByText(/版本冲突/).first().waitFor()
 assert.deepEqual(errors,[])
 console.log('通过：360px、键盘、长选项、清空撤回、品牌令牌、切店慢响应、超时及限流')
}finally{await browser?.close();await vite.close()}
