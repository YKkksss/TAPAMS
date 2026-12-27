<script setup lang="ts">
import {computed,ref} from 'vue'
import {ZoomIn,ScanLine,Check,X} from '@lucide/vue'
import AssetPreview from '../AssetPreview.vue'
import type {Draft} from '../CompositionPage.vue'
const props=defineProps<{draft:Draft;kind:'main'|'sku'|'detail'|'chart';busy:boolean}>()
const emit=defineEmits<{replace:[index:number,adjust:{scale:number;x:number;y:number}]}>()
const pictures=computed(()=>props.draft.images.map((image,index)=>({image,index})).filter(({image})=>
 props.kind==='chart'?image.kind==='detail'&&(image.transform.size_chart||props.draft.chart_cover===image.asset_id):
 image.kind===props.kind&&!image.transform.size_chart&&(props.kind!=='detail'||image.asset_id!==props.draft.chart_cover)))
const details=computed(()=>props.draft.images.filter(i=>i.kind==='detail'))
const active=ref(-1),viewer=ref<HTMLDialogElement>(),adjust=ref(false)
const shift=ref({scale:100,x:0,y:0})
function show(index:number,edit:boolean){
 active.value=index;adjust.value=edit
 shift.value={scale:100,x:0,y:0}
 viewer.value?.showModal()
}
function choose(index:number){
 const d=props.draft,img=d.images[index]
 if(props.kind==='main')d.cover=img.asset_id
 else if(props.kind==='sku'&&d.sku_covers)d.sku_covers[img.color_code]=img.asset_id
 else if(props.kind==='chart')d.chart_cover=img.asset_id
}
function picked(index:number){
 const d=props.draft,img=d.images[index]
 if(props.kind==='main')return d.cover===img.asset_id
 if(props.kind==='sku')return d.sku_covers?.[img.color_code]===img.asset_id
 return props.kind==='chart'&&(d.chart_cover||pictures.value[0]?.image.asset_id)===img.asset_id
}
</script>
<template>
 <select v-if="kind==='chart'&&details.length" aria-label="尺码表来源" :value="draft.chart_cover||''" @change="draft.chart_cover=($event.target as HTMLSelectElement).value||undefined">
  <option value="">使用默认尺码表</option>
  <option v-for="(img,i) in details" :key="img.slot_id" :value="img.asset_id">{{img.transform.size_chart?'模板尺码图':'详情图'}} {{i+1}}</option>
 </select>
 <div class="photos">
  <div v-for="{image,index} in pictures" :key="index" class="tile" :class="{picked:picked(index)}">
   <div class="thumb"><AssetPreview :id="image.asset_id" :alt="image.color_code||'商品图'"/>
    <button type="button" class="zoom" aria-label="放大图片" title="放大图片" @click="show(index,false)"><ZoomIn/></button>
   </div>
   <div class="caption">
    <button v-if="kind!=='detail'" type="button" :aria-pressed="picked(index)" @click="choose(index)" :title="kind==='sku'?'设为 '+image.color_code+' 选色图':kind==='main'?'设为主图':'设为尺码图'">
     <Check v-if="picked(index)"/><span>{{kind==='sku'?image.color_code:kind==='main'?picked(index)?'主图':'设为主图':'尺码图'}}</span>
    </button>
    <span v-else>详情图</span>
    <button v-if="kind!=='chart'" type="button" title="单图重贴" aria-label="单图重贴" @click="show(index,true)"><ScanLine/></button>
   </div>
  </div>
  <div v-if="kind==='chart'&&!pictures.length&&draft.size_chart?.asset_id" class="thumb"><AssetPreview :id="draft.size_chart.asset_id" alt="商品尺码图"/></div>
  <small v-else-if="!pictures.length">暂无{{kind==='main'?'商品主图':kind==='sku'?'颜色选色图':kind==='chart'?'尺码图':'模板详情图'}}</small>
 </div>
 <dialog ref="viewer" aria-label="商品图片预览" @click.self="viewer?.close()" @close="active=-1">
  <div v-if="active>=0">
   <button type="button" class="close" title="关闭" aria-label="关闭预览" @click="viewer?.close()"><X/></button>
   <AssetPreview :id="draft.images[active].asset_id" alt="当前成品图" original/>
   <div v-if="adjust" class="tools">
    <label>缩放 %<input type="number" v-model.number="shift.scale" min="10" max="200"/></label>
    <label>左右 %<input type="number" v-model.number="shift.x" min="-50" max="50"/></label>
    <label>上下 %<input type="number" v-model.number="shift.y" min="-50" max="50"/></label>
    <button type="button" :disabled="busy||!(shift.scale>=10&&shift.scale<=200&&Math.abs(shift.x)<=50&&Math.abs(shift.y)<=50)" @click="emit('replace',active,shift);viewer?.close()">应用重贴</button>
   </div>
  </div>
 </dialog>
</template>
<style scoped>
select{margin-bottom:10px;max-width:100%;padding:7px;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(118px,100%),1fr));gap:12px}
.photos small{grid-column:1/-1;color:var(--muted)}
.tile{min-width:0;border:1px solid var(--line);overflow:hidden;border-radius:6px}
.picked{border-color:var(--accent)}
.thumb{position:relative;aspect-ratio:1;background:var(--cockpit-input)}
.thumb :deep(.asset-preview),.thumb :deep(img){height:100%;width:100%;object-fit:contain}
button{display:inline-flex;align-items:center;justify-content:center;gap:3px;padding:6px;border:0;background:transparent;color:inherit;cursor:pointer;font-size:12px;overflow-wrap:anywhere}
button:hover,button[aria-pressed=true]{color:var(--accent)}
svg{width:15px;height:15px;flex:none}
.caption,.tools{display:flex;align-items:center;justify-content:space-between;gap:4px}
.caption>span{padding-left:7px;color:var(--muted)}
.tile .caption button,.tile .zoom{border:none;min-height:30px;padding:5px;font-size:12px;flex-wrap:nowrap;gap:3px;background:transparent}
.tile .caption button:first-child{min-width:0;color:inherit}
.tile .caption button[aria-pressed=true],.tile .caption button:hover{color:var(--accent)}
.caption button span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tile .zoom{background:#0009;color:#fff}
.zoom,.close{position:absolute;right:5px;top:5px;background:#0009;color:white;border-radius:5px}
dialog{max-width:92vw;max-height:90vh;background:var(--panel);color:inherit;border:1px solid var(--line);border-radius:8px;padding:12px}
dialog::backdrop{background:#0009}
dialog :deep(img){max-height:65vh;max-width:80vw;object-fit:contain}
.tools{margin-top:10px;flex-wrap:wrap;gap:10px}
.tools input{width:75px;padding:6px;margin-left:5px;background:var(--cockpit-input);color:inherit;border:1px solid var(--line)}
.tools button{color:var(--cockpit-bg);background:var(--accent);border-radius:5px}
</style>
