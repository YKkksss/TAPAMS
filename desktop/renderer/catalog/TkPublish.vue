<script setup lang="ts">
import {computed,onMounted,ref,reactive,watch,onUnmounted,inject} from 'vue'
import {Store,RefreshCw,Save,Package,SlidersHorizontal,Search,ChevronDown} from '@lucide/vue'
import type {Shop,Result,CollectBoxItem,MiaoshouCategoryAttribute as Attribute} from '../model'
import type {ProductDraft} from './page'
import CategoryCascader from './CategoryCascader.vue'
import ProductAttribute from './ProductAttribute.vue'
import type {MiaoshouCategoryOption} from './category'
import {appliesTH,requiredAttributes,requiredCertificates,record,list,flag,label,options,validShop,warehouses,buildAttributes,inheritProductChoices,buildProductAttributes,buildSKUMap,sampleVariants,axes,variantOptions,matchSampleColors,normalizeAttributes,ensureSalesMappings,sampleMappingsComplete} from './tk'
import type {Choices,Data,Option,Axis} from './tk'
import {shopSalePlan} from './tk'
import {resolveReference,type Reference} from './salesLibrary'
import {saleLookupKey,previousSales,reuseSales,saleAxisLabel,saleOptionLabel,needsThaiSales} from './tk'

const props=defineProps<{linked?:boolean;batchCheck?:boolean;boundShop?:string;embedded?:boolean;revision?:boolean;draft:ProductDraft;receipts?:CollectBoxItem[]; busy:boolean; categories:MiaoshouCategoryOption[]; treeError:string; treeBusy:boolean; staleTree:boolean}>()
const emit=defineEmits<{save:[];reload:[]}>()
const d=props.draft
const inDraft=props.embedded&&props.revision
const lookupSales=inject(saleLookupKey,undefined)
const reused=ref(false)
const modified=ref(false)
function markChanged(){if(inDraft)modified.value=true}
function onFieldChange(event:Event){
  if(event.target instanceof HTMLSelectElement||event.target instanceof HTMLInputElement)markChanged()
}
const old=record(d.attributes.miaoshou)
const pending=record(d.attributes.pending_tk)
const saved= pending.choices ? pending : record(d.attributes.miaoshou_metadata)
const shops=ref<Shop[]>([])
const ids=ref<string[]>(props.revision&&Array.isArray(saved.shop_ids)?saved.shop_ids.map(String):[])
const cid=ref(String(saved.cid||d.category_id))
const category=computed(()=>props.categories.find(c=>c.cid===cid.value&&!c.disabled))
const selected=computed(()=>shops.value.filter(s=>ids.value.includes(s.external_shop_id)))
const form=reactive({
  stock:Number(saved.stock??0),cod:flag(saved.cod??old.isCodOpen)
})
// 妙手当前接口只支持平台默认配送，保留常量以便商品库和发布稿使用同一配置。
const deliveryOptionSetType='default'
const blank=():Choices=>({color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}})
const choices=ref<Choices>(saved.version===2&&saved.choices?JSON.parse(JSON.stringify(saved.choices)):blank())
choices.value.product??={}
if(!pending.choices&&cid.value&&String(old.cid)===cid.value){
  inheritProductChoices(choices.value,old.productAttributes??saved.attribute_dictionary)
}
type VariantSource=NonNullable<ReturnType<typeof sampleVariants>>
const source=ref<VariantSource|undefined>(Array.isArray(saved.sample_axes)&&Array.isArray(saved.sample_keys)?{
  sample_axes:saved.sample_axes,sample_keys:saved.sample_keys,sample_shop:String(saved.sample_shop),sample_cid:String(saved.sample_cid)
}:undefined)
const variants=computed(()=>source.value?.sample_shop===ids.value[0]&&ids.value.length===1&&source.value?.sample_cid===cid.value?source.value:undefined)
const official=ref<Attribute[]>([])
const shopSales=ref<Data>({})
const salesStatus=ref<Data>({})
const otherCategories=ref<Data>({})
const references=ref<Record<string,Reference[]>>({})
const preferred=ref<Record<string,string>>({})
const selectedRef=ref('')
const problems=ref<Record<string,string>>({})
function selectReference(shop:string,ref:string){
 const option=references.value[shop]?.find(o=>o.ref===ref)
 if(!option)return
 preferred.value[shop]=ref
 selectedRef.value=ref
 shopSales.value[shop]=option.sales
 salesStatus.value[shop]=option.status
 delete problems.value[shop]
 delete otherCategories.value[shop]
 markChanged()
}
const manualScope=ref('')
const salesScope=computed(()=>[cid.value,...ids.value.slice().sort()].join('|'))
const hasProfiles=computed(()=>inDraft&&selected.value.length>0&&manualScope.value!==salesScope.value&&
  selected.value.some(s=>salesStatus.value[s.external_shop_id]||shopSales.value[s.external_shop_id]||otherCategories.value[s.external_shop_id]))
const matchesByShop=computed(()=>selected.value.map(s=>{
  const id=s.external_shop_id
  const state=salesStatus.value[id]
  let problem=''
  try{
    if(problems.value[id])throw Error(problems.value[id])
    if(state==='invalid')throw Error('上次回读规格不一致，请重新核对样板')
    if(otherCategories.value[id])throw Error('本店同款样板属于类目 '+otherCategories.value[id]+'，请分开核对类目')
    if(!['100000','100007'].every(id=>official.value.some(a=>a.attrId===id)))throw Error('类目销售属性已变化')
    shopSalePlan(shopSales.value[id],id,cid.value,d.style_code||'',d.variants)
  }catch(e){problem=e instanceof Error?e.message:'请核对本店规格'}
  return {id,name:s.name,problem,verified:state==='verified'}
}))
const firstProblem=computed(()=>matchesByShop.value.find(m=>m.problem))
function useManualMapping(){
  manualScope.value=salesScope.value
  markChanged()
  matchSales()
}
const sales=computed<Attribute[]>(()=>official.value.map(a=>{
  const sample=variants.value?.sample_axes.find(v=>a.attrId===v.attrId)
  return sample?{...a,values:sample.values}:a
}))
const products=ref<Attribute[]>([])
const rules=ref<Data>({})
const codAllowed=computed(()=>flag(rules.value.codIsSupported??rules.value.isSuppCod))
const sizesRequired=computed(()=>flag(rules.value.sizeChartIsRequired)||flag(rules.value.isSizeChartMandatory))
const warehouseIds=reactive({...record(saved.warehouses??d.logistics.tk_warehouses)} as Record<string,string>)
type StoreValues={brand:string;manufacturer:string;person:string}
const values=reactive<Record<string,StoreValues>>(JSON.parse(JSON.stringify(record(saved.values))))
const oldShops=list(old.collectBoxDetailShopList)
const entries=ref<Record<string,{warehouses:Option[];brands:Option[];makers:Option[];people:Option[];next:string;keyword:string}>>({})
const loading=ref(false), ready=ref(false), error=ref(''), warning=ref(''), message=ref('')
const dictionaryTimes=ref<string[]>([])
const checked=ref(''),reloading=ref(false)
let requestVersion=0
onUnmounted(()=>{requestVersion++})
function unwrap(result:Result<unknown>){
  if(!result.ok)throw Error(result.detail||'读取失败，请检查妙手授权或稍后刷新')
  const response=record(result.value)
  if(!response.fetched_at||!response.source) throw Error('服务端未提供字典快照，请更新工作台服务')
  return {data:record(response.data),at:String(response.fetched_at),fallback:response.source==='fallback'}
}
async function loadShops(){
  reloading.value=true
  error.value=''
  try{
    const result=await window.pod.shops('list')
    if(!result.ok||!Array.isArray(result.value))throw Error('店铺列表读取失败')
    shops.value=(result.value as Shop[]).filter(validShop).filter(s=>!props.boundShop||props.boundShop===s.external_shop_id)
    if(!inDraft&&!ids.value.length&&shops.value.length===1)ids.value=[shops.value[0].external_shop_id]
    for(const s of shops.value){
      const key=s.external_shop_id
      const prior=oldShops.find(x=>String(x.shopId)===key)
      values[key]??={brand:String(prior?.brandId||old.brandId||''),manufacturer:String((prior?.manufacturerIds as string[])?.[0]||''),person:String((prior?.responsiblePersonIds as string[])?.[0]||'')}
      // 旧稿可能使用本地店铺 UUID 或只保存一个仓库值，统一迁移到妙手外部店铺号。
      if(!warehouseIds[key]){
        const oldWarehouses=record(saved.warehouses??d.logistics.tk_warehouses)
        const candidate=oldWarehouses[key]||oldWarehouses[s.id]||(ids.value.length===1&&ids.value[0]===key&&Object.keys(oldWarehouses).length===1?Object.values(oldWarehouses)[0]:'')
        if(candidate)warehouseIds[key]=String(candidate)
      }
    }
  }catch(e){shops.value=[];error.value=String(e)}
  finally{reloading.value=false}
}
onMounted(()=>{if(props.revision&&!props.batchCheck)void loadShops()})
const missingShops=computed(()=>ids.value.filter(id=>!shops.value.some(s=>s.external_shop_id===id)))
function matchSales(){
  const current=variants.value
  ensureSalesMappings(d,sales.value,choices.value,current?.sample_keys,current?.sample_axes)
  matchSampleColors(d,current,choices.value.color)
}
function changeAxis(axis:Axis){
  choices.value[axis].values={}
  matchSales()
}
function autoMatch(){
  for(const axis of axes){
    const mapping=choices.value[axis]
    for(const {code} of variantOptions(d,axis))if(!mapping.values[code])delete mapping.values[code]
  }
  matchSales()
  markChanged()
}
function useCategoryValues(){
  source.value=undefined
  reused.value=false
  undoSample.value=undefined
  sampleError.value=''
  for(const axis of axes)choices.value[axis].values={}
  autoMatch()
}
function brandOptions(data:Data){
  return options(list(data.brandList).filter(row=>row.authorizedStatus==='AUTHORIZED'),'brandId','brandName')
}

async function sync(refresh=false){
  const run=++requestVersion
  undoField.value=undefined
  error.value='';warning.value='';message.value='';checked.value=''
  ready.value=false;loading.value=false
  entries.value={};rules.value={};products.value=[];official.value=[]
  shopSales.value={};salesStatus.value={};otherCategories.value={};references.value={};problems.value={}
  if(!category.value||props.staleTree||(props.revision&&((!inDraft&&!selected.value.length)||missingShops.value.length)))return
  const keys=selected.value.map(s=>s.external_shop_id)
  const shop_ids=keys
  loading.value=true
  let subject='类目属性'
  const times:string[]=[]
  function data(reply:Result<unknown>){
    if(run!==requestVersion)throw Error('已切换')
    const r=unwrap(reply)
    times.push(r.at)
    if(r.fallback)warning.value='妙手暂不可用，当前展示历史快照。请刷新后再保存。'
    return r.data
  }
  try{
    if(!Number.isSafeInteger(Number(cid.value)))throw Error('类目编号超出安全范围')
    const snapshot=data(await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(cid.value),shop_ids,refresh,...(inDraft&&keys.length?{style_code:d.style_code}:{})}))
    const meta=record(snapshot.categoryMetadata)
    otherCategories.value={...record(snapshot.shopSalesCategories)}
    for(const id of keys){
      const pref=preferred.value[id]||(String(saved.cid)===cid.value?String(record(saved.sales_refs)[id]||(props.boundShop===id?saved.sales_ref:'')||''):'')
      const previous=record(saved.shop_sales)[id]
      const pick=resolveReference(snapshot,id,cid.value,d.style_code||'',d.variants,pref,previous)
      references.value[id]=pick.options
      shopSales.value[id]=pick.sales
      salesStatus.value[id]=pick.state
      if(pick.sales||pick.problem)delete otherCategories.value[id]
      if(pick.choice)preferred.value[id]=pick.choice
      if(pick.problem)problems.value[id]=pick.problem
    }
    // 手工确认过的单店样板优先，切换目标后只读取新店的规格。
    if(variants.value&&!saved.shop_sales&&salesStatus.value[keys[0]]!=='invalid'&&sampleMappingsComplete(d,choices.value,variants.value.sample_keys))manualScope.value=salesScope.value
    if(!Array.isArray(meta.categorySaleAttrList)&&(props.revision||!Array.isArray(meta.categoryProductAttrList)))throw Error('未返回销售规格')
    official.value=normalizeAttributes(meta.categorySaleAttrList)
    products.value=normalizeAttributes(meta.categoryProductAttrList).filter(appliesTH)
    rules.value=record(meta.categoryConfig)
    for(const a of products.value)choices.value.product[a.attrId]??=[]
    if(variants.value&&(!variants.value.sample_keys.length||variants.value.sample_axes.length!==2||
      !variants.value.sample_axes.every(v=>official.value.some(a=>a.attrId===v.attrId)))){
      source.value=undefined
      for(const axis of axes)choices.value[axis].values={}
      message.value='当前类目与样板销售属性不一致，请重新核对规格'
    }
    matchSales()
    // 类目选项不足时，复用同店同款已确认的销售轴。核对期间切换店铺时丢弃旧响应。
    if(inDraft&&!hasProfiles.value&&lookupSales&&selected.value.length===1&&!variants.value&&unmatched.value.length&&!warning.value){
      const shop=selected.value[0]
      const history=await lookupSales(shop,cid.value)
      if(run!==requestVersion)return
      for(const attrs of history){
        const prior=previousSales(attrs,shop.external_shop_id,cid.value)
        if(!prior)continue
        const matched=reuseSales(d,official.value,choices.value,prior)
        if(!matched)continue
        source.value=prior.sample
        choices.value=matched
        reused.value=true
        break
      }
    }
    subject='仓库'
    const wh=keys.length?data(await window.pod.miaoshouTkWarehouses({shop_ids,refresh})):{}
    for(const key of keys){
      const shop_id=key
      const available=warehouses(wh,key)
      const possible=available.filter(w=>!w.disabled)
      const defaults=possible.filter(w=>w.primary)
      if(!props.linked&&!possible.some(w=>w.id===warehouseIds[key]))warehouseIds[key]=defaults.length===1?defaults[0].id:''
      subject='品牌'
      const b=data(await window.pod.miaoshouTkBrands({shop_id,refresh}))
      subject='制造商'
      const makers=flag(rules.value.manufacturerIsRequired)?options(data(await window.pod.miaoshouTkManufacturers({shop_id,refresh})).manufacturerList):[]
      subject='欧盟责任人'
      const people=flag(rules.value.responsiblePersonIsRequired)?options(data(await window.pod.miaoshouTkResponsiblePersons({shop_id,refresh})).responsiblePersonList):[]
      entries.value[key]={warehouses:available,brands:brandOptions(b),makers,people,next:String(b.nextPageToken||''),keyword:''}
    }
    dictionaryTimes.value=times.slice(0,2)
    checked.value=times.sort()[0]
    ready.value=true;rollback=undefined
  }catch(e){if(run===requestVersion){error.value=subject+'：'+(e instanceof Error?e.message:'读取失败');if(rollback){rollback();rollback=undefined;message.value='新类目读取失败，已恢复之前的选择'}}}
  finally{if(run===requestVersion)loading.value=false}
}
const needed=computed(()=>requiredAttributes(products.value,choices.value))
const certificates=computed(()=>requiredCertificates(products.value,choices.value,rules.value))
const unmatched=computed(()=>axes.flatMap(axis=>{
 const mapping=choices.value[axis]
 return variantOptions(d,axis).filter(v=>!mapping.values[v.code])
}))
function saleValues(axis:Axis){
  return sales.value.find(a=>a.attrId===choices.value[axis].attr)?.values||[]
}
const emptyAxes=computed(()=>axes.filter(axis=>choices.value[axis].attr&&!saleValues(axis).length)
  .map(axis=>axis==='color'?'颜色':'尺码').join('、'))
const sampleConflict=computed(()=>variants.value&&!unmatched.value.length&&!sampleMappingsComplete(d,choices.value,variants.value.sample_keys))
function saleValueUsed(axis:Axis,code:string,id:string){
  return Object.entries(choices.value[axis].values).some(([other,value])=>other!==code&&value===id)
}
function setSaleMapping(axis:Axis,code:string,id:string){
  markChanged()
  choices.value[axis].values[code]=id
  message.value=''
}
// 兼容旧草稿的单个字符串；自定义文本与官方值编号始终分开。
const custom=ref<Record<string,string[]>>(Object.fromEntries(Object.entries(record(saved.custom)).map(([key,value])=>
  [key,(Array.isArray(value)?value:[value]).filter((v):v is string=>typeof v==='string'&&!!v.trim())]
)))
const hasCustom=computed(()=>Object.values(custom.value).some(values=>values.length>0))
function changeAttribute(key:string,ids:string[],texts:string[]){
  markChanged()
  choices.value.product[key]=ids
  custom.value[key]=texts
  undoField.value=undefined
  message.value=''
}
function attributeExample(field:Attribute){
  const duplicate=products.value.some(other=>other.attrId!==field.attrId&&other.name===field.name&&label(other)===label(field))
  if(duplicate&&field.values?.length)return '如：'+field.values.slice(0,2).map(v=>v.valueNameAlias||v.name).join('、')
}
const undoField=ref<()=>void>()
function clearField(a:Attribute){
 markChanged()
 const key=a.attrId,before=choices.value.product[key],prior=custom.value[key]??[],run=requestVersion
 choices.value.product[key]=[]
 custom.value[key]=[]
 undoField.value=()=>{
  if(run===requestVersion){choices.value.product[key]=before;custom.value[key]=prior}
  undoField.value=undefined
 }
}
function selectCategory(next:string){
  if(next===cid.value||!props.categories.some(c=>c.cid===next&&!c.disabled))return
  if(category.value&&!window.confirm('更换类目将重新匹配颜色、尺码和 '+Object.values(choices.value.product).filter(x=>x.length).length+' 个已选属性。继续吗？'))return
  markChanged()
  const previous={cid:cid.value,choices:choices.value,custom:custom.value,cod:form.cod}
  cid.value=next;choices.value=blank();custom.value={};form.cod=false
  rollback=()=>{cid.value=previous.cid;choices.value=previous.choices;custom.value=previous.custom;form.cod=previous.cod}
}
let rollback:(()=>void)|undefined
const sampleID=ref(''),sample=ref<Data>(),reading=ref(false),sampleError=ref('')
const undoSample=ref<()=>void>()
const detailOptions=computed(()=>Array.from(new Set(props.receipts?.filter(r=>r.state==='created'&&r.shop_id===selected.value[0]?.id&&r.detail_id).map(r=>r.detail_id))))
watch([sampleID,ids,cid],()=>{sample.value=undefined;sampleError.value=''},{deep:true})
watch(ids,()=>{sampleID.value='';undoSample.value=undefined;reused.value=false},{deep:true})
watch(cid,(_,previous)=>{if(previous){preferred.value={};sampleID.value='';undoSample.value=undefined;reused.value=false}})
async function readSample(onlySales=false){
  const id=Number(sampleID.value),shop=Number(selected.value[0]?.external_shop_id),run=requestVersion
  sampleError.value=''
  if(!/^[1-9]\d*$/.test(sampleID.value)||!Number.isSafeInteger(id)){sampleError.value='请输入有效的采集箱详情编号';return}
  if(selected.value.length!==1||!Number.isSafeInteger(shop)||shop<=0){sampleError.value='请核对店铺编号';return}
  reading.value=true;sample.value=undefined;message.value=''
  try{
    const r=await window.pod.miaoshouCollectBoxDetail({detail_id:id,shop_id:shop})
    if(run!==requestVersion||sampleID.value!==String(id))return
    const item=r.ok?record(record(r.value).shopCollectItemInfo):{}
    if(String(item.shopId)!==String(shop)||String(item.detailId)!==String(id)||item.site!=='TH')throw Error()
    if(category.value&&String(item.cid)!==cid.value){sampleError.value='样板类目与当前稿件不同，请换用同类目商品';return}
    if(!props.categories.some(c=>!c.disabled&&c.cid===String(item.cid)))throw Error()
    const variants=sampleVariants(item)
    if(onlySales){
      if(!variants||!variants.sample_axes.every(a=>official.value.some(v=>v.attrId===a.attrId))){
        sampleError.value='该样板缺少当前类目可用的颜色、尺码或 SKU 组合，请更换样板'
        return
      }
      fillSample({cid:item.cid,variants},true)
      return
    }
    sample.value=Object.fromEntries(['cid','productAttributes','packageLength','packageWidth','packageHeight','weight','isCodOpen'].map(k=>[k,item[k]]))
    if(variants)sample.value.variants=variants
  }catch{if(run===requestVersion&&sampleID.value===String(id))sampleError.value='未能核对本店采集箱商品，请检查详情编号及店铺授权'}
  finally{reading.value=false}
}
function fillSample(item=sample.value,onlySales=false){
  if(!item)return
  if(category.value&&String(item.cid)!==cid.value){message.value='样板类目不同，请先核对类目';return}
  const before=JSON.stringify({source:source.value,cid:cid.value,choices:choices.value,weight:d.weight_g,logistics:d.logistics,cod:form.cod})
  undoSample.value=()=>{
    const prior=JSON.parse(before)
    source.value=prior.source
    if(onlySales){
      for(const axis of axes)choices.value[axis]=prior.choices[axis]
      markChanged()
    }else{
      cid.value=prior.cid;choices.value=prior.choices;d.weight_g=prior.weight;d.logistics=prior.logistics;form.cod=prior.cod
    }
    undoSample.value=undefined;message.value='已撤回样板预填'
  }
  cid.value=String(item.cid)
  if(item.variants&&ids.value.length===1){
    reused.value=false
    source.value=item.variants as VariantSource
    for(const [i,axis] of axes.entries()){
      const mapping=choices.value[axis],a=source.value.sample_axes[i]
      mapping.attr=a.attrId
      for(const [code,id] of Object.entries(mapping.values))if(!a.values.some(v=>v.id===id))delete mapping.values[code]
    }
    matchSales()
  }
  if(onlySales){markChanged();return}
  for(const k of ['packageLength','packageWidth','packageHeight'])if(!d.logistics[k]&&Number(item[k])>0)d.logistics[k]=Number(item[k])
  if(!d.weight_g&&Number(item.weight)>0)d.weight_g=Math.round(Number(item.weight)*1000)
  if(old.isCodOpen==null&&saved.cod==null&&!form.cod)form.cod=flag(item.isCodOpen)
  const skipped:string[]=[]
  for(const a of list(item.productAttributes)){
    const key=String(a.attributeId)
    const ids=list(a.attributeValues).map(v=>String(v.valueId??''))
    if(!ids.length||choices.value.product[key]?.length||custom.value[key]?.length)continue
    const field=products.value.find(p=>p.attrId===key)
    if(!field||ids.some(id=>!field.values?.some(v=>v.id===id))||ids.length>1&&!flag(field.isMultipleSelected)){
      skipped.push((field?label(field):'属性')+'（'+key+'）')
      continue
    }
    choices.value.product[key]=ids
  }
  markChanged()
  sample.value=undefined;message.value='已预填空缺，尚未保存'+(skipped.length?'。未匹配当前类目，请手选：'+skipped.join('、'):'')
}
function stageConfig(){
  d.attributes.pending_tk=JSON.parse(JSON.stringify({...variants.value,sales_refs:{...preferred.value},version:2,cid:cid.value,choices:choices.value,custom:custom.value,shop_ids:ids.value,stock:form.stock,cod:form.cod,values,warehouses:warehouseIds,price_template_id:priceId.value,pricing_reference:appliedPrice.value}))
}
function stash(){
  stageConfig()
  undoSample.value=undefined
  emit('save')
}
const scope=computed(()=>[category.value?.cid,...selected.value.map(s=>s.external_shop_id).sort(),missingShops.value.length,props.staleTree].join('|'))
if(!props.batchCheck)watch(scope,()=>void sync(),{immediate:true})
async function refreshAll(){
  emit('reload')
  const before=scope.value
  if(props.revision)await loadShops()
  if(before===scope.value&&(!props.revision||!error.value))await sync(true)
}
async function searchBrands(key:string,more=false){
  if(loading.value)return
  const entry=entries.value[key],run=requestVersion
  loading.value=true;error.value=''
  try{
    const r=unwrap(await window.pod.miaoshouTkBrands({shop_id:key,brand_name:entry.keyword,next_page_token:more?entry.next:''}))
    if(run!==requestVersion)return
    if(r.fallback)throw Error('品牌刷新失败')
    const found=brandOptions(r.data)
    const keep=more?entry.brands:entry.brands.filter(o=>o.id===values[key].brand)
    entry.brands=[...keep,...found.filter(b=>!keep.some(v=>v.id===b.id))]
    const next=String(r.data.nextPageToken||'')
    entry.next=more&&next===entry.next?'':next
  }catch(e){if(run===requestVersion)error.value=String(e)}
  finally{if(run===requestVersion)loading.value=false}
}
const inventorySource=ref(String(record(saved.pricing_reference).stock_source||''))
const trial=computed(()=>{
 const cost=String(d.logistics.originPrice||''),sale=String(d.price)
 if(d.currency!==d.logistics.originCurrency||![cost,sale].every(s=>/^\d{1,10}(\.\d{1,2})?$/.test(s)&&Number(s)>0))return ''
 const cents=(s:string)=>{const [i,f='']=s.split('.');return Number(i)*100+Number(f.padEnd(2,'0'))}
 return ((cents(sale)-cents(cost))/100).toFixed(2)
})
const appliedPrice=ref(record(saved.pricing_reference))
function applyPricing(){
 markChanged()
 const value=template.value
 if(!value||priceError.value||priceBusy.value||!inventorySource.value)return
 appliedPrice.value={id:priceId.value,at:priceAt.value,version:String(value.version??value.gmtModified??priceAt.value),
  fees:fees.value,currency:d.currency,precision:2,source:'manual',stock_source:inventorySource.value,cost:d.logistics.originPrice,cost_currency:d.logistics.originCurrency,amount:String(d.price),stock:form.stock,shops:[...ids.value].sort(),warehouses:{...warehouseIds}}
 message.value='已记录试算依据，未改动售价和库存'
}
const priceAt=ref('')
const priceInfo=ref<Data>({}), templates=ref<Data[]>([])
const priceError=ref(''),priceBusy=ref(false),pricePage=ref(0),priceTotal=ref(0)
const priceId=ref(String(saved.price_template_id||''))
async function pricing(page=1){
  priceError.value='';priceBusy.value=true
  try{
    if(page===1){
      const defaults=unwrap(await window.pod.miaoshouTkSiteDefaults({refresh:!!pricePage.value}))
      if(defaults.fallback)throw Error('站点费用刷新失败')
      priceInfo.value=defaults.data
    }
    const result=unwrap(await window.pod.miaoshouTkPriceTemplates({site:'TH',page_no:page,page_size:20,refresh:page===1&&!!pricePage.value}))
    if(result.fallback)throw Error('定价模板刷新失败')
    priceAt.value=result.at
    pricePage.value=page
    const items=list(result.data.priceTemplateList).filter(t=>t.site==='TH'&&t.priceTemplateId&&Number.isSafeInteger(Number(t.priceTemplateId)))
    templates.value=page===1?items:[...templates.value,...items]
    priceTotal.value=Number(result.data.total)
  }catch(e){priceError.value=String(e)}
  finally{priceBusy.value=false}
}
const fees=computed(()=>[
  ['买家默认运费','siteAndBuyerLogisticDefaultChargeMap'],['基础设施费','siteAndDefaultPlatformInfrastructureChargeMap'],['平台支持费','siteAndDefaultPlatformSupportChargeMap']
].map(([name,key])=>({name,value:record(priceInfo.value[key]).TH})).filter(f=>f.value!=null))
const template=computed(()=>templates.value.find(t=>String(t.priceTemplateId)===priceId.value))
if(props.embedded&&!props.revision){
  // 只有运营编辑才暂存；读取类目字典时补入的空选项不算修改。
  watch(()=>JSON.stringify([cid.value,form,priceId.value,appliedPrice.value,custom.value,
    Object.entries(choices.value.product).filter(([,ids])=>ids.length)]),stageConfig)
  watch(()=>[d.variants,d.attributes.excluded_variants],()=>{
    if(ready.value)matchSales()
  },{deep:true})
}
function prepareProduct():string{
  // 老商品没有可还原的选项快照，单改基础信息时不能用空表单覆盖原配置。
  if(!d.attributes.pending_tk && !saved.choices && Object.keys(old).length)return ''
  if(!category.value||!ready.value||warning.value||props.staleTree||props.treeError||loading.value){
    return d.attributes.pending_tk?'平台资料已暂存，待核对类目。':''
  }
  if(!save()){
    stageConfig()
    return '平台资料已暂存：'+message.value
  }
  return ''
}
function toggleShop(id:string){
  if(props.boundShop)return
  markChanged()
  ids.value=ids.value.includes(id)?ids.value.filter(key=>key!==id):[...ids.value,id]
}
function prepareRevision(){
  const savedWarehouses=record(saved.warehouses)
  const legacySample=Array.isArray(saved.sample_keys)&&saved.sample_keys.length>0
  // 旧稿加载后可能刚补齐映射，需要将新值和组合写入修订，不能沿用原来的不完整快照。
  const sampleNeedsMigration=legacySample&&(!variants.value||!sampleMappingsComplete(d,choices.value,variants.value.sample_keys)||
    axes.some(axis=>JSON.stringify(record(saved.choices)[axis])!==JSON.stringify(choices.value[axis])))
  const warehouseNeedsMigration=selected.value.some(shop=>!String(savedWarehouses[shop.external_shop_id]||'').trim())
  const confirmedWarehouseConfig=!pending.choices&&saved.version===2&&saved.site==='TH'&&selected.value.length>0&&!warehouseNeedsMigration
  if(!modified.value&&!selected.value.length)return ''
  if(!hasProfiles.value&&!saved.shop_sales&&!modified.value&&!reused.value&&!needsThaiSales(old)&&confirmedWarehouseConfig&&ready.value&&!sampleNeedsMigration&&!unmatched.value.length&&saved.sales_mapping_source==='miaoshou_category')return ''
  if(!selected.value.length||!save()){
    stageConfig()
    return message.value||'店铺与规格尚未核对'
  }
  return ''
}
// 与单稿编辑复用同一套店铺和字典校验。批量处理只接受完整的本店映射。
async function checkBoundShop(){
  if(!props.batchCheck||!props.boundShop||!inDraft||!category.value)return '当前类目不可用，请重新选择末级类目'
  if(ids.value.length!==1||ids.value[0]!==props.boundShop)return '发布配置与绑定的店铺不一致'
  await loadShops()
  if(error.value||selected.value.length!==1)return error.value||'店铺不可用'
  const warehouse=warehouseIds[props.boundShop]
  await sync()
  if(error.value||!ready.value||warning.value)return error.value||warning.value||'字典尚未就绪'
  if(!warehouse)return '请为本店选择发货仓库'
  if(warehouse!==warehouseIds[props.boundShop])return '原仓库已变化，请手动核对'
  if(problems.value[props.boundShop])return problems.value[props.boundShop]
  if(!hasProfiles.value||!shopSales.value[props.boundShop])return firstProblem.value?.problem||'本店同款的颜色和尺码尚未匹配，请核对类目和规格样板'
  if(Object.entries(choices.value.product).some(([key,vs])=>vs.length&&!products.value.some(a=>a.attrId===key)))return '原类目属性已变化'
  if(form.cod&&!codAllowed.value)return '请核对货到付款选项'
  return prepareRevision()
}
function titleContext(){
 return {category:category.value?.path||'',attributes:choices.value.product,custom:custom.value,dictionary:products.value}
}
function linkedValues(){
  const id=props.boundShop||''
  return {attributes:choices.value.product,stock:form.stock,cod:form.cod,warehouse:warehouseIds[id],
    brand:values[id]?.brand||'0',sales_ref:selectedRef.value||String(saved.sales_ref||'')}
}
defineExpose({linkedValues,hasCustom,titleContext,checkBoundShop,prepareProduct,prepareRevision,shops,ids,toggleShop,reloading,modified,form})
function save(){
  message.value=''
  if(!category.value||!ready.value||warning.value||props.staleTree||props.treeError||loading.value||props.busy)return
  try{
    if(products.value.some(a=>Object.keys(record(record(a).requirementConditions)).length))throw Error('类目包含未核实的条件规则，请先暂存')
    if(certificates.value.length)throw Error('关联认证待核实，请暂存配置')
    if(hasCustom.value)throw Error('自定义属性可暂存，提交采集箱前请改用官方选项')
    const refPrice=appliedPrice.value
    if(priceId.value&&(refPrice.stock_source!==inventorySource.value||refPrice.cost!==d.logistics.originPrice||refPrice.cost_currency!==d.logistics.originCurrency||refPrice.id!==priceId.value||refPrice.amount!==String(d.price)||refPrice.currency!==d.currency||refPrice.stock!==form.stock||JSON.stringify(refPrice.shops)!==JSON.stringify([...ids.value].sort())||ids.value.some(k=>record(refPrice.warehouses)[k]!==warehouseIds[k])||(template.value&&refPrice.at!==priceAt.value)))throw Error('模板或适用范围已变化，请重新核对价格依据')
    // 站点字典不一定提供店铺实际使用的规格值，未匹配的规格在发布稿内核实。
    const productOnly=!props.revision&&(unmatched.value.length>0||!choices.value.color.attr||!choices.value.size.attr)
    const scoped=hasProfiles.value
    if(scoped&&firstProblem.value)throw Error(firstProblem.value.name+'：'+firstProblem.value.problem)
    if(scoped&&official.value.some(a=>flag(a.isMandatory)&&!['100000','100007'].includes(a.attrId)))throw Error('请核实其他必填销售规格')
    const attrs=productOnly||scoped?{productAttributes:buildProductAttributes(products.value,choices.value)}
      :buildAttributes(d,sales.value,products.value,choices.value,variants.value?.sample_keys,props.revision)
    const wh:Record<string,string>={}
    const shopList=selected.value.map(s=>{
      const key=s.external_shop_id, entry=entries.value[key], val=values[key]
      if(!entry.warehouses.some(w=>w.id===warehouseIds[key]&&!w.disabled))throw Error(s.name+'：请重新选择有效仓库')
      wh[key]=warehouseIds[key]
      if(val.brand&&!entry.brands.some(b=>b.id===val.brand))throw Error(s.name+'：品牌未授权或未在列表中，请搜索后重选')
      const maker=flag(rules.value.manufacturerIsRequired),person=flag(rules.value.responsiblePersonIsRequired)
      if(maker&&!entry.makers.some(m=>m.id===val.manufacturer))throw Error(s.name+'：请选择制造商')
      if(person&&!entry.people.some(p=>p.id===val.person))throw Error(s.name+'：请选择欧盟责任人')
      return {shopId:Number.isSafeInteger(Number(key))?Number(key):key,site:'TH',brandId:val.brand,manufacturerIds:maker?[val.manufacturer]:[],responsiblePersonIds:person?[val.person]:[]}
    })
    const excluded=Array.isArray(d.attributes.excluded_variants)?d.attributes.excluded_variants:[]
    const rows=d.variants.filter(v=>!excluded.includes(v.color_code+'+'+v.size_code)).map(v=>({...v,sku:v.color_code+'+'+v.size_code}))
    if(scoped){
      for(const key of Object.keys(wh)){
        const plan=shopSalePlan(shopSales.value[key],key,cid.value,d.style_code||'',rows)
        buildSKUMap(rows,plan.choices,{[key]:wh[key]},form.stock,Number(d.price),d.weight_g/1000,plan.keys)
      }
    }else if(!productOnly)buildSKUMap(rows,choices.value,wh,form.stock,Number(d.price),d.weight_g/1000,variants.value?.sample_keys)
    const config:Data={...attrs,cid:cid.value,packageLength:d.logistics.packageLength,packageWidth:d.logistics.packageWidth,packageHeight:d.logistics.packageHeight,
      deliveryOptionSetType,...(props.revision?{editModel:'shop',collectBoxDetailShopList:shopList}:{})}
    delete config.skuMap
    delete config.brandId
    delete config.isCodOpen
    if(codAllowed.value)config.isCodOpen=form.cod?'1':'0'
    if(props.revision)d.logistics.tk_warehouses=wh
    d.attributes.miaoshou=config
    undoSample.value=undefined
    delete d.attributes.pending_tk
    const mapping=scoped?{sales_refs:Object.fromEntries(Object.keys(wh).filter(key=>preferred.value[key]).map(key=>[key,preferred.value[key]])),shop_sales:Object.fromEntries(Object.keys(wh).map(key=>[key,shopSales.value[key]]))}:variants.value
    d.attributes.miaoshou_metadata={...mapping,version:2,source:'miaoshou',sales_mapping_source:'miaoshou_category',site:'TH',cid:cid.value,path:category.value.path,shop_ids:Object.keys(wh),deliveryOptionSetType,
      dictionary_times:dictionaryTimes.value,choices:JSON.parse(JSON.stringify(choices.value)),stock:form.stock,warehouses:wh,fetched_at:checked.value,price_template_id:priceId.value,
      values:JSON.parse(JSON.stringify(values)),
      pricing_reference:priceId.value?appliedPrice.value:undefined,
      shop_rules:Object.fromEntries(selected.value.map(s=>{
        const key=s.external_shop_id,e=entries.value[key]
        return [key,{warehouse:wh[key],brand:values[key].brand,makers:e.makers.map(m=>m.id),people:e.people.map(p=>p.id),maker:flag(rules.value.manufacturerIsRequired),person:flag(rules.value.responsiblePersonIsRequired),cod:codAllowed.value}]
      })),
      attribute_dictionary:attrs.productAttributes,
      optional_attributes:products.value.filter(a=>!needed.value.has(a.attrId)).map(a=>a.attrId),
      size_chart_required:sizesRequired.value}
    d.platform='Tiktok shop';d.site='TH';d.category_id=cid.value
    if(!props.embedded)emit('save')
    return true
  }catch(e){message.value=e instanceof Error?e.message:'请核对发布配置'}
}
</script>

<template>
<component v-if="!batchCheck" :is="embedded?'div':'form'" class="tk" @submit.prevent="save" @change="onFieldChange">
  <header>
    <strong><Store/> {{inDraft?'类目与属性':'TikTok Shop · 泰国'}}</strong>
    <small v-if="checked">资料同步于 {{new Date(checked).toLocaleString('zh-CN')}}</small>
    <button type="button" @click="refreshAll" :disabled="treeBusy||loading||reloading||busy"><RefreshCw :class="{spin:treeBusy||loading||reloading}"/>刷新妙手资料</button>
  </header>
  <section>
    <h3 v-if="revision&&!inDraft">适用店铺 <small>已选 {{selected.length}} 家</small></h3>
    <div v-if="revision" class="line">
      <template v-if="!inDraft"><label v-for="s in shops" :key="s.id" class="check"><input type="checkbox" v-model="ids" :value="s.external_shop_id"/>{{s.name}}</label></template>
      <small v-if="!shops.length&&!reloading&&!error">暂无可用的泰国 TikTok 店铺，请先在店铺库核对授权和启用状态。</small>
      <button v-if="missingShops.length&&!reloading&&shops.length" type="button" @click="markChanged();ids=selected.map(s=>s.external_shop_id)">移除 {{missingShops.length}} 家不可用店铺</button>
    </div>
    <details v-if="!linked&&selected.length===1" class="fees" open><summary>参考已有采集箱商品</summary>
      <div class="grid sample-read"><label>详情编号<input inputmode="numeric" list="draft-samples" v-model.trim="sampleID" @change.stop></label><button type="button" :disabled="reading||!sampleID" @click="readSample()">{{reading?'正在核对':'读取样板'}}</button></div>
      <datalist id="draft-samples"><option v-for="id in detailOptions" :key="id" :value="id"/></datalist>
      <small v-if="sampleError" role="alert">{{sampleError}}</small>
      <p v-if="variants">已关联本店样板的 {{variants.sample_keys.length}} 个规格组合</p>
      <button v-if="undoSample" type="button" @click="undoSample()">撤回样板预填</button>
      <p v-if="sample">类目 {{sample.cid}} · {{list(sample.productAttributes).length}} 项属性 · {{sample.weight}} kg · {{sample.packageLength}} × {{sample.packageWidth}} × {{sample.packageHeight}} cm · COD {{sample.isCodOpen}}
      <button type="button" @click="fillSample()">{{sample.variants&&ids.length===1?'补空缺并匹配样板规格':'仅补空缺'}}</button><button type="button" @click="sample=undefined">取消</button></p>
    </details>
    <div v-if="linked" class="line">商品类目 <strong>{{category?.path||cid}}</strong><small>与发布稿一致</small></div>
    <CategoryCascader v-else :options="categories" :selected="category" :loading="treeBusy" @select="selectCategory"/>
    <p v-if="treeError||error||warning||staleTree" role="alert">{{treeError||error||warning||'当前为历史类目，请刷新后再保存'}}</p>
    <small v-if="loading" role="status">{{revision?'正在核对店铺与类目资料…':'正在读取类目属性…'}}</small>
  </section>
  <template v-if="ready">
    <section v-if="products.length">
      <h3><SlidersHorizontal/>商品属性 <button type="button" v-if="undoField" @click="undoField()">撤销清空</button></h3>
      <div class="grid attributes">
        <ProductAttribute v-for="a in products" :key="a.attrId" :field="a" :example="attributeExample(a)"
          :required="needed.has(a.attrId)" :ids="choices.product[a.attrId]||[]" :custom="custom[a.attrId]||[]"
          @change="(ids,texts)=>changeAttribute(a.attrId,ids,texts)" @clear="clearField(a)"/>
      </div>
      <small v-if="hasCustom" role="status">自定义属性仅可暂存，提交采集箱前需改用官方选项。</small>
    </section>
    <section v-if="revision || certificates.length || sizesRequired || unmatched.length">
      <p v-if="certificates.length" role="alert">所选属性需要 {{certificates.length}} 项认证，暂不能确认配置。</p>
      <small v-if="!revision && unmatched.length">{{unmatched.length}} 项规格待在发布稿中按店铺核对</small>
      <details v-if="revision" open>
      <summary>销售规格匹配 <small>{{d.variants.length}} 个 SKU · {{hasProfiles?'已匹配 '+matchesByShop.filter(m=>!m.problem).length+' / '+selected.length+' 家店铺':sampleConflict?'样板组合待核对':unmatched.length?'待匹配 '+unmatched.length+' 项':'已匹配'}}</small><ChevronDown/></summary>
      <template v-if="hasProfiles">
        <div class="mapping-toolbar">
          <small>按本店同款、同类目样板自动匹配。回读验证仅在实际创建后进行。</small>
          <button type="button" :disabled="busy||loading" @click="refreshAll">刷新店铺资料</button>
          <button v-if="!linked&&selected.length===1" type="button" :disabled="busy||loading" @click="useManualMapping">手动匹配</button>
        </div>
        <div class="grid two">
          <div v-for="m in matchesByShop" :key="m.id">
            <small :role="m.problem?'alert':'status'">{{m.name}} · {{m.problem||(m.verified?'已回读验证':'样板已匹配')}}{{m.problem?'':' · '+d.variants.length+' 个 SKU'}}</small>
            <select v-if="references[m.id]?.length" :aria-label="m.name+' 规格样板'" :value="preferred[m.id]||''" @change="selectReference(m.id,($event.target as HTMLSelectElement).value)">
              <option value="" disabled>{{m.problem?'选择兼容样板':'沿用原店铺绑定'}}</option>
              <option v-for="r in references[m.id]" :key="r.ref" :value="r.ref">{{r.label}}</option>
            </select>
          </div>
        </div>
      </template>
      <small v-else-if="linked" role="alert">未找到本店可用的规格样板，请先核对店铺方案。</small>
      <template v-else>
      <div class="mapping-toolbar">
        <small v-if="!sales.length" role="alert">未读取到销售属性，请核对店铺和类目后刷新妙手资料。</small>
        <small v-else-if="emptyAxes" role="status">当前类目缺少{{emptyAxes}}选项。{{selected.length===1?'用本店同类目样板匹配并保存后，同款新稿可自动沿用。':'请选择一家店铺核对采集箱样板。'}}</small>
        <small v-else-if="sampleConflict" role="alert">样板缺少对应的 SKU 组合或组合不唯一，请核对选项或更换样板。</small>
        <small v-else-if="unmatched.length">请核对未匹配的颜色或尺码，名称不一致时可手动选择。</small>
        <small v-else role="status">{{reused?'已沿用本店同款的规格，已匹配':variants?'已按本店样板核对':'已匹配'}}全部颜色和尺码。提交时使用泰语颜色名。</small>
        <button v-if="unmatched.length&&axes.some(axis=>saleValues(axis).length)" type="button" @click="autoMatch" :disabled="loading||busy||reading">按商品库名称匹配</button>
        <button v-if="emptyAxes||!sales.length" type="button" @click="refreshAll" :disabled="treeBusy||loading||reloading||busy||reading">刷新类目选项</button>
        <template v-if="selected.length===1&&sales.length&&(unmatched.length||variants)">
          <div class="line sample-match">
            <input aria-label="规格样板详情编号" placeholder="同店同类目采集箱详情编号" inputmode="numeric" list="draft-samples" v-model.trim="sampleID" @change.stop @keydown.enter.prevent>
            <button type="button" :disabled="reading||busy||loading||!sampleID" @click="readSample(true)">{{reading?'正在核对':'只匹配样板规格'}}</button>
            <button v-if="undoSample" type="button" @click="undoSample()">撤回样板预填</button>
            <button v-else-if="variants" type="button" :disabled="reading||busy" @click="useCategoryValues">改用类目选项</button>
          </div>
          <small v-if="sampleError" role="alert">{{sampleError}}</small>
        </template>
      </div>
      <div class="grid two">
        <div v-for="axis in axes" :key="axis" class="axis">
          <label>{{axis==='color'?'颜色':'尺码'}}对应的销售属性
            <select v-model="choices[axis].attr" @change="changeAxis(axis)" :required="revision">
              <option value="">请选择销售属性</option>
              <option v-for="a in sales" :key="a.attrId" :value="a.attrId">{{saleAxisLabel(a)}}</option>
            </select>
          </label>
          <small v-if="!saleValues(axis).length">商品库{{axis==='color'?'颜色':'尺码'}} · {{variantOptions(d,axis).map(v=>v.name).join('、')}}</small>
          <label v-for="v in saleValues(axis).length?variantOptions(d,axis):[]" :key="v.code" class="pair">
            <span>{{v.name}}</span>
            <div class="pair-control">
              <select :value="choices[axis].values[v.code]||''" :disabled="loading||reading"
                :aria-label="(axis==='color'?'颜色':'尺码')+' '+v.name+' 的妙手官方值'"
                @change="setSaleMapping(axis,v.code,($event.target as HTMLSelectElement).value)">
                <option value="">请选择妙手官方值</option>
                <option v-for="option in saleValues(axis)" :key="option.id" :value="option.id" :disabled="saleValueUsed(axis,v.code,option.id)">
                  {{saleOptionLabel(axis,option)}}
                </option>
              </select>
              <small v-if="choices[axis].values[v.code]" class="mapping-id">官方 ID：{{choices[axis].values[v.code]}}</small>
            </div>
          </label>
        </div>
      </div>
      </template>
      </details>
      <small v-if="sizesRequired">此类目要求提供尺码表</small>
    </section>
    <section v-for="{external_shop_id:key,name} in selected" :key="key">
      <h3><Store/>{{name}}</h3>
      <div class="grid two">
        <label>发货仓库<select v-model="warehouseIds[key]" required>
          <option v-if="!entries[key].warehouses.some(o=>o.id===warehouseIds[key]&&!o.disabled)" :value="warehouseIds[key]" disabled>{{warehouseIds[key]?'原仓库不可用，请重选':'请选择仓库'}}</option>
          <option v-for="w in entries[key].warehouses.filter(o=>!o.disabled)" :key="w.id" :value="w.id">{{w.name}}</option>
        </select></label>
        <div class="tk-field">
          <label>品牌<select v-model="values[key].brand">
            <option value="">无品牌</option>
            <option v-if="values[key].brand&&!entries[key].brands.some(b=>b.id===values[key].brand)" :value="values[key].brand" disabled>原品牌待核对，请搜索</option>
            <option v-for="b in entries[key].brands" :key="b.id" :value="b.id">{{b.name}}</option>
          </select></label>
          <details open><summary>查找更多品牌 <Search/></summary>
            <div class="line"><input type="search" placeholder="品牌名称" v-model="entries[key].keyword" @change.stop @input="entries[key].next=''" @keydown.enter.prevent="searchBrands(key)"/>
            <button type="button" @click="searchBrands(key)" :disabled="loading">搜索</button>
            <button v-if="entries[key].next" type="button" :disabled="loading" @click="searchBrands(key,true)">更多</button></div>
          </details>
        </div>
        <label v-if="flag(rules.manufacturerIsRequired)">制造商<select required v-model="values[key].manufacturer"><option value="">请选择</option><option v-for="o in entries[key].makers" :key="o.id" :value="o.id">{{o.name}}</option></select></label>
        <label v-if="flag(rules.responsiblePersonIsRequired)">欧盟责任人<select required v-model="values[key].person"><option value="">请选择</option><option v-for="o in entries[key].people" :key="o.id" :value="o.id">{{o.name}}</option></select></label>
      </div>
    </section>
  </template>
  <slot name="before-pricing"/>
  <section>
    <h3><Package/>定价与配送 <small>妙手默认配送</small></h3>
    <div class="grid three">
      <label>基准税前售价<strong>THB {{d.currency==='THB'?d.price:d.logistics.priceTHB||'待补填'}}</strong>货源价 {{d.logistics.originPrice??'未填'}} {{d.logistics.originCurrency}}</label>
      <label>每个 SKU 库存<input type="number" min="0" max="99999999" required v-model.number="form.stock"/></label>
      <label>包装 · {{d.weight_g}} g<strong>{{d.logistics.packageLength||'–'}} × {{d.logistics.packageWidth||'–'}} × {{d.logistics.packageHeight||'–'}} cm</strong></label>
      <label v-if="codAllowed" class="check"><input type="checkbox" v-model="form.cod"/>支持货到付款</label>
    </div>
    <fieldset class="delivery-method" aria-describedby="delivery-method-note">
      <legend>发货方式</legend>
      <div class="delivery-options">
        <label class="check"><input type="radio" name="delivery-option-set-type" value="default" :checked="deliveryOptionSetType==='default'" disabled/>平台默认</label>
        <label class="check"><input type="radio" name="delivery-option-set-type" value="seller_custom" disabled/>卖家自定义</label>
      </div>
      <small id="delivery-method-note">当前妙手接口仅支持平台默认，两个选项由系统固定。</small>
    </fieldset>
    <details v-if="!linked" class="fees" open @toggle="($event.target as HTMLDetailsElement).open&&!pricePage&&!priceBusy&&pricing()">
      <summary>妙手定价模板与费用参考 <ChevronDown/></summary>
      <p v-if="priceError" role="alert">{{priceError}}</p>
      <div class="line"><small v-for="fee in fees" :key="fee.name">{{fee.name}} {{fee.value}} THB</small>
        <button type="button" :disabled="priceBusy" @click="pricing()">{{priceBusy?'读取中…':'刷新费用'}}</button></div>
      <label>参考模板<select v-model="priceId"><option value="">不使用</option>
        <option v-if="priceId&&!template" :value="priceId" disabled>已保存模板待核对</option>
        <option v-for="t in templates" :key="String(t.priceTemplateId)" :value="String(t.priceTemplateId)">{{t.name}}</option>
      </select></label>
      <button v-if="pricePage*20<priceTotal" type="button" :disabled="priceBusy" @click="pricing(pricePage+1)">更多模板</button>
      <small v-if="template">{{template.name}} · 汇率 {{template.exchangeRate??'未提供'}} · 折扣率 {{template.discount??'未提供'}}</small>
      <div class="line" v-if="template">
        <span>定价参考 {{d.price}} {{d.currency}} · <template v-if="revision">{{ids.length}} 店 · </template>每规格库存 {{form.stock}}</span>
        <span v-if="trial">未扣费价差 {{trial}} {{d.currency}}</span>
        <label>库存来源<select v-model="inventorySource"><option value="">请选择</option><option value="per_shop">各店独立库存</option><option value="allocated">已按店分配</option></select></label>
        <button type="button" @click="applyPricing" :disabled="priceBusy||!!priceError||!inventorySource">确认参考依据</button>
      </div>
    </details>
  </section>
  <p v-if="embedded && message" role="status">{{message}}</p>
  <footer v-if="!embedded">
    <span v-if="message" role="alert">{{message}}</span>
    <small v-else-if="!ready||warning||treeError">{{error||warning||treeError||(revision&&!selected.length?'请选择店铺':!category?'请选择末级类目':'等待妙手资料核对')}}</small>
    <button type="button" :class="{primary:hasCustom}" :disabled="busy||loading" @click="stash">暂存配置</button>
    <button v-if="!hasCustom" class="primary" type="submit" :disabled="busy||reloading||treeBusy||!ready||loading||!!warning||!!treeError||staleTree"><Save/>{{busy?'保存中…':props.revision?'应用到本稿':'保存发布配置'}}</button>
  </footer>
</component>
</template>

<style scoped>
.tk{font-size:13px;container-type:inline-size;min-width:0}
header,h3,strong,footer,.line,summary,.tk button,.tk .check{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
header,footer{justify-content:space-between;padding:12px 0}
.tk svg{width:16px;height:16px;color:currentColor}
h3,strong{font-size:14px;margin:0}
h3 svg,strong svg{color:var(--accent)}
section{display:grid;gap:15px;padding:18px;border:1px solid var(--line);border-radius:8px;background:var(--panel);grid-template-columns:minmax(0,1fr);margin-bottom:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:16px}
.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.three{grid-template-columns:repeat(3,minmax(0,1fr))}
.delivery-method{display:grid;gap:9px;margin:0;padding:12px 14px;border:1px solid var(--line);border-radius:6px;background:var(--panel)}
.delivery-method legend{padding:0 4px;font-weight:600}
.delivery-options{display:flex;align-items:center;gap:20px;flex-wrap:wrap}
.delivery-options .check{display:inline-flex;align-items:center;gap:8px;min-height:28px;color:var(--cockpit-text)}
.delivery-options .check input[type=radio]{width:14px;height:14px;min-height:14px;margin:0;accent-color:var(--accent);opacity:1;cursor:not-allowed}
.delivery-method small{color:var(--muted)}
.fees{border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input);padding:0 14px}
.fees>summary{min-height:44px;list-style:none}
.fees>summary::-webkit-details-marker{display:none}
label,.tk-field,.axis{display:grid;align-content:start;gap:7px;min-width:0;overflow-wrap:anywhere}
.axis{gap:10px}
.pair{grid-template-columns:minmax(66px,1fr) 2fr;align-items:center}
.pair-control{display:grid;gap:4px;min-width:0}
.mapping-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--line);border-radius:6px;background:var(--panel)}
.mapping-toolbar button{min-height:32px;padding:5px 10px!important}
.sample-read{grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:10px}
.sample-read button,.sample-read input{height:38px}
.sample-read button{white-space:nowrap}
.sample-match{width:100%}
.sample-match input{flex:0 1 240px}
.mapping-id{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tk :is(input:not([type=checkbox]),select,button,summary):not(:where(.picker *, .attr-field *, .draft-block *)){border:1px solid var(--line);border-radius:6px;min-height:36px;background:var(--cockpit-input);font:inherit;color:var(--cockpit-text);padding:7px 10px;min-width:0;transition:border-color .14s,background-color .14s}
.tk input:not([type=checkbox]),.tk select{width:100%;text-overflow:ellipsis}
.tk :is(input,select,button,summary):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.tk :is(button,summary):hover{border-color:var(--accent)}
.tk button,summary,.check{cursor:pointer}
.tk button:disabled{opacity:.6;cursor:default}
.tk button.primary{background:var(--accent);color:var(--cockpit-bg);border-color:transparent;justify-content:center}
.check input{width:16px;height:16px;margin:0;accent-color:var(--accent)}
small{font-size:12px;font-weight:400;color:var(--muted)}
[role=alert],b{color:var(--danger,#c43f36)}
summary{justify-content:space-between;list-style:none}
details>*+*{margin-top:10px}
.attributes{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 24px}
@container(min-width:1240px){.attributes{grid-template-columns:repeat(3,minmax(0,1fr))}}
.tk .line input[type=search]{flex:1}
footer{border-top:1px solid var(--line);background:var(--panel)}
@container(max-width:540px){.grid{grid-template-columns:minmax(0,1fr)}}
@media(prefers-reduced-motion:no-preference){.spin{animation:rotate .85s linear infinite}@keyframes rotate{to{transform:rotate(360deg)}}}
@media(prefers-reduced-motion:reduce){.tk *{transition:none!important}}
</style>
