<script setup lang="ts">
import {configForDraft,record,validShop,type DraftSKU} from './catalog/tk'
import {computed,onMounted,ref,watch} from 'vue'
import {Layers,Download,RefreshCw,Image,RotateCcw,Send,Search,Store,CheckSquare} from '@lucide/vue'
import AssetPreview from './AssetPreview.vue'
import type {CollectBoxItem,Design,Profile,Publication,Shop} from './model'
type Variant={color_code:string;color_label:string;size_code:string;garment_code:string}
type Style={id:string;style_version_id:string;name:string;style_code:string;variants:Variant[];attributes?:Record<string,unknown>;logistics?:Record<string,unknown>}
type TemplateRegion={side?:string;placement?:Partial<Placement>;x?:number;y?:number;width?:number;height?:number;rotation_deg?:number}
type TemplateSlot={slot_key:string;base_asset_id:string;color_code?:string;kind?:string;processing?:'print'|'original'|'pending';side?:string;regions?:TemplateRegion[]|{placements?:TemplateRegion[]}}
type Template={name:string;template_version_id:string;version_no:number;slots:TemplateSlot[]}
type ProductDetail={title:string;description:string;asset_ids:string[]}
type SizeChart={rows:{size:string;chest:string;length:string}[]}
type Draft={id:string;style_version_id:string;template_version_id:string;version_id:string;colors:string[];print_code:string;title_th:string;description_th:string;product_detail?:ProductDetail;size_chart?:SizeChart;base:{name:string;template_name:string;template_version:number;style:{price:number;currency:string;weight_g:number;attributes?:Record<string,unknown>}};images:{asset_id:string;kind:string;color_code:string;transform:{side:string;fallback?:boolean;adjustment?:Edit['adjust']}}[];skus:DraftSKU[]}
type Placement={x:number;y:number;width:number;height:number;rotation_deg:number}
type RegionAdjustment={slot_key:string;side:'front'|'back';color_code?:string;placement:Placement}
type Edit={title:string;description:string;adjust:{original:boolean;scale:number;x:number;y:number};adjustments:RegionAdjustment[]}
type Pair=Edit&{template:string;design:string;key:string;name:string;code:string}
const props=defineProps<{profile:Profile;initial:string[]}>()
const emit=defineEmits<{consumed:[]}>()
const history=ref(false),busy=ref(false),notice=ref(''),error=ref('')
const products=ref<Style[]>([]),styleID=ref(''),templates=ref<Template[]>([]),prints=ref<Design[]>([]),drafts=ref<Draft[]>([])
const shops=ref<Shop[]>([]),publicationRows=ref<Publication[]>([]),collectBoxItems=ref<CollectBoxItem[]>([]),publishDrafts=ref<Draft[]>([]),selectedDraftIDs=ref<string[]>([]),shopSearch=ref(''),selectedShops=ref<string[]>([]),publishing=ref(false)
const draftShopSelections=ref<Record<string,string[]>>({})
const search=ref(''),draftFilter=ref<'all'|'unpublished'|'failed'|'pending'|'completed'>('all')
const draftPublications=(draft:Draft)=>publicationRows.value.filter(row=>row.product_id===draft.id)
const collectBoxStateLabels:Record<string,string>={submitting:'提交中',created:'已创建',failed:'失败',uncertain:'待核实'}
const printOriginLabels:Record<string,string>={uploaded:'本地上传',generated:'AI 创作',extracted:'商品提取',ai_extraction:'商品提取'}
// 已审核的本地上传、AI 创作和商品提取印花都可以参与组合贴图。
const composableDesign=(design:Design):boolean=>['uploaded','generated','extracted','ai_extraction'].includes(design.origin)
function collectBoxConfigFor(draft:Draft):Record<string,unknown>|null {
 const raw=draft.base.style.attributes?.miaoshou
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
 const weight=Number(draft.base.style.weight_g||0)/1000
 try{
  return {...configForDraft(draft.base.style.attributes||{},draft.skus,Number(draft.base.style.price),weight),title:draft.title_th,notes:draft.description_th,weight}
 }catch{return null}
}
function collectBoxConfigMessage(draft:Draft):string {
 const metadata=record(draft.base.style.attributes?.miaoshou_metadata)
 if(metadata.version===2){
  const ids=draftShopSelections.value[draft.id]||[]
  if(ids.some(id=>!metadata.warehouses||!record(metadata.warehouses)[shops.value.find(s=>s.id===id)?.external_shop_id||'']))return '所选店铺未配置仓库'
  if(!(Date.parse(String(metadata.fetched_at))>Date.now()-86400000))return '妙手资料已超过一天，请刷新配置并更新发布稿'
 }
 const config=collectBoxConfigFor(draft)
 if(!config)return metadata.version===2?'请核对颜色尺码映射和库存':'未保存妙手配置'
 const missing=['cid','packageLength','packageWidth','packageHeight','skuPropertyList','skuMap'].filter(key=>{
  const value=config[key]
  return value===undefined||value===null||value===''||(Array.isArray(value)&&!value.length)||(typeof value==='object'&&!Array.isArray(value)&&!Object.keys(value as Record<string,unknown>).length)
 })
 return missing.length?`缺少${missing.join('、')}`:'配置完整'
}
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
 const searchable=[d.id,d.print_code,d.base.name,d.title_th,d.description_th,d.base.template_name,...d.skus.map(s=>s.sku),...rows.map(row=>row.shop_name)]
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
  for(const region of raw){
   const side=region?.side==='back'?'back':'front'
   const placement=region?.placement||region
   if(!placement||![placement.x,placement.y,placement.width,placement.height].every(Number.isFinite))continue
   const key=`${slot.slot_key}:${side}:${slot.color_code||''}`
   if(seen.has(key))continue
   seen.add(key)
   output.push({slot_key:slot.slot_key,side,...(slot.color_code?{color_code:slot.color_code}:{}),placement:{x:Number(placement.x),y:Number(placement.y),width:Number(placement.width),height:Number(placement.height),rotation_deg:Number(placement.rotation_deg)||0}})
  }
 }
 regionDefaults.set(templateID,output)
 return output
}
function ensureEditAdjustments(edit:Edit,templateID:string):void {
 const defaults=defaultRegionAdjustments(templateID)
  if(!edit.adjustments?.length){if(defaults.length)edit.adjustments=defaults;return}
 const existing=new Set(edit.adjustments.map(item=>`${item.slot_key}:${item.side}:${item.color_code||''}`))
  const additions=defaults.filter(item=>!existing.has(`${item.slot_key}:${item.side}:${item.color_code||''}`))
  if(additions.length)edit.adjustments=[...edit.adjustments,...additions]
}
function draftCheckMessage(d:Draft): string {
 const missing:string[]=[]
 if(!d.title_th?.trim())missing.push('标题')
 if(!d.description_th?.trim())missing.push('描述')
 if(!d.images?.length)missing.push('商品图片')
 if(!d.skus?.length)missing.push('SKU')
 if(!d.product_detail?.title?.trim()||!d.product_detail?.description?.trim())missing.push('详情描述')
 if(!d.size_chart?.rows?.length)missing.push('尺码表')
 return missing.length?`缺少${missing.join('、')}`:'资料完整'
}
const publishChecks=computed(()=>publishDrafts.value.map(d=>({draft:d,ready:draftCheckMessage(d)==='资料完整',message:draftCheckMessage(d)})))
const publishReady=computed(()=>publishChecks.value.length>0&&publishChecks.value.every(item=>item.ready))
const collectBoxChecks=computed(()=>publishDrafts.value.map(draft=>({draft,ready:collectBoxConfigMessage(draft)==='配置完整',message:collectBoxConfigMessage(draft)})))
const collectBoxReady=computed(()=>collectBoxChecks.value.length>0&&collectBoxChecks.value.every(item=>item.ready))
const shopChecks=computed(()=>selectedPublishShopIDs.value.map(id=>{
 const shop=shops.value.find(item=>item.id===id)
 return {shop,ready:Boolean(shop&&validShop(shop))}
}))
const shopsReady=computed(()=>shopChecks.value.length>0&&shopChecks.value.every(item=>item.ready))
const matrixTaskCount=computed(()=>Object.values(draftShopSelections.value).reduce((count,ids)=>count+ids.length,0))
const shades=computed(()=>Array.from(new Map(product.value?.variants.map(v=>[v.color_code,v.color_label])).entries()))
const variants=computed(()=>product.value?.variants.filter(v=>colors.value.includes(v.color_code))||[])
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
  description:noun+' รุ่น '+product.value?.style_code+' ลาย '+code+' เลือกสีและขนาดตามตัวเลือกสินค้า',
  adjust:{original:true,scale:100,x:0,y:0},adjustments:defaultRegionAdjustments(t.template_version_id)})}
})))
const included=computed(()=>pairs.value.filter(p=>!omit.value.includes(p.key)))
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
function resetRegionAdjustments():void {
 if(!item.value||!edit.value)return
 edit.value.adjustments=defaultRegionAdjustments(item.value.template)
}
function copyRegionAdjustment(index:number, scope:'same-side'|'all'):void {
 if(!edit.value)return
 const source=edit.value.adjustments[index]
 if(!source)return
 const targets=edit.value.adjustments.filter((region, targetIndex)=>targetIndex!==index&&(scope==='all'||region.side===source.side))
 if(!targets.length){notice.value='没有找到可复制的其他可印区。';return}
 const placement={...source.placement}
 targets.forEach(target=>{target.placement={...placement}})
 notice.value=`已复制到 ${targets.length} 个${scope==='all'?'可印区':'同面可印区'}，请检查不同版型的边界。`
}
function regionDisplay(region:RegionAdjustment):string {
 return `${region.slot_key} · ${region.side==='front'?'正面':'背面'}${region.color_code?` · ${region.color_code}`:''}`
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
async function load(){
 if(history.value){
  drafts.value=await api<Draft[]>('list')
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
function openPublish(rows:Draft[]|Draft){
 const selected=Array.isArray(rows)?rows:[rows]
 publishDrafts.value=selected
 selectedShops.value=[]
 draftShopSelections.value=Object.fromEntries(selected.map(draft=>[draft.id,[]]))
 shopSearch.value=''
}
function openSelectedPublish(){openPublish(drafts.value.filter(d=>selectedDraftIDs.value.includes(d.id)))}
function syncSelectedShopUnion(){selectedShops.value=selectedPublishShopIDs.value}
function toggleDraftShop(draftID:string,shopID:string){
 const current=new Set(draftShopSelections.value[draftID]||[])
 if(current.has(shopID))current.delete(shopID);else current.add(shopID)
 draftShopSelections.value={...draftShopSelections.value,[draftID]:[...current]}
 syncSelectedShopUnion()
}
function isDraftShopSelected(draftID:string,shopID:string){return (draftShopSelections.value[draftID]||[]).includes(shopID)}
function selectAllVisibleForDraft(draftID:string){
 const ids=availableShops.value.map(shop=>shop.id)
 const current=new Set(draftShopSelections.value[draftID]||[])
 const all=ids.length>0&&ids.every(id=>current.has(id))
 for(const id of ids)all?current.delete(id):current.add(id)
 draftShopSelections.value={...draftShopSelections.value,[draftID]:[...current]}
 syncSelectedShopUnion()
}
function toggleAllVisibleMatrixShops(){
 const ids=availableShops.value.map(shop=>shop.id)
 const all=allVisibleMatrixSelected.value
 draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(draft=>{
  const selected=new Set(draftShopSelections.value[draft.id]||[])
  for(const id of ids)all?selected.delete(id):selected.add(id)
  return [draft.id,[...selected]]
 }))
 syncSelectedShopUnion()
}
function toggleGroup(rows:Shop[]){
 const ids=rows.map(row=>row.id), all=ids.every(id=>selectedShops.value.includes(id))
 const next=new Set(selectedShops.value)
 for(const id of ids)all?next.delete(id):next.add(id)
 draftShopSelections.value=Object.fromEntries(publishDrafts.value.map(draft=>{
  const selected=new Set(draftShopSelections.value[draft.id]||[])
  for(const id of ids)all?selected.delete(id):selected.add(id)
  return [draft.id,[...selected]]
 }))
 syncSelectedShopUnion()
}
async function createPublicationMatrix(){
 const rows=publishDrafts.value
 const targets=rows.map(draft=>({draft,shopIDs:draftShopSelections.value[draft.id]||[]})).filter(item=>item.shopIDs.length)
 if(!rows.length||!targets.length){error.value='请至少为一份发布稿选择一家可用店铺。';return}
  if(!publishReady.value){error.value='发布稿资料不完整，请先补齐标题、描述、商品图片、详情描述、尺码表和 SKU。';return}
 if(!shopsReady.value){error.value='存在未启用、已移除或未授权的目标店铺，请先修复店铺状态。';return}
 publishing.value=true;error.value=''
 try{
  let total=0;let reused=0
   for(const {draft,shopIDs} of targets){
    const reply=await window.pod.publications('matrix',{draft_id:draft.id,shop_ids:shopIDs})
   if(!reply.ok)throw Error(`稿件 ${draft.id.slice(0,8)} 投店任务创建失败，请刷新店铺状态后重试。`)
   const value=reply.value as {count:number;reused:boolean};total+=value.count;if(value.reused)reused+=value.count
  }
  notice.value=reused?`已处理 ${total} 条投店任务，其中 ${reused} 条已存在。`:`已创建 ${total} 条投店任务，可在任务中心查看进度。`
   const submitted=new Set(targets.map(item=>item.draft.id));selectedDraftIDs.value=selectedDraftIDs.value.filter(id=>!submitted.has(id));publishDrafts.value=[];selectedShops.value=[];draftShopSelections.value={}
 }catch(e){error.value=e instanceof Error?e.message:'投店任务创建失败'}finally{publishing.value=false}
}
async function submitToMiaoshouCollectBox(){
 const rows=publishDrafts.value
 const targets=rows.map(draft=>({draft,shopIDs:draftShopSelections.value[draft.id]||[]})).filter(item=>item.shopIDs.length)
 if(!rows.length||!targets.length){error.value='请至少为一份发布稿选择一家可用店铺。';return}
 if(!publishReady.value){error.value='发布稿资料不完整，请先补齐标题、描述、商品图片、详情描述、尺码表和 SKU。';return}
 if(!collectBoxReady.value){error.value='存在发布稿没有完整的妙手采集箱配置，请先在商品库发布配置中读取并核对真实类目属性、SKU 属性和 SKU 映射。';return}
 if(!shopsReady.value){error.value='存在未启用、已移除或未授权的目标店铺，请先修复店铺状态。';return}
 if(!window.confirm(`将 ${targets.reduce((count,item)=>count+item.shopIDs.length,0)} 条商品提交到妙手采集箱？此操作会调用妙手创建接口，但不会直接上架。`))return
 publishing.value=true;error.value=''
 try{
  let total=0
  for(const {draft,shopIDs} of targets){
   const reply=await window.pod.publications('collectBox',{draft_id:draft.id,shop_ids:shopIDs,config:collectBoxConfigFor(draft)||{}})
   if(!reply.ok)throw Error(`稿件 ${draft.id.slice(0,8)} 采集箱提交失败，请检查妙手授权和字段。`)
   const value=reply.value as {count?:number;items?:unknown[]};total+=value.count??value.items?.length??0
  }
  notice.value=`已向妙手采集箱提交 ${total} 条记录；请在任务中心或采集箱列表核对状态。`
  await load()
 }catch(e){error.value=e instanceof Error?e.message:'妙手采集箱提交失败'}finally{publishing.value=false}
}
onMounted(()=>{emit('consumed');void run(load)})
function switchTab(value:boolean){
 history.value=value
 if(value)void run(load)
}
watch(()=>active.value.filter(j=>j.state==='saved').length,()=>{if(history.value)void run(load)})
function submit(check:boolean){
 void run(async()=>{
 const id=seq,rows=check?[item.value]:included.value
 if(!check&&rows.some(r=>!r.title.trim()||!r.description.trim()))throw Error('请填写泰语标题与描述。')
   const output=await api<{error?:string;missing?:string[];url:string;count:number;original:boolean;fallback:boolean}>(check?'preview':'create',{style:styleID.value,version:product.value?.style_version_id,pairs:rows,colors:colors.value,adjust:rows[0].adjust,adjustments:rows[0].adjustments,color:color.value,side:side.value,product_detail:product.value?.attributes?.product_detail,size_chart:product.value?.attributes?.size_chart})
  if(output.error)throw Error(output.missing?.length?`缺少可印区域：${output.missing.join('、')}`:'选中颜色缺少对应面别的模板图位，请调整颜色或模板。')
 if(check){if(id===seq)preview.value=output}
  else {notice.value='已提交 '+output.count+' 份发布稿，进度见任务中心。';omit.value=pairs.value.map(p=>p.key)}
 })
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
  <button type="button" :class="{active:history}" @click="switchTab(true)"><b>4</b><span>查看任务结果</span></button>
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
 <div class="tiles template-tiles"><label v-for="t in templates" :key="t.template_version_id"><AssetPreview v-if="t.slots[0]" :id="t.slots[0].base_asset_id" alt="光版"/><span><input type="checkbox" v-model="sets" :value="t.template_version_id">{{t.name}} v{{t.version_no}}</span></label></div></section>
 <section class="selection-section combinations-section"><div class="section-heading"><div><b>发布组合</b><small>勾选需要生成的印花 × 模板组合</small></div><strong class="selection-count">{{included.length}} / {{pairs.length}}</strong><button @click="omit=omit.length?[]:pairs.map(p=>p.key)">{{omit.length?'全选':'清空'}}</button></div>
 <div class="list"><div class="combination-row" v-for="p in pairs" :key="p.key"><input type="checkbox" :checked="!omit.includes(p.key)" :aria-label="'选择 '+p.code+' '+p.name" @change="omit=omit.includes(p.key)?omit.filter(k=>k!==p.key):[...omit,p.key]"><button :aria-pressed="item?.key===p.key" @click="focus=p.key"><span>{{p.code}}</span><i>×</i><span>{{p.name}}</span></button></div></div>
 <p v-if="included.length>100" class="limit-note">单批最多 100 份</p>
 <button class="primary generate-button" :disabled="busy||!included.length||!variants.length||included.length>100" @click="submit(false)">生成 {{included.length}} 份发布稿</button></section>
 </div>
 <div v-if="item&&edit" class="editor">
 <div class="bar"><b>{{item.code}} · {{item.name}}</b><select v-model="color"><option v-for="c in colors" :key="c">{{c}}</option></select><select v-model="side"><option v-for="s in sides" :key="s" :value="s">{{s==='front'?'正面':'背面'}}</option></select></div>
 <div class="preview"><img v-if="preview" :src="preview.url" alt="贴图效果"><Image v-else :size="32"/></div>
 <small v-if="preview">{{preview.original?'原印花位置':'模板区域'}} · 共 {{preview.count}} 张{{preview.fallback?' · 部分图位复用光版':''}}</small>
 <div class="bar"><label><input type="checkbox" v-model="edit.adjust.original">沿用原图位置</label><button title="重置" @click="edit.adjust={original:true,x:0,y:0,scale:100}"><RotateCcw :size="16"/></button><button :disabled="busy||!colors.length" @click="submit(true)">预览合成</button></div>
 <label>水平 {{edit.adjust.x}}%<input type="range" min="-50" max="50" v-model.number="edit.adjust.x"></label>
 <label>垂直 {{edit.adjust.y}}%<input type="range" min="-50" max="50" v-model.number="edit.adjust.y"></label>
 <label>大小 {{edit.adjust.scale}}%<input type="range" min="10" max="200" v-model.number="edit.adjust.scale"></label>
  <section v-if="edit.adjustments.length" class="region-adjustments" aria-label="逐区微调">
   <div class="line"><b>逐区微调</b><button type="button" class="link-button" @click="resetRegionAdjustments"><RotateCcw :size="14"/>恢复模板默认</button></div>
   <small>只影响选中的槽位、面别和颜色，不会改动商品模板源文件。</small>
    <div v-for="(region, regionIndex) in edit.adjustments" :key="`${region.slot_key}-${region.side}-${region.color_code||''}`" class="region-adjustment">
    <div class="region-adjustment-head"><strong>{{regionDisplay(region)}}</strong><div class="region-adjustment-actions"><button type="button" class="link-button" title="复制到同一面别的区域" @click="copyRegionAdjustment(regionIndex,'same-side')">复制同面</button><button type="button" class="link-button" title="复制到当前模板全部区域" @click="copyRegionAdjustment(regionIndex,'all')">复制全部</button></div></div>
    <div class="region-number-grid"><label>X<input v-model.number="region.placement.x" type="number" min="0" max="1" step="0.01"></label><label>Y<input v-model.number="region.placement.y" type="number" min="0" max="1" step="0.01"></label><label>宽<input v-model.number="region.placement.width" type="number" min="0.01" max="1" step="0.01"></label><label>高<input v-model.number="region.placement.height" type="number" min="0.01" max="1" step="0.01"></label><label>旋转<input v-model.number="region.placement.rotation_deg" type="number" min="-180" max="180" step="1"></label></div>
   </div>
  </section>
 <label>泰语标题<input maxlength="250" v-model="edit.title"></label>
 <label>商品描述<textarea v-model="edit.description" rows="3" maxlength="1500"/></label>
 <details><summary>生产 SKU · {{variants.length}}</summary><p v-for="v in variants" :key="v.garment_code">{{v.garment_code}}+@{{item.code}}</p></details>
 </div><div v-else class="preview">尚未选择组合</div></div>
 </template>
 <template v-else>
 <div class="bar"><input type="search" v-model="search" placeholder="完整 SKU、印花编号、商品、店铺或稿号" aria-label="查找发布稿" size="34"><select v-model="draftFilter" aria-label="发布稿结果筛选"><option value="all">全部结果</option><option value="unpublished">未投店</option><option value="pending">进行中</option><option value="failed">失败或待核实</option><option value="completed">已完成</option></select><small>{{matches.length}} 份 · 已选 {{selectedDraftIDs.length}} 份</small><button :disabled="busy||!selectedDraftIDs.length" @click="openSelectedPublish"><Store :size="16"/>批量选择店铺</button><a href="#/inbox">打开任务中心</a></div>
 <p v-if="!matches.length&&!busy">{{search?'没有匹配的发布稿':'暂无发布稿'}}</p>
 <section v-if="collectBoxItems.length" class="collect-box-status" aria-label="妙手采集箱记录"><div class="bar"><b>妙手采集箱记录</b><small>最近 {{collectBoxItems.length}} 条</small></div><div class="collect-box-grid"><div v-for="item in collectBoxItems.slice(0,20)" :key="item.id" class="collect-box-row"><span>{{item.draft_id.slice(0,8)}} · 店铺 {{item.shop_id.slice(0,8)}}</span><strong :class="{ready:item.state==='created',blocked:['failed','uncertain'].includes(item.state)}">{{collectBoxStateLabels[item.state]||item.state}}</strong><small v-if="item.detail_id">详情 {{item.detail_id}}</small><small v-if="item.last_error" class="blocked">{{item.last_error}}</small></div></div></section>
 <details v-for="d in matches" :key="d.id" class="draft">
 <summary>{{d.base.name}} · {{d.print_code}} · {{d.base.template_name}} v{{d.base.template_version}} · 稿号 {{d.id.slice(0,8)}} · {{d.skus.length}} SKU</summary>
 <div class="bar"><label class="draft-pick"><input type="checkbox" :checked="selectedDraftIDs.includes(d.id)" @change="toggleDraftSelection(d.id)"/>加入批量投店</label><b>{{d.title_th}}</b><button :disabled="busy" @click="run(()=>revise(d))"><Layers :size="16"/>微调另存</button><button :disabled="busy" @click="run(()=>download(d.id))"><Download :size="16"/>导出资料包</button><button class="primary" :disabled="busy||publishing" @click="openPublish(d)"><Send :size="16"/>选择店铺并投递</button></div>
 <p>{{d.description_th}}</p><small>{{d.base.style.price}} {{d.base.style.currency}} · {{d.base.style.weight_g}} g</small>
 <div class="draft-meta"><span>详情：{{d.product_detail?.title||'未维护'}}</span><span>尺码：{{d.size_chart?.rows?.length||0}} 行</span><span>投店：{{draftPublications(d).length?`${draftPublications(d).filter(row=>row.state==='published').length}/${draftPublications(d).length} 已完成`:'未投店'}}</span></div>
 <div class="draft-meta"><span>详情：{{d.product_detail?.title||'未维护'}}</span><span>尺码：{{d.size_chart?.rows?.length||0}} 行</span></div>
 <div class="tiles"><div v-for="img in d.images" :key="img.asset_id"><AssetPreview :id="img.asset_id" alt="发布图片"/>{{img.kind==='main'?'主图':img.kind==='detail'?'详情':'SKU'}} {{img.color_code}} {{img.transform.side==='front'?'正面':'背面'}}{{img.transform.fallback?' · 复用':''}}</div></div>
 <p>{{d.skus.map(s=>s.sku).join(' · ')}}</p></details>
 <div v-if="publishDrafts.length" class="publish-panel">
   <div class="bar"><div><b><Store :size="16"/>选择目标店铺</b><small>{{publishDrafts.length}} 份发布稿 · {{selectedPublishShopIDs.length}} 家店铺 · {{matrixTaskCount}} 条任务</small></div><button title="关闭" aria-label="关闭投店面板" @click="publishDrafts=[]">×</button></div>
  <div class="preflight-list"><strong>提交前检查</strong><div v-for="check in publishChecks" :key="check.draft.id" class="preflight-row"><span>{{check.draft.base.name}} · {{check.draft.print_code}} · {{check.draft.id.slice(0,8)}}</span><span :class="check.ready?'ready':'blocked'">{{check.message}}</span></div></div>
   <div class="bar"><label class="search"><Search :size="16"/><input v-model="shopSearch" type="search" placeholder="搜索店铺、平台或站点" aria-label="搜索店铺"/></label><button @click="toggleAllVisibleMatrixShops"><CheckSquare :size="16"/>{{allVisibleMatrixSelected?'清除当前选择':'全选当前店铺'}}</button><small>矩阵已选 {{matrixTaskCount}} 条任务</small></div>
  <div v-if="!shopGroups.length" class="empty-shops">暂无可投递店铺，请先在店铺库同步或启用店铺。</div>
   <div v-if="availableShops.length" class="matrix-wrap" role="table" aria-label="发布稿与目标店铺矩阵">
    <div class="matrix-row matrix-header" :style="{'--shop-count': availableShops.length}" role="row"><div role="columnheader">发布稿 / 模板</div><div v-for="shop in availableShops" :key="shop.id" role="columnheader"><button class="matrix-shop-head" type="button" @click="toggleGroup([shop])">{{shop.name}}<small>{{platformLabel(shop.platform)}} · {{shop.site}}</small></button></div><div role="columnheader">小计</div></div>
    <div v-for="draft in publishDrafts" :key="draft.id" class="matrix-row" :style="{'--shop-count': availableShops.length}" role="row">
     <div class="matrix-draft" role="rowheader"><AssetPreview v-if="draft.images[0]" :id="draft.images[0].asset_id" alt="发布稿首图"/><span><strong>{{draft.print_code}}</strong><small>{{draft.base.name}} · {{draft.base.template_name}}</small><button type="button" class="link-button" @click="selectAllVisibleForDraft(draft.id)">{{availableShops.every(shop=>isDraftShopSelected(draft.id,shop.id))?'清除本稿店铺':'本稿全选'}}</button></span></div>
     <label v-for="shop in availableShops" :key="`${draft.id}-${shop.id}`" class="matrix-cell" :class="{selected:isDraftShopSelected(draft.id,shop.id)}"><input type="checkbox" :checked="isDraftShopSelected(draft.id,shop.id)" @change="toggleDraftShop(draft.id,shop.id)"/><span>{{isDraftShopSelected(draft.id,shop.id)?'已选择':'未选择'}}</span></label>
     <strong class="matrix-total">{{(draftShopSelections[draft.id]||[]).length}} 条</strong>
    </div>
   </div>
   <div v-if="selectedPublishShopIDs.length" class="preflight-list"><strong>店铺预检</strong><div v-for="check in shopChecks" :key="check.shop?.id || 'missing'" class="preflight-row"><span>{{check.shop?.name || '未知店铺'}}</span><span :class="check.ready?'ready':'blocked'">{{check.ready?'已启用且授权有效':check.shop?.removed?'已移除':check.shop?.auth_state!=='active'?'未授权或授权过期':'未启用'}}</span></div></div>
   <div class="preflight-list"><strong>妙手采集箱预检</strong><div v-for="check in collectBoxChecks" :key="`collect-${check.draft.id}`" class="preflight-row"><span>{{check.draft.base.name}} · {{check.draft.print_code}}</span><span :class="check.ready?'ready':'blocked'">{{check.message}}</span></div></div>
   <div class="publish-footer"><b>已选 {{selectedPublishShopIDs.length}} 家店铺 · {{matrixTaskCount}} 条任务</b><div class="publish-actions"><button class="primary" :disabled="publishing||!matrixTaskCount||!publishReady||!shopsReady" @click="createPublicationMatrix"><Send :size="16"/>创建投店任务 {{matrixTaskCount}}</button><button :disabled="publishing||!matrixTaskCount||!collectBoxReady||!publishReady||!shopsReady" @click="submitToMiaoshouCollectBox"><Store :size="16"/>提交到妙手采集箱</button></div></div>
  <p class="muted">任务将进入真实投店流程，执行前请确认店铺授权、商品资料和发布参数。</p>
 </div>
 </template>
</section>
</template>
<style scoped>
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
 .selection-section .tiles label,.selection-section .tiles>div{gap:5px;padding:5px;border:1px solid transparent;border-radius:7px;background:var(--cockpit-bg);transition:border-color .15s,background .15s}
 .selection-section .tiles label:hover,.selection-section .tiles>div:hover{border-color:color-mix(in srgb,var(--accent) 55%,var(--line))}.selection-section .tiles label:has(:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--cockpit-bg))}
 .selection-section .tiles .asset-preview{border-radius:4px;background:#fff}.selection-section .tiles label>span:last-child,.selection-section .tiles>div{font-size:11px}.selection-section .tiles label>span:last-child{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles label>span:last-child em{font-style:normal;color:var(--muted);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles input{flex:none;margin:0}
 .combinations-section{background:var(--cockpit-bg)}.combinations-section .list{display:grid;gap:5px;max-height:190px;padding-right:2px}.combination-row{display:grid;grid-template-columns:18px minmax(0,1fr);align-items:center;gap:7px}.combination-row>input{margin:0}.combination-row>button{display:flex;align-items:center;gap:8px;min-width:0;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);text-align:left;font-size:12px}.combination-row>button:hover,.combination-row>button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}.combination-row>button i{color:var(--muted);font-style:normal}.limit-note{margin:8px 0;color:#d98c62;font-size:11px}.generate-button{width:100%;margin-top:10px;padding:10px 12px}
.editor{border-left:1px solid var(--line);padding-left:20px;min-width:0}
.editor>label{margin:12px 0}
.editor input:not([type=checkbox]),textarea{flex:1}
 .region-adjustments{border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:12px 0;margin:14px 0}.region-adjustments .line{display:flex;align-items:center;justify-content:space-between;gap:10px}.region-adjustment{display:grid;gap:8px;border-top:1px solid var(--line);padding:10px 0}.region-adjustment:first-of-type{margin-top:8px}.region-adjustment-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.region-adjustment-actions{display:flex;gap:8px;flex-wrap:wrap}.region-number-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}.region-number-grid label{display:grid;gap:4px;color:var(--muted);font-size:11px}.region-number-grid input{width:100%;padding:6px;font-size:12px}.link-button{display:inline-flex;align-items:center;gap:4px}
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
