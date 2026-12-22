<script setup lang="ts">
import {computed,ref} from 'vue'
import {Expand,Image as Picture} from '@lucide/vue'
import AssetPreview from './AssetPreview.vue'

const props=defineProps<{
  title:string
  images:{id:string;label:string}[]
  selected?:boolean
  selectable?:boolean
  list?:boolean
}>()
const emit=defineEmits<{select:[];open:[index:number]}>()
const current=ref(0)
const index=computed(()=>props.images[current.value]?current.value:0)
const image=computed(()=>props.images[index.value])
</script>

<template>
  <article class="media-card" :class="{selected,list}">
    <div class="stage">
      <AssetPreview v-if="image" :id="image.id" :alt="image.label+' '+title"/>
      <Picture v-else class="placeholder"/>
      <button class="open" :aria-label="'查看详情 '+title" @click="emit('open',index)"></button>
    </div>
    <input v-if="selectable" class="select" type="checkbox" :aria-label="'选择 '+title" :checked="selected" @change="emit('select')">
    <div v-if="$slots.status" class="status"><slot name="status"/></div>
    <div v-if="image" class="faces">
      <template v-if="images.length>1">
        <button v-for="(face,i) in images" :key="face.id" :aria-pressed="index===i" @click="current=i">{{face.label}}</button>
      </template>
      <span v-else>{{image.label}}</span>
    </div>
    <div class="hover-tools">
      <button title="放大预览" aria-label="放大预览" @click="emit('open',index)"><Expand/></button>
      <slot name="tools"/>
    </div>
    <div class="info">
      <div class="title">
        <button :title="title" @click="emit('open',index)">{{title}}</button>
        <slot name="menu"/>
      </div>
      <slot/>
    </div>
    <div v-if="$slots.actions" class="card-actions"><slot name="actions"/></div>
  </article>
</template>

<style scoped>
.media-card {position:relative;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr auto;border-radius:8px;border:1px solid var(--line);background:var(--panel)}
.media-card:hover {border-color:color-mix(in srgb,var(--accent) 52%,var(--line))}
.media-card.selected {border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.stage,.select,.status,.faces,.hover-tools {grid-area:1/1;z-index:1}
.stage {position:relative;z-index:auto;aspect-ratio:1.12;overflow:hidden;display:grid;place-items:center;min-width:0;width:100%;border-radius:7px 7px 0 0;background-color:color-mix(in srgb,var(--panel) 92%,var(--muted));background-image:repeating-conic-gradient(#8595a115 0 25%,transparent 0 50%);background-size:24px 24px}
.stage :deep(.asset-preview) {position:absolute;inset:0;background:none;aspect-ratio:auto;grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr)}
.stage :deep(.asset-preview img) {background:none;min-height:0;min-width:0}
.stage :deep(.asset-preview button) {position:relative;z-index:1}
.stage .open {position:absolute;inset:0;cursor:zoom-in;background:none;outline-offset:-3px}
.select,.status {align-self:start;margin:10px}
.select {justify-self:start;appearance:none;border:1px solid #c6d2d9a6;border-radius:4px;background:#10191dbb}
.select:checked {appearance:auto;accent-color:var(--accent)}
.status {justify-self:end;pointer-events:none}
.faces,.hover-tools {display:flex;align-items:center;align-self:end;gap:3px;margin:10px}
.faces {justify-self:start;padding:2px;border-radius:5px;background:#081215cc;color:#ecf3f5;font-size:11px}
.faces button,.faces span {border-radius:4px;padding:3px 7px;line-height:16px}
.faces button[aria-pressed=true] {background:#ffffff38;color:white}
.hover-tools {justify-self:end;gap:6px;opacity:0;pointer-events:none}
.media-card:is(:hover,:focus-within) .hover-tools {opacity:1;pointer-events:auto}
.hover-tools :deep(button) {padding:0;width:30px;height:30px;border-radius:6px;background:#081215e6;color:#fff}
.hover-tools :deep(button:hover) {background:var(--accent);color:var(--cockpit-bg)}
.info {padding:10px 13px 0;min-width:0}
.title,.card-actions {display:flex;align-items:center;gap:8px}
.title>button {display:block;min-width:0;flex:1;text-align:left;font-size:14px;font-weight:650;padding:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.card-actions {padding:12px 13px;align-self:end}
.list {grid-template-columns:26px 92px minmax(0,1fr) auto auto;grid-template-rows:auto;align-items:center;gap:12px;padding:10px 14px}
.list .stage {grid-column:2;border-radius:5px}
.list .select,.list .status,.list .faces {align-self:center;margin:0}
.list .status {grid-column:4}
.list .faces {grid-column:2;align-self:end;justify-self:center;margin-bottom:3px}
.list .hover-tools {display:none}
.list .info {grid-area:1/3;padding:0}
.list .card-actions {grid-area:1/5;padding:0;align-self:center;min-width:208px}
@container library (max-width:600px) {
 .list {grid-template-columns:20px 90px minmax(0,1fr);gap:8px}
 .list .status {grid-area:2/1/3/3;justify-self:start}
 .list .card-actions {grid-area:2/3;min-width:0;flex-wrap:wrap}
}
</style>
