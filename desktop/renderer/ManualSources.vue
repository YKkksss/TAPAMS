<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref, watch} from 'vue'
import {CloudUpload, RefreshCw, RotateCcw, Sparkles, Trash2, X} from '@lucide/vue'
import AssetPreview from './AssetPreview.vue'
import ReferenceUpload from './ReferenceUpload.vue'
import type {Profile} from './model'

type Row = {id:string;revision:number;name:string;asset_id:string;added_at:string;active:boolean;extracted:boolean;failed:boolean
  stage?:'uploaded'|'analysis'|'extract'|'pending'|'variation'|'uncertain'|'cancelled'|'blocked'
  batch_id?:string;done:number;total:number;variations:number}
const props=defineProps<{profile:Profile}>()
const mayUpload=computed(()=>props.profile.permissions.includes('createSource'))
const mayExtract=computed(()=>props.profile.permissions.includes('confirmSources'))
const rows=ref<Row[]>([]), selected=ref(new Map<string,Row>())
const total=ref(0), page=ref(1), limit=ref(20), flat=ref(false)
const pages=computed(()=>Math.max(1,Math.ceil(total.value/limit.value)))
const loading=ref(false), busy=ref(false), dragging=ref(false)
const uploader=ref<InstanceType<typeof ReferenceUpload>>()
const error=ref(''), loadError=ref(''), notice=ref('')
const viewer=ref<HTMLDialogElement>(), preview=ref<Row>()
const selectable=computed(()=>rows.value.filter(row=>!row.active))
const all=computed(()=>selectable.value.length>0&&selectable.value.every(row=>selected.value.has(row.id)))
const group=ref('')
const uploads=computed(()=>(props.profile.runtime.imports||[]).filter(job=>job.manualGroup))
const currentGroup=computed(()=>group.value||uploads.value.at(-1)?.manualGroup)
const jobs=computed(()=>uploads.value.filter(job=>job.manualGroup===currentGroup.value))
const completed=computed(()=>jobs.value.filter(job=>job.state==='ready').length)
const duplicates=computed(()=>jobs.value.filter(job=>job.state==='duplicate').length)
const failed=computed(()=>jobs.value.filter(job=>['invalid','failed','cancelled'].includes(job.state)))
const retryable=computed(()=>failed.value.filter(job=>job.state==='failed'))
const autoRetry=computed(()=>jobs.value.find(job=>job.manualNote))
const pending=computed(()=>jobs.value.length-completed.value-duplicates.value-failed.value.length)
const skipped=computed(()=>jobs.value.filter(job=>job.manualSkipped).length)
function status(row:Row){
  if(row.stage==='uncertain')return '回执待核对'
  if(row.stage==='blocked')return '印花不可用，裂变已停止'
  if(row.stage==='cancelled')return '已取消'
  if(row.stage==='analysis')return row.failed?'检测失败':'AI 检测中'
  if(row.stage==='pending')return '等待裂变'
  if(row.stage==='variation')return row.failed?'裂变失败':row.active?'裂变中 '+row.done+'/'+row.total:'全部完成'
  return row.active?'提取中':row.failed?'抠图失败':row.extracted?'已提取':'仅上传'
}
const date=(value:string)=>new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
let disposed=false, request=0, poll:ReturnType<typeof setTimeout>|undefined
async function load(target=page.value) {
  const run=++request
  clearTimeout(poll)
  loading.value=true
  loadError.value=''
  try {
    const result=await window.pod.source<{items:Row[];total:number}>('manual',{op:'list',page:target,limit:limit.value})
    if(disposed||run!==request)return
    if(!result.ok){loadError.value=result.detail||'无法加载自主上传图片，请刷新重试。';return}
    total.value=result.value.total
    if(target>pages.value){await load(pages.value);return}
    page.value=target
    rows.value=result.value.items
    for(const row of rows.value)if(selected.value.has(row.id))toggle(row,!row.active)
  }catch{if(run===request)loadError.value='无法加载自主上传图片，请刷新重试。'}
  finally{
    if(run===request&&!disposed){
      loading.value=false
      if((pending.value||rows.value.some(row=>row.active))&&!loadError.value)poll=setTimeout(()=>void load(),6000)
    }
  }
}
onMounted(()=>void load())
onUnmounted(()=>{disposed=true;clearTimeout(poll)})
watch([pending,completed,duplicates,()=>props.profile.runtime.sourceTick],()=>{
  if(jobs.value.length&&(!pending.value||(!poll&&!loading.value&&completed.value+duplicates.value>0)))void load(1)
})
function toggle(row:Row,checked:boolean){
  if(checked)selected.value.set(row.id,row)
  else selected.value.delete(row.id)
}
function toggleAll(){
  const checked=!all.value
  for(const row of selectable.value)toggle(row,checked)
}
function open(row:Row){
  preview.value=row
  viewer.value?.showModal()
}
function upload(files?:File[]){
  dragging.value=false
  if(!mayUpload.value||files?.length===0)return
  error.value=notice.value=''
  uploader.value?.open(files)
}
async function retryFailed(){
  if(!currentGroup.value||!retryable.value.length||busy.value||pending.value)return
  busy.value=true
  error.value=notice.value=''
  try{
    const reply=await window.pod.source<{changed:number}>('manual',{op:'retryFailed',group:currentGroup.value})
    if(!reply.ok)error.value=reply.detail||'无法重新提交，请检查上传权限。'
    else if(!reply.value.changed)notice.value='当前没有可重试的失败图片。'
  }catch{error.value='重试未确认，请查看任务中心。'}
  finally{busy.value=false}
}
async function retry(row:Row){
  if(!row.batch_id||busy.value||!row.failed||row.active||row.stage==='blocked')return
  if(!window.confirm('只重试本批次失败的步骤，已完成的结果会保留。AI 处理可能产生费用，确定重试吗？'))return
  busy.value=true
  error.value=notice.value=''
  try{
    const result=await window.pod.source('studio',{op:'retry',id:row.batch_id})
    if(!result.ok)error.value=result.detail||'重试未确认，请核对任务中心。'
    else notice.value='已重新提交失败步骤。'
  }catch{error.value='重试未确认，请核对任务中心。'}
  finally{busy.value=false;if(!disposed)void load()}
}
async function change(op:'extract'|'remove',items=[...selected.value.values()]){
  if(busy.value||!items.length)return
  error.value=notice.value=''
  const extract=op==='extract'
  if(items.length>(extract?20:100)){error.value=extract?'每次最多提取 20 张图片。':'每次最多移除 100 张图片。';return}
  if(!extract&&!window.confirm('从自主上传中移除这 '+items.length+' 张图片？已提取的印花和关联原图会保留。'))return
  const confirmRepeat=()=>window.confirm('所选图片中有已提取的图片，再次提取会重新运行 AI。确定继续吗？')
  const repeat=extract&&items.some(row=>row.extracted)
  if(repeat&&!confirmRepeat())return
  busy.value=true
  try{
    const submit=(allow_duplicate:boolean)=>window.pod.source<{changed:number}>('manual',{
      op,items:items.map(({id,revision})=>({id,revision})),allow_duplicate
    })
    let result=await submit(repeat)
    if(!result.ok&&extract&&!repeat&&result.code==='EXTRACTION_ALREADY_SUCCEEDED'&&confirmRepeat())result=await submit(true)
    if(!result.ok){
      error.value=result.detail||'操作未确认，请刷新并核对任务中心。'
    }else{
      for(const row of items)selected.value.delete(row.id)
      notice.value=extract?'已提交 '+result.value.changed+' 张图片，请到任务中心查看进度。':'已从自主上传移除 '+result.value.changed+' 张图片。'
      viewer.value?.close()
    }
  }catch{error.value='操作未确认，请先核对任务中心。'}
  finally{busy.value=false;if(!disposed)void load()}
}
</script>

<template>
  <section class="manual" aria-label="自主上传图片">
    <div v-if="mayUpload" class="drop" :class="{dragging}" @dragover.prevent="dragging=true" @dragleave.self="dragging=false" @drop.prevent="upload(Array.from($event.dataTransfer?.files||[]))">
      <CloudUpload :size="26"/>
      <div><h3>拖拽商品图到这里</h3><p>支持 JPG、PNG，单次最多 100 张。预览后可选择仅上传、抠图或继续裂变。</p></div>
      <button class="primary" @click="upload()">选择图片上传</button>
    </div>
    <ReferenceUpload v-if="mayUpload" ref="uploader" :may-extract="mayExtract" @submitted="group=$event"/>
    <div v-if="jobs.length" class="progress" role="status">
      <div class="progress-head">
        <div>本次上传 {{jobs.length}} 张 · 新增 {{completed}} 张 · 重复 {{duplicates}} 张
          <span v-if="pending"> · 处理中 {{pending}} 张</span>
          <span v-if="skipped"> · 已提取或处理中，跳过 {{skipped}} 张</span>
        </div>
        <button v-if="mayUpload&&retryable.length" :disabled="busy||!!pending" @click="retryFailed">
          <RotateCcw :size="15"/>一键重试失败图片（{{retryable.length}}）
        </button>
      </div>
      <progress v-if="pending" :max="jobs.length" :value="jobs.length-pending" aria-label="本批上传进度"/>
      <p v-if="autoRetry">{{autoRetry.name}} · {{autoRetry.manualNote}}</p>
      <details v-if="failed.length"><summary>未完成 {{failed.length}} 张，查看原因</summary>
        <p v-for="job in failed" :key="job.key">{{job.name}} · {{job.error||'已取消'}}</p>
        <p v-if="retryable.length">本批结束后可按原设置重试失败图片。已完成和已取消的图片会跳过。</p>
      </details>
    </div>
    <div class="panel">
      <header>
        <h2>上传图片 <small>共 {{total}} 张</small></h2>
        <button title="刷新自主上传" aria-label="刷新自主上传" :disabled="loading" @click="load()"><RefreshCw :size="15"/></button>
        <div class="modes"><button :aria-pressed="!flat" @click="flat=false">卡片展示</button><button :aria-pressed="flat" @click="flat=true">平铺展示</button></div>
        <button v-if="mayExtract" class="primary" :disabled="busy||!selected.size" @click="change('extract')"><Sparkles :size="16"/>提取所选图片印花{{selected.size?'（'+selected.size+'）':''}}</button>
      </header>
      <div class="toolbar" v-if="rows.length||selected.size">
        <label><input type="checkbox" :checked="all" :disabled="busy||!selectable.length" @change="toggleAll">全选本页</label>
        <span>已选 {{selected.size}} 张</span>
        <button v-if="selected.size" :disabled="busy" @click="selected.clear()">清空选择</button>
        <button v-if="mayUpload&&selected.size" class="remove" :disabled="busy" @click="change('remove')"><Trash2 :size="14"/>批量移除</button>
      </div>
      <p v-if="loadError||error" role="alert">{{loadError||error}}</p>
      <p v-if="notice" role="status">{{notice}}</p>
      <div v-if="!rows.length&&!loadError" class="empty">{{loading?'正在加载图片…':'暂无自主上传的图片'}}</div>
      <div class="grid" :class="{flat}">
        <article v-for="row in rows" :key="row.id" :class="{selected:selected.has(row.id)}">
          <div class="picture">
            <AssetPreview :id="row.asset_id" :alt="row.name"/>
            <button class="open" :aria-label="'预览 '+row.name" @click="open(row)"></button>
            <input type="checkbox" :aria-label="'选择 '+row.name" :disabled="row.active||busy" :checked="selected.has(row.id)" @change="toggle(row,!selected.has(row.id))">
            <button class="trash" v-if="mayUpload" :disabled="busy||row.active" :aria-label="'移除 '+row.name" title="从自主上传移除" @click="change('remove',[row])"><Trash2 :size="15"/></button>
          </div>
          <div class="caption"><strong :title="row.name">{{row.name}}</strong>
            <div><span :class="{done:row.extracted&&!row.failed,failed:row.failed}">{{status(row)}}</span><time v-if="!flat">{{date(row.added_at)}}</time></div>
            <button v-if="mayExtract&&row.failed&&row.batch_id&&row.stage!=='blocked'&&!row.active" :disabled="busy" @click="retry(row)">重试失败步骤</button>
          </div>
        </article>
      </div>
      <footer v-if="total">
        第 {{page}} / {{pages}} 页
        <button :disabled="loading||page<=1" @click="load(page-1)">上一页</button>
        <button :disabled="loading||page>=pages" @click="load(page+1)">下一页</button>
        <select aria-label="每页图片数" v-model.number="limit" @change="load(1)"><option v-for="n in [20,50,100]" :key="n" :value="n">{{n}} 张 / 页</option></select>
      </footer>
    </div>
    <dialog ref="viewer" @close="preview=undefined" @click.self="viewer?.close()">
      <template v-if="preview">
        <header><strong>{{preview.name}}</strong><button aria-label="关闭预览" @click="viewer?.close()"><X :size="18"/></button></header>
        <AssetPreview :id="preview.asset_id" :alt="preview.name" original/>
        <footer><span>{{status(preview)}}</span><button :disabled="preview.active||busy" @click="toggle(preview,!selected.has(preview.id));viewer?.close()">{{selected.has(preview.id)?'取消选择':'选择这张图片'}}</button></footer>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.manual{display:grid;gap:14px;min-width:0}
.progress{padding:12px 16px;background:var(--panel);border:1px solid var(--line);border-radius:8px;overflow-wrap:anywhere}
.progress-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.progress-head button{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 40%,var(--line))}
progress{display:block;width:100%;height:6px;margin-top:10px;accent-color:var(--accent)}
.progress p,.progress details{margin-top:7px}
.progress details{max-height:200px;overflow:auto}
.drop,.panel,dialog{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:16px;color:inherit;min-width:0}
.drop,header,footer,.modes,.toolbar,label{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.drop{border-style:dashed;gap:16px}
.drop>svg,.done,.progress,[role=status]{color:var(--accent)}
.drop.dragging,.selected{background:color-mix(in srgb,var(--accent) 9%,var(--panel));border-color:var(--accent)}
h2,h3,p{margin:0} h2{font-size:17px} h3{font-size:15px}
small,.toolbar,footer,.drop p,.progress{font-size:13px;color:var(--muted);font-weight:400}
.drop p{margin-top:4px} .drop button,.modes,header strong+button{margin-left:auto}
header{border-bottom:1px solid var(--line);padding-bottom:14px}
.toolbar{padding-top:12px}
button,select{border-radius:6px;padding:7px 10px;color:inherit;background:var(--cockpit-input);border:1px solid var(--line)}
button.primary{background:var(--accent);color:#081b16;font-weight:600}
button[aria-pressed=true],button:hover:not(:disabled){border-color:var(--accent)}
[role=alert],.failed,.remove,summary{color:var(--cockpit-danger)}
p[role]{margin-top:12px} summary{cursor:pointer}
input{accent-color:var(--accent);width:17px;height:17px;margin:0;cursor:pointer}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:14px;margin-top:15px}
.grid.flat{grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:10px}
article{min-width:0;overflow:hidden;border-radius:8px;background:var(--cockpit-input);border:1px solid var(--line)}
.picture{position:relative;aspect-ratio:1}
.open{position:absolute;inset:0;width:100%;background:transparent;border:0;cursor:zoom-in}
.open:hover:not(:disabled){background:transparent}
.picture input,.trash{position:absolute;top:9px;left:9px}
.trash{left:auto;right:8px;padding:5px;opacity:0}
article:hover .trash,.trash:focus-visible{opacity:1}
.caption{padding:10px;display:grid;gap:6px;font-size:13px}
strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.caption div{display:flex;flex-wrap:wrap;gap:4px;justify-content:space-between;color:var(--muted);font-size:12px}
.empty{text-align:center;color:var(--muted);padding:60px 0}
footer{justify-content:flex-end;margin-top:16px}
dialog{width:min(82vh,88vw);color:var(--cockpit-text)}
dialog::backdrop{background:#000a;backdrop-filter:blur(5px)}
dialog .asset-preview{margin-top:12px;aspect-ratio:auto;height:65vh}
dialog strong{max-width:85%}
</style>
