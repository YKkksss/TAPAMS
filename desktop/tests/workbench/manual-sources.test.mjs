import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createSourcing} from '../../workbench/sourcing.cjs'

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
  fail=''
  assert.equal((await run({action:'retry',id:failed.key})).state,'ready')
  assert.deepEqual(calls.at(-1),['/sources/manual/extract',{items:[row],variations:8}])
})
