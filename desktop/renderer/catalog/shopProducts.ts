import type {DetailBlock} from './listing'
export type ShopReference = {
  detail:string; title:string; notes:string; prices:string[]; stocks:number[]; count:number; review:string[]
}
export type ShopProduct = {
  omit_template_images?:boolean
  shop:string; name:string; template:string; chart:string; description:string; cid:string
  attributes:Record<string,string[]>; colors:string[]; sizes:string[]
  warehouse:string; brand:string; cod:boolean; cost:string; price:string; costTHB?:string; priceTHB?:string; stock:number
  weight:number; length:number; width:number; height:number
  plan?:string; inherit?:Section[]; source?:ShopReference; scheme?:string; sales_ref?:string; layout?:DetailBlock[]
}
export type ShopCatalog = {revision:number; shops:ShopProduct[]; templates:ShopProduct[]}
export const schemeKey=(p:ShopProduct)=>p.scheme?p.shop+':'+p.scheme:p.shop
export type ShopLink = {scheme?:string;shop:string; name:string; group:string; revision:number}
export const sections = {
  description:'商品描述', category:'类目与属性', variants:'颜色与尺码',
  images:'图片模板', pricing:'价格与库存', shipping:'包装与货到付款'
}
export type Section = keyof typeof sections
export const fields:Record<Section,(keyof ShopProduct)[]> = {
  description:['description','layout','omit_template_images'],category:['cid','attributes'],variants:['colors','sizes'],
  images:['template','chart'],pricing:['cost','price','costTHB','priceTHB','stock'],shipping:['weight','length','width','height','cod']
}
export const sectionsList=Object.keys(sections) as Section[]
export function copyFields(to:ShopProduct,from:ShopProduct,keys:Section[]){
  for(const key of keys)for(const field of fields[key]){
    if(field==='cid'&&to.cid!==from.cid){delete to.sales_ref;delete to.source}
    if(from[field]===undefined)delete to[field]
    else Object.assign(to,{[field]:JSON.parse(JSON.stringify(from[field]))})
  }
}
// 已有店铺只自动跟随内容一致的字段组，避免把同类目不同售价、包装等差异覆盖掉。
export function matchingSections(shop:ShopProduct,plan:ShopProduct){
  return sectionsList.filter(key=>fields[key].every(field=>JSON.stringify(shop[field])===JSON.stringify(plan[field])))
}
export function linkPlan(shop:ShopProduct,plan?:ShopProduct,keys:Section[]=[]){
  if(!plan){
    delete shop.plan
    delete shop.inherit
    return
  }
  shop.plan=plan.shop
  shop.inherit=[...keys]
  copyFields(shop,plan,keys)
}
export async function shopCatalog(style:string,document?:ShopCatalog){
  const r=await window.pod.source<ShopCatalog>('composition',JSON.parse(JSON.stringify({
    op:document?'saveShopCatalog':'shopCatalog',style,document
  })))
  if(!r.ok)throw Error(r.detail||'刊登配置读取或保存失败，请检查权限和版本后重试')
  if(!Array.isArray(r.value?.shops)||!Array.isArray(r.value?.templates))throw Error('未读到刊登配置，请检查工作台版本')
  // 兼容旧配置，保留描述和样板来源，忽略旧的标题及其继承标记。
  for(const p of [...r.value.templates,...r.value.shops]){
    if('title' in p)delete p.title
    if(p.inherit){
      const legacy:string[]=p.inherit
      p.inherit=sectionsList.filter(k=>legacy.includes(k)||(k==='description'&&legacy.includes('text')))
    }
  }
  return r.value
}
export function variantProblem(p:ShopProduct,variants:{color_code:string;size_code:string}[],templates:{template_version_id:string}[]){
  if(!templates.some(t=>t.template_version_id===p.template))return '图片模板已变更，请重新选择'
  const rows=variants.filter(v=>p.colors.includes(v.color_code)&&p.sizes.includes(v.size_code))
  if(!rows.length||new Set(rows.map(r=>r.color_code)).size!==p.colors.length||new Set(rows.map(r=>r.size_code)).size!==p.sizes.length)return '所选颜色或尺码已不可用'
  return ''
}
