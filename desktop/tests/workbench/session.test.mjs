import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createSession, templateDirectoryMatchesStyle, requestTimeoutMs} from '../../workbench/session.cjs'

const user = {member_id:'m',organization_id:'org',device_id:'device',display_name:'成员',role:'viewer',permissions:['listBatches']}
const session = account => ({access_token:'first',refresh_token:'refresh',account})
const options = {origin:'https://example.invalid',version:'1'}
test('模板目录必须与当前商品款号匹配', () => {
  assert.equal(templateDirectoryMatchesStyle('短袖T恤-模板1高清版', 'DS01'), true)
  assert.equal(templateDirectoryMatchesStyle('连帽卫衣高清版', 'LM03'), true)
  assert.equal(templateDirectoryMatchesStyle('短袖T恤-模板1高清版', 'LM03'), false)
  assert.equal(templateDirectoryMatchesStyle('未定义款式目录', 'CUSTOM'), true)
})
test('抠图提交必须等待服务端通用 AI 分析完成', () => {
  assert.equal(requestTimeoutMs('/echotik/extract-ai'), 180000)
  assert.equal(requestTimeoutMs('/temu/extract-ai'), 180000)
  assert.equal(requestTimeoutMs('/sources/extract-ai'), 180000)
  assert.equal(requestTimeoutMs('/temu/recover'), 120000)
  assert.equal(requestTimeoutMs('/source-image-assets/temu/item/0'), 60000)
  assert.equal(requestTimeoutMs('/assets/preview'), 60000)
  assert.equal(requestTimeoutMs('/batches'), 8000)
})
test('重启断网保留密文，恢复后轮换，撤销后清除',async()=>{
  let stored={refresh:'initial',identity:user}
  let status=503
  const store={
    read:()=>stored,clear:()=>{stored=null},
    save:(refresh,identity)=>{stored={refresh,identity}}
  }
  const open=()=>createSession({...options,store,transport:async(url,opts)=>{
    if (url.endsWith('/me')) return Response.json(user)
    assert.ok(url.endsWith('/sessions/refresh'))
    assert.deepEqual(JSON.parse(opts.body),{refresh_token:stored.refresh})
    return status===200?Response.json(session(user)):new Response(null,{status})
  }})
  const call=open()
  assert.equal((await call('connect')).error,'offline')
  assert.equal(stored.refresh,'initial')
  status=200
  assert.ok((await call('connect')).ok)
  assert.equal(stored.refresh,'refresh')
  call.close()
  status=401
  assert.equal((await open()('connect')).error,'expired')
  assert.equal(stored,null)
  assert.equal((await open()('connect')).error,'signedOut')
})

test('加密存储不可用时仅本次登录，不降级为明文',async()=>{
  let clears=0
  const call=createSession({...options,store:{
    clear:()=>{clears++},save:async()=>{throw Error('unavailable')}
  },transport:async url=>Response.json(url.endsWith('/accounts')?session(user):user)})
  const result=await call('register',{username:'demo',password:'password',remember:true})
  assert.ok(result.value.saveFailed)
  assert.ok(clears>0)
  call.close()
})
test('勾选记住我会保存刷新令牌，未勾选会清除旧会话', async () => {
  let stored = {refresh:'old', identity:user}
  let saves = 0
  let clears = 0
  const store = {
    read: () => stored,
    save: (refresh, identity) => { saves++; stored = {refresh, identity} },
    clear: () => { clears++; stored = null }
  }
  const transport = async (url) => {
    if (url.endsWith('/sessions')) return Response.json(session(user))
    if (url.endsWith('/sessions/refresh')) return Response.json({...session(user), access_token:'second'})
    if (url.endsWith('/me')) return Response.json(user)
    throw Error('unexpected request')
  }
  const remembered = createSession({...options,store,transport})
  assert.ok((await remembered('login',{username:'demo',password:'password',remember:true})).ok)
  assert.equal(stored.refresh,'refresh')
  assert.equal(saves,1)
  remembered.close()

  const restored = createSession({...options,store,transport})
  assert.ok((await restored('connect')).ok)
  assert.equal(stored.refresh,'refresh')
  assert.equal(saves,2)
  restored.close()

  const notRemembered = createSession({...options,store,transport})
  assert.ok((await notRemembered('login',{username:'demo',password:'password',remember:false})).ok)
  assert.equal(stored,null)
  assert.equal(clears,1)
  assert.equal(saves,2)
})
test('页面重载时断网不会阻止下一次连接', async () => {
  let online = true
  const call = createSession({...options,transport:async url => {
    if (!online) throw new Error('offline')
    return Response.json(url.endsWith('/sessions') ? session(user) : user)
  }})
  assert.ok((await call('login',{username:'demo',password:'password'})).ok)
  online = false
  assert.equal((await call('connect')).error,'offline')
  assert.equal((await call('batches')).error,'offline')
  online = true
  assert.ok((await call('connect')).ok)
})
for (const mode of ['ok','expired','wrongOrg','changedPermissions']) {
  test('会话轮换：' + mode,async () => {
    let refreshes = 0
    const call = createSession({...options,transport:async (url, opts) => {
      assert.equal(opts.redirect,'error')
      if (url.endsWith('/sessions')) return Response.json(session(user))
      if (url.endsWith('/me')) return Response.json(user)
      if (url.endsWith('/refresh')) {
        refreshes++
        if (mode==='expired') return new Response(null,{status:401})
        const next = mode==='wrongOrg'?{...user,organization_id:'other'}:
          mode==='changedPermissions'?{...user,permissions:[]}:user
        return Response.json({...session(next),access_token:'second'})
      }
      if (url.includes('/batches')) return opts.headers.Authorization === 'Bearer second' ?
        Response.json({items:[]}) : new Response(null,{status:401})
      throw new Error('不应调用其他接口')
    }})
    assert.equal((await call('batches')).error,'expired')
    const signed = await call('login',{username:'demo',password:'password'})
    assert.ok(signed.ok)
    assert.doesNotMatch(JSON.stringify(signed),/first|refresh|code/)
    const results = await Promise.all([call('batches'),call('batches')])
    assert.equal(refreshes,1)
    for (const item of results) assert.deepEqual(item,mode==='ok'?{ok:true,value:[]}:{ok:false,error:'expired'})
  })
}
