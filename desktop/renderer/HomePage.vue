<script setup lang="ts">
import {computed} from 'vue'
import {ArrowRight, CircleAlert, CircleCheck, Images, Inbox, Layers, Loader, PackageOpen} from '@lucide/vue'
import type {Batch} from './model'
import {kinds,states} from './taskLabels'

const props=defineProps<{username:string;rows:Batch[];busy:boolean;error:boolean}>()
const shortcuts=[
  {href:'#/sources',icon:Images,label:'选品中心',detail:'本地素材与提取'},
  {href:'#/prints',icon:Layers,label:'印花中心',detail:'审核与印花编号'},
  {href:'#/studio',icon:Images,label:'AI 创作中心',detail:'自由生图与印花裂变'},
  {href:'#/catalog',icon:PackageOpen,label:'商品库',detail:'基础商品与服装模板'},
  {href:'#/inbox',icon:Inbox,label:'任务中心',detail:'本机任务与远程批次'}
]
const attention=(row:Batch)=>row.counts.failed>0 || row.counts.uncertain>0
const metrics=computed(()=>[
  {label:'最近批次',icon:Layers,count:props.rows.length},
  {label:'进行中',icon:Loader,count:props.rows.filter(row=>row.state==='running').length},
  {label:'已完成',icon:CircleCheck,count:props.rows.filter(row=>row.state==='succeeded').length},
  {label:'待处理',icon:CircleAlert,count:props.rows.filter(attention).length}
])
</script>

<template>
  <section class="welcome">
    <h2>欢迎回来，{{username}}</h2>
    <nav aria-label="常用入口">
      <a v-for="link in shortcuts" :key="link.href" :href="link.href">
        <component :is="link.icon" class="symbol" :size="23"/>
        <span>{{link.label}}<small>{{link.detail}}</small></span>
        <ArrowRight :size="17"/>
      </a>
    </nav>
  </section>
  <section aria-label="服务端批次概览">
    <div class="title"><h2>批次概览</h2><small>最近 20 个服务端批次</small></div>
    <dl>
      <div v-for="metric in metrics" :key="metric.label">
        <dt><component :is="metric.icon" :size="16"/>{{metric.label}}</dt>
        <dd>{{error || (busy && !rows.length) ? '—' : metric.count}}</dd>
      </div>
    </dl>
  </section>
  <section>
    <div class="title"><h2>最近动态</h2><a href="#/inbox">查看全部任务<ArrowRight :size="15"/></a></div>
    <div v-if="error || !rows.length" class="placeholder"><Inbox :size="26"/>{{error?'批次暂不可用':busy?'正在同步批次…':'暂无服务端批次'}}</div>
    <table v-else>
      <thead><tr><th>任务类型</th><th>创建时间</th><th>成功步骤</th><th>状态</th></tr></thead>
      <tbody>
        <tr v-for="row in rows.slice(0,5)" :key="row.id">
          <td>{{kinds[row.kind] || row.kind}}</td>
          <td>{{new Date(row.created_at).toLocaleString('zh-CN',{hour12:false})}}</td>
          <td>{{row.counts.succeeded}} / {{row.counts.total}}</td>
          <td :class="{danger:attention(row),done:row.state==='succeeded'}">{{row.counts.uncertain?'待核实':states[row.state] || row.state}}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.welcome h2 {overflow-wrap:anywhere}
.welcome{container:shortcuts / inline-size}
nav {display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}
a,.title,dt {display:flex;align-items:center;gap:8px}
a {color:var(--accent);text-decoration:none;font-size:13px}
nav a {padding:18px 14px;gap:12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:inherit;font-size:15px;font-weight:600}
nav a:hover {background:var(--cockpit-hover);border-color:var(--accent)}
nav a>svg:last-child {margin-left:auto;color:var(--muted)}
nav a:hover>svg:last-child,.done,.symbol {color:var(--accent)}
nav small {display:block;font-weight:400;margin-top:3px}
nav svg{flex:none}
@container shortcuts (max-width:1140px){
 nav a{position:relative;align-items:flex-start;flex-direction:column;gap:10px;padding:14px 12px}
 nav a>svg:last-child{position:absolute;top:16px;right:12px}
}
@container shortcuts (max-width:690px){nav{grid-template-columns:repeat(2,minmax(0,1fr))}}
.title {justify-content:space-between;margin-bottom:18px}
.title h2 {margin:0}
.title a:hover {text-decoration:underline}
dl {grid-template-columns:repeat(4,1fr);gap:0;font-variant-numeric:tabular-nums}
dl div {padding-left:24px;border-left:1px solid var(--line)}
dl div:first-child {padding:0;border:0}
dt {font-size:13px}
dd {font-size:26px;font-weight:600;margin-top:4px}
.placeholder {display:grid;justify-items:center;gap:10px;color:var(--muted);padding:44px 0}
table {width:100%;border-collapse:collapse;text-align:left;font-variant-numeric:tabular-nums}
th,td {padding:12px;border-bottom:1px solid var(--line)}
th {background:var(--cockpit-input);font-size:12px;color:var(--muted);font-weight:500}
th:last-child,td:last-child {text-align:right}
td:nth-child(2) {color:var(--muted)}
@media(max-width:760px){
  nav {grid-template-columns:1fr;gap:8px}
  nav a {padding:12px 16px}
  dl {grid-template-columns:repeat(2,1fr);row-gap:16px}
  dl div:nth-child(3) {padding:0;border:0}
  th,td {padding:10px 4px;font-size:13px}
  th:nth-child(2),td:nth-child(2) {display:none}
}
</style>
