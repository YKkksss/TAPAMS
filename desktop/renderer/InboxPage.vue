<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {AlertCircle,ChevronDown,Clock3,Inbox,RefreshCw,RotateCcw} from '@lucide/vue'
import type {Batch,Steps} from './model'
import {
  TASK_STATUS_LABELS,
  buildTaskRows,
  filterAndSortTaskRows,
  listTaskKinds,
  loadTaskCenterView,
  retryLocalExtraction,
  sanitizeTaskError,
  saveTaskCenterView,
  taskKindLabel,
  taskSourceLabel,
  type LocalExtractionTask,
  type TaskCenterSort,
  type TaskCenterStatusFilter,
  type TaskCenterView,
  type TaskRow,
} from './task-center'

const props = defineProps<{
  rows:Batch[]
  localTasks:LocalExtractionTask[]
  busy:boolean
  error:boolean
  canRead:boolean
  connection?:string
  warning?:string
}>()

const statusOptions:{value:TaskCenterStatusFilter;label:string}[]=[
  {value:'all',label:'全部状态'},
  {value:'attention',label:'需关注'},
  {value:'pending',label:'待执行'},
  {value:'running',label:'进行中'},
  {value:'succeeded',label:'已完成'},
  {value:'partial_failed',label:'部分失败'},
  {value:'failed',label:'失败'},
  {value:'cancelled',label:'已取消'},
  {value:'uncertain',label:'待核实'},
]
const sortOptions:{value:TaskCenterSort;label:string}[]=[
  {value:'recent',label:'最近更新'},
  {value:'oldest',label:'最早创建'},
  {value:'progress',label:'进度优先'},
]
const stepStateLabels:Record<string,string>={
  blocked:'等待前置步骤',
  queued:'排队中',
  pending:'待处理',
  running:'进行中',
  succeeded:'已完成',
  waiting_device:'等待设备',
  waiting_human:'等待人工处理',
  waiting_external:'等待外部结果',
  uncertain:'待核实',
  failed:'失败',
  cancelled:'已取消',
}
const modeLabels:Record<string,string>={front:'单面正面',back:'单面背面',pair:'正背配对'}

const view=ref<TaskCenterView>(loadTaskCenterView())
watch(view,next=>saveTaskCenterView(next),{deep:true})

const allRows=computed(()=>buildTaskRows(props.rows,props.localTasks))
const visibleRows=computed(()=>filterAndSortTaskRows(allRows.value,view.value))
const kindOptions=computed(()=>{
  const list=listTaskKinds(allRows.value)
  if (view.value.kind!=='all' && !list.some(item=>item.kind===view.value.kind)) {
    list.push({kind:view.value.kind,label:taskKindLabel(view.value.kind)})
  }
  return list
})

const expandedKey=ref('')
const steps=ref<Steps|null>(null)
const stepsLoading=ref(false)
const stepsError=ref('')
let stepsSeq=0

function collapse() {
  stepsSeq+=1
  expandedKey.value=''
  steps.value=null
  stepsError.value=''
  stepsLoading.value=false
}
async function loadSteps(id:string) {
  if (!props.canRead) {
    stepsError.value='当前会话无权读取服务端步骤'
    return
  }
  const seq=++stepsSeq
  const key=`server:${id}`
  stepsLoading.value=true
  stepsError.value=''
  steps.value=null
  try {
    const reply=await window.pod.steps(id)
    if (seq!==stepsSeq || expandedKey.value!==key) return
    if (reply.ok) steps.value=reply.value
    else stepsError.value='步骤暂不可用，请稍后重试读取。'
  } catch {
    if (seq===stepsSeq && expandedKey.value===key) stepsError.value='步骤暂不可用，请稍后重试读取。'
  } finally {
    if (seq===stepsSeq) stepsLoading.value=false
  }
}
function toggleRow(row:TaskRow) {
  if (expandedKey.value===row.key) {
    collapse()
    return
  }
  expandedKey.value=row.key
  steps.value=null
  stepsError.value=''
  stepsLoading.value=false
  if (row.source==='server') void loadSteps(row.id)
}
function retryTask(row:TaskRow) {
  if (!row.retryable) return
  retryLocalExtraction(row.id)
}

watch(()=>props.rows,rows=>{
  const key=expandedKey.value
  if (!key.startsWith('server:')) return
  const id=key.slice('server:'.length)
  if (!rows.some(row=>row.id===id)) {
    collapse()
    return
  }
  void loadSteps(id)
})
watch(()=>props.canRead,can=>{ if (!can) collapse() })

function statusLabel(row:TaskRow):string {
  return TASK_STATUS_LABELS[row.status] || row.raw_status || '未知状态'
}
function stepStateLabel(state:string):string {
  return stepStateLabels[state] || state || '未知状态'
}
function connectionLabel(value?:string):string {
  if (value==='online') return '实时连接'
  if (value==='connecting') return '连接中'
  if (value==='offline') return '重连中 · 定时同步'
  if (value==='disabled') return '事件流未启用'
  return '同步状态未知'
}
function formatTime(value:string):string {
  const date=new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN',{hour12:false})
}
function progressLabel(row:TaskRow):string {
  if (row.progress!==null) return `${row.progress}%`
  if (row.source==='local' && (row.status==='pending' || row.status==='running')) {
    return row.raw_status==='registering' ? '登记中' : '处理中'
  }
  return '—'
}
function stepErrorText(error:string):string {
  return sanitizeTaskError(error)
}
</script>

<template>
  <section class="task-center" aria-label="任务中心">
    <div class="tc-toolbar">
      <div class="tc-filters">
        <label class="tc-filter"><span>状态</span>
          <select v-model="view.status" aria-label="按状态筛选">
            <option v-for="item in statusOptions" :key="item.value" :value="item.value">{{item.label}}</option>
          </select>
        </label>
        <label class="tc-filter"><span>类型</span>
          <select v-model="view.kind" aria-label="按任务类型筛选">
            <option value="all">全部类型</option>
            <option v-for="item in kindOptions" :key="item.kind" :value="item.kind">{{item.label}}</option>
          </select>
        </label>
        <label class="tc-filter"><span>排序</span>
          <select v-model="view.sort" aria-label="排序方式">
            <option v-for="item in sortOptions" :key="item.value" :value="item.value">{{item.label}}</option>
          </select>
        </label>
      </div>
      <div class="tc-status">
        <span class="tc-connection" :data-state="connection || 'unknown'"><Clock3/>{{connectionLabel(connection)}}</span>
        <small v-if="busy">正在刷新批次…</small>
        <small v-else>共 {{allRows.length}} 条 · 显示 {{visibleRows.length}} 条</small>
      </div>
    </div>

    <p v-if="error || !canRead" class="tc-alert" role="alert">
      <AlertCircle/>
      {{!canRead ? '当前会话无权读取服务端批次与步骤，仅显示本机会话任务。' : (warning || '服务端批次暂不可用，正在自动重连并定时补查；已保留本机会话任务。')}}
    </p>

    <div v-if="!visibleRows.length" class="tc-empty">
      <Inbox :size="36"/>
      <span>{{!allRows.length ? (busy ? '正在读取任务…' : error ? '服务端任务暂不可用，本机会话暂无任务' : '暂无任务') : '当前筛选条件下暂无任务'}}</span>
    </div>

    <div v-else class="tc-table-wrap">
      <table class="tc-table">
        <thead>
          <tr>
            <th>任务类型 / 来源</th>
            <th>创建时间</th>
            <th>状态</th>
            <th>进度</th>
            <th class="num">成功</th>
            <th class="num">失败</th>
            <th class="num">待处理</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in visibleRows" :key="row.key">
            <tr class="tc-row" :class="{expanded:expandedKey===row.key}" :data-task-id="row.id" :data-source="row.source" :data-status="row.status">
              <td>
                <div class="tc-type">
                  <strong>{{row.label}}</strong>
                  <span class="tc-source" :data-source="row.source">{{taskSourceLabel(row.source)}}</span>
                </div>
                <small class="tc-subject" :title="row.subject">{{row.subject}}</small>
                <small v-if="row.error" class="tc-error">{{row.error}}</small>
              </td>
              <td class="tc-time">
                {{formatTime(row.created_at)}}
                <small v-if="row.updated_at && row.updated_at!==row.created_at">更新 {{formatTime(row.updated_at)}}</small>
              </td>
              <td>
                <span class="tc-badge" :data-status="row.status">{{statusLabel(row)}}</span>
                <small v-if="row.counts.uncertain>0" class="tc-uncertain">待核实 {{row.counts.uncertain}}</small>
              </td>
              <td class="tc-progress">
                <template v-if="row.progress!==null">
                  <progress :value="row.progress" max="100"/><small>{{progressLabel(row)}}</small>
                </template>
                <template v-else-if="row.source==='local' && (row.status==='pending' || row.status==='running')">
                  <progress class="indeterminate"/><small>{{progressLabel(row)}}</small>
                </template>
                <small v-else>—</small>
              </td>
              <td class="num">{{row.counts.succeeded}}</td>
              <td class="num" :class="{danger:row.counts.failed>0}">{{row.counts.failed}}</td>
              <td class="num">{{row.counts.pending}}</td>
              <td class="tc-actions">
                <button v-if="row.retryable" type="button" class="tc-retry" @click="retryTask(row)"><RotateCcw/>重试提取</button>
                <button v-if="row.source==='server'" type="button" class="tc-link" :aria-expanded="expandedKey===row.key" @click="toggleRow(row)">
                  <ChevronDown :class="{open:expandedKey===row.key}"/>{{expandedKey===row.key?'收起步骤':'查看步骤'}}
                </button>
                <button v-else type="button" class="tc-link" :aria-expanded="expandedKey===row.key" @click="toggleRow(row)">
                  {{expandedKey===row.key?'收起详情':'详情'}}
                </button>
              </td>
            </tr>
            <tr v-if="expandedKey===row.key" class="tc-detail-row">
              <td colspan="8">
                <div v-if="row.source==='server'" class="tc-detail">
                  <p><strong>批次编号：</strong>{{row.id}} · 已取消 {{row.counts.cancelled}} · 待核实 {{row.counts.uncertain}} · 步骤总数 {{row.counts.total}}</p>
                  <p v-if="stepsLoading" class="tc-muted">正在读取步骤…</p>
                  <div v-else-if="stepsError" class="tc-detail-error" role="alert">
                    <span>{{stepsError}}</span>
                    <button type="button" class="tc-link" @click="loadSteps(row.id)"><RefreshCw/>重试读取步骤</button>
                  </div>
                  <template v-else-if="steps">
                    <p v-if="!steps.rows.length" class="tc-muted">该批次暂无步骤记录</p>
                    <div v-else class="tc-steps">
                      <div v-for="step in steps.rows" :key="step.id" class="tc-step" :data-state="step.state">
                        <span class="tc-step-kind">{{taskKindLabel(step.kind)}}</span>
                        <span class="tc-badge" :data-status="step.state">{{stepStateLabel(step.state)}}</span>
                        <span class="tc-step-progress">{{step.progress}}%</span>
                        <small v-if="step.error" class="tc-error">{{stepErrorText(step.error)}}</small>
                      </div>
                    </div>
                    <small v-if="steps.more" class="tc-muted">仅显示最近 100 个步骤</small>
                  </template>
                </div>
                <div v-else class="tc-detail">
                  <p><strong>素材：</strong>{{row.subject}} · {{modeLabels[row.mode || ''] || row.mode || '未知模式'}}</p>
                  <p><strong>处理意图：</strong><code>{{row.intent_id || '尚未取得'}}</code> · 尝试 {{row.attempts ?? 0}} 次</p>
                  <p v-if="row.version"><strong>提取版本：</strong>v{{row.version.version_no}} · {{row.version.state}} · {{row.version.faces.length}} 面 · <code>{{row.version.id}}</code></p>
                  <p v-if="row.error" class="tc-error" role="alert">{{row.error}}</p>
                  <small class="tc-muted">本机任务仅保存在当前工作台会话内，预览图请在选品中心查看。</small>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.task-center {min-height:55vh}
.tc-toolbar {display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:14px}
.tc-filters {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.tc-filter {display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.tc-filter select {background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:8px;padding:6px 9px;font:inherit;font-size:13px}
.tc-filter select:focus-visible {outline:2px solid var(--accent);outline-offset:2px}
.tc-status {display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.tc-connection {display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:999px;padding:3px 9px;font-size:12px;color:var(--muted)}
.tc-connection svg {width:14px;height:14px}
.tc-connection[data-state="online"] {color:var(--accent);border-color:var(--accent)}
.tc-connection[data-state="offline"] {color:var(--cockpit-danger);border-color:var(--cockpit-danger)}
.tc-alert {display:flex;align-items:center;gap:8px;border:1px solid var(--cockpit-danger);color:var(--cockpit-danger);background:var(--cockpit-input);border-radius:9px;padding:9px 12px;margin:0 0 12px;font-size:13px}
.tc-alert svg {width:17px;height:17px;flex:none}
.tc-empty {border-top:1px solid var(--line);display:grid;justify-items:center;gap:10px;padding:80px 12px;color:var(--muted)}
.tc-table-wrap {overflow-x:auto;border:1px solid var(--line);border-radius:9px;background:var(--panel)}
.tc-table {width:100%;min-width:900px;border-collapse:collapse;font-size:13px}
.tc-table th {text-align:left;font-weight:600;font-size:12px;color:var(--muted);padding:10px 12px;border-bottom:1px solid var(--line);white-space:nowrap;background:var(--cockpit-input)}
.tc-table td {padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
.tc-row:last-child td {border-bottom:none}
.tc-row.expanded td {background:var(--soft)}
.tc-row:hover td {background:var(--soft)}
.tc-table th.num,.tc-table td.num {text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.tc-type {display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.tc-source {font-size:11px;border:1px solid var(--line);border-radius:999px;padding:0 7px;color:var(--muted);white-space:nowrap}
.tc-source[data-source="local"] {color:var(--accent);border-color:var(--accent)}
.tc-subject {display:block;margin-top:3px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tc-error {display:block;margin-top:4px;color:var(--cockpit-danger);font-size:12px;overflow-wrap:anywhere}
.tc-uncertain {display:block;margin-top:4px;color:var(--cockpit-danger);font-size:11px}
.tc-time {white-space:nowrap;font-variant-numeric:tabular-nums}
.tc-time small {display:block;margin-top:2px}
.tc-badge {display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:999px;padding:1px 8px;font-size:12px;white-space:nowrap;color:var(--muted)}
.tc-badge[data-status="succeeded"],.tc-badge[data-status="clear"] {color:var(--accent);border-color:var(--accent)}
.tc-badge[data-status="failed"],.tc-badge[data-status="partial_failed"],.tc-badge[data-status="uncertain"],.tc-badge[data-status="flagged"],.tc-badge[data-status="error"] {color:var(--cockpit-danger);border-color:var(--cockpit-danger)}
.tc-badge[data-status="running"],.tc-badge[data-status="pending"],.tc-badge[data-status="created"],.tc-badge[data-status="queued"],.tc-badge[data-status="waiting_device"],.tc-badge[data-status="waiting_external"],.tc-badge[data-status="waiting_human"] {color:#e7b45c;border-color:#e7b45c}
.tc-progress {white-space:nowrap}
.tc-progress progress {width:88px;height:7px;vertical-align:middle;accent-color:var(--accent);margin-right:6px}
.tc-actions {display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tc-link,.tc-retry {display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);background:transparent;border-radius:8px;padding:4px 8px;font-size:12px;cursor:pointer;white-space:nowrap}
.tc-link svg,.tc-retry svg {width:14px;height:14px}
.tc-link svg.open {transform:rotate(180deg)}
.tc-retry {border-color:var(--accent);color:var(--accent)}
.tc-detail-row td {background:var(--cockpit-input);padding:12px 16px}
.tc-detail {display:grid;gap:7px}
.tc-detail p {margin:0;font-size:13px;overflow-wrap:anywhere}
.tc-detail code {font-size:12px;overflow-wrap:anywhere}
.tc-muted {color:var(--muted)}
.tc-detail-error {display:flex;align-items:center;gap:10px;flex-wrap:wrap;color:var(--cockpit-danger);font-size:13px}
.tc-steps {display:grid;gap:6px}
.tc-step {display:grid;grid-template-columns:minmax(120px,1fr) auto auto minmax(0,2fr);gap:10px;align-items:center;padding:6px 8px;border:1px solid var(--line);border-radius:7px;background:var(--panel);font-size:12px}
.tc-step-kind {font-weight:600}
.tc-step-progress {font-variant-numeric:tabular-nums;color:var(--muted)}
.tc-step .tc-error {margin-top:0}
@media(max-width:760px){
  .tc-toolbar {align-items:flex-start;flex-direction:column}
  .tc-subject {max-width:180px}
  .tc-step {grid-template-columns:1fr auto;gap:6px}
  .tc-step-progress {grid-column:1;grid-row:2}
  .tc-step .tc-error {grid-column:1/-1}
}
</style>
