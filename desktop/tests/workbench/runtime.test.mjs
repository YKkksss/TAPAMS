import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {createExecutor} from '../../workbench/executor.cjs'
import {subscribe} from '../../workbench/events.cjs'
import {startRuntime} from '../../workbench/runtime.cjs'
import {createSession} from '../../workbench/session.cjs'

function assignment() {
  return {step_id:randomUUID(), attempt_id:randomUUID(), generation:1, lease_token:'fake',
    localDeadline:performance.now()+300, capability:'extract', input:{asset_ids:[]}}
}
test('相同领取键恢复、续约、同结果重传与并发唤醒防重',async () => {
  const keys=[], results=[], changes=[]
  let count=0, renewals=0
  const task=assignment()
  const runner=createExecutor({signal:new AbortController().signal,retryMs:1,update:value=>changes.push(value),
    handlers:{extract:async (_,ctx)=>{
      count++
      ctx.report(42)
      await delay(160)
      return {outcome:'succeeded'}
    },browser_submit:()=>assert.fail()},
    api:async (url,method,body,opts)=>{
      if(url.endsWith('claim')){
        keys.push(opts.key)
        if(keys.length===1) throw Error('offline')
        return task
      }
      if(url.endsWith('heartbeat')){
        renewals++
        return {...task,localDeadline:performance.now()+3000}
      }
      results.push(body)
      if(results.length===1) throw Error('offline')
      return {id:task.step_id,generation:1}
    }})
  assert.deepEqual(runner.capabilities,['extract'])
  await runner.wake()
  await Promise.all([runner.wake(),runner.wake()])
  assert.equal(count,1)
  assert.equal(renewals,1)
  assert.equal(keys.length,2)
  assert.equal(keys[0],keys[1])
  assert.equal(results.length,2)
  assert.deepEqual(results[0],results[1])
  assert.equal(results[0].attempt_id,task.attempt_id)
  assert.equal(changes.at(-1).task,'idle')
})

test('任务按服务端时间判断租期，客户端时钟偏快或偏慢都不能误判', {timeout:4000}, async t => {
  const account={member_id:'a',device_id:'d',organization_id:'org',role:'operator',display_name:'成员',
    permissions:['devicePresence','claimTask','renewTask','returnTask']}
  for (const [offset,remaining,expected] of [[-120000,60000,'idle'],[120000,-1000,'interrupted']]) {
    const serverTime=Math.floor(Date.now()/1000)*1000+offset
    const task=assignment()
    delete task.localDeadline
    task.lease_until=new Date(serverTime+remaining).toISOString()
    const done=Promise.withResolvers()
    let count=0
    const call=createSession({origin:'https://example.invalid',version:'1',
      notify:({state})=>{
        if (state?.task==='interrupted' || (state?.task==='idle' && count)) done.resolve(state.task)
      },
      handlers:{extract:async()=>{count++;return {outcome:'succeeded'}}},
      transport:async url=>{
        if(url.endsWith('/sessions')) return Response.json({account,access_token:'token',refresh_token:'refresh'})
        if(url.endsWith('/me')) return Response.json(account)
        if(url.endsWith('/heartbeat')) return Response.json({id:'d',state:'active'})
        if(url.endsWith('/claim')) return Response.json(task,{headers:{Date:new Date(serverTime).toUTCString()}})
        if(url.endsWith('/result')) return Response.json({id:task.step_id,generation:1})
        throw Error('意外请求')
      }})
    t.after(call.close)
    assert.ok((await call('login',{username:'demo',password:'password'})).ok)
    assert.equal(await done.promise,expected)
    assert.equal(count,remaining>0?1:0)
    call.close()
  }
})

test('续约代次不一致时中止，拒绝迟到结果',async () => {
  const task=assignment()
  let posted=false, aborted=false
  const runner=createExecutor({signal:new AbortController().signal,update:()=>{},
    handlers:{extract:async (_,ctx)=>{await delay(175); aborted=ctx.signal.aborted;return {outcome:'succeeded'}}},
    api:async url=>{
      if(url.endsWith('claim')) return task
      if(url.endsWith('heartbeat')) return {...task,generation:2}
      posted=true
    }})
  await runner.wake()
  assert.ok(aborted)
  assert.equal(posted,false)
})

test('分块 SSE 重连携带事件号，快照重置清空游标',async () => {
  const stop=new AbortController()
  const cursors=[]
  let snapshots=0, tasks=0
  await subscribe({signal:stop.signal,backoff:1,snapshot:()=>snapshots++,wake:()=>tasks++,update:()=>{},
    api:async (url,method,body,opts)=>{
      cursors.push(opts.cursor)
      if(cursors.length>=3) {stop.abort();throw Error('done')}
      const stream=new ReadableStream({start(controller){
        const line=cursors.length===1?'id: evt-32\nevent: device-task.available':'id:\nevent: snapshot.required'
        for(const part of [line.slice(0,6),line.slice(6),'\ndata: {}\n\n']) controller.enqueue(Buffer.from(part))
        controller.close()
      }})
      return new Response(stream,{headers:{'Content-Type':'text/event-stream'}})
    }})
  assert.deepEqual(cursors,['','evt-32',''])
  assert.equal(tasks,1)
  assert.equal(snapshots,3)
})

test('持续心跳只登记本机已注册能力，注销后停止',async () => {
  const sent=[]
  const runtime=startRuntime({user:{permissions:['devicePresence'],device_id:'d'},notify:()=>{},
    heartbeatMs:10,version:'1',api:async (_,method,body)=>{
      sent.push(body)
      return {id:'d',state:'active'}
    }})
  runtime.start()
  await delay(60)
  runtime.stop()
  const n=sent.length
  assert.ok(n>=2)
  assert.deepEqual(sent[0].capabilities,[])
  await delay(35)
  assert.equal(sent.length,n)
})

test('SSE 与批次同时失效只轮换一次，旧会话不再重连',async t=>{
  let rotations=0, streams=0
  const account={member_id:'a',device_id:'d',organization_id:'org',role:'viewer',display_name:'成员',permissions:['subscribeEvents','listBatches']}
  const call=createSession({origin:'https://example.invalid',version:'1',transport:async(url,opts)=>{
    if(url.endsWith('/sessions'))return Response.json({account,access_token:'old',refresh_token:'one'})
    if(url.endsWith('/me')) return Response.json(account)
    if(url.endsWith('/refresh')){
      rotations++
      await delay(60)
      return Response.json({account,access_token:'new',refresh_token:'two'})
    }
    if(opts.headers.Authorization==='Bearer old')return new Response(null,{status:401})
    if(url.endsWith('/events')) {streams++;return new Response('',{headers:{'content-type':'text/event-stream'}})}
    return Response.json({items:[]})
  }})
  t.after(call.close)
  await call('login',{username:'demo',password:'password'})
  assert.ok((await call('batches')).ok)
  assert.equal(rotations,1)
  assert.equal(streams,1)
})
