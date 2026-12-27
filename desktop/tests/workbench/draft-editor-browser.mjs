import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'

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
    import {createApp} from '/vue-lib.js'
    import ProductDraftPage from '/ProductDraftPage.vue'
    import '/style.css'
    const colors=['black','white','grey','red','brown','blue','cream','pink','orange','green']
    const skus=colors.flatMap(color_code=>['100','110','120','130','140','150','160'].map(size_code=>({color_code,size_code,sku:'T-'+color_code+'-'+size_code})))
    const image=(kind,asset_id,color_code='')=>({kind,asset_id,slot_id:asset_id,color_code,transform:{side:'front'}})
    const draft={id:'first',revision:1,title_th:'เสื้อยืดเด็ก',description_th:'เสื้อยืดแขนสั้น',print_code:'123',colors,skus,
      base:{name:'短袖',template_name:'基础款',template_version:1,style:{currency:'THB',price:89,weight_g:180,attributes:{miaoshou:{cid:'20'}},logistics:{originPrice:'17.28',originCurrency:'CNY',packageLength:28,packageWidth:36,packageHeight:1}}},
      images:[image('main','m1'),image('main','m2'),image('detail','d1'),image('detail','d2'),...colors.map(c=>image('sku',c,c)),image('sku','alternate','black')]}
    const ok=value=>({ok:true,value}),empty=async()=>ok([])
    const data=data=>ok({source:'remote',data,fetched_at:new Date().toISOString()})
    window.payloads=[]
    window.pod={
      source:async(_,{op,revision})=>{
        if(op==='list')return ok([draft,{...draft,id:'next',print_code:'222',title_th:'ใหม่'}])
        if(op==='revision'){
          window.payloads.push(revision)
          if(window.payloads.length===1)return {ok:false}
          return ok({id:revision.id,revision:revision.previous+1})
        }
        return ok([])
      },
      shops:async()=>ok([{id:'10',name:'测试店铺',enabled:true,external_shop_id:'1',site:'TH',provider:'miaoshou',platform:'tiktok',auth_state:'active'}]),
      catalog:empty,publications:empty,
      assetPreview:async()=>ok('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/YQAAAAASUVORK5CYII='),
      miaoshouCategoryTree:async()=>data({cateTree:{20:{cid:20,nameChinese:'童装短袖',isLastLevel:true}}}),
      miaoshouCategoryMetadata:async()=>data({categoryMetadata:{categorySaleAttrList:[],categoryProductAttrList:[]}}),
      miaoshouTkWarehouses:async()=>data({shopWarehouseList:[{shopId:1,warehouseList:[{warehouseId:'2',warehouseName:'测试仓',isDefault:true}]}]}),
      miaoshouTkBrands:async()=>data({brandList:[]})
    }
    window.pod.assetOriginal=window.pod.assetPreview
    createApp(ProductDraftPage,{profile:{username:'test',runtime:{},permissions:[]}}).mount('#app')
   `})
   return route.continue()
 })
 await page.goto(origin)
 const button=name=>page.getByRole('button',{name,exact:true})
 await page.getByRole('heading',{name:'商品发布稿',exact:true}).waitFor()
 const shot=async name=>{if(process.env.TAPAMS_UI_DIR)await page.screenshot({path:process.env.TAPAMS_UI_DIR+'/'+name+'.png'})}
 await page.locator('.draft .cover img').first().waitFor()
 await shot('list')
 await button('更多').first().click()
 await button('微调另存').waitFor()
 await page.keyboard.press('Escape')
 await page.locator('.draft .cover').first().click()
 const preview=page.getByRole('dialog',{name:'发布稿预览'})
 await preview.locator('.hero-image img').waitFor()
 await button('下一张').click()
 await button('放大图片').click()
 await page.getByRole('dialog',{name:'图片大图'}).locator('img').waitFor()
 await page.keyboard.press('Escape')
 await shot('drawer')
 await button('商品信息').click()
 await preview.getByText('28 × 36 × 1 cm').waitFor()
 await button('SKU 规格').click()
 assert.equal(await preview.locator('tbody tr').count(),70)
 await page.getByLabel('搜索规格').fill('black')
 assert.equal(await preview.locator('tbody tr').count(),7)
 await button('下一份').click()
 await preview.getByText('短袖 · 222').waitFor()
 assert.equal(await preview.locator('tbody tr').count(),70)
 await button('上一份').click()
 await button('投店记录').click()
 await preview.getByText('暂无投店记录').waitFor()
 await page.setViewportSize({width:390,height:820})
 await button('商品图片').click()
 await page.evaluate(()=>document.documentElement.dataset.cockpitTheme='dark')
 await shot('mobile')
 assert.ok(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await page.setViewportSize({width:1366,height:820})
 await page.evaluate(()=>document.documentElement.dataset.cockpitTheme='light')
 await button('编辑发布稿').click()
 const editor=page.getByRole('dialog',{name:'编辑发布稿'})
 await editor.waitFor()
 await editor.getByText('测试店铺').waitFor()
 await button('销售属性').click()
 assert.equal(await editor.locator('.sheet tbody tr').count(),70)
 const sheet=editor.locator('.sheet')
 assert.deepEqual((await sheet.locator('th').allInnerTexts()).slice(3,5).map(t=>t.replace(/\s/g,'')),['货源价格批量','税前售价批量'])
 assert.deepEqual(await sheet.locator('.currency').allTextContents(),Array(140).fill('CNY'))
 const firstMoney=sheet.locator('tbody tr').first().locator('.money')
 assert.equal((await firstMoney.first().innerText()).replace(/\s/g,''),'CNY17.28')
 const price=editor.getByLabel('T-black-100 税前售价')
 assert.equal(await price.getAttribute('placeholder'),'89')
 await price.scrollIntoViewIfNeeded()
 await shot('sales')
 await page.getByLabel('按颜色筛选').selectOption('black')
 const batchLinks=editor.locator('.batch-link')
 await batchLinks.nth(0).click()
 const originDialog=editor.getByRole('dialog',{name:'批量修改货源价格'})
 assert.equal(await originDialog.locator('.currency').innerText(),'CNY')
 await originDialog.getByLabel('统一设置货源价格').fill('18.50')
 await originDialog.getByRole('button',{name:'确定'}).click()
 assert.match(await editor.locator('.sheet tbody tr').first().locator('td').nth(3).innerText(),/18\.50/)
 await batchLinks.nth(1).click()
 const priceDialog=editor.getByRole('dialog',{name:'批量修改税前售价'})
 assert.equal(await priceDialog.locator('.currency').innerText(),'CNY')
 await priceDialog.getByLabel('统一设置税前售价').fill('0')
 assert.ok(await priceDialog.getByRole('button',{name:'确定'}).isDisabled())
 await priceDialog.getByLabel('统一设置税前售价').fill('88.50')
 await priceDialog.getByRole('button',{name:'确定'}).click()
 assert.equal(await price.inputValue(),'88.50')
 const field=page.getByLabel('T-black-100 库存')
 await batchLinks.nth(2).click()
 const stockDialog=editor.getByRole('dialog',{name:'批量修改库存'})
 assert.equal(await stockDialog.locator('.currency').count(),0)
 await stockDialog.getByLabel('统一设置库存').fill('0')
 await stockDialog.getByRole('button',{name:'确定'}).click()
 assert.equal(await field.inputValue(),'0')
 await button('撤销批量修改').click()
 assert.equal(await field.inputValue(),'')
 await batchLinks.nth(2).click()
 const stockDialogAgain=editor.getByRole('dialog',{name:'批量修改库存'})
 await stockDialogAgain.getByLabel('统一设置库存').fill('0')
 await stockDialogAgain.getByRole('button',{name:'确定'}).click()
 await page.getByTitle('设为 black 选色图').last().click()
 await button('产品图片').click()
 await button('设为主图').click()
 await page.getByLabel('尺码表来源').selectOption('d2')
 await button('物流信息').click()
 await page.getByLabel('包裹实重 (g)').fill('230')
 await field.fill('-1')
 await button('保存本稿').click()
 await editor.getByText(/T-black-100 库存应/).waitFor()
 assert.equal(await page.evaluate(()=>window.payloads.length),0)
 await field.fill('0')
 await button('保存本稿').click()
 await editor.getByText(/保存未确认/).waitFor()
 assert.equal(await field.inputValue(),'0')
 await button('保存并下一份').click()
 await page.waitForFunction(()=>document.querySelector('#draft-title')?.value==='ใหม่')
 const saved=await page.evaluate(()=>window.payloads[1])
 assert.equal(saved.cover,'m2')
 assert.equal(saved.sku_covers.black,'alternate')
 assert.equal(saved.chart_cover,'d2')
 assert.equal(saved.weight_g,230)
 assert.equal(saved.settings.attributes.pending_tk,undefined)
 assert.equal(saved.overrides['T-black-100'].origin_price,'18.50')
 assert.equal(saved.overrides['T-black-100'].price,'88.50')
 assert.equal(Object.values(saved.overrides).filter(x=>x.stock===0).length,7)
 assert.equal(await field.inputValue(),'')
 await page.setViewportSize({width:375,height:740})
 await page.evaluate(()=>document.documentElement.dataset.cockpitTheme='dark')
 assert.ok(await editor.locator('.body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await page.getByLabel('测试店铺').check()
 await page.getByLabel('发货仓库').waitFor()
 await page.getByLabel('每个 SKU 库存').fill('15')
 await button('保存并选店').click()
 await editor.waitFor({state:'hidden'})
 const pending=await page.evaluate(()=>window.payloads[2].settings.attributes.pending_tk)
 assert.equal(pending.stock,15)
 assert.equal(pending.warehouses['1'],'2')
 assert.deepEqual(pending.shop_ids,['1'])
 assert.equal(await page.locator('.matrix-cell input:checked').count(),0)
 assert.deepEqual(errors,[])
 console.log('发布稿编辑：70 SKU、批改与撤销、图片选择、校验、断线保留、连续保存和窄屏通过')
}finally{
 await browser?.close()
 await vite.close()
}
