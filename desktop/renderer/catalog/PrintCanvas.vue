<script setup lang="ts">
import {ref,shallowRef,computed,onMounted,onUnmounted,watch,watchEffect} from 'vue'
import {RotateCw,LoaderCircle,RefreshCw} from '@lucide/vue'
import {clamp,type Frame,type Layer} from '../../workbench/composition-layout.mjs'
import {degrees,extent,fitted,region,adjustment,type imageLoader} from './compositionCanvas'
import type {RegionAdjustment} from '../CompositionPage.vue'

const props=defineProps<{frame:Frame;load:ReturnType<typeof imageLoader>;large?:boolean}>()
const emit=defineEmits<{change:[item:RegionAdjustment];select:[index:number];expand:[]}>()
const stage=ref<HTMLDivElement>(),canvas=ref<HTMLCanvasElement>(),visible=ref(!!props.large)
const retry=ref(0),failed=ref(false),index=ref(0),live=ref<Layer>()
const media=shallowRef<{base:HTMLImageElement;art:HTMLImageElement[]}>()
const ratio=computed(()=>props.frame.kind==='detail'&&media.value?media.value.base.naturalWidth/media.value.base.naturalHeight:1)
const area=ref({w:1,h:1})
const size=computed(()=>{
 const w=Math.min(area.value.w,area.value.h*ratio.value)
 return {width:w+'px',height:w/ratio.value+'px'}
})
let observer:IntersectionObserver|undefined,resize:ResizeObserver
onMounted(()=>{
 resize=new ResizeObserver(([e])=>{area.value={w:e.contentRect.width,h:e.contentRect.height}})
 resize.observe(stage.value!)
 if(!props.large){
  observer=new IntersectionObserver(([entry])=>{visible.value=entry.isIntersecting},{rootMargin:'100px'})
  observer.observe(stage.value!)
 }
})
onUnmounted(()=>{resize.disconnect();observer?.disconnect()})
const assets=computed(()=>[props.frame.slot.base_asset_id,...props.frame.transforms.map(t=>t.art_asset_id||(t.side==='back'&&props.frame.back||props.frame.face).art_asset_id)])
watch([()=>assets.value.join(','),visible,retry],async(_,prev,onCleanup)=>{
 let stale=false
 onCleanup(()=>{stale=true})
 media.value=undefined;failed.value=false
 if(!visible.value)return
 try{
  const [base,...art]=await Promise.all(assets.value.map((id,i)=>props.load(id,!!props.large||i>0)))
  if(!stale)media.value={base,art}
 }catch{if(!stale)failed.value=true}
},{immediate:true})
const layers=computed(()=>media.value?props.frame.transforms.map((layer,i)=>fitted(i===index.value&&live.value||layer,media.value!.art[i],ratio.value)):[])
const current=computed(()=>layers.value[index.value])
const bounds=computed(()=>current.value&&region(props.frame,current.value))
const outside=computed(()=>{
 const l=current.value,b=bounds.value
 if(!b||!l)return false
 const a=-b.rotation_deg*Math.PI/180,dx=(l.x-b.x-b.width/2)*ratio.value,dy=l.y-b.y-b.height/2
 const box=extent(l.width*ratio.value,l.height,l.angle-b.rotation_deg)
 return Math.abs(dx*Math.cos(a)-dy*Math.sin(a))*2+box.w>b.width*ratio.value+.002||
  Math.abs(dx*Math.sin(a)+dy*Math.cos(a))*2+box.h>b.height+.002
})
watchEffect(()=>{
 const el=canvas.value,m=media.value
 if(!el||!m)return
 const ctx=el.getContext('2d')!
 const scale=(props.large?1180:200)/Math.max(1,ratio.value)
 const w=Math.round(scale*ratio.value),h=Math.round(scale)
 if(el.width!==w||el.height!==h){el.width=w;el.height=h}
 ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h)
 const base=m.base,s=Math.min(w/base.naturalWidth,h/base.naturalHeight)
 const bw=base.naturalWidth*s,bh=base.naturalHeight*s
 ctx.drawImage(base,(w-bw)/2,(h-bh)/2,bw,bh)
 layers.value.forEach((l,i)=>{
  ctx.save();ctx.translate(l.x*w,l.y*h);ctx.rotate(l.angle*Math.PI/180)
  ctx.drawImage(m.art[i],-l.width*w/2,-l.height*h/2,l.width*w,l.height*h)
  ctx.restore()
 })
})
function frameStyle(l:Layer){
 return {left:l.x*100+'%',top:l.y*100+'%',width:l.width*100+'%',height:l.height*100+'%',transform:'translate(-50%,-50%) rotate('+l.angle+'deg)'}
}
const guide=computed(()=>{
 const b=bounds.value
 return b?frameStyle({...current.value,x:b.x+b.width/2,y:b.y+b.height/2,width:b.width,height:b.height,angle:b.rotation_deg}):{}
})
let drag:{id:number;start:Layer;action:string;x:number;y:number;rect:DOMRect}|undefined
function begin(e:PointerEvent,i:number,action:string){
 if(drag||e.button!==0)return
 index.value=i;emit('select',i)
 stage.value!.setPointerCapture(e.pointerId)
 drag={id:e.pointerId,start:props.frame.transforms[i],action,x:e.clientX,y:e.clientY,rect:canvas.value!.getBoundingClientRect()}
}
function move(e:PointerEvent){
 if(!drag||drag.id!==e.pointerId)return
 const {start:l,x,y,rect:r,action}=drag
 const b=bounds.value,cx=r.left+l.x*r.width,cy=r.top+l.y*r.height
 const next={...l}
 if(action==='move'){
  next.x+=(e.clientX-x)/r.width;next.y+=(e.clientY-y)/r.height
  const mx=b.x+b.width/2,my=b.y+b.height/2
  if(Math.abs(next.x-mx)*r.width<4)next.x=mx
  if(Math.abs(next.y-my)*r.height<4)next.y=my
 }else if(action==='rotate'){
  const offset=Math.atan2(e.clientY-cy,e.clientX-cx)-Math.atan2(y-cy,x-cx)
  next.angle=degrees(l.angle+offset*180/Math.PI)
  if(Math.abs(next.angle%90)<2)next.angle=Math.round(next.angle/90)*90
 }else{
  const factor=Math.hypot(e.clientX-cx,e.clientY-cy)/Math.max(1,Math.hypot(x-cx,y-cy))
  const s=clamp(factor,.01/Math.min(l.width,l.height),1/Math.max(l.width,l.height))
  next.width*=s;next.height*=s
 }
 const art=fitted(next,media.value!.art[index.value],ratio.value)
 const box=extent(art.width*ratio.value,art.height,next.angle)
 if(box.w>ratio.value+.0001||box.h>1.0001)return
 next.x=clamp(art.x,next.width/2,1-next.width/2)
 next.y=clamp(art.y,next.height/2,1-next.height/2)
 live.value=next
}
function finish(e:PointerEvent,cancel=false){
 if(!drag||drag.id!==e.pointerId)return
 drag=undefined
 const l=live.value
 if(l&&!cancel)emit('change',adjustment(props.frame,l,{x:Math.max(0,l.x-l.width/2),y:Math.max(0,l.y-l.height/2),width:l.width,height:l.height,rotation_deg:l.angle}))
 live.value=undefined
}
</script>
<template>
 <div ref="stage" class="stage" :class="{large}" @pointermove="move" @pointerup="finish" @pointercancel="finish($event,true)" @lostpointercapture="finish($event,true)" @pointerdown.self="index=-1" @dblclick="large&&emit('expand')">
  <div v-if="media" class="paper" :style="size">
   <canvas ref="canvas" aria-label="贴图效果" @pointerdown="index=-1"/>
   <template v-if="large">
    <i v-if="live" class="guide" :style="guide"></i>
    <div v-for="(l,i) in layers" :key="i" class="layer" :class="{selected:i===index}" :style="frameStyle(l)" @pointerdown.stop.prevent="begin($event,i,'move')" @dblclick.stop>
     <template v-if="index===i">
      <i v-for="corner in ['tl','tr','bl','br']" :key="corner" class="corner" :class="corner" @pointerdown.stop.prevent="begin($event,i,'resize')"/>
      <span class="rotate" title="旋转印花" @pointerdown.stop.prevent="begin($event,i,'rotate')"><RotateCw :size="14"/></span>
     </template>
    </div>
   </template>
  </div>
  <button v-else-if="failed&&large" class="retry" @click="retry++"><RefreshCw :size="16"/>重新加载图片</button>
  <span v-else-if="failed">加载失败</span>
  <LoaderCircle v-else-if="visible" class="loader" :size="18"/>
  <small v-if="large&&outside" role="status">已超出建议可印区域，仍可正常生成</small>
 </div>
</template>
<style scoped>
.stage{position:relative;display:grid;place-items:center;width:100%;height:100%;user-select:none;color:var(--muted);overflow:hidden}
.paper{position:relative;grid-area:1/1}
canvas{height:100%;width:100%;display:block}
.large canvas{box-shadow:0 2px 12px #0002;cursor:zoom-in}
.layer,.guide{position:absolute;box-sizing:border-box;touch-action:none;cursor:move}
.layer:hover{outline:1px dashed #0cb9af}
.layer.selected{outline:1.5px solid #008b89;box-shadow:0 0 0 2px #ffffffa8;z-index:1}
.guide{outline:1px dashed #00958f;pointer-events:none}
.corner,.rotate{position:absolute;display:grid;place-items:center;background:#fff;color:#007570;border:1.5px solid #008b89;border-radius:50%;width:11px;height:11px;box-shadow:0 1px 3px #0003;touch-action:none}
.corner:after{content:'';position:absolute;inset:-6px}
.tl,.tr{top:-6px}.bl,.br{bottom:-6px}.tl,.bl{left:-6px}.tr,.br{right:-6px}
.tl,.br{cursor:nwse-resize}.tr,.bl{cursor:nesw-resize}
.rotate{width:24px;height:24px;left:calc(50% - 12px);top:-37px;cursor:grab}
.rotate:after{position:absolute;content:'';width:1px;height:13px;background:#008b89;top:100%}
small{position:absolute;left:12px;bottom:12px;padding:4px 9px;border-radius:4px;background:#673718;color:#fff;pointer-events:none}
.retry{padding:6px 12px}
@media(prefers-reduced-motion:no-preference){.loader{animation:spin 1.2s linear infinite}@keyframes spin{to{transform:rotate(1turn)}}}
</style>
