import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createSourcing} from '../../workbench/sourcing.cjs'
import {createFiles} from '../../workbench/files.cjs'
import {createManualUploader} from '../../workbench/manual-upload.cjs'

async function sample(t){
  const dir=await mkdtemp(join(tmpdir(),'manual-retry-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'样衣.png')
  await writeFile(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  return file
}

test('直传断线后先核验，已收到则不重传，未收到则沿用同一凭证请求键',async t=>{
  const path=await sample(t)
  for(const received of [true,false]){
    const job={key:randomUUID(),manual:true,path},asset=randomUUID()
    const storageOrigin='https://storage.invalid',calls=[],notes=[],keys=[]
    let meta,puts=0,finished=0
    const transfer=createFiles({
      storageOrigin,update:()=>{},
      source:{job,phase:value=>{job.phase=value},exists:async()=>false,complete:async()=>{finished++}},
      transport:async()=>{
        calls.push('PUT')
        if(++puts===1)throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}})
        return new Response(null)
      },
      api:async(url,method,body,options)=>{
        if(url==='/assets/uploads'){
          meta=body
          keys.push(options.key)
          return {method:'PUT',asset_id:asset,upload_url:storageOrigin+'/image',expires_at:new Date(Date.now()+60000).toISOString()}
        }
        if(method==='GET'){calls.push('GET');return {state:'pending'}}
        calls.push('核验')
        if(!received&&puts===1)throw Object.assign(Error('integrity'),{code:'ASSET_INTEGRITY_FAILED'})
        return {...meta,state:'ready',id:asset}
      }
    })
    await createManualUploader()(job,transfer,new AbortController().signal,()=>notes.push(job.manualNote))
    assert.deepEqual(calls,received?['PUT','GET','核验']:['PUT','GET','核验','PUT','核验'])
    assert.deepEqual(keys,received?[job.key]:[job.key,job.key])
    assert.equal(finished,1)
    assert.match(notes[0],/连接中断.*1 秒.*1\/3/)
  }
})

test('网络重试三次后继续下一张，间隔一秒，按批次重试仅恢复失败图片及原裂变设置',{timeout:22000},async t=>{
  const file=await sample(t),row={id:randomUUID(),revision:1}
  const signal=new AbortController().signal
  const attempts=[],plans=[],notes=new Set()
  let notify,cancelKey,failedAt
  const waitForBatch=()=>new Promise(resolve=>{notify=resolve})
  const command=createSourcing({
    signal,allowed:()=>true,
    update:({imports})=>{
      for(const job of imports)if(job.manualNote)notes.add(job.manualNote)
      if(!failedAt&&imports[0]?.state==='failed')failedAt=performance.now()
      if(imports.length===3&&imports.every(j=>['ready','cancelled','failed'].includes(j.state)))notify(imports)
      if(imports[2]?.state==='queued')cancelKey=imports[2].key
    },
    api:async(path,method,body)=>{
      if(path.startsWith('/sources?')){
        attempts.push(performance.now())
        if(attempts.length<=4)throw new TypeError('fetch failed')
        return {items:[row]}
      }
      if(path==='/sources/manual/extract')plans.push(body.variations)
      return {changed:1}
    }
  })
  const first=waitForBatch()
  const group=await command({action:'drop',manual:true,plan:{mode:'variation',variations:7},files:[file,file,file]})
  await command({action:'cancel',id:cancelKey})
  const jobs=await first
  assert.deepEqual(jobs.map(j=>j.state),['failed','ready','cancelled'])
  assert.match(jobs[0].error,/查询重复图片失败.*3 次.*网络请求失败/)
  assert.deepEqual([...notes].map(note=>note.match(/(\d+) 秒/)[1]),['1','2','4'])
  assert.equal(attempts.length,5)
  assert.ok(attempts[4]-failedAt>=990)
  assert.deepEqual(plans,[7])
  assert.deepEqual(await command({action:'manual',op:'retryFailed',group:randomUUID()}),{changed:0})
  const second=waitForBatch()
  assert.deepEqual(await command({action:'manual',op:'retryFailed',group}),{changed:1})
  assert.deepEqual(await command({action:'manual',op:'retryFailed',group}),{changed:0})
  assert.deepEqual((await second).map(j=>j.state),['ready','ready','cancelled'])
  assert.deepEqual(plans,[7,7])
})

test('取消可中断退避，权限、限流及 AI 任务回执异常不自动重发',async()=>{
  for(const [phase,status] of [['登记抠图任务',503],['上传原图到对象存储',403],['上传原图到对象存储',429],['上传原图到对象存储',502]]){
    const controller=new AbortController(),job={}
    let attempts=0
    await assert.rejects(createManualUploader()(job,async()=>{
      job.phase=phase
      job.aiRequested=phase==='登记抠图任务'
      attempts++
      throw Object.assign(Error('transfer'),{status})
    },controller.signal,()=>controller.abort()))
    assert.equal(attempts,1)
    assert.equal(controller.signal.aborted,status===502)
    assert.equal(job.manualNote,undefined)
  }
})

test('同图重复上传只登记选品来源，不自动确认印花或提取',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'manual-source-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'白色.png')
  await writeFile(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  const row={id:randomUUID(),revision:1,category:'print'}
  const calls=[]
  let done
  const finished=new Promise(resolve=>{done=resolve})
  const command=createSourcing({
    signal:new AbortController().signal,allowed:()=>true,dialogs:{multiple:async()=>[file,file]},
    update:state=>{if(state.sourceTick===2||state.imports.some(job=>job.state==='failed'))done(state.imports)},
    api:async(path,method,body)=>{
      if(path.startsWith('/sources?sha256='))return {items:[row]}
      calls.push([path,method,body])
      return {changed:calls.length===1?1:0}
    }
  })
  const group=await command({action:'choose',manual:true})
  const jobs=await finished
  assert.deepEqual(jobs.map(job=>job.state),['ready','duplicate'])
  assert.ok(jobs.every(job=>job.manualGroup===group&&!job.printGroup))
  assert.deepEqual(calls,Array(2).fill(['/sources/manual','POST',{items:[{id:row.id,revision:1}]}]))
})

test('自主上传批量操作限制、权限与再次提取确认',async()=>{
  const calls=[]
  const command=createSourcing({
    signal:new AbortController().signal,allowed:key=>key==='confirmSources',
    api:async(...args)=>calls.push(args),update:()=>{}
  })
  const item={id:randomUUID(),revision:1}
  await assert.rejects(command({action:'manual',op:'remove',items:[item]}),/denied/)
  await assert.rejects(command({action:'manual',op:'extract',items:Array(21).fill(item)}),/input/)
  await command({action:'manual',op:'extract',items:[item],allow_duplicate:true})
  assert.deepEqual(calls,[['/sources/manual/extract','POST',{items:[item],allow_duplicate:true}]])
})

test('上传计划逐图登记，跳过已处理图片，登记失败可保留计划重试',{timeout:10000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'manual-plan-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'样衣.png')
  await writeFile(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  const row={id:randomUUID(),revision:1}
  const calls=[]
  let resolve,fail='',permitted=false
  const command=createSourcing({
    signal:new AbortController().signal,allowed:key=>key!=='confirmSources'||permitted,
    update:({imports})=>{
      const job=imports.at(-1)
      if(['ready','failed','duplicate'].includes(job?.state))resolve(job)
    },
    api:async(path,method,body)=>{
      if(path.startsWith('/sources?sha256='))return {items:[row]}
      calls.push([path,body])
      if(path==='/sources/manual/extract'&&fail)throw Object.assign(Error(fail),{code:fail})
      return {changed:1}
    }
  })
  const drop=plan=>({action:'drop',manual:true,files:[file],plan})
  const run=async input=>{
    const done=new Promise(r=>{resolve=r})
    await command(input)
    return done
  }
  await assert.rejects(command(drop({mode:'extract'})),/denied/)
  permitted=true
  await assert.rejects(command(drop({mode:'variation',variations:11})),/input/)
  assert.equal((await run(drop({mode:'upload'}))).state,'ready')
  assert.deepEqual(calls,[['/sources/manual',{items:[row]}]])
  assert.equal((await run(drop({mode:'extract'}))).state,'ready')
  assert.deepEqual(calls.at(-1),['/sources/manual/extract',{items:[row],variations:0}])
  for(fail of ['EXTRACTION_IN_PROGRESS','EXTRACTION_ALREADY_SUCCEEDED']){
    assert.equal((await run(drop({mode:'variation',variations:5}))).manualSkipped,true)
  }
  fail='offline'
  const failed=await run(drop({mode:'variation',variations:8}))
  assert.equal(failed.state,'failed')
  assert.match(failed.error,/原图已上传，抠图登记结果待核对/)
  assert.equal(calls.filter(([,body])=>body.variations===8).length,1)
  fail=''
  assert.equal((await run({action:'retry',id:failed.key})).state,'ready')
  assert.deepEqual(calls.at(-1),['/sources/manual/extract',{items:[row],variations:8}])
})
