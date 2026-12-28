<script setup lang="ts">
import {colorName} from './tk'

defineProps<{shades:[string,string|undefined][]}>()
const colors=defineModel<string[]>({required:true})
// 色点只用于预览，勾选和生成仍使用原始颜色编码。
const swatches=new Map([
 ['black','#191b20'],['white','#ffffff'],['lightgrey','#cbd0d4'],['grey','#90979e'],
 ['apricot','#f1d4ae'],['beige','#e6d9c5'],['khaki','#c2aa80'],['brown','#88583d'],['darkbrown','#623d30'],
 ['pink','#efa8bf'],['purple','#ae8fdb'],['red','#e45154'],['orange','#f29549'],['yellow','#efc35b'],
 ['green','#53a878'],['blue','#4988da'],['lightblue','#94caf1'],['darkblue','#254577'],['royalblue','#3368de']
])
</script>
<template>
  <div class="color-options" role="group" aria-label="适用颜色">
   <label v-for="[code,label] in shades" :key="code" class="color-option" :title="label||code">
    <span class="color-swatch" aria-hidden="true" :style="{backgroundColor:swatches.get(colorName(label||''))??swatches.get(colorName(code))}"></span>
    <span class="color-name">{{label||code}}</span>
    <input type="checkbox" v-model="colors" :value="code">
   </label>
  </div>
</template>
<style scoped>
 .color-options{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,max(110px,18%)),1fr));gap:8px}
 .color-option{
  display:grid;grid-template-columns:16px minmax(0,1fr) 16px;align-items:center;gap:7px;
  height:40px;padding:0 10px;border:1px solid var(--line);border-radius:7px;background:var(--panel);
  cursor:pointer;transition:border-color .15s,background .15s
 }
 .color-option:has(:checked){border-color:color-mix(in srgb,var(--accent) 48%,var(--line));background:var(--soft)}
 .color-option:is(:hover,:focus-within){border-color:var(--accent)}
 .color-swatch{width:16px;height:16px;border:1px solid color-mix(in srgb,var(--cockpit-text) 26%,transparent);border-radius:50%;background:var(--muted)}
 .color-name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500}
 .color-option input{width:16px;height:16px;margin:0;padding:0;accent-color:var(--accent)}
.color-option{font-size:13px}
</style>
