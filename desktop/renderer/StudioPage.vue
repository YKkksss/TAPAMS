<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from 'vue'
import {Sparkles,Images,FolderOpen,History,Download,RotateCcw,X,Check,Plus,RefreshCw} from '@lucide/vue'
import type {Design} from './model'
import AssetPreview from './AssetPreview.vue'
import RelatedPrintDialog from './RelatedPrintDialog.vue'
import {linkedPrints,designParts,facePart} from '../workbench/print-parts.mjs'
import {states} from './taskLabels'

type Face={side:'front'|'back';art_asset_id:string;region?:Design['faces'][number]['region']}
type Step={id:string;state:string;error?:string;checking?:boolean;can_recheck?:boolean;provider_request_id?:string;input:{slot:number;variant_no?:number;pair_group_id?:string;label:string;faces:Face[];face_mode:string};result?:{faces:Face[];version_id?:string;elapsed_ms:number;cost_micros:number}}
type Settings={model:string;mode:'free'|'trial'|'variation';versions:string[]|null;reference:string[]|null;count:number;prompt:string;negative:string;style:string;strength:number;width:number;height:number;transparent:boolean;seed:number}
const model=ref('gpt-image-2')
const paid=true
type Job={id:string;created_at:string;settings:Settings;state:string;steps:Step[]}
const props=defineProps<{initial:string[];batch:string;startBatch?:boolean}>()
const emit=defineEmits<{consumed:[]}>()
const tabs={free:'自由生图',single:'单张裂变',batch:'批量裂变',history:'生成历史'}
type Tab=keyof typeof tabs
const selected=ref([...props.initial]),files=ref<string[]>([])
const tab=ref<Tab>(props.startBatch?'batch':selected.value.length>1?'batch':selected.value.length?'single':'free')
const designs=ref<Design[]>([]),jobs=ref<Job[]>([]),current=ref<Job>(),chosen=ref<string[]>([])
const prompt=ref(''),negative=ref(''),style=ref('保持原风格'),size=ref('1024x1024'),count=ref(tab.value==='free'?1:5)
const seed=ref(0),strength=ref(60),transparent=ref(true),busy=ref(false),error=ref(''),notice=ref('')
const picker=ref<HTMLDialogElement>(),search=ref(''),more=ref(false)
const references=computed(()=>selected.value.map(id=>designs.value.find(d=>d.version_id===id)).filter((d):d is Design=>!!d))
const options=computed(()=>designs.value.filter(d=>d.state!=='rejected' && (!search.value || [d.label,d.print_code,designParts(d)].some(t=>t?.includes(search.value)))))
const total=computed(()=>count.value*Math.max(1,files.value.length||references.value.reduce((n,d)=>n+d.faces.length,0)))
const ready=computed(()=>!busy.value && selected.value.length===references.value.length && (tab.value==='free'?!!prompt.value.trim():!!(selected.value.length||files.value.length)))
const orderedSteps=computed(()=>[...(current.value?.steps||[])].sort((a,b)=>
 (a.input.variant_no||0)-(b.input.variant_no||0)||(a.input.pair_group_id||'').localeCompare(b.input.pair_group_id||'')))
const completed=(j:Job)=>j.steps.filter(s=>s.state==='succeeded').length
const available=computed(()=>current.value?.steps.filter(s=>s.result&&!s.result.version_id).map(s=>s.id)||[])
const labels:Record<string,string>={...states,waiting_external:'排队中',created:'排队中',running:'生成中'}
const active=(j:Job)=>j.steps.some(s=>s.checking||['waiting_external','running','created','queued'].includes(s.state))
function status(j:Job){
 if(j.steps.some(s=>s.checking))return '回查中'
 if(!active(j)&&j.steps.some(s=>s.state==='uncertain'))return '待核对'
 return labels[j.state]
}
function stepText(s:Step){
 if(s.checking)return '正在回查算舟结果，不会重新生成'
 if(s.state==='uncertain'&&!s.can_recheck&&(!s.error||s.error.startsWith('已向算舟提交')||s.error.startsWith('执行中断'))){
  return '无法确认生成结果，缺少可回查的回执。请核对算舟使用记录和扣费，勿重复提交。'
 }
 return s.error||labels[s.state]
}
let stopped=false,timer:ReturnType<typeof setTimeout>,serial=0,lastBody='',requestKey=''
async function loadDefaultPrompt(){
 const result=await window.pod.creativePrompts()
 if(result.ok&&result.value.variation_prompt&&!prompt.value.trim())prompt.value=result.value.variation_prompt
}
async function api<T>(op:string,data:object={}){
 const r=await window.pod.source<T>('studio',{op,...data})
 if(!r.ok)throw Error(r.error==='input'?'请核对设置中的算舟 API Key、生成参数和参考印花。':r.error==='conflict'?'任务状态已变化，请刷新。':'创作服务暂不可用，请检查服务器版本或连接。')
 return r.value
}
async function run(fn:()=>Promise<void>){
 if(busy.value)return
 busy.value=true;notice.value=error.value=''
 try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}
}
function selectJob(j:Job){
 ++serial
 current.value=j;chosen.value=[]
 schedule()
}
function schedule(){
 clearTimeout(timer)
 if(!stopped && current.value && active(current.value))timer=setTimeout(()=>void refresh(),2200)
}
async function refresh(){
 const id=current.value?.id
 if(!id)return
 const seq=++serial
 try{
 const j=await api<Job>('get',{id})
 if(seq!==serial || stopped)return
 current.value=j
 jobs.value=jobs.value.map(item=>item.id===id?j:item)
 chosen.value=chosen.value.filter(id=>available.value.includes(id))
 if(error.value.startsWith('进度查询失败'))error.value=''
 if(!active(j))await loadDesigns()
 }catch{error.value='进度查询失败，可刷新或在历史中查看。'}
 finally{if(seq===serial)schedule()}
}
async function loadDesigns(){
 const r=await window.pod.source<Design[]>('designs',{})
 if(r.ok)designs.value=r.value
 else error.value='印花列表读取失败'
}
async function historyPage(append=false){
 const result=await api<Job[]>('history',{before:append?jobs.value.at(-1)?.created_at:undefined})
 jobs.value=append?[...jobs.value,...result]:result
 more.value=result.length===12
 if(!append&&result.length)selectJob(result[0])
}
function switchTab(t:Tab){
 tab.value=t;error.value=notice.value=''
 if(t==='history'){void run(()=>historyPage());return}
 if(t!=='batch')selected.value=selected.value.slice(0,1)
 else files.value=[]
 count.value=t==='free'?1:5
}
const linked=ref<{current:Design[];items:Design[];previous:string[]}>()
function confirmLinks(ids:string[]){
 if(!linked.value)return
 selected.value=[...linked.value.current.map(d=>d.version_id),...ids]
 if(selected.value.length>1)tab.value='batch'
 linked.value=undefined
 if(tab.value==='single')picker.value?.close()
}
function cancelLinks(){
 if(linked.value)selected.value=linked.value.previous
 linked.value=undefined
}
function pick(id:string){
 files.value=[]
 if(selected.value.includes(id))selected.value=selected.value.filter(v=>v!==id)
 else {
   const previous=[...selected.value]
   if(tab.value==='batch'){
     if(selected.value.length>=20)return
     selected.value.push(id)
   }else selected.value=[id]
   if(tab.value!=='free'){
     const current=references.value
     const items=linkedPrints(designs.value,current.filter(d=>d.version_id===id)).filter(d=>!selected.value.includes(d.version_id))
     if(items.length){linked.value={items,current,previous};return}
   }
   if(tab.value!=='batch')picker.value?.close()
 }
}
function local(){
 void run(async()=>{
 const id=await api<string|null>('reference')
 if(id){selected.value=[];files.value.push(id)}
 })
}
function submit(trial=false){
 void run(async()=>{
 const [width,height]=size.value.split('x').map(Number)
 if(!window.confirm('确认向算舟发送提示词和所选参考图？本次预计生成 '+(trial?total.value/count.value:total.value)+' 张，可能产生费用。'))return
 const settings={mode:trial?'trial':tab.value==='free'?'free':'variation',model:model.value,versions:[...selected.value],reference:[...files.value],prompt:prompt.value,negative:negative.value,style:style.value,count:trial?1:count.value,width,height,strength:strength.value,seed:seed.value,transparent:transparent.value}
 const fingerprint=JSON.stringify(settings)
 if(lastBody!==fingerprint){requestKey=crypto.randomUUID();lastBody=fingerprint}
 const result=await api<{id:string}>('create',{body:{...settings,request_key:requestKey}})
 const job=await api<Job>('get',{id:result.id})
 lastBody=''
 selectJob(job)
 })
}
function control(op:string,steps?:string[]){
 void run(async()=>{
 if(op==='retry'&&!window.confirm('将重新提交失败项到算舟，可能产生费用。确认继续？'))return
 await api(op,{id:current.value?.id,body:steps?(op==='retry'?{step_id:steps[0]}:{steps:[...steps]}):undefined})
 await refresh()
 })
}
function reuse(s:Settings){
 model.value=s.model==='gpt-image-2.5-sunburst'?'gpt-image-2.5-sunburst':'gpt-image-2'
 const ids=s.versions||[]
 switchTab(s.mode==='free'?'free':ids.length>1?'batch':'single')
 selected.value=[...ids];files.value=[...(s.reference||[])]
 count.value=s.mode==='trial'?5:s.count
 prompt.value=s.prompt;negative.value=s.negative;style.value=s.style;seed.value=s.seed
 strength.value=s.strength;size.value=s.width+'x'+s.height;transparent.value=s.transparent
}
function again(step:Step){
 if(!step.result)return
 switchTab('single')
 selected.value=[]
 const id=step.result.version_id
 if(!id){files.value=step.result.faces.map(f=>f.art_asset_id);return}
 void run(async()=>{
  await loadDesigns()
  if(!designs.value.some(d=>d.version_id===id&&d.state!=='rejected'))throw Error('此印花不可用，请在印花中心核对审核状态。')
  pick(id)
 })
}
function download(id:string){
 void run(async()=>{if(await api('download',{id}))notice.value='原图已保存'})
}
onMounted(()=>{
 const id=props.batch
 emit('consumed');void loadDesigns();void loadDefaultPrompt()
 if(id)void run(async()=>{
   const job=await api<Job>('get',{id})
   selectJob(job);reuse(job.settings)
 })
})
onUnmounted(()=>{stopped=true;clearTimeout(timer)})
</script>

<template>
<section class="studio">
 <nav><button v-for="(label,t) in tabs" :key="t" :aria-pressed="tab===t" :disabled="busy" @click="switchTab(t)"><History v-if="t==='history'" :size="15"/>{{label}}</button><small v-if="tab!=='history'">算舟 · 按实际用量计费</small></nav>
 <p v-if="error" role="alert">{{error}}</p><p v-if="notice" role="status">{{notice}}</p>
 <div class="workspace">
  <aside v-if="tab==='history'">
   <div class="line"><b>生成记录</b><button title="刷新历史" @click="run(()=>historyPage())"><RefreshCw :size="16"/></button></div>
   <p v-if="!jobs.length&&!busy">暂无生成历史</p>
   <button v-for="j in jobs" :key="j.id" class="record" :aria-pressed="current?.id===j.id" @click="selectJob(j)">
    <strong>{{j.settings.prompt||j.steps[0]?.input.label}}</strong>
    <small>{{new Date(j.created_at).toLocaleString()}} · {{status(j)}} {{completed(j)}}/{{j.steps.length}}</small>
   </button>
   <button v-if="more" :disabled="busy" @click="run(()=>historyPage(true))">更多记录</button>
  </aside>
  <form v-else @submit.prevent="submit()">
   <label>生成模型<select v-model="model" @change="size='1024x1024'"><option value="gpt-image-2">算舟 · GPT Image 2</option><option value="gpt-image-2.5-sunburst">算舟 · GPT Image 2.5 Sunburst</option></select></label>
   <div class="line"><b>参考印花 {{selected.length||files.length||''}}</b><button type="button" @click="picker?.showModal()"><Images :size="16"/>印花中心</button>
    <button v-if="tab!=='batch'&&files.length<2" type="button" :disabled="busy" @click="local"><FolderOpen :size="16"/>{{files.length?'添加背面':'本地'}}</button>
   </div>
   <div class="refs">
    <div v-for="d in references" :key="d.version_id" :title="d.label"><AssetPreview v-for="f in d.faces" :key="f.id" :id="f.art_asset_id" :alt="facePart(f)"/><button type="button" title="移除参考印花" @click="pick(d.version_id)"><X :size="14"/></button></div>
    <div v-for="(id,i) in files" :key="id"><AssetPreview :id="id" alt="本地参考"/><button type="button" title="移除参考图" @click="files.splice(i,1)"><X :size="14"/></button></div>
   </div>
   <label>创作提示词<textarea v-model.trim="prompt" rows="4" maxlength="1500" :placeholder="tab==='free'?'描述图案、主题、配色和构图':'保留主题与关键元素，变化配色与构图'"/></label>
   <div class="line"><label>风格<select v-model="style"><option>保持原风格</option><option>复古印刷</option><option>街头涂鸦</option><option>极简线稿</option><option>手绘插画</option></select></label>
    <label>每个印花生成组数<input v-model.number="count" type="number" :min="tab==='free'?1:5" max="10" required></label></div>
   <label>输出尺寸<select v-model="size"><option value="1024x1024">1:1 · 1024 × 1024</option><option value="1024x1536">2:3 · 1024 × 1536</option><option value="1536x1024">3:2 · 1536 × 1024</option></select></label>
   <label v-if="references.length||files.length">参考强度 {{strength}}%<input v-model.number="strength" type="range" min="0" max="100"></label>
   <label class="toggle"><input type="checkbox" v-model="transparent">透明背景 PNG</label>
   <details><summary>高级参数</summary>
    <label>反向提示词<textarea v-model="negative" maxlength="750" rows="2"/></label>
   </details>
   <small>共 {{total}} 张 · 按算舟实际用量计费</small>
   <div class="line"><button v-if="tab==='single'" type="button" :disabled="!ready" @click="submit(true)">试生成 1 组</button>
    <button class="primary" :disabled="!ready"><Sparkles :size="16"/>{{busy?'提交中':'提交算舟生成'}}</button></div>
  </form>
  <section class="results">
   <div v-if="!current" class="empty"><Images :size="42"/><strong>暂无生成结果</strong><button @click="switchTab('history')"><History :size="16"/>查看生成历史</button></div>
   <template v-else>
    <div class="line"><b>{{status(current)}}</b><small>完成 {{completed(current)}} / {{current.steps.length}} 项 · 已入库 {{current.steps.filter(s=>s.result?.version_id).length}}</small>
     <button title="刷新工作台进度" @click="refresh"><RefreshCw :size="16"/></button>
     <button v-if="current.steps.some(s=>s.can_recheck)" :disabled="busy" title="只查询已有结果，不重新生成" @click="control('recheck')"><RefreshCw :size="14"/>回查算舟结果</button>
     <button v-if="current.steps.some(s=>s.state==='waiting_external')" :disabled="busy" @click="control('cancel')">取消排队</button>
     <button v-if="current.steps.some(s=>s.state==='failed')" :disabled="busy" @click="control('retry')"><RotateCcw :size="14"/>重试失败项</button>
    </div>
    <progress :value="current.steps.filter(s=>['succeeded','failed','cancelled'].includes(s.state)).length" :max="current.steps.length"/>
    <div class="line meta"><small>{{new Date(current.created_at).toLocaleString()}} · {{current.settings.style}} · {{current.settings.width}} × {{current.settings.height}} · {{current.settings.model}}</small><button @click="reuse(current.settings)">复用参数</button></div>
    <p v-if="current.settings.prompt">{{current.settings.prompt}}</p>
    <div v-if="available.length" class="line"><button @click="chosen=chosen.length?[]:available">{{chosen.length?'取消选择':'全选未入库'}}</button><button class="primary" :disabled="!chosen.length||busy" @click="control('adopt',chosen)"><Plus :size="16"/>加入印花中心（{{chosen.length}}）</button></div>
    <div class="gallery">
     <article v-for="s in orderedSteps" :key="s.id">
      <div class="line"><input v-if="s.result&&!s.result.version_id" v-model="chosen" type="checkbox" :value="s.id" aria-label="选择结果"><strong>{{s.input.variant_no?'第 '+s.input.variant_no+' 组 · '+s.input.faces.map(facePart).join('、'):s.input.label}}</strong></div>
      <template v-if="s.result">
       <div class="faces"><figure v-for="f in s.result.faces" :key="f.side">
        <AssetPreview :id="f.art_asset_id" alt="生成结果"/>
        <figcaption>{{facePart(f)}}<button title="下载原图" @click="download(f.art_asset_id)"><Download :size="15"/></button></figcaption>
       </figure></div>
       <details v-if="s.input.faces.length"><summary>原图对比</summary><div class="faces"><AssetPreview v-for="f in s.input.faces" :key="f.side" :id="f.art_asset_id" alt="原图"/></div></details>
       <div class="line"><small>{{(s.result.elapsed_ms/1000).toFixed(2)}} 秒</small><button @click="again(s)">继续二创</button>
        <small v-if="s.result.version_id">已入库</small><button v-else :disabled="busy" @click="control('adopt',[s.id])">入库</button></div>
      </template>
      <template v-else>
       <p>{{stepText(s)}}</p>
        <button v-if="s.state==='failed'" :disabled="busy" @click="control('retry',[s.id])">仅重试此项</button>
       <small v-if="s.provider_request_id" style="overflow-wrap:anywhere">算舟回执号：{{s.provider_request_id}}</small>
      </template>
     </article>
    </div>
   </template>
  </section>
 </div>
 <RelatedPrintDialog v-if="linked" mode="variation" :items="linked.items" :current="linked.current" @confirm="confirmLinks" @cancel="cancelLinks"/>
 <dialog ref="picker">
  <div class="line"><b>选择印花</b><input type="search" placeholder="印花名称或编号" v-model="search"><button title="关闭" @click="picker?.close()"><X :size="16"/></button></div>
  <div class="gallery"><article v-for="d in options" :key="d.version_id">
   <div class="faces"><AssetPreview v-for="f in d.faces" :key="f.id" :id="f.art_asset_id" alt="参考印花"/></div>
   <small>{{designParts(d)}}</small>
   <button :aria-pressed="selected.includes(d.version_id)" @click="pick(d.version_id)"><Check v-if="selected.includes(d.version_id)" :size="15"/>{{d.print_code||d.label||'未编号印花'}}</button>
  </article></div>
  <p v-if="!options.length">没有匹配的参考印花</p>
  <button class="primary" @click="picker?.close()">完成选择（{{selected.length}}）</button>
 </dialog>
</section>
</template>

<style scoped>
.studio {font-size:13px}
nav,.line,.refs,figcaption,.toggle {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
nav {border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:18px}
nav small,.line b+button,figcaption button,.line .primary {margin-left:auto}
button {padding:8px;gap:5px;overflow-wrap:anywhere}
button[aria-pressed=true] {color:var(--accent);background:var(--cockpit-input)}
.workspace {display:grid;grid-template-columns:minmax(280px,320px) minmax(0,1fr);gap:24px}
aside,form {min-width:0;border-right:1px solid var(--line);padding-right:20px}
form,label,.record,article,.empty {display:flex;flex-direction:column;gap:10px;min-width:0}
form {gap:15px}
label {gap:6px;flex:1}
.toggle {flex-direction:row;justify-content:flex-start;flex:none}
input,textarea,select,article,dialog {background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px;color:inherit;padding:9px;font:inherit;min-width:0}
input:not([type=checkbox]),select,textarea {width:100%}
input[type=search] {width:180px}
input,progress {accent-color:var(--accent)}
textarea {resize:vertical}
progress {width:100%;height:6px;margin:12px 0}
small,summary {color:var(--muted);font-size:12px}
summary {display:block;cursor:pointer;padding:6px 0}
.record {align-items:flex-start;text-align:left;width:100%;margin-top:6px}
strong {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.gallery {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,100%),1fr));gap:12px;margin:14px 0}
.faces {display:flex;gap:6px;align-items:flex-start}
.faces>* {flex:1;min-width:0;margin:0}
.refs>div {position:relative;display:flex;gap:4px}
.refs :deep(.asset-preview){width:62px}
.refs button {position:absolute;right:0;top:0;background:var(--panel);padding:4px}
.empty {min-height:340px;align-items:center;justify-content:center;color:var(--muted)}
.results,p {min-width:0;overflow-wrap:anywhere}
dialog {background:var(--panel);width:min(760px,90vw);max-height:80vh;padding:18px}
dialog::backdrop {background:#0008}
dialog .gallery {grid-template-columns:repeat(auto-fill,minmax(154px,1fr));max-height:54vh;overflow:auto}
@media(max-width:850px){.workspace{grid-template-columns:1fr}aside,form{border:0;padding:0}}
</style>
