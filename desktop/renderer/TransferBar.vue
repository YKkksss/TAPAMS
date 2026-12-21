<script setup lang="ts">
import {computed,ref} from 'vue'
import {Upload,Download,RotateCw,X} from '@lucide/vue'
import type {FileAction,Profile} from './model'
const props = defineProps<{profile:Profile}>()
const file = computed(()=>props.profile.runtime.file)
const active = computed(()=>['uploading','verifying','downloading'].includes(file.value?.state || ''))
const labels:Record<string,string> = {uploading:'上传中',verifying:'核验中',downloading:'下载中',ready:'已核验',saved:'已保存',cancelled:'已取消',failed:'传输失败'}
const errors:Record<string,string> = {exists:'文件已存在，请另选文件名',integrity:'文件核验失败，请重新选择 PNG 或 JPEG 图片'}
const warning = ref('')
async function transfer(action:FileAction) {
  warning.value = ''
  try {
    const reply = await window.pod.file(action)
    if (!reply.ok) warning.value = '文件操作不可用'
  } catch { warning.value = '文件操作失败' }
}
</script>
<template>
  <div class="transfer" aria-live="polite">
    <button class="pick" :disabled="active" @click="transfer('choose')"><Upload/>上传素材</button>
    <template v-if="file">
      <span class="filename" :title="file.name">{{file.name}}</span>
      <span :class="{danger:file.state==='failed'}">{{errors[file.error || ''] || labels[file.state]}}</span>
      <progress v-if="active" :value="file.progress" max="100" aria-label="传输进度"/>
      <button v-if="active" class="tool" title="取消传输" aria-label="取消传输" @click="transfer('cancel')"><X/></button>
      <button v-else-if="file.id && profile.permissions.includes('assetDownload')" class="tool" title="下载素材" aria-label="下载素材" @click="transfer('download')"><Download/></button>
      <button v-else-if="!file.id && file.error!=='integrity'" class="tool" title="重新上传" aria-label="重新上传" @click="transfer('retry')"><RotateCw/></button>
    </template>
    <span v-if="warning" role="alert">{{warning}}</span>
  </div>
</template>
<style scoped>
.transfer {display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px;color:var(--muted);font-size:13px}
.pick {height:36px;padding:0 12px;border:1px solid var(--line);color:var(--accent)}
.filename {max-width:min(230px,100%);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--cockpit-text)}
progress {max-width:96px;accent-color:var(--accent)}
</style>
