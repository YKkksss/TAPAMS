export const clamp=(v,a,b)=>Math.max(a,Math.min(v,b))
const box=v=>v && [v.x,v.y,v.width,v.height].every(Number.isFinite) && v.width>0 && v.height>0 && v.x>=0 && v.y>=0 && v.x+v.width<=1.001 && v.y+v.height<=1.001
export function layout(slot,face,adjust,adjustments=[],color=''){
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
   return {region_index:regionIndex,x:clamp(from.x+from.width/2+(override?0:adjust.x/100),width/2,1-width/2),
    y:clamp(from.y+from.height/2+(override?0:adjust.y/100),height/2,1-height/2),width,height,
    angle:(override?.placement.rotation_deg??base.rotation_deg??0),side:face.side,original:from!==base,
    adjustment:override?{original:false,x:0,y:0,scale:100,placement:{...override.placement}}:{original:!!adjust.original,x:adjust.x,y:adjust.y,scale:adjust.scale}}
 }).filter(Boolean)
}
export function plan(template,design,colors,adjust,adjustments=[],preview=false){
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
 if(!preview){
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
 if(!preview&&images.length>300)throw Error('limit')
 return images
}
