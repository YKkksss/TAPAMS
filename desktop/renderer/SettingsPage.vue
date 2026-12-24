<script setup lang="ts">
import {computed, onMounted, reactive, ref} from 'vue'
import {Sun,Moon,Check,Monitor,Palette,KeyRound,Save,Trash2,ShieldCheck,RefreshCw,HardDrive,FolderOpen,RotateCcw,Plus,ChartSpline} from '@lucide/vue'
import type {Profile,Appearance,IntegrationConfig,ImageCacheStats,ImageCacheAction,EchoTikStrategy} from './model'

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
const strategies=ref<EchoTikStrategy[]>([])
const strategyBusy=ref(false),strategyNotice=ref(''),strategyError=ref('')
let strategyToastTimer:ReturnType<typeof setTimeout>|undefined
const strategyDraft=reactive<EchoTikStrategy>({id:'',name:'全球服装趋势采集',config:{regions:['global'],keywords:['圆领卫衣','连帽卫衣','短袖','儿童短袖'],boards:['hot_sale','hot_push','new_candidate'],target_count:10,max_pages:10,skip_collected:true,exclude_terms:['solid color','plain','basic','blank'],new_days:90},enabled:true})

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
async function loadStrategies() {
  const result=await window.pod.echotik('strategies')
  if (result.ok) strategies.value=result.value as EchoTikStrategy[]
  else strategyError.value='读取采集策略失败，请确认 EchoTik 已配置。'
}
function addStrategy() { strategyDraft.id=''; strategyDraft.name='全球服装趋势采集'; strategyDraft.config={regions:['global'],keywords:['圆领卫衣','连帽卫衣','短袖','儿童短袖'],boards:['hot_sale','hot_push','new_candidate'],target_count:10,max_pages:10,skip_collected:true,exclude_terms:['solid color','plain','basic','blank'],new_days:90} }
async function saveStrategy() {
  if(strategyBusy.value) return
  strategyBusy.value=true; strategyNotice.value=''; strategyError.value=''
  try {
    // Electron IPC 不能直接克隆 Vue reactive 代理，先转换成普通 JSON 数据。
    const payload = JSON.parse(JSON.stringify({
      id: strategyDraft.id,
      name: strategyDraft.name,
      enabled: strategyDraft.enabled,
      config: strategyDraft.config
    }))
    const result=await Promise.race([
      window.pod.echotik('saveStrategy',payload),
      new Promise<{ok:false;error:string}>(resolve=>setTimeout(()=>resolve({ok:false,error:'timeout'}),10000))
    ])
    if(result.ok){const saved=result.value as EchoTikStrategy;const index=strategies.value.findIndex(item=>item.id===saved.id);if(index>=0) strategies.value[index]=saved; else strategies.value.unshift(saved);strategyDraft.id=saved.id;strategyNotice.value='采集策略已保存。';clearTimeout(strategyToastTimer);strategyToastTimer=setTimeout(()=>{strategyNotice.value=''},4000)} else strategyError.value=result.error==='denied'?'当前账号没有保存采集策略的权限。':result.error==='expired'||result.error==='unauthorized'?'会话已过期，请重新登录后再保存。':result.error==='timeout'?'保存请求超时，请检查服务器连接。':'保存策略失败，请检查服务状态。'
  } catch { strategyError.value='保存请求未完成，请检查会话和服务器连接后重试。'
  } finally { strategyBusy.value=false }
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
onMounted(() => { void loadIntegrations(); void loadStrategies(); void manageCache('stats') })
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
  <section class="image-cache">
    <h2><HardDrive/>本机图片缓存<button class="tool" aria-label="刷新缓存占用" title="刷新缓存占用" :disabled="cacheBusy" @click="manageCache('stats')"><RefreshCw/></button></h2>
    <div v-if="cache && !cache.unreachable" class="cache-controls">
      <div class="cache-usage">
        <span>已用 {{usedSpace}} / {{cache.limit}} GB</span> <small>{{cache.count}} 个文件</small>
        <progress :value="cache.used" :max="cache.limit*1024**3" aria-label="磁盘缓存占用"/>
      </div>
      <label>容量上限
        <select :key="String(cacheBusy)" :value="cache.limit" :disabled="cacheBusy" @change="manageCache('limit',Number(($event.target as HTMLSelectElement).value))">
          <option v-for="value in [1,2,5,10,20,50]" :key="value" :value="value">{{value}} GB</option>
        </select>
      </label>
      <button :disabled="cacheBusy" @click="manageCache('clear')"><Trash2/>清理缓存</button>
    </div>
    <div v-if="cache" class="cache-controls cache-directory">
      <div class="cache-path">
        <small>{{cache.custom?'自定义缓存目录':'默认缓存目录'}}</small>
        <span>{{cache.directory}}</span>
      </div>
      <button :disabled="cacheBusy||cache.unreachable" @click="manageCache('choose')"><FolderOpen/>更改目录</button>
      <button v-if="cache.custom" :disabled="cacheBusy" @click="manageCache(cache.unreachable?'resetUnavailable':'reset')"><RotateCcw/>恢复默认</button>
    </div>
    <small v-if="cache?.unreachable" role="alert">缓存目录不可用，请重新连接磁盘后刷新。</small>
    <small v-else-if="cache && !cache.available">本机安全存储不可用，仅使用内存缓存。</small>
    <p v-if="movingCache" role="status">正在切换目录并校验缓存，请勿退出工作台。</p>
    <p v-else-if="cacheNotice" role="status">{{cacheNotice}}</p>
    <p v-if="cacheError" role="alert">{{cacheError}}</p>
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
  <section class="collection-strategies">
    <div v-if="strategyNotice" class="save-toast" role="status">{{strategyNotice}}</div>
    <h2><ChartSpline/>EchoTik 采集策略 <button class="tool" title="新建策略" aria-label="新建策略" :disabled="strategyBusy" @click="addStrategy"><Plus/></button></h2>
    <p class="settings-help">采集策略由公司工作空间共享。全球会按 EchoTik 支持地区合并；新品为首次抓取时间筛选的候选，不代表独立新品榜。</p>
    <label class="api-field"><span>策略名称</span><input v-model="strategyDraft.name" maxlength="80" :disabled="strategyBusy"></label>
    <label class="api-field"><span>关键词（逗号分隔）</span><input :value="strategyDraft.config.keywords.join('、')" :disabled="strategyBusy" @change="strategyDraft.config.keywords=($event.target as HTMLInputElement).value.split(/[、,，]/).map(value=>value.trim()).filter(Boolean)"></label>
    <div class="choice strategy-boards">
      <label><input v-model="strategyDraft.config.boards" type="checkbox" value="hot_sale" :disabled="strategyBusy">热销榜</label>
      <label><input v-model="strategyDraft.config.boards" type="checkbox" value="hot_push" :disabled="strategyBusy">热推候选</label>
      <label><input v-model="strategyDraft.config.boards" type="checkbox" value="new_candidate" :disabled="strategyBusy">新品候选</label>
    </div>
    <div class="strategy-grid">
      <label class="api-field"><span>每类目标数量</span><input v-model.number="strategyDraft.config.target_count" type="number" min="1" max="100" :disabled="strategyBusy"></label>
      <label class="api-field"><span>新品时间范围（天）</span><input v-model.number="strategyDraft.config.new_days" type="number" min="1" max="365" :disabled="strategyBusy"></label>
    </div>
    <label class="remember"><input v-model="strategyDraft.config.skip_collected" type="checkbox" :disabled="strategyBusy">跳过已经成功采集的商品</label>
    <div class="api-actions"><button class="primary" :disabled="strategyBusy" @click="saveStrategy"><Save/> {{strategyBusy ? '保存中…' : '保存采集策略'}}</button></div>
    <small v-if="strategyError" class="api-error" role="alert">{{strategyError}}</small>
    <div v-if="strategies.length" class="strategy-list"><button v-for="item in strategies" :key="item.id" class="strategy-row" @click="strategyDraft.id=item.id;strategyDraft.name=item.name;strategyDraft.config={...item.config}"><strong>{{item.name}}</strong><span>{{item.config.keywords.join('、')}} · {{item.config.target_count}} 条/类</span></button></div>
  </section>
  <section>
    <h2><Palette/>外观</h2>
    <div class="option">主题<div class="choice"><button :aria-pressed="look.theme==='dark'" @click="$emit('change',{theme:'dark'})"><Moon/>深海黑</button><button :aria-pressed="look.theme==='light'" @click="$emit('change',{theme:'light'})"><Sun/>雾光白</button></div></div>
    <div class="option">强调色<div class="swatches"><button v-for="(name,key) in accents" :key="key" :class="key" :aria-label="name" :title="name" :aria-pressed="look.accent===key" @click="$emit('change',{accent:key})"><Check v-if="look.accent===key"/></button></div></div>
    <label class="option">玻璃材质<input type="checkbox" :checked="look.material" @change="$emit('change',{material:!look.material})"></label>
    <label class="option">界面动效<input type="checkbox" :checked="look.motion" @change="$emit('change',{motion:!look.motion})"></label>
  </section>
</template>

<style scoped>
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
.strategy-grid {display:grid;grid-template-columns:repeat(2,minmax(180px,1fr));gap:12px}
.strategy-boards {display:flex;gap:16px;flex-wrap:wrap;margin:12px 0}
.strategy-boards label {display:flex;align-items:center;gap:6px}
.strategy-list {display:grid;gap:8px;margin-top:16px}
.strategy-row {display:flex;justify-content:space-between;gap:16px;text-align:left;background:var(--cockpit-input);border:1px solid var(--line);border-radius:7px;padding:10px 12px;color:inherit}
.strategy-row span {color:var(--muted);font-size:12px}
.collection-strategies .primary {background:var(--accent);color:var(--cockpit-bg);font-weight:650;padding:8px 12px}
.collection-strategies .primary:not(:disabled):hover {filter:brightness(1.08)}
.save-toast {position:fixed;top:22px;right:24px;z-index:20;padding:11px 16px;border:1px solid color-mix(in srgb,var(--accent) 42%,var(--line));border-radius:8px;background:var(--cockpit-panel);box-shadow:0 12px 30px rgba(0,0,0,.22);color:var(--text);font-size:13px}
@media (max-width:700px) {.strategy-grid {grid-template-columns:1fr}.strategy-row {display:grid}}
</style>
