import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {_electron} from 'playwright'

// 指定已安装程序，或直接检查刚打包的目录。使用独立用户目录和本机空端口，不连接业务服务器。
const executablePath=path.resolve(process.argv[2]||'dist/workbench/win-unpacked/TAPAMS.exe')
const dir=await mkdtemp(path.join(tmpdir(),'tapams-installed-'))
let client
try{
  client=await _electron.launch({
    executablePath,args:['--user-data-dir='+dir],timeout:25000,
    env:{...process.env,TAPAMS_API_ORIGIN:'http://127.0.0.1:1',TAPAMS_STORAGE_ORIGIN:'http://127.0.0.1:1'}
  })
  const page=await client.firstWindow({timeout:15000})
  page.setDefaultTimeout(10000)
  await page.getByRole('button',{name:'登录',exact:true}).waitFor()
  assert.match(page.url(),/app\.asar\/renderer\/dist\/index\.html/)
  assert.equal(await page.evaluate(()=>typeof window.pod?.source),'function')
  await page.getByRole('button',{name:'注册新账号'}).click()
  await page.getByLabel('确认密码',{exact:true}).waitFor()
  const result=await client.evaluate(async({app})=>{
    const path=process.getBuiltinModule('node:path')
    const load=process.getBuiltinModule('node:module').createRequire(path.join(app.getAppPath(),'package.json'))
    const png=await load('sharp')({create:{width:4,height:4,channels:3,background:'green'}}).png().toBuffer()
    const book=load('xlsx')
    const data=book.utils.book_new()
    book.utils.book_append_sheet(data,book.utils.aoa_to_sheet([['编号','000123']]),'印花')
    const bytes=book.write(data,{type:'buffer',bookType:'xlsx'})
    const {pathToFileURL}=process.getBuiltinModule('node:url')
    // Playwright 的求值上下文没有 ESM 加载器，使用主进程的默认加载器验证动态依赖。
    const vm=process.getBuiltinModule('node:vm')
    const loadModule=vm.compileFunction('return import(url)',['url'],{importModuleDynamically:vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER})
    for(const file of ['./src/temu-front-browser.mjs','./src/temu-plugin-automation.mjs','./workspace-support/auto-listing/scripts/lib/bit-cdp.mjs']){
      await loadModule(pathToFileURL(load.resolve(file)).href)
    }
    return {packaged:app.isPackaged,profile:app.getPath('userData'),png:png[1],xlsx:bytes.length}
  })
  assert.equal(result.packaged,true)
  assert.equal(path.resolve(result.profile),dir)
  assert.equal(result.png,80)
  assert.ok(result.xlsx>0)
  console.log('安装版启动、账户界面、预加载接口、图片处理、Excel 和浏览器适配器加载通过')
}finally{
  try{await client?.close()}finally{await rm(dir,{recursive:true,force:true,maxRetries:6})}
}
