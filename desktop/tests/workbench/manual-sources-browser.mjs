import {chromium} from 'playwright'
import sharp from 'sharp'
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
      window.plans=[]
      window.showUploadFailures=()=>{
        profile.runtime.imports=['ready','failed','cancelled','failed'].map((state,i)=>({
          manualGroup:'g',key:String(i),name:'测试图'+i+'.png',state,
          error:state==='failed'?'上传原图到对象存储失败 · 连接中断':''
        }))
      }
      function upload(name,plan){
        const variation=plan.mode==='variation'?{stage:'variation',failed:true,batch_id:'test-batch'}:{}
        rows.unshift({id:name,revision:1,name,added_at:new Date().toISOString(),asset_id:name,extracted:name==='白色.png',...variation})
        profile.runtime.imports=[{manualGroup:'g',state:'ready',name}]
        profile.runtime.sourceTick++
        return ok('g')
      }
      window.pod={
        echotik:async op=>ok(op==='strategies'?[]:{items:[]}),temu:async()=>ok({items:[]}),miaoshouBrowser:async()=>ok({}),
        assetPreview:image,assetOriginal:image,drop:async(files,manual,plan)=>{
          if(!manual)throw Error('manual')
          window.plans.push({...plan,names:files.map(file=>file.name)})
          return upload(files[0].name,plan)
        },
        source:async(action,input)=>{
          if(action==='studio'&&input.op==='retry'){
            window.calls.push(input)
            Object.assign(rows.find(row=>row.batch_id===input.id),{active:true,failed:false,done:3,total:6})
            return ok({})
          }
          if(action!=='manual')throw Error(action)
          if(input.op==='list')return ok({items:structuredClone(rows),total:rows.length})
          window.calls.push(input)
          if(input.op==='retryFailed'){
            const failed=profile.runtime.imports.filter(job=>job.state==='failed')
            for(const job of failed)job.state='queued'
            failed[0].manualNote='连接中断，1 秒后自动重试（1/3）'
            return ok({changed:failed.length})
          }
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
  const file=async(name,r)=>({name,mimeType:'image/png',buffer:await sharp({create:{width:64,height:64,channels:3,background:{r,g:160,b:120}}}).png().toBuffer()})
  const popup=area.locator('.upload-dialog')
  const choose=async files=>{
    await popup.locator('input[type=file]').setInputFiles(files)
    await popup.locator('.target:enabled').waitFor()
  }
  const action=name=>popup.getByRole('button',{name,exact:true})
  await button('选择图片上传').click()
  assert.ok(await action('仅上传').isDisabled())
  await choose([await file('白色.png',255),await file('相同.png',255),{name:'无效.jpg',mimeType:'image/jpeg',buffer:Buffer.from('invalid')}])
  await popup.getByText(/1 张重复图片.*1 个文件/).waitFor()
  assert.equal(await popup.locator('li').count(),1)
  assert.deepEqual(await page.evaluate(()=>window.plans),[])
  await action('仅上传').click()
  await area.getByText('已提取').waitFor()
  await area.locator('.drop').evaluate((el,data)=>{
    const dataTransfer=new DataTransfer()
    dataTransfer.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'粉色.jpg',{type:'image/png'}))
    el.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true}))
  },(await file('粉色.png',210)).buffer.toString('base64'))
  await action('粉色.jpg').click()
  await popup.locator('.preview img').waitFor()
  await page.keyboard.press('Escape')
  await action('上传并抠图').click()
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
  await button('选择图片上传').click()
  const files=await Promise.all(Array.from({length:8},(_,i)=>file('厂家参考图-'+i+'.png',25*i)))
  await choose(files.slice(0,3))
  await choose(files.slice(3))
  await action('移除 厂家参考图-7.png').click()
  assert.equal(await popup.locator('li').count(),7)
  assert.ok(await popup.locator('ul').evaluate(el=>el.clientHeight<=300&&el.scrollHeight>el.clientHeight))
  assert.ok(await action('减少裂变数量').isDisabled())
  await action('增加裂变数量').click()
  await action('上传并抠图+裂变').click()
  await popup.getByText(/预计生成 42 组/).waitFor()
  await action('返回').click()
  assert.equal(await page.evaluate(()=>window.plans.length),2)
  await page.setViewportSize({width:375,height:680})
  assert.ok(await popup.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().bottom<=innerHeight))
  await action('上传并抠图+裂变').click()
  await action('确认上传并生成').click()
  await popup.waitFor({state:'hidden'})
  assert.deepEqual(await page.evaluate(()=>window.plans),[
    {mode:'upload',names:['白色.png']},{mode:'extract',names:['粉色.jpg']},
    {mode:'variation',variations:6,names:files.slice(0,7).map(f=>f.name)}
  ])
  await area.getByText('裂变失败').waitFor()
  page.once('dialog',dialog=>dialog.accept())
  await button('重试失败步骤').click()
  await area.getByText('裂变中 3/6').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),{op:'retry',id:'test-batch'})
  await page.evaluate(()=>window.showUploadFailures())
  await area.getByText('未完成 3 张，查看原因').click()
  await area.getByText('测试图1.png · 上传原图到对象存储失败 · 连接中断').waitFor()
  await button('一键重试失败图片（2）').click()
  assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),{op:'retryFailed',group:'g'})
  await area.getByText(/1 秒后自动重试/).waitFor()
  assert.equal(await area.getByLabel('本批上传进度').getAttribute('value'),'2')
  assert.equal(await button(/一键重试失败图片/).count(),0)
  assert.deepEqual(errors,[])
  console.log('三种上传方式、预览与滚动、费用确认、任务保护、失败重试与批量移除验证通过')
}finally{
  await browser?.close()
  await vite?.close()
  rmSync(dir,{recursive:true,force:true})
}
