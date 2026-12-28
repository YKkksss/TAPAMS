<script setup lang="ts">
import {computed, onMounted, ref} from 'vue'
import {Check, ChevronRight, Clock3, Pencil, RefreshCw, RotateCcw, Save, Search, Store, Trash2, X} from '@lucide/vue'
import type {MiaoshouBrowser, MiaoshouShopBinding, Shop, ShopCandidate} from './model'

const shops=ref<Shop[]>([])
const loading=ref(false), saving=ref(false), syncing=ref(false), error=ref(''), notice=ref(''), keyword=ref(''), includeRemoved=ref(false)
const editor=ref<Shop|null>(null), dialogOpen=ref(false)
const draft=ref({name:'',publish_enabled:true})
const candidateOpen=ref(false), candidateLoading=ref(false), candidates=ref<ShopCandidate[]>([]), candidateWarning=ref(''), candidatePlatform=ref('all'), candidateSite=ref('all'), selectedKeys=ref<string[]>([])
const browserBindings=ref<Record<string,MiaoshouShopBinding>>({})

const visible=computed(()=>shops.value.filter(item=>includeRemoved.value||!item.removed))
const candidatePlatforms=computed(()=>Array.from(new Set(candidates.value.map(item=>item.platform).filter(Boolean))))
const candidateSites=computed(()=>Array.from(new Set(candidates.value.filter(item=>candidatePlatform.value==='all'||item.platform===candidatePlatform.value).map(item=>item.site).filter(Boolean))))
const filteredCandidates=computed(()=>candidates.value.filter(item=>(candidatePlatform.value==='all'||item.platform===candidatePlatform.value)&&(candidateSite.value==='all'||item.site===candidateSite.value)))
const selectedCandidates=computed(()=>candidates.value.filter(item=>selectedKeys.value.includes(candidateKey(item))))
const hasStaleSync=computed(()=>shops.value.some(item=>item.sync_stale||!item.last_synced_at))

function candidateKey(item:Pick<ShopCandidate,'platform'|'site'|'external_shop_id'>){return `${item.platform}\u0000${item.site}\u0000${item.external_shop_id}`}
function toggleCandidate(item:ShopCandidate){const key=candidateKey(item);selectedKeys.value=selectedKeys.value.includes(key)?selectedKeys.value.filter(value=>value!==key):[...selectedKeys.value,key]}
function formatDate(value?:string){if(!value)return '未同步'; const date=new Date(value); return Number.isNaN(date.getTime())?'未知':date.toLocaleString('zh-CN',{hour12:false})}
function hasFutureExpiry(expiresAt?:string):boolean { if(!expiresAt)return false; const time=Date.parse(expiresAt); return Number.isFinite(time)&&time>Date.now() }
function authLabel(state:string,expiresAt?:string){const value=state.toLowerCase(); if((value==='expired'||value==='revoked')&&hasFutureExpiry(expiresAt))return '授权状态待核实'; return value==='active'?'已授权':value==='expired'?'已过期':value==='revoked'?'已失效':'待确认'}
function authClass(state:string,expiresAt?:string){const value=state.toLowerCase(); if((value==='expired'||value==='revoked')&&hasFutureExpiry(expiresAt))return 'pending'; return value==='active'?'good':value==='expired'||value==='revoked'?'bad':'pending'}
function bindingLabel(shop:Shop){return Object.values(browserBindings.value).some(item=>item.shopId===shop.id)?'已绑定浏览器':'未绑定浏览器'}
function bindingClass(shop:Shop){return bindingLabel(shop)==='已绑定浏览器'?'good':'pending'}
function syncLabel(shop:Shop){return !shop.last_synced_at?'未同步':shop.sync_stale?'同步已超过24小时':'已同步'}
function syncClass(shop:Shop){return shop.sync_stale||!shop.last_synced_at?'bad':'good'}
function startEdit(shop:Shop){editor.value=shop;draft.value={name:shop.name,publish_enabled:shop.publish_enabled??shop.enabled};dialogOpen.value=true;error.value='';notice.value=''}

async function load(){
  loading.value=true; error.value=''
  const [reply,browserReply]=await Promise.all([window.pod.shops('list',{keyword:keyword.value,include_removed:includeRemoved.value}),window.pod.miaoshouBrowser('list')])
  if(reply.ok) shops.value=reply.value as Shop[]; else error.value='店铺列表读取失败，请检查服务器连接。'
  if(browserReply.ok){const value=browserReply.value as {browsers:MiaoshouBrowser[];shopBindings:Record<string,MiaoshouShopBinding>};browserBindings.value=value.shopBindings||{}}
  loading.value=false
}

async function save(){
  if(saving.value||!editor.value||!draft.value.name.trim())return
  saving.value=true;error.value=''
  const reply=await window.pod.shops('update',{id:editor.value.id,body:{name:draft.value.name.trim(),enabled:draft.value.publish_enabled,row_version:editor.value.row_version}})
  if(reply.ok){notice.value='本地店铺资料已保存，妙手远端未被修改。';dialogOpen.value=false;editor.value=null;await load()} else error.value=reply.error==='conflict'?'店铺已被其他操作修改，请刷新后重试。':'店铺保存失败，请检查服务器状态。'
  saving.value=false
}
async function remove(shop:Shop){
  if(!window.confirm(`确定从本工作台移除“${shop.name}”？\n仅影响本地可选列表，妙手店铺和已有发布记录不会删除。`))return
  const reply=await window.pod.shops('delete',{id:shop.id}); if(reply.ok){notice.value='店铺已从本工作台移除。';await load()}else error.value='店铺移除失败，请刷新后重试。'
}
async function restore(shop:Shop){
  const reply=await window.pod.shops('restore',{id:shop.id}); if(reply.ok){notice.value='店铺已恢复到本工作台。';await load()}else error.value='店铺恢复失败，请刷新后重试。'
}
async function openCandidates(){
  candidateOpen.value=true;candidateLoading.value=true;error.value='';candidateWarning.value='';selectedKeys.value=[];candidatePlatform.value='all';candidateSite.value='all'
  const reply=await window.pod.shops('candidates',{platform:'all'})
  if(reply.ok){const value=reply.value as {candidates:ShopCandidate[];warnings?:string[]};candidates.value=value.candidates||[];candidateWarning.value=value.warnings?.length?`部分平台暂时无法读取：${value.warnings.join('、')}`:''}
  else{candidateOpen.value=false;error.value=reply.error==='conflict'?'妙手凭据未配置，请先在设置中填写 AppKey 和 AppSecret。':'妙手授权店铺读取失败，请检查凭据、权限和服务器网络。'}
  candidateLoading.value=false
}
async function addSelected(){
  if(!selectedCandidates.value.length)return
  syncing.value=true;error.value=''
  const reply=await window.pod.shops('select',{items:selectedCandidates.value.map(item=>({platform:item.platform,site:item.site,external_shop_id:item.external_shop_id,restore:item.removed}))})
  if(reply.ok){const value=reply.value as {count:number;restored?:number};notice.value=`已加入 ${value.count||0} 家店铺${value.restored?`，恢复 ${value.restored} 家`:''}。`;candidateOpen.value=false;await load()}else error.value=reply.error==='conflict'?'店铺状态已变化，请重新同步候选。':'加入店铺库失败，请稍后重试。'
  syncing.value=false
}
function resetSite(){if(candidateSite.value!=='all'&&!candidateSites.value.includes(candidateSite.value))candidateSite.value='all'}
onMounted(()=>void load())
</script>

<template>
 <section class="shops-page">
  <div class="page-toolbar">
   <p class="muted">管理本工作台的发布目标，店铺资料从妙手只读同步。</p>
   <div class="toolbar-actions"><button :disabled="syncing" class="primary" @click="openCandidates"><RefreshCw :class="{spin:syncing}"/>同步授权店铺</button></div>
  </div>
  <p v-if="hasStaleSync" class="sync-warning"><Clock3/>店铺同步资料尚未同步或已超过 24 小时；这不等于妙手授权已过期。</p>
  <p v-if="error" class="notice error" role="alert">{{error}}</p><p v-if="notice" class="notice" role="status">{{notice}}</p>
  <div class="toolbar-row"><label class="search"><Search :size="16"/><input v-model="keyword" type="search" placeholder="搜索店铺名称、外部店铺 ID 或平台" @keyup.enter="load"></label><button @click="load" :disabled="loading">查询</button><label class="check"><input v-model="includeRemoved" type="checkbox" @change="load">显示已移除</label><span class="toolbar-meta">{{visible.length}} 家店铺</span></div>
  <div class="shop-table">
   <div class="shop-head"><span>店铺</span><span>平台 / 站点</span><span>妙手授权</span><span>同步状态</span><span>本机绑定</span><span>操作</span></div>
   <div v-if="loading" class="empty-state"><RefreshCw class="spin"/><span>正在读取店铺资料…</span></div>
   <div v-else-if="!visible.length" class="empty-state"><Store/><strong>暂无本地店铺</strong><span>点击“同步授权店铺”，从妙手授权候选中选择要使用的店铺。</span></div>
   <div v-for="shop in visible" :key="shop.id" class="shop-row" :class="{removed:shop.removed}">
    <div><strong>{{shop.name}}</strong><small>外部店号：<code>{{shop.external_shop_id}}</code></small></div>
    <div><b>{{shop.platform}}</b><small>{{shop.site}}</small></div>
    <div><span class="status" :class="authClass(shop.auth_state,shop.auth_expires_at)">{{authLabel(shop.auth_state,shop.auth_expires_at)}}</span><small>到期：{{formatDate(shop.auth_expires_at)}}</small></div>
    <div><span class="status" :class="syncClass(shop)">{{syncLabel(shop)}}</span><small>{{formatDate(shop.last_synced_at)}}</small></div>
    <div><span class="status" :class="shop.publish_enabled?'good':'bad'">{{shop.publish_enabled?'可发布':'已禁用'}}</span><small>{{bindingLabel(shop)}}，需浏览器操作时使用</small></div>
    <div class="row-actions"><button class="tool" title="编辑本地资料" :aria-label="`编辑 ${shop.name}`" :disabled="shop.removed" @click="startEdit(shop)"><Pencil/></button><button v-if="shop.removed" class="tool" title="恢复到店铺库" :aria-label="`恢复 ${shop.name}`" @click="restore(shop)"><RotateCcw/></button><button v-else class="tool danger" title="从本工作台移除" :aria-label="`移除 ${shop.name}`" @click="remove(shop)"><Trash2/></button></div>
   </div>
  </div>

  <div v-if="candidateOpen" class="dialog-backdrop" @click.self="candidateOpen=false">
   <section class="candidate-dialog" role="dialog" aria-modal="true" aria-labelledby="candidate-title">
    <header class="dialog-head"><div><p class="eyebrow">妙手只读授权</p><h3 id="candidate-title">选择要加入店铺库的店铺</h3><p class="muted">候选来自妙手授权店铺，不会修改妙手数据。已移除店铺可勾选后恢复。</p></div><button class="tool" aria-label="关闭候选窗口" @click="candidateOpen=false"><X/></button></header>
    <div class="candidate-filters"><label>平台<select v-model="candidatePlatform" @change="resetSite"><option value="all">全部平台</option><option v-for="item in candidatePlatforms" :key="item" :value="item">{{item}}</option></select></label><label>站点<select v-model="candidateSite"><option value="all">全部站点</option><option v-for="item in candidateSites" :key="item" :value="item">{{item}}</option></select></label><span class="candidate-count">已选 {{selectedCandidates.length}} 家</span></div>
    <p v-if="candidateWarning" class="candidate-warning">同步提示：{{candidateWarning}}</p>
    <div v-if="candidateLoading" class="candidate-empty"><RefreshCw class="spin"/>正在读取妙手授权店铺…</div>
    <div v-else-if="!filteredCandidates.length" class="candidate-empty"><Store/><span>没有可用授权候选，请检查妙手授权或筛选条件。</span></div>
    <div v-else class="candidate-list"><label v-for="item in filteredCandidates" :key="candidateKey(item)" class="candidate-item"><input type="checkbox" :checked="selectedKeys.includes(candidateKey(item))" :disabled="item.selected" @change="toggleCandidate(item)"><span class="candidate-main"><strong>{{item.name}}</strong><small>{{item.platform}} · {{item.site}} · 外部店号 {{item.external_shop_id}}</small></span><span class="candidate-state" :class="item.removed?'restore':'selected'">{{item.selected?'已在店铺库':item.removed?'已移除，可恢复':'可加入'}}</span><ChevronRight/></label></div>
    <footer class="dialog-actions"><button @click="candidateOpen=false">取消</button><button class="primary" :disabled="!selectedCandidates.length||syncing" @click="addSelected"><Check/>{{syncing?'加入中…':`加入所选（${selectedCandidates.length}）`}}</button></footer>
   </section>
  </div>
  <div v-if="dialogOpen" class="dialog-backdrop" @click.self="dialogOpen=false"><form class="shop-dialog" @submit.prevent="save"><header class="dialog-head"><h3>编辑本地店铺资料</h3><button type="button" class="tool" aria-label="关闭" @click="dialogOpen=false"><X/></button></header><p class="muted">平台、站点和外部店铺 ID 来自妙手同步，只能修改本工作台显示名称和发布状态。</p><label>显示名称<input v-model="draft.name" maxlength="120" required></label><label class="check"><input v-model="draft.publish_enabled" type="checkbox">允许作为新发布任务的目标店铺</label><div class="dialog-actions"><button type="button" @click="dialogOpen=false">取消</button><button class="primary" :disabled="saving"><Save/>保存本地资料</button></div></form></div>
 </section>
</template>

<style scoped>
.shops-page{--warning:#e7c989;display:grid;grid-template-columns:minmax(0,1fr);gap:16px;margin-top:18px}
:global(html[data-cockpit-theme="light"] .shops-page){--warning:#855408}
.toolbar-actions button,.toolbar-row button,.dialog-actions button{min-height:36px;padding:0 14px;font-size:13px;white-space:nowrap;border-radius:7px}
.shops-page .primary{background:var(--accent);color:var(--cockpit-bg);font-weight:600}
.shops-page .primary:hover:not(:disabled){filter:brightness(1.06)}
.shop-table,.toolbar-row,.sync-warning,.notice,.candidate-dialog,.shop-dialog{border-radius:8px}
.page-toolbar,.toolbar-row,.shop-head,.shop-row,.dialog-head,.dialog-actions{display:flex;align-items:center;gap:14px}.page-toolbar{justify-content:space-between;align-items:center}.toolbar-actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.toolbar-actions button,.dialog-actions button,.candidate-filters select{display:inline-flex;align-items:center;gap:7px}.page-toolbar h2,.dialog-head h3{display:flex;align-items:center;gap:9px;margin:5px 0}.eyebrow{margin:0;color:var(--accent);font-size:12px}.muted{color:var(--muted);margin:4px 0;font-size:13px;line-height:1.5}.toolbar-row{padding:12px;border:1px solid var(--line);background:var(--cockpit-panel)}.search{display:flex;align-items:center;gap:8px;flex:1;min-width:220px;height:36px;padding:0 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:var(--muted)}.search:focus-within{border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 18%,transparent)}.search input{width:100%;min-width:0;outline:0;border:0;background:transparent;color:inherit;font:inherit}.check{display:flex;align-items:center;gap:7px;white-space:nowrap}.check input{accent-color:var(--accent)}.toolbar-meta{color:var(--muted);font-size:12px}.sync-warning,.notice{display:flex;align-items:center;gap:8px;padding:10px 12px;border-left:3px solid var(--accent);background:var(--cockpit-panel);margin:0}.sync-warning{color:var(--warning);border-color:#d4a64c}.notice.error{border-color:var(--cockpit-danger)}.shop-table{border:1px solid var(--line);background:var(--cockpit-panel);overflow:auto}.shop-head,.shop-row{display:grid;grid-template-columns:minmax(0,1.4fr) 1fr 1.15fr 1.15fr 1.1fr 88px;padding:0;min-width:960px}.shop-head>*,.shop-row>div{padding-block:13px}
.shop-head,.shop-head>span:first-child{background:var(--cockpit-input)}
.shop-row>div:first-child,.shop-head>span:first-child{position:sticky;left:0;z-index:1;padding-inline:16px 10px;align-self:stretch;display:flex;flex-direction:column;justify-content:center;box-shadow:1px 0 var(--line);overflow-wrap:anywhere}
.shop-row>div:first-child{background:var(--panel)}
.shop-row:hover,.shop-row:hover>div:first-child{background:color-mix(in srgb,var(--panel) 95%,var(--accent))}
.shop-head{color:var(--muted);font-size:12px;border-bottom:1px solid var(--line)}.shop-row{border-bottom:1px solid var(--line);min-height:76px}.shop-row:last-child{border-bottom:0}.shop-row strong,.shop-row small{display:block}.shop-row small{color:var(--muted);font-size:12px;margin-top:4px}.shop-row code{font-size:12px;overflow-wrap:anywhere}.removed{opacity:.6}.status{font-size:12px;font-weight:600;display:inline-flex;gap:6px;align-items:center}
.status:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}.status.good{color:var(--cockpit-success)}.status.bad{color:var(--cockpit-danger)}.status.pending{color:var(--warning)}.row-actions{display:flex;gap:6px}.tool{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0}.danger{color:var(--cockpit-danger)}.empty-state,.candidate-empty{min-height:220px;display:grid;place-items:center;align-content:center;gap:10px;border:1px dashed var(--line);color:var(--muted)}.empty-state svg,.candidate-empty svg{width:24px;height:24px}.empty-state strong{color:var(--text)}.dialog-backdrop{position:fixed;inset:0;display:grid;place-items:center;background:#0008;z-index:10;padding:16px}.candidate-dialog,.shop-dialog{width:min(760px,calc(100vw - 32px));max-height:min(760px,calc(100vh - 32px));border:1px solid var(--line);background:var(--cockpit-panel);color:var(--text);padding:22px;display:grid;gap:15px;overflow:auto}.shop-dialog{width:min(520px,calc(100vw - 32px))}.shop-dialog>label:not(.check){display:grid;gap:7px;color:var(--muted);font-size:12px}.shop-dialog>label:not(.check)>input{height:35px;padding:0 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:var(--text);font:inherit;outline:0}.shop-dialog>label:not(.check)>input:focus{border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 18%,transparent)}.dialog-head{justify-content:space-between;align-items:flex-start}.dialog-head .tool{flex:0 0 auto}.candidate-filters{display:flex;align-items:flex-end;gap:12px;padding:12px;background:color-mix(in srgb,var(--cockpit-panel) 80%,var(--line));border:1px solid var(--line)}.candidate-filters label{display:grid;gap:5px;color:var(--muted);font-size:12px}.candidate-filters select{min-width:150px}.candidate-count{margin-left:auto;color:var(--accent);font-size:13px}.candidate-list{display:grid;gap:8px;max-height:420px;overflow:auto}.candidate-item{display:flex;align-items:center;gap:11px;padding:12px;border:1px solid var(--line);background:color-mix(in srgb,var(--cockpit-panel) 86%,black);cursor:pointer}.candidate-item:hover{border-color:var(--accent)}.candidate-item input{accent-color:var(--accent)}.candidate-main{flex:1;min-width:0}.candidate-main strong,.candidate-main small{display:block}.candidate-main small{color:var(--muted);margin-top:4px;overflow-wrap:anywhere}.candidate-state{font-size:12px;white-space:nowrap}.candidate-state.selected{color:var(--muted)}.candidate-state.restore{color:var(--warning)}.dialog-actions{justify-content:flex-end}.spin{animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
.shops-page{container:shops / inline-size}
@container shops (max-width:965px){
 .shop-head,.shop-row{min-width:690px;grid-template-columns:minmax(0,1.4fr) .72fr 1.1fr .97fr 1.12fr 84px;gap:10px}
 .shop-row>div:first-child,.shop-head>span:first-child{padding-inline:10px}
 .shop-row small{font-size:11px}
}
@media(max-width:760px){.page-toolbar{align-items:flex-start;gap:12px;flex-direction:column}.toolbar-row{flex-wrap:wrap}.search{flex-basis:100%}.candidate-filters{flex-wrap:wrap}.candidate-count{margin-left:0;width:100%}}
</style>
