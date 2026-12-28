import {list,record,shopSalePlan,type Data} from './tk'

type Row={color_code:string;size_code:string}
export type Reference={sales:Data;ref:string;detail:string;status:string;attributes:Data;label:string}
export function referenceOptions(snapshot:Data,shop:string,cid:string,style:string,rows:Row[]){
 const options:Reference[]=[]
 for(const item of list(record(snapshot.shopSalesOptions)[shop])){
  const sales=record(item.sales)
  if(item.status==='invalid'||!rows.length||typeof item.ref!=='string'||!/^[a-f0-9]{64}$/.test(item.ref))continue
  try{shopSalePlan(sales,shop,cid,style,rows)}catch{continue}
  const status=String(item.status),detail=String(item.detail)
  const label=[status==='verified'?'已回读':'样板',detail,Object.keys(record(sales.colors)).length+' 色',Object.keys(record(sales.sizes)).length+' 码'].join(' · ')
  options.push({sales,ref:item.ref,detail,status,attributes:record(item.attributes),label})
 }
 return options
}

// 已保存的偏好失效时需要重选。已有店铺绑定优先于仅来自历史的候选。
export function resolveReference(snapshot:Data,shop:string,cid:string,style:string,rows:Row[],ref='',saved?:unknown){
 const options=referenceOptions(snapshot,shop,cid,style,rows)
 const previous=record(snapshot.shopSales)[shop],status=String(record(snapshot.shopSalesStatus)[shop]||'')
 const compatible=(v:unknown)=>{
  try{shopSalePlan(v,shop,cid,style,rows);return true}catch{return false}
 }
 const signature=(v:unknown)=>JSON.stringify(v,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)?
   Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))):value)
 const exact=ref?options.find(v=>v.ref===ref):saved?options.find(v=>signature(v.sales)===signature(saved)):undefined
 const result=(sales:unknown,state:string,choice='',problem='')=>({options,sales,state,choice,problem})
 const choose=(v:Reference)=>result(v.sales,v.status,v.ref)
 if(exact)return choose(exact)
 if(ref)return result(undefined,'missing','','已选样板失效或规格已变，请重新选择')
 if(status!=='invalid'&&previous&&compatible(previous)&&(!saved||signature(previous)===signature(saved)))return result(previous,status)
 if(saved&&record(saved).cid===cid)return result(undefined,'missing','','原稿规格已变化，请重新核对')
 const verified=options.filter(v=>v.status==='verified')
 const candidates=verified.length?verified:options
 if(candidates.length===1)return choose(candidates[0])
 if(candidates.length>1)return result(undefined,'ambiguous','','有多套兼容规格，请选择本店样板')
 return result(previous,status)
}
