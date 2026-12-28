<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {Undo2,Redo2,RotateCcw,Expand,Shrink,Pencil,Copy,ChevronLeft,ChevronRight,ImageOff,Layers} from '@lucide/vue'
import {plan,type Frame,type Layer} from '../../workbench/composition-layout.mjs'
import {defaultPart} from '../../workbench/print-parts.mjs'
import type {Template,Edit,RegionAdjustment} from '../CompositionPage.vue'
import type {Design} from '../model'
import {imageLoader,region,match,relativePlacement,adjustment} from './compositionCanvas'
import PrintCanvas from './PrintCanvas.vue'

const props=defineProps<{template:Template;design:Design;colors:string[];edit:Edit;labels:Map<string,string>}>()
const load=imageLoader()
const current=ref(0),selected=ref(0),full=ref(false),menu=ref<HTMLDetailsElement>()
const undo=ref<RegionAdjustment[][]>([]),redo=ref<RegionAdjustment[][]>([])
const keyOf=(f:Frame)=>JSON.stringify([f.slot.slot_key,f.color,f.face.side,f.transforms.map(t=>t.region_index)])
const frames=computed(()=>{
 if(!props.colors.length||!props.design.faces.length)return []
 const rows=plan(props.template,props.design,props.colors,props.edit.adjust,props.edit.adjustments,true)
 // 缺少面别或可印区的图位也应可见，不能让用户误以为已成功贴图。
 return props.template.slots.flatMap(slot=>{
  const same=rows.filter(f=>f.slot===slot)
  if(same.length||slot.color_code&&!props.colors.includes(slot.color_code))return same
  return [{slot,kind:slot.kind||'main',color:slot.color_code||'',face:props.design.faces[0],transforms:[]}]
 })
})
const frame=computed(()=>frames.value[current.value])
const layer=computed(()=>frame.value?.transforms[selected.value])
const missing=(f:Frame)=>!f.original&&!f.transforms.length
const changed=(f:Frame)=>props.edit.adjustments.some(a=>a.source==='manual'&&f.transforms.some(t=>match(a,f,t)))
const layerPart=(l:Layer)=>l.part||defaultPart(l.side)
const partLabel=(f:Frame)=>[...new Set(f.transforms.map(layerPart))].join('、')
function focusPart(part:string){
 const hasPart=(f:Frame)=>f.transforms.some(t=>layerPart(t)===part)
 const i=frame.value&&hasPart(frame.value)?current.value:frames.value.findIndex(hasPart)
 if(i<0)return
 current.value=i
 selected.value=frames.value[i].transforms.findIndex(t=>layerPart(t)===part)
}
defineExpose({focusPart})
function layerLabel(l:Layer){
 const name=layerPart(l)
 const same=frame.value.transforms.filter(t=>layerPart(t)===name)
 return name+(same.length>1?' · '+(same.indexOf(l)+1):'')+(l.print_code?' / '+l.print_code:'')
}
watch(()=>props.colors.join('|'),()=>{current.value=selected.value=0})
watch(()=>JSON.stringify(frames.value.map(f=>[f.color,...f.transforms.map(t=>t.part)])),()=>{
 selected.value=0
 if(!frame.value?.transforms.length)current.value=Math.max(0,frames.value.findIndex(f=>f.transforms.length))
},{immediate:true})
watch(current,()=>{selected.value=0},{flush:'sync'})
const label=(f:Frame,i:number)=>[props.labels.get(f.color)||f.color,f.original?'原图':missing(f)?'无匹配区域':partLabel(f)].filter(Boolean).join(' · ')+' · '+(i+1)
function apply(next:RegionAdjustment[]){
 undo.value.push(props.edit.adjustments)
 if(undo.value.length>40)undo.value.shift()
 redo.value=[]
 props.edit.adjustments=next
}
function restore(from:RegionAdjustment[][],to:RegionAdjustment[][]){
 const previous=from.pop()
 if(previous){to.push(props.edit.adjustments);props.edit.adjustments=previous}
}
function change(row:RegionAdjustment){
 apply([...props.edit.adjustments.filter(a=>!match(a,frame.value,layer.value)),row])
}
function reset(){
 const f=frame.value
 apply(props.edit.adjustments.filter(a=>!f.transforms.some(l=>match(a,f,l))))
}
function copy(same:boolean){
 if(menu.value)menu.value.open=false
 const src=layer.value
 if(!src)return
 const base=region(frame.value,src)
 const p={x:src.x-src.width/2,y:src.y-src.height/2,width:src.width,height:src.height,rotation_deg:src.angle}
 const next=[...props.edit.adjustments]
 for(const f of frames.value)for(const t of f.transforms){
  if(t===src||t.side!==src.side||t.part!==src.part)continue
  const target=region(f,t)
  if(same&&(['x','y','width','height','rotation_deg'] as const).some(k=>base[k]!==target[k]))continue
  const index=next.findIndex(a=>match(a,f,t))
  if(index>=0)next.splice(index,1)
  next.push(adjustment(f,t,relativePlacement(base,target,p)))
 }
 apply(next)
}
</script>
<template>
 <div class="studio" :class="{full}" @keydown.esc="full=false" tabindex="-1">
  <header>
   <strong>贴图效果</strong><span>{{design.print_code||design.label}} · {{template.name}}</span>
   <div class="tools">
    <button title="撤销" aria-label="撤销" :disabled="!undo.length" @click="restore(undo,redo)"><Undo2/></button>
    <button title="重做" aria-label="重做" :disabled="!redo.length" @click="restore(redo,undo)"><Redo2/></button>
    <button title="重置当前图片" aria-label="重置当前图片" :disabled="!frame||!changed(frame)" @click="reset"><RotateCcw/></button>
    <details ref="menu" @focusout="!menu?.contains($event.relatedTarget as Node)&&menu?.removeAttribute('open')">
     <summary title="批量调整" aria-label="批量调整"><Copy/></summary>
     <div>
      <button :disabled="!layer" @click="copy(true)">{{layer?.part?'应用到同位置的「'+layer.part+'」':'应用到相同位置的同面区域'}}</button>
      <button :disabled="!layer" @click="copy(false)">{{layer?.part?'应用到所有「'+layer.part+'」':'应用到全部同面区域'}}</button>
      <button :disabled="!edit.adjustments.length" @click="apply([]);menu?.removeAttribute('open')">重置整套图片</button>
     </div>
    </details>
    <button :title="full?'退出放大':'放大编辑'" :aria-label="full?'退出放大':'放大编辑'" @click="full=!full"><Shrink v-if="full"/><Expand v-else/></button>
   </div>
  </header>
  <nav v-if="frame?.transforms.length" class="layer-tools" aria-label="当前图片的可印部位">
   <button v-for="(t,i) in frame.transforms" :key="t.region_index" type="button" :aria-pressed="selected===i" @click="selected=i">{{layerLabel(t)}}</button>
  </nav>
  <div v-else class="layer-tools empty"></div>
  <div class="board">
   <PrintCanvas v-if="frame" :key="keyOf(frame)" large :frame="frame" :load="load" :selected="selected" @change="change" @select="selected=$event" @expand="full=!full"/>
   <span v-else><ImageOff/>{{!colors.length?'尚未选择颜色':'暂无可预览图片'}}</span>
   <span v-if="frame&&missing(frame)" class="warning">未匹配可印区域，此图不会生成</span>
   <button v-if="current>0" class="prev" title="上一张" aria-label="上一张" @click="current--"><ChevronLeft/></button>
   <button v-if="current<frames.length-1" class="next" title="下一张" aria-label="下一张" @click="current++"><ChevronRight/></button>
  </div>
  <div class="caption"><Layers/><strong>全部图片 · {{frames.length}}</strong><span v-if="frame">{{label(frame,current)}} / {{frames.length}}</span></div>
  <div class="strip">
   <button v-for="(f,i) in frames" :key="keyOf(f)" :title="label(f,i)" :aria-label="label(f,i)" :aria-pressed="i===current" @click="current=i">
    <PrintCanvas :frame="f" :load="load"/>
    <i v-if="changed(f)" title="已调整"><Pencil/></i><i v-if="missing(f)" class="warn">!</i>
   </button>
  </div>
 </div>
</template>
<style scoped>
.studio{min-width:0;position:sticky;top:8px;align-self:start;display:grid;grid-template-rows:auto auto minmax(300px,clamp(330px,48vh,650px)) auto auto;background:var(--panel);border:1px solid var(--line);border-radius:8px;outline:none}
.studio.full{position:fixed;inset:12px;z-index:500;box-shadow:0 0 0 100vmax #0009;align-self:stretch;grid-template-rows:auto auto minmax(0,1fr) auto auto}
header,.caption,.tools,.board>span,summary{display:flex;align-items:center;gap:9px}
header,.caption{padding:13px 16px;flex-wrap:wrap}
header strong{font-size:16px}
.layer-tools{display:flex;gap:6px;flex-wrap:wrap;padding:0 14px 10px;max-height:90px;overflow:auto}
.layer-tools.empty{padding:0}
.layer-tools button{font-size:12px;width:auto;height:auto;min-height:29px;white-space:normal;overflow-wrap:anywhere;padding:4px 9px;border:1px solid var(--line);color:var(--muted)}
.layer-tools button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:var(--soft)}
header>span,.caption span{font-size:12px;color:var(--muted)}
.tools,.caption span{margin-left:auto}
.tools{gap:4px}
button,summary{width:31px;height:31px;justify-content:center;padding:0;background:transparent;border:1px solid transparent;cursor:pointer;border-radius:5px}
button:hover:not(:disabled),summary:hover,details[open] summary{background:var(--soft);color:var(--accent)}
svg{width:17px;height:17px}
.caption svg{color:var(--accent)}
details{position:relative}
summary{list-style:none}
details div{position:absolute;top:105%;right:0;z-index:5;background:var(--panel);border:1px solid var(--line);border-radius:6px;box-shadow:0 6px 20px #0002;padding:5px}
details button{display:block;white-space:nowrap;width:100%;text-align:left;padding:0 10px}
.board{display:grid;place-items:center;position:relative;min-height:0;grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr);background:var(--cockpit-bg);border-block:1px solid var(--line);color:var(--muted);padding:14px}
.prev,.next{position:absolute;top:calc(50% - 16px);background:var(--panel);border-color:var(--line);z-index:2;border-radius:50%}
.prev{left:10px}.next{right:10px}
.warning{position:absolute;bottom:10px;background:#763708;color:#fff;padding:4px 10px;border-radius:4px}
.strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:8px;overflow:auto;max-height:clamp(110px,21vh,280px);padding:0 16px 14px;scrollbar-width:thin}
.strip button{position:relative;aspect-ratio:1;width:100%;height:auto;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);background:var(--cockpit-input);padding:3px;border:2px solid transparent;border-radius:6px}
.strip button[aria-pressed=true]{border-color:var(--accent)}
.strip i{display:grid;place-items:center;position:absolute;right:3px;top:3px;background:var(--accent);color:var(--cockpit-bg);border-radius:4px;width:18px;height:18px}
.strip i.warn{background:#974226;color:white}
.strip i svg{width:12px;height:12px}
@media(max-width:900px){.studio:not(.full){position:static}.strip{grid-template-columns:repeat(auto-fill,minmax(62px,1fr))}}
</style>
