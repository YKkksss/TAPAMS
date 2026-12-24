<script setup lang="ts">
import {computed, onMounted, reactive, ref} from 'vue'
import {Sun,Moon,Check,Monitor,Palette,KeyRound,Save,Trash2,ShieldCheck,RefreshCw,HardDrive,FolderOpen,RotateCcw,ChartSpline} from '@lucide/vue'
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
const canSaveStrategy = computed(() => !!props.profile?.permissions.includes('saveEchoTikStrategy'))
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
const strategy=ref<EchoTikStrategy>()
const strategyName=ref('默认选品策略')
const strategyKeywords=ref('圆领卫衣,连帽卫衣,短袖,儿童短袖')
const strategyExclude=ref('solid color,plain,basic,blank')
const strategyBoards=ref<string[]>(['hot_sale','hot_push','new_candidate'])
const strategyTarget=ref(10)
const strategyLoading=ref(false),strategySaving=ref(false),strategyFeedback=ref('')
const boardOptions=[['hot_sale','热销榜'],['hot_push','热推榜'],['new_candidate','新品榜']] as const
function splitStrategy(value:string){return value.split(/[,，\n]/).map(item=>item.trim()).filter(Boolean)}
function applyStrategy(value:EchoTikStrategy){
  strategy.value=value
  strategyName.value=value.name||'默认选品策略'
  strategyKeywords.value=value.config.keywords.join(',')
  strategyExclude.value=value.config.exclude_terms.join(',')
  strategyBoards.value=[...value.config.boards]
  strategyTarget.value=value.config.target_count
}
async function loadStrategy(){
  strategyLoading.value=true
  const result=await window.pod.echotik('strategies')
  if(result.ok){
    const items=result.value as EchoTikStrategy[]
    const current=items.find(item=>item.enabled)||items[0]
    if(current) applyStrategy(current)
    strategyFeedback.value=items.length?'已加载当前选品策略。':''
  }else strategyFeedback.value='暂时无法读取选品策略，请检查服务连接。'
  strategyLoading.value=false
}
function toggleBoard(board:string){
  strategyBoards.value=strategyBoards.value.includes(board)?strategyBoards.value.filter(item=>item!==board):[...strategyBoards.value,board]
}
async function saveStrategy(){
  if(!canSaveStrategy.value||strategySaving.value)return
  const keywords=splitStrategy(strategyKeywords.value),boards=[...strategyBoards.value]
  if(!keywords.length||!boards.length||!Number.isInteger(strategyTarget.value)||strategyTarget.value<1||strategyTarget.value>100){strategyFeedback.value='请填写至少一个关键词、选择一个榜单，并将采集数量设为 1～100。';return}
  strategySaving.value=true;strategyFeedback.value=''
  const result=await window.pod.echotik('saveStrategy',{id:strategy.value?.id,name:strategyName.value.trim()||'默认选品策略',enabled:true,config:{regions:['global'],keywords,boards,target_count:strategyTarget.value,max_pages:10,skip_collected:true,exclude_terms:splitStrategy(strategyExclude.value),new_days:90}})
  if(result.ok){applyStrategy(result.value as EchoTikStrategy);strategyFeedback.value='选品策略已保存，选品中心会按此条件采集。'}
  else strategyFeedback.value=result.error==='denied'?'当前账号没有修改选品策略的权限。':'保存选品策略失败，请检查服务连接。'
  strategySaving.value=false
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
onMounted(() => { void loadIntegrations(); void loadStrategy(); void manageCache('stats') })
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
  <section class="sourcing-settings">
    <h2><ChartSpline/>EchoTik 选品策略</h2>
    <p class="settings-help">选品中心会读取这里保存的条件。地区当前固定为全球；重复采集到的商品会自动跳过。</p>
    <div v-if="strategyLoading" class="api-loading">正在读取选品策略…</div>
    <template v-else>
      <label class="strategy-field">策略名称<input v-model="strategyName" type="text" maxlength="80" :disabled="!canSaveStrategy"></label>
      <label class="strategy-field">关键词（逗号分隔）<input v-model="strategyKeywords" type="text" placeholder="圆领卫衣,连帽卫衣,短袖,儿童短袖" :disabled="!canSaveStrategy"></label>
      <div class="strategy-field"><span>采集榜单</span><div class="choice strategy-boards"><button v-for="([value,label]) in boardOptions" :key="value" type="button" :aria-pressed="strategyBoards.includes(value)" :disabled="!canSaveStrategy" @click="toggleBoard(value)">{{label}}</button></div></div>
      <label class="strategy-field">每次采集数量<input v-model.number="strategyTarget" type="number" min="1" max="100" :disabled="!canSaveStrategy"></label>
      <label class="strategy-field">排除标题词（逗号分隔）<input v-model="strategyExclude" type="text" placeholder="solid color,plain,basic,blank" :disabled="!canSaveStrategy"></label>
      <div class="strategy-actions"><button class="primary" :disabled="!canSaveStrategy||strategySaving" @click="saveStrategy"><Save/> {{strategySaving?'保存中…':'保存选品策略'}}</button><small v-if="strategyFeedback" role="status">{{strategyFeedback}}</small></div>
    </template>
    <p v-if="!canSaveStrategy" class="settings-help">当前账号没有修改选品策略的权限。</p>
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
.sourcing-settings {display:grid;gap:14px}
.strategy-field {display:grid;gap:7px;max-width:720px;color:var(--muted)}
.strategy-field input {width:100%;box-sizing:border-box;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:7px;padding:9px 11px;font:inherit}
.strategy-boards {gap:8px}.strategy-boards button[aria-pressed="true"] {border-color:var(--accent);color:var(--accent)}
.strategy-actions {display:flex;align-items:center;gap:14px;flex-wrap:wrap}.strategy-actions small {color:var(--muted)}
</style>
