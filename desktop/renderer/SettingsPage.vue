<script setup lang="ts">
import {computed, onMounted, reactive, ref} from 'vue'
import {Sun,Moon,Check,Monitor,Palette,KeyRound,Save,Trash2,ShieldCheck,RefreshCw,HardDrive,FolderOpen,RotateCcw,Sparkles,AppWindow,PlugZap,Store,ExternalLink,ChevronDown} from '@lucide/vue'
import type {Profile,Appearance,IntegrationConfig,ImageCacheStats,ImageCacheAction,CreativePromptSettings,CollectionSettings, MiaoshouBrowser, MiaoshouBrowserState, Shop, MiaoshouShopBinding} from './model'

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
const miaoshouBrowsers = ref<MiaoshouBrowser[]>([])
const miaoshouBinding = reactive<{browserKey:string;shopId:string}>({browserKey:'',shopId:''})
const miaoshouDraft = reactive<{key:string;name:string;connectionMode:'dedicated'|'existing';debugPort:number;executable:string}>({key:'',name:'妙手 Temu 采集浏览器',connectionMode:'dedicated',debugPort:9232,executable:''})
const miaoshouState = ref<MiaoshouBrowserState|null>(null)
const miaoshouShops = ref<Shop[]>([])
const miaoshouLoading = ref(false)
const miaoshouSaving = ref(false)
const miaoshouFeedback = ref('')
const miaoshouError = ref('')
const miaoshouPluginId = ref('ecofkipcicjifkppbgnkaghcfofmpkia')
const miaoshouShopBindings = ref<Record<string,MiaoshouShopBinding>>({})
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
async function loadMiaoshou() {
  miaoshouLoading.value = true
  miaoshouError.value = ''
  const [browserResult, shopResult] = await Promise.all([window.pod.miaoshouBrowser('list'), window.pod.shops('list')])
  if (browserResult.ok) {
    const value = browserResult.value as {browsers:MiaoshouBrowser[];shopBindings:Record<string,MiaoshouShopBinding>;pluginId:string}
    miaoshouBrowsers.value = value.browsers || []
    miaoshouShopBindings.value = value.shopBindings || {}
    miaoshouPluginId.value = value.pluginId || miaoshouPluginId.value
    const first = miaoshouBrowsers.value[0]
    if (first) {
      miaoshouDraft.key = first.key
      miaoshouDraft.name = first.name
      miaoshouDraft.connectionMode = first.connectionMode
      miaoshouDraft.debugPort = first.debugPort || 9232
      miaoshouDraft.executable = ''
      miaoshouBinding.browserKey = first.key
      miaoshouBinding.shopId = miaoshouShopBindings.value[first.key]?.shopId || ''
    }
  } else miaoshouError.value = browserResult.error
  if (shopResult.ok) miaoshouShops.value = shopResult.value as Shop[]
  miaoshouLoading.value = false
}
async function suggestMiaoshouPort() {
  const result = await window.pod.miaoshouBrowser('suggestPort')
  if (result.ok) miaoshouDraft.debugPort = (result.value as {debugPort:number}).debugPort
  else miaoshouFeedback.value = result.error
}
async function saveMiaoshouBrowser() {
  if (miaoshouSaving.value) return
  miaoshouSaving.value = true; miaoshouFeedback.value = ''; miaoshouError.value = ''
  const result = await window.pod.miaoshouBrowser('save', {browser: {...miaoshouDraft}})
  if (result.ok) {
    const saved = result.value as MiaoshouBrowser
    const index = miaoshouBrowsers.value.findIndex(item => item.key === saved.key)
    if (index >= 0) miaoshouBrowsers.value[index] = saved
    else miaoshouBrowsers.value.push(saved)
    miaoshouDraft.key = saved.key; miaoshouBinding.browserKey = saved.key
    miaoshouFeedback.value = '浏览器绑定已保存。'
  } else miaoshouError.value = result.error
  miaoshouSaving.value = false
}
async function inspectMiaoshouBrowser() {
  const key = miaoshouBinding.browserKey || miaoshouDraft.key
  if (!key) { miaoshouFeedback.value = '请先保存浏览器绑定。'; return }
  miaoshouState.value = null
  const result = await window.pod.miaoshouBrowser('inspect', {key})
  if (result.ok) miaoshouState.value = result.value as MiaoshouBrowserState
  else miaoshouError.value = result.error
}
async function openMiaoshouLogin() {
  const key = miaoshouBinding.browserKey || miaoshouDraft.key
  if (!key) { miaoshouFeedback.value = '请先保存浏览器绑定。'; return }
  const result = await window.pod.miaoshouBrowser('openLogin', {key})
  miaoshouFeedback.value = result.ok ? (result.value as {message:string}).message : result.error
}
async function syncMiaoshouShops(platform = 'all') {
  miaoshouFeedback.value = '正在同步妙手店铺…'; miaoshouError.value = ''
  const result = await window.pod.shops('sync', platform === 'all' ? {} : {platform})
  if (result.ok) {
    const list = await window.pod.shops('list')
    if (list.ok) miaoshouShops.value = list.value as Shop[]
    const value = result.value as {candidates?:unknown[];count?:number}
    miaoshouFeedback.value = `店铺授权资料同步完成，共发现 ${value.candidates?.length ?? value.count ?? 0} 个候选；请到店铺库选择要加入的店铺。`
  } else miaoshouError.value = result.error === 'offline' ? '服务器暂不可用，无法同步店铺。' : result.error
}
async function bindMiaoshouShop() {
  if (!miaoshouBinding.browserKey || !miaoshouBinding.shopId) { miaoshouFeedback.value = '请选择浏览器和妙手店铺。'; return }
  const shop = miaoshouShops.value.find(item => item.id === miaoshouBinding.shopId)
  const result = await window.pod.miaoshouBrowser('bindShop', {browserKey:miaoshouBinding.browserKey,shopId:miaoshouBinding.shopId,platform:shop?.platform,site:shop?.site})
  miaoshouFeedback.value = result.ok ? '妙手店铺绑定已保存到本机。' : result.error
  if (result.ok) miaoshouShopBindings.value[miaoshouBinding.browserKey] = result.value as MiaoshouShopBinding
}
const prompts=reactive<CreativePromptSettings>({cutout_prompt:'',variation_prompt:'',title_prompt:''})
const promptLoading=ref(false),promptSaving=ref(false),promptFeedback=ref(''),promptError=ref('')
async function loadCreativePrompts() {
  promptLoading.value=true
  promptError.value=''
  const result=await window.pod.creativePrompts()
  if(result.ok){Object.assign(prompts,result.value)}
  else promptError.value='读取 AI 提示词失败，请稍后重试。'
  promptLoading.value=false
}
async function saveCreativePrompts() {
  if(!canEdit.value||promptSaving.value)return
  if(!prompts.cutout_prompt.trim()||!prompts.variation_prompt.trim()||!prompts.title_prompt.trim()){promptFeedback.value='提示词都不能为空。';return}
  if(prompts.cutout_prompt.length>6000||prompts.variation_prompt.length>6000||prompts.title_prompt.length>6000){promptFeedback.value='每个提示词最多 6000 个字符。';return}
  promptSaving.value=true;promptFeedback.value='';promptError.value=''
  const result=await window.pod.saveCreativePrompts({cutout_prompt:prompts.cutout_prompt.trim(),variation_prompt:prompts.variation_prompt.trim(),title_prompt:prompts.title_prompt.trim()})
  if(result.ok){Object.assign(prompts,result.value);promptFeedback.value='提示词已保存，后续新任务将使用最新版本。'}
  else promptFeedback.value=result.error==='denied'?'当前账号没有修改提示词的权限。':'保存提示词失败，请检查服务状态。'
  promptSaving.value=false
}
const collectionSettings=reactive<CollectionSettings>({echotik_retention_days:30,temu_retention_days:30})
const collectionLoading=ref(false),collectionSaving=ref(false),collectionFeedback=ref(''),collectionError=ref('')
async function loadCollectionSettings() {
  collectionLoading.value=true
  collectionError.value=''
  const result=await window.pod.collectionSettings()
  if(result.ok){
    collectionSettings.echotik_retention_days=result.value.echotik_retention_days
    collectionSettings.temu_retention_days=result.value.temu_retention_days
  } else collectionError.value='读取采集设置失败，请稍后重试。'
  collectionLoading.value=false
}
async function saveCollectionSettings() {
  if(!canEdit.value||collectionSaving.value)return
  if(!Number.isInteger(collectionSettings.echotik_retention_days)||!Number.isInteger(collectionSettings.temu_retention_days)||collectionSettings.echotik_retention_days<1||collectionSettings.temu_retention_days<1||collectionSettings.echotik_retention_days>3650||collectionSettings.temu_retention_days>3650){
    collectionFeedback.value='留存天数必须是 1 到 3650 之间的整数。'
    return
  }
  collectionSaving.value=true;collectionFeedback.value='';collectionError.value=''
  const result=await window.pod.saveCollectionSettings({echotik_retention_days:collectionSettings.echotik_retention_days,temu_retention_days:collectionSettings.temu_retention_days})
  if(result.ok){
    collectionSettings.echotik_retention_days=result.value.echotik_retention_days
    collectionSettings.temu_retention_days=result.value.temu_retention_days
    collectionFeedback.value='采集留存规则已保存，后续清理任务将按新规则执行。'
  } else collectionFeedback.value=result.error==='denied'?'当前账号没有修改采集设置的权限。':'保存采集设置失败，请检查服务状态。'
  collectionSaving.value=false
}
const cache=ref<ImageCacheStats>()
const cacheBusy=ref(false),cacheError=ref('')
const cacheNotice=ref('')
const movingCache=ref(false)
const usedSpace=computed(()=>{
  const bytes=cache.value?.used||0
  if (!bytes) return '0 B'
  const scale=Math.min(3,Math.floor(Math.log(bytes)/Math.log(1024)))
  return (bytes/1024**scale).toFixed(1)+' '+['B','KB','MB','GB'][scale]
})
async function manageCache(action:ImageCacheAction,limit?:number) {
  if (cacheBusy.value) return
  if (action==='clear' && !window.confirm('清除此电脑上当前公司的图片缓存？服务器原图和业务数据不会被删除。')) return
  if (action==='reset' && !window.confirm('将当前公司的图片缓存迁回本机默认目录？')) return
  if (action==='resetUnavailable' && !window.confirm('当前缓存不可用。恢复默认目录后，无法迁移的文件将保留在原磁盘，图片会按需重新下载。确认继续？')) return
  cacheBusy.value=true
  cacheError.value=''
  movingCache.value=action==='choose'||action==='reset'
  cacheNotice.value=''
  try {
    const result=await window.pod.imageCache(action,limit)
    if (!result.ok) {
      const messages:Record<string,string>={
        occupied:'目标位置已有同一公司的缓存，请选择其他目录。',
        nested:'不能将缓存迁入原缓存的子目录。',
        unsafe:'无法使用该目录，请选择普通文件夹。',
        ENOSPC:'目标磁盘空间不足，请释放空间或更换磁盘。'
      }
      cacheError.value=messages[result.error]||'本机缓存操作失败，请检查磁盘空间和目录权限。'
      return
    }
    cache.value=result.value
    if (result.value.moved) {
      cacheNotice.value=result.value.leftovers?'已切换目录，部分旧缓存未能清除。':'已迁移 '+result.value.count+' 个缓存文件。'
    }
  } catch { cacheError.value='本机缓存操作失败，请检查磁盘空间和目录权限。' }
  finally { movingCache.value=false; cacheBusy.value=false }
}
onMounted(() => { void loadIntegrations(); void loadCreativePrompts(); void loadCollectionSettings(); void manageCache('stats'); void loadMiaoshou() })
</script>

<template>
  <details class="settings-accordion" open>
    <summary class="settings-accordion-summary"><div><h2><Monitor/>设备与连接</h2><p>查看工作台设备状态与本机图片缓存。</p></div><ChevronDown class="accordion-chevron"/></summary>
    <div class="settings-accordion-body">
      <div class="device-status">
        <div class="device-status-head"><h3>工作台设备</h3><span>{{profile ? '已连接' : '未连接'}}</span></div>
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
      </div>
      <section class="image-cache">
        <div class="subsection-head"><div><h3><HardDrive/>本机图片缓存</h3><p>管理当前电脑上的临时图片文件，不会删除服务器原图。</p></div><button class="tool" aria-label="刷新缓存占用" title="刷新缓存占用" :disabled="cacheBusy" @click="manageCache('stats')"><RefreshCw/></button></div>
        <div v-if="cache && !cache.unreachable" class="cache-controls">
          <div class="cache-usage"><span>已用 {{usedSpace}} / {{cache.limit}} GB</span> <small>{{cache.count}} 个文件</small><progress :value="cache.used" :max="cache.limit*1024**3" aria-label="磁盘缓存占用"/></div>
          <label>容量上限<select :key="String(cacheBusy)" :value="cache.limit" :disabled="cacheBusy" @change="manageCache('limit',Number(($event.target as HTMLSelectElement).value))"><option v-for="value in [1,2,5,10,20,50]" :key="value" :value="value">{{value}} GB</option></select></label>
          <button :disabled="cacheBusy" @click="manageCache('clear')"><Trash2/>清理缓存</button>
        </div>
        <div v-if="cache" class="cache-controls cache-directory"><div class="cache-path"><small>{{cache.custom?'自定义缓存目录':'默认缓存目录'}}</small><span>{{cache.directory}}</span></div><button :disabled="cacheBusy||cache.unreachable" @click="manageCache('choose')"><FolderOpen/>更改目录</button><button v-if="cache.custom" :disabled="cacheBusy" @click="manageCache(cache.unreachable?'resetUnavailable':'reset')"><RotateCcw/>恢复默认</button></div>
        <small v-if="cache?.unreachable" role="alert">缓存目录不可用，请重新连接磁盘后刷新。</small><small v-else-if="cache && !cache.available">本机安全存储不可用，仅使用内存缓存。</small><p v-if="movingCache" role="status">正在切换目录并校验缓存，请勿退出工作台。</p><p v-else-if="cacheNotice" role="status">{{cacheNotice}}</p><p v-if="cacheError" role="alert">{{cacheError}}</p>
      </section>
    </div>
  </details>
  <details class="settings-accordion">
    <summary class="settings-accordion-summary"><div><h2><HardDrive/>采集设置</h2><p>设置 EchoTik 和 Temu 采集商品原始数据的留存天数。</p></div><ChevronDown class="accordion-chevron"/></summary>
    <div class="settings-accordion-body">
      <div class="collection-settings-head"><div><h3>采集商品数据存储时间</h3><p>到期后仅清理对象存储中的原始图片和临时文件，采集记录、来源链接和处理状态仍会保留。</p></div><span class="settings-default-badge">默认 30 天</span></div>
      <div v-if="collectionLoading" class="api-loading">正在读取采集设置…</div>
      <div v-else class="collection-settings-grid">
        <label class="retention-field"><span>EchoTik 采集商品数据存储时间</span><div class="retention-input"><input v-model.number="collectionSettings.echotik_retention_days" type="number" min="1" max="3650" step="1" :disabled="!canEdit||collectionSaving"/><b>天</b></div><small>用于 EchoTik 拉取的商品图片和临时详情数据。</small></label>
        <label class="retention-field"><span>Temu 采集商品数据存储时间</span><div class="retention-input"><input v-model.number="collectionSettings.temu_retention_days" type="number" min="1" max="3650" step="1" :disabled="!canEdit||collectionSaving"/><b>天</b></div><small>用于 Temu 妙手插件采集的商品图片和临时详情数据。</small></label>
      </div>
      <div class="collection-settings-footer"><small v-if="!canEdit" class="settings-help">当前账号可以查看采集设置，但没有修改权限。</small><small v-else-if="collectionFeedback" class="api-feedback" :class="{error:collectionFeedback.includes('失败')||collectionFeedback.includes('必须')||collectionFeedback.includes('没有')}" role="status">{{collectionFeedback}}</small><small v-if="collectionError" class="api-feedback error" role="alert">{{collectionError}}</small><button class="primary" :disabled="!canEdit||collectionSaving||collectionLoading" @click="saveCollectionSettings"><Save/> {{collectionSaving?'保存中…':'保存采集设置'}}</button></div>
    </div>
  </details>
  <details class="settings-accordion">
    <summary class="settings-accordion-summary"><div><h2><AppWindow/>妙手浏览器与店铺连接</h2><p>绑定采集浏览器、核验妙手账号并管理店铺连接。</p></div><span class="integration-badge"><PlugZap/>插件已登记</span><ChevronDown class="accordion-chevron"/></summary>
    <div class="settings-accordion-body">
      <div v-if="miaoshouLoading" class="api-loading">正在读取妙手浏览器配置…</div>
      <div v-else class="miaoshou-grid">
        <article class="connection-card"><div class="connection-card-head"><div><strong>浏览器绑定</strong><small>独立 Chrome 推荐用于采集</small></div><span class="connection-index">01</span></div><label class="api-field"><span>浏览器名称</span><input v-model="miaoshouDraft.name" placeholder="例如：妙手 Temu 采集浏览器"></label><label class="api-field"><span>连接方式</span><select v-model="miaoshouDraft.connectionMode"><option value="dedicated">独立 Chrome 窗口</option><option value="existing">当前日常 Chrome</option></select></label><label v-if="miaoshouDraft.connectionMode==='dedicated'" class="api-field"><span>调试端口</span><div class="inline-field"><input v-model.number="miaoshouDraft.debugPort" type="number" min="1024" max="65535"><button class="tool" title="自动选择可用端口" aria-label="自动选择可用端口" @click="suggestMiaoshouPort"><RefreshCw/></button></div></label><p class="connection-note">{{miaoshouDraft.connectionMode==='dedicated'?'工作台会使用独立用户目录启动 Chrome，不影响日常浏览器。':'连接当前 Chrome 需要先开启远程调试，并在弹窗中允许工作台。'}}</p><div class="connection-actions"><button class="primary" :disabled="miaoshouSaving" @click="saveMiaoshouBrowser"><Save/> {{miaoshouSaving?'保存中…':'保存浏览器绑定'}}</button></div></article>
        <article class="connection-card"><div class="connection-card-head"><div><strong>妙手账号</strong><small>只检查页面和连接状态</small></div><span class="connection-index">02</span></div><div class="status-row"><span>连接状态</span><strong :class="miaoshouState?.connected?'status-ok':'status-muted'">{{miaoshouState?.connected?'已连接':'未检查'}}</strong></div><div class="status-row"><span>妙手页面</span><strong>{{miaoshouState?.erpOpen?'已打开':'未打开'}}</strong></div><div class="status-row"><span>登录状态</span><strong>{{miaoshouState?.loggedIn===true?'已登录':miaoshouState?.loggedIn===false?'未登录':'待核验'}}</strong></div><div class="status-row"><span>采集插件</span><strong>{{miaoshouState?.pluginInstalled===true?'已安装':miaoshouState?.pluginInstalled===false?'未检测到':'待检测'}}</strong></div><p class="connection-note">{{miaoshouState?.message || '检查结果会显示在这里。页面打开不等于账号身份已核验。'}}</p><div class="connection-actions"><button @click="openMiaoshouLogin"><ExternalLink/>打开妙手登录</button><button @click="inspectMiaoshouBrowser"><RefreshCw/>检查连接</button></div></article>
        <article class="connection-card connection-card-wide"><div class="connection-card-head"><div><strong>店铺绑定</strong><small>店铺数据仍保存在服务器商品库</small></div><span class="connection-index">03</span></div><div class="shop-toolbar"><button @click="syncMiaoshouShops()"><RefreshCw/>同步妙手店铺</button><span class="settings-help">支持同步已配置的虾皮、TikTok、Temu 店铺</span></div><div class="shop-bind-row"><label class="api-field"><span>浏览器</span><select v-model="miaoshouBinding.browserKey"><option value="" disabled>请选择浏览器</option><option v-for="browser in miaoshouBrowsers" :key="browser.key" :value="browser.key">{{browser.name}}</option></select></label><label class="api-field"><span>妙手店铺</span><select v-model="miaoshouBinding.shopId"><option value="" disabled>请选择店铺</option><option v-for="shop in miaoshouShops.filter(item => !item.removed)" :key="shop.id" :value="shop.id">{{shop.name}} · {{shop.platform}} {{shop.site}}</option></select></label><button class="primary" @click="bindMiaoshouShop"><Store/>保存绑定</button></div><p v-if="miaoshouBinding.browserKey && miaoshouShopBindings[miaoshouBinding.browserKey]" class="connection-note">当前已绑定店铺：{{miaoshouShops.find(item => item.id===miaoshouShopBindings[miaoshouBinding.browserKey]?.shopId)?.name || miaoshouShopBindings[miaoshouBinding.browserKey].shopId}}</p><p class="plugin-note"><PlugZap/>妙手采集插件 ID：<code>{{miaoshouPluginId}}</code>。插件安装和账号登录需要在绑定的 Chrome 中由用户完成。</p></article>
      </div>
      <p v-if="miaoshouFeedback" class="api-feedback" role="status">{{miaoshouFeedback}}</p><p v-if="miaoshouError" class="api-feedback error" role="alert">{{miaoshouError}}</p>
    </div>
  </details>
  <details class="settings-accordion">
    <summary class="settings-accordion-summary"><div><h2><Sparkles/>AI 创作提示词</h2><p>统一管理抠图、印花裂变和泰语标题生成的基础指令。</p></div><ChevronDown class="accordion-chevron"/></summary>
    <div class="settings-accordion-body">
      <div class="prompt-toolbar"><span>修改后只影响后续创建的任务，历史任务保持原样。</span><button class="tool" title="重新读取提示词" aria-label="重新读取提示词" :disabled="promptLoading||promptSaving" @click="loadCreativePrompts"><RefreshCw/></button></div>
      <div v-if="promptLoading" class="api-loading">正在读取提示词…</div><div v-else class="prompt-grid"><article class="prompt-card cutout"><div class="prompt-card-head"><div class="prompt-mark">01</div><div><h3>AI 抠图提示词</h3><p>只提取衣服上的印花，输出透明 PNG。</p></div></div><textarea v-model="prompts.cutout_prompt" :disabled="!canEdit||promptSaving" rows="8" maxlength="6000" placeholder="请输入抠图时发送给 AI 的基础提示词"/><div class="prompt-card-foot"><span>{{prompts.cutout_prompt.length}} / 6000</span><span>用于印花提取任务</span></div></article><article class="prompt-card variation"><div class="prompt-card-head"><div class="prompt-mark">02</div><div><h3>AI 印花裂变提示词</h3><p>在保留主题识别度的前提下生成新印花。</p></div></div><textarea v-model="prompts.variation_prompt" :disabled="!canEdit||promptSaving" rows="8" maxlength="6000" placeholder="请输入裂变生图时发送给 AI 的基础提示词"/><div class="prompt-card-foot"><span>{{prompts.variation_prompt.length}} / 6000</span><span>用于印花裂变任务</span></div></article>
       <article class="prompt-card" style="grid-column:1/-1">
        <div class="prompt-card-head"><div class="prompt-mark">03</div><div><h3>泰语标题生成</h3><p>组织共享。组合贴图与发布稿编辑共用，自动参考刊登资料和印花图。</p></div></div>
        <textarea aria-label="泰语标题生成" v-model="prompts.title_prompt" :disabled="!canEdit||promptSaving" rows="9" maxlength="6000"/>
        <div class="prompt-card-foot"><span>{{prompts.title_prompt.length}} / 6000 · 每条正文最多 245 字符，系统另加印花编号</span>
         <button class="reset-prompt" :disabled="!canEdit||promptSaving||!prompts.default_title_prompt" @click="prompts.title_prompt=prompts.default_title_prompt||'';promptFeedback='已恢复默认内容，保存后生效。'">恢复默认</button>
        </div>
       </article>
      </div>
      <div class="prompt-actions"><small v-if="!canEdit" class="settings-help">当前账号可以使用提示词，但没有修改权限。</small><small v-else-if="promptFeedback" class="prompt-feedback" :class="{error:promptFeedback.includes('失败')||promptFeedback.includes('不能为空')||promptFeedback.includes('最多')||promptFeedback.includes('没有')}" role="status">{{promptFeedback}}</small><small v-if="promptError" class="prompt-feedback error" role="alert">{{promptError}}</small><button class="primary" :disabled="!canEdit||promptSaving||promptLoading" @click="saveCreativePrompts"><Save/> {{promptSaving?'保存中…':'保存提示词'}}</button></div>
    </div>
  </details>
  <details class="settings-accordion">
    <summary class="settings-accordion-summary"><div><h2><KeyRound/>第三方 API 配置</h2><p>管理 EchoTik、妙手 ERP、AI 服务等共享凭据。</p></div><ChevronDown class="accordion-chevron"/></summary>
    <div class="settings-accordion-body"><p class="settings-help"><ShieldCheck/>凭据按公司工作空间共享，保存后只在服务端以加密密文保存；页面只显示脱敏结果。</p><div v-if="loading" class="api-loading">正在读取配置…</div><div v-else-if="loadError" class="api-error" role="alert">{{loadError}} <button class="tool" title="重新读取" aria-label="重新读取" @click="loadIntegrations"><RefreshCw/></button></div><div v-else class="api-grid"><article v-for="item in integrations" :key="item.provider" class="api-card"><div class="api-card-head"><div><strong>{{item.label}}</strong><small>{{item.configured ? '已配置' : '未配置'}}</small></div><span class="api-state" :data-configured="item.configured"><Check v-if="item.configured"/> {{item.configured ? '已保存' : '待填写'}}</span></div><p class="api-note">{{item.note}}</p><code v-if="item.base_url" class="api-endpoint">{{item.base_url}}</code><label v-for="field in item.credential_fields" :key="field.key" class="api-field"><span>{{fieldLabel(field.key)}}</span><input v-model="drafts[item.provider][field.key]" :type="field.secret ? 'password' : 'text'" autocomplete="off" :placeholder="fieldPlaceholder(field)"></label><div class="api-actions"><button class="primary api-save" :disabled="!canEdit || saving[item.provider]" @click="save(item)"><Save/> {{saving[item.provider] ? '保存中…' : '保存配置'}}</button><button v-if="item.configured" class="tool" title="清除共享凭据" aria-label="清除共享凭据" :disabled="!canEdit || saving[item.provider]" @click="remove(item)"><Trash2/></button></div><small v-if="feedback[item.provider]" class="api-feedback" role="status">{{feedback[item.provider]}}</small></article></div><p v-if="!canEdit" class="settings-help">当前账号可以使用已配置的服务，但没有修改共享凭据的权限。</p></div>
  </details>
  <details class="settings-accordion">
    <summary class="settings-accordion-summary"><div><h2><Palette/>外观设置</h2><p>调整主题、强调色、玻璃材质和界面动效。</p></div><ChevronDown class="accordion-chevron"/></summary>
    <div class="settings-accordion-body"><div class="option">主题<div class="choice"><button :aria-pressed="look.theme==='dark'" @click="$emit('change',{theme:'dark'})"><Moon/>深海黑</button><button :aria-pressed="look.theme==='light'" @click="$emit('change',{theme:'light'})"><Sun/>雾光白</button></div></div><div class="option">强调色<div class="swatches"><button v-for="(name,key) in accents" :key="key" :class="key" :aria-label="name" :title="name" :aria-pressed="look.accent===key" @click="$emit('change',{accent:key})"><Check v-if="look.accent===key"/></button></div></div><label class="option">玻璃材质<input type="checkbox" :checked="look.material" @change="$emit('change',{material:!look.material})"></label><label class="option">界面动效<input type="checkbox" :checked="look.motion" @change="$emit('change',{motion:!look.motion})"></label></div>
  </details>
</template>

<style scoped>
.settings-accordion {border:1px solid var(--line);border-radius:12px;background:var(--panel);overflow:hidden;margin:0 0 14px}
.settings-accordion-summary {display:flex;align-items:center;gap:16px;padding:18px 20px;border:0;background:transparent;color:inherit;cursor:pointer;list-style:none}
.settings-accordion-summary::-webkit-details-marker {display:none}
.settings-accordion-summary>div {min-width:0;flex:1}
.settings-accordion-summary h2 {display:flex;align-items:center;gap:9px;margin:0;font-size:17px}
.settings-accordion-summary p {margin:5px 0 0;color:var(--muted);font-size:12px}
.settings-accordion-summary .accordion-chevron {width:18px;height:18px;color:var(--muted);transition:transform .18s ease}
.settings-accordion[open] .settings-accordion-summary .accordion-chevron {transform:rotate(180deg);color:var(--accent)}
.settings-accordion-summary:hover {background:color-mix(in srgb,var(--cockpit-hover) 55%,transparent)}
.settings-accordion-body {border-top:1px solid var(--line);padding:0 20px 20px}
.settings-accordion-body>section {border-top:1px solid var(--line);padding:20px 0 0;margin:20px 0 0}
.device-status {padding-top:20px}
.device-status-head,.subsection-head {display:flex;align-items:flex-start;justify-content:space-between;gap:14px}
.device-status-head h3,.subsection-head h3 {display:flex;align-items:center;gap:8px;margin:0;font-size:14px}
.device-status-head>span {border:1px solid color-mix(in srgb,var(--accent) 45%,var(--line));border-radius:999px;padding:3px 9px;color:var(--accent);font-size:11px}
.device-status dl {margin-top:14px}
.subsection-head p {margin:4px 0 0;color:var(--muted);font-size:12px}
.subsection-head .tool {flex:none}
.prompt-toolbar {display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 0 0;color:var(--muted);font-size:12px}
.miaoshou-settings {border:1px solid var(--line);background:var(--panel);border-radius:8px;overflow:hidden}
.section-head {display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:18px 20px;border-bottom:1px solid var(--line)}
.section-head h2 {display:flex;align-items:center;gap:9px;margin:0}.section-head .settings-help {margin:8px 0 0;max-width:760px}
.integration-badge {display:inline-flex;align-items:center;gap:6px;color:var(--accent);font-size:12px;white-space:nowrap}.integration-badge svg,.plugin-note svg {width:15px;height:15px}
.miaoshou-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;padding:20px 0 0}
.connection-card {border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input);padding:16px;display:grid;gap:13px;min-width:0}
.connection-card-wide {grid-column:1 / -1}.connection-card-head {display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.connection-card-head strong{display:block;font-size:15px}.connection-card-head small{display:block;margin-top:4px;color:var(--muted);font-size:12px}.connection-index{display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:color-mix(in srgb,var(--accent) 13%,transparent);color:var(--accent);font-weight:700;font-size:12px}
.connection-card .api-field {margin:0}.connection-card .api-field select,.connection-card .api-field input {width:100%;box-sizing:border-box;background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:7px;padding:10px 11px;font:inherit}.connection-card .api-field select:focus,.connection-card .api-field input:focus {outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}
.inline-field {display:flex;gap:8px}.inline-field input {flex:1}.inline-field .tool {flex:0 0 auto}.connection-note {margin:0;color:var(--muted);font-size:12px;line-height:1.5}.connection-actions {display:flex;align-items:center;gap:9px;flex-wrap:wrap}.connection-actions button,.shop-toolbar button,.shop-bind-row > button {display:inline-flex;align-items:center;gap:6px}.connection-actions button svg,.shop-toolbar button svg,.shop-bind-row button svg{width:16px;height:16px}
.status-row {display:flex;justify-content:space-between;gap:12px;padding-bottom:9px;border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent);font-size:13px}.status-row span{color:var(--muted)}.status-ok{color:var(--accent)}.status-muted{color:var(--muted)}
.shop-toolbar {display:flex;align-items:center;gap:12px;flex-wrap:wrap}.shop-bind-row {display:grid;grid-template-columns:minmax(180px,1fr) minmax(240px,1.4fr) auto;align-items:end;gap:12px}.shop-bind-row .api-field{margin:0}.plugin-note {display:flex;align-items:center;gap:6px;margin:0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.plugin-note code{user-select:text;color:inherit}
.cache-controls {display:flex;align-items:center;gap:20px;flex-wrap:wrap}
.cache-controls button,.cache-controls select {background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:7px;padding:8px 12px;font:inherit}
.cache-controls select,.cache-usage small {margin-left:8px}
.cache-usage {flex:1 1 230px;max-width:420px}
.cache-usage progress {display:block;width:100%;height:8px;accent-color:var(--accent);margin-top:6px}
.cache-directory {margin-top:16px;border-top:1px solid var(--line);padding-top:16px;gap:12px}
.cache-path {display:grid;gap:5px;min-width:0;flex:1 1 280px;overflow-wrap:anywhere;user-select:text}
.cache-path small {color:var(--muted)}
.cache-directory button {display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.cache-directory button svg {width:16px;height:16px}
.image-cache [role=status] {margin:10px 0 0;font-size:13px}
.collection-settings-head {display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 0 14px}
.collection-settings-head h3 {margin:0;font-size:15px}.collection-settings-head p {margin:5px 0 0;color:var(--muted);font-size:12px;line-height:1.5}
.settings-default-badge {border:1px solid color-mix(in srgb,var(--accent) 45%,var(--line));border-radius:999px;padding:4px 9px;color:var(--accent);font-size:11px;white-space:nowrap}
.collection-settings-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.retention-field {display:grid;gap:8px;padding:15px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}
.retention-field>span {font-weight:600;font-size:13px}.retention-field small {color:var(--muted);font-size:11px;line-height:1.45}
.retention-input {display:flex;align-items:center;gap:8px}.retention-input input {width:130px;background:var(--cockpit-bg);color:inherit;border:1px solid var(--line);border-radius:7px;padding:10px 11px;font:inherit}.retention-input input:focus {outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}.retention-input b {color:var(--muted);font-size:12px}
.collection-settings-footer {display:flex;align-items:center;justify-content:flex-end;gap:14px;flex-wrap:wrap;margin-top:14px}.collection-settings-footer .settings-help,.collection-settings-footer .api-feedback {margin:0}.collection-settings-footer .primary {display:inline-flex;align-items:center;gap:6px}
.prompt-settings {border:1px solid var(--line);border-radius:8px;background:var(--panel)}
.prompt-section-head {display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:18px 20px;border-bottom:1px solid var(--line)}
.prompt-section-head h2 {display:flex;align-items:center;gap:9px;margin:0}
.prompt-section-head .settings-help {margin:8px 0 0;max-width:760px}
.prompt-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;padding:16px 0}
.prompt-card {border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input);padding:15px;display:grid;gap:13px;min-width:0}
.prompt-card.cutout {border-top:2px solid var(--accent)}
.prompt-card.variation {border-top:2px solid #c59bff}
.prompt-card-head {display:flex;align-items:center;gap:11px}
.prompt-mark {display:grid;place-items:center;width:34px;height:34px;border-radius:7px;background:color-mix(in srgb,var(--accent) 13%,transparent);color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.04em}
.variation .prompt-mark {background:color-mix(in srgb,#c59bff 16%,transparent);color:#c59bff}
.prompt-card h3 {margin:0;font-size:15px}.prompt-card-head p {margin:4px 0 0;color:var(--muted);font-size:12px}
.prompt-card textarea {width:100%;box-sizing:border-box;resize:vertical;min-height:150px;border:1px solid var(--line);border-radius:7px;padding:11px;background:var(--cockpit-bg);color:inherit;font:inherit;line-height:1.55}
.prompt-card textarea:focus {outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent);outline-offset:1px}.prompt-card textarea:disabled {opacity:.55;cursor:not-allowed}
.reset-prompt {flex:none;min-height:34px;padding:0 12px;font-size:13px;border-radius:7px;white-space:nowrap;color:var(--cockpit-text)}
.prompt-card-foot {display:flex;align-items:center;justify-content:space-between;gap:10px;color:var(--muted);font-size:11px}.prompt-actions {display:flex;align-items:center;justify-content:flex-end;gap:14px;flex-wrap:wrap;padding:0 0 0}.prompt-actions .settings-help {margin:0}.prompt-feedback {color:var(--accent);font-size:12px}.prompt-feedback.error {color:var(--cockpit-danger)}
@media(max-width:760px){.prompt-grid{grid-template-columns:1fr;padding:14px}.prompt-section-head{padding:15px 14px}.prompt-actions{padding:0 14px 15px;justify-content:flex-start}.prompt-actions .primary{margin-left:auto}}
@media(max-width:760px){.miaoshou-grid{grid-template-columns:1fr;padding:14px}.section-head{padding:15px 14px}.connection-card-wide{grid-column:auto}.shop-bind-row{grid-template-columns:1fr}.integration-badge{display:none}}
@media(max-width:760px){.settings-accordion-summary{padding:15px 14px}.settings-accordion-body{padding:0 14px 15px}.settings-accordion-summary h2{font-size:15px}.prompt-toolbar{padding-top:14px}.collection-settings-head{flex-direction:column}.collection-settings-grid{grid-template-columns:1fr}.collection-settings-footer{justify-content:flex-start}.collection-settings-footer .primary{margin-left:auto}}
</style>
