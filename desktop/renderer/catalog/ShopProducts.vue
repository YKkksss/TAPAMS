<script setup lang="ts">
import {computed,defineAsyncComponent,onMounted,ref,watch} from 'vue'
import {ChevronDown,Copy,RefreshCw,Save,Store,Trash2,ArrowLeft} from '@lucide/vue'
import type {Shop,Result,MiaoshouCategoryAttribute} from '../model'
import {defaultChartAsset} from '../../workbench/composition-layout.mjs'
import {basePrices,productFields} from './catalogCopy'
import {resolveReference} from './salesLibrary'
const DetailEditor=defineAsyncComponent(()=>import('./DetailEditor.vue'))
import type {DetailBlock} from './listing'
import type {ProductMaterial,ProductRecord} from './page'
import type {MiaoshouCategoryOption} from './category'
import {appliesTH,flag,normalizeAttributes,record,list,validShop,warehouses,options,type Option,type Data} from './tk'
import {copyFields,matchingSections,linkPlan,schemeKey,sections,sectionsList,shopCatalog,variantProblem,type Section,type ShopCatalog,type ShopProduct} from './shopProducts'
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
const search=ref(''),current=ref(''),storeSearch=ref(''),storePanel=ref(false)
const batch=ref<string[]>([]),selectedSections=ref<Section[]>([]),customFields=ref(false)
const savedShops=ref(new Set<string>())
const templates=computed(()=>props.product.templates.filter(t=>!props.product.templates.some(n=>n.set_key===t.set_key&&n.version_no>t.version_no)))
const variants=computed(()=>props.product.variants.filter(v=>{
 const excluded=props.product.attributes.excluded_variants
 return !Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code)
}))
const charts=computed(()=>list(props.product.attributes.product_materials).filter(v=>v.kind==='size'&&v.asset_id))
const colors=computed(()=>[...new Set(variants.value.map(v=>v.color_code))])
const sizes=computed(()=>[...new Set(variants.value.map(v=>v.size_code))])
const active=computed(()=>[...doc.value.templates,...doc.value.shops].find(p=>schemeKey(p)===current.value))
const plans=computed(()=>!!active.value&&doc.value.templates.includes(active.value))
const label=(id:string)=>shops.value.find(s=>s.external_shop_id===id)?.name||id
const matches=(p:ShopProduct,q:string)=>[p.name,p.cid,label(p.shop)].join(' ').toLowerCase().includes(q.trim().toLowerCase())
const visiblePlans=computed(()=>doc.value.templates.filter(p=>matches(p,search.value)||linked(p.shop).some(s=>matches(s,search.value))))
const independent=computed(()=>doc.value.shops.filter(p=>!p.plan))
const visibleShops=computed(()=>independent.value.filter(p=>matches(p,search.value)))
const linked=(id:string)=>doc.value.shops.filter(p=>p.plan===id)
const storeCount=(id:string)=>new Set(linked(id).map(p=>p.shop)).size
const linkedRows=computed(()=>plans.value?linked(current.value):[])
const available=computed(()=>doc.value.shops.filter(p=>p.plan!==current.value&&matches(p,storeSearch.value)))
const picked=computed(()=>available.value.filter(p=>batch.value.includes(schemeKey(p))))
const planName=(p:ShopProduct)=>doc.value.templates.find(t=>t.shop===p.plan)?.name||'独立维护'
const differences=(p:ShopProduct)=>sectionsList.filter(k=>!p.inherit?.includes(k)).map(k=>sections[k])
function open(p?:ShopProduct,showStores=false){
 current.value=p?schemeKey(p):''
 storePanel.value=showStores;newShop.value=''
 batch.value=[];selectedSections.value=[];customFields.value=false;storeSearch.value=''
}
function focusFirst(){
 search.value='';open(doc.value.templates[0]||doc.value.shops[0])
}
const unlinked=computed(()=>shops.value.filter(s=>!doc.value.shops.some(p=>p.shop===s.external_shop_id)))
const newShop=ref('')
const category=computed(()=>props.categories.find(c=>c.cid===active.value?.cid))
const warning=(p:ShopProduct)=>variantProblem(p,variants.value,templates.value)||(!p.warehouse&&doc.value.shops.includes(p)?'待选仓库':p.source?.review?.length?'样板待核对':'')
const count=computed(()=>variants.value.filter(v=>active.value?.colors.includes(v.color_code)&&active.value.sizes.includes(v.size_code)).length)
const inherited=(k:Section)=>!!active.value?.inherit?.includes(k)
const bound=computed(()=>doc.value.templates.find(t=>t.shop===active.value?.plan))
function changePlan(p:ShopProduct,id:string){
 const t=doc.value.templates.find(t=>t.shop===id)
 linkPlan(p,t,t?matchingSections(p,t):[])
 message.value=t?'已关联，仅相同字段跟随模板，其他字段可单独设置。':'已解除关联，当前参数保留。'
}
function deletePlan(p:ShopProduct){
 if(!doc.value.templates.includes(p)||linked(p.shop).length)return
 if(!window.confirm('删除刊登模板「'+p.name+'」？保存本款配置后生效。图片模板、店铺方案及已有发布稿均会保留。'))return
 doc.value.templates=doc.value.templates.filter(t=>t.shop!==p.shop)
 focusFirst()
 error.value='';message.value='模板已移出，保存后生效。重新读取可放弃本次未保存的修改。'
}
function unlink(rows:ShopProduct[]){
 if(!rows.length||!window.confirm('解除 '+rows.length+' 个方案与本模板的关联？各店保留当前参数，改为独立维护。'))return
 for(const p of rows)linkPlan(p)
 message.value='已解除关联，保存后生效。'
}
function selectMatching(){
 const t=active.value
 if(!t)return
 batch.value=available.value.filter(p=>!p.plan&&p.cid===t.cid&&p.weight===t.weight).map(schemeKey)
 message.value=batch.value.length?'已选 '+batch.value.length+' 个同类目同重量的独立方案，请核对后关联。':'当前列表没有同类目同重量的独立方案。'
}
function addStore(t:ShopProduct){
 const shop=newShop.value
 if(!shop||!shops.value.some(s=>s.external_shop_id===shop))return
 const prior=doc.value.shops.find(p=>p.shop===shop)
 const p:ShopProduct={...t,shop,name:(label(shop)+' · '+t.name).slice(0,120),warehouse:prior?.warehouse||'',brand:'0'}
 if(prior)p.scheme=crypto.randomUUID()
 linkPlan(p,t,sectionsList)
 doc.value.shops.push(p)
 newShop.value='';open(p)
 message.value='已建立新方案，请核对本店仓库、品牌和规格后保存。'
}
function discardNew(p:ShopProduct){
 if(savedShops.value.has(schemeKey(p))||!window.confirm('放弃这个尚未保存的店铺方案？'))return
 const t=bound.value
 doc.value.shops=doc.value.shops.filter(s=>s!==p)
 if(t)open(t,true)
 else focusFirst()
}
function toggle(k:(typeof sectionsList)[number]){
 const p=active.value
 if(!p||!bound.value)return
 if(inherited(k))p.inherit=p.inherit?.filter(v=>v!==k)
 else{
  if(!matchingSections(p,bound.value).includes(k)&&!window.confirm('跟随模板将替换本店的「'+sections[k]+'」，继续吗？'))return
  copyFields(p,bound.value,[k]);p.inherit=[...(p.inherit||[]),k]
 }
}
function applyBatch(){
 const t=active.value,rows=picked.value
 if(!t||!plans.value||!rows.length||customFields.value&&!selectedSections.value.length)return
 const change=customFields.value?'用模板覆盖并跟随「'+selectedSections.value.map(k=>sections[k]).join('、')+'」':'仅跟随内容相同的字段，差异保留'
 const replacing=rows.filter(p=>p.plan).length
 const cross=rows.filter(p=>p.cid!==t.cid).length
 if(!window.confirm('将 '+rows.length+' 个方案关联到「'+t.name+'」？'+change+'。'+(replacing?'其中 '+replacing+' 个将更换模板。':'')+(cross?'其中 '+cross+' 个类目不同，请核对规格。':'')+'仓库、品牌和已有发布稿保持不变。'))return
 for(const p of rows)linkPlan(p,t,customFields.value?selectedSections.value:matchingSections(p,t))
 message.value='已关联 '+rows.length+' 个方案，保存后生效。'
 batch.value=[];storeSearch.value='';customFields.value=false;selectedSections.value=[]
}
function follow(){
 for(const p of doc.value.shops){
  const t=doc.value.templates.find(t=>t.shop===p.plan)
  if(t)copyFields(p,t,p.inherit||[])
 }
}
function showStores(){
 follow();storePanel.value=true;newShop.value=''
}
function create(from?:ShopProduct,asPlan=true){
 const id=asPlan?crypto.randomUUID():newShop.value
 if(!id)return
 const base=props.product
 const p:ShopProduct={shop:id,name:asPlan?base.name+' · 模板 '+(doc.value.templates.length+1):label(id)+' · '+base.name,
  chart:'',description:String(record(base.attributes.product_detail).description||''),template:templates.value[0]?.template_version_id||'',
  cid:base.category_id==='pending'?'':base.category_id,attributes:{},colors:[...colors.value],sizes:[...sizes.value],
  warehouse:'',brand:asPlan?'':'0',cod:false,...basePrices(base),stock:0,
  weight:base.weight_g,length:Number(base.logistics.packageLength||0),width:Number(base.logistics.packageWidth||0),height:Number(base.logistics.packageHeight||0)}
 if(from)copyFields(p,from,sectionsList)
 else Object.assign(p,productFields(base,materials.value,colors.value,sizes.value,templates.value.map(t=>t.template_version_id),p,['description']).values)
 if(asPlan)doc.value.templates.push(p)
 else doc.value.shops.push(p)
 if(!from){open(p);search.value=''}
 else message.value='已另存为刊登模板，可从左侧选择并关联店铺。'
 newShop.value=''
}
async function load(){
 if(dirty.value&&!window.confirm('放弃本款未保存的店铺与模板修改？'))return
 busy.value=true;error.value=message.value=''
 try{
  const [data,r]=await Promise.all([shopCatalog(props.product.id),window.pod.shops('list')])
  if(!r.ok||!Array.isArray(r.value))throw Error('店铺列表读取失败')
  shops.value=(r.value as Shop[]).filter(validShop)
  savedShops.value=new Set(data.shops.map(schemeKey));doc.value=data;editorVersion.value++;baseline.value=JSON.stringify(data);ready.value=true;focusFirst()
 }catch(e){error.value=String(e)}finally{busy.value=false}
}
onMounted(load)
async function save(){
 if(editor.value?.problem){error.value=editor.value.problem;return}
 follow()
 for(const p of [...doc.value.shops,...doc.value.templates]){
  if(p.layout?.some(b=>b.kind==='asset'&&!materials.value.some(m=>m.asset_id===b.id)||b.kind==='chart'&&!chartFor(p))){
   error.value=p.name+' 的描述引用了不可用的公共图片或尺码图';return
  }
 }
 if(active.value?.sales_ref&&resolution.value?.problem){error.value=resolution.value.problem;return}
 const invalid=[...doc.value.shops,...doc.value.templates].find(p=>!p.name.trim()||!p.description.trim()||!/^\d+$/.test(p.cid)||!p.template||!p.colors.length||!p.sizes.length||
  [p.priceTHB,p.costTHB].some(v=>v&&(!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(v)||Number(v)<=0))||
  ![p.price,p.cost].every(v=>/^\d{1,8}(\.\d{1,2})?$/.test(v)&&Number(v)>0)||!Number.isInteger(p.stock)||p.stock<0||p.stock>99999999||
  [p.weight,p.length,p.width,p.height].some(v=>!Number.isInteger(v)||v<=0)||(!p.warehouse&&doc.value.shops.includes(p)))
 if(invalid){error.value=invalid.name+' 请补全名称、商品描述、类目、模板、规格、价格、库存和物流资料';return}
 busy.value=true;error.value=message.value=''
 try{
  doc.value=await shopCatalog(props.product.id,doc.value)
  savedShops.value=new Set(doc.value.shops.map(schemeKey))
  editorVersion.value++
  baseline.value=JSON.stringify(doc.value)
  message.value='已保存 v'+doc.value.revision+'，仅用于后续生成的店铺子稿。'
 }catch(e){error.value=String(e)+' 本地修改已保留。'}finally{busy.value=false}
}
const materials=computed(()=>list(props.product.attributes.product_materials).filter(m=>m.asset_id&&typeof m.file_name==='string') as unknown as ProductMaterial[])
const chartFor=(p:ShopProduct)=>p.chart||defaultChartAsset(record(props.product.attributes.size_chart),materials.value)
const editor=ref<{problem:string}>(),editorVersion=ref(0)
function changeDescription(v:Data){
 const p=active.value
 if(!p||inherited('description'))return
 p.description=String(v.description||'')
 p.layout=v.layout as DetailBlock[]
 p.omit_template_images=v.omit_template_images===true||undefined
}
function copyBase(...keys:(Section|'name')[]){
 const p=active.value
 if(!p||!plans.value)return
 const {values,missing}=productFields(props.product,materials.value,colors.value,sizes.value,templates.value.map(t=>t.template_version_id),p,keys)
 const hint=missing.length?'基础资料缺少或需手选：'+missing.join('、')+'。':''
 if(!Object.keys(values).length){message.value=hint;return}
 const changed=Object.keys(values).filter(k=>JSON.stringify(p[k as keyof ShopProduct])!==JSON.stringify(values[k as keyof ShopProduct]))
 if(changed.some(k=>{const v=p[k as keyof ShopProduct];return v!==undefined&&v!==''&&JSON.stringify(v)!=='{}'})&&
 !window.confirm('复制将覆盖本模板对应字段。'+(values.cid&&values.cid!==p.cid?'类目改变将清空旧属性。':'')+hint+'继续吗？'))return
 Object.assign(p,values)
 if(values.layout)editorVersion.value++
 error.value='';message.value='已复制，修改仅在保存后生效。'+hint
}
function cloneScheme(p:ShopProduct){
 const copy:ShopProduct=JSON.parse(JSON.stringify(p))
 delete copy.plan;delete copy.inherit
 copy.scheme=crypto.randomUUID()
 copy.name=p.name.slice(0,100)+' · 新方案'
 doc.value.shops.push(copy)
 open(copy);search.value=''
 message.value='已复制为独立方案，可切换类目或关联其他模板。'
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
 if(!p||!r||inherited('variants')||!window.confirm('将本方案规格改为商品库与样板共有的 '+r.colors.length+' 色、'+r.sizes.length+' 码，继续吗？'))return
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
 if(!p||!chosen||inherited('category'))return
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
 if(!p)return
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
 if(!p||p.cid===cid||inherited('category'))return
 if(Object.keys(p.attributes).length&&!window.confirm('切换类目会清空原类目属性并重新匹配本店规格，继续吗？'))return
 p.cid=cid;p.attributes={};delete p.sales_ref;delete p.source
}
async function sample(){
 const p=active.value,detail_id=Number(sampleId.value),shop_id=Number(p?.shop)
 if(!p||plans.value||!Number.isSafeInteger(detail_id)||detail_id<=0||!Number.isSafeInteger(shop_id))return
 const run=++seq
 reading.value=true;dictError.value=''
 try{
  const r=await window.pod.miaoshouCollectBoxDetail({detail_id,shop_id})
  if(run!==seq)return
  const x:Data=r.ok?record(record(r.value).shopCollectItemInfo):{}
  if(String(x.shopId)!==p.shop||Number(x.detailId)!==detail_id||x.site!=='TH'||!props.categories.some(c=>c.cid===String(x.cid)&&!c.disabled))throw Error('请确认样板属于本店、泰国站及有效类目')
  const skus=Object.values(record(x.skuMap)).map(record)
  if(!skus.length||skus.some(s=>!['+','-'].some(d=>String(s.itemNum).toUpperCase().startsWith(props.product.style_code.toUpperCase()+d))))throw Error('样板货号与本款不符')
  const snapshot=data(await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(x.cid),shop_ids:[p.shop],refresh:true,style_code:props.product.style_code}))
  if(run!==seq)return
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
  if(!window.confirm('读取样板的类目、标准属性、包装和货到付款设置？这两组字段将独立维护，保存后才生效。'))return
  p.inherit=p.inherit?.filter(k=>k!=='category'&&k!=='shipping')
  delete p.sales_ref
  Object.assign(p,{cid:String(x.cid),attributes:attrs,weight:Math.round(Number(x.weight)*1000),length:Number(x.packageLength),width:Number(x.packageWidth),height:Number(x.packageHeight),cod:flag(x.isCodOpen)})
  p.source={title:String(x.title||''),notes:String(x.notes||'').replace(/<[^>]*>|https?:\/\/\S+/gi,' ').trim().slice(0,10000),detail:String(detail_id),review,count:skus.length,
   prices:[...new Set(skus.map(s=>String(s.originPrice)+' / '+String(s.price)))],stocks:[...new Set(skus.map(s=>Number(s.stock)))].sort((a,b)=>a-b)}
  void dictionaries()
 }catch(e){if(run===seq)dictError.value=String(e)}finally{if(run===seq)reading.value=false}
}
</script>
<template>
<section class="shop-products">
 <header class="toolbar">
  <div><h2><Store :size="17"/> 刊登配置 · {{product.style_code}}</h2>
   <small>{{doc.templates.length}} 个模板 · {{new Set(doc.shops.map(p=>p.shop)).size}} 家店铺 · v{{doc.revision}} {{dirty?' · 未保存':''}}</small></div>
  <button v-if="plans&&!storePanel" :disabled="busy" @click="copyBase('name',...sectionsList)"><Copy :size="15"/> 一键复制全部商品资料</button>
  <button :disabled="busy" @click="load" title="重新读取已保存资料"><RefreshCw :size="15"/> 重新读取</button>
  <button class="primary" :disabled="busy||!dirty||reading" @click="save"><Save :size="15"/> 保存本款配置</button>
 </header>
 <p v-if="error" role="alert">{{error}}</p><p v-else-if="message" role="status">{{message}}</p>
 <div v-if="ready" class="work" :inert="busy">
  <aside>
   <input type="search" placeholder="搜索模板、店铺或类目" v-model="search"/>
   <button @click="create()">＋ 新建刊登模板</button>
   <div class="directory">
    <div v-for="p in visiblePlans" :key="p.shop" class="entry" :class="{on:current===p.shop}">
     <button @click="open(p)"><b>{{p.name}}</b><small>{{storeCount(p.shop)}} 家店 · {{p.colors.length}} 色 {{p.sizes.length}} 码</small>
     <small v-if="warning(p)" class="warn">{{warning(p)}}</small></button>
    </div>
    <small v-if="!doc.templates.length">新建模板，或将独立方案另存为模板。</small>
    <div class="independent">独立维护 · {{independent.length}} 个方案</div>
    <div v-for="p in visibleShops" :key="schemeKey(p)" class="entry" :class="{on:current===schemeKey(p)}">
     <button @click="open(p)"><b>{{p.scheme?p.name:label(p.shop)}}</b><small>{{p.cid||'未选类目'}} · {{p.weight}} g</small>
     <small v-if="warning(p)" class="warn">{{warning(p)}}</small></button>
    </div>
    <small v-if="!visiblePlans.length&&!visibleShops.length&&search">没有匹配的模板或独立方案</small>
   </div>
   <details v-if="unlinked.length&&!storePanel" class="new-scheme">
    <summary>新增独立方案<ChevronDown :size="16" aria-hidden="true"/></summary>
    <div class="scheme-picker">
     <select v-model="newShop" aria-label="未配置店铺"><option value="">选择店铺</option><option v-for="s in unlinked" :value="s.external_shop_id" :key="s.id">{{s.name}}</option></select>
     <button class="primary" @click="create(undefined,false)" :disabled="!newShop">新增</button>
    </div>
   </details>
  </aside>
  <div class="listing-editor">
   <template v-if="active">
    <div class="line editor-head">
     <button v-if="bound" @click="open(bound,true)"><ArrowLeft :size="14"/>返回模板</button>
     <strong>{{plans?active.name:label(active.shop)}}</strong>
     <span>{{category?.name||active.cid}} · {{count}} SKU</span>
     <button v-if="!plans" title="复制当前内容，新方案独立维护" @click="cloneScheme(active)">复制为新方案</button>
     <button v-if="!plans" @click="create(active)"><Copy :size="14"/>另存为模板</button>
     <button v-if="!plans&&!savedShops.has(current)" class="danger" @click="discardNew(active)">放弃新方案</button>
     <button v-if="!storePanel" :disabled="reading" @click="dictionaries(true)">刷新妙手资料</button>
     <button v-if="plans" class="danger" :disabled="!!linkedRows.length" :title="linkedRows.length?'请先解除全部关联或换绑模板':'仅删除本款刊登模板'" @click="deletePlan(active)"><Trash2 :size="14"/>删除模板</button>
    </div>
    <div v-if="plans" class="line views">
     <button :aria-pressed="!storePanel" @click="storePanel=false;newShop=''">模板参数</button>
     <button :aria-pressed="storePanel" @click="showStores"><Store :size="15"/>适用店铺 · {{storeCount(active.shop)}} 家</button>
     <small v-if="linkedRows.length">删除前需解除关联或换绑模板</small>
    </div>
    <template v-if="plans&&storePanel">
     <fieldset><legend>已关联 · {{linkedRows.length}} 个方案</legend>
      <div class="line"><small>品牌、仓库和规格映射按店维护。修改只影响新发布稿。</small>
       <button v-if="linkedRows.length" @click="unlink(linkedRows)">解除全部关联</button>
      </div>
      <div v-if="linkedRows.length" class="store-list">
       <div v-for="p in linkedRows" :key="schemeKey(p)" class="store-row">
        <div><b>{{label(p.shop)}}</b><small>{{p.name}} · {{p.cid}}</small></div>
        <div><span :class="{warn:!!warning(p)}">{{warning(p)||'仓库已选'}} · {{p.brand==='0'?'无品牌':'已选品牌'}}</span>
         <small>{{differences(p).length?'单独设置 · '+differences(p).join('、'):'全部跟随模板'}}</small></div>
        <div class="line"><button @click="open(p)">单独设置</button><button @click="unlink([p])">解除关联</button></div>
       </div>
      </div>
      <small v-else>尚未关联店铺。可关联下方已有方案，或为店铺新增一套方案。</small>
     </fieldset>
     <fieldset><legend>关联已有方案</legend>
      <div class="line">
       <input type="search" placeholder="搜索店铺、方案或类目" v-model="storeSearch" @input="batch=[]"/>
       <button @click="selectMatching" title="仅选择同类目、同重量的独立方案">选同类目同重量的独立方案</button>
       <button @click="batch=batch.length?[]:available.map(schemeKey)">{{batch.length?'清空选择':'全选当前'}}</button>
      </div>
      <div class="store-list">
       <label v-for="p in available" :key="schemeKey(p)" class="store-row candidate" :class="{selected:batch.includes(schemeKey(p))}">
        <input type="checkbox" v-model="batch" :value="schemeKey(p)" :aria-label="'关联 '+p.name"/>
        <span><b>{{label(p.shop)}}</b><small>{{p.name}} · {{planName(p)}}</small></span>
        <span :class="{warn:p.cid!==active.cid}">{{p.cid===active.cid?'同类目':'不同类目'}} · {{p.cid}} · {{p.weight}} g</span>
        <span>{{p.colors.length}} 色 / {{p.sizes.length}} 码 · {{p.priceTHB||basePrices(product).priceTHB?'THB '+(p.priceTHB||basePrices(product).priceTHB):'参考 CNY '+p.price}}<small v-if="batch.includes(schemeKey(p))&&!customFields">跟随 {{matchingSections(p,active).length}} / {{sectionsList.length}} 组</small></span>
       </label>
       <small v-if="!available.length">没有可关联的方案</small>
      </div>
      <div class="line"><label><input type="checkbox" v-model="customFields"/>指定要覆盖并跟随的字段</label>
       <small v-if="!customFields">默认仅跟随内容一致的字段，保留各店差异。</small>
      </div>
      <div class="line" v-if="customFields"><label v-for="k in sectionsList" :key="k"><input type="checkbox" :value="k" v-model="selectedSections"/>{{sections[k]}}</label></div>
      <button class="primary apply" :disabled="!picked.length||(customFields&&!selectedSections.length)" @click="applyBatch">关联所选方案 · {{picked.length}}</button>
     </fieldset>
     <fieldset><legend>从模板新增店铺方案</legend>
      <div class="line"><select v-model="newShop" aria-label="新增方案的店铺"><option value="">选择店铺</option><option v-for="s in shops" :value="s.external_shop_id" :key="s.id">{{s.name}}</option></select>
       <button @click="addStore(active)" :disabled="!newShop">新增并设置</button></div>
      <small>同一家店可以使用多套方案。新增方案默认跟随本模板，不替换原方案。</small>
     </fieldset>
    </template>
    <template v-else>
    <p v-if="dictError" role="alert">{{dictError}}</p><small v-if="reading">正在核对店铺资料…</small>
    <fieldset><legend>基础资料</legend><button class="copy" v-if="plans" @click="copyBase('name')">复制商品名称</button>
     <div class="grid">
      <label>{{plans?'模板名称':'店铺商品名'}}<input v-model.trim="active.name" maxlength="120"/></label>
      <label v-if="!plans">关联刊登模板<select :value="active.plan||''" @change="changePlan(active,($event.target as HTMLSelectElement).value)"><option value="">独立维护</option><option v-for="p in doc.templates" :key="p.shop" :value="p.shop">{{p.name}}</option></select></label>
      <small v-else>在「适用店铺」中选择共享此模板的店铺。</small>
     </div>
     <template v-if="bound"><small>勾选的字段跟随「{{bound.name}}」。取消勾选后可在下方单独编辑，原值会保留。</small>
     <div class="line"><label v-for="k in sectionsList" :key="k"><input type="checkbox" :checked="inherited(k)" @change="toggle(k);($event.target as HTMLInputElement).checked=inherited(k)"/>{{sections[k]}}</label></div></template>
     <small>泰语标题在生成发布稿时根据商品和印花生成，可在稿内修改。</small>
    </fieldset>
    <fieldset v-if="!plans"><legend>本店绑定</legend><div class="grid">
     <label>发货仓库<select v-model="active.warehouse"><option value="">请选择仓库</option>
      <option v-if="active.warehouse&&!locations.some(w=>w.id===active?.warehouse)" disabled :value="active.warehouse">原仓库待核对</option>
      <option v-for="w in locations" :key="w.id" :value="w.id" :disabled="w.disabled">{{w.name}}</option></select></label>
     <label>品牌<select v-model="active.brand"><option value="0">无品牌</option><option v-for="b in brands" :key="b.id" :value="b.id">{{b.name}}</option></select></label>
    </div></fieldset>
    <fieldset v-if="!inherited('description')" class="description"><legend>商品描述</legend>
     <button class="copy" v-if="plans" @click="copyBase('description')">复制商品资料</button>

     <div :inert="inherited('description')">
      <DetailEditor ref="editor" embedded :key="schemeKey(active)+':'+editorVersion+':'+inherited('description')+':'+(active.plan||'')" :name="product.name" :materials="materials" :value="{description:active.description,layout:active.layout,omit_template_images:active.omit_template_images}" :chart="chartFor(active)" :saving="busy" @change="changeDescription"/>
     </div>
    </fieldset>
    <details v-if="!plans"><summary>妙手样板 · {{active.source?'已读取 '+active.source.count+' 个历史 SKU':'从本店读取'}} · 仅供参考</summary>
     <div class="line"><input v-model.trim="sampleId" placeholder="同店同款采集箱详情编号"/><button @click="sample" :disabled="reading||!sampleId">读取样板</button></div>
     <template v-if="active.source"><small>样板 {{active.source.detail}} · 历史货源价 / 售价 {{active.source.prices.join('，')}} · 历史库存 {{active.source.stocks.join('、')}}</small>
      <p>{{active.source.title}}</p><small>{{active.source.notes}}</small></template>
    </details>
    <fieldset v-if="!inherited('category')"><legend>类目与产品属性</legend>
     <button class="copy" v-if="plans" @click="copyBase('category')">复制商品资料</button>
     <div v-if="!plans&&Object.keys(recommendations).length" class="line"><small>本店同款历史类目</small>
      <button v-for="(name,id) in recommendations" :key="id" :disabled="String(id)===active.cid" @click="setCategory(String(id))">{{name}}</button>
     </div>
     <div class="category-row">
      <CategoryCascader :options="categories" :selected="category" :loading="loading" @select="setCategory"/>
      <button type="button" @click="$emit('reload')">刷新类目</button>
     </div>
     <p v-if="active.source?.review?.length" class="warn">原样板缺少有效 ID，未自动填入。请核对 {{active.source.review.join('、')}}</p>
     <div class="grid">
      <ProductAttribute v-for="a in meta" :key="active.shop+':'+a.attrId" :field="{...a,isCustomized:false}" :required="flag(a.isMandatory)" :ids="active.attributes[a.attrId]||[]" :custom="[]"
        @change="ids=>{if(active&&!inherited('category'))active.attributes[a.attrId]=ids}" @clear="active.attributes[a.attrId]=[]"/>
     </div>
    </fieldset>
    <fieldset><legend>图片与销售规格 · {{count}} SKU</legend>
     <button class="copy" v-if="plans" @click="copyBase('images','variants')">复制商品资料</button>
     <label>图片模板<select v-model="active.template" :disabled="inherited('images')"><option value="">请选择模板</option><option v-for="t in templates" :key="t.template_version_id" :value="t.template_version_id">{{t.name}} · v{{t.version_no}}</option></select></label>
     <label>尺码图<select v-model="active.chart" :disabled="inherited('images')"><option value="">沿用本款尺码图</option><option v-for="c in charts" :key="String(c.asset_id)" :value="String(c.asset_id)">{{c.file_name||'尺码图'}}</option></select></label>
     <div class="line"><b>颜色</b><label v-for="c in colors" :key="c"><input type="checkbox" v-model="active.colors" :value="c" :disabled="inherited('variants')"/>{{c}}</label></div>
     <div class="line"><b>尺码</b><label v-for="s in sizes" :key="s"><input type="checkbox" v-model="active.sizes" :value="s" :disabled="inherited('variants')"/>{{s}}</label></div>
     <template v-if="!plans">
      <small :class="{warn:resolution?.problem}">{{resolution?.problem||(resolution?.choice?'已匹配本店同款样板':mapping)}} · 创建前按本店类目复核规格和尺码图</small>
      <details v-if="sampleChoices.length&&!inherited('variants')">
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
       <button :disabled="!resolution?.choice||inherited('category')" @click="useAttributes">补齐空白产品属性</button>
      </div>
     </template>
    </fieldset>
    <fieldset v-if="!inherited('pricing')"><legend>价格与库存</legend><button class="copy" v-if="plans" @click="copyBase('pricing')">复制商品资料</button><div class="grid">
     <label>货源价格 · CNY<input v-model.trim="active.cost" inputmode="decimal"/></label>
     <label>货源价格 · THB（参考）<input v-model.trim="active.costTHB" inputmode="decimal" :placeholder="basePrices(product).costTHB||'选填'"/></label>
     <label>税前售价 · CNY（参考）<input v-model.trim="active.price" inputmode="decimal"/></label>
     <label>税前售价 · THB（入箱）<input v-model.trim="active.priceTHB" inputmode="decimal" :placeholder="basePrices(product).priceTHB?'沿用商品资料 '+basePrices(product).priceTHB:'可在发布稿补填'"/></label>
     <label>各 SKU 默认库存<input type="number" min="0" v-model.number="active.stock"/></label>
     <small v-if="active.stock===0" class="warn">默认库存为 0，请按实际可售量设置。</small>
    </div></fieldset>

    <fieldset v-if="!inherited('shipping')"><legend>物流资料</legend><button class="copy" v-if="plans" @click="copyBase('shipping')">复制商品资料</button><div class="grid">
     <label>重量（克）<input type="number" v-model.number="active.weight" min="1"/></label>
     <label>长（厘米）<input type="number" v-model.number="active.length" min="1"/></label>
     <label>宽（厘米）<input type="number" v-model.number="active.width" min="1"/></label>
     <label>高（厘米）<input type="number" v-model.number="active.height" min="1"/></label>
    </div><label class="check"><input type="checkbox" v-model="active.cod"/>货到付款</label></fieldset>
   </template>
   </template>
   <p v-else>新建刊登模板，或选择左侧独立方案开始配置。</p>
  </div>
 </div>
</section>
</template>
<style scoped>
.editor-head{min-height:36px;overflow-wrap:anywhere}
.views{border-bottom:1px solid var(--line);padding-bottom:10px}
.views button[aria-pressed=true]{background:var(--soft);color:var(--accent);border-color:var(--accent)}
button.danger{color:#ed8478}
.independent{padding:18px 8px 8px;color:var(--muted);font-weight:600}
.store-list{max-height:340px;overflow:auto;min-width:0}
.store-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.5fr) auto;align-items:center;gap:12px;border-bottom:1px solid var(--line);padding:10px 8px;overflow-wrap:anywhere}
.store-row:last-child{border-bottom:none}
.candidate{grid-template-columns:auto minmax(0,1.3fr) 1fr 1fr;cursor:pointer}
.candidate:hover,.candidate.selected{background:var(--soft)}
.apply{justify-self:end}
@container(max-width:810px){.store-row{grid-template-columns:minmax(0,1fr)}.candidate{grid-template-columns:auto minmax(0,1fr);gap:5px 10px}.candidate span{grid-column:2}.store-row input{grid-row:1 / 4}}
button.copy{justify-self:end;color:var(--accent)}.description>div{min-width:0}.description{grid-template-columns:minmax(0,1fr)}
.shop-products{padding:18px 0;min-width:0;container-type:inline-size}
.toolbar,.line,.entry,.toolbar h2,button,.line label,.check{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.toolbar h2{font-size:17px;margin:0 0 6px}.toolbar>div,.line>strong{margin-right:auto}
small{display:block;color:var(--muted);line-height:1.65;overflow-wrap:anywhere}
.work{display:grid;grid-template-columns:clamp(185px,20%,260px) minmax(0,1fr);gap:20px;margin-top:18px}
aside,.listing-editor,fieldset,label{display:grid;min-width:0;align-content:start;gap:10px}
.category-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:10px}
.category-row>button{min-height:37px;padding-block:6px;white-space:nowrap}
aside{position:sticky;top:12px;align-self:start;grid-template-columns:minmax(0,1fr)}
.directory{max-height:60vh;overflow:auto}.entry{flex-wrap:nowrap;border-bottom:1px solid var(--line);padding:4px 8px;border-radius:5px}
.entry button{display:grid;text-align:left;flex:1;gap:3px;border:0;background:none;overflow-wrap:anywhere;min-width:0;justify-items:start;justify-content:stretch}
.entry.on{background:var(--soft);color:var(--accent)}.entry.on button{color:var(--accent)}
fieldset,details{border:1px solid var(--line);border-radius:8px;padding:14px;margin:0}
legend{padding:0 7px;font-weight:600}summary{cursor:pointer}details[open] summary{margin-bottom:12px}
.new-scheme{min-width:0;padding:0;border-radius:6px}
.new-scheme>summary{display:flex;align-items:center;justify-content:center;gap:7px;min-height:40px;margin:0;padding:8px 10px;white-space:nowrap;border-radius:6px;list-style:none}
.new-scheme>summary svg{color:inherit;flex:none}
.new-scheme[open]>summary,.new-scheme>summary:hover{margin-bottom:0;background:var(--soft);color:var(--accent)}
.scheme-picker{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;padding:8px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
input:not([type=checkbox]),textarea,select{min-width:0;width:100%;border:1px solid var(--line);border-radius:5px;background:var(--cockpit-input);color:inherit;padding:9px}
.line select,.line input:not([type=checkbox]){width:auto;flex:1}.line label,.check{flex-direction:row}input[type=checkbox]{width:16px;height:16px;accent-color:var(--accent)}
button{padding:8px 11px;border-radius:6px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.primary{background:var(--accent);color:#0c1b18}.warn{color:#e4a74a}[role=alert]{color:#e16452}
:disabled{opacity:.65}button:disabled{cursor:default}
@container(max-width:740px){.grid,.work{grid-template-columns:minmax(0,1fr)}aside{position:static}.directory{max-height:190px}}
@container(max-width:440px){.category-row{grid-template-columns:minmax(0,1fr)}.category-row>button{justify-self:end}}
</style>
