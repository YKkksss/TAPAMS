<script setup lang="ts">
import {computed,ref} from 'vue'
import {ZoomIn,ScanLine,Check,X,Plus,ArrowLeft,ArrowRight,ArrowLeftRight,RotateCcw,Shuffle} from '@lucide/vue'
import AssetPreview from '../AssetPreview.vue'
import type {Draft} from '../ProductDraftPage.vue'
import {draftPictures,ordered,shuffled} from '../../workbench/composition-layout.mjs'
import {descriptionImages} from './draftPictureEdit'
import {areaNames,canUse,detailLimit,isPrint,resetArea,selectChart,setPictures,sideName,sides,usedAsCover,type Area,type Picture} from './draftPictureEdit'

const props=defineProps<{draft:Draft;kind:Area|'chart'|'inserts';busy:boolean}>()
const emit=defineEmits<{replace:[index:number,adjust:{scale:number;x:number;y:number}]}>()
const d=props.draft,kind=props.kind
const inserts=computed(()=>descriptionImages(d))
const label=kind==='chart'?'尺码图':kind==='inserts'?'描述插图':areaNames[kind]
const limit=computed(()=>kind==='main'?9:kind==='detail'?detailLimit(d):d.colors.length)
const details=computed(()=>d.images.filter(i=>i.kind==='detail'))
const selected=computed(()=>draftPictures(d))
const images=computed(()=>selected.value.filter(i=>kind==='chart'?i.transform.size_chart||i.asset_id===d.chart_cover:
 i.kind===kind&&!i.transform.size_chart&&i.asset_id!==d.chart_cover))
const ids=computed(()=>images.value.map(img=>img.asset_id))
const tiles=computed(()=>kind==='sku'?ordered(d.colors,d.picture_order?.sku).map(color=>({color,img:images.value.find(i=>i.color_code===color)})):
 images.value.map(img=>({color:img.color_code,img})))
const picking=ref(false),picker=ref<HTMLDialogElement>(),viewer=ref<HTMLDialogElement>()
const active=ref<Picture>(),adjust=ref(false),shift=ref({scale:100,x:0,y:0})
const pending=ref<string[]>([]),target=ref(-1),drag=ref(-1),color=ref(''),filter=ref(''),side=ref(''),hide=ref(false)
const type=ref('')
const types:Record<string,string>={model:'模特图',blank:'光板图',hanger:'衣架图',detail:'详情图'}
const replacing=computed(()=>target.value>=0&&!!tiles.value[target.value]?.img)
const single=computed(()=>kind==='sku'||target.value>=0)
const candidates=computed(()=>kind==='chart'||kind==='inserts'?[]:d.images.filter(i=>canUse(d,i,kind,color.value)))
const availableTypes=computed(()=>Object.keys(types).filter(t=>candidates.value.some(i=>d.picture_types?.[i.slot_id]===t)))
const visible=computed(()=>candidates.value.filter(i=>(!filter.value||i.color_code===filter.value)&&(!type.value||d.picture_types?.[i.slot_id]===type.value)&&
 (!side.value||sides(i).has(side.value))&&(!hide.value||!ids.value.includes(i.asset_id))))
const usages=computed(()=>{
 const result=new Map<string,string[]>()
 for(const i of selected.value){
  const tag=i.kind==='sku'?'选色':i.kind==='main'?i.asset_id===d.cover?'主图':'轮播':'详情'
  result.set(i.asset_id,[...(result.get(i.asset_id)||[]),tag])
 }
 return result
})
function show(img:Picture,edit=false){
 active.value=img;adjust.value=edit;shift.value={scale:100,x:0,y:0}
 viewer.value?.showModal()
}
function open(index=-1,c=''){
 target.value=index;color.value=c;filter.value='';side.value='';type.value='';pending.value=[];hide.value=false
 picking.value=true;picker.value?.showModal()
}
function disabled(id:string){
 return ids.value.includes(id)||(!single.value&&!pending.value.includes(id)&&pending.value.length+ids.value.length>=limit.value)
}
function toggle(id:string){
 if(disabled(id))return
 pending.value=pending.value.includes(id)?pending.value.filter(v=>v!==id):single.value?[id]:[...pending.value,id]
}
function apply(){
 if(kind==='chart'||kind==='inserts'||props.busy||!pending.value.length)return
 const values=[...ids.value]
 if(pending.value.some(id=>values.includes(id)||!candidates.value.some(img=>img.asset_id===id)))return
 if(kind==='sku')setPictures(d,kind,pending.value,color.value)
 else{
  if(target.value<0)values.push(...pending.value)
  else values[target.value]=pending.value[0]
  if(values.length>limit.value)return
  setPictures(d,kind,values)
 }
 picker.value?.close()
}
const length=computed(()=>kind==='inserts'?inserts.value.length:tiles.value.length)
function move(from?:number,to?:number){
 if(props.busy||kind==='chart'||length.value<2||(kind==='main'&&from===undefined))return
 let indices=Array.from({length:length.value},(_,i)=>i)
 if(from===undefined)indices=shuffled(indices)
 else{
  if(from===to||from<0||from>=indices.length||to===undefined||to<0||to>=indices.length)return
  indices.splice(to,0,...indices.splice(from,1))
 }
 if(kind==='sku'||kind==='inserts'){
  d.picture_order??={}
  d.picture_order[kind]=ordered(d.picture_order[kind]||indices.map((_,i)=>i),indices)
 }else setPictures(d,kind,ordered(ids.value,indices))
}
function reset(){
 if(kind==='inserts'){
  if(d.picture_order)delete d.picture_order.inserts
 }else if(kind!=='chart')resetArea(d,kind)
}
function remove(index:number,c:string){
 if(kind!=='chart'&&kind!=='inserts')setPictures(d,kind,kind==='sku'?[]:ids.value.filter((_,i)=>i!==index),c)
}
function rerender(){
 const index=d.images.findIndex(i=>i.asset_id===active.value?.asset_id)
 if(index>=0)emit('replace',index,shift.value)
 viewer.value?.close()
}
</script>
<template>
 <div class="picture-area" :data-pictures="kind">
  <select v-if="kind==='chart'&&details.length" aria-label="尺码表来源" :disabled="busy" :value="d.chart_cover||''" @change="selectChart(d,($event.target as HTMLSelectElement).value)">
   <option value="">使用默认尺码表</option>
   <option v-for="(img,i) in details" :key="img.asset_id" :value="img.asset_id" :disabled="usedAsCover(d,img.asset_id)">{{img.transform.size_chart?'模板尺码图':'详情图'}} {{i+1}}{{usedAsCover(d,img.asset_id)?'（已用于展示或选色）':''}}</option>
  </select>
  <div class="actions" v-if="kind!=='chart'">
   <span v-if="kind==='inserts'">{{length}} 张　只调整插图，文字和尺码表位置不变</span>
   <span v-else>{{images.length}} / {{limit}}　{{kind==='sku'?'拖动颜色和选色图，每色一张':kind==='main'?'首张为主图，拖动可排序':'拖动调整详情顺序'}}</span>
   <button v-if="kind!=='main'" type="button" :disabled="busy||length<2" :aria-label="'打乱'+label" @click="move()"><Shuffle/>打乱顺序</button>
   <button type="button" :disabled="busy" :aria-label="'恢复默认'+label" @click="reset"><RotateCcw/>恢复默认</button>
  </div>
  <div v-if="kind==='inserts'" class="photos">
   <div v-for="(id,i) in inserts" :key="id" class="tile" :class="{dragging:drag===i}"
    :draggable="!busy&&length>1" @dragstart="drag=i" @dragend="drag=-1" @dragover.prevent @drop.prevent="move(drag,i);drag=-1">
    <div class="thumb"><AssetPreview :id="id" :alt="'描述插图'+(i+1)"/></div>
    <div class="caption"><span>插图 {{i+1}}</span>
     <button type="button" :disabled="busy||!i" title="前移" @click="move(i,i-1)"><ArrowLeft/></button>
     <button type="button" :disabled="busy||i===length-1" title="后移" @click="move(i,i+1)"><ArrowRight/></button>
    </div>
   </div>
  </div>
  <div v-else class="photos">
   <div v-for="({img,color:c},i) in tiles" :key="kind==='sku'?c:img?.asset_id" class="tile"
    :class="{picked:img&&(kind==='sku'||(kind==='main'&&!i)||kind==='chart'&&(d.chart_cover||images[0]?.asset_id)===img.asset_id),dragging:drag===i}"
    :draggable="!busy&&kind!=='chart'" @dragstart="drag=i" @dragend="drag=-1" @dragover.prevent @drop.prevent="move(drag,i);drag=-1">
    <template v-if="img">
     <div class="thumb"><AssetPreview :id="img.asset_id" :alt="c||label"/>
      <button type="button" class="zoom" aria-label="放大图片" title="放大图片" @click="show(img)"><ZoomIn/></button>
      <button v-if="kind!=='chart'" type="button" class="remove" :aria-label="'移除'+(kind==='sku'?c:label+(i+1))" title="从当前区域移除" :disabled="busy" @click="remove(i,c)"><X/></button>
     </div>
     <div class="caption">
      <button v-if="kind==='main'" type="button" :aria-pressed="!i" :disabled="busy" @click="move(i,0)"><Check v-if="!i"/>{{!i?'主图':'设为主图'}}</button>
      <span v-else>{{kind==='sku'?c:kind==='chart'?'尺码图':'详情 '+(i+1)}}</span>
      <button v-if="kind!=='chart'&&isPrint(img)" type="button" title="单图重贴" aria-label="单图重贴" :disabled="busy" @click="show(img,true)"><ScanLine/></button>
     </div>
     <div class="caption bottom" v-if="kind!=='chart'">
      <button type="button" :aria-label="'替换'+(kind==='sku'?c:label+(i+1))" :disabled="busy" @click="open(i,kind==='sku'?c:'')"><ArrowLeftRight/>替换</button>
       <button type="button" :disabled="busy||!i" title="前移" @click="move(i,i-1)"><ArrowLeft/></button>
       <button type="button" :disabled="busy||i===tiles.length-1" title="后移" @click="move(i,i+1)"><ArrowRight/></button>
     </div>
    </template>
    <button v-else class="add" type="button" :disabled="busy" @click="open(i,c)"><Plus/>添加 {{c}}</button>
   </div>
   <button type="button" v-if="kind!=='chart'&&kind!=='sku'&&ids.length<limit" class="add" :disabled="busy" :aria-label="'添加'+label" @click="open()"><Plus/>添加图片</button>
   <div v-if="kind==='chart'&&!images.length&&d.size_chart?.asset_id" class="thumb"><AssetPreview :id="d.size_chart.asset_id" alt="商品尺码图"/></div>
   <small v-else-if="kind==='chart'&&!images.length">暂无尺码图</small>
  </div>
  <small class="warning" v-if="kind==='sku'&&ids.length<limit">缺少选色图，可以暂存，提交前请补齐。</small>
  <small class="warning" v-if="kind==='main'&&!ids.length">保存前请添加一张主图。</small>
  <small v-if="kind==='detail'&&limit<30">商品详情中的固定插图已占 {{30-limit}} 个位置。</small>
  <small class="warning" v-if="kind==='detail'&&!ids.length">当前没有详情图，可以暂存，提交前请补齐。</small>
  <dialog ref="picker" class="picker" @close="picking=false" aria-label="本稿图片库" @click.self="picker?.close()" @change.stop>
   <template v-if="picking">
    <div class="bar"><div><strong>{{replacing?'替换':'添加'}}{{label}}</strong><small>本稿图片库 · {{d.base.name}} · {{d.base.template_name}} · @{{d.print_code}} {{color}}</small></div>
     <button type="button" aria-label="关闭图片库" @click="picker?.close()"><X/></button></div>
    <div class="filters">
     <select v-if="availableTypes.length" v-model="type" aria-label="筛选图片类型"><option value="">全部类型</option><option v-for="t in availableTypes" :key="t" :value="t">{{types[t]}}</option></select>
     <select v-if="kind!=='sku'" v-model="filter" aria-label="筛选图片颜色"><option value="">全部颜色</option><option v-for="c in d.colors" :key="c">{{c}}</option></select>
     <select v-model="side" aria-label="筛选图片面别"><option value="">全部面别</option><option value="front">正面</option><option value="back">背面</option></select>
     <label><input type="checkbox" v-model="hide">隐藏本区已用</label>
    </div>
    <div class="gallery">
     <div class="photos">
      <div v-for="img in visible" :key="img.asset_id" class="tile" :class="{picked:pending.includes(img.asset_id)}">
       <div class="thumb"><AssetPreview :id="img.asset_id" :alt="img.color_code||'商品图'"/>
        <button type="button" class="pick" :aria-label="'选择 '+(img.color_code||'通用')+' '+sideName(img)" :aria-pressed="pending.includes(img.asset_id)" :disabled="disabled(img.asset_id)" @click="toggle(img.asset_id)">
         <b v-if="pending.includes(img.asset_id)">{{pending.indexOf(img.asset_id)+1}}</b>
         <b v-else-if="ids.includes(img.asset_id)">本区已用</b>
        </button>
        <button type="button" class="zoom" aria-label="放大图片" @click="show(img)"><ZoomIn/></button>
       </div>
       <div class="info">{{img.color_code||'通用'}} · {{sideName(img)}}<small>{{usages.get(img.asset_id)?.join(' / ')||'未使用'}}</small></div>
      </div>
     </div>
     <p v-if="!visible.length">没有符合条件的本稿成品图</p>
    </div>
    <div class="bar foot"><small>已选 {{pending.length}} / {{single?1:limit-ids.length}} {{kind==='detail'?'':' · 仅限 1000 × 1000 成品图'}}</small>
     <button type="button" @click="picker?.close()">取消</button><button type="button" class="confirm" :disabled="busy||!pending.length" @click="apply">确认{{replacing?'替换':'添加'}}</button>
    </div>
   </template>
  </dialog>
  <dialog ref="viewer" aria-label="商品图片预览" @click.self="viewer?.close()" @close="active=undefined">
   <div v-if="active">
    <button type="button" class="zoom" aria-label="关闭预览" @click="viewer?.close()"><X/></button>
    <AssetPreview :id="active.asset_id" alt="当前成品图" original/>
    <div v-if="adjust" class="tools">
     <label>缩放 %<input type="number" v-model.number="shift.scale" min="10" max="200"/></label>
     <label>左右 %<input type="number" v-model.number="shift.x" min="-50" max="50"/></label>
     <label>上下 %<input type="number" v-model.number="shift.y" min="-50" max="50"/></label>
     <button type="button" :disabled="busy||!(shift.scale>=10&&shift.scale<=200&&Math.abs(shift.x)<=50&&Math.abs(shift.y)<=50)" @click="rerender">应用重贴</button>
    </div>
   </div>
  </dialog>
 </div>
</template>
<style scoped>
.picture-area{min-width:0}
.picture-area select,.tools input{padding:7px;max-width:100%;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px}
.picture-area>select{margin-bottom:10px}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(125px,100%),1fr));gap:12px}
.photos small{grid-column:1/-1}
.tile{min-width:0;border:1px solid var(--line);overflow:hidden;border-radius:7px;background:var(--cockpit-input)}
.tile[draggable=true]{cursor:grab}
.tile.dragging{opacity:.45}
.picked{border-color:var(--accent)}
.thumb{position:relative;aspect-ratio:1;background:var(--cockpit-input)}
.thumb :deep(.asset-preview),.thumb :deep(img){height:100%;width:100%;object-fit:contain;pointer-events:none;-webkit-user-drag:none}
.picture-area button{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:28px;padding:5px;border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer;font:inherit;font-size:12px;overflow-wrap:anywhere}
.picture-area button:hover:not(:disabled),.picture-area button[aria-pressed=true]{color:var(--accent);background:var(--cockpit-hover)}
.picture-area button:disabled{opacity:.48;cursor:default}
svg{width:15px;height:15px;flex:none}
.caption,.actions,.bar,.tools,.filters,.filters label{display:flex;align-items:center;gap:4px}
.caption,.actions,.bar{justify-content:space-between}
.actions,.info,small{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.actions{margin-bottom:7px;flex-wrap:wrap}
.caption{padding:1px 4px;min-height:30px;font-size:12px}
.caption>span{padding-left:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.caption.bottom{border-top:1px solid var(--line);color:var(--muted);gap:0}
.bottom button:first-child{margin-right:auto}
.picture-area .remove,.picture-area .zoom{position:absolute;top:5px;right:5px;background:#000a;color:#fff}
.picture-area .remove{left:5px;right:auto}
.picture-area .remove:hover:not(:disabled){background:#b73737;color:#fff}
.picture-area .add{flex-direction:column;gap:9px;width:100%;height:100%;min-height:136px;color:var(--accent);border:1px dashed var(--line);background:color-mix(in srgb,var(--accent) 4%,transparent)}
.add svg{width:22px;height:22px}
dialog{max-width:92vw;max-height:90dvh;background:var(--panel);color:inherit;border:1px solid var(--line);border-radius:12px;padding:14px}
dialog::backdrop{background:#0009}
dialog:not(.picker) :deep(img){max-height:65vh;max-width:80vw;object-fit:contain}
.picker[open]{display:flex;flex-direction:column;width:min(850px,92vw);padding:0;overflow:hidden}
.picker small,.warning{display:block;margin-top:5px}
.warning{color:var(--danger,#da5757)}
.bar,.filters{padding:15px 18px;gap:10px}
.filters{padding-top:0;flex-wrap:wrap;font-size:12px}
.filters label{margin-left:auto}
.filters input{accent-color:var(--accent)}
.gallery{overflow:auto;min-height:90px;overscroll-behavior:contain;padding:16px;background:var(--cockpit-bg);border-block:1px solid var(--line)}
.gallery .photos{grid-template-columns:repeat(auto-fill,minmax(min(134px,100%),1fr))}
.gallery .picked{box-shadow:0 0 0 1px var(--accent)}
.gallery p{text-align:center;color:var(--muted)}
.info{padding:7px 9px;color:inherit}
.picture-area .pick{position:absolute;inset:0;width:100%;height:100%;padding:0}
.picture-area .pick:is(:hover,[aria-pressed=true]):not(:disabled){background:#43dba32e}
.picture-area .pick:disabled{background:#0005;opacity:1}
.pick b{position:absolute;top:6px;left:6px;padding:4px 7px;color:white;background:#000b;border-radius:5px}
.pick[aria-pressed=true] b,.picture-area .confirm,.tools button{background:var(--accent);color:var(--cockpit-bg)}
.foot small{flex:1;margin:0}
.foot button{padding:8px 13px;white-space:nowrap}
.tools{margin-top:10px;flex-wrap:wrap;gap:10px}
.tools input{width:75px;margin-left:5px}
</style>
