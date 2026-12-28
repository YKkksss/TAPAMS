import {h,inject,nextTick,onUnmounted,provide,ref,shallowReactive,shallowRef,watch,type InjectionKey} from 'vue'
import type {Draft} from '../ProductDraftPage.vue'
import type {Profile} from '../model'
import type {ProductDraft} from './page'
import TkPublish from './TkPublish.vue'
import {flattenMiaoshouCategoryTree,unwrapMiaoshouCategoryTree} from './category'
import {cloneDraft,normalizeDraft,persistRevision,productConfig,setDraftConfig} from './draftRevision'
import {record} from './tk'

type Result={revision:number;running?:boolean;issues?:string[];warning?:string}
type Assessment={draft_id:string;shop_id:string;revision:number;collect_only?:boolean;digest?:string;reasons:string[];findings?:{code:string;message:string}[]}
const key:InjectionKey<ReturnType<typeof createChecks>>=Symbol('draftChecks')

export function pendingShopDraft(d:Draft){
 return !!(d.shop_product&&!d.settings&&record(d.base.style.attributes?.pending_tk).choices)
}

// 在工作台根节点运行，切换页面不会重启校验。独立打开发布稿页时使用同一个实现。
export function useDraftChecks(profile:()=>Profile|null){
 const parent=inject(key,null)
 if(parent)return {...parent,CheckHost:()=>null}
 const checks=createChecks(profile)
 provide(key,checks)
 return checks
}

function createChecks(profile:()=>Profile|null){
 const results=shallowReactive(new Map<string,Result>())
 const saved=shallowRef<Draft>()
 const current=ref<{id:string;shop:string;config:ProductDraft}>()
 const checker=ref<InstanceType<typeof TkPublish>>()
 const categories=shallowRef<ReturnType<typeof flattenMiaoshouCategoryTree>>([])
 const CheckHost=()=>current.value?h(TkPublish,{
  ref:checker,key:current.value.id,batchCheck:true,embedded:true,revision:true,boundShop:current.value.shop,
  draft:current.value.config,categories:categories.value,busy:false,treeError:'',treeBusy:false,staleTree:false
 }):null
 let generation=0,backoff=0
 let chain=Promise.resolve()
 const pending=new Map<string,Promise<void>>()
 function reset(){
  generation++
  results.clear();pending.clear();saved.value=undefined;current.value=undefined;categories.value=[]
 }
 onUnmounted(reset)
 watch(()=>profile()?.username,reset,{flush:'sync'})
 const permitted=()=>profile()?.permissions.includes('confirmSources')
 const active=(session:number)=>session===generation&&permitted()

 function recordAssessment(r:Assessment){
  const issues=r.reasons.map(code=>r.findings?.find(f=>f.code===code)?.message||'店铺预检未通过（'+code+'）')
  const warning=!issues.length&&(!r.collect_only||!r.digest)?'店铺预检未确认，请按绑定店铺重新预检':undefined
  results.set(r.draft_id,{revision:r.revision,issues,warning})
 }

 async function check(id:string,session:number,original?:Draft){
  if(!active(session))return
  let revision=original?.revision||1
  let phase='读取发布稿'
  try{
   if(Date.now()<backoff)throw Error('服务暂不可用，请稍后重新核对')
   if(!original){
    const reply=await window.pod.source<Draft[]>('composition',{op:'list',id})
    const row=reply.ok&&reply.value.find(d=>d.id===id)
    if(!row)throw Error('未读到新稿，请刷新列表后重新核对')
    original=normalizeDraft(row)
    if(!pendingShopDraft(original)||(original.revision||1)!==1)return
   }
   if(!active(session))return
   const link=original.shop_product!
   phase='核对店铺配置'
   if(!categories.value.length){
    const tree=await window.pod.miaoshouCategoryTree({site:'TH',refresh:false})
    if(!active(session))return
    if(!tree.ok||record(tree.value).source==='fallback')throw Error('未取得有效的类目资料，请稍后重新核对')
    categories.value=flattenMiaoshouCategoryTree(unwrapMiaoshouCategoryTree(tree.value))
    if(!categories.value.length)throw Error('类目列表为空，请刷新后重新核对')
   }
   const d=cloneDraft(original)
   current.value={id,shop:link.shop,config:productConfig(d)}
   await nextTick()
   if(!active(session)||!checker.value)return
   const reason=await checker.value.checkBoundShop()
   if(!active(session))return
   if(reason)throw Error(reason)
   const shop=checker.value.shops.find(s=>s.external_shop_id===link.shop)
   if(!shop)throw Error('请检查店铺授权和启用状态')
   setDraftConfig(d,current.value.config)
   if(!d.settings?.attributes.miaoshou_metadata||d.settings.attributes.pending_tk)throw Error('店铺配置未核对完成')
   phase='保存配置'
   await persistRevision(d)
   if(!active(session))return
   revision=d.revision!
   saved.value=d
   results.set(id,{revision,running:true})
   phase='预检'
   // 仅读取这一版的检查结果，不保留提交凭据。正式入箱仍需使用选店后的最新预检。
   const target={draft_id:id,shop_id:shop.id,revision}
   const reply=await window.pod.source<Assessment[]>('composition',{op:'preflight',targets:[target]})
   if(!active(session))return
   const r=reply.ok&&reply.value?.[0]
   if(!r||reply.value.length!==1||r.draft_id!==id||r.revision!==revision||r.shop_id!==shop.id||!Array.isArray(r.reasons))
    throw Error('店铺预检未确认，请按绑定店铺重新预检')
   recordAssessment(r)
  }catch(e){
   if(!active(session))return
   const message=e instanceof Error?e.message:phase+'失败，请稍后重试'
   if(/限流|频繁|拒绝|429/.test(message))backoff=Date.now()+300000
   results.set(id,{revision,...(phase==='核对店铺配置'?{issues:[message]}:{warning:message})})
  }finally{
   if(session===generation)current.value=undefined
  }
 }
 function enqueue(id:string,original?:Draft,retry=false){
  if(!permitted()||pending.has(id)||(!retry&&results.has(id)))return pending.get(id)
  const session=generation
  results.set(id,{revision:original?.revision||1,running:true})
  const task=chain.then(()=>check(id,session,original)).finally(()=>{
   if(session!==generation)return
   pending.delete(id)
   if(results.get(id)?.running)results.set(id,{revision:original?.revision||1,warning:'核对已中断，请刷新列表'})
   if(!pending.size)categories.value=[]
  })
  pending.set(id,task)
  chain=task
  return task
 }
 // 共用一次贴图的多家店铺各有稿号，按实际保存回执逐份入队。
 watch(()=>profile()?.runtime.imports,rows=>{
  for(const task of rows||[])if(task.kind==='compose')for(const id of task.savedShopDrafts||[])enqueue(id)
 },{immediate:true})
 return {CheckHost,results,saved,enqueue,recordAssessment}
}
