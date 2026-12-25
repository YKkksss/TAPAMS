<script setup lang="ts">
import {computed,onMounted,ref,watch} from 'vue'
import {Inbox,ChevronDown,AlertCircle,Clock3,RotateCcw,X,RefreshCw,UploadCloud,Image as Picture,Send as SendIcon} from '@lucide/vue'
import type {Batch,Steps,Runtime,Publication} from './model'
import {kinds,states} from './taskLabels'

const props=defineProps<{rows:Batch[];runtime:Runtime;busy:boolean;error:boolean;canRead:boolean}>()
const emit=defineEmits<{refresh:[];batch:[id:string]}>()
const expanded=ref(''), detail=ref<Steps>(), failed=ref(false), filter=ref(false), localError=ref('')
const publications=ref<Publication[]>([]), publicationBusy=ref(false), publicationFilter=ref(''), publicationKeyword=ref('')
const phases:Record<string,string>={queued:'排队中',waiting_device:'等待设备',waiting_external:'等待外部结果',uncertain:'待核实',waiting_human:'等待人工处理',blocked:'等待前置步骤'}
const localTasks=computed(()=>props.runtime.imports||[])
const localAttention=computed(()=>localTasks.value.filter(task=>['failed','cancelled'].includes(task.state)))
const attention=computed(()=>props.rows.filter(row=>row.counts.uncertain||row.counts.failed))
const shownLocal=computed(()=>filter.value?localAttention.value:localTasks.value)
const shownRemote=computed(()=>filter.value?attention.value:props.rows)
const totalAttention=computed(()=>localAttention.value.length+attention.value.length)
const localKind=(task:{kind?:string;category?:string})=>task.kind==='compose'?'组合贴图':task.kind==='export'?'资料导出':task.kind==='download'?'印花下载':task.kind==='extract'?'AI 抠取印花':task.kind==='upload'?'文件上传':task.category==='garment'?'本地处理':'本机任务'
const remoteKind=(row:Batch)=>row.kind==='generate'&&row.mode==='extract'?'AI 抠取印花':kinds[row.kind]||row.kind
const remoteStepKind=(row:Batch,kind:string)=>row.kind==='generate'&&row.mode==='extract'&&kind==='generate'?'AI 抠取印花':kinds[kind]||kind
const localStatus=(task:{state:string;error?:string})=>task.error||(task.state==='composing'?'合成中':task.state==='savingDraft'?'保存发布稿':states[task.state]||task.state)
const publicationStates:Record<string,string>={queued:'待处理',submitting:'提交中',accepted:'已受理',reviewing:'核对中',published:'已发布',failed:'失败',uncertain:'待核实',cancelled:'已取消'}
const visiblePublications=computed(()=>publications.value.filter(row=>{
 const matchState=!publicationFilter.value||(publicationFilter.value==='active'?['queued','submitting','accepted','reviewing'].includes(row.state):row.state===publicationFilter.value)
 const term=publicationKeyword.value.trim().toLowerCase()
 const matchTerm=!term||[row.product_title,row.print_code,row.shop_name,row.platform,row.site].some(value=>value.toLowerCase().includes(term))
 return matchState&&matchTerm
}))
const publicationStats=computed(()=>({all:publications.value.length,active:publications.value.filter(v=>['queued','submitting','accepted','reviewing'].includes(v.state)).length,failed:publications.value.filter(v=>v.state==='failed').length,uncertain:publications.value.filter(v=>v.state==='uncertain').length,done:publications.value.filter(v=>v.state==='published').length}))
const publicationLabel=(state:string)=>publicationStates[state]||state
const platformLabel=(platform:string)=>/^tiktok/i.test(platform)?'TikTok':/^shopee/i.test(platform)?'虾皮':/^pddkj/i.test(platform)?'Temu':platform
async function loadPublications(){
 publicationBusy.value=true
 try{const reply=await window.pod.publications('list',{});if(!reply.ok||!Array.isArray(reply.value))throw Error();publications.value=reply.value as Publication[]}
 catch{localError.value='发布任务暂不可用，请稍后刷新'}finally{publicationBusy.value=false}
}
async function cancelPublication(row:Publication){
 const batch=props.rows.find(item=>item.id===row.batch_id)
 if(!batch){localError.value='批次版本未同步，请先刷新任务中心';return}
 const reply=await window.pod.taskControl('cancelBatch',{id:row.batch_id,version:batch.row_version,reason:'用户在任务中心取消投店任务'})
 if(!reply.ok)localError.value='取消未提交，任务状态可能已经变化';else{await loadPublications();emit('refresh')}
}
async function retryPublication(row:Publication){
 const reply=await window.pod.publications('retry',{id:row.id,version:row.step_row_version,reason:'用户在任务中心重试内部准备步骤'})
 if(!reply.ok)localError.value='重试未提交，任务状态可能已经变化';else{await loadPublications();emit('refresh')}
}

watch([expanded,()=>props.rows],async(_,__,onCleanup)=>{
  let stale=false; onCleanup(()=>{stale=true}); detail.value=undefined; failed.value=false
  if(!props.canRead||!expanded.value||!props.rows.some(row=>row.id===expanded.value)) return
  try { const reply=await window.pod.steps(expanded.value); if(stale)return; if(reply.ok) detail.value=reply.value; else failed.value=true }
  catch { if(!stale)failed.value=true }
})
type LocalTask={key:string;kind?:string;state:string}
async function retry(task:LocalTask) {
  localError.value=''; const reply=task.kind==='compose'||task.kind==='export'
    ? await window.pod.source('composition',{op:'retry',id:task.key})
    : await window.pod.source('retry',{id:task.key})
  if(!reply.ok)localError.value='重试未提交，请稍后再试'
  else if(reply.value==='busy')localError.value='有印花正在下载，请稍后再试'
}
async function cancel(task:LocalTask) {
  localError.value=''; const reply=task.kind==='compose'||task.kind==='export'
    ? await window.pod.source('composition',{op:'cancel',id:task.key})
    : await window.pod.source('cancel',{id:task.key})
  if(!reply.ok)localError.value='取消未提交，请稍后再试'
}
async function cancelBatch(row:Batch) {
  localError.value=''
  const reply=await window.pod.taskControl('cancelBatch',{id:row.id,version:row.row_version,reason:'用户在任务中心取消任务批次'})
  if(!reply.ok)localError.value='批次取消未提交，任务状态可能已经变化'
  else emit('refresh')
}
async function controlStep(step:Steps['rows'][number],op:'retryStep'|'resumeStep') {
  localError.value=''
  const reply=await window.pod.taskControl(op,{id:step.id,version:step.row_version,reason:op==='retryStep'?'用户在任务中心重试步骤':'用户在任务中心恢复步骤'})
  if(!reply.ok)localError.value='步骤操作未提交，任务状态可能已经变化'
  else emit('refresh')
}
onMounted(()=>{void loadPublications()})
watch(()=>props.rows,()=>{if(props.rows.some(row=>row.kind==='publish'))void loadPublications()},{deep:true})
</script>

<template>
  <div class="tabs">
    <button :aria-pressed="!filter" @click="filter=false"><Clock3/>全部任务</button>
    <button :aria-pressed="filter" @click="filter=true"><AlertCircle/>待处理 {{error?'':totalAttention}}</button>
    <button class="tool" title="刷新服务端任务" aria-label="刷新服务端任务" :disabled="busy" @click="$emit('refresh')"><RefreshCw/></button>
  </div>
  <p v-if="localError" role="alert">{{localError}}</p>

  <section class="task-section publication-section" aria-label="投店任务">
    <div class="task-section-heading"><h2><SendIcon :size="18"/>投店任务</h2><small>{{publicationBusy?'同步中…':'发布稿 × 店铺 · 不会自动重发'}}</small></div>
    <div class="publication-stats"><button :aria-pressed="publicationFilter===''" @click="publicationFilter=''">全部 <b>{{publicationStats.all}}</b></button><button :aria-pressed="publicationFilter==='active'" @click="publicationFilter='active'">处理中 <b>{{publicationStats.active}}</b></button><button :aria-pressed="publicationFilter==='published'" @click="publicationFilter='published'">已发布 <b>{{publicationStats.done}}</b></button><button :aria-pressed="publicationFilter==='failed'" @click="publicationFilter='failed'">失败 <b>{{publicationStats.failed}}</b></button><button :aria-pressed="publicationFilter==='uncertain'" @click="publicationFilter='uncertain'">待核实 <b>{{publicationStats.uncertain}}</b></button></div>
    <div class="bar publication-toolbar"><input v-model="publicationKeyword" type="search" placeholder="搜索发布稿、印花编号、店铺或平台" aria-label="搜索投店任务"/><button class="tool" title="刷新投店任务" aria-label="刷新投店任务" :disabled="publicationBusy" @click="loadPublications"><RefreshCw/></button></div>
    <div v-if="!visiblePublications.length" class="task-empty"><Inbox :size="26"/>暂无匹配的投店任务</div>
    <div v-else class="task-table-wrap"><table class="task-table publication-table"><thead><tr><th>发布稿</th><th>店铺</th><th>当前步骤</th><th>进度</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
      <tr v-for="row in visiblePublications" :key="row.id"><td class="task-name"><b>{{row.product_title||'未命名发布稿'}}</b><small>{{row.print_code}} · {{row.id.slice(0,8)}}</small></td><td><b>{{row.shop_name}}</b><small>{{platformLabel(row.platform)}} · {{row.site}}</small></td><td>{{row.step_state==='waiting_human'?'等待人工确认':row.step_state==='queued'?'排队中':row.step_state}}</td><td><progress :value="row.progress" max="100"/><small>{{row.progress}}%</small></td><td :class="{danger:['failed','uncertain'].includes(row.state)}">{{publicationLabel(row.state)}}</td><td>{{new Date(row.updated_at).toLocaleString('zh-CN')}}</td><td class="task-actions"><button v-if="row.state==='failed'" title="重试该店铺步骤" aria-label="重试该店铺步骤" @click="retryPublication(row)"><RotateCcw :size="15"/></button><button v-if="['queued','submitting','accepted','reviewing'].includes(row.state)" title="取消整个投店批次" aria-label="取消整个投店批次" @click="cancelPublication(row)"><X :size="15"/></button><span v-if="row.last_error" class="danger" :title="row.last_error">!</span></td></tr>
    </tbody></table></div>
  </section>

  <section class="task-section" aria-label="本机任务">
    <div class="task-section-heading"><h2><UploadCloud :size="18"/>本机任务</h2><small>上传、分类、印花提取与下载 · 实时更新</small></div>
    <div v-if="!shownLocal.length" class="task-empty"><Inbox :size="26"/>{{filter?'暂无失败或取消的本机任务':'暂无本机任务'}}</div>
    <div v-else class="task-table-wrap">
      <table class="task-table"><thead><tr><th>任务</th><th>类型</th><th>状态</th><th>进度</th><th>操作</th></tr></thead><tbody>
        <tr v-for="task in shownLocal" :key="task.key"><td class="task-name" :title="task.name">{{task.name}}</td><td>{{localKind(task)}}</td><td :class="{danger:!!task.error}">{{localStatus(task)}}</td><td><progress :value="task.progress" max="100"/><small>{{task.progress}}%</small></td><td class="task-actions"><button v-if="['failed','cancelled'].includes(task.state)" title="重试" aria-label="重试" @click="retry(task)"><RotateCcw :size="15"/></button><button v-else-if="['queued','uploading','verifying','classifying','extracting','downloading','composing','exporting'].includes(task.state)" title="取消" aria-label="取消" @click="cancel(task)"><X :size="15"/></button></td></tr>
      </tbody></table>
    </div>
  </section>

  <section class="task-section" aria-label="服务端批次">
    <div class="task-section-heading"><h2><Picture :size="18"/>服务端批次</h2><small>{{busy?'同步中…':'由服务器任务运行时更新'}}</small></div>
    <div v-if="!shownRemote.length" class="task-empty"><Inbox :size="26"/>{{busy?'正在读取批次…':error?'批次数据暂不可用':filter?'暂无待处理批次':'暂无服务端批次'}}</div>
    <div v-else class="remote-list">
      <details v-for="row in shownRemote" :key="row.id" :open="expanded===row.id">
        <summary @click.prevent="expanded=expanded===row.id?'':row.id"><span><b>{{remoteKind(row)}}</b><small>{{new Date(row.created_at).toLocaleString('zh-CN')}}</small></span><span class="progress">{{row.counts.succeeded}} / {{row.counts.total}} 步</span><span :class="{danger:row.counts.failed||row.counts.uncertain}">{{row.counts.uncertain?'待核实':states[row.state]||row.state}}</span><ChevronDown/></summary>
         <p>批次编号：{{row.id}}</p><p>待处理 {{row.counts.pending}}　待核实 {{row.counts.uncertain}}　失败 {{row.counts.failed}}　已取消 {{row.counts.cancelled}}</p>
         <button v-if="['created','running'].includes(row.state)" class="task-control" title="取消整个批次" @click="cancelBatch(row)"><X :size="15"/>取消批次</button>
        <button v-if="row.kind==='generate'" @click="$emit('batch',row.id)">查看生成结果</button>
         <template v-if="canRead&&expanded===row.id"><p v-if="!detail">{{failed?'步骤暂不可用':'正在读取步骤…'}}</p><div v-for="step in detail?.rows" :key="step.id" class="step-row"><p>{{remoteStepKind(row,step.kind)}} · {{phases[step.state]||states[step.state]||step.state}} · {{step.progress}}%</p><p v-if="step.error" class="danger step-error">失败原因：{{step.error}}</p><div class="step-actions"><button v-if="step.allowed_actions?.includes('retry')" title="重试步骤" @click="controlStep(step,'retryStep')"><RotateCcw :size="15"/>重试</button><button v-if="step.allowed_actions?.includes('resume')" title="恢复步骤" @click="controlStep(step,'resumeStep')"><RefreshCw :size="15"/>恢复</button></div></div><p v-if="detail?.more">仅显示最近 100 个步骤</p></template>
      </details>
    </div>
  </section>
</template>

<style scoped>
.task-section {padding:20px 0}
.publication-section{padding-top:8px}
.publication-stats{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.publication-stats button{border:1px solid var(--line);background:var(--cockpit-input);color:inherit;border-radius:6px;padding:8px 12px}.publication-stats button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}.publication-stats b{margin-left:4px}
.publication-toolbar input{flex:1;min-width:240px}
.task-section-heading {display:flex;align-items:center;gap:12px;margin-bottom:12px}
.task-section-heading h2 {margin:0}
.task-section-heading small {margin-left:auto}
.task-empty {display:grid;place-items:center;gap:8px;padding:32px 0;color:var(--muted)}
.task-table-wrap {overflow:auto;border-top:1px solid var(--line)}
.task-table {width:100%;min-width:640px;border-collapse:collapse}
.task-table th,.task-table td {text-align:left;padding:12px 10px;border-bottom:1px solid var(--line);font-size:13px;white-space:nowrap}
.task-table th {font-weight:600;color:var(--muted)}
.task-name {max-width:300px;overflow:hidden;text-overflow:ellipsis}
.task-name small,.publication-table td small{display:block;color:var(--muted);font-weight:400;margin-top:3px}
.task-table progress {width:110px;height:7px;accent-color:var(--accent);vertical-align:middle;margin-right:8px}
.task-actions button {width:32px;height:32px;color:var(--muted)}
.task-actions button:hover {color:var(--accent)}
.task-control,.step-actions button {display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:var(--cockpit-input);color:inherit;border-radius:6px;padding:6px 9px;margin:0 10px 10px 10px}
.task-control:hover,.step-actions button:hover {border-color:var(--accent);color:var(--accent)}
.step-row {border-top:1px solid var(--line);padding:4px 0}.step-row p {margin:8px 0}.step-error {font-size:12px}.step-actions {display:flex;gap:4px}.step-actions button {margin:0 0 8px 10px;font-size:12px}
.remote-list details {border-bottom:1px solid var(--line)}
summary {display:grid;grid-template-columns:1fr 120px 100px 20px;align-items:center;cursor:pointer;padding:14px 10px;gap:12px}
summary small {display:block}
summary svg {width:16px;color:var(--muted)}
details[open] summary svg {transform:rotate(180deg)}
details p {padding:0 10px;overflow-wrap:anywhere;color:var(--muted)}
@media(max-width:760px){summary{grid-template-columns:1fr auto 16px;gap:5px}.progress{grid-column:1;grid-row:2;font-size:12px}.task-section-heading{align-items:flex-start;flex-direction:column}.task-section-heading small{margin-left:0}}
</style>
