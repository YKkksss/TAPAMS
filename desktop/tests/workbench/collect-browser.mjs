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
    import {createApp} from '/vue-lib.js'
    import Page from '/ProductDraftPage.vue'
    const shop={id:crypto.randomUUID(),name:'Demo.Shop',enabled:true,external_shop_id:'30000001',site:'TH',provider:'miaoshou',platform:'tiktok',auth_state:'active'}
    const cid='1201296',key=shop.external_shop_id
    const miaoshou={cid,editModel:'shop',deliveryOptionSetType:'default',packageLength:36,packageWidth:28,packageHeight:2,
     skuImageColorByValue:{abc:'BK'},skuPropertyList:[{attrId:'100000',attrName:'สี',attrValueList:[{attrValueId:'abc',attrValue:'สีดำ'}]},{attrId:'100007',attrName:'ขนาด',attrValueList:[{attrValueId:'def',attrValue:'100'}]}],
     collectBoxDetailShopList:[{shopId:Number(key),site:'TH'}]}
    const miaoshou_metadata={version:2,sales_mapping_source:'miaoshou_category',stock:7,fetched_at:new Date().toISOString(),warehouses:{[key]:'90000000000000001'},sample_keys:[';abc;def;'],sample_shop:key,sample_cid:cid,
     choices:{color:{values:{BK:'abc'}},size:{values:{100:'def'}}}}
    const draft={id:crypto.randomUUID(),revision:1,title_th:'เสื้อยืดแขนสั้นสำหรับเด็กผู้ชาย',description_th:'ทดสอบ',print_code:'1',
     base:{name:'测试短袖',template_name:'测试模板',style:{price:88,currency:'THB',weight_g:300,logistics:{originCurrency:'CNY',originPrice:'17.28'},attributes:{miaoshou,miaoshou_metadata}}},
     skus:[{sku:'DS+BK+100+@1',color_code:'BK',size_code:'100'}],
     images:['main','sku','detail'].map(kind=>({kind,transform:{},asset_id:crypto.randomUUID(),color_code:'BK'}))}
    const shops=[shop]
    if(location.hash){
     const other={...shop,id:crypto.randomUUID(),name:'Second.Shop',external_shop_id:'30000002'}
     shops.push(other)
     if(location.hash==='#missing')Object.assign(draft.base.style,{price:17.28,currency:'CNY'})
     if(location.hash==='#cny'){
      Object.assign(draft.base.style,{price:17.28,currency:'CNY'})
      Object.assign(draft.base.style.logistics,{priceTHB:'88',originPriceTHB:'79'})
     }
     draft.base.style_code='DS01'
     Object.assign(miaoshou_metadata,{cid,site:'TH'})
     miaoshou.collectBoxDetailShopList.push({shopId:Number(other.external_shop_id),site:'TH'})
     miaoshou_metadata.warehouses[other.external_shop_id]='90000000000000002'
     miaoshou_metadata.shop_sales=Object.fromEntries(shops.map(({external_shop_id:id})=>[id,{shop:id,cid,style:'DS01',colors:{bk:{name:'สีดำ',id:'abc'}},sizes:{100:{name:'100',id:'def'}},keys:[';def;abc;']}]))
    }
    const ok=value=>({ok:true,value})
    window.sends=[]
    window.pod={catalog:async()=>ok([]),shops:async()=>ok(shops),assetPreview:async()=>({ok:false}),
      publications:async op=>{
        if(op!=='collectBoxList')return ok([])
        if(location.hash==='#cny'&&!window.sends.length)return ok([{id:'1',state:'failed',row_version:3,shop_id:shop.id,draft_id:draft.id}])
        return ok(window.sends.map(({target:t},i)=>({id:String(i+1),row_version:5,state:window.stopAt===i+1?'uncertain':'created',verified:window.stopAt!==i+1,published:false,detail_id:String(i+1),shop_id:t.shop_id,draft_id:t.draft_id})))
      },
      source:async(_,v)=>{
        if(v.op==='list')return ok([draft,{...draft,id:'second-draft',print_code:'2',title_th:draft.title_th+' สอง',skus:[{...draft.skus[0],sku:'DS+BK+100+@2'}]}])
        if(v.op==='preflight')return ok(v.targets.map(t=>({...t,collect_only:!window.legacy,reasons:[],digest:'a'.repeat(64)})))
        if(v.op==='collectOne'){window.sends.push(v);if(location.hash==='#cny'&&window.sends.length===1)throw Error('模拟超时');if(window.sends.length===window.stopAt)return ok({state:'uncertain',message:'等待核实'});return ok({message:'采集箱已创建并核验',verified:true,state:'created',detail_id:'1',published:false})}
        return ok([])
      }}
    createApp(Page,{profile:{username:'test',permissions:['authorizeSubmission','confirmSources'],runtime:{}}}).mount('#app')
   `})
   return url.startsWith(origin)?route.continue():route.abort()
 })
 await page.goto(origin)
 await page.getByRole('heading',{name:'商品发布稿',exact:true}).waitFor()
 const picks=page.getByRole('checkbox',{name:/选择发布稿/})
 const batch=page.getByRole('button',{name:'批量选择店铺'})
 await picks.first().waitFor()
 assert.ok(await batch.isDisabled())
 await picks.first().check()
 await picks.last().check()
 assert.equal(await page.getByRole('dialog',{name:'发布稿预览'}).count(),0)
 await page.getByRole('button',{name:'批量修改'}).click()
 const modal=page.getByRole('dialog',{name:'批量修改'})
 await modal.getByLabel('统一库存').fill('0')
 assert.ok(await modal.getByRole('button',{name:'保存 2 份'}).isEnabled())
 await modal.getByRole('button',{name:'取消'}).click()
 await batch.click()
 assert.equal(await page.locator('.matrix-cell input').count(),2)
 await page.getByLabel('关闭投店面板').click()
 await picks.last().uncheck()
 await page.getByRole('button',{name:'预览',exact:true}).first().click()
 await page.getByRole('button',{name:'选择店铺',exact:true}).click()
 assert.ok(await picks.first().isChecked())
 await page.locator('.matrix-cell input').check()
 const create=page.getByText('创建到采集箱',{exact:true})
 assert.ok(await create.isDisabled())
 await page.locator('.target-review>summary').click()
 await page.getByLabel('本店库存').fill('12')
 await page.getByLabel('本店库存').blur()
 await page.setViewportSize({width:1360,height:850})
 const check=page.getByRole('button',{name:'重新核对',exact:true})
 await check.scrollIntoViewIfNeeded()
 await check.click()
 await page.getByText(/服务器已核对通过/).first().waitFor()
 assert.ok(await create.isEnabled(),await page.locator('.target-review').innerText())
 page.once('dialog',d=>d.dismiss())
 await create.click()
 assert.equal(await page.evaluate(()=>window.sends.length),0)
 page.once('dialog',d=>d.accept())
 await create.click()
 await page.getByText('已创建采集箱',{exact:true}).filter({visible:true}).waitFor()
 assert.ok(await create.isDisabled())
 assert.deepEqual(await page.evaluate(()=>window.sends.map(r=>r.target.stock)),[12])
 await page.evaluate(()=>{sessionStorage.clear();location.hash='matrix'})
 await page.reload()
 await picks.first().check()
 await picks.last().check()
 await batch.click()
 await page.getByRole('button',{name:'全选当前店铺'}).click()
 assert.equal(await page.locator('.matrix-cell input:checked').count(),4)
 await page.evaluate(()=>{window.legacy=true})
 await check.click()
 await page.getByText(/服务端未确认仅入箱能力/).waitFor()
 assert.ok(await create.isDisabled())
 await page.evaluate(()=>{window.legacy=false;window.stopAt=2})
 await check.click()
 assert.ok(await create.isEnabled(),await page.locator('.target-review').allTextContents())
 page.once('dialog',d=>d.accept())
 await create.click()
 await page.getByText(/等待核实/).first().waitFor()
 assert.equal(await page.locator('.matrix-cell input:checked').count(),3)
 assert.equal(await page.evaluate(()=>window.sends.length),2)
 assert.ok(await create.isDisabled())
 await page.evaluate(()=>{sessionStorage.clear();location.hash='missing'})
 await page.reload()
 await picks.first().check()
 await batch.click()
 await page.locator('.matrix-cell input').first().check()
 await check.click()
 assert.ok(await create.isDisabled())
 await page.locator('.target-review>summary').first().click()
 await page.getByLabel('本店税前售价 THB').fill('88')
 await check.click()
 assert.ok(await create.isEnabled())
 await page.evaluate(()=>{sessionStorage.clear();location.hash='cny'})
 await page.reload()
 await picks.first().check()
 await picks.last().check()
 await batch.click()
 await page.getByRole('button',{name:'全选当前店铺'}).click()
 assert.equal(await page.getByPlaceholder('输入妙手汇率').count(),0)
 await check.click()
 assert.equal(await page.locator('.target-review>summary strong').filter({hasText:'THB 88.00'}).count(),4)
 assert.ok(await create.isEnabled())
 await page.locator('.target-review>summary').first().click()
 const direct=page.getByLabel('本店税前售价 THB').first()
 await direct.fill('0')
 assert.ok(await create.isDisabled())
 await check.click()
 assert.ok(await create.isDisabled())
 await direct.fill('89.50')
 await check.click()
 let confirmation=''
 page.once('dialog',d=>{confirmation=d.message();return d.accept()})
 await create.click()
 await page.getByText(/已创建并核验 4 \/ 4/).first().waitFor()
 assert.equal(confirmation.split('THB 88.00').length-1,3)
 assert.ok(confirmation.includes('THB 89.50'))
 assert.deepEqual(await page.evaluate(()=>window.sends.map(v=>v.target.price_thb).filter(Boolean)),['89.50'])
 assert.deepEqual(await page.evaluate(()=>window.sends.map(v=>v.target.cny_thb_rate)),Array(4).fill(undefined))
 assert.equal(await page.evaluate(()=>new Set(window.sends.map(v=>v.target.draft_id+v.target.shop_id)).size),4)
 assert.deepEqual(errors,[])
 console.log('通过：折叠多选、批量选店、单稿选店、库存覆盖、预检、取消、确认、回执与防重')
}finally{await browser?.close();await vite.close()}
