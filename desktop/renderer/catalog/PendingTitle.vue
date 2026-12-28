<script setup lang="ts">
import {computed,ref} from 'vue'
const props=defineProps<{job:{key:string;name:string;error?:string};busy:boolean}>()
const title=ref(''),sending=ref(false),error=ref('')
const count=computed(()=>Array.from(title.value.trim()).length)
const valid=computed(()=>count.value>=25&&count.value<=255&&/[ก-ฮ]/u.test(title.value))
async function submit(retry:boolean,pending=false){
 if(props.busy||sending.value||(!pending&&!retry&&!valid.value))return
 if(retry&&!window.confirm('仅重新生成泰语标题，图片会保留。调用算舟 AI 可能产生费用，继续吗？'))return
 sending.value=true
 error.value=''
 try{
  const id=props.job.key
  const input=pending?{op:'saveUntitled',id}:retry?{op:'retryTitle',id,confirm:true}:{op:'completeTitle',id,title:title.value.trim()}
  const reply=await window.pod.source('composition',input)
  if(!reply.ok)throw Error()
 }catch{error.value='标题未提交，请检查任务状态和连接后重试。'}
 finally{sending.value=false}
}
</script>
<template>
 <form @submit.prevent="submit(false)">
  <label>{{job.name}} · {{job.error||'图片已就绪，请补充泰语标题'}}
   <input v-model="title" placeholder="补充泰语标题" required>
  </label>
  <small>泰文 25～255 字 · 已填 {{count}}</small>
  <button type="button" :disabled="busy||sending" @click="submit(true)">仅重试标题</button>
  <button type="button" :disabled="busy||sending" @click="submit(false,true)">先存为待补标题</button>
  <button :disabled="busy||sending||!valid">保存发布稿</button>
  <span v-if="error" role="alert">{{error}}</span>
 </form>
</template>
<style scoped>
form{display:flex;align-items:end;justify-content:flex-end;flex-wrap:wrap;gap:10px;padding:12px 14px;margin:12px 0;border:1px solid var(--line);border-radius:8px;background:var(--panel)}
@container (max-width:940px){form label{flex-basis:100%}form small{margin-right:auto}}
[role=alert]{flex-basis:100%}
label{flex:1 1 350px;display:grid;gap:6px;min-width:0}
input{min-width:0;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:5px;padding:8px;font:inherit}
button{padding:0 12px;height:36px;white-space:nowrap;border-radius:6px}
button:last-of-type{background:var(--accent);color:var(--cockpit-bg);font-weight:600}
input{height:36px}
small{color:var(--muted);padding-bottom:8px}
</style>
