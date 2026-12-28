<script setup lang="ts">
import {draftParts} from '../../workbench/print-parts.mjs'
import {computed,onMounted,ref,watch} from 'vue'
import {ChevronLeft,ChevronRight,X,ZoomIn,Pencil,Store,Search,ImageOff} from '@lucide/vue'
import AssetPreview from '../AssetPreview.vue'
import type {Draft} from '../ProductDraftPage.vue'
import type {CollectBoxItem} from '../model'
import {draftChart,packageDimensions,skuPrice,type DraftOverview} from './draftOverview'
import {list,record} from './tk'
import {draftPictures} from '../../workbench/composition-layout.mjs'
import {detailLayout} from './listing'
import {descriptionImages} from './draftPictureEdit'

const props=defineProps<{row:DraftOverview;inspectIssues?:boolean;index:number;count:number;locked:string;canQuery?:boolean}>()
const emit=defineEmits<{close:[];move:[index:number];edit:[draft:Draft];shops:[draft:Draft];availability:[id:string,ready:boolean];result:[id:string,outcome:PublishResult]}>()
type PublishResult=Pick<CollectBoxItem,'published'|'publish_error'|'publish_status'|'message'>
const querying=ref(''),queryNotes=ref<Record<string,string>>({})
async function lookup(id:string){
 if(querying.value||!props.canQuery)return
 querying.value=id
 queryNotes.value[id]=''
 try{
  const r=await window.pod.source<PublishResult>('composition',{op:'publishResult',draft_id:props.row.draft.id,id})
  if(!r.ok||!r.value)throw Error('未取得回执')
  if(r.value.publish_status)emit('result',id,r.value)
  queryNotes.value[id]=r.value.message||'暂未查到结果，请稍后再查'
 }catch{
  queryNotes.value[id]='查询失败，请稍后重试或到妙手核实，勿重复提交。'
 }finally{querying.value=''}
}
const drawer=ref<HTMLDialogElement>(),zoom=ref<HTMLDialogElement>(),body=ref<HTMLElement>()
const zoomed=ref(false)
function enlarge(){zoomed.value=true;zoom.value?.showModal()}
const tabs=['商品图片','商品信息','SKU 规格','投店记录'] as const
const tab=ref<typeof tabs[number]>(props.inspectIssues?'商品信息':'商品图片')
const d=computed(()=>props.row.draft)
const style=computed(()=>d.value.base.style)
const raw=computed(()=>record(style.value.attributes?.miaoshou))
const meta=computed(()=>record(style.value.attributes?.miaoshou_metadata))
const attributes=computed(()=>list(raw.value.productAttributes).map(a=>({
 name:a.attributeNameAlias||a.attributeName||a.attributeId,
 values:list(a.attributeValues).map(v=>v.valueNameAlias||v.valueName||v.valueId).join('、')
})))
const filter=ref(''),current=ref(0)
const skus=computed(()=>{
 const term=filter.value.trim().toLowerCase()
 return d.value.skus.filter(s=>[s.sku,s.color_code,s.size_code].some(v=>v.toLowerCase().includes(term)))
})
const groups=computed(()=>{
 const draft=d.value,chart=draftChart(draft)
 const pictures=draftPictures(draft)
 const main=pictures.filter(i=>i.kind==='main')
 const describe=(image:Draft['images'][number])=>{
  const sides=new Set(list(record(image.transform).placements).map(p=>p.side))
  const side=sides.size===2?'正背同框':image.transform.side==='front'?'正面':image.transform.side==='back'?'背面':''
  return {id:image.asset_id,label:[image.color_code,side,image.transform.fallback?'复用':''].filter(Boolean).join(' · ')}
 }
 const settings=record(draft.base.style.attributes?.product_detail)
 const generated=settings.omit_template_images===true?[]:pictures.filter(i=>i.kind==='detail'&&!i.transform.size_chart&&i.asset_id!==chart).map(describe)
 const blocks=detailLayout(settings,draft.picture_order?.inserts)
 const detail=blocks?blocks.flatMap(b=>
  b.kind==='template'?generated:b.kind==='asset'?[{id:String(b.id),label:'商品详情'}]:[]):
  [...generated,...descriptionImages(draft).filter(id=>id!==chart).map(id=>({id,label:'商品详情'}))]
 const sections=[
  {name:'展示图',items:main.map((i,n)=>({...describe(i),label:n?describe(i).label:'主图'}))},
  {name:'SKU 图',items:pictures.filter(i=>i.kind==='sku').map(describe)},
  {name:'详情图',items:detail},
  {name:'尺码图',items:chart?[{id:chart,label:'尺码图'}]:[]}
 ]
 let index=0
 return sections.filter(g=>g.items.length).map(g=>({name:g.name,items:g.items.map(i=>({...i,index:index++}))}))
})
const photos=computed(()=>groups.value.flatMap(g=>g.items))
const photo=computed(()=>photos.value[current.value])
function available(id:string,ready:boolean){emit('availability',id,ready)}
function select(i:number){
 current.value=i
 if(body.value)body.value.scrollTop=0
}
function step(delta:number){select((current.value+delta+photos.value.length)%photos.value.length)}
watch(()=>d.value.id,()=>{filter.value='';select(0)})
watch(tab,()=>{if(body.value)body.value.scrollTop=0})
onMounted(()=>drawer.value?.showModal())
</script>

<template>
 <dialog ref="drawer" class="preview" aria-label="发布稿预览" @cancel.prevent="emit('close')" @click.self="emit('close')">
  <div class="sheet">
   <header>
    <strong>发布稿预览</strong>
    <button title="上一份" aria-label="上一份" :disabled="!index" @click="emit('move',index-1)"><ChevronLeft/></button>
    <small>{{index+1}} / {{count}}</small>
    <button title="下一份" aria-label="下一份" :disabled="index+1>=count" @click="emit('move',index+1)"><ChevronRight/></button>
    <button title="关闭" aria-label="关闭预览" @click="emit('close')"><X/></button>
   </header>
   <div class="identity">
    <div><h2>{{d.base.name}} · {{row.pair?'组合 ':''}}{{d.print_code}}</h2>
     <small v-if="draftParts(d).length">{{draftParts(d).map(p=>p.part+' '+p.print_code).join(' · ')}}</small>
     <small v-else-if="row.pair">正面 {{row.pair.front}} · 背面 {{row.pair.back}}</small>
     <small>{{d.base.template_name}}　{{row.colors}} 色 / {{d.skus.length}} SKU</small>
    </div>
    <div><b>{{row.price}}</b><small>{{row.status}}</small></div>
   </div>
   <nav aria-label="发布稿内容">
    <button v-for="t in tabs" :key="t" :aria-pressed="tab===t" @click="tab=t">{{t}}</button>
   </nav>
   <div class="body" ref="body">
    <template v-if="tab==='商品图片'">
     <div v-if="photo" class="stage">
      <div class="hero-image" @click="enlarge"><AssetPreview :id="photo.id" original :alt="photo.label||'商品大图'" @availability="available"/></div>
      <button v-if="photos.length>1" class="prev" title="上一张" aria-label="上一张" @click="step(-1)"><ChevronLeft/></button>
      <button v-if="photos.length>1" class="next" title="下一张" aria-label="下一张" @click="step(1)"><ChevronRight/></button>
      <button class="enlarge" title="放大图片" aria-label="放大图片" @click="enlarge"><ZoomIn/></button>
      <span>{{current+1}} / {{photos.length}}</span>
     </div>
     <p v-else class="empty"><ImageOff/>暂无商品图片</p>
     <section v-for="g in groups" :key="g.name">
      <h3>{{g.name}} <small>{{g.items.length}}</small></h3>
      <div class="thumbs">
       <div v-for="i in g.items" :key="i.index">
        <div class="thumb" :class="{chosen:i.index===current}" @click="select(i.index)">
         <AssetPreview :id="i.id" :alt="i.label||g.name" @availability="available"/>
         <button :aria-label="g.name+' '+(i.index+1)+' '+i.label" :aria-pressed="i.index===current" @click.stop="select(i.index)"/>
        </div>
        <small>{{i.label}}</small>
       </div>
      </div>
     </section>
    </template>
    <template v-else-if="tab==='商品信息'">
     <ul v-if="row.issues.length"><li v-for="issue in row.issues" :key="issue">{{issue}}</li></ul>
     <h3>商品标题</h3><p lang="th">{{d.title_th||'未填写'}}</p>
     <h3>商品描述</h3><p lang="th">{{d.description_th||'未填写'}}</p>
     <h3>类目与属性</h3>
     <dl><dt>末级类目 CID</dt><dd>{{raw.cid||d.settings?.category_id||'未设置'}}</dd>
      <template v-for="(a,i) in attributes" :key="i"><dt>{{a.name}}</dt><dd>{{a.values||'未设置'}}</dd></template>
     </dl>
     <h3>包装与稿件</h3>
     <dl><dt>包裹实重</dt><dd>{{d.weight_g??style.weight_g}} g</dd>
      <dt>长 × 宽 × 高</dt><dd>{{packageDimensions(d).map(n=>n>0?n:'未填').join(' × ')}} cm</dd>
      <dt>款号</dt><dd>{{d.base.style_code||'未填写'}}</dd><dt>稿号</dt><dd>{{d.id}}</dd><dt>修订</dt><dd>v{{d.revision||1}}</dd>
     </dl>
     <template v-if="d.size_chart?.rows?.length">
      <h3>尺码表</h3>
      <table><thead><tr><th>尺码</th><th>胸围</th><th>衣长</th></tr></thead>
       <tbody><tr v-for="(s,i) in d.size_chart.rows" :key="i"><td>{{s.size}}</td><td>{{s.chest}}</td><td>{{s.length}}</td></tr></tbody>
      </table>
     </template>
    </template>
    <template v-else-if="tab==='SKU 规格'">
     <label class="finder"><Search :size="16"/><input type="search" aria-label="搜索规格" placeholder="搜索颜色、尺码或 SKU" v-model="filter"/><small>{{skus.length}} / {{d.skus.length}}</small></label>
     <div class="scroll">
      <table><thead><tr><th>颜色</th><th>尺码</th><th>生产 SKU</th><th>税前售价 ({{style.currency==='CNY'?'THB':style.currency}})</th><th>库存</th></tr></thead>
       <tbody><tr v-for="s in skus" :key="s.sku"><td>{{s.color_code}}</td><td>{{s.size_code}}</td><td>{{s.sku}}</td><td>{{skuPrice(d,s)||'未定价'}}</td><td>{{d.overrides?.[s.sku]?.stock??meta.stock??'未设置'}}</td></tr></tbody>
      </table>
     </div>
     <p v-if="!skus.length" class="empty">没有匹配的规格</p>
    </template>
    <template v-else>
     <p v-if="!row.events.length" class="empty">暂无投店记录</p>
     <div v-for="event in row.events" :key="event.id" class="event">
      <b>{{event.shop}}</b><span>{{event.label}}</span>
      <small>{{event.kind}} · {{event.date?new Date(event.date).toLocaleString():'时间未知'}}</small>
      <small v-if="event.detail">详情 ID：{{event.detail}}</small>
      <p v-if="event.error">{{event.error}}</p>
      <template v-if="canQuery&&event.queryID">
       <button :disabled="!!querying" @click="lookup(event.queryID)">{{querying===event.queryID?'查询中…':'查询上架结果'}}</button>
       <p v-if="queryNotes[event.queryID]" role="status">{{queryNotes[event.queryID]}}</p>
      </template>
     </div>
    </template>
   </div>
   <footer>
    <button v-if="row.issues.length" class="issues" :title="row.issues.join('；')" @click="tab='商品信息'">{{row.issues.length}} 项需核对</button>
    <button :disabled="!!locked" :title="locked||'编辑发布稿'" @click="emit('edit',d)"><Pencil/>编辑发布稿</button>
    <button class="primary" @click="emit('shops',d)"><Store/>选择店铺</button>
   </footer>
  </div>
  <dialog ref="zoom" class="zoom" aria-label="图片大图" @close="zoomed=false" @click.self="zoom?.close()" @cancel.stop>
   <AssetPreview v-if="photo&&zoomed" :id="photo.id" original alt="原图" @availability="available"/>
   <button title="关闭大图" aria-label="关闭大图" @click="zoom?.close()"><X/></button>
  </dialog>
 </dialog>
</template>

<style scoped>
dialog{padding:0;border:0;background:var(--cockpit-panel);color:inherit;box-shadow:-10px 0 42px #0003;font-size:13px}
dialog::backdrop{background:#02111570}
.preview{inset:0 0 0 auto;margin:0;width:min(740px,100%);max-width:100%;height:100dvh;max-height:100dvh;overflow:hidden;border-left:1px solid var(--line)}
.sheet{height:100%;display:flex;flex-direction:column;--gap:24px}
header,footer,nav,.identity,.finder{display:flex;align-items:center;gap:10px}
header,footer,nav{padding:12px var(--gap);border-bottom:1px solid var(--line)}
header strong{font-size:16px;margin-right:auto}
button{padding:8px;border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer}
button:disabled{opacity:.42;cursor:default}
button:not(:disabled):hover{background:var(--cockpit-hover)}
small{font-size:12px;color:var(--muted)}
.identity{justify-content:space-between;padding:18px var(--gap) 8px}
.identity>div{display:grid;gap:5px}
.identity>div:last-child{text-align:right;flex:none}
h2{font-size:18px;margin:0}
nav{padding-block:0;gap:22px}
nav button{padding:12px 0;border-bottom:2px solid transparent;border-radius:0;color:var(--muted)}
nav button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);font-weight:650}
.body{min-height:0;flex:1;overflow:auto;overscroll-behavior:contain;padding:18px var(--gap) 24px;scrollbar-width:thin}
.stage{position:relative;display:grid;place-items:center;background:var(--cockpit-bg);border-radius:6px;border:1px solid var(--line);overflow:hidden}
.hero-image{width:100%;height:clamp(200px,39dvh,440px);cursor:zoom-in}
.hero-image :deep(.asset-preview),.zoom :deep(.asset-preview){width:100%;height:100%;aspect-ratio:auto;grid-template-rows:minmax(0,1fr);background:none}
.hero-image :deep(img),.zoom :deep(img){background:none}
.stage button,.zoom>button{position:absolute;background:var(--cockpit-panel);border:1px solid var(--line);box-shadow:0 2px 8px #0001}
.prev{left:12px}.next{right:12px}.enlarge,.zoom>button{top:12px;right:12px}
.stage>span{position:absolute;bottom:10px;right:12px;background:#111a;color:white;border-radius:4px;padding:4px 9px;font-size:12px}
.zoom{width:94vw;height:94dvh;max-width:100vw;max-height:100dvh;margin:auto;background:var(--cockpit-bg)}
.zoom::backdrop{background:#000b}
h3{margin:20px 0 10px;font-size:14px}
h3:first-child{margin-top:0}
.thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(82px,1fr));gap:12px 10px}
.thumb{position:relative;border:2px solid transparent;border-radius:6px;overflow:hidden}
.thumb:hover{border-color:var(--line)}
.thumb.chosen,.thumb:focus-within{border-color:var(--accent)}
.thumb button{position:absolute;inset:0;width:100%;background:none!important}
.thumb :deep(.asset-preview button){z-index:1}
.thumbs small{display:block;text-align:center;font-size:11px;margin-top:4px}
footer{justify-content:flex-end;border-top:1px solid var(--line);border-bottom:none;flex-wrap:wrap}
footer button{border:1px solid var(--line);padding:9px 14px}
footer .primary,footer .primary:hover{color:var(--cockpit-bg);background:var(--accent);font-weight:600}
.issues{margin-right:auto;border:none;color:var(--accent);padding-inline:0}
ul{background:var(--cockpit-bg);padding:10px 28px;border-radius:5px;line-height:1.9}
p{white-space:pre-wrap;line-height:1.8;font-size:14px;margin:0}
dl{display:grid;grid-template-columns:minmax(100px,30%) 1fr;gap:12px 16px;line-height:1.5}
dt{color:var(--muted)}dd{margin:0}
.finder{padding:9px 12px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);margin-bottom:12px}
.finder input{flex:1;min-width:0;padding:0;background:none;border:none;outline:none;color:inherit}
.finder:focus-within{border-color:var(--accent)}
.scroll{overflow:auto;max-height:calc(100dvh - 335px)}
table{width:100%;border-spacing:0;text-align:left;white-space:nowrap;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);padding:11px 9px}
th{position:sticky;top:0;background:var(--cockpit-bg);color:var(--muted);font-weight:500}
.event{display:grid;grid-template-columns:1fr auto;gap:8px;padding:14px 0;border-bottom:1px solid var(--line)}
.event p,.event small{grid-column:1/-1}
.empty{color:var(--muted);text-align:center;padding:32px 0}
@media(max-width:530px){
 .sheet{--gap:14px}nav{justify-content:space-between;gap:4px}nav button{font-size:12px}
 header,footer{gap:5px}header strong{font-size:14px}footer button{padding:8px;font-size:12px}
 .thumbs{grid-template-columns:repeat(4,1fr);gap:8px}
 h2{font-size:15px}
}
@media(prefers-reduced-motion:no-preference){
 .preview[open]{animation:reveal .17s cubic-bezier(.22,.7,.32,1)}
 @keyframes reveal{from{opacity:.5;transform:translateX(32px)}}
}
</style>
