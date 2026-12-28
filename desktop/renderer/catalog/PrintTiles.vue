<script setup lang="ts">
import AssetPreview from '../AssetPreview.vue'
import type {Design} from '../model'

defineProps<{items:Design[],badge:(design:Design)=>string,picking?:boolean}>()
const emit=defineEmits<{pick:[design:Design]}>()
const art=defineModel<string[]>({required:true})
const printName=(p:Design)=>p.label?.trim()||'未命名印花'
</script>
<template>
 <div class="tiles print-tiles">
  <component :is="picking?'button':'label'" v-for="p in items" :key="p.version_id"
    :type="picking?'button':undefined" :title="printName(p)" @click="picking && emit('pick',p)">
   <AssetPreview v-if="p.faces[0]" :id="p.faces[0].art_asset_id" alt="印花"/>
   <input v-if="!picking" type="checkbox" :value="p.version_id" v-model="art">
   <span class="print-meta" :class="{'long-code':(p.print_code?.length||0)>8}">
    <b :title="p.print_code">{{p.print_code}}</b><em :title="badge(p)">{{badge(p)}}</em>
   </span>
   <small class="print-name">{{printName(p)}}</small>
  </component>
 </div>
</template>
<style scoped>
.tiles.print-tiles{
 display:grid;gap:10px;padding:1px;overflow:auto;scrollbar-width:thin;
   grid-template-columns:repeat(auto-fill,minmax(min(100%,clamp(130px,18%,154px)),1fr));
   max-height:386px;align-content:start;scrollbar-gutter:stable
  }
.print-tiles>:is(label,button){
 cursor:pointer;position:relative;container-type:inline-size;display:grid;grid-template-columns:minmax(0,1fr);align-content:start;
 min-width:0;gap:0;padding:0 0 8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);text-align:left
}
.print-tiles>:is(label,button):is(:hover,:focus-within){border-color:var(--accent)}
.print-tiles>label:has(:checked){border-color:var(--accent);background:var(--soft);box-shadow:inset 0 0 0 1px var(--accent)}
.print-tiles .asset-preview{
 aspect-ratio:1.16;grid-template:minmax(0,1fr)/minmax(0,1fr);padding:5px;border-radius:7px 7px 0 0;
 background:repeating-conic-gradient(#8595a115 0 25%,transparent 0 50%) 0 0/20px 20px,color-mix(in srgb,var(--panel) 92%,var(--muted))
}
.print-tiles :deep(.asset-preview img){min-width:0;min-height:0;background:none}
.print-tiles input[type=checkbox]{position:absolute;top:7px;left:7px;width:18px;height:18px;margin:0;cursor:pointer;padding:0;appearance:none;border:1px solid #c6d2d9a6;border-radius:4px;background:#10191dbb}
.print-tiles input[type=checkbox]:checked{appearance:auto;accent-color:var(--accent)}
.print-meta{display:flex;align-items:center;gap:6px;min-width:0;margin:8px 8px 4px;line-height:20px}
.print-meta b,.print-meta em{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.print-meta b{flex:none;max-width:100%;font-size:14px;font-variant-numeric:tabular-nums}
.print-meta em{margin-left:auto;padding:0 5px;border-radius:4px;background:var(--soft);color:var(--accent);font-style:normal;font-size:11px}
/* 长编号独占整行，部位移至预览右上角，避免挤压数字。 */
.print-meta.long-code b{font:600 clamp(10px,7cqi,13px)/20px Consolas,monospace}
.print-meta.long-code em{position:absolute;top:7px;right:7px;max-width:calc(100% - 40px);background:#081215d9;color:#ecf3f5}
.print-name{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:0 8px;height:34px;font-size:12px;line-height:17px;white-space:normal;overflow-wrap:anywhere}
.print-tiles label:has(:checked) b{color:var(--accent)}
</style>
