<script setup lang="ts">
import PendingTitle from './catalog/PendingTitle.vue'
import {flattenMiaoshouCategoryTree,unwrapMiaoshouCategoryTree} from './catalog/category'
import {deliveryLayout} from '../workbench/delivery-layout.mjs'
import {useDeliveryChecks} from './catalog/delivery'
import {groupSchemes,shopCatalog,schemeKey,variantProblem,type ShopCatalog,type ShopProduct} from './catalog/shopProducts'
import {validShop,record,normalizeAttributes,appliesTH,colorName,type DraftSKU} from './catalog/tk'
import {compositionIssue,description} from './catalog/listing'
import {usePrintTemplates} from './catalog/usePrintTemplates'
import {computed,inject,nextTick,onMounted,onUnmounted,ref,watch} from 'vue'
import {compositionProgressKey,createCompositionProgress} from './compositionProgress'
import {Layers,RefreshCw,Image,Link2,Unlink,Plus} from '@lucide/vue'
import {pairDesign,shopPlan,plan} from '../workbench/composition-layout.mjs'
import AssetPreview from './AssetPreview.vue'
import RelatedPrintDialog from './RelatedPrintDialog.vue'
import PrintPartPicker from './catalog/PrintPartPicker.vue'
import {bindParts,editableParts,partKey,partProblem,linkGroup,linkedPrints,designParts,needsPartPicker,printParts,namedTemplate,matchingChoices,initialParts,needsPartCode,type PartChoice} from '../workbench/print-parts.mjs'
import PrintStudio from './catalog/PrintStudio.vue'
import type {Design,Profile,Shop} from './model'
type Variant={color_code:string;color_label:string;size_code:string;garment_code:string}
type Style={category_id?:string;currency?:string;price?:number|string;id:string;style_version_id:string;name:string;style_code:string;variants:Variant[];attributes?:Record<string,unknown>;logistics?:Record<string,unknown>}
type TemplateRegion={part?:string;side?:string;placement?:Partial<Placement>;x?:number;y?:number;width?:number;height?:number;rotation_deg?:number}
export type TemplateSlot={id?:string;slot_key:string;base_asset_id:string;color_code?:string;kind?:string;processing?:'print'|'original'|'pending';side?:string;regions?:TemplateRegion[]|{placements?:TemplateRegion[]}}
export type Template={id?:string;name:string;template_version_id:string;row_version?:number;slots:TemplateSlot[]}
type ProductDetail={title:string;description:string;asset_ids:string[]}
type SizeChart={asset_id?:string;rows:{size:string;chest:string;length:string}[]}
type Override={originPrice?:string;price?:string;price_thb?:string;stock?:number}
export type Draft={sku_covers?:Record<string,string>;chart_cover?:string;settings?:{category_id:string;attributes:Record<string,unknown>;package:Record<string,number>};revision?:number;weight_g?:number;cover?:string;overrides?:Record<string,Override>;id:string;style_version_id:string;template_version_id:string;version_id:string;colors:string[];print_code:string;title_th:string;description_th:string;product_detail?:ProductDetail;size_chart?:SizeChart;base:{style_code?:string;name:string;template_name:string;template_version:number;style:{logistics?:Record<string,unknown>;price:number;currency:string;weight_g:number;attributes?:Record<string,unknown>}};images:{slot_id:string;asset_id:string;kind:string;color_code:string;transform:{size_chart?:boolean;side:string;fallback?:boolean;adjustment?:Edit['adjust']}}[];skus:DraftSKU[]}
export type Placement={x:number;y:number;width:number;height:number;rotation_deg:number}
export type RegionAdjustment={slot_key:string;region_index?:number;side:'front'|'back';color_code?:string;placement:Placement;source?:'default'|'manual'}
export type Edit={title:string;description:string;adjust:{original:boolean;scale:number;x:number;y:number};adjustments:RegionAdjustment[]}
type Pair=Edit&{parts?:PartChoice[];template:string;design:string;back?:string;key:string;name:string;code:string;label:string}
const props=defineProps<{profile:Profile;initial:string[]}>()
const emit=defineEmits<{consumed:[]}>()
const busy=ref(false),notice=ref(''),error=ref('')
const products=ref<Style[]>([]),styleID=ref(''),templates=ref<Template[]>([]),prints=ref<Design[]>([])
const printName=(p:Design)=>p.label?.trim()||'未命名印花'
const composableDesign=(design:Design):boolean=>['uploaded','generated','extracted'].includes(design.origin)
const colors=ref<string[]>([]),art=ref([...props.initial]),sets=ref<string[]>([])
const focus=ref(''),positions=ref<Record<string,RegionAdjustment[]>>({})
const links=ref<Record<string,string>>({})
// 配对只属于当前商品，不带入另一款商品。
const partChoices=ref<Record<string,PartChoice[]>>({})
watch(styleID,()=>{links.value={};partChoices.value={}})
const byId=computed(()=>new Map(prints.value.map(d=>[d.version_id,d])))
type Side='front'|'back'
const sideNames={front:'正面',back:'背面',pair:'双面'}
const picking=ref<Side>()
const selected=computed(()=>prints.value.filter(d=>art.value.includes(d.version_id)))
const groups=computed(()=>{
 const backs=new Set(Object.values(links.value))
 return selected.value.filter(d=>!backs.has(d.version_id)).map(d=>{
  const back=byId.value.get(links.value[d.version_id])
  return {source:d,back,preview:back?pairDesign(d,back):d}
 })
})
watch(art,ids=>{
 picking.value=undefined
 for(const [front,back] of Object.entries(links.value))if(!ids.includes(front)||!ids.includes(back))delete links.value[front]
},{flush:'sync'})
const product=computed(()=>products.value.find(p=>p.id===styleID.value))
const availableVariants=computed(()=>{
 const excluded=product.value?.attributes?.excluded_variants
 return (product.value?.variants||[]).filter(v=>!Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code))
})
const shades=computed(()=>Array.from(new Map(availableVariants.value.map(v=>[v.color_code,v.color_label])).entries()))
// 色点只用于预览，勾选和生成仍使用原始颜色编码。
const swatches=new Map([
 ['black','#191b20'],['white','#ffffff'],['lightgrey','#cbd0d4'],['grey','#90979e'],
 ['apricot','#f1d4ae'],['beige','#e6d9c5'],['khaki','#c2aa80'],['brown','#88583d'],['darkbrown','#623d30'],
 ['pink','#efa8bf'],['purple','#ae8fdb'],['red','#e45154'],['orange','#f29549'],['yellow','#efc35b'],
 ['green','#53a878'],['blue','#4988da'],['lightblue','#94caf1'],['darkblue','#254577'],['royalblue','#3368de']
])
const variants=computed(()=>availableVariants.value.filter(v=>colors.value.includes(v.color_code)))
const active=computed(()=>props.profile.runtime.imports?.filter(j=>j.kind==='compose')||[])
const storeMode=ref(false),shopDoc=ref<ShopCatalog>(),storeIds=ref<string[]>([])
const stores=ref<Shop[]>([]),shopQuery=ref(''),preferred=ref<Record<string,string>>({})
function storePriceLabel(p:ShopProduct){
 const base=product.value
 const thb=p.priceTHB||(base?.currency==='THB'?base.price:base?.logistics?.priceTHB)
 return thb?'THB '+thb:'待补泰铢价（参考 CNY '+p.price+'）'
}
const checks=useDeliveryChecks()
// 仅覆盖本次排版。未手选时每家店沿用各自默认，不回写方案。
const storeTemplate=ref('')
const chosen=computed(()=>storeIds.value.flatMap(k=>shopDoc.value?.shops.filter(p=>schemeKey(p)===k)||[])
 .map(p=>({...p,template:storeTemplate.value||p.template||''})))
watch(()=>storeIds.value.length,n=>{if(!n)storeTemplate.value=''})
const needsTemplate=computed(()=>chosen.value.some(p=>!p.template))
function storeTemplateName(p:ShopProduct){
 const id=storeTemplate.value&&storeIds.value.includes(schemeKey(p))?storeTemplate.value:p.template
 return templates.value.find(t=>t.template_version_id===id)?.name||'待选套图'
}
const layouts=computed(()=>new Set(chosen.value.map(deliveryLayout)))
async function detectStores(refresh=false){
 const style=product.value?.style_code||'',doc=shopDoc.value
 const ids=stores.value.map(s=>s.external_shop_id)
 await checks.inspect((shopDoc.value?.shops||[]).filter(p=>ids.includes(p.shop)).map(p=>({style,cid:p.cid,ids:[p.shop],brands:p.brand&&p.brand!=='0'?[p.shop]:[]})),refresh)
 if(doc===shopDoc.value&&!checks.loading.value){
  storeIds.value=chosen.value.filter(p=>ids.includes(p.shop)&&!storeProblem(p)).map(schemeKey)
 }
}
const unconfigured=computed(()=>stores.value.filter(s=>s.name.toLowerCase().includes(shopQuery.value.trim().toLowerCase())&&
 !shopDoc.value?.shops.some(p=>p.shop===s.external_shop_id)))
const storeOptions=computed(()=>{
 const term=shopQuery.value.trim().toLowerCase()
 return groupSchemes(shopDoc.value?.shops||[],stores.value).flatMap(g=>{
  const matches=g.name.toLowerCase().includes(term)?g.items:g.items.filter(p=>p.name.toLowerCase().includes(term))
  if(!matches.length)return []
  // 按方案检索时优先展示命中项，已勾选或手动指定的方案始终保留。
  const current=g.items.find(row=>storeIds.value.includes(schemeKey(row)))||
   g.items.find(row=>schemeKey(row)===preferred.value[g.shop])||matches.find(row=>!storeProblem(row))||matches[0]
  return [{...g,current,problem:g.available?storeProblem(current):'店铺不可用，请检查授权'}]
 })
})
function selectStore(p:ShopProduct,checked:boolean){
 const ids=chosen.value.filter(v=>v.shop!==p.shop).map(schemeKey)
 storeIds.value=checked?[...ids,schemeKey(p)]:ids
 focus.value=''
}
function selectScheme(shop:string,key:string){
 const row=shopDoc.value?.shops.find(p=>p.shop===shop&&schemeKey(p)===key)
 if(!row||storeProblem(row))return
 preferred.value[shop]=key
 if(chosen.value.some(p=>p.shop===shop))selectStore(row,true)
}
const selectable=computed(()=>storeOptions.value.filter(g=>!g.problem).map(g=>schemeKey(g.current)))
const allSelected=computed(()=>selectable.value.length>0&&selectable.value.every(key=>storeIds.value.includes(key)))
function selectAllStores(){
 storeIds.value=allSelected.value?storeIds.value.filter(key=>!selectable.value.includes(key)):[...new Set([...storeIds.value,...selectable.value])]
 focus.value=''
}
const storeTemplates=computed(()=>[...new Set(chosen.value.map(p=>p.template).filter(Boolean))])
const selectedSets=computed(()=>storeMode.value?storeTemplates.value:sets.value)
const templateHint=computed(()=>{
 if(!storeMode.value)return '同一商品的每个印花只能选一套模板'
 if(!chosen.value.length)return '请先选择店铺'
 if(storeTemplate.value)return '本次统一使用所选套图，不修改店铺方案'
 if(needsTemplate.value)return '有店铺未设默认套图，请选择一套用于已选店铺'
 if(storeTemplates.value.length>1)return '正在使用各店的默认套图，点击一套可统一更换'
 return '已选中店铺默认套图，点击其他套图可临时更换'
})
const storeProblem=(p:ShopProduct)=>variantProblem(p,availableVariants.value,templates.value)||
 checks.match(p,product.value?.style_code||'',availableVariants.value).problem
async function changeMode(enabled:boolean){
 storeMode.value=enabled
 focus.value=''
 if(enabled&&!shopDoc.value&&styleID.value){
  const style=styleID.value
  const [doc,reply]=await Promise.all([shopCatalog(style),window.pod.shops('list')])
  if(!reply.ok||!Array.isArray(reply.value))throw Error('无法读取店铺列表，请稍后重试')
  if(styleID.value===style){stores.value=(reply.value as Shop[]).filter(validShop);shopDoc.value=doc;await detectStores()}
 }
}
const pairs=computed<Pair[]>(()=>groups.value.flatMap(({source:d,back,preview})=>templates.value.filter(t=>selectedSets.value.includes(t.template_version_id)).map(t=>{
 const key=preview.version_id+':'+t.template_version_id
 const garment=product.value?.name||''
 const noun=/裤/.test(garment)?'กางเกง':/长袖/.test(garment)?'เสื้อแขนยาว':/短袖/.test(garment)?'เสื้อแขนสั้น':'เสื้อผ้า'
 const parts=needsPartPicker(t,preview)||partChoices.value[key]?partChoices.value[key]??initialParts(t,preview):undefined
 const code=back||parts&&needsPartCode(parts,preview)?'{print_code}':d.print_code||''
 const frontKey=d.version_id+':'+t.template_version_id,backKey=back?.version_id+':'+t.template_version_id
 return {key,parts,code:d.print_code||'',label:back?preview.label||'双面':d.print_code||'',design:d.version_id,back:back?.version_id,template:t.template_version_id,name:t.name,
  title:'',
  description:description(product.value?.attributes||{},noun+' รุ่น '+product.value?.style_code+' ลาย '+code+' เลือกสีและขนาดตามตัวเลือกสินค้า'),
  adjust:{original:false,scale:100,x:0,y:0},
  // 微调归属于原印花和模板，合并或拆开时只切换视图。
  get adjustments(){
   const first=positions.value[frontKey]||[]
   return back?[...first,...(positions.value[backKey]||[])]:first
  },
  set adjustments(rows:RegionAdjustment[]){
   positions.value[frontKey]=back?rows.filter(row=>row.side==='front'):rows
   if(back)positions.value[backKey]=rows.filter(row=>row.side==='back')
  }}
})))
const {usage,hint,checked,included:manual,conflicts,toggleTemplate,togglePair,toggleAll,remember}=usePrintTemplates(pairs,sets,
 ()=>groups.value.map(({source,back})=>({code:source.print_code||'',design:source.version_id,back:back?.version_id})))
const included=computed(()=>storeMode.value?pairs.value:manual.value)
const draftCount=computed(()=>storeMode.value?(needsTemplate.value?0:layouts.value.size*groups.value.length):included.value.length)
const activeColors=computed(()=>storeMode.value?[...new Set(chosen.value.flatMap(p=>p.colors))]:colors.value)
// 先检查套图能覆盖的颜色，选好印花后再由 shopPlan 按实际部位精确核验。
function coverageProblem(t:Template,colors:string[]){
 const slots=t.slots.filter(s=>s.kind==='sku'||s.processing!=='original')
 if(slots.some(s=>!s.color_code&&(s.kind==='sku'||colors.length===1)))return ''
 const supported=new Set(slots.map(s=>s.color_code))
 const missing=colors.filter(c=>!supported.has(c)).map(c=>colorLabels.value.get(c)||c)
 return missing.length?'缺少选色图：'+missing.join('、'):''
}
const templateProblems=computed(()=>{
 const problems=new Map<string,string>()
 if(storeMode.value)for(const t of templates.value){
  for(const p of chosen.value){
   const problem=coverageProblem(t,p.colors)
   if(problem){problems.set(t.template_version_id,problem);break}
  }
 }
 return problems
})
function templateChecked(id:string){
 if(!storeMode.value)return sets.value.includes(id)
 return !needsTemplate.value&&storeTemplates.value.length===1&&storeTemplates.value[0]===id
}
function selectTemplate(t:Template,event:Event){
 if(!storeMode.value){toggleTemplate(t.template_version_id,t.name,event);return}
 storeTemplate.value=t.template_version_id
 focus.value=''
}
const composeWarning=computed(()=>{
 if(storeMode.value&&needsTemplate.value)return templateHint.value
 const chosenParts=new Set<string>()
 for(const p of included.value){
  if(!p.parts)continue
  const source=groups.value.find(g=>g.source.version_id===p.design)?.preview
  const t=templates.value.find(t=>t.template_version_id===p.template)
  if(!source||!t)return '当前图片模板或印花不可用，请检查商品库和印花中心'
  const problem=partProblem(p.parts,source)
  if(problem)return p.name+' · '+problem
  const key=p.template+':'+partKey(p.parts)
  if(chosenParts.has(key))return p.name+' 中有两组完全相同的部位和印花，请保留一组'
  chosenParts.add(key)
  try{
   const bound=bindParts(t,source,p.parts,prints.value)
   if(!storeMode.value)plan(t,bound,colors.value,p.adjust,p.adjustments)
  }catch(err){
   const missing=err instanceof Error&&'missing' in err&&Array.isArray(err.missing)?err.missing.join('、'):''
   return p.label+' · '+p.name+(missing?' 缺少 '+missing+' 的可印区域':' 请重新选择部位或印花')
  }
 }
 if(!storeMode.value)return compositionIssue(variants.value,included.value,product.value?.price,record(product.value?.attributes?.template_prices))
 if(draftCount.value>100)return '每批最多生成 100 份发布稿，请减少印花或模板。'
 for(const p of chosen.value){
  const template=templates.value.find(t=>t.template_version_id===p.template)
  if(!template)return '套图已不可用，请重新选择。'
  const rows=pairs.value.filter(t=>t.template===p.template)
  const problem=storeProblem(p)||coverageProblem(template,p.colors)||compositionIssue(availableVariants.value.filter(v=>p.colors.includes(v.color_code)&&p.sizes.includes(v.size_code)),rows,p.price,{})
  if(problem)return p.name+' · '+problem
  for(const pair of rows){
   const design=groups.value.find(g=>g.source.version_id===pair.design)?.preview
   if(!design)continue
   try{shopPlan(template,bindParts(template,design,pair.parts,prints.value),p.colors,pair.adjust,pair.adjustments)}
   catch(error){
    const missing=error instanceof Error&&'missing' in error&&Array.isArray(error.missing)?error.missing.join('、'):'对应面别的可印区域'
    return p.name+' · '+pair.label+' · '+template.name+' 缺少'+missing+'，请更换印花或模板。'
   }
  }
 }
 return ''
})
const item=computed(()=>pairs.value.find(p=>p.key===focus.value)||pairs.value[0])
const group=computed(()=>groups.value.find(g=>g.source.version_id===item.value?.design)||groups.value[0])
const selectedDesign=computed(()=>{
 const d=group.value?.preview
 if(!d||!item.value?.parts||!selectedTemplate.value)return d
 try{return bindParts(selectedTemplate.value,d,item.value.parts,prints.value,true)}
 catch{return {...d,parts:[]}}
})
const others=computed(()=>pairs.value.filter(p=>p.key!==item.value?.key&&p.template===item.value?.template&&
 groups.value.find(g=>g.source.version_id===p.design)?.preview.face_mode===group.value?.preview.face_mode))
function applyParts(){
 if(!visibleChoices.value?.length||!group.value)return
 let skipped=0
 for(const p of others.value){
  const g=groups.value.find(g=>g.source.version_id===p.design)
  const next=g&&matchingChoices(visibleChoices.value,group.value.preview,g.preview,prints.value)
  if(!next){skipped++;continue}
  partChoices.value[p.key]=next
 }
 notice.value='已同步到同模板的 '+(others.value.length-skipped)+' 组印花'+(skipped?'，另 '+skipped+' 组缺少唯一对应的已审核关联图，已跳过。':'')
}
const addSide=computed(()=>{
 const t=selectedTemplate.value,g=group.value
 if(!t||!g||g.back||g.source.face_mode==='pair'||item.value?.parts||namedTemplate(t))return
 const side=g.source.face_mode==='front'?'back':'front'
 if(printParts(t).some(p=>p.side===side))return side
})
const choices=computed(()=>prints.value.filter(d=>d.face_mode===picking.value&&editableParts(d)&&!links.value[d.version_id]&&!Object.values(links.value).includes(d.version_id)))
const quickPair=computed(()=>{
 const singles=groups.value.filter(g=>!g.back&&g.source.face_mode!=='pair')
 if(singles.length!==2||singles[0].source.face_mode===singles[1].source.face_mode)return
 return singles.find(g=>g.source.face_mode==='front')?.source
})
function link(front:string,back:string){
 const template=item.value?.template
 links.value[front]=back
 focus.value=front+'+'+back+':'+template
 picking.value=undefined
}
function merge(){
 const front=quickPair.value,back=groups.value.find(g=>g.source.face_mode==='back')?.source
 if(front&&back)link(front.version_id,back.version_id)
}
function separate(){
 const front=group.value?.source
 if(!front||!group.value?.back)return
 focus.value=front.version_id+':'+item.value?.template
 delete links.value[front.version_id]
 picking.value=undefined
}
function addOpposite(d:Design){
 const source=group.value?.source
 if(!source||!addSide.value||d.face_mode!==addSide.value)return
 if(!art.value.includes(d.version_id))art.value=[...art.value,d.version_id]
 if(d.face_mode==='front')link(d.version_id,source.version_id)
 else link(source.version_id,d.version_id)
}
// 每一款的每个关联组只自动询问一次，多店套图共用选择，缺失部位由模板逐个核对。
const allDesigns=ref<Design[]>([])
const answered=ref(new Set<string>())
const pendingLinks=ref<{key:string;source:Design;items:Design[];blocked:Record<string,string>}>()
watch(styleID,()=>{answered.value=new Set();pendingLinks.value=undefined})
function askLinks(pair:Pair,manual=false){
 const source=byId.value.get(pair.design)
 const template=templates.value.find(t=>t.template_version_id===pair.template)
 if(!source||!template||pair.back||!linkGroup(source)||pendingLinks.value)return
 const items=linkedPrints(allDesigns.value,[source])
 if(!items.length)return
 const blocked:Record<string,string>={}
 const occupied=new Set((pair.parts??initialParts(template,source)).map(c=>c.part))
 for(const d of items){
  const part=initialParts(template,d)[0]
  if(!byId.value.has(d.version_id))blocked[d.version_id]='待审核或未发号'
  else if(!part)blocked[d.version_id]='模板未配置此部位'
  else if(occupied.has(part.part))blocked[d.version_id]='该部位已选图'
  else occupied.add(part.part)
 }
 const token=linkGroup(source)+':'+pair.template
 if(!manual&&answered.value.has(token))return
 answered.value.add(token)
 pendingLinks.value={key:pair.key,source,items,blocked}
}
function useLinks(ids:string[]){
 const pending=pendingLinks.value
 pendingLinks.value=undefined
 if(!pending||!ids.length)return
 const pair=pairs.value.find(p=>p.key===pending.key)
 const template=templates.value.find(t=>t.template_version_id===pair?.template)
 if(!pair||!template)return
 const choices=[...(pair.parts??initialParts(template,pending.source))]
 for(const id of ids){
  const d=byId.value.get(id)
  if(!d||pending.blocked[id]||linkGroup(d)!==linkGroup(pending.source))continue
  const choice=initialParts(template,d)[0]
  if(choice&&!choices.some(c=>c.part===choice.part))choices.push(choice)
 }
 partChoices.value[pair.key]=choices
 focus.value=pair.key
}
watch([()=>pairs.value.map(p=>p.key).join('|'),busy,pendingLinks],()=>{
 if(busy.value||pendingLinks.value||!art.value.length)return
 // 全选时不连续弹窗，每个组合仍可手动查看关联。
 if(art.value.length===prints.value.length&&art.value.length>1)return
 for(const pair of pairs.value){
   askLinks(pair)
   if(pendingLinks.value)break
 }
},{flush:'post'})
const selectedTemplate=computed(()=>templates.value.find(t=>t.template_version_id===item.value?.template))
const colorLabels=computed(()=>new Map(shades.value))
const studio=ref<InstanceType<typeof PrintStudio>>()
const previewColors=computed(()=>storeMode.value?[...new Set(chosen.value.filter(p=>p.template===item.value?.template).flatMap(p=>p.colors))]:colors.value)
// 老套图保留未改动时的原渲染路径。首次指派后才写入显式的部位组合。
const visibleChoices=computed(()=>{
 const d=group.value?.preview,t=selectedTemplate.value
 if(!d||!t||!editableParts(d))return
 return item.value?.parts??initialParts(t,d)
})
async function locatePart(part:string){
 const key=item.value?.key
 await nextTick()
 if(key===item.value?.key)studio.value?.focusPart(part)
}
watch([()=>group.value?.source.version_id,()=>item.value?.template],()=>{picking.value=undefined})
function templateSummary(template:Template):string {
 const mainCount=template.slots.filter(slot=>slot.kind==='main').length
 const skuColors=new Set(template.slots.filter(slot=>slot.kind==='sku'&&slot.color_code).map(slot=>slot.color_code))
 const parts=printParts(template).map(p=>p.part)
 return [mainCount+' 张主图','SKU '+skuColors.size+' 色',parts.join('、')||'未设置可印区'].join(' · ')
}
async function api<T>(op:string,params:object={},categoryIds?:string[]){
 // 等待类目资料前固定用户已确认的店铺、印花和排版。
 const request:Record<string,unknown>=JSON.parse(JSON.stringify({op,...params}))
 if(categoryIds){
  request.categoryNames=await titleCategories(categoryIds)
  const dictionaries:Record<string,unknown>={}
  for(const cid of new Set(categoryIds)){
   if(!/^\d+$/.test(cid))continue
   try{
    const reply=await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(cid),shop_ids:[],refresh:false})
    if(!reply.ok)continue
    const data=record(record(reply.value).data)
    dictionaries[cid]=normalizeAttributes(record(data.categoryMetadata).categoryProductAttrList).filter(appliesTH)
   }catch{ /* 无字典时只传可核实的资料，允许继续存稿。 */ }
  }
  request.titleDictionaries=dictionaries
 }
 const r=await window.pod.source<T>('composition',request)
 if(!r.ok)throw Error('组合处理失败，请核对服务器连接、原图及权限。')
 return r.value
}
async function run(fn:()=>Promise<void>){
 if(busy.value)return
 busy.value=true;error.value=notice.value=''
 try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false}
}
let chooseToken=0
async function choose(keep=false){
 const token=++chooseToken
 const selectedStyleID=styleID.value
 if(!keep){
  templates.value=[];sets.value=[];usage.value=[];positions.value={};focus.value='';picking.value=undefined
  shopQuery.value='';preferred.value={};stores.value=[];storeIds.value=[];shopDoc.value=undefined;storeMode.value=false;storeTemplate.value=''
  colors.value=shades.value.map(s=>s[0])
 }
 if(!selectedStyleID)return
 const [r,owners]=await Promise.all([
  window.pod.catalog('listTemplates',{id:selectedStyleID}),
  api<typeof usage.value>('templateUsage',{style:selectedStyleID,version:product.value?.style_version_id})
 ])
 if(token!==chooseToken||styleID.value!==selectedStyleID)return
 if(!r.ok||!Array.isArray(r.value))throw Error('无法读取商品模板')
 if(!Array.isArray(owners))throw Error('无法核对印花已用模板，请刷新重试。')
 usage.value=owners
 const previous=templates.value
 applyTemplates(r.value as Template[])
 if(keep){
  // 刷新套图时保留已选店铺、印花和模板，只移除确实不存在的选择。
  const keys=new Map(previous.map(t=>[t.template_version_id,t.id]))
  const currentId=(id:string)=>templates.value.find(t=>t.template_version_id===id||t.id&&t.id===keys.get(id))?.template_version_id
  if(storeTemplate.value)storeTemplate.value=currentId(storeTemplate.value)||''
  sets.value=sets.value.flatMap(id=>currentId(id)??[])
  colors.value=colors.value.filter(code=>shades.value.some(([v])=>v===code))
  if(storeMode.value){
   shopDoc.value=undefined
   await changeMode(true)
  }else shopDoc.value=undefined
 }else sets.value=templates.value.slice(0,1).map(t=>t.template_version_id)
}
function applyTemplates(list:Template[]){
  const materials=Array.isArray(product.value?.attributes?.product_materials)?product.value?.attributes?.product_materials as Array<Record<string,unknown>>:[]
  const modes=new Map(materials.filter(item=>typeof item.asset_id==='string').map(item=>[String(item.asset_id),item.kind==='size'?'original':item.processing==='original'||item.processing==='print'?item.processing:'pending']))
  const sides=new Map(materials.filter(item=>typeof item.asset_id==='string').map(item=>[String(item.asset_id),typeof item.side==='string'?item.side:'unknown']))
  templates.value=list.map(template=>({...template,slots:template.slots.map(slot=>({...slot,side:sides.get(slot.base_asset_id)||slot.side,processing:(modes.get(slot.base_asset_id)||slot.processing||(slot.kind==='detail'?'original':'print')) as Template['slots'][number]['processing']}))}))
}
// 其他窗口保存后，回到工作台就刷新预览，避免用户为同一套图重新选店。
async function refreshTemplates(){
 if(busy.value||!styleID.value||!templates.value.length)return
 const token=++chooseToken
 const reply=await window.pod.catalog('listTemplates',{id:styleID.value})
 if(token!==chooseToken||busy.value||!reply.ok||!Array.isArray(reply.value))return
 const list=reply.value as Template[]
 const current=new Map(templates.value.map(t=>[t.template_version_id,t.row_version]))
 if(list.length!==current.size||list.some(t=>!current.has(t.template_version_id))){
  await run(load)
 }else if(list.some(t=>current.get(t.template_version_id)!==t.row_version)){
  applyTemplates(list)
 }
}
async function load(){
 const previous=styleID.value
 const r=await window.pod.catalog('listStyles',{})
 if(!r.ok||!Array.isArray(r.value))throw Error('无法读取基础商品')
 products.value=r.value as Style[]
 const a=await window.pod.source<Design[]>('designs',{})
 if(!a.ok)throw Error('无法读取印花')
  allDesigns.value=a.value
  const approved=a.value.filter(p=>p.state==='approved'&&/^\d+$/.test(p.print_code||'')&&p.review_decision==='approve')
  prints.value=approved.filter(composableDesign)
 for(const [key,choices] of Object.entries(partChoices.value)){
  if(choices.some(c=>!byId.value.has(c.version_id)))delete partChoices.value[key]
 }
 const valid=art.value.filter(id=>prints.value.some(p=>p.version_id===id))
 if(valid.length!==art.value.length)notice.value='部分印花已不可用，已从选择中移除。'
 art.value=valid
  if(!product.value)styleID.value=products.value.length===1?products.value[0]?.id||'':''
 await choose(!!previous&&previous===styleID.value&&templates.value.length>0)
}
function onFocus(){void refreshTemplates().catch(()=>{error.value='图片模板暂时无法刷新，已保留当前选择。'})}
onMounted(()=>{emit('consumed');void run(load);window.addEventListener('focus',onFocus)})
onUnmounted(()=>{chooseToken++;window.removeEventListener('focus',onFocus)})
const feedback=inject(compositionProgressKey,()=>createCompositionProgress(()=>active.value),true)
const selection=computed(()=>JSON.stringify([styleID.value,storeMode.value?storeIds.value:[],activeColors.value,included.value.map(p=>[p.design,p.back,p.template,p.parts,p.adjustments])]))
const generating=computed(()=>{
 const kind=feedback.status?.kind
 if(kind==='preparing')return true
 return feedback.batch?.selection===selection.value&&(kind==='running'||(kind==='waiting'&&!!feedback.batch?.ids?.length))
})
const autoTitle=ref(true)
const shufflePictures=ref(false)
async function titleCategories(ids:string[]){
 if(!ids.length)return {}
 try{
  const reply=await window.pod.miaoshouCategoryTree({site:'TH',refresh:false})
  if(reply.ok){
   const options=flattenMiaoshouCategoryTree(unwrapMiaoshouCategoryTree(reply.value))
   return Object.fromEntries(options.filter(o=>ids.includes(o.cid)&&!o.disabled&&o.name!==o.cid).map(o=>[o.cid,o.path]))
  }
 }catch{ /* 类目字典不可用时只使用已核实的商品与印花信息。 */ }
 return {}
}
async function submit(){
 if(busy.value||generating.value)return
 const generateTitle=autoTitle.value
 if(generateTitle&&!window.confirm('将发送印花预览图和刊登资料生成泰语标题，相同印花和资料会复用结果。最多调用算舟 AI '+draftCount.value+' 次，可能产生费用。继续吗？'))return
 feedback.batch={count:draftCount.value,selection:selection.value}
 const request=feedback.batch
 busy.value=true
 error.value=notice.value=''
 try{
  const rows=included.value
  if(!rows.length||composeWarning.value)throw Error(composeWarning.value||'请选择组合')
  if(!storeMode.value&&rows.some(r=>!r.description.trim()))throw Error('请在商品库补充商品描述。')
  const category=product.value?.category_id||''
  const ids=storeMode.value?chosen.value.map(p=>p.cid):[category].filter(Boolean)
  const attrs=product.value?.attributes||{}
  const choices=record(record(attrs.pending_tk).choices||record(attrs.miaoshou_metadata).choices)
  const titleProfile={attributes:choices.product,custom:record(attrs.pending_tk).custom,official:record(attrs.miaoshou).productAttributes,sizes:variants.value.map(v=>v.size_code)}
  const output=await api<{error?:string;message?:string;missing?:string[];count:number;ids:string[]}>('create',{
   style:styleID.value,version:product.value?.style_version_id,materials:product.value?.attributes?.product_materials,
   ...(storeMode.value?{stores:storeIds.value,catalogRevision:shopDoc.value?.revision,storeTemplate:storeTemplate.value||undefined}:{}),
   pairs:rows,confirmPair:rows.some(r=>r.back||r.parts?.length),colors:activeColors.value,includeIds:true,adjust:rows[0].adjust,product_detail:product.value?.attributes?.product_detail,size_chart:product.value?.attributes?.size_chart,
   shufflePictures:shufflePictures.value,generateTitle,category,titleProfile:generateTitle&&!storeMode.value?titleProfile:undefined},generateTitle?ids:undefined)
  if(output.error==='stale'){
   await load()
   throw Error('已刷新商品和店铺配置，请核对预览后再次生成。')
  }
  if(output.error==='parts')throw Error('部位或印花已变化，请重新选择部位和印花。')
  if(output.error==='pair')throw Error('印花组合未能确认，请检查审核状态或连接后重试。相同组合会复用编号。')
  if(output.error==='duplicate')throw Error('已选择相同的双面款和模板，请取消重复组合。')
  if(output.error==='templateConflict')throw Error(output.message||'同一商品的每个印花只能选一套模板。')
  if(output.error)throw Error(output.missing?.length?'缺少可印区域：'+output.missing.join('、'):'选中颜色缺少对应面别的模板图位，请调整颜色或模板。')
  request.count=output.count
  request.ids=output.ids||[]
  if(!storeMode.value&&rows===included.value)remember(rows)
 }catch(e){
  request.error=e instanceof Error?e.message:'组合处理失败，请检查网络和任务中心。'
 }finally{busy.value=false}
}
</script>
<template>
<section class="compose">
 <header class="compose-head">
  <div><p class="eyebrow">商品生产工作流</p><h1>组合贴图</h1></div>
  <button title="刷新商品与素材" aria-label="刷新商品与素材" :disabled="busy" @click="run(load)"><RefreshCw :size="16"/></button>
 </header>
 <p v-if="notice" role="status">{{notice}}</p><p v-if="error" role="alert">{{error}}</p>
 <PendingTitle v-for="job in active.filter(j=>j.state==='needsTitle')" :key="job.key" :job="job" :busy="busy"/>
 <div class="layout"><div class="selection-panel">
 <div class="selection-panel-head"><div><span class="section-kicker">素材组合</span><h2>选择印花与模板</h2></div><small>{{art.length}} 印花 · {{selectedSets.length}} 模板</small></div>
  <div class="selection-product bar"><div><b>基础商品</b><small>先确定款式和可用颜色</small></div><select :disabled="busy" v-model="styleID" @change="run(choose)"><option value="" disabled>请选择基础商品</option><option v-for="p in products" :key="p.id" :value="p.id">{{p.style_code}} · {{p.name}}</option></select><strong v-if="storeMode">{{chosen.length}} 家店</strong><strong v-else>{{colors.length}} 色 · {{variants.length}} SKU</strong></div>
 <div class="mode-switch bar"><button :aria-pressed="!storeMode" @click="run(()=>changeMode(false))">手动选模板</button><button :disabled="!product||busy" :aria-pressed="storeMode" @click="run(()=>changeMode(true))">按店铺生成</button></div>
 <section v-if="storeMode" class="selection-section">
  <div class="section-heading shop-heading"><b>泰国站 · 已选 {{chosen.length}} 家</b>
   <span class="shop-tools">
    <input type="search" v-model="shopQuery" placeholder="搜索店铺或方案"/>
    <button :disabled="busy||checks.loading.value" @click="detectStores(true)">{{checks.loading.value?'检测中…':'重新检测'}}</button>
    <button :disabled="busy||!selectable.length" @click="selectAllStores">{{allSelected?'清除当前':'全选可用'}}</button>
   </span>
  </div>
  <small v-if="!busy&&!shopDoc?.shops.length">请在商品库的「刊登配置」中为店铺新增方案。</small>
  <small v-else-if="!busy&&!storeOptions.length&&!unconfigured.length">未找到匹配的店铺或方案</small>
  <small v-else>同类目、套图、颜色尺码和尺码图共用一稿。每组用首选店的标题和描述，各店独立定价。下方可更换本次套图。<strong v-if="!needsTemplate&&layouts.size>1"> 当前每组印花将分 {{layouts.size}} 稿。</strong></small>
  <div class="store-options">
   <div v-for="g in storeOptions" :key="g.shop" class="store-choice">
    <label><input type="checkbox" :checked="storeIds.includes(schemeKey(g.current))" :value="g.shop" @change="selectStore(g.current,($event.target as HTMLInputElement).checked)" :disabled="busy||!!g.problem"/>{{g.name}}</label>
    <select :aria-label="g.name+'的刊登方案'" :value="schemeKey(g.current)" :disabled="busy||!g.available" @change="selectScheme(g.shop,($event.target as HTMLSelectElement).value)">
     <option v-for="p in g.items" :key="schemeKey(p)" :value="schemeKey(p)" :disabled="!!storeProblem(p)">{{p.name}}{{storeProblem(p)?' · '+storeProblem(p):''}}</option>
    </select>
    <small>{{g.problem||['类目 '+g.current.cid,storeTemplateName(g.current),g.current.colors.length+' 色',g.current.sizes.length+' 码',storePriceLabel(g.current)].join(' · ')}}</small>
   </div>
   <div v-for="s in unconfigured" :key="s.id" class="store-choice">
    <label><input type="checkbox" disabled/>{{s.name}}</label>
    <small>本款尚未配置店铺方案</small>
   </div>
  </div>
 </section>
 <section v-else class="selection-section color-section">
  <div class="section-heading">
   <div><b>适用颜色</b><small>选择本次需要生成的服装颜色</small></div>
   <button :disabled="!shades.length" @click="colors=colors.length?[]:shades.map(c=>c[0])">{{colors.length?'清空颜色':'全部颜色'}}</button>
  </div>
  <div class="color-options" role="group" aria-label="适用颜色">
   <label v-for="[code,label] in shades" :key="code" class="color-option" :title="label||code">
    <span class="color-swatch" aria-hidden="true" :style="{backgroundColor:swatches.get(colorName(label||''))??swatches.get(colorName(code))}"></span>
    <span class="color-name">{{label||code}}</span>
    <input type="checkbox" v-model="colors" :value="code">
   </label>
  </div>
 </section>
 <section class="selection-section"><div class="section-heading"><div><b>已审核印花</b><small>每个勾选的印花单独成组。同一件衣服贴多张图，请在「当前组合」里选图。</small></div><button @click="art=art.length?[]:prints.map(p=>p.version_id)">{{art.length?'清空':'全选'}}</button></div>
 <p v-if="!prints.length&&!busy">暂无已通过且已编号的印花 · <a href="#/prints">印花中心</a></p>
 <div v-if="!picking" class="tiles print-tiles">
  <label v-for="p in prints" :key="p.version_id" :title="printName(p)">
   <AssetPreview v-if="p.faces[0]" :id="p.faces[0].art_asset_id" alt="印花"/>
   <input type="checkbox" :value="p.version_id" v-model="art">
   <span class="print-meta" :class="{'long-code':(p.print_code?.length||0)>8}">
    <b :title="p.print_code">{{p.print_code}}</b><em :title="designParts(p)">{{designParts(p)}}</em>
   </span>
   <small class="print-name">{{printName(p)}}</small>
  </label>
 </div>
 <template v-else>
  <div class="section-heading"><b>选择{{sideNames[picking]}}印花</b><button @click="picking=undefined">取消</button></div>
  <div class="tiles print-tiles">
   <button v-for="p in choices" :key="p.version_id" type="button" :title="printName(p)" @click="addOpposite(p)">
    <AssetPreview :id="p.faces[0].art_asset_id" alt="印花"/>
    <span class="print-meta" :class="{'long-code':(p.print_code?.length||0)>8}">
     <b :title="p.print_code">{{p.print_code}}</b><em :title="designParts(p)">{{designParts(p)}}</em>
    </span>
    <small class="print-name">{{printName(p)}}</small>
   </button>
  </div>
  <small v-if="!choices.length">暂无可选的{{sideNames[picking]}}印花</small>
 </template>
  <div v-if="group&&selectedTemplate&&group.source.face_mode!=='pair'&&(group.back||quickPair||addSide)" class="pairing">
   <small v-if="group.back" class="pair-note">正面 {{group.source.print_code}} · 背面 {{group.back.print_code}}　仅用于商品生产，原印花保持独立。生成发布稿时使用组合编号。</small>
   <div class="section-heading">
    <button v-if="group.back" @click="separate"><Unlink :size="14"/>取消配对</button>
    <button v-else-if="quickPair" class="merge" @click="merge"><Link2 :size="15"/>合为双面款</button>
    <button v-else-if="addSide" :aria-pressed="picking===addSide" @click="picking=picking?undefined:addSide"><Plus :size="14"/>添加{{sideNames[addSide]}}印花</button>
   </div>
  </div>
 </section>
 <button v-if="item&&!item.back&&group&&linkedPrints(allDesigns,[group.source]).length" @click="askLinks(item,true)">查看关联印花 · {{linkedPrints(allDesigns,[group.source]).length}}</button>
 <PrintPartPicker v-if="visibleChoices&&item&&selectedTemplate&&group" :key="item.key" :choices="visibleChoices" :template="selectedTemplate" :design="group.preview" :prints="prints"
  :colors="previewColors" :labels="colorLabels" :other-count="others.length" @change="partChoices[item.key]=$event" @locate="locatePart" @apply="applyParts"/>
 <section v-else class="selection-section"><b>当前组合</b> <small>{{!group?'请先选择一张印花':!selectedTemplate?'请选择图片模板或店铺方案':'此组合已固定生产部位，请选择原始印花重新组合。'}}</small></section>
 <section class="selection-section"><div class="section-heading">
  <div><b>模板套系</b><small>{{templateHint}}</small></div>
  <button v-if="storeMode&&storeTemplate" :disabled="busy" @click="storeTemplate='';focus=''">恢复店铺默认</button>
  <button v-if="!storeMode&&sets.length" @click="sets=[]">清空模板</button>
 </div>
 <p v-if="!storeMode&&hint" role="alert" class="limit-note">{{hint}}</p>
 <p v-if="!templates.length&&!busy">暂无匹配模板</p>
  <div class="tiles template-tiles">
   <label v-for="t in templates" :key="t.template_version_id" :title="templateProblems.get(t.template_version_id)">
    <AssetPreview v-if="t.slots[0]" :id="t.slots[0].base_asset_id" alt="光版"/>
    <span>
     <input :type="storeMode?'radio':'checkbox'" :name="storeMode?'store-template':undefined" :checked="templateChecked(t.template_version_id)" :value="t.template_version_id"
      :disabled="storeMode&&(busy||!chosen.length||templateProblems.has(t.template_version_id))" @change="selectTemplate(t,$event)">
     <b :title="t.name">{{t.name}}</b>
     <small v-if="templateProblems.get(t.template_version_id)" class="limit-note">{{templateProblems.get(t.template_version_id)}}</small>
     <small v-else :title="templateSummary(t)">{{templateSummary(t)}}</small>
    </span>
   </label>
  </div>
 </section>
 <section v-if="storeMode&&pairs.length" class="selection-section"><div class="section-heading"><b>排版预览</b><small>{{draftCount}} 份发布稿 · {{chosen.length*groups.length}} 个投递目标</small></div><div class="bar"><button v-for="p in pairs" :key="p.key" :aria-pressed="item?.key===p.key" @click="focus=p.key">{{p.label}} · {{p.name}}</button></div></section>
 <section v-if="!storeMode&&pairs.length" class="selection-section combinations-section"><div class="section-heading"><div><b>发布组合</b><small>换模板前请先取消对应的组合</small></div><strong class="selection-count">已选 {{included.length}} 份</strong><button @click="toggleAll">{{included.length?'清空':'全选可用'}}</button></div>
 <div class="list"><div class="combination-row" v-for="p in pairs" :key="p.key">
  <input type="checkbox" :checked="checked.includes(p.key)" :disabled="!!conflicts.get(p.key)" :aria-label="'选择 '+p.label+' '+p.name" @change="togglePair(p)">
  <button :aria-pressed="item?.key===p.key" @click="focus=p.key"><span>{{p.label}}</span><i>×</i><span>{{p.name}}</span></button>
  <small v-if="conflicts.get(p.key)" class="limit-note" style="grid-column:2">{{conflicts.get(p.key)}}</small>
 </div></div>
 </section>
 </div>
 <PrintStudio v-if="item&&selectedDesign&&selectedTemplate" ref="studio" :key="item.key" :edit="item" :design="selectedDesign" :template="selectedTemplate" :colors="previewColors" :labels="colorLabels"/>
 <div v-else class="empty-preview"><Image :size="38"/>{{!product?'请选择基础商品':!art.length?'请选择印花':'请选择模板套系'}}</div>
 </div>
 <RelatedPrintDialog v-if="pendingLinks" mode="compose" :items="pendingLinks.items" :current="[pendingLinks.source]" :blocked="pendingLinks.blocked" @confirm="useLinks" @cancel="pendingLinks=undefined"/>
 <div class="composition-actions">
  <span>{{groups.length}} 组印花 · {{storeMode?chosen.length+' 家店':sets.length+' 套模板'}} <b>已选 {{draftCount}} 份</b></span>
  <small v-if="included.length>100" class="blocked">单批最多 100 份</small>
  <small v-else-if="composeWarning" class="blocked">{{composeWarning}}</small>
  <label title="每稿独立排序，主图、轮播图、尺码图和文字位置不变"><input type="checkbox" v-model="shufflePictures" :disabled="busy">逐稿打乱详情图、描述插图和 SKU 颜色</label>
  <label><input type="checkbox" v-model="autoTitle" :disabled="busy">AI 生成泰语标题</label>
  <small v-if="!autoTitle">图片完成后存为待补标题的发布稿</small>
  <small v-if="feedback.status?.kind==='error'" class="blocked" role="alert">{{feedback.status.detail}}</small>
  <a v-else-if="feedback.status?.kind==='saved'" href="#/drafts">查看发布稿</a>
  <a v-else-if="feedback.status" href="#/inbox" class="batch-status">{{feedback.status.title}}<small>{{feedback.status.detail}}</small></a>
  <button class="primary" :disabled="busy||generating||!!picking||!included.length||(!storeMode&&!variants.length)||draftCount>100||!!composeWarning" @click="submit"><Layers :size="16"/><template v-if="generating">正在生成…</template><template v-else>{{included.some(p=>p.back)?'确认双面并':included.some(p=>p.parts?.length)?'确认部位并':''}}生成 {{draftCount}} 份发布稿</template></button>
 </div>
</section>
</template>
<style scoped>
 .compose{font-size:13px;overflow-wrap:anywhere}
 .compose-head{display:flex;align-items:center;justify-content:space-between;gap:20px;border-bottom:1px solid var(--line);padding-bottom:16px;margin-bottom:12px}
 .compose-head h1{margin:2px 0 0;font-size:29px}
 .eyebrow{margin:0;color:var(--accent);font-size:12px}
 .bar,label{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
 .bar{padding:10px 0}
button{padding:8px 10px}
button[aria-pressed=true],a{color:var(--accent);background:var(--cockpit-input)}
input,select,textarea{accent-color:var(--accent);min-width:0;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px;padding:8px;font:inherit}
.mode-switch{padding:10px 18px}.mode-switch [aria-pressed=true],.selection-section [aria-pressed=true]{color:var(--accent);border-color:currentColor}
.shop-heading{flex-wrap:wrap}
.shop-tools{display:flex;align-items:center;gap:8px;flex:1 1 280px;min-width:0}
.shop-tools input{flex:1;max-width:240px}
.shop-heading .shop-tools button{margin-left:0;white-space:nowrap}
.store-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,215px),1fr));max-height:325px;overflow:auto;gap:8px;margin:10px 0}
.store-choice{min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:7px;align-content:start;padding:10px;border:1px solid var(--line);border-radius:6px;overflow-wrap:anywhere}
.store-choice label{display:flex;gap:8px;align-items:center;cursor:pointer;font-weight:600}
.store-choice:has(input:checked){border-color:var(--accent);background:var(--soft)}
.store-choice select{width:100%}.store-choice small{line-height:1.55}
.layout{display:grid;grid-template-columns:minmax(345px, .86fr) minmax(0,1.14fr);gap:18px;align-items:start;margin:14px 0}
.empty-preview{display:grid;place-content:center;justify-items:center;min-height:420px;gap:14px;background:var(--cockpit-input);color:var(--muted);border-radius:8px}
.composition-actions{position:sticky;bottom:0;display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 14px;background:var(--panel);border-top:1px solid var(--line);z-index:4}
.composition-actions span{color:var(--muted);margin-right:auto}
.batch-status{display:grid;gap:3px;color:var(--accent);max-width:100%}
.batch-status small{color:var(--muted)}
.composition-actions .primary:disabled{opacity:.65;cursor:default}
.composition-actions b{color:var(--cockpit-text);margin-left:12px}
.composition-actions .primary{color:var(--cockpit-bg);background:var(--accent);border:none;padding:10px 20px;border-radius:6px}
.composition-actions .primary:not(:disabled):hover{filter:brightness(1.08)}
.compose{container-type:inline-size}
@container(max-width:880px){.layout{grid-template-columns:minmax(0,1fr)}.empty-preview{min-height:180px}}
@container(max-width:1230px){.layout .selection-product{grid-template-columns:1fr auto}.selection-product>div{grid-column:1/-1}.selection-product small{display:none}}
 .selection-panel{overflow:hidden;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}
 .selection-panel-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 18px;border-bottom:1px solid var(--line);background:var(--cockpit-panel)}
 .selection-panel-head h2{margin:3px 0 0;font-size:17px;letter-spacing:0}
 .selection-panel-head small{white-space:nowrap}
 .section-kicker{display:block;color:var(--accent);font-size:11px;font-weight:600;letter-spacing:0}
 .selection-product{display:grid;grid-template-columns:minmax(130px,.65fr) minmax(180px,1.35fr) auto;gap:14px;align-items:center;padding:13px 18px;border-bottom:1px solid var(--line);background:var(--cockpit-bg)}
 .selection-product>div{display:grid;gap:3px}.selection-product select{width:100%}.selection-product>strong{font-size:12px;color:var(--accent);white-space:nowrap}
 .selection-section{padding:14px 18px;border-bottom:1px solid var(--line)}
 .selection-section:last-child{border-bottom:0}
 .section-heading{display:flex;align-items:center;gap:12px;margin-bottom:11px}
 .section-heading>div{display:grid;gap:3px;min-width:0}.section-heading b{font-size:13px}.section-heading small{font-size:11px}.section-heading button{margin-left:auto;padding:5px 8px;color:var(--muted);background:var(--cockpit-input);border-color:var(--line);font-size:11px}.section-heading button:hover{color:var(--accent);background:var(--cockpit-bg);border-color:var(--accent)}
 .selection-count{margin-left:auto;color:var(--accent);font-size:12px;font-variant-numeric:tabular-nums}.selection-count+button{margin-left:0}
 .color-options{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,max(110px,18%)),1fr));gap:8px}
 .color-option{
  display:grid;grid-template-columns:16px minmax(0,1fr) 16px;align-items:center;gap:7px;
  height:40px;padding:0 10px;border:1px solid var(--line);border-radius:7px;background:var(--panel);
  cursor:pointer;transition:border-color .15s,background .15s
 }
 .color-option:has(:checked){border-color:color-mix(in srgb,var(--accent) 48%,var(--line));background:var(--soft)}
 .color-option:is(:hover,:focus-within){border-color:var(--accent)}
 .color-swatch{width:16px;height:16px;border:1px solid color-mix(in srgb,var(--cockpit-text) 26%,transparent);border-radius:50%;background:var(--muted)}
 .color-name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500}
 .color-option input{width:16px;height:16px;margin:0;padding:0}
  .selection-section .tiles{gap:10px;padding:1px;scrollbar-width:thin}
  .selection-section .print-tiles{
   grid-template-columns:repeat(auto-fill,minmax(min(100%,clamp(130px,18%,154px)),1fr));
   max-height:386px;align-content:start;scrollbar-gutter:stable
  }
  .selection-section .template-tiles{grid-template-columns:repeat(auto-fill,minmax(180px,220px));justify-content:start;max-height:280px}
  .selection-section .template-tiles>label{min-width:0}
 .selection-section .tiles label,.selection-section .tiles>div{gap:5px;padding:5px;border:1px solid transparent;border-radius:7px;background:var(--cockpit-bg);transition:border-color .15s,background .15s}
 .selection-section .tiles label:hover,.selection-section .tiles>div:hover{border-color:color-mix(in srgb,var(--accent) 55%,var(--line))}.selection-section .tiles label:has(:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--cockpit-bg))}
 .selection-section .tiles .asset-preview{border-radius:4px;background:#fff}.selection-section .tiles label>span:last-child,.selection-section .tiles>div{font-size:11px}.selection-section .tiles label>span:last-child{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles label>span:last-child em{font-style:normal;color:var(--muted);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.selection-section .tiles input{flex:none;margin:0}
 .selection-section .tiles.template-tiles label>span:last-child{display:grid;grid-template-columns:auto minmax(0,1fr);gap:3px 5px;width:100%}
 .template-tiles label b,.template-tiles label small{overflow:hidden;text-overflow:ellipsis}
 .template-tiles label small{grid-column:1/-1;font-size:11px;line-height:1.5;white-space:nowrap}
 .template-tiles label:has(:disabled){opacity:.6;cursor:not-allowed}
 .template-tiles label small.limit-note{white-space:normal;overflow-wrap:anywhere;margin:0;color:#edb54c}
 .combinations-section{background:var(--cockpit-bg)}.combinations-section .list{display:grid;gap:5px;max-height:190px;padding-right:2px}.combination-row{display:grid;grid-template-columns:18px minmax(0,1fr);align-items:center;gap:7px}.combination-row>input{margin:0}.combination-row>button{display:flex;align-items:center;gap:8px;min-width:0;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);text-align:left;font-size:12px}.combination-row>button:hover,.combination-row>button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}.combination-row>button i{color:var(--muted);font-style:normal}.limit-note{margin:8px 0;color:#d98c62;font-size:11px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(116px,1fr));gap:12px;overflow:auto;max-height:310px}
.tiles label,.tiles>div{align-content:start;display:grid;gap:6px;cursor:pointer}
.tiles label:has(:checked){color:var(--accent)}
.pairing{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
.pair-note{display:block;color:var(--accent);margin-bottom:10px;line-height:1.6}
.pairing button{display:flex;align-items:center;gap:6px}
.pairing .merge{color:var(--accent);border-color:currentColor}
.pairing .section-heading{margin-bottom:0}
.selection-section .print-tiles>:is(label,button){
 position:relative;container-type:inline-size;display:grid;grid-template-columns:minmax(0,1fr);align-content:start;
 min-width:0;gap:0;padding:0 0 8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);text-align:left
}
.selection-section .print-tiles>:is(label,button):is(:hover,:focus-within){border-color:var(--accent)}
.selection-section .print-tiles>label:has(:checked){border-color:var(--accent);background:var(--soft);box-shadow:inset 0 0 0 1px var(--accent)}
.selection-section .print-tiles .asset-preview{
 aspect-ratio:1.16;grid-template:minmax(0,1fr)/minmax(0,1fr);padding:5px;border-radius:7px 7px 0 0;
 background:repeating-conic-gradient(#8595a115 0 25%,transparent 0 50%) 0 0/20px 20px,color-mix(in srgb,var(--panel) 92%,var(--muted))
}
.print-tiles :deep(.asset-preview img){min-width:0;min-height:0;background:none}
.print-tiles input[type=checkbox]{position:absolute;top:7px;left:7px;padding:0;appearance:none;border:1px solid #c6d2d9a6;border-radius:4px;background:#10191dbb}
.print-tiles input[type=checkbox]:checked{appearance:auto;accent-color:var(--accent)}
.print-meta{display:flex;align-items:center;gap:6px;min-width:0;margin:8px 8px 4px;line-height:20px}
.print-meta b,.print-meta em{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.print-meta b{flex:none;max-width:100%;font-size:14px;font-variant-numeric:tabular-nums}
.print-meta em{margin-left:auto;padding:0 5px;border-radius:4px;background:var(--soft);color:var(--accent);font-style:normal;font-size:11px}
/* 长编号独占整行，部位移至预览右上角，避免挤压数字。 */
.print-meta.long-code b{font:600 clamp(10px,7cqi,13px)/20px Consolas,monospace}
.print-meta.long-code em{position:absolute;top:7px;right:7px;max-width:calc(100% - 40px);background:#081215d9;color:#ecf3f5}
.print-name{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:0 8px;height:34px;font-size:12px;line-height:17px;white-space:normal;overflow-wrap:anywhere}
.list{max-height:300px;overflow:auto;margin-bottom:12px}
 .blocked{color:#bd3f3f}
 @media(max-width:760px){.compose-head h1{font-size:25px}.selection-panel-head{align-items:flex-start;flex-direction:column;padding:14px}.selection-product{grid-template-columns:1fr;gap:8px;padding:12px 14px}.selection-product>strong{justify-self:start}.selection-section{padding:13px 14px}.section-heading{align-items:flex-start}}
small{color:var(--muted)}
@media(max-width:850px){.layout{grid-template-columns:1fr}}
</style>
