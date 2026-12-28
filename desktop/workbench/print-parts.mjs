// 同款的所有底图按部位名称对应。老模板仅有面别，保留原来的正背印法。
export const defaultPart=side=>side==='back'?'后背大图':'前胸大图'
export const partName=region=>region.part||defaultPart(region.side)
export const presets=[
 ['前胸大图','front'],['左胸小标','front'],['右胸小标','front'],['前下摆','front'],
 ['左前下摆','front'],['右前下摆','front'],
 ['后背大图','back'],['后领小标','back'],['左袖','front'],['右袖','front']
].map(([part,side])=>({part,side}))
export function validPart(part){
 return typeof part==='string'&&part.length>0&&part===part.trim()&&Array.from(part).length<=24&&!/[\u0000-\u001f\u007f-\u009f]/u.test(part)
}
export function printParts(template){
 const parts=new Map()
 for(const slot of template.slots){
  if(slot.processing==='original')continue
  const rows=slot.regions?.placements||slot.regions
  if(!Array.isArray(rows))continue
  for(const r of rows){
   if(!r||!['front','back'].includes(r.side))continue
   const part=partName(r)
   if(!parts.has(part))parts.set(part,{part,side:r.side})
  }
 }
 return [...parts.values()]
}

// 只有明确命名过的模板才打开部位选择。旧模板继续正背全贴。
export function namedTemplate(template){
 return template.slots.some(s=>s.processing!=='original'&&(s.regions?.placements||s.regions||[]).some?.(r=>r?.part))
}
export function sourceFaces(design){
 const paired=design.pendingPair||design.face_mode==='pair'&&design.faces.every(f=>f.quality?.paired_from_version_id&&f.quality?.paired_from_print_code)
 return design.faces.map(f=>({
  version_id:paired?f.quality.paired_from_version_id:design.version_id,
  source_side:f.side,print_code:paired?f.quality.paired_from_print_code:design.print_code,
  art_asset_id:f.art_asset_id
 }))
}
export function initialParts(template,design){
 const available=printParts(template)
 return sourceFaces(design).flatMap(({source_side,version_id})=>{
  const candidates=available.filter(p=>p.side===source_side)
  const p=candidates.find(p=>p.part===defaultPart(source_side))||(candidates.length===1?candidates[0]:undefined)
  return p?[{...p,version_id,source_side}]:[]
 })
}
export function productionParts(design){
 const parts=design?.faces?.[0]?.quality?.print_parts
 return Array.isArray(parts)&&parts.length?parts:undefined
}
export function needsPartCode(choices,design){
 const faces=sourceFaces(design)
 return choices.length!==faces.length||!faces.every(f=>choices.some(p=>p.side===f.source_side&&p.part===defaultPart(p.side)&&p.source_side===f.source_side&&p.version_id===f.version_id))
}
export function partProblem(choices,design){
 if(!choices.length)return '请选择要贴图的部位'
 for(const f of sourceFaces(design)){
  if(!choices.some(p=>p.version_id===f.version_id&&p.source_side===f.source_side))
   return '请给'+(f.source_side==='front'?'正面':'背面')+'印花 '+f.print_code+' 选择一个部位'
 }
 return ''
}
// 预览与正式渲染共用绑定规则。编号和素材均取自已审核版本，不读取表单提供的资源地址。
export function bindParts(template,design,choices,designs,preview=false){
 if(choices===undefined)return design
 const available=printParts(template)
 if(!Array.isArray(choices)||choices.length>32||new Set(choices.map(c=>c.part)).size!==choices.length)throw Error('parts')
 const parts=choices.map(({part,side,version_id,source_side})=>{
  if(!available.some(p=>p.part===part&&p.side===side))throw Error('parts')
  const src=designs.find(d=>d.version_id===version_id)
  if(!src||src.state!=='approved'||src.review_decision!=='approve'||!/^\d+$/.test(src.print_code)||
    !['uploaded','generated'].includes(src.origin)||productionParts(src)||src.faces.some(f=>f.quality?.paired_from_version_id))throw Error('approval')
  const face=src.faces.find(f=>f.side===source_side)
  if(!face?.art_asset_id)throw Error('approval')
  return {part,side,version_id,source_side,art_asset_id:face.art_asset_id,print_code:src.print_code}
 })
 if(!preview&&partProblem(parts,design))throw Error('parts')
 parts.sort((a,b)=>a.part<b.part?-1:a.part>b.part?1:0)
 return {...design,parts}
}
export function partKey(parts){
 return JSON.stringify(parts.map(({part,side,version_id,source_side})=>[part,side,version_id,source_side])
  .sort(([a],[b])=>a<b?-1:a>b?1:0))
}
export function draftParts(draft){
 const byPart=new Map()
 for(const img of draft.images){
  if(!Array.isArray(img.transform?.placements))continue
  for(const p of img.transform.placements)if(p?.part&&p.print_code)byPart.set(p.part,p)
 }
 return [...byPart.values()]
}
