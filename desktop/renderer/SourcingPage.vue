<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from 'vue'
import {AlertCircle,ChartSpline,Check,RefreshCw,Sparkles,X,Save,SlidersHorizontal} from '@lucide/vue'
import type {Profile,EchoTikStrategy,EchoTikRun,EchoTikItem,TemuItem,MiaoshouBrowser} from './model'
import {normalizeTemuItem} from './temu-response.js'
import RemoteImagePreview from './RemoteImagePreview.vue'
import ManualSources from './ManualSources.vue'

const props=defineProps<{profile:Profile}>()

type ViewMode='cards'|'flat'
type SourceKind='echotik'|'temu'
type SelectableItem=EchoTikItem|TemuItem
type SelectedImage={key:string;item_id:string;image_url:string;product_name:string;index:number;source:SourceKind}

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
const temuDetail=ref<TemuItem>()
const detailDialog=ref<HTMLDialogElement>()
const strategy=ref<EchoTikStrategy>()
const strategyName=ref('默认选品策略')
const strategyKeywords=ref('圆领卫衣,连帽卫衣,短袖,儿童短袖')
const strategyExclude=ref('solid color,plain,basic,blank')
const strategyBoards=ref<string[]>(['hot_sale','hot_push','new_candidate'])
const strategyRegions=ref<string[]>(['global'])
const strategyTarget=ref(10)
const strategyScheduleEnabled=ref(false)
const strategyScheduleInterval=ref(60)
const strategyOpen=ref(false)
const strategySaving=ref(false)
const strategyFeedback=ref('')
const temuItems=ref<TemuItem[]>([])
const temuKeyword=ref('短袖')
const temuRegion=ref('全球')
const temuBrowserKey=ref('')
const temuBrowsers=ref<MiaoshouBrowser[]>([])
const temuBusy=ref(false)
const temuFeedback=ref('')
const temuRun=ref<{id:string;state:string}>()
const temuAutomationJob=ref<{id:string;state:string;message?:string;submitted?:number;skipped?:number;failed?:number}>()
const temuLoading=ref(false)
const pageSize=ref(20)
const echotikPage=ref(1)
const temuPage=ref(1)
const echotikTotal=ref(0)
const temuTotal=ref(0)
const sourceTab=ref<SourceKind|'manual'>('echotik')
const canSaveStrategy=computed(()=>props.profile.permissions.includes('saveEchoTikStrategy'))
const boardOptions=[['hot_sale','热销榜'],['hot_push','热推榜'],['new_candidate','新品榜']] as const
const regionOptions=[
  ['global','全球'],['US','美国'],['ID','印度尼西亚'],['TH','泰国'],['PH','菲律宾'],['MY','马来西亚'],['VN','越南'],
  ['GB','英国'],['MX','墨西哥'],['SG','新加坡'],['SA','沙特阿拉伯'],['BR','巴西'],['ES','西班牙'],['DE','德国'],
  ['FR','法国'],['JP','日本'],['IT','意大利'],['IE','爱尔兰'],['GR','希腊'],['BE','比利时'],['CZ','捷克'],
  ['PL','波兰'],['PT','葡萄牙'],['AT','奥地利'],['HU','匈牙利'],['NL','荷兰']
] as const
const strategyBoardLabels=computed(()=>strategyBoards.value.map(board=>boardName(board)).join('、')||'未选择榜单')
const strategyRegionLabels=computed(()=>strategyRegions.value.map(region=>regionOptions.find(item=>item[0]===region)?.[1]||region).join('、')||'未选择地区')
const strategyKeywordSummary=computed(()=>{
  const keywords=splitStrategy(strategyKeywords.value)
  return keywords.length>3?`${keywords.slice(0,3).join('、')} 等 ${keywords.length} 个`:keywords.join('、')||'未设置关键词'
})
const strategyExcludeSummary=computed(()=>{
  const terms=splitStrategy(strategyExclude.value)
  return terms.length?terms.join('、'):'不排除标题词'
})
let timer:ReturnType<typeof setTimeout>|undefined
let temuAutomationTimer:ReturnType<typeof setInterval>|undefined
let disposed=false

const selectedCount=computed(()=>selectedImages.value.length)
const pageSizeOptions=[20,50,100,200]
const echotikTotalPages=computed(()=>Math.max(1,Math.ceil(echotikTotal.value/pageSize.value)))
const temuTotalPages=computed(()=>Math.max(1,Math.ceil(temuTotal.value/pageSize.value)))
function temuRunState(state:string){
  if(state==='completed')return 'succeeded'
  if(state==='failed')return 'failed'
  if(state==='stopped')return 'cancelled'
  if(['waiting-verification','waiting-plugin','waiting-login','waiting-network','paused'].includes(state))return 'paused'
  return 'page_ready'
}
const imageList=(item:EchoTikItem)=>Array.isArray(item.image_urls)?item.image_urls.filter(Boolean):[]
const temuImageList=(item:TemuItem)=>Array.isArray(item.image_urls)?item.image_urls.filter(Boolean):[]
const boardName=(board:string)=>board==='hot_sale'?'热销榜':board==='hot_push'?'热推榜':board==='new_candidate'?'新品榜':board==='link'?'同行链接':board||'未标注榜单'
const sourceName=(item:EchoTikItem)=>item.board==='link'?'TikTok 同行链接':'EchoTik'
const itemStatus=(item:EchoTikItem)=>item.status==='success'
  ? (imageList(item).length?'详情和图片已采集':'详情已采集，图片待下载')
  : item.status==='failed'?'采集失败':item.status
const imageKey=(item:SelectableItem,index:number)=>`${item.id}:${index}`
const isSelected=(item:SelectableItem,index:number)=>selectedImages.value.some(image=>image.key===imageKey(item,index))
const selectedForDetail=computed(()=>detail.value?selectedImages.value.filter(image=>image.item_id===detail.value!.id):[])
const selectedForTemuDetail=computed(()=>temuDetail.value?selectedImages.value.filter(image=>image.item_id===temuDetail.value!.id):[])
function splitStrategy(value:string){return value.split(/[,，\n]/).map(item=>item.trim()).filter(Boolean)}
function applyStrategy(value:EchoTikStrategy){
  strategy.value=value
  strategyName.value=value.name||'默认选品策略'
  strategyKeywords.value=value.config.keywords.join(',')
  strategyExclude.value=value.config.exclude_terms.join(',')
  strategyBoards.value=[...value.config.boards]
  strategyRegions.value=value.config.regions?.length?[...value.config.regions]:['global']
  strategyTarget.value=value.config.target_count
  strategyScheduleEnabled.value=value.config.schedule_enabled===true
  strategyScheduleInterval.value=Number(value.config.schedule_interval_minutes)||60
}
function toggleBoard(board:string){
  strategyBoards.value=strategyBoards.value.includes(board)?strategyBoards.value.filter(item=>item!==board):[...strategyBoards.value,board]
}
function toggleRegion(region:string){
  if(region==='global'){strategyRegions.value=['global'];return}
  const next=strategyRegions.value.filter(item=>item!=='global')
  strategyRegions.value=next.includes(region)?next.filter(item=>item!==region):[...next,region]
  if(!strategyRegions.value.length)strategyRegions.value=['global']
}
function resetEchoTikSchedule(){
  // EchoTik 定时任务由服务器 Worker 执行；前端只展示策略状态，不再发起定时采集。
}
async function saveStrategy(){
  if(!canSaveStrategy.value||strategySaving.value)return
  const keywords=splitStrategy(strategyKeywords.value),boards=[...strategyBoards.value]
  if(!keywords.length||!boards.length||!Number.isInteger(strategyTarget.value)||strategyTarget.value<1||strategyTarget.value>100){strategyFeedback.value='请填写至少一个关键词、选择一个榜单，并将采集数量设为 1～100。';return}
  strategySaving.value=true;strategyFeedback.value=''
  if(!strategyRegions.value.length){strategyFeedback.value='请至少选择一个采集地区。';strategySaving.value=false;return}
  if(!Number.isInteger(strategyScheduleInterval.value)||strategyScheduleInterval.value<5||strategyScheduleInterval.value>1440){strategyFeedback.value='定时采集间隔需为 5～1440 分钟。';strategySaving.value=false;return}
  const result=await window.pod.echotik('saveStrategy',{id:strategy.value?.id,name:strategyName.value.trim()||'默认选品策略',enabled:true,config:{regions:[...strategyRegions.value],keywords,boards,target_count:strategyTarget.value,max_pages:10,skip_collected:true,exclude_terms:splitStrategy(strategyExclude.value),new_days:90,schedule_enabled:strategyScheduleEnabled.value,schedule_interval_minutes:strategyScheduleInterval.value}})
  if(result.ok){applyStrategy(result.value as EchoTikStrategy);resetEchoTikSchedule();strategyFeedback.value='选品策略已保存';strategyOpen.value=false}
  else strategyFeedback.value=result.error==='denied'?'当前账号没有修改选品策略的权限。':'保存选品策略失败，请检查服务连接。'
  strategySaving.value=false
}

function hideBrokenImage(event:Event){(event.currentTarget as HTMLImageElement).style.display='none'}
function rememberSize(key:string,event:Event){
  const image=event.currentTarget as HTMLImageElement
  if(image.naturalWidth>0&&image.naturalHeight>0) dimensions.value[key]=`${image.naturalWidth} × ${image.naturalHeight}`
}
function displayDetail(value:unknown){return typeof value==='string'?value:JSON.stringify(value,null,2)}
function itemSource(item:SelectableItem):SourceKind{return 'source_item_id' in item?'temu':'echotik'}
function itemName(item:SelectableItem){return 'title' in item?(item.title||item.source_item_id):(item.product_name||item.product_id)}
function toggleImage(item:SelectableItem,index:number,url:string,checked:boolean){
  const key=imageKey(item,index)
  if(checked){
    if(!selectedImages.value.some(image=>image.key===key)) selectedImages.value.push({key,item_id:item.id,image_url:url,product_name:itemName(item),index,source:itemSource(item)})
  }else selectedImages.value=selectedImages.value.filter(image=>image.key!==key)
}
function openDetail(item:EchoTikItem){error.value='';temuDetail.value=undefined;detail.value=item;detailDialog.value?.showModal()}
function openTemuDetail(item:TemuItem){error.value='';detail.value=undefined;temuDetail.value=item;detailDialog.value?.showModal()}
function closeDetail(){detailDialog.value?.close()}

async function loadCollection(){
  loading.value=true
  error.value=''
  const strategyResult=await window.pod.echotik('strategies')
  if(strategyResult.ok){
    strategies.value=strategyResult.value as EchoTikStrategy[]
    const current=strategies.value.find(item=>item.enabled)||strategies.value[0]
    if(current){applyStrategy(current);resetEchoTikSchedule()}
  }
  const result=await window.pod.echotik('items',{limit:pageSize.value,offset:(echotikPage.value-1)*pageSize.value})
  if(result.ok){
    const value=result.value as {items:EchoTikItem[];total?:number}
    const next=value.items||[]
    items.value=next
    echotikTotal.value=Number.isFinite(Number(value.total))?Number(value.total):next.length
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
async function extractSelected(images:ReadonlyArray<SelectedImage>=selectedImages.value, source?:SourceKind){
  if(extracting.value||!images.length)return
  extracting.value=true
  error.value=''
  try{
    const groups=new Map<SourceKind,SelectedImage[]>()
    for(const image of images){
      const key=source||image.source
      const group=groups.get(key)||[]
      group.push(image)
      groups.set(key,group)
    }
    let submittedTotal=0
    for(const [kind,group] of groups){
      const payload={images:group.map(image=>({item_id:image.item_id,image_url:image.image_url}))}
      const call=(allowDuplicate:boolean)=>kind==='temu'
        ? window.pod.temu('extract',{...payload,allow_duplicate:allowDuplicate})
        : window.pod.echotik('extract',{...payload,allow_duplicate:allowDuplicate})
      let result=await call(false)
      if(!result.ok&&result.code==='EXTRACTION_ALREADY_SUCCEEDED'){
        const confirmed=window.confirm(result.detail||'当前商品已有成功抠取印花记录，是否再次进行抠取印花操作？')
        if(!confirmed)continue
        result=await call(true)
      }
      if(!result.ok){
        error.value=result.error==='denied'?'当前账号没有提取权限。':(result.detail||'AI 抠图任务提交失败，请稍后重试。')
        return
      }
      const value=result.value as {ids?:string[];submitted?:number}
      submittedTotal+=value.submitted||value.ids?.length||group.length
      const submitted=new Set(group.map(image=>image.key))
      selectedImages.value=selectedImages.value.filter(image=>!submitted.has(image.key))
    }
    if(submittedTotal){
      message.value=`已提交 ${submittedTotal} 张图片的 AI 抠图任务，请到任务中心查看进度。`
      closeDetail()
    }
  }finally{extracting.value=false}
}
async function loadTemu(){
  temuLoading.value=true
  const browsers=await window.pod.miaoshouBrowser('list')
  if(browsers.ok){temuBrowsers.value=(browsers.value as {browsers:MiaoshouBrowser[]}).browsers||[];temuBrowserKey.value ||= temuBrowsers.value[0]?.key||''}
  const result=await window.pod.temu('items',{limit:pageSize.value,offset:(temuPage.value-1)*pageSize.value})
  if(result.ok){
    const value=result.value as {items?:unknown;total?:number}|undefined
    const raw=value?.items
    temuItems.value=(Array.isArray(raw)?raw:[]).map(item=>normalizeTemuItem(item) as TemuItem)
    temuTotal.value=Number.isFinite(Number(value?.total))?Number(value?.total):temuItems.value.length
  }else error.value=result.detail||result.error||'Temu 商品列表暂时无法读取，请稍后刷新。'
  temuLoading.value=false
}
async function changePage(source:SourceKind,page:number){
  if(source==='echotik'){
    echotikPage.value=Math.min(Math.max(page,1),echotikTotalPages.value)
    await loadCollection()
  }else{
    temuPage.value=Math.min(Math.max(page,1),temuTotalPages.value)
    await loadTemu()
  }
}
function setPageSize(value:number){
  if(!pageSizeOptions.includes(value)||value===pageSize.value)return
  pageSize.value=value
  echotikPage.value=1
  temuPage.value=1
  if(sourceTab.value==='echotik')void loadCollection()
  else void loadTemu()
}
function switchSource(source:SourceKind|'manual'){sourceTab.value=source}
async function openTemuSearch(){
  if(!temuBrowserKey.value){temuFeedback.value='请先在设置中绑定妙手浏览器。';return}
  const result=await window.pod.miaoshouBrowser('openTemu',{key:temuBrowserKey.value,keyword:temuKeyword.value})
  temuFeedback.value=result.ok?'Temu 搜索页已打开，请按商品逐个点击妙手插件采集。':temuError(result,'打开 Temu 页面失败')
}
function temuError(result: {error?: string; detail?: string; code?: string}, fallback: string): string {
  if (result.detail) return result.detail
  const messages: Record<string, string> = {
    MIAOSHOU_NOT_CONFIGURED: '妙手 AppKey 或 AppSecret 未配置，请到设置中完成配置。',
    MIAOSHOU_UNAVAILABLE: '妙手公共采集箱接口暂不可用，请检查妙手授权、签名和网络。',
    UPSTREAM_UNAVAILABLE: '读取妙手公共采集箱失败：服务器未取得外部接口结果。',
    SESSION_EXPIRED: '登录会话已过期，请重新登录后再获取公共采集箱数据。',
    FORBIDDEN: '当前账号没有读取妙手公共采集箱的权限。',
  }
  if (result.code && messages[result.code]) return messages[result.code]
  if (result.error && result.error !== 'offline') return result.error
  return `${fallback}：网络请求超时或服务器未响应，请检查服务连接后重试。`
}
async function startTemuRun(){
  if(temuBusy.value)return
  if(!temuBrowserKey.value){temuFeedback.value='请先在设置中绑定妙手浏览器。';return}
  temuBusy.value=true;temuFeedback.value='正在登记 Temu 采集任务…'
  try{
    const created=await window.pod.temu('createRun',{browser_key:temuBrowserKey.value,keyword:temuKeyword.value,region:temuRegion.value,target_count:5})
    if(!created.ok)throw new Error(created.detail||created.error||'创建 Temu 采集任务失败')
    temuRun.value=created.value as {id:string;state:string}
    const started=await window.pod.miaoshouBrowser('startTemuCollection',{key:temuBrowserKey.value,keyword:temuKeyword.value,limit:5})
    if(!started.ok)throw new Error(started.error||'无法启动 Temu 自动采集')
    temuAutomationJob.value=started.value as {id:string;state:string;message?:string}
    const updated=await window.pod.temu('updateRun',{id:temuRun.value.id,state:'page_ready',total_count:0,new_count:0,skipped_count:0,failed_count:0})
    if(updated.ok)temuRun.value=updated.value as {id:string;state:string}
    temuFeedback.value='已启动自动采集：系统会在绑定浏览器中搜索商品、点击妙手插件并等待回执。'
    if(temuAutomationTimer)clearInterval(temuAutomationTimer)
    temuAutomationTimer=setInterval(()=>{void pollTemuAutomation()},1000)
  }catch(error){temuFeedback.value=error instanceof Error?error.message:'Temu 采集任务创建失败。'}finally{temuBusy.value=false}
}
async function pollTemuAutomation(){
  const id=temuAutomationJob.value?.id
  if(!id)return
  const result=await window.pod.miaoshouBrowser('temuCollectionStatus',{id})
  if(!result.ok){temuFeedback.value=result.error||'自动采集状态读取失败。';return}
  const job=result.value as {id:string;state:string;message?:string;submitted?:number;skipped?:number;failed?:number}
  temuAutomationJob.value=job
  temuFeedback.value=job.message||'自动采集处理中…'
  if(!['completed','failed','paused','waiting-verification','waiting-plugin','waiting-login','waiting-network','stopped'].includes(job.state))return
  if(temuAutomationTimer){clearInterval(temuAutomationTimer);temuAutomationTimer=undefined}
  if(job.state==='completed'){
    temuFeedback.value='浏览器采集完成，正在自动回收妙手公共采集箱…'
    await syncTemuCollection()
  }else if(temuRun.value){
    const updated=await window.pod.temu('updateRun',{id:temuRun.value.id,state:temuRunState(job.state),total_count:Number(job.submitted||0)+Number(job.skipped||0)+Number(job.failed||0),new_count:Number(job.submitted||0),skipped_count:Number(job.skipped||0),failed_count:Number(job.failed||0),last_error:job.message||''})
    if(updated.ok)temuRun.value=updated.value as {id:string;state:string}
  }
}
async function stopTemuRun(){
  const id=temuAutomationJob.value?.id
  if(!id)return
  const result=await window.pod.miaoshouBrowser('stopTemuCollection',{id})
  if(result.ok)temuFeedback.value='已发出停止请求，当前商品处理完成后会停止。'
  else temuFeedback.value=result.error||'停止自动采集失败。'
}
async function syncTemuCollection(){
  if(temuBusy.value)return
  temuBusy.value=true;temuFeedback.value='正在只读核对妙手公共采集箱…'
  try{
    const recovered=await window.pod.temu('recover',{keyword:temuKeyword.value,region:temuRegion.value,target_count:5})
    if(!recovered.ok){
      temuFeedback.value=temuError(recovered,'获取公共采集箱数据失败')
      return
    }
    const summary=recovered.value as {new_count?:number;skipped_count?:number;failed_count?:number;total_scanned?:number}
    const saved=Number(summary.new_count||0), skipped=Number(summary.skipped_count||0), total=Number(summary.total_scanned||0)
    if(temuRun.value){
      const state=saved?'succeeded':(Number(summary.failed_count||0)>0?'partial_failed':'collection_box_timeout')
      const updated=await window.pod.temu('updateRun',{id:temuRun.value.id,state,total_count:total,new_count:saved,skipped_count:skipped,failed_count:Number(summary.failed_count||0)})
      if(updated.ok)temuRun.value=updated.value as {id:string;state:string}
    }
    await loadTemu();temuFeedback.value=`已从公共采集箱核对 ${saved} 条新增商品，跳过 ${skipped} 条已采集记录（只读）。`
  }catch(error){temuFeedback.value=error instanceof Error?error.message:'获取公共采集箱数据失败。'}finally{temuBusy.value=false}
}
onMounted(()=>{void loadCollection();void loadTemu()})
onUnmounted(()=>{disposed=true;clearTimeout(timer);if(temuAutomationTimer)clearInterval(temuAutomationTimer)})
</script>

<template>
  <section class="sourcing-page">
    <header class="page-head">
      <div><h1><ChartSpline/>选品中心</h1><p>{{sourceTab==='manual'?'上传服装参考图，提取印花或自动生成裂变款。':'按当前采集策略获取商品，并从商品图片中提取印花。'}}</p></div>
      <div v-if="sourceTab==='echotik'" class="head-actions"><div class="link-form"><input v-model="linkURL" type="url" inputmode="url" placeholder="粘贴 TikTok 商品分享链接" aria-label="TikTok 商品分享链接" @keyup.enter="collectLink"><button class="primary" :disabled="linkBusy||busy" @click="collectLink"><RefreshCw/> {{linkBusy?'采集中…':'采集同行商品'}}</button></div><button class="primary" :disabled="busy" @click="startCollection"><RefreshCw/> {{busy?'采集中…':'开始采集'}}</button></div>
    </header>
    <div class="source-switcher" role="tablist" aria-label="采集来源">
      <button type="button" role="tab" :aria-selected="sourceTab==='echotik'" :class="{active:sourceTab==='echotik'}" @click="switchSource('echotik')">EchoTik 趋势采集</button>
      <button type="button" role="tab" :aria-selected="sourceTab==='temu'" :class="{active:sourceTab==='temu'}" @click="switchSource('temu')">Temu 妙手采集</button>
      <button type="button" role="tab" :aria-selected="sourceTab==='manual'" :class="{active:sourceTab==='manual'}" @click="switchSource('manual')">自主上传</button>
    </div>
    <ManualSources v-if="sourceTab==='manual'" :profile="profile"/>
    <section v-if="sourceTab==='temu'" class="temu-panel" aria-labelledby="temu-title">
      <div class="temu-panel-head"><div><h2 id="temu-title">Temu 妙手采集</h2><p>在绑定的独立 Chrome 中自动搜索商品、点击妙手插件并等待回执；完成后由服务器只读回收公共采集箱。</p></div><span class="temu-count">{{temuTotal}} 条已入库</span></div>
      <div class="temu-controls"><label class="temu-keyword-field">关键词<input v-model="temuKeyword" placeholder="短袖、卫衣" /></label><label class="temu-browser-field">浏览器<select v-model="temuBrowserKey"><option value="">选择妙手浏览器</option><option v-for="browser in temuBrowsers" :key="browser.key" :value="browser.key">{{browser.name}}</option></select></label><div class="temu-actions"><button class="primary" :disabled="temuBusy||['starting','running'].includes(temuAutomationJob?.state||'')" @click="startTemuRun"><RefreshCw/>{{temuBusy?'启动中…':'自动采集 Temu'}}</button><button v-if="['starting','running'].includes(temuAutomationJob?.state||'')" class="temu-secondary" @click="stopTemuRun">停止自动采集</button><button class="primary" :disabled="temuBusy||['starting','running'].includes(temuAutomationJob?.state||'')" @click="syncTemuCollection"><RefreshCw/>{{temuBusy?'核对中…':'获取公共采集箱数据'}}</button><button class="temu-secondary" :disabled="temuBusy" @click="openTemuSearch"><RefreshCw/>打开 Temu</button></div></div>
      <p v-if="temuFeedback" class="temu-feedback" role="status">{{temuFeedback}}</p>
      <section class="selection-panel temu-selection-panel" aria-labelledby="temu-selection-title">
        <div class="section-head">
          <div><h2 id="temu-selection-title">Temu 选品数据 <small>{{temuTotal}} 条商品</small></h2><p>卡片查看商品，平铺查看全部商品图片。勾选图片后可批量提交 AI 抠图。</p></div>
          <div class="selection-actions">
            <div class="view-switch" aria-label="Temu 展示方式"><span>展示方式</span><button :aria-pressed="viewMode==='cards'" @click="viewMode='cards'">卡片展示</button><button :aria-pressed="viewMode==='flat'" @click="viewMode='flat'">平铺展示</button></div>
            <button class="extract-action" :disabled="!selectedCount||extracting" @click="()=>extractSelected()"><Sparkles/>{{extracting?'提交中…':'提取所选图片印花'}}<span v-if="selectedCount&&!extracting">（{{selectedCount}}）</span></button>
          </div>
        </div>
        <div v-if="temuLoading" class="empty">正在加载 Temu 选品数据…</div>
        <div v-else-if="!temuItems.length" class="empty">暂无 Temu 采集数据，请先从公共采集箱回收商品。</div>
        <div v-else-if="viewMode==='cards'" class="product-grid">
          <article v-for="item in temuItems" :key="item.id" class="product-card"><button class="product-open" @click="openTemuDetail(item)"><div class="product-cover"><RemoteImagePreview v-if="temuImageList(item).length" source="temu" :item-id="item.id" :index="0" :alt="item.title||'Temu 商品图片'"/><span v-else>暂无图片</span></div><div class="card-caption"><strong :title="item.title">{{item.title||'未命名 Temu 商品'}}</strong><div class="meta"><span>Temu</span><span>妙手插件</span><span>{{item.region||'全球'}}</span></div><small>ID：{{item.source_item_id}}</small><small>图片 {{temuImageList(item).length}} 张 · {{item.status==='completed'?'已完成':item.status}}</small></div></button></article>
        </div>
        <div v-else class="image-grid">
          <article v-for="item in temuItems" :key="item.id" class="image-group"><div v-for="(url,index) in temuImageList(item)" :key="imageKey(item,index)" class="image-card" :class="{selected:isSelected(item,index)}"><input type="checkbox" :checked="isSelected(item,index)" :aria-label="`选择 ${item.title||item.source_item_id} 第 ${index+1} 张图片`" @change="toggleImage(item,index,url,($event.target as HTMLInputElement).checked)"><button class="image-open" @click="openTemuDetail(item)"><div class="image-frame"><RemoteImagePreview source="temu" :item-id="item.id" :index="index" alt="Temu 商品图片"/></div><div class="image-caption"><strong :title="item.title">{{item.title||item.source_item_id}}</strong><small>{{dimensions[imageKey(item,index)]||'缩略图'}} · 图片 {{index+1}}</small></div></button></div></article>
        </div>
        <div v-if="temuTotal" class="source-pagination" aria-label="Temu 选品分页"><span>共 {{temuTotal}} 条 · 第 {{temuPage}} / {{temuTotalPages}} 页</span><div class="pagination-buttons"><button type="button" :disabled="temuPage<=1||temuLoading" @click="changePage('temu',temuPage-1)">上一页</button><button type="button" :disabled="temuPage>=temuTotalPages||temuLoading" @click="changePage('temu',temuPage+1)">下一页</button></div><label>每页<select :value="pageSize" @change="setPageSize(Number(($event.target as HTMLSelectElement).value))"><option v-for="size in pageSizeOptions" :key="size" :value="size">{{size}}</option></select>条</label></div>
      </section>
    </section>

    <section v-if="sourceTab==='echotik'" class="strategy-panel" aria-labelledby="strategy-title">
      <div class="strategy-summary">
        <div class="strategy-heading">
          <div class="strategy-icon"><SlidersHorizontal/></div>
          <div>
            <h2 id="strategy-title">采集策略</h2>
            <p>{{strategyName}} · {{strategyRegionLabels}} · 每次新增 {{strategyTarget}} 条<span v-if="strategyScheduleEnabled"> · 每 {{strategyScheduleInterval }} 分钟自动采集</span></p>
          </div>
        </div>
        <div class="strategy-chips" aria-label="当前采集策略摘要">
          <span class="strategy-chip"><strong>关键词</strong>{{strategyKeywordSummary}}</span>
          <span class="strategy-chip"><strong>榜单</strong>{{strategyBoardLabels}}</span>
          <span class="strategy-chip"><strong>地区</strong>{{strategyRegionLabels}}</span>
          <span v-if="strategyScheduleEnabled" class="strategy-chip"><strong>定时</strong>每 {{strategyScheduleInterval }} 分钟</span>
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
        <div class="strategy-board-field region-field">
          <span>采集地区</span>
          <small class="strategy-help">选择全球时覆盖其他地区；选择多个国家时按国家分别采集并合并去重。</small>
          <div class="region-options">
            <label v-for="[value,label] in regionOptions" :key="value" class="region-option">
              <input type="checkbox" :checked="strategyRegions.includes(value)" :disabled="!canSaveStrategy" @change="toggleRegion(value)"><span>{{label}}</span>
            </label>
          </div>
        </div>
        <div class="schedule-field">
          <span>定时采集间隔</span>
          <div class="schedule-control">
            <input v-model.number="strategyScheduleInterval" :disabled="!canSaveStrategy" type="number" min="5" max="1440" step="1" aria-label="定时采集间隔分钟数"><span>分钟</span>
            <label class="schedule-toggle"><input v-model="strategyScheduleEnabled" :disabled="!canSaveStrategy" type="checkbox"><span>开启定时爬取</span></label>
          </div>
        </div>
        <div class="strategy-toolbar">
          <small v-if="!canSaveStrategy" class="strategy-help">当前账号没有修改选品策略的权限。</small>
          <small v-else class="strategy-help">已采集商品会自动跳过，失败记录可在后续任务中重试；定时任务由服务器后台执行，关闭工作台后仍会继续。</small>
          <button class="primary strategy-save" type="submit" :disabled="!canSaveStrategy||strategySaving"><Save/> {{strategySaving?'保存中…':'保存策略'}}</button>
        </div>
      </form>
      <p v-if="strategyFeedback" class="strategy-feedback" :class="{error:strategyFeedback.includes('失败')||strategyFeedback.includes('权限')||strategyFeedback.includes('填写')}" role="status">{{strategyFeedback}}</p>
    </section>

    <p v-if="error&&sourceTab!=='manual'" class="notice danger" role="alert"><AlertCircle/> {{error}}</p>
    <p v-if="message&&sourceTab!=='manual'" class="notice success" role="status"><Check/> {{message}}</p>
    <p v-if="run&&sourceTab==='echotik'" class="run-status" role="status">本次任务：{{run.state==='queued'?'排队中':run.state==='running'?'进行中':run.state==='succeeded'?'已完成':run.state==='partial_failed'?'部分失败':'失败'}} · 新增 {{run.new_count}} · 跳过 {{run.skipped_count}} · 失败 {{run.failed_count}}<span v-if="run.last_error">· {{run.last_error}}</span></p>

    <section v-if="sourceTab==='echotik'" class="selection-panel">
      <div class="section-head">
        <div><h2>选品数据 <small>{{echotikTotal}} 条商品</small></h2><p>卡片查看商品，平铺查看商品中的全部图片。勾选图片后可批量提交 AI 抠图。</p></div>
        <div class="selection-actions">
          <div class="view-switch" aria-label="展示方式"><span>展示方式</span><button :aria-pressed="viewMode==='cards'" @click="viewMode='cards'">卡片展示</button><button :aria-pressed="viewMode==='flat'" @click="viewMode='flat'">平铺展示</button></div>
          <button class="extract-action" :disabled="!selectedCount||extracting" @click="()=>extractSelected()"><Sparkles/>{{extracting?'提交中…':'提取所选图片印花'}}<span v-if="selectedCount&&!extracting">（{{selectedCount}}）</span></button>
        </div>
      </div>

      <div v-if="loading" class="empty">正在加载选品数据…</div>
      <div v-else-if="!items.length" class="empty">暂无选品数据，请先在上方保存采集策略后开始采集。</div>

      <div v-else-if="viewMode==='cards'" class="product-grid">
        <article v-for="item in items" :key="item.id" class="product-card"><button class="product-open" @click="openDetail(item)"><div class="product-cover"><RemoteImagePreview v-if="imageList(item).length" source="echotik" :item-id="item.id" :index="0" :alt="item.product_name||item.product_id"/><span v-else>暂无图片</span></div><div class="card-caption"><strong :title="item.product_name||item.product_id">{{item.product_name||item.product_id}}</strong><div class="meta"><span>EchoTik</span><span>{{item.region||'全球'}}</span><span>{{item.keyword||'未标注关键词'}}</span></div><small>{{boardName(item.board)}} · {{itemStatus(item)}}</small></div></button></article>
      </div>

      <div v-else class="image-grid">
        <article v-for="item in items" :key="item.id" class="image-group"><div v-for="(url,index) in imageList(item)" :key="imageKey(item,index)" class="image-card" :class="{selected:isSelected(item,index)}"><input type="checkbox" :checked="isSelected(item,index)" :aria-label="`选择 ${item.product_name||item.product_id} 第 ${index+1} 张图片`" @change="toggleImage(item,index,url,($event.target as HTMLInputElement).checked)"><button class="image-open" @click="openDetail(item)"><div class="image-frame"><RemoteImagePreview source="echotik" :item-id="item.id" :index="index" alt="商品图片"/></div><div class="image-caption"><strong :title="item.product_name||item.product_id">{{item.product_name||item.product_id}}</strong><small>{{dimensions[imageKey(item,index)]||'缩略图'}} · 图片 {{index+1}}</small></div></button></div></article>
      </div>
      <div v-if="echotikTotal" class="source-pagination" aria-label="EchoTik 选品分页"><span>共 {{echotikTotal}} 条 · 第 {{echotikPage}} / {{echotikTotalPages}} 页</span><div class="pagination-buttons"><button type="button" :disabled="echotikPage<=1||loading" @click="changePage('echotik',echotikPage-1)">上一页</button><button type="button" :disabled="echotikPage>=echotikTotalPages||loading" @click="changePage('echotik',echotikPage+1)">下一页</button></div><label>每页<select :value="pageSize" @change="setPageSize(Number(($event.target as HTMLSelectElement).value))"><option v-for="size in pageSizeOptions" :key="size" :value="size">{{size}}</option></select>条</label></div>
    </section>

    <dialog ref="detailDialog" class="detail-dialog"><div class="dialog-head"><h2>商品详情</h2><button aria-label="关闭" @click="closeDetail"><X/></button></div><template v-if="detail"><div class="detail-summary"><strong>{{detail.product_name||detail.product_id}}</strong><span>EchoTik · {{detail.region||'全球'}} · {{detail.keyword||'未标注关键词'}} · {{boardName(detail.board)}}</span></div><div class="detail-images"><label v-for="(url,index) in imageList(detail)" :key="imageKey(detail,index)" class="image-choice" :class="{selected:isSelected(detail,index)}"><input type="checkbox" :checked="isSelected(detail,index)" :aria-label="`选择商品图片 ${index+1}`" @change="toggleImage(detail,index,url,($event.target as HTMLInputElement).checked)"><RemoteImagePreview source="echotik" :item-id="detail.id" :index="index" alt="商品图片"/><small>{{dimensions[imageKey(detail,index)]||'尺寸读取中'}} · 图片 {{index+1}}</small></label><p v-if="!imageList(detail).length" class="empty">该商品暂无可用图片。</p></div><dl class="facts"><dt>商品 ID</dt><dd>{{detail.product_id}}</dd><dt>来源平台</dt><dd>EchoTik</dd><dt>采集地区</dt><dd>{{detail.region||'全球'}}</dd><dt>关键词</dt><dd>{{detail.keyword||'未标注关键词'}}</dd><dt>榜单排名</dt><dd>{{boardName(detail.board)}} · {{detail.rank_no||'--'}}</dd><dt>采集状态</dt><dd>{{itemStatus(detail)}}</dd><template v-if="detail.last_error"><dt>失败原因</dt><dd class="danger-text">{{detail.last_error}}</dd></template></dl><details class="raw-detail"><summary>完整采集字段</summary><pre>{{displayDetail(detail.detail)}}</pre></details><p v-if="error" class="notice danger dialog-notice" role="alert"><AlertCircle/> {{error}}</p><div class="dialog-actions"><span>已选 {{selectedForDetail.length}} 张图片</span><button class="primary" :disabled="!selectedForDetail.length||extracting" @click="extractSelected(selectedForDetail,'echotik')"><Sparkles/>{{extracting?'提交中…':'提取印花'}}</button></div></template><template v-else-if="temuDetail"><div class="detail-summary"><strong>{{temuDetail.title||'未命名 Temu 商品'}}</strong><span>Temu · 妙手插件 · {{temuDetail.region||'全球'}} · {{temuDetail.keyword||'未标注关键词'}}</span></div><div class="detail-images"><label v-for="(url,index) in temuImageList(temuDetail)" :key="`${temuDetail.id}:${index}`" class="image-choice" :class="{selected:isSelected(temuDetail,index)}"><input type="checkbox" :checked="isSelected(temuDetail,index)" :aria-label="`选择 Temu 商品图片 ${index+1}`" @change="toggleImage(temuDetail,index,url,($event.target as HTMLInputElement).checked)"><RemoteImagePreview source="temu" :item-id="temuDetail.id" :index="index" alt="Temu 商品图片"/><small>{{dimensions[imageKey(temuDetail,index)]||'尺寸读取中'}} · 图片 {{index+1}}</small></label><p v-if="!temuImageList(temuDetail).length" class="empty">该商品暂无可用图片。</p></div><dl class="facts"><dt>商品 ID</dt><dd>{{temuDetail.source_item_id}}</dd><dt>来源平台</dt><dd>Temu</dd><dt>采集渠道</dt><dd>妙手插件</dd><dt>采集地区</dt><dd>{{temuDetail.region||'全球'}}</dd><dt>关键词</dt><dd>{{temuDetail.keyword||'未标注关键词'}}</dd><dt>采集状态</dt><dd>{{temuDetail.status==='completed'?'详情和图片已采集':temuDetail.status}}</dd><template v-if="temuDetail.source_url"><dt>来源链接</dt><dd><a :href="temuDetail.source_url" target="_blank" rel="noreferrer">打开 Temu 商品页</a></dd></template><template v-if="temuDetail.last_error"><dt>失败原因</dt><dd class="danger-text">{{temuDetail.last_error}}</dd></template></dl><details class="raw-detail"><summary>完整采集字段</summary><pre>{{displayDetail(temuDetail.detail)}}</pre></details><p v-if="error" class="notice danger dialog-notice" role="alert"><AlertCircle/> {{error}}</p><div class="dialog-actions"><span>已选 {{selectedForTemuDetail.length}} 张图片</span><button class="primary" :disabled="!selectedForTemuDetail.length||extracting" @click="extractSelected(selectedForTemuDetail,'temu')"><Sparkles/>{{extracting?'提交中…':'提取印花'}}</button></div></template></dialog>
  </section>
</template>

<style scoped>
.head-actions{display:flex;align-items:center;gap:10px;margin-left:auto;flex-wrap:wrap}.link-form{display:flex;align-items:center;gap:8px}.link-form input{width:min(290px,32vw);min-width:190px;border:1px solid var(--line);border-radius:7px;padding:9px 11px;background:var(--cockpit-input);color:inherit;font:inherit}
.sourcing-page{min-height:65vh}.page-head,.section-head,.dialog-head,.dialog-actions{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}.page-head{border-bottom:1px solid var(--line);padding-bottom:18px;margin-bottom:18px}.page-head h1,.section-head h2{display:flex;align-items:center;gap:9px;margin:0}.page-head p,.section-head p{color:var(--muted);margin:7px 0 0}.page-head button{margin-left:auto}button{font:inherit}.primary,.extract-action{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--accent);border-radius:7px;padding:9px 14px;background:var(--accent);color:var(--cockpit-bg);font-weight:650}.primary:disabled,.extract-action:disabled{opacity:.45;cursor:not-allowed}.extract-action{background:transparent;color:var(--accent)}.notice{display:flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:7px;padding:10px 12px;margin:0 0 14px}.notice.danger,.danger-text{color:var(--cockpit-danger)}.notice.success{color:var(--accent)}.run-status{color:var(--muted);font-size:13px;margin:0 0 14px}.run-status span{color:var(--cockpit-danger)}.selection-panel{border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:16px}.section-head{align-items:flex-end;border-bottom:1px solid var(--line);padding-bottom:14px}.section-head h2 small{font-size:13px;color:var(--muted);font-weight:400}.selection-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-left:auto}.view-switch{display:flex;align-items:center;gap:6px}.view-switch>span{color:var(--muted);font-size:13px;margin-right:3px}.view-switch button{border:1px solid var(--line);background:var(--cockpit-input);color:inherit;border-radius:6px;padding:7px 10px}.view-switch button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}.empty{display:grid;place-items:center;min-height:180px;color:var(--muted)}.product-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin-top:16px}.product-card,.image-card{border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input);overflow:hidden;min-width:0}.product-card:hover,.image-card.selected{border-color:var(--accent)}.product-open,.image-open{display:block;width:100%;border:0;background:transparent;color:inherit;text-align:left;padding:0;cursor:pointer}.product-cover{aspect-ratio:1;background:#fff;display:grid;place-items:center;color:var(--muted);overflow:hidden}.product-cover img{width:100%;height:100%;object-fit:contain}.card-caption{padding:10px 11px;display:grid;gap:6px}.card-caption strong,.image-caption strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta{display:flex;gap:5px;flex-wrap:wrap;color:var(--accent);font-size:12px}.meta span:not(:last-child)::after{content:' ·';color:var(--muted)}.card-caption small,.image-caption small{color:var(--muted);font-size:12px}.image-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin-top:16px}.image-group{display:contents}.image-card{position:relative}.image-card>input,.image-choice>input{position:absolute;top:9px;left:9px;z-index:2;width:18px;height:18px;accent-color:var(--accent)}.image-frame{aspect-ratio:1;background:#fff;display:grid;place-items:center;color:var(--muted);overflow:hidden}.image-frame img{width:100%;height:100%;object-fit:contain}.image-caption{display:grid;gap:5px;padding:10px 11px}.image-caption strong{font-size:13px}.detail-dialog{width:min(900px,94vw);max-height:90vh;overflow:auto;background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:8px;padding:22px}.detail-dialog::backdrop{background:#0009;backdrop-filter:blur(4px)}.dialog-head{margin-bottom:14px}.dialog-head h2{margin:0}.dialog-head button{border:0;background:transparent;color:inherit;padding:6px}.detail-summary{display:grid;gap:5px;border-bottom:1px solid var(--line);padding-bottom:12px}.detail-summary span{color:var(--muted);font-size:13px}.detail-images{display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:10px;margin:16px 0}.image-choice{position:relative;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);overflow:hidden;cursor:pointer}.image-choice.selected{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}.image-choice img{display:block;width:100%;aspect-ratio:1;object-fit:contain;background:#fff}.image-choice small{display:block;padding:7px 9px;color:var(--muted);font-size:11px}.facts{display:grid;grid-template-columns:100px 1fr;gap:8px 12px;border-top:1px solid var(--line);padding-top:14px;font-size:13px}.facts dt{color:var(--muted)}.facts dd{margin:0;overflow-wrap:anywhere}.raw-detail{margin-top:14px}.raw-detail pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px;padding:10px;font-size:12px}.dialog-actions{border-top:1px solid var(--line);padding-top:14px;margin-top:16px}.dialog-actions span{color:var(--muted);font-size:13px}@media(max-width:760px){.selection-actions{width:100%;margin-left:0}.view-switch{flex:1}.view-switch button{flex:1}.extract-action{flex:1;justify-content:center}.product-grid,.image-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.detail-dialog{padding:16px}}
.source-switcher{display:inline-flex;gap:4px;padding:4px;margin:0 0 14px;border:1px solid var(--line);border-radius:8px;background:var(--panel)}.source-switcher button{border:1px solid transparent;border-radius:6px;padding:9px 14px;background:transparent;color:var(--muted);font:inherit;cursor:pointer}.source-switcher button:hover{color:var(--accent);border-color:var(--line)}.source-switcher button.active{background:color-mix(in srgb,var(--accent) 16%,transparent);border-color:var(--accent);color:var(--accent)}.strategy-panel{border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:14px 16px;margin:0 0 14px}.strategy-summary{display:flex;align-items:center;gap:16px;flex-wrap:wrap}.strategy-heading{display:flex;align-items:center;gap:11px;min-width:220px}.strategy-heading h2{font-size:16px;margin:0}.strategy-heading p{color:var(--muted);font-size:12px;margin:4px 0 0}.strategy-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:7px;color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}.strategy-chips{display:flex;align-items:center;gap:7px;flex:1;flex-wrap:wrap}.strategy-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:999px;padding:5px 9px;color:var(--muted);font-size:12px;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.strategy-chip strong{color:inherit;font-weight:600}.strategy-toggle{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:7px;padding:8px 11px;background:var(--cockpit-input);color:inherit;white-space:nowrap;cursor:pointer}.strategy-toggle:hover{border-color:var(--accent);color:var(--accent)}.strategy-editor{border-top:1px solid var(--line);margin-top:14px;padding-top:14px}.strategy-fields{display:grid;grid-template-columns:minmax(180px,1fr) minmax(140px,180px);gap:12px}.strategy-field{display:grid;gap:6px;color:var(--muted);font-size:12px}.strategy-field-wide{grid-column:1 / -1}.strategy-field input{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:7px;padding:9px 11px;background:var(--cockpit-input);color:inherit;font:inherit}.strategy-field input:focus{outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}.strategy-field input:disabled{opacity:.55;cursor:not-allowed}.strategy-board-field{display:grid;gap:7px;margin-top:13px;color:var(--muted);font-size:12px}.strategy-board-options{display:flex;gap:8px;flex-wrap:wrap}.strategy-board-options button{border:1px solid var(--line);border-radius:7px;padding:7px 11px;background:var(--cockpit-input);color:inherit;cursor:pointer}.strategy-board-options button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}.strategy-board-options button:disabled{opacity:.55;cursor:not-allowed}.region-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:7px}.region-option{display:flex;align-items:center;gap:7px;border:1px solid var(--line);border-radius:6px;padding:7px 9px;background:var(--cockpit-input);color:var(--muted);cursor:pointer}.region-option:has(input:checked){border-color:var(--accent);color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent)}.region-option input{accent-color:var(--accent);margin:0}.schedule-field{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:14px;color:var(--muted);font-size:12px}.schedule-control{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.schedule-control>input{width:110px;box-sizing:border-box;border:1px solid var(--line);border-radius:7px;padding:8px 10px;background:var(--cockpit-input);color:inherit;font:inherit}.schedule-control>input:focus{outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}.schedule-toggle{display:flex;align-items:center;gap:7px;border-left:1px solid var(--line);padding-left:14px;color:inherit;cursor:pointer}.schedule-toggle input{accent-color:var(--accent);margin:0}.strategy-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px;flex-wrap:wrap}.strategy-help{color:var(--muted);font-size:12px}.strategy-save{margin-left:auto}.strategy-feedback{margin:11px 0 0;color:var(--accent);font-size:12px}.strategy-feedback.error{color:var(--cockpit-danger)}@media(max-width:760px){.source-switcher{width:100%}.source-switcher button{flex:1}.strategy-summary{align-items:flex-start}.strategy-chips{order:3;flex-basis:100%}.strategy-toggle{margin-left:auto}.strategy-fields{grid-template-columns:1fr}.strategy-field-wide{grid-column:auto}.schedule-toggle{border-left:0;padding-left:0}.region-options{grid-template-columns:repeat(2,minmax(0,1fr))}}
.temu-panel{border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:16px;margin:0 0 14px}.temu-panel-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.temu-panel h2{font-size:16px;margin:0}.temu-panel p{margin:5px 0 0;color:var(--muted);font-size:12px}.temu-count{color:var(--accent);font-size:12px;white-space:nowrap}.temu-controls{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;margin-top:14px}.temu-controls label{display:grid;gap:5px;color:var(--muted);font-size:12px;min-width:0}.temu-keyword-field{flex:0 0 300px;width:300px}.temu-browser-field{flex:0 0 260px;width:260px}.temu-controls input,.temu-controls select{height:38px;box-sizing:border-box;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);color:inherit;padding:0 10px;font:inherit}.temu-controls input:focus,.temu-controls select:focus{outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}.temu-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto;flex-wrap:wrap}.temu-actions button{min-height:38px;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px;width:auto;min-width:0}.temu-actions .temu-secondary{height:38px;padding:0 12px;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);color:var(--muted)}.temu-actions .temu-secondary:hover{border-color:var(--accent);color:var(--accent)}.temu-feedback{color:var(--accent)!important;margin-top:10px!important}.temu-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;margin-top:14px}.temu-card{border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);overflow:hidden;min-width:0}.temu-cover{aspect-ratio:1;background:#fff;display:grid;place-items:center;color:var(--muted);overflow:hidden}.temu-cover img{width:100%;height:100%;object-fit:contain}.temu-card-body{display:grid;gap:5px;padding:10px}.temu-card-body strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.temu-card-body small{color:var(--muted);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}@media(max-width:900px){.temu-keyword-field,.temu-browser-field{flex:1 1 220px;width:auto}.temu-actions{flex-basis:100%}}@media(max-width:760px){.temu-keyword-field,.temu-browser-field{flex:1 1 100%;width:auto}.temu-actions{flex-basis:100%}.temu-actions button{flex:1;justify-content:center}.temu-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}}
.temu-open{display:block;width:100%;border:0;background:transparent;color:inherit;text-align:left;padding:0;cursor:pointer}.temu-open:hover .temu-cover{outline:2px solid color-mix(in srgb,var(--accent) 45%,transparent);outline-offset:-2px}.temu-detail-figure{margin:0}
.source-pagination{display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;margin:20px 0 4px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:12px}.source-pagination label{display:inline-flex;align-items:center;gap:6px}.source-pagination select{height:32px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:inherit;padding:0 8px;font:inherit}.pagination-buttons{display:flex;gap:8px}.pagination-buttons button{height:32px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:inherit;cursor:pointer;font:inherit}.pagination-buttons button:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}.pagination-buttons button:disabled{opacity:.45;cursor:not-allowed}
.dialog-head button{border:1px solid var(--line);background:var(--cockpit-input);border-radius:7px}
.detail-images :deep(.source-image-preview){cursor:zoom-in}
.dialog-notice{margin:14px 0 0}
</style>
