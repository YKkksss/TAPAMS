<script setup lang="ts">
import {computed,inject,onMounted,onUnmounted,ref,watch} from 'vue'
import {Inbox,ChevronDown,AlertCircle,Clock3,RotateCcw,X,RefreshCw,UploadCloud,Image as Picture,Send as SendIcon,CheckCircle2} from '@lucide/vue'
import {collectTasks,collectReason,collectStage} from './collectTasks'
import CollectRecovery from './CollectRecovery.vue'
import type {CollectBoxItem,Batch,Steps,Runtime,Publication,PublicationHistory,LocalTask} from './model'
import {compositionStage,compositionProgressKey} from './compositionProgress'
import {kinds,states} from './taskLabels'

const props=defineProps<{rows:Batch[];runtime:Runtime;busy:boolean;error:boolean;canRead:boolean}>()
const emit=defineEmits<{refresh:[];batch:[id:string]}>()
type TaskType='extract'|'generate'|'upload'|'download'|'compose'|'export'|'publish'|'other'
type TaskStatus='active'|'attention'|'done'
const composition=inject(compositionProgressKey,null)
type UnifiedTask={id:string;source:'local'|'remote'|'publication'|'collect';type:TaskType;label:string;title:string;status:TaskStatus;statusLabel:string;progress:number;progressLabel:string;createdAt:string;error?:string;raw:LocalTask|Batch|Publication|CollectBoxItem[]}

const expanded=ref(''), detail=ref<Steps>(), failed=ref(false), localError=ref('')
const publications=ref<Publication[]>([]), publicationBusy=ref(false), publicationHistory=ref<PublicationHistory>(), historyFailed=ref(false)
const statusFilter=ref<'all'|'active'|'attention'|'done'>('all')
const typeFilter=ref<'all'|TaskType>('all')
const keyword=ref('')
const phases:Record<string,string>={queued:'排队中',waiting_device:'等待设备',waiting_external:'等待外部结果',uncertain:'待核实',waiting_human:'等待人工处理',blocked:'等待前置步骤'}
const localTasks=computed(()=>props.runtime.imports||[])
const typeOptions:{value:'all'|TaskType;label:string}[]=[
  {value:'all',label:'全部类型'},{value:'extract',label:'AI 抠图'},{value:'generate',label:'印花裂变'},
  {value:'upload',label:'文件上传'},{value:'download',label:'印花下载'},{value:'compose',label:'组合贴图'},
  {value:'publish',label:'投店任务'},{value:'other',label:'其他任务'}
]
const remoteKind=(row:Batch)=>row.kind==='generate'&&row.mode==='extract'?'AI 抠图':kinds[row.kind]||row.kind
const remoteStepKind=(row:Batch,kind:string)=>row.kind==='generate'&&row.mode==='extract'?(kind==='extract'?'AI 抠图分析':kind==='generate'?'AI 抠图':kinds[kind]||kind):kinds[kind]||kind
const localType=(task:LocalTask):TaskType=>task.kind&&['extract','generate','upload','download','compose','export'].includes(task.kind)?task.kind as TaskType:'other'
const typeLabel=(type:TaskType)=>typeOptions.find(option=>option.value===type)?.label||'其他任务'
const localStatusLabel=(task:LocalTask)=>task.kind==='compose'?compositionStage(task):states[task.state]||task.state
function localProgress(task:LocalTask){
 const percent=Math.round(task.progress||0)+'%'
 if(task.kind!=='compose')return percent
 if(task.state==='savingDraft'||task.state==='saved')return '已保存 '+(task.savedCount??(task.state==='saved'?task.draftTotal||1:0))+' / '+(task.draftTotal||1)+' 份'
 return task.imageTotal?'图片 '+(task.imageDone||0)+' / '+task.imageTotal+' 张 · '+percent:percent
}
const localStatus=(task:LocalTask):TaskStatus=>['failed','cancelled','needsTitle'].includes(task.state)?'attention':['saved','ready','succeeded','completed','done'].includes(task.state)?'done':'active'
const remoteStatus=(row:Batch):TaskStatus=>row.counts.uncertain||row.counts.failed||['failed','partial_failed','cancelled'].includes(row.state)?'attention':['succeeded','completed','finished'].includes(row.state)?'done':'active'
const remoteStatusLabel=(row:Batch)=>row.counts.uncertain?'待核实':row.counts.failed?'部分失败':row.counts.waiting_human?'等待人工处理':row.counts.waiting_device?'等待设备':row.counts.waiting_external?'等待外部结果':row.counts.blocked?'等待前置步骤':states[row.state]||row.state
const publicationStates:Record<string,string>={queued:'待处理',submitting:'提交中',accepted:'已受理',reviewing:'核对中',published:'已发布',failed:'失败',uncertain:'待核实',cancelled:'已取消'}
const callStates:Record<string,string>={queued:'排队中',running:'调用中',succeeded:'已完成',failed:'失败',uncertain:'待核实'}
const mappedStates:Record<string,string>={queued:'排队中',accepted:'已受理',reviewing:'核对中',published:'已发布',failed:'失败',uncertain:'待核实'}
const publicationStatus=(row:Publication):TaskStatus=>['failed','uncertain','cancelled'].includes(row.state)?'attention':row.state==='published'?'done':'active'
const publicationLabel=(state:string)=>publicationStates[state]||state
const formatTime=(value:string)=>value?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'本机实时任务'
const formatHistoryTime=(value?:string)=>value?new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—'
const attemptReceipts=(attemptId:string)=>publicationHistory.value?.receipts.filter(receipt=>receipt.attempt_id===attemptId)||[]
const historyState=(state:string)=>callStates[state]||mappedStates[state]||publicationStates[state]||state||'未知'
const remoteProgress=(row:Batch)=>{const total=Math.max(row.counts.total,0),complete=row.counts.succeeded+row.counts.failed+row.counts.cancelled;return total?Math.min(100,Math.round(complete/total*100)):0}
const boxes=ref<CollectBoxItem[]>([]),boxError=ref(''),querying=ref('')
const boxTasks=computed(()=>collectTasks(boxes.value))
const taskShops=(task:UnifiedTask)=>task.raw as CollectBoxItem[]
let stopped=false,timer:number|undefined,reading=false
async function loadBoxes(){
 if(stopped||reading||!props.canRead)return
 reading=true
 window.clearTimeout(timer)
 try{
  const reply=await window.pod.publications('collectBoxList',{})
  if(!reply.ok||!Array.isArray(reply.value))throw Error()
  if(!stopped&&props.canRead){boxes.value=reply.value as CollectBoxItem[];boxError.value=''}
 }catch{boxError.value='入箱与上架进度暂时无法更新，正在重连'}
 finally{
  reading=false
  if(!stopped&&props.canRead)timer=window.setTimeout(loadBoxes,boxTasks.value.some(t=>t.status==='active')?2500:12000)
 }
}
async function queryShop(row:CollectBoxItem){
 if(querying.value)return
 querying.value=row.id
 localError.value=''
 try{
  const result=await window.pod.source<{publish_status:string;message:string}>('composition',{op:'publishResult',draft_id:row.draft_id,id:row.id})
  if(!result.ok)throw Error()
  if(!result.value.publish_status)localError.value=result.value.message
  await loadBoxes()
 }catch{localError.value='未取得上架结果，请稍后再查询。'}finally{querying.value=''}
}
onMounted(()=>{void loadBoxes()})
watch(()=>props.canRead,v=>{if(v)void loadBoxes();else boxes.value=[]})
onUnmounted(()=>{stopped=true;window.clearTimeout(timer)})
const allTasks=computed<UnifiedTask[]>(()=>{
  const local=localTasks.value.map(task=>({id:`local-${task.key}`,source:'local' as const,type:localType(task),label:typeLabel(localType(task)),title:task.name||'未命名本机任务',status:localStatus(task),statusLabel:localStatusLabel(task),progress:Math.max(0,Math.min(100,task.progress||0)),progressLabel:localProgress(task),createdAt:task.createdAt||'',error:task.error,raw:task}))
  const remote=props.rows.filter(row=>row.kind!=='publish').map(row=>({id:`remote-${row.id}`,source:'remote' as const,type:row.kind==='generate'?(row.mode==='extract'?'extract':'generate'):(['upload','download','compose'].includes(row.kind)?row.kind as TaskType:'other'),label:remoteKind(row),title:`${remoteKind(row)} · 批次 ${row.id.slice(0,8)}`,status:remoteStatus(row),statusLabel:remoteStatusLabel(row),progress:remoteProgress(row),progressLabel:`${row.counts.succeeded}/${row.counts.total} 步`,createdAt:row.created_at,error:row.counts.failed?`${row.counts.failed} 个步骤失败`:row.counts.uncertain?'有步骤待核实':'',raw:row}))
  const published=publications.value.map(row=>({id:`publication-${row.id}`,source:'publication' as const,type:'publish' as const,label:'投店任务',title:row.product_title||'未命名发布稿',status:publicationStatus(row),statusLabel:publicationLabel(row.state),progress:Math.max(0,Math.min(100,row.progress||0)),progressLabel:`${Math.round(row.progress||0)}%`,createdAt:row.updated_at||row.created_at,error:row.last_error,raw:row}))
  // 当前正在贴图的一条优先于同批排队任务，进行中的任务优先于历史记录。
  const priority=(t:UnifiedTask)=>t.status!=='active'?0:t.source==='local'&&t.type==='compose'&&!localTask(t).queued?2:1
  return [...local,...remote,...published,...boxTasks.value].sort((a,b)=>priority(b)-priority(a)||new Date(b.createdAt||0).getTime()-new Date(a.createdAt||0).getTime()||a.id.localeCompare(b.id))
})
const visibleTasks=computed(()=>{const term=keyword.value.trim().toLowerCase();return allTasks.value.filter(task=>(statusFilter.value==='all'||task.status===statusFilter.value)&&(typeFilter.value==='all'||task.type===typeFilter.value)&&(!term||[task.title,task.label,task.statusLabel,task.error||''].some(value=>value.toLowerCase().includes(term))))})
const taskStats=computed(()=>({all:allTasks.value.length,active:allTasks.value.filter(task=>task.status==='active').length,attention:allTasks.value.filter(task=>task.status==='attention').length,done:allTasks.value.filter(task=>task.status==='done').length}))
const statusLabels=[
 {value:'all',label:'全部任务',icon:Inbox},
 {value:'active',label:'进行中',icon:Clock3},
 {value:'attention',label:'需处理',icon:AlertCircle},
 {value:'done',label:'已完成',icon:CheckCircle2}
] as const

async function loadPublications(){publicationBusy.value=true;try{const reply=await window.pod.publications('list',{});if(!reply.ok||!Array.isArray(reply.value))throw Error();publications.value=reply.value as Publication[]}catch{localError.value='投店任务暂不可用，请稍后刷新'}finally{publicationBusy.value=false}}
async function loadPublicationHistory(row:Publication){historyFailed.value=false;publicationHistory.value=undefined;try{const reply=await window.pod.publications('history',{id:row.id});if(!reply.ok||!reply.value||Array.isArray(reply.value))throw Error();publicationHistory.value=reply.value as PublicationHistory}catch{historyFailed.value=true}}
async function cancelPublication(row:Publication){const batch=props.rows.find(item=>item.id===row.batch_id);if(!batch){localError.value='批次版本未同步，请先刷新任务中心';return};const reply=await window.pod.taskControl('cancelBatch',{id:row.batch_id,version:batch.row_version,reason:'用户在任务中心取消投店任务'});if(!reply.ok)localError.value='取消未提交，任务状态可能已经变化';else{await loadPublications();emit('refresh')}}
async function retryPublication(row:Publication){const reply=await window.pod.publications('retry',{id:row.id,version:row.step_row_version,reason:'用户在任务中心重试内部准备步骤'});if(!reply.ok)localError.value='重试未提交，任务状态可能已经变化';else{await loadPublications();emit('refresh')}}
watch([expanded,()=>props.rows,()=>publications.value],async(_,__,onCleanup)=>{let stale=false;onCleanup(()=>{stale=true});detail.value=undefined;failed.value=false;publicationHistory.value=undefined;historyFailed.value=false;const remote=props.rows.find(item=>item.id===expanded.value);const publication=publications.value.find(item=>item.id===expanded.value||`publication-${item.id}`===expanded.value);if(publication){if(props.canRead)await loadPublicationHistory(publication);return}if(!props.canRead||!expanded.value||!remote)return;try{const reply=await window.pod.steps(expanded.value);if(stale)return;if(reply.ok)detail.value=reply.value;else failed.value=true}catch{if(!stale)failed.value=true}})
async function retry(task:LocalTask){localError.value='';const reply=task.kind==='compose'||task.kind==='export'?await window.pod.source('composition',{op:'retry',id:task.key}):await window.pod.source('retry',{id:task.key});if(!reply.ok)localError.value='重试未提交，请稍后再试';else if(reply.value==='busy')localError.value='有印花正在下载，请稍后再试'}
async function cancel(task:LocalTask){localError.value='';const reply=task.kind==='compose'||task.kind==='export'?await window.pod.source('composition',{op:'cancel',id:task.key}):await window.pod.source('cancel',{id:task.key});if(!reply.ok)localError.value='取消未提交，请稍后再试'}
async function cancelBatch(row:Batch){localError.value='';const reply=await window.pod.taskControl('cancelBatch',{id:row.id,version:row.row_version,reason:'用户在任务中心取消任务批次'});if(!reply.ok)localError.value='批次取消未提交，任务状态可能已经变化';else emit('refresh')}
async function controlStep(step:Steps['rows'][number],op:'retryStep'|'resumeStep'){localError.value='';const reply=await window.pod.taskControl(op,{id:step.id,version:step.row_version,reason:op==='retryStep'?'用户在任务中心重试步骤':'用户在任务中心恢复步骤'});if(!reply.ok)localError.value='步骤操作未提交，任务状态可能已经变化';else emit('refresh')}
const remoteTask=(task:UnifiedTask)=>task.raw as Batch
const localTask=(task:UnifiedTask)=>task.raw as LocalTask
const publicationTask=(task:UnifiedTask)=>task.raw as Publication
const taskKey=(task:UnifiedTask)=>task.source==='remote'?remoteTask(task).id:task.source==='publication'?publicationTask(task).id:''
const toggleDetails=(task:UnifiedTask)=>{if(task.source==='collect')expanded.value=expanded.value===task.id?'':task.id;else if(task.source==='remote')expanded.value=expanded.value===remoteTask(task).id?'':remoteTask(task).id;else if(task.source==='publication')expanded.value=expanded.value===publicationTask(task).id?'':publicationTask(task).id}
const retryTask=async(task:UnifiedTask)=>{if(task.source==='local')await retry(localTask(task));else if(task.source==='publication')await retryPublication(publicationTask(task))}
const cancelTask=async(task:UnifiedTask)=>{if(task.source==='local')await cancel(localTask(task));else if(task.source==='publication')await cancelPublication(publicationTask(task));else await cancelBatch(remoteTask(task))}
const canRetry=(task:UnifiedTask)=>task.status==='attention'&&(task.source==='local'||task.source==='publication')
const canCancel=(task:UnifiedTask)=>task.source!=='collect'&&task.status==='active'&&!(task.source==='local'&&localTask(task).state==='savingDraft')
onMounted(()=>{void loadPublications()})
watch(()=>props.rows,()=>{if(props.rows.some(row=>row.kind==='publish'))void loadPublications()},{deep:true})
</script>

<template>
  <div class="task-page">
    <div class="task-overview" role="group" aria-label="按状态筛选">
      <button v-for="option in statusLabels" :key="option.value" type="button"
        class="metric-card" :class="'metric-'+option.value" :aria-pressed="statusFilter===option.value"
        @click="statusFilter=option.value">
        <span class="metric-icon"><component :is="option.icon" aria-hidden="true"/></span>
        <span><small>{{option.label}}</small><strong>{{taskStats[option.value]}}</strong></span>
      </button>
    </div>
    <section class="task-workspace" aria-label="任务列表">
      <p v-if="composition?.status?.kind==='preparing'" role="status">组合贴图 · {{composition.status.detail}}</p>
      <div class="task-toolbar"><label class="type-select"><span>任务类型</span><select v-model="typeFilter"><option v-for="option in typeOptions" :key="option.value" :value="option.value">{{option.label}}</option></select></label><label class="task-search"><span>搜索任务</span><input v-model="keyword" type="search" placeholder="输入任务名称或失败原因" aria-label="搜索任务"/></label></div>
      <p v-if="boxError" role="alert" class="task-alert">{{boxError}}</p>
      <p v-if="localError" class="task-alert" role="alert"><AlertCircle :size="16"/> {{localError}}</p>
      <div class="list-heading"><div><h2>任务列表</h2><small>进行中的任务会自动排在前面</small></div><strong>{{visibleTasks.length}} 项</strong></div>
      <div v-if="!visibleTasks.length" class="task-empty"><Inbox :size="30"/><strong>{{allTasks.length?'没有匹配的任务':'暂无任务'}}</strong><small>{{allTasks.length?'试试切换状态或任务类型':'新的任务会显示在这里'}}</small></div>
      <div v-else class="task-list"><article v-for="task in visibleTasks" :key="task.id" class="task-card" :class="[`is-${task.status}`,`type-${task.type}`]"><div class="task-card-main"><div class="task-type-icon"><Picture v-if="task.type==='extract'"/><Clock3 v-else-if="task.type==='generate'"/><UploadCloud v-else-if="task.type==='upload'||task.type==='download'"/><SendIcon v-else-if="task.type==='publish'"/><Inbox v-else/></div><div class="task-copy"><div class="task-title-row"><h3>{{task.title}}</h3><span class="type-badge">{{task.label}}</span></div><div class="task-meta"><span>{{task.source==='local'?'本机任务':task.source==='remote'?'服务端任务':'发布任务'}}</span><span>{{formatTime(task.createdAt)}}</span><span v-if="task.error" class="danger">{{task.error}}</span></div></div><span class="status-badge" :class="`status-${task.status}`">{{task.statusLabel}}</span></div><div class="task-progress"><div class="progress-track"><span :style="{width:`${task.progress}%`}"/></div><strong>{{task.progressLabel}}</strong><small v-if="task.source==='remote'">{{remoteTask(task).counts.pending}} 待处理</small></div><div class="task-card-foot"><small v-if="task.status==='attention'" class="foot-message danger"><AlertCircle :size="14"/> {{task.error||'存在失败或待核实步骤，展开查看详情'}}</small><small v-else-if="task.status==='done'" class="foot-message done-message"><CheckCircle2 :size="14"/> 已完成</small><span v-else class="foot-message">{{task.source==='remote'?(remoteTask(task).counts.waiting_human?'等待人工处理':remoteTask(task).counts.waiting_device?'等待设备':remoteTask(task).counts.waiting_external?'等待外部结果':remoteTask(task).counts.blocked?'等待前置步骤':'服务端正在处理'):task.source==='collect'?'服务器正在处理，可离开本页':task.source==='publication'?'发布流程进行中':localTask(task).queued?'等待前面的贴图任务完成':'任务正在本机执行'}}</span><div class="task-actions"><button v-if="task.source!=='local'" class="action-button" :aria-expanded="expanded===task.id" :title="expanded===task.id?'收起详情':'查看详情'" @click="toggleDetails(task)"><ChevronDown :class="{rotated:expanded===task.id}"/><span>{{expanded===task.id?'收起':'详情'}}</span></button><button v-if="task.source==='remote'&&remoteTask(task).kind==='generate'" class="action-button" title="查看生成结果" @click="$emit('batch',remoteTask(task).id)"><Picture/><span>结果</span></button><a v-if="task.source==='local'&&task.type==='compose'&&task.status==='done'" class="action-button" href="#/drafts">查看发布稿</a><a v-else-if="task.source==='local'&&localTask(task).state==='needsTitle'" class="action-button" href="#/compose">补充标题</a><button v-else-if="canRetry(task)" class="action-button" title="重试任务" @click="retryTask(task)"><RotateCcw/><span>重试</span></button><button v-if="canCancel(task)" class="action-button danger-action" title="取消任务" @click="cancelTask(task)"><X/><span>取消</span></button></div></div>
      <div v-if="task.source==='collect'&&expanded===task.id" class="task-detail">
       <div class="detail-heading"><strong>逐店结果</strong><a href="#/drafts">查看发布稿</a></div>
       <div v-for="row in taskShops(task)" :key="row.id" class="collect-shop">
        <strong>{{row.shop_name||row.shop_id}}</strong>
        <span>{{collectStage(row)}}</span><span v-if="row.detail_id">采集箱详情号 {{row.detail_id}}</span>
        <button v-if="row.verified&&['accepted','unknown','submitting'].includes(row.publish_status||'')" class="action-button" :disabled="!!querying" @click="queryShop(row)">{{querying===row.id?'查询中…':'查询上架结果'}}</button>
        <p v-if="collectReason(row)" class="danger">{{collectReason(row)}}</p>
       </div>
       <CollectRecovery :rows="taskShops(task)" @refresh="loadBoxes"/>
      </div>
      <div v-if="task.source==='remote'&&expanded===remoteTask(task).id" class="task-detail"><div class="detail-heading"><strong>步骤进度</strong><span>{{remoteTask(task).counts.succeeded}} / {{remoteTask(task).counts.total}} 已完成</span></div><div v-if="!detail" class="detail-loading">{{failed?'步骤暂不可用':'正在读取步骤…'}}</div><div v-else class="step-list"><div v-for="step in detail.rows" :key="step.id" class="step-item"><div class="step-marker" :class="{failed:!!step.error,done:step.state==='succeeded'}"/><div class="step-content"><div class="step-line"><strong>{{remoteStepKind(remoteTask(task),step.kind)}}</strong><span>{{phases[step.state]||states[step.state]||step.state}}</span><b>{{step.progress}}%</b></div><div class="step-track"><span :style="{width:`${step.progress}%`}"/></div><p v-if="step.error" class="danger">失败原因：{{step.error}}</p><div class="step-actions"><button v-if="step.allowed_actions?.includes('retry')" title="重试步骤" @click="controlStep(step,'retryStep')"><RotateCcw :size="14"/>重试</button><button v-if="step.allowed_actions?.includes('resume')" title="恢复步骤" @click="controlStep(step,'resumeStep')"><RefreshCw :size="14"/>恢复</button></div></div></div><small v-if="detail.more" class="detail-more">仅显示最近 100 个步骤</small></div></div><div v-if="task.source==='publication'&&expanded===task.id" class="task-detail publication-history"><div class="detail-heading"><strong>发布尝试与平台回执</strong><span v-if="publicationBusy">读取中…</span><span v-else-if="historyFailed">历史暂不可用</span><span v-else>{{publicationHistory?.attempts.length||0}} 次尝试 · {{publicationHistory?.receipts.length||0}} 条回执</span></div><div v-if="historyFailed" class="detail-loading">发布历史读取失败，请刷新后重试。</div><div v-else-if="!publicationHistory" class="detail-loading">正在读取发布历史…</div><div v-else-if="!publicationHistory.attempts.length" class="detail-loading">暂无外部调用记录，当前仍处于内部准备阶段。</div><div v-else class="publication-attempt-list"><article v-for="attempt in publicationHistory.attempts" :key="attempt.id" class="publication-attempt"><div class="publication-attempt-head"><strong>第 {{attempt.attempt_no}} 次尝试</strong><span :class="{danger:attempt.state==='uncertain'||attempt.call_state==='uncertain'}">{{historyState(attempt.state)}} / {{historyState(attempt.call_state)}}</span></div><div class="publication-attempt-meta"><span>通道 {{attempt.channel||'—'}}</span><span>操作 {{attempt.operation||'—'}}</span><span>请求 {{formatHistoryTime(attempt.requested_at)}}</span><span>结束 {{formatHistoryTime(attempt.finished_at)}}</span></div><div class="publication-attempt-meta"><span>调用编号 {{attempt.call_id||'—'}}</span><span>任务编号 {{attempt.provider_task_id||'—'}}</span><span>载荷摘要 {{attempt.payload_hash||'—'}}</span></div><div v-for="receipt in attemptReceipts(attempt.id)" :key="receipt.id" class="publication-receipt"><div><strong>平台回执</strong><span>{{historyState(receipt.mapped_state)}}</span></div><small>{{receipt.source||'—'}} · {{formatHistoryTime(receipt.observed_at)}} · {{receipt.platform_item_id||'无平台商品编号'}}</small><p v-if="receipt.reason_text" :class="{danger:receipt.mapped_state==='uncertain'||receipt.mapped_state==='failed'}">{{receipt.reason_code?`${receipt.reason_code}：`:''}}{{receipt.reason_text}}</p></div></article></div><small class="history-note">载荷只显示摘要，不展示凭据或敏感字段；“待核实”状态不会自动重发。</small></div></article></div>
    </section>
  </div>
</template>

<style scoped>
.collect-shop{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--line)}
.collect-shop p{flex-basis:100%;margin:0;white-space:normal;overflow-wrap:anywhere}
.task-page{padding-bottom:20px;border-top:1px solid var(--line)}
.task-overview{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:18px 0}
.metric-card{justify-content:flex-start;text-align:left;gap:12px;border-radius:9px;background:var(--panel);padding:14px 16px;min-width:0}
.metric-card:is([aria-pressed=true],:hover){border-color:var(--accent)}
.metric-card[aria-pressed=true]{background:var(--soft);box-shadow:inset 0 0 0 1px var(--accent)}
.metric-card[aria-pressed=true] small{color:var(--accent);font-weight:600}
.metric-icon{width:36px;height:36px;border-radius:8px;display:grid;place-items:center;background:var(--soft);color:var(--accent);flex:none}
.metric-card small{display:block;margin-bottom:3px}
.metric-card strong{display:block;font-size:22px;line-height:1.1;font-variant-numeric:tabular-nums}
.metric-attention .metric-icon{background:rgba(255,170,161,.11);color:var(--cockpit-danger)}
.metric-done .metric-icon{background:rgba(130,217,180,.11);color:var(--cockpit-success)}
.task-workspace{border-top:1px solid var(--line);padding-top:18px}.task-toolbar{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;padding-bottom:18px}.type-select,.task-search{display:grid;gap:5px;color:var(--muted);font-size:12px}.type-select select,.task-search input{height:38px;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);color:var(--cockpit-text);padding:0 10px;outline:none;font:inherit}.type-select select{min-width:148px}.task-search{flex:1;min-width:220px;max-width:480px}.type-select select:focus,.task-search input:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}.task-alert{display:flex;align-items:center;gap:7px;color:var(--cockpit-danger);border:1px solid color-mix(in srgb,var(--cockpit-danger) 32%,transparent);background:color-mix(in srgb,var(--cockpit-danger) 7%,transparent);border-radius:7px;padding:10px 12px;margin:0 0 14px;font-size:13px}.list-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin:4px 0 12px}.list-heading h2{margin:0 0 3px;font-size:17px}.list-heading small,.list-heading>strong{color:var(--muted);font-size:12px}.list-heading>strong{font-variant-numeric:tabular-nums}
.task-list{display:grid;gap:10px}.task-card{border:1px solid var(--line);border-radius:9px;background:var(--panel);overflow:hidden;transition:border-color .15s,background-color .15s}.task-card:hover{border-color:color-mix(in srgb,var(--accent) 35%,var(--line))}.task-card.is-attention{border-left:3px solid var(--cockpit-danger)}.task-card.is-active{border-left:3px solid var(--accent)}.task-card.is-done{border-left:3px solid var(--cockpit-success)}.task-card-main{display:flex;align-items:center;gap:12px;padding:14px 16px 9px}.task-type-icon{width:34px;height:34px;border-radius:8px;display:grid;place-items:center;background:var(--soft);color:var(--accent);flex:none}.type-extract .task-type-icon{color:#f0b26a;background:rgba(240,178,106,.12)}.type-generate .task-type-icon{color:#bfa8ff;background:rgba(191,168,255,.12)}.type-publish .task-type-icon{color:#82d9b4;background:rgba(130,217,180,.12)}.task-type-icon svg{width:17px}.task-copy{min-width:0;flex:1}.task-title-row{display:flex;align-items:center;gap:8px;min-width:0}.task-title-row h3{font-size:14px;font-weight:650;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.type-badge{border:1px solid color-mix(in srgb,var(--accent) 28%,transparent);border-radius:999px;color:var(--accent);padding:2px 7px;font-size:11px;white-space:nowrap;flex:none}.task-meta{display:flex;align-items:center;gap:9px;min-width:0;margin-top:4px;color:var(--muted);font-size:11px}.task-meta span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.task-meta span+span::before{content:'·';margin-right:9px;color:var(--line)}.task-meta .danger{color:var(--cockpit-danger)}.status-badge{border-radius:999px;padding:4px 9px;font-size:11px;white-space:nowrap;flex:none}.status-active{background:var(--soft);color:var(--accent)}.status-attention{background:rgba(255,170,161,.11);color:var(--cockpit-danger)}.status-done{background:rgba(130,217,180,.11);color:var(--cockpit-success)}.task-progress{display:flex;align-items:center;gap:10px;padding:0 16px}.progress-track,.step-track{height:6px;border-radius:99px;background:var(--cockpit-input);overflow:hidden;flex:1}.progress-track span,.step-track span{display:block;height:100%;border-radius:inherit;background:var(--accent);transition:width .2s}.is-attention .progress-track span{background:var(--cockpit-danger)}.is-done .progress-track span{background:var(--cockpit-success)}.task-progress strong{font-size:12px;min-width:42px;text-align:right;font-variant-numeric:tabular-nums}.task-progress small{min-width:52px;text-align:right;color:var(--muted);font-size:11px}.task-card-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 16px 12px}.foot-message{display:flex;align-items:center;gap:5px;min-width:0;color:var(--muted);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.foot-message.danger{color:var(--cockpit-danger)}.done-message{color:var(--cockpit-success)}.task-actions{display:flex;align-items:center;gap:5px;flex:none}.action-button{height:30px;border:1px solid var(--line);border-radius:6px;padding:0 8px;color:var(--muted);font-size:11px}.action-button:hover{border-color:var(--accent);color:var(--accent)}.action-button svg{width:14px;height:14px}.action-button .rotated,.rotated{transform:rotate(180deg)}.danger-action:hover{border-color:var(--cockpit-danger);color:var(--cockpit-danger)}
.task-detail{border-top:1px solid var(--line);background:color-mix(in srgb,var(--cockpit-input) 55%,transparent);padding:14px 16px 16px}.detail-heading{display:flex;justify-content:space-between;gap:12px;margin-bottom:12px;font-size:12px}.detail-heading span{color:var(--muted)}.detail-loading{color:var(--muted);font-size:12px;padding:12px 0}.step-list{display:grid;gap:12px}.step-item{display:flex;gap:10px}.step-marker{width:8px;height:8px;border-radius:50%;margin-top:5px;background:var(--accent);box-shadow:0 0 0 3px var(--soft);flex:none}.step-marker.done{background:var(--cockpit-success);box-shadow:0 0 0 3px rgba(130,217,180,.11)}.step-marker.failed{background:var(--cockpit-danger);box-shadow:0 0 0 3px rgba(255,170,161,.11)}.step-content{min-width:0;flex:1}.step-line{display:flex;align-items:center;gap:8px;font-size:12px}.step-line strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.step-line span{color:var(--muted);font-size:11px}.step-line b{margin-left:auto;font-weight:500;color:var(--muted);font-size:11px}.step-track{height:4px;margin-top:7px}.step-content p{margin:6px 0 0;font-size:11px}.step-actions{display:flex;gap:5px;margin-top:7px}.step-actions button{height:27px;padding:0 8px;border:1px solid var(--line);border-radius:6px;color:var(--muted);font-size:11px}.step-actions button:hover{border-color:var(--accent);color:var(--accent)}.detail-more{display:block;margin:4px 0 0 18px}.task-empty{display:grid;place-items:center;gap:8px;border:1px dashed var(--line);border-radius:9px;padding:58px 20px;color:var(--muted)}.task-empty strong{color:var(--cockpit-text);font-size:14px}.task-empty svg{color:var(--accent)}
.publication-attempt-list{display:grid;gap:10px}.publication-attempt{border:1px solid var(--line);border-radius:7px;padding:11px 12px;background:color-mix(in srgb,var(--cockpit-bg) 72%,transparent)}.publication-attempt-head,.publication-receipt>div{display:flex;align-items:center;justify-content:space-between;gap:10px}.publication-attempt-head{font-size:12px}.publication-attempt-head span{color:var(--muted)}.publication-attempt-meta{display:flex;flex-wrap:wrap;gap:5px 14px;margin-top:7px;color:var(--muted);font-size:11px}.publication-attempt-meta span{overflow-wrap:anywhere}.publication-receipt{margin-top:9px;padding:8px 9px;border-left:2px solid var(--accent);background:var(--soft)}.publication-receipt strong,.publication-receipt span{font-size:11px}.publication-receipt span{color:var(--muted)}.publication-receipt small{display:block;margin-top:4px;color:var(--muted);font-size:10px}.publication-receipt p{margin:5px 0 0;font-size:11px}.history-note{display:block;margin-top:10px;color:var(--muted);font-size:10px}
@media(max-width:900px){.task-overview{grid-template-columns:repeat(2,minmax(0,1fr))}.task-toolbar{align-items:stretch}.task-search{flex-basis:100%}}
@media(max-width:640px){.task-overview{gap:8px;padding:14px 0}.metric-card{padding:11px 12px}.metric-icon{width:30px;height:30px}.metric-card strong{font-size:19px}.task-toolbar{gap:8px}.type-select{flex:1}.type-select select{width:100%;min-width:0}.task-search{flex-basis:auto;min-width:0}.task-card-main{align-items:flex-start;padding:12px}.task-title-row{align-items:flex-start;flex-direction:column;gap:4px}.status-badge{margin-left:auto}.task-meta{flex-wrap:wrap}.task-progress{padding:0 12px}.task-card-foot{align-items:flex-start;flex-direction:column;padding:9px 12px 12px}.task-actions{width:100%;justify-content:flex-end}.task-detail{padding:12px}.step-line{flex-wrap:wrap}.step-line b{margin-left:0}.list-heading{align-items:flex-start;flex-direction:column;gap:4px}}
</style>
