<script setup lang="ts">
import {computed,onMounted,ref,watch} from 'vue'
import {Layers,Download,RefreshCw,Image,RotateCcw,Send,Search,Store,CheckSquare} from '@lucide/vue'
import AssetPreview from './AssetPreview.vue'
import type {Design,Profile,Publication,Shop} from './model'
type Variant={color_code:string;color_label:string;size_code:string;garment_code:string}
type Style={id:string;style_version_id:string;name:string;style_code:string;variants:Variant[];attributes?:Record<string,unknown>;logistics?:Record<string,unknown>}
type Template={name:string;template_version_id:string;version_no:number;slots:{base_asset_id:string;color_code?:string;kind?:string;processing?:'print'|'original'|'pending';side?:string}[]}
type ProductDetail={title:string;description:string;asset_ids:string[]}
type SizeChart={rows:{size:string;chest:string;length:string}[]}
type Draft={id:string;style_version_id:string;template_version_id:string;version_id:string;colors:string[];print_code:string;title_th:string;description_th:string;product_detail?:ProductDetail;size_chart?:SizeChart;base:{name:string;template_name:string;template_version:number;style:{price:number;currency:string;weight_g:number}};images:{asset_id:string;kind:string;color_code:string;transform:{side:string;fallback?:boolean;adjustment?:Edit['adjust']}}[];skus:{sku:string}[]}
type Edit={title:string;description:string;adjust:{original:boolean;scale:number;x:number;y:number}}
type Pair=Edit&{template:string;design:string;key:string;name:string;code:string}
const props=defineProps<{profile:Profile;initial:string[]}>()
const emit=defineEmits<{consumed:[]}>()
const history=ref(false),busy=ref(false),notice=ref(''),error=ref('')
const products=ref<Style[]>([]),styleID=ref(''),templates=ref<Template[]>([]),prints=ref<Design[]>([]),drafts=ref<Draft[]>([])
const shops=ref<Shop[]>([]),publicationRows=ref<Publication[]>([]),publishDrafts=ref<Draft[]>([]),selectedDraftIDs=ref<string[]>([]),shopSearch=ref(''),selectedShops=ref<string[]>([]),publishing=ref(false)
const search=ref(''),draftFilter=ref<'all'|'unpublished'|'failed'|'pending'|'completed'>('all')
const draftPublications=(draft:Draft)=>publicationRows.value.filter(row=>row.product_id===draft.id)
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
 const visible=shops.value.filter(shop=>shop.enabled&&!shop.removed&&(!keyword||[shop.name,shop.platform,shop.site,shop.external_shop_id].some(v=>v.toLowerCase().includes(keyword))))
 const groups=new Map<string,Shop[]>()
 for(const shop of visible){const key=platformLabel(shop.platform);(groups.get(key)||groups.set(key,[]).get(key)!).push(shop)}
 return [...groups.entries()]
})
const colors=ref<string[]>([]),art=ref([...props.initial]),sets=ref<string[]>([]),omit=ref<string[]>([])
const focus=ref(''),edits=ref<Record<string,Edit>>({}),color=ref(''),side=ref<'front'|'back'>('front')
const preview=ref<{url:string;original:boolean;count:number;fallback:boolean}>()
const product=computed(()=>products.value.find(p=>p.id===styleID.value))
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
const shopChecks=computed(()=>selectedShops.value.map(id=>{
 const shop=shops.value.find(item=>item.id===id)
 return {shop,ready:Boolean(shop&&shop.enabled&&!shop.removed&&shop.auth_state==='active')}
}))
const shopsReady=computed(()=>shopChecks.value.length>0&&shopChecks.value.every(item=>item.ready))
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
 adjust:{original:true,scale:100,x:0,y:0}})}
})))
const included=computed(()=>pairs.value.filter(p=>!omit.value.includes(p.key)))
const item=computed(()=>pairs.value.find(p=>p.key===focus.value)||pairs.value[0])
const edit=computed(()=>item.value?edits.value[item.value.key]:undefined)
const sides=computed(()=>prints.value.find(d=>d.version_id===item.value?.design)?.faces.map(f=>f.side)||[])
watch(item,v=>{
 if(v&&!edits.value[v.key])edits.value[v.key]={title:v.title,description:v.description,adjust:v.adjust}
 if(!sides.value.includes(side.value))side.value=sides.value[0]||'front'
})
let seq=0
watch([item,color,side,colors,()=>edit.value?.adjust],()=>{preview.value=undefined;seq++},{deep:true})
watch(colors,()=>{if(!colors.value.includes(color.value))color.value=colors.value[0]||''},{deep:true})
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
async function choose(){
 templates.value=[];sets.value=[];omit.value=[];edits.value={};colors.value=shades.value.map(s=>s[0])
 if(!styleID.value)return
 const r=await window.pod.catalog('listTemplates',{id:styleID.value})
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
  return
 }
 const r=await window.pod.catalog('listStyles',{})
 if(!r.ok||!Array.isArray(r.value))throw Error('无法读取基础商品')
 products.value=r.value as Style[]
 const a=await window.pod.source<Design[]>('designs',{state:'approved'})
 if(!a.ok)throw Error('无法读取印花')
 prints.value=a.value.filter(p=>p.state==='approved'&&p.print_code&&p.review_decision==='approve')
 const valid=art.value.filter(id=>prints.value.some(p=>p.version_id===id))
 if(valid.length!==art.value.length)notice.value='部分印花已不可用，已从选择中移除。'
 art.value=valid
 if(!product.value)styleID.value=products.value[0]?.id||''
 await choose()
}
function toggleDraftSelection(id:string){selectedDraftIDs.value=selectedDraftIDs.value.includes(id)?selectedDraftIDs.value.filter(item=>item!==id):[...selectedDraftIDs.value,id]}
function openPublish(rows:Draft[]|Draft){publishDrafts.value=Array.isArray(rows)?rows:[rows];selectedShops.value=[];shopSearch.value=''}
function openSelectedPublish(){openPublish(drafts.value.filter(d=>selectedDraftIDs.value.includes(d.id)))}
function toggleGroup(rows:Shop[]){
 const ids=rows.map(row=>row.id), all=ids.every(id=>selectedShops.value.includes(id))
 selectedShops.value=all?selectedShops.value.filter(id=>!ids.includes(id)):[...new Set([...selectedShops.value,...ids])]
}
async function createPublicationMatrix(){
 const rows=publishDrafts.value
 if(!rows.length||!selectedShops.value.length){error.value='请至少选择一份发布稿和一家可用店铺。';return}
  if(!publishReady.value){error.value='发布稿资料不完整，请先补齐标题、描述、商品图片、详情描述、尺码表和 SKU。';return}
 if(!shopsReady.value){error.value='存在未启用、已移除或未授权的目标店铺，请先修复店铺状态。';return}
 publishing.value=true;error.value=''
 try{
  let total=0;let reused=0
  for(const draft of rows){
   const reply=await window.pod.publications('matrix',{draft_id:draft.id,shop_ids:selectedShops.value,simulation:true})
   if(!reply.ok)throw Error(`稿件 ${draft.id.slice(0,8)} 投店任务创建失败，请刷新店铺状态后重试。`)
   const value=reply.value as {count:number;reused:boolean};total+=value.count;if(value.reused)reused+=value.count
  }
  notice.value=reused?`已处理 ${total} 条模拟投店任务，其中 ${reused} 条已存在。`:`已创建 ${total} 条模拟投店任务，可在任务中心查看进度。`
  const submitted=new Set(rows.map(d=>d.id));selectedDraftIDs.value=selectedDraftIDs.value.filter(id=>!submitted.has(id));publishDrafts.value=[];selectedShops.value=[]
 }catch(e){error.value=e instanceof Error?e.message:'投店任务创建失败'}finally{publishing.value=false}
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
  const output=await api<{error?:string;missing?:string[];url:string;count:number;original:boolean;fallback:boolean}>(check?'preview':'create',{style:styleID.value,version:product.value?.style_version_id,pairs:rows,colors:colors.value,adjust:rows[0].adjust,color:color.value,side:side.value,product_detail:product.value?.attributes?.product_detail,size_chart:product.value?.attributes?.size_chart})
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
 edits.value[key]={title:d.title_th,description:d.description_th,adjust:{original:true,x:0,y:0,scale:100,...d.images[0].transform.adjustment}}
 art.value=[d.version_id];sets.value=[d.template_version_id];colors.value=[...d.colors];focus.value=key
 history.value=false
 notice.value='已载入原稿参数，再次生成将保留原稿并创建新稿。'
}
</script>
<template>
<section class="compose">
 <nav><button :aria-pressed="!history" :disabled="busy" @click="switchTab(false)"><Layers :size="16"/>组合贴图</button><button :aria-pressed="history" :disabled="busy" @click="switchTab(true)">独立发布稿</button>
 <a v-if="active.length" href="#/inbox">任务中心 · {{active.filter(j=>j.state==='saved').length}} / {{active.length}}</a>
 <button title="刷新" :disabled="busy" @click="run(load)"><RefreshCw :size="16"/></button></nav>
 <p v-if="notice" role="status">{{notice}}</p><p v-if="error" role="alert">{{error}}</p>
 <template v-if="!history">
 <div class="bar"><b>基础商品</b><select :disabled="busy" v-model="styleID" @change="run(choose)"><option v-for="p in products" :key="p.id" :value="p.id">{{p.style_code}} · {{p.name}}</option></select>
 <small>{{colors.length}} 色 · {{variants.length}} 个基础 SKU</small></div>
 <div class="bar"><button @click="colors=colors.length?[]:shades.map(c=>c[0])">{{colors.length?'清空颜色':'全部颜色'}}</button><label v-for="[code,label] in shades" :key="code"><input type="checkbox" v-model="colors" :value="code">{{label||code}}</label></div>
 <div class="layout"><div>
 <div class="bar"><b>已审核印花</b><button @click="art=art.length?[]:prints.map(p=>p.version_id)">{{art.length?'清空':'全选'}}</button></div>
 <p v-if="!prints.length&&!busy">暂无已通过且已编号的印花 · <a href="#/prints">印花中心</a></p>
 <div class="tiles"><label v-for="p in prints" :key="p.version_id"><AssetPreview v-if="p.faces[0]" :id="p.faces[0].art_asset_id" alt="印花"/><span><input type="checkbox" :value="p.version_id" v-model="art">{{p.print_code}}</span></label></div>
 <div class="bar"><b>模板套系</b><button @click="sets=sets.length?[]:templates.map(t=>t.template_version_id)">{{sets.length?'清空':'全选'}}</button></div>
 <p v-if="!templates.length&&!busy">暂无匹配模板</p>
 <div class="tiles"><label v-for="t in templates" :key="t.template_version_id"><AssetPreview v-if="t.slots[0]" :id="t.slots[0].base_asset_id" alt="光版"/><span><input type="checkbox" v-model="sets" :value="t.template_version_id">{{t.name}} v{{t.version_no}}</span></label></div>
 <div class="bar"><b>发布组合 {{included.length}} / {{pairs.length}}</b><button @click="omit=omit.length?[]:pairs.map(p=>p.key)">{{omit.length?'全选':'清空'}}</button></div>
 <div class="list"><div class="bar" v-for="p in pairs" :key="p.key"><input type="checkbox" :checked="!omit.includes(p.key)" :aria-label="'选择 '+p.code+' '+p.name" @change="omit=omit.includes(p.key)?omit.filter(k=>k!==p.key):[...omit,p.key]"><button :aria-pressed="item?.key===p.key" @click="focus=p.key">{{p.code}} × {{p.name}}</button></div></div>
 <p v-if="included.length>100">单批最多 100 份</p>
 <button class="primary" :disabled="busy||!included.length||!variants.length||included.length>100" @click="submit(false)">生成 {{included.length}} 份发布稿</button>
 </div>
 <div v-if="item&&edit" class="editor">
 <div class="bar"><b>{{item.code}} · {{item.name}}</b><select v-model="color"><option v-for="c in colors" :key="c">{{c}}</option></select><select v-model="side"><option v-for="s in sides" :key="s" :value="s">{{s==='front'?'正面':'背面'}}</option></select></div>
 <div class="preview"><img v-if="preview" :src="preview.url" alt="贴图效果"><Image v-else :size="32"/></div>
 <small v-if="preview">{{preview.original?'原印花位置':'模板区域'}} · 共 {{preview.count}} 张{{preview.fallback?' · 部分图位复用光版':''}}</small>
 <div class="bar"><label><input type="checkbox" v-model="edit.adjust.original">沿用原图位置</label><button title="重置" @click="edit.adjust={original:true,x:0,y:0,scale:100}"><RotateCcw :size="16"/></button><button :disabled="busy||!colors.length" @click="submit(true)">预览合成</button></div>
 <label>水平 {{edit.adjust.x}}%<input type="range" min="-50" max="50" v-model.number="edit.adjust.x"></label>
 <label>垂直 {{edit.adjust.y}}%<input type="range" min="-50" max="50" v-model.number="edit.adjust.y"></label>
 <label>大小 {{edit.adjust.scale}}%<input type="range" min="10" max="200" v-model.number="edit.adjust.scale"></label>
 <label>泰语标题<input maxlength="250" v-model="edit.title"></label>
 <label>商品描述<textarea v-model="edit.description" rows="3" maxlength="1500"/></label>
 <details><summary>生产 SKU · {{variants.length}}</summary><p v-for="v in variants" :key="v.garment_code">{{v.garment_code}}+@{{item.code}}</p></details>
 </div><div v-else class="preview">尚未选择组合</div></div>
 </template>
 <template v-else>
 <div class="bar"><input type="search" v-model="search" placeholder="完整 SKU、印花编号、商品、店铺或稿号" aria-label="查找发布稿" size="34"><select v-model="draftFilter" aria-label="发布稿结果筛选"><option value="all">全部结果</option><option value="unpublished">未投店</option><option value="pending">进行中</option><option value="failed">失败或待核实</option><option value="completed">已完成</option></select><small>{{matches.length}} 份 · 已选 {{selectedDraftIDs.length}} 份</small><button :disabled="busy||!selectedDraftIDs.length" @click="openSelectedPublish"><Store :size="16"/>批量选择店铺</button><a href="#/inbox">打开任务中心</a></div>
 <p v-if="!matches.length&&!busy">{{search?'没有匹配的发布稿':'暂无发布稿'}}</p>
 <details v-for="d in matches" :key="d.id" class="draft">
 <summary>{{d.base.name}} · {{d.print_code}} · {{d.base.template_name}} v{{d.base.template_version}} · 稿号 {{d.id.slice(0,8)}} · {{d.skus.length}} SKU</summary>
 <div class="bar"><label class="draft-pick"><input type="checkbox" :checked="selectedDraftIDs.includes(d.id)" @change="toggleDraftSelection(d.id)"/>加入批量投店</label><b>{{d.title_th}}</b><button :disabled="busy" @click="run(()=>revise(d))"><Layers :size="16"/>微调另存</button><button :disabled="busy" @click="run(()=>download(d.id))"><Download :size="16"/>导出资料包</button><button class="primary" :disabled="busy||publishing" @click="openPublish(d)"><Send :size="16"/>选择店铺并投递</button></div>
 <p>{{d.description_th}}</p><small>{{d.base.style.price}} {{d.base.style.currency}} · {{d.base.style.weight_g}} g</small>
 <div class="draft-meta"><span>详情：{{d.product_detail?.title||'未维护'}}</span><span>尺码：{{d.size_chart?.rows?.length||0}} 行</span><span>投店：{{draftPublications(d).length?`${draftPublications(d).filter(row=>row.state==='published').length}/${draftPublications(d).length} 已完成`:'未投店'}}</span></div>
 <div class="draft-meta"><span>详情：{{d.product_detail?.title||'未维护'}}</span><span>尺码：{{d.size_chart?.rows?.length||0}} 行</span></div>
 <div class="tiles"><div v-for="img in d.images" :key="img.asset_id"><AssetPreview :id="img.asset_id" alt="发布图片"/>{{img.kind==='main'?'主图':img.kind==='detail'?'详情':'SKU'}} {{img.color_code}} {{img.transform.side==='front'?'正面':'背面'}}{{img.transform.fallback?' · 复用':''}}</div></div>
 <p>{{d.skus.map(s=>s.sku).join(' · ')}}</p></details>
 <div v-if="publishDrafts.length" class="publish-panel">
  <div class="bar"><div><b><Store :size="16"/>投店矩阵</b><small>{{publishDrafts.length}} 份发布稿 · {{selectedShops.length}} 家店铺</small></div><button title="关闭" aria-label="关闭投店面板" @click="publishDrafts=[]">×</button></div>
  <div class="preflight-list"><strong>提交前检查</strong><div v-for="check in publishChecks" :key="check.draft.id" class="preflight-row"><span>{{check.draft.base.name}} · {{check.draft.print_code}} · {{check.draft.id.slice(0,8)}}</span><span :class="check.ready?'ready':'blocked'">{{check.message}}</span></div></div>
  <div class="bar"><label class="search"><Search :size="16"/><input v-model="shopSearch" type="search" placeholder="搜索店铺、平台或站点" aria-label="搜索店铺"/></label><button @click="selectedShops=shops.filter(s=>s.enabled&&!s.removed).map(s=>s.id)"><CheckSquare :size="16"/>全选可用店铺</button><small>已选 {{selectedShops.length}} 家</small></div>
  <div v-if="!shopGroups.length" class="empty-shops">暂无可投递店铺，请先在店铺库同步或启用店铺。</div>
  <div v-for="[platform,rows] in shopGroups" :key="platform" class="shop-group">
   <div class="bar"><b>{{platform}}</b><small>{{rows.length}} 家</small><button @click="toggleGroup(rows)">{{rows.every(s=>selectedShops.includes(s.id))?'取消全选':'全选本平台'}}</button></div>
   <label v-for="shop in rows" :key="shop.id" class="shop-choice"><input v-model="selectedShops" type="checkbox" :value="shop.id"/><span>{{shop.name}}</span><small>{{platform}} · {{shop.site}}</small></label>
  </div>
  <div v-if="selectedShops.length" class="preflight-list"><strong>店铺预检</strong><div v-for="check in shopChecks" :key="check.shop?.id || 'missing'" class="preflight-row"><span>{{check.shop?.name || '未知店铺'}}</span><span :class="check.ready?'ready':'blocked'">{{check.ready?'已启用且授权有效':check.shop?.removed?'已移除':check.shop?.auth_state!=='active'?'未授权或授权过期':'未启用'}}</span></div></div>
  <div class="publish-footer"><b>已选 {{selectedShops.length }} 家店铺 · {{publishDrafts.length}} 份稿</b><div class="publish-actions"><button class="primary" :disabled="publishing||!selectedShops.length||!publishReady||!shopsReady" @click="createPublicationMatrix"><Send :size="16"/>创建内部模拟任务 {{publishDrafts.length*selectedShops.length}}</button></div></div>
  <p class="muted">当前阶段只创建工作台内部模拟任务，不调用妙手采集箱、不调用商品发布接口。</p>
 </div>
 </template>
</section>
</template>
<style scoped>
.compose{font-size:13px;overflow-wrap:anywhere}
nav,.bar,label{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
nav,.bar{padding:10px 0}
nav,.draft{border-bottom:1px solid var(--line)}
nav button:last-child{margin-left:auto}
button{padding:8px 10px}
button[aria-pressed=true],a{color:var(--accent);background:var(--cockpit-input)}
input,select,textarea{accent-color:var(--accent);min-width:0;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px;padding:8px;font:inherit}
.layout{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(320px,1fr);gap:24px}
.editor{border-left:1px solid var(--line);padding-left:20px;min-width:0}
.editor>label{margin:12px 0}
.editor input:not([type=checkbox]),textarea{flex:1}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(116px,1fr));gap:12px;overflow:auto;max-height:310px}
.tiles label,.tiles>div{align-content:start;display:grid;gap:6px;cursor:pointer}
.tiles label:has(:checked){color:var(--accent)}
.list{max-height:300px;overflow:auto;margin-bottom:12px}
.list .bar{padding:2px 0}
.preview{display:grid;place-items:center;background:var(--cockpit-input);color:var(--muted);min-height:230px;border-radius:6px}
.preview img{width:100%;max-height:360px;object-fit:contain}
summary{cursor:pointer;display:block;padding:12px 0}
.publish-panel{margin:18px 0;padding:18px;border:1px solid var(--line);background:var(--cockpit-input);border-radius:8px}
.publish-panel .bar>div{display:grid;gap:4px}.publish-panel .bar>div b{display:flex;align-items:center;gap:8px}.publish-panel .bar>button:last-child{margin-left:auto}
.publish-panel .muted,.publish-panel small,.empty-shops{color:var(--muted)}
.draft-meta{display:flex;gap:14px;flex-wrap:wrap;color:var(--muted);font-size:12px;margin:6px 0}
.search{display:flex;align-items:center;gap:6px;flex:1;min-width:220px}.search input{flex:1}
.shop-group{border-top:1px solid var(--line);padding:10px 0}.shop-group .bar{padding:4px 0}.shop-group .bar button{margin-left:auto}
.shop-choice{display:grid;grid-template-columns:20px minmax(120px,1fr) auto;gap:8px;padding:9px 8px;border-radius:5px}.shop-choice:hover{background:color-mix(in srgb,var(--accent) 8%,transparent)}.shop-choice small{justify-self:end}
.publish-footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);padding-top:14px;margin-top:12px}.empty-shops{padding:24px;text-align:center}
.publish-actions{display:flex;gap:8px;flex-wrap:wrap}.draft-pick{margin-right:auto}.preflight-list{display:grid;gap:6px;border:1px solid var(--line);padding:10px;border-radius:6px;margin-bottom:10px}.preflight-row{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-top:1px solid var(--line)}.preflight-row:first-of-type{border-top:0}.ready{color:#21864b}.blocked{color:#bd3f3f}
@media(max-width:760px){.shop-choice{grid-template-columns:20px 1fr}.shop-choice small{grid-column:2}.publish-footer{align-items:flex-start;gap:12px;flex-direction:column}}
small{color:var(--muted)}
@media(max-width:850px){.layout{grid-template-columns:1fr}.editor{border:0;padding:0}}
</style>
