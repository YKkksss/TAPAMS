<script setup lang="ts">
import {nextTick,onMounted,onUnmounted,provide,ref} from 'vue'
import CompositionNotice from './CompositionNotice.vue'
import {useDraftChecks} from './catalog/draftChecks'
import {compositionProgressKey,createCompositionProgress} from './compositionProgress'
import {Orbit, House, Inbox, Settings2, Menu, Monitor, LogOut, RefreshCw, Images, PackageOpen, Store} from '@lucide/vue'
import HomePage from './HomePage.vue'
import SourcingPage from './SourcingPage.vue'
import PrintsPage from './PrintsPage.vue'
import StudioPage from './StudioPage.vue'
import {Sparkles,Palette} from '@lucide/vue'
import type {Profile, Batch, Appearance} from './model'
import AccountPage from './AccountPage.vue'
import InboxPage from './InboxPage.vue'
import CatalogPage from './CatalogPage.vue'
import CompositionPage from './CompositionPage.vue'
import ProductDraftPage from './ProductDraftPage.vue'
import ShopsPage from './ShopsPage.vue'
import {Layers,FileCheck2} from '@lucide/vue'
import SettingsPage from './SettingsPage.vue'
import TransferBar from './TransferBar.vue'

const station = ref<Profile|null>(null)
const {CheckHost}=useDraftChecks(()=>station.value)
const composition=createCompositionProgress(()=>station.value?.runtime.imports||[])
provide(compositionProgressKey,composition)
const initialized = ref(false)
const leaving = ref(false)
const reconnecting = ref(false)
const titles = {home:'首页',sources:'选品中心',prints:'印花中心',studio:'AI 创作中心',catalog:'商品库',compose:'组合贴图',drafts:'商品发布稿',inbox:'任务中心',shops:'店铺库',settings:'设置'}
const studioSelection=ref<string[]>([])
const studioBatchMode=ref(false)
const compositionSelection=ref<string[]>([])
function composeFrom(ids:string[]){
  compositionSelection.value=ids
  location.hash='#/compose'
}
const studioBatch=ref('')
function openBatch(id:string){
  studioBatch.value=id
  location.hash='#/studio'
}
function createFrom(ids:string[]){
  studioSelection.value=ids
  studioBatchMode.value=true
  location.hash='#/studio'
}
type Page = keyof typeof titles
const page = ref<Page>('home')
const open = ref(false)
const busy = ref(false)
const warning = ref('')
const synced = ref('')
const batches = ref<Batch[]>([])
const appearance = ref(window.WorkspaceAppearance.current)
let unsubscribe: (()=>void)|undefined
let retry: ReturnType<typeof setTimeout>|undefined
let delay = 3000
let pending = false
let generation = 0

const pageTitle = ref<HTMLHeadingElement>()
const positions = new Map<Page,number>()
let restoring: ResizeObserver | undefined
let restoreTimer: ReturnType<typeof setTimeout> | undefined
function stopRestore() {
  restoring?.disconnect()
  clearTimeout(restoreTimer)
}
function showPage(top:number) {
  window.scrollTo({top,left:0,behavior:'instant'})
  pageTitle.value?.focus({preventScroll:true})
  // 返回时列表可能还在读取中，内容变高后再恢复，避免被旧页面高度截断。
  const content = pageTitle.value?.closest('main')
  if (!content || scrollY >= top-1) return
  let last = scrollY
  restoring = new ResizeObserver(() => {
    if (scrollY !== last) return stopRestore()
    window.scrollTo({top,behavior:'instant'})
    last = scrollY
    if (last >= top-1) stopRestore()
  })
  restoring.observe(content)
  restoreTimer = setTimeout(stopRestore,2000)
}
function route() {
  open.value = false
  const target = location.hash.slice(2)
  const next = location.hash.startsWith('#/') && Object.hasOwn(titles,target) ? target as Page : 'home'
  if (next !== page.value) {
    stopRestore()
    positions.set(page.value,scrollY)
    page.value = next
    const returning = history.state?.workbenchPage === next
    if (!returning) history.replaceState({...history.state,workbenchPage:next}, '')
    void nextTick(() => showPage(returning ? positions.get(next) ?? 0 : 0))
  }
  if (location.hash !== '#/' + page.value) location.replace('#/' + page.value)
}
function reconnect() {
  clearTimeout(retry)
  retry = setTimeout(() => sync(), delay)
  delay = Math.min(delay * 2, 30000)
}
function enterHome() {
  stopRestore()
  positions.clear()
  studioSelection.value=[]
  studioBatchMode.value=false
  compositionSelection.value=[]
  studioBatch.value=''
  page.value='home'
  open.value=false
  if (location.hash!=='#/home') location.replace('#/home')
}
function signed(user:Profile) {
  enterHome()
  station.value=user
  warning.value=''
  void sync(true)
}
async function logout() {
  leaving.value=true
  disconnect('')
  try {
    const reply=await window.pod.logout()
    if (!reply.ok) warning.value='已退出本机，服务器未确认会话撤销。'
  } catch { warning.value='服务器未确认会话撤销。' }
  finally { leaving.value=false }
}
function disconnect(message='登录已失效，请重新登录。') {
  reconnecting.value=false
  clearTimeout(retry)
  pending=false
  open.value=false
  generation++
  composition.batch=undefined
  station.value = null
  batches.value = []
  synced.value = ''
  warning.value = message
}
async function sync(snapshot = false) {
  if (busy.value) { pending = true; return }
  const current = generation
  busy.value = true
  clearTimeout(retry)
  try {
    if (!snapshot || !station.value) {
      const connection = await window.pod.connect()
      if (generation !== current) return
      if (!connection.ok) throw Error(connection.error)
      reconnecting.value=false
      if (!station.value) enterHome()
      station.value = connection.value
    }
    const result = await window.pod.batches()
    if (generation !== current) return
    if (!result.ok) throw Error(result.error)
    batches.value = result.value
    warning.value = ''
    delay = 3000
    synced.value = new Date().toLocaleTimeString('zh-CN',{hour12:false})
  } catch (err) {
    if (generation !== current) return
    if (err instanceof Error && err.message==='signedOut') return disconnect('')
    if (err instanceof Error && err.message==='expired') return disconnect()
    const blocked = err instanceof Error && ['unauthorized','denied','invalid'].includes(err.message)
    if (blocked && !station.value) return disconnect()
    reconnecting.value=!station.value
    warning.value = blocked ? '账号暂不可用，请重新登录。' : '服务器暂不可用，正在自动重连。'
    reconnect()
  } finally {
    initialized.value = true
    busy.value = false
    if (pending) { pending = false; void sync(true) }
  }
}
function setLook(patch:Partial<Appearance>) { window.WorkspaceAppearance.update(patch) }
function readLook() { appearance.value = window.WorkspaceAppearance.current }
onMounted(() => {
  document.addEventListener('cockpit:appearance-changed',readLook)
  history.scrollRestoration = 'manual'
  history.replaceState({...history.state,workbenchPage:page.value}, '')
  window.addEventListener('hashchange',route)
  unsubscribe = window.pod.subscribe(({state,expired,snapshot}) => {
    if (expired) return disconnect()
    if (!station.value) return
    if (state) {
      station.value.runtime = state
      if (state.device) station.value.state = state.device
      if (state.lastSeen) station.value.lastSeen = state.lastSeen
    }
    if (snapshot) void sync(true)
  })
  void sync()
})
onUnmounted(() => {
  stopRestore()
  history.scrollRestoration = 'auto'
  generation++
  unsubscribe?.()
  clearTimeout(retry)
  document.removeEventListener('cockpit:appearance-changed',readLook)
  window.removeEventListener('hashchange',route)
})
</script>

<template>
  <main v-if="!initialized || leaving" class="loading">请稍候…</main>
  <main v-else-if="!station && reconnecting" class="loading">
    <div><p role="status">{{warning}}</p><button @click="logout">退出登录</button></div>
  </main>
  <AccountPage v-else-if="!station" :notice="warning" @signed="signed"/>
  <template v-else>
    <header class="workbench-header workspace-shell" :class="{'is-menu-open':open}">
      <a class="workbench-brand" href="#/home"><span class="workbench-logo"><Orbit/></span><span class="ws-shell-brand-copy">服装 POD<span class="ws-shell-brand-subtitle">泰国工作台</span></span></a>
      <button class="ws-shell-menu-toggle" aria-label="菜单" :aria-expanded="open" @click="open=!open"><Menu/></button>
      <div class="ws-shell-menu">
        <div class="ws-shell-nav-caption">工作空间</div>
        <nav class="workbench-nav" @click="open=false">
          <a href="#/home" :aria-current="page==='home'?'page':undefined"><House/>首页<i v-if="page==='home'" class="ws-shell-active-dot"/></a>
          <a href="#/sources" :aria-current="page==='sources'?'page':undefined"><Images/>选品中心<i v-if="page==='sources'" class="ws-shell-active-dot"/></a>
          <a href="#/prints" :aria-current="page==='prints'?'page':undefined"><Palette/>印花中心<i v-if="page==='prints'" class="ws-shell-active-dot"/></a>
          <a href="#/studio" :aria-current="page==='studio'?'page':undefined"><Sparkles/>AI 创作中心<i v-if="page==='studio'" class="ws-shell-active-dot"/></a>
          <a href="#/catalog" :aria-current="page==='catalog'?'page':undefined"><PackageOpen/>商品库<i v-if="page==='catalog'" class="ws-shell-active-dot"/></a>
          <a href="#/compose" :aria-current="page==='compose'?'page':undefined"><Layers/>组合贴图<i v-if="page==='compose'" class="ws-shell-active-dot"/></a>
          <a href="#/drafts" :aria-current="page==='drafts'?'page':undefined"><FileCheck2/>商品发布稿<i v-if="page==='drafts'" class="ws-shell-active-dot"/></a>
          <a href="#/inbox" :aria-current="page==='inbox'?'page':undefined"><Inbox/>任务中心<i v-if="page==='inbox'" class="ws-shell-active-dot"/></a>
          <a href="#/shops" :aria-current="page==='shops'?'page':undefined"><Store/>店铺库<i v-if="page==='shops'" class="ws-shell-active-dot"/></a>
          <a href="#/settings" :aria-current="page==='settings'?'page':undefined"><Settings2/>设置<i v-if="page==='settings'" class="ws-shell-active-dot"/></a>
        </nav>
        <div class="ws-shell-bottom">
          <div v-if="station && station.runtime.events!=='disabled'" class="ws-shell-sync" :data-state="station?.runtime.events==='online'?'ready':'error'">
            <i class="ws-shell-sync-dot"/>{{station?.runtime.events==='online'?'实时连接':station?.runtime.events==='connecting'?'连接中':'重连中 · 定时同步'}}
          </div>
          <div class="ws-shell-local"><span class="ws-shell-local-icon"><Monitor/></span><div>
            <strong>{{station.username}}</strong><span class="ws-shell-context">{{warning?'连接异常':station?'服务器已连接':'连接服务器中'}}</span>
          </div><button class="tool" title="退出登录" aria-label="退出登录" @click="logout"><LogOut/></button></div>
        </div>
      </div>
    </header>
    <CompositionNotice/>
    <CheckHost/>
    <main class="content">
      <div class="heading">
        <h1 ref="pageTitle" tabindex="-1">{{titles[page]}}</h1>
        <a v-if="composition.activeCount||composition.status?.kind==='preparing'" href="#/inbox" class="composition-link">组合贴图 · {{composition.activeCount?composition.activeCount+' 项进行中':'准备中'}}</a>
        <small aria-live="polite">{{busy?'同步中…':warning?'同步失败':synced+' 已同步'}}</small>
        <button class="tool" title="重新同步" aria-label="重新同步" :disabled="busy" @click="sync()"><RefreshCw/></button>
      </div>
      <p v-if="warning" role="alert">{{warning}}</p>
      <p v-if="station.saveFailed" role="alert">本机无法安全保存会话，关闭工作台后需重新登录。</p>
      <TransferBar v-if="(page==='inbox' || page==='settings') && !warning" :profile="station"/>
      <HomePage v-if="page==='home'" :rows="batches" :busy="busy" :error="!!warning" :username="station.username"/>
      <SourcingPage v-else-if="page==='sources'" :profile="station"/>
      <PrintsPage v-else-if="page==='prints'" :profile="station" :batches="batches" @create="createFrom" @batch="openBatch" @compose="composeFrom"/>
      <StudioPage v-else-if="page==='studio'" :initial="studioSelection" :batch="studioBatch" :start-batch="studioBatchMode" @consumed="studioSelection=[];studioBatch='';studioBatchMode=false"/>
      <CatalogPage v-else-if="page==='catalog'" :profile="station"/>
      <ShopsPage v-else-if="page==='shops'"/>
      <CompositionPage v-else-if="page==='compose'" embedded :profile="station" :initial="compositionSelection" @consumed="compositionSelection=[]"/>
      <ProductDraftPage v-else-if="page==='drafts'" embedded :profile="station"/>
      <SettingsPage v-else-if="page==='settings'" :profile="station" :look="appearance" @change="setLook"/>
      <InboxPage v-else :rows="batches" :runtime="station.runtime" :busy="busy" :error="!!warning" :can-read="!!station && !warning" @refresh="sync()" @batch="openBatch"/>
    </main>
  </template>
</template>
<style scoped>
h1[tabindex="-1"]:focus{outline:none}
.composition-link{font-size:13px;color:var(--accent);white-space:nowrap}
@media(max-width:620px){.heading{flex-wrap:wrap}.composition-link{order:1;flex-basis:100%}}
</style>
