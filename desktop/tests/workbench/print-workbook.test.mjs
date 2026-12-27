import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import xlsx from 'xlsx'
import {createSourcing} from '../../workbench/sourcing.cjs'

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-print-data-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'印花数据.xlsx')
  const assets=new Map(),source=randomUUID(),requests=[]
  async function image(background){
    const bytes=await sharp({create:{width:20,height:20,channels:3,background}}).png().toBuffer()
    const id=randomUUID()
    assets.set(id,bytes)
    return {id,state:'ready',size_bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}
  }
  const product=await image('red'),front=await image('green'),back=await image('blue')
  const face=(side,meta)=>({side,art_asset_id:meta.id,art_asset:meta})
  const approved={state:'approved',review_decision:'approve',print_code:'000123'}
  const designs=[
    {...approved,version_id:randomUUID(),origin:'extracted',source_id:randomUUID(),face_mode:'front',faces:[face('front',front)]},
    {state:'candidate',version_id:randomUUID(),origin:'generated',face_mode:'pair',faces:[face('back',back),face('front',front)]},
    {state:'approved',review_decision:'approve',origin:'uploaded',version_id:randomUUID(),face_mode:'front',faces:[face('front',front)]},
  ]
  designs[0].source_ids=[designs[0].source_id,source]
  const items=designs.map(d=>({id:d.version_id,code:d.print_code||''}))
  const options={
    signal:new AbortController().signal,storageOrigin:'https://store.invalid',allowed:()=>true,
    dialogs:{printWorkbook:async()=>file},
    async api(url){
      requests.push(url)
      if(url==='/designs')return designs
      if(url==='/designs?state=approved')return designs.filter(d=>d.state==='approved')
      if(url==='/sources/'+source)return {...product,id:source,asset_id:product.id}
      const id=url.split('/')[2]
      if(url==='/assets/'+id+'/download'&&assets.has(id))return {asset_id:id,download_url:'https://store.invalid/'+id,expires_at:new Date(Date.now()+60000)}
      throw Error('missing')
    },
    transport:async url=>new Response(assets.get(url.pathname.slice(1)))
  }
  let finish
  const command=createSourcing({...options,update({imports}){
    const task=imports.at(-1)
    if(task&&task.state!=='downloading')finish(task)
  }})
  async function run(input={action:'downloadPrints',format:'xlsx',items}){
    const done=new Promise(resolve=>{finish=resolve})
    const key=await command(input)
    return key?done:null
  }
  return {run,options,file,dir,items,designs,requests,source}
}

test('批量导出按勾选顺序嵌入来源图和正背印花，保留前导零、未编号和预留空列',async t=>{
  const {run,file,requests,source}=await fixture(t)
  const job=await run()
  assert.equal(job.state,'saved',job.error)
  assert.equal(job.progress,100)
  assert.deepEqual(requests.filter(p=>p.startsWith('/sources/')),['/sources/'+source])
  const bytes=await fs.readFile(file)
  const sheet=xlsx.read(bytes,{type:'buffer'}).Sheets['印花数据']
  assert.deepEqual(xlsx.utils.sheet_to_json(sheet,{header:1,defval:''}),[
    ['商品图','印花','编号','位置宽度','全球商品ID'],
    ['','','000123','',''],['','','','',''],['','','','','']
  ])
  const zip=xlsx.CFB.read(bytes,{type:'buffer'})
  const get=name=>xlsx.CFB.find(zip,'/'+name).content
  const draw=get('xl/drawings/drawing1.xml').toString()
  assert.match(get('xl/worksheets/sheet1.xml').toString(),/<drawing r:id="rId1"/)
  assert.equal((get('[Content_Types].xml').toString().match(/Extension="png"/gi)||[]).length,1)
  assert.deepEqual([...draw.matchAll(/<xdr:col>(\d+)<.*?<xdr:row>(\d+)</g)].map(m=>m.slice(1)),[
    ['0','1'],['1','1'],['1','2'],['1','2'],['1','3']
  ])
  for(const [i,channel] of [0,1,1,2,1].entries()){
    const pixel=await sharp(get('xl/media/image'+(i+1)+'.png')).raw().toBuffer()
    assert.equal(pixel[channel]>100,true)
  }
})

test('取消保存不请求素材，审核变化阻止错误导出，重试不覆盖已有文件',async t=>{
  const {run,file,dir,options,requests,designs}=await fixture(t)
  options.dialogs.printWorkbook=async()=>null
  assert.equal(await run(),null)
  assert.equal(requests.length,0)
  options.dialogs.printWorkbook=async()=>file
  designs[0].state='candidate'
  const failed=await run()
  assert.equal(failed.state,'failed')
  assert.match(failed.error,/审核状态/)
  assert.deepEqual(await fs.readdir(dir),[])
  designs[0].state='approved'
  await fs.writeFile(file,'旧文件')
  const retry=await run({action:'retry',id:failed.key})
  assert.match(retry.error,/已存在/)
  assert.equal(await fs.readFile(file,'utf8'),'旧文件')
})

test('缺少抠图商品来源时不生成错图表格，原图下载仍拒绝空编号',async t=>{
  const {run,dir,items,designs}=await fixture(t)
  designs[0].source_ids=[designs[0].source_id]
  assert.match((await run()).error,/商品图/)
  assert.deepEqual(await fs.readdir(dir),[])
  await assert.rejects(run({action:'downloadPrints',items}),/input/)
  await assert.rejects(run({action:'downloadPrints',format:'xlsx',items:[items[1],items[1]]}),/input/)
})

test('旧选择中的生产配对不能作为素材导出或下载',async t=>{
  const {run,designs,dir,options}=await fixture(t)
  const d=designs[1]
  Object.assign(d,{state:'approved',review_decision:'approve',print_code:'000007'})
  d.faces.forEach((f,i)=>{f.quality={paired_from_version_id:randomUUID(),paired_from_print_code:String(i+1)}})
  options.dialogs.printDirectory=async()=>dir
  const input={action:'downloadPrints',items:[{id:d.version_id,code:d.print_code}]}
  assert.match((await run({...input,format:'xlsx'})).error,/审核状态/)
  assert.match((await run(input)).error,/编号或原图异常/)
  assert.deepEqual(await fs.readdir(dir),[])
})
