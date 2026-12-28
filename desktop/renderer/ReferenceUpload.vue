<script setup lang="ts">
import {computed,onUnmounted,ref} from 'vue'
import {CloudUpload,ImagePlus,Images,Minus,Plus,ScanLine,Sparkles,Trash2,X,ZoomIn} from '@lucide/vue'
import type {ManualPlan} from './model'

type Pick={file:File;url:string;key:string}
const props=defineProps<{mayExtract:boolean}>()
const emit=defineEmits<{submitted:[group:string]}>()
const modal=ref<HTMLDialogElement>(), picker=ref<HTMLInputElement>()
const picks=ref<Pick[]>([]), focusImage=ref<Pick>()
const count=ref(5), dragging=ref(false), reading=ref(false), sending=ref(false)
const message=ref(''),confirming=ref(false)
const disabled=computed(()=>!picks.value.length||reading.value||sending.value)
const size=(bytes:number)=>bytes<1048576?Math.ceil(bytes/1024)+' KB':(bytes/1048576).toFixed(1)+' MB'
const bytes=computed(()=>picks.value.reduce((n,p)=>n+p.file.size,0))
let session=0
function clear(){
  session++
  for(const item of picks.value)URL.revokeObjectURL(item.url)
  picks.value=[]
  focusImage.value=undefined
  message.value=''
  dragging.value=reading.value=confirming.value=false
}
onUnmounted(clear)
function open(files?:File[]){
  if(modal.value?.open||sending.value)return
  clear()
  count.value=5
  modal.value?.showModal()
  if(files?.length)void add(files)
}
defineExpose({open})
function close(){
  if(sending.value)return
  if(focusImage.value){focusImage.value=undefined;return}
  if(confirming.value){confirming.value=false;return}
  modal.value?.close()
  clear()
}
function remove(index:number){
  const [item]=picks.value.splice(index,1)
  URL.revokeObjectURL(item.url)
  message.value=''
}
function readPicker(){
  const input=picker.value
  if(!input)return
  const files=Array.from(input.files||[])
  input.value=''
  void add(files)
}
async function add(files:File[]){
  dragging.value=false
  if(reading.value||sending.value||!files.length)return
  const run=session
  reading.value=true
  message.value=''
  let invalid=0,duplicates=0,overflow=0
  try{
    // 串行读取文件，限制大批量选择时的峰值内存。关闭弹窗后丢弃尚未返回的结果。
    for(const file of files){
      if(run!==session)return
      if(picks.value.length>=100){overflow++;continue}
      if(!/\.(png|jpe?g)$/i.test(file.name)||!file.size||file.size>64*1024*1024){invalid++;continue}
      let url=''
      try{
        const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))
        if(run!==session)return
        const key=digest.join('-')
        if(picks.value.some(item=>item.key===key)){duplicates++;continue}
        url=URL.createObjectURL(file)
        const img=new Image()
        img.src=url
        await img.decode()
        if(run!==session)return
        if(img.naturalWidth*img.naturalHeight>32000000){invalid++;continue}
        picks.value.push({file,key,url})
        url=''
      }catch{invalid++}
      finally{if(url)URL.revokeObjectURL(url)}
    }
    if(run===session)message.value=[
      duplicates&&('已跳过 '+duplicates+' 张重复图片'),
      invalid&&('有 '+invalid+' 个文件无法读取、格式不支持或尺寸超限'),
      overflow&&('超过 100 张，未添加 '+overflow+' 个文件')
    ].filter(Boolean).join(' · ')
  }finally{if(run===session)reading.value=false}
}
async function submit(mode:ManualPlan['mode']){
  if(disabled.value||(mode!=='upload'&&!props.mayExtract))return
  if(mode==='variation'&&!confirming.value){confirming.value=true;return}
  sending.value=true
  const plan:ManualPlan=mode==='variation'?{mode,variations:count.value}:{mode}
  try{
    const result=await window.pod.drop(picks.value.map(item=>item.file),true,plan)
    if(!result.ok)message.value=result.detail||'无法提交上传，请检查权限或稍后重试。'
    else if(result.value==='limit')message.value='上传队列已满，请等待任务完成或减少图片数量。'
    else if(result.value){
      emit('submitted',result.value)
      modal.value?.close()
      clear()
    }else message.value='没有可上传的文件，请重新选择。'
  }catch{message.value='无法读取本地文件，请重新选择。'}
  finally{sending.value=false;confirming.value=false}
}
</script>

<template>
  <dialog ref="modal" class="upload-dialog" aria-labelledby="upload-title" @cancel.prevent="close" @dragover.prevent @drop.prevent>
    <header>
      <span class="mark"><Images :size="21"/></span>
      <h2 id="upload-title">{{focusImage?'图片预览':confirming?'确认抠图与裂变':'上传参考图片'}}</h2>
      <button aria-label="关闭" class="icon" :disabled="sending" @click="close"><X/></button>
    </header>
    <div v-if="focusImage" class="preview">
      <img :src="focusImage.url" :alt="focusImage.file.name">
      <strong>{{focusImage.file.name}}</strong>
    </div>
    <div v-else-if="confirming" class="confirm">
      <Sparkles :size="30"/>
      <h3>为 {{picks.length}} 张参考图提取印花，每款裂变 {{count}} 组</h3>
      <p>按每图提取一款估算，预计生成 <b>{{picks.length*count}}</b> 组裂变图。正背同框或包含多个印花时，实际生成张数可能更多。</p>
      <p>AI 检测、抠图和裂变可能产生费用。已提取或处理中的图片会跳过，不重复提交。</p>
    </div>
    <div v-else class="content">
      <input ref="picker" hidden type="file" multiple accept=".jpg,.jpeg,.png" @change="readPicker">
      <button class="target" :class="{dragging}" :disabled="reading||sending" @click="picker?.click()" @dragover.prevent="dragging=true" @dragleave="dragging=false" @drop.prevent.stop="add(Array.from($event.dataTransfer?.files||[]))">
        <span class="drop-icon"><ImagePlus :size="26"/></span>
        <strong>{{dragging?'松开添加图片':reading?'正在检查图片…':picks.length?'继续添加图片':'点击选择图片'}}<span v-if="!reading&&!dragging">，或拖拽到这里</span></strong>
        <small>JPG、PNG · 单张不超过 64 MB · 最多 100 张</small>
      </button>
      <p v-if="message" class="alert" role="status">{{message}}</p>
      <template v-if="picks.length">
        <div class="list-title">
          <b>已选图片</b><span class="badge">{{picks.length}}</span><small>{{size(bytes)}}</small>
          <button :disabled="sending||reading" @click="clear">清空全部</button>
        </div>
        <ul aria-label="已选图片">
          <li v-for="(item,i) in picks" :key="item.key">
            <button class="file" :disabled="sending" @click="focusImage=item">
              <img :src="item.url" alt=""><strong :title="item.file.name">{{item.file.name}}</strong>
              <ZoomIn :size="15"/>
            </button>
            <small>{{size(item.file.size)}}</small>
            <button class="icon delete" :aria-label="'移除 '+item.file.name" :disabled="sending||reading" @click="remove(i)"><Trash2/></button>
          </li>
        </ul>
      </template>
      <div v-if="mayExtract" class="quantity">
        <Sparkles :size="17"/>
        <div><b>每款裂变数量</b><small>仅用于「上传并抠图+裂变」</small></div>
        <div class="stepper">
          <button aria-label="减少裂变数量" :disabled="count<=5||sending" @click="count--"><Minus/></button>
          <output>{{count}} 组</output>
          <button aria-label="增加裂变数量" :disabled="count>=10||sending" @click="count++"><Plus/></button>
        </div>
      </div>
    </div>
    <footer v-if="!focusImage">
      <template v-if="confirming">
        <button :disabled="sending" @click="close">返回</button>
        <button class="accent" :disabled="sending" @click="submit('variation')">确认上传并生成</button>
      </template>
      <template v-else>
        <button :disabled="disabled" @click="submit('upload')"><CloudUpload/>仅上传</button>
        <button v-if="mayExtract" class="outline" :disabled="disabled" @click="submit('extract')"><ScanLine/>上传并抠图</button>
        <button v-if="mayExtract" class="accent" :disabled="disabled" @click="submit('variation')"><Sparkles/>上传并抠图+裂变</button>
      </template>
    </footer>
  </dialog>
</template>

<style scoped>
.upload-dialog{
  --tint:color-mix(in srgb,var(--accent) 8%,var(--panel));
  width:min(646px,calc(100vw - 32px));max-height:calc(100dvh - 36px);padding:0;
  background:var(--panel);color:var(--cockpit-text);border:1px solid var(--line);border-radius:15px;
  box-shadow:0 24px 90px #0005;overflow:hidden
}
.upload-dialog[open]{display:flex;flex-direction:column}
.upload-dialog::backdrop{background:#03090ec2;backdrop-filter:blur(6px)}
header,footer,.list-title,li,.quantity,.stepper,.file{display:flex;align-items:center;gap:10px}
header,footer{padding:16px 22px;flex:none}
header{border-bottom:1px solid var(--line)}
h2{font-size:18px;margin:0}
.mark,.drop-icon{display:grid;place-items:center;background:var(--tint);color:var(--accent);border-radius:10px;width:36px;height:36px}
button{font:inherit;border:1px solid transparent;cursor:pointer;background:transparent;transition:background .15s,border-color .15s}
button:disabled{cursor:default;opacity:.48}
button:focus-visible{outline-offset:-2px}
.icon{padding:6px;color:var(--muted);border-radius:7px}
header .icon,.list-title button,.stepper{margin-left:auto}
.content,.confirm,.preview{padding:20px 22px;overflow:auto;min-height:0}
.target{flex-direction:column;width:100%;padding:19px 12px;border-radius:11px;gap:6px;color:var(--accent);
  border:1px dashed color-mix(in srgb,var(--accent) 52%,var(--line));
  background:radial-gradient(ellipse at center,var(--tint),transparent 92%),var(--cockpit-input)}
.target:hover:not(:disabled),.target.dragging{background:var(--tint);border-color:var(--accent)}
.target>*{pointer-events:none}
.target strong span{color:var(--cockpit-text);font-weight:500}
.drop-icon{margin-bottom:4px;width:44px;height:44px;border:1px solid color-mix(in srgb,var(--accent) 22%,transparent);border-radius:13px}
small,.list-title button,.confirm p{color:var(--muted);font-size:12px}
.alert{margin:10px 0 0;font-size:13px;color:var(--cockpit-danger)}
.list-title{margin:15px 0 8px;gap:8px}
.badge{padding:1px 8px;border-radius:20px;font-size:12px;color:var(--accent);background:var(--tint)}
.list-title button{padding:5px}
ul{list-style:none;padding:0;margin:0;max-height:300px;overflow:auto;overscroll-behavior:contain;border:1px solid var(--line);border-radius:10px}
li{padding:8px 10px;background:var(--cockpit-input)}
li+li{border-top:1px solid var(--line)}
.file{padding:0;min-width:0;flex:1;justify-content:flex-start;font-size:13px}
.file strong,.preview strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.file img{width:42px;height:42px;border-radius:6px;object-fit:contain;background:var(--panel)}
.file svg{opacity:0;flex:none}
.file:hover svg{opacity:1}
li small{font-variant-numeric:tabular-nums;white-space:nowrap}
.delete:hover:not(:disabled){color:var(--cockpit-danger)}
.quantity{margin-top:18px;gap:9px;font-size:13px}
.quantity>svg,.confirm>svg,.confirm b,.file:hover{color:var(--accent)}
.quantity small{display:block;margin-top:2px}
.stepper{border:1px solid var(--line);background:var(--cockpit-input);border-radius:8px;padding:3px;gap:4px;flex:none}
.stepper button{padding:5px;color:var(--accent);border-radius:5px}
.stepper button svg{width:15px;height:15px}
output{min-width:43px;text-align:center;font-weight:600}
footer{justify-content:flex-end;border-top:1px solid var(--line);background:color-mix(in srgb,var(--cockpit-input) 48%,var(--panel))}
footer button{border-color:var(--line);padding:10px 14px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap}
footer button svg{width:16px;height:16px}
.outline{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 45%,var(--line))}
.accent,.accent:hover:not(:disabled){color:var(--cockpit-bg,#081b16);background:var(--accent)}
.accent:hover:not(:disabled){filter:brightness(1.06)}
.preview,.confirm{text-align:center}
.preview img{display:block;width:100%;height:min(60vh,570px);object-fit:contain;margin-bottom:12px}
.preview strong{display:block}
.confirm{padding:28px 32px}
.confirm h3{margin:12px 0;font-size:17px}
.confirm p{font-size:14px;line-height:1.8;margin:8px 0}
@media(max-height:790px){
  header,footer{padding-block:12px}
  .content{padding-block:14px}
  .target{padding-block:12px}
  .quantity,.list-title{margin-top:12px}
}
@media(max-width:570px){
  header,footer,.content{padding:14px}
  footer{flex-wrap:wrap;gap:6px}
  footer button{flex:1;padding:9px}
  .quantity>svg{display:none}
  .quantity small{max-width:140px}
}
</style>
