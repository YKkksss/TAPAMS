<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {Inbox, ChevronDown, AlertCircle, Clock3} from '@lucide/vue'
import type {Batch,Steps} from './model'
const props = defineProps<{rows:Batch[]; busy:boolean; error:boolean; canRead:boolean}>()
const expanded = ref('')
const detail = ref<Steps>()
const failed = ref(false)
const phases:Record<string,string> = {queued:'排队中',waiting_device:'等待设备',waiting_external:'等待外部结果',uncertain:'待核实',waiting_human:'等待人工处理',blocked:'等待前置步骤'}
watch([expanded,()=>props.rows],async (_,__,onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  detail.value = undefined
  failed.value = false
  if (!props.canRead || !expanded.value || !props.rows.some(row=>row.id===expanded.value)) return
  try {
    const reply = await window.pod.steps(expanded.value)
    if (stale) return
    if (reply.ok) detail.value = reply.value
    else failed.value = true
  } catch { if (!stale) failed.value = true }
})
const filter = ref(false)
const attention = computed(() => props.rows.filter(b => b.counts.uncertain || b.counts.failed))
const kinds:Record<string,string> = {trend:'趋势采集',link:'链接采集',upload:'文件上传',extract:'印花提取',generate:'印花裂变',inspect:'印花检查',archive:'编号归档',compose:'合图',publish:'逐店发布',reconcile:'发布核对',shop_sync:'店铺同步',production:'商品生产'}
const states:Record<string,string> = {created:'已创建',running:'进行中',succeeded:'已完成',failed:'失败',partial_failed:'部分失败',cancelled:'已取消'}
</script>
<template>
  <div class="tabs">
    <button :aria-pressed="!filter" @click="filter=false"><Clock3/>最近批次</button>
    <button :aria-pressed="filter" @click="filter=true"><AlertCircle/>待处理 {{error?'':attention.length}}</button>
  </div>
  <div v-if="!rows.length || (filter && !attention.length)" class="empty">
    <Inbox :size="40"/>{{busy?'正在读取批次…':error?'批次数据暂不可用':filter?'最近批次暂无异常':'暂无批次'}}
  </div>
  <section v-else aria-label="批次列表">
    <details v-for="row in filter?attention:rows" :key="row.id" :open="expanded===row.id">
      <summary @click.prevent="expanded=expanded===row.id?'':row.id">
        <span><b>{{kinds[row.kind] || row.kind}}</b><small>{{new Date(row.created_at).toLocaleString('zh-CN')}}</small></span>
        <span class="progress">{{row.counts.succeeded}} / {{row.counts.total}} 步</span>
        <span :class="{danger:row.counts.failed || row.counts.uncertain}">{{row.counts.uncertain?'待核实':states[row.state] || row.state}}</span>
        <ChevronDown/>
      </summary>
      <p>批次编号：{{row.id}}</p>
      <p>待处理 {{row.counts.pending}}　待核实 {{row.counts.uncertain}}　失败 {{row.counts.failed}}　已取消 {{row.counts.cancelled}}</p>
      <template v-if="canRead && expanded===row.id">
        <p v-if="!detail">{{failed?'步骤暂不可用':'正在读取步骤…'}}</p>
        <p v-for="step in detail?.rows" :key="step.id">
          {{kinds[step.kind] || step.kind}} · {{phases[step.state] || states[step.state] || step.state}} · {{step.progress}}%
          <span v-if="step.error" class="danger">{{step.error}}</span>
        </p>
        <p v-if="detail?.more">仅显示最近 100 个步骤</p>
      </template>
    </details>
  </section>
</template>
