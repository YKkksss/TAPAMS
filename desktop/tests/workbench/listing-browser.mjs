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
    import {flattenMiaoshouCategoryTree} from '/catalog/category.ts'
    const categories=flattenMiaoshouCategoryTree({
      1:{cid:1,nameChinese:'儿童时尚',children:{
        2:{cid:2,nameChinese:'男童服饰',children:{
          3:{cid:3,nameChinese:'上装',children:{
            20:{cid:20,nameChinese:'男童 T 恤',isLastLevel:'1'},
            21:{cid:21,nameChinese:'男童衬衫',isLastLevel:true},
            22:{cid:22,nameChinese:'已停用',isLastLevel:true,disabled:true}
          }}
        }},
        4:{cid:4,nameChinese:'女童服饰',children:{5:{cid:5,nameChinese:'女童 T 恤',isLastLevel:true}}}
      }},
      6:{cid:6,nameChinese:'家居用品',children:{7:{cid:7,nameChinese:'收纳 / 储物',isLastLevel:true}}},
      ...Object.fromEntries(Array.from({length:45},(_,i)=>[100+i,{cid:100+i,nameChinese:'其他类目'+i,isLastLevel:true}]))
    })
    window.requests=[]
    const success=data=>({ok:true,value:{source:'remote',data,fetched_at:new Date().toISOString()}})
    const shops=['1','2'].map(id=>({id,name:'店铺'+id,enabled:true,external_shop_id:id,site:'TH',provider:'miaoshou',platform:'tiktok',auth_state:'active'}))
    window.pod={
      miaoshouCategoryTree:async()=>success({cateTree:{20:{cid:20,nameChinese:'男童 T 恤',isLastLevel:true}}}),
      shops:async()=>{window.shopReads++;return {ok:true,value:shops}},
      miaoshouCategoryMetadata:async({shop_ids,cid})=>{
        window.requests.push(cid)
        const status=window.mode
        if(status==='slow')await new Promise(r=>window.resume=r)
        if(status==='超时'||status==='限流')return {ok:false,detail:status}
        const name='属性'+shop_ids.join('')
        return success({categoryMetadata:{categorySaleAttrList:window.original?[
          {attrId:'100000',name:'颜色',values:[],attrValueList:[{attrValueId:'111',attrValue:'white'}]},
          {attrId:'100007',name:'尺码',values:[{id:'222',name:'M'}]}
        ]:[],categoryProductAttrList:[
          {attrId:'1',name,valueIdAndRequiredCertificationIdsMap:{1:['C']},values:Array.from({length:88},(_,i)=>({id:String(i+1),name:'长选项'.repeat(35)+i}))},
          {attrId:'2',name:'วัสดุ',attributeNameAlias:'材质',isCustomized:true,isMultipleSelected:true,values:[{id:'7',name:'ฝ้าย',valueNameAlias:'棉'}]},
          {attrId:'3',name:'วัสดุ',attributeNameAlias:'材质',isCustomized:true,values:[{id:'8',name:'丝绒'}]},
          {attrId:'4',name:'季节',isCustomized:false,isMultipleSelected:true,values:[{id:'9',name:'夏'},{id:'10',name:'秋'}]}
        ]}})
      },
      miaoshouTkWarehouses:async()=>{window.shopReads++;return success({shopWarehouseList:[]})},
      miaoshouTkBrands:async({next_page_token})=>success({brandList:[],nextPageToken:'T'})
    }
    window.openCatalog=async()=>{
      const {default:Catalog}=await import('/CatalogPage.vue')
      const draft=window.original??={id:crypto.randomUUID(),style_version_id:crypto.randomUUID(),style_code:'DS01',name:'测试短袖',category_id:'20',platform:'Tiktok shop',site:'TH',price:'88',currency:'THB',weight_g:100,attributes:{fabric:"棉"},logistics:{originPrice:'17.28',originCurrency:'CNY'},variants:[{color_code:'white',size_code:'M',color_label:'白',size_label:'M'}]}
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
    window.shopReads=0
    window.mountConfig=(revision,restore=false)=>{
      window.vueApp?.unmount()
      window.requests=[]
      const draft=reactive(restore?structuredClone(window.savedConfig):{category_id:'pending',variants:[],attributes:{},logistics:{},price:'88',weight_g:180})
      window.vueApp=createApp(TK,{draft,categories,revision,onSave:()=>window.savedConfig=JSON.parse(JSON.stringify(draft))})
      window.vueApp.mount('#app')
    }
    window.openShirt=()=>{
      window.vueApp?.unmount()
      const shopId='20027987',cid='1201296'
      const colors=['apricot','darkbrown','darkblue'],names=['米色','棕色','蓝色']
      const sample={sample_shop:shopId,sample_cid:cid,sample_keys:[';c0;s100;',';s100;c1;',';c2;s100;'],
        sample_axes:[{attrId:'100000',name:'颜色',values:names.map((name,i)=>({id:'c'+i,name}))},
          {attrId:'100007',name:'尺码',values:[{id:'s100',name:'100'}]}]}
      window.pod.shops=async()=>({ok:true,value:[{...shops[0],external_shop_id:shopId},shops[1]]})
      window.pod.miaoshouCategoryMetadata=async()=>success({categoryMetadata:{
        categorySaleAttrList:sample.sample_axes.map(a=>({...a,values:[]})),categoryProductAttrList:[]}})
      window.pod.miaoshouTkWarehouses=async()=>success({shopWarehouseList:[shopId,'2'].map(shopId=>({
        shopId,warehouseList:[{warehouseId:'42',warehouseName:'默认仓',isDefault:true}]}))})
      const draft=reactive({style_code:'DS01',site:'TH',category_id:cid,price:'88',weight_g:300,logistics:{},
        variants:colors.map(color_code=>({color_code,size_code:'100'})),attributes:window.savedShirt||{
          miaoshou_metadata:{...sample,version:2,site:'TH',cid,stock:3,shop_ids:[shopId],warehouses:{[shopId]:'42'},
            sales_mapping_source:'miaoshou_category',choices:{color:{attr:'100000',values:{}},size:{attr:'100007',values:{100:'s100'}},product:{}}}
        }})
      window.vueApp=createApp(TK,{draft,categories:flattenMiaoshouCategoryTree({[cid]:{cid,nameChinese:'男童 T 恤',isLastLevel:true}}),revision:true,embedded:true})
      const editor=window.vueApp.mount('#app')
      window.saveShirt=()=>{
        const error=editor.prepareRevision()
        if(error)throw Error(error)
        window.savedShirt=JSON.parse(JSON.stringify(draft.attributes))
        return window.savedShirt
      }
      window.switchShop=()=>{editor.toggleShop(shopId);editor.toggleShop('2')}
    }
    window.mountConfig(false)
   `})
   return url.startsWith(origin)?route.continue():route.abort()
 })
 await page.goto(origin)
 await page.addStyleTag({path:'public/local/workspace-shell.css'})
 await page.addStyleTag({path:'renderer/style.css'})
 await page.evaluate(()=>document.documentElement.classList.add('workspace-shell-enabled'))
 await page.setViewportSize({width:1350,height:850})
 const trigger=page.getByRole('button',{name:'商品类目',exact:true})
 const menu=page.getByRole('dialog',{name:'选择商品类目'})
 const option=name=>menu.getByRole('button',{name,exact:true})
 const search=menu.getByLabel('搜索类目')
 assert.equal(await page.getByText(/适用店铺|请选择店铺/).count(),0)
 await trigger.click()
 await search.fill('男童T恤')
 await search.press('Enter')
 const common=page.getByRole('combobox',{name:'属性',exact:true})
 await common.click()
 const options=page.getByRole('listbox').getByRole('option')
 await options.nth(1).click()
 await page.getByText('保存发布配置').click()
 const saved=await page.evaluate(()=>window.savedConfig)
 assert.equal(saved.category_id,'20')
 assert.deepEqual(saved.attributes.miaoshou_metadata.shop_ids,[])
 assert.equal(saved.attributes.miaoshou.productAttributes[0].attributeValues[0].valueId,'2')
 assert.equal(saved.attributes.miaoshou.collectBoxDetailShopList,undefined)
 assert.equal(await page.evaluate(()=>window.shopReads),0)
 const fields=page.locator('.attr-field')
 assert.equal(await fields.count(),4)
 assert.equal(await fields.locator('input,select').count(),4)
 await common.fill('非官方内容')
 await common.press('Enter')
 assert.equal(await options.count(),0)
 await common.press('Escape')
 const season=page.getByRole('combobox',{name:'季节'})
 await season.click()
 await page.getByRole('option',{name:'夏',exact:true}).click()
 await page.getByRole('option',{name:'秋',exact:true}).click()
 await season.fill('自定义季节')
 await season.press('Enter')
 await season.press('Escape')
 const material=page.getByRole('combobox',{name:'材质'})
 await material.first().fill('ฝ้าย')
 await material.first().press('Enter')
 for(const text of ['棉','新材质','新材质','另一种']){
   await material.first().fill(text)
   await material.first().press('Enter')
 }
 await material.first().press('Escape')
 await material.last().fill('自定义一')
 await material.last().press('Enter')
 await material.last().fill('自定义二')
 await material.last().press('Enter')
 await page.getByText('暂存配置',{exact:true}).click()
 const pending=await page.evaluate(()=>window.savedConfig.attributes.pending_tk)
 assert.deepEqual(pending.choices.product,{'1':['2'],'2':['7'],'3':[],'4':['9','10']})
 assert.deepEqual(pending.custom['2'],['新材质','另一种'])
 assert.deepEqual(pending.custom['3'],['自定义二'])
 await page.evaluate(()=>window.mountConfig(false,true))
 await fields.getByText('自定义二',{exact:true}).waitFor()
 assert.equal(await material.first().getAttribute('title'),'棉、新材质、另一种')
 await page.evaluate(()=>window.mountConfig(true))
 await page.getByLabel('店铺1').check()
 await trigger.click()
 assert.equal(await menu.getByRole('group').count(),1)
 assert.equal(await option('男童 T 恤').count(),0)
 await search.fill('其他类目')
 await menu.getByText('更多结果').click()
 await option('其他类目44').scrollIntoViewIfNeeded()
 await search.clear()
 await search.press('ArrowDown')
 await page.keyboard.press('ArrowRight')
 await option('男童服饰').waitFor()
 await page.keyboard.press('ArrowLeft')
 assert.ok(await option('儿童时尚').evaluate(b=>b===document.activeElement))
 await option('儿童时尚').click()
 assert.equal(await menu.getByRole('group').count(),2)
 await option('男童服饰').click()
 await option('上装').click()
 assert.equal(await menu.getByRole('group').count(),4)
 assert.equal(await option('已停用').count(),0)
 assert.deepEqual(await page.evaluate(()=>window.requests),[])
 const withinViewport=()=>menu.evaluate(el=>{
   const {x,y,width,height}=el.getBoundingClientRect()
   return x>=0 && y>=0 && width>200 && height>110 && x+width<=innerWidth && y+height<=innerHeight
 })
 assert.ok(await withinViewport())
 await option('男童 T 恤').click()
 assert.match(await trigger.innerText(),/儿童时尚 \/ 男童服饰 \/ 上装 \/ 男童 T 恤/)
 const select=page.getByRole('combobox',{name:'属性1',exact:true})
 await select.waitFor()
 await trigger.click()
 assert.equal(await menu.getByRole('group').count(),4)
 await search.fill('男童T恤')
 assert.equal(await menu.getByRole('button').count(),1)
 await search.fill('不存在的类目')
 await menu.getByText('没有匹配的类目').waitFor()
 await search.fill('女童')
 page.once('dialog',d=>d.dismiss())
 await search.press('Enter')
 assert.match(await trigger.innerText(),/男童 T 恤/)
 assert.deepEqual(await page.evaluate(()=>window.requests),[20])
 await page.setViewportSize({width:360,height:800})
 await page.evaluate(()=>document.documentElement.dataset.cockpitTheme='light')
 await trigger.click()
 assert.ok(await withinViewport())
 assert.equal(await menu.getByRole('group').count(),1)
 await option('上装').click()
 await option('男童服饰').click()
 await option('女童服饰').click()
 await page.keyboard.press('Escape')
 await menu.waitFor({state:'hidden'})
 assert.match(await trigger.innerText(),/男童 T 恤/)
 await trigger.click()
 await search.fill('女童')
 page.once('dialog',d=>d.accept())
 await search.press('Enter')
 await trigger.getByText('儿童时尚 / 女童服饰 / 女童 T 恤',{exact:true}).waitFor()
 assert.deepEqual(await page.evaluate(()=>window.requests),[20,5])
 await select.click()
 assert.equal(await options.count(),88)
 await page.keyboard.press('ArrowDown')
 await page.keyboard.press('Enter')
 await page.getByText(/所选属性需要/).waitFor()
 await page.getByRole('button',{name:'清空属性1'}).click()
 await page.getByText(/所选属性需要/).waitFor({state:'hidden'})
 await page.getByText('撤销清空').click()
 await page.getByText(/所选属性需要/).waitFor()
 assert.equal(await select.getAttribute('title'),'长选项'.repeat(35)+'0')
 if(!await page.getByText('更多',{exact:true}).isVisible())await page.getByText('查找更多品牌').click()
 await page.getByText('更多',{exact:true}).click()
 await page.getByText('更多',{exact:true}).waitFor({state:'hidden'})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.evaluate(()=>window.mode='slow')
 await page.getByLabel('店铺2').check()
 await page.waitForFunction(()=>!!window.resume)
 await page.evaluate(()=>window.mode='')
 await page.getByLabel('店铺1').uncheck()
 await page.getByRole('combobox',{name:'属性2',exact:true}).waitFor()
 await page.evaluate(()=>window.resume())
 for(const mode of ['超时','限流']){
  await page.evaluate(mode=>window.mode=mode,mode)
  await page.getByRole('button',{name:'刷新妙手资料',exact:true}).click()
  await page.getByText(mode,{exact:false}).first().waitFor()
  assert.ok(await page.getByText('应用到本稿').isDisabled())
 }
 await page.setViewportSize({width:1350,height:850})
 await page.evaluate(()=>window.mode='')
 await page.evaluate(()=>window.openCatalog())
 const name=page.getByLabel('商品名称',{exact:true})
 await common.waitFor()
 for(const width of [2560,1350]){
  await page.setViewportSize({width,height:900})
  const fields=await page.locator('.basic-fields label').evaluateAll(labels=>labels.slice(-5).map(el=>({
    name:el.querySelector('span').textContent.trim().split(/[（ ]/)[0],top:el.getBoundingClientRect().top
  })))
  assert.deepEqual(fields.map(f=>f.name),['税前售价','包裹实重','包装长','包装宽','包装高'])
  assert.deepEqual(await page.locator('.basic-fields input').evaluateAll(rows=>rows.slice(2,6).map(el=>el.getAttribute('aria-label'))),
   ['货源价 CNY','货源价 THB','税前售价 CNY','税前售价 THB'])
  assert.ok(fields.slice(width===2560?0:1).every(f=>f.top===fields[1].top))
 }
 assert.equal(await page.getByRole('button',{name:'发布配置',exact:true}).count(),0)
 assert.equal(await page.locator('.tk .axis, .product-form form').count(),0)
 assert.equal(await page.locator('.product-form button[type=submit]').count(),1)
 const stock=page.getByLabel('每个 SKU 库存')
 await stock.fill('55')
 await page.getByRole('button',{name:'取消编辑',exact:true}).click()
 await common.waitFor()
 assert.equal(await stock.inputValue(),'0')
 await stock.fill('125')
 await common.click()
 await options.nth(1).click()
 await page.getByRole('button',{name:'图片与模板',exact:true}).click()
 await page.getByRole('button',{name:'商品资料',exact:true}).click()
 await common.waitFor()
 assert.equal(await stock.inputValue(),'125')
 assert.equal(await common.getAttribute('title'),'长选项'.repeat(35)+'1')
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
 const attrs=await page.evaluate(()=>window.original.attributes)
 assert.equal(attrs.miaoshou_metadata.stock,125)
 assert.equal(attrs.miaoshou.productAttributes[0].attributeValues[0].valueId,'2')
 assert.deepEqual(attrs.miaoshou.skuPropertyList.map(a=>a.attrValueList[0].attrValueId),['111','222'])
 assert.equal(attrs.pending_tk,undefined)
 await page.evaluate(()=>window.openCatalog())
 assert.equal(await name.inputValue(),'提交之后的新内容')
 await page.evaluate(()=>{window.original.style_version_id=crypto.randomUUID();return window.openCatalog()})
 await save.click()
 await page.getByText(/版本冲突/).first().waitFor()
 await page.evaluate(()=>window.openShirt())
 const matched=page.getByText(/已按本店样板核对全部/)
 await matched.waitFor()
 const shirt=await page.evaluate(()=>window.saveShirt())
 assert.deepEqual(shirt.miaoshou_metadata.choices.color.values,{apricot:'c0',darkbrown:'c1',darkblue:'c2'})
 assert.deepEqual(shirt.miaoshou.skuImageColorByValue,{c0:'apricot',c1:'darkbrown',c2:'darkblue'})
 assert.deepEqual(shirt.miaoshou.skuPropertyList[0].attrValueList.map(v=>v.attrValue),['สีเบจ','สีน้ำตาล','สีน้ำเงิน'])
 await page.evaluate(()=>{window.savedShirt.miaoshou.skuPropertyList[0].attrValueList[0].attrValue='米色'})
 await page.evaluate(()=>window.openShirt())
 await matched.waitFor()
 assert.equal(await page.evaluate(()=>window.saveShirt().miaoshou.skuPropertyList[0].attrValueList[0].attrValue),'สีเบจ')
 assert.equal(await page.getByLabel('颜色 darkblue 的妙手官方值').inputValue(),'c2')
 await page.evaluate(()=>window.switchShop())
 await page.getByText(/待匹配 4 项/).waitFor()
 assert.equal(await page.locator('.pair select').count(),0)
 assert.deepEqual(errors,[])
 console.log('通过：四级类目、搜索、取消更换、窄屏返回、键盘、长选项、清空撤回、品牌令牌、切店慢响应、超时及限流')
}finally{await browser?.close();await vite.close()}
