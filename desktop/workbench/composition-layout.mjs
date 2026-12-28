import {partName,productionParts,namedTemplate,initialParts,sourceFaces,presets,printParts} from './print-parts.mjs'
export const clamp=(v,a,b)=>Math.max(a,Math.min(v,b))
// 仅推导尚未选过的默认图。保留手动选择和明确取消，多个候选不猜测。
export function defaultChartAsset(chart,materials){
 if(typeof chart?.asset_id==='string')return chart.asset_id
 const charts=Array.isArray(materials)?materials.filter(m=>m?.kind==='size'&&m.asset_id):[]
 return charts.length===1?charts[0].asset_id:''
}
const box=v=>v && [v.x,v.y,v.width,v.height].every(Number.isFinite) && v.width>0 && v.height>0 && v.x>=0 && v.y>=0 && v.x+v.width<=1.001 && v.y+v.height<=1.001
// 预设仅用于提示。是否可贴取决于本版模板的实际图框，原图和无效框不计入。
export function partCoverage(template,colors){
 const parts=new Map(presets.map(p=>[p.part,p]))
 for(const p of printParts(template))parts.set(p.part,p)
 const slots=new Map()
 for(const slot of template.slots){
  if(slot.processing==='original')continue
  const rows=slot.regions?.placements||slot.regions
  if(!Array.isArray(rows))continue
  for(const r of rows){
   if(!r||!box(r.placement||r))continue
   const name=partName(r)
   if(!parts.has(name)||parts.get(name).side!==r.side)continue
   if(!slots.has(name))slots.set(name,new Set())
   slots.get(name).add(slot)
  }
 }
 return [...parts.values()].map(p=>{
  const all=[...(slots.get(p.part)||[])]
  const active=all.filter(s=>!s.color_code||colors.includes(s.color_code))
  const missing=colors.filter(c=>!active.some(s=>!s.color_code||s.color_code===c))
  return {part:p,drawn:all.length>0,count:active.length,missing}
 })
}
export function layout(slot,face,adjust,adjustments=[],color='',part){
 const raw=slot.regions?.placements||slot.regions
 const regions=Array.isArray(raw)?raw:[]
 return regions.map((region,regionIndex)=>{
  if(region?.side!==face.side||part&&partName(region)!==part)return null
  const base=region?.placement||region
  if(!box(base))return null
   // 新建组合时会把模板默认区域同步到编辑器，但默认值不能屏蔽整体微调。
   // 只有用户明确改过的区域（或历史稿件中没有 source 标记的区域）才算逐区覆盖。
   const override=adjustments.find(item=>item&&(item.source!=='default')&&(item.region_index==null||item.region_index===regionIndex)&&item.slot_key===slot.slot_key&&item.side===face.side&&(!item.color_code||item.color_code===color)&&box(item.placement))
   const from=override?.placement||(adjust.original&&box(face.placement)?face.placement:base)
   const size=override?1:adjust.scale/100
  const width=clamp(from.width*size,.01,1),height=clamp(from.height*size,.01,1)
   return {region_index:regionIndex,x:clamp(from.x+from.width/2+(override?0:adjust.x/100),width/2,1-width/2),
    y:clamp(from.y+from.height/2+(override?0:adjust.y/100),height/2,1-height/2),width,height,
    angle:(override?.placement.rotation_deg??base.rotation_deg??0),side:face.side,original:from!==base,
    adjustment:override?{original:false,x:0,y:0,scale:100,placement:{...override.placement}}:{original:!!adjust.original,x:adjust.x,y:adjust.y,scale:adjust.scale}}
 }).filter(Boolean)
}
// 只有组合贴图确认的生产配对才带有两面的原版本和原编号。原生双面印花仍是素材。
const validPair=codes=>[codes?.front,codes?.back].every(code=>typeof code==='string'&&/^\d{1,64}$/.test(code))
export function productionPair(design){
 if(design?.face_mode!=='pair'||productionParts(design))return
 const source=side=>design.faces.find(face=>face.side===side)?.quality
 const front=source('front'),back=source('back')
 if(!front?.paired_from_version_id||!back?.paired_from_version_id||front.paired_from_version_id===back.paired_from_version_id)return
 const codes={front:front.paired_from_print_code,back:back.paired_from_print_code}
 if(validPair(codes))return codes
}
export function draftPair(draft){
 const codes=draft.images.find(image=>image.transform?.paired_print_codes)?.transform.paired_print_codes
 if(validPair(codes))return codes
}
export function pairDesign(front,back){
 const valid=(d,side)=>d?.face_mode===side&&d.state==='approved'&&d.review_decision==='approve'&&
  ['uploaded','generated','extracted'].includes(d.origin)&&/^\d+$/.test(d.print_code)&&d.faces.length===1&&d.faces[0].side===side
 if(!valid(front,'front')||!valid(back,'back')||front.version_id===back.version_id)throw Error('approval')
 // 仅供本机排版，实际版本和编号在用户确认时由服务端返回。
 return {...front,face_mode:'pair',version_id:front.version_id+'+'+back.version_id,print_code:undefined,
  pendingPair:true,label:'正 '+front.print_code+' · 背 '+back.print_code,faces:[front,back].map(d=>({
   ...d.faces[0],quality:{...d.faces[0].quality,paired_from_version_id:d.version_id,paired_from_print_code:d.print_code}
  }))}
}
// 多色店铺子稿不能把一张无颜色的通用主图当成不同颜色的选色图。
export function shopPlan(template,design,colors,adjust,adjustments=[]){
 const items=plan(template,design,colors,adjust,adjustments)
 if(colors.length>1){
  const missing=items.filter(i=>i.kind==='sku'&&i.transform.fallback&&!i.slot.color_code).map(i=>i.color)
  if(missing.length)throw Object.assign(Error('coverage'),{missing:[...new Set(missing)].map(color=>color+' 选色图')})
 }
 return items
}
// 按底图上的框序合成。一个部位可以有多个框，调整仍定位到原来的框序号。
export function partLayers(slot,parts,adjust,adjustments,color){
 return parts.flatMap(p=>layout(slot,{side:p.side},adjust,adjustments,color,p.part)
  .map(t=>({...t,...p}))).sort((a,b)=>a.region_index-b.region_index)
}
export function plan(template,design,colors,adjust,adjustments=[],preview=false){
 if(design.state!=='approved'||(!design.pendingPair&&!/^\d+$/.test(design.print_code))||!design.faces.length)throw Error('approval')
 let parts=design.parts??productionParts(design)
 if(!parts&&namedTemplate(template)){
  const faces=sourceFaces(design)
  parts=initialParts(template,design).map(p=>({...p,...faces.find(f=>f.source_side===p.source_side)}))
  if(!preview&&parts.length!==faces.length)throw Error('coverage')
 }
 const images=[]
 for(const slot of template.slots){
 if(slot.color_code&&!colors.includes(slot.color_code))continue
  if(slot.processing==='original'){
   const face=parts?.length?(parts.find(p=>p.side===slot.side)||parts[0]):design.faces.find(item=>item.side===slot.side)||design.faces.find(item=>item.side==='front')||design.faces[0]
   const keys=slot.color_code?[slot.color_code]:slot.kind==='sku'?colors:['']
    const transform={x:.5,y:.5,width:1,height:1,angle:0,side:face?.side||'front',original:true,adjustment:{original:true,x:0,y:0,scale:100}}
    for(const color of keys)images.push({slot,face,transforms:[],transform,kind:slot.kind,color,original:true})
   continue
  }
 if(parts){
  const keys=slot.color_code?[slot.color_code]:slot.kind==='sku'?colors:['']
  for(const color of keys){
   const transforms=partLayers(slot,parts,adjust,adjustments,color)
   if(!transforms.length)continue
   const face=parts.find(p=>p.part===transforms[0].part)
   images.push({slot,face,transforms,transform:{...transforms[0],placements:transforms},kind:slot.kind,color})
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
 if(!preview){
 if(parts){
  const printed=new Set(images.flatMap(i=>i.transforms.map(t=>t.part)))
  const missing=parts.filter(p=>!printed.has(p.part)).map(p=>p.part)
  if(!parts.length||missing.length)throw Object.assign(Error('coverage'),{missing})
  for(const color of colors){
   const visible=new Set(images.filter(i=>!i.color||i.color===color).flatMap(i=>i.transforms.map(t=>t.part)))
   const absent=parts.filter(p=>!visible.has(p.part)).map(p=>color+' '+p.part)
   if(absent.length)throw Object.assign(Error('coverage'),{missing:absent})
  }
 }else if(design.faces.length>1){
  const missing=['front','back'].filter(side=>!images.some(i=>!i.original&&i.face.side===side))
  if(missing.length)throw Object.assign(Error('coverage'),{missing:missing.map(s=>s==='front'?'正面':'背面')})
 }
 // 每个颜色只需一个明确的选色图，不为另一面虚构同色 SKU。旧模板缺图时仍标记复用。
 function reuse(source,kind,color){
  for(const item of images.filter(i=>i.slot===source.slot&&i.kind===source.kind&&i.color===source.color)){
   images.push({...item,kind,color,transform:{...item.transform,fallback:true},transforms:item.transforms.map(t=>({...t,fallback:true}))})
  }
 }
 for(const color of colors){
  if(images.some(i=>i.kind==='sku'&&i.color===color))continue
  const match=images.find(i=>i.color===color&&!i.original)||images.find(i=>!i.color&&!i.original)
  if(!match)throw Object.assign(Error('coverage'),{missing:[color+' 选色图']})
  reuse(match,'sku',color)
 }
 for(const kind of ['main','detail'])if(!images.some(i=>i.kind===kind)){
  const source=images.find(i=>i.kind==='sku')
  if(!source)throw Error('coverage')
  reuse(source,kind,source.color)
 }
 }
 // 同一图位的正背印花一次合成，不能把两个半成品当成两张成品。
 for(const item of parts?[]:images.slice()){
  if(item.original||item.face.side!=='front')continue
  const back=images.find(i=>i.face.side==='back'&&i.slot===item.slot&&i.kind===item.kind&&i.color===item.color)
  if(!back)continue
  item.transforms=[...item.transforms,...back.transforms]
  item.transform={...item.transform,placements:item.transforms}
  item.back=back.face
  images.splice(images.indexOf(back),1)
 }
 if(!preview&&images.length>300)throw Error('limit')
 const codes=parts?undefined:productionPair(design)
 if(codes)for(const image of images)if(!image.original)image.transform.paired_print_codes=codes
 return images
}
// 只存本稿内的排列，保持图库图位、图文段落和颜色绑定不变。
export function ordered(items,order){
 if(!order?.length)return items
 if(order.length!==items.length||new Set(order).size!==items.length||order.some(i=>!Number.isInteger(i)||i<0||i>=items.length))return items
 return order.map(i=>items[i])
}
export function shuffled(items){
 const result=items.slice()
 for(let end=result.length-1;end>0;end--){
  const next=Math.floor(Math.random()*(end+1))
  ;[result[next],result[end]]=[result[end],result[next]]
 }
 if(result.length>1&&result.every((v,i)=>items[i]===v))result.push(result.shift())
 return result
}
export function newPictureOrder(colors,details,inserts){
 const order={}
 for(const [key,length] of Object.entries({sku:colors,detail:details,inserts})){
  if(length>1)order[key]=shuffled(Array.from({length},(_,i)=>i))
 }
 return order
}
export function orderedBlocks(blocks,order){
 if(!order?.length)return blocks
 const assets=ordered(blocks.filter(b=>b.kind==='asset'),order)
 let next=0
 return blocks.map(b=>b.kind==='asset'?assets[next++]:b)
}
// 旧稿的公共图片清单可能同时包含商品尺码表，尺码表始终单独展示。
export function insertAssets(draft){
 return (draft.product_detail?.asset_ids||[]).filter(id=>id!==draft.size_chart?.asset_id)
}
// images 是初稿固定图位。只在预览、导出和发布时展开选用的图片，不能用展开结果回写图库。
export function draftPictures(draft){
 const pool=new Map(draft.images.map(img=>[img.asset_id,img]))
 const layout=draft.picture_layout
 const main=draft.images.filter(i=>i.kind==='main').sort((a,b)=>Number(b.asset_id===draft.cover)-Number(a.asset_id===draft.cover))
 const chart=draft.images.filter(i=>i.transform.size_chart||i.asset_id===draft.chart_cover)
 const detail=draft.images.filter(i=>i.kind==='detail'&&!chart.includes(i))
 const selected=(ids,kind)=>ids.flatMap(id=>{
  const image=pool.get(id)
  return image&&!chart.includes(image)?[{...image,kind}]:[]
 })
 const sku=[]
 const colors=draft.colors??[...new Set(draft.images.filter(i=>i.kind==='sku').map(i=>i.color_code))]
 for(const color of ordered(colors,draft.picture_order?.sku)){
  const id=draft.sku_covers?.[color]
  const image=id?pool.get(id):!layout&&draft.images.find(i=>i.kind==='sku'&&i.color_code===color)
  if(image&&image.color_code===color&&!chart.includes(image))sku.push({...image,kind:'sku'})
 }
 return [...(layout?selected(layout.main,'main'):main),...sku,...(layout?selected(layout.detail,'detail'):ordered(detail,draft.picture_order?.detail)),...chart]
}
