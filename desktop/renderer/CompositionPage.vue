<script setup lang="ts">
import {record,validShop,type DraftSKU} from './catalog/tk'
import {compositionIssue,previewListing,titleCandidates,description} from './catalog/listing'
import {computed,nextTick,onMounted,ref,watch} from 'vue'
import {Layers,Download,RefreshCw,Image,RotateCcw,Send,Search,Store,CheckSquare} from '@lucide/vue'
import AssetPreview from './AssetPreview.vue'
import TkPublish from './catalog/TkPublish.vue'
import type {ProductDraft} from './catalog/page'
import {flattenMiaoshouCategoryTree,unwrapMiaoshouCategoryTree} from './catalog/category'
import type {CollectBoxItem,Design,Profile,Publication,Shop} from './model'
type Variant={color_code:string;color_label:string;size_code:string;garment_code:string}
type Style={price?:number|string;id:string;style_version_id:string;name:string;style_code:string;variants:Variant[];attributes?:Record<string,unknown>;logistics?:Record<string,unknown>}
type TemplateRegion={side?:string;placement?:Partial<Placement>;x?:number;y?:number;width?:number;height?:number;rotation_deg?:number}
type TemplateSlot={slot_key:string;base_asset_id:string;color_code?:string;kind?:string;processing?:'print'|'original'|'pending';side?:string;regions?:TemplateRegion[]|{placements?:TemplateRegion[]}}
type Template={name:string;template_version_id:string;version_no:number;slots:TemplateSlot[]}
type ProductDetail={title:string;description:string;asset_ids:string[]}
type SizeChart={rows:{size:string;chest:string;length:string}[]}
type Override={price?:string;stock?:number}
type Draft={sku_covers?:Record<string,string>;chart_cover?:string;settings?:{category_id:string;attributes:Record<string,unknown>;package:Record<string,number>};revision?:number;weight_g?:number;cover?:string;overrides?:Record<string,Override>;id:string;style_version_id:string;template_version_id:string;version_id:string;colors:string[];print_code:string;title_th:string;description_th:string;product_detail?:ProductDetail;size_chart?:SizeChart;base:{style_code?:string;name:string;template_name:string;template_version:number;style:{logistics?:Record<string,unknown>;price:number;currency:string;weight_g:number;attributes?:Record<string,unknown>}};images:{slot_id:string;asset_id:string;kind:string;color_code:string;transform:{size_chart?:boolean;side:string;fallback?:boolean;adjustment?:Edit['adjust']}}[];skus:DraftSKU[]}
type Placement={x:number;y:number;width:number;height:number;rotation_deg:number}
type RegionAdjustment={slot_key:string;region_index?:number;side:'front'|'back';color_code?:string;placement:Placement;source?:'default'|'manual'}
type Edit={title:string;description:string;adjust:{original:boolean;scale:number;x:number;y:number};adjustments:RegionAdjustment[]}
type Pair=Edit&{template:string;design:string;key:string;name:string;code:string}
const props=defineProps<{profile:Profile;initial:string[]}>()
const emit=defineEmits<{consumed:[]}>()
const history=ref(false),busy=ref(false),notice=ref(''),error=ref('')
const products=ref<Style[]>([]),styleID=ref(''),templates=ref<Template[]>([]),prints=ref<Design[]>([]),drafts=ref<Draft[]>([])
const shops=ref<Shop[]>([]),publicationRows=ref<Publication[]>([]),collectBoxItems=ref<(CollectBoxItem&{verified?:boolean})[]>([]),publishDrafts=ref<Draft[]>([]),selectedDraftIDs=ref<string[]>([]),shopSearch=ref('')
const draftShopSelections=ref<Record<string,string[]>>({})
const search=ref(''),draftFilter=ref<'all'|'unpublished'|'failed'|'pending'|'completed'>('all')
const draftPublications=(draft:Draft)=>publicationRows.value.filter(row=>row.product_id===draft.id)
const collectBoxStateLabels:Record<string,string>={submitting:'提交中',created:'已创建',failed:'失败',uncertain:'待核实'}
const printOriginLabels:Record<string,string>={uploaded:'本地上传',generated:'AI 创作',extracted:'商品提取',ai_extraction:'商品提取'}
const composableDesign=(design:Design):boolean=>['uploaded','generated'].includes(design.origin)
const draftResult=(draft:Draft)=>{
 const rows=draftPublications(draft)
 if(!rows.length)return 'unpublished'
 if(rows.some(row=>['failed','uncertain'].includes(row.state)))return 'failed'
 if(rows.every(row=>row.state==='published'))return 'completed'
 return 'pending'
}
const matches=computed(()=>drafts.value.filter(d=>{
 const term=search.value.trim()
 const rows=draftPublications(d)
 const searchable=[d.base.style_code,d.id,d.print_code,d.base.name,d.title_th,d.description_th,d.base.template_name,...d.skus.map(s=>s.sku),...rows.map(row=>row.shop_name)]
 return (!term||searchable.some(value=>value?.toLowerCase().includes(term.toLowerCase())))&&(draftFilter.value==='all'||draftResult(d)===draftFilter.value)
}))
const shopGroups=computed(()=>{
 const keyword=shopSearch.value.trim().toLowerCase()
 const visible=shops.value.filter(shop=>validShop(shop)&&(!keyword||[shop.name,shop.platform,shop.site,shop.external_shop_id].some(v=>v.toLowerCase().includes(keyword))))
 const groups=new Map<string,Shop[]>()
 for(const shop of visible){const key=platformLabel(shop.platform);(groups.get(key)||groups.set(key,[]).get(key)!).push(shop)}
 return [...groups.entries()]
})
const availableShops=computed(()=>shopGroups.value.flatMap(([,rows])=>rows))
const selectedPublishShopIDs=computed(()=>[...new Set(Object.values(draftShopSelections.value).flat())])
const allVisibleMatrixSelected=computed(()=>availableShops.value.length>0&&publishDrafts.value.length>0&&publishDrafts.value.every(draft=>availableShops.value.every(shop=>isDraftShopSelected(draft.id,shop.id))))
const colors=ref<string[]>([]),art=ref([...props.initial]),sets=ref<string[]>([]),omit=ref<string[]>([])
const focus=ref(''),edits=ref<Record<string,Edit>>({}),color=ref(''),side=ref<'front'|'back'>('front')
const preview=ref<{url:string;original:boolean;count:number;fallback:boolean}>()
const product=computed(()=>products.value.find(p=>p.id===styleID.value))
const regionDefaults=new Map<string,RegionAdjustment[]>()
function defaultRegionAdjustments(templateID:string): RegionAdjustment[] {
 const cached=regionDefaults.get(templateID)
 if(cached)return cached.map(region=>({...region,placement:{...region.placement}}))
 const template=templates.value.find(item=>item.template_version_id===templateID)
 if(!template)return []
 const seen=new Set<string>()
 const output:RegionAdjustment[]=[]
 for(const slot of template.slots){
   const raw=Array.isArray(slot.regions)?slot.regions:slot.regions?.placements||[]
  for(const [region_index,region] of raw.entries()){
   const side=region?.side==='back'?'back':'front'
   const placement=region?.placement||region
   if(!placement||![placement.x,placement.y,placement.width,placement.height].every(Number.isFinite))continue
   const key=`${slot.slot_key}:${side}:${region_index}:${slot.color_code||''}`
   if(seen.has(key))continue
   seen.add(key)
   output.push({region_index,slot_key:slot.slot_key,side,...(slot.color_code?{color_code:slot.color_code}:{}),source:'default',placement:{x:Number(placement.x),y:Number(placement.y),width:Number(placement.width),height:Number(placement.height),rotation_deg:Number(placement.rotation_deg)||0}})
  }
 }
 regionDefaults.set(templateID,output)
 return output
}
function ensureEditAdjustments(edit:Edit,templateID:string):void {
 const defaults=defaultRegionAdjustments(templateID)
  if(!edit.adjustments?.length){if(defaults.length)edit.adjustments=defaults;return}
 const existing=new Set(edit.adjustments.map(item=>`${item.slot_key}:${item.side}:${item.region_index??0}:${item.color_code||''}`))
  const additions=defaults.filter(item=>!existing.has(`${item.slot_key}:${item.side}:${item.region_index??0}:${item.color_code||''}`))
  if(additions.length)edit.adjustments=[...edit.adjustments,...additions]
}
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
const missingTitles=ref<Record<string,string>>({})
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
  adjust:{original:true,scale:100,x:0,y:0},adjustments:defaultRegionAdjustments(t.template_version_id)})}
})))
const included=computed(()=>pairs.value.filter(p=>!omit.value.includes(p.key)))
const composeWarning=computed(()=>compositionIssue(variants.value,included.value,product.value?.price,record(product.value?.attributes?.template_prices)))
const item=computed(()=>pairs.value.find(p=>p.key===focus.value)||pairs.value[0])
const edit=computed(()=>item.value?edits.value[item.value.key]:undefined)
const sides=computed(()=>prints.value.find(d=>d.version_id===item.value?.design)?.faces.map(f=>f.side)||[])
watch(item,v=>{
 if(v&&!edits.value[v.key])edits.value[v.key]={title:v.title,description:v.description,adjust:{...v.adjust},adjustments:v.adjustments.map(region=>({...region,placement:{...region.placement}}))}
 if(v&&edits.value[v.key])ensureEditAdjustments(edits.value[v.key],v.template)
 if(!sides.value.includes(side.value))side.value=sides.value[0]||'front'
},{flush:'post'})
let seq=0
watch([item,color,side,colors,()=>edit.value?.adjust,()=>edit.value?.adjustments],()=>{preview.value=undefined;seq++},{deep:true,flush:'post'})
watch(colors,()=>{if(!colors.value.includes(color.value))color.value=colors.value[0]||''},{deep:true})
const oldRegions=ref<{key:string;items:RegionAdjustment[]}>()
function backupRegions(){
 if(edit.value&&item.value)oldRegions.value={key:item.value.key,items:JSON.parse(JSON.stringify(edit.value.adjustments))}
}
function undoRegions(){
 if(edit.value&&item.value&&oldRegions.value?.key===item.value.key){
  edit.value.adjustments=oldRegions.value.items
  oldRegions.value=undefined
 }
}
function resetRegionAdjustments():void {
 if(!item.value||!edit.value)return
 backupRegions()
 edit.value.adjustments=defaultRegionAdjustments(item.value.template)
}
function copyRegionAdjustment(index:number, scope:'same-side'|'all'):void {
 if(!edit.value)return
 const source=edit.value.adjustments[index]
 if(!source)return
 const targets=edit.value.adjustments.filter((region, targetIndex)=>targetIndex!==index&&(scope==='all'||region.side===source.side))
 if(!targets.length){notice.value='没有找到可复制的其他可印区。';return}
 if(!window.confirm('将覆盖另外 '+targets.length+' 个区域的位置和尺寸，继续吗？'))return
 const placement={...source.placement}
 backupRegions()
 targets.forEach(target=>{target.placement={...placement};target.source='manual'})
 notice.value=`已复制到 ${targets.length} 个${scope==='all'?'可印区':'同面可印区'}，请检查不同版型的边界。`
}
function regionDisplay(region:RegionAdjustment):string {
 const slotLabel=/^main/i.test(region.slot_key)?'主图':/^sku/i.test(region.slot_key)?'SKU图':/^detail/i.test(region.slot_key)?'详情图':region.slot_key
 return `${slotLabel} · 区域 ${(region.region_index??0)+1} · ${region.side==='front'?'正面':'背面'}${region.color_code?` · ${colorLabel(region.color_code)}`:''}`
}
function colorLabel(code:string):string {
 return shades.value.find(([value])=>value===code)?.[1]||code
}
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
 templates.value=[];sets.value=[];omit.value=[];edits.value={};focus.value='';color.value='';side.value='front';preview.value=undefined;regionDefaults.clear();seq++
 colors.value=shades.value.map(s=>s[0])
 if(!selectedStyleID)return
 const r=await window.pod.catalog('listTemplates',{id:selectedStyleID})
 if(token!==chooseToken||styleID.value!==selectedStyleID)return
 if(!r.ok||!Array.isArray(r.value))throw Error('无法读取商品模板')
  const materials=Array.isArray(product.value?.attributes?.product_materials)?product.value?.attributes?.product_materials as Array<Record<string,unknown>>:[]
  const modes=new Map(materials.filter(item=>typeof item.asset_id==='string').map(item=>[String(item.asset_id),item.processing==='original'||item.processing==='print'?item.processing:'pending']))
  const sides=new Map(materials.filter(item=>typeof item.asset_id==='string').map(item=>[String(item.asset_id),typeof item.side==='string'?item.side:'unknown']))
  templates.value=(r.value as Template[]).map(template=>({...template,slots:template.slots.map(slot=>({...slot,side:sides.get(slot.base_asset_id),processing:(modes.get(slot.base_asset_id)||(slot.kind==='detail'?'original':'print')) as Template['slots'][number]['processing']}))}))
 sets.value=templates.value.slice(0,1).map(t=>t.template_version_id)
}
const more=ref(false)
async function loadDrafts(append=false){
 const rows=await api<Draft[]>('list',{limit:50,offset:append?drafts.value.length:0})
 more.value=rows.length===50
 drafts.value=append?[...new Map([...drafts.value,...rows].map(d=>[d.id,d])).values()]:rows
}
async function load(){
 if(history.value){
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
   if(collectBoxReply.ok){const value=collectBoxReply.value as {items?:CollectBoxItem[]};collectBoxItems.value=Array.isArray(value.items)?value.items:[]}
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
function openPublish(rows:Draft[]|Draft){
 const selected=Array.isArray(rows)?rows:[rows]
 if(!selected.length)return
 publishDrafts.value=selected
 assessments.value={}
 draftShopSelections.value=Object.fromEntries(selected.map(draft=>{
   const restored=remembered.value[selectionKey(draft)]||[]
   return [draft.id,restored.filter(id=>shops.value.some(s=>s.id===id))]
 }))
 shopSearch.value=''
}
function openSelectedPublish(){openPublish(drafts.value.filter(d=>selectedDraftIDs.value.includes(d.id)))}
function toggleDraftShop(draftID:string,shopID:string){
 const current=new Set(draftShopSelections.value[draftID]||[])
 if(current.has(shopID))current.delete(shopID);else current.add(shopID)
 draftShopSelections.value={...draftShopSelections.value,[draftID]:[...current]}
 assessments.value={}
}
function isDraftShopSelected(draftID:string,shopID:string){return (draftShopSelections.value[draftID]||[]).includes(shopID)}
function selectAllVisibleForDraft(draftID:string){
 const ids=availableShops.value.map(shop=>shop.id)
 const current=new Set(draftShopSelections.value[draftID]||[])
 const all=ids.length>0&&ids.every(id=>current.has(id))
 for(const id of ids)all?current.delete(id):current.add(id)
 draftShopSelections.value={...draftShopSelections.value,[draftID]:[...current]}
 assessments.value={}
}
function toggleAllVisibleMatrixShops(){
 const ids=availableShops.value.map(shop=>shop.id)
 const all=allVisibleMatrixSelected.value
 draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(draft=>{
  const selected=new Set(draftShopSelections.value[draft.id]||[])
  for(const id of ids)all?selected.delete(id):selected.add(id)
  return [draft.id,[...selected]]
 }))
 assessments.value={}
}
function toggleGroup(rows:Shop[]){
 const ids=rows.map(row=>row.id),all=publishDrafts.value.every(d=>ids.every(id=>isDraftShopSelected(d.id,id)))
 draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(draft=>{
  const selected=new Set(draftShopSelections.value[draft.id]||[])
  for(const id of ids)all?selected.delete(id):selected.add(id)
  return [draft.id,[...selected]]
 }))
 assessments.value={}
}
onMounted(()=>{emit('consumed');void run(load)})
const exceptions=ref<Record<string,{price?:string;stock?:string}>>({})
type Assessment={digest?:string;reasons:string[];findings?:{code:string;path:string;message:string}[]}
const assessments=ref<Record<string,Assessment>>({})
const targets=computed(()=>publishDrafts.value.flatMap(draft=>(draftShopSelections.value[draft.id]||[]).map(id=>{
 const shop=shops.value.find(s=>s.id===id)
 const key=[draft.id,draft.revision||1,id].join(':')
 const issues:string[]=[]
 if(!shop||!validShop(shop))issues.push('目标店已不可用')
 if(collectBoxItems.value.some(r=>r.shop_id===id&&r.draft_id===draft.id&&r.state!=='failed'))issues.push('已有记录或结果待核实')
 const others=publishDrafts.value.filter(o=>o.id!==draft.id&&isDraftShopSelected(o.id,id))
 if(others.some(o=>o.title_th.trim()===draft.title_th.trim()))issues.push('同店标题重复')
 const codes=new Set(draft.skus.map(s=>s.sku))
 const matches=others.filter(o=>o.skus.some(s=>codes.has(s.sku)))
 const display=(d:Draft)=>JSON.stringify(d.images.filter(i=>i.kind==='main').map(i=>[i.asset_id===d.cover,i.slot_id||i.asset_id,i.color_code,i.transform]))
 if(matches.some(o=>o.template_version_id===draft.template_version_id||display(o)===display(draft)))issues.push('同店生产码和展示图重复，请取消一份')
 else if(matches.length)issues.push('同生产码不同展示图，请核对：'+matches.map(o=>o.base.template_name).join('、'))
 const preview=shop?previewListing(effectiveDraft(draft),shop,exceptions.value[key]||{},issues):undefined
 return {key,id,shop,draft,issues,preview}
})))
function changeException(key:string,field:'price'|'stock',event:Event){
 assessments.value={...assessments.value}
 exceptions.value[key]={...exceptions.value[key],[field]:(event.target as HTMLInputElement).value}
 delete assessments.value[key]
}
const reasons:Record<string,string>={SINGLE_CONFIG:'检查同店样板、售价、零库存和图片用途',STALE_DIGEST:'预检条件已变化',RULES_STALE:'类目规则需刷新',SHOP_CONFIG:'本店配置不完整',PRICE_INVALID:'本店售价无效',STOCK_INVALID:'本店库存无效',SHOP_UNAVAILABLE:'店铺授权或启用状态已变',INVALID_TARGET:'预检目标无效',LOCAL_INVALID:'本地校验未通过',INVALID_ASSETS:'图片或 SKU 不可用',DUPLICATE:'已提交或结果待核实',DESIGN_OR_DRAFT_LOCKED:'印花或发布稿不可用',DRAFT_MISSING:'未找到稿件',STALE_REVISION:'稿件版本已变化，请刷新',TITLE_INVALID:'泰语标题不符合长度要求',DESCRIPTION_INVALID:'商品描述为空或超过长度限制',NO_SKU:'没有可售 SKU',MAIN_IMAGE_COUNT:'主图数量不符合要求',NO_DETAIL_IMAGE:'缺少详情图'}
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
 return {draft_id:t.draft.id,shop_id:t.id,revision:t.draft.revision||1,price:v.price||undefined,
   stock:v.stock&&/^\d{1,8}$/.test(v.stock)?Number(v.stock):undefined,expected_digest:digest}
}
const submitting=ref(false)
const singleTarget=computed(()=>{
 const t=targets.value[0]
 if(targets.value.length!==1||!t||t.shop?.name!=='END.Kids'||t.shop.external_shop_id!=='20027987'||t.issues.length||!props.profile.permissions.includes('authorizeSubmission'))return
 const result=assessments.value[t.key]
 if(result?.digest&&result.reasons.length===0)return t
})
async function collectOne(){
 const t=singleTarget.value
 if(!t||!window.confirm('确认上传图片并在 END.Kids 创建 1 条真实采集箱商品？\n印花 '+t.draft.print_code+' · '+t.draft.skus.length+' 个规格 · 零库存\n本操作会占用妙手图片空间，不会正式发布。'))return
 const target=targetPayload(t,assessments.value[t.key].digest)
 submitting.value=true
 delete assessments.value[t.key]
 try{
  const r=await api<{message:string;detail_id?:string}>('collectOne',{target,confirm:true})
  notice.value=r.message+(r.detail_id?' · 详情编号 '+r.detail_id:'')
 }catch{error.value='未取得创建回执。请刷新记录并核对采集箱，勿重复提交。'}
 finally{
  submitting.value=false
  const reply=await window.pod.publications('collectBoxList',{})
  if(reply.ok)collectBoxItems.value=(reply.value as {items?:CollectBoxItem[]}).items||[]
 }
}
async function checkTargets(only?:string){
 const snapshot=targets.value
 const batch=snapshot.filter(t=>!only||t.key===only)
 const eligible=batch.filter(t=>t.shop&&validShop(t.shop))
 const prior=assessments.value
 assessments.value=only?{...prior}:{}
 const current=assessments.value
 for(const t of batch)delete current[t.key]
 for(let offset=0;offset<eligible.length;offset+=400){
  const cells=eligible.slice(offset,offset+400)
  const requests=cells.map(t=>targetPayload(t,prior[t.key]?.digest))
  const results=await api<(Assessment&{draft_id:string;shop_id:string;revision:number})[]>('preflight',{targets:requests})
  if(current!==assessments.value||targets.value!==snapshot)return
  if(!Array.isArray(results)||results.length!==cells.length)throw Error('预检未完成')
  const keys=new Set(cells.map(t=>t.key))
  for(const result of results){
   const key=[result.draft_id,result.revision,result.shop_id].join(':')
   if(!keys.delete(key)||!Array.isArray(result.reasons))throw Error('预检结果不匹配')
   current[key]=result
  }
 }
 notice.value='服务器已复核 '+eligible.length+' 个目标，仍有 '+batch.filter(t=>t.issues.length||current[t.key]?.reasons.length).length+' 个需处理，未触发创建'
}
function switchTab(value:boolean){
 history.value=value
 if(value)void run(load)
}
watch(()=>active.value.filter(j=>j.state==='saved').length,()=>{if(history.value)void run(load)})
const candidates=ref<Record<string,string[]>>({}),generating=ref('')
const changedTitles=new Set<string>()
const attempts=new Set<string>()
async function requestTitles(key:string,code:string,style_version_id:string,version_id:string,existing:string[]){
 if(attempts.has(key)&&!window.confirm('将重新调用通用 AI 并产生费用，继续吗？'))return
 attempts.add(key)
 generating.value=key;error.value=''
 try{
  const response=await window.pod.generalAI({prompt:'生成泰语标题',listing:{style_version_id,version_id}})
  if(!response.ok||response.value.finish_reason==='length')throw Error()
  return titleCandidates(response.value.content,existing,code)
 }finally{generating.value=''}
}
async function draftTitles(){
 const row=editing.value
 if(!row||generating.value)return
 try{
  const list=await requestTitles(row.id,row.print_code,row.style_version_id,row.version_id,drafts.value.filter(d=>d.id!==row.id).map(d=>d.title_th))
  if(list&&editing.value===row)candidates.value[row.id]=list
 }catch{if(editing.value===row)error.value='未取得可用标题，已保留原稿和图片。'}
}
async function suggestTitle(){
 const pair=item.value,target=edit.value
 if(!pair||!target||generating.value)return
 const before=target.title,token=chooseToken
 try{
  const fresh=await requestTitles(pair.key,pair.code,product.value?.style_version_id||'',pair.design,pairs.value.filter(p=>p.key!==pair.key).map(p=>p.title))
  if(!fresh||token!==chooseToken)return
  if(!candidates.value[pair.key]&&target.title===before&&!changedTitles.has(pair.key))target.title=fresh[0]
  candidates.value[pair.key]=fresh
 }catch{if(token===chooseToken)error.value='未取得可用标题，原文已保留。请核对额度或手填。'}
}
function submit(check:boolean){
 void run(async()=>{
 const id=seq,rows=check?[item.value]:included.value
 if(!check&&composeWarning.value)throw Error(composeWarning.value)
 if(!check&&rows.some(r=>!r.description.trim()))throw Error('请填写泰语描述。')
   const output=await api<{error?:string;missing?:string[];url:string;count:number;original:boolean;fallback:boolean}>(check?'preview':'create',{style:styleID.value,version:product.value?.style_version_id,materials:product.value?.attributes?.product_materials,pairs:rows,colors:colors.value,adjust:rows[0].adjust,adjustments:rows[0].adjustments,color:color.value,side:side.value,product_detail:product.value?.attributes?.product_detail,size_chart:product.value?.attributes?.size_chart})
  if(output.error)throw Error(output.missing?.length?`缺少可印区域：${output.missing.join('、')}`:'选中颜色缺少对应面别的模板图位，请调整颜色或模板。')
 if(check){if(id===seq)preview.value=output}
  else {notice.value='已提交 '+output.count+' 份发布稿，进度见任务中心。';omit.value=pairs.value.map(p=>p.key)}
 })
}
const editing=ref<Draft>(),skuSearch=ref(''),batchPrice=ref(''),batchStock=ref<number|string>('')
function locked(d:Draft){
 return collectBoxItems.value.some(r=>r.draft_id===d.id&&r.state!=='failed')||draftPublications(d).some(p=>p.state!=='failed')
}
function main(d:Draft){return d.images.find(i=>i.kind==='main'&&i.asset_id===d.cover)||d.images.find(i=>i.kind==='main')}
function effectiveDraft(row:Draft){
 const value=row.settings
 if(!value)return row
 const style=row.base.style
 const attributes={...style.attributes,...value.attributes}
 if(!value.attributes.pending_tk)delete attributes.pending_tk
 return {...row,base:{...row.base,style:{...style,attributes,logistics:{...style.logistics,...value.package}}}}
}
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
function configure(d:Draft){
 const style=effectiveDraft(d).base.style
 configDraft.value=JSON.parse(JSON.stringify({platform:'Tiktok shop',site:'TH',category_id:d.settings?.category_id||record(style.attributes?.miaoshou).cid||'',schema_version:'catalog-v1',
  style_code:d.base.style_code,name:d.base.name,weight_g:d.weight_g??style.weight_g,price:String(style.price),currency:style.currency,
  logistics:style.logistics||{},attributes:style.attributes||{},variants:d.skus.map(s=>({...s,color_label:s.color_code,size_label:s.size_code}))}))
 void readCategories()
}
const packageKeys={packageLength:'长',packageWidth:'宽',packageHeight:'高'}
function applyConfig(){
 const d=editing.value,c=configDraft.value
 if(!d||!c)return
 const values:Record<string,number>={}
 for(const key of Object.keys(packageKeys)){
  const n=Number(c.logistics[key])
  if(n>0&&n<=1000)values[key]=n
 }
 d.settings={category_id:String(c.category_id),package:values,attributes:Object.fromEntries(Object.entries(c.attributes).filter(([k])=>['miaoshou','miaoshou_metadata','pending_tk'].includes(k)))}
 d.weight_g=c.weight_g;configDraft.value=undefined
 notice.value='已应用至当前稿件，尚未保存'
}
const prior=ref<Draft>(),revisionNo=ref(1)
async function lookup(d:Draft){
 const [row]=await api<Draft[]>('list',{id:d.id,revision:revisionNo.value})
 if(!row||row.id!==d.id||row.revision!==revisionNo.value)throw Error('未找到这个修订')
 prior.value=row
}
function restore(d:Draft){
 if(!prior.value||prior.value.id!==d.id)return
 const old=cloneDraft(prior.value)
 old.revision=d.revision
 editing.value=old;prior.value=undefined
 notice.value='已载入历史内容，保存后将新增修订'
}
function cloneDraft(d:Draft):Draft{
 const copy:Draft=JSON.parse(JSON.stringify(d))
 copy.cover=main(d)?.asset_id
 copy.sku_covers??={}
 for(const image of copy.images)if(image.kind==='sku')copy.sku_covers[image.color_code]??=image.asset_id
 copy.weight_g??=d.base.style.weight_g
 copy.overrides??={}
 for(const row of d.skus)copy.overrides[row.sku]??={}
 return copy
}
const groupColor=ref(''),rowPrice=ref(''),rowStock=ref<number|string>('')
const filteredSkus=computed(()=>editing.value?.skus.filter(row=>(!groupColor.value||row.color_code===groupColor.value)&&row.sku.toLowerCase().includes(skuSearch.value.trim().toLowerCase()))||[])
function applyRows(){
 const values=editing.value?.overrides
 if(!values)return
 for(const row of filteredSkus.value){
  if(rowPrice.value)values[row.sku].price=rowPrice.value
  if(rowStock.value!=='')values[row.sku].stock=Number(rowStock.value)
 }
 rowPrice.value='';rowStock.value=''
}
function range(d:Draft){
 const prices=d.skus.map(row=>Number(d.overrides?.[row.sku]?.price||d.base.style.price))
 const min=Math.min(...prices),max=Math.max(...prices)
 return !prices.length?'未定价':(min===max?min:min+' ~ '+max)+' '+d.base.style.currency
}
let scrollState:{element:Element;top:number}[]=[]
function leaveEdit(){
 editing.value=undefined
 void nextTick(()=>{for(const s of scrollState)s.element.scrollTop=s.top})
}
const imageUndo=ref<Draft>()
const adjustImage=ref(-1),shift=ref({scale:100,x:0,y:0})
async function replaceImage(index:number){
 const row=editing.value
 if(!row)return
 const previous=row.images[index]
 const image=await api<Draft['images'][number]>('rerender',{id:row.id,revision:row.revision||1,index,adjust:shift.value})
 if(editing.value!==row||!image?.asset_id||image.slot_id!==previous.slot_id||image.kind!==previous.kind||image.color_code!==previous.color_code)throw Error('图片未更新，已保留原图')
 imageUndo.value=cloneDraft(row)
 row.images[index]=image
 if(row.cover===previous.asset_id)row.cover=image.asset_id
 if(row.sku_covers?.[image.color_code]===previous.asset_id)row.sku_covers[image.color_code]=image.asset_id
 if(row.chart_cover===previous.asset_id)row.chart_cover=image.asset_id
 adjustImage.value=-1
 notice.value='已重贴当前图片，保存本稿后生效'
}
function restoreImages(row:Draft){
 const last=imageUndo.value
 if(!last||last.id!==row.id)return
 row.images=last.images;row.cover=last.cover;row.sku_covers=last.sku_covers;row.chart_cover=last.chart_cover
 imageUndo.value=undefined
}
function startEdit(d:Draft){
 imageUndo.value=undefined;adjustImage.value=-1
 const ancestors=[]
 let element:Element|null=document.querySelector('.compose')
 while(element){ancestors.push({element,top:element.scrollTop});element=element.parentElement}
 if(!editing.value)scrollState=ancestors
 void nextTick(()=>document.querySelector('.revision')?.scrollIntoView({block:'start'}))
 editing.value=cloneDraft(d);skuSearch.value='';publishDrafts.value=[]
 configDraft.value=prior.value=undefined;revisionNo.value=Math.max(1,(d.revision||1)-1)
 groupColor.value='';rowPrice.value='';rowStock.value=''
}
async function saveRevision(d:Draft){
 const overrides=Object.fromEntries(Object.entries(d.overrides||{}).map(([k,v])=>[k,{price:v.price?String(v.price):undefined,stock:String(v.stock)===''?undefined:v.stock}]))
 const result=await api<{revision:number;id:string}>('revision',{revision:{id:d.id,previous:d.revision||1,request_id:crypto.randomUUID(),title_th:d.title_th,description_th:d.description_th,cover:d.cover,weight_g:d.weight_g,settings:d.settings,images:d.images,sku_covers:d.sku_covers,chart_cover:d.chart_cover,overrides}})
 if(result?.id!==d.id||result.revision!==(d.revision||1)+1)throw Error('修订未确认，请刷新后核对')
 for(const key of Object.keys(assessments.value))if(key.startsWith(d.id+':'))delete assessments.value[key]
 d.revision=result.revision;d.overrides=overrides
 drafts.value=drafts.value.map(row=>row.id===d.id?d:row)
 publishDrafts.value=[]
}
function finishEdit(mode:string){
 const d=editing.value
 if(!d)return
 const next=matches.value.slice(matches.value.findIndex(row=>row.id===d.id)+1).find(row=>!locked(row))
 void run(async()=>{
  try{await saveRevision(d)}catch{throw Error('保存未确认，请核对价格、库存或刷新稿件版本。')}
  if(mode==='save'||(mode==='next'&&!next))leaveEdit()
  else if(mode==='shops')editing.value=undefined
  if(mode==='next'&&next)startEdit(next)
  if(mode==='shops')openPublish(d)
  notice.value='已保存修订 v'+d.revision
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
 return [style.currency,meta.cid||'待配类目',Array.isArray(meta.optional_attributes)?[...meta.optional_attributes].sort().join(','):''].join(' / ')
}
const selectedBulk=computed(()=>drafts.value.filter(d=>selectedDraftIDs.value.includes(d.id)))
const bulkGroups=computed(()=>Array.from(new Set(selectedBulk.value.filter(d=>!locked(d)).map(groupOf))))
const bulkGroup=ref('')
watch(bulkGroups,groups=>{if(!groups.includes(bulkGroup.value))bulkGroup.value=groups[0]||''})
function lockReason(d:Draft){
 const state=collectBoxItems.value.find(r=>r.draft_id===d.id&&r.state!=='failed')?.state
 return state==='created'?'已入箱':state==='uncertain'?'结果待核实':state?'正在提交':'已有发布记录'
}
async function bulkEdit(){
 const selected=drafts.value.filter(d=>selectedDraftIDs.value.includes(d.id))
 const rows=selected.filter(d=>!locked(d)&&groupOf(d)===bulkGroup.value)
 if(!rows.length)throw Error('没有可批改的稿件')
 if(!window.confirm('更新 '+rows.length+' 份稿件，跳过 '+(selected.length-rows.length)+' 份锁定或其他分组稿件。保留已有单行修改。'))return
 bulkUndo.value=[]
 let count=0
 for(const row of rows){
  const d=cloneDraft(row)
  for(const v of Object.values(d.overrides||{})){
   if(batchPrice.value&&!v.price)v.price=String(batchPrice.value)
   if(batchStock.value!==''&&v.stock==null)v.stock=Number(batchStock.value)
  }
  try{await saveRevision(d);bulkUndo.value.push(row);toggleDraftSelection(row.id);count++}catch{continue}
 }
 notice.value='已保存 '+count+' 份，其余保留选中，请核对版本与锁定状态'
}
async function download(id:string){if(await api('export',{id}))notice.value='已导出图片、Excel 和商品资料。'}
async function revise(d:Draft){
 const style=products.value.find(p=>p.style_version_id===d.style_version_id)
 if(!style||!prints.value.some(p=>p.version_id===d.version_id))throw Error('商品版本或印花已不可用，原稿仍可导出。')
 styleID.value=style.id
 await choose()
 if(!templates.value.some(t=>t.template_version_id===d.template_version_id)||
   d.colors.some(c=>!shades.value.some(([code])=>code===c)))throw Error('模板版本或颜色已变更，请重新组合。')
 const key=d.version_id+':'+d.template_version_id
 changedTitles.add(key)
  edits.value[key]={title:d.title_th,description:d.description_th,adjust:{original:true,x:0,y:0,scale:100,...d.images[0].transform.adjustment},adjustments:defaultRegionAdjustments(d.template_version_id)}
 art.value=[d.version_id];sets.value=[d.template_version_id];colors.value=[...d.colors];focus.value=key
 history.value=false
 notice.value='已载入原稿参数，再次生成将保留原稿并创建新稿。'
}
</script>
<template>
<section class="compose">
 <header class="compose-head">
  <div><p class="eyebrow">商品生产工作流</p><h1>组合与发布稿</h1><small>从已审核印花和商品模板生成可追溯的独立发布稿</small></div>
  <div class="compose-context"><span class="status-dot"/>{{history?'发布稿管理':'组合贴图'}}<span v-if="active.length">· {{active.filter(j=>j.state==='saved').length}} 个任务</span></div>
 </header>
 <div class="workflow-steps" aria-label="发布工作流步骤">
  <button type="button" :class="{active:!history}" @click="switchTab(false)"><b>1</b><span>选印花与模板</span></button>
  <i aria-hidden="true"/>
  <button type="button" :class="{active:!history&&included.length>0}" @click="switchTab(false)"><b>2</b><span>确认组合</span></button>
  <i aria-hidden="true"/>
  <button type="button" :class="{active:history&&publishDrafts.length>0}" @click="switchTab(true)"><b>3</b><span>选择目标店铺</span></button>
  <i aria-hidden="true"/>
  <button type="button" :class="{active:history}" @click="switchTab(true)"><b>4</b><span>逐店预检</span></button>
 </div>
 <nav class="compose-tabs"><button :aria-pressed="!history" :disabled="busy" @click="switchTab(false)"><Layers :size="16"/>组合贴图</button><button :aria-pressed="history" :disabled="busy" @click="switchTab(true)">独立发布稿</button>
 <a v-if="active.length" href="#/inbox">任务中心 · {{active.filter(j=>j.state==='saved').length}} / {{active.length}}</a>
 <button title="刷新" :disabled="busy" @click="run(load)"><RefreshCw :size="16"/></button></nav>
 <div class="compose-summary">
  <div><small>当前商品</small><strong>{{product?.name||'尚未选择商品'}}</strong><span v-if="product">{{product.style_code}} · {{shades.length}} 色 · {{product.variants.length}} 个基础 SKU</span></div>
  <div><small>已选印花</small><strong>{{art.length}}</strong><span>已审核版本</span></div>
  <div><small>已选模板</small><strong>{{sets.length}}</strong><span>可用展示套系</span></div>
  <div><small>待生成发布稿</small><strong class="accent-number">{{included.length}}</strong><span>最多 100 份/批</span></div>
 </div>
 <p v-if="notice" role="status">{{notice}}</p><p v-if="error" role="alert">{{error}}</p>
 <form class="bar" v-for="job in active.filter(j=>j.state==='needsTitle')" :key="job.key" @submit.prevent="run(async()=>{await api('completeTitle',{id:job.key,title:missingTitles[job.key]});delete missingTitles[job.key]})">
  <label>{{job.name}} · 图片已就绪<input v-model.trim="missingTitles[job.key]" placeholder="补充泰语标题" required minlength="25" maxlength="255"></label>
  <button :disabled="busy||!/[ก-ฮ]/u.test(missingTitles[job.key]||'')">保存发布稿</button>
 </form>
 <template v-if="!history">
 <div class="layout"><div class="selection-panel">
 <div class="selection-panel-head"><div><span class="section-kicker">素材组合</span><h2>选择印花与模板</h2></div><small>{{art.length}} 印花 · {{sets.length}} 模板</small></div>
  <div class="selection-product bar"><div><b>基础商品</b><small>先确定款式和可用颜色</small></div><select :disabled="busy" v-model="styleID" @change="run(choose)"><option value="" disabled>请选择基础商品</option><option v-for="p in products" :key="p.id" :value="p.id">{{p.style_code}} · {{p.name}}</option></select><strong>{{colors.length}} 色 · {{variants.length}} SKU</strong></div>
 <section class="selection-section color-section"><div class="section-heading"><div><b>适用颜色</b><small>选择本次需要生成的服装颜色</small></div><button @click="colors=colors.length?[]:shades.map(c=>c[0])">{{colors.length?'清空颜色':'全部颜色'}}</button></div><div class="color-options"><label v-for="[code,label] in shades" :key="code" class="color-option"><input type="checkbox" v-model="colors" :value="code"><span class="color-swatch" :data-color="code"></span><span>{{label||code}}</span></label></div></section>
 <section class="selection-section"><div class="section-heading"><div><b>已审核印花</b><small>只显示可用于组合的已编号版本</small></div><button @click="art=art.length?[]:prints.map(p=>p.version_id)">{{art.length?'清空':'全选'}}</button></div>
 <p v-if="!prints.length&&!busy">暂无已通过且已编号的印花 · <a href="#/prints">印花中心</a></p>
 <div class="tiles print-tiles"><label v-for="p in prints" :key="p.version_id"><AssetPreview v-if="p.faces[0]" :id="p.faces[0].art_asset_id" alt="印花"/><span><input type="checkbox" :value="p.version_id" v-model="art"><b>{{p.print_code}}</b><em>{{printOriginLabels[p.origin]||'其他来源'}}</em></span></label></div></section>
 <section class="selection-section"><div class="section-heading"><div><b>模板套系</b><small>选择承载印花的商品图片模板</small></div><button @click="sets=sets.length?[]:templates.map(t=>t.template_version_id)">{{sets.length?'清空':'全选'}}</button></div>
 <p v-if="!templates.length&&!busy">暂无匹配模板</p>
  <div class="tiles template-tiles"><label v-for="t in templates" :key="t.template_version_id"><AssetPreview v-if="t.slots[0]" :id="t.slots[0].base_asset_id" alt="光版"/><span><input type="checkbox" v-model="sets" :value="t.template_version_id"><b>{{t.name}}</b><small>{{templateSummary(t)}}</small></span></label></div></section>
 <section class="selection-section combinations-section"><div class="section-heading"><div><b>发布组合</b><small>勾选需要生成的印花 × 模板组合</small></div><strong class="selection-count">{{included.length}} / {{pairs.length}}</strong><button @click="omit=omit.length?[]:pairs.map(p=>p.key)">{{omit.length?'全选':'清空'}}</button></div>
 <div class="list"><div class="combination-row" v-for="p in pairs" :key="p.key"><input type="checkbox" :checked="!omit.includes(p.key)" :aria-label="'选择 '+p.code+' '+p.name" @change="omit=omit.includes(p.key)?omit.filter(k=>k!==p.key):[...omit,p.key]"><button :aria-pressed="item?.key===p.key" @click="focus=p.key"><span>{{p.code}}</span><i>×</i><span>{{p.name}}</span></button></div></div>
 <p v-if="included.length>100" class="limit-note">单批最多 100 份</p>
 <p v-if="composeWarning" role="status" class="blocked">{{composeWarning}}</p>
 <button class="primary generate-button" :disabled="busy||!included.length||!variants.length||included.length>100||!!composeWarning" @click="submit(false)">生成 {{included.length}} 份发布稿</button></section>
 </div>
 <div v-if="item&&edit" class="editor">
 <div class="bar"><b>{{item.code}} · {{item.name}}</b><select v-model="color"><option v-for="c in colors" :key="c" :value="c">{{colorLabel(c)}}</option></select><select v-model="side"><option v-for="s in sides" :key="s" :value="s">{{s==='front'?'正面':'背面'}}</option></select></div>
 <div class="preview"><img v-if="preview" :src="preview.url" alt="贴图效果"><Image v-else :size="32"/></div>
 <small v-if="preview">{{preview.original?'原印花位置':'模板区域'}} · 共 {{preview.count}} 张{{preview.fallback?' · 部分图位复用光版':''}}</small>
 <div class="bar"><label><input type="checkbox" v-model="edit.adjust.original">沿用原图位置</label><button title="重置" @click="edit.adjust={original:true,x:0,y:0,scale:100}"><RotateCcw :size="16"/></button><button :disabled="busy||!colors.length" @click="submit(true)">预览合成</button></div>
 <label>水平 {{edit.adjust.x}}%<input type="range" min="-50" max="50" v-model.number="edit.adjust.x"></label>
 <label>垂直 {{edit.adjust.y}}%<input type="range" min="-50" max="50" v-model.number="edit.adjust.y"></label>
 <label>大小 {{edit.adjust.scale}}%<input type="range" min="10" max="200" v-model.number="edit.adjust.scale"></label>
  <details v-if="edit.adjustments.length" class="region-adjustments">
   <summary><b>逐区微调</b><small>高级设置 · {{edit.adjustments.length}} 个可印区</small></summary>
   <div class="line"><span v-if="oldRegions?.key===item.key"><button type="button" class="link-button" @click="undoRegions"><RotateCcw :size="14"/>撤销区域修改</button></span><button type="button" class="link-button" @click="resetRegionAdjustments"><RotateCcw :size="14"/>恢复模板默认</button></div>
   <small>只影响选中的槽位、面别和颜色，不会改动商品模板源文件。</small>
    <div v-for="(region, regionIndex) in edit.adjustments" :key="`${region.slot_key}-${region.side}-${region.region_index}-${region.color_code||''}`" class="region-adjustment">
    <div class="region-adjustment-head"><strong>{{regionDisplay(region)}}</strong><div class="region-adjustment-actions"><button type="button" class="link-button" title="复制到同一面别的区域" @click="copyRegionAdjustment(regionIndex,'same-side')">复制同面</button><button type="button" class="link-button" title="复制到当前模板全部区域" @click="copyRegionAdjustment(regionIndex,'all')">复制全部</button></div></div>
    <div class="region-number-grid"><label>X<input v-model.number="region.placement.x" type="number" min="0" max="1" step="0.01" @input="region.source='manual'"></label><label>Y<input v-model.number="region.placement.y" type="number" min="0" max="1" step="0.01" @input="region.source='manual'"></label><label>宽<input v-model.number="region.placement.width" type="number" min="0.01" max="1" step="0.01" @input="region.source='manual'"></label><label>高<input v-model.number="region.placement.height" type="number" min="0.01" max="1" step="0.01" @input="region.source='manual'"></label><label>旋转<input v-model.number="region.placement.rotation_deg" type="number" min="-180" max="180" step="1" @input="region.source='manual'"></label></div>
   </div>
  </details>
 <label>泰语标题<input maxlength="255" v-model="edit.title" @input="changedTitles.add(item.key)"></label>
 <div class="bar"><button :disabled="!!generating||busy" @click="suggestTitle">{{generating===item.key?'生成中…':candidates[item.key]?'重新生成':'AI 生成标题'}}</button><small>{{Array.from(edit.title).length}} / 255</small></div>
 <button v-for="title in candidates[item.key]" :key="title" :aria-pressed="edit.title===title" @click="edit.title=title">{{title}}</button>
 <label>商品描述<textarea v-model="edit.description" rows="3" maxlength="10000"/></label>
 <details><summary>生产 SKU · {{variants.length}}</summary><p v-for="v in variants" :key="v.garment_code">{{v.garment_code}}+@{{item.code}}</p></details>
 </div><div v-else class="preview">尚未选择组合</div></div>
 </template>
 <template v-else>
 <section v-if="editing&&configDraft" class="revision">
  <div class="bar"><h3>{{editing.base.name}} · 本稿发布配置</h3><button @click="configDraft=undefined">取消</button></div>
  <div class="bar"><label v-for="(title,k) in packageKeys" :key="k">包装{{title}}（cm）<input type="number" min="1" max="1000" step="0.1" v-model="configDraft.logistics[k]"></label></div>
  <TkPublish revision :draft="configDraft" :categories="categoryRows" :tree-error="treeFailure" :tree-busy="loadingTree" :stale-tree="oldTree" :busy="busy" @reload="readCategories(true)" @save="applyConfig"/>
 </section>
 <form v-else-if="editing&&editing.overrides" class="revision" @submit.prevent="finishEdit('save')">
 <h3>{{editing.base.name}} · {{editing.print_code}} · v{{editing.revision||1}}</h3>
 <fieldset :disabled="busy">
 <div class="bar"><button type="button" @click="configure(editing)">修改本稿类目与发布配置</button>
 <span>{{record(effectiveDraft(editing).base.style.attributes?.miaoshou_metadata).path||'类目待配置'}}</span>
 <button type="button" v-if="editing.settings" @click="editing.settings=undefined">恢复初稿配置</button></div>
 <div v-if="(editing.revision||1)>1" class="bar"><label>历史版本<input type="number" min="1" :max="(editing.revision||1)-1" v-model.number="revisionNo" @input="prior=undefined"></label>
 <button type="button" @click="run(()=>lookup(editing!))">查看历史</button>
 <template v-if="prior"><span>v{{prior.revision}} · {{prior.title_th}} · {{range(prior)}}</span><button type="button" @click="restore(editing)">载入此版</button></template></div>
 <label>泰语标题<input required maxlength="255" v-model="editing.title_th"></label>
 <div class="bar"><button type="button" :disabled="!!generating" @click="draftTitles">{{generating===editing.id?'生成中…':candidates[editing.id]?'重新生成':'AI 生成候选'}}</button><small>{{Array.from(editing.title_th).length}} / 255</small></div>
 <button v-for="title in candidates[editing.id]" type="button" :key="title" :aria-pressed="editing.title_th===title" @click="editing.title_th=title">{{title}}</button>
 <label>商品描述<textarea required rows="4" maxlength="10000" v-model="editing.description_th"/></label>
 <div class="bar"><b>本稿图片</b><button type="button" v-if="imageUndo" @click="restoreImages(editing)">撤回重贴</button></div>
 <div class="tiles"><div v-for="(image,i) in editing.images" :key="image.asset_id">
  <AssetPreview :id="image.asset_id" alt="本稿图片"/>
  <label v-if="image.kind==='main'"><input type="radio" v-model="editing.cover" :value="image.asset_id">主图</label>
  <label v-else-if="image.kind==='sku'&&editing.sku_covers"><input type="radio" v-model="editing.sku_covers[image.color_code]" :value="image.asset_id">{{image.color_code}} 选色图</label>
  <label v-else><input type="radio" v-model="editing.chart_cover" :value="image.asset_id">尺码图</label>
  <button type="button" v-if="!image.transform.size_chart" @click="adjustImage=adjustImage===i?-1:i;shift={scale:100,x:0,y:0}">{{adjustImage===i?'收起':'单图重贴'}}</button>
 </div></div>
 <div class="bar" v-if="adjustImage>=0">
  <label>缩放 %<input type="number" min="10" max="200" v-model.number="shift.scale"></label>
  <label>左右 %<input type="number" min="-50" max="50" v-model.number="shift.x"></label>
  <label>上下 %<input type="number" min="-50" max="50" v-model.number="shift.y"></label>
  <button type="button" @click="run(()=>replaceImage(adjustImage))">应用到第 {{adjustImage+1}} 张</button>
 </div>
 <div class="bar"><label>包裹重量（克）<input required type="number" min="1" max="100000" v-model.number="editing.weight_g"></label><label>筛选 SKU<input type="search" v-model="skuSearch"></label></div>
 <div class="bar"><select aria-label="按颜色筛选" v-model="groupColor"><option value="">全部颜色</option><option v-for="code in new Set(editing.skus.map(s=>s.color_code))" :key="code">{{code}}</option></select>
 <input v-model.trim="rowPrice" placeholder="统一售价" inputmode="decimal"><input type="number" min="0" placeholder="统一库存" v-model.number="rowStock">
 <button type="button" :disabled="!filteredSkus.length||(!rowPrice&&rowStock==='')" @click="applyRows">应用到 {{filteredSkus.length}} 个 SKU</button></div>
 <div class="sku-lines"><div class="bar" v-for="v in filteredSkus" :key="v.sku"><strong>{{v.sku}}</strong>
 <label>售价 {{editing.base.style.currency}}<input inputmode="decimal" :placeholder="String(editing.base.style.price)" v-model="editing.overrides[v.sku].price"></label>
 <label>库存<input type="number" min="0" :placeholder="String(record(editing.base.style.attributes?.miaoshou_metadata).stock??'未设置')" v-model.number="editing.overrides[v.sku].stock"></label></div></div>
 <div class="bar"><button type="button" @click="leaveEdit">放弃修改</button><button type="submit">保存本稿</button><button type="button" @click="finishEdit('next')">保存并下一份</button><button class="primary" type="button" @click="finishEdit('shops')">保存并选店</button></div>
 </fieldset>
 </form>
 <template v-else>
 <div class="bar"><input type="search" v-model="search" placeholder="完整 SKU、印花编号、商品、店铺或稿号" aria-label="查找发布稿" size="34"><select v-model="draftFilter" aria-label="发布稿结果筛选"><option value="all">全部结果</option><option value="unpublished">未投店</option><option value="pending">进行中</option><option value="failed">失败或待核实</option><option value="completed">已完成</option></select><small>{{matches.length}} 份 · 已选 {{selectedDraftIDs.length}} 份</small><button :disabled="busy||!selectedDraftIDs.length" @click="openSelectedPublish"><Store :size="16"/>批量选择店铺</button><a href="#/inbox">打开任务中心</a></div>
 <button v-if="bulkUndo.length" :disabled="busy" @click="run(revertBatch)"><RotateCcw :size="14"/>撤销上次批量修改</button>
 <div v-if="selectedDraftIDs.length" class="bar"><span v-for="d in selectedBulk.filter(locked)" :key="d.id">{{d.print_code}} · {{lockReason(d)}}</span>
 <select v-if="bulkGroups.length" v-model="bulkGroup" aria-label="批改分组"><option v-for="(key,i) in bulkGroups" :key="key" :value="key">第 {{i+1}} 组 · {{key.split(' / ').slice(0,2).join(' / ')}} · {{selectedBulk.filter(d=>!locked(d)&&groupOf(d)===key).length}} 稿</option></select>
 <input aria-label="统一售价" inputmode="decimal" v-model="batchPrice" placeholder="统一售价"><input aria-label="统一库存" type="number" min="0" v-model.number="batchStock" placeholder="统一库存"><button :disabled="busy||(!batchPrice&&batchStock==='')" @click="run(bulkEdit)">批量修改</button></div>
 <p v-if="!matches.length&&!busy">{{search?'没有匹配的发布稿':'暂无发布稿'}}</p>
 <section v-if="collectBoxItems.length" class="collect-box-status" aria-label="妙手采集箱记录"><div class="bar"><b>妙手采集箱记录</b><small>最近 {{collectBoxItems.length}} 条</small></div><div class="collect-box-grid"><div v-for="item in collectBoxItems.slice(0,20)" :key="item.id" class="collect-box-row"><span>{{item.draft_id.slice(0,8)}} · 店铺 {{item.shop_id.slice(0,8)}}</span><strong :class="{ready:item.state==='created',blocked:['failed','uncertain'].includes(item.state)}">{{item.state==='created'?(item.verified?'已创建 · 已核实':'已创建 · 待核实'):collectBoxStateLabels[item.state]||item.state}}</strong><small v-if="item.detail_id">详情 {{item.detail_id}}</small><small v-if="item.last_error" class="blocked">{{item.last_error}}</small></div></div></section>
 <details v-for="d in matches" :key="d.id" class="draft">
 <summary><AssetPreview v-if="main(d)" :id="main(d)!.asset_id" alt="主图"/>{{d.base.name}} · {{d.print_code}} · {{d.base.template_name}} v{{d.base.template_version}} · 修订 {{d.revision||1}} · 稿号 {{d.id.slice(0,8)}} · {{d.skus.length}} SKU · {{range(d)}}</summary>
 <div class="bar"><label class="draft-pick"><input type="checkbox" :checked="selectedDraftIDs.includes(d.id)" @change="toggleDraftSelection(d.id)"/>批量选择</label><button :disabled="busy||locked(d)" @click="startEdit(d)">编辑本稿</button><b>{{d.title_th}}</b><button :disabled="busy" @click="run(()=>revise(d))"><Layers :size="16"/>微调另存</button><button :disabled="busy" @click="run(()=>download(d.id))"><Download :size="16"/>导出资料包</button><button class="primary" :disabled="busy" @click="openPublish(d)"><Send :size="16"/>选店预检</button></div>
 <p>{{d.description_th}}</p><small>{{range(d)}} · {{d.weight_g??d.base.style.weight_g}} g</small>
 <div class="draft-meta"><span>详情：{{d.product_detail?.title||(d.product_detail?.description?.trim()||d.product_detail?.asset_ids?.length?'已维护':'未维护')}}</span><span>尺码：{{d.size_chart?.rows?.length||0}} 行</span><span>历史投店：{{draftPublications(d).length?`${draftPublications(d).filter(row=>row.state==='published').length}/${draftPublications(d).length} 已完成`:'未投店'}}</span></div>
 <div class="tiles"><div v-for="img in d.images" :key="img.asset_id"><AssetPreview :id="img.asset_id" alt="发布图片"/>{{img.kind==='main'?'主图':img.kind==='detail'?'详情':'SKU'}} {{img.color_code}} {{img.transform.side==='front'?'正面':'背面'}}{{img.transform.fallback?' · 复用':''}}</div></div>
 <p>{{d.skus.map(s=>s.sku).join(' · ')}}</p></details>
 <button v-if="more" :disabled="busy" @click="run(()=>loadDrafts(true))">加载更多发布稿</button>
 </template>
 <div v-if="publishDrafts.length" class="publish-panel">
   <div class="bar"><div><b><Store :size="16"/>选择目标店铺</b><small>{{publishDrafts.length}} 份发布稿 · {{selectedPublishShopIDs.length}} 家店铺 · {{matrixTaskCount}} 条任务</small></div><button title="关闭" aria-label="关闭投店面板" @click="publishDrafts=[]">×</button></div>
   <div class="bar"><label class="search"><Search :size="16"/><input v-model="shopSearch" type="search" placeholder="搜索店铺、平台或站点" aria-label="搜索店铺"/></label><button @click="toggleAllVisibleMatrixShops"><CheckSquare :size="16"/>{{allVisibleMatrixSelected?'清除当前选择':'全选当前店铺'}}</button><small>矩阵已选 {{matrixTaskCount}} 条任务</small></div>
  <div v-if="!shopGroups.length" class="empty-shops">暂无可投递店铺，请先在店铺库同步或启用店铺。</div>
   <div v-if="availableShops.length" class="matrix-wrap" role="table" aria-label="发布稿与目标店铺矩阵">
    <div class="matrix-row matrix-header" :style="{'--shop-count': availableShops.length}" role="row"><div role="columnheader">发布稿 / 模板</div><div v-for="shop in availableShops" :key="shop.id" role="columnheader"><button class="matrix-shop-head" type="button" @click="toggleGroup([shop])">{{shop.name}}<small>{{platformLabel(shop.platform)}} · {{shop.site}}</small></button></div><div role="columnheader">小计</div></div>
    <div v-for="draft in publishDrafts" :key="draft.id" class="matrix-row" :style="{'--shop-count': availableShops.length}" role="row">
     <div class="matrix-draft" role="rowheader"><AssetPreview v-if="main(draft)" :id="main(draft)!.asset_id" alt="发布稿首图"/><span><strong>{{draft.print_code}}</strong><small>{{draft.base.name}} · {{draft.base.template_name}}</small><button type="button" class="link-button" @click="selectAllVisibleForDraft(draft.id)">{{availableShops.every(shop=>isDraftShopSelected(draft.id,shop.id))?'清除本稿店铺':'本稿全选'}}</button></span></div>
     <label v-for="shop in availableShops" :key="`${draft.id}-${shop.id}`" class="matrix-cell" :class="{selected:isDraftShopSelected(draft.id,shop.id)}"><input type="checkbox" :checked="isDraftShopSelected(draft.id,shop.id)" @change="toggleDraftShop(draft.id,shop.id)"/><span>{{isDraftShopSelected(draft.id,shop.id)?'已选择':'未选择'}}</span></label>
     <strong class="matrix-total">{{(draftShopSelections[draft.id]||[]).length}} 条</strong>
    </div>
   </div>
   <div v-if="selectedPublishShopIDs.length" class="preflight-list"><strong>店铺预检</strong><div v-for="check in shopChecks" :key="check.shop?.id || 'missing'" class="preflight-row"><span>{{check.shop?.name || '未知店铺'}}</span><span :class="check.ready?'ready':'blocked'">{{check.ready?'已启用且授权有效':check.shop?.removed?'已移除':check.shop?.auth_state!=='active'?'未授权或授权过期':'未启用'}}</span></div></div>
   <div class="preflight-list"><strong>逐店预检 · {{targets.length}} 个目标</strong>
    <details v-if="issueGroups.length"><summary>按问题查看 · {{issueGroups.length}} 类</summary>
     <div class="bar" v-for="[label,keys] in issueGroups" :key="label"><button @click="revealIssue(keys[0])">{{label}} · {{keys.length}}</button></div>
    </details>
    <details v-for="t in targets" :key="t.key" :id="t.key" class="target-review">
     <summary>{{t.draft.print_code}} · {{t.shop?.name||'店铺不可用'}} · <span :class="(t.issues.length||assessments[t.key]?.reasons.length)?'blocked':'ready'">{{t.issues[0]||'本地检查通过'}}{{t.issues.length>1?' 等 '+t.issues.length+' 项':''}}</span><small v-if="assessments[t.key]"> · {{assessments[t.key].reasons.length?assessments[t.key].reasons.map(r=>reasons[r]||r).join('；'):'服务器已核对通过'}}</small></summary>
     <div class="bar"><label>本店售价 {{t.draft.base.style.currency}}<input :value="exceptions[t.key]?.price" inputmode="decimal" :placeholder="String(t.draft.base.style.price)" @input="changeException(t.key,'price',$event)"></label>
     <label>本店库存<input :value="exceptions[t.key]?.stock" type="number" min="0" placeholder="跟随发布稿" @input="changeException(t.key,'stock',$event)"></label>
     <button :disabled="busy" @click="run(()=>checkTargets(t.key))">单独复测</button><button :disabled="busy||locked(t.draft)" @click="startEdit(t.draft)">修正本稿</button>
     <button @click="delete exceptions[t.key];delete assessments[t.key]">恢复继承</button><button @click="toggleDraftShop(t.draft.id,t.id)">取消选择</button></div>
     <p v-for="issue in t.issues" :key="issue" class="blocked">{{issue}}</p>
      <p v-for="finding in assessments[t.key]?.findings||[]" :key="finding.code+'-'+finding.path" class="blocked">{{finding.path}}：{{finding.message}}</p>
     <details v-if="t.preview"><summary>请求预览 · 图片未转存</summary><pre>{{JSON.stringify(t.preview,null,2)}}</pre></details>
    </details>
   </div>
   <div class="publish-footer"><b>{{selectedPublishShopIDs.length}} 家店铺 · {{matrixTaskCount}} 个目标 · {{selectedPublishShopIDs.filter(id=>!availableShops.some(s=>s.id===id)).length}} 家已隐藏</b>
    <div class="publish-actions"><button :disabled="busy||!matrixTaskCount" @click="run(checkTargets)">重新核对</button><button :disabled="busy||!singleTarget" @click="run(collectOne)">{{submitting?'正在转存并创建…':'创建到妙手采集箱'}}</button></div></div>
  <p class="muted">{{submitting?'正在核对创建结果，请勿重复提交。':singleTarget?'确认后创建 1 条采集箱商品，不会正式上架。':'仅开放 END.Kids 单稿零库存试点，须先通过预检。'}}</p>
 </div>
 </template>
</section>
</template>
<style scoped>
.target-review{padding:12px 0;border-bottom:1px solid var(--line);min-width:0}
.target-review summary{cursor:pointer;overflow-wrap:anywhere}
.target-review pre{max-height:380px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.draft>summary{display:flex;align-items:center;gap:10px;min-height:68px;padding:10px 14px;overflow:hidden}
.draft>summary :deep(.asset-preview){display:grid;width:58px;height:58px;min-width:58px;aspect-ratio:1;flex:none;overflow:hidden;border:1px solid var(--line);border-radius:7px;background:#fff}
.draft>summary :deep(.asset-preview img){display:block;width:100%;height:100%;margin:0;object-fit:contain}
.revision fieldset{border:0;margin:0;padding:0;min-width:0;display:grid;gap:14px}
.revision label{display:grid;gap:6px;min-width:0}
.revision .sku-lines{max-height:38vh;overflow:auto}
.sku-lines .bar{padding:8px 0;border-bottom:1px solid var(--line)}
.sku-lines strong{flex:1;overflow-wrap:anywhere}
.draft summary :deep(img){width:44px;height:44px;vertical-align:middle;object-fit:contain;margin-right:10px}
 .compose{font-size:13px;overflow-wrap:anywhere}
 .compose-head{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;border-bottom:1px solid var(--line);padding-bottom:22px;margin-bottom:12px}.compose-head h1{margin:2px 0 4px;font-size:29px}.eyebrow{margin:0;color:var(--accent);font-size:12px}.compose-context{display:flex;align-items:center;gap:8px;color:var(--muted);white-space:nowrap}.status-dot{width:8px;height:8px;border-radius:50%;background:var(--accent)}
 .workflow-steps{display:flex;align-items:center;gap:10px;padding:12px 0 16px;border-bottom:1px solid var(--line)}.workflow-steps button{display:flex;align-items:center;gap:8px;color:var(--muted);border:1px solid var(--line);background:var(--cockpit-input);border-radius:7px;padding:6px 10px}.workflow-steps button b{display:grid;place-items:center;width:24px;height:24px;border:1px solid var(--line);border-radius:50%;font-size:12px}.workflow-steps button.active{border-color:var(--accent);color:var(--accent)}.workflow-steps button.active b{border-color:var(--accent);background:var(--soft)}.workflow-steps i{height:1px;background:var(--line);flex:1;min-width:22px}.compose-tabs{margin-top:4px}
 .compose-summary{display:grid;grid-template-columns:2fr repeat(3,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin:8px 0 12px}.compose-summary>div{display:grid;gap:4px;padding:12px 14px;background:var(--cockpit-input);min-width:0}.compose-summary strong{font-size:18px;overflow-wrap:anywhere}.compose-summary span{color:var(--muted);font-size:12px}.accent-number{color:var(--accent)}
 nav,.bar,label{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
nav,.bar{padding:10px 0}
nav,.draft{border-bottom:1px solid var(--line)}
nav button:last-child{margin-left:auto}
button{padding:8px 10px}
button[aria-pressed=true],a{color:var(--accent);background:var(--cockpit-input)}
input,select,textarea{accent-color:var(--accent);min-width:0;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px;padding:8px;font:inherit}
.layout{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(320px,1fr);gap:24px}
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
 .section-heading>div{display:grid;gap:3px;min-width:0}.section-heading b{font-size:13px}.section-heading small{font-size:11px}.section-heading button{margin-left:auto;padding:5px 8px;color:var(--muted);background:var(--cockpit-input);border-color:var(--line);font-size:11px}.section-heading button:hover{color:var(--accent);background:var(--cockpit-bg);border-color:var(--accent)}
 .selection-count{margin-left:auto;color:var(--accent);font-size:12px;font-variant-numeric:tabular-nums}.selection-count+button{margin-left:0}
 .color-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:7px}
 .color-option{display:flex;align-items:center;gap:7px;min-width:0;padding:7px 8px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-bg);cursor:pointer;font-size:12px;transition:border-color .15s,background .15s}
 .color-option:has(:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--cockpit-bg));color:var(--accent)}.color-option input{margin:0}.color-swatch{width:13px;height:13px;flex:none;border:1px solid #8a969d;border-radius:50%;background:#85919a}.color-swatch[data-color*=black]{background:#17191c;border-color:#17191c}.color-swatch[data-color*=white]{background:#fff}.color-swatch[data-color*=red]{background:#d85858;border-color:#d85858}.color-swatch[data-color*=pink]{background:#e7a7b9;border-color:#e7a7b9}.color-swatch[data-color*=blue]{background:#718fb9;border-color:#718fb9}.color-swatch[data-color*=green]{background:#77a38d;border-color:#77a38d}.color-swatch[data-color*=yellow]{background:#e1bf67;border-color:#e1bf67}
 .selection-section .tiles{grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:10px;max-height:236px;padding:1px;scrollbar-width:thin}
 .selection-section .template-tiles{grid-template-columns:repeat(auto-fill,minmax(180px,220px));justify-content:start;max-height:280px}
 .selection-section .template-tiles>label{min-width:0}
 .selection-section .tiles label,.selection-section .tiles>div{gap:5px;padding:5px;border:1px solid transparent;border-radius:7px;background:var(--cockpit-bg);transition:border-color .15s,background .15s}
 .selection-section .tiles label:hover,.selection-section .tiles>div:hover{border-color:color-mix(in srgb,var(--accent) 55%,var(--line))}.selection-section .tiles label:has(:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--cockpit-bg))}
 .selection-section .tiles .asset-preview{border-radius:4px;background:#fff}.selection-section .tiles label>span:last-child,.selection-section .tiles>div{font-size:11px}.selection-section .tiles label>span:last-child{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles label>span:last-child em{font-style:normal;color:var(--muted);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles input{flex:none;margin:0}.template-tiles label>span:last-child{display:grid;gap:3px;white-space:normal}.template-tiles label>span:last-child small{font-size:10px;line-height:1.35;white-space:normal}
 .combinations-section{background:var(--cockpit-bg)}.combinations-section .list{display:grid;gap:5px;max-height:190px;padding-right:2px}.combination-row{display:grid;grid-template-columns:18px minmax(0,1fr);align-items:center;gap:7px}.combination-row>input{margin:0}.combination-row>button{display:flex;align-items:center;gap:8px;min-width:0;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);text-align:left;font-size:12px}.combination-row>button:hover,.combination-row>button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}.combination-row>button i{color:var(--muted);font-style:normal}.limit-note{margin:8px 0;color:#d98c62;font-size:11px}.generate-button{width:100%;margin-top:10px;padding:10px 12px}
.editor{border-left:1px solid var(--line);padding-left:20px;min-width:0}
.editor>label{margin:12px 0}
.editor input:not([type=checkbox]),textarea{flex:1}
 .region-adjustments{border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:0;margin:14px 0}.region-adjustments>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 0}.region-adjustments .line{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 2px}.region-adjustments>small{display:block;padding:8px 2px}.region-adjustment{display:grid;gap:8px;border-top:1px solid var(--line);padding:10px 2px}.region-adjustment:first-of-type{margin-top:8px}.region-adjustment-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.region-adjustment-actions{display:flex;gap:8px;flex-wrap:wrap}.region-number-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}.region-number-grid label{display:grid;gap:4px;color:var(--muted);font-size:11px}.region-number-grid input{width:100%;padding:6px;font-size:12px}.link-button{display:inline-flex;align-items:center;gap:4px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(116px,1fr));gap:12px;overflow:auto;max-height:310px}
.tiles label,.tiles>div{align-content:start;display:grid;gap:6px;cursor:pointer}
.tiles label:has(:checked){color:var(--accent)}
.list{max-height:300px;overflow:auto;margin-bottom:12px}
.list .bar{padding:2px 0}
.preview{display:grid;place-items:center;background:var(--cockpit-input);color:var(--muted);min-height:230px;border-radius:6px}
.preview img{width:100%;max-height:360px;object-fit:contain}
summary{cursor:pointer;display:block;padding:12px 0}
 .publish-panel{margin:18px 0;padding:18px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:8px}.matrix-wrap{overflow:auto;border:1px solid var(--line);background:var(--cockpit-bg);margin:14px 0}.matrix-row{display:grid;grid-template-columns:minmax(220px,1.6fr) repeat(var(--shop-count),minmax(122px,1fr)) 64px;min-width:760px;border-bottom:1px solid var(--line)}.matrix-row:last-child{border-bottom:0}.matrix-row>div,.matrix-row>label,.matrix-row>strong{min-width:0;padding:11px 10px}.matrix-header{color:var(--muted);font-size:12px;background:var(--cockpit-panel)}.matrix-shop-head{display:grid;gap:2px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:6px;padding:8px;text-align:left;color:inherit;white-space:normal}.matrix-shop-head:hover{color:var(--accent);background:var(--cockpit-bg);border-color:var(--accent)}.matrix-shop-head small{font-size:11px}.matrix-draft{display:flex;align-items:center;gap:9px}.matrix-draft .asset-preview{width:44px;height:52px;flex:none;background:#fff}.matrix-draft span{display:grid;gap:2px;min-width:0}.matrix-draft small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.link-button{border:1px solid var(--line);background:var(--cockpit-input);border-radius:6px;color:var(--accent);padding:4px 8px;font-size:11px}.matrix-cell{display:flex;align-items:center;justify-content:center;gap:7px;border-left:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer}.matrix-cell.selected{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent)}.matrix-cell input{margin:0}.matrix-total{text-align:center;color:var(--accent);font-variant-numeric:tabular-nums}.matrix-wrap+.preflight-list{margin-top:12px}
.publish-panel .bar>div{display:grid;gap:4px}.publish-panel .bar>div b{display:flex;align-items:center;gap:8px}.publish-panel .bar>button:last-child{margin-left:auto}
.publish-panel .muted,.publish-panel small,.empty-shops{color:var(--muted)}
.draft-meta{display:flex;gap:14px;flex-wrap:wrap;color:var(--muted);font-size:12px;margin:6px 0}
.search{display:flex;align-items:center;gap:6px;flex:1;min-width:220px}.search input{flex:1}
.shop-group{border-top:1px solid var(--line);padding:10px 0}.shop-group .bar{padding:4px 0}.shop-group .bar button{margin-left:auto}
.shop-choice{display:grid;grid-template-columns:20px minmax(120px,1fr) auto;gap:8px;padding:9px 8px;border-radius:5px}.shop-choice:hover{background:color-mix(in srgb,var(--accent) 8%,transparent)}.shop-choice small{justify-self:end}
.publish-footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);padding-top:14px;margin-top:12px}.empty-shops{padding:24px;text-align:center}
.publish-actions{display:flex;gap:8px;flex-wrap:wrap}.draft-pick{margin-right:auto}.preflight-list{display:grid;gap:6px;border:1px solid var(--line);padding:10px;border-radius:6px;margin-bottom:10px}.preflight-row{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-top:1px solid var(--line)}.preflight-row:first-of-type{border-top:0}.ready{color:#21864b}.blocked{color:#bd3f3f}
.collect-box-status{margin:14px 0;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}.collect-box-status .bar{margin:0 0 8px}.collect-box-grid{display:grid;gap:6px}.collect-box-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 0;border-top:1px solid var(--line);font-size:11px}.collect-box-row:first-child{border-top:0}.collect-box-row span{min-width:190px}.collect-box-row small{color:var(--muted)}
  @media(max-width:760px){.compose-head{align-items:flex-start;flex-direction:column}.compose-head h1{font-size:25px}.workflow-steps span{display:none}.workflow-steps{gap:6px}.compose-summary{grid-template-columns:1fr 1fr}.compose-summary>div:first-child{grid-column:1/-1}.selection-panel-head{align-items:flex-start;flex-direction:column;padding:14px}.selection-product{grid-template-columns:1fr;gap:8px;padding:12px 14px}.selection-product>strong{justify-self:start}.selection-section{padding:13px 14px}.section-heading{align-items:flex-start}.shop-choice{grid-template-columns:20px 1fr}.shop-choice small{grid-column:2}.publish-footer{align-items:flex-start;gap:12px;flex-direction:column}}
small{color:var(--muted)}
@media(max-width:850px){.layout{grid-template-columns:1fr}.editor{border:0;padding:0}}
</style>
