import {computed,ref,shallowRef,type Ref} from 'vue'
import type {Draft} from '../ProductDraftPage.vue'
import type {Shop,CollectBoxItem} from '../model'
import {categoryOf,draftMismatch,useDeliveryChecks,type Match} from './delivery'
import {shopPlan} from './draftShops'
import {schemeKey,shopCatalog,type ShopCatalog,type ShopProduct} from './shopProducts'
import {list,record,validShop} from './tk'

type Choice={key:string;name:string;problem:string;plan?:ShopProduct;match?:Match}
type Cell={choices:Choice[];current?:Choice;problem:string;revision:number}
export const matrixKey=(d:Draft,s:Shop)=>[d.id,d.revision||1,s.id].join(':')
export function defaultShops(d:Draft){
 const link=d.shop_product
 return link?.targets?.length?link.targets.map(v=>v.split(':')[0]):link?[link.shop]:[]
}

export function useDeliveryMatrix(rows:Ref<Draft[]>,shops:Ref<Shop[]>,receipts:Ref<(CollectBoxItem&{verified?:boolean})[]>,historyMissing:Ref<boolean>){
 const checks=useDeliveryChecks(),loading=ref(false)
 const docs=shallowRef<Record<string,ShopCatalog>>({})
 const chosen=ref<Record<string,string>>({})
 let sequence=0
 function styleID(d:Draft){return String(record(d.base.style).style_id||'')}
 async function detect(refresh=false){
  const run=++sequence
  loading.value=true
  const loaded:Record<string,ShopCatalog>={}
  const snapshot=rows.value
  try{
   for(const id of new Set(snapshot.map(styleID).filter(Boolean))){
    if(run!==sequence)return false
    try{loaded[id]=await shopCatalog(id)}catch{ /* 按款式显示读取失败，其余稿件可以继续 */ }
   }
   if(run!==sequence)return false
   const ids=shops.value.filter(validShop).map(s=>s.external_shop_id)
   const scopes=snapshot.flatMap(d=>{
    const cid=categoryOf(d),style=d.base.style_code||''
    const plans=loaded[styleID(d)]?.shops.filter(p=>p.cid===cid&&ids.includes(p.shop)).map(p=>shopPlan(d,p))||[]
    return plans.map(p=>({style,cid,ids:[p.shop],brands:p.brand&&p.brand!=='0'?[p.shop]:[]}))
   })
   await checks.inspect(scopes,refresh)
   if(run!==sequence)return false
   docs.value=loaded
   return true
  }finally{if(run===sequence)loading.value=false}
 }
 function resolve(d:Draft,s:Shop):Cell{
  const stop=(problem:string):Cell=>({choices:[],problem,revision:0})
  if(historyMissing.value)return stop('投递记录未读全，请刷新')
  if(!validShop(s))return stop('店铺未启用或授权失效')
  const receipt=receipts.value.find(r=>r.draft_id===d.id&&r.shop_id===s.id&&r.state!=='failed')
  if(receipt)return stop(receipt.state==='created'?(receipt.verified?'已创建采集箱':'已创建，待核实'):'已提交，待核实')
  if(loading.value)return stop('正在检测…')
  const id=s.external_shop_id,link=d.shop_product,doc=docs.value[styleID(d)]
  const attrs=d.settings?.attributes||d.base.style.attributes
  const meta=record(attrs?.miaoshou_metadata)
  const choices:Choice[]=[]
  // 已经手工核实的旧稿保留原配置，不能将它复制到未绑定的店。
  if(!link?.targets?.length&&(!link||link.shop===id)&&!attrs?.pending_tk&&meta.version===2&&
   record(meta.warehouses)[id]&&list(record(attrs?.miaoshou).collectBoxDetailShopList).some(r=>String(r.shopId)===id&&r.site==='TH')){
   choices.push({key:'saved',name:'稿内已核对方案',problem:''})
  }
  const plans=doc?.shops.filter(p=>p.shop===id&&p.cid===categoryOf(d))||[]
  for(const original of plans){
   const p=shopPlan(d,original)
   const mismatch=draftMismatch(d,p)
   const match=mismatch?{problem:mismatch}:checks.match(p,d.base.style_code||'',d.skus)
   choices.push({key:schemeKey(p),name:p.name,problem:match.problem,plan:p,match})
  }
  const preference=chosen.value[matrixKey(d,s)]||link?.targets?.find(k=>k.split(':')[0]===id)
  const usable=choices.filter(c=>!c.problem)
  const current=preference?usable.find(c=>c.key===preference):usable.find(c=>c.key==='saved')||(usable.length===1?usable[0]:undefined)
  const reason=!categoryOf(d)?'发布稿缺少类目':!doc?'未读到本款刊登配置':!plans.length?'本店未配置该类目方案':'没有兼容方案'
  return {choices,current,revision:doc?.revision||0,problem:current?'':usable.length?'请选择本店方案':choices[0]?.problem||reason}
 }
 const cells=computed(()=>new Map(rows.value.flatMap(d=>shops.value.map(s=>[matrixKey(d,s),resolve(d,s)] as const))))
 function cell(d:Draft,s:Shop):Cell{return cells.value.get(matrixKey(d,s))||{choices:[],revision:0,problem:'待检测'}}
 function choose(d:Draft,s:Shop,key:string){
  if(cell(d,s).choices.some(c=>c.key===key&&!c.problem))chosen.value[matrixKey(d,s)]=key
 }
 function selection(d:Draft,s:Shop){
  const {current,revision}=cell(d,s)
  const m=current?.match
  return current?.plan&&m?.snapshot?{catalog_revision:revision,scheme:current.plan.scheme,dictionary_shops:[...m.snapshot.ids],sales_ref:m.ref||undefined}:undefined
 }
 return {detect,cell,choose,selection,loading}
}
