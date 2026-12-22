import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {execFileSync,spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {once} from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import {_electron} from 'playwright'
import {checkSources,checkSourcesAPI} from './sourcing.mjs'

const run = 'p04-' + randomBytes(6).toString('hex')
const host = 'yks@192.168.110.86'
const options = ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8']
const image = process.env.TAPAMS_TEST_IMAGE || 'tapams-stack-server:local'
assert.match(image,/^tapams-[a-z0-9-]+:[a-z0-9-]+$/)
const script = fs.readFileSync(new URL('./isolated.sh',import.meta.url),'utf8').replaceAll('\r','')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),run + '-'))
let app, tunnel, started = false
const api = 'http://127.0.0.1:29140'
function remote(action,...args) {
  return execFileSync('ssh',[...options,host,'bash','-s','--',run,action,...args],{
    input:script, encoding:'utf8', timeout:90000, windowsHide:true
  }).trim()
}
async function connect(ports) {
  assert.match(ports,/^\d+ \d+$/)
  const [web,store] = ports.split(' ')
  tunnel = spawn('ssh',[...options,'-o','ExitOnForwardFailure=yes','-N',
    '-L','127.0.0.1:29140:127.0.0.1:'+web,'-L','127.0.0.1:29141:127.0.0.1:'+store,host],{windowsHide:true})
  for (let i=0;i<40;i++) {
    await delay(250)
    if (tunnel.exitCode!==null) throw Error('隧道连接失败')
    if (await fetch(api+'/readyz',{signal:AbortSignal.timeout(1000)}).then(r=>r.ok,()=>false)) return
  }
  throw Error('隔离接口未就绪')
}
async function disconnect() {
  if (tunnel && tunnel.exitCode===null && !tunnel.killed) {
    const closed=once(tunnel,'exit')
    tunnel.kill()
    await closed
  }
}
async function launch(mode) {
  const env={...process.env,P04_TEST_ROOT:dir,TAPAMS_API_ORIGIN:api,
    TAPAMS_STORAGE_ORIGIN:'http://127.0.0.1:29141'}
  const args=['--user-data-dir='+dir]
  const config=mode==='packaged'?{executablePath:path.resolve('dist/workbench/win-unpacked/TAPAMS.exe')}:{}
  if(mode!=='packaged') args.unshift(path.resolve('tests/workbench/driver.cjs'))
  app=await _electron.launch({...config,args,env,timeout:18000})
  const page=await app.firstWindow()
  page.setDefaultTimeout(12000)
  if (mode==='packaged') {
    await page.getByRole('heading',{name:'首页'}).waitFor()
    await page.getByRole('link',{name:'任务中心',exact:true}).click()
    return page
  }
  await page.getByRole('heading',{name:'登录工作台'}).waitFor()
  if (mode==='test') await page.getByText('注册新账号').click()
  await page.getByLabel('账号',{exact:true}).fill('p04test')
  await page.getByLabel('密码',{exact:true}).fill(password)
  if (mode==='test') await page.getByLabel('确认密码').fill(password)
  await page.locator('button[type=submit]').click()
  await page.getByRole('heading',{name:'首页'}).waitFor()
  await page.getByRole('link',{name:'任务中心',exact:true}).click()
  return page
}
const password=randomBytes(18).toString('hex')
async function request(route,status,token,body,method=body?'POST':'GET') {
  const headers={'Content-Type':'application/json'}
  if (token) headers.Authorization='Bearer '+token
  const response=await fetch(api+'/api/v1'+route,{method,headers,body:JSON.stringify(body)})
  assert.equal(response.status,status,route+' 实际状态 '+response.status)
  if (status===200 || status===201) return response.json()
}
console.log('隔离轮次',run)
try {
  started=true
  const ports=remote('start',image,process.argv.includes('--upgrade')?'upgrade':'fresh')
  await connect(ports)
  await request('/me',401)
  await request('/events',401,'invalid')
  await request('/assets/uploads',401,null,{})
  await request('/device-tasks/claim',401,null,{})
  await request('/workstation/session',404,null,{})
  const bytes=await sharp({create:{width:512,height:512,channels:4,background:'#089ecc'}}).png().toBuffer()
  fs.writeFileSync(path.join(dir,'input.png'),bytes)
  const page=await launch('test')
  const visible=(text,timeout=12000)=>page.getByText(text,{exact:true}).first().waitFor({timeout})
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await visible('实时连接')
  console.log('设备连接与 SSE 通过')
  if (process.argv.includes('--sources-only')) {
    execFileSync('ssh',[...options,host,'docker','exec','-i',run+'-db','psql','-X','-q','-U','postgres','-d','tapams'],{
      input:fs.readFileSync(new URL('../../../server/tests/schema.sql',import.meta.url)),timeout:15000,windowsHide:true
    })
    console.log('独立库结构及行级隔离检查通过')
    await checkSources(page,dir)
    const data={username:'p04test',password,device_key:randomUUID(),client_version:'1.0'}
    const self=await request('/sessions',201,null,data)
    const other=await request('/accounts',201,null,{...data,username:'p07other'})
    assert.equal(self.account.organization_id,other.account.organization_id)
    assert.notEqual(self.account.member_id,other.account.member_id)
    assert.notEqual(self.account.device_id,other.account.device_id)
    await checkSourcesAPI(request,self.access_token,other.access_token)
  } else {
  await click('上传素材')
  await visible('已核验')
  await click('下载素材')
  await visible('已保存')
  assert.deepEqual(fs.readFileSync(path.join(dir,'output.png')),bytes)
  console.log('文件经过 API 和 MinIO 往返一致')
  remote('task')
  await visible('印花提取')
  await page.getByRole('link',{name:'设置'}).click()
  await visible('执行中 42%',35000)
  await page.getByRole('link',{name:'任务中心'}).click()
  await page.locator('summary').click()
  await page.getByText(/进行中 · 42%/).waitFor({timeout:26000})
  console.log('切页和任务续约通过')
  await disconnect()
  await visible('重连中 · 定时同步')
  remote('missed')
  assert.equal(await page.getByText('文件上传',{exact:true}).count(),0)
  await connect(ports)
  await visible('实时连接',20000)
  await visible('文件上传')
  await visible('已完成',30000)
  console.log('断线恢复与结果回传通过')
  await app.close()
  app=null
  const packed=await launch('packaged')
  await packed.getByText('实时连接',{exact:true}).waitFor()
  await packed.getByText('文件上传',{exact:true}).waitFor()
  await packed.getByText('已完成',{exact:true}).waitFor()
  assert.ok(await app.evaluate(({app})=>app.isPackaged))
  const totals=remote('check').split('|').map(Number)
  assert.deepEqual(totals.slice(0,4),[1,1,1,1])
  assert.ok(totals[4]>=1)
  await packed.getByRole('button',{name:'退出登录'}).click()
  await packed.getByRole('heading',{name:'登录工作台'}).waitFor()
  const data={username:'P04Test',password,device_key:randomUUID(),client_version:'1.0'}
  await request('/accounts',409,null,data)
  await request('/sessions',401,null,{...data,password:password+'x'})
  const self=await request('/sessions',201,null,data)
  const other=await request('/accounts',201,null,{...data,username:'p04other'})
  const batches=await request('/batches',200,other.access_token)
  assert.ok(batches.items.length>=2)
  const asset=remote('asset')
  await request('/assets/'+asset,200,self.access_token)
  await request('/assets/'+asset,200,other.access_token)
  await request('/assets/'+asset+'/download',200,other.access_token,undefined,'POST')
  const refresh={refresh_token:self.refresh_token}
  const next=await request('/sessions/refresh',200,null,refresh)
  await request('/sessions/refresh',401,null,refresh)
  await request('/me',401,self.access_token)
  await request('/me',200,next.access_token)
  await request('/sessions/current',204,next.access_token,undefined,'DELETE')
  await request('/me',401,next.access_token)
  await request('/sessions/refresh',401,null,{refresh_token:next.refresh_token})
  await request('/me',200,other.access_token)
  console.log('账号冲突、错误密码、同公司共享、令牌轮换及退出撤销通过')
  console.log('打包版独立启动、快照恢复、数据库及 Worker 消费核对通过',totals)
  }
} catch (error) {
  if (app) console.error((await app.windows()[0]?.locator('body').innerText({timeout:1500}).catch(()=>''))?.slice(0,420))
  throw error
} finally {
  try { await app?.close() } finally {
    try { await disconnect(); if (started) remote('clean') }
    finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:6}) }
  }
}
