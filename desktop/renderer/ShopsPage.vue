<script setup lang="ts">
import {computed, onMounted, ref} from 'vue'
import {Plus, RefreshCw, Save, Store, Trash2, X} from '@lucide/vue'
import type {Shop} from './model'

const shops=ref<Shop[]>([])
const loading=ref(false), saving=ref(false), syncing=ref(false), error=ref(''), notice=ref(''), keyword=ref(''), includeRemoved=ref(false)
const editor=ref<Shop|null>(null)
const dialogOpen=ref(false)
const draft=ref({platform:'pddkj',site:'TH',external_shop_id:'',name:'',enabled:true})
const syncTarget=ref('tiktok:TH')
const syncTargets=[
 {value:'tiktok:TH',label:'TikTok 泰国'},
 {value:'shopee:TH',label:'虾皮 泰国'},
 {value:'pddkj:PDDKJ',label:'Temu 全托'}
]
const platformOptions=[
 {value:'tiktok',label:'TikTok 普通店铺'},
 {value:'tiktokGlobal',label:'TikTok 全球店铺'},
 {value:'pddkj',label:'Temu 全托'},
 {value:'pddkjChoice',label:'Temu 半托'},
 {value:'shopee',label:'虾皮普通店铺'},
 {value:'shopeeGlobal',label:'虾皮全球店铺'},
 {value:'mercadolibre',label:'美客多'},
 {value:'ozon',label:'Ozon'},
 {value:'shein',label:'SHEIN'},
 {value:'sheinChoice',label:'SHEIN 半托'}
]
const visible=computed(()=>shops.value.filter(item=>includeRemoved.value||!item.removed))
function startCreate(){ editor.value=null; draft.value={platform:'pddkj',site:'PDDKJ',external_shop_id:'',name:'',enabled:true}; dialogOpen.value=true; error.value=''; notice.value='' }
function startEdit(shop:Shop){ editor.value=shop; draft.value={platform:shop.platform,site:shop.site,external_shop_id:shop.external_shop_id,name:shop.name,enabled:shop.enabled}; dialogOpen.value=true; error.value=''; notice.value='' }
async function load(){
 loading.value=true; error.value=''
 const reply=await window.pod.shops('list',{keyword:keyword.value,include_removed:includeRemoved.value})
 if(reply.ok) shops.value=reply.value as Shop[]; else error.value='店铺列表读取失败，请检查服务器连接。'
 loading.value=false
}
async function save(){
 if(saving.value) return
 if(!draft.value.name.trim()||!draft.value.external_shop_id.trim()){error.value='请填写店铺名称和外部店铺 ID。';return}
 saving.value=true; error.value=''
 const reply=editor.value
   ? await window.pod.shops('update',{id:editor.value.id,body:{name:draft.value.name,enabled:draft.value.enabled,row_version:editor.value.row_version}})
   : await window.pod.shops('create',draft.value)
 if(reply.ok){ notice.value=editor.value?'店铺信息已保存。':'店铺已添加。'; dialogOpen.value=false; editor.value=null; await load() }
 else error.value=reply.error==='conflict'?'店铺已被其他操作修改，请刷新后重试。':'店铺保存失败，请检查字段和服务器状态。'
 saving.value=false
}
async function remove(shop:Shop){
 if(!window.confirm(`确定移除店铺“${shop.name}”？已存在的发布记录不会删除。`)) return
 const reply=await window.pod.shops('delete',{id:shop.id})
 if(reply.ok){notice.value='店铺已移除。';await load()} else error.value='店铺移除失败，请刷新后重试。'
}
async function syncMiaoshou(){
 if(syncing.value) return
 const [platform,site]=syncTarget.value.split(':')
 const target=syncTargets.find(item=>item.value===syncTarget.value)?.label||`${platform} ${site}`
 syncing.value=true; error.value=''; notice.value=`正在从妙手读取 ${target} 店铺…`
 const reply=await window.pod.shops('sync',{platform,site})
 if(reply.ok){ const result=reply.value as {count?:number}; notice.value=`妙手同步完成，${target} 新增或更新 ${result.count||0} 家店铺。`; await load() }
 else if(reply.error==='conflict') error.value='妙手凭据未配置，请先在设置中填写 AppKey 和 AppSecret。'
 else error.value='妙手店铺同步失败，请检查凭据、授权权限和服务器网络。'
 syncing.value=false
}
function labelState(shop:Shop){return shop.removed?'已移除':shop.enabled?'已启用':'已停用'}
function platformLabel(platform:string){return platformOptions.find(item=>item.value===platform)?.label||platform.toUpperCase()}
onMounted(()=>void load())
</script>

<template>
 <section class="shops-page">
  <div class="page-toolbar">
   <div><p class="eyebrow">工作空间资源</p><h2><Store/>店铺库</h2><p class="muted">维护本地店铺资料，后续可作为发布稿的目标店铺。</p></div>
   <div class="toolbar-actions"><label class="sync-target">同步平台<select v-model="syncTarget" :disabled="syncing" aria-label="妙手同步平台"><option v-for="target in syncTargets" :key="target.value" :value="target.value">{{target.label}}</option></select></label><button :disabled="syncing" @click="syncMiaoshou"><RefreshCw :class="{spin:syncing}"/>从妙手同步</button><button class="primary" @click="startCreate"><Plus/>添加店铺</button></div>
  </div>
  <p v-if="error" class="notice error" role="alert">{{error}}</p><p v-if="notice" class="notice" role="status">{{notice}}</p>
  <div class="toolbar-row">
   <input v-model.trim="keyword" type="search" placeholder="搜索店铺名称、平台或外部 ID" @keyup.enter="load">
   <label class="check"><input v-model="includeRemoved" type="checkbox" @change="load">显示已移除</label>
   <button class="tool" title="刷新店铺" aria-label="刷新店铺" :disabled="loading" @click="load"><RefreshCw :class="{spin:loading}"/></button>
  </div>
  <div v-if="loading" class="empty-state">正在读取店铺…</div>
  <div v-else-if="!visible.length" class="empty-state"><Store :size="34"/><strong>暂无店铺</strong><span>添加店铺后，后续发布稿可以选择目标店铺。</span><button class="primary" @click="startCreate"><Plus/>添加第一家店铺</button></div>
  <div v-else class="shop-table" role="table" aria-label="店铺列表">
   <div class="shop-head" role="row"><span>店铺</span><span>平台 / 站点</span><span>外部店铺 ID</span><span>状态</span><span>操作</span></div>
   <div v-for="shop in visible" :key="shop.id" class="shop-row" :class="{removed:shop.removed}" role="row">
    <div><strong>{{shop.name}}</strong><small>{{shop.removed?'已从可用店铺中移除':shop.provider==='miaoshou'?'妙手同步':'本地维护'}}</small></div>
    <span>{{platformLabel(shop.platform)}} · {{shop.site.toUpperCase()}}</span><code>{{shop.external_shop_id}}</code>
    <span class="status" :data-state="shop.enabled&&!shop.removed?'active':'inactive'">{{labelState(shop)}}</span>
    <div class="row-actions"><button class="tool" title="编辑店铺" :aria-label="`编辑 ${shop.name}`" :disabled="shop.removed" @click="startEdit(shop)"><Save/></button><button class="tool danger" title="移除店铺" :aria-label="`移除 ${shop.name}`" :disabled="shop.removed" @click="remove(shop)"><Trash2/></button></div>
   </div>
  </div>
  <div v-if="dialogOpen" class="dialog-backdrop" @click.self="dialogOpen=false">
   <form class="shop-dialog" @submit.prevent="save"><div class="dialog-head"><div><p class="eyebrow">{{editor?'编辑店铺':'新增店铺'}}</p><h3>{{editor?'更新本地店铺资料':'添加本地店铺'}}</h3></div><button type="button" class="tool" title="关闭" aria-label="关闭" @click="dialogOpen=false"><X/></button></div>
    <label>店铺名称<input v-model.trim="draft.name" maxlength="120" required placeholder="例如：泰国服装主店"></label>
    <div class="two-col"><label>平台<select v-model="draft.platform" :disabled="!!editor"><option v-for="platform in platformOptions" :key="platform.value" :value="platform.value">{{platform.label}}</option></select></label><label>站点<input v-model.trim="draft.site" maxlength="40" required placeholder="TH" :disabled="!!editor"></label></div>
    <label>外部店铺 ID<input v-model.trim="draft.external_shop_id" maxlength="160" :disabled="!!editor" required placeholder="平台中的店铺标识"></label>
    <label v-if="editor" class="check"><input v-model="draft.enabled" type="checkbox">店铺可用于后续发布选择</label>
    <p class="muted">{{editor?'平台、站点和外部店铺 ID 来自妙手同步，编辑时保持不变。':'当前只保存本地店铺资料，不会连接或操作真实店铺。'}}</p><div class="dialog-actions"><button type="button" @click="dialogOpen=false">取消</button><button class="primary" :disabled="saving"><Save/>{{saving?'保存中…':'保存店铺'}}</button></div>
   </form>
  </div>
 </section>
</template>

<style scoped>
.shops-page input:not([type=checkbox]),.shops-page select{accent-color:var(--accent);min-width:0;background:var(--cockpit-input);color:inherit;border:1px solid var(--line);border-radius:6px;padding:8px;font:inherit;height:40px;outline:none}.shops-page input:not([type=checkbox]):focus,.shops-page select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}.shops-page input::placeholder{color:var(--muted)}.shops-page select{height:36px;padding:6px 28px 6px 10px}.shops-page option{background:var(--cockpit-panel);color:var(--text)}
.shops-page{display:grid;gap:18px}.page-toolbar,.toolbar-row,.shop-head,.shop-row,.dialog-head,.dialog-actions,.two-col{display:flex;align-items:center;gap:14px}.page-toolbar{justify-content:space-between;align-items:flex-end}.toolbar-actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.toolbar-actions button{display:inline-flex;align-items:center;gap:7px}.sync-target{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:12px;white-space:nowrap}.sync-target select{min-width:130px}.page-toolbar h2,.dialog-head h3{display:flex;align-items:center;gap:9px;margin:5px 0}.eyebrow{margin:0;color:var(--accent);font-size:12px}.muted{color:var(--muted);margin:4px 0;font-size:13px}.toolbar-row{padding:12px;border:1px solid var(--line);background:var(--cockpit-panel)}.toolbar-row input[type=search]{flex:1;min-width:220px}.check{display:flex;align-items:center;gap:7px;white-space:nowrap}.check input{accent-color:var(--accent)}.shop-table{border:1px solid var(--line);background:var(--cockpit-panel)}.shop-head,.shop-row{display:grid;grid-template-columns:1.4fr 1fr 1.2fr .8fr 110px;padding:13px 16px}.shop-head{color:var(--muted);font-size:12px;border-bottom:1px solid var(--line)}.shop-row{border-bottom:1px solid var(--line);min-height:64px}.shop-row:last-child{border-bottom:0}.shop-row strong,.shop-row small{display:block}.shop-row small{color:var(--muted);font-size:12px;margin-top:3px}.shop-row code{font-size:12px;overflow-wrap:anywhere}.removed{opacity:.56}.status{font-size:12px}.status[data-state=active]{color:#63d6a0}.status[data-state=inactive]{color:var(--muted)}.row-actions{display:flex;gap:6px}.danger{color:#ef8c8c}.empty-state{min-height:260px;display:grid;place-items:center;align-content:center;gap:10px;border:1px dashed var(--line);color:var(--muted)}.empty-state strong{color:var(--text)}.notice{padding:10px 12px;border-left:3px solid var(--accent);background:var(--cockpit-panel)}.notice.error{border-color:#ef8c8c}.dialog-backdrop{position:fixed;inset:0;display:grid;place-items:center;background:#0008;z-index:10}.shop-dialog{width:min(520px,calc(100vw - 32px));border:1px solid var(--line);background:var(--cockpit-panel);color:var(--text);padding:22px;display:grid;gap:15px}.shop-dialog label{display:grid;gap:6px}.dialog-head{justify-content:space-between}.dialog-actions{justify-content:flex-end}.two-col>*{flex:1}.spin{animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}@media(max-width:760px){.shop-head{display:none}.shop-row{grid-template-columns:1fr 1fr;gap:8px}.shop-row>:last-child{grid-column:2}.page-toolbar{align-items:flex-start;gap:12px}.toolbar-row{flex-wrap:wrap}.toolbar-row input[type=search]{flex-basis:100%}}
</style>
