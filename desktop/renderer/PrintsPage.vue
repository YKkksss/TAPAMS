<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {UploadCloud,Image as Picture,RefreshCw,X,RotateCcw,Check,Copy,Download,Search,LayoutGrid,List,Layers,Sparkles,Ellipsis,GitBranch,ArrowUpLeft,Info,ZoomIn,ZoomOut,ShieldCheck,CheckCheck,Trash2,Save} from '@lucide/vue'
import type {Batch,Design,Profile} from './model'
import MediaCard from './MediaCard.vue'
import AssetPreview from './AssetPreview.vue'
import RelatedPrintDialog from './RelatedPrintDialog.vue'
import {presets,facePart,designParts,linkGroup,linkedPrints} from '../workbench/print-parts.mjs'
import {FileSpreadsheet} from '@lucide/vue'

const props=defineProps<{profile:Profile;batches:Batch[]}>()
const generating=computed(()=>props.batches.filter(b=>b.kind==='generate'&&b.state==='running'&&b.counts.pending>0))
const emit=defineEmits<{create:[ids:string[]];batch:[id:string];compose:[ids:string[]]}>()
const source=window.pod.source
const message=ref(''),error=ref(''),saving=ref(false),deleting=ref(false)
const jobs=computed(()=>props.profile.runtime.imports||[])
const layout=ref<'grid'|'list'>('grid'),size=ref(270)
const labels:Record<string,string>={candidate:'待终审',draft:'待终审',approved:'已通过',rejected:'已驳回'}
const origins:Record<string,string>={uploaded:'本地上传',generated:'AI 创作',extracted:'商品提取',ai_extraction:'商品提取'}
const printTypes:Record<string,string>={uploaded:'本地上传',generated:'AI 创作',extracted:'商品提取'}
const title=(d:Design)=>d.label||'未命名印花'
const originLabel=(d:Design)=>d.manual_upload?'自主上传提取':origins[d.origin]||'其他来源'
const formatTime=(v:string)=>new Date(v).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const faces=(d:Design)=>d.faces.map(f=>({id:f.art_asset_id,label:facePart(f)}))
const printGroup=ref('')
const uploadStatus=computed(()=>{
  const group=jobs.value.filter(j=>j.printGroup===printGroup.value)
  if(!group.length)return
  const failed=group.filter(j=>j.error)
  const finished=group.filter(j=>['ready','duplicate'].includes(j.state))
  const garments=finished.filter(j=>j.category==='garment').length
  const duplicates=finished.filter(j=>j.category==='print'&&j.state==='duplicate').length
  const added=finished.length-garments-duplicates
  const cancelled=group.filter(j=>j.state==='cancelled').length
  const active=group.length-finished.length-failed.length-cancelled
  const text=[
    active && ('处理中 '+active+' 张'),
    added && ('已加入印花中心 '+added+' 张'),
    duplicates && ('重复素材 '+duplicates+' 张，已复用'),
    garments && ('已归为服装 '+garments+' 张，请在选品中心确认'),
    cancelled && ('已取消 '+cancelled+' 张'),
    failed.length && ('失败 '+failed.length+' 张：'+failed[0].error)
  ].filter(Boolean).join(' · ')
  return {text,failed:failed.length,garments,active}
})
const designs=ref<Design[]>([]), designState=ref(''), designsLoading=ref(false)
const origin=ref(''),lineage=ref(''),menu=ref('')
const parentOf=(d:Design)=>String(d.faces[0]?.quality?.parent_version_id||'')
const query=ref(''), faceFilter=ref(''), order=ref('recent'), chosen=ref<string[]>([])
const picking=ref(false)
const download=computed(()=>{
  const tasks=props.profile.runtime.imports?.filter(job=>job.kind==='download')||[]
  return tasks.find(job=>job.state==='downloading') || tasks[tasks.length-1]
})
const canDownload=computed(()=>['assetRead','assetDownload'].every(p=>props.profile.permissions.includes(p)))
const numbered=(item:Design)=>item.state==='approved' && item.review_decision==='approve' && /^\d+$/.test(item.print_code||'')
const canCompose=(item:Design)=>numbered(item)&&['uploaded','generated','extracted','ai_extraction'].includes(item.origin)
const filtered=computed(()=>{
  const text=query.value.trim().toLowerCase()
  return designs.value.filter(d=>(!origin.value||d.origin===origin.value)
    && (!lineage.value||d.version_id===lineage.value||parentOf(d)===lineage.value)
    && (!faceFilter.value||d.face_mode===faceFilter.value||d.faces.some(f=>facePart(f)===faceFilter.value))
    && (!text||d.print_code?.includes(text)||title(d).toLowerCase().includes(text)||designParts(d).includes(text)))
})
const visibleDesigns=computed(()=>{
  const result=filtered.value.filter(d=>!designState.value||d.state===designState.value)
  if(order.value==='recent') return result
  return result.sort((a,b)=>{
    if(!a.print_code || !b.print_code) return Number(!!b.print_code)-Number(!!a.print_code)
    return a.print_code.localeCompare(b.print_code,'en',{numeric:true})*(order.value==='asc'?1:-1)
  })
})
const eligible=computed(()=>visibleDesigns.value.filter(numbered))
const selected=computed(()=>visibleDesigns.value.filter(d=>chosen.value.includes(d.version_id)))
const variations=computed(()=>selected.value.map(d=>d.version_id))
const numberedSelection=computed(()=>selected.value.filter(numbered).map(d=>d.version_id))
const exportDialog=ref<HTMLDialogElement>()
const unnumberedCount=computed(()=>selected.value.length-numberedSelection.value.length)
function keepNumbered(){
  chosen.value=[...numberedSelection.value]
  if(!chosen.value.length)exportDialog.value?.close()
}
async function exportPrintData(){
  if(!selected.value.length||picking.value)return
  const items=selected.value.map(d=>({id:d.version_id,code:numbered(d)?d.print_code:''}))
  exportDialog.value?.close()
  picking.value=true
  error.value=message.value=''
  try{
    const result=await source<string|null>('downloadPrints',{format:'xlsx',items})
    if(!result.ok)error.value='无法开始导出，请刷新印花中心后重试。'
    else if(result.value==='busy')error.value='有印花正在下载或导出，请稍后再试。'
  }catch{error.value='无法开始导出，请稍后重试。'}
  finally{picking.value=false}
}
const composableSelection=computed(()=>selected.value.filter(canCompose).map(d=>d.version_id))
const canVary=computed(()=>variations.value.length>0&&variations.value.length<=20)
const available=computed(()=>visibleDesigns.value.filter(d=>d.state!=='rejected'))
const selectionLimit=100
const variation=ref<{current:Design[];related:Design[];fast:boolean}>()
const groupMembers=computed(()=>{
  const groups=new Map<string,Design[]>()
  for(const item of designs.value){
    const id=linkGroup(item)
    if(!id||item.state==='rejected')continue
    const members=groups.get(id)||[]
    members.push(item)
    groups.set(id,members)
  }
  return groups
})
function relatedDesigns(item:Design){
  return (groupMembers.value.get(linkGroup(item))||[]).filter(d=>d.version_id!==item.version_id)
}
function requestVariation(ids:string[],fast=false){
  const current=designs.value.filter(d=>ids.includes(d.version_id)&&d.state!=='rejected')
  const related=linkedPrints(designs.value,current)
  if(related.length){variation.value={current,related,fast};return}
  if(fast)void quick(ids)
  else emit('create',ids)
}
function confirmVariation(ids:string[]){
  const pending=variation.value
  if(!pending)return
  variation.value=undefined
  const versions=[...pending.current.map(d=>d.version_id),...ids]
  if(pending.fast)void quick(versions)
  else emit('create',versions)
}
function chooseAll(items:Design[]){
  chosen.value=items.slice(0,selectionLimit).map(d=>d.version_id)
}
function toggle(d:Design){
  const id=d.version_id
  if(chosen.value.includes(id))chosen.value=chosen.value.filter(v=>v!==id)
  else if(chosen.value.length<selectionLimit)chosen.value.push(id)
  else error.value='单批最多选择 100 套。'
}
function resetFilters(){
  query.value=faceFilter.value=origin.value=lineage.value=designState.value=''
}
function relatives(id:string){
  detail.value?.close()
  resetFilters()
  lineage.value=id
}
watch([query,faceFilter,designState,origin,lineage],()=>{chosen.value=[];menu.value=''})
async function copyCode(code:string) {
  error.value=message.value=''
  const reply=await source('copyCode',{code})
  if(reply.ok) message.value='已复制印花编号 '+code
  else error.value='复制失败，请手动复制编号。'
}
async function savePrints(ids:string[]){
  const items=eligible.value.filter(item=>ids.includes(item.version_id)).map(item=>({id:item.version_id,code:item.print_code}))
  if(!items.length || picking.value) return
  picking.value=true
  error.value=message.value=''
  try {
    const result=await source<string|null>('downloadPrints',{items})
    if(!result.ok) error.value='无法开始下载，请刷新印花库后重试。'
    else if(result.value==='busy') error.value='有印花正在下载，请稍后再试。'
    else if(result.value) chosen.value=[]
  } finally { picking.value=false }
}
const compliancePolicy=ref({check_enabled:true,ip_enabled:false,ip_configured:false}), policySaving=ref(false)
const rejectDialog=ref<HTMLDialogElement>(), rejectTarget=ref<Design>()
const rejectReason=ref(''), rejectError=ref(''), reviewing=ref(false)
let lastQuick='',quickKey=''
async function quick(versions:string[]){
  if(!versions.length||versions.length>20||saving.value)return
  saving.value=true
  error.value=''
  if(lastQuick!==versions.join()){lastQuick=versions.join();quickKey=crypto.randomUUID()}
  try{
    if(!window.confirm('将使用算舟生成 5 组，共 '+designs.value.filter(d=>versions.includes(d.version_id)).reduce((n,d)=>n+d.faces.length*5,0)+' 张印花，可能产生费用。确认继续？'))return
    const result=await source<{id:string}>('studio',{op:'create',body:{mode:'variation',request_key:quickKey,model:'gpt-image-2',versions,count:5,width:1024,height:1024,transparent:true,strength:60,style:'保持原风格'}})
    if(result.ok)emit('batch',result.value.id)
    else error.value='提交未确认，请先核对生成历史。'
  }finally{saving.value=false}
}
let timer:ReturnType<typeof setTimeout>|undefined
let disposed=false
const describe=(e:string)=>({conflict:'素材已经变更，请刷新后重新选择。',input:'请检查素材分类、正背配对和数量。',denied:'当前服务尚未开放选品中心。',COMPLIANCE_BLOCKED:'合规检查未通过，不能批准印花。',COMPLIANCE_CONFLICT:'该印花版本已经审核，不能重复操作。',COMPLIANCE_INVALID:'审核参数无效，驳回必须填写理由。',DESIGN_CONFLICT:'印花资产未准备好，请稍后重试。'}[e]||'暂时无法读取或保存素材，请稍后重试。')
const inspectionText=(value?:string)=>({clear:'通过',flagged:'需处理',error:'检测失败',skipped:'已跳过',pending:'处理中',running:'检测中'}[value||'']||'待确认')
let designRequest=0
async function loadDesigns() {
  const seq=++designRequest
  error.value=''
  designsLoading.value=true
  const reply=await window.pod.source<Design[]>('designs',{})
  if(seq!==designRequest || disposed) return
  designsLoading.value=false
  if (!reply.ok) {error.value=describe(reply.error);return}
  designs.value=reply.value.map(d=>({...d,faces:[...d.faces].sort((a,b)=>b.side.localeCompare(a.side))}))
  chosen.value=chosen.value.filter(id=>available.value.some(d=>d.version_id===id))
}
async function loadPolicy() {
  const reply=await window.pod.source<{check_enabled:boolean;ip_enabled:boolean;ip_configured:boolean}>('policy')
  if (reply.ok && reply.value) compliancePolicy.value=reply.value
}
async function savePolicy() {
  policySaving.value=true
  const reply=await window.pod.source('savePolicy',{body:{check_enabled:compliancePolicy.value.check_enabled,ip_enabled:compliancePolicy.value.ip_enabled}})
  policySaving.value=false
  if (!reply.ok) { error.value=describe(reply.error); await loadPolicy(); return }
  message.value='合规检查策略已保存'
  await loadPolicy()
}
function openReject(item:Design) {
  rejectTarget.value=item
  rejectReason.value=rejectError.value=''
  rejectDialog.value?.showModal()
}
async function reviewDesign(item:Design, decision:'approve'|'reject') {
  const reason=decision==='reject'?rejectReason.value.trim():''
  if (reviewing.value || (decision==='reject'&&!reason)) return
  reviewing.value=true
  message.value=error.value=rejectError.value=''
  try {
    const reply=await window.pod.source<{print_code?:string}>('reviewDesign',{id:item.version_id,body:{decision,reason,request_key:`desktop-${item.version_id}-${decision}`}})
    if (!reply.ok) {
      const reason=describe(reply.code||reply.error)
      if (decision==='reject') rejectError.value=reason
      else error.value=reason
      return
    }
    if (decision==='reject') rejectDialog.value?.close()
    const code=reply.value?.print_code
    message.value=decision==='approve'?`印花已通过人工终审${code?`，印花编号 ${code}`:''}`:'印花已驳回'
    await loadDesigns()
  } finally { reviewing.value=false }
}
async function retryDesign(item:Design) {
  const reply=await window.pod.source('retryDesign',{source_ids:item.source_ids||[item.source_id],face_mode:item.face_mode})
  if (!reply.ok) { error.value=describe(reply.error); return }
  message.value='已重新提交本机提取，请在任务中心查看进度'
}
function createVariation(item:Design){
  detail.value?.close()
  requestVariation([item.version_id])
}
async function deleteDesign(item:Design){
  if(deleting.value||!window.confirm(`确定删除“${title(item)}”吗？删除后会从印花中心隐藏，但历史审核和发布记录会保留。`))return
  deleting.value=true
  error.value=message.value=''
  try{
    const reply=await source('deleteDesign',{id:item.version_id})
    if(!reply.ok){error.value=describe(reply.error);return}
    chosen.value=chosen.value.filter(id=>id!==item.version_id)
    if(inspected.value?.version_id===item.version_id)detail.value?.close()
    message.value='印花已删除'
    await loadDesigns()
  }finally{deleting.value=false}
}
async function deleteSelected(){
  const ids=[...chosen.value]
  if(!ids.length||deleting.value||!window.confirm(`确定删除已选的 ${ids.length} 套印花吗？删除后会从印花中心隐藏，但历史记录会保留。`))return
  deleting.value=true
  error.value=message.value=''
  let removed=0
  try{
    for(const id of ids){
      const reply=await source('deleteDesign',{id})
      if(reply.ok)removed++
      else error.value=describe(reply.error)
    }
    chosen.value=[]
    message.value=removed===ids.length?`已删除 ${removed} 套印花`:`已删除 ${removed}/${ids.length} 套印花`
    await loadDesigns()
  }finally{deleting.value=false}
}
async function uploadPrint(){
  const reply=await source<string|null>('choose',{printOnly:true})
  if(!reply.ok)error.value=describe(reply.error)
  else if(reply.value==='limit')error.value='每次最多 100 张，请分批上传或清理已结束的记录。'
  else if(reply.value){
    error.value=message.value=''
    printGroup.value=reply.value
    origin.value=lineage.value=query.value=faceFilter.value=designState.value=''
  }
}
const detail=ref<HTMLDialogElement>(),inspected=ref<Design>()
const side=ref(0),zoom=ref(false),original=ref(''),imageError=ref(false)
const editLabel=ref(''),editFaceMode=ref<'front'|'back'|'pair'>('front'),detailSaving=ref(false),detailError=ref('')
const editParts=ref<string[]>([]),unlink=ref(false)
const editBoxes=ref<number[][]>([])
const currentFace=computed(()=>inspected.value?.faces[side.value])
const relativeSize=computed(()=>{
  const garment=currentFace.value?.region?.position?.garment_box, box=editBoxes.value[side.value]
  if(!garment||garment.length!==4||!box?.length)return ''
  const percent=(i:number)=>Math.round(100*(box[i+2]-box[i])/(garment[i+2]-garment[i]))
  return '约占参考衣服宽度 '+percent(0)+'%，高度 '+percent(1)+'%'
})
function resetRegions(d:Design){
  editParts.value=d.faces.map(facePart)
  editBoxes.value=d.faces.map(f=>[...f.region?.position?.box||[]])
  unlink.value=false
}
const children=computed(()=>designs.value.filter(d=>parentOf(d)===inspected.value?.version_id))
const parent=computed(()=>inspected.value&&designs.value.find(d=>d.version_id===parentOf(inspected.value!)))
const canEditFace=computed(()=>!!inspected.value&&['candidate','draft'].includes(inspected.value.state)&&inspected.value.face_mode!=='pair')
let request=0
function open(d:Design,index=0){
  inspected.value=d
  side.value=index
  editLabel.value=d.label||''
  resetRegions(d)
  editFaceMode.value=d.face_mode
  detailError.value=''
  menu.value=''
  if(!detail.value?.open)detail.value?.showModal()
  void loadOriginal()
}
async function loadOriginal(){
  const seq=++request
  original.value=''
  zoom.value=imageError.value=false
  const id=currentFace.value?.art_asset_id
  if(!id){imageError.value=true;return}
  const result=await window.pod.assetOriginal(id)
  if(seq!==request||disposed)return
  if(result.ok)original.value=result.value
  else imageError.value=true
}
function describeDetailError(code:string){
  return ({
    INVALID_ARGUMENT:'印花名称不能为空且不能超过 255 个字符。',
    input:'印花名称不能为空且不能超过 255 个字符。',
    FORBIDDEN:'当前账号没有修改印花资料的权限。',
    denied:'当前账号没有修改印花资料的权限。',
    NOT_FOUND:'印花版本不存在或已被删除，请刷新印花库。',
    DESIGN_CONFLICT:'印花已更新或当前面别已锁定，请刷新后修改默认部位。'
  } as Record<string,string>)[code]||'保存印花资料失败，请稍后重试。'
}
async function saveDetail(){
  if(!inspected.value||detailSaving.value)return
  const label=editLabel.value.trim()
  if(!label){detailError.value='印花名称不能为空';return}
  detailSaving.value=true
  detailError.value=''
  try{
    const regions=inspected.value.faces.flatMap((f,i)=>{
      const box=editBoxes.value[i]
      const moved=box.some((v,k)=>v!==f.region?.position?.box[k])
      return editParts.value[i]!==facePart(f)||unlink.value||moved?[{
        face_id:f.id,part:editParts.value[i],revision:f.region?.revision??0,unlink:unlink.value,...(moved?{box}:{})
      }]:[]
    })
    if(regions.some(({box:b})=>b&&(b.some(v=>!Number.isInteger(v)||v<0||v>1000)||b[0]>=b[2]||b[1]>=b[3]))){
      detailError.value='定位框需填写 0 到 1000 的整数，左边小于右边，上边小于下边。'
      return
    }
    const reply=await source('updateDesign',{id:inspected.value.version_id,body:{label,face_mode:canEditFace.value?editFaceMode.value:inspected.value.face_mode,regions}})
    if(!reply.ok){detailError.value=describeDetailError(reply.code||reply.error);return}
    message.value='印花资料已保存'
    await loadDesigns()
    const latest=designs.value.find(item=>item.version_id===inspected.value?.version_id)
    if(latest){
      inspected.value=latest
      editLabel.value=latest.label||''
      editFaceMode.value=latest.face_mode
      resetRegions(latest)
      side.value=Math.min(side.value,Math.max(0,latest.faces.length-1))
      await loadOriginal()
    }
  }finally{detailSaving.value=false}
}
function closeDetail(){
  request++
  inspected.value=undefined
  original.value=''
  detailError.value=''
}
function dismiss(event:Event){
  if(!(event.target instanceof Element&&event.target.closest('.more')))menu.value=''
}
watch([()=>props.profile.runtime.sourceTick,()=>generating.value.map(b=>b.id+':'+b.counts.succeeded).join(',')],()=>{
  clearTimeout(timer)
  timer=setTimeout(()=>void loadDesigns(),350)
})
onMounted(()=>{
  document.addEventListener('pointerdown',dismiss)
  void loadPolicy()
  void loadDesigns()
})
onUnmounted(()=>{
  disposed=true
  clearTimeout(timer)
  document.removeEventListener('pointerdown',dismiss)
})
</script>

<template>
  <section class="library" @keydown.esc="menu=''">
    <div class="row top">
      <button class="primary" @click="uploadPrint"><UploadCloud/>上传印花</button>
      <button class="outline" :disabled="!available.length" @click="chooseAll(available)"><CheckCheck/>{{available.length>100?'选前 100 套':'全选'}}</button>
      <button v-if="canDownload" :disabled="!eligible.length" @click="chooseAll(eligible)">全选已编号</button>
      <a v-if="generating.length" href="#/inbox">AI 生成中 · {{generating.length}} 批</a>
      <div class="row policy">
        <label><input type="checkbox" v-model="compliancePolicy.check_enabled" :disabled="policySaving" @change="savePolicy">印花检查</label>
        <label><input type="checkbox" v-model="compliancePolicy.ip_enabled" :disabled="policySaving" @change="savePolicy">专业 IP 检测</label>
        <button class="tool" title="刷新印花库" aria-label="刷新印花库" :disabled="designsLoading" @click="loadDesigns"><RefreshCw/></button>
      </div>
    </div>
    <div class="row filters">
      <label class="search"><Search :size="16"/><input v-model="query" type="search" placeholder="搜索印花名称或编号" aria-label="搜索印花编号或名称"></label>
      <label class="filter-select"><span>印花类型</span><select v-model="origin" aria-label="印花类型"><option value="">全部</option><option v-for="(label,key) in printTypes" :key="key" :value="key">{{label}}</option></select></label>
      <label class="filter-select"><span>审核状态</span><select v-model="designState" aria-label="审核状态"><option value="">全部</option><option value="candidate">待终审</option><option value="approved">已通过</option><option value="rejected">已驳回</option></select></label>
      <select v-model="faceFilter" aria-label="印花面别">
        <option value="">全部部位</option><option v-for="p in presets" :key="p.part" :value="p.part">{{p.part}}</option><option value="front">仅正面</option><option value="back">仅背面</option><option value="pair">正背双面</option>
      </select>
      <select v-model="order" aria-label="印花排序">
        <option value="recent">最新入库</option><option value="asc">编号升序</option><option value="desc">编号降序</option>
      </select>
      <div class="row view">
        <input v-if="layout==='grid'" v-model.number="size" type="range" min="214" max="354" step="4" aria-label="缩略图大小" title="缩略图大小">
        <div class="segment">
          <button title="网格视图" aria-label="网格视图" :aria-pressed="layout==='grid'" @click="layout='grid'"><LayoutGrid/></button>
          <button title="列表视图" aria-label="列表视图" :aria-pressed="layout==='list'" @click="layout='list'"><List/></button>
        </div>
      </div>
    </div>
    <div v-if="lineage" class="row lineage-filter"><button @click="lineage=''"><GitBranch/>来源与衍生<X/></button></div>
    <div v-if="chosen.length" class="row batch">
      <strong>已选 {{chosen.length}} 套</strong>
      <button :disabled="!canVary" @click="requestVariation(variations)"><Sparkles/>批量裂变{{canVary?'':'（最多 20 套）'}}</button>
      <button v-if="canVary" :disabled="saving" @click="requestVariation(variations,true)">快速裂变 · 每款 5 组</button>
       <button :disabled="!composableSelection.length" @click="emit('compose',composableSelection)"><Layers/>组合贴图（{{composableSelection.length}}）</button>
      <button v-if="canDownload" :disabled="!numberedSelection.length||picking||download?.state==='downloading'" @click="savePrints(numberedSelection)"><Download/>下载原图（{{numberedSelection.length}}）</button>
      <button v-if="canDownload" :disabled="picking||download?.state==='downloading'" @click="exportDialog?.showModal()"><FileSpreadsheet/>批量导出印花数据</button>
      <button class="danger-button" :disabled="deleting" @click="deleteSelected"><Trash2/>批量删除</button>
      <button title="清空选择" aria-label="清空选择" @click="chosen=[]"><X/></button>
    </div>
      <p v-if="download" role="status" :class="{'policy-warning':download.error}">{{download.name}} · {{download.error || (download.state==='saved'?'已保存':download.state==='cancelled'?'已取消':'下载中 '+download.progress+'%')}}</p>
      <div v-if="uploadStatus" class="row" role="status">
        <span :class="{danger:uploadStatus.failed}">{{uploadStatus.text}}</span>
        <a v-if="uploadStatus.garments" href="#/sources">前往选品中心</a>
        <a v-if="uploadStatus.failed || uploadStatus.active" href="#/inbox">查看任务</a>
        <button v-if="!uploadStatus.active" title="关闭上传结果" aria-label="关闭上传结果" @click="printGroup=''"><X :size="14"/></button>
      </div>
      <p v-if="compliancePolicy.ip_enabled&&!compliancePolicy.ip_configured" class="policy-warning" role="alert">已开启专业 IP 检测，但尚未配置服务；开启时不能批准印花。</p>
      <p v-if="message" role="status">{{message}}</p>
      <p v-if="error" role="alert">{{error}}</p>
    <div v-if="designsLoading&&!designs.length" class="empty">正在加载印花…</div>
    <div v-else-if="!visibleDesigns.length&&!error" class="empty">
      <Picture :size="38"/>{{designs.length?'没有匹配的印花':'暂无印花候选'}}
      <button v-if="designs.length" @click="resetFilters">清空筛选</button>
    </div>
    <div v-else class="collection" :class="layout" :style="{'--size':size+'px'}">
      <MediaCard v-for="d in visibleDesigns" :key="d.version_id" class="design-card"
        :title="title(d)" :images="faces(d)" :list="layout==='list'" :selectable="d.state!=='rejected'"
        :selected="chosen.includes(d.version_id)" @select="toggle(d)" @open="open(d,$event)">
        <template #status><span class="badge" :class="d.state">{{labels[d.state]}}</span></template>
        <template v-if="d.state!=='rejected'" #tools>
          <button title="裂变印花" aria-label="裂变印花" @click="requestVariation([d.version_id])"><Sparkles/></button>
        </template>
        <template #menu>
          <div class="more" @focusout="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && (menu='')">
            <button title="更多操作" aria-label="更多操作" :aria-expanded="menu===d.version_id" @click="menu=menu===d.version_id?'':d.version_id"><Ellipsis/></button>
            <div v-if="menu===d.version_id" class="menu" @click="menu=''">
              <button @click="open(d)"><Info/>查看详情</button>
              <button v-if="d.state!=='rejected'" @click="requestVariation([d.version_id])"><Sparkles/>AI 裂变</button>
              <button v-if="parentOf(d)" @click="relatives(parentOf(d))"><ArrowUpLeft/>查看来源</button>
              <button @click="relatives(d.version_id)"><GitBranch/>查看衍生</button>
            </div>
          </div>
        </template>
        <div class="metadata">
          <span>{{originLabel(d)}}</span>
          <button v-if="relatedDesigns(d).length" class="linked-count" @click.stop="open(d)">关联 {{relatedDesigns(d).length}}</button>
          <time :title="new Date(d.created_at).toLocaleString()">{{formatTime(d.created_at)}}</time>
        </div>
        <button v-if="numbered(d)" class="print-code" title="复制印花编号" aria-label="复制印花编号" @click="copyCode(d.print_code!)">
          <span>#{{d.print_code}}</span><Copy/>
        </button>
        <p v-else-if="d.state==='rejected'&&d.review_reason" class="reason" :title="d.review_reason">驳回理由：{{d.review_reason}}</p>
        <template #actions>
          <template v-if="d.state==='candidate'">
            <button class="primary" :disabled="reviewing" @click="reviewDesign(d,'approve')"><Check/>通过并发号</button>
            <button class="outline" :disabled="reviewing" @click="openReject(d)"><X/>驳回</button>
          </template>
          <template v-else-if="numbered(d)">
             <button v-if="canCompose(d)" class="primary" @click="emit('compose',[d.version_id])"><Layers/>组合贴图</button>
             <span v-else class="blocked-use">商品提取不可用于组合</span>
             <button class="outline" title="直接裂变当前印花" @click="requestVariation([d.version_id])"><Sparkles/>裂变印花</button>
            <button v-if="canDownload" class="outline" title="下载原图" aria-label="下载原图" :disabled="picking||download?.state==='downloading'" @click="savePrints([d.version_id])"><Download/></button>
          </template>
          <template v-else>
            <button class="outline" @click="open(d)"><Info/>{{d.state==='rejected'?'查看原因':'查看详情'}}</button>
            <button v-if="d.state==='rejected'&&d.origin==='extracted'" title="重新提取" @click="retryDesign(d)"><RotateCcw/>重新提取</button>
            <a v-else-if="d.state==='rejected'&&d.origin==='generated'" href="#/studio">重新创作</a>
               <button v-else-if="d.state==='rejected'" @click="uploadPrint">重新上传</button>
             <button v-else @click="requestVariation([d.version_id])"><Sparkles/>裂变印花</button>
          </template>
        </template>
      </MediaCard>
    </div>
      <dialog ref="exportDialog" class="variation-dialog" aria-labelledby="export-title">
        <div class="row title">
          <h2 id="export-title">批量导出印花数据</h2>
          <button type="button" aria-label="关闭导出窗口" @click="exportDialog?.close()"><X/></button>
        </div>
        <p class="variation-lead" aria-live="polite">共 {{selected.length}} 套 · 已通过并发号 {{numberedSelection.length}} 套 · 未通过或未发号 {{unnumberedCount}} 套</p>
        <template v-if="unnumberedCount">
          <p role="alert" class="policy-warning">导出印花数据内尚有未通过审核的印花，导出后，无对应印花编码数据</p>
          <button type="button" class="outline" @click="keepNumbered">一键取消未通过审核印花</button>
        </template>
        <p v-else class="variation-note">将导出包含图片和编号的 Excel 文件，每套印花占一行。</p>
        <div class="design-actions">
          <button type="button" @click="exportDialog?.close()">取消</button>
          <button type="button" class="primary" :disabled="!selected.length||picking" @click="exportPrintData">导出</button>
        </div>
      </dialog>
      <RelatedPrintDialog v-if="variation" mode="variation" :items="variation.related" :current="variation.current" @cancel="variation=undefined" @confirm="confirmVariation"/>
      <dialog ref="rejectDialog" class="reject-dialog" aria-labelledby="reject-title" @cancel="reviewing && $event.preventDefault()" @close="rejectTarget=undefined">
        <form @submit.prevent="rejectTarget && reviewDesign(rejectTarget,'reject')">
          <div class="row title">
            <h2 id="reject-title">驳回印花</h2>
            <button type="button" aria-label="关闭" :disabled="reviewing" @click="rejectDialog?.close()"><X :size="16"/></button>
          </div>
          <strong>{{rejectTarget?.label || '未命名印花'}}</strong>
          <label for="reject-reason">驳回理由（必填）</label>
          <textarea id="reject-reason" v-model="rejectReason" rows="4" autofocus required :disabled="reviewing" placeholder="例如：印花边缘不完整，需重新提取"></textarea>
          <p v-if="rejectError" class="review" role="alert">{{rejectError}}</p>
          <div class="design-actions">
            <button type="button" :disabled="reviewing" @click="rejectDialog?.close()">取消</button>
            <button type="submit" class="review" :disabled="reviewing || !rejectReason.trim()">{{reviewing?'提交中…':'确认驳回'}}</button>
          </div>
        </form>
      </dialog>
    <dialog ref="detail" class="detail" aria-label="印花详情" @close="closeDetail">
      <template v-if="inspected">
        <div class="row title"><h2>印花详情</h2><button aria-label="关闭详情" @click="detail?.close()"><X/></button></div>
        <div class="detail-body">
          <div class="canvas" :class="{zoom}">
            <img v-if="original&&!imageError" :src="original" alt="印花原图" @error="imageError=true" @click="zoom=!zoom">
            <button v-else-if="imageError" @click="loadOriginal"><RotateCcw/>重新加载原图</button>
            <span v-else>正在读取原图…</span>
          </div>
          <div class="facts">
            <h3>{{title(inspected)}}</h3>
            <div class="detail-edit">
              <label class="detail-field">印花名称<input v-model="editLabel" maxlength="255" :disabled="detailSaving" required></label>
              <label class="detail-field" v-if="currentFace&&!currentFace.quality?.print_parts&&!currentFace.quality?.paired_from_version_id">默认印花部位
                <select v-model="editParts[side]" :disabled="detailSaving">
                  <option v-for="p in presets" :key="p.part" :value="p.part">{{p.part}}</option>
                </select>
              </label>
              <details v-if="currentFace?.region?.position" class="position-editor">
                <summary>参考图定位 · {{currentFace.region.position.where}} {{relativeSize}}</summary>
                <small>原图千分位，左上角为 0。纠正仅更新位置记录，保留已抠出的图片。</small>
                <div><label v-for="(edge,i) in ['左','上','右','下']" :key="edge">{{edge}}
                  <input type="number" min="0" max="1000" v-model.number="editBoxes[side][i]" :disabled="detailSaving">
                </label></div>
              </details>
              <small v-if="currentFace?.region?.position?.skipped?.length" class="detail-note">未自动提取 · {{currentFace.region.position.skipped.join('、')}}</small>
              <label v-if="canEditFace" class="detail-field">原图面别
                <select v-model="editFaceMode" :disabled="detailSaving||!canEditFace">
                  <option value="front">正面</option>
                  <option value="back">背面</option>
                  <option v-if="inspected.face_mode==='pair'" value="pair">正反面成套</option>
                </select>
              </label>
              <small class="detail-note" v-if="!canEditFace">原图面别已保留，默认部位调整只用于后续操作。</small>
              <p v-if="detailError" class="detail-error" role="alert">{{detailError}}</p>
              <button class="primary" :disabled="detailSaving" @click="saveDetail"><Save/>{{detailSaving?'保存中…':'保存印花资料'}}</button>
            </div>
            <div class="row">
              <div class="segment">
                <button v-for="(face,i) in faces(inspected)" :key="face.id" :aria-pressed="side===i" @click="side=i;loadOriginal()">{{face.label}}</button>
              </div>
              <button class="tool" :title="zoom?'适应窗口':'原始大小'" :disabled="!original" @click="zoom=!zoom"><ZoomOut v-if="zoom"/><ZoomIn v-else/></button>
            </div>
            <dl>
              <dt>编号</dt><dd>{{inspected.print_code||'未发号'}}</dd>
              <dt>来源</dt><dd>{{originLabel(inspected)}}</dd>
              <dt>入库时间</dt><dd>{{new Date(inspected.created_at).toLocaleString()}}</dd>
              <dt>版本</dt><dd>v{{inspected.version_no||1}}</dd>
            </dl>
            <h4><ShieldCheck/>审核记录</h4>
            <dl>
              <dt>人工终审</dt><dd>{{labels[inspected.state]}}</dd>
              <template v-if="inspected.review_reason"><dt>驳回理由</dt><dd>{{inspected.review_reason}}</dd></template>
              <dt>图片质量</dt><dd>{{inspectionText(inspected.inspection_state?.quality)}}</dd>
              <dt>文字检测</dt><dd>{{inspectionText(inspected.inspection_state?.text)}}</dd>
              <dt>专业 IP</dt><dd>{{inspectionText(inspected.inspection_state?.professional_ip)}}</dd>
            </dl>
            <h4><GitBranch/>关联印花 · {{relatedDesigns(inspected).length}}</h4>
            <div class="linked-list" v-if="relatedDesigns(inspected).length">
              <button v-for="other in relatedDesigns(inspected)" :key="other.version_id" @click="open(other)">
                <AssetPreview :id="other.faces[0].art_asset_id" :alt="designParts(other)"/>
                <span>{{designParts(other)}} · {{other.print_code||'未发号'}}</span>
              </button>
            </div>
            <label v-if="linkGroup(inspected)" class="unlink"><input type="checkbox" v-model="unlink" :disabled="detailSaving">保存时将当前印花移出关联组</label>
            <button v-if="parent" @click="open(parent)">来源 · {{title(parent)}}</button>
            <button v-if="children.length" @click="relatives(inspected.version_id)">查看 {{children.length}} 套衍生印花</button>
            <small v-if="!parent&&!children.length&&!relatedDesigns(inspected).length">暂无关联印花</small>
            <div class="detail-actions">
              <button v-if="inspected.state!=='rejected'" class="primary" :disabled="deleting" @click="createVariation(inspected)"><Sparkles/>印花裂变</button>
              <button class="danger-button" :disabled="deleting" @click="deleteDesign(inspected)"><Trash2/>删除印花</button>
            </div>
          </div>
        </div>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.library {container:library / inline-size;font-size:13px;padding-top:20px}
.row,.policy label,.segment,.search,.filter-select,.badge,h4 {display:flex;align-items:center;gap:8px}
.row {flex-wrap:wrap}
button,select,.search {border-radius:6px;height:35px;padding:0 12px}
.library button {font-weight:500;gap:6px;white-space:nowrap}
.library button :deep(svg) {width:16px;height:16px}
.library .primary {background:var(--accent);color:var(--cockpit-bg);font-weight:650}
.danger-button {border:1px solid color-mix(in srgb,var(--cockpit-danger) 42%,var(--line));color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 7%,transparent)}
.danger-button:not(:disabled):hover {border-color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 13%,transparent)}
.primary:not(:disabled):hover {filter:brightness(1.08)}
.outline,.segment,select,.search {border:1px solid var(--line);background:var(--cockpit-input)}
select,.search {color:inherit;font:inherit}
.filter-select {color:var(--muted);font-size:12px;white-space:nowrap}
.filter-select select {color:var(--cockpit-text,inherit)}
.search {color:var(--muted);flex:1;max-width:330px;min-width:190px}
.search input {width:100%;min-width:0;outline:none;border:none;color:var(--cockpit-text,inherit);background:none}
.policy,.view {margin-left:auto;gap:18px}
.policy label {cursor:pointer;white-space:nowrap}
.policy input {appearance:none;width:28px;height:16px;border-radius:12px;background:var(--muted);margin:0;position:relative}
.policy input:checked {background:var(--accent)}
.policy input:before {content:'';position:absolute;top:3px;left:3px;width:10px;height:10px;background:var(--cockpit-bg);border-radius:50%}
.policy input:checked:before {left:15px}
.filters {margin:18px 0 8px;gap:10px}
.lineage-filter {margin:-2px 0 14px}
.view input {width:88px;accent-color:var(--accent);cursor:pointer}
.segment {gap:1px;padding:2px;border-radius:7px}
.segment button {padding:0 9px;color:var(--muted);height:29px;border-radius:4px}
.segment button[aria-pressed=true] {background:var(--soft);color:var(--accent)}
.batch {position:sticky;top:6px;z-index:5;padding:6px 10px 6px 15px;background:var(--panel);border:1px solid var(--accent);border-radius:8px;margin-bottom:14px;box-shadow:0 4px 18px #0002}
.batch strong,a,.print-code,.facts button {color:var(--accent)}
.batch button:last-child {margin-left:auto}
.collection {display:grid;gap:16px;align-items:start}
.collection.grid {grid-template-columns:repeat(auto-fill,minmax(min(100%,var(--size)),1fr))}
.collection.list {gap:8px;grid-template-columns:minmax(0,1fr)}
.badge {color:#ffcf79;background:#201c14eb;padding:4px 8px;border-radius:5px;font-size:12px;font-weight:550;gap:5px}
.badge::before {content:'';height:6px;width:6px;border-radius:50%;background:currentColor}
.badge.approved {color:#8ee5b1;background:#0e281bed}
.badge.rejected {color:#ffaba6;background:#33181aed}
.metadata {display:flex;gap:8px;align-items:center;flex-wrap:wrap;color:var(--muted);font-size:12px;margin:4px 0}
.blocked-use {display:inline-flex;align-items:center;padding:6px 9px;border:1px solid color-mix(in srgb,var(--cockpit-danger) 55%,var(--line));border-radius:6px;color:var(--cockpit-danger);font-size:12px}
time:before {content:'·';margin-right:8px}
.more {position:relative}
.more>button {width:26px;height:26px;padding:0;color:var(--muted)}
.menu {position:absolute;right:0;bottom:100%;z-index:3;display:grid;padding:5px;min-width:156px;background:var(--cockpit-bg);border:1px solid var(--line);border-radius:7px;box-shadow:0 6px 20px #0004}
.menu button {width:100%;box-sizing:border-box;justify-content:flex-start;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.print-code {max-width:100%;height:22px;padding:0;font-variant-numeric:tabular-nums}
.print-code span,.reason {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.reason {color:var(--cockpit-danger);margin:0;font-size:12px;line-height:22px}
.grid .design-card {container:print-card / inline-size}
.design-card :deep(.card-actions) {flex-wrap:nowrap}
.design-card :deep(.card-actions button) {font-size:13px;height:33px;padding:0 10px}
.design-card :deep(.card-actions button:first-child) {flex:1}
.design-card :deep(.card-actions .blocked-use) {flex:1;min-width:0;text-align:center}
.design-card :deep(.card-actions a) {padding:0 6px}
@container print-card (max-width:264px) {
 .design-card :deep(.card-actions) {padding:10px 8px;gap:5px}
 .design-card :deep(.card-actions button) {padding:0 6px;flex:1}
 .design-card :deep(.card-actions button[aria-label="下载原图"]) {flex:0 0 33px}
 .design-card :deep(.card-actions button:not([aria-label]) svg) {display:none}
}
.empty {border:0;color:var(--muted)}
[role=status],[role=alert],.policy-warning {margin:0 0 14px}
[role=alert],.policy-warning,.review,.danger {color:var(--cockpit-danger);overflow-wrap:anywhere}
dialog {background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:8px;padding:22px;max-height:90vh}
dialog::backdrop {background:#0009;backdrop-filter:blur(5px)}
.title {justify-content:space-between;margin-bottom:16px}
.title h2 {font-size:17px;margin:0}
.title button {width:32px;padding:0}
.title .menu button {width:100%;height:35px;padding:0 10px;justify-content:flex-start}
.design-actions {display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
.reject-dialog {width:min(440px,95%);overflow-wrap:anywhere}
.reject-dialog label {display:block;margin:16px 0 8px}
.reject-dialog textarea {box-sizing:border-box;width:100%;resize:vertical;padding:10px;font:inherit;color:inherit;background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px}
.reject-dialog textarea:focus {outline:1px solid var(--accent)}
.variation-dialog {width:min(520px,95%);overflow-wrap:anywhere}
.variation-lead {margin:4px 0 10px;font-size:15px;font-weight:600}
.variation-note {margin:0;color:var(--muted);line-height:1.6}
.variation-preview {display:flex;flex-wrap:wrap;gap:8px;margin-top:16px;padding:12px;border:1px solid var(--line);border-radius:6px;background:color-mix(in srgb,var(--cockpit-input) 72%,transparent)}
.detail {width:min(1060px,94%)}
.detail-body {display:grid;grid-template-columns:minmax(0,1fr) 275px;gap:24px}
.canvas {display:grid;place-items:center;height:min(66vh,700px);overflow:auto;background-color:var(--panel);background-image:repeating-conic-gradient(#8595a115 0 25%,transparent 0 50%);background-size:28px 28px;border-radius:6px}
.canvas:not(.zoom) {grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.canvas img {width:100%;height:100%;object-fit:contain;cursor:zoom-in}
.zoom img {width:auto;height:auto;max-width:none;max-height:none;cursor:zoom-out}
.facts {min-width:0;overflow-wrap:anywhere}
.facts h3 {margin:0 0 12px;font-size:16px}
.detail-edit {display:grid;gap:9px;padding:12px;border:1px solid var(--line);border-radius:6px;background:color-mix(in srgb,var(--cockpit-input) 72%,transparent)}
.detail-field {display:grid;gap:5px;color:var(--muted);font-size:12px}
.detail-field input,.detail-field select {width:100%;box-sizing:border-box;height:35px;padding:0 9px;border:1px solid var(--line);border-radius:5px;background:var(--cockpit-bg);color:var(--text);font:inherit}
.detail-field input:focus,.detail-field select:focus {outline:1px solid var(--accent)}
.detail-note {line-height:1.5}
.detail-error {margin:0;color:var(--cockpit-danger);line-height:1.5}
.facts dl {margin-top:14px;grid-template-columns:76px 1fr;gap:10px}
.facts dt,.facts small {color:var(--muted)}
.facts h4 {border-top:1px solid var(--line);margin:16px 0 8px;padding-top:14px}
.facts svg {width:16px;height:16px}
.facts>button {white-space:normal;max-width:100%;height:auto;padding:6px 0}
.detail-actions {display:flex;justify-content:flex-end;gap:8px;border-top:1px solid var(--line);margin-top:18px;padding-top:14px}
@container library (max-width:740px) {
 .policy,.view {margin-left:0;gap:10px}
 .filters {gap:6px}
 .filters select {padding:0 5px}
 .search {max-width:none}
 .detail-body {grid-template-columns:minmax(0,1fr)}
 .canvas {height:40vh}
 .canvas:not(.zoom) img {max-height:40vh}
 .list .design-card :deep(.card-actions) {flex-wrap:wrap}
}
.linked-list{display:grid;gap:6px;grid-template-columns:repeat(auto-fit,minmax(105px,1fr))}
.linked-list button{display:grid;justify-items:center;gap:5px;height:auto;padding:6px;font-size:12px}
.linked-list button>:first-child{width:70px;height:66px;overflow:hidden}
.linked-list :deep(img){max-height:66px;max-width:70px;object-fit:contain}
.position-editor{font-size:12px;line-height:1.7}
.position-editor summary{cursor:pointer;color:var(--accent)}
.position-editor div{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.position-editor input{width:100%;min-width:0;box-sizing:border-box}
.unlink,.linked-count{color:var(--accent);font-size:12px}
.unlink{display:flex;align-items:center;gap:6px;margin:10px 0}
.library .linked-count{padding:1px 4px;min-height:0;height:auto;white-space:nowrap}
</style>
