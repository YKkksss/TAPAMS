<script setup lang="ts">
import {computed,ref,useId} from 'vue'
import {CircleHelp,LoaderCircle} from '@lucide/vue'
const props=defineProps<{status:string;issues:string[];missingTitle:boolean}>()
const emit=defineEmits<{inspect:[]}>()
const label=computed(()=>props.missingTitle&&props.status==='待完善'?'待补标题':props.status)
const tip=ref<HTMLElement>()
const id=useId()
function show(event:Event){
 const el=tip.value
 if(!el)return
 const rect=(event.currentTarget as HTMLElement).getBoundingClientRect()
 el.showPopover()
 const top=rect.bottom+6+el.offsetHeight<=window.innerHeight?rect.bottom+6:rect.top-el.offsetHeight-6
 el.style.top=Math.max(8,top)+'px'
 el.style.left=Math.max(8,Math.min(rect.left,window.innerWidth-el.offsetWidth-8))+'px'
}
function hide(){tip.value?.hidePopover()}
</script>

<template>
 <div class="draft-state" :data-status="status">
  <span v-if="status==='核对中'" role="status"><LoaderCircle class="spin" :size="14"/>核对中</span>
  <template v-else-if="issues.length">
   <button type="button" :aria-describedby="id" @mouseenter="show" @mouseleave="hide" @focus="show" @blur="hide"
    @keydown.esc="hide" @click="hide();emit('inspect')">{{label}} <CircleHelp :size="14"/></button>
   <div ref="tip" :id="id" role="tooltip" popover="manual" class="draft-issues">
    <strong>有 {{issues.length}} 项需要核对</strong>
    <ul><li v-for="issue in issues" :key="issue">{{issue}}</li></ul>
    <small>点击状态查看商品信息</small>
   </div>
  </template>
  <span v-else>{{label}}</span>
 </div>
</template>

<style scoped>
.draft-state,.draft-state span,.draft-state button{display:flex;align-items:center;gap:6px;font-size:12px}
.draft-state button{padding:6px 0;border:0;background:none;color:inherit;cursor:pointer;white-space:nowrap}
.draft-state button:hover,.draft-state button:focus-visible{color:var(--accent)}
.draft-state:not([data-status="核对中"]):before{content:"";width:7px;height:7px;border-radius:50%;background:#e2a33e;flex:none}
.draft-state:is([data-status="已创建采集箱"],[data-status="已发布"],[data-status="可选店"]):before{background:#30b488}
.draft-state[data-status="进行中"]:before{background:#579fea}
.draft-state[data-status="投店失败"]:before{background:#e26363}
.draft-issues{position:fixed;inset:auto;margin:0;box-sizing:border-box;width:min(310px,calc(100vw - 16px));max-height:45vh;overflow:auto;overflow-wrap:anywhere;background:var(--cockpit-panel,var(--panel));color:var(--cockpit-text);border:1px solid var(--line);box-shadow:0 6px 18px #0003;border-radius:8px;padding:14px;font-size:13px;line-height:1.6;pointer-events:none}
.draft-issues ul{margin:6px 0;padding-left:18px;list-style:disc}
.draft-issues small{color:var(--muted)}
@media(prefers-reduced-motion:no-preference){.spin{animation:rotate 1s linear infinite}@keyframes rotate{to{transform:rotate(360deg)}}}
</style>
