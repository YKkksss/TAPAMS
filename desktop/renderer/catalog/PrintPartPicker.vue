<script setup lang="ts">
import {computed} from 'vue'
import {facePart,defaultPart,printParts,sourceFaces,needsPartCode,initialParts,type PrintPart,type SourceFace,type PartChoice} from '../../workbench/print-parts.mjs'
import type {Template} from '../CompositionPage.vue'
import type {Design} from '../model'
import AssetPreview from '../AssetPreview.vue'

const props=defineProps<{template:Template;design:Design;prints:Design[];choices:PartChoice[];otherCount:number}>()
const emit=defineEmits<{change:[choices:PartChoice[]];apply:[]}>()
const rows=computed(()=>printParts(props.template))
const primary=computed(()=>sourceFaces(props.design))
const key=(face:PartChoice|SourceFace)=>face.version_id+':'+face.source_side
const sources=computed(()=>{
 const defaults=new Set(primary.value.map(key))
 return [...primary.value,...props.prints.flatMap(sourceFaces).filter(f=>!defaults.has(key(f)))]
})
const sourceLabels=computed(()=>{
 const labels=new Map<string,string>()
 for(const d of props.prints)for(const f of d.faces)labels.set(d.version_id+':'+f.side,facePart(f))
 return labels
})
function sourceLabel(face:SourceFace){
 return sourceLabels.value.get(key(face))||defaultPart(face.source_side)
}
function chosen(p:PrintPart){
 const c=props.choices.find(c=>c.part===p.part)
 return c&&sources.value.find(f=>key(f)===key(c))
}
function change(p:PrintPart,face?:SourceFace){
 const next=props.choices.filter(c=>c.part!==p.part)
 if(face)next.push({...p,version_id:face.version_id,source_side:face.source_side})
 emit('change',next)
}
function toggle(p:PrintPart){
 change(p,chosen(p)?undefined:primary.value.find(f=>f.source_side===p.side)||primary.value[0])
}
function select(p:PrintPart,event:Event){
 change(p,sources.value.find(f=>key(f)===(event.target as HTMLSelectElement).value))
}
</script>
<template>
 <section class="placement-picker">
  <header><b>贴在哪儿</b><small>{{design.print_code||design.label}} · 已选 {{choices.length}} 个部位</small>
   <button type="button" @click="emit('change',initialParts(template,design))">恢复默认</button></header>
  <div class="placement-grid">
   <div v-for="p in rows" :key="p.part" class="placement-option">
    <label><input type="checkbox" :checked="!!chosen(p)" @change="toggle(p)">{{p.part}}</label>
    <template v-if="chosen(p)">
     <AssetPreview :id="chosen(p)!.art_asset_id" :alt="p.part"/>
     <select :value="key(chosen(p)!)" :aria-label="p.part+'的印花'" @change="select(p,$event)">
      <option v-for="(face,i) in sources" :key="key(face)" :value="key(face)">{{i<primary.length?'当前 · ':''}}{{face.print_code}} · {{sourceLabel(face)}}</option>
     </select>
    </template>
   </div>
  </div>
  <footer><small>只贴勾选的部位，可单独换图。{{choices.length&&needsPartCode(choices,design)?'生成时使用独立组合编号。':''}}</small>
   <button v-if="otherCount" type="button" :disabled="!choices.length" @click="emit('apply')">同模板另 {{otherCount}} 组也这样贴</button></footer>
 </section>
</template>
<style scoped>
.placement-picker{border-top:1px solid var(--line);padding:14px 18px;display:grid;gap:12px;min-width:0}
header,footer,label,.placement-option{display:flex;align-items:center;gap:8px;min-width:0}
header,footer{flex-wrap:wrap}
button{margin-left:auto;font-size:12px}
small{color:var(--muted);line-height:1.6}
.placement-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:7px}
.placement-option{border:1px solid var(--line);border-radius:6px;padding:4px 8px;min-height:44px}
.placement-option:has(:checked[type=checkbox]){border-color:var(--accent);background:var(--soft)}
label{flex:1;cursor:pointer;min-height:34px;overflow-wrap:anywhere}
.placement-option>:nth-child(2){width:30px;height:30px;object-fit:contain}
select{max-width:55%;min-width:0;height:32px;font-size:12px;border:1px solid var(--line);border-radius:5px;background:var(--cockpit-input);color:var(--cockpit-text);padding:0 6px}
</style>
