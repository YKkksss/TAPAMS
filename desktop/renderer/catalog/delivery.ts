import {shallowRef} from 'vue'
import type {Draft} from '../ProductDraftPage.vue'
import type {ShopProduct} from './shopProducts'
import {resolveReference} from './salesLibrary'
import {appliesTH,buildProductAttributes,flag,list,normalizeAttributes,record,requiredCertificates,shopSalePlan,warehouses,type Data} from './tk'

type Variant={color_code:string;size_code:string}
type Snapshot={category:Data;locations:Data;at:string;ids:string[];brands:Record<string,string[]>}
type Scope={style:string;cid:string;ids:string[];brands?:string[]}
type Result={ok:boolean;value?:unknown;detail?:string}
export type Match={problem:string;snapshot?:Snapshot;sales?:unknown;ref?:string;attributes?:Data[];warehouse?:string;chartRequired?:boolean;cod?:boolean}
const key=(style:string,cid:string,shop:string)=>JSON.stringify([style,cid,shop])
function unwrap(reply:Result){
 const r=record(reply.value),at=String(r.fetched_at||'')
 if(!reply.ok||r.source==='fallback'||!r.source||!(Date.parse(at)>Date.now()-900000))throw Error(reply.detail||'资料过期或不可用，请重新检测')
 return {data:record(r.data),at}
}

// 一组同款同类目共用一次读取，规格、品牌和仓库仍按外部店号隔离。
export function useDeliveryChecks(){
 const results=shallowRef<Record<string,Snapshot|string>>({})
 const loading=shallowRef(false)
 let version=0
 async function inspect(requests:Scope[],refresh=false){
  const run=++version
  results.value={}
  loading.value=true
  const scopes=new Map<string,Scope>()
  for(const r of requests){
   const k=JSON.stringify([r.style,r.cid]),previous=scopes.get(k)
   scopes.set(k,{...r,ids:[...new Set([...(previous?.ids||[]),...r.ids])],brands:[...new Set([...(previous?.brands||[]),...(r.brands||[])])]})
  }
  const next:Record<string,Snapshot|string>={}
  try{
   for(const {style,cid,ids,brands} of scopes.values()){
    if(!style||!/^\d+$/.test(cid))continue
    for(let i=0;i<ids.length;i+=100){
     if(run!==version)return
     const shop_ids=ids.slice(i,i+100)
     try{
      const category=unwrap(await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(cid),shop_ids,style_code:style,refresh}))
      const wh=unwrap(await window.pod.miaoshouTkWarehouses({shop_ids,refresh}))
      const snapshot:Snapshot={category:category.data,locations:wh.data,at:category.at,ids:shop_ids,brands:{}}
      for(const id of shop_ids){
       if(run!==version)return
       if(brands?.includes(id)){
        try{
         const b=unwrap(await window.pod.miaoshouTkBrands({shop_id:id,refresh}))
         snapshot.brands[id]=list(b.data.brandList).filter(v=>v.authorizedStatus==='AUTHORIZED').map(v=>String(v.brandId))
        }catch{snapshot.brands[id]=[]}
       }
       next[key(style,cid,id)]=snapshot
      }
     }catch(e){
      for(const id of shop_ids)next[key(style,cid,id)]=e instanceof Error?e.message:'店铺资料读取失败'
     }
    }
   }
  }finally{
   if(run===version){results.value=next;loading.value=false}
  }
 }
 function match(p:ShopProduct,style:string,rows:Variant[],shop=p.shop,copy=false):Match{
  if(!p.cid)return {problem:'请选择商品类目'}
  if(loading.value)return {problem:'正在检测…'}
  const data=results.value[key(style,p.cid,shop)]
  if(!data||typeof data==='string')return {problem:data||'未取得本店类目资料'}
  return checkScheme(data,p,style,rows,shop,copy)
 }
 return {inspect,match,loading}
}

export function checkScheme(snapshot:Snapshot,p:ShopProduct,style:string,variants:Variant[],shop=p.shop,copy=false):Match{
 try{
  const rows=variants.filter(v=>p.colors.includes(v.color_code)&&p.sizes.includes(v.size_code))
  if(!rows.length||new Set(rows.map(v=>v.color_code)).size!==p.colors.length||new Set(rows.map(v=>v.size_code)).size!==p.sizes.length)throw Error('颜色或尺码不完整')
  const meta=record(snapshot.category.categoryMetadata),rules=record(meta.categoryConfig)
  const attrs=normalizeAttributes(meta.categoryProductAttrList).filter(appliesTH)
  if(!attrs.length)throw Error('当前店铺未取得该类目属性')
  const axes=normalizeAttributes(meta.categorySaleAttrList)
  if(!Array.isArray(meta.categorySaleAttrList)||axes.some(a=>flag(a.isMandatory)&&!['100000','100007'].includes(a.attrId)))throw Error('销售规格规则不兼容')
  const pick=resolveReference(snapshot.category,shop,p.cid,style,rows,copy?'':p.sales_ref)
  if(pick.problem)throw Error(pick.problem)
  if(!pick.sales||pick.state==='invalid')throw Error('当前店铺缺少该类目可用的同款规格样板')
  const {choices}=shopSalePlan(pick.sales,shop,p.cid,style,rows)
  choices.product=p.attributes
  if(Object.keys(p.attributes).some(id=>p.attributes[id].length&&!attrs.some(a=>a.attrId===id)))throw Error('存在已失效的产品属性')
  if(attrs.some(a=>Object.keys(record(record(a).requirementConditions)).length)||requiredCertificates(attrs,choices,rules).length||
    flag(rules.eprIsRequired)||flag(rules.manufacturerIsRequired)||flag(rules.responsiblePersonIsRequired))throw Error('需先核实类目条件或资质')
  const attributes=buildProductAttributes(attrs,choices)
  if(!attributes.length)throw Error('请补充产品属性')
  const cod=flag(rules.codIsSupported??rules.isSuppCod)
  if(p.cod&&!cod)throw Error('当前类目不支持货到付款')
  const location=list(snapshot.locations.shopWarehouseList).find(v=>String(v.shopId)===shop)
  const active=new Set(list(location?.warehouseList).filter(w=>(!w.shopId||String(w.shopId)===shop)&&
   /^(1|true|active|effective|available|enabled|normal)$/i.test(String(w.warehouseEffectStatus))).map(w=>String(w.warehouseId)))
  const available=warehouses(snapshot.locations,shop).filter(w=>!w.disabled&&active.has(w.id))
  if(!available.length)throw Error('没有有效发货仓库')
  const defaults=available.filter(w=>w.primary)
  if(!copy&&!available.some(w=>w.id===p.warehouse))throw Error('本店仓库不可用')
  if(!copy&&p.brand&&p.brand!=='0'&&!snapshot.brands[shop]?.includes(p.brand))throw Error('品牌授权待核实')
  return {problem:'',snapshot,sales:pick.sales,ref:pick.choice,attributes,warehouse:defaults.length===1?defaults[0].id:'',cod,
    chartRequired:flag(rules.sizeChartIsRequired)||flag(rules.isSizeChartMandatory)}
 }catch(e){return {problem:e instanceof Error?e.message:'本店资料不完整'}}
}

export function categoryOf(d:Draft){
 return d.settings?.category_id||String(record(d.base.style.attributes?.miaoshou).cid||'')
}
export function draftMismatch(d:Draft,p:ShopProduct){
 if(categoryOf(d)!==p.cid)return '当前店铺未配置该类目'
 if(p.template!==(d.current_template_id||d.template_version_id))return '图片模板不同'
 if(p.chart&&(p.chart!==d.size_chart?.asset_id||d.chart_cover&&d.chart_cover!==p.chart))return '尺码图不同'
 const matches=(values:string[],codes:string[])=>values.length===new Set(codes).size&&codes.every(c=>values.includes(c))
 return matches(p.colors,d.skus.map(v=>v.color_code))&&matches(p.sizes,d.skus.map(v=>v.size_code))?'':'颜色或尺码不同'
}

// 仅构造本次预览。提交时服务端从存档再取同一套方案，禁止回写或串用来源店参数。
export function forDelivery(d:Draft,p:ShopProduct,m:Match):Draft{
 const id=p.shop,style=d.base.style
 const attributes={...style.attributes}
 delete attributes.pending_tk
 delete attributes.option_prices
 const dims={packageLength:p.length,packageWidth:p.width,packageHeight:p.height}
 attributes.miaoshou={...dims,cid:p.cid,deliveryOptionSetType:'default',editModel:'shop',productAttributes:m.attributes,
  ...(m.cod?{isCodOpen:p.cod?'1':'0'}:{}),collectBoxDetailShopList:[{shopId:id,site:'TH',brandId:p.brand==='0'?'':p.brand}]}
 attributes.miaoshou_metadata={version:2,site:'TH',cid:p.cid,stock:p.stock,fetched_at:m.snapshot?.at,
  sales_mapping_source:'miaoshou_category',shop_sales:{[id]:m.sales},warehouses:{[id]:p.warehouse},size_chart_required:m.chartRequired}
 return {...d,settings:undefined,overrides:undefined,weight_g:p.weight,base:{...d.base,style:{...style,attributes,
  price:Number(p.price),currency:'CNY',weight_g:p.weight,logistics:{...dims,originPrice:p.cost,originCurrency:'CNY',priceTHB:p.priceTHB}}}}
}
