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
