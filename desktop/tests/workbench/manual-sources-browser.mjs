import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const dir=mkdtempSync(join(tmpdir(),'tapams-manual-'))
let vite,browser
try{
  vite=await createServer({root:'renderer',cacheDir:dir,configFile:false,plugins:[vue(),{
    name:'manual-sources',
    resolveId(id){if(id==='/fixture.js')return id},
    load(id){if(id==='/fixture.js')return `
      import {createApp,reactive} from 'vue'
      import SourcingPage from '/SourcingPage.vue'
      import '/style.css'
      const profile=reactive({permissions:['listSources','createSource','confirmSources'],runtime:{sourceTick:0,imports:[]}})
      const ok=value=>({ok:true,value})
      const image=async()=>ok('data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=')
      let rows=[]
      window.calls=[]
      function upload(name){
        rows.unshift({id:name,revision:1,name,added_at:new Date().toISOString(),asset_id:name,extracted:name==='白色.png'})
        profile.runtime.imports=[{manualGroup:'g',state:'ready',name}]
        profile.runtime.sourceTick++
        return ok('g')
      }
      window.pod={
        echotik:async op=>ok(op==='strategies'?[]:{items:[]}),temu:async()=>ok({items:[]}),miaoshouBrowser:async()=>ok({}),
        assetPreview:image,assetOriginal:image,drop:async(files,manual)=>manual&&upload(files[0].name),
        source:async(action,input)=>{
          if(action==='choose'&&input.manual)return upload('白色.png')
          if(action!=='manual')throw Error(action)
          if(input.op==='list')return ok({items:structuredClone(rows),total:rows.length})
          window.calls.push(input)
          const ids=input.items.map(row=>row.id)
          if(input.op==='remove')rows=rows.filter(row=>!ids.includes(row.id))
          if(input.op==='extract')rows.filter(row=>ids.includes(row.id)).forEach(row=>row.active=true)
          return ok({changed:ids.length})
        }
      }
      createApp(SourcingPage,{profile}).mount('#app')
    `},
  }],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'})
  await vite.listen()
  const origin=vite.resolvedUrls.local[0]
  browser=await chromium.launch(existsSync(chromium.executablePath())?{}:{channel:'chrome'})
  const page=await browser.newPage({viewport:{width:1366,height:800}})
  page.setDefaultTimeout(6000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(!url.startsWith(origin))return route.abort()
    if(url===origin)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/fixture.js"></script>'})
    return route.continue()
  })
  await page.goto(origin)
  await page.getByRole('tab',{name:'自主上传'}).click()
  const area=page.locator('.manual')
  const button=name=>area.getByRole('button',{name})
  await area.getByText('暂无自主上传的图片').waitFor()
  await button('选择图片上传').click()
  await area.getByText('已提取').waitFor()
  await area.locator('.drop').evaluate(el=>{
    const dataTransfer=new DataTransfer()
    dataTransfer.items.add(new File(['mock'],'粉色.jpg',{type:'image/jpeg'}))
    el.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true}))
  })
  await button('预览 粉色.jpg').click()
  await area.getByRole('dialog').locator('img').waitFor()
  await button('选择这张图片').click()
  await button('平铺展示').click()
  await area.getByLabel('选择 白色.png').check()
  page.once('dialog',dialog=>dialog.dismiss())
  await button(/提取所选图片印花/).click()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await area.getByLabel('选择 粉色.jpg').uncheck()
  page.once('dialog',dialog=>dialog.accept())
  await button(/提取所选图片印花/).click()
  await area.getByText('提取中').waitFor()
  assert.equal(await area.getByLabel('选择 白色.png').isDisabled(),true)
  await area.getByText('全选本页').click()
  page.once('dialog',dialog=>dialog.accept())
  await button('批量移除').click()
  await area.getByText('共 1 张').waitFor()
  const calls=await page.evaluate(()=>window.calls)
  assert.deepEqual(calls.map(call=>[call.op,call.items[0].id,call.allow_duplicate]),[['extract','白色.png',true],['remove','粉色.jpg',false]])
  assert.deepEqual(errors,[])
  console.log('自主上传、拖拽、预览、重复提取确认、处理中保护与批量移除验证通过')
}finally{
  await browser?.close()
  await vite?.close()
  rmSync(dir,{recursive:true,force:true})
}
