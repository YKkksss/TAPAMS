import {clamp,type Frame,type Layer} from '../../workbench/composition-layout.mjs'
import type {Draft,Template,Placement,RegionAdjustment} from '../CompositionPage.vue'

// 旧稿没有 region_index 时，按同一面别的出现顺序还原。
export function restoreLayers(draft:Draft,template:Template){
 const out:RegionAdjustment[]=[]
 for(const image of draft.images){
  if(image.transform.fallback)continue
  const slot=template.slots.find(s=>s.id===image.slot_id)
  if(!slot)continue
  const regions=Array.isArray(slot.regions)?slot.regions:slot.regions?.placements||[]
  const used=new Set<number>()
  const entries='placements' in image.transform&&Array.isArray(image.transform.placements)?image.transform.placements:[image.transform]
  for(const raw of entries as Partial<Layer>[]){
   const {x,y,width,height,side}=raw
   if(!side||x==null||y==null||!width||!height||![x,y,width,height].every(Number.isFinite))continue
   const i=raw.region_index??regions.findIndex((r,i)=>r.side===side&&!used.has(i))
   if(regions[i]?.side!==side)continue
   used.add(i)
   out.push({slot_key:slot.slot_key,color_code:image.color_code||undefined,side,region_index:i,source:'manual',
    placement:{x:Math.max(0,x-width/2),y:Math.max(0,y-height/2),width,height,rotation_deg:raw.angle||0}})
  }
 }
 return out
}

export function imageLoader(){
 const cache=new Map<string,Promise<HTMLImageElement>>()
 async function read(id:string,large:boolean){
  const res=await (large?window.pod.canvasPreview(id):window.pod.assetPreview(id))
  if(!res.ok)throw Error('图片读取失败')
  const img=new Image()
  img.src=res.value
  await img.decode()
  return img
 }
 return (id:string,large:boolean)=>{
  const key=String(large)+id
  let task=cache.get(key)
  if(task){cache.delete(key);cache.set(key,task);return task}
  task=read(id,large)
  cache.set(key,task)
  task.catch(()=>{if(cache.get(key)===task)cache.delete(key)})
  const largeKeys=[...cache.keys()].filter(key=>key.startsWith('true'))
  if(largeKeys.length>6)cache.delete(largeKeys[0])
  if(cache.size>40)cache.delete(cache.keys().next().value!)
  return task
 }
}

export function region(frame:Frame,layer:Layer):Placement{
 const raw=frame.slot.regions
 const r=(Array.isArray(raw)?raw:raw?.placements)?.[layer.region_index]
 const base=r?.placement||r!
 return {x:base.x!,y:base.y!,width:base.width!,height:base.height!,rotation_deg:base.rotation_deg||0}
}
export function match(row:RegionAdjustment,frame:Frame,layer:Layer){
 return row.slot_key===frame.slot.slot_key&&row.side===layer.side&&(row.region_index??0)===layer.region_index&&(row.color_code||'')===frame.color
}
export function adjustment(frame:Frame,layer:Layer,placement:Placement):RegionAdjustment{
 return {slot_key:frame.slot.slot_key,side:layer.side,source:'manual',region_index:layer.region_index,color_code:frame.color||undefined,placement}
}
export const degrees=(angle:number)=>((angle+540)%360)-180
// 组合贴图和可印区域共用旋转手势，坐标相对于框中心，靠近直角时吸附。
export function dragAngle(angle:number,fromX:number,fromY:number,toX:number,toY:number){
 const offset=Math.atan2(toY,toX)-Math.atan2(fromY,fromX)
 const next=degrees(angle+offset*180/Math.PI)
 const snapped=Math.round(next/90)*90
 return Math.abs(next-snapped)<2?snapped:next
}
export function relativePlacement(from:Placement,to:Placement,p:Placement):Placement{
 const width=clamp(to.width*p.width/from.width,.01,1),height=clamp(to.height*p.height/from.height,.01,1)
 return {width,height,x:clamp(to.x+(p.x-from.x)*to.width/from.width,0,1-width),
  y:clamp(to.y+(p.y-from.y)*to.height/from.height,0,1-height),
  rotation_deg:degrees(to.rotation_deg+p.rotation_deg-from.rotation_deg)}
}
export function extent(w:number,h:number,angle:number){
 const a=angle*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a))
 return {w:c*w+s*h,h:s*w+c*h}
}
// 与高清合成一致：在给定框内等比缩放，绕中心旋转，再把旋转后的边界约束到成品图内。
export function fitted(layer:Layer,art:HTMLImageElement,ratio:number){
 const aspect=art.naturalWidth/art.naturalHeight/ratio
 const width=Math.min(layer.width,layer.height*aspect),height=width/aspect
 const box=extent(width*ratio,height,layer.angle)
 return {...layer,width,height,x:clamp(layer.x,box.w/ratio/2,1-box.w/ratio/2),y:clamp(layer.y,box.h/2,1-box.h/2)}
}
