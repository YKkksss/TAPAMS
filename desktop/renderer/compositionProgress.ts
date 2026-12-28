import {computed,reactive,ref,type InjectionKey} from 'vue'
import type {LocalTask} from './model'
import {states} from './taskLabels'

export const runningComposition=(job:LocalTask)=>job.kind==='compose'&&['composing','generatingTitle','savingDraft'].includes(job.state)
export function compositionStage(job:LocalTask){
 if(job.queued)return '排队中'
 if(job.state==='saved')return job.pendingTitles?'已保存 · 待补标题':'发布稿已保存'
 if(job.state==='composing'&&job.imageTotal&&job.imageDone===job.imageTotal)return '正在准备图片'
 return states[job.state]||job.state
}
export function compositionCounts(jobs:LocalTask[]){
 const images=jobs.reduce((n,j)=>n+(j.imageTotal||0),0)
 const done=jobs.reduce((n,j)=>n+(j.imageDone||0),0)
 const saved=jobs.reduce((n,j)=>n+(j.state==='saved'?(j.draftTotal||1):(j.savedCount||0)),0)
 return {images,done,saved}
}

// 进度跟随本次提交的任务号，切换页面或改选印花不会改变本批数量。
type Submission={count:number;selection:string;ids?:string[];error?:string}
export function createCompositionProgress(read:()=>LocalTask[]){
 const batch=ref<Submission>()
 const activeCount=computed(()=>read().filter(runningComposition).length)
 const status=computed(()=>{
  const current=batch.value
  if(!current)return
  const {count,ids,error}=current
  if(error)return {kind:'error',title:'发布稿提交失败',detail:error}
  if(!ids)return {kind:'preparing',title:'发布稿贴图生成中，请稍后',detail:'正在核对 '+count+' 份发布稿的资料'}
  const keys=new Set(ids)
  const jobs=read().filter(j=>j.kind==='compose'&&keys.has(j.key))
  if(!ids.length||jobs.length!==ids.length)return {kind:'waiting',title:'已提交 '+count+' 份发布稿',detail:'正在同步任务进度，请勿重复提交'}
  const {images,done,saved}=compositionCounts(jobs)
  const progress=Math.min(99,Math.floor(jobs.reduce((sum,j)=>sum+(j.progress||0),0)/jobs.length))
  const active=jobs.find(j=>runningComposition(j)&&!j.queued)||jobs.find(runningComposition)
  const blocked=jobs.filter(j=>['failed','cancelled','needsTitle'].includes(j.state))
  const summary=(images?'图片 '+done+' / '+images+' 张 · ':'')+'已保存 '+saved+' / '+count+' 份'
  if(active)return {kind:'running',title:active.state==='composing'&&!active.queued&&done<images?'发布稿贴图生成中':compositionStage(active),detail:summary+(blocked.length?' · '+blocked.length+' 项需处理':''),progress}
  if(blocked.length){
   const first=blocked[0]
   return {kind:'attention',title:'发布稿'+compositionStage(first)+' · 已保存 '+saved+' / '+count+' 份',detail:first.error||'请到任务中心查看详情'}
  }
  if(!jobs.every(j=>j.state==='saved'))return {kind:'waiting',title:'正在核对保存结果',detail:summary}
  const pending=jobs.reduce((sum,j)=>sum+(j.pendingTitles||0),0)
  return {kind:'saved',title:'已保存 '+count+' 份发布稿',detail:pending?pending+' 份待补泰语标题':jobs.find(j=>j.error)?.error||'可前往商品发布稿查看',progress:100}
 })
 return reactive({batch,status,activeCount})
}
export const compositionProgressKey:InjectionKey<ReturnType<typeof createCompositionProgress>>=Symbol('compositionProgress')
