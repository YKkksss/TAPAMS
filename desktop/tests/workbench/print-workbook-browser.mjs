import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const dir=mkdtempSync(join(tmpdir(),'tapams-print-page-'))
let vite,browser
try{
  vite=await createServer({root:'renderer',cacheDir:dir,configFile:false,plugins:[vue(),{
    name:'print-test',
    resolveId(id){if(id==='/fixture.js')return id},
    load(id){if(id==='/fixture.js')return `
      import {createApp} from 'vue'
      import PrintsPage from '/PrintsPage.vue'
      import '/style.css'
      const designs=['已编号','待审核','未发号'].map((label,i)=>({
        label,version_id:'v'+i,origin:i?'generated':'extracted',state:i===1?'candidate':'approved',
        review_decision:i===1?'':'approve',print_code:i===0?'000123':'',
        face_mode:'front',faces:[{art_asset_id:'a'+i,side:'front'}],created_at:new Date().toISOString()
      }))
      window.calls=[]
      window.pod={
        assetPreview:async()=>({ok:true,value:'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='}),
        async source(action,input){
          if(action==='downloadPrints')window.calls.push(input)
          return {ok:true,value:action==='designs'?designs:action==='policy'?{}:null}
        }
      }
      createApp(PrintsPage,{profile:{permissions:['assetRead','assetDownload'],runtime:{}},batches:[]}).mount('#app')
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
    if(url===origin)return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>'})
    return route.continue()
  })
  await page.goto(origin)
  const button=name=>page.getByRole('button',{name,exact:true})
  const data=button('批量导出印花数据'),remove=button('一键取消未通过审核印花')
  const dialog=page.getByRole('dialog',{name:'批量导出印花数据'})
  // 卡片列数随窗口变化，最小档的三个操作也必须完整落在各自卡片内。
  const slider=page.locator('input[type=range]')
  const initial=await slider.inputValue()
  await slider.fill(await slider.getAttribute('min'))
  const download=button('下载原图').first()
  await download.waitFor()
  for(const width of [1000,1280,2560]){
    await page.setViewportSize({width,height:800})
    assert.ok(await download.evaluate(el=>{
      const card=el.closest('.design-card').getBoundingClientRect()
      return [...el.parentElement.querySelectorAll('button')].every(b=>{
        const r=b.getBoundingClientRect()
        return r.width>0&&r.left>=card.left&&r.right<=card.right
      })
    }))
  }
  await slider.fill(initial)
  await page.setViewportSize({width:1366,height:800})
  await button('全选').click()
  await data.click()
  await dialog.getByText('导出印花数据内尚有未通过审核的印花，导出后，无对应印花编码数据').waitFor()
  assert.match(await dialog.innerText(),/已通过并发号 1 套 · 未通过或未发号 2 套/)
  await button('取消').click()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await data.click()
  await button('导出').click()
  const approved={id:'v0',code:'000123'}
  assert.deepEqual(await page.evaluate(()=>window.calls[0]),{format:'xlsx',items:[approved,{id:'v1',code:''},{id:'v2',code:''}]})
  await data.click()
  await remove.click()
  assert.equal(await page.locator('.media-card input:checked').count(),1)
  assert.equal(await remove.count(),0)
  await button('导出').click()
  assert.deepEqual(await page.evaluate(()=>window.calls[1]),{format:'xlsx',items:[approved]})
  await button('清空选择').click()
  await page.getByRole('checkbox',{name:'选择 待审核'}).check()
  await page.setViewportSize({width:375,height:760})
  await data.click()
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await remove.click()
  assert.equal(await dialog.count(),0)
  assert.equal(await data.count(),0)
  assert.equal(await page.evaluate(()=>window.calls.length),2)
  assert.deepEqual(errors,[])
  console.log('印花中心导出：混选、取消、保留未审核、剔除未发号、全未通过和窄屏通过')
}finally{
  await browser?.close()
  await vite?.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:4})
}
