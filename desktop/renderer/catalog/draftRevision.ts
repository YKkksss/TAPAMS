import type {Draft} from '../ProductDraftPage.vue'
import type {ProductDraft} from './page'
import {record} from './tk'

// 手动编辑与自动核对共用相同的版本合并、图片及价格保存规则。
export function main(d:Draft){return d.images.find(i=>i.asset_id===(d.picture_layout?.main[0]||d.cover))||d.images.find(i=>i.kind==='main')}
export function effectiveDraft(row:Draft){
 const value=row.settings
 if(!value)return row
 const style=row.base.style
 const attributes={...style.attributes,...value.attributes}
 if(!value.attributes.pending_tk)delete attributes.pending_tk
 return {...row,base:{...row.base,style:{...style,attributes,logistics:{...style.logistics,...value.package}}}}
}
export function productConfig(d:Draft):ProductDraft{
 const style=effectiveDraft(d).base.style
 return JSON.parse(JSON.stringify({platform:'Tiktok shop',site:'TH',category_id:d.settings?.category_id||record(style.attributes?.miaoshou).cid||'',schema_version:'catalog-v1',
  style_code:d.base.style_code,name:d.base.name,weight_g:d.weight_g??style.weight_g,price:String(style.price),currency:style.currency,
  logistics:style.logistics||{},attributes:style.attributes||{},variants:d.skus.map(s=>({...s,color_label:s.color_code,size_label:s.size_code}))}))
}
export function setDraftConfig(d:Draft,c:ProductDraft){
 const values:Record<string,number>={}
 for(const key of ['packageLength','packageWidth','packageHeight']){
  const n=Number(c.logistics[key])
  if(n>0&&n<=1000)values[key]=n
 }
 d.settings={category_id:String(c.category_id),package:values,attributes:Object.fromEntries(Object.entries(c.attributes).filter(([k])=>['miaoshou','miaoshou_metadata','pending_tk'].includes(k)))}
 d.weight_g=c.weight_g
}
export function cloneDraft(d:Draft):Draft{
 const copy:Draft=JSON.parse(JSON.stringify(d))
 copy.cover=main(d)?.asset_id
 copy.sku_covers??={}
 if(!copy.picture_layout)for(const image of copy.images)if(image.kind==='sku')copy.sku_covers[image.color_code]??=image.asset_id
 copy.weight_g??=d.base.style.weight_g
 copy.overrides??={}
 for(const row of d.skus)copy.overrides[row.sku]??={}
 return copy
}
export function normalizeDraft(d:Draft):Draft{
 d.colors??=[...new Set(d.skus.map(v=>v.color_code))]
 const overrides=d.overrides
 if(!overrides)return d
 d.overrides=Object.fromEntries(Object.entries(overrides).map(([sku,value])=>{
  const wire=value as typeof value & {origin_price?:string}
  return [sku,{originPrice:wire.originPrice??wire.origin_price,price:wire.price,price_thb:wire.price_thb,stock:wire.stock}]
 }))
 return d
}
export async function persistRevision(d:Draft){
 const localOverrides=Object.fromEntries(Object.entries(d.overrides||{}).map(([k,v])=>[k,{originPrice:v.originPrice?String(v.originPrice):undefined,price:v.price?String(v.price):undefined,price_thb:v.price_thb||undefined,stock:String(v.stock)===''?undefined:v.stock}]))
 const overrides=Object.fromEntries(Object.entries(localOverrides).map(([k,v])=>[k,{origin_price:v.originPrice,price:v.price,price_thb:v.price_thb,stock:v.stock}]))
 const revision={
  id:d.id,previous:d.revision||1,request_id:crypto.randomUUID(),title_th:d.title_th,description_th:d.description_th,
  cover:d.cover,weight_g:d.weight_g,settings:d.settings,shop_edits:d.shop_edits,images:d.images,picture_layout:d.picture_layout,
  picture_order:d.picture_order,sku_covers:d.sku_covers,chart_cover:d.chart_cover,overrides
 }
 const reply=await window.pod.source<{revision:number;id:string}>('composition',JSON.parse(JSON.stringify({op:'revision',revision})))
 if(!reply.ok)throw Error('保存未确认，请刷新发布稿核对版本')
 const result=reply.value
 if(result?.id!==d.id||result.revision!==(d.revision||1)+1)throw Error('修订未确认，请刷新后核对')
 d.revision=result.revision;d.overrides=localOverrides
}
