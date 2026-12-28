<script setup lang="ts">
import {inject,onBeforeUnmount,ref,watch} from 'vue'
import {LoaderCircle,CheckCircle2,AlertCircle,X} from '@lucide/vue'
import {compositionProgressKey} from './compositionProgress'

const feedback=inject(compositionProgressKey)!
const visible=ref(false)
let timer:ReturnType<typeof setTimeout>|undefined
watch([()=>feedback.batch,()=>feedback.status?.kind],([batch,kind],[previous,old])=>{
 clearTimeout(timer)
 if(batch!==previous||kind==='saved'||kind==='attention'||kind==='error'||old==='attention')visible.value=true
 if(kind==='saved')timer=setTimeout(()=>visible.value=false,8000)
},{immediate:true})
onBeforeUnmount(()=>clearTimeout(timer))
</script>

<template>
 <aside v-if="visible&&feedback.status" class="composition-notice" :class="feedback.status.kind" aria-label="发布稿生成进度">
  <CheckCircle2 v-if="feedback.status.kind==='saved'"/>
  <AlertCircle v-else-if="['error','attention'].includes(feedback.status.kind)"/>
  <LoaderCircle v-else class="spin"/>
  <div>
   <strong role="status">{{feedback.status.title}}</strong>
   <p>{{feedback.status.detail}}</p>
   <progress v-if="feedback.status.kind==='running'" aria-label="本批生成进度" :value="feedback.status.progress" max="100"/>
   <a v-if="feedback.status.kind==='saved'" href="#/drafts" @click="visible=false">打开商品发布稿</a>
   <a v-else-if="feedback.status.kind!=='error'" href="#/inbox" @click="visible=false">查看任务进度</a>
  </div>
  <button type="button" aria-label="关闭生成提示" @click="visible=false"><X/></button>
 </aside>
</template>
<style scoped>
.composition-notice{position:fixed;top:18px;right:20px;z-index:1000;box-sizing:border-box;width:min(358px,calc(100vw - 40px));display:flex;gap:12px;align-items:flex-start;padding:16px;border-radius:10px;background:var(--cockpit-panel,var(--panel));border:1px solid var(--line);color:var(--cockpit-text);box-shadow:0 8px 34px #0003;font-size:14px}
.composition-notice>svg{width:20px;height:20px;color:var(--accent);flex:none}
.error>svg,.attention>svg{color:var(--cockpit-danger)}
.composition-notice div{min-width:0;flex:1;overflow-wrap:anywhere}
.composition-notice p{font-size:13px;color:var(--muted);margin:5px 0 8px;line-height:1.5}
.composition-notice progress{display:block;width:100%;height:7px;margin-bottom:10px;accent-color:var(--accent)}
.composition-notice a{color:var(--accent);font-size:13px}
.composition-notice button{display:flex;background:none;color:var(--muted);border:none;padding:2px;cursor:pointer}
.composition-notice button svg{width:16px;height:16px}
@media(prefers-reduced-motion:no-preference){.spin{animation:rotate 1s linear infinite}@keyframes rotate{to{transform:rotate(360deg)}}}
</style>
