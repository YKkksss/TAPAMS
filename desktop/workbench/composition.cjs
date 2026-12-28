const {randomUUID}=require('node:crypto')
const {titleFacts,planTitles,titleCandidates,titleImage}=require('./listing-title.cjs')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {createFiles}=require('./files.cjs')
const {uuid}=require('./executor.cjs')

const {bindParts,partKey,draftParts,productionParts,sourceFaces,namedTemplate,needsPartPicker,initialParts,needsPartCode}=require('./print-parts.mjs')
const {deliveryLayout}=require('./delivery-layout.mjs')
const {clamp,layout,partLayers,plan,shopPlan,pairDesign,productionPair,draftPair,draftPictures,defaultChartAsset,newPictureOrder,ordered,insertAssets}=require('./composition-layout.mjs')
const IMAGE_LIMIT=2_000_000
const RETRY_TARGET=1_900_000
const MAX_QUALITY=94
const MIN_QUALITY=85
function imageExtension(data){
 if(data?.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'png'
 if(data?.subarray(0,2).equals(Buffer.from('ffd8','hex')))return 'jpg'
 if(data?.subarray(0,4).toString('ascii')==='RIFF'&&data.subarray(8,12).toString('ascii')==='WEBP')return 'webp'
 return 'bin'
}
function checkOutput(kind,width,height,bytes,dpi){
 if(!['main','detail','sku'].includes(kind)||!(width>0&&height>0)||kind!=='detail'&&(width!==1000||height!==1000))throw Error('dimensions')
 if(!(bytes>0&&bytes<IMAGE_LIMIT))throw Error('size')
 if(!(dpi>=72&&dpi<=150))throw Error('density')
}
function withDensity(jpeg){
 // 把 96 DPI 写入最终文件，字节校验包含 JFIF 头。
 const header=Buffer.from('ffe000104a46494600010101006000600000','hex')
 const offset=jpeg.subarray(2,11).equals(header.subarray(0,9))?20:2
 return Buffer.concat([jpeg.subarray(0,2),header,jpeg.subarray(offset)])
}
async function encodeProduct(pixels,kind,signal){
 const sharp=require('sharp')
 const {data,info:{width,height,channels}}=pixels
 const raw={width,height,channels}
 let widthPx=width
 // 每次试压都从合成后的无损像素开始，保留彩色边缘，不对上一版 JPEG 再压缩。
 async function encode(quality){
  signal?.throwIfAborted()
  const image=sharp(data,{raw})
  if(widthPx!==width)image.resize({width:widthPx})
  const out=await image.jpeg({quality,chromaSubsampling:'4:4:4'}).toBuffer({resolveWithObject:true})
  return {bytes:withDensity(out.data),width:out.info.width,height:out.info.height}
 }
 function accept(out){
  checkOutput(kind,out.width,out.height,out.bytes.length,96)
  return out.bytes
 }
 const first=await encode(MAX_QUALITY)
 if(first.bytes.length<IMAGE_LIMIT)return accept(first)
 let best=await encode(MIN_QUALITY)
 // 主图和选色图不改尺寸。长详情图在质量下限仍超限时才等比缩小。
 let upper=width
 while(best.bytes.length>RETRY_TARGET){
  if(kind!=='detail'||widthPx<=1)throw Error('size')
  upper=widthPx
  const ratio=Math.sqrt(RETRY_TARGET/best.bytes.length)
  widthPx=Math.max(1,Math.floor(widthPx*Math.min(.97,ratio)))
  best=await encode(MIN_QUALITY)
 }
 // 降采样会消除部分高频纹理，按字节比例估算可能过度缩小，再回探更大的可行尺寸。
 for(let i=0;i<4&&upper>best.width+1&&best.bytes.length<RETRY_TARGET*.98;i++){
  widthPx=Math.floor((best.width+upper)/2)
  const trial=await encode(MIN_QUALITY)
  if(trial.bytes.length<=RETRY_TARGET)best=trial
  else upper=widthPx
 }
 widthPx=best.width
 // 在允许的体积内找最高质量；优先保留原分辨率。
 let low=MIN_QUALITY+1,high=widthPx===width?MAX_QUALITY-1:MAX_QUALITY
 while(low<=high){
  const mid=Math.floor((low+high)/2)
  const trial=await encode(mid)
  if(trial.bytes.length<=RETRY_TARGET){best=trial;low=mid+1}
  else high=mid-1
 }
 return accept(best)
}
async function render(base,art,t,kind='main',signal){
 const sharp=require('sharp')
 const settings={limitInputPixels:32000000}
 const original=sharp(base,settings).rotate()
 const source=kind==='detail'?original.resize({width:1500,withoutEnlargement:true}):original.resize(1000,1000,{fit:'contain',background:'#fff'})
 const {data:bg,info:{width,height}}=await source.flatten({background:'#fff'}).png().toBuffer({resolveWithObject:true})
 const transforms=Array.isArray(t)?t:[t]
 const layers=[]
 for(const transform of transforms){
  if(!art)break
  const resized=await sharp(transform.art_asset_id?art[transform.art_asset_id]:art[transform.side]||art,settings).resize(Math.max(1,Math.round(transform.width*width)),Math.max(1,Math.round(transform.height*height)),{fit:'inside'}).png().toBuffer()
  const {data,info}=await sharp(resized).rotate(transform.angle,{background:'#00000000'}).png().toBuffer({resolveWithObject:true})
  if(info.width>width||info.height>height)throw Error('bounds')
  layers.push({input:data,left:clamp(Math.round(width*transform.x-info.width/2),0,width-info.width),top:clamp(Math.round(height*transform.y-info.height/2),0,height-info.height)})
 }
 const pixels=await sharp(bg).composite(layers).removeAlpha().raw().toBuffer({resolveWithObject:true})
 return encodeProduct(pixels,kind,signal)
}

async function exportDraft(folder,draft,read,{signal,onProgress=()=>{}}={}){
 const xlsx=require('xlsx')
 const destination=await fs.mkdtemp(path.join(folder,'POD-'+draft.id.slice(0,8)+'-'))
 try{
 const rows=[]
 onProgress(5)
 const images=draft.picture_layout||draft.picture_order?draftPictures(draft):[...draft.images].sort((a,b)=>Number(b.asset_id===draft.cover)-Number(a.asset_id===draft.cover))
 for(const [i,item] of images.entries()){
  signal?.throwIfAborted()
 const file=item.kind+'-'+(i+1)+'.jpg'
 await fs.writeFile(path.join(destination,file),await read(item.asset_id),{flag:'wx'})
  const sides=new Set(item.transform.placements?.map(p=>p.side))
  rows.push({文件:file,类型:item.kind,颜色:item.color_code,面别:sides.size===2?'正背同框':item.transform.side,区域数:item.transform.placements?.length??1})
  onProgress(5+Math.round(((i+1)/Math.max(images.length,1))*70))
 }
 const rawAssets=Array.isArray(draft.product_detail?.asset_ids)?draft.product_detail.asset_ids.filter(id=>uuid.test(id)):[]
 const insertOrder=draft.picture_order?.inserts
 const sorted=ordered(insertAssets(draft),insertOrder)
 let cursor=0
 const detailAssets=insertOrder?.length?rawAssets.map(id=>id===draft.size_chart?.asset_id?id:sorted[cursor++]):rawAssets
 const detailRows=[]
 for(const [i,id] of detailAssets.entries()){
  signal?.throwIfAborted()
  const data=await read(draft.publish_copies?.[id]||id)
  const file='detail-'+(i+1)+'.'+imageExtension(data)
  const output=rows.some(row=>row.文件===file)?'material-'+file:file
  await fs.writeFile(path.join(destination,output),data,{flag:'wx'})
  detailRows.push({文件:output,类型:'商品详情素材',颜色:'',面别:''})
  onProgress(78+Math.round(((i+1)/Math.max(detailAssets.length,1))*10))
 }
 signal?.throwIfAborted()
 const book=xlsx.utils.book_new()
 const style=draft.base.style
 function exportPrices(row){
  const override=draft.overrides?.[row.sku]
  const price=override?.price||style.attributes?.option_prices?.[row.color_code]?.price||style.price
  return {价格:price,币种:style.currency,税前售价THB:style.currency==='THB'?price:override?.price_thb||style.logistics?.priceTHB||'',
   参考售价CNY:style.currency==='CNY'?price:style.logistics?.priceCNY||'',
   货源价CNY:style.logistics?.originCurrency==='CNY'?override?.origin_price||style.logistics.originPrice:'',
   参考货源价THB:style.logistics?.originPriceTHB||''}
 }
 xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet(draft.skus.map(v=>({稿号:draft.id,修订:draft.revision||1,重量克:draft.weight_g??draft.base.style.weight_g,类目:draft.settings?.category_id??draft.base.style.category_id,商品:draft.base.name,泰语标题:draft.title_th,描述:draft.description_th,颜色:v.color_code,尺码:v.size_code,SKU:v.sku,...exportPrices(v),库存:draft.overrides?.[v.sku]?.stock??draft.settings?.attributes?.miaoshou_metadata?.stock??style.attributes?.miaoshou_metadata?.stock}))),'SKU')
 xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet([...rows,...detailRows]),'图片')
 const printed=draftParts(draft)
 if(printed.length)xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet(printed.map(p=>({
  生产编号:draft.print_code,部位:p.part,使用印花:p.print_code,印花面:p.source_side==='back'?'背面':'正面'
 }))),'印花部位')
 const codes=draftPair(draft)
 if(codes)xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet([
  {组合编号:draft.print_code,正面印花编号:codes.front,背面印花编号:codes.back}
 ]),'双面配对')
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
 // 按商品归集在用的印花。按同一套图当前的编号比对，避免同名模板被误判。
 async function templateUsage(style,version){
  const usage=new Map()
  function add(code,template,name){
   if(code&&template)usage.set(code+':'+template,{code,template,name:name||'已有模板'})
  }
  function pending(){
   for(const task of jobs){
    if(task.kind!=='compose'||!['composing','generatingTitle','savingDraft','needsTitle'].includes(task.state))continue
    const draft=task.draft
    if(!draft||!(style&&task.style===style||version&&draft.style_version_id===version))continue
    add(draft.print_code,draft.template_version_id,task.templateName)
    if(task.pairKey)add(task.pairKey,draft.template_version_id,task.templateName)
   }
  }
  pending()
  for(let offset=0;;offset+=100){
   const rows=await api('/publication-drafts?limit=100&offset='+offset)
   if(!Array.isArray(rows))throw Error('invalid')
   for(const row of rows){
    if(style&&row.base?.style?.style_id===style||version&&row.style_version_id===version){
     add(row.print_code,row.current_template_id||row.template_version_id,row.base?.template_name)
    }
   }
   if(rows.length<100)break
  }
  pending()
  return [...usage.values()]
 }
 function conflict(code,name){
  return {error:'templateConflict',message:(code?'印花 '+code:'该双面组合')+' 已用于「'+name+'」，同一商品只能搭配一套模板。'}
 }
 const recovery=options.recovery
 const publicationCopies=new Map()
 if(recovery&&allowed('confirmSources')&&allowed('assetRead')){
  jobs.push(...recovery.restore())
  if(jobs.length)publish()
 }
 function checkpoint(task){
  if(!recovery)return
  try{recovery.save(task)}
  catch{task.error='本机恢复记录不可用，请勿退出工作台'}
 }
 async function read(id,abort,metadata){
 if(!uuid.test(id))throw Error('invalid')
 const meta=metadata||await api('/assets/'+id,'GET',undefined,{signal:abort})
 if(meta.id!==id||meta.state!=='ready'||!['template','print_art','source','main','sku','detail'].includes(meta.kind))throw Error('invalid')
 const receive=createFiles({...options,source:{preview:true,job:{id,meta}}})
 return disk?disk.get(meta,'raw',()=>receive(abort),disk.revision):receive(abort)
 }
 async function readLayers(transforms,abort){
  const art={}
  for(const id of new Set(transforms.map(t=>t.art_asset_id)))art[id]=await read(id,abort)
  return art
 }
 async function renderItem(item,abort){
  const base=await read(item.slot.base_asset_id,abort)
  if(item.transforms?.[0]?.art_asset_id)return render(base,await readLayers(item.transforms,abort),item.transforms,item.kind,abort)
  let art=item.original?null:await read(item.face.art_asset_id,abort)
  if(item.back)art={front:art,back:await read(item.back.art_asset_id,abort)}
  return render(base,art,item.transforms||item.transform,item.kind,abort)
 }
 async function save(data,kind,abort,prefix='compose-'){
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'tapams-compose-'))
 try{
 const file=path.join(tmp,'image.jpg')
 await fs.writeFile(file,data)
 const job={path:file,assetKind:kind,key:prefix+randomUUID()}
 await createFiles({...options,update:()=>{},source:{job,exists:async()=>false,complete:async()=>{}}})(abort)
 if(!job.ready)throw Error('upload')
 return job.id
 }finally{await fs.rm(tmp,{recursive:true,force:true})}
 }
 async function prepareReferences(task,abort){
  const {draft}=task
  const ids=new Set(draft.product_detail?.asset_ids||[])
  if(draft.size_chart?.asset_id&&!draft.images.some(i=>i.transform.size_chart))ids.add(draft.size_chart.asset_id)
  for(const id of ids){
   abort.throwIfAborted()
   if(draft.publish_copies?.[id])continue
   if(!publicationCopies.has(id)){
    const meta=await api('/assets/'+id,'GET',undefined,{signal:abort})
    if(meta.id!==id||meta.state!=='ready'||!(meta.size_bytes>0))throw Error('invalid')
    let copy=id
    if(meta.size_bytes>=IMAGE_LIMIT){
     const base=await read(id,abort,meta)
     const data=await render(base,null,[],'detail',abort)
     abort.throwIfAborted()
     copy=await save(data,'detail',abort)
    }
    if(publicationCopies.size>=128)publicationCopies.delete(publicationCopies.keys().next().value)
    publicationCopies.set(id,copy)
   }
   const copy=publicationCopies.get(id)
   if(copy!==id){
    draft.publish_copies??={}
    draft.publish_copies[id]=copy
    checkpoint(task)
   }
  }
 }
 // 手动与批量生成共用输入和候选校验，参考图只从当前印花或该稿成品中取。
 async function askTitles(draft,facts,faces,existing,stop){
  const {reference,image_data_url}=await titleImage(faces,draft.images,read,stop)
  stop.throwIfAborted()
  const listing={style_version_id:draft.style_version_id,version_id:draft.version_id,...facts,...(reference?{reference}:{})}
  const response=await api('/ai/general/chat','POST',{prompt:'生成泰语标题',listing,...(image_data_url?{image_data_url}:{})},{key:randomUUID(),signal:stop})
  if(response?.finish_reason==='length'||typeof response?.content!=='string')throw Error('invalid')
  return titleCandidates(response.content,existing,draft.print_code)
 }
 async function generateTitle(task,plan,stop){
  const {draft}=task
  const request={id:draft.id,status:'pending'}
  // 先记录已发起。中断、结果未知或保存重试都不自动二次计费。
  function remember(){
   for(const job of jobs){
    if(!job.draft||job.kind!=='compose')continue
    const target=job.titleSpec?.plans?.find(p=>p.group===plan.group)
    if(target)target.request=request
    else if(!job.titleSpec?.plans&&(job===task||plan.group&&job.titleSpec?.group===plan.group)){
     job.titleRequest=request
     if(request.title)job.draft.title_th=request.title
    }else continue
    checkpoint(job)
   }
  }
  task.state='generatingTitle'
  remember();publish()
  try{
   if(options.titleProvider){
    const result=await options.titleProvider({...request,code:draft.print_code,facts:plan.facts},stop)
    request.title=titleCandidates(JSON.stringify(result),[],draft.print_code)[0]
    request.usage=result.usage
   }else{
    const faces=task.titleSpec?.faces||task.items.flatMap(i=>[i.face,i.back])
    request.title=(await askTitles(draft,plan.facts,faces,[],stop))[0]
   }
   request.status='ready'
  }catch{
   request.status='unavailable'
  }
  remember()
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
 task.imageTotal=items.length
 task.imageDone=draft.images.length
 task.savedCount??=0
 publish()
 // 任务中断或等待标题期间，用户可能已经改用另一套模板。
 if(!task.children&&task.recheck&&draft.print_code){
  const owners=await templateUsage(task.style,draft.style_version_id)
  const other=owners.find(row=>row.code===draft.print_code&&row.template!==draft.template_version_id)
  if(other){
   task.state='failed'
   task.error=conflict(draft.print_code,other.name).message
   continue
  }
 }
 for(let i=draft.images.length;i<items.length;i++){
 stop.throwIfAborted()
 const item=items[i]
 const data=await renderItem(item,stop)
 stop.throwIfAborted()
 const asset_id=await save(data,item.kind,stop)
 draft.images.push({slot_id:item.slot.id,asset_id,kind:item.kind,color_code:item.color,transform:{...item.transform,size_chart:item.kind==='detail'&&item.slot.base_asset_id===draft.size_chart?.asset_id}})
 task.imageDone=draft.images.length
 task.progress=Math.floor(task.imageDone*95/items.length)
 checkpoint(task)
 publish()
 }
 stop.throwIfAborted()
 await prepareReferences(task,stop)
 stop.throwIfAborted()
 if(!draft.title_th?.trim()&&Object.hasOwn(draft,'title_th')){
   if(task.titleSpec?.auto||options.titleProvider){
    const plans=task.titleSpec?.plans||[{group:task.titleSpec?.group,request:task.titleRequest,facts:{category_name:task.titleSpec?.category||''}}]
    for(const plan of plans){
     if(!plan.request)await generateTitle(task,plan,stop)
     stop.throwIfAborted()
     if(plan.indices)for(const index of plan.indices){
      const row=task.children?.[index]||draft
      row.title_th=plan.request?.title||''
     }
    }
   }
 }
 task.state='savingDraft';task.progress=98;publish()
 if(task.children){
  // 相同排版只上传一次。断点重试时沿用每个子稿的稿号，已保存的稿件按服务端幂等键复用。
  for(const [index,child] of task.children.entries()){
   stop.throwIfAborted()
   await api('/publication-drafts','POST',{...draft,...child,title_th:child.title_th??draft.title_th})
   task.savedCount=Math.max(task.savedCount,index+1)
   publish()
  }
 }else await api('/publication-drafts','POST',draft)
 task.state='saved';task.progress=100;task.savedCount=task.children?.length||1
 const pending=(task.children||[draft]).filter(row=>!(row.title_th??draft.title_th)?.trim()).length
 task.pendingTitles=pending
 if(pending)task.error=pending+' 份已保存，待补泰语标题，请到商品发布稿编辑'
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
 if(input.op==='shopCatalog'||input.op==='saveShopCatalog'){
  if(!allowed('listCatalog')||!uuid.test(input.style))throw Error('denied')
  const path='/publication-drafts/shop-catalog?style='+input.style
  if(input.op==='shopCatalog')return api(path)
  if(!allowed('manageCatalog'))throw Error('denied')
  return api(path,'POST',input.document)
 }
 if(!allowed('listCatalog')||!allowed('assetRead')||!allowed('assetDownload'))throw Error('denied')
 if(input.op==='templateUsage'){
  if(!uuid.test(input.style))throw Error('invalid')
  return templateUsage(input.style,input.version)
 }
 if(input.op==='list'){
  const params=new URLSearchParams()
  if(uuid.test(input.id))params.set('id',input.id)
  for(const key of ['revision','limit','offset'])if(Number.isSafeInteger(input[key]))params.set(key,String(input[key]))
  return api('/publication-drafts'+(params.size?'?'+params:''))
 }
 if(input.op==='draftTitles'){
  if(!allowed('confirmSources')||!uuid.test(input.id))throw Error('denied')
  const [draft]=await api('/publication-drafts?id='+input.id)
  if(!draft||draft.id!==input.id||draft.revision!==input.revision)throw Error('conflict')
  let faces=[]
  try{
   const designs=await api('/designs?state=approved')
   faces=designs.find(d=>d.version_id===draft.version_id&&d.print_code===draft.print_code)?.faces||[]
  }catch{signal.throwIfAborted()}
  const facts=titleFacts({attributes:input.attributes,custom:input.custom,description:input.description,colors:draft.colors,sizes:draft.skus.map(v=>v.size_code)},input.dictionary,input.category,draft.print_code)
  return askTitles(draft,facts,faces,input.existing||[],signal)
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
  const template=templates.find(t=>t.template_version_id===(draft.current_template_id||draft.template_version_id))
  const slot=template?.slots.find(s=>s.id===old.slot_id)
  const designs=await api('/designs?state=approved')
  const design=designs.find(d=>d.version_id===draft.version_id&&d.print_code===draft.print_code&&['uploaded','generated','extracted'].includes(d.origin))
  if(!design||!slot||slot.processing==='original'||style.attributes?.product_materials?.some(m=>m.asset_id===slot.base_asset_id&&(m.kind==='size'||m.processing==='original')))throw Error('invalid')
  const parts=productionParts(design)??(namedTemplate(template)?initialParts(template,design,true).map(p=>({
   ...p,...sourceFaces(design).find(f=>f.source_side===p.source_side)
  })):undefined)
  const transforms=parts?partLayers(slot,parts,{...adjust,original:false},[],old.color_code):
   design.faces.flatMap(face=>layout(slot,face,{...adjust,original:false},[],old.color_code))
  if(!transforms.length)throw Error('bounds')
  const art=parts?await readLayers(transforms,signal):{}
  if(!parts)for(const face of design.faces)if(transforms.some(t=>t.side===face.side))art[face.side]=await read(face.art_asset_id,signal)
  const data=await render(await read(slot.base_asset_id,signal),art,transforms,old.kind,signal)
  const asset_id=await save(data,old.kind,signal,'rerender-'+draft.id+'-'+index+'-')
  const codes=productionPair(design)
  return {...old,asset_id,transform:{...transforms[0],placements:transforms,...(codes?{paired_print_codes:codes}:{})}}
 }
 if(['completeTitle','retryTitle','saveUntitled'].includes(input.op)){
   const task=jobs.find(j=>j.kind==='compose'&&j.key===input.id&&j.state==='needsTitle')
   if(!allowed('confirmSources')||!task||task.controller)throw Error('denied')
   if(input.op==='saveUntitled'){
     task.titleSpec={auto:false}
   }else if(input.op==='retryTitle'){
     if(input.confirm!==true)throw Error('invalid')
     // 只重试当前任务，避免覆盖其他已手填或已保存的稿件。
     task.titleSpec={auto:true,category:task.titleSpec?.category,group:randomUUID()}
     delete task.titleRequest
   }else{
     const title=String(input.title||'').trim()
     if(!/[ก-ฮ]/u.test(title)||Array.from(title).length<25||Array.from(title).length>255)throw Error('invalid')
     task.draft.title_th=title
   }
   task.recheck=true
   task.error='';task.state='composing'
   checkpoint(task);publish();void drain()
   return true
 }
 if(input.op==='confirmCollectAbsent'){
  if(!allowed('authorizeSubmission'))throw Error('denied')
  const {draft_id,print_code,versions,confirmed_absent}=input
  if(confirmed_absent!==true||!uuid.test(draft_id)||typeof print_code!=='string'||!print_code.trim()||
     !versions||typeof versions!=='object'||Array.isArray(versions)||Object.keys(versions).length<1||
     Object.keys(versions).length>100||Object.entries(versions).some(([id,v])=>!uuid.test(id)||!Number.isSafeInteger(v)||v<1))throw Error('invalid')
  return api('/collect-box-items/confirm-absent','POST',{draft_id,print_code,versions,confirmed_absent})
 }
 if(input.op==='publishResult'){
  if(!allowed('authorizeSubmission'))throw Error('denied')
  if(!uuid.test(input.id)||!uuid.test(input.draft_id))throw Error('invalid')
  return api('/collect-box-items/publish-result','POST',{id:input.id,draft_id:input.draft_id})
 }
 if(input.op==='collectOne'||input.op==='collectJobs'){
  if(!allowed('authorizeSubmission')||!allowed('confirmSources'))throw Error('denied')
  if(input.confirm!==true||input.publish!==undefined&&typeof input.publish!=='boolean')throw Error('invalid')
  function validateGroup(rows){
   if(!Array.isArray(rows)||!rows.length||rows.length>100)throw Error('invalid')
   const shops=new Set()
   return rows.map(t=>{
   if(!uuid.test(t?.draft_id)||!uuid.test(t?.shop_id)||!Number.isInteger(t.revision)||t.revision<1||
      t.draft_id!==rows[0].draft_id||t.revision!==rows[0].revision||shops.has(t.shop_id)||
      !/^[0-9a-f]{64}$/.test(t.expected_digest)||t.stock!==undefined&&(!Number.isSafeInteger(t.stock)||t.stock<0||t.stock>99999999))throw Error('invalid')
   shops.add(t.shop_id)
   const {draft_id,shop_id,revision,price,price_thb,stock,expected_digest,cny_thb_rate,delivery}=t
   return {draft_id,shop_id,revision,price,stock,expected_digest,...(delivery?{delivery}:{}),
    ...(price_thb===undefined?{}:{price_thb}),...(cny_thb_rate===undefined?{}:{cny_thb_rate})}
   })
  }
  if(input.op==='collectJobs'){
   if(!Array.isArray(input.groups)||!input.groups.length||input.groups.length>100||input.target!==undefined||input.targets!==undefined)throw Error('invalid')
   const groups=input.groups.map(validateGroup)
   if(groups.flat().length>1000||new Set(groups.map(rows=>rows[0].draft_id)).size!==groups.length)throw Error('invalid')
   return api('/publication-drafts/collect-jobs','POST',{groups,confirm:true,publish:input.publish===true})
  }
  const multi=input.targets!==undefined
  const targets=validateGroup(multi?input.targets:[input.target])
  if(multi&&(input.target!==undefined||targets.length<2))throw Error('invalid')
  try{
   return await api('/publication-drafts/collect-one','POST',{...(multi?{targets}:{target:targets[0]}),confirm:true,...(input.publish===true?{publish:true}:{})})
  }catch(error){
   // 仅对占位和图片上传之前明确返回的核验错误展示原因。断线及未知响应仍走原回执查询逻辑。
   const blocked=['RULES_UNAVAILABLE','ATTRIBUTE_INVALID','WAREHOUSE_INVALID','BRAND_INVALID','SALES_INVALID','CHART_REQUIRED','RULES_STALE','STALE_DIGEST','DELIVERY_INVALID','PRICE_INVALID','STOCK_INVALID','SINGLE_CONFIG','SHOP_UNAVAILABLE','STALE_REVISION']
   if(error.status===409&&blocked.includes(error.code)&&error.detail){
    return {state:'not_submitted',message:'未创建，'+error.detail,verified:false,published:false}
   }
   throw error
  }
 }
  if(input.op==='delete'){
   if(!allowed('confirmSources')||!uuid.test(input.id))throw Error('denied')
   return api('/publication-drafts/delete','POST',{id:input.id})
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
 if(input.op==='cancel'&&['composing','generatingTitle'].includes(task.state)){
 if(task.controller)task.controller.abort()
 else task.state='cancelled'
 }else if(input.op==='retry'&&['failed','cancelled'].includes(task.state)){
 task.recheck=true;task.state='composing';task.error='';task.createdAt=new Date().toISOString()
 }
 publish();void drain();return
 }
 const {style,colors,pairs:requested,adjust}=input
 if(input.op==='create'&&(!allowed('confirmSources')||!allowed('assetUpload')||!allowed('assetComplete')))throw Error('denied')
 if(!uuid.test(style)||!colors?.length||!requested?.length||requested.length>100||![adjust.scale,adjust.x,adjust.y].every(Number.isFinite))throw Error('invalid')
 let pairs=requested
 const scoped=input.op==='create'&&Array.isArray(input.stores)
 if(scoped){
  const doc=await api('/publication-drafts/shop-catalog?style='+style)
  if(doc.revision!==input.catalogRevision)return {error:'stale'}
  const schemeKey=s=>s.scheme?s.shop+':'+s.scheme:s.shop
  const selected=input.stores.map(key=>doc.shops.find(s=>schemeKey(s)===key))
  if(selected.length>100||selected.some(s=>!s))return {error:'stale'}
  // 临时套图只应用于本批快照，图位和素材仍从本款当前套图中读取并逐店校验。
  const override=input.storeTemplate
  if(override!==undefined&&(!uuid.test(override)||requested.some(r=>r.template!==override)))return {error:'stale'}
  const stores=override?selected.map(s=>({...s,template:override})):selected
  if(stores.some(s=>!s.template))return {error:'stale'}
  if(new Set(stores.map(s=>s.shop)).size!==stores.length)throw Error('invalid')
  for(const p of stores)for(const block of p.layout||[]){
   if(block.kind==='asset'&&!input.materials?.some(m=>m.asset_id===block.id))return {error:'stale'}
   if(block.kind==='chart'&&!p.chart&&!defaultChartAsset(input.size_chart,input.materials))return {error:'stale'}
  }
  if(!stores.length||stores.length!==input.stores.length)throw Error('invalid')
  const groups=new Map(), assigned=new Set()
  pairs=[]
  for(const req of requested){
   const design=req.design+':'+(req.back||'')
   if(!groups.has(design))groups.set(design,randomUUID())
   const layouts=new Map()
   for(const s of stores.filter(s=>s.template===req.template)){
    const key=design+':'+s.shop
    if(assigned.has(key))return {error:'duplicate'}
    assigned.add(key)
    if(s.chart&&!input.materials?.some(m=>m.asset_id===s.chart&&m.kind==='size'))return {error:'stale'}
    const layout=deliveryLayout(s)
    if(!layouts.has(layout))layouts.set(layout,{...req,colors:s.colors,profiles:[],group:groups.get(design)})
    layouts.get(layout).profiles.push(s)
   }
   pairs.push(...layouts.values())
  }
  if(!pairs.length||assigned.size!==groups.size*stores.length||pairs.length>100)return {error:'stale'}
 }
 const templates=await api('/styles/'+style+'/templates')
 const designs=await api('/designs?state=approved')
 const batch=[],planned=[],seen=new Map(),shopLayouts=new Set()
 for(const pair of pairs){
 let design=designs.find(d=>d.version_id===pair.design)
 let template=templates.find(t=>t.template_version_id===pair.template)
 if(!design)throw Error('invalid')
 if(!template)return {error:'stale'}
 if(design.origin&&!['uploaded','generated','extracted'].includes(design.origin))throw Error('denied')
 if(pair.back){
  if(input.op==='create'&&input.confirmPair!==true)throw Error('invalid')
  try{design=pairDesign(design,designs.find(d=>d.version_id===pair.back))}
  catch{return {error:'pair'}}
 }
 const materials=new Map((input.materials||[]).map(m=>[m.asset_id,m]))
 template={...template,slots:template.slots.map(slot=>{
   const material=materials.get(slot.base_asset_id)
   return {...slot,processing:material?.kind==='size'?'original':material?.processing||slot.processing||(slot.kind==='detail'?'original':'print'),side:material?.side||slot.side}
 })}
 let bindings
 const frozen=productionParts(design)
 if(frozen&&pair.parts!==undefined)return {error:'parts'}
 if(!frozen&&(!productionPair(design)||design.pendingPair)&&(pair.parts!==undefined||needsPartPicker(template,design))){
  try{
   const choices=pair.parts??initialParts(template,design)
   design=bindParts(template,design,choices,designs)
   if(needsPartCode(choices,design)){
    if(input.op==='create'&&input.confirmPair!==true)return {error:'parts'}
    bindings=design.parts.map(({part,side,version_id,source_side})=>({part,side,version_id,source_side}))
   }
  }catch{return {error:'parts'}}
 }
 let items
   try{items=(scoped?shopPlan:plan)(template,design,scoped?pair.colors:colors,pair.adjust||adjust,pair.adjustments||input.adjustments||[])}catch(error){return {error:'coverage',missing:Array.isArray(error?.missing)?error.missing:[]}}
 if(input.op==='preview'){
 const item=items.find(i=>i.color===input.color&&(i.face.side===input.side||i.back?.side===input.side))||items[0]
 const data=await renderItem(item,signal)
 return {url:'data:image/jpeg;base64,'+data.toString('base64'),count:items.length,original:item.transform.original,fallback:items.some(i=>i.transform.fallback)}
 }
 if(input.op!=='create')throw Error('invalid')
 const id=bindings?partKey(bindings):pair.back?design.version_id:design.print_code
 if(scoped)for(const profile of pair.profiles){
  const key=profile.shop+':'+id
  if(shopLayouts.has(key))return {error:'duplicate'}
  shopLayouts.add(key)
 }
 const prior=seen.get(id)
 if(!scoped&&prior)return prior.template_version_id===pair.template?{error:'duplicate'}:conflict(design.print_code,prior.name)
 seen.set(id,template)
 planned.push({pair,template,design,items,bindings,id})
 }
 // 全部模板先通过排版检查，再为每组印花确认一次编号；预览不产生写入。
 const paired=new Map()
 const titleGroups=new Map()
 for(const {pair,template,design,items,bindings,id} of planned){
 let identity=design
 if(bindings||pair.back){
  try{
   const request=bindings?{parts:bindings,confirm:true}:{front_version_id:pair.design,back_version_id:pair.back,confirm:true}
   identity=paired.get(id)||await api('/designs/pair','POST',request)
   paired.set(id,identity)
   if(!uuid.test(identity?.version_id)||!/^\d+$/.test(identity.print_code))return {error:'pair'}
  }catch{return {error:'pair'}}
 }
 const code=identity.print_code
 const fill=text=>bindings||pair.back||scoped?text?.replaceAll('{print_code}',code):text
 const productDetail=input.product_detail&&typeof input.product_detail==='object'&&!Array.isArray(input.product_detail)?{
  title:typeof input.product_detail.title==='string'?input.product_detail.title.trim():'',
  description:typeof input.product_detail.description==='string'?input.product_detail.description.trim():'',
  asset_ids:Array.isArray(input.product_detail.asset_ids)?input.product_detail.asset_ids.filter(id=>uuid.test(id)):[],
 }:undefined
 const chartID=defaultChartAsset(input.size_chart,input.materials)
 const sizeChart=chartID||(input.size_chart&&typeof input.size_chart==='object'&&!Array.isArray(input.size_chart))?{
  asset_id:uuid.test(chartID)?chartID:undefined,
  rows:Array.isArray(input.size_chart?.rows)?input.size_chart.rows.filter(row=>row&&typeof row==='object').map(row=>({size:String(row.size||''),chest:String(row.chest||''),length:String(row.length||'')})).filter(row=>row.size):[],
 }:undefined
 const chart=scoped&&pair.profiles[0].chart
 const draft={id:randomUUID(),style_version_id:input.version,template_version_id:pair.template,version_id:identity.version_id,print_code:code,title_th:scoped?'':fill(pair.title)||'',description_th:fill(pair.description),product_detail:productDetail,size_chart:chart?{asset_id:chart,rows:sizeChart?.rows||[]}:sizeChart,colors:scoped?pair.colors:colors,images:[]}
  // 兼容任务中心旧的多子稿队列，新任务每组只保存一个稿号。
  const children=scoped?pair.profiles.slice(0,1).map(p=>({
   id:draft.id,description_th:fill(p.description),
   ...(p.layout?.length?{product_detail:{title:'',description:fill(p.description),asset_ids:p.layout.filter(b=>b.kind==='asset').map(b=>b.id)}}:{}),
   shop_product:{targets:pair.profiles.map(s=>s.scheme?s.shop+':'+s.scheme:s.shop),shop:p.shop,...(p.scheme?{scheme:p.scheme}:{}),name:p.name,revision:input.catalogRevision,group:pair.group}
  })):undefined
  if(children){
   draft.description_th=children[0].description_th
   // 不把通用商品的历史描述覆盖到独立店铺文案。
   if(draft.product_detail)draft.product_detail={...draft.product_detail,title:'',description:''}
  }
 // 在入队前为每份稿件固定顺序，重试和恢复任务时沿用，不改共享的合成任务。
 if(input.shufflePictures===true){
  const count=items.filter(i=>i.kind==='detail'&&i.slot.base_asset_id!==draft.size_chart?.asset_id).length
  for(const row of children||[draft]){
   const assets=insertAssets({...draft,...row})
   const order=newPictureOrder(draft.colors.length,count,assets.length)
   if(Object.keys(order).length)row.picture_order=order
  }
 }
 const titleSpec={auto:input.generateTitle===true}
 if(titleSpec.auto){
  const profiles=scoped?pair.profiles.slice(0,1):[{...input.titleProfile,cid:input.category,colors:draft.colors,description:draft.description_th}]
  titleSpec.plans=planTitles(draft,profiles,input,titleGroups)
  titleSpec.faces=(design.parts||productionParts(design)||design.faces).map(({side,art_asset_id})=>({side,art_asset_id}))
 }
 batch.push({titleSpec,children,key:draft.id,style,templateName:template.name,pairKey:bindings||pair.back?id:undefined,name:(children?pair.profiles.length+' 家店 · ':'')+code+' · '+template.name+' · '+draft.id.slice(0,8),state:'composing',progress:0,kind:'compose',draft,items})
 }
 // 配对可能复用已有编号。入队前再次核对真实编号，整批通过后才允许合成和上传。
 if(!scoped){
  const owners=await templateUsage(style,input.version)
 seen.clear()
 for(const task of batch){
  const {print_code:code,template_version_id:template}=task.draft
  const other=owners.find(row=>row.code===code&&row.template!==template)
  if(other)return conflict(code,other.name)
  const prior=seen.get(code)
  if(prior)return prior.draft.template_version_id===template?{error:'duplicate'}:conflict(code,prior.templateName)
  seen.set(code,task)
 }
 }
 for(const task of batch){
  task.createdAt=new Date().toISOString()
  task.imageTotal=task.items.length
  task.imageDone=0
  task.savedCount=0
  checkpoint(task)
 }
 jobs.push(...batch);publish();void drain()
 return input.includeIds===true?{count:batch.reduce((n,t)=>n+(t.children?.length||1),0),ids:batch.map(task=>task.key)}:{count:batch.length}
 }
}
module.exports={checkOutput,createComposition,render,plan,exportDraft}
