<script setup lang="ts">
import {computed,defineAsyncComponent,onMounted,ref,watch} from 'vue'
import {Copy,RefreshCw,Save,Store,Trash2,Plus,Layers,Search} from '@lucide/vue'
import type {Shop,Result,MiaoshouCategoryAttribute} from '../model'
import {defaultChartAsset} from '../../workbench/composition-layout.mjs'
import {basePrices,productFields} from './catalogCopy'
import {resolveReference} from './salesLibrary'
const DetailEditor=defineAsyncComponent(()=>import('./DetailEditor.vue'))
import type {DetailBlock} from './listing'
import type {ProductMaterial,ProductRecord} from './page'
import type {MiaoshouCategoryOption} from './category'
import {appliesTH,flag,normalizeAttributes,record,list,validShop,warehouses,options,type Option,type Data} from './tk'
import {useDeliveryChecks} from './delivery'
import SchemeTransfer from './SchemeTransfer.vue'
import {copyFields,copyScheme,groupSchemes,schemeKey,sectionsList,shopCatalog,variantProblem,type Section,type ShopCatalog,type ShopProduct} from './shopProducts'
import CategoryCascader from './CategoryCascader.vue'
import ProductAttribute from './ProductAttribute.vue'

const props=defineProps<{product:ProductRecord;categories:MiaoshouCategoryOption[];loading:boolean}>()
defineEmits<{reload:[]}>()
const doc=ref<ShopCatalog>({revision:0,shops:[],templates:[]}),shops=ref<Shop[]>([])
const ready=ref(false),busy=ref(false),error=ref(''),message=ref(''),baseline=ref('')
const dirty=computed(()=>ready.value&&JSON.stringify(doc.value)!==baseline.value)
function canLeave(){
 if(busy.value)return false
 return !dirty.value||window.confirm('本款的刊登配置尚未保存，确认放弃修改并离开？')
}
defineExpose({canLeave})
const search=ref(''),current=ref(''),store=ref(''),plans=ref(false)
const savedShops=ref(new Set<string>())
const templates=computed(()=>props.product.templates.filter(t=>!props.product.templates.some(n=>n.set_key===t.set_key&&n.version_no>t.version_no)))
const variants=computed(()=>props.product.variants.filter(v=>{
 const excluded=props.product.attributes.excluded_variants
 return !Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code)
}))
const charts=computed(()=>list(props.product.attributes.product_materials).filter(v=>v.kind==='size'&&v.asset_id))
const colors=computed(()=>[...new Set(variants.value.map(v=>v.color_code))])
const sizes=computed(()=>[...new Set(variants.value.map(v=>v.size_code))])
const shopNames=ref(new Map<string,string>())
const groups=computed(()=>groupSchemes(doc.value.shops,shops.value).map(g=>({...g,name:shopNames.value.get(g.shop)||g.name})))
const selectedStore=computed(()=>groups.value.find(g=>g.shop===store.value))
const label=(id:string)=>groups.value.find(g=>g.shop===id)?.name||id
const active=computed(()=>(plans.value?doc.value.templates:selectedStore.value?.items)?.find(p=>schemeKey(p)===current.value))
const keyword=computed(()=>search.value.trim().toLowerCase())
const matches=(p:ShopProduct)=>[p.name,p.cid,props.categories.find(c=>c.cid===p.cid)?.name].join(' ').toLowerCase().includes(keyword.value)
const visiblePlans=computed(()=>doc.value.templates.filter(matches))
const visibleStores=computed(()=>groups.value.filter(g=>g.name.toLowerCase().includes(keyword.value)||g.items.some(matches)))
const category=computed(()=>props.categories.find(c=>c.cid===active.value?.cid))
const warning=(p:ShopProduct)=>variantProblem(p,variants.value,templates.value)||(!p.warehouse&&doc.value.shops.includes(p)?'待选仓库':p.source?.review?.length?'样板待核对':'')
const count=computed(()=>variants.value.filter(v=>active.value?.colors.includes(v.color_code)&&active.value.sizes.includes(v.size_code)).length)
const legacyCount=computed(()=>doc.value.shops.filter(p=>p.plan||p.inherit?.length).length)
function open(p?:ShopProduct){
 current.value=p?schemeKey(p):''
 message.value=error.value=''
}
function selectStore(id:string){
 store.value=id
 const rows=selectedStore.value?.items||[]
 open(rows.find(matches)||rows[0])
}
function switchView(library:boolean){
 plans.value=library
 search.value=''
 if(library)open(doc.value.templates[0])
 else selectStore(selectedStore.value?.shop||groups.value.find(g=>g.available&&g.items.length)?.shop||groups.value[0]?.shop||'')
}
function focusProduct(p:ShopProduct){
 search.value=''
 plans.value=doc.value.templates.includes(p)
 if(!plans.value)store.value=p.shop
 open(p)
}
function deletePlan(p:ShopProduct){
 if(!doc.value.templates.includes(p)||!window.confirm('删除公共模板「'+p.name+'」？各店方案、图片模板和已生成的发布稿都会保留。'))return
 doc.value.templates=doc.value.templates.filter(t=>t.shop!==p.shop)
 open(doc.value.templates[0])
 message.value='模板已移出，保存本款配置后生效。'
}
function discardNew(p:ShopProduct){
 if(savedShops.value.has(schemeKey(p))||!window.confirm('放弃这个尚未保存的店铺方案？'))return
 doc.value.shops=doc.value.shops.filter(s=>s!==p)
 selectStore(p.shop)
}
function defaults():ShopProduct{
 const base=props.product
 const p:ShopProduct={shop:'',name:base.name,chart:'',description:'',template:'',
  cid:base.category_id==='pending'?'':base.category_id,attributes:{},colors:[...colors.value],sizes:[...sizes.value],
  warehouse:'',brand:'',cod:false,...basePrices(base),stock:0,
  weight:base.weight_g,length:Number(base.logistics.packageLength||0),width:Number(base.logistics.packageWidth||0),height:Number(base.logistics.packageHeight||0)}
 Object.assign(p,productFields(base,materials.value,colors.value,sizes.value,templates.value.map(t=>t.template_version_id),p,sectionsList).values)
 return p
}
function sourceName(p:ShopProduct){
 const prefix=label(p.shop)+' · '
 return p.name.startsWith(prefix)?p.name.slice(prefix.length)||props.product.name:p.name
}
function addTemplate(from?:ShopProduct){
 if(doc.value.templates.length>=100){error.value='本款最多保存 100 个公共模板';return}
 const name=from?sourceName(from):props.product.name+' · 模板 '+(doc.value.templates.length+1)
 const p=copyScheme(from||defaults(),'',doc.value.templates,name)
 doc.value.templates.push(p)
 focusProduct(p)
 message.value='已新建公共模板，修改不会影响店铺方案。'
}
const copyOrigins={library:'从公共模板复制',shop:'从店铺方案复制'}
const origins={...copyOrigins,sample:'从妙手采集箱读取',blank:'空白创建'}
type Origin='library'|'shop'|'sample'|'blank'
const chooser=ref<HTMLDialogElement>()
const origin=ref<Origin>('library'),sourceKey=ref(''),detail=ref(''),dialogError=ref('')
const copying=ref(false),choosing=ref(false)
const replacing=ref(false),copySourceName=ref(false),sourceSearch=ref('')
const categoryName=(p:ShopProduct)=>props.categories.find(c=>c.cid===p.cid)?.name||(p.cid?'类目 '+p.cid:'未选类目')
const candidates=computed(()=>{
 if(!choosing.value)return []
 const rows=origin.value==='library'?doc.value.templates:doc.value.shops
 if(!replacing.value)return rows
 const text=sourceSearch.value.trim().toLowerCase()
 return rows.filter(p=>p!==active.value&&[p.name,categoryName(p),p.cid,origin.value==='shop'?label(p.shop):''].join(' ').toLowerCase().includes(text))
})
const sourceRow=computed(()=>candidates.value.find(p=>schemeKey(p)===sourceKey.value))
const copyingChecks=useDeliveryChecks()
function copyMatch(p:ShopProduct){
 const problem=variantProblem(p,variants.value,templates.value)
 if(problem||plans.value)return {problem,ref:undefined,warehouse:undefined}
 // 覆盖店铺方案时按目标店原有的仓库、品牌和规格映射核验，不能沿用来源店的绑定。
 const target=replacing.value&&active.value?{...active.value}:undefined
 if(target)copyFields(target,p,sectionsList)
 return copyingChecks.match(target||p,props.product.style_code,variants.value,store.value,!target)
}
function openChooser(replace=false){
 replacing.value=replace
 copySourceName.value=false
 dialogError.value=detail.value=sourceKey.value=sourceSearch.value=''
 const usable=(p:ShopProduct)=>!replace||p!==active.value
 if(doc.value.templates.some(usable))origin.value='library'
 else if(doc.value.shops.some(usable))origin.value='shop'
 else origin.value=replace?'library':'blank'
 choosing.value=true
 chooser.value?.showModal()
 if(plans.value)return
 const brand=replace&&active.value?.brand
 void copyingChecks.inspect([...doc.value.templates,...doc.value.shops].map(p=>({style:props.product.style_code,cid:p.cid,ids:[store.value],brands:brand&&brand!=='0'?[store.value]:[]})))
}
function fillFromSource(){
 const p=active.value,from=sourceRow.value
 if(!p||!from||p===from||(!plans.value&&!selectedStore.value?.available))return
 const check=copyMatch(from)
 if(check.problem){dialogError.value=check.problem;return}
 copyFields(p,from,sectionsList)
 if(copySourceName.value)p.name=sourceName(from)
 if(!plans.value)p.sales_ref=check.ref||undefined
 editorVersion.value++
 error.value=''
 message.value='已复制「'+from.name+'」的刊登资料，请核对'+categoryName(p)+'，保存本款配置后生效。'
 chooser.value?.close()
}
function appendScheme(p:ShopProduct){
 doc.value.shops.push(p)
 focusProduct(p)
 message.value='已新增本店方案，请核对仓库、品牌和规格后保存。'
}
async function createScheme(){
 const target=selectedStore.value
 if(!target?.available||copying.value)return
 dialogError.value=''
 copying.value=true
 try{
  if(doc.value.shops.length>=200)throw Error('本款最多保存 200 套店铺方案')
  const from=origin.value==='shop'||origin.value==='library'?sourceRow.value:defaults()
  if(!from)throw Error('请选择要复制的资料')
  const p=copyScheme(from,target.shop,doc.value.shops,sourceName(from))
  if(origin.value==='sample')Object.assign(p,await readSample(p,detail.value))
  if(origin.value==='library'||origin.value==='shop'){
   const check=copyMatch(from)
   if(check.problem)throw Error(check.problem)
   p.sales_ref=check.ref||undefined
   p.warehouse=check.warehouse||''
  }
  chooser.value?.close()
  appendScheme(p)
 }catch(e){dialogError.value=e instanceof Error?e.message:'读取失败，请稍后重试'}
 finally{copying.value=false}
}
const transfer=ref<InstanceType<typeof SchemeTransfer>>()
function afterTransfer(rows:ShopProduct[],created:boolean){
 if(created)doc.value.shops.push(...rows)
 const missing=rows.filter(row=>!row.warehouse)
 if(rows.length)focusProduct(missing[0]||rows[0])
 editorVersion.value++
 message.value=(created?'已新增 ':'已更新 ')+rows.length+' 套店铺方案。'+
  (missing.length?'有 '+missing.length+' 套需手选发货仓库，已定位到第一套。':'')+'保存本款配置后生效。'
}
async function load(){
 if(dirty.value&&!window.confirm('放弃本款未保存的刊登配置修改？'))return
 busy.value=true;error.value=message.value=''
 try{
  const [data,r]=await Promise.all([shopCatalog(props.product.id),window.pod.shops('list')])
  if(!r.ok||!Array.isArray(r.value))throw Error('店铺列表读取失败')
  const rows=r.value as Shop[]
  shops.value=rows.filter(validShop)
  shopNames.value=new Map(rows.map(s=>[s.external_shop_id,s.name]))
  savedShops.value=new Set(data.shops.map(schemeKey));doc.value=data;editorVersion.value++;baseline.value=JSON.stringify(data);ready.value=true;switchView(plans.value)
 }catch(e){error.value=String(e)}finally{busy.value=false}
}
onMounted(load)
async function save(){
 if(editor.value?.problem){error.value=editor.value.problem;return}
 for(const p of [...doc.value.shops,...doc.value.templates]){
  if(p.layout?.some(b=>b.kind==='asset'&&!materials.value.some(m=>m.asset_id===b.id)||b.kind==='chart'&&!chartFor(p))){
   focusProduct(p);error.value=p.name+' 的描述引用了不可用的公共图片或尺码图';return
  }
 }
 if(active.value?.sales_ref&&resolution.value?.problem){error.value=resolution.value.problem;return}
 for(const p of [...doc.value.shops,...doc.value.templates]){
  const missing:string[]=[]
  if(!p.name.trim())missing.push('名称')
  if(!p.description.trim())missing.push('商品描述')
  if(!/^[1-9]\d*$/.test(p.cid))missing.push('商品类目')
  if(p.template&&!templates.value.some(t=>t.template_version_id===p.template))missing.push('「图片与销售规格」中的默认套图')
  if(!p.colors.length||!p.sizes.length)missing.push('颜色和尺码')
  const validPrice=(v:string)=>/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(v)&&Number(v)>0
  if(![p.price,p.cost].every(validPrice))missing.push('人民币价格')
  if([p.priceTHB,p.costTHB].some(v=>v&&!validPrice(v)))missing.push('泰铢价格')
  if(!Number.isInteger(p.stock)||p.stock<0||p.stock>99999999)missing.push('库存')
  if([p.weight,p.length,p.width,p.height].some(v=>!Number.isInteger(v)||v<=0||v>100000))missing.push('包裹重量和长宽高')
  if(!p.warehouse&&doc.value.shops.includes(p))missing.push('发货仓库')
  if(missing.length){
   focusProduct(p)
   error.value=(plans.value?'公共模板':label(p.shop))+' · '+p.name+'，请核对'+missing.join('、')
   return
  }
 }
 // 旧版在保存时已把有效字段写进了每套方案。只在确认保存时移除跟随标记，保留原值和店铺键。
 if(legacyCount.value&&!window.confirm('有 '+legacyCount.value+' 套旧方案曾关联公共模板。保存后各店保留当前资料，今后改模板不再同步到店铺。继续保存吗？'))return
 const payload:ShopCatalog=JSON.parse(JSON.stringify(doc.value))
 for(const p of [...payload.templates,...payload.shops])if(!p.template)delete p.template
 for(const p of payload.shops){delete p.plan;delete p.inherit}
 busy.value=true;error.value=message.value=''
 try{
  doc.value=await shopCatalog(props.product.id,payload)
  savedShops.value=new Set(doc.value.shops.map(schemeKey))
  editorVersion.value++
  baseline.value=JSON.stringify(doc.value)
  message.value='已保存 v'+doc.value.revision+'，现有稿件的图文保持不变。下次选店将重新读取店铺方案。'
 }catch(e){error.value=(e instanceof Error?e.message:String(e))+' 本地修改已保留。'}finally{busy.value=false}
}
const materials=computed(()=>list(props.product.attributes.product_materials).filter(m=>m.asset_id&&typeof m.file_name==='string') as unknown as ProductMaterial[])
const chartFor=(p:ShopProduct)=>p.chart||defaultChartAsset(record(props.product.attributes.size_chart),materials.value)
const editor=ref<{problem:string}>(),editorVersion=ref(0)
function changeDescription(v:Data){
 const p=active.value
 if(!p)return
 p.description=String(v.description||'')
 p.layout=v.layout as DetailBlock[]
 p.omit_template_images=v.omit_template_images===true||undefined
}
function copyBase(...keys:(Section|'name')[]){
 const p=active.value
 if(!p)return
 const {values,missing}=productFields(props.product,materials.value,colors.value,sizes.value,templates.value.map(t=>t.template_version_id),p,keys)
 const hint=missing.length?'基础资料缺少或需手选：'+missing.join('、')+'。':''
 if(!Object.keys(values).length){message.value=hint;return}
 const changed=Object.keys(values).filter(k=>JSON.stringify(p[k as keyof ShopProduct])!==JSON.stringify(values[k as keyof ShopProduct]))
 if(changed.some(k=>{const v=p[k as keyof ShopProduct];return v!==undefined&&v!==''&&JSON.stringify(v)!=='{}'})&&
 !window.confirm('复制将覆盖当前资料中对应的字段。'+(values.cid&&values.cid!==p.cid?'类目改变将清空旧属性。':'')+hint+'继续吗？'))return
 if(changed.some(k=>['cid','colors','sizes'].includes(k)))delete p.sales_ref
 if(changed.includes('cid'))delete p.source
 Object.assign(p,values)
 if(values.layout)editorVersion.value++
 error.value='';message.value='已复制，修改仅在保存后生效。'+hint
}
const snapshot=ref<Data>({})
const recommendations=computed(()=>record(record(snapshot.value.shopSalesLibraryCategories)[active.value?.shop||'']))
const sampleChoices=computed(()=>{
 const p=active.value
 if(!p||plans.value)return []
 const code=(v:string)=>v.toLowerCase().replace(/[\s_-]+/g,'')
 return list(record(snapshot.value.shopSalesOptions)[p.shop]).flatMap(entry=>{
  const s=record(entry.sales)
  if(s.shop!==p.shop||s.cid!==p.cid||s.style!==props.product.style_code.toUpperCase())return []
  const cs=colors.value.filter(v=>record(s.colors)[code(v)])
  const ss=sizes.value.filter(v=>record(s.sizes)[code(v)])
  return cs.length&&ss.length?[{ref:String(entry.ref),detail:String(entry.detail),colors:cs,sizes:ss}]:[]
 })
})
function applySelection(ref:string){
 const p=active.value,r=sampleChoices.value.find(v=>v.ref===ref)
 if(!p||!r||!window.confirm('将本方案规格改为商品库与样板共有的 '+r.colors.length+' 色、'+r.sizes.length+' 码，继续吗？'))return
 p.colors=[...r.colors];p.sizes=[...r.sizes];p.sales_ref=ref
}
const resolution=computed(()=>{
 const p=active.value
 if(!p||plans.value)return
 const rows=variants.value.filter(v=>p.colors.includes(v.color_code)&&p.sizes.includes(v.size_code))
 return resolveReference(snapshot.value,p.shop,p.cid,props.product.style_code,rows,p.sales_ref)
})
function useAttributes(){
 const p=active.value,r=resolution.value
 const chosen=r?.options.find(o=>o.ref===r.choice)
 if(!p||!chosen)return
 const next:Record<string,string[]>={}
 for(const [k,v] of Object.entries(chosen.attributes)){
  const field=meta.value.find(a=>a.attrId===k)
  if(!field||!Array.isArray(v)||!v.every(id=>field.values?.some(o=>o.id===id)))continue
  if(!p.attributes[k]?.length)next[k]=v.map(String)
 }
 if(!Object.keys(next).length){message.value='没有可补充的空白标准属性';return}
 Object.assign(p.attributes,next)
 message.value='已补充 '+Object.keys(next).length+' 项标准属性，请核对后保存。'
}
const meta=ref<MiaoshouCategoryAttribute[]>([]),locations=ref<Option[]>([]),brands=ref<Option[]>([])
const reading=ref(false),dictError=ref(''),sampleId=ref(''),mapping=ref('')
let seq=0
function data(r:Result<unknown>){
 if(!r.ok)throw Error(r.detail||'妙手资料读取失败')
 const v=record(r.value)
 if(v.source==='fallback')throw Error('妙手暂不可用，请稍后重试')
 return record(v.data)
}
async function dictionaries(refresh=false){
 const p=active.value,run=++seq
 snapshot.value={};meta.value=[];brands.value=[];locations.value=[];dictError.value=mapping.value=''
 reading.value=false
 if(!p||(!plans.value&&!selectedStore.value?.available))return
 const shop_ids=plans.value?[]:[p.shop]
 reading.value=true
 try{
  if(/^\d+$/.test(p.cid)){
   const x=data(await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(p.cid),shop_ids,refresh,...(plans.value?{}:{style_code:props.product.style_code})}))
   if(run!==seq)return
   snapshot.value=x
   meta.value=normalizeAttributes(record(x.categoryMetadata).categoryProductAttrList).filter(appliesTH)
   const status=record(x.shopSalesStatus)[p.shop]
   mapping.value=status==='verified'?'已回读验证':status==='invalid'?'本店样板失效':record(x.shopSales)[p.shop]?'已匹配本店样板':'待匹配本店样板'
  }
  if(!shop_ids.length||run!==seq)return
  const w=data(await window.pod.miaoshouTkWarehouses({shop_ids,refresh}))
  if(run!==seq)return
  locations.value=warehouses(w,p.shop)
  const defaults=locations.value.filter(v=>v.primary&&!v.disabled)
  if(!p.warehouse&&defaults.length===1)p.warehouse=defaults[0].id
  const b=data(await window.pod.miaoshouTkBrands({shop_id:p.shop,refresh}))
  if(run===seq)brands.value=options(list(b.brandList).filter(v=>v.authorizedStatus==='AUTHORIZED'),'brandId','brandName')
 }catch(e){if(run===seq)dictError.value=String(e)}finally{if(run===seq)reading.value=false}
}
watch(()=>[active.value,active.value?.cid],()=>{sampleId.value='';void dictionaries()})
function setCategory(cid:string){
 const p=active.value
 if(!p||p.cid===cid)return
 if(Object.keys(p.attributes).length&&!window.confirm('切换类目会清空原类目属性并重新匹配本店规格，继续吗？'))return
 p.cid=cid;p.attributes={};delete p.sales_ref;delete p.source
}
async function readSample(p:ShopProduct,id:string){
  const detail_id=Number(id),shop_id=Number(p.shop)
  if(!/^[1-9]\d*$/.test(id)||!Number.isSafeInteger(detail_id)||!Number.isSafeInteger(shop_id))throw Error('请核对本店采集箱详情编号')
  const r=await window.pod.miaoshouCollectBoxDetail({detail_id,shop_id})
  const x:Data=r.ok?record(record(r.value).shopCollectItemInfo):{}
  if(String(x.shopId)!==p.shop||Number(x.detailId)!==detail_id||x.site!=='TH'||!props.categories.some(c=>c.cid===String(x.cid)&&!c.disabled))throw Error('请确认样板属于本店、泰国站及有效类目')
  const skus=Object.values(record(x.skuMap)).map(record)
  if(!skus.length||skus.some(s=>!['+','-'].some(d=>String(s.itemNum).toUpperCase().startsWith(props.product.style_code.toUpperCase()+d))))throw Error('样板货号与本款不符')
  const snapshot=data(await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(x.cid),shop_ids:[p.shop],refresh:true,style_code:props.product.style_code}))
  const fields=normalizeAttributes(record(snapshot.categoryMetadata).categoryProductAttrList).filter(appliesTH)
  const attrs:Record<string,string[]>={},review:string[]=[]
  for(const a of list(x.productAttributes)){
   const id=String(a.attributeId)
   for(const v of list(a.attributeValues)){
    const vid=String(v.valueId||'')
    if(vid&&fields.find(f=>f.attrId===id)?.values?.some(o=>o.id===vid))(attrs[id]??=[]).push(vid)
    else review.push(id+' '+String(v.valueName||''))
   }
  }
  return {cid:String(x.cid),attributes:attrs,weight:Math.round(Number(x.weight)*1000),length:Number(x.packageLength),width:Number(x.packageWidth),height:Number(x.packageHeight),cod:flag(x.isCodOpen),
   source:{title:String(x.title||''),notes:String(x.notes||'').replace(/<[^>]*>|https?:\/\/\S+/gi,' ').trim().slice(0,10000),detail:String(detail_id),review,count:skus.length,
   prices:[...new Set(skus.map(s=>String(s.originPrice)+' / '+String(s.price)))],stocks:[...new Set(skus.map(s=>Number(s.stock)))].sort((a,b)=>a-b)}}
}
async function sample(){
 const p=active.value
 if(!p||plans.value||!selectedStore.value?.available)return
 const run=++seq
 reading.value=true;dictError.value=''
 try{
  const values=await readSample(p,sampleId.value)
  if(run!==seq||p!==active.value||!window.confirm('用本店样板替换类目、标准属性、包装和货到付款设置？保存后生效。'))return
  delete p.sales_ref
  Object.assign(p,values)
  void dictionaries()
 }catch(e){if(run===seq)dictError.value=String(e)}finally{if(run===seq)reading.value=false}
}
</script>
<template>
<section class="shop-products">
 <header class="toolbar">
  <div><h2>刊登配置 <small>{{product.style_code}}</small></h2>
   <small>{{plans?'模板用于复制。修改或删除模板不会改动店铺方案。':'按店铺管理实际使用的方案。组合贴图时，每家店可选择一套。'}}</small></div>
  <small v-if="dirty" class="warn">有未保存的修改</small>
  <button :disabled="busy" @click="load" title="重新读取已保存资料"><RefreshCw :size="15"/> 重新读取</button>
  <button class="primary" :disabled="busy||!dirty||reading" @click="save"><Save :size="15"/> 保存本款配置</button>
 </header>
 <p v-if="error" role="alert">{{error}}</p><p v-else-if="message" role="status">{{message}}</p>
 <template v-if="ready">
 <nav class="views line" aria-label="刊登配置视图">
  <button :disabled="busy" :aria-pressed="!plans" @click="plans&&switchView(false)"><Store :size="16"/>店铺方案 <span>{{doc.shops.length}}</span></button>
  <button :disabled="busy" :aria-pressed="plans" @click="!plans&&switchView(true)"><Layers :size="16"/>公共模板库 <span>{{doc.templates.length}}</span></button>
 </nav>
 <div class="work" :inert="busy">
  <aside>
   <div class="directory-head"><b>{{plans?'本款公共模板':'泰国站 · TikTok'}}</b><small>{{plans?visiblePlans.length+' 个':visibleStores.length+' 家'}}</small></div>
   <label class="lookup"><Search :size="15"/><input type="search" :placeholder="plans?'搜索模板或类目':'搜索店铺或方案'" v-model="search"/></label>
   <div v-if="plans" class="directory">
    <button v-for="p in visiblePlans" :key="p.shop" class="entry" :aria-pressed="current===p.shop" @click="open(p)">
     <b>{{p.name||'未命名模板'}}</b>
     <small>{{p.colors.length}} 色 · {{p.sizes.length}} 码 · {{p.weight}} g</small>
     <small v-if="warning(p)" class="warn">{{warning(p)}}</small>
    </button>
    <small v-if="!visiblePlans.length">{{search?'没有匹配的模板':'还没有公共模板'}}</small>
   </div>
   <div v-else class="directory">
    <button v-for="g in visibleStores" :key="g.shop" class="entry shop-entry" :aria-pressed="store===g.shop" @click="selectStore(g.shop)">
     <b>{{g.name}}</b><small :class="{warn:!g.available||g.items.some(warning)}">{{g.available?(g.items.length?g.items.length+' 套':'未配置'):'不可用'}}</small>
    </button>
    <small v-if="!visibleStores.length">{{search?'没有匹配的店铺或方案':'请先在店铺库启用泰国 TikTok 店铺'}}</small>
   </div>
  </aside>
  <div class="listing-editor">
   <div class="line editor-head">
    <div><strong>{{plans?'公共模板':selectedStore?.name||'暂无可用店铺'}}</strong>
     <small v-if="!plans&&selectedStore">{{selectedStore.available?'本店 '+selectedStore.items.length+' 套刊登方案':'店铺暂不可用，已保留原有方案'}}</small>
    </div>
    <button v-if="plans" @click="addTemplate()"><Plus :size="15"/>新建公共模板</button>
    <button v-else-if="selectedStore?.available" @click="openChooser()"><Plus :size="15"/>新增刊登方案</button>
   </div>
   <div class="scheme-list" v-if="!plans&&selectedStore?.items.length">
    <button v-for="p in selectedStore.items" :key="schemeKey(p)" :aria-pressed="current===schemeKey(p)" @click="open(p)">
     <b>{{p.name||'未命名方案'}}</b>
     <small>{{categories.find(c=>c.cid===p.cid)?.name||p.cid||'未选类目'}} · {{p.weight}} g · {{p.priceTHB||basePrices(product).priceTHB||'待填'}} THB</small>
     <small v-if="warning(p)" class="warn">{{warning(p)}}</small>
    </button>
   </div>
   <template v-if="active">
    <div class="line actions">
     <strong>{{category?.name||active.cid}} · {{count}} SKU</strong>
     <button v-if="plans" @click="transfer?.show()"><Store :size="14"/>复制到店铺</button>
     <button v-if="plans" @click="addTemplate(active)"><Copy :size="14"/>复制模板</button>
     <button v-else @click="addTemplate(active)"><Copy :size="14"/>另存为公共模板</button>
     <button :disabled="reading||!plans&&!selectedStore?.available" @click="dictionaries(true)">刷新妙手资料</button>
     <button v-if="plans" class="danger" @click="deletePlan(active)"><Trash2 :size="14"/>删除模板</button>
     <button v-else-if="!savedShops.has(current)" class="danger" @click="discardNew(active)">放弃新方案</button>
    </div>
    <p v-if="dictError" role="alert">{{dictError}}</p><small v-if="reading">正在读取妙手资料…</small>
    <small class="warn" v-if="!plans&&!selectedStore?.available">店铺暂不可用，原方案只读。可继续保存公共模板和其他店铺的修改。</small>
    <div class="scheme-fields" :inert="!plans&&!selectedStore?.available">
    <fieldset><legend>基础资料</legend>
     <div class="grid">
      <label>{{plans?'模板名称':'方案名称'}}<input v-model.trim="active.name" maxlength="120"/></label>
      <div class="line"><button class="copy" @click="copyBase('name',...sectionsList)"><Copy :size="14"/> 一键复制全部商品资料</button>
       <button class="copy" @click="openChooser(true)"><Layers :size="14"/>复制现有刊登模板数据</button>
       <button @click="copyBase('name')">复制商品名称</button></div>
     </div>
     <small>泰语标题在生成发布稿时根据商品和印花生成，可在稿内修改。</small>
    </fieldset>
    <fieldset v-if="!plans"><legend>店铺资料</legend><div class="grid">
     <label>发货仓库<select v-model="active.warehouse"><option value="">请选择仓库</option>
      <option v-if="active.warehouse&&!locations.some(w=>w.id===active?.warehouse)" disabled :value="active.warehouse">原仓库待核对</option>
      <option v-for="w in locations" :key="w.id" :value="w.id" :disabled="w.disabled">{{w.name}}</option></select></label>
     <label>品牌<select v-model="active.brand"><option value="0">无品牌</option><option v-if="active.brand!=='0'&&!brands.some(b=>b.id===active?.brand)" disabled :value="active.brand">原品牌待核对</option><option v-for="b in brands" :key="b.id" :value="b.id">{{b.name}}</option></select></label>
    </div></fieldset>
    <fieldset class="description"><legend>商品描述</legend>
     <button class="copy" @click="copyBase('description')">复制商品资料</button>

     <div>
      <DetailEditor ref="editor" embedded :key="schemeKey(active)+':'+editorVersion" :name="product.name" :materials="materials" :value="{description:active.description,layout:active.layout,omit_template_images:active.omit_template_images}" :chart="chartFor(active)" :saving="busy" @change="changeDescription"/>
     </div>
    </fieldset>
    <details v-if="!plans"><summary>妙手样板 · {{active.source?'已读取 '+active.source.count+' 个历史 SKU':'从本店读取'}} · 仅供参考</summary>
     <div class="line"><input v-model.trim="sampleId" placeholder="同店同款采集箱详情编号"/><button @click="sample" :disabled="reading||!sampleId||!selectedStore?.available">读取样板</button></div>
     <template v-if="active.source"><small>样板 {{active.source.detail}} · 历史货源价 / 售价 {{active.source.prices.join('，')}} · 历史库存 {{active.source.stocks.join('、')}}</small>
      <p>{{active.source.title}}</p><small>{{active.source.notes}}</small></template>
    </details>
    <fieldset><legend>类目与产品属性</legend>
     <button class="copy" @click="copyBase('category')">复制商品资料</button>
     <div v-if="!plans&&Object.keys(recommendations).length" class="line"><small>本店同款历史类目</small>
      <button v-for="(name,id) in recommendations" :key="id" :disabled="String(id)===active.cid" @click="setCategory(String(id))">{{name}}</button>
     </div>
     <div class="category-row">
      <CategoryCascader :options="categories" :selected="category" :loading="loading" @select="setCategory"/>
      <button type="button" @click="$emit('reload')">刷新类目</button>
     </div>
     <small v-if="active.cid&&!category&&!loading" class="warn">当前类目 ID 为 {{active.cid}}，请刷新类目核对名称。修改模板名称不会切换类目。</small>
     <p v-if="active.source?.review?.length" class="warn">原样板缺少有效 ID，未自动填入。请核对 {{active.source.review.join('、')}}</p>
     <div class="grid">
      <ProductAttribute v-for="a in meta" :key="active.shop+':'+a.attrId" :field="{...a,isCustomized:false}" :required="flag(a.isMandatory)" :ids="active.attributes[a.attrId]||[]" :custom="[]"
        @change="ids=>{if(active)active.attributes[a.attrId]=ids}" @clear="active.attributes[a.attrId]=[]"/>
     </div>
    </fieldset>
    <fieldset><legend>图片与销售规格 · {{count}} SKU</legend>
     <button class="copy" @click="copyBase('images','variants')">复制商品资料</button>
     <label>默认套图模板（可选）<select v-model="active.template"><option value="">不设置，组合贴图时选择</option><option v-for="t in templates" :key="t.template_version_id" :value="t.template_version_id">{{t.name}}</option></select></label>
     <small>组合贴图时自动选中默认套图，也可仅为本次生成更换套图。</small>
     <label>尺码图<select v-model="active.chart"><option value="">沿用本款尺码图</option><option v-for="c in charts" :key="String(c.asset_id)" :value="String(c.asset_id)">{{c.file_name||'尺码图'}}</option></select></label>
     <div class="line"><b>颜色</b><label v-for="c in colors" :key="c"><input type="checkbox" v-model="active.colors" :value="c" @change="delete active.sales_ref"/>{{c}}</label></div>
     <div class="line"><b>尺码</b><label v-for="s in sizes" :key="s"><input type="checkbox" v-model="active.sizes" :value="s" @change="delete active.sales_ref"/>{{s}}</label></div>
     <template v-if="!plans">
      <small :class="{warn:resolution?.problem}">{{resolution?.problem||(resolution?.choice?'已匹配本店同款样板':mapping)}} · 创建前按本店类目复核规格和尺码图</small>
      <details v-if="sampleChoices.length">
       <summary>按样板选择颜色和尺码 · {{sampleChoices.length}} 套</summary>
       <div v-for="v in sampleChoices" :key="v.ref" class="line">
        <button @click="applySelection(v.ref)">采用 {{v.colors.length}} 色 {{v.sizes.length}} 码</button>
        <small>{{v.detail}} · {{v.colors.join('、')}} / {{v.sizes.join('、')}}</small>
       </div>
      </details>
      <div class="line" v-if="resolution?.options.length||active.sales_ref">
       <select aria-label="店铺规格样板" :value="active.sales_ref||''" @change="active.sales_ref=($event.target as HTMLSelectElement).value||undefined">
        <option value="">自动匹配{{resolution?.choice&&!active.sales_ref?' · '+resolution.options.find(o=>o.ref===resolution?.choice)?.detail:''}}</option>
        <option v-for="o in resolution?.options" :key="o.ref" :value="o.ref">{{o.label}}</option>
       </select>
       <button :disabled="!resolution?.choice" @click="useAttributes">补齐空白产品属性</button>
      </div>
     </template>
    </fieldset>
    <fieldset><legend>价格与库存</legend><button class="copy" @click="copyBase('pricing')">复制商品资料</button><div class="grid">
     <label>货源价格 · CNY<input v-model.trim="active.cost" inputmode="decimal"/></label>
     <label>货源价格 · THB（参考）<input v-model.trim="active.costTHB" inputmode="decimal" :placeholder="basePrices(product).costTHB||'选填'"/></label>
     <label>税前售价 · CNY（参考）<input v-model.trim="active.price" inputmode="decimal"/></label>
     <label>税前售价 · THB（入箱）<input v-model.trim="active.priceTHB" inputmode="decimal" :placeholder="basePrices(product).priceTHB?'沿用商品资料 '+basePrices(product).priceTHB:'可在发布稿补填'"/></label>
     <label>各 SKU 默认库存<input type="number" min="0" v-model.number="active.stock"/></label>
     <small v-if="active.stock===0" class="warn">默认库存为 0，请按实际可售量设置。</small>
    </div></fieldset>

    <fieldset><legend>物流资料</legend><button class="copy" @click="copyBase('shipping')">复制商品资料</button><div class="grid">
     <label>重量（克）<input type="number" v-model.number="active.weight" min="1"/></label>
     <label>长（厘米）<input type="number" v-model.number="active.length" min="1"/></label>
     <label>宽（厘米）<input type="number" v-model.number="active.width" min="1"/></label>
     <label>高（厘米）<input type="number" v-model.number="active.height" min="1"/></label>
    </div><label class="check"><input type="checkbox" v-model="active.cod"/>货到付款</label></fieldset>
    </div>
   </template>
   <div v-else class="no-config">
    <b>{{plans?'还没有公共模板':selectedStore?'本店还没有刊登方案':'暂无店铺'}}</b>
    <small>{{plans?'新建模板，或将已有店铺方案另存为公共模板。':selectedStore?'点击「新增刊登方案」，从公共模板、其他店铺或本店采集箱开始。':'请先同步已授权的泰国 TikTok 店铺。'}}</small>
   </div>
  </div>
 </div>
 <dialog ref="chooser" :aria-label="replacing?'复制现有刊登模板数据':'新增刊登方案'" @cancel="copying&&$event.preventDefault()" @close="choosing=!!chooser?.open">
  <form @submit.prevent="replacing?fillFromSource():createScheme()">
   <div v-if="replacing"><h3>复制现有刊登模板数据</h3><small>复制到 {{active?.name||'当前方案'}} · {{product.style_code}}</small></div>
   <div v-else><h3>新增刊登方案</h3><small>泰国站 · {{selectedStore?.name}} · {{product.style_code}}</small></div>
   <div class="choice-grid">
    <label v-for="(name,key) in (replacing?copyOrigins:origins)" :key="key" :class="{picked:origin===key}">
     <input type="radio" name="origin" v-model="origin" :value="key" :disabled="copying" @change="sourceSearch=sourceKey=dialogError=''"/>{{name}}
    </label>
   </div>
   <template v-if="origin==='shop'||origin==='library'">
    <label v-if="replacing" class="lookup"><Search :size="15"/><input v-model="sourceSearch" type="search" aria-label="搜索复制来源" placeholder="搜索名称、店铺或类目" @input="sourceKey=dialogError=''"/></label>
    <label>复制来源
     <select aria-label="复制来源" v-model="sourceKey" :disabled="copying">
      <option value="" disabled>请选择{{origin==='shop'?'店铺方案':'公共模板'}}</option>
      <option v-for="p in candidates" :key="schemeKey(p)" :value="schemeKey(p)" :disabled="!!copyMatch(p).problem">{{origin==='shop'?label(p.shop)+' / ':''}}{{p.name}} · {{categoryName(p)}} · {{p.weight}} g{{copyMatch(p).problem?' · '+copyMatch(p).problem:''}}</option>
     </select>
    </label>
    <small v-if="!candidates.length" class="warn">{{sourceSearch?'没有匹配的来源，请修改搜索条件。':'暂无其他可复制的'+(origin==='shop'?'店铺方案':'公共模板')+'。'}}</small>
    <template v-else-if="replacing">
     <div v-if="sourceRow" class="source-preview">
      <strong>{{categoryName(sourceRow)}} · {{sourceRow.colors.length}} 色 / {{sourceRow.sizes.length}} 码 · {{sourceRow.weight}} g</strong>
      <small>默认套图 · {{templates.find(t=>t.template_version_id===sourceRow?.template)?.name||'组合贴图时选择'}}</small>
      <small v-if="active&&active.cid!==sourceRow.cid" class="warn">类目将从 {{categoryName(active)}} 改为 {{categoryName(sourceRow)}}，原属性会一同替换。</small>
     </div>
     <label class="check"><input type="checkbox" v-model="copySourceName"/>同时复制名称</label>
     <small>将覆盖当前描述、类目属性、默认套图、尺码图、销售规格、价格库存和物流资料。仓库、品牌和店铺映射不从来源复制。保存本款配置后生效。</small>
    </template>
    <small v-else>仅复制一次。发货仓库、品牌和规格映射以目标店铺为准。</small>
   </template>
   <template v-else-if="origin==='sample'">
    <label>本店采集箱详情编号<input v-model.trim="detail" inputmode="numeric" :disabled="copying"/></label>
    <small>读取本店同款的类目、标准属性、包装与货到付款设置，其余使用商品库资料。</small>
   </template>
   <small v-else>从当前商品的基础资料开始填写，不复制任何店铺方案。</small>
   <small v-if="dialogError" role="alert">{{dialogError}}</small>
   <div class="line dialog-actions">
    <button type="button" :disabled="copying" @click="chooser?.close()">取消</button>
    <button class="primary" :disabled="copying||(origin==='sample'?!detail:origin!=='blank'&&(!sourceRow||!!copyMatch(sourceRow).problem))">{{copying?'读取中…':replacing?'确认复制':'创建并编辑'}}</button>
   </div>
  </form>
 </dialog>
 <SchemeTransfer v-if="plans&&active" ref="transfer" :source="active" :catalog="doc" :shops="shops" :style-code="product.style_code" :variants="variants" :templates="templates" @apply="afterTransfer"/>
 </template>
</section>
</template>
<style scoped>
.shop-products{padding:18px 0;min-width:0;container-type:inline-size}
.scheme-fields{display:contents}
.source-preview{display:grid;gap:5px;padding:12px;background:var(--soft);border-radius:6px;overflow-wrap:anywhere}
.toolbar,.line,.toolbar h2,button,.line label,.check,.directory-head,.lookup{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.toolbar h2{font-size:17px;margin:0 0 4px}.toolbar>div,.line>strong,.editor-head>div{margin-right:auto}
small{display:block;color:var(--muted);line-height:1.65;overflow-wrap:anywhere;font-weight:400}
button{padding:8px 11px;border-radius:6px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer;line-height:1.4;justify-content:center;transition:background-color .15s,border-color .15s}
button:enabled:hover{border-color:var(--accent);background:var(--soft);color:var(--accent)}
button.primary,button.primary:enabled:hover{background:var(--accent);color:#0c1b18}
button.danger{color:#ed8478}.warn{color:#e4a74a}[role=alert]{color:#e16452}
:disabled{opacity:.65}button:disabled{cursor:default}
.views{margin:15px 0 18px;border-bottom:1px solid var(--line);gap:18px}
.views button{border:0;border-bottom:2px solid transparent;border-radius:0;padding:10px 0;color:var(--muted);font-weight:600}
.views button[aria-pressed=true],.views button:enabled:hover{color:var(--accent);border-color:currentColor;background:transparent}
.views span{font-size:12px;font-variant-numeric:tabular-nums}
.work{display:grid;grid-template-columns:clamp(188px,22%,254px) minmax(0,1fr);gap:22px}
aside,.listing-editor,fieldset,label,form,.no-config{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;align-content:start;gap:10px}
aside{position:sticky;top:12px;align-self:start}
.directory-head{justify-content:space-between;padding:0 3px}
.directory{max-height:64vh;overflow:auto;scrollbar-gutter:stable}
.entry{width:100%;display:grid;grid-template-columns:minmax(0,1fr);text-align:left;gap:3px;border:1px solid transparent;overflow-wrap:anywhere;padding:10px}
.shop-entry{grid-template-columns:minmax(0,1fr) auto;gap:6px}
.entry[aria-pressed=true],.scheme-list [aria-pressed=true],.picked{border-color:var(--accent);background:var(--soft);color:var(--accent)}
.entry[aria-pressed=true] small:not(.warn){color:inherit}
.editor-head{min-height:36px;overflow-wrap:anywhere}
.editor-head strong{font-size:16px}
.editor-head button{color:var(--accent)}
.scheme-list{display:flex;gap:8px;flex-wrap:wrap}
.scheme-list button{display:grid;justify-items:start;justify-content:start;min-width:min(175px,100%);min-height:55px;gap:2px;max-width:100%;text-align:left;overflow-wrap:anywhere}
.actions{padding:10px 0 2px;border-top:1px solid var(--line)}
.actions button{font-size:12px;padding:6px 9px}
.no-config{text-align:center;padding:45px 12px;background:var(--cockpit-input);border-radius:8px}
button.copy{justify-self:end;color:var(--accent)}.description>div{min-width:0}
.category-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:10px}
.category-row>button{min-height:37px;padding-block:6px;white-space:nowrap}
fieldset,details{border:1px solid var(--line);border-radius:8px;padding:14px;margin:0}
legend{padding:0 7px;font-weight:600}summary{cursor:pointer}details[open] summary{margin-bottom:12px}
.grid,.choice-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.grid>.line{align-self:end}
input:not([type=checkbox],[type=radio]),textarea,select{min-width:0;width:100%;border:1px solid var(--line);border-radius:5px;background:var(--cockpit-input);color:inherit;padding:9px}
.lookup{flex-wrap:nowrap;background:var(--cockpit-input);border:1px solid var(--line);padding-left:10px;border-radius:6px;color:var(--muted);gap:0}
.lookup>input[type=search]{border:none;color:var(--text,inherit)}
.line select,.line input:not([type=checkbox]){width:auto;flex:1}.line label,.check{flex-direction:row}input[type=checkbox],input[type=radio]{width:16px;height:16px;accent-color:var(--accent);margin:0}
dialog{padding:22px;width:min(470px,92vw);border:1px solid var(--line);background:var(--cockpit-bg);border-radius:12px;color:inherit}
dialog::backdrop{background:#0009}
form{gap:18px}h3{margin:0 0 4px;font-size:17px}
.choice-grid{gap:8px}.choice-grid label{display:flex;align-items:center;gap:8px;border:1px solid var(--line);padding:12px 10px;border-radius:6px;cursor:pointer}
.choice-grid label.picked{border-color:var(--accent)}
.dialog-actions{justify-content:end}
@container(max-width:740px){.grid,.work{grid-template-columns:minmax(0,1fr)}aside{position:static}.directory{max-height:160px}.work{gap:14px}.directory{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,165px),1fr))}}
@container(max-width:440px){.category-row{grid-template-columns:minmax(0,1fr)}.category-row>button{justify-self:end}.scheme-list button{width:100%}}
@media(max-width:470px){.choice-grid{grid-template-columns:minmax(0,1fr)}}
</style>
