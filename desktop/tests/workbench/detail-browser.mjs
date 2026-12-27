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
 const page=await browser.newPage({viewport:{width:1120,height:800}})
 page.setDefaultTimeout(5000)
 const errors=[]
 page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 page.on('response',r=>{if(r.status()>=400)console.error(r.url(),r.status())})
 await page.route('**/*',route=>{
   const url=route.request().url()
   if(url===origin)return route.fulfill({contentType:'text/html',body:'<style>*{box-sizing:border-box}</style><div id="app"></div><script type="module" src="/test.js"></script>'})
   if(url===origin+'test.js')return route.fulfill({contentType:'text/javascript',body:`
    import {createApp,ref,h} from '/vue-lib.js'
    import '/style.css'
    document.documentElement.classList.add('workspace-shell-enabled')
    import Editor from '/catalog/DetailEditor.vue'
    import {renderDetail,plainDetail} from '/catalog/listing.ts'
    window.pod={generalAI:async()=>({ok:true,value:{content:'ทดสอบเสื้อยืด'}}),assetPreview:async()=>({ok:true,value:'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='})}
    const value=ref({description:'เสื้อยืดเด็ก',sections:['面料与版型'],care:'洗护',measurement:'测量说明'})
    const id=crypto.randomUUID(), n=ref(0)
    window.openEditor=()=>n.value++
    window.rendered=()=>renderDetail(value.value.layout,plainDetail(value.value.layout),[crypto.randomUUID()],id)
    createApp({render:()=>h(Editor,{key:n.value,name:'短袖',materials:[{asset_id:id,file_name:'洗护.png'}],value:value.value,chart:id,saving:false,onChange:v=>value.value=v,onSave:()=>window.saved=JSON.stringify(value.value)})}).mount('#app')
   `})
   return url.startsWith(origin)?route.continue():route.abort()
 })
 await page.goto(origin)
 await page.addStyleTag({path:'public/local/workspace-shell.css'})
 await page.addStyleTag({content:'body {background:var(--cockpit-bg);margin:16px;color:var(--cockpit-text)}'})
 const editor=page.getByRole('textbox',{name:'商品详情正文'})
 const btn=name=>page.getByRole('button',{name,exact:true})
 await editor.waitFor()
 assert.match(await editor.innerText(),/测量说明/)
 await editor.focus()
 await page.keyboard.press('Control+Home')
 await page.keyboard.press('Shift+End')
 await btn('加粗').click()
 assert.equal(await editor.locator('strong').first().innerText(),'เสื้อยืดเด็ก')
 await page.keyboard.press('Control+End')
 await btn('公共图片').click()
 await page.locator('.gallery button').first().click()
 await page.locator('.photo').waitFor()
 await btn('撤销').click()
 await page.locator('.photo').waitFor({state:'detached'})
 await btn('重做').click()
 await page.locator('.photo').waitFor()
 await btn('AI 生成泰语').click()
 assert.doesNotMatch(await editor.innerText(),/ทดสอบ/)
 await btn('插入正文').click()
 await btn('保存商品详情').click()
 assert.ok(await page.evaluate(()=>window.saved.includes('ทดสอบ')))
 await page.evaluate(()=>window.openEditor())
 await page.getByText('实时预览').waitFor()
 const detail=await page.evaluate(()=>window.rendered())
 assert.equal(detail.count,2)
 assert.ok(detail.html.includes('<strong>เสื้อยืดเด็ก</strong>'))
 assert.ok(detail.html.indexOf('<img')<detail.html.indexOf('测量说明'))
 await btn('尺码图').click()
 assert.equal((await page.evaluate(()=>window.rendered())).count,3)
 await btn('撤销').click()
 assert.equal((await page.evaluate(()=>window.rendered())).count,2)
 await editor.focus()
 await page.keyboard.press('Control+End')
 await page.keyboard.insertText('ก'.repeat(10001))
 await page.getByText('商品描述超过 10000 字符').waitFor()
 assert.ok(await btn('保存商品详情').isDisabled())
 await btn('撤销').click()
 assert.ok(await btn('保存商品详情').isEnabled())
 if(process.argv[2])await page.screenshot({path:process.argv[2]})
 await page.setViewportSize({width:360,height:780})
 await btn('预览').click()
 await btn('返回编辑').waitFor()
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=360))
 assert.deepEqual(errors,[])
 console.log('通过：旧文案、格式、插图、撤销、AI 候选、保存重开及窄屏')
}finally{await browser?.close();await vite.close()}
