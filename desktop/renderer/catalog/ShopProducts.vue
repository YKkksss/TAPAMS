<script setup lang="ts">
import {computed,onMounted,ref,watch} from 'vue'
import {Copy,RefreshCw,Save,Store} from '@lucide/vue'
import type {Shop,Result,MiaoshouCategoryAttribute} from '../model'
import type {ProductRecord} from './page'
import type {MiaoshouCategoryOption} from './category'
import {appliesTH,flag,normalizeAttributes,record,list,validShop,warehouses,options,type Option,type Data} from './tk'
import {copyFields,sections,sectionsList,shopCatalog,variantProblem,type Section,type ShopCatalog,type ShopProduct} from './shopProducts'
import CategoryCascader from './CategoryCascader.vue'
import ProductAttribute from './ProductAttribute.vue'

const props=defineProps<{product:ProductRecord;mode:'shops'|'plans';categories:MiaoshouCategoryOption[];loading:boolean}>()
defineEmits<{reload:[]}>()
const doc=ref<ShopCatalog>({revision:0,shops:[],templates:[]}),shops=ref<Shop[]>([])
const ready=ref(false),busy=ref(false),error=ref(''),message=ref(''),baseline=ref('')
const dirty=computed(()=>ready.value&&JSON.stringify(doc.value)!==baseline.value)
function canLeave(){
 if(busy.value)return false
 return !dirty.value||window.confirm('本款的店铺商品或刊登模板尚未保存，确认放弃修改并离开？')
}
defineExpose({canLeave})
const plans=computed(()=>props.mode==='plans')
const search=ref(''),current=ref(''),batch=ref<string[]>([]),bind=ref('')
const selectedSections=ref<Section[]>(['text','pricing','images'])
const templates=computed(()=>props.product.templates.filter(t=>!props.product.templates.some(n=>n.set_key===t.set_key&&n.version_no>t.version_no)))
const variants=computed(()=>props.product.variants.filter(v=>{
 const excluded=props.product.attributes.excluded_variants
 return !Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code)
}))
const charts=computed(()=>list(props.product.attributes.product_materials).filter(v=>v.kind==='size'&&v.asset_id))
const colors=computed(()=>[...new Set(variants.value.map(v=>v.color_code))])
const sizes=computed(()=>[...new Set(variants.value.map(v=>v.size_code))])
const rows=computed(()=>plans.value?doc.value.templates:doc.value.shops)
const active=computed(()=>rows.value.find(p=>p.shop===current.value))
const label=(id:string)=>shops.value.find(s=>s.external_shop_id===id)?.name||id
const visible=computed(()=>rows.value.filter(p=>[p.name,p.cid,label(p.shop)].join(' ').toLowerCase().includes(search.value.trim().toLowerCase())))
const unlinked=computed(()=>shops.value.filter(s=>!doc.value.shops.some(p=>p.shop===s.external_shop_id)))
const newShop=ref('')
const category=computed(()=>props.categories.find(c=>c.cid===active.value?.cid))
const warning=(p:ShopProduct)=>variantProblem(p,variants.value,templates.value)||(!p.warehouse&&!plans.value?'待选仓库':p.source?.review?.length?'样板待核对':'')
const count=computed(()=>variants.value.filter(v=>active.value?.colors.includes(v.color_code)&&active.value.sizes.includes(v.size_code)).length)
const inherited=(k:Section)=>!!active.value?.inherit?.includes(k)
const bound=computed(()=>doc.value.templates.find(t=>t.shop===active.value?.plan))
function attach(p:ShopProduct,id:string,keys:Section[]){
 const t=doc.value.templates.find(t=>t.shop===id)
 p.plan=t?.shop
 p.inherit=t?[...keys]:[]
 if(t)copyFields(p,t,keys)
}
function toggle(k:Section){
 const p=active.value
 if(!p||!bound.value)return
 if(inherited(k))p.inherit=p.inherit?.filter(v=>v!==k)
 else{copyFields(p,bound.value,[k]);p.inherit=[...(p.inherit||[]),k]}
}
function applyBatch(){
 if(!bind.value||!batch.value.length||!selectedSections.value.length)return
 if(!window.confirm('将所选字段改为跟随模板，影响 '+batch.value.length+' 家店。仓库、品牌及已有发布稿保持不变。保存后生效。'))return
 for(const p of doc.value.shops)if(batch.value.includes(p.shop))attach(p,bind.value,selectedSections.value)
 batch.value=[]
}
function follow(){
 for(const p of doc.value.shops)if(p.plan)attach(p,p.plan,p.inherit||[])
}
function focusFirst(){
 search.value='';current.value=rows.value[0]?.shop||'';batch.value=[]
}
watch(plans,()=>{follow();focusFirst()})
function create(from?:ShopProduct){
 const asPlan=plans.value||!!from
 const id=asPlan?crypto.randomUUID():newShop.value
 if(!id)return
 const base=props.product
 const p:ShopProduct={shop:id,name:asPlan?base.name+' · 模板 '+(doc.value.templates.length+1):label(id)+' · '+base.name,
  chart:'',title:'',description:String(record(base.attributes.product_detail).description||''),template:templates.value[0]?.template_version_id||'',
  cid:base.category_id==='pending'?'':base.category_id,attributes:{},colors:[...colors.value],sizes:[...sizes.value],
  warehouse:'',brand:asPlan?'':'0',cod:false,cost:String(base.logistics.originPrice||''),price:String(Number(base.price)||''),stock:0,
  weight:base.weight_g,length:Number(base.logistics.packageLength||0),width:Number(base.logistics.packageWidth||0),height:Number(base.logistics.packageHeight||0)}
 if(from)copyFields(p,from,sectionsList)
 if(asPlan)doc.value.templates.push(p)
 else doc.value.shops.push(p)
 if(!from){current.value=id;search.value=''}
 else message.value='已复制通用字段，可在「刊登模板」编辑后保存。'
 newShop.value=''
}
async function load(){
 if(dirty.value&&!window.confirm('放弃本款未保存的店铺与模板修改？'))return
 busy.value=true;error.value=message.value=''
 try{
  const [data,r]=await Promise.all([shopCatalog(props.product.id),window.pod.shops('list')])
  if(!r.ok||!Array.isArray(r.value))throw Error('店铺列表读取失败')
  shops.value=(r.value as Shop[]).filter(validShop)
  doc.value=data;baseline.value=JSON.stringify(data);ready.value=true;focusFirst()
 }catch(e){error.value=String(e)}finally{busy.value=false}
}
onMounted(load)
async function save(){
 follow()
 const invalid=[...doc.value.shops,...doc.value.templates].find(p=>!p.name.trim()||!p.title.trim()||!p.description.trim()||!/^\d+$/.test(p.cid)||!p.template||!p.colors.length||!p.sizes.length||
  ![p.price,p.cost].every(v=>/^\d{1,8}(\.\d{1,2})?$/.test(v)&&Number(v)>0)||!Number.isInteger(p.stock)||p.stock<0||p.stock>99999999||
  [p.weight,p.length,p.width,p.height].some(v=>!Number.isInteger(v)||v<=0)||(!p.warehouse&&doc.value.shops.includes(p)))
 if(invalid){error.value=invalid.name+' 请补全名称、文案、类目、模板、规格、价格、库存和物流资料';return}
 busy.value=true;error.value=message.value=''
 try{
  doc.value=await shopCatalog(props.product.id,doc.value)
  baseline.value=JSON.stringify(doc.value)
  message.value='已保存 v'+doc.value.revision+'，仅用于后续生成的店铺子稿。'
 }catch(e){error.value=String(e)+' 本地修改已保留。'}finally{busy.value=false}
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
 meta.value=[];brands.value=[];locations.value=[];dictError.value=mapping.value=''
 reading.value=false
 if(!p)return
 const shop_ids=plans.value?[]:[p.shop]
 reading.value=true
 try{
  if(/^\d+$/.test(p.cid)){
   const x=data(await window.pod.miaoshouCategoryMetadata({site:'TH',cid:Number(p.cid),shop_ids,refresh,...(plans.value?{}:{style_code:props.product.style_code})}))
   if(run!==seq)return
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
watch(()=>[active.value?.shop,active.value?.cid],()=>{sampleId.value='';void dictionaries()})
function setCategory(cid:string){
 const p=active.value
 if(!p||p.cid===cid||inherited('category'))return
 if(Object.keys(p.attributes).length&&!window.confirm('切换类目会清空原类目属性并重新匹配本店规格，继续吗？'))return
 p.cid=cid;p.attributes={}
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
  <div><h2><Store :size="17"/> {{plans?'刊登模板':'店铺商品'}} · {{product.style_code}}</h2>
   <small>{{plans?'可按字段共享，品牌与仓库始终按店维护。':'各店独立保存，生成发布稿时按版本取用。'}} {{doc.shops.length}} 家已配置 · v{{doc.revision}} {{dirty?' · 未保存':''}}</small></div>
  <button :disabled="busy" @click="load" title="重新读取已保存资料"><RefreshCw :size="15"/> 重新读取</button>
  <button class="primary" :disabled="busy||!dirty||reading" @click="save"><Save :size="15"/> 保存本款配置</button>
 </header>
 <p v-if="error" role="alert">{{error}}</p><p v-else-if="message" role="status">{{message}}</p>
 <div v-if="ready" class="work" :inert="busy">
  <aside>
   <input type="search" placeholder="搜索名称或类目" v-model="search"/>
   <button v-if="plans" @click="create()">＋ 新建刊登模板</button>
   <template v-else>
    <div v-if="unlinked.length" class="line"><select v-model="newShop"><option value="">未配置店铺</option><option v-for="s in unlinked" :value="s.external_shop_id" :key="s.id">{{s.name}}</option></select><button @click="create()" :disabled="!newShop">新增</button></div>
    <div class="line"><button @click="batch=batch.length?[]:visible.map(p=>p.shop)">{{batch.length?'清空':'全选当前'}}</button><small>已选 {{batch.length}}</small></div>
   </template>
   <div class="directory">
    <div v-for="p in visible" :key="p.shop" class="entry" :class="{on:current===p.shop}">
     <input v-if="!plans" type="checkbox" :aria-label="'批量选择 '+label(p.shop)" v-model="batch" :value="p.shop"/>
     <button @click="current=p.shop"><b>{{plans?p.name:label(p.shop)}}</b><small>{{p.cid||'未选类目'}} · {{p.colors.length}} 色 {{p.sizes.length}} 码</small>
     <small v-if="warning(p)" class="warn">{{warning(p)}}</small></button>
    </div>
    <small v-if="!rows.length">{{plans?'可在店铺商品中将现有资料另存为模板。':'请选择店铺并新增本款配置。'}}</small>
   </div>
  </aside>
  <div class="listing-editor">
   <fieldset v-if="batch.length&&!plans"><legend>批量关联 · {{batch.length}} 家</legend>
    <div class="line"><select v-model="bind"><option value="">选择刊登模板</option><option v-for="t in doc.templates" :key="t.shop" :value="t.shop">{{t.name}}</option></select><button @click="applyBatch" :disabled="!bind||!selectedSections.length">应用所选字段</button></div>
    <div class="line"><label v-for="k in sectionsList" :key="k"><input type="checkbox" :value="k" v-model="selectedSections"/>{{sections[k]}}</label></div>
    <small>未勾选的字段保留当前值并独立维护。跨类目请谨慎选择类目与属性。</small>
   </fieldset>
   <template v-if="active">
    <div class="line"><strong>{{plans?active.name:label(active.shop)}}</strong>
     <span>{{category?.name||active.cid}} · {{count}} SKU</span>
     <button v-if="!plans" @click="create(active)"><Copy :size="14"/> 另存为模板</button>
     <button :disabled="reading" @click="dictionaries(true)">刷新妙手资料</button>
    </div>
    <p v-if="dictError" role="alert">{{dictError}}</p><small v-if="reading">正在核对店铺资料…</small>
    <fieldset><legend>基础资料</legend>
     <div class="grid">
      <label>{{plans?'模板名称':'店铺商品名'}}<input v-model.trim="active.name" maxlength="120"/></label>
      <label v-if="!plans">关联刊登模板<select :value="active.plan||''" @change="attach(active,($event.target as HTMLSelectElement).value,[])"><option value="">独立维护</option><option v-for="p in doc.templates" :key="p.shop" :value="p.shop">{{p.name}}</option></select></label>
      <small v-else>{{doc.shops.filter(s=>s.plan===active?.shop).length}} 家店关联本模板</small>
     </div>
     <template v-if="bound"><small>勾选后跟随「{{bound.name}}」，取消后保留当前值供本店编辑。</small>
     <div class="line"><label v-for="k in sectionsList" :key="k"><input type="checkbox" :checked="inherited(k)" @change="toggle(k)"/>{{sections[k]}}</label></div></template>
     <label>泰语标题 · 用 {print_code} 插入印花编号<input v-model.trim="active.title" :disabled="inherited('text')" maxlength="255"/></label>
     <label>泰语描述<textarea v-model.trim="active.description" rows="3" maxlength="10000" :disabled="inherited('text')"></textarea></label>
    </fieldset>
    <details v-if="!plans"><summary>妙手样板 · {{active.source?'已读取 '+active.source.count+' 个历史 SKU':'从本店读取'}} · 仅供参考</summary>
     <div class="line"><input v-model.trim="sampleId" placeholder="同店同款采集箱详情编号"/><button @click="sample" :disabled="reading||!sampleId">读取样板</button></div>
     <template v-if="active.source"><small>样板 {{active.source.detail}} · 历史货源价 / 售价 {{active.source.prices.join('，')}} · 历史库存 {{active.source.stocks.join('、')}}</small>
      <p>{{active.source.title}}</p><small>{{active.source.notes}}</small></template>
    </details>
    <fieldset :disabled="inherited('category')"><legend>类目与产品属性</legend>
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
     <label>图片模板<select v-model="active.template" :disabled="inherited('images')"><option value="">请选择模板</option><option v-for="t in templates" :key="t.template_version_id" :value="t.template_version_id">{{t.name}} · v{{t.version_no}}</option></select></label>
     <label>尺码图<select v-model="active.chart" :disabled="inherited('images')"><option value="">沿用本款尺码图</option><option v-for="c in charts" :key="String(c.asset_id)" :value="String(c.asset_id)">{{c.file_name||'尺码图'}}</option></select></label>
     <div class="line"><b>颜色</b><label v-for="c in colors" :key="c"><input type="checkbox" v-model="active.colors" :value="c" :disabled="inherited('variants')"/>{{c}}</label></div>
     <div class="line"><b>尺码</b><label v-for="s in sizes" :key="s"><input type="checkbox" v-model="active.sizes" :value="s" :disabled="inherited('variants')"/>{{s}}</label></div>
     <small v-if="!plans">{{mapping}} · 创建前按本店类目复核规格和尺码图</small>
    </fieldset>
    <fieldset :disabled="inherited('pricing')"><legend>价格与库存</legend><div class="grid">
     <label>货源价格 · CNY<input v-model.trim="active.cost" inputmode="decimal"/></label>
     <label>税前售价 · CNY<input v-model.trim="active.price" inputmode="decimal"/></label>
     <label>各 SKU 默认库存<input type="number" min="0" v-model.number="active.stock"/></label>
     <small v-if="active.stock===0" class="warn">默认库存为 0，请按实际可售量设置。</small>
    </div></fieldset>
    <fieldset v-if="!plans"><legend>本店绑定</legend><div class="grid">
     <label>发货仓库<select v-model="active.warehouse"><option value="">请选择仓库</option>
      <option v-if="active.warehouse&&!locations.some(w=>w.id===active?.warehouse)" disabled :value="active.warehouse">原仓库待核对</option>
      <option v-for="w in locations" :key="w.id" :value="w.id" :disabled="w.disabled">{{w.name}}</option></select></label>
     <label>品牌<select v-model="active.brand"><option value="0">无品牌</option><option v-for="b in brands" :key="b.id" :value="b.id">{{b.name}}</option></select></label>
    </div></fieldset>
    <fieldset :disabled="inherited('shipping')"><legend>物流资料</legend><div class="grid">
     <label>重量（克）<input type="number" v-model.number="active.weight" min="1"/></label>
     <label>长（厘米）<input type="number" v-model.number="active.length" min="1"/></label>
     <label>宽（厘米）<input type="number" v-model.number="active.width" min="1"/></label>
     <label>高（厘米）<input type="number" v-model.number="active.height" min="1"/></label>
    </div><label class="check"><input type="checkbox" v-model="active.cod"/>货到付款</label></fieldset>
   </template>
   <p v-else>选择左侧记录进行编辑。相同资料可通过刊登模板复用，各店仍独立核对授权和销售规格。</p>
  </div>
 </div>
</section>
</template>
<style scoped>
.shop-products{padding:18px 0;min-width:0;container-type:inline-size}
.toolbar,.line,.entry,.toolbar h2,button,.line label,.check{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.toolbar h2{font-size:17px;margin:0 0 6px}.toolbar>div,.line>strong{margin-right:auto}
small{display:block;color:var(--muted);line-height:1.65;overflow-wrap:anywhere}
.work{display:grid;grid-template-columns:clamp(185px,20%,260px) minmax(0,1fr);gap:20px;margin-top:18px}
aside,.listing-editor,fieldset,label{display:grid;min-width:0;align-content:start;gap:10px}
.category-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:10px}
.category-row>button{min-height:37px;padding-block:6px;white-space:nowrap}
aside{position:sticky;top:12px;align-self:start}
.directory{max-height:60vh;overflow:auto}.entry{flex-wrap:nowrap;border-bottom:1px solid var(--line);padding:4px 8px;border-radius:5px}
.entry button{display:grid;text-align:left;flex:1;gap:3px;border:0;background:none;overflow-wrap:anywhere;min-width:0;justify-items:start}
.entry.on{background:var(--soft);color:var(--accent)}.entry.on button{color:var(--accent)}
fieldset,details{border:1px solid var(--line);border-radius:8px;padding:14px;margin:0}
legend{padding:0 7px;font-weight:600}summary{cursor:pointer}details[open] summary{margin-bottom:12px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
input:not([type=checkbox]),textarea,select{min-width:0;width:100%;border:1px solid var(--line);border-radius:5px;background:var(--cockpit-input);color:inherit;padding:9px}
.line select,.line input:not([type=checkbox]){width:auto;flex:1}.line label,.check{flex-direction:row}input[type=checkbox]{width:16px;height:16px;accent-color:var(--accent)}
button{padding:8px 11px;border-radius:6px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.primary{background:var(--accent);color:#0c1b18}.warn{color:#e4a74a}[role=alert]{color:#e16452}
:disabled{opacity:.65}button:disabled{cursor:default}
@container(max-width:740px){.grid,.work{grid-template-columns:minmax(0,1fr)}aside{position:static}.directory{max-height:190px}}
@container(max-width:440px){.category-row{grid-template-columns:minmax(0,1fr)}.category-row>button{justify-self:end}}
</style>
