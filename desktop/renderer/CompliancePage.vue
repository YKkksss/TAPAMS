<script setup lang="ts">
import {computed,ref} from 'vue'
import {ShieldCheck,ShieldAlert,Check,X,RefreshCw,Hash,FileText,Image as Picture,Package,LayoutTemplate,Clock,AlertTriangle} from '@lucide/vue'
import type {Profile} from './model'
import {
  approvalBlockers,
  approveRecord,
  CHECK_STATE_LABELS,
  loadComplianceState,
  refreshComplianceChecks,
  rejectRecord,
  saveComplianceState,
  updateCompliancePolicy,
  type CheckResult,
  type CompliancePolicy,
  type ComplianceState,
  type ReviewRecord,
  type StorageLike,
} from './compliance/engine'

const props=defineProps<{profile:Profile}>()

function localStore(): StorageLike | null {
  try { return window.localStorage } catch { return null }
}
function nowIso(): string { return new Date().toISOString() }

const loaded=loadComplianceState(localStore(),nowIso())
const state=ref<ComplianceState>(loaded.state)
const notice=ref(loaded.notice)
const message=ref('')
const error=ref('')
const selectedId=ref(state.value.records[0]?.id ?? '')
const rejectReason=ref('')
const selected=computed<ReviewRecord|null>(()=>state.value.records.find(item=>item.id===selectedId.value) ?? null)
const blockers=computed(()=>selected.value ? approvalBlockers(selected.value,state.value.policy) : [])
const canApprove=computed(()=>!!selected.value && !selected.value.review && blockers.value.length===0)
const sideLabels:Record<string,string>={front:'正面',back:'背面',pair:'正背套'}

function reviewer(): string {
  return props.profile.username.trim() || '本地审核员'
}
function commit(next:ComplianceState, success:string): boolean {
  const stored=saveComplianceState(localStore(),next)
  if (!stored.ok) {
    message.value=''
    error.value=stored.message
    return false
  }
  state.value=next
  error.value=''
  message.value=success
  return true
}
function setPolicy(key:keyof CompliancePolicy) {
  const policy=state.value.policy
  const patch:Partial<CompliancePolicy> = key==='title_check_enabled'
    ? {title_check_enabled:!policy.title_check_enabled}
    : key==='print_check_enabled'
      ? {print_check_enabled:!policy.print_check_enabled}
      : {ip_check_enabled:!policy.ip_check_enabled}
  const next=updateCompliancePolicy(state.value,patch,nowIso())
  if (next===state.value) return
  commit(next,'检查开关已更新，未终审记录已按新策略重新检查')
}
function refreshChecks() {
  commit(refreshComplianceChecks(state.value,nowIso()),'已按当前开关重新执行本地检查')
}
function select(id:string) {
  selectedId.value=id
  rejectReason.value=''
  message.value=''
  error.value=''
}
function approve() {
  const record=selected.value
  if (!record) {
    error.value='请选择待审记录'
    return
  }
  const result=approveRecord(state.value,record.id,reviewer(),nowIso())
  if (!result.ok) {
    message.value=''
    error.value=result.errors.map(item=>item.message).join('；')
    return
  }
  if (result.duplicate) {
    error.value=''
    message.value=`该版本已通过终审，沿用原印花编码 ${result.print_code ?? result.review.print_code ?? ''}`
    return
  }
  commit(result.state,`已通过终审并保存本地印花编码 ${result.print_code ?? ''}`)
}
function reject() {
  const record=selected.value
  if (!record) {
    error.value='请选择待审记录'
    return
  }
  const result=rejectRecord(state.value,record.id,reviewer(),rejectReason.value,nowIso())
  if (!result.ok) {
    message.value=''
    error.value=result.errors.map(item=>item.message).join('；')
    return
  }
  if (result.duplicate) {
    error.value=''
    message.value='该版本已驳回，沿用原审核记录'
    rejectReason.value=''
    return
  }
  if (commit(result.state,'已驳回并保存原因；未生成印花编码')) rejectReason.value=''
}
function formatTime(value?:string): string {
  if (!value) return '—'
  const date=new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN',{hour12:false})
}
function reviewState(record:ReviewRecord): string {
  if (!record.review) return '待审'
  return record.review.decision==='approve' ? '已通过' : '已驳回'
}
function checkLabel(check:CheckResult): string {
  return CHECK_STATE_LABELS[check.state]
}
function templateSide(side?:'front'|'back'|'pair'): string {
  return side ? (sideLabels[side] || side) : '未指定'
}
</script>

<template>
  <section class="compliance">
    <div class="intro">
      <div>
        <h2><ShieldCheck/>P10 合规检查与人工终审</h2>
        <p class="hint">当前为本地单设备演示：仅执行本地脱敏词表检查；专业 IP 检测未接入，启用时只显示“等待外部检测”，不会自动通过。通过后生成纯数字编码并保存在本机，不代表多设备事务安全或正式归档。</p>
      </div>
      <div class="switches">
        <label class="switch">
          <input type="checkbox" :checked="state.policy.title_check_enabled" @change="setPolicy('title_check_enabled')">
          <span><FileText/>标题敏感词检查</span>
        </label>
        <label class="switch">
          <input type="checkbox" :checked="state.policy.print_check_enabled" @change="setPolicy('print_check_enabled')">
          <span><Picture/>是否检查印花</span>
        </label>
        <label class="switch">
          <input type="checkbox" :checked="state.policy.ip_check_enabled" @change="setPolicy('ip_check_enabled')">
          <span><ShieldAlert/>专业 IP 检测（外部服务未接入）</span>
        </label>
        <button class="tool" type="button" title="按当前开关重新检查" aria-label="按当前开关重新检查" @click="refreshChecks"><RefreshCw/></button>
      </div>
    </div>

    <p v-if="notice" class="notice" role="alert"><AlertTriangle/>{{notice}}</p>
    <p v-if="error" role="alert">{{error}}</p>
    <p v-if="message" role="status">{{message}}</p>

    <div class="layout">
      <aside class="list" aria-label="待审列表">
        <div class="row list-head"><strong>待审列表</strong><small>共 {{state.records.length}} 条</small></div>
        <p v-if="!state.records.length" class="empty">暂无待审记录</p>
        <button
          v-for="record in state.records"
          :key="record.id"
          type="button"
          class="item"
          :class="{active:record.id===selectedId}"
          :aria-current="record.id===selectedId?'true':undefined"
          @click="select(record.id)"
        >
          <span class="item-title">{{record.title}}</span>
          <small>{{record.print.name}} · {{record.product.style_code}} · {{record.template.name}}</small>
          <span class="badge" :data-review="record.review?.decision ?? 'pending'">{{reviewState(record)}}<template v-if="record.review?.decision==='approve'"> · {{record.review?.print_code}}</template></span>
        </button>
      </aside>

      <div v-if="selected" class="detail">
        <div class="detail-head">
          <h2><Picture/>{{selected.title}}</h2>
          <span class="badge" :data-review="selected.review?.decision ?? 'pending'">{{reviewState(selected)}}</span>
        </div>

        <div class="summary-grid">
          <article class="card">
            <h3><Picture/>印花摘要</h3>
            <p class="strong">{{selected.print.name}}</p>
            <div v-if="selected.print.palette?.length" class="palette" aria-label="印花色板">
              <i v-for="color in (selected.print.palette ?? [])" :key="color" :style="{backgroundColor:color}" :title="color"/>
            </div>
            <small>印花文字：{{selected.print.texts.length?selected.print.texts.join('、'):'无文字'}}</small>
            <p v-if="!selected.print.available" class="danger">印花素材缺失或未就绪</p>
          </article>
          <article class="card">
            <h3><Package/>商品摘要</h3>
            <p class="strong">{{selected.product.style_code}} · {{selected.product.name}}</p>
            <small>颜色：{{selected.product.color || '未指定'}} · 尺码：{{selected.product.size || '未指定'}}</small>
            <small>印花版本：{{selected.design_version_id}}</small>
          </article>
          <article class="card">
            <h3><LayoutTemplate/>模板摘要</h3>
            <p class="strong">{{selected.template.name}} · {{selected.template.version}}</p>
            <small>印面：{{templateSide(selected.template.side)}}</small>
          </article>
        </div>

        <div class="checks">
          <article class="check" :data-state="selected.checks.title.state">
            <div class="row"><h3><FileText/>标题敏感词检查</h3><span class="badge" :data-check="selected.checks.title.state">{{checkLabel(selected.checks.title)}}</span></div>
            <p v-if="selected.checks.title.hits.length" class="hits">命中：{{selected.checks.title.hits.join('、')}}</p>
            <p class="reason">{{selected.checks.title.reason}}</p>
            <small class="time"><Clock/>{{formatTime(selected.checks.title.checked_at)}}</small>
          </article>
          <article class="check" :data-state="selected.checks.print.state">
            <div class="row"><h3><Picture/>印花检查</h3><span class="badge" :data-check="selected.checks.print.state">{{checkLabel(selected.checks.print)}}</span></div>
            <p v-if="selected.checks.print.hits.length" class="hits">命中：{{selected.checks.print.hits.join('、')}}</p>
            <p class="reason">{{selected.checks.print.reason}}</p>
            <small class="time"><Clock/>{{formatTime(selected.checks.print.checked_at)}}</small>
          </article>
        </div>

        <div v-if="selected.review" class="review-record">
          <h3><Hash/>审核记录</h3>
          <dl>
            <dt>结论</dt><dd>{{selected.review.decision==='approve'?'通过':'驳回'}}</dd>
            <dt>审核人</dt><dd>{{selected.review.reviewed_by}}</dd>
            <dt>审核时间</dt><dd>{{formatTime(selected.review.reviewed_at)}}</dd>
            <template v-if="selected.review.decision==='approve'">
              <dt>印花编码</dt><dd><strong class="code">{{selected.review.print_code}}</strong> <small>纯数字 · 本地单设备发号</small></dd>
            </template>
            <template v-else>
              <dt>驳回原因</dt><dd>{{selected.review.reason}}</dd>
            </template>
          </dl>
          <p class="hint">本地审核记录仅保存于本机演示数据；跨设备并发审核与发号需后端事务实现。</p>
        </div>

        <div v-else class="review-form">
          <div v-if="blockers.length" class="blockers" role="alert">
            <strong><ShieldAlert/>暂不能通过</strong>
            <ul>
              <li v-for="item in blockers" :key="item.code + item.field">{{item.message}}</li>
            </ul>
          </div>
          <div class="actions">
            <button class="primary" type="button" :disabled="!canApprove" @click="approve"><Check/>通过并生成本地编号</button>
            <div class="reject">
              <label for="reject-reason">驳回原因（必填）</label>
              <div class="reject-row">
                <input id="reject-reason" v-model="rejectReason" maxlength="300" placeholder="请填写驳回原因，例如：图案含受控敏感词" :disabled="!!selected.review">
                <button type="button" class="danger-button" @click="reject"><X/>驳回</button>
              </div>
            </div>
          </div>
          <p class="hint">通过前置：标题敏感词检查与印花检查均为检查通过或明确已跳过；风险命中、等待外部检测、检查异常、待检查或策略不一致时阻止提交。驳回必须填写原因且不发号。</p>
        </div>
      </div>
      <div v-else class="detail empty">请选择左侧待审记录</div>
    </div>
  </section>
</template>

<style scoped>
.compliance {min-height:65vh}
.intro {display:flex;justify-content:space-between;gap:20px;align-items:flex-start;flex-wrap:wrap;margin-bottom:16px}
.intro h2 {margin-bottom:8px}
.hint {color:var(--muted);font-size:12px;margin:6px 0 0;max-width:820px}
.switches {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.switch {display:inline-flex;align-items:center;gap:7px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:9px;padding:7px 11px;font-size:13px;cursor:pointer}
.switch span {display:inline-flex;align-items:center;gap:6px}
.switch svg {width:16px;height:16px;color:var(--accent)}
.notice {display:flex;align-items:center;gap:8px;border:1px solid var(--line);background:var(--cockpit-input);padding:10px 12px;border-radius:9px;color:var(--cockpit-danger);margin:0 0 12px}
.notice svg {width:18px;height:18px;flex:none}
.layout {display:grid;grid-template-columns:300px minmax(0,1fr);gap:20px;align-items:start;border-top:1px solid var(--line);padding-top:20px}
.list {display:grid;gap:8px}
.list-head {justify-content:space-between;margin-bottom:4px}
.list-head strong {font-size:14px}
.item {width:100%;display:grid;justify-items:start;gap:4px;text-align:left;border:1px solid var(--line);background:var(--panel);padding:11px 12px;border-radius:9px;cursor:pointer}
.item:hover {border-color:var(--accent)}
.item.active {border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset;background:var(--soft)}
.item-title {display:block;width:100%;font-weight:600;overflow-wrap:anywhere}
.item small {display:block;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge {display:inline-flex;align-items:center;gap:4px;font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted);white-space:nowrap}
.badge[data-review="approve"],.badge[data-check="clear"] {color:var(--accent);border-color:var(--accent)}
.badge[data-review="reject"],.badge[data-check="flagged"],.badge[data-check="error"] {color:var(--cockpit-danger);border-color:var(--cockpit-danger)}
.badge[data-check="waiting_external"],.badge[data-check="pending"] {color:#e7b45c;border-color:#e7b45c}
.detail {display:grid;gap:16px;min-width:0}
.detail-head {display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.detail-head h2 {margin:0}
.summary-grid {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.card {border:1px solid var(--line);background:var(--panel);border-radius:9px;padding:14px;display:grid;gap:7px;min-width:0}
.card h3 {display:flex;align-items:center;gap:7px;margin:0;font-size:14px}
.card h3 svg {width:16px;height:16px;color:var(--accent)}
.card p {margin:0}
.strong {font-weight:650;overflow-wrap:anywhere}
.palette {display:flex;gap:6px}
.palette i {width:20px;height:20px;border-radius:50%;border:1px solid var(--line)}
.checks {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.check {border:1px solid var(--line);background:var(--panel);border-radius:9px;padding:14px;display:grid;gap:8px;min-width:0}
.check .row {justify-content:space-between;gap:10px;flex-wrap:wrap}
.check h3 {display:flex;align-items:center;gap:7px;margin:0;font-size:14px}
.check h3 svg {width:16px;height:16px;color:var(--accent)}
.check[data-state="error"],.check[data-state="flagged"] {border-color:var(--cockpit-danger)}
.check[data-state="waiting_external"],.check[data-state="pending"] {border-color:#e7b45c}
.reason {margin:0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.hits {margin:0;font-size:13px;color:var(--cockpit-danger);font-weight:600}
.time {display:inline-flex;align-items:center;gap:5px}
.time svg {width:13px;height:13px}
.review-record,.review-form {border:1px solid var(--line);background:var(--panel);border-radius:9px;padding:14px;display:grid;gap:12px}
.review-record h3 {display:flex;align-items:center;gap:7px;margin:0;font-size:14px}
.review-record h3 svg {width:16px;height:16px;color:var(--accent)}
.review-record dl {grid-template-columns:110px minmax(0,1fr);gap:8px}
.code {font-variant-numeric:tabular-nums;letter-spacing:.08em;color:var(--accent);font-size:15px}
.blockers {border:1px solid var(--cockpit-danger);background:var(--cockpit-input);border-radius:9px;padding:10px 12px;color:var(--cockpit-danger);font-size:13px}
.blockers strong {display:flex;align-items:center;gap:6px}
.blockers strong svg {width:16px;height:16px}
.blockers ul {margin:7px 0 0;padding-left:20px}
.actions {display:grid;gap:12px}
.primary {background:var(--accent);color:var(--cockpit-bg);font-weight:650;padding:9px 14px;border-radius:9px}
.primary:disabled {opacity:.56}
.reject {display:grid;gap:6px}
.reject label {font-size:12px;color:var(--muted)}
.reject-row {display:flex;gap:8px; flex-wrap:wrap}
.reject-row input {flex:1;min-width:220px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:9px;padding:8px 11px;outline:none}
.reject-row input:focus {border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}
.danger-button {border:1px solid var(--cockpit-danger);color:var(--cockpit-danger);padding:8px 13px;border-radius:9px}
@media(max-width:980px){.summary-grid{grid-template-columns:1fr}.checks{grid-template-columns:1fr}}
@media(max-width:760px){.layout{grid-template-columns:1fr}.item{padding:9px}.intro{gap:12px}}
</style>
