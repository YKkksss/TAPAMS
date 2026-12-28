import type {Draft} from '../ProductDraftPage.vue'
import {draftPictures,ordered,insertAssets} from '../../workbench/composition-layout.mjs'
import {record} from './tk'

export type Picture=Draft['images'][number]
export type Area='main'|'detail'|'sku'
export const areaNames={main:'主图与轮播图',detail:'详情图',sku:'选色图'}
export function isPrint(img:Picture){
 const t=img.transform
 return !t.size_chart&&(!t.original||!!t.placements?.length)
}
export function sides(img:Picture){
 const t=img.transform
 const values=new Set(t.placements?.map(v=>v.side)||[])
 if(!values.size)values.add(t.side)
 return values
}
export function sideName(img:Picture){
 const all=sides(img)
 return all.size>1?'正背面':all.has('back')?'背面':all.has('front')?'正面':'商品图'
}
function defaults(d:Draft,kind:Area){
 const rows=d.images.filter(i=>i.kind===kind&&!i.transform.size_chart&&i.asset_id!==d.chart_cover)
 if(kind!=='sku')return rows
 return rows.filter((i,n)=>rows.findIndex(v=>v.color_code===i.color_code)===n)
}
function useLayout(d:Draft){
 if(!d.picture_layout){
  const active=draftPictures(d)
  if(d.picture_order)delete d.picture_order.detail
  d.picture_layout={
   main:active.filter(i=>i.kind==='main').map(i=>i.asset_id),
   detail:active.filter(i=>i.kind==='detail'&&!i.transform.size_chart&&i.asset_id!==d.chart_cover).map(i=>i.asset_id)
  }
 }
 return d.picture_layout
}
export function canUse(d:Draft,img:Picture,kind:Area,color:string){
 if(!isPrint(img)||d.picture_types?.[img.slot_id]==='size'||img.asset_id===d.chart_cover||img.asset_id===d.size_chart?.asset_id)return false
 if(kind==='sku'&&(!color||color!==img.color_code))return false
 return kind==='detail'||img.kind!=='detail'||!!d.square_details?.includes(img.asset_id)
}
// 公共详情素材和详情中插入的尺码表也占用发布时的图片额度。
export function detailLimit(d:Draft){
 const layout=record(d.base.style.attributes?.product_detail).layout
 const chart=d.chart_cover||d.images.find(i=>i.transform.size_chart)?.asset_id||d.size_chart?.asset_id
 const extra=Array.isArray(layout)?layout.filter(b=>['asset','chart'].includes(String(record(b).kind))).length:
  (d.product_detail?.asset_ids||[]).filter(id=>id!==chart).length
 return Math.max(0,30-extra)
}
export function setPictures(d:Draft,kind:Area,ids:string[],color=''){
 const layout=useLayout(d)
 if(kind==='sku'){
  d.sku_covers??={}
  if(ids.length)d.sku_covers[color]=ids[0]
  else delete d.sku_covers[color]
 }else{
  layout[kind]=ids
  if(kind==='main')d.cover=ids[0]
 }
}
export function resetArea(d:Draft,kind:Area){
 const images=defaults(d,kind)
 if(kind==='sku'){
  if(d.picture_order)delete d.picture_order.sku
  useLayout(d)
  d.sku_covers=Object.fromEntries(images.map(i=>[i.color_code,i.asset_id]))
 }else setPictures(d,kind,images.map(i=>i.asset_id))
}
export function usedAsCover(d:Draft,id:string){
 return d.picture_layout?.main.includes(id)||Object.values(d.sku_covers||{}).includes(id)
}
export function selectChart(d:Draft,id:string){
 if(id&&usedAsCover(d,id))return
 if(d.picture_order?.detail)useLayout(d)
 if(d.picture_layout){
  const previous=d.chart_cover
  const layout=d.picture_layout
  layout.detail=layout.detail.filter(v=>v!==id)
  if(previous&&d.images.some(i=>i.asset_id===previous&&!i.transform.size_chart)&&layout.detail.length<detailLimit(d))layout.detail.push(previous)
 }
 d.chart_cover=id||undefined
}

export function descriptionImages(d:Draft){
 const layout=record(d.base.style.attributes?.product_detail).layout
 const ids=Array.isArray(layout)?layout.flatMap(b=>b.kind==='asset'&&b.id?[String(b.id)]:[]):insertAssets(d)
 return ordered(ids,d.picture_order?.inserts)
}
