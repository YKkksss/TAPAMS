<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from 'vue'
import {AlertCircle,ChartSpline,Check,RefreshCw,Sparkles,X,Save,SlidersHorizontal} from '@lucide/vue'
import type {Profile,EchoTikStrategy,EchoTikRun,EchoTikItem} from './model'

const props=defineProps<{profile:Profile}>()

type ViewMode='cards'|'flat'
type SelectedImage={key:string;item_id:string;image_url:string;product_name:string;index:number}

const items=ref<EchoTikItem[]>([])
const strategies=ref<EchoTikStrategy[]>([])
const run=ref<EchoTikRun>()
const busy=ref(false)
const linkBusy=ref(false)
const linkURL=ref('')
const extracting=ref(false)
const loading=ref(false)
const error=ref('')
const message=ref('')
const viewMode=ref<ViewMode>('cards')
const selectedImages=ref<SelectedImage[]>([])
const dimensions=ref<Record<string,string>>({})
const detail=ref<EchoTikItem>()
const detailDialog=ref<HTMLDialogElement>()
const strategy=ref<EchoTikStrategy>()
const strategyName=ref('默认选品策略')
const strategyKeywords=ref('圆领卫衣,连帽卫衣,短袖,儿童短袖')
const strategyExclude=ref('solid color,plain,basic,blank')
const strategyBoards=ref<string[]>(['hot_sale','hot_push','new_candidate'])
const strategyTarget=ref(10)
const strategyOpen=ref(false)
const strategySaving=ref(false)
const strategyFeedback=ref('')
const canSaveStrategy=computed(()=>props.profile.permissions.includes('saveEchoTikStrategy'))
const boardOptions=[['hot_sale','热销榜'],['hot_push','热推榜'],['new_candidate','新品榜']] as const
const strategyBoardLabels=computed(()=>strategyBoards.value.map(board=>boardName(board)).join('、')||'未选择榜单')
const strategyKeywordSummary=computed(()=>{
  const keywords=splitStrategy(strategyKeywords.value)
  return keywords.length>3?`${keywords.slice(0,3).join('、')} 等 ${keywords.length} 个`:keywords.join('、')||'未设置关键词'
})
const strategyExcludeSummary=computed(()=>{
  const terms=splitStrategy(strategyExclude.value)
  return terms.length?terms.join('、'):'不排除标题词'
})
let timer:ReturnType<typeof setTimeout>|undefined
let disposed=false

const selectedCount=computed(()=>selectedImages.value.length)
const imageList=(item:EchoTikItem)=>Array.isArray(item.image_urls)?item.image_urls.filter(Boolean):[]
const boardName=(board:string)=>board==='hot_sale'?'热销榜':board==='hot_push'?'热推榜':board==='new_candidate'?'新品榜':board==='link'?'同行链接':board||'未标注榜单'
const sourceName=(item:EchoTikItem)=>item.board==='link'?'TikTok 同行链接':'EchoTik'
const itemStatus=(item:EchoTikItem)=>item.status==='success'
  ? (imageList(item).length?'详情和图片已采集':'详情已采集，图片待下载')
  : item.status==='failed'?'采集失败':item.status
const imageKey=(item:EchoTikItem,index:number)=>`${item.id}:${index}`
const isSelected=(item:EchoTikItem,index:number)=>selectedImages.value.some(image=>image.key===imageKey(item,index))
const selectedForDetail=computed(()=>detail.value?selectedImages.value.filter(image=>image.item_id===detail.value!.id):[])
function splitStrategy(value:string){return value.split(/[,，\n]/).map(item=>item.trim()).filter(Boolean)}
function applyStrategy(value:EchoTikStrategy){
  strategy.value=value
  strategyName.value=value.name||'默认选品策略'
  strategyKeywords.value=value.config.keywords.join(',')
  strategyExclude.value=value.config.exclude_terms.join(',')
  strategyBoards.value=[...value.config.boards]
  strategyTarget.value=value.config.target_count
}
function toggleBoard(board:string){
  strategyBoards.value=strategyBoards.value.includes(board)?strategyBoards.value.filter(item=>item!==board):[...strategyBoards.value,board]
}
async function saveStrategy(){
  if(!canSaveStrategy.value||strategySaving.value)return
  const keywords=splitStrategy(strategyKeywords.value),boards=[...strategyBoards.value]
  if(!keywords.length||!boards.length||!Number.isInteger(strategyTarget.value)||strategyTarget.value<1||strategyTarget.value>100){strategyFeedback.value='请填写至少一个关键词、选择一个榜单，并将采集数量设为 1～100。';return}
  strategySaving.value=true;strategyFeedback.value=''
  const result=await window.pod.echotik('saveStrategy',{id:strategy.value?.id,name:strategyName.value.trim()||'默认选品策略',enabled:true,config:{regions:['global'],keywords,boards,target_count:strategyTarget.value,max_pages:10,skip_collected:true,exclude_terms:splitStrategy(strategyExclude.value),new_days:90}})
  if(result.ok){applyStrategy(result.value as EchoTikStrategy);strategyFeedback.value='选品策略已保存';strategyOpen.value=false}
  else strategyFeedback.value=result.error==='denied'?'当前账号没有修改选品策略的权限。':'保存选品策略失败，请检查服务连接。'
  strategySaving.value=false
}

function hideBrokenImage(event:Event){(event.currentTarget as HTMLImageElement).style.display='none'}
function rememberSize(key:string,event:Event){
  const image=event.currentTarget as HTMLImageElement
  if(image.naturalWidth>0&&image.naturalHeight>0) dimensions.value[key]=`${image.naturalWidth} × ${image.naturalHeight}`
}
function displayDetail(value:unknown){return typeof value==='string'?value:JSON.stringify(value,null,2)}
function toggleImage(item:EchoTikItem,index:number,url:string,checked:boolean){
  const key=imageKey(item,index)
  if(checked){
    if(!selectedImages.value.some(image=>image.key===key)) selectedImages.value.push({key,item_id:item.id,image_url:url,product_name:item.product_name||item.product_id,index})
  }else selectedImages.value=selectedImages.value.filter(image=>image.key!==key)
}
function openDetail(item:EchoTikItem){detail.value=item;detailDialog.value?.showModal()}
function closeDetail(){detailDialog.value?.close()}

async function loadCollection(){
  loading.value=true
  error.value=''
  const strategyResult=await window.pod.echotik('strategies')
  if(strategyResult.ok){
    strategies.value=strategyResult.value as EchoTikStrategy[]
    const current=strategies.value.find(item=>item.enabled)||strategies.value[0]
    if(current) applyStrategy(current)
  }
  const result=await window.pod.echotik('items',{limit:100,offset:0})
  if(result.ok){
    const next=(result.value as {items:EchoTikItem[]}).items
    items.value=next
    const available=new Set(next.flatMap(item=>imageList(item).map((_,index)=>imageKey(item,index))))
    selectedImages.value=selectedImages.value.filter(image=>available.has(image.key))
  }else error.value='选品数据暂时无法读取，请稍后刷新。'
  loading.value=false
}
async function startCollection(){
  if(busy.value)return
  const latest=await window.pod.echotik('strategies')
  if(latest.ok) strategies.value=latest.value as EchoTikStrategy[]
  const strategy=strategies.value.find(item=>item.enabled)||strategies.value[0]
  if(!strategy){error.value='请先在选品中心保存 EchoTik 选品策略。';return}
  busy.value=true
  error.value=''
  message.value=''
  const created=await window.pod.echotik('createRun',{strategy_id:strategy.id})
  if(!created.ok){error.value='创建采集任务失败，请检查 EchoTik 配置。';busy.value=false;return}
  run.value=created.value as EchoTikRun
  const poll=async()=>{
    if(disposed||!run.value)return
    const result=await window.pod.echotik('getRun',{id:run.value.id})
    if(result.ok){
      run.value=result.value as EchoTikRun
      if(['succeeded','partial_failed','failed'].includes(run.value.state)){
        busy.value=false
        await loadCollection()
        return
      }
    }
    timer=setTimeout(poll,2000)
  }
  void poll()
}
async function collectLink(){
  const shareURL=linkURL.value.trim()
  if(linkBusy.value)return
  if(!shareURL){error.value='请先粘贴 TikTok 商品分享链接。';return}
  linkBusy.value=true
  error.value=''
  message.value=''
  const result=await window.pod.echotik('link',{share_url:shareURL})
  if(result.ok){
    linkURL.value=''
    message.value='同行商品已采集并保存，可在下方商品卡片中查看。'
    await loadCollection()
  }else error.value=result.error==='denied'
    ? '当前账号没有同行链接采集权限。'
    : (result.detail||'同行商品采集失败，请检查链接或稍后重试。')
  linkBusy.value=false
}
async function extractSelected(images:ReadonlyArray<SelectedImage>=selectedImages.value){
  if(extracting.value||!images.length)return
  extracting.value=true
  error.value=''
  const payload={images:images.map(image=>({item_id:image.item_id,image_url:image.image_url}))}
  let result=await window.pod.echotik('extract',{...payload,allow_duplicate:false})
  if(!result.ok&&result.code==='EXTRACTION_ALREADY_SUCCEEDED'){
    const confirmed=window.confirm(result.detail||'当前商品已有成功抠取印花记录，是否再次进行抠取印花操作？')
    if(confirmed) result=await window.pod.echotik('extract',{...payload,allow_duplicate:true})
  }
  if(result.ok){
    const value=result.value as {ids?:string[];submitted?:number}
    const count=value.submitted||value.ids?.length||images.length
    message.value=`已提交 ${count} 张图片的 AI 抠图任务，请到任务中心查看进度。`
    const submitted=new Set(images.map(image=>image.key))
    selectedImages.value=selectedImages.value.filter(image=>!submitted.has(image.key))
    closeDetail()
  }else error.value=result.error==='denied'
    ? '当前账号没有提取权限。'
    : (result.detail||'AI 抠图任务提交失败，请稍后重试。')
  extracting.value=false
}
onMounted(()=>{void loadCollection()})
onUnmounted(()=>{disposed=true;clearTimeout(timer)})
</script>

<template>
  <section class="sourcing-page">
    <header class="page-head">
      <div><h1><ChartSpline/>选品中心</h1><p>按当前采集策略获取商品，并从商品图片中提取印花。</p></div>
      <div class="head-actions"><div class="link-form"><input v-model="linkURL" type="url" inputmode="url" placeholder="粘贴 TikTok 商品分享链接" aria-label="TikTok 商品分享链接" @keyup.enter="collectLink"><button class="primary" :disabled="linkBusy||busy" @click="collectLink"><RefreshCw/> {{linkBusy?'采集中…':'采集同行商品'}}</button></div><button class="primary" :disabled="busy" @click="startCollection"><RefreshCw/> {{busy?'采集中…':'开始采集'}}</button></div>
    </header>

    <section class="strategy-panel" aria-labelledby="strategy-title">
      <div class="strategy-summary">
        <div class="strategy-heading">
          <div class="strategy-icon"><SlidersHorizontal/></div>
          <div>
            <h2 id="strategy-title">采集策略</h2>
            <p>{{strategyName}} · 全球 · 每次新增 {{strategyTarget}} 条</p>
          </div>
        </div>
        <div class="strategy-chips" aria-label="当前采集策略摘要">
          <span class="strategy-chip"><strong>关键词</strong>{{strategyKeywordSummary}}</span>
          <span class="strategy-chip"><strong>榜单</strong>{{strategyBoardLabels}}</span>
          <span class="strategy-chip"><strong>排除</strong>{{strategyExcludeSummary}}</span>
        </div>
        <button class="strategy-toggle" :aria-expanded="strategyOpen" @click="strategyOpen=!strategyOpen"><SlidersHorizontal/> {{strategyOpen?'收起设置':'调整策略'}}</button>
      </div>

      <form v-if="strategyOpen" class="strategy-editor" @submit.prevent="saveStrategy">
        <div class="strategy-fields">
          <label class="strategy-field"><span>策略名称</span><input v-model="strategyName" :disabled="!canSaveStrategy" maxlength="60" placeholder="例如：全球服装趋势" /></label>
          <label class="strategy-field"><span>每次新增数量</span><input v-model.number="strategyTarget" :disabled="!canSaveStrategy" type="number" min="1" max="100" step="1" /></label>
          <label class="strategy-field strategy-field-wide"><span>采集关键词</span><input v-model="strategyKeywords" :disabled="!canSaveStrategy" placeholder="用逗号分隔，例如：短袖,连帽卫衣" /></label>
          <label class="strategy-field strategy-field-wide"><span>排除标题词</span><input v-model="strategyExclude" :disabled="!canSaveStrategy" placeholder="用逗号分隔，例如：plain,blank" /></label>
        </div>
        <div class="strategy-board-field">
          <span>采集榜单</span>
          <div class="strategy-board-options">
            <button v-for="[value,label] in boardOptions" :key="value" type="button" :disabled="!canSaveStrategy" :aria-pressed="strategyBoards.includes(value)" @click="toggleBoard(value)">{{label}}</button>
          </div>
        </div>
        <div class="strategy-toolbar">
          <small v-if="!canSaveStrategy" class="strategy-help">当前账号没有修改选品策略的权限。</small>
          <small v-else class="strategy-help">地区固定为全球；已采集商品会自动跳过，失败记录可在后续任务中重试。</small>
          <button class="primary strategy-save" type="submit" :disabled="!canSaveStrategy||strategySaving"><Save/> {{strategySaving?'保存中…':'保存策略'}}</button>
        </div>
      </form>
      <p v-if="strategyFeedback" class="strategy-feedback" :class="{error:strategyFeedback.includes('失败')||strategyFeedback.includes('权限')||strategyFeedback.includes('填写')}" role="status">{{strategyFeedback}}</p>
    </section>

    <p v-if="error" class="notice danger" role="alert"><AlertCircle/> {{error}}</p>
    <p v-if="message" class="notice success" role="status"><Check/> {{message}}</p>
    <p v-if="run" class="run-status" role="status">本次任务：{{run.state==='queued'?'排队中':run.state==='running'?'进行中':run.state==='succeeded'?'已完成':run.state==='partial_failed'?'部分失败':'失败'}} · 新增 {{run.new_count}} · 跳过 {{run.skipped_count}} · 失败 {{run.failed_count}}<span v-if="run.last_error">· {{run.last_error}}</span></p>

    <section class="selection-panel">
      <div class="section-head">
        <div><h2>选品数据 <small>{{items.length}} 条商品</small></h2><p>卡片查看商品，平铺查看商品中的全部图片。勾选图片后可批量提交 AI 抠图。</p></div>
        <div class="selection-actions">
          <div class="view-switch" aria-label="展示方式"><span>展示方式</span><button :aria-pressed="viewMode==='cards'" @click="viewMode='cards'">卡片展示</button><button :aria-pressed="viewMode==='flat'" @click="viewMode='flat'">平铺展示</button></div>
          <button class="extract-action" :disabled="!selectedCount||extracting" @click="()=>extractSelected()"><Sparkles/>提取所选图片印花<span v-if="selectedCount">（{{selectedCount}}）</span></button>
        </div>
      </div>

      <div v-if="loading" class="empty">正在加载选品数据…</div>
      <div v-else-if="!items.length" class="empty">暂无选品数据，请先在上方保存采集策略后开始采集。</div>

      <div v-else-if="viewMode==='cards'" class="product-grid">
        <article v-for="item in items" :key="item.id" class="product-card"><button class="product-open" @click="openDetail(item)"><div class="product-cover"><img v-if="imageList(item)[0]" :src="imageList(item)[0]" alt="" referrerpolicy="no-referrer" @error="hideBrokenImage"><span v-else>暂无图片</span></div><div class="card-caption"><strong :title="item.product_name||item.product_id">{{item.product_name||item.product_id}}</strong><div class="meta"><span>EchoTik</span><span>{{item.region||'全球'}}</span><span>{{item.keyword||'未标注关键词'}}</span></div><small>{{boardName(item.board)}} · {{itemStatus(item)}}</small></div></button></article>
      </div>

      <div v-else class="image-grid">
        <article v-for="item in items" :key="item.id" class="image-group"><div v-for="(url,index) in imageList(item)" :key="imageKey(item,index)" class="image-card" :class="{selected:isSelected(item,index)}"><input type="checkbox" :checked="isSelected(item,index)" :aria-label="`选择 ${item.product_name||item.product_id} 第 ${index+1} 张图片`" @change="toggleImage(item,index,url,($event.target as HTMLInputElement).checked)"><button class="image-open" @click="openDetail(item)"><div class="image-frame"><img :src="url" alt="商品图片" referrerpolicy="no-referrer" @load="rememberSize(imageKey(item,index),$event)" @error="hideBrokenImage"><span v-if="!dimensions[imageKey(item,index)]">图片加载中…</span></div><div class="image-caption"><strong :title="item.product_name||item.product_id">{{item.product_name||item.product_id}}</strong><small>{{dimensions[imageKey(item,index)]||'尺寸读取中'}} · 图片 {{index+1}}</small></div></button></div></article>
      </div>
    </section>

    <dialog ref="detailDialog" class="detail-dialog"><div class="dialog-head"><h2>商品详情</h2><button aria-label="关闭" @click="closeDetail"><X/></button></div><template v-if="detail"><div class="detail-summary"><strong>{{detail.product_name||detail.product_id}}</strong><span>EchoTik · {{detail.region||'全球'}} · {{detail.keyword||'未标注关键词'}} · {{boardName(detail.board)}}</span></div><div class="detail-images"><label v-for="(url,index) in imageList(detail)" :key="imageKey(detail,index)" class="image-choice" :class="{selected:isSelected(detail,index)}"><input type="checkbox" :checked="isSelected(detail,index)" :aria-label="`选择商品图片 ${index+1}`" @change="toggleImage(detail,index,url,($event.target as HTMLInputElement).checked)"><img :src="url" alt="商品图片" referrerpolicy="no-referrer" @load="rememberSize(imageKey(detail,index),$event)" @error="hideBrokenImage"><small>{{dimensions[imageKey(detail,index)]||'尺寸读取中'}} · 图片 {{index+1}}</small></label><p v-if="!imageList(detail).length" class="empty">该商品暂无可用图片。</p></div><dl class="facts"><dt>商品 ID</dt><dd>{{detail.product_id}}</dd><dt>来源平台</dt><dd>EchoTik</dd><dt>采集地区</dt><dd>{{detail.region||'全球'}}</dd><dt>关键词</dt><dd>{{detail.keyword||'未标注关键词'}}</dd><dt>榜单排名</dt><dd>{{boardName(detail.board)}} · {{detail.rank_no||'--'}}</dd><dt>采集状态</dt><dd>{{itemStatus(detail)}}</dd><template v-if="detail.last_error"><dt>失败原因</dt><dd class="danger-text">{{detail.last_error}}</dd></template></dl><details class="raw-detail"><summary>完整采集字段</summary><pre>{{displayDetail(detail.detail)}}</pre></details><div class="dialog-actions"><span>已选 {{selectedForDetail.length}} 张图片</span><button class="primary" :disabled="!selectedForDetail.length||extracting" @click="extractSelected(selectedForDetail)"><Sparkles/>提取印花</button></div></template></dialog>
  </section>
</template>

<style scoped>
.head-actions{display:flex;align-items:center;gap:10px;margin-left:auto;flex-wrap:wrap}.link-form{display:flex;align-items:center;gap:8px}.link-form input{width:min(290px,32vw);min-width:190px;border:1px solid var(--line);border-radius:7px;padding:9px 11px;background:var(--cockpit-input);color:inherit;font:inherit}
.sourcing-page{min-height:65vh}.page-head,.section-head,.dialog-head,.dialog-actions{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}.page-head{border-bottom:1px solid var(--line);padding-bottom:18px;margin-bottom:18px}.page-head h1,.section-head h2{display:flex;align-items:center;gap:9px;margin:0}.page-head p,.section-head p{color:var(--muted);margin:7px 0 0}.page-head button{margin-left:auto}button{font:inherit}.primary,.extract-action{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--accent);border-radius:7px;padding:9px 14px;background:var(--accent);color:var(--cockpit-bg);font-weight:650}.primary:disabled,.extract-action:disabled{opacity:.45;cursor:not-allowed}.extract-action{background:transparent;color:var(--accent)}.notice{display:flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:7px;padding:10px 12px;margin:0 0 14px}.notice.danger,.danger-text{color:var(--cockpit-danger)}.notice.success{color:var(--accent)}.run-status{color:var(--muted);font-size:13px;margin:0 0 14px}.run-status span{color:var(--cockpit-danger)}.selection-panel{border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:16px}.section-head{align-items:flex-end;border-bottom:1px solid var(--line);padding-bottom:14px}.section-head h2 small{font-size:13px;color:var(--muted);font-weight:400}.selection-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-left:auto}.view-switch{display:flex;align-items:center;gap:6px}.view-switch>span{color:var(--muted);font-size:13px;margin-right:3px}.view-switch button{border:1px solid var(--line);background:var(--cockpit-input);color:inherit;border-radius:6px;padding:7px 10px}.view-switch button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}.empty{display:grid;place-items:center;min-height:180px;color:var(--muted)}.product-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin-top:16px}.product-card,.image-card{border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input);overflow:hidden;min-width:0}.product-card:hover,.image-card.selected{border-color:var(--accent)}.product-open,.image-open{display:block;width:100%;border:0;background:transparent;color:inherit;text-align:left;padding:0;cursor:pointer}.product-cover{aspect-ratio:1;background:#fff;display:grid;place-items:center;color:var(--muted);overflow:hidden}.product-cover img{width:100%;height:100%;object-fit:contain}.card-caption{padding:10px 11px;display:grid;gap:6px}.card-caption strong,.image-caption strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta{display:flex;gap:5px;flex-wrap:wrap;color:var(--accent);font-size:12px}.meta span:not(:last-child)::after{content:' ·';color:var(--muted)}.card-caption small,.image-caption small{color:var(--muted);font-size:12px}.image-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin-top:16px}.image-group{display:contents}.image-card{position:relative}.image-card>input,.image-choice>input{position:absolute;top:9px;left:9px;z-index:2;width:18px;height:18px;accent-color:var(--accent)}.image-frame{aspect-ratio:1;background:#fff;display:grid;place-items:center;color:var(--muted);overflow:hidden}.image-frame img{width:100%;height:100%;object-fit:contain}.image-caption{display:grid;gap:5px;padding:10px 11px}.image-caption strong{font-size:13px}.detail-dialog{width:min(900px,94vw);max-height:90vh;overflow:auto;background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:8px;padding:22px}.detail-dialog::backdrop{background:#0009;backdrop-filter:blur(4px)}.dialog-head{margin-bottom:14px}.dialog-head h2{margin:0}.dialog-head button{border:0;background:transparent;color:inherit;padding:6px}.detail-summary{display:grid;gap:5px;border-bottom:1px solid var(--line);padding-bottom:12px}.detail-summary span{color:var(--muted);font-size:13px}.detail-images{display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:10px;margin:16px 0}.image-choice{position:relative;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);overflow:hidden;cursor:pointer}.image-choice.selected{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}.image-choice img{display:block;width:100%;aspect-ratio:1;object-fit:contain;background:#fff}.image-choice small{display:block;padding:7px 9px;color:var(--muted);font-size:11px}.facts{display:grid;grid-template-columns:100px 1fr;gap:8px 12px;border-top:1px solid var(--line);padding-top:14px;font-size:13px}.facts dt{color:var(--muted)}.facts dd{margin:0;overflow-wrap:anywhere}.raw-detail{margin-top:14px}.raw-detail pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px;padding:10px;font-size:12px}.dialog-actions{border-top:1px solid var(--line);padding-top:14px;margin-top:16px}.dialog-actions span{color:var(--muted);font-size:13px}@media(max-width:760px){.selection-actions{width:100%;margin-left:0}.view-switch{flex:1}.view-switch button{flex:1}.extract-action{flex:1;justify-content:center}.product-grid,.image-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.detail-dialog{padding:16px}}
.strategy-panel{border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:14px 16px;margin:0 0 14px}.strategy-summary{display:flex;align-items:center;gap:16px;flex-wrap:wrap}.strategy-heading{display:flex;align-items:center;gap:11px;min-width:220px}.strategy-heading h2{font-size:16px;margin:0}.strategy-heading p{color:var(--muted);font-size:12px;margin:4px 0 0}.strategy-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:7px;color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}.strategy-chips{display:flex;align-items:center;gap:7px;flex:1;flex-wrap:wrap}.strategy-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:999px;padding:5px 9px;color:var(--muted);font-size:12px;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.strategy-chip strong{color:inherit;font-weight:600}.strategy-toggle{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:7px;padding:8px 11px;background:var(--cockpit-input);color:inherit;white-space:nowrap;cursor:pointer}.strategy-toggle:hover{border-color:var(--accent);color:var(--accent)}.strategy-editor{border-top:1px solid var(--line);margin-top:14px;padding-top:14px}.strategy-fields{display:grid;grid-template-columns:minmax(180px,1fr) minmax(140px,180px);gap:12px}.strategy-field{display:grid;gap:6px;color:var(--muted);font-size:12px}.strategy-field-wide{grid-column:1 / -1}.strategy-field input{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:7px;padding:9px 11px;background:var(--cockpit-input);color:inherit;font:inherit}.strategy-field input:focus{outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}.strategy-field input:disabled{opacity:.55;cursor:not-allowed}.strategy-board-field{display:grid;gap:7px;margin-top:13px;color:var(--muted);font-size:12px}.strategy-board-options{display:flex;gap:8px;flex-wrap:wrap}.strategy-board-options button{border:1px solid var(--line);border-radius:7px;padding:7px 11px;background:var(--cockpit-input);color:inherit;cursor:pointer}.strategy-board-options button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}.strategy-board-options button:disabled{opacity:.55;cursor:not-allowed}.strategy-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px;flex-wrap:wrap}.strategy-help{color:var(--muted);font-size:12px}.strategy-save{margin-left:auto}.strategy-feedback{margin:11px 0 0;color:var(--accent);font-size:12px}.strategy-feedback.error{color:var(--cockpit-danger)}@media(max-width:760px){.strategy-summary{align-items:flex-start}.strategy-chips{order:3;flex-basis:100%}.strategy-toggle{margin-left:auto}.strategy-fields{grid-template-columns:1fr}.strategy-field-wide{grid-column:auto}}
</style>
