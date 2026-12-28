import type {Shop} from '../model'
import type {DetailBlock} from './listing'
export type ShopReference = {
  detail:string; title:string; notes:string; prices:string[]; stocks:number[]; count:number; review:string[]
}
export type ShopProduct = {
  omit_template_images?:boolean
  shop:string; name:string; template?:string; chart:string; description:string; cid:string
  attributes:Record<string,string[]>; colors:string[]; sizes:string[]
  warehouse:string; brand:string; cod:boolean; cost:string; price:string; costTHB?:string; priceTHB?:string; stock:number
  weight:number; length:number; width:number; height:number
  plan?:string; inherit?:Section[]; source?:ShopReference; scheme?:string; sales_ref?:string; layout?:DetailBlock[]
}
export type ShopCatalog = {revision:number; shops:ShopProduct[]; templates:ShopProduct[]}
export const schemeKey=(p:ShopProduct)=>p.scheme?p.shop+':'+p.scheme:p.shop
export type ShopLink = {targets?:string[];scheme?:string;shop:string; name:string; group:string; revision:number}
export const sections = {
  description:'商品描述', category:'类目与属性', variants:'颜色与尺码',
  images:'默认套图与尺码图', pricing:'价格与库存', shipping:'包装与货到付款'
}
export type Section = keyof typeof sections
export const fields:Record<Section,(keyof ShopProduct)[]> = {
  description:['description','layout','omit_template_images'],category:['cid','attributes'],variants:['colors','sizes'],
  images:['template','chart'],pricing:['cost','price','costTHB','priceTHB','stock'],shipping:['weight','length','width','height','cod']
}
export const sectionsList=Object.keys(sections) as Section[]
export function copyFields(to:ShopProduct,from:ShopProduct,keys:Section[]){
  if(keys.includes('variants') && (JSON.stringify(to.colors)!==JSON.stringify(from.colors) ||
    JSON.stringify(to.sizes)!==JSON.stringify(from.sizes)))delete to.sales_ref
  for(const key of keys)for(const field of fields[key]){
    if(field==='cid'&&to.cid!==from.cid){delete to.sales_ref;delete to.source}
    if(from[field]===undefined)delete to[field]
    else Object.assign(to,{[field]:JSON.parse(JSON.stringify(from[field]))})
  }
}
// 只为本店或本款公共库中的重名副本追加序号，保留其他店铺的一致命名。
function copyName(name:string,existing:ShopProduct[]){
  const used=new Set(existing.map(p=>p.name))
  const base=Array.from(name).slice(0,120).join('')
  if(!used.has(base))return base
  const stem=Array.from(base).slice(0,108).join('')
  let n=2
  while(used.has(stem+' · 副本 '+n))n++
  return stem+' · 副本 '+n
}
// 原店铺的仓库、品牌、样板和销售映射不属于可复制字段。首套仍使用历史的纯店号键。
export function copyScheme(from:ShopProduct,shop:string,existing:ShopProduct[],name:string){
  const siblings=shop?existing.filter(p=>p.shop===shop):existing
  const result:ShopProduct={shop:shop||crypto.randomUUID(),name:copyName(name,siblings),warehouse:'',brand:shop?'0':'',description:'',cid:'',template:'',chart:'',
    colors:[],sizes:[],attributes:{},price:'',cost:'',stock:0,weight:0,length:0,width:0,height:0,cod:false}
  if(shop&&siblings.length)result.scheme=crypto.randomUUID()
  copyFields(result,from,sectionsList)
  return result
}

// 当前接口仅支持 TikTok 泰国站。保留暂不可用店铺下已有的方案，禁止挪到其他店号。
export function groupSchemes(rows:ShopProduct[],available:Shop[]){
  const groups=new Map<string,{shop:string;name:string;available:boolean;items:ShopProduct[]}>()
  for(const s of available)groups.set(s.external_shop_id,{shop:s.external_shop_id,name:s.name,available:true,items:[]})
  for(const row of rows){
    const group=groups.get(row.shop)
    if(group)group.items.push(row)
    else groups.set(row.shop,{shop:row.shop,name:'店铺 '+row.shop,available:false,items:[row]})
  }
  return [...groups.values()]
}
export async function shopCatalog(style:string,document?:ShopCatalog){
  const r=await window.pod.source<ShopCatalog>('composition',JSON.parse(JSON.stringify({
    op:document?'saveShopCatalog':'shopCatalog',style,document
  })))
  if(!r.ok)throw Error(r.detail||'刊登配置读取或保存失败，请检查权限和版本后重试')
  if(!Array.isArray(r.value?.shops)||!Array.isArray(r.value?.templates))throw Error('未读到刊登配置，请检查工作台版本')
  // 旧版标题已不再使用。保留关联标记，供首次保存时确认。
  for(const p of [...r.value.templates,...r.value.shops]){
    p.template??=''
    if('title' in p)delete p.title
  }
  return r.value
}
export function variantProblem(p:ShopProduct,variants:{color_code:string;size_code:string}[],templates:{template_version_id:string}[]){
  if(p.template&&!templates.some(t=>t.template_version_id===p.template))return '默认套图不可用，请在「图片与销售规格」中更换或清空'
  const rows=variants.filter(v=>p.colors.includes(v.color_code)&&p.sizes.includes(v.size_code))
  if(!rows.length||new Set(rows.map(r=>r.color_code)).size!==p.colors.length||new Set(rows.map(r=>r.size_code)).size!==p.sizes.length)return '所选颜色或尺码已不可用'
  return ''
}
