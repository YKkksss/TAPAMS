<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import type {CollectBoxItem} from './model'
import {recoveryInput} from './collectTasks'

const props=defineProps<{rows:CollectBoxItem[]}>()
const emit=defineEmits<{refresh:[]}>()
const request=computed(()=>recoveryInput(props.rows))
const expanded=ref(false),checking=ref(false),code=ref(''),message=ref(''),released=ref(false)
function reset(){
 expanded.value=false
 code.value=''
 message.value=''
}
watch(()=>JSON.stringify(request.value),reset)
async function verify(){
 const data=request.value
 if(!data||checking.value||released.value||code.value!==data.print_code)return
 checking.value=true
 message.value=''
 try{
  const reply=await window.pod.source<{released:boolean}>('composition',{op:'confirmCollectAbsent',...data,confirmed_absent:true})
  if(!reply.ok){
   message.value=reply.detail||'未能确认结果，请刷新任务详情。'
   return
  }
  if(!reply.value?.released)throw Error()
  released.value=true
  emit('refresh')
 }catch{
  message.value='未收到完整回执，请刷新任务详情。'
 }finally{checking.value=false}
}
</script>
<template>
 <div v-if="request" class="recovery">
  <p v-if="released" role="status">已核实未创建，请返回发布稿重新预检。</p>
  <button v-else-if="!expanded" class="action-button" @click="expanded=true">核实未创建</button>
  <form v-else @submit.prevent="verify">
   <strong>确认 {{rows.length}} 家店铺均未创建？</strong>
   <p>请先在妙手采集箱的全部状态中核对商品和店铺。若仍不确定，请保留待核实状态，避免重复创建。</p>
   <p>系统会复查采集箱。通过后可重新选店预检，不会自动创建或上架。</p>
   <div class="controls">
    <label>输入印花编号 {{request.print_code}} 确认 <input v-model.trim="code" aria-label="确认印花编号" :disabled="checking" autocomplete="off" /></label>
    <button type="button" class="action-button" :disabled="checking" @click="reset">取消</button>
    <button type="submit" class="action-button" :disabled="checking||code!==request.print_code">{{checking?'正在复查妙手…':'确认未创建，恢复预检'}}</button>
   </div>
   <p v-if="message" role="alert">{{message}}</p>
  </form>
 </div>
</template>
<style scoped>
.recovery{border-top:1px solid var(--line);padding-top:12px;font-size:12px}
p{margin:6px 0;color:var(--muted);line-height:1.6}
.controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
input,button{font:inherit;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);padding:6px 10px;border-radius:6px}
input{width:108px}
button:enabled{cursor:pointer}
button:enabled:hover,button[type=submit]:enabled{color:var(--accent);border-color:var(--accent)}
button:disabled{opacity:.55}
p[role=alert]{color:var(--cockpit-danger)}
</style>
