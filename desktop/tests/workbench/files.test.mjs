import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import {createFiles} from '../../workbench/files.cjs'

async function setup(t, options={}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-transfer-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4}))
  const source=path.join(dir,'a.png'), dest=path.join(dir,'b.png')
  const bytes=await sharp({create:{width:8,height:8,channels:3,background:'#abc'}}).png().toBuffer()
  await fs.writeFile(source,bytes)
  const asset=randomUUID()
  const storageOrigin=options.storageOrigin || 'https://storage.invalid'
  const states=[],keys=[]
  const model={origin:options.remoteOrigin || storageOrigin,calls:0}
  const transfer=createFiles({
    signal:new AbortController().signal,storageOrigin,
    dialogs:{open:async()=>source,save:async()=>dest},update:({file})=>states.push(file),
    api:async (url,method,body,options)=>{
      const expires_at=new Date(Date.now()+60000).toISOString()
      if(url.endsWith('uploads')) {
        keys.push(options.key)
        model.meta=body
        return {asset_id:asset,method:'PUT',upload_url:model.origin+'/private?signature=fake',expires_at}
      }
      if(url.endsWith('download')) return {asset_id:asset,download_url:model.origin+'/private',expires_at}
      return {...model.meta,state:url.endsWith('complete')?'ready':'pending',id:asset}
    },
    transport:async (_,options)=>{
      model.calls++
      if(model.wait){
        model.wait()
        return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}))
      }
      return new Response(options.method==='PUT' ? null:Buffer.alloc(bytes.length))
    }
  })
  return {transfer,model,states,keys,dest,source}
}
test('取消传输后重试使用同一幂等键，页面消息不包含路径或签名',async t=>{
  const {transfer,model,states,keys}=await setup(t)
  const started=new Promise(resolve=>{model.wait=resolve})
  const first=transfer('choose')
  await started
  await transfer('cancel')
  await first
  assert.equal(states.at(-1).state,'cancelled')
  model.wait=null
  await transfer('retry')
  assert.equal(states.at(-1).state,'ready')
  assert.equal(keys.length,2)
  assert.equal(keys[0],keys[1])
  assert.doesNotMatch(JSON.stringify(states),/signature|storage.invalid|tapams-transfer/)
})
test('非配置的存储地址不发送图片',async t=>{
  const {transfer,model,states}=await setup(t)
  model.origin='https://other.invalid'
  await transfer('choose')
  assert.equal(model.calls,0)
  assert.equal(states.at(-1).error,'integrity')
})
test('服务器签发兼容地址时仍可下载图片',async t=>{
  const {transfer,model,states}=await setup(t,{storageOrigin:'http://107.151.245.182:19000',remoteOrigin:'http://191.40.41.139:19000'})
  await transfer('choose')
  assert.equal(model.calls,1)
  assert.equal(states.at(-1).state,'ready')
})
test('雨云桶域名可直传图片',async t=>{
  const origin='https://tapams-assets.cn-nb2.rains3.com'
  const {transfer,model,states}=await setup(t,{storageOrigin:origin,remoteOrigin:origin})
  await transfer('choose')
  assert.equal(model.calls,1)
  assert.equal(states.at(-1).state,'ready')
})
test('下载内容大小相同但校验失败，不生成文件',async t=>{
  const {transfer,states,dest}=await setup(t)
  await transfer('choose')
  await transfer('download')
  assert.equal(states.at(-1).error,'integrity')
  await assert.rejects(fs.stat(dest),{code:'ENOENT'})
})
test('模板目录导入复用同一套私有资产完整上传流程',async t=>{
  const {transfer,source,states}=await setup(t)
  const result=await transfer.uploadPath(source,'template')
  assert.equal(result.state,'ready')
  assert.equal(result.id,states.at(-1).id)
  assert.equal(states.at(-1).state,'ready')
})
test('AVIF 图片上传前转换为 PNG',async t=>{
  const {transfer,model,source,states}=await setup(t)
  const png=await sharp({create:{width:8,height:8,channels:3,background:'#abc'}}).png().toBuffer()
  await fs.writeFile(source,await sharp(png).avif().toBuffer())
  const result=await transfer.uploadPath(source,'source')
  assert.equal(result.state,'ready')
  assert.equal(model.meta.mime_type,'image/png')
  assert.equal(states.at(-1).state,'ready')
})
test('24 位 BMP 图片上传前转换为 PNG',async t=>{
  const {transfer,model,source,states}=await setup(t)
  const width=2, height=2, rowSize=8, pixelOffset=54
  const bmp=Buffer.alloc(pixelOffset+rowSize*height)
  bmp.write('BM',0,'ascii'); bmp.writeUInt32LE(bmp.length,2); bmp.writeUInt32LE(pixelOffset,10)
  bmp.writeUInt32LE(40,14); bmp.writeInt32LE(width,18); bmp.writeInt32LE(height,22)
  bmp.writeUInt16LE(1,26); bmp.writeUInt16LE(24,28); bmp.writeUInt32LE(0,30)
  for(let offset=pixelOffset;offset<bmp.length;offset+=3){bmp[offset]=0x40;bmp[offset+1]=0x80;bmp[offset+2]=0xc0}
  await fs.writeFile(source,bmp)
  const result=await transfer.uploadPath(source,'source')
  assert.equal(result.state,'ready')
  assert.equal(model.meta.mime_type,'image/png')
  assert.equal(states.at(-1).state,'ready')
})
