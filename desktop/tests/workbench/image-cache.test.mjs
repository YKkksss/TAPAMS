import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,readdir,readFile,writeFile,rm,utimes} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createImageCache} from '../../workbench/image-cache.cjs'

const safeStorage={
  isAsyncEncryptionAvailable:async()=>true,
  getSelectedStorageBackend:()=> 'test',
  encryptStringAsync:async value=>Buffer.from(value),
  decryptStringAsync:async data=>({result:data.toString()})
}
const meta=(bytes,kind='template')=>({
  id:'sample',kind,sha256:createHash('sha256').update(bytes).digest('hex'),size_bytes:bytes.length
})

test('缓存仅复用同组织同指纹；损坏重取，清理后旧下载不得写回',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'tapams-cache-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const open=organization=>createImageCache({directory,organization,origin:'https://example.invalid',safeStorage,signal:new AbortController().signal})
  const first=Buffer.from('original-image'), changed=Buffer.from('modified-image')
  let downloads=0
  const read=(cache,bytes)=>cache.get(meta(bytes),'raw',()=>{downloads++;return bytes})
  await read(open('a'),first)
  const cache=open('a')
  assert.deepEqual(await read(cache,first),first)
  assert.equal(downloads,1)
  const root=path.join(directory,'image-cache-v1')
  const folder=path.join(root,(await readdir(root))[0])
  const filename=path.join(folder,(await readdir(folder)).find(f=>f.startsWith('template-raw-')))
  assert.ok(!(await readFile(filename)).includes(first))
  await writeFile(filename,'broken')
  assert.deepEqual(await read(cache,first),first)
  assert.equal(downloads,2)
  assert.deepEqual(await read(cache,changed),changed)
  assert.equal(downloads,3)
  const other=open('b')
  await read(other,changed)
  assert.equal(downloads,4)
  const epoch=cache.revision
  await cache.manage('clear')
  await cache.get(meta(first),'raw',()=>first,epoch)
  assert.equal((await cache.manage('stats')).count,0)
  assert.equal((await other.manage('stats')).count,1)
  await assert.rejects(cache.get(meta(first),'raw',()=>changed),/integrity/)
  assert.equal((await cache.manage('stats')).count,0)
})

test('临时素材到期清理，保留模板，非法容量不改配置',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'tapams-cache-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const open=()=>createImageCache({directory,organization:'test',origin:'https://example.invalid',safeStorage,signal:new AbortController().signal})
  const cache=open(), data=Buffer.from('image')
  for (const kind of ['source','template']) await cache.get(meta(data,kind),'raw',()=>data)
  const root=path.join(directory,'image-cache-v1')
  const folder=path.join(root,(await readdir(root))[0])
  for (const name of await readdir(folder)) if (name.includes('-raw-')) await utimes(path.join(folder,name),1,1)
  const next=open()
  await assert.rejects(next.manage('limit',0),/limit/)
  const stats=await next.manage('stats')
  assert.equal(stats.limit,5)
  assert.equal(stats.count,1)
  assert.deepEqual(await next.get(meta(data),'raw',()=>assert.fail('模板不应过期')),data)
})
