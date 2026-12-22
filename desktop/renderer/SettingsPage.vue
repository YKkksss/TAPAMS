<script setup lang="ts">
import {computed, onMounted, reactive, ref} from 'vue'
import {Sun,Moon,Check,Monitor,Palette,KeyRound,Save,Trash2,ShieldCheck,RefreshCw} from '@lucide/vue'
import type {Profile,Appearance,IntegrationConfig} from './model'

const props = defineProps<{profile:Profile|null; look:Appearance}>()
defineEmits<{change:[Partial<Appearance>]}>()

const states:Record<string,string> = {online:'在线',offline:'离线',active:'已启用',disabled:'已停用',readonly:'只读会话'}
const accents = {ocean:'海洋青', emerald:'翡翠绿', violet:'星云紫'}
const fieldNames:Record<string,string> = {username:'用户名', password:'密码', api_key:'API Key', app_key:'AppKey', app_secret:'AppSecret'}
const integrations = ref<IntegrationConfig[]>([])
const loading = ref(false)
const loadError = ref('')
const saving = reactive<Record<string,boolean>>({})
const feedback = reactive<Record<string,string>>({})
const drafts = reactive<Record<string,Record<string,string>>>({})
const canEdit = computed(() => !!props.profile?.permissions.includes('saveIntegrationSettings'))

function fieldLabel(key:string) { return fieldNames[key] || key }
function fieldPlaceholder(field:{key:string;configured:boolean;masked_value?:string}) { return field.configured ? `${field.masked_value || '已配置'}（留空保持不变）` : `请输入${fieldLabel(field.key)}` }
function ensureDraft(item:IntegrationConfig) {
  drafts[item.provider] ||= {}
  for (const field of item.credential_fields) drafts[item.provider][field.key] ||= ''
}
async function loadIntegrations() {
  loading.value = true
  loadError.value = ''
  const result = await window.pod.integrations()
  if (result.ok) {
    integrations.value = result.value
    for (const item of result.value) ensureDraft(item)
  } else loadError.value = result.error === 'offline' ? '服务暂不可用，无法读取 API 配置。' : '读取 API 配置失败，请稍后重试。'
  loading.value = false
}
async function save(item:IntegrationConfig) {
  if (!canEdit.value || saving[item.provider]) return
  const fields = Object.fromEntries(Object.entries(drafts[item.provider] || {}).filter(([,value]) => value.trim() !== ''))
  if (!Object.keys(fields).length) { feedback[item.provider] = '请输入需要新增或更新的凭据。'; return }
  saving[item.provider] = true
  feedback[item.provider] = ''
  const result = await window.pod.saveIntegration(item.provider, fields)
  if (result.ok) {
    const index = integrations.value.findIndex(value => value.provider === item.provider)
    if (index >= 0) integrations.value[index] = result.value
    for (const key of Object.keys(drafts[item.provider] || {})) drafts[item.provider][key] = ''
    feedback[item.provider] = '已保存，凭据已在服务端加密。'
  } else feedback[item.provider] = result.error === 'denied' ? '当前账号没有修改权限。' : '保存失败，请检查服务状态和填写内容。'
  saving[item.provider] = false
}
async function remove(item:IntegrationConfig) {
  if (!canEdit.value || saving[item.provider] || !item.configured) return
  if (!window.confirm(`确定清除 ${item.label} 的共享凭据吗？`)) return
  saving[item.provider] = true
  const result = await window.pod.deleteIntegration(item.provider)
  if (result.ok) {
    const index = integrations.value.findIndex(value => value.provider === item.provider)
    if (index >= 0) integrations.value[index] = {...integrations.value[index],configured:false,state:'not_configured',credential_fields:integrations.value[index].credential_fields.map(field => ({...field,configured:false,masked_value:''}))}
    feedback[item.provider] = '已清除该服务的共享凭据。'
  } else feedback[item.provider] = '清除失败，请稍后重试。'
  saving[item.provider] = false
}
onMounted(() => { void loadIntegrations() })
</script>

<template>
  <section>
    <h2><Monitor/>设备与连接</h2>
    <dl>
      <dt v-if="!profile">服务器</dt><dd v-if="!profile">未连接</dd>
      <template v-if="profile">
        <dt>本机名称</dt><dd>{{profile.label}}</dd>
        <dt>设备状态</dt><dd>{{states[profile.state] || profile.state}}</dd>
        <dt>最近心跳</dt><dd>{{profile.lastSeen ? new Date(profile.lastSeen).toLocaleString('zh-CN') : '未上报'}}</dd>
        <dt>本机任务</dt><dd>{{profile.runtime.task==='running'?'执行中 '+profile.runtime.progress+'%':profile.runtime.task==='interrupted'?'执行中断，等待核对':'空闲'}}</dd>
        <dt>客户端版本</dt><dd>{{profile.version}}</dd>
      </template>
    </dl>
  </section>
  <section>
    <h2><KeyRound/>第三方 API 配置</h2>
    <p class="settings-help"><ShieldCheck/>凭据按公司工作空间共享，保存后只在服务端以加密密文保存；页面只显示脱敏结果。</p>
    <div v-if="loading" class="api-loading">正在读取配置…</div>
    <div v-else-if="loadError" class="api-error" role="alert">{{loadError}} <button class="tool" title="重新读取" aria-label="重新读取" @click="loadIntegrations"><RefreshCw/></button></div>
    <div v-else class="api-grid">
      <article v-for="item in integrations" :key="item.provider" class="api-card">
        <div class="api-card-head"><div><strong>{{item.label}}</strong><small>{{item.configured ? '已配置' : '未配置'}}</small></div><span class="api-state" :data-configured="item.configured"><Check v-if="item.configured"/> {{item.configured ? '已保存' : '待填写'}}</span></div>
        <p class="api-note">{{item.note}}</p>
        <code v-if="item.base_url" class="api-endpoint">{{item.base_url}}</code>
        <label v-for="field in item.credential_fields" :key="field.key" class="api-field"><span>{{fieldLabel(field.key)}}</span><input v-model="drafts[item.provider][field.key]" :type="field.secret ? 'password' : 'text'" autocomplete="off" :placeholder="fieldPlaceholder(field)"></label>
        <div class="api-actions"><button class="primary api-save" :disabled="!canEdit || saving[item.provider]" @click="save(item)"><Save/> {{saving[item.provider] ? '保存中…' : '保存配置'}}</button><button v-if="item.configured" class="tool" title="清除共享凭据" aria-label="清除共享凭据" :disabled="!canEdit || saving[item.provider]" @click="remove(item)"><Trash2/></button></div>
        <small v-if="feedback[item.provider]" class="api-feedback" role="status">{{feedback[item.provider]}}</small>
      </article>
    </div>
    <p v-if="!canEdit" class="settings-help">当前账号可以使用已配置的服务，但没有修改共享凭据的权限。</p>
  </section>
  <section>
    <h2><Palette/>外观</h2>
    <div class="option">主题<div class="choice"><button :aria-pressed="look.theme==='dark'" @click="$emit('change',{theme:'dark'})"><Moon/>深海黑</button><button :aria-pressed="look.theme==='light'" @click="$emit('change',{theme:'light'})"><Sun/>雾光白</button></div></div>
    <div class="option">强调色<div class="swatches"><button v-for="(name,key) in accents" :key="key" :class="key" :aria-label="name" :title="name" :aria-pressed="look.accent===key" @click="$emit('change',{accent:key})"><Check v-if="look.accent===key"/></button></div></div>
    <label class="option">玻璃材质<input type="checkbox" :checked="look.material" @change="$emit('change',{material:!look.material})"></label>
    <label class="option">界面动效<input type="checkbox" :checked="look.motion" @change="$emit('change',{motion:!look.motion})"></label>
  </section>
</template>
