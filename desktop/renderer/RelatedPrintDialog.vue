<script setup lang="ts">
import {computed,onMounted,ref} from 'vue'
import {X} from '@lucide/vue'
import type {Design} from './model'
import AssetPreview from './AssetPreview.vue'
import {designParts} from '../workbench/print-parts.mjs'

const props=defineProps<{items:Design[];current:Design[];mode:'variation'|'compose';blocked?:Record<string,string>}>()
const emit=defineEmits<{confirm:[ids:string[]];cancel:[]}>()
const el=ref<HTMLDialogElement>()
const allowed=computed(()=>props.items.filter(d=>!props.blocked?.[d.version_id]).map(d=>d.version_id))
const chosen=ref([...allowed.value])
const checked=computed(()=>chosen.value.filter(id=>allowed.value.includes(id)))
const all=computed(()=>allowed.value.length>0&&checked.value.length===allowed.value.length)
const count=computed(()=>props.current.length+checked.value.length)
const limit=computed(()=>props.mode==='variation'&&count.value>20)
const action=computed(()=>props.mode==='compose'?'贴图':'裂变')
onMounted(()=>el.value?.showModal())
</script>

<template>
 <dialog ref="el" class="related-prints" aria-label="选择关联印花" @cancel.prevent="emit('cancel')">
  <header><h3>检测到 {{items.length}} 个关联印花</h3><button type="button" aria-label="关闭" @click="emit('cancel')"><X :size="16"/></button></header>
  <p v-if="current.length===1">当前印花 · {{current[0].print_code||'未发号'}} · {{designParts(current[0])}}</p>
  <p v-else>已选 {{current.length}} 个印花</p>
  <p>{{mode==='variation'?'每一组裂变结果独立关联，各部位分别生成和审核。':'按部位匹配模板，确认后可单独调整、换图或移除。'}}</p>
  <label class="all"><input type="checkbox" :checked="all" :indeterminate="!!checked.length&&!all" :disabled="!allowed.length" @change="chosen=all?[]:[...allowed]">全选可用 · {{checked.length}} / {{allowed.length}}</label>
  <div class="tiles">
   <label v-for="d in items" :key="d.version_id" :class="{selected:checked.includes(d.version_id),blocked:blocked?.[d.version_id]}">
    <input v-model="chosen" type="checkbox" :value="d.version_id" :disabled="!!blocked?.[d.version_id]">
    <AssetPreview :id="d.faces[0].art_asset_id" :alt="designParts(d)"/>
    <b>{{designParts(d)}}</b><span>{{d.print_code||'未发号'}}</span>
    <small v-if="blocked?.[d.version_id]">{{blocked[d.version_id]}}</small>
   </label>
  </div>
  <p v-if="limit" role="alert">单批最多 20 个印花，请减少勾选。</p>
  <footer>
   <button type="button" @click="emit('cancel')">取消</button>
   <button type="button" @click="emit('confirm',[])">仅使用当前印花</button>
   <button type="button" class="primary" :disabled="limit" @click="emit('confirm',checked)">确认{{action}} · {{count}} 个</button>
  </footer>
 </dialog>
</template>

<style scoped>
.related-prints{width:min(650px,90vw);max-height:85vh;background:var(--cockpit-bg);color:var(--cockpit-text,inherit);border:1px solid var(--line);padding:22px;border-radius:12px}
dialog::backdrop{background:#0009}
header,footer,.all{display:flex;align-items:center;gap:10px}
header{justify-content:space-between}
h3{margin:0;font-size:17px}
p{color:var(--muted);margin:9px 0;font-size:13px}
.all{margin:17px 0 9px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(126px,1fr));gap:10px;overflow:auto;max-height:46vh}
.tiles label{position:relative;display:grid;gap:5px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:9px;cursor:pointer;align-content:start}
.tiles .selected{border-color:var(--accent);background:var(--soft)}
.tiles input{position:absolute;left:12px;top:12px;z-index:1}
input{accent-color:var(--accent)}
.tiles label>:nth-child(2){height:122px;width:100%;display:grid;place-items:center;overflow:hidden}
.tiles :deep(img){width:100%;height:100%;object-fit:contain;max-height:122px}
.tiles .blocked{cursor:default;opacity:.65}
small,[role=alert]{color:var(--warn,#d89139)}
footer{justify-content:flex-end;margin-top:18px;flex-wrap:wrap}
button{border:1px solid var(--line);border-radius:6px;padding:8px 11px;color:inherit;background:var(--panel);cursor:pointer}
button:disabled{opacity:.5}
.primary{background:var(--accent);color:var(--cockpit-bg);font-weight:650}
</style>
