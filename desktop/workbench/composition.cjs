const {randomUUID}=require('node:crypto')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {createFiles}=require('./files.cjs')
const {uuid}=require('./executor.cjs')

const clamp=(v,a,b)=>Math.max(a,Math.min(v,b))
const box=v=>v && [v.x,v.y,v.width,v.height].every(Number.isFinite) && v.width>0 && v.height>0 && v.x>=0 && v.y>=0 && v.x+v.width<=1.001 && v.y+v.height<=1.001
function imageExtension(data){
 if(data?.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'png'
 if(data?.subarray(0,2).equals(Buffer.from('ffd8','hex')))return 'jpg'
 if(data?.subarray(0,4).toString('ascii')==='RIFF'&&data.subarray(8,12).toString('ascii')==='WEBP')return 'webp'
 return 'bin'
}
function layout(slot,face,adjust,adjustments=[],color=''){
 const raw=slot.regions?.placements||slot.regions
 const regions=Array.isArray(raw)?raw:[]
 return regions.map((region,regionIndex)=>{
  if(region?.side!==face.side)return null
  const base=region?.placement||region
  if(!box(base))return null
   // 新建组合时会把模板默认区域同步到编辑器，但默认值不能屏蔽整体微调。
   // 只有用户明确改过的区域（或历史稿件中没有 source 标记的区域）才算逐区覆盖。
   const override=adjustments.find(item=>item&&(item.source!=='default')&&(item.region_index==null||item.region_index===regionIndex)&&item.slot_key===slot.slot_key&&item.side===face.side&&(!item.color_code||item.color_code===color)&&box(item.placement))
   const from=override?.placement||(adjust.original&&box(face.placement)?face.placement:base)
   const size=override?1:adjust.scale/100
  const width=clamp(from.width*size,.01,1),height=clamp(from.height*size,.01,1)
   return {x:clamp(from.x+from.width/2+(override?0:adjust.x/100),width/2,1-width/2),
    y:clamp(from.y+from.height/2+(override?0:adjust.y/100),height/2,1-height/2),width,height,
    angle:(override?.placement.rotation_deg??base.rotation_deg??0),side:face.side,original:from!==base,
    adjustment:override?{original:false,x:0,y:0,scale:100,placement:{...override.placement}}:{original:!!adjust.original,x:adjust.x,y:adjust.y,scale:adjust.scale}}
 }).filter(Boolean)
}
function plan(template,design,colors,adjust,adjustments=[]){
 if(!design.print_code||design.state!=='approved'||!/^\d+$/.test(design.print_code)||!design.faces.length)throw Error('approval')
 const images=[]
 for(const slot of template.slots){
 if(slot.color_code&&!colors.includes(slot.color_code))continue
  if(slot.processing==='original'){
   const faces=slot.side==='pair'?design.faces:[design.faces.find(item=>slot.side==='front'||slot.side==='back'?item.side===slot.side:true)||design.faces[0]]
   const keys=slot.color_code?[slot.color_code]:slot.kind==='sku'?colors:['']
   for(const face of faces){
    const transform={x:.5,y:.5,width:1,height:1,angle:0,side:face?.side||'front',original:true,adjustment:{original:true,x:0,y:0,scale:100}}
    for(const color of keys)images.push({slot,face,transforms:[],transform,kind:slot.kind,color,original:true})
   }
   continue
  }
 for(const face of design.faces){
 const keys=slot.color_code?[slot.color_code]:slot.kind==='sku'?colors:['']
 for(const color of keys){
 const transforms=layout(slot,face,adjust,adjustments,color)
 if(!transforms.length)continue
 images.push({slot,face,transforms,transform:{...transforms[0],placements:transforms},kind:slot.kind,color})
 }
 }
 }
 for(const color of colors)for(const face of design.faces){
 if(images.some(i=>i.kind==='sku'&&i.color===color&&i.face.side===face.side))continue
 // 没有指定颜色的主图/通用模板图可以复用同面可印区，不能因为缺少某个颜色的 SKU 图就误报覆盖缺失。
 const match=images.find(i=>i.color===color&&i.face.side===face.side)||
  images.find(i=>!i.color&&i.face.side===face.side)
  if(!match){const error=Error('coverage');error.missing=[`${color} / ${face.side}`];throw error}
 images.push({...match,kind:'sku',color,transform:{...match.transform,fallback:true},transforms:match.transforms.map(transform=>({...transform,fallback:true}))})
 }
 for(const kind of ['main','detail'])if(!images.some(i=>i.kind===kind)){
 for(const face of design.faces){
 const source=images.find(i=>i.kind==='sku'&&i.face.side===face.side)
 images.push({...source,kind,transform:{...source.transform,fallback:true},transforms:source.transforms.map(transform=>({...transform,fallback:true}))})
 }
 }
 // 同一图位的正背印花一次合成，不能把两个半成品当成两张成品。
 for(const item of images.slice()){
  if(item.original||item.face.side!=='front')continue
  const back=images.find(i=>i.face.side==='back'&&i.slot===item.slot&&i.kind===item.kind&&i.color===item.color)
  if(!back)continue
  item.transforms=[...item.transforms,...back.transforms]
  item.transform={...item.transform,placements:item.transforms}
  item.back=back.face
  images.splice(images.indexOf(back),1)
 }
 if(images.length>300)throw Error('limit')
 return images
}
function checkOutput(kind,width,height,bytes,dpi){
 if(!['main','detail','sku'].includes(kind)||!(width>0&&height>0)||kind!=='detail'&&(width!==1000||height!==1000))throw Error('dimensions')
 if(!(bytes>0&&bytes<2000000))throw Error('size')
 if(!(dpi>=72&&dpi<=150))throw Error('density')
}
async function render(base,art,t,kind='main'){
 const sharp=require('sharp')
 const settings={limitInputPixels:32000000}
 const original=sharp(base,settings).rotate()
 const source=kind==='detail'?original.resize({width:1500,withoutEnlargement:true}):original.resize(1000,1000,{fit:'contain',background:'#fff'})
 const {data:bg,info:{width,height}}=await source.flatten({background:'#fff'}).png().toBuffer({resolveWithObject:true})
 const transforms=Array.isArray(t)?t:[t]
 const layers=[]
 for(const transform of transforms){
  if(!art)break
  const resized=await sharp(art[transform.side]||art,settings).resize(Math.max(1,Math.round(transform.width*width)),Math.max(1,Math.round(transform.height*height)),{fit:'inside'}).png().toBuffer()
  const {data,info}=await sharp(resized).rotate(transform.angle,{background:'#00000000'}).png().toBuffer({resolveWithObject:true})
  if(info.width>width||info.height>height)throw Error('bounds')
  layers.push({input:data,left:clamp(Math.round(width*transform.x-info.width/2),0,width-info.width),top:clamp(Math.round(height*transform.y-info.height/2),0,height-info.height)})
 }
 const jpeg=await sharp(bg).composite(layers).jpeg({quality:91}).toBuffer()
 // 统一写入 JFIF 英寸密度，保留 JPEG 像素和色彩。
 const header=Buffer.from('ffe000104a46494600010101006000600000','hex')
 const offset=jpeg.subarray(2,11).equals(header.subarray(0,9))?20:2
 const result=Buffer.concat([jpeg.subarray(0,2),header,jpeg.subarray(offset)])
 checkOutput(kind,width,height,result.length,96)
 return result
}

async function exportDraft(folder,draft,read,{signal,onProgress=()=>{}}={}){
 const xlsx=require('xlsx')
 const destination=await fs.mkdtemp(path.join(folder,'POD-'+draft.id.slice(0,8)+'-'))
 try{
 const rows=[]
 onProgress(5)
 const images=[...draft.images].sort((a,b)=>Number(b.asset_id===draft.cover)-Number(a.asset_id===draft.cover))
 for(const [i,item] of images.entries()){
  signal?.throwIfAborted()
 const file=item.kind+'-'+(i+1)+'.jpg'
 await fs.writeFile(path.join(destination,file),await read(item.asset_id),{flag:'wx'})
  rows.push({文件:file,类型:item.kind,颜色:item.color_code,面别:item.transform.side,区域数:Array.isArray(item.transform.placements)?item.transform.placements.length:1})
  onProgress(5+Math.round(((i+1)/Math.max(draft.images.length,1))*70))
 }
 const detailAssets=Array.isArray(draft.product_detail?.asset_ids)?draft.product_detail.asset_ids.filter(id=>uuid.test(id)):[]
 const detailRows=[]
 for(const [i,id] of detailAssets.entries()){
  signal?.throwIfAborted()
  const data=await read(id)
  const file='detail-'+(i+1)+'.'+imageExtension(data)
  const output=rows.some(row=>row.文件===file)?'material-'+file:file
  await fs.writeFile(path.join(destination,output),data,{flag:'wx'})
  detailRows.push({文件:output,类型:'商品详情素材',颜色:'',面别:''})
  onProgress(78+Math.round(((i+1)/Math.max(detailAssets.length,1))*10))
 }
 signal?.throwIfAborted()
 const book=xlsx.utils.book_new()
 xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet(draft.skus.map(v=>({稿号:draft.id,修订:draft.revision||1,重量克:draft.weight_g??draft.base.style.weight_g,类目:draft.settings?.category_id??draft.base.style.category_id,商品:draft.base.name,泰语标题:draft.title_th,描述:draft.description_th,颜色:v.color_code,尺码:v.size_code,SKU:v.sku,价格:draft.overrides?.[v.sku]?.price||draft.base.style.price,库存:draft.overrides?.[v.sku]?.stock??draft.settings?.attributes?.miaoshou_metadata?.stock??draft.base.style.attributes?.miaoshou_metadata?.stock,币种:draft.base.style.currency}))),'SKU')
 xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet([...rows,...detailRows]),'图片')
 xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet([
  {项目:'详情标题',内容:draft.product_detail?.title||''},
  {项目:'详情描述',内容:draft.product_detail?.description||''},
  ...(draft.size_chart?.rows||[]).map(row=>({项目:'尺码 '+(row.size||''),胸围:row.chest||'',衣长:row.length||''})),
 ]),'详情尺码')
 await fs.writeFile(path.join(destination,'product.xlsx'),xlsx.write(book,{type:'buffer',bookType:'xlsx'}))
 onProgress(92)
 signal?.throwIfAborted()
 await fs.writeFile(path.join(destination,'draft.json'),JSON.stringify({...draft,files:rows},null,2))
 onProgress(100)
 }catch(e){await fs.rm(destination,{recursive:true,force:true});throw e}
}

function createComposition(options,jobs,publish){
 const {api,signal,dialogs,allowed,disk}=options
 let running=false
 const recovery=options.recovery
 if(recovery&&allowed('confirmSources')&&allowed('assetRead')){
  jobs.push(...recovery.restore())
  if(jobs.length)publish()
 }
 function checkpoint(task){
  if(!recovery)return
  try{recovery.save(task)}
  catch{task.error='本机恢复记录不可用，请勿退出工作台'}
 }
 async function read(id,abort){
 if(!uuid.test(id))throw Error('invalid')
 const meta=await api('/assets/'+id,'GET',undefined,{signal:abort})
 if(meta.id!==id||meta.state!=='ready'||!['template','print_art','source','main','sku','detail'].includes(meta.kind))throw Error('invalid')
 const receive=createFiles({...options,source:{preview:true,job:{id,meta}}})
 return disk?disk.get(meta,'raw',()=>receive(abort),disk.revision):receive(abort)
 }
 async function renderItem(item,abort){
  const base=await read(item.slot.base_asset_id,abort)
  let art=item.original?null:await read(item.face.art_asset_id,abort)
  if(item.back)art={front:art,back:await read(item.back.art_asset_id,abort)}
  return render(base,art,item.transforms||item.transform,item.kind)
 }
 async function save(data,kind,abort){
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-compose-'))
 try{
 const file=path.join(tmp,'image.jpg')
 await fs.writeFile(file,data)
 const job={path:file,assetKind:kind,key:'compose-'+randomUUID()}
 await createFiles({...options,update:()=>{},source:{job,exists:async()=>false,complete:async()=>{}}})(abort)
 if(!job.ready)throw Error('upload')
 return job.id
 }finally{await fs.rm(tmp,{recursive:true,force:true})}
 }
 async function drain(){
 if(running)return
 running=true
 try{
 while(!signal.aborted){
 const task=jobs.find(j=>j.kind==='compose'&&j.state==='composing'&&!j.controller)
 if(!task)break
 task.controller=new AbortController()
 const stop=AbortSignal.any([signal,task.controller.signal])
 try{
 const {draft,items}=task
 for(let i=draft.images.length;i<items.length;i++){
 stop.throwIfAborted()
 const item=items[i]
 const data=await renderItem(item,stop)
 stop.throwIfAborted()
 const asset_id=await save(data,item.kind,stop)
 draft.images.push({slot_id:item.slot.id,asset_id,kind:item.kind,color_code:item.color,transform:{...item.transform,size_chart:item.kind==='detail'&&item.slot.base_asset_id===draft.size_chart?.asset_id}})
 task.progress=Math.floor(draft.images.length*95/items.length)
 checkpoint(task)
 publish()
 }
 stop.throwIfAborted()
 if(!draft.title_th?.trim()&&Object.hasOwn(draft,'title_th')){
   if(!task.titleRequest&&options.titleProvider){
     task.titleRequest={id:draft.id,version:[draft.style_version_id,draft.template_version_id,draft.version_id].join(':'),status:'pending'}
     checkpoint(task)
     try{
       const result=await options.titleProvider({...task.titleRequest,code:draft.print_code},stop)
       const titles=result?.titles
       if(!Array.isArray(titles)||titles.length!==3||!titles.every(t=>typeof t==='string'))throw Error('invalid')
       const valid=titles.find(t=>/[ก-ฮ]/u.test(t)&&!/[<>\d\p{Script=Han}]|https?:|ฟรี|แท้|ดีที่สุด|กันน้ำ|ผ้าฝ้าย|คอตตอน|ลดราคา|รับประกัน|nike|adidas/iu.test(t)&&Array.from(t.trim()).length>=25&&Array.from(t+' '+draft.print_code).length<=255)
       if(!valid)throw Error('invalid')
       draft.title_th=valid.trim()+' '+draft.print_code
       task.titleRequest.status='ready'
       task.titleRequest.usage=result.usage
     }catch{task.titleRequest.status='unavailable'}
     checkpoint(task)
   }
   stop.throwIfAborted()
   if(!draft.title_th?.trim()){
     task.state='needsTitle';task.error='图片已就绪，请在组合贴图补充泰语标题'
     checkpoint(task)
     continue
   }
 }
 task.state='savingDraft';publish()
 await api('/publication-drafts','POST',draft)
 task.state='saved';task.progress=100
 checkpoint(task)
 delete task.items;delete task.draft
 }catch(e){
 task.state=stop.aborted?'cancelled':'failed'
 task.error=stop.aborted?'':e.message==='size'?'成品图须小于 2 MB，请调整底图':e.message==='dimensions'?'展示和选色图须为 1000 × 1000 像素':e.message==='bounds'?'贴图超出画布，请缩小':e.message==='conflict'?'稿件版本或图片规格不一致':'合成、上传或保存失败，重试将复用已上传图片'
 }finally{delete task.controller;publish()}
 }
 }finally{running=false}
 }
 async function runExport(task){
  if(task.controller)return
  task.controller=new AbortController()
  const stop=AbortSignal.any([signal,task.controller.signal])
  try{
   await exportDraft(task.folder,task.draft,id=>read(id,stop),{signal:stop,onProgress:progress=>{task.progress=progress;publish()}})
   task.state='saved';task.progress=100
   delete task.folder;delete task.draft
  }catch(e){
   task.state=stop.aborted?'cancelled':'failed'
   task.error=stop.aborted?'用户取消导出':(e?.message||'导出资料包失败')
  }finally{delete task.controller;publish()}
 }
 return async input=>{
 if(!allowed('listCatalog')||!allowed('assetRead')||!allowed('assetDownload'))throw Error('denied')
 if(input.op==='list'){
  const params=new URLSearchParams()
  if(uuid.test(input.id))params.set('id',input.id)
  for(const key of ['revision','limit','offset'])if(Number.isSafeInteger(input[key]))params.set(key,String(input[key]))
  return api('/publication-drafts'+(params.size?'?'+params:''))
 }
 if(input.op==='rerender'){
  if(!allowed('confirmSources')||!allowed('assetUpload')||!allowed('assetComplete')||!uuid.test(input.id))throw Error('denied')
  const {index,adjust}=input
  if(!Number.isSafeInteger(index)||![adjust?.scale,adjust?.x,adjust?.y].every(Number.isFinite)||adjust.scale<10||adjust.scale>200||Math.abs(adjust.x)>50||Math.abs(adjust.y)>50)throw Error('invalid')
  const [draft]=await api('/publication-drafts?id='+input.id)
  const old=draft?.images?.[index]
  if(!old||draft.id!==input.id||draft.revision!==input.revision||old.transform.size_chart)throw Error('conflict')
  const style=draft.base.style
  if(!uuid.test(style.style_id))throw Error('invalid')
  const templates=await api('/styles/'+style.style_id+'/templates')
  const slot=templates.find(t=>t.template_version_id===draft.template_version_id)?.slots.find(s=>s.id===old.slot_id)
  const designs=await api('/designs?state=approved')
  const design=designs.find(d=>d.version_id===draft.version_id&&d.print_code===draft.print_code&&['uploaded','generated'].includes(d.origin))
  if(!design||!slot||slot.processing==='original'||style.attributes?.product_materials?.some(m=>m.asset_id===slot.base_asset_id&&m.processing==='original'))throw Error('invalid')
  const transforms=design.faces.flatMap(face=>layout(slot,face,{...adjust,original:false},[],old.color_code))
  if(!transforms.length)throw Error('bounds')
  const art={}
  for(const face of design.faces)if(transforms.some(t=>t.side===face.side))art[face.side]=await read(face.art_asset_id,signal)
  const data=await render(await read(slot.base_asset_id,signal),art,transforms,old.kind)
  const asset_id=await save(data,old.kind,signal)
  return {...old,asset_id,transform:{...transforms[0],placements:transforms}}
 }
 if(input.op==='completeTitle'){
   const task=jobs.find(j=>j.kind==='compose'&&j.key===input.id&&j.state==='needsTitle')
   if(!allowed('confirmSources')||!task||task.controller)throw Error('denied')
   const title=String(input.title||'').trim()
   if(!/[ก-ฮ]/u.test(title)||Array.from(title).length<25||Array.from(title).length>255)throw Error('invalid')
   task.draft.title_th=title
   task.error='';task.state='composing'
   checkpoint(task);publish();void drain()
   return true
 }
 if(input.op==='collectOne'){
  const t=input.target
  if(!allowed('authorizeSubmission')||!allowed('confirmSources'))throw Error('denied')
  if(input.confirm!==true||!uuid.test(t?.draft_id)||!uuid.test(t?.shop_id)||!Number.isInteger(t.revision)||t.revision<1||
     !/^[0-9a-f]{64}$/.test(t.expected_digest)||t.stock!==undefined&&t.stock!==0)throw Error('invalid')
  const {draft_id,shop_id,revision,price,stock,expected_digest}=t
  return api('/publication-drafts/collect-one','POST',{target:{draft_id,shop_id,revision,price,stock,expected_digest},confirm:true})
 }
 if(input.op==='preflight'){
  if(!allowed('confirmSources'))throw Error('denied')
  return api('/publication-drafts/preflight','POST',{targets:input.targets})
 }
 if(input.op==='revision'){
  if(!allowed('confirmSources'))throw Error('denied')
  return api('/publication-drafts/revisions','POST',input.revision)
 }
 if(input.op==='export'){
 if(!uuid.test(input.id))throw Error('invalid')
 const draft=(await api('/publication-drafts?id='+input.id)).find(d=>d.id===input.id)
 if(!draft)throw Error('invalid')
 const folder=await dialogs.draftDirectory()
 if(!folder)return null
  const task={key:'export-'+randomUUID(),name:'导出资料包 · '+(draft.base?.name||draft.id.slice(0,8)),state:'exporting',progress:1,kind:'export',folder,draft}
  jobs.push(task);publish();void runExport(task)
 return true
 }
 if(input.op==='retry'||input.op==='cancel'){
 const task=jobs.find(j=>['compose','export'].includes(j.kind)&&j.key===input.id)
 if(!task)return
 if(task.kind==='export'){
  if(input.op==='cancel'&&['exporting'].includes(task.state)){
   if(task.controller)task.controller.abort();else task.state='cancelled'
  }else if(input.op==='retry'&&['failed','cancelled'].includes(task.state)){
   task.state='exporting';task.progress=0;task.error='';void runExport(task)
  }
  publish();return
 }
   if(!allowed('confirmSources')||!allowed('assetUpload')||!allowed('assetComplete'))throw Error('denied')
 if(input.op==='cancel'&&task.state==='composing'){
 if(task.controller)task.controller.abort()
 else task.state='cancelled'
 }else if(input.op==='retry'&&['failed','cancelled'].includes(task.state)){
 task.state='composing';task.error=''
 }
 publish();void drain();return
 }
 const {style,colors,pairs,adjust}=input
 if(!uuid.test(style)||!colors?.length||!pairs?.length||pairs.length>100||![adjust.scale,adjust.x,adjust.y].every(Number.isFinite))throw Error('invalid')
 const templates=await api('/styles/'+style+'/templates')
 const designs=await api('/designs?state=approved')
 const batch=[]
 for(const pair of pairs){
 const design=designs.find(d=>d.version_id===pair.design)
 let template=templates.find(t=>t.template_version_id===pair.template)
 if(!design||!template)throw Error('invalid')
 if(design.origin&&!['uploaded','generated'].includes(design.origin))throw Error('denied')
 const materials=new Map((input.materials||[]).map(m=>[m.asset_id,m]))
 template={...template,slots:template.slots.map(slot=>{
   const material=materials.get(slot.base_asset_id)
   return {...slot,processing:material?.processing||slot.processing||(slot.kind==='detail'?'original':'print'),side:material?.side||slot.side}
 })}
 let items
   try{items=plan(template,design,colors,pair.adjust||adjust,pair.adjustments||input.adjustments||[])}catch(error){return {error:'coverage',missing:Array.isArray(error?.missing)?error.missing:[]}}
 if(input.op==='preview'){
 const item=items.find(i=>i.color===input.color&&(i.face.side===input.side||i.back?.side===input.side))||items[0]
 const data=await renderItem(item,signal)
 return {url:'data:image/jpeg;base64,'+data.toString('base64'),count:items.length,original:item.transform.original,fallback:items.some(i=>i.transform.fallback)}
 }
 if(input.op!=='create')throw Error('invalid')
 const productDetail=input.product_detail&&typeof input.product_detail==='object'&&!Array.isArray(input.product_detail)?{
  title:typeof input.product_detail.title==='string'?input.product_detail.title.trim():'',
  description:typeof input.product_detail.description==='string'?input.product_detail.description.trim():'',
  asset_ids:Array.isArray(input.product_detail.asset_ids)?input.product_detail.asset_ids.filter(id=>uuid.test(id)):[],
 }:undefined
 const sizeChart=input.size_chart&&typeof input.size_chart==='object'&&!Array.isArray(input.size_chart)?{
  asset_id:uuid.test(input.size_chart.asset_id)?input.size_chart.asset_id:undefined,
  rows:Array.isArray(input.size_chart.rows)?input.size_chart.rows.filter(row=>row&&typeof row==='object').map(row=>({size:String(row.size||''),chest:String(row.chest||''),length:String(row.length||'')})).filter(row=>row.size):[],
 }:undefined
 const draft={id:randomUUID(),style_version_id:input.version,template_version_id:pair.template,version_id:pair.design,print_code:design.print_code,title_th:pair.title,description_th:pair.description,product_detail:productDetail,size_chart:sizeChart,colors,images:[]}
 batch.push({key:draft.id,name:design.print_code+' · '+template.name+' · '+draft.id.slice(0,8),state:'composing',progress:0,kind:'compose',draft,items})
 }
 for(const task of batch)checkpoint(task)
 jobs.push(...batch);publish();void drain()
 return {count:batch.length}
 }
}
module.exports={checkOutput,createComposition,render,plan,exportDraft}
