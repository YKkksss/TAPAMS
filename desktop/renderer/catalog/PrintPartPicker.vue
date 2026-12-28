<script setup lang="ts">
import {computed,ref} from 'vue'
import {Crosshair,ChevronDown,X,Search} from '@lucide/vue'
import {facePart,defaultPart,sourceFaces,needsPartCode,initialParts,editableParts,type PrintPart,type SourceFace,type PartChoice} from '../../workbench/print-parts.mjs'
import {partCoverage} from '../../workbench/composition-layout.mjs'
import type {Template} from '../CompositionPage.vue'
import type {Design} from '../model'
import AssetPreview from '../AssetPreview.vue'

const props=defineProps<{template:Template;design:Design;prints:Design[];choices:PartChoice[];otherCount:number;colors:string[];labels:Map<string,string>}>()
const emit=defineEmits<{change:[choices:PartChoice[]];apply:[];locate:[part:string]}>()
const primary=computed(()=>sourceFaces(props.design))
const key=(f:PartChoice|SourceFace)=>f.version_id+':'+f.source_side
const sources=computed(()=>{
 const defaults=new Set(primary.value.map(key))
 const faces=new Map<string,SourceFace>()
 const labels=new Map<string,string>()
 for(const f of primary.value)faces.set(key(f),f)
 for(const d of props.prints.filter(editableParts)){
  for(const [i,f] of sourceFaces(d).entries()){
   faces.set(key(f),f)
   labels.set(key(f),facePart(d.faces[i]))
  }
 }
 return [...faces.values()].map(f=>({...f,main:defaults.has(key(f)),label:labels.get(key(f))||defaultPart(f.source_side)}))
})
function chosen(p:PrintPart){
 const choice=props.choices.find(c=>c.part===p.part)
 return choice&&sources.value.find(f=>key(f)===key(choice))
}
const rows=computed(()=>partCoverage(props.template,props.colors).map(({part,count,drawn,missing})=>{
 const names=missing.map(c=>props.labels.get(c)||c)
 const problem=!drawn?'未画区域':!props.colors.length?'请先选颜色':missing.length>1?'缺 '+missing.length+' 色':missing.length?'缺 '+names[0]:''
 return {p:part,count,problem,reason:missing.length&&drawn?'缺少可印区域的颜色 · '+names.join('、'):problem,face:chosen(part)}
}))
const usable=computed(()=>rows.value.filter(row=>!row.problem))
const unavailable=computed(()=>rows.value.filter(row=>row.problem))
const sections=computed(()=>[usable.value,unavailable.value])
const dialog=ref<HTMLDialogElement>(),target=ref<PrintPart>(),query=ref('')
const options=computed(()=>{
 const term=query.value.trim().toLowerCase()
 return sources.value.filter(f=>[f.print_code,f.label].some(v=>v.toLowerCase().includes(term)))
})
function open(p:PrintPart){
 target.value=p
 query.value=''
 dialog.value?.showModal()
}
function change(p:PrintPart,face?:SourceFace){
 if(face&&!usable.value.some(row=>row.p.part===p.part))return
 const next=props.choices.filter(c=>c.part!==p.part)
 if(face)next.push({...p,version_id:face.version_id,source_side:face.source_side})
 emit('change',next)
 if(face)emit('locate',p.part)
}
function toggle(p:PrintPart){
 change(p,chosen(p)?undefined:primary.value.find(f=>f.source_side===p.side)||primary.value[0])
}
function assign(face:SourceFace){
 if(target.value)change(target.value,face)
 dialog.value?.close()
}
</script>
<template>
 <section class="placement-picker" aria-label="当前组合">
  <header>
   <b>当前组合</b><span>{{design.print_code||design.label}} · {{template.name}}</span>
   <small>已选 {{choices.length}} 个部位</small>
   <button type="button" @click="emit('change',initialParts(template,design))">恢复默认</button>
  </header>
  <small>勾选部位即可贴上当前印花。点「选图」或缩略图可为该部位单独换图。</small>
  <div class="placement-grid">
   <div v-for="(items,index) in sections" :key="index" class="part-list" :class="{compact:index===1}">
    <div v-for="{p,count,face,problem,reason} in items" :key="p.part" class="placement-option" :class="{unavailable:problem,active:face}" :title="reason||undefined">
     <label>
      <input type="checkbox" :aria-label="p.part" :checked="!!face" :disabled="!!problem&&!face" @change="toggle(p)">{{p.part}}
     </label>
     <small v-if="problem">{{problem}}</small>
     <template v-else>
      <button v-if="face" type="button" class="locate" :aria-label="'定位'+p.part" :title="'在预览中定位'+p.part" @click="emit('locate',p.part)"><Crosshair :size="15"/></button>
      <small v-else>{{count}} 张</small>
      <button class="pick" type="button" :aria-label="p.part+'的印花'" :title="face?'更换印花 '+face.print_code:'选择印花'" @click="open(p)">
       <AssetPreview v-if="face" :id="face.art_asset_id" :alt="p.part"/>
       <span>{{face?.print_code||'选图'}}</span><ChevronDown :size="13"/>
      </button>
     </template>
    </div>
   </div>
  </div>
  <footer>
   <small v-if="unavailable.length">缺少区域时，到商品库「图片与模板」补画并绑定底图，再刷新模板。</small>
   <small v-if="choices.length&&needsPartCode(choices,design)">生成时使用独立组合编号。</small>
   <button v-if="otherCount" type="button" :disabled="!choices.length" @click="emit('apply')">同模板另 {{otherCount}} 组也这样贴</button>
  </footer>
  <dialog ref="dialog" aria-label="选择部位印花" @close="target=undefined">
   <header><b>{{target?.part}} · 选择印花</b><button type="button" aria-label="关闭选图" @click="dialog?.close()"><X :size="16"/></button></header>
   <label class="search"><Search :size="15"/><input autofocus v-model="query" type="search" placeholder="搜索印花编号或部位"/></label>
   <div v-if="target" class="art-grid">
    <button v-for="f in options" :key="key(f)" type="button" :aria-pressed="!!target&&chosen(target)===f" @click="assign(f)">
     <AssetPreview :id="f.art_asset_id" :alt="f.label"/>
     <b>{{f.print_code}}</b><small>{{f.main?'当前 · ':''}}{{f.label}}</small>
    </button>
    <small v-if="!options.length">没有匹配的印花</small>
   </div>
  </dialog>
 </section>
</template>
<style scoped>
.placement-picker{border-top:1px solid var(--line);padding:14px 18px;display:grid;gap:10px;min-width:0}
header,footer,label,.placement-option,.pick{display:flex;align-items:center;gap:8px;min-width:0}
header,footer{flex-wrap:wrap}
header span,small{color:var(--muted);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
header button,footer button{margin-left:auto}
button{font-size:12px}
.part-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,264px),1fr));gap:7px}
.part-list.compact{grid-template-columns:repeat(auto-fit,minmax(min(100%,184px),1fr))}
.part-list:not(:empty)+.part-list:not(:empty){margin-top:7px}
.compact .placement-option{min-height:34px;padding-block:1px}
.compact small{max-width:49%}
.placement-option{border:1px solid var(--line);border-radius:6px;padding:5px 8px;min-height:42px}
.placement-option.active,.art-grid button[aria-pressed=true]{border-color:var(--accent);background:var(--soft)}
.unavailable{color:var(--muted);border-style:dashed}
.unavailable.active small{color:var(--warn,#d88d36)}
label{flex:1;cursor:pointer;min-height:30px;overflow-wrap:anywhere;font-size:13px}
label:has(:disabled){cursor:not-allowed}
.pick,.locate{background:transparent;color:var(--accent);border:0;min-height:32px;padding:3px;gap:4px}
.pick{max-width:51%}
.pick span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pick .asset-preview{width:27px;height:27px;flex:none;border-radius:4px}
dialog{box-sizing:border-box;width:min(730px,94vw);max-height:86vh;padding:16px;background:var(--panel);color:var(--cockpit-text);border:1px solid var(--line);border-radius:10px}
dialog::backdrop{background:#0008}
.search{margin:12px 0}
.search input{flex:1;min-width:0}
.art-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px;max-height:55vh;overflow:auto}
.art-grid button{display:grid;gap:4px;min-width:0;width:100%;height:auto;white-space:normal;overflow-wrap:anywhere;padding:6px;grid-template-columns:minmax(0,1fr)}
.art-grid button:hover{border-color:var(--accent)}
</style>
