import type {Draft} from '../ProductDraftPage.vue'
import type {ProductDraft} from './page'
import {schemeKey,type ShopProduct} from './shopProducts'
import {record} from './tk'
import {productConfig} from './draftRevision'

// 键与生成时选用的店铺方案一致，另选同店其他方案时不能串用。
type Sale={origin_price?:string;price?:string;price_thb?:string;stock?:number}
export type ShopEdit=Partial<Pick<ShopProduct,'stock'|'cod'|'warehouse'|'brand'|'attributes'|'sales_ref'|'weight'|'length'|'width'|'height'>> & {
 title_th?:string;description_th?:string;overrides?:Record<string,Sale>
}
export function editFor(d:Draft,p:ShopProduct):ShopEdit{
 const key=schemeKey(p)
 return d.shop_product?.targets?.includes(key)?d.shop_edits?.[key]||{}:{}
}
export function shopPlan(d:Draft,p:ShopProduct):ShopProduct{
 const {title_th,description_th,overrides,...fields}=editFor(d,p)
 return {...p,...fields,priceTHB:p.priceTHB||String(record(d.base).delivery_price_thb||'')}
}
export function shopContent(d:Draft,p:ShopProduct):Pick<Draft,'title_th'|'description_th'>&{overrides:NonNullable<Draft['overrides']>}{
 const edit=editFor(d,p)
 return {
  title_th:edit.title_th??d.title_th,description_th:edit.description_th??d.description_th,
  overrides:Object.fromEntries(Object.entries(edit.overrides||{}).map(([sku,{origin_price,...row}])=>[sku,{...row,originPrice:origin_price}]))
 }
}
// 只取当前店的资料。切换店铺时重建表单，避免沿用来源店的属性、仓库和样板编号。
export function openShop(d:Draft,original:ShopProduct){
 const plan=shopPlan(d,original),id=plan.shop
 const config=productConfig(d)
 config.category_id=plan.cid
 config.weight_g=plan.weight
 config.price=plan.price
 config.currency='CNY'
 config.logistics={packageLength:plan.length,packageWidth:plan.width,packageHeight:plan.height,
  originPrice:plan.cost,originCurrency:'CNY',priceTHB:plan.priceTHB}
 const axis=(attr:string)=>({attr,values:{}})
 config.attributes={miaoshou:{cid:plan.cid},pending_tk:{version:2,cid:plan.cid,shop_ids:[id],stock:plan.stock,cod:plan.cod,
  warehouses:{[id]:plan.warehouse},values:{[id]:{brand:plan.brand==='0'?'':plan.brand,manufacturer:'',person:''}},
  sales_ref:plan.sales_ref,choices:{product:JSON.parse(JSON.stringify(plan.attributes||{})),color:axis('100000'),size:axis('100007')}}}
 const content=shopContent(d,plan)
 for(const row of d.skus)content.overrides[row.sku]??={}
 const draft:Draft={...d,...content,base:{...d.base,style:{...d.base.style,price:Number(plan.price),currency:'CNY',logistics:config.logistics}}}
 return {original,config,draft,ownText:editFor(d,plan).title_th!=null}
}
export type ShopForm=ReturnType<typeof openShop>
type Selection={attributes:ShopProduct['attributes'];warehouse:string;brand:string;stock:number;cod:boolean;sales_ref?:string}
function selected(attrs:ShopProduct['attributes']){
 return Object.fromEntries(Object.entries(attrs||{}).filter(([,ids])=>ids?.length).map(([k,v])=>[k,[...v].sort()]))
}
// 只记录本稿实际改动的字段。切店不会触发保存，也不会冻结没有修改的店铺方案。
export function collectEdit(form:ShopForm,selection:Selection){
 const {original:p,config:c,draft:d}=form
 const edit:ShopEdit={}
 if(form.ownText){edit.title_th=d.title_th;edit.description_th=d.description_th}
 for(const key of ['warehouse','brand','sales_ref'] as const){
  if(selection[key]&&selection[key]!==p[key])edit[key]=selection[key]
 }
 if(selection.cod!==Boolean(p.cod))edit.cod=selection.cod
 if(selection.stock!==p.stock)edit.stock=selection.stock
 const attrs=selected(selection.attributes)
 if(JSON.stringify(attrs)!==JSON.stringify(selected(p.attributes)))edit.attributes=attrs
 const dims=dimensions(c)
 for(const k of ['weight','length','width','height'] as const)if(dims[k]!==p[k])edit[k]=dims[k]
 for(const [sku,v] of Object.entries(d.overrides||{})){
  const stock=String(v.stock)===''?undefined:v.stock
  if(!v.originPrice&&!v.price&&!v.price_thb&&stock==null)continue
  edit.overrides??={}
  edit.overrides[sku]={origin_price:v.originPrice||undefined,price:v.price||undefined,price_thb:v.price_thb||undefined,stock}
 }
 return edit
}
function dimensions(c:ProductDraft){
 return {weight:c.weight_g,length:Number(c.logistics.packageLength),width:Number(c.logistics.packageWidth),height:Number(c.logistics.packageHeight)}
}
