import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import path from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {runLocalExtraction} from '../../workbench/local-extraction.cjs'

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..')

test('本机提取桥接器下载已授权资产并返回透明候选',async()=>{
  const bytes=await readFile(path.join(root,'examples','4f162180-7fa7-42e0-bb26-02e89ae4ad25.jpg'))
  const hash=createHash('sha256').update(bytes).digest('hex')
  const server=createServer((request,response)=>{
    response.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':bytes.length})
    response.end(bytes)
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=server.address().port
  const origin=`http://127.0.0.1:${port}`
  try {
    const result=await runLocalExtraction({
      storageOrigin:origin,
      sources:[{asset_id:'11111111-1111-4111-8111-111111111111',name:'sample.jpg',size_bytes:bytes.length,sha256:hash}],
      faceMode:'front',
      api:async(request,method)=>{
        assert.equal(method,'POST')
        assert.equal(request,'/assets/11111111-1111-4111-8111-111111111111/download')
        return {asset_id:'11111111-1111-4111-8111-111111111111',download_url:origin+'/asset',expires_at:new Date(Date.now()+60000).toISOString()}
      },
      signal:new AbortController().signal,
      persist:false,
    })
    assert.ok(result.images.length>0)
    assert.ok(['candidate','review'].includes(result.status))
    assert.match(result.images[0].data_url,/^data:image\/png;base64,/)
  } finally {
    await new Promise(resolve=>server.close(resolve))
  }
})

test('本机提取候选可复用资产上传链路完成 print_art 核验',async()=>{
  const bytes=await readFile(path.join(root,'examples','4f162180-7fa7-42e0-bb26-02e89ae4ad25.jpg'))
  const sourceID='11111111-1111-4111-8111-111111111111'
  const candidateID='22222222-2222-4222-8222-222222222222'
  const hash=createHash('sha256').update(bytes).digest('hex')
  let candidateMeta
  const server=createServer((request,response)=>{
    if (request.method==='GET' && request.url==='/source') { response.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':bytes.length}); response.end(bytes); return }
    if (request.method==='PUT' && request.url==='/candidate') { request.resume(); request.on('end',()=>{response.writeHead(200);response.end()}); return }
    response.writeHead(404); response.end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const origin=`http://127.0.0.1:${server.address().port}`
  try {
    const result=await runLocalExtraction({
      storageOrigin:origin,
      sources:[{asset_id:sourceID,name:'sample.jpg',size_bytes:bytes.length,sha256:hash}],
      faceMode:'front',signal:new AbortController().signal,
      api:async(request,method,body)=>{
        if (request.startsWith('/sources?')) return {items:[]}
        if (request===`/assets/${sourceID}/download`) return {asset_id:sourceID,download_url:origin+'/source',expires_at:new Date(Date.now()+60000).toISOString()}
        if (request==='/assets/uploads') { candidateMeta={...body,id:candidateID}; return {asset_id:candidateID,method:'PUT',upload_url:origin+'/candidate',expires_at:new Date(Date.now()+60000).toISOString()} }
        if (request===`/assets/${candidateID}/complete`) return {id:candidateID,state:'ready',sha256:candidateMeta.sha256,size_bytes:candidateMeta.size_bytes,mime_type:'image/png'}
        throw new Error('unexpected '+request+' '+method)
      }
    })
    assert.ok(result.images.length>0)
    assert.equal(result.images[0].asset_id,candidateID)
  } finally { await new Promise(resolve=>server.close(resolve)) }
})
