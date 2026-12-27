import {computed,ref,watch,type ComputedRef,type Ref} from 'vue'

type Print={code:string;design:string;back?:string}
type Choice=Print&{key:string;template:string;name:string}
type Usage={code:string;template:string;name:string}

// 未确认的双面款暂用正背版本组合，发号后由主进程按实际印花编号复核。
const identity=(p:Choice)=>p.back?p.design+'+'+p.back:p.code

export function usePrintTemplates<T extends Choice>(pairs:ComputedRef<T[]>,sets:Ref<string[]>,prints:()=>Print[]){
 const usage=ref<Usage[]>([])
 const hint=ref('')
 const checked=ref<string[]>([])
 const included=computed(()=>{
  const keys=new Set(checked.value)
  return pairs.value.filter(p=>keys.has(p.key))
 })
 const owners=computed(()=>{
  const map=new Map<string,Usage[]>()
  for(const row of usage.value){
   const list=map.get(row.code)||[]
   list.push(row)
   map.set(row.code,list)
  }
  return map
 })
 function blocked(p:Choice,selected:Map<string,Choice>){
  const id=identity(p)
  const prior=owners.value.get(id)?.find(row=>row.template!==p.template)
  const label=p.back?'该双面组合':'印花 '+id
  if(prior)return '本商品的'+label+' 已用于「'+prior.name+'」，不能再用「'+p.name+'」。'
  const other=selected.get(id)
  if(other&&other.key!==p.key)return label+' 已选「'+other.name+'」，请先取消原组合再换模板。'
  return ''
 }
 const selected=computed(()=>new Map(included.value.map(p=>[identity(p),p])))
 const conflicts=computed(()=>new Map(pairs.value.map(p=>[p.key,blocked(p,selected.value)])))
 function selectAvailable(rows:T[]){
  const chosen=new Map(selected.value)
  for(const p of rows){
   if(!blocked(p,chosen))chosen.set(identity(p),p)
  }
  checked.value=Array.from(chosen.values(),p=>p.key)
 }
 // 只自动选中新出现且没有冲突的组合，保留手动取消项和先选的模板。
 watch(()=>pairs.value.map(p=>p.key), (keys,old=[])=>{
  hint.value=''
  const existing=new Set(old)
  const live=new Set(keys)
  checked.value=checked.value.filter(key=>live.has(key))
  selectAvailable(pairs.value.filter(p=>!existing.has(p.key)))
 })
 function toggleTemplate(id:string,name:string,event:Event){
  hint.value=''
  if(sets.value.includes(id)){
   sets.value=sets.value.filter(key=>key!==id)
   return
  }
  const options=prints().map(p=>blocked({...p,template:id,key:'',name},selected.value))
  if(options.length?options.every(Boolean):sets.value.length>0){
   if(event.target instanceof HTMLInputElement)event.target.checked=false
   hint.value=options[0]||'每个印花只能选一套模板。请先取消原模板，或选择印花后分配模板。'
   return
  }
  sets.value=[...sets.value,id]
 }
 function togglePair(p:T){
  hint.value=conflicts.value.get(p.key)||''
  if(hint.value)return
  checked.value=checked.value.includes(p.key)?checked.value.filter(k=>k!==p.key):[...checked.value,p.key]
 }
 function toggleAll(){
  hint.value=''
  if(checked.value.length)checked.value=[]
  else selectAvailable(pairs.value)
 }
 function remember(rows:T[]){
  usage.value.push(...rows.map(p=>({code:identity(p),template:p.template,name:p.name})))
  checked.value=[]
  hint.value=''
 }
 return {usage,hint,checked,included,conflicts,toggleTemplate,togglePair,toggleAll,remember}
}
