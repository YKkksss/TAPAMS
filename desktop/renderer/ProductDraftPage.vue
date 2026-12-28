<script setup lang="ts">
import {defaultShops,matrixKey,useDeliveryMatrix} from './catalog/deliveryMatrix'
import {categoryOf,forDelivery} from './catalog/delivery'
import PendingTitle from './catalog/PendingTitle.vue'
import {record,validShop,saleLookupKey,previousSales,type DraftSKU} from './catalog/tk'
import {compositionIssue,previewListing,description} from './catalog/listing'
import {usePrintTemplates} from './catalog/usePrintTemplates'
import {draftParts,productionParts} from '../workbench/print-parts.mjs'
import {productionPair,draftPictures} from '../workbench/composition-layout.mjs'
import {computed,nextTick,onMounted,onUnmounted,provide,ref,watch} from 'vue'
import {Layers,Download,RefreshCw,Image,RotateCcw,Search,Store,CheckSquare,Trash2,Ellipsis,Eye,Pencil,SlidersHorizontal,X} from '@lucide/vue'
import DraftPreview from './catalog/DraftPreview.vue'
import {draftEvents,overview,priceRange as range} from './catalog/draftOverview'
import {restoreLayers} from './catalog/compositionCanvas'
import AssetPreview from './AssetPreview.vue'
import ColorOptions from './catalog/ColorOptions.vue'
import PrintTiles from './catalog/PrintTiles.vue'
import {pendingShopDraft,useDraftChecks} from './catalog/draftChecks'
import {main,effectiveDraft,cloneDraft,normalizeDraft,productConfig,setDraftConfig,persistRevision} from './catalog/draftRevision'
import DraftStatus from './catalog/DraftStatus.vue'
import DraftEditor from './catalog/DraftEditor.vue'
import PrintStudio from './catalog/PrintStudio.vue'
import type {ProductDraft} from './catalog/page'
import {flattenMiaoshouCategoryTree,unwrapMiaoshouCategoryTree} from './catalog/category'
import type {CollectBoxItem,Design,Profile,Publication,Shop} from './model'
type Variant={color_code:string;color_label:string;size_code:string;garment_code:string}
type Style={price?:number|string;id:string;style_version_id:string;name:string;style_code:string;variants:Variant[];attributes?:Record<string,unknown>;logistics?:Record<string,unknown>}
type TemplateRegion={side?:string;placement?:Partial<Placement>;x?:number;y?:number;width?:number;height?:number;rotation_deg?:number}
export type TemplateSlot={id?:string;slot_key:string;base_asset_id:string;color_code?:string;kind?:string;processing?:'print'|'original'|'pending';side?:string;regions?:TemplateRegion[]|{placements?:TemplateRegion[]}}
export type Template={name:string;template_version_id:string;version_no:number;slots:TemplateSlot[]}
type ProductDetail={title:string;description:string;asset_ids:string[]}
type SizeChart={asset_id?:string;rows:{size:string;chest:string;length:string}[]}
type Override={originPrice?:string;price?:string;price_thb?:string;stock?:number}
import type {ShopLink} from './catalog/shopProducts'
import {editFor} from './catalog/draftShops'
export type Draft={shop_edits?:Record<string,import('./catalog/draftShops').ShopEdit>;current_template_id?:string;picture_order?:import('../workbench/composition-layout.mjs').PictureOrder;shop_product?:ShopLink;picture_layout?:{main:string[];detail:string[]};square_details?:string[];picture_types?:Record<string,string>;sku_covers?:Record<string,string>;chart_cover?:string;settings?:{category_id:string;attributes:Record<string,unknown>;package:Record<string,number>};revision?:number;weight_g?:number;cover?:string;overrides?:Record<string,Override>;id:string;style_version_id:string;template_version_id:string;version_id:string;colors:string[];print_code:string;title_th:string;description_th:string;product_detail?:ProductDetail;size_chart?:SizeChart;base:{style_code?:string;name:string;template_name:string;template_version:number;style:{logistics?:Record<string,unknown>;price:number;currency:string;weight_g:number;attributes?:Record<string,unknown>}};images:{slot_id:string;asset_id:string;kind:string;color_code:string;transform:{size_chart?:boolean;original?:boolean;placements?:{side:string}[];side:string;fallback?:boolean;adjustment?:Edit['adjust']}}[];skus:DraftSKU[]}
export type Placement={x:number;y:number;width:number;height:number;rotation_deg:number}
export type RegionAdjustment={slot_key:string;region_index?:number;side:'front'|'back';color_code?:string;placement:Placement;source?:'default'|'manual'}
export type Edit={title:string;description:string;adjust:{original:boolean;scale:number;x:number;y:number};adjustments:RegionAdjustment[]}
type Pair=Edit&{template:string;design:string;key:string;name:string;code:string}
const props=defineProps<{profile:Profile;embedded?:boolean}>()
const emit=defineEmits<{consumed:[]}>()
const checks=useDraftChecks(()=>props.profile)
const editing=ref<Draft>()
const CheckHost=checks.CheckHost
function checkFor(d:Draft){
 const result=checks.results.get(d.id)
 return result?.revision===(d.revision||1)?result:undefined
}
// 发布稿页面只负责管理已经生成的稿件，不进入印花和模板组合流程。
const history=ref(true),busy=ref(false),notice=ref(''),error=ref('')
const deleting=ref(false)
const products=ref<Style[]>([]),styleID=ref(''),templates=ref<Template[]>([]),prints=ref<Design[]>([]),drafts=ref<Draft[]>([])
const shops=ref<Shop[]>([]),publicationRows=ref<Publication[]>([]),collectBoxItems=ref<(CollectBoxItem&{verified?:boolean})[]>([]),publishDrafts=ref<Draft[]>([]),selectedDraftIDs=ref<string[]>([]),shopSearch=ref('')
const draftShopSelections=ref<Record<string,string[]>>({})
const search=ref(''),draftFilter=ref('全部状态')
const draftPublications=(draft:Draft)=>publicationRows.value.filter(row=>row.product_id===draft.id)
const printOriginLabels:Record<string,string>={uploaded:'本地上传',generated:'AI 创作',extracted:'商品提取',ai_extraction:'商品提取'}
const printBadge=(p:Design)=>productionParts(p)?'原稿部位组合':productionPair(p)?'原稿双面组合':printOriginLabels[p.origin]||'其他来源'
const composableDesign=(design:Design):boolean=>['uploaded','generated','extracted'].includes(design.origin)
const failedImages=ref(new Set<string>()),historyMissing=ref(true)
function imageAvailability(id:string,ready:boolean){
 if(ready)failedImages.value.delete(id)
 else failedImages.value.add(id)
}
const summaries=computed(()=>drafts.value.map(d=>{
 const events=draftEvents(collectBoxItems.value.filter(r=>r.draft_id===d.id),draftPublications(d),shops.value)
 const shop=d.shop_product?shops.value.find(s=>d.shop_product?.shop===s.external_shop_id):undefined
 return overview(effectiveDraft(d),events,failedImages.value,historyMissing.value,checkFor(d),shop)
}))
const filtered=computed(()=>summaries.value.filter(({draft:d,pair:codes,events,status})=>{
 const term=search.value.trim().toLowerCase()
 if(draftFilter.value==='未投店'?events.length:draftFilter.value!=='全部状态'&&draftFilter.value!==status)return false
 return !term||[d.base.style_code,draftShop(d),d.shop_product?.name,d.shop_product?.shop,d.settings?.category_id,String(record(d.base.style.attributes?.miaoshou).cid||""),d.id,d.print_code,...draftParts(d).flatMap(p=>[p.part,p.print_code]),codes?.front,codes?.back,d.base.name,d.title_th,d.description_th,d.base.template_name].some(v=>v?.toLowerCase().includes(term))||
  d.skus.some(s=>s.sku.toLowerCase().includes(term))||events.some(e=>e.shop.toLowerCase().includes(term))
}))
function productLabel(d:Draft){
 const name=d.base.name
 const prefix=draftShop(d)+' · '
 return d.shop_product&&name.startsWith(prefix)?name.slice(prefix.length)||name:name
}
function deliverySummary(d:Draft){
 const rows=collectBoxItems.value.filter(r=>r.draft_id===d.id)
 const verified=new Set(rows.filter(r=>r.state==='created'&&r.verified).map(r=>r.shop_id))
 const pending=new Set(rows.filter(r=>r.state!=='failed'&&!verified.has(r.shop_id)).map(r=>r.shop_id))
 const failed=new Set(rows.filter(r=>r.state==='failed'&&!verified.has(r.shop_id)&&!pending.has(r.shop_id)).map(r=>r.shop_id))
 return [verified.size?'已入箱 '+verified.size+' 家':'',pending.size?'待核实 '+pending.size+' 家':'',failed.size?'失败 '+failed.size+' 家':''].filter(Boolean).join(' · ')
}
function draftShop(d:Draft){
 return d.shop_product?shops.value.find(shop=>d.shop_product?.shop===shop.external_shop_id)?.name||d.shop_product.name:'未绑定'
}
const originalDrafts=computed(()=>new Map(drafts.value.map(d=>[d.id,d])))
const matches=computed(()=>filtered.value.map(row=>originalDrafts.value.get(row.draft.id)!))
function editOriginal(d:Draft){
 const original=originalDrafts.value.get(d.id)
 if(original&&!locked(original))startEdit(original)
}
const previewID=ref(''),previewRow=computed(()=>summaries.value.find(r=>r.draft.id===previewID.value))
const previewOrder=ref<string[]>([])
const previewIndex=computed(()=>previewOrder.value.indexOf(previewID.value))
const inspectIssues=ref(false)
function showPreview(d:Draft,issues=false){
 inspectIssues.value=issues
 previewOrder.value=matches.value.map(row=>row.id)
 previewID.value=d.id
}
function positionMenu(event:MouseEvent,id:string){
 const box=(event.currentTarget as HTMLElement).getBoundingClientRect()
 const menu=document.getElementById('menu-'+id)!
 menu.style.right=Math.max(8,window.innerWidth-box.right)+'px'
 const above=box.bottom+152>window.innerHeight
 menu.style.top=above?'auto':box.bottom+4+'px'
 menu.style.bottom=above?window.innerHeight-box.top+4+'px':'auto'
}
function closeMenu(event:MouseEvent){(event.currentTarget as HTMLElement).hidePopover()}
const visibleSelected=computed(()=>matches.value.filter(d=>selectedDraftIDs.value.includes(d.id)).length)
function toggleVisible(){
 const visible=new Set(matches.value.map(d=>d.id))
 selectedDraftIDs.value=visibleSelected.value===visible.size?selectedDraftIDs.value.filter(id=>!visible.has(id)):[...new Set([...selectedDraftIDs.value,...visible])]
}
const matrix=useDeliveryMatrix(publishDrafts,shops,collectBoxItems,historyMissing)
const {cell,loading:detecting}=matrix
const onlyCompatible=ref(false)
function choosePlan(d:Draft,s:Shop,event:Event){
 matrix.choose(d,s,(event.target as HTMLSelectElement).value)
 delete exceptions.value[matrixKey(d,s)]
 assessments.value={}
}
const shopGroups=computed(()=>{
 const keyword=shopSearch.value.trim().toLowerCase()
 const visible=shops.value.filter(shop=>shop.provider==='miaoshou'&&shop.site.toUpperCase()==='TH'&&/^(tk|tiktok([ _]shop)?)$/i.test(shop.platform)&&!shop.removed&&(!onlyCompatible.value||publishDrafts.value.some(d=>compatible(d,shop)))&&(!keyword||[shop.name,shop.platform,shop.site,shop.external_shop_id].some(v=>v.toLowerCase().includes(keyword))))
 const groups=new Map<string,Shop[]>()
 for(const shop of visible){const key=platformLabel(shop.platform);(groups.get(key)||groups.set(key,[]).get(key)!).push(shop)}
 return [...groups.entries()]
})
const availableShops=computed(()=>shopGroups.value.flatMap(([,rows])=>rows))
const selectedPublishShopIDs=computed(()=>[...new Set(Object.values(draftShopSelections.value).flat())])
function compatible(d:Draft,shop:Shop){return !cell(d,shop).problem}
function eligible(id:string,shop:Shop){
 const d=publishDrafts.value.find(row=>row.id===id)
 return !!d&&compatible(d,shop)
}
const hasSelectable=computed(()=>publishDrafts.value.some(d=>availableShops.value.some(s=>compatible(d,s))))
const allVisibleMatrixSelected=computed(()=>hasSelectable.value&&publishDrafts.value.every(draft=>availableShops.value.every(shop=>!compatible(draft,shop)||isDraftShopSelected(draft.id,shop.id))))
const colors=ref<string[]>([]),art=ref<string[]>([]),sets=ref<string[]>([])
const focus=ref(''),edits=ref<Record<string,Edit>>({})
const product=computed(()=>products.value.find(p=>p.id===styleID.value))
const shopChecks=computed(()=>selectedPublishShopIDs.value.map(id=>{
 const shop=shops.value.find(item=>item.id===id)
 return {shop,ready:Boolean(shop&&validShop(shop))}
}))
const matrixTaskCount=computed(()=>Object.values(draftShopSelections.value).reduce((count,ids)=>count+ids.length,0))
const availableVariants=computed(()=>{
 const excluded=product.value?.attributes?.excluded_variants
 return (product.value?.variants||[]).filter(v=>!Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code))
})
const shades=computed(()=>Array.from(new Map(availableVariants.value.map(v=>[v.color_code,v.color_label])).entries()))
const variants=computed(()=>availableVariants.value.filter(v=>colors.value.includes(v.color_code)))
const active=computed(()=>props.profile.runtime.imports?.filter(j=>j.kind==='compose')||[])
function platformLabel(platform:string){if(/^tiktok/i.test(platform))return 'TikTok';if(/^shopee/i.test(platform))return '虾皮';if(/^pddkj/i.test(platform))return 'Temu';if(platform==='mercadolibre')return '美客多';if(platform==='ozon')return 'Ozon';if(/^shein/i.test(platform))return 'SHEIN';return platform}
const pairs=computed<Pair[]>(()=>prints.value.filter(d=>art.value.includes(d.version_id)).flatMap(d=>templates.value.filter(t=>sets.value.includes(t.template_version_id)).map(t=>{
 const key=d.version_id+':'+t.template_version_id
 const garment=product.value?.name||''
 const noun=/裤/.test(garment)?'กางเกง':/长袖/.test(garment)?'เสื้อแขนยาว':/短袖/.test(garment)?'เสื้อแขนสั้น':'เสื้อผ้า'
 const index=templates.value.indexOf(t)
 const phrase=['ลายกราฟิก','ดีไซน์ลายพิมพ์','พิมพ์ลายสไตล์โมเดิร์น'][index%3]
 const code=d.print_code||''
  return {key,code,design:d.version_id,template:t.template_version_id,name:t.name,
  ...(edits.value[key]||{title:noun+' '+phrase+' รุ่น '+product.value?.style_code+' ลาย '+code+' แบบ '+(index+1),
  description:description(product.value?.attributes||{},noun+' รุ่น '+product.value?.style_code+' ลาย '+code+' เลือกสีและขนาดตามตัวเลือกสินค้า'),
  adjust:{original:false,scale:100,x:0,y:0},adjustments:[]})}
})))
const {usage,hint,checked,included,conflicts,toggleTemplate,togglePair,toggleAll,remember}=usePrintTemplates(pairs,sets,
 ()=>prints.value.filter(p=>art.value.includes(p.version_id)).map(p=>({code:p.print_code||'',design:p.version_id})))
const composeWarning=computed(()=>compositionIssue(variants.value,included.value,product.value?.price,record(product.value?.attributes?.template_prices)))
const item=computed(()=>pairs.value.find(p=>p.key===focus.value)||pairs.value[0])
const edit=computed(()=>item.value?edits.value[item.value.key]:undefined)
const selectedDesign=computed(()=>prints.value.find(d=>d.version_id===item.value?.design))
const selectedTemplate=computed(()=>templates.value.find(t=>t.template_version_id===item.value?.template))
const colorLabels=computed(()=>new Map(shades.value))
watch(item,v=>{
 if(v&&!edits.value[v.key])edits.value[v.key]={title:v.title,description:v.description,adjust:{...v.adjust},adjustments:[]}
},{flush:'post'})
function templateSummary(template:Template):string {
 const mainCount=template.slots.filter(slot=>slot.kind==='main').length
 const skuColors=new Set(template.slots.filter(slot=>slot.kind==='sku'&&slot.color_code).map(slot=>slot.color_code))
 const sides=new Set(template.slots.flatMap(slot=>{
  const raw=Array.isArray(slot.regions)?slot.regions:slot.regions?.placements||[]
  return raw.map(region=>region?.side==='back'?'背面':'正面')
 }))
 const sideText=sides.size?[...sides].join(' / '):'未设置可印区'
 return `${mainCount} 张主图 · SKU ${skuColors.size} 色 · ${sideText}`
}
async function api<T>(op:string,params:object={}){
 const r=await window.pod.source<T>('composition',JSON.parse(JSON.stringify({op,...params})))
 if(!r.ok&&op==='preflight')throw Error('店铺核验未完成，请稍后重新核对。未触发创建。')
 if(!r.ok)throw Error('组合处理失败，请核对服务器连接、原图及权限。')
 return r.value
}
async function run(fn:()=>Promise<void>){
 if(busy.value)return
 busy.value=true;error.value=notice.value=''
 try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}
}
let chooseToken=0
async function choose(){
 const token=++chooseToken
 const selectedStyleID=styleID.value
 templates.value=[];sets.value=[];usage.value=[];edits.value={};focus.value=''
 colors.value=shades.value.map(s=>s[0])
 if(!selectedStyleID)return
 const [r,owners]=await Promise.all([
  window.pod.catalog('listTemplates',{id:selectedStyleID}),
  api<typeof usage.value>('templateUsage',{style:selectedStyleID,version:product.value?.style_version_id})
 ])
 if(token!==chooseToken||styleID.value!==selectedStyleID)return
 if(!r.ok||!Array.isArray(r.value))throw Error('无法读取商品模板')
 if(!Array.isArray(owners))throw Error('无法核对印花已用模板，请刷新重试。')
 usage.value=owners
  const materials=Array.isArray(product.value?.attributes?.product_materials)?product.value?.attributes?.product_materials as Array<Record<string,unknown>>:[]
  const modes=new Map(materials.filter(item=>typeof item.asset_id==='string').map(item=>[String(item.asset_id),item.kind==='size'?'original':item.processing==='original'||item.processing==='print'?item.processing:'pending']))
  const sides=new Map(materials.filter(item=>typeof item.asset_id==='string').map(item=>[String(item.asset_id),typeof item.side==='string'?item.side:'unknown']))
  templates.value=(r.value as Template[]).map(template=>({...template,slots:template.slots.map(slot=>({...slot,side:sides.get(slot.base_asset_id)||slot.side,processing:(modes.get(slot.base_asset_id)||slot.processing||(slot.kind==='detail'?'original':'print')) as Template['slots'][number]['processing']}))}))
 sets.value=templates.value.slice(0,1).map(t=>t.template_version_id)
}
const more=ref(false)
function checkInitial(rows:Draft[]){
 if(historyMissing.value)return
 // 只补查仍处于初版、没有手动配置和投店记录的绑定店铺稿。
 for(const d of rows){
  if((d.revision||1)!==1||!pendingShopDraft(d)||editing.value?.id===d.id||draftPublications(d).length||collectBoxItems.value.some(r=>r.draft_id===d.id))continue
  void checks.enqueue(d.id,d)
 }
}
async function loadDrafts(append=false){
 // 列表请求可能先于自动保存发出、晚于修订回执返回。不能让旧响应覆盖新版本。
 const recent=new Map<string,Draft>()
 const stop=watch(checks.saved,d=>{if(d)recent.set(d.id,d)},{flush:'sync'})
 const rows=await api<Draft[]>('list',{limit:50,offset:append?drafts.value.length:0}).finally(stop)
 const normalized=rows.map(row=>{
  const latest=recent.get(row.id)
  return latest&&(latest.revision||1)>(row.revision||1)?latest:normalizeDraft(row)
 })
 if(append)checkInitial(normalized)
 more.value=normalized.length===50
 drafts.value=append?[...new Map([...drafts.value,...normalized].map(d=>[d.id,d])).values()]:normalized
 selectedDraftIDs.value=selectedDraftIDs.value.filter(id=>drafts.value.some(d=>d.id===id))
}
async function load(){
 if(history.value){
  historyMissing.value=true
  await loadDrafts()
  const latest=new Map(drafts.value.map(d=>[d.id,d]))
  if(publishDrafts.value.length){
   const ids=new Set(publishDrafts.value.filter(d=>latest.get(d.id)?.revision!==d.revision).map(d=>d.id))
   publishDrafts.value=publishDrafts.value.filter(d=>latest.has(d.id)).map(d=>latest.get(d.id)!)
   for(const id of ids)delete draftShopSelections.value[id]
   assessments.value={}
   if(ids.size)notice.value='有 '+ids.size+' 份稿件已变化，请重新选择其店铺'
  }
  const productReply=await window.pod.catalog('listStyles',{})
  if(productReply.ok&&Array.isArray(productReply.value))products.value=productReply.value as Style[]
  const shopReply=await window.pod.shops('list',{})
  if(!shopReply.ok||!Array.isArray(shopReply.value))throw Error('无法读取店铺库')
  shops.value=shopReply.value as Shop[]
   const publicationReply=await window.pod.publications('list',{})
   if(publicationReply.ok&&Array.isArray(publicationReply.value))publicationRows.value=publicationReply.value as Publication[]
   const collectBoxReply=await window.pod.publications('collectBoxList',{})
   if(collectBoxReply.ok)collectBoxItems.value=collectRows(collectBoxReply.value)
   historyMissing.value=!publicationReply.ok||!Array.isArray(publicationReply.value)||!collectBoxReply.ok||
    !(Array.isArray(collectBoxReply.value)||Array.isArray(record(collectBoxReply.value).items))
   checkInitial(drafts.value)
   if(publishDrafts.value.length)await refreshMatrix()
  return
 }
 const r=await window.pod.catalog('listStyles',{})
 if(!r.ok||!Array.isArray(r.value))throw Error('无法读取基础商品')
 products.value=r.value as Style[]
 const a=await window.pod.source<Design[]>('designs',{state:'approved'})
 if(!a.ok)throw Error('无法读取印花')
  const approved=a.value.filter(p=>p.state==='approved'&&p.print_code&&p.review_decision==='approve')
  prints.value=approved.filter(composableDesign)
 const valid=art.value.filter(id=>prints.value.some(p=>p.version_id===id))
 if(valid.length!==art.value.length)notice.value='部分印花已不可用，已从选择中移除。'
 art.value=valid
  if(!product.value)styleID.value=products.value.length===1?products.value[0]?.id||'':''
 await choose()
}
function toggleDraftSelection(id:string){selectedDraftIDs.value=selectedDraftIDs.value.includes(id)?selectedDraftIDs.value.filter(item=>item!==id):[...selectedDraftIDs.value,id]}
function selectionKey(d:Draft){return [d.id,d.revision||1].join(':')}
const selectionStorage='draft-targets:'+props.profile.username
function readSelections():Record<string,string[]>{
 try{
  const rows=record(JSON.parse(sessionStorage.getItem(selectionStorage)||'{}'))
  return Object.fromEntries(Object.entries(rows).filter(([,v])=>Array.isArray(v)&&v.every(s=>typeof s==='string'))) as Record<string,string[]>
 }catch{return {}}
}
const remembered=ref(readSelections())
watch(draftShopSelections,value=>{
 for(const d of publishDrafts.value)if(value[d.id])remembered.value[selectionKey(d)]=value[d.id]
 try{sessionStorage.setItem(selectionStorage,JSON.stringify(remembered.value))}catch{notice.value='已选店铺仅保留到关闭本页'}
},{flush:'sync'})
async function refreshMatrix(refresh=false,initial=false){
 const selected=publishDrafts.value
 assessments.value={}
 if(!await matrix.detect(refresh)||selected!==publishDrafts.value)return
 draftShopSelections.value=Object.fromEntries(selected.map(d=>{
  const defaults=defaultShops(d)
  const previous=initial?remembered.value[selectionKey(d)]:draftShopSelections.value[d.id]
  const ids=shops.value.filter(s=>compatible(d,s)&&(previous?previous.includes(s.id):defaults.includes(s.external_shop_id))).map(s=>s.id)
  return [d.id,ids]
 }))
}
async function openPublish(rows:Draft[]|Draft){
 const selected=Array.isArray(rows)?rows:[rows]
 if(!selected.length)return
 publishAfterCreate.value=false
 publishDrafts.value=selected
 draftShopSelections.value={}
 exceptions.value={}
 shopSearch.value=''
 onlyCompatible.value=false
 await refreshMatrix(false,true)
}
const publishPanel=ref<HTMLElement>()
async function showPublish(rows:Draft[]|Draft){
 previewID.value=''
 const ready=openPublish(rows)
 await nextTick()
 publishPanel.value?.scrollIntoView({block:'start'})
 await ready
}
function toggleDraftShop(draftID:string,shopID:string){
 if(!isDraftShopSelected(draftID,shopID)&&!availableShops.value.some(s=>s.id===shopID&&eligible(draftID,s)))return
 const current=new Set(draftShopSelections.value[draftID]||[])
 if(current.has(shopID))current.delete(shopID);else current.add(shopID)
 draftShopSelections.value={...draftShopSelections.value,[draftID]:[...current]}
 assessments.value={}
}
function isDraftShopSelected(draftID:string,shopID:string){return (draftShopSelections.value[draftID]||[]).includes(shopID)}
function selectAllVisibleForDraft(draftID:string){
 const ids=availableShops.value.filter(s=>eligible(draftID,s)).map(shop=>shop.id)
 const current=new Set(draftShopSelections.value[draftID]||[])
 const all=ids.length>0&&ids.every(id=>current.has(id))
 for(const id of ids)all?current.delete(id):current.add(id)
 draftShopSelections.value={...draftShopSelections.value,[draftID]:[...current]}
 assessments.value={}
}
function toggleAllVisibleMatrixShops(){
 const all=allVisibleMatrixSelected.value
 draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(draft=>{
  const ids=availableShops.value.filter(s=>compatible(draft,s)).map(s=>s.id)
  const selected=new Set(draftShopSelections.value[draft.id]||[])
  for(const id of ids)all?selected.delete(id):selected.add(id)
  return [draft.id,[...selected]]
 }))
 assessments.value={}
}
function toggleGroup(rows:Shop[]){
 const all=publishDrafts.value.every(d=>rows.every(s=>!compatible(d,s)||isDraftShopSelected(d.id,s.id)))
 draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(draft=>{
  const ids=rows.filter(s=>compatible(draft,s)).map(s=>s.id)
  const selected=new Set(draftShopSelections.value[draft.id]||[])
  for(const id of ids)all?selected.delete(id):selected.add(id)
  return [draft.id,[...selected]]
 }))
 assessments.value={}
}
onMounted(()=>{emit('consumed');void run(load)})
function storePrice(d:Draft,price?:string){
 return d.base.style.currency==='CNY'?{price_thb:price||undefined}:{price:price||undefined}
}
const exceptions=ref<Record<string,{price?:string;stock?:string}>>({})
type Assessment={collect_only?:boolean;publish_supported?:boolean;digest?:string;reasons:string[];findings?:{code:string;path:string;message:string}[]}
const assessments=ref<Record<string,Assessment>>({})
const targets=computed(()=>publishDrafts.value.flatMap(draft=>(draftShopSelections.value[draft.id]||[]).filter(id=>shops.value.some(s=>s.id===id&&compatible(draft,s))).map(id=>{
 const shop=shops.value.find(s=>s.id===id)
 const key=[draft.id,draft.revision||1,id].join(':')
 const issues:string[]=[]
 if(!shop||!validShop(shop))issues.push('目标店已不可用')
 if(collectBoxItems.value.some(r=>r.shop_id===id&&r.draft_id===draft.id&&r.state!=='failed'))issues.push('已有记录或结果待核实')
 const others=publishDrafts.value.filter(o=>o.id!==draft.id&&isDraftShopSelected(o.id,id))
 const title=(row:Draft)=>{
  const plan=shop&&cell(row,shop).current?.plan
  return (plan&&editFor(row,plan).title_th||row.title_th).trim()
 }
 if(others.some(o=>title(o)===title(draft)))issues.push('同店标题重复')
 const codes=new Set(draft.skus.map(s=>s.sku))
 const matches=others.filter(o=>o.skus.some(s=>codes.has(s.sku)))
 const display=(d:Draft)=>JSON.stringify(draftPictures(d).filter(i=>i.kind==='main').map(i=>[i.asset_id===d.cover,i.slot_id||i.asset_id,i.color_code,i.transform]))
 if(matches.some(o=>(o.current_template_id||o.template_version_id)===(draft.current_template_id||draft.template_version_id)||display(o)===display(draft)))issues.push('同店生产码和展示图重复，请取消一份')
 else if(matches.length)issues.push('同生产码不同展示图，请核对：'+matches.map(o=>o.base.template_name).join('、'))
 const current=shop?cell(draft,shop).current:undefined
 const shared={...effectiveDraft(draft),images:draftPictures(draft)}
 const projected=current?.plan&&current.match?forDelivery(shared,current.plan,current.match):shared
 const preview=shop?previewListing(projected,shop,{...storePrice(projected,exceptions.value[key]?.price),stock:exceptions.value[key]?.stock},issues):undefined
 const amounts=Object.values(preview?.itemDetail.skuMap||{}).map(v=>Number(record(v).price))
 const min=Math.min(...amounts),max=Math.max(...amounts)
 const thb=amounts.length&&Number.isFinite(min)&&Number.isFinite(max)?'THB '+min.toFixed(2)+(min===max?'':' – '+max.toFixed(2)):''
 const imageCount=preview?.itemDetail.notes.match(/<img /g)?.length??0
 return {key,id,shop,draft,projected,plan:current?.plan,delivery:shop?matrix.selection(draft,shop):undefined,issues,preview,thb,imageCount}
})))
function changeException(key:string,field:'price'|'stock',event:Event){
 assessments.value={...assessments.value}
 exceptions.value[key]={...exceptions.value[key],[field]:(event.target as HTMLInputElement).value}
 delete assessments.value[key]
}
const reasons:Record<string,string>={DELIVERY_INVALID:'本店方案或字典已变化，请重新检测',SINGLE_CONFIG:'本店发布配置不完整',STALE_DIGEST:'预检条件已变化',RULES_STALE:'请核对类目规则',RULES_UNAVAILABLE:'暂时无法更新资料',WAREHOUSE_INVALID:'仓库不可用',BRAND_INVALID:'请核对品牌授权',SALES_INVALID:'请核对销售规格',ATTRIBUTE_INVALID:'请核对商品属性',CHART_REQUIRED:'缺少尺码图',SHOP_CONFIG:'本店配置不完整',PRICE_INVALID:'本店售价无效',STOCK_INVALID:'本店库存无效',SHOP_UNAVAILABLE:'店铺授权或启用状态已变',INVALID_TARGET:'预检目标无效',LOCAL_INVALID:'本地校验未通过',INVALID_ASSETS:'图片或 SKU 不可用',DUPLICATE:'已提交或结果待核实',DESIGN_OR_DRAFT_LOCKED:'印花或发布稿不可用',DRAFT_MISSING:'未找到稿件',STALE_REVISION:'稿件版本已变化，请刷新',TITLE_INVALID:'泰语标题不符合长度要求',DESCRIPTION_INVALID:'商品描述为空或超过长度限制',NO_SKU:'没有可售 SKU',MAIN_IMAGE_COUNT:'主图数量不符合要求',NO_DETAIL_IMAGE:'缺少详情图',MISSING_SKU_IMAGE:'缺少选色图'}
const issueGroups=computed(()=>{
 const groups=new Map<string,string[]>()
 for(const t of targets.value){
   for(const label of new Set([...t.issues,...(assessments.value[t.key]?.reasons||[]).map(c=>reasons[c]||c)])){
    const keys=groups.get(label)||[]
    keys.push(t.key);groups.set(label,keys)
   }
 }
 return Array.from(groups)
})
function revealIssue(key:string){
 const el=document.getElementById(key)
 if(el instanceof HTMLDetailsElement){el.open=true;el.scrollIntoView({block:'center'});el.querySelector('summary')?.focus()}
}
type Cell=typeof targets.value[number]
function targetPayload(t:Cell,digest?:string){
 const v=exceptions.value[t.key]||{}
 return {draft_id:t.draft.id,shop_id:t.id,revision:t.draft.revision||1,delivery:t.delivery,...storePrice(t.projected,v.price),
   stock:v.stock&&/^\d{1,8}$/.test(v.stock)?Number(v.stock):undefined,expected_digest:digest}
}
const submitting=ref(false)
const publishAfterCreate=ref(false)
const publishUnsupported=computed(()=>publishAfterCreate.value&&targets.value.some(t=>{
 const a=assessments.value[t.key]
 return a?.digest&&!a.reasons.length&&a.publish_supported!==true
}))
const submitLabel=computed(()=>publishAfterCreate.value?'创建采集箱商品并上架':'创建采集箱商品')
function applyPublishResult(id:string,result:Pick<CollectBoxItem,'published'|'publish_error'|'publish_status'|'message'>){
 const item=collectBoxItems.value.find(row=>row.id===id)
 if(item)Object.assign(item,{published:result.published,publish_error:result.publish_error,publish_status:result.publish_status,message:result.message})
}
const checking=ref('')
function targetStatus(t:Cell){
 const result=assessments.value[t.key]
 if(t.issues.length)return t.issues[0]+(t.issues.length>1?' 等 '+t.issues.length+' 项':'')
 if(result?.reasons.length)return result.findings?.[0]?.message||reasons[result.reasons[0]]||'核验未通过'
 if(result?.digest&&result.collect_only)return '服务器已核对通过'
 return result?'服务端未确认可入箱':'本地检查通过，待服务器核对'
}
const readyToCollect=computed(()=>!publishUnsupported.value&&targets.value.length>0&&targets.value.length===matrixTaskCount.value&&
 props.profile.permissions.includes('authorizeSubmission')&&targets.value.every(t=>{
  const r=assessments.value[t.key]
  return t.shop&&validShop(t.shop)&&!t.issues.length&&r?.collect_only===true&&r.digest&&!r.reasons.length
 }))
type RecordedBox=CollectBoxItem&{verified?:boolean}
function collectRows(value:unknown):RecordedBox[]{
 const rows=Array.isArray(value)?value:record(value).items
 return Array.isArray(rows)?rows:[]
}
let closed=false
onUnmounted(()=>{closed=true})
type CollectTarget=ReturnType<typeof targetPayload>
const collectGroups=computed(()=>{
 const groups=new Map<string,Cell[]>()
 for(const t of targets.value){
  const rows=groups.get(t.draft.id)||[]
  rows.push(t)
  groups.set(t.draft.id,rows)
 }
 return [...groups.values()]
})
// 超时后只读各店新增的回执。所有店必须对应同一条妙手详情，不能拿首店结果代替整组。
async function collectWithReceipt(rows:CollectTarget[],publish:boolean){
 const known=new Map(collectBoxItems.value.map(r=>[r.id,r]))
 const deadline=Date.now()+205000+5000*(rows.length-1)
 const ids=new Set(rows.map(t=>t.shop_id))
 const first=rows[0]
 try{
  const scope=rows.length===1?{target:first}:{targets:rows}
  const result=await api<RecordedBox&{shop_ids?:string[]}>('collectOne',{...scope,confirm:true,...(publish?{publish:true}:{})})
  if(result.verified&&rows.length>1){
   const received=result.shop_ids||[]
   if(received.length!==ids.size||new Set(received).size!==ids.size||received.some(id=>!ids.has(id)))throw Error('回执店铺不匹配')
  }
  return result
 }catch(error){
  while(!closed&&Date.now()<deadline){
   const reply=await window.pod.publications('collectBoxList',{draft_id:first.draft_id})
   if(!reply.ok)throw error
   const matches=collectRows(reply.value).filter(row=>{
    if(row.draft_id!==first.draft_id||!ids.has(row.shop_id))return false
    const prior=known.get(row.id)
    return !prior||(prior.state==='failed'&&prior.row_version!==undefined&&row.row_version!==undefined&&row.row_version>prior.row_version)
   })
   if(matches.length!==ids.size||new Set(matches.map(r=>r.shop_id)).size!==ids.size)throw error
   if(matches.every(r=>r.state!=='submitting'&&r.publish_status!=='submitting')){
    const row=matches[0]
    if(matches.some(r=>r.detail_id!==row.detail_id||r.state!==row.state||r.verified!==row.verified||r.published!==row.published||r.publish_status!==row.publish_status))throw error
    return {...row,message:row.message||row.publish_error||row.last_error}
   }
   notice.value='正在核对原采集箱任务的图片和创建回执，请勿重复提交'
   await new Promise(resolve=>setTimeout(resolve,3000))
  }
  throw error
 }
}
async function collectSelected(){
 if(!readyToCollect.value)return
 const batch=collectGroups.value.map(group=>({
  label:group[0].draft.print_code+' · '+group.map(t=>t.shop?.name+' '+t.thb).join('、'),
  rows:group.map(t=>targetPayload(t,assessments.value[t.key].digest))
 }))
 const publish=publishAfterCreate.value
 const question='确认创建 '+batch.length+' 条妙手采集箱商品？每份发布稿创建一条，关联本次勾选的店铺。'+
  (publish?'入箱核验通过后，将立即向以下 TikTok 店铺提交正式上架申请。':'仅入箱，不上架。')
 if(!window.confirm(question+'\n'+batch.map(t=>t.label).join('\n')))return
 submitting.value=true
 assessments.value={}
 let done=0,sent=0,accepted=0
 try{
  for(const {rows,label} of batch){
   notice.value='正在创建并回读 '+(done+1)+' / '+batch.length+' · '+label
   if(closed)return
   sent++
   const r=await collectWithReceipt(rows,publish)
   if(r.state!=='created'||!r.verified||!r.detail_id||(!publish&&(r.published!==false||r.publish_status))){
    error.value=label+' · '+(r.message||'回执不完整')+(r.detail_id?' · 详情编号 '+r.detail_id:'')
    break
   }
   done++
   const submitted=new Set(rows.map(t=>t.shop_id))
   const id=rows[0].draft_id
   draftShopSelections.value[id]=(draftShopSelections.value[id]||[]).filter(shop=>!submitted.has(shop))
   if(publish){
    if(r.publish_status!=='accepted'&&!(r.publish_status==='published'&&r.published===true)){
     error.value=label+' · 已入箱 · '+(r.publish_error||r.message||'上架结果待核实')+' · 详情编号 '+r.detail_id
     break
    }
    accepted+=rows.length
   }
  }
 }catch{
  error.value=batch[Math.max(0,sent-1)].label+' · 未取得完整回执，请核对采集箱和投店记录，勿重复提交。'
 }finally{
  submitting.value=false
  publishAfterCreate.value=false
  notice.value='采集箱已创建并核验 '+done+' / '+batch.length+
   (publish?'，上架已受理 '+accepted+' 条。请在「预览 → 投店记录」查询上架结果':done===batch.length?'，未上架':'')+
   (sent<batch.length?'，已停止，另有 '+(batch.length-sent)+' 条未发送':'')
  const reply=await window.pod.publications('collectBoxList',{}).catch(()=>undefined)
  if(reply?.ok){
   collectBoxItems.value=collectRows(reply.value)
   draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(d=>[d.id,(draftShopSelections.value[d.id]||[]).filter(id=>shops.value.some(s=>s.id===id&&compatible(d,s)))]))
  }else{historyMissing.value=true;error.value+=' 创建记录刷新失败，请先核实结果。'}
 }
}
async function checkTargets(only?:string){
 try{
  await inspectTargets(only)
 }finally{
  checking.value=''
 }
}
async function inspectTargets(only?:string){
 const snapshot=targets.value
 const batch=snapshot.filter(t=>!only||t.key===only)
 const eligible=batch.filter(t=>t.shop&&validShop(t.shop))
 const prior=assessments.value
 assessments.value=only?{...prior}:{}
 const current=assessments.value
 for(const t of batch)delete current[t.key]
 for(let offset=0;offset<eligible.length;offset+=80){
  const cells=eligible.slice(offset,offset+80)
  const requests=cells.map(t=>targetPayload(t))
  const count=cells.reduce((n,t)=>n+t.draft.skus.length,0)
  checking.value='正在核对店铺、类目、仓库和 '+count+' 个 SKU，过期资料将自动更新'+(eligible.length>80?'（'+(offset+cells.length)+' / '+eligible.length+'）':'')
  const results=await api<(Assessment&{draft_id:string;shop_id:string;revision:number})[]>('preflight',{targets:requests})
  if(current!==assessments.value||targets.value!==snapshot)return
  if(!Array.isArray(results)||results.length!==cells.length)throw Error('预检未完成')
  const keys=new Set(cells.map(t=>t.key))
  for(const result of results){
   const key=[result.draft_id,result.revision,result.shop_id].join(':')
   if(!keys.delete(key)||!Array.isArray(result.reasons))throw Error('预检结果不匹配')
   current[key]=result
   const cell=cells.find(t=>t.key===key)
   if(cell?.draft.shop_product?.shop===cell?.shop?.external_shop_id&&cell?.draft.shop_product&&!exceptions.value[key])checks.recordAssessment(result)
  }
 }
 const blocked=batch.filter(t=>t.issues.length||current[t.key]?.reasons.length||!current[t.key]?.digest||!current[t.key]?.collect_only)
 notice.value=blocked.length?'已核对 '+eligible.length+' 个目标，仍有 '+blocked.length+' 个需处理，未触发创建':'服务器已核对通过 '+eligible.length+' 个目标，未触发创建'
}
function switchTab(value:boolean){
 history.value=value
 if(value)void run(load)
}
// 生成回执有时会与列表读取重叠，合并刷新，避免忙碌期间漏掉最后一份。
const refreshPending=ref(false)
watch(()=>active.value.filter(j=>j.state==='saved').length,()=>{if(history.value)refreshPending.value=true})
watch([refreshPending,busy,editing],()=>{
 if(refreshPending.value&&!busy.value&&!editing.value&&!closed){
  refreshPending.value=false
  void run(load)
 }
})
const candidates=ref<Record<string,string[]>>({}),generating=ref('')
async function draftTitles(context?:object){
 const row=editing.value
 if(!row||generating.value||!window.confirm('将发送本稿的刊登资料和印花预览图给算舟 AI，可能产生费用。继续吗？'))return
 generating.value=row.id;error.value=''
 try{
  const existing=drafts.value.filter(d=>d.id!==row.id).map(d=>d.title_th)
  const list=await api<string[]>('draftTitles',{description:row.description_th,...context,id:row.id,revision:row.revision,existing})
  if(editing.value===row)candidates.value[row.id]=list
 }catch{if(editing.value===row)error.value='未取得可用标题，已保留原稿和图片。'}
 finally{generating.value=''}
}
const submitted=ref<string[]>([])
const batchJobs=computed(()=>active.value.filter(job=>submitted.value.includes(job.key)))
const finished=computed(()=>batchJobs.value.length===submitted.value.length&&batchJobs.value.every(j=>j.state==='saved'))
async function viewBatch(){
 const ids=submitted.value
 history.value=true
 await load()
 if(ids.length===1){
  const draft=drafts.value.find(d=>d.id===ids[0])
  if(draft&&!locked(draft))startEdit(draft)
 }
 submitted.value=[]
}
watch([finished,busy],()=>{
 if(finished.value&&submitted.value.length&&!busy.value&&!history.value&&!included.value.length)void run(viewBatch)
})
function submit(){
 void run(async()=>{
  const rows=included.value
  if(!rows.length||composeWarning.value)throw Error(composeWarning.value||'请选择组合')
  if(rows.some(r=>!r.description.trim()))throw Error('请在商品库补充商品描述。')
  const output=await api<{error?:string;message?:string;missing?:string[];count:number;ids:string[]}>('create',{
   style:styleID.value,version:product.value?.style_version_id,materials:product.value?.attributes?.product_materials,
   pairs:rows,colors:colors.value,includeIds:true,adjust:rows[0].adjust,product_detail:product.value?.attributes?.product_detail,size_chart:product.value?.attributes?.size_chart})
  if(output.error==='parts')throw Error('请到组合贴图选择要使用的部位。')
  if(output.error==='templateConflict')throw Error(output.message||'同一商品的每个印花只能选一套模板。')
  if(output.error)throw Error(output.missing?.length?'缺少可印区域：'+output.missing.join('、'):'选中颜色缺少对应面别的模板图位，请调整颜色或模板。')
  notice.value='已提交 '+output.count+' 份发布稿，进度见任务中心。'
  submitted.value=output.ids||[]
  remember(rows)
 })
}
const batchPrice=ref(''),batchStock=ref<number|string>('')
function locked(d:Draft){
 if(checkFor(d)?.running)return true
 return collectBoxItems.value.some(r=>r.draft_id===d.id&&r.state!=='failed')||draftPublications(d).some(p=>p.state!=='failed')
}

// 本机只记住成功保存的稿号。跨页或重启后仍通过当前登录的接口读取并核对来源。
function salesKey(d:Draft,shop:Shop,cid:string){
 const style=String(record(d.base.style).style_id||d.base.style_code||'')
 return style&&JSON.stringify(['tapams.tk.sales.v1',shop.id,shop.external_shop_id,shop.site,cid,style])
}
provide(saleLookupKey,async(shop,cid)=>{
 const current=editing.value
 if(!current)return []
 const key=salesKey(current,shop,cid)
 if(!key)return []
 const rows=drafts.value.filter(d=>d.id!==current.id&&salesKey(d,shop,cid)===key)
 let id=''
 try{id=localStorage.getItem(key)||''}catch{ /* 禁用本地存储时仍可使用已加载的稿件。 */ }
 if(id&&id!==current.id){
  const index=rows.findIndex(d=>d.id===id)
  if(index>=0)rows.unshift(...rows.splice(index,1))
  else if(/^[a-f0-9-]{36}$/i.test(id)){
   try{
    const [row]=await api<Draft[]>('list',{id})
    if(row?.id===id&&salesKey(row,shop,cid)===key)rows.unshift(row)
   }catch{ /* 已失效或不可读的稿件不给新稿提供映射。 */ }
  }
 }
 return rows.map(row=>row.settings?.attributes||{})
})
const configDraft=ref<ProductDraft>(),categoryRows=ref<ReturnType<typeof flattenMiaoshouCategoryTree>>([])
const loadingTree=ref(false),oldTree=ref(false),treeFailure=ref('')
let treeRequest=0
async function readCategories(refresh=false){
 const run=++treeRequest
 loadingTree.value=true;treeFailure.value=''
 try{
  const result=await window.pod.miaoshouCategoryTree({site:'TH',refresh})
  if(run!==treeRequest)return
  if(!result.ok)throw Error()
  oldTree.value=record(result.value).source==='fallback'
  categoryRows.value=flattenMiaoshouCategoryTree(unwrapMiaoshouCategoryTree(result.value))
  if(!categoryRows.value.length)throw Error()
 }catch{if(run===treeRequest)treeFailure.value='类目读取失败，请刷新'}
 finally{if(run===treeRequest)loadingTree.value=false}
}
const editorGeneration=ref(0)

function configure(d:Draft){
 editorGeneration.value++
 configDraft.value=productConfig(d)
 void readCategories()
}
function applyConfig(){
 if(editing.value&&configDraft.value)setDraftConfig(editing.value,configDraft.value)
}

const prior=ref<Draft>(),revisionNo=ref(1)
async function lookup(d:Draft){
 const [row]=await api<Draft[]>('list',{id:d.id,revision:revisionNo.value})
 if(!row||row.id!==d.id||row.revision!==revisionNo.value)throw Error('未找到这个修订')
 prior.value=normalizeDraft(row)
}
function restore(d:Draft){
 if(!prior.value||prior.value.id!==d.id)return
 if(!window.confirm('载入此版本将替换当前未保存的内容，继续吗？'))return
 const old=cloneDraft(prior.value)
 old.revision=d.revision
 startEdit(old)
 notice.value='已载入历史内容，保存后将新增修订'
}

let scrollState:{element:Element;top:number}[]=[]
function leaveEdit(){
 editing.value=undefined
 configDraft.value=undefined
 void nextTick(()=>{for(const s of scrollState)s.element.scrollTop=s.top})
}
const imageUndo=ref<Draft>()
async function replaceImage(index:number,adjust:{scale:number;x:number;y:number}){
 const row=editing.value
 if(!row)return
 const previous=row.images[index]
 const image=await api<Draft['images'][number]>('rerender',{id:row.id,revision:row.revision||1,index,adjust})
 if(editing.value!==row||!image?.asset_id||image.slot_id!==previous.slot_id||image.kind!==previous.kind||image.color_code!==previous.color_code)throw Error('图片未更新，已保留原图')
 imageUndo.value=cloneDraft(row)
 row.images[index]=image
 if(row.picture_layout)for(const key of ['main','detail'] as const)row.picture_layout[key]=row.picture_layout[key].map(id=>id===previous.asset_id?image.asset_id:id)
 row.square_details=row.square_details?.map(id=>id===previous.asset_id?image.asset_id:id)
 if(row.cover===previous.asset_id)row.cover=image.asset_id
 if(row.sku_covers?.[image.color_code]===previous.asset_id)row.sku_covers[image.color_code]=image.asset_id
 if(row.chart_cover===previous.asset_id)row.chart_cover=image.asset_id
 notice.value='已重贴当前图片，保存本稿后生效'
}
async function resetPictures(){
 const row=editing.value
 if(!row||!window.confirm('恢复本稿生成时的全部图片和顺序？保留文案、价格和规格，保存后生效。'))return
 const [first]=await api<Draft[]>('list',{id:row.id,revision:1})
 if(editing.value!==row||first?.id!==row.id||first.revision!==1)throw Error('未找到本稿初始图片，已保留当前配置')
 const original=cloneDraft(first)
 imageUndo.value=cloneDraft(row)
 row.images=original.images;row.square_details=original.square_details
 row.sku_covers=original.sku_covers;row.chart_cover=original.chart_cover;row.cover=original.cover
 delete row.picture_layout
 row.picture_order=original.picture_order
 notice.value='已恢复本稿初始图片，保存后生效'
}
function restoreImages(row:Draft){
 const last=imageUndo.value
 if(!last||last.id!==row.id)return
 row.images=last.images;row.cover=last.cover;row.sku_covers=last.sku_covers;row.chart_cover=last.chart_cover
 row.picture_order=last.picture_order;row.picture_layout=last.picture_layout;row.square_details=last.square_details
 imageUndo.value=undefined
}
function startEdit(d:Draft){
 previewID.value=''
 delete candidates.value[d.id]
 imageUndo.value=undefined;notice.value='';error.value=''
 const ancestors=[]
 let element:Element|null=document.querySelector('.compose')
 while(element){ancestors.push({element,top:element.scrollTop});element=element.parentElement}
 if(!editing.value)scrollState=ancestors
 editing.value=cloneDraft(d);publishDrafts.value=[]
 prior.value=undefined;revisionNo.value=Math.max(1,(d.revision||1)-1)
 configure(editing.value)
}
async function saveRevision(d:Draft){
 await persistRevision(d)
 if(d.settings){
  const {attributes,category_id:cid}=d.settings
  const shop=shops.value.find(s=>validShop(s)&&previousSales(attributes,s.external_shop_id,cid))
  const key=shop&&salesKey(d,shop,cid)
  if(key)try{localStorage.setItem(key,d.id)}catch{ /* 不影响已完成的发布稿保存。 */ }
 }
 for(const key of Object.keys(assessments.value))if(key.startsWith(d.id+':'))delete assessments.value[key]

 drafts.value=drafts.value.map(row=>row.id===d.id?d:row)
 publishDrafts.value=[]
}
watch(checks.saved,d=>{
 if(!d)return
 const original=originalDrafts.value.get(d.id)
 if(!original||d.revision!==(original.revision||1)+1)return
 drafts.value=drafts.value.map(row=>row.id===d.id?d:row)
 if(publishDrafts.value.some(row=>row.id===d.id)){
  publishDrafts.value=publishDrafts.value.map(row=>row.id===d.id?d:row)
  assessments.value={}
 }
},{flush:'sync'})
function unchecked(rows:Draft[]){
 return rows.filter(d=>pendingShopDraft(d)&&!locked(d))
}
async function checkGroup(rows:Draft[]){
 const children=unchecked(rows)
 if(!children.length||!window.confirm('逐店核对并保存 '+children.length+' 份未确认子稿的配置？不会创建采集箱商品或上架。'))return
 let completed=0
 for(const d of children){
  if(closed)break
  await checks.enqueue(d.id,d,true)
  if(originalDrafts.value.get(d.id)?.settings)completed++
 }
 notice.value='已保存 '+completed+' / '+children.length+' 份子稿的店铺配置，未提交采集箱。'
}
function finishEdit(mode:string,pending:string){
 applyConfig()
 const d=editing.value
 if(!d)return
 const next=matches.value.slice(matches.value.findIndex(row=>row.id===d.id)+1).find(row=>!locked(row))
 void run(async()=>{
  try{await saveRevision(d)}catch{throw Error('保存未确认，请核对价格、库存或刷新稿件版本。')}
  if(mode==='save'||(mode==='next'&&!next))leaveEdit()
  else if(mode==='shops')editing.value=undefined
  if(mode==='next'&&next)startEdit(next)
  if(mode==='shops'){
   await openPublish(d)
   const ids=record(d.settings?.attributes.miaoshou_metadata).shop_ids
   if(!d.shop_product&&!pending&&Array.isArray(ids))draftShopSelections.value={[d.id]:shops.value.filter(s=>ids.includes(s.external_shop_id)&&compatible(d,s)).map(s=>s.id)}
  }
  notice.value='已保存修订 v'+d.revision+(pending?' · 已暂存配置：'+pending:'')
 })
}
const bulkUndo=ref<Draft[]>([])
async function revertBatch(){
 if(!window.confirm('将为 '+bulkUndo.value.length+' 份发布稿新增修订以恢复原价和库存，继续吗？'))return
 for(const old of bulkUndo.value.slice()){
  const current=drafts.value.find(d=>d.id===old.id)
  if(!current||locked(current)||current.revision!==(old.revision||1)+1)continue
  try{
   await saveRevision({...old,revision:current.revision})
   bulkUndo.value=bulkUndo.value.filter(d=>d.id!==old.id)
  }catch{continue}
 }
 notice.value=bulkUndo.value.length?'部分稿件已锁定或版本变更，未覆盖':'已另存修订并恢复原价和库存'
}
function groupOf(row:Draft){
 const style=effectiveDraft(row).base.style
 const meta=record(style.attributes?.miaoshou_metadata)
 return [style.currency,meta.cid||record(style.attributes?.miaoshou).cid||'待配类目',Array.isArray(meta.optional_attributes)?[...meta.optional_attributes].sort().join(','):''].join(' / ')
}
const selectedBulk=computed(()=>drafts.value.filter(d=>selectedDraftIDs.value.includes(d.id)))
const bulkGroups=computed(()=>Array.from(new Set(selectedBulk.value.filter(d=>!locked(d)).map(groupOf))))
const bulkGroup=ref('')
const bulkDialog=ref<HTMLDialogElement>()
const editableBulk=computed(()=>selectedBulk.value.filter(d=>!locked(d)&&groupOf(d)===bulkGroup.value))
function openBulk(){
 batchPrice.value='';batchStock.value=''
 bulkDialog.value?.showModal()
}
watch(bulkGroups,groups=>{if(!groups.includes(bulkGroup.value))bulkGroup.value=groups[0]||''})
function lockReason(d:Draft){
 if(checkFor(d)?.running)return '正在核对店铺配置，请稍候'
 const receipt=collectBoxItems.value.find(r=>r.draft_id===d.id&&r.state!=='failed')
 if(!receipt)return '已有发布记录'
 if(receipt.published)return '已发布'
 if(receipt.publish_status==='accepted')return '上架已受理，等待妙手发布结果'
 if(receipt.publish_status==='unknown'||receipt.publish_status==='submitting')return '上架结果待核实'
 if(receipt.publish_error)return receipt.publish_error
 if(receipt.state==='created'&&receipt.verified)return '已入箱'
 return receipt.state==='submitting'?'正在提交':'结果待核实'
}
async function bulkEdit(){
 const rows=editableBulk.value
 if(!rows.length)throw Error('没有可批改的稿件')
 bulkDialog.value?.close()
 bulkUndo.value=[]
 let count=0
 for(const row of rows){
  const d=cloneDraft(row)
  let changed=false
  for(const v of Object.values(d.overrides||{})){
   const field=d.base.style.currency==='CNY'?'price_thb':'price'
   if(batchPrice.value&&!v[field]){v[field]=String(batchPrice.value);changed=true}
   if(batchStock.value!==''&&v.stock==null){v.stock=Number(batchStock.value);changed=true}
  }
  if(!changed)continue
  try{await saveRevision(d);bulkUndo.value.push(row);toggleDraftSelection(row.id);count++}catch{continue}
 }
 notice.value='已保存 '+count+' 份，其余保留选中，请核对版本与锁定状态'
}
async function download(id:string){if(await api('export',{id}))notice.value='已导出图片、Excel 和商品资料。'}
async function deleteDraft(d:Draft){
 const records=draftPublications(d)
 const message=records.length
  ? `当前发布稿包含 ${records.length} 条上架记录，删除后只会从工作台隐藏，妙手中的商品和历史记录不会被删除。是否继续删除？`
  : '当前发布稿没有上架记录，删除后将从工作台隐藏。是否继续删除？'
 if(!window.confirm(message))return
 deleting.value=true;error.value=''
 try{
  const result=await api<{retired:boolean;has_publications:boolean}>('delete',{id:d.id})
  drafts.value=drafts.value.filter(row=>row.id!==d.id)
  selectedDraftIDs.value=selectedDraftIDs.value.filter(id=>id!==d.id)
  publishDrafts.value=publishDrafts.value.filter(row=>row.id!==d.id)
  delete draftShopSelections.value[d.id]
  notice.value=result.has_publications?'发布稿已隐藏，历史上架记录已保留':'发布稿已隐藏'
 }catch(e){error.value=e instanceof Error?e.message:'发布稿删除失败'}
 finally{deleting.value=false}
}
async function revise(d:Draft){
 const style=products.value.find(p=>p.style_version_id===d.style_version_id)
 const result=await window.pod.source<Design[]>('designs',{state:'approved',draftVersion:d.version_id})
 if(!result.ok)throw Error('无法读取印花，请重试。')
 prints.value=result.value.filter(p=>composableDesign(p)&&p.review_decision==='approve'&&p.print_code)
 if(!style||!prints.value.some(p=>p.version_id===d.version_id))throw Error('商品版本或印花已不可用，原稿仍可导出。')
 styleID.value=style.id
 await choose()
 const templateID=d.current_template_id||d.template_version_id
 const template=templates.value.find(t=>t.template_version_id===templateID)
 if(!template||
   d.colors.some(c=>!shades.value.some(([code])=>code===c)))throw Error('原图片模板或颜色已不可用，请重新组合。')
 const key=d.version_id+':'+templateID
 edits.value[key]={title:d.title_th,description:d.description_th,adjust:{original:false,x:0,y:0,scale:100},adjustments:restoreLayers(d,template)}
 art.value=[d.version_id];sets.value=[templateID];colors.value=[...d.colors];focus.value=key
 history.value=false
 notice.value='已载入原稿参数，再次生成将保留原稿并创建新稿。'
}
</script>
<template>
<section class="compose">
 <header v-if="!editing" class="library-head">
  <h1 v-if="history && !embedded">商品发布稿</h1>
  <h2 v-else-if="!history">微调另存</h2>
  <a v-if="history" href="#/compose"><Layers :size="16"/>组合贴图</a>
  <button v-else @click="history=true">返回发布稿</button>
  <a href="#/inbox">任务中心<span v-if="active.length"> · {{active.filter(j=>j.state==='saved').length}} / {{active.length}}</span></a>
  <button v-if="history" title="刷新发布稿" aria-label="刷新发布稿" :disabled="busy" @click="run(load)"><RefreshCw :size="16"/></button>
 </header>
 <p v-if="notice" role="status">{{notice}}</p><p v-if="error" role="alert">{{error}}</p>
 <PendingTitle v-for="job in active.filter(j=>j.state==='needsTitle')" :key="job.key" :job="job" :busy="busy"/>
 <template v-if="!history">
 <div class="layout"><div class="selection-panel">
 <div class="selection-panel-head"><div><span class="section-kicker">素材组合</span><h2>选择印花与模板</h2></div><small>{{art.length}} 印花 · {{sets.length}} 模板</small></div>
  <div class="selection-product bar"><div><b>基础商品</b><small>先确定款式和可用颜色</small></div><select :disabled="busy" v-model="styleID" @change="run(choose)"><option value="" disabled>请选择基础商品</option><option v-for="p in products" :key="p.id" :value="p.id">{{p.style_code}} · {{p.name}}</option></select><strong>{{colors.length}} 色 · {{variants.length}} SKU</strong></div>
 <section class="selection-section color-section"><div class="section-heading"><div><b>适用颜色</b><small>选择本次需要生成的服装颜色</small></div><button :disabled="!shades.length" @click="colors=colors.length?[]:shades.map(c=>c[0])">{{colors.length?'清空颜色':'全部颜色'}}</button></div>
  <ColorOptions v-model="colors" :shades="shades"/>
 </section>
 <section class="selection-section"><div class="section-heading"><div><b>已审核印花</b><small>只显示可用于组合的已编号版本</small></div><button @click="art=art.length?[]:prints.map(p=>p.version_id)">{{art.length?'清空':'全选'}}</button></div>
 <p v-if="!prints.length&&!busy">暂无已通过且已编号的印花 · <a href="#/prints">印花中心</a></p>
 <PrintTiles v-model="art" :items="prints" :badge="printBadge"/>
 </section>
 <section class="selection-section"><div class="section-heading"><div><b>模板套系</b><small>同一商品的每个印花只能选一套模板</small></div><button v-if="sets.length" @click="sets=[]">清空模板</button></div>
 <p v-if="hint" role="alert" class="limit-note">{{hint}}</p>
 <p v-if="!templates.length&&!busy">暂无匹配模板</p>
  <div class="tiles template-tiles"><label v-for="t in templates" :key="t.template_version_id"><AssetPreview v-if="t.slots[0]" :id="t.slots[0].base_asset_id" alt="光版"/><span><input type="checkbox" :checked="sets.includes(t.template_version_id)" :value="t.template_version_id" @change="toggleTemplate(t.template_version_id,t.name,$event)"><b>{{t.name}}</b><small>{{templateSummary(t)}}</small></span></label></div></section>
 <section v-if="pairs.length" class="selection-section combinations-section"><div class="section-heading"><div><b>发布组合</b><small>换模板前请先取消对应的组合</small></div><strong class="selection-count">已选 {{included.length}} 份</strong><button @click="toggleAll">{{included.length?'清空':'全选可用'}}</button></div>
 <div class="list"><div class="combination-row" v-for="p in pairs" :key="p.key">
  <input type="checkbox" :checked="checked.includes(p.key)" :disabled="!!conflicts.get(p.key)" :aria-label="'选择 '+p.code+' '+p.name" @change="togglePair(p)">
  <button :aria-pressed="item?.key===p.key" @click="focus=p.key"><span>{{p.code}}</span><i>×</i><span>{{p.name}}</span></button>
  <small v-if="conflicts.get(p.key)" class="limit-note" style="grid-column:2">{{conflicts.get(p.key)}}</small>
 </div></div>
 </section>
 </div>
 <PrintStudio v-if="item&&edit&&selectedDesign&&selectedTemplate" :key="item.key" :edit="edit" :design="selectedDesign" :template="selectedTemplate" :colors="colors" :labels="colorLabels"/>
 <div v-else class="empty-preview"><Image :size="38"/>{{!product?'请选择基础商品':!art.length?'请选择印花':'请选择模板套系'}}</div>
 </div>
 <div class="composition-actions">
  <span>{{art.length}} 个印花 · {{sets.length}} 套模板 <b>已选 {{included.length}} 份</b></span>
  <small v-if="included.length>100" class="blocked">单批最多 100 份</small>
  <small v-else-if="composeWarning" class="blocked">{{composeWarning}}</small>
  <button v-if="submitted.length&&finished" :disabled="busy" @click="run(viewBatch)">查看发布稿</button>
  <a v-else-if="batchJobs.length" href="#/inbox">已完成 {{batchJobs.filter(j=>j.state==='saved').length}} / {{submitted.length}}</a>
  <button class="primary" :disabled="busy||!included.length||!variants.length||included.length>100||!!composeWarning" @click="submit"><Layers :size="16"/>生成 {{included.length}} 份发布稿</button>
 </div>
 </template>
 <template v-else>
 <CheckHost/>
 <DraftEditor v-if="editing&&configDraft" :key="editorGeneration" :shops="shops" :draft="editing" :config="configDraft" :receipts="collectBoxItems"
   :busy="busy" :error="error" :notice="notice" :categories="categoryRows" :tree-error="treeFailure"
   :tree-busy="loadingTree" :stale-tree="oldTree" :generating="!!generating" :titles="candidates[editing.id]||[]"
   :undoable="!!imageUndo" @close="leaveEdit" @save="finishEdit" @titles="draftTitles" @switch-shop="delete candidates[editing.id]" @reload="readCategories(true)"
   @replace="(i,adjust)=>run(()=>replaceImage(i,adjust))" @undo="restoreImages(editing)" @reset-pictures="run(resetPictures)"
   @reset="editing.settings=undefined;configure(editing)">
   <template #history>
    <template v-if="(editing.revision||1)>1">
     <label>历史版本 <input type="number" min="1" :max="(editing.revision||1)-1" v-model.number="revisionNo" @input="prior=undefined"></label>
     <button type="button" @click="run(()=>lookup(editing!))">查看历史</button>
     <template v-if="prior"><span>v{{prior.revision}} · {{prior.title_th}} · {{range(prior)}}</span><button type="button" @click="restore(editing)">载入此版</button></template>
    </template>
   </template>
 </DraftEditor>
 <template v-else>
 <div class="library-tools">
  <label class="query"><Search :size="16"/><input type="search" v-model="search" placeholder="商品、印花编号、SKU、稿号或店铺" aria-label="查找发布稿"></label>
  <select v-model="draftFilter" aria-label="发布稿结果筛选">
   <option v-for="s in ['全部状态','未投店','核对中','待完善','待核对','可选店','进行中','待核实','投店失败','已创建采集箱','已发布']" :key="s">{{s}}</option>
  </select>
  <span class="counter">{{matches.length}} 份</span>
  <div class="bulk-actions">
   <button v-if="selectedBulk.length" class="selection-clear" @click="selectedDraftIDs=[]" :disabled="busy" title="清空已选">已选 {{selectedBulk.length}} 份{{selectedBulk.length>visibleSelected?'（含 '+(selectedBulk.length-visibleSelected)+' 份隐藏）':''}}<X :size="14"/></button>
   <button v-if="bulkUndo.length" :disabled="busy" @click="run(revertBatch)" title="撤销上次批量修改" aria-label="撤销上次批量修改"><RotateCcw :size="16"/></button>
   <button v-if="selectedBulk.length" :disabled="busy||!bulkGroups.length" :title="bulkGroups.length?'批量修改售价和库存':'所选稿件均已锁定'" @click="openBulk"><SlidersHorizontal :size="16"/>批量修改</button>
   <button v-if="unchecked(selectedBulk).length" :disabled="busy" @click="run(()=>checkGroup(selectedBulk))">核对并保存 {{unchecked(selectedBulk).length}} 份配置</button>
   <button class="batch-shop" :disabled="busy||!selectedBulk.length||selectedBulk.some(d=>checkFor(d)?.running)" @click="showPublish(selectedBulk)"><Store :size="16"/>批量选择店铺</button>
  </div>
 </div>
 <div class="draft-grid column-head">
  <input type="checkbox" aria-label="全选当前结果" :disabled="busy||!matches.length" :checked="matches.length>0&&visibleSelected===matches.length" :indeterminate="visibleSelected>0&&visibleSelected<matches.length" @change="toggleVisible">
  <span>商品信息</span><span>店铺</span><span>规格</span><span>税前售价</span><span>发布状态</span><span>操作</span>
 </div>
 <p v-if="!filtered.length" class="empty">{{busy?'正在读取发布稿…':search||draftFilter!=='全部状态'?'没有匹配的发布稿':'暂无发布稿'}}</p>
 <article v-for="{draft:d,pair,status,price,colors:count,issues} in filtered" :key="d.id" class="draft draft-grid">
  <input class="draft-pick" type="checkbox" :aria-label="'选择发布稿 '+d.base.name+' '+d.print_code+' '+d.id.slice(0,8)" :checked="selectedDraftIDs.includes(d.id)" :disabled="busy" @change="toggleDraftSelection(d.id)"/>
  <div class="draft-product">
   <div class="cover" @click="showPreview(d)"><AssetPreview v-if="main(d)" :id="main(d)!.asset_id" alt="主图" @availability="imageAvailability"/><Image v-else :size="18"/></div>
   <button class="draft-name" :title="'查看 '+d.base.name+' · '+d.print_code" @click="showPreview(d)">
    <b>{{productLabel(d)}} · {{pair?'组合 ':''}}{{d.print_code}}</b>
    <small v-if="draftParts(d).length" class="source-codes">{{draftParts(d).map(p=>p.part+' '+p.print_code).join(' · ')}}</small>
    <small v-else-if="pair" class="source-codes">正面 {{pair.front}} · 背面 {{pair.back}}</small>
    <small>{{d.base.template_name}}</small>
   </button>
  </div>
  <span class="draft-shop" :title="defaultShops(d).map(id=>shops.find(s=>s.external_shop_id===id)?.name||id).join('、')">
   {{defaultShops(d).length>1?'默认 '+defaultShops(d).length+' 家店':draftShop(d)}}
   <small v-if="d.shop_product">类目 {{d.settings?.category_id||record(d.base.style.attributes?.miaoshou).cid||'待选'}}</small>
   <small v-if="!historyMissing&&deliverySummary(d)">{{deliverySummary(d)}}</small>
  </span>
  <span class="spec">{{count}} 色 <small>/</small> {{d.skus.length}} SKU</span>
  <strong class="amount">{{price}}<small v-if="d.base.style.currency==='CNY'&&price==='待补泰铢价'">参考 CNY {{d.base.style.price}}</small></strong>
  <DraftStatus :status="status" :issues="issues" :missing-title="!d.title_th.trim()" @inspect="showPreview(d,true)"/>
  <div class="row-actions">
   <button :disabled="busy||locked(d)" :title="locked(d)?lockReason(d):'编辑发布稿'" aria-label="编辑本稿" @click="editOriginal(d)"><Pencil :size="15"/><span>编辑</span></button>
   <button :disabled="busy" title="预览发布稿" aria-label="预览" @click="showPreview(d)"><Eye :size="16"/><span>预览</span></button>
   <button :disabled="busy||deleting||checkFor(d)?.running" :popovertarget="'menu-'+d.id" title="更多" aria-label="更多" @click="positionMenu($event,d.id)"><Ellipsis :size="18"/></button>
   <div :id="'menu-'+d.id" popover="auto" class="draft-menu" @click="closeMenu($event)">
    <button @click="showPublish(d)"><Store/>选择投递店铺</button>
    <button @click="run(()=>revise(d))"><Layers/>微调另存</button>
    <button @click="run(()=>download(d.id))"><Download/>导出资料包</button>
    <button class="remove" @click="deleteDraft(d)"><Trash2/>删除发布稿</button>
   </div>
  </div>
 </article>
 <DraftPreview v-if="previewRow" :can-query="profile.permissions.includes('authorizeSubmission')" @result="applyPublishResult" :inspect-issues="inspectIssues" :row="previewRow" :index="previewIndex" :count="previewOrder.length" :locked="locked(previewRow.draft)?lockReason(previewRow.draft):''"
  @availability="imageAvailability" @close="previewID=''" @move="previewID=previewOrder[$event]" @edit="editOriginal" @shops="showPublish"/>
 <dialog ref="bulkDialog" class="bulk-modal" aria-label="批量修改">
  <form @submit.prevent="run(bulkEdit)">
   <header><strong>批量修改</strong><button type="button" title="关闭" aria-label="关闭" @click="bulkDialog?.close()"><X/></button></header>
   <label>修改范围<select v-model="bulkGroup" aria-label="批改分组"><option v-for="(key,i) in bulkGroups" :key="key" :value="key">第 {{i+1}} 组 · {{key.split(' / ').slice(0,2).join(' / ')}} · {{selectedBulk.filter(d=>!locked(d)&&groupOf(d)===key).length}} 稿</option></select></label>
   <label>统一税前售价（THB）<input inputmode="decimal" v-model.trim="batchPrice" aria-label="统一售价" pattern="(0|[1-9][0-9]{0,7})([.][0-9]{1,2})?" placeholder="保持原价"></label>
   <label>统一库存<input type="number" min="0" max="99999999" v-model.number="batchStock" aria-label="统一库存" placeholder="保持原库存"></label>
   <small v-if="editableBulk.some(d=>d.shop_product?.targets?.length)">使用店铺方案投递时，价格和库存取自各店方案。如需临时调整，请在选店后按店修改。</small>
   <small>保留单独设置的 SKU 价格与库存。<template v-if="selectedBulk.length>editableBulk.length">跳过其他分组或已锁定的 {{selectedBulk.length-editableBulk.length}} 份稿件。</template></small>
   <footer><button type="button" @click="bulkDialog?.close()">取消</button><button class="batch-shop" :disabled="busy||!editableBulk.length||(!batchPrice&&batchStock==='')||!!batchPrice&&Number(batchPrice)<=0">保存 {{editableBulk.length}} 份</button></footer>
  </form>
 </dialog>
 <button v-if="more" :disabled="busy" @click="run(()=>loadDrafts(true))">加载更多发布稿</button>
 </template>
 <div v-if="publishDrafts.length" ref="publishPanel" class="publish-panel" :inert="submitting">
   <div class="bar"><div><b><Store :size="16"/>选择目标店铺</b><small>{{publishDrafts.length}} 份发布稿 · {{selectedPublishShopIDs.length}} 家店铺 · {{matrixTaskCount}} 个投递目标 · 预计创建 {{collectGroups.length}} 条采集箱商品</small></div><button title="关闭" aria-label="关闭投店面板" @click="publishDrafts=[]">×</button></div>
   <div class="bar matrix-tools">
    <label class="search"><Search :size="16"/><input v-model="shopSearch" type="search" placeholder="搜索店铺、平台或站点" aria-label="搜索店铺"/></label>
    <label><input v-model="onlyCompatible" type="checkbox"/>只看可选店铺</label>
    <button :disabled="busy||detecting" @click="run(()=>refreshMatrix(true))"><RefreshCw :size="15"/>重新检测</button>
    <button :disabled="!hasSelectable" @click="toggleAllVisibleMatrixShops"><CheckSquare :size="16"/>{{allVisibleMatrixSelected?'清除当前选择':'全选当前店铺'}}</button>
    <small role="status">{{detecting?'正在核对类目、仓库和规格…':'已选 '+matrixTaskCount+' 个投递目标'}}</small>
   </div>
   <small>共用发布稿的标题、描述和图片。各店按所选方案匹配属性、规格、仓库和价格。灰色格内显示不可选原因。</small>
   <div v-if="!shopGroups.length&&!detecting" class="empty-shops">没有匹配的店铺，请检查筛选或刊登配置。</div>
   <div v-if="availableShops.length" class="matrix-wrap" role="table" aria-label="发布稿与目标店铺矩阵">
    <div class="matrix-content" :style="{'--shop-count':publishDrafts.length}">
     <div class="matrix-row matrix-header" role="row">
      <div role="columnheader">店铺 / 发布稿</div>
      <div v-for="draft in publishDrafts" :key="draft.id" class="matrix-draft" role="columnheader">
       <AssetPreview v-if="main(draft)" :id="main(draft)!.asset_id" alt="发布稿首图"/>
       <span><strong>{{draft.print_code}} · {{productLabel(draft)}}</strong><small>{{draft.base.template_name}} · 类目 {{categoryOf(draft)||'待选'}}</small>
        <button type="button" class="link-button" :disabled="!availableShops.some(s=>compatible(draft,s))" @click="selectAllVisibleForDraft(draft.id)">{{availableShops.some(s=>compatible(draft,s)&&!isDraftShopSelected(draft.id,s.id))?'本稿全选':'清除本稿店铺'}} · {{draftShopSelections[draft.id]?.length||0}}</button>
       </span>
      </div>
      <div role="columnheader">小计</div>
     </div>
     <div v-for="shop in availableShops" :key="shop.id" class="matrix-row" role="row">
      <div role="rowheader">
       <button class="matrix-shop-head" type="button" :disabled="!publishDrafts.some(d=>compatible(d,shop))" @click="toggleGroup([shop])">
        {{shop.name}}<small>{{platformLabel(shop.platform)}} · {{shop.site}} · {{publishDrafts.some(d=>compatible(d,shop)&&!isDraftShopSelected(d.id,shop.id))?'本店全选':'清除本店'}}</small>
       </button>
      </div>
      <div v-for="d in publishDrafts" :key="d.id" role="cell" class="matrix-cell" :class="{selected:isDraftShopSelected(d.id,shop.id)&&compatible(d,shop)}">
       <label :title="cell(d,shop).problem||cell(d,shop).current?.name">
        <input type="checkbox" :aria-label="shop.name+' · '+d.print_code" :disabled="!compatible(d,shop)" :checked="compatible(d,shop)&&isDraftShopSelected(d.id,shop.id)" @change="toggleDraftShop(d.id,shop.id)"/>
        <span>{{cell(d,shop).problem||cell(d,shop).current?.name}}</span>
       </label>
       <select v-if="cell(d,shop).choices.length>1||(!cell(d,shop).current&&cell(d,shop).choices.some(c=>!c.problem))" :aria-label="shop.name+' · '+d.print_code+' 方案'" :value="cell(d,shop).current?.key||''" @change="choosePlan(d,shop,$event)">
        <option disabled value="">选择本店方案</option>
        <option v-for="p in cell(d,shop).choices" :key="p.key" :value="p.key" :disabled="!!p.problem">{{p.name}}{{p.problem?' · '+p.problem:''}}</option>
       </select>
       <small v-if="assessments[matrixKey(d,shop)]" :class="assessments[matrixKey(d,shop)].reasons.length?'blocked':'ready'">
        {{assessments[matrixKey(d,shop)].reasons.map(r=>reasons[r]||r).join('；')||'已核对'}}
       </small>
      </div>
      <strong class="matrix-total">{{publishDrafts.filter(d=>isDraftShopSelected(d.id,shop.id)&&compatible(d,shop)).length}} 条</strong>
     </div>
    </div>
   </div>
   <div v-if="selectedPublishShopIDs.length" class="preflight-list"><strong>店铺预检</strong><div v-for="check in shopChecks" :key="check.shop?.id || 'missing'" class="preflight-row"><span>{{check.shop?.name || '未知店铺'}}</span><span :class="check.ready?'ready':'blocked'">{{check.ready?'已启用且授权有效':check.shop?.removed?'已移除':check.shop?.auth_state!=='active'?'未授权或授权过期':'未启用'}}</span></div></div>
   <small>入箱使用人民币货源价和泰铢税前售价。展开目标可单独指定本店泰铢售价，覆盖本稿所有 SKU。</small>
   <div class="preflight-list"><strong>逐店预检 · {{targets.length}} 个目标</strong>
    <details v-if="issueGroups.length"><summary>按问题查看 · {{issueGroups.length}} 类</summary>
     <div class="bar" v-for="[label,keys] in issueGroups" :key="label"><button @click="revealIssue(keys[0])">{{label}} · {{keys.length}}</button></div>
    </details>
    <details v-for="t in targets" :key="t.key" :id="t.key" class="target-review">
     <summary>{{t.draft.print_code}} · {{t.shop?.name||'店铺不可用'}} · <strong v-if="t.thb">{{t.thb}} · </strong><span v-if="t.preview" :class="{blocked:!t.imageCount}">描述插图 {{t.imageCount}} / 30 · </span><span :class="(t.issues.length||assessments[t.key]?.reasons.length)?'blocked':'ready'">{{targetStatus(t)}}</span></summary>
     <small v-if="t.plan">{{t.plan.name}} · 仓库 {{t.plan.warehouse}} · {{t.plan.brand==='0'?'无品牌':'品牌 '+t.plan.brand}} · {{t.plan.weight}} g · 库存 {{t.plan.stock}}</small>
     <div class="bar"><label>本店税前售价 THB<input :value="exceptions[t.key]?.price" inputmode="decimal" :placeholder="t.plan?(t.plan.priceTHB||'请补填泰铢价'):range(t.draft)==='待补泰铢价'?'请补填泰铢价':'跟随发布稿'" @input="changeException(t.key,'price',$event)"></label>
     <label>本店库存<input :value="exceptions[t.key]?.stock" type="number" min="0" :placeholder="t.plan?String(t.plan.stock):'跟随发布稿'" @input="changeException(t.key,'stock',$event)"></label>
     <button :disabled="busy" @click="run(()=>checkTargets(t.key))">单独复测</button><button :disabled="busy||locked(t.draft)" @click="startEdit(t.draft)">修正本稿</button>
     <button @click="delete exceptions[t.key];delete assessments[t.key]">恢复继承</button><button @click="toggleDraftShop(t.draft.id,t.id)">取消选择</button></div>
     <p v-for="issue in t.issues" :key="issue" class="blocked">{{issue}}</p>
      <p v-for="finding in assessments[t.key]?.findings||[]" :key="finding.code+'-'+finding.path" class="blocked">{{finding.message}}</p>
     <details v-if="t.preview"><summary>请求预览 · 图片未转存</summary><pre>{{JSON.stringify(t.preview,null,2)}}</pre></details>
    </details>
   </div>
   <div class="publish-footer"><b>{{selectedPublishShopIDs.length}} 家店铺 · {{matrixTaskCount}} 个目标 · {{collectGroups.length}} 条采集箱商品 · {{selectedPublishShopIDs.filter(id=>!availableShops.some(s=>s.id===id)).length}} 家已隐藏</b>
    <div class="publish-actions">
     <button :disabled="busy||!matrixTaskCount" @click="run(checkTargets)">{{checking?'正在核对…':'重新核对'}}</button>
     <label class="publish-toggle" :class="{enabled:publishAfterCreate}">
      <input v-model="publishAfterCreate" type="checkbox" :disabled="busy||!profile.permissions.includes('authorizeSubmission')">开启上架
     </label>
     <button :class="{'publish-live':publishAfterCreate}" :disabled="busy||!readyToCollect" @click="run(collectSelected)">{{submitting?(publishAfterCreate?'正在创建并提交上架…':'正在创建采集箱商品…'):submitLabel}}</button>
    </div>
   </div>
   <p class="muted" role="status">{{checking||(submitting?'正在逐条处理，请留在本页，勿重复提交。':publishUnsupported?'服务端未确认支持上架，请更新服务或关闭上架。':readyToCollect?(publishAfterCreate?'核验通过。入箱后将立即向所选店铺提交正式上架申请。':'核验通过，可创建采集箱商品。仅入箱，不上架。'):targets.some(t=>assessments[t.key]?.digest&&!assessments[t.key].collect_only)?'服务端未确认仅入箱能力，已禁用创建。':issueGroups.length?'请处理上方问题后重新核对。':'请先核对所有选中目标。')}}</p>
 </div>
 </template>
</section>
</template>
<style scoped>
.draft-shop{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.amount small,.draft-shop small{display:block;font-size:12px;margin-top:4px;color:var(--muted)}
.target-review{padding:12px 0;border-bottom:1px solid var(--line);min-width:0}
.danger-button{border:1px solid color-mix(in srgb,var(--cockpit-danger) 42%,var(--line));color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 7%,transparent)}
.danger-button:not(:disabled):hover{border-color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 13%,transparent)}
.target-review summary{cursor:pointer;overflow-wrap:anywhere}
.target-review pre{max-height:380px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.library-head,.library-tools,.bulk-actions,.row-actions,.draft-product,.query,.bulk-modal header,.bulk-modal footer{display:flex;align-items:center;gap:10px}
.library-head{gap:16px;flex-wrap:wrap;padding:0}
.library-head :is(h1,h2){font-size:18px;margin:0 auto 0 0}
.library-head>button[aria-label="刷新发布稿"]{margin-left:auto}
.library-head a{display:inline-flex;gap:6px;align-items:center;text-decoration:none;background:none}
.library-tools{flex-wrap:wrap;padding:16px 0;min-height:74px}
.library-tools .query{flex:0 1 320px;min-width:0;gap:6px;flex-wrap:nowrap;padding:0 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:var(--muted)}
.library-tools .query:focus-within{border-color:var(--accent)}
.query input{border:0;outline:0;background:none;padding-inline:0;color:var(--cockpit-text,inherit);flex:1}
.counter{color:var(--muted);white-space:nowrap}
.bulk-actions{margin-left:auto;flex-wrap:wrap;gap:8px}
.bulk-actions .selection-clear{color:var(--accent);background:none;border:0}
button.batch-shop:not(:disabled){background:var(--accent);color:var(--cockpit-bg);font-weight:650;border-color:transparent}
button.batch-shop:not(:disabled):hover{filter:brightness(.95)}
.draft-grid{display:grid;grid-template-columns:20px minmax(190px,2.4fr) minmax(92px,1fr) minmax(90px,1fr) minmax(110px,1.2fr) minmax(94px,1fr) 195px;align-items:center;gap:16px;padding:11px 14px;font-variant-numeric:tabular-nums}
.draft-grid>input{width:17px;height:17px;margin:0;padding:0;cursor:pointer}
.column-head{background:var(--cockpit-panel);border-block:1px solid var(--line);font-size:12px;color:var(--muted)}
.column-head span:last-child{text-align:right;padding-right:10px}
.draft:hover{background:var(--cockpit-hover)}
.draft:has(.draft-pick:checked){background:color-mix(in srgb,var(--accent) 8%,transparent)}
.draft-product{min-width:0;gap:14px}
.cover{width:60px;height:60px;flex:none;cursor:zoom-in;display:grid;place-items:center;border-radius:6px;overflow:hidden;background:var(--cockpit-panel);border:1px solid var(--line)}
.cover :deep(.asset-preview){width:100%;height:100%}
.draft-product .draft-name{padding:0;display:grid;gap:6px;min-width:0;text-align:left;justify-content:stretch;border:0;background:transparent;border-radius:0}
.draft-name b,.draft-name small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.draft-name b{font-size:14px}
.draft-name small{font-size:12px;color:var(--muted)}
.draft-name .source-codes{color:var(--accent);white-space:normal}
.draft-name:hover,.row-actions>button:hover{color:var(--accent)}
.spec small{margin:0 2px;color:var(--muted)}
.amount{font-weight:600;overflow-wrap:anywhere}

.row-actions{justify-content:flex-end;gap:4px}
.row-actions>button{padding:7px 9px;gap:5px;border:0;background:transparent;border-radius:5px}
.row-actions>button:hover,.row-actions>button:focus-visible{background:var(--cockpit-hover)}
.draft-menu,.bulk-modal{color:inherit;background:var(--cockpit-panel);border:1px solid var(--line);border-radius:8px;box-shadow:0 12px 44px #0003}
.draft-menu{position:fixed;inset:auto;margin:0;padding:5px;width:158px}
.draft-menu button{display:flex;width:100%;border:0;border-radius:4px;justify-content:start;background:none;gap:10px;padding:10px}
.draft-menu .remove{margin-top:4px;border-top:1px solid var(--line);color:#dc6464}
.bulk-modal{width:min(410px,94vw);padding:22px}
.bulk-modal::backdrop{background:#030e1866}
.bulk-modal form,.bulk-modal label{display:grid;gap:16px}
.bulk-modal label{gap:7px}
.bulk-modal header{justify-content:space-between;font-size:16px}
.bulk-modal header button{padding:4px;background:none;border:0}
.bulk-modal footer{justify-content:flex-end;border-top:1px solid var(--line);padding-top:14px}
.publish-panel{scroll-margin-top:76px}
@container(max-width:950px){
 .draft-grid{grid-template-columns:18px minmax(140px,2fr) minmax(82px,1fr) 82px 96px 90px 108px;gap:8px;padding-inline:6px}
 .row-actions>button{padding:7px}.row-actions>button span{display:none}
}
@container(max-width:720px){
 .library-head{gap:10px}
 .library-tools .query{flex:1 1 180px}.bulk-actions{margin-left:0}
 .draft-grid{grid-template-columns:18px minmax(0,1fr) auto;gap:9px 10px}
 .column-head span:nth-child(n+3){display:none}
 .row-actions{grid-column:3;grid-row:1}
 .spec{grid-column:2;grid-row:2}.amount{grid-column:3;grid-row:2;text-align:right}
 .draft-shop{grid-column:2;grid-row:3}.draft-state{grid-column:3;grid-row:3;justify-self:end}
 .cover{width:44px;height:44px}.draft-product{gap:7px}
 .draft-name b{font-size:13px}.row-actions{gap:0}
 .draft-grid .spec,.amount{font-size:12px}
}
@media(prefers-reduced-motion:no-preference){.draft{transition:background-color .12s ease-out}}
 .compose{font-size:13px;overflow-wrap:anywhere}
 .compose-head{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;border-bottom:1px solid var(--line);padding-bottom:22px;margin-bottom:12px}.compose-head h1{margin:2px 0 4px;font-size:29px}.eyebrow{margin:0;color:var(--accent);font-size:12px}.compose-context{display:flex;align-items:center;gap:8px;color:var(--muted);white-space:nowrap}.status-dot{width:8px;height:8px;border-radius:50%;background:var(--accent)}
 .workflow-steps{display:flex;align-items:center;gap:10px;padding:12px 0 16px;border-bottom:1px solid var(--line)}.workflow-steps button{display:flex;align-items:center;gap:8px;color:var(--muted);border:1px solid var(--line);background:var(--cockpit-input);border-radius:7px;padding:6px 10px}.workflow-steps button b{display:grid;place-items:center;width:24px;height:24px;border:1px solid var(--line);border-radius:50%;font-size:12px}.workflow-steps button.active{border-color:var(--accent);color:var(--accent)}.workflow-steps button.active b{border-color:var(--accent);background:var(--soft)}.workflow-steps i{height:1px;background:var(--line);flex:1;min-width:22px}.compose-tabs{margin-top:4px}.page-mode{display:inline-flex;align-items:center;gap:7px;color:var(--accent);font-weight:600}
 .compose-summary{display:grid;grid-template-columns:2fr repeat(3,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin:8px 0 12px}.compose-summary>div{display:grid;gap:4px;padding:12px 14px;background:var(--cockpit-input);min-width:0}.compose-summary strong{font-size:18px;overflow-wrap:anywhere}.compose-summary span{color:var(--muted);font-size:12px}.accent-number{color:var(--accent)}
 nav,.bar,label{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
nav,.bar{padding:10px 0}
nav,.draft{border-bottom:1px solid var(--line)}
nav button:last-child{margin-left:auto}
button{padding:8px 10px}
button[aria-pressed=true],a{color:var(--accent);background:var(--cockpit-input)}
input,select,textarea{accent-color:var(--accent);min-width:0;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px;padding:8px;font:inherit}
.layout{display:grid;grid-template-columns:minmax(345px, .86fr) minmax(0,1.14fr);gap:18px;align-items:start;margin:14px 0}
.empty-preview{display:grid;place-content:center;justify-items:center;min-height:420px;gap:14px;background:var(--cockpit-input);color:var(--muted);border-radius:8px}
.composition-actions{position:sticky;bottom:0;display:flex;align-items:center;justify-content:flex-end;gap:10px 14px;flex-wrap:wrap;padding:12px 14px;background:var(--panel);border-top:1px solid var(--line);z-index:4}
.composition-actions>span{color:var(--muted);margin-right:auto;white-space:nowrap}
.composition-actions>button,.composition-actions>label{white-space:nowrap}
@container (max-width:840px){.composition-actions>span{flex-basis:100%}}
.composition-actions b{color:var(--cockpit-text);margin-left:12px}
.composition-actions .primary{color:var(--cockpit-bg);background:var(--accent);border:none;padding:10px 20px;border-radius:6px}
.composition-actions .primary:not(:disabled):hover{filter:brightness(1.08)}
.compose{container-type:inline-size}
@container(max-width:880px){.layout{grid-template-columns:minmax(0,1fr)}.empty-preview{min-height:180px}}
@container(max-width:1230px){.layout .selection-product{grid-template-columns:1fr auto}.selection-product>div{grid-column:1/-1}.selection-product small{display:none}}
 .selection-panel{overflow:hidden;border:1px solid var(--line);border-radius:10px;background:var(--cockpit-input)}
 .selection-panel-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 18px;border-bottom:1px solid var(--line);background:var(--cockpit-panel)}
 .selection-panel-head h2{margin:3px 0 0;font-size:17px;letter-spacing:0}
 .selection-panel-head small{white-space:nowrap}
 .section-kicker{display:block;color:var(--accent);font-size:11px;font-weight:600;letter-spacing:.04em}
 .selection-product{display:grid;grid-template-columns:minmax(130px,.65fr) minmax(180px,1.35fr) auto;gap:14px;align-items:center;padding:13px 18px;border-bottom:1px solid var(--line);background:var(--cockpit-bg)}
 .selection-product>div{display:grid;gap:3px}.selection-product select{width:100%}.selection-product>strong{font-size:12px;color:var(--accent);white-space:nowrap}
 .selection-section{padding:14px 18px;border-bottom:1px solid var(--line)}
 .selection-section:last-child{border-bottom:0}
 .section-heading{display:flex;align-items:center;gap:12px;margin-bottom:11px}
 .section-heading>div{display:grid;gap:3px;min-width:0}.section-heading b{font-size:13px}.section-heading small{font-size:11px}.section-heading button{flex:none;white-space:nowrap;margin-left:auto;min-height:30px;padding:4px 10px;border-radius:6px;color:var(--muted);background:var(--cockpit-input);border-color:var(--line);font-size:12px}.section-heading button:hover{color:var(--accent);background:var(--cockpit-bg);border-color:var(--accent)}
 .selection-count{margin-left:auto;color:var(--accent);font-size:12px;font-variant-numeric:tabular-nums}.selection-count+button{margin-left:0}
  .selection-section .template-tiles{gap:10px;padding:1px;scrollbar-width:thin}
  .selection-section .template-tiles{grid-template-columns:repeat(auto-fill,minmax(180px,220px));justify-content:start;max-height:280px}
  .selection-section .template-tiles>label{min-width:0}
 .selection-section .tiles label,.selection-section .tiles>div{gap:5px;padding:5px;border:1px solid transparent;border-radius:7px;background:var(--cockpit-bg);transition:border-color .15s,background .15s}
 .selection-section .tiles label:hover,.selection-section .tiles>div:hover{border-color:color-mix(in srgb,var(--accent) 55%,var(--line))}.selection-section .tiles label:has(:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--cockpit-bg))}
 .selection-section .tiles .asset-preview{border-radius:4px;background:#fff}.selection-section .tiles label>span:last-child,.selection-section .tiles>div{font-size:11px}.selection-section .tiles label>span:last-child{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles label>span:last-child em{font-style:normal;color:var(--muted);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles input{flex:none;margin:0}.template-tiles label>span:last-child{display:grid;gap:3px;white-space:normal}.template-tiles label>span:last-child small{font-size:10px;line-height:1.35;white-space:normal}
 .combinations-section{background:var(--cockpit-bg)}.combinations-section .list{display:grid;gap:5px;max-height:190px;padding-right:2px}.combination-row{display:grid;grid-template-columns:18px minmax(0,1fr);align-items:center;gap:7px}.combination-row>input{margin:0}.combination-row>button{display:flex;align-items:center;gap:8px;min-width:0;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);text-align:left;font-size:12px}.combination-row>button:hover,.combination-row>button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}.combination-row>button i{color:var(--muted);font-style:normal}.limit-note{margin:8px 0;color:#d98c62;font-size:11px}.generate-button{width:100%;margin-top:10px;padding:10px 12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(116px,1fr));gap:12px;overflow:auto;max-height:310px}
.tiles label,.tiles>div{align-content:start;display:grid;gap:6px;cursor:pointer}
.tiles label:has(:checked){color:var(--accent)}
.list{max-height:300px;overflow:auto;margin-bottom:12px}
.list .bar{padding:2px 0}
summary{cursor:pointer;display:block;padding:12px 0}
 .publish-panel{margin:18px 0;padding:18px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:8px}.matrix-wrap{overflow:auto;border:1px solid var(--line);background:var(--cockpit-bg);margin:14px 0}.matrix-row{display:grid;grid-template-columns:minmax(220px,1.6fr) repeat(var(--shop-count),minmax(122px,1fr)) 64px;min-width:760px;border-bottom:1px solid var(--line)}.matrix-row:last-child{border-bottom:0}.matrix-row>div,.matrix-row>label,.matrix-row>strong{min-width:0;padding:11px 10px}.matrix-header{color:var(--muted);font-size:12px;background:var(--cockpit-panel)}.matrix-shop-head{display:grid;gap:2px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:6px;padding:8px;text-align:left;color:inherit;white-space:normal}.matrix-shop-head:hover{color:var(--accent);background:var(--cockpit-bg);border-color:var(--accent)}.matrix-shop-head small{font-size:11px}.matrix-draft{display:flex;align-items:center;gap:9px}.matrix-draft .asset-preview{width:44px;height:52px;flex:none;background:#fff}.matrix-draft span{display:grid;gap:2px;min-width:0}.matrix-draft small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.link-button{border:1px solid var(--line);background:var(--cockpit-input);border-radius:6px;color:var(--accent);padding:4px 8px;font-size:11px}.matrix-cell{display:flex;align-items:center;justify-content:center;gap:7px;border-left:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer}.matrix-cell.selected{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent)}.matrix-cell input{margin:0}.matrix-total{text-align:center;color:var(--accent);font-variant-numeric:tabular-nums}.matrix-wrap+.preflight-list{margin-top:12px}
.publish-panel .bar>div{display:grid;gap:4px}.publish-panel .bar>div b{display:flex;align-items:center;gap:8px}.publish-panel .bar>button:last-child{margin-left:auto}
.publish-panel .muted,.publish-panel small,.empty-shops{color:var(--muted)}
.draft-meta{display:flex;gap:14px;flex-wrap:wrap;color:var(--muted);font-size:12px;margin:6px 0}
.search{display:flex;align-items:center;gap:6px;flex:1;min-width:220px}.search input{flex:1}

.shop-choice{display:grid;grid-template-columns:20px minmax(120px,1fr) auto;gap:8px;padding:9px 8px;border-radius:5px}.shop-choice:hover{background:color-mix(in srgb,var(--accent) 8%,transparent)}.shop-choice small{justify-self:end}
.publish-footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);padding-top:14px;margin-top:12px}.empty-shops{padding:24px;text-align:center}
.publish-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.publish-toggle{display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap;padding:8px 4px}
.publish-toggle input{accent-color:var(--accent);width:16px;height:16px;margin:0;cursor:pointer}
.publish-toggle.enabled{color:var(--accent);font-weight:600}
.publish-actions .publish-live:not(:disabled){background:var(--accent);color:#08221b;border-color:var(--accent)}
.preflight-list{display:grid;gap:6px;border:1px solid var(--line);padding:10px;border-radius:6px;margin-bottom:10px}.preflight-row{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-top:1px solid var(--line)}.preflight-row:first-of-type{border-top:0}.ready{color:#21864b}.blocked{color:#bd3f3f}
.collect-box-status{margin:14px 0;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}.collect-box-status .bar{margin:0 0 8px}.collect-box-grid{display:grid;gap:6px}.collect-box-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 0;border-top:1px solid var(--line);font-size:11px}.collect-box-row:first-child{border-top:0}.collect-box-row span{min-width:190px}.collect-box-row small{color:var(--muted)}
  @media(max-width:760px){.compose-head{align-items:flex-start;flex-direction:column}.compose-head h1{font-size:25px}.workflow-steps span{display:none}.workflow-steps{gap:6px}.compose-summary{grid-template-columns:1fr 1fr}.compose-summary>div:first-child{grid-column:1/-1}.selection-panel-head{align-items:flex-start;flex-direction:column;padding:14px}.selection-product{grid-template-columns:1fr;gap:8px;padding:12px 14px}.selection-product>strong{justify-self:start}.selection-section{padding:13px 14px}.section-heading{align-items:flex-start}.shop-choice{grid-template-columns:20px 1fr}.shop-choice small{grid-column:2}.publish-footer{align-items:flex-start;gap:12px;flex-direction:column}}
small{color:var(--muted)}
@media(max-width:850px){.layout{grid-template-columns:1fr}.editor{border:0;padding:0}}
.matrix-tools{flex-wrap:wrap;gap:10px}.matrix-tools label,.matrix-cell label{display:flex;align-items:center;gap:8px}
.matrix-wrap{max-height:55vh;isolation:isolate}
.matrix-content{min-width:calc(242px + var(--shop-count) * 235px)}
.matrix-row{grid-template-columns:178px repeat(var(--shop-count),minmax(235px,1fr)) 64px;min-width:0;align-items:stretch}
.matrix-header{position:sticky;top:0;z-index:2;background:var(--cockpit-panel)}
.matrix-row>div:first-child{position:sticky;left:0;z-index:1;background:var(--cockpit-panel);border-right:1px solid var(--line)}
.matrix-shop-head{width:100%;overflow-wrap:anywhere}.matrix-cell{flex-direction:column;align-items:stretch;cursor:default;font-size:12px}
.matrix-cell label{cursor:pointer;overflow-wrap:anywhere;flex:1}.matrix-cell label:has(:disabled){cursor:not-allowed;opacity:.8}
.matrix-cell select{width:100%;max-width:300px;min-width:0;font-size:12px}
</style>
