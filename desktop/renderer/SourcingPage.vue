<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {UploadCloud,Shirt,Image as Picture,RefreshCw,X,RotateCcw,ArrowLeftRight,Check,ChevronDown,FolderOpen,Link,ChartSpline} from '@lucide/vue'
import type {Category,Profile,Source,Result} from './model'
import {
  getLocalExtractionPreviews,
  getLocalExtractionTasks,
  retryLocalExtraction,
  startLocalExtractionTasks,
  subscribeLocalExtractionTasks,
  type ExtractPreview,
  type ExtractionMode,
  type ExtractionRuntime,
  type ExtractionStatus,
  type LocalExtractionTask,
} from './task-center'

type DesignBridge = NonNullable<ExtractionRuntime['design']>

const source=window.pod.source
const designBridge=(window.pod as typeof window.pod & {design?: DesignBridge}).design
const props=defineProps<{profile:Profile}>()
const names={print:'印花素材',garment:'服装素材'}
const tabs={'':'全部',...names}
const states:Record<string,string>={queued:'排队中',uploading:'上传中',verifying:'核验中',classifying:'识别中',ready:'已入库',duplicate:'重复，已跳过',cancelled:'已取消'}
const routes={direct:'待终审',generate:'待裂变',extract:'待提取'}
const extractStatusText:Record<ExtractionStatus,string>={registering:'登记中',processing:'处理中',success:'提取成功',failed:'提取失败'}
const extractionSourceBridge:ExtractionRuntime['source']=<T>(action:string,params?:Record<string,unknown>)=>window.pod.source<T>(action,params)
function extractionRuntime():ExtractionRuntime {
  return {source:extractionSourceBridge,design:designBridge,now:()=>new Date().toISOString()}
}
const jobs=computed(()=>props.profile.runtime.imports||[])
const pending=computed(()=>jobs.value.filter(j=>['queued','uploading','verifying','classifying'].includes(j.state)).length)
const failures=computed(()=>jobs.value.filter(j=>['failed','invalid'].includes(j.state)).length)
const enabled=computed(()=>props.profile.permissions.includes('createSource'))
const rows=ref<Source[]>([]), selected=ref<Source[]>([]), filter=ref<Category|''>('')
const day=ref(''),batch=ref('')
const cursor=ref(''), message=ref(''), error=ref(''), large=ref('')
const loading=ref(false), saving=ref(false), dragging=ref(false)
const thumbs=ref<Record<string,string>>({})
const dialog=ref<HTMLDialogElement>(), detail=ref<Source>()
const mode=ref<ExtractionMode>('front'), generate=ref(false), count=ref(5)
const extractionTasks=ref<LocalExtractionTask[]>(getLocalExtractionTasks())
const extracting=computed(()=>extractionTasks.value.some(task=>task.status==='registering'||task.status==='processing'))
let unsubscribeTasks:(()=>void)|undefined
let wasExtracting=false
unsubscribeTasks=subscribeLocalExtractionTasks(tasks=>{ extractionTasks.value=tasks })
const canPair=computed(()=>selected.value.length===2 && selected.value[0].category===selected.value[1].category)
const onlyPrint=computed(()=>selected.value.every(s=>s.category==='print'))
const needsExtraction=computed(()=>!onlyPrint.value)
const full=computed(()=>rows.value.length>0 && rows.value.slice(0,100).every(checked))
const checked=(s:Source)=>selected.value.some(item=>item.id===s.id)
const queue=ref<HTMLDetailsElement>()
const confirmLabel=computed(()=>{
  if (saving.value) return '登记中…'
  if (extracting.value) return '本机提取中…'
  if (onlyPrint.value) return '确认登记'
  return '确认并提取'
})
const dialogHint=computed(()=>{
  if (needsExtraction.value) return '确认后先登记处理意图，并立即调用本机提取器提取服装印花；成功后显示透明 PNG 预览，失败可重试；不调用第三方 AI。'
  if (generate.value) return '本次仅登记裂变意图，不执行裂变或调用第三方 AI，不产生费用。'
  return '透明印花保持直通：本次仅登记处理意图，不执行抠图或生成，不产生费用。'
})
let serial=0,previewID=0,timer:ReturnType<typeof setTimeout>|undefined
let disposed=false
const describe=(e:string)=>({conflict:'素材已经变更，请刷新后重新选择。',input:'请检查素材分类、正背配对和数量。',denied:'当前服务尚未开放选品中心。'}[e]||'暂时无法读取或保存素材，请稍后重试。')

function extractStatusLabel(status:ExtractionStatus):string {
  return extractStatusText[status]
}
function activeExtractionCount():number {
  return extractionTasks.value.filter(task=>task.status==='registering' || task.status==='processing').length
}
function extractionCount(status:ExtractionStatus):number {
  return extractionTasks.value.filter(task=>task.status===status).length
}
function taskForSource(s:Source):LocalExtractionTask|undefined {
  for (let index=extractionTasks.value.length-1;index>=0;index-=1) {
    if (extractionTasks.value[index].source_ids.includes(s.id)) return extractionTasks.value[index]
  }
  return undefined
}
function sourceCaption(s:Source):string {
  const task=taskForSource(s)
  if (task) return `${s.width} × ${s.height} · ${extractStatusLabel(task.status)}`
  return `${s.width} × ${s.height} · ${s.intents.length?routes[s.intents[0].route]:'未确认'}`
}
function sourceTaskClass(s:Source):string {
  return taskForSource(s)?.status || ''
}
function previewsFor(task:LocalExtractionTask):ExtractPreview[] {
  if (task.status!=='success' || !task.version) return []
  return getLocalExtractionPreviews(task.key)
}
function retryExtraction(key:string):void {
  if (saving.value) return
  retryLocalExtraction(key,extractionRuntime())
}
watch(extractionTasks,tasks=>{
  const active=tasks.some(task=>task.status==='registering'||task.status==='processing')
  if (wasExtracting && !active && tasks.length && !disposed) {
    const success=extractionCount('success'), failed=extractionCount('failed')
    message.value=failed?`本机提取完成：成功 ${success} 项，失败 ${failed} 项，可在提取结果中重试`:`本机提取完成：成功 ${success} 项，透明印花预览已生成`
  }
  wasExtracting=active
},{deep:true})

async function load(more=false) {
  const seq=++serial
  loading.value=true
  error.value=''
  const result=await window.pod.source<{items:Source[];next_cursor?:string}>('list',{category:filter.value,day:day.value,batch:batch.value,cursor:more?cursor.value:''})
  if (disposed || seq!==serial) return
  loading.value=false
  if (!result.ok) {error.value=describe(result.error);return}
  const items=result.value.items
  rows.value=more?[...rows.value,...items]:items
  cursor.value=result.value.next_cursor||''
  if (!more) {
    const visible=new Set(rows.value.map(r=>r.id))
    thumbs.value=Object.fromEntries(Object.entries(thumbs.value).filter(([id,p])=>visible.has(id) && p!=='failed'))
  }
  const missing=rows.value.filter(r=>!thumbs.value[r.id])
  async function thumbnail() {
    while (missing.length && !disposed && seq===serial) {
      const row=missing.shift()!
      const pic=await window.pod.source<string>('picture',{id:row.id})
      thumbs.value[row.id]=pic.ok?pic.value:'failed'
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
  timer=setTimeout(()=>void load(),250)
})
onMounted(()=>void load())
onUnmounted(()=>{disposed=true;clearTimeout(timer);unsubscribeTasks?.()})
async function upload(files?:File[]) {
  if (!enabled.value || extracting.value) return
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
  if (extracting.value) return
  detail.value=undefined
  mode.value='front'
  generate.value=false
  count.value=5
  dialog.value?.showModal()
}
async function save(items:Source[],category?:Category) {
  if (saving.value || extracting.value || !items.length) return
  saving.value=true
  error.value=''
  message.value=''
  const snapshot=items.map(item=>({...item}))
  const refs=snapshot.map(({id,revision})=>({id,revision}))
  const body=category?{items:refs,category}:{items:refs,face_mode:mode.value,generate:generate.value,count:generate.value?count.value:0}
  const onlyPrintSnapshot=snapshot.every(item=>item.category==='print')
  const generateSnapshot=generate.value
  const hasGarment=!category && snapshot.some(item=>item.category==='garment')
  if (hasGarment) message.value='正在登记处理意图…'
  const reply=await window.pod.source<{changed:number}>(category?'correct':'confirm',{body})
  dialog.value?.close()
  saving.value=false
  selected.value=[]
  if (!reply.ok) {error.value=describe(reply.error);message.value='';return}
  if (category) {
    message.value='已调整 '+reply.value.changed+' 张素材'
    await load()
    return
  }
  if (hasGarment) {
    const garmentInputs=snapshot.filter(item=>item.category==='garment').map(item=>({id:item.id,name:item.name}))
    const tasks=garmentInputs.length ? startLocalExtractionTasks(garmentInputs,mode.value,extractionRuntime()) : []
    if (tasks.length) {
      message.value=`已登记 ${reply.value.changed} 组处理意图，正在本机提取 ${tasks.length} 项服装素材…`
    } else {
      message.value=`已登记 ${reply.value.changed} 组处理意图，未发现需要本机提取的服装素材`
    }
  } else if (onlyPrintSnapshot && generateSnapshot) {
    message.value=`已登记 ${reply.value.changed} 组裂变处理意图，未调用第三方 AI`
  } else {
    message.value=`已登记 ${reply.value.changed} 组处理意图，透明印花保持直通，未执行抠图或生成`
  }
  await load()
}
</script>

<template>
  <section class="sourcing" :class="{dragging}" @dragover.prevent="dragging=true" @dragleave.self="dragging=false" @drop.prevent="upload(Array.from($event.dataTransfer?.files||[]))">
    <div class="row channels">
      <h2><FolderOpen/>本地素材</h2>
      <small><ChartSpline/>EchoTik · 待接入</small><small><Link/>同行链接 · 待接入</small>
      <button class="primary" :disabled="!enabled || extracting" @click="upload()"><UploadCloud/>上传本地素材</button>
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
    <section v-if="extractionTasks.length" class="extractions" aria-label="本机提取结果">
      <div class="row extraction-head">
        <h2><Picture/>本机提取</h2>
        <small>处理中 {{activeExtractionCount()}} · 成功 {{extractionCount('success')}} · 失败 {{extractionCount('failed')}}</small>
      </div>
      <div class="extraction-list">
        <article v-for="task in extractionTasks" :key="task.key" class="extract-card" :class="task.status" :data-status="task.status">
          <div class="extract-body">
            <div class="row extract-title">
              <strong class="name">{{task.source_names.join(' + ')}}</strong>
              <small v-if="task.mode==='pair'">正背配对</small>
              <span class="extract-badge" :class="task.status" role="status">{{extractStatusLabel(task.status)}}</span>
            </div>
            <p v-if="task.status==='registering'">正在读取已登记的处理意图…</p>
            <p v-else-if="task.status==='processing'">本机提取处理中，请稍候…</p>
            <p v-else-if="task.status==='failed'" class="danger" role="alert">{{task.error || '本机提取失败，请重试提取。'}}</p>
            <template v-else-if="task.status==='success' && task.version">
              <p>透明印花已生成，可用于后续版本保存。</p>
              <dl class="extract-meta">
                <dt>版本</dt><dd>v{{task.version.version_no}} · {{task.version.state}} · {{task.version.faces.length}} 面</dd>
                <dt>版本 ID</dt><dd><code>{{task.version.id}}</code></dd>
                <dt>处理意图</dt><dd><code>{{task.intent_id}}</code></dd>
              </dl>
            </template>
          </div>
          <div v-if="task.status==='success'" class="extract-previews">
            <figure v-for="preview in previewsFor(task)" :key="preview.side">
              <div class="transparent-preview"><img :src="preview.data" :alt="'透明印花预览 '+(preview.side==='front'?'正面':'背面')"></div>
              <figcaption>{{preview.side==='front'?'正面':'背面'}} · 透明 PNG</figcaption>
            </figure>
          </div>
          <div v-if="task.status==='failed'" class="extract-retry">
            <button class="primary" :disabled="extracting || saving" @click="retryExtraction(task.key)"><RotateCcw/>重试提取</button>
            <small>重试沿用同一素材与处理意图</small>
          </div>
        </article>
      </div>
    </section>
    <div v-if="selected.length" class="row actions">
      <button title="取消选择" aria-label="取消选择" @click="selected=[]"><X/></button>
      <strong>已选 {{selected.length}}</strong>
      <small v-if="extracting">本机提取处理中，请稍候…</small>
      <button :disabled="saving || extracting || onlyPrint" @click="save(selected,'print')"><Picture/>改为印花</button>
      <button :disabled="saving || extracting || selected.every(s=>s.category==='garment')" @click="save(selected,'garment')"><Shirt/>改为服装</button>
      <button class="primary" :disabled="saving || extracting" @click="prepare"><Check/>{{extracting?'本机提取中…':'确认处理'}}</button>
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
          <small :class="{'extract-state':!!taskForSource(s), [sourceTaskClass(s)]:!!taskForSource(s)}">{{sourceCaption(s)}}</small>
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
        <button v-if="enabled" class="primary" :disabled="saving || extracting" @click="save([detail],detail.category==='print'?'garment':'print')"><ArrowLeftRight/>改为{{detail.category==='print'?'服装':'印花'}}</button>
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
        <p v-if="!onlyPrint">服装：确认后立即本机提取</p>
        <p v-if="selected.some(s=>s.category==='print') && !generate">印花：直通，待终审</p>
        <label v-if="onlyPrint"><input type="checkbox" v-model="generate">登记 AI 裂变意图</label>
        <label v-if="generate">数量 <input type="number" min="5" max="10" v-model.number="count">{{mode==='pair'?'套':'张'}} / 组</label>
        <p><small>{{dialogHint}}</small></p>
        <button class="primary" :disabled="saving || extracting || (generate && (!Number.isInteger(count)||count<5||count>10))" @click="save(selected)">{{confirmLabel}}</button>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.sourcing {min-height:65vh}
.dragging {outline:2px dashed var(--accent);outline-offset:5px}
.row,.channels small,label {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.channels {gap:22px;margin-bottom:20px}
.channels small {gap:6px}
.channels small svg {width:15px}
.row h2 {margin:0}
.sourcing button {padding:8px 12px}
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
.extractions {border-top:1px solid var(--line);padding:16px 0;margin:12px 0 18px}
.extraction-head {margin-bottom:12px}
.extraction-head h2 {font-size:16px}
.extraction-head small {margin-left:auto;color:var(--muted)}
.extraction-list {display:grid;gap:12px}
.extract-card {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:14px;align-items:start;border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:14px}
.extract-card.failed {border-color:var(--cockpit-danger)}
.extract-card.success {border-color:var(--accent)}
.extract-body {min-width:0}
.extract-title {margin-bottom:6px}
.extract-title strong {font-size:14px}
.extract-title small {border:1px solid var(--line);border-radius:999px;padding:1px 7px;color:var(--muted)}
.extract-badge {border:1px solid var(--line);border-radius:999px;padding:2px 9px;font-size:12px;color:var(--muted);background:var(--cockpit-input);white-space:nowrap}
.extract-badge.processing,.extract-badge.registering {color:var(--accent);border-color:var(--accent)}
.extract-badge.success {color:var(--cockpit-bg);background:var(--accent);border-color:transparent;font-weight:650}
.extract-badge.failed {color:var(--cockpit-danger);border-color:var(--cockpit-danger)}
.extract-body p {margin:5px 0;font-size:13px}
.extract-meta {display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;font-size:12px;margin-top:8px}
.extract-meta dt {color:var(--muted)}
.extract-meta dd {margin:0;overflow-wrap:anywhere}
.extract-meta code,.extract-card code {font-size:12px;overflow-wrap:anywhere}
.extract-previews {display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap;justify-content:flex-end}
.extract-previews figure {margin:0;display:flex;flex-direction:column;gap:4px;align-items:center}
.transparent-preview {width:112px;height:112px;border:1px solid var(--line);border-radius:8px;display:grid;place-items:center;overflow:hidden;background:repeating-conic-gradient(#b7c0c7 0% 25%,#f4f6f8 0% 50%) 50% / 16px 16px}
.transparent-preview img {width:100%;height:100%;object-fit:contain}
.extract-previews figcaption {font-size:11px;color:var(--muted)}
.extract-retry {grid-column:1/-1;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.extract-retry .primary {margin-left:0}
.extract-retry small {color:var(--muted)}
.grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(176px,100%),1fr));gap:16px}
article {border:1px solid var(--line);border-radius:8px;background:var(--panel);position:relative;overflow:hidden;min-width:0}
.grid article.checked,.grid article:hover {border-color:var(--accent)}
.grid article input {position:absolute;top:8px;left:8px;box-shadow:0 0 0 2px var(--panel);z-index:1}
article .picture {width:100%;aspect-ratio:1;padding:0;border-radius:0;background:var(--cockpit-input);display:grid;place-items:center;overflow:hidden}
.picture img {width:100%;height:100%;min-height:0;object-fit:contain}
.caption {padding:10px 12px;font-size:13px}
.caption .row {gap:6px;margin:5px 0;color:var(--accent)}
.caption .row small {margin-left:auto}
.caption .extract-state {display:block;margin-top:3px}
.caption .extract-state.success {color:var(--accent)}
.caption .extract-state.failed {color:var(--cockpit-danger)}
.review {color:var(--cockpit-danger)}
.actions {position:sticky;top:8px;z-index:2;background:var(--cockpit-bg);padding:8px 0;border-bottom:1px solid var(--line);margin-bottom:16px}
dialog {width:min(620px,95%);background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:8px;padding:24px}
dialog::backdrop {background:#0008;backdrop-filter:blur(5px)}
dialog img {max-width:100%;max-height:42vh;display:block;margin:auto}
dialog .title {justify-content:space-between;margin-bottom:16px}
dialog dl,.pair,dialog label {margin:18px 0;font-size:13px}
input[type=number] {width:74px;border:1px solid var(--line);background:var(--cockpit-input);padding:5px}
.more {display:flex;margin:18px auto}
@media(max-width:760px){
  .channels {gap:10px}
  .grid {grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .sourcing button {padding:7px}
  .actions {position:static}
  .extract-card {grid-template-columns:1fr}
  .extract-previews {justify-content:flex-start}
  .extraction-head small {margin-left:0}
}
</style>
