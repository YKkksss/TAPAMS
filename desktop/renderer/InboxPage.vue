<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {Inbox,ChevronDown,AlertCircle,Clock3,RotateCcw,X,RefreshCw,UploadCloud,Image as Picture} from '@lucide/vue'
import type {Batch,Steps,Runtime} from './model'

const props=defineProps<{rows:Batch[];runtime:Runtime;busy:boolean;error:boolean;canRead:boolean}>()
const expanded=ref(''), detail=ref<Steps>(), failed=ref(false), filter=ref(false), localError=ref('')
const phases:Record<string,string>={queued:'排队中',waiting_device:'等待设备',waiting_external:'等待外部结果',uncertain:'待核实',waiting_human:'等待人工处理',blocked:'等待前置步骤'}
const kinds:Record<string,string>={trend:'趋势采集',link:'链接采集',upload:'文件上传',extract:'印花提取',generate:'印花裂变',inspect:'印花检查',archive:'编号归档',compose:'合图',publish:'逐店发布',reconcile:'发布核对',shop_sync:'店铺同步',production:'商品生产'}
const states:Record<string,string>={created:'已创建',running:'进行中',succeeded:'已完成',failed:'失败',partial_failed:'部分失败',cancelled:'已取消',queued:'排队中',uploading:'上传中',verifying:'核验中',classifying:'识别中',extracting:'提取中',ready:'已完成',duplicate:'重复已跳过'}
const localTasks=computed(()=>props.runtime.imports||[])
const localAttention=computed(()=>localTasks.value.filter(task=>['failed','cancelled'].includes(task.state)))
const attention=computed(()=>props.rows.filter(row=>row.counts.uncertain||row.counts.failed))
const shownLocal=computed(()=>filter.value?localAttention.value:localTasks.value)
const shownRemote=computed(()=>filter.value?attention.value:props.rows)
const totalAttention=computed(()=>localAttention.value.length+attention.value.length)
const localKind=(task:{kind?:string;category?:string})=>task.kind==='extract'?'印花提取':task.kind==='upload'?'文件上传':task.category==='garment'?'本地处理':'本机任务'
const localStatus=(task:{state:string;error?:string})=>task.error||states[task.state]||task.state

watch([expanded,()=>props.rows],async(_,__,onCleanup)=>{
  let stale=false; onCleanup(()=>{stale=true}); detail.value=undefined; failed.value=false
  if(!props.canRead||!expanded.value||!props.rows.some(row=>row.id===expanded.value)) return
  try { const reply=await window.pod.steps(expanded.value); if(stale)return; if(reply.ok) detail.value=reply.value; else failed.value=true }
  catch { if(!stale)failed.value=true }
})
async function retry(task:{key:string}) {
  localError.value=''; const reply=await window.pod.source('retry',{id:task.key}); if(!reply.ok)localError.value='重试未提交，请稍后再试'
}
async function cancel(task:{key:string}) {
  localError.value=''; const reply=await window.pod.source('cancel',{id:task.key}); if(!reply.ok)localError.value='取消未提交，请稍后再试'
}
</script>

<template>
  <div class="tabs">
    <button :aria-pressed="!filter" @click="filter=false"><Clock3/>全部任务</button>
    <button :aria-pressed="filter" @click="filter=true"><AlertCircle/>待处理 {{error?'':totalAttention}}</button>
    <button class="tool" title="刷新服务端任务" aria-label="刷新服务端任务" :disabled="busy" @click="$emit('refresh')"><RefreshCw/></button>
  </div>
  <p v-if="localError" role="alert">{{localError}}</p>

  <section class="task-section" aria-label="本机任务">
    <div class="task-section-heading"><h2><UploadCloud :size="18"/>本机任务</h2><small>上传、分类、印花提取 · 实时更新</small></div>
    <div v-if="!shownLocal.length" class="task-empty"><Inbox :size="26"/>{{filter?'暂无失败或取消的本机任务':'暂无本机任务'}}</div>
    <div v-else class="task-table-wrap">
      <table class="task-table"><thead><tr><th>任务</th><th>类型</th><th>状态</th><th>进度</th><th>操作</th></tr></thead><tbody>
        <tr v-for="task in shownLocal" :key="task.key"><td class="task-name" :title="task.name">{{task.name}}</td><td>{{localKind(task)}}</td><td :class="{danger:!!task.error}">{{localStatus(task)}}</td><td><progress :value="task.progress" max="100"/><small>{{task.progress}}%</small></td><td class="task-actions"><button v-if="['failed','cancelled'].includes(task.state)" title="重试" aria-label="重试" @click="retry(task)"><RotateCcw :size="15"/></button><button v-else-if="['queued','uploading','verifying','classifying','extracting'].includes(task.state)" title="取消" aria-label="取消" @click="cancel(task)"><X :size="15"/></button></td></tr>
      </tbody></table>
    </div>
  </section>

  <section class="task-section" aria-label="服务端批次">
    <div class="task-section-heading"><h2><Picture :size="18"/>服务端批次</h2><small>{{busy?'同步中…':'由服务器任务运行时更新'}}</small></div>
    <div v-if="!shownRemote.length" class="task-empty"><Inbox :size="26"/>{{busy?'正在读取批次…':error?'批次数据暂不可用':filter?'暂无待处理批次':'暂无服务端批次'}}</div>
    <div v-else class="remote-list">
      <details v-for="row in shownRemote" :key="row.id" :open="expanded===row.id">
        <summary @click.prevent="expanded=expanded===row.id?'':row.id"><span><b>{{kinds[row.kind]||row.kind}}</b><small>{{new Date(row.created_at).toLocaleString('zh-CN')}}</small></span><span class="progress">{{row.counts.succeeded}} / {{row.counts.total}} 步</span><span :class="{danger:row.counts.failed||row.counts.uncertain}">{{row.counts.uncertain?'待核实':states[row.state]||row.state}}</span><ChevronDown/></summary>
        <p>批次编号：{{row.id}}</p><p>待处理 {{row.counts.pending}}　待核实 {{row.counts.uncertain}}　失败 {{row.counts.failed}}　已取消 {{row.counts.cancelled}}</p>
        <template v-if="canRead&&expanded===row.id"><p v-if="!detail">{{failed?'步骤暂不可用':'正在读取步骤…'}}</p><p v-for="step in detail?.rows" :key="step.id">{{kinds[step.kind]||step.kind}} · {{phases[step.state]||states[step.state]||step.state}} · {{step.progress}}% <span v-if="step.error" class="danger">{{step.error}}</span></p><p v-if="detail?.more">仅显示最近 100 个步骤</p></template>
      </details>
    </div>
  </section>
</template>

<style scoped>
.task-section {padding:20px 0}
.task-section-heading {display:flex;align-items:center;gap:12px;margin-bottom:12px}
.task-section-heading h2 {margin:0}
.task-section-heading small {margin-left:auto}
.task-empty {display:grid;place-items:center;gap:8px;padding:32px 0;color:var(--muted)}
.task-table-wrap {overflow:auto;border-top:1px solid var(--line)}
.task-table {width:100%;min-width:640px;border-collapse:collapse}
.task-table th,.task-table td {text-align:left;padding:12px 10px;border-bottom:1px solid var(--line);font-size:13px;white-space:nowrap}
.task-table th {font-weight:600;color:var(--muted)}
.task-name {max-width:300px;overflow:hidden;text-overflow:ellipsis}
.task-table progress {width:110px;height:7px;accent-color:var(--accent);vertical-align:middle;margin-right:8px}
.task-actions button {width:32px;height:32px;color:var(--muted)}
.task-actions button:hover {color:var(--accent)}
.remote-list details {border-bottom:1px solid var(--line)}
summary {display:grid;grid-template-columns:1fr 120px 100px 20px;align-items:center;cursor:pointer;padding:14px 10px;gap:12px}
summary small {display:block}
summary svg {width:16px;color:var(--muted)}
details[open] summary svg {transform:rotate(180deg)}
details p {padding:0 10px;overflow-wrap:anywhere;color:var(--muted)}
@media(max-width:760px){summary{grid-template-columns:1fr auto 16px;gap:5px}.progress{grid-column:1;grid-row:2;font-size:12px}.task-section-heading{align-items:flex-start;flex-direction:column}.task-section-heading small{margin-left:0}}
</style>
