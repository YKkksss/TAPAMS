<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {UploadCloud,Shirt,Image as Picture,RefreshCw,X,RotateCcw,ArrowLeftRight,Check,ChevronDown,FolderOpen,ChartSpline,Link} from '@lucide/vue'
import type {Category,Profile,Source,EchoTikStrategy,EchoTikRun,EchoTikItem} from './model'

const source=window.pod.source
const props=defineProps<{profile:Profile}>()
const names={print:'印花素材',garment:'服装素材'}
const tabs={'':'全部',...names}
const states:Record<string,string>={queued:'排队中',uploading:'上传中',verifying:'核验中',classifying:'识别中',extracting:'提取中',ready:'已入库',duplicate:'重复，已跳过',cancelled:'已取消'}
const routes={direct:'待终审',generate:'待裂变',extract:'待提取'}
const jobs=computed(()=>(props.profile.runtime.imports||[]).filter(job=>job.kind!=='download'&&job.kind!=='compose'))
const pending=computed(()=>jobs.value.filter(j=>['queued','uploading','verifying','classifying','extracting'].includes(j.state)).length)
const failures=computed(()=>jobs.value.filter(j=>['failed','invalid'].includes(j.state)).length)
const enabled=computed(()=>props.profile.permissions.includes('createSource'))
const rows=ref<Source[]>([]), selected=ref<Source[]>([]), filter=ref<Category|''>('')
const day=ref(''),batch=ref('')
const cursor=ref(''), message=ref(''), error=ref(''), large=ref('')
const loading=ref(false), saving=ref(false)
const thumbs=ref<Record<string,string>>({})
const extracted=ref<{status:string;images:{data_url:string;status:string;group_key:string|null}[]}|null>(null)
const dialog=ref<HTMLDialogElement>(), detail=ref<Source>()
const collectionItems=ref<EchoTikItem[]>([]), collectionStrategies=ref<EchoTikStrategy[]>([]), collectionRun=ref<EchoTikRun>(), collectionBusy=ref(false), collectionError=ref('')
const collectionDialog=ref<HTMLDialogElement>(), collectionDetail=ref<EchoTikItem>()
const mode=ref('front'), generate=ref(false), count=ref(5)
const canPair=computed(()=>selected.value.length===2 && selected.value[0].category===selected.value[1].category)
const onlyPrint=computed(()=>selected.value.every(s=>s.category==='print'))
const full=computed(()=>rows.value.length>0 && rows.value.slice(0,100).every(checked))
const checked=(s:Source)=>selected.value.some(item=>item.id===s.id)
const queue=ref<HTMLDetailsElement>()
let serial=0,previewID=0,timer:ReturnType<typeof setTimeout>|undefined,collectionTimer:ReturnType<typeof setTimeout>|undefined
let disposed=false
const describe=(e:string)=>({conflict:'素材已经变更，请刷新后重新选择。',input:'请检查素材分类、正背配对和数量。',denied:'当前服务尚未开放选品中心。',COMPLIANCE_BLOCKED:'合规检查未通过，不能批准印花。',COMPLIANCE_CONFLICT:'该印花版本已经审核，不能重复操作。',COMPLIANCE_INVALID:'审核参数无效，驳回必须填写理由。',DESIGN_CONFLICT:'印花资产未准备好，请稍后重试。'}[e]||'暂时无法读取或保存素材，请稍后重试。')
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
onMounted(()=>{void load();void loadCollection()})
onUnmounted(()=>{disposed=true;clearTimeout(timer);clearTimeout(collectionTimer)})
async function loadCollection(){
  const strategies=await window.pod.echotik('strategies')
  if(strategies.ok) collectionStrategies.value=strategies.value as EchoTikStrategy[]
  const items=await window.pod.echotik('items',{limit:100,offset:0})
  if(items.ok) collectionItems.value=(items.value as {items:EchoTikItem[]}).items
}
async function startCollection(){
  const latest=await window.pod.echotik('strategies')
  if(latest.ok) collectionStrategies.value=latest.value as EchoTikStrategy[]
  const strategy=collectionStrategies.value.find(item=>item.enabled)||collectionStrategies.value[0]
  if(!strategy||collectionBusy.value){if(!strategy)collectionError.value='请先在设置中配置选品策略。';return}
  collectionBusy.value=true;collectionError.value=''
  const created=await window.pod.echotik('createRun',{strategy_id:strategy.id})
  if(!created.ok){collectionError.value='创建采集任务失败，请检查 EchoTik 配置。';collectionBusy.value=false;return}
  collectionRun.value=created.value as EchoTikRun
  const poll=async()=>{if(disposed)return;const result=await window.pod.echotik('getRun',{id:collectionRun.value!.id});if(result.ok){collectionRun.value=result.value as EchoTikRun;if(['succeeded','partial_failed','failed'].includes(collectionRun.value.state)){collectionBusy.value=false;await loadCollection();return}}collectionTimer=setTimeout(poll,2000)}
  void poll()
}
function openCollection(item:EchoTikItem){collectionDetail.value=item;collectionDialog.value?.showModal()}
function hideBrokenImage(event:Event){(event.currentTarget as HTMLImageElement).style.display='none'}
function displayDetail(value:unknown){return typeof value==='string'?value:JSON.stringify(value,null,2)}
function imageList(item:EchoTikItem|undefined){return Array.isArray(item?.image_urls)?item.image_urls:[]}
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
        message.value=result.value.status==='queued'
          ? '已登记 '+reply.value.changed+' 组处理意图，AI 抠图任务已提交，请在任务中心查看进度'
          : result.value.status==='succeeded'
            ? '已登记 '+reply.value.changed+' 组处理意图，AI 抠图完成，结果已进入印花中心，请到印花中心终审'
          : result.value.images.length
            ? '已登记 '+reply.value.changed+' 组处理意图，AI 抠图完成 '+result.value.images.length+' 个候选，请到印花中心终审'
            : '已登记 '+reply.value.changed+' 组处理意图，AI 抠图未得到可用候选，请调整素材后重试'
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
  <section class="sourcing">
  <section class="product-collection">
    <div class="row collection-head"><div><h2><ChartSpline/>选品商品</h2><small>按已保存的选品策略采集，卡片展示商品元数据</small></div><button class="primary" :disabled="collectionBusy" @click="startCollection"><RefreshCw/> {{collectionBusy?'采集中…':'开始采集'}}</button></div>
    <p v-if="collectionError" role="alert">{{collectionError}}</p>
    <p v-if="collectionRun" role="status">任务 {{collectionRun.state==='queued'?'排队中':collectionRun.state==='running'?'进行中':collectionRun.state==='succeeded'?'已完成':collectionRun.state==='partial_failed'?'部分失败':'失败'}} · 新增 {{collectionRun.new_count}} · 跳过 {{collectionRun.skipped_count}} · 失败 {{collectionRun.failed_count}}<template v-if="collectionRun.last_error"> · {{collectionRun.last_error}}</template></p>
    <div v-if="!collectionItems.length" class="collection-empty">暂无采集商品，请点击“开始采集”。</div>
    <div v-else class="product-grid">
      <button v-for="item in collectionItems" :key="item.id" class="product-card" @click="openCollection(item)">
        <div class="product-thumb"><img v-if="imageList(item)[0]" :src="imageList(item)[0]" alt="" referrerpolicy="no-referrer" @error="hideBrokenImage"><span v-else>暂无图片</span></div>
        <div class="product-card-body"><strong :title="item.product_name || item.product_id">{{item.product_name || item.product_id}}</strong><div class="product-meta"><span>EchoTik</span><span>{{item.region || '全球'}}</span><span>{{item.keyword}}</span></div><small>{{item.board==='hot_sale'?'热销榜':item.board==='hot_push'?'热推榜':'新品榜'}} · {{imageList(item).length?'已采集图片':'图片待下载'}}</small></div>
      </button>
    </div>
  </section>
  <div class="row channels">
    <h2><FolderOpen/>本地素材</h2>
    <small><Link/>本地素材仅用于查看、确认和处理；印花上传请前往印花中心</small>
  </div>
  <details v-show="jobs.length" ref="queue">
    <summary>上传记录 · {{jobs.length}} 张 <small>{{pending}} 处理中 · {{failures}} 失败</small><ChevronDown/></summary>
    <div class="queue">
      <div v-for="job in jobs" :key="job.key" class="row">
        <span class="name" :title="job.name">{{job.name}}</span>
        <small :class="{danger:!!job.error}">{{job.error||states[job.state]}} {{job.category?names[job.category]:''}}</small>
        <progress v-if="!job.error" :value="job.progress" max="100"/>
        <button v-if="['failed','cancelled'].includes(job.state)" title="重试" @click="source('retry',{id:job.key})"><RotateCcw/></button>
        <button v-else-if="['queued','uploading','verifying','classifying','extracting'].includes(job.state)" title="取消处理" @click="source('cancel',{id:job.key})"><X/></button>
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
  <dialog ref="collectionDialog">
    <div class="row title"><h2>商品详情</h2><button aria-label="关闭" @click="collectionDialog?.close()"><X/></button></div>
    <template v-if="collectionDetail">
      <div class="collection-detail-images"><img v-for="url in imageList(collectionDetail)" :key="url" :src="url" alt="商品图片" referrerpolicy="no-referrer" @error="hideBrokenImage"></div>
      <dl class="product-facts"><dt>商品 ID</dt><dd>{{collectionDetail.product_id}}</dd><dt>标题</dt><dd>{{collectionDetail.product_name}}</dd><dt>来源平台</dt><dd>EchoTik</dd><dt>采集地区</dt><dd>{{collectionDetail.region||'全球'}}</dd><dt>关键词</dt><dd>{{collectionDetail.keyword}}</dd><dt>榜单</dt><dd>{{collectionDetail.board==='hot_sale'?'热销榜':collectionDetail.board==='hot_push'?'热推榜':'新品榜'}} · 排名 {{collectionDetail.rank_no||'--'}}</dd><dt>状态</dt><dd>{{collectionDetail.status==='success'?(imageList(collectionDetail).length?'详情和图片已采集':'详情已采集，图片待下载'):collectionDetail.status}}</dd><template v-if="collectionDetail.last_error"><dt>失败原因</dt><dd class="review">{{collectionDetail.last_error}}</dd></template></dl>
      <details class="raw-detail"><summary>完整采集字段</summary><pre>{{displayDetail(collectionDetail.detail)}}</pre></details>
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
  </section>
</template>

<style scoped>
.sourcing {min-height:65vh}
.product-collection {border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:16px;margin-bottom:20px}
.collection-head {justify-content:space-between;gap:16px}.collection-head h2 {margin:0 0 5px}.collection-head small {color:var(--muted)}
.product-grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-top:14px;max-height:520px;overflow:auto}
.product-card {display:grid;grid-template-columns:86px 1fr;gap:12px;width:100%;min-width:0;text-align:left;color:inherit;background:var(--cockpit-input);border:1px solid var(--line);border-radius:8px;padding:10px}
.product-card:hover {border-color:var(--accent)}.product-thumb {width:86px;height:86px;border-radius:6px;background:#fff;display:grid;place-items:center;overflow:hidden;color:#87939b;font-size:12px}.product-thumb img {width:100%;height:100%;object-fit:contain}.product-card-body {display:grid;gap:6px;min-width:0}.product-card-body strong {overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}.product-card-body small {color:var(--muted)}.product-meta {display:flex;gap:6px;flex-wrap:wrap;color:var(--accent);font-size:12px}.product-meta span:not(:last-child)::after {content:' ·';color:var(--muted)}
.collection-detail-images {display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;margin-bottom:14px}.collection-detail-images img {width:100%;aspect-ratio:1;object-fit:contain;background:#fff;border-radius:5px}.product-facts {display:grid;grid-template-columns:90px 1fr;gap:8px 12px}.product-facts dt {color:var(--muted)}.product-facts dd {margin:0;overflow-wrap:anywhere}.raw-detail {margin-top:16px}.raw-detail pre {max-height:260px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px;padding:10px;font-size:12px}
.dragging {outline:2px dashed var(--accent);outline-offset:5px}
.row,label {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.channels {gap:22px;margin-bottom:20px}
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
