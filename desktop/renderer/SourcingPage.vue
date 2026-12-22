<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {UploadCloud,Shirt,Image as Picture,RefreshCw,X,RotateCcw,ArrowLeftRight,Check,ChevronDown,FolderOpen,Link,ChartSpline,Copy,Download} from '@lucide/vue'
import type {Category,Profile,Source,Result,Design} from './model'
import AssetPreview from './AssetPreview.vue'

const source=window.pod.source
const props=defineProps<{profile:Profile;library:boolean}>()
const emit=defineEmits<{create:[ids:string[]];batch:[id:string]}>()
let lastQuick='',quickKey=''
async function quick(){
  const versions=[...variations.value]
  if(!versions.length||saving.value)return
  saving.value=true
  error.value=''
  if(lastQuick!==versions.join()){lastQuick=versions.join();quickKey=crypto.randomUUID()}
  try{
    const result=await source<{id:string}>('studio',{op:'create',body:{mode:'variation',request_key:quickKey,model:'simulation',versions,count:5,width:1024,height:1024,transparent:true,strength:60,style:'保持原风格'}})
    if(result.ok)emit('batch',result.value.id)
    else error.value='提交未确认，请先核对生成历史。'
  }finally{saving.value=false}
}
const names={print:'印花素材',garment:'服装素材'}
const tabs={'':'全部',...names}
const states:Record<string,string>={queued:'排队中',uploading:'上传中',verifying:'核验中',classifying:'识别中',extracting:'提取中',ready:'已入库',duplicate:'重复，已跳过',cancelled:'已取消'}
const routes={direct:'待终审',generate:'待裂变',extract:'待提取'}
const jobs=computed(()=>(props.profile.runtime.imports||[]).filter(job=>job.kind!=='download'&&job.kind!=='compose'))
const pending=computed(()=>jobs.value.filter(j=>['queued','uploading','verifying','classifying','extracting'].includes(j.state)).length)
const failures=computed(()=>jobs.value.filter(j=>['failed','invalid'].includes(j.state)).length)
const enabled=computed(()=>props.profile.permissions.includes('createSource'))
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
const rows=ref<Source[]>([]), selected=ref<Source[]>([]), filter=ref<Category|''>('')
const designs=ref<Design[]>([]), designState=ref(''), designsLoading=ref(false)
const origin=ref(''), lineage=ref(''), variations=ref<string[]>([])
const parentOf=(d:Design)=>String(d.faces[0]?.quality?.parent_version_id||'')
function relatives(id:string){
  query.value=faceFilter.value=origin.value=''
  lineage.value=id
  if(designState.value){designState.value='';void loadDesigns()}
}
const query=ref(''), faceFilter=ref(''), order=ref('recent'), chosen=ref<string[]>([])
const picking=ref(false)
const download=computed(()=>{
  const tasks=props.profile.runtime.imports?.filter(job=>job.kind==='download')||[]
  return tasks.find(job=>job.state==='downloading') || tasks[tasks.length-1]
})
const canDownload=computed(()=>['assetRead','assetDownload'].every(p=>props.profile.permissions.includes(p)))
const numbered=(item:Design)=>item.state==='approved' && item.review_decision==='approve' && /^\d+$/.test(item.print_code||'')
const visibleDesigns=computed(()=>{
  const code=query.value.trim()
  const result=designs.value.filter(item=>(!origin.value||item.origin===origin.value)
    && (!lineage.value||item.version_id===lineage.value||parentOf(item)===lineage.value)
    && (!faceFilter.value || item.face_mode===faceFilter.value)
    && (!code || item.print_code?.includes(code)))
  if(order.value==='recent') return result
  return result.sort((a,b)=>{
    if(!a.print_code || !b.print_code) return Number(!!b.print_code)-Number(!!a.print_code)
    return a.print_code.localeCompare(b.print_code,'en',{numeric:true})*(order.value==='asc'?1:-1)
  })
})
const eligible=computed(()=>visibleDesigns.value.filter(numbered))
const nextSelection=computed(()=>eligible.value.filter(item=>!chosen.value.includes(item.version_id)).slice(0,100-chosen.value.length))
watch([query,faceFilter,designState,origin,lineage],()=>{chosen.value=[];variations.value=[]})
async function copyCode(code:string) {
  error.value=message.value=''
  const reply=await source('copyCode',{code})
  if(reply.ok) message.value='已复制印花编号 '+code
  else error.value='复制失败，请手动复制编号。'
}
async function savePrints() {
  const items=eligible.value.filter(item=>chosen.value.includes(item.version_id)).map(item=>({id:item.version_id,code:item.print_code}))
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
const day=ref(''),batch=ref('')
const cursor=ref(''), message=ref(''), error=ref(''), large=ref('')
const loading=ref(false), saving=ref(false), dragging=ref(false)
const thumbs=ref<Record<string,string>>({})
const extracted=ref<{status:string;images:{data_url:string;status:string;group_key:string|null}[]}|null>(null)
const dialog=ref<HTMLDialogElement>(), detail=ref<Source>()
const mode=ref('front'), generate=ref(false), count=ref(5)
const canPair=computed(()=>selected.value.length===2 && selected.value[0].category===selected.value[1].category)
const onlyPrint=computed(()=>selected.value.every(s=>s.category==='print'))
const full=computed(()=>rows.value.length>0 && rows.value.slice(0,100).every(checked))
const checked=(s:Source)=>selected.value.some(item=>item.id===s.id)
const queue=ref<HTMLDetailsElement>()
let serial=0,previewID=0,timer:ReturnType<typeof setTimeout>|undefined
let disposed=false
const describe=(e:string)=>({conflict:'素材已经变更，请刷新后重新选择。',input:'请检查素材分类、正背配对和数量。',denied:'当前服务尚未开放选品中心。',COMPLIANCE_BLOCKED:'合规检查未通过，不能批准印花。',COMPLIANCE_CONFLICT:'该印花版本已经审核，不能重复操作。',COMPLIANCE_INVALID:'审核参数无效，驳回必须填写理由。',DESIGN_CONFLICT:'印花资产未准备好，请稍后重试。'}[e]||'暂时无法读取或保存素材，请稍后重试。')
const inspectionText=(value?:string)=>({clear:'通过',flagged:'需处理',error:'检测失败',skipped:'已跳过',pending:'处理中',running:'检测中'}[value||'']||'待确认')
let designRequest=0
async function loadDesigns() {
  const seq=++designRequest
  error.value=''
  designsLoading.value=true
  const reply=await window.pod.source<Design[]>('designs',{state:designState.value})
  if(seq!==designRequest || disposed) return
  designsLoading.value=false
  chosen.value=[]
  variations.value=[]
  designs.value=reply.ok?reply.value:[]
  if (!reply.ok) error.value=describe(reply.error)
}
async function loadPolicy() {
  const reply=await window.pod.source<{check_enabled:boolean;ip_enabled:boolean;ip_configured:boolean}>('policy')
  if (reply.ok && reply.value) compliancePolicy.value=reply.value
}
async function savePolicy() {
  policySaving.value=true
  const reply=await window.pod.source('savePolicy',{body:{check_enabled:compliancePolicy.value.check_enabled,ip_enabled:compliancePolicy.value.ip_enabled}})
  policySaving.value=false
  if (!reply.ok) { error.value=describe(reply.error); return }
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
      if (decision==='reject') rejectError.value=describe(reply.error)
      else error.value=describe(reply.error)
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
  message.value='已重新提交本机提取，请在上传记录中查看进度'
}
async function load(more=false) {
  const seq=++serial
  loading.value=true
  error.value=''
  const result=await window.pod.source<{items:Source[];next_cursor?:string}>('list',{category:filter.value,day:day.value,batch:batch.value,cursor:more?cursor.value:''})
  if (disposed || seq!==serial) return
  loading.value=false
  if (!result.ok) {error.value=describe(result.error);return}
  const items=result.value.items
  const previous=new Map(rows.value.map(row=>[row.id,row]))
  rows.value=more?[...rows.value,...items]:items
  cursor.value=result.value.next_cursor||''
  if (!more) {
    const retained:Record<string,string>={}
    for (const row of items) {
      const old=previous.get(row.id), url=thumbs.value[row.id]
      if (url && url!=='failed' && old && old.asset_id===row.asset_id && old.sha256===row.sha256 && old.size_bytes===row.size_bytes) retained[row.id]=url
    }
    thumbs.value=retained
  }
  const missing=rows.value.filter(r=>!thumbs.value[r.id])
  async function thumbnail() {
    while (missing.length && !disposed && seq===serial) {
      const row=missing.shift()!
      const pic=await window.pod.source<string>('picture',{id:row.id})
      if (!disposed && seq===serial) thumbs.value[row.id]=pic.ok?pic.value:'failed'
    }
  }
  void thumbnail()
  void thumbnail()
}
function showBatch(id=''){
  dialog.value?.close()
  batch.value=id
  day.value=''
  reset()
}
function reset(category:Category|''='') {
  selected.value=[]
  message.value=''
  filter.value=category
  rows.value=[]
  void load()
}
watch(()=>props.profile.runtime.sourceTick,()=>{
  clearTimeout(timer)
  if(props.library){timer=setTimeout(()=>void loadDesigns(),350);return}
  timer=setTimeout(()=>void load(),250)
})
onMounted(()=>{if(props.library){void loadPolicy();void loadDesigns()}else void load()})
onUnmounted(()=>{disposed=true;clearTimeout(timer)})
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
async function upload(files?:File[]) {
  if (!enabled.value) return
  dragging.value=false
  const reply:Result<string|null>=files?await window.pod.drop(files):await window.pod.source('choose')
  if (!reply.ok) error.value=describe(reply.error)
  else if (reply.value==='limit') error.value='单次最多 100 张，请分批上传或清理已结束的记录。'
  else {
    if (filter.value || day.value || batch.value) showBatch()
    if (queue.value) queue.value.open=true
  }
}
function toggle(s:Source) {
  if (checked(s)) selected.value=selected.value.filter(r=>r.id!==s.id)
  else if (selected.value.length<100) selected.value.push(s)
  else error.value='单次最多处理 100 张。'
}
async function inspect(s:Source) {
  const seq=++previewID
  detail.value=s
  large.value=''
  dialog.value?.showModal()
  const result=await window.pod.source<Source>('detail',{id:s.id})
  if (seq!==previewID) return
  if (result.ok) detail.value=result.value
  const pic=await window.pod.source<string>('picture',{id:s.id,large:true})
  if (seq===previewID) large.value=pic.ok?pic.value:'failed'
}
function prepare(){
  detail.value=undefined
  mode.value='front'
  generate.value=false
  count.value=5
  dialog.value?.showModal()
}
async function save(items:Source[],category?:Category) {
  if (saving.value) return
  saving.value=true
  const refs=items.map(({id,revision})=>({id,revision}))
  const body=category?{items:refs,category}:{items:refs,face_mode:mode.value,generate:generate.value,count:generate.value?count.value:0}
  const reply=await window.pod.source<{changed:number}>(category?'correct':'confirm',{body})
  dialog.value?.close()
  saving.value=false
  message.value=''
  if (!reply.ok) {error.value=describe(reply.error);return}
  if (category) {
    extracted.value=null
    message.value='已调整 '+reply.value.changed+' 张素材'
  } else {
    const garments=items.filter(item=>item.category==='garment')
    if (garments.length && !generate.value) {
      const result=await window.pod.source<{status:string;images:{data_url:string;status:string;group_key:string|null}[]}>('extract',{items:refs,face_mode:mode.value})
      if (!result.ok) {
        error.value='本机器提取暂不可用或处理失败：'+(result.error==='offline'?'工作台服务不可用，请稍后重试':result.error)
        message.value='已登记 '+reply.value.changed+' 组处理意图，但本机提取未完成'
      } else {
        extracted.value=result.value
        message.value=result.value.images.length
          ? '已登记 '+reply.value.changed+' 组处理意图，本机提取完成 '+result.value.images.length+' 个候选，请人工终审'
          : '已登记 '+reply.value.changed+' 组处理意图，本机未得到可用候选，请调整素材后重试'
      }
    } else {
      extracted.value=null
      message.value=generate.value?(reply.value.changed?'已提交模拟裂变，请在 AI 创作中心查看':'已登记过该请求，请查看生成历史'):'已确认印花，请到印花中心查看'
    }
  }
  selected.value=[]
  await load()
}
</script>

<template>
  <section class="sourcing" :class="{dragging}" @dragover.prevent="dragging=!library" @dragleave.self="dragging=false" @drop.prevent="!library && upload(Array.from($event.dataTransfer?.files||[]))">
    <template v-if="!library">
    <div class="row channels">
      <h2><FolderOpen/>本地素材</h2>
      <small><ChartSpline/>EchoTik · 待接入</small><small><Link/>同行链接 · 待接入</small>
      <button class="primary" :disabled="!enabled" @click="upload()"><UploadCloud/>上传本地素材</button>
    </div>
    <details v-show="jobs.length" ref="queue">
      <summary>上传记录 · {{jobs.length}} 张 <small>{{pending}} 处理中 · {{failures}} 失败</small><ChevronDown/></summary>
      <div class="queue">
        <div v-for="job in jobs" :key="job.key" class="row">
          <span class="name" :title="job.name">{{job.name}}</span>
          <small :class="{danger:!!job.error}">{{job.error||states[job.state]}} {{job.category?names[job.category]:''}}</small>
          <progress v-if="!job.error" :value="job.progress" max="100"/>
          <button v-if="['failed','cancelled'].includes(job.state)" title="重试" @click="source('retry',{id:job.key})"><RotateCcw/></button>
          <button v-else-if="['queued','uploading','verifying'].includes(job.state)" title="取消上传" @click="source('cancel',{id:job.key})"><X/></button>
        </div>
      </div>
      <button @click="source('clear')">清理已结束的记录</button>
    </details>
    <div class="row filters">
      <div class="choice"><button v-for="(label,key) in tabs" :key="key" :aria-pressed="filter===key" @click="reset(key)">{{label}}</button></div>
      <input type="date" aria-label="上传日期" title="上传日期（北京时间）" v-model="day" @change="reset(filter)">
      <button v-if="batch" :title="batch" @click="showBatch()">批次 {{batch.slice(0,8)}}<X/></button>
      <button class="tool" title="刷新素材" aria-label="刷新素材" :disabled="loading" @click="reset(filter)"><RefreshCw/></button>
      <label v-if="rows.length && enabled"><input type="checkbox" :checked="full" @change="selected=full?[]:rows.slice(0,100)">{{rows.length>100?'选择前 100 张':'全选已加载'}}</label>
    </div>
    <p v-if="error" role="alert">{{error}}</p>
    <p v-if="message" role="status">{{message}}</p>
    <div v-if="selected.length" class="row actions">
      <button title="取消选择" aria-label="取消选择" @click="selected=[]"><X/></button>
      <strong>已选 {{selected.length}}</strong>
      <button :disabled="saving || onlyPrint" @click="save(selected,'print')"><Picture/>改为印花</button>
      <button :disabled="saving || selected.every(s=>s.category==='garment')" @click="save(selected,'garment')"><Shirt/>改为服装</button>
      <button class="primary" :disabled="saving" @click="prepare"><Check/>确认处理</button>
    </div>
    <div v-if="!rows.length && !error" class="empty">
      <UploadCloud :size="38"/>
      {{loading?'正在加载…':filter?'暂无'+names[filter]:'暂无本地素材'}}
      <small>PNG / JPEG · 单张 ≤ 64 MB · 最多 100 张</small>
    </div>
    <div class="grid">
      <article v-for="s in rows" :key="s.id" :class="{checked:checked(s)}">
        <input v-if="enabled" type="checkbox" :checked="checked(s)" :aria-label="'选择 '+s.name" @change="toggle(s)">
        <button class="picture" :aria-label="'预览 '+s.name" @click="inspect(s)">
          <img v-if="thumbs[s.id] && thumbs[s.id]!=='failed'" :src="thumbs[s.id]" alt="">
          <small v-else>{{thumbs[s.id]?'预览失败':'加载中…'}}</small>
        </button>
        <div class="caption">
          <strong class="name" :title="s.name">{{s.name}}</strong>
          <div class="row">
            <component :is="s.category==='print'?Picture:Shirt" :size="15"/>{{names[s.category]}}
            <small v-if="s.revision>1">人工调整</small><small v-else-if="s.confidence<75" class="review">建议复核</small>
          </div>
          <small>{{s.width}} × {{s.height}} · {{s.intents.length?routes[s.intents[0].route]:'未确认'}}</small>
        </div>
      </article>
    </div>
    <button v-if="cursor" class="more" :disabled="loading" @click="load(true)"><ChevronDown/>加载更多</button>
    <dialog ref="dialog" @close="previewID++">
      <div class="row title"><h2>{{detail?'素材详情':'确认处理'}}</h2><button aria-label="关闭" @click="dialog?.close()"><X/></button></div>
      <template v-if="detail">
        <img v-if="large && large!=='failed'" :src="large" alt="素材预览"><p v-else>{{large?'预览失败':'加载中…'}}</p>
        <dl>
          <dt>文件</dt><dd>{{detail.name}} · {{detail.width}} × {{detail.height}} · {{(detail.size_bytes/1024).toFixed(1)}} KB</dd>
          <dt>来源</dt><dd>本地上传 · {{new Date(detail.captured_at).toLocaleString()}}</dd>
          <dt>上传人</dt><dd>{{detail.uploaded_by || '未记录'}}</dd>
          <dt>上传批次</dt><dd>{{detail.batch_id}} <button @click="showBatch(detail.batch_id)">查看同批</button></dd>
          <dt>自动识别</dt><dd>{{names[detail.auto_category]}} · 参考分 {{detail.confidence}} / 100</dd>
          <dt>当前分类</dt><dd>{{names[detail.category]}} {{detail.revision>1?'· 人工调整':''}}</dd>
          <template v-if="detail.corrected_by"><dt>最近改类人</dt><dd>{{detail.corrected_by}}</dd></template>
          <template v-for="i in detail.intents" :key="i.id">
            <dt>{{i.side==='front'?'正面':'背面'}}</dt><dd>{{routes[i.route]}} {{i.count||''}} {{i.partner_id?'· 配对 '+i.partner_id:''}} · 确认人：{{i.confirmed_by || '未记录'}}</dd>
          </template>
        </dl>
        <button v-if="enabled" class="primary" :disabled="saving" @click="save([detail],detail.category==='print'?'garment':'print')"><ArrowLeftRight/>改为{{detail.category==='print'?'服装':'印花'}}</button>
      </template>
      <template v-else>
        <p>共 {{selected.length}} 张 · {{selected.filter(s=>s.category==='print').length}} 张印花 · {{selected.filter(s=>s.category==='garment').length}} 张服装</p>
        <div class="choice">
          <button :aria-pressed="mode==='front'" @click="mode='front'">单面 · 正面</button>
          <button :aria-pressed="mode==='back'" @click="mode='back'">单面 · 背面</button>
          <button :aria-pressed="mode==='pair'" :disabled="!canPair" title="需选择两张同类素材" @click="mode='pair'">正背配对</button>
        </div>
        <div v-if="mode==='pair' && canPair" class="row pair">
          <span class="name">正面：{{selected[0].name}}</span><button title="交换正背" @click="selected.reverse()"><ArrowLeftRight/></button><span class="name">背面：{{selected[1].name}}</span>
        </div>
        <p v-if="!onlyPrint">服装：待提取</p>
        <p v-if="selected.some(s=>s.category==='print') && !generate">印花：直通，待终审</p>
        <label v-if="onlyPrint"><input type="checkbox" v-model="generate">模拟 AI 裂变（不收费）</label>
        <label v-if="generate">数量 <input type="number" min="5" max="10" v-model.number="count">{{mode==='pair'?'套':'张'}} / 组</label>
        <button class="primary" :disabled="saving || (generate && (!Number.isInteger(count)||count<5||count>10))" @click="save(selected)">{{!onlyPrint?'确认并提取':generate?'提交模拟裂变':'确认入库'}}</button>
      </template>
    </dialog>
    <section v-if="extracted?.images.length" class="extraction-result" aria-live="polite">
      <div class="row"><h3>本机提取候选</h3><small>状态：{{extracted.status}} · 需人工终审</small></div>
      <div class="result-grid">
        <figure v-for="(image,index) in extracted.images" :key="image.data_url.slice(-32)+index">
          <img :src="image.data_url" alt="本机提取的印花候选">
          <figcaption>候选 {{index+1}} · {{image.status}}</figcaption>
        </figure>
      </div>
    </section>
    </template>
    <template v-else>
      <div class="row library-toolbar">
        <button class="primary" style="margin-left:0" @click="uploadPrint"><UploadCloud :size="16"/>上传印花</button>
        <button :disabled="!variations.length" @click="emit('create',variations)">批量裂变（{{variations.length}}）</button>
        <button v-if="variations.length" :disabled="saving" @click="quick">快速模拟 · 每款 5 组</button>
        <select v-model="origin" aria-label="印花来源"><option value="">全部来源</option><option value="uploaded">本地上传</option><option value="extracted">商品提取</option><option value="generated">AI 创作</option></select>
        <select v-model="designState" aria-label="印花状态" @change="loadDesigns">
          <option value="">全部状态</option><option value="candidate">待人工终审</option><option value="approved">已通过</option><option value="rejected">已驳回</option>
        </select>
        <label class="policy-toggle"><input v-model="compliancePolicy.check_enabled" type="checkbox" :disabled="policySaving" @change="savePolicy">是否检查印花</label>
        <label class="policy-toggle"><input v-model="compliancePolicy.ip_enabled" type="checkbox" :disabled="policySaving" @change="savePolicy">专业 IP 检测</label>
        <button class="tool" title="刷新印花库" aria-label="刷新印花库" :disabled="designsLoading" @click="loadDesigns"><RefreshCw/></button>
      </div>
      <div class="row print-toolbar">
        <button v-if="lineage" @click="lineage=''">来源与衍生 <X :size="14"/></button>
        <input v-model="query" type="search" inputmode="numeric" placeholder="搜索印花编号" aria-label="搜索印花编号">
        <select v-model="faceFilter" aria-label="印花面别">
          <option value="">全部面别</option><option value="front">仅正面</option><option value="back">仅背面</option><option value="pair">正背双面</option>
        </select>
        <select v-model="order" aria-label="印花排序">
          <option value="recent">最新入库</option><option value="asc">编号升序</option><option value="desc">编号降序</option>
        </select>
        <small>{{visibleDesigns.length}} 套</small>
        <template v-if="canDownload">
          <button :disabled="!eligible.length || designsLoading" @click="chosen=chosen.length?[]:nextSelection.map(item=>item.version_id)">{{chosen.length?'清空选择':eligible.length>100?'选前 100 套':'全选已编号'}}</button>
          <button class="primary" :disabled="!chosen.length || picking || designsLoading || download?.state==='downloading'" @click="savePrints"><Download :size="16"/>下载原图（{{chosen.length}}）</button>
        </template>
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
      <div v-if="designsLoading" class="empty">正在加载印花…</div>
      <div v-else-if="!visibleDesigns.length && !error" class="empty"><Picture :size="38"/>{{query || faceFilter || designState?'没有匹配的印花':'暂无印花候选'}}</div>
      <div v-else class="design-grid">
        <article v-for="design in visibleDesigns" :key="design.version_id" class="design-card" :class="{chosen:chosen.includes(design.version_id)}">
          <div class="row design-heading"><strong>{{design.label || '未命名印花'}}</strong><span :class="['badge',design.state]">{{design.state==='candidate'?'待终审':design.state==='approved'?'已通过':design.state==='rejected'?'已驳回':design.state}}</span></div>
          <div class="design-faces">
            <figure v-for="face in design.faces" :key="face.id"><AssetPreview :key="[face.art_asset?.sha256,face.art_asset?.state,face.art_asset?.size_bytes].join(':')" :id="face.art_asset_id" :alt="face.side==='front'?'正面印花':'背面印花'"/><figcaption>{{face.side==='front'?'正面':'背面'}}</figcaption></figure>
          </div>
          <small>{{design.origin==='generated'?'AI 创作':design.origin==='uploaded'?'本地上传':'商品提取'}} · {{new Date(design.created_at).toLocaleString()}}</small>
          <div class="row print-ops">
            <label v-if="design.state!=='rejected'"><input type="checkbox" v-model="variations" :value="design.version_id" :disabled="variations.length>=20&&!variations.includes(design.version_id)">批选</label>
            <button v-if="design.state!=='rejected'" @click="emit('create',[design.version_id])">AI 裂变</button>
            <button v-if="parentOf(design)" @click="relatives(parentOf(design))">来源</button>
            <button @click="relatives(design.version_id)">衍生</button>
          </div>
          <div v-if="design.inspection_state" class="inspection-summary" aria-label="合规检查结果"><span>质量：{{inspectionText(design.inspection_state.quality)}}</span><span>文字：{{inspectionText(design.inspection_state.text)}}</span><span>专业 IP：{{inspectionText(design.inspection_state.professional_ip)}}</span></div>
          <div v-if="design.print_code && numbered(design)" class="row print-code">
            <label><input v-if="canDownload" v-model="chosen" type="checkbox" :value="design.version_id" :disabled="chosen.length>=100 && !chosen.includes(design.version_id)">印花编号：{{design.print_code}}</label>
            <button class="tool" title="复制印花编号" aria-label="复制印花编号" @click="copyCode(design.print_code)"><Copy :size="15"/></button>
          </div>
          <small v-else-if="design.state==='approved'" class="policy-warning">暂无有效编号，请刷新核对</small>
          <small v-if="design.faces.some(f=>f.quality?.simulation)">模拟样图 · 不发生产编号</small>
          <div v-else-if="design.state==='candidate'" class="design-actions">
            <button class="primary" :disabled="reviewing" @click="reviewDesign(design,'approve')"><Check :size="15"/>通过并发号</button>
            <button :disabled="reviewing" @click="openReject(design)"><X :size="15"/>驳回</button>
          </div>
          <p v-if="design.state==='rejected' && design.review_reason" class="review">驳回理由：{{design.review_reason}}</p>
          <div v-if="design.state==='rejected' && design.origin==='extracted'" class="row design-actions"><button @click="retryDesign(design)"><RotateCcw :size="15"/>重新提取</button></div>
        </article>
      </div>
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
    </template>
  </section>
</template>

<style scoped>
.sourcing {min-height:65vh}
.view-switch {margin-bottom:18px;border-bottom:1px solid var(--line);padding-bottom:10px}
.view-switch button[aria-pressed="true"] {color:var(--accent);border-bottom:2px solid var(--accent)}
.library-toolbar,.print-toolbar {margin-bottom:14px;flex-wrap:wrap}
.library-toolbar h2 {margin:0}
.library-toolbar select {margin-left:auto}
.library-toolbar select,.print-toolbar select,.print-toolbar input {background:var(--cockpit-input);border:1px solid var(--line);color:inherit;border-radius:6px;padding:8px}
.print-toolbar input {width:165px}
.print-toolbar small {margin-right:auto;color:var(--muted)}
.sourcing .print-toolbar .primary {margin-left:0}
.design-card.chosen {border-color:var(--accent)}
.design-heading strong {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.design-heading .badge {flex-shrink:0}
.policy-toggle {display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);white-space:nowrap}
.policy-warning {color:var(--cockpit-danger);font-size:13px;margin:0 0 12px}
.design-grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}
.design-card {border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:14px}
.design-heading {justify-content:space-between;margin-bottom:10px}
.badge {font-size:12px;padding:3px 7px;border-radius:12px;background:var(--cockpit-input)}
.badge.candidate {color:var(--accent)} .badge.approved {color:#58c58d} .badge.rejected {color:var(--cockpit-danger)}
.design-faces {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:10px}
.design-faces figure {margin:0;background:#fff;border-radius:5px;overflow:hidden}
.design-faces figcaption {font-size:11px;color:#444;padding:3px 6px}
.design-actions {margin-top:12px;justify-content:flex-end}
.reject-dialog {width:min(440px,95%);overflow-wrap:anywhere}
.reject-dialog label {display:block;margin:16px 0 8px}
.reject-dialog textarea {box-sizing:border-box;width:100%;resize:vertical;padding:10px;font:inherit;color:inherit;background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px}
.reject-dialog textarea:focus {outline:1px solid var(--accent)}
.print-code {color:var(--accent);font-weight:650;margin-top:10px;justify-content:space-between;font-size:13px}
.print-code label {display:flex;align-items:center;gap:6px;overflow-wrap:anywhere;min-width:0;user-select:text}
.print-code input {accent-color:var(--accent)}
.inspection-summary {display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:11px;color:var(--muted)}
.inspection-summary span {padding:3px 6px;border:1px solid var(--line);border-radius:4px;background:var(--cockpit-input)}
.dragging {outline:2px dashed var(--accent);outline-offset:5px}
.row,.channels small,label {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.channels {gap:22px;margin-bottom:20px}
.channels small {gap:6px}
.channels small svg {width:15px}
.row h2 {margin:0}
.sourcing button {padding:8px 12px}
.print-ops {margin-top:8px;font-size:12px}
.print-ops button {padding:4px;color:var(--accent)}
.design-actions {display:flex;flex-wrap:wrap;gap:6px}
.sourcing .primary {background:var(--accent);color:var(--cockpit-bg);font-weight:650;margin-left:auto}
.sourcing .primary:hover {filter:brightness(1.1)}
summary {grid-template-columns:auto 1fr 20px}
.queue {max-height:160px;overflow:auto}
.queue .row {padding:4px 10px;min-height:38px}
progress {width:100px;height:7px;accent-color:var(--accent)}
.name {display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.filters {margin:18px 0}
.filters input[type=date] {color:inherit;background:var(--cockpit-input);border:1px solid var(--line);border-radius:8px;padding:8px;font:inherit}
.filters label {margin-left:auto}
.grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(176px,100%),1fr));gap:16px}
article {border:1px solid var(--line);border-radius:8px;background:var(--panel);position:relative;overflow:hidden;min-width:0}
article.checked,article:hover {border-color:var(--accent)}
.grid article input {position:absolute;top:8px;left:8px;box-shadow:0 0 0 2px var(--panel);z-index:1}
article .picture {width:100%;aspect-ratio:1;padding:0;border-radius:0;background:var(--cockpit-input);display:grid;place-items:center;overflow:hidden}
.picture img {width:100%;height:100%;min-height:0;object-fit:contain}
.caption {padding:10px 12px;font-size:13px}
.caption .row {gap:6px;margin:5px 0;color:var(--accent)}
.caption .row small {margin-left:auto}
.review {color:var(--cockpit-danger);overflow-wrap:anywhere}
.actions {position:sticky;top:8px;z-index:2;background:var(--cockpit-bg);padding:8px 0;border-bottom:1px solid var(--line);margin-bottom:16px}
dialog {width:min(620px,95%);background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:8px;padding:24px}
dialog::backdrop {background:#0008;backdrop-filter:blur(5px)}
dialog img {max-width:100%;max-height:42vh;display:block;margin:auto}
dialog .title {justify-content:space-between;margin-bottom:16px}
dialog dl,.pair,dialog label {margin:18px 0;font-size:13px}
input[type=number] {width:74px;border:1px solid var(--line);background:var(--cockpit-input);padding:5px}
.more {display:flex;margin:18px auto}
.extraction-result {margin:20px 0;padding:16px;border:1px solid var(--line);border-radius:8px;background:var(--panel)}
.extraction-result h3 {margin:0}
.result-grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin-top:14px}
.result-grid figure {margin:0;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--cockpit-input)}
.result-grid img {display:block;width:100%;aspect-ratio:1;object-fit:contain;background:#fff}
.result-grid figcaption {padding:8px 10px;font-size:12px}
@media(max-width:760px){
  .channels {gap:10px}
  .grid {grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .sourcing button {padding:7px}
  .actions {position:static}
}
</style>
