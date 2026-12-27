<script setup lang="ts">
import {onMounted,onUnmounted,ref,watch} from 'vue'
import {Image,RotateCcw} from '@lucide/vue'

const props=defineProps<{id:string;alt:string;original?:boolean}>()
const emit=defineEmits<{availability:[id:string,ready:boolean]}>()
const frame=ref<HTMLSpanElement>()
const visible=ref(false)
const attempt=ref(0)
const url=ref('')
const failed=ref(false)
watch(failed,value=>{if(value)emit('availability',props.id,false)})
const observer=new IntersectionObserver(entries=>{
  visible.value=entries.some(entry=>entry.isIntersecting)
},{rootMargin:'180px'})
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
onMounted(()=>{if(frame.value) observer.observe(frame.value)})
onUnmounted(()=>observer.disconnect())

watch([()=>props.id,visible,attempt,()=>props.original],async ([id,show,,original],previous,onCleanup)=>{
  if (previous[0]!==id || previous[2]!==attempt.value || previous[3]!==original) {
    failed.value=false
    url.value=''
  }
  if (!show || url.value || failed.value) return
  let stale=false
  onCleanup(()=>{stale=true})
  for(let retry=0;retry<3;retry++){
    try {
      const result=await (original ? window.pod.assetOriginal(id) : window.pod.assetPreview(id))
      if (stale) return
      if (result.ok){url.value=result.value;return}
    } catch {
      if (stale) return
    }
    if(retry<2) await wait(450*(retry+1))
  }
  if (!stale) failed.value=true
})
</script>

<template>
  <span ref="frame" class="asset-preview">
    <!-- 预览重试按钮可能嵌套在卡片或详情点击区域内，不应触发外层点击。 -->
    <button v-if="failed" type="button" :title="'重新加载 '+alt" :aria-label="'重新加载 '+alt" @click.stop.prevent="attempt++"><RotateCcw/>重试</button>
    <img v-else-if="url" :src="url" :alt="alt" @load="emit('availability',id,true)" @error="failed=true"/>
    <Image v-else :size="20" aria-label="图片加载中"/>
  </span>
</template>

<style scoped>
.asset-preview {display:grid;place-items:center;width:100%;aspect-ratio:1;overflow:hidden;background:var(--cockpit-input);color:var(--muted)}
img {display:block;width:100%;height:100%;object-fit:contain;background:#fff}
.asset-preview button {font-size:12px;gap:4px;flex-wrap:wrap}
</style>
