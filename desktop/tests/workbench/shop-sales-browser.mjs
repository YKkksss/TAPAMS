import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'

const vite=await createServer({root:'renderer',configFile:false,plugins:[vue(),{name:'shop-sales-test',resolveId(id){if(id==='/vue-lib.js')return id},load(id){if(id==='/vue-lib.js')return "export * from 'vue'"}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
let browser
try{
 await vite.listen()
 const origin=vite.resolvedUrls.local[0]
 browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'})
 const page=await browser.newPage()
 page.setDefaultTimeout(7000)
 const errors=[]
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})

 await page.route('**/*',route=>{
  const url=route.request().url()
  if(!url.startsWith(origin))return route.abort()
  if(url===origin)return route.fulfill({contentType:'text/html',body:'<div id="app"></div><script type="module" src="/test.js"></script>'})
  if(url!==origin+'test.js')return route.continue()
  return route.fulfill({contentType:'text/javascript',body:`
    import {createApp,reactive} from '/vue-lib.js'
    import TkPublish from '/catalog/TkPublish.vue'
    import {shopListingAttributes,configForDraft} from '/catalog/tk.ts'
    const colors=['black','white','lightgrey','red','darkbrown','darkblue','apricot','pink','purple','green']
    const sizes=['100','110','120','130','140','150','160']
    const variants=colors.flatMap(color_code=>sizes.map(size_code=>({color_code,size_code,sku:'X1+'+color_code+'+'+size_code+'+@22'})))
    const draft=reactive({style_code:'X1',site:'TH',category_id:'20',weight_g:300,price:'88',attributes:{},logistics:{packageLength:25,packageHeight:3,packageWidth:22},variants})
    function profile(shop){
      return {shop,style:'X1',cid:'20',
        colors:Object.fromEntries(colors.map((c,i)=>[c,{id:'c'+shop+'n'+i,name:'สี'+i}])),
        sizes:Object.fromEntries(sizes.map(s=>[s,{id:'s'+shop+'n'+s,name:s}])),
        keys:variants.map(v=>{const pair=['c'+shop+'n'+colors.indexOf(v.color_code),'s'+shop+'n'+v.size_code];return ';'+(shop==='1'?pair:pair.reverse()).join(';')+';'})}
    }
    const ok=value=>({ok:true,value})
    const data=data=>ok({source:'cache',data,fetched_at:new Date().toISOString()})
    window.pod={
      shops:async()=>ok(['1','2','3'].map(id=>({id,name:'测试店铺'+id,enabled:true,external_shop_id:id,site:'TH',provider:'miaoshou',platform:'tiktok',auth_state:'active'}))),
      miaoshouCategoryMetadata:async({shop_ids,style_code})=>data({categoryMetadata:{categorySaleAttrList:[{attrId:'100000',name:'颜色'},{attrId:'100007',name:'尺码'}],categoryProductAttrList:[]},
        shopSales:Object.fromEntries(shop_ids.filter(k=>style_code==='X1'&&k!=='3').map(k=>[k,profile(k)]))}),
      miaoshouTkWarehouses:async({shop_ids})=>data({shopWarehouseList:shop_ids.map(shopId=>({shopId,warehouseList:[{warehouseId:'8'+shopId,warehouseName:'仓库'+shopId,isDefault:true}]}))}),
      miaoshouTkBrands:async()=>data({brandList:[]})
    }
    window.editor=createApp(TkPublish,{embedded:true,revision:true,draft,busy:false,categories:[{cid:'20',path:'服装',name:'服装',parents:[],disabled:false}],treeError:'',treeBusy:false,staleTree:false}).mount('#app')
    window.save=()=>window.editor.prepareRevision()
    window.read=shop=>{
      const a=shopListingAttributes(draft.attributes,shop,'X1',variants)
      const cfg=configForDraft(a,variants,88,0.3)
      const keys=Object.keys(cfg.skuMap)
      return [keys.length,keys[0],cfg.skuMap[keys[0]].shopIdToWarehouseIdAndStockMap,cfg.skuImageColorByValue]
    }
  `})
 })
 await page.goto(origin)
 await page.waitForFunction(()=>window.editor?.shops.length===3)
 const toggle=id=>page.evaluate(id=>window.editor.toggleShop(id),id)
 await toggle('1')
 await page.getByText('已匹配 1 / 1 家店铺',{exact:false}).waitFor()
 await toggle('2')
 await page.getByText('已匹配 2 / 2 家店铺',{exact:false}).waitFor()
 assert.equal(await page.evaluate(()=>window.save()),'')
 for(const id of ['1','2']){
  const [count,key,wh,images]=await page.evaluate(shop=>window.read(shop),id)
  assert.equal(count,70)
  assert.equal(key,id==='1'?';c1n0;s1n100;':';s2n100;c2n0;')
  assert.deepEqual(wh,{[id]:{['8'+id]:'0'}})
  assert.equal(images['c'+id+'n0'],'black')
 }
 await toggle('3')
 await page.getByText(/测试店铺3.*缺少本店同款/).waitFor()
 assert.match(await page.evaluate(()=>window.save()),/测试店铺3/)
 assert.deepEqual(errors,[])
 console.log('逐店继承通过，已核对新稿、切店、两套 70 SKU、独立仓库、色图和缺失样板拦截')
}finally{
 await browser?.close()
 await vite.close()
}
