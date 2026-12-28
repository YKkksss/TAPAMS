import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {_electron} from 'playwright'
import sharp from 'sharp'
import {samples} from './sourcing.mjs'

async function login(page) {
  await page.getByLabel('账号',{exact:true}).fill('tester')
  await page.getByLabel('密码',{exact:true}).fill('password')
  await page.getByRole('button',{name:'登录',exact:true}).click()
}

test('印花中心上传：拒绝损坏图片并显示错误，合法素材确认后自动显示候选', async t => {
  const dir=mkdtempSync(path.join(tmpdir(),'tapams-print-upload-'))
  let app
  t.after(async()=>{
    try { await app?.close() }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  })
  const file=path.join(dir,'fixture.png')
  writeFileSync(file,'invalid')
  app=await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
    env:{...process.env,P04_TEST_ROOT:dir,TEST_PRINT_UPLOAD:'1',TAPAMS_API_ORIGIN:'https://example.invalid',TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'}
  })
  const page=await app.firstWindow()
  page.setDefaultTimeout(6000)
  await login(page)
  await page.getByRole('link',{name:'印花中心',exact:true}).click()
  const upload=page.getByRole('button',{name:'上传印花'})
  await upload.click()
  await page.getByText(/失败 1 张：图片格式或尺寸不支持/).waitFor()
  const image=await sharp({create:{width:32,height:32,channels:4,background:'#ff6688'}}).png().toBuffer()
  writeFileSync(file,image)
  writeFileSync(path.join(dir,'front.png'),image)
  await upload.click()
  await page.getByText('已加入印花中心 1 张').waitFor()
  await page.locator('.design-card').filter({hasText:'新印花'}).getByRole('img').waitFor()
  const reject=page.getByRole('button',{name:'驳回',exact:true})
  const dialog=page.getByRole('dialog',{name:'驳回印花'})
  const reason=dialog.getByRole('textbox')
  const confirm=dialog.getByRole('button',{name:'确认驳回'})
  assert.equal(await page.locator('.design-card textarea,.design-card input[placeholder*="驳回"]').count(),0)
  await reject.click()
  await reason.fill('   ')
  assert.ok(await confirm.isDisabled())
  await reason.fill('取消的理由')
  await dialog.getByRole('button',{name:'取消'}).click()
  await reject.click()
  assert.equal(await reason.inputValue(),'')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await reject.click()
  await reason.fill('图案边缘不完整')
  await confirm.click()
  await page.getByText('驳回理由：图案边缘不完整').waitFor()
})

test('生产配对不进入印花中心、AI 参考和新建组合，保留原生双面及两个单面',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'tapams-pair-library-'))
  let app
  t.after(async()=>{
    try{await app?.close()}finally{rmSync(dir,{recursive:true,force:true,maxRetries:6})}
  })
  const [front,back]=await samples()
  writeFileSync(path.join(dir,'front.png'),front)
  writeFileSync(path.join(dir,'back.png'),back)
  app=await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
    env:{...process.env,P04_TEST_ROOT:dir,TEST_PRODUCTION_PAIR:'1',TAPAMS_API_ORIGIN:'https://example.invalid',TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'}
  })
  const page=await app.firstWindow()
  page.setDefaultTimeout(6000)
  await login(page)
  const go=name=>page.getByRole('link',{name,exact:true}).click()
  await go('印花中心')
  await page.locator('.design-card').nth(2).waitFor()
  assert.equal(await page.locator('.design-card').count(),3)
  await page.getByRole('button',{name:'全选已编号'}).click()
  await page.getByText('已选 3 套',{exact:true}).waitFor()
  await page.getByLabel('搜索印花编号').fill('00011')
  await page.getByText('没有匹配的印花').waitFor()
  await go('AI 创作中心')
  await page.getByRole('button',{name:'印花中心',exact:true}).click()
  await page.locator('.gallery article').nth(2).waitFor()
  assert.deepEqual(await page.locator('.gallery article button').allTextContents(),['100000','00009','00010'])
  await page.keyboard.press('Escape')
  await go('组合贴图')
  await page.locator('.print-tiles input').nth(2).waitFor()
  assert.deepEqual(await page.locator('.print-tiles b').allTextContents(),['100000','00009','00010'])
})

test('印花中心视图：双面、原图、筛选、批选与组合贴图', async t => {
  const dir=mkdtempSync(path.join(tmpdir(),'tapams-print-layout-'))
  let app
  t.after(async()=>{
    try { await app?.close() }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  })
  const [front,back]=await samples()
  writeFileSync(path.join(dir,'front.png'),front)
  writeFileSync(path.join(dir,'back.png'),back)
  app=await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
    env:{...process.env,P04_TEST_ROOT:dir,TEST_PRINT_LAYOUT:'1',TAPAMS_API_ORIGIN:'https://example.invalid',TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'}
  })
  const page=await app.firstWindow()
  page.setDefaultTimeout(6000)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const shot=async name=>{
    if(process.env.TAPAMS_CAPTURE)await page.screenshot({path:path.join(process.env.TAPAMS_CAPTURE,name+'.png')})
  }
  await page.setViewportSize({width:1424,height:850})
  await login(page)
  await page.getByRole('link',{name:'印花中心',exact:true}).click()
  await page.locator('.design-card img').nth(3).waitFor()
  await shot('grid')
  await click('后背大图')
  await page.getByRole('img',{name:/后背大图 山脉/}).waitFor()
  await click('查看详情 山脉 · 正背双面')
  await page.getByRole('img',{name:'印花原图'}).waitFor()
  await shot('detail')
  await click('关闭详情')
  await click('列表视图')
  await page.setViewportSize({width:960,height:800})
  await click('全选')
  await page.getByText('已选 3 套').waitFor()
  const columns=await page.locator('.design-card .stage').evaluateAll(previews=>previews.map(p=>[p.offsetLeft,p.clientWidth]))
  assert.equal(columns.length,4)
  assert.ok(columns.every(([left,width])=>left===columns[0][0] && width===columns[0][1] && width>=80))
  await shot('list')
  await page.getByLabel('搜索印花编号').fill('山脉')
  assert.equal(await page.locator('.design-card').count(),1)
  assert.equal(await page.locator('.batch').count(),0)
  await click('组合贴图')
  await page.locator('.compose .tiles input:checked').first().waitFor()
})

test('P11 编号下载与冲突回滚、P09 双面试生成入库与继续二创', async t => {
  const dir=mkdtempSync(path.join(tmpdir(),'tapams-p11-'))
  let app
  t.after(async()=>{
    try { await app?.close() }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  })
  const file=name=>path.join(dir,name)
  for(const side of ['front','back']) {
    await sharp({create:{width:32,height:32,channels:4,background:side==='front'?'#eef':'#123'}}).png().toFile(file(side+'.png'))
  }
  writeFileSync(file('100000_back.png'),'原有文件')
  app=await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
    env:{...process.env,P04_TEST_ROOT:dir,TAPAMS_API_ORIGIN:'https://example.invalid',TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'}
  })
  const page=await app.firstWindow()
  page.setDefaultTimeout(6000)
  await app.evaluate(({clipboard})=>{clipboard.writeText=async code=>{globalThis.copied=code}})
  await login(page)
  await page.getByRole('link',{name:'印花中心',exact:true}).click()
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await page.getByLabel('印花排序').selectOption('asc')
  await page.locator('.print-code').first().waitFor()
  assert.match(await page.locator('.print-code').first().innerText(),/00009/)
  await page.getByLabel('搜索印花编号').fill('00009')
  await click('复制印花编号')
  assert.equal(await app.evaluate(()=>globalThis.copied),'00009')
  await page.getByLabel('搜索印花编号').fill('')
  await click('全选已编号')
  await click('下载原图（2）')
  await page.getByText(/文件已存在，未完成 1 套/).waitFor()
  assert.deepEqual(readFileSync(file('00009.png')),readFileSync(file('front.png')))
  assert.equal(readFileSync(file('100000_back.png'),'utf8'),'原有文件')
  assert.equal(existsSync(file('100000_front.png')),false)
  rmSync(file('100000_back.png'))
  await page.locator('a[href="#/inbox"]').first().click()
  await page.getByRole('row').filter({hasText:'印花下载'}).getByRole('button',{name:'重试'}).click()
  await page.getByRole('row').filter({hasText:'印花下载'}).getByText('已保存').waitFor()
  for(const side of ['front','back']) assert.deepEqual(readFileSync(file('100000_'+side+'.png')),readFileSync(file(side+'.png')))
  await page.getByRole('link',{name:'印花中心',exact:true}).click()
  const pair=page.locator('.design-card').filter({hasText:'100000'})
  await pair.hover()
  await pair.getByRole('button',{name:'AI 裂变'}).click()
  await click('试生成 1 组')
  await page.locator('.studio .gallery article, .studio [role=alert]').first().waitFor()
  assert.match(await page.locator('.studio').innerText(),/正背配对/)
  await click('入库')
  await page.getByText('已入库',{exact:true}).waitFor()
  await click('生成历史')
  await page.locator('.record').waitFor()
  await click('继续二创')
  assert.equal(await page.locator('.refs .asset-preview').count(),2)
})

test('登录进入首页、任务中心导航、批次、外观与窄屏导航', async t => {
  const dir = mkdtempSync(path.join(tmpdir(),'tapams-p04b-'))
  let app
  t.after(async () => {
    try { await app?.close() }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  })
  const bytes = await sharp({create:{width:8,height:8,channels:4,background:'#ccc'}}).png().toBuffer()
  writeFileSync(path.join(dir,'fixture.png'),bytes)
  app = await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)), '--user-data-dir='+dir],
    env:{...process.env, P04_TEST_ROOT:dir, TAPAMS_API_ORIGIN:'https://example.invalid', TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'}, timeout:12000
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(4000)
  const click = name => page.getByRole('button',{name,exact:true}).click()
  const shot = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const bytes = await page.screenshot()
    assert.ok(bytes.length > 5000, name)
  }
  await page.setViewportSize({width:390,height:844})
  await page.getByText('登录工作台').waitFor()
  await shot('login')
  await click('注册新账号')
  await shot('register')
  await click('已有账号，去登录')
  await login(page)
  await page.getByRole('heading',{name:'首页'}).waitFor()
  await shot('compact-home')
  await page.setViewportSize({width:1200,height:800})
  await page.getByRole('cell',{name:'印花提取'}).waitFor()
  await shot('home')
  await page.getByRole('link',{name:'查看全部任务'}).click()
  await page.getByRole('heading',{name:'任务中心'}).waitFor()
  assert.equal(await page.locator('input[type=password]').count(),0)
  await page.getByText('印花提取',{exact:true}).waitFor()
  const foreign = await app.evaluate(async ({BrowserWindow},preload) => {
    const win = new BrowserWindow({show:false,webPreferences:{preload,contextIsolation:true,sandbox:true,nodeIntegration:false}})
    try {
      await win.loadURL('about:blank')
      return await win.webContents.executeJavaScript('window.pod.connect()')
    } finally { win.destroy() }
  },fileURLToPath(new URL('../../workbench/preload.cjs',import.meta.url)))
  assert.deepEqual(foreign,{ok:false,error:'denied'})
  await shot('inbox')
  await click('待处理 1')
  assert.equal(await page.locator('details').count(),1)
  await page.locator('summary').click()
  await page.getByText(/批次编号/).waitFor()
  await page.getByText('模板缺失').waitFor()
  await click('上传素材')
  await page.getByText('上传中').waitFor()
  await page.getByRole('link',{name:'设置'}).click()
  await page.getByText('已核验').waitFor()
  await click('下载素材')
  await page.getByText('已保存').waitFor()
  assert.deepEqual(readFileSync(path.join(dir,'download.png')),bytes)
  await click('下载素材')
  await page.getByText(/文件已存在/).waitFor()
  assert.deepEqual(readFileSync(path.join(dir,'download.png')),bytes)
  await click('雾光白')
  await click('翡翠绿')
  await click('星云紫')
  await page.reload()
  await page.getByRole('heading',{name:'首页'}).waitFor()
  await page.getByRole('link',{name:'设置'}).click()
  await page.getByText('设备与连接').waitFor()
  assert.equal(await page.locator('html').getAttribute('data-cockpit-accent'),'violet')
  assert.equal(await page.locator('html').getAttribute('data-cockpit-theme'),'light')
  await shot('settings')
  await page.getByRole('link',{name:'选品中心',exact:true}).click()
  await page.getByText('暂无本地素材',{exact:false}).waitFor()
  for (const width of [2560,1920,1440,1280,1000]) {
    await page.setViewportSize({width,height:900})
    const {available,content,left,right}=await page.locator('.sourcing').evaluate(section=>{
      const area=document.querySelector('#app').getBoundingClientRect()
      const box=section.getBoundingClientRect()
      return {available:area.width,content:box.width,left:box.left-area.left,right:area.right-box.right}
    })
    assert.ok(Math.abs(content-Math.min(available,Math.max(960,available*.9)))<1, String(width))
    assert.ok(Math.abs(left-right)<1, '正文应在侧栏右侧的可用空间内居中')
    await shot('sources-'+width)
    if (width===2560 && process.env.TAPAMS_LAYOUT_CAPTURE) await page.screenshot({path:process.env.TAPAMS_LAYOUT_CAPTURE})
  }
  await page.setViewportSize({width:390,height:844})
  await shot('compact-sources')
  await click('菜单')
  await page.getByRole('link',{name:'设置'}).click()
  await page.getByText('设备与连接').waitFor()
  await shot('compact')
  assert.equal(await page.evaluate(() => typeof window.require),'undefined')
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)),/access-test|refresh-test|sample/)
  await click('菜单')
  await page.getByRole('link',{name:'任务中心'}).click()
  await page.getByText('印花提取',{exact:true}).waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(),/组织代码|运营/)
})

test('进程重启恢复加密会话，主动退出和取消勾选均不保留',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'tapams-remember-'))
  let app
  t.after(async()=>{
    try { await app?.close() }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  })
  async function open(){
    await app?.close()
    app=await _electron.launch({
      args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
      env:{...process.env,P04_TEST_ROOT:dir,TAPAMS_API_ORIGIN:'https://example.invalid'},timeout:12000
    })
    const page=await app.firstWindow()
    page.setDefaultTimeout(6000)
    return page
  }
  const file=path.join(dir,'workbench-session.bin')
  let page=await open()
  assert.ok(await page.getByRole('checkbox').isChecked())
  await login(page)
  await page.getByRole('heading',{name:'首页'}).waitFor()
  const encrypted=readFileSync(file)
  assert.doesNotMatch(encrypted.toString(),/refresh-test|password|access-test/)
  page=await open()
  await page.getByRole('heading',{name:'首页'}).waitFor()
  assert.notDeepEqual(readFileSync(file),encrypted)
  await page.getByRole('link',{name:'任务中心',exact:true}).click()
  await page.getByRole('heading',{name:'任务中心'}).waitFor()
  await page.getByRole('button',{name:'退出登录'}).click()
  await page.getByText('登录工作台').waitFor()
  assert.throws(()=>readFileSync(file),{code:'ENOENT'})
  await page.getByRole('checkbox').uncheck()
  await login(page)
  await page.getByRole('heading',{name:'首页'}).waitFor()
  page=await open()
  await page.getByText('登录工作台').waitFor()
  assert.throws(()=>readFileSync(file),{code:'ENOENT'})
})

test('私有模板下载失败可重试，列表与编辑区显示已解码的缩略图',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'tapams-template-'))
  let app
  t.after(async()=>{
    try { await app?.close() }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  })
  await sharp({create:{width:640,height:480,channels:4,background:'#089ecc'}}).png().toFile(path.join(dir,'fixture.png'))
  app=await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
    env:{...process.env,P04_TEST_ROOT:dir,TAPAMS_API_ORIGIN:'https://example.invalid',TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'},timeout:12000
  })
  const page=await app.firstWindow()
  page.setDefaultTimeout(5000)
  await login(page)
  await page.getByRole('link',{name:'商品库',exact:true}).click()
  await page.getByText(/TEST01 · 预览测试/).first().waitFor()
  await page.getByRole('button',{name:'图片与模板'}).click()
  // 当前组件会自动重试首次 403，验证恢复后能解码。
  await page.getByRole('button',{name:'编辑模板'}).waitFor()
  const thumb=page.locator('.template-thumbs')
  assert.equal(await thumb.count(),1,(await page.locator('body').innerText()).slice(-500))
  await thumb.scrollIntoViewIfNeeded()
  await thumb.locator('img').waitFor()
  const checkImage=async locator=>{
    await locator.scrollIntoViewIfNeeded()
    const dims=await locator.locator('img').evaluate(async img=>{
      await img.decode()
      return [img.naturalWidth,img.naturalHeight,img.src.startsWith('data:image/png;')]
    })
    assert.deepEqual(dims,[384,288,true])
  }
  await checkImage(page.locator('.template-thumbs'))
  await page.getByRole('button',{name:'编辑模板'}).click()
  await checkImage(page.locator('.template-image-preview').first())
  await page.getByRole('link',{name:'设置'}).click()
  await page.getByText('2 个文件',{exact:true}).waitFor()
  await page.getByLabel('容量上限').selectOption('2')
  await page.getByText(/已用 .* \/ 2 GB/).waitFor()
  await page.getByRole('button',{name:'更改目录'}).click()
  await page.getByText('已迁移 2 个缓存文件。').waitFor()
  assert.equal(await page.locator('.cache-path span').innerText(),path.join(dir,'TAPAMS-image-cache'))
  await app.close()
  app=await _electron.launch({
    args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)),'--user-data-dir='+dir],
    env:{...process.env,P04_TEST_ROOT:dir,CACHE_ONLY:'1',TAPAMS_API_ORIGIN:'https://example.invalid',TAPAMS_STORAGE_ORIGIN:'https://storage.invalid'},timeout:12000
  })
  const reopened=await app.firstWindow()
  reopened.setDefaultTimeout(5000)
  if(await reopened.getByRole('link',{name:'商品库',exact:true}).count()===0)await login(reopened)
  await reopened.getByRole('link',{name:'商品库',exact:true}).click()
  await reopened.getByText(/TEST01 · 预览测试/).first().waitFor()
  await reopened.getByRole('button',{name:'图片与模板'}).click()
  await checkImage(reopened.locator('.template-thumbs'))
  await reopened.getByRole('link',{name:'设置'}).click()
  await reopened.getByText(/已用 .* \/ 2 GB/).waitFor()
  assert.equal(await reopened.locator('.cache-path span').innerText(),path.join(dir,'TAPAMS-image-cache'))
  reopened.once('dialog',dialog=>dialog.accept())
  await reopened.getByRole('button',{name:'恢复默认'}).click()
  await reopened.getByText('默认缓存目录',{exact:true}).waitFor()
  await reopened.getByText('2 个文件',{exact:true}).waitFor()
  reopened.once('dialog',dialog=>dialog.accept())
  await reopened.getByRole('button',{name:'清理缓存'}).click()
  await reopened.getByText('0 个文件',{exact:true}).waitFor()
})

test('离线启动不能进入首页', async () => {
  const dir = mkdtempSync(path.join(tmpdir(),'tapams-offline-'))
  let app
  try {
    app = await _electron.launch({
      args:[fileURLToPath(new URL('./fixture.cjs',import.meta.url)), '--user-data-dir='+dir],
      env:{...process.env,P04_TEST_ROOT:dir,P04_OFFLINE:'1'},timeout:12000
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(4000)
    await login(page)
    await page.getByText(/服务器暂不可用/).waitFor()
    assert.equal(await page.getByRole('heading',{name:'首页'}).count(),0)
    assert.equal(await page.locator('details').count(),0)
    assert.equal(await page.locator('input[type=password]').count(),1)
  } finally {
    await app?.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:6})
  }
})
