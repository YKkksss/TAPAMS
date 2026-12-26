<script setup lang="ts">
import {onMounted,onUnmounted,ref} from 'vue'
import {Image,RotateCcw} from '@lucide/vue'
import AssetPreview from './AssetPreview.vue'

const props=defineProps<{source:'echotik'|'temu';itemId:string;index:number;alt:string;originalOnClick?:boolean}>()
const frame=ref<HTMLSpanElement>()
const assetID=ref('')
const loading=ref(false)
const failed=ref(false)
const attempt=ref(0)
const original=ref(false)
let observer:IntersectionObserver|undefined
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))

async function materialize(){
  if(loading.value||assetID.value)return
  loading.value=true
  failed.value=false
  try {
    for(let retry=0;retry<3;retry++){
      try {
        const result=await window.pod.sourceImageAsset(props.source,props.itemId,props.index)
        if(result.ok){assetID.value=result.value.asset_id;return}
      } catch {}
      if(retry<2) await wait(450*(retry+1))
    }
    failed.value=true
  } finally { loading.value=false }
}
function toggleOriginal(event:MouseEvent){
  const inDetail=(event.currentTarget as HTMLElement).closest('.detail-images')!==null
  if((props.originalOnClick!==true&&!inDetail)||!assetID.value)return
  if(inDetail)event.stopPropagation()
  original.value=!original.value
}

onMounted(()=>{
  if(!frame.value)return
  if('IntersectionObserver' in window){
    observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))void materialize()},{rootMargin:'240px'})
    observer.observe(frame.value)
  }else void materialize()
})
onUnmounted(()=>observer?.disconnect())
</script>

<template>
  <span ref="frame" class="source-image-preview" :class="{clickable:props.originalOnClick===true&&assetID}" :title="props.originalOnClick===true&&assetID?(original?'点击查看缩略图':'点击查看原图'):undefined" @click="toggleOriginal">
    <AssetPreview v-if="assetID" :id="assetID" :alt="alt" :original="original" />
    <!-- 图片组件通常位于商品卡片的可点击区域内，必须阻止事件冒泡，避免重试同时打开详情。 -->
    <button v-else-if="failed" type="button" :title="'重新加载 '+alt" :aria-label="'重新加载 '+alt" @click.stop.prevent="attempt++;void materialize()"><RotateCcw :size="16"/>重试</button>
    <Image v-else :size="20" aria-label="图片加载中" />
  </span>
</template>

<style scoped>
.source-image-preview{display:grid;place-items:center;width:100%;height:100%;min-height:32px;aspect-ratio:1;overflow:hidden;background:var(--cockpit-input);color:var(--muted)}
.source-image-preview :deep(.asset-preview){width:100%;height:100%;min-height:32px;aspect-ratio:auto}
.source-image-preview.clickable{cursor:zoom-in}
.source-image-preview button{display:inline-flex;align-items:center;gap:4px;font-size:12px}
</style>
