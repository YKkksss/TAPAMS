<script setup lang="ts">
import {Sun,Moon,Check,Monitor,Palette} from '@lucide/vue'
import type {Profile,Appearance} from './model'
defineProps<{profile:Profile|null; look:Appearance}>()
defineEmits<{change:[Partial<Appearance>]}>()
const states:Record<string,string> = {online:'在线',offline:'离线',active:'已启用',disabled:'已停用',readonly:'只读会话'}
const accents = {ocean:'海洋青', emerald:'翡翠绿', violet:'星云紫'}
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
    <h2><Palette/>外观</h2>
    <div class="option">主题<div class="choice">
      <button :aria-pressed="look.theme==='dark'" @click="$emit('change',{theme:'dark'})"><Moon/>深海黑</button>
      <button :aria-pressed="look.theme==='light'" @click="$emit('change',{theme:'light'})"><Sun/>雾光白</button>
    </div></div>
    <div class="option">强调色<div class="swatches">
      <button v-for="(name,key) in accents" :key="key" :class="key" :aria-label="name" :title="name" :aria-pressed="look.accent===key" @click="$emit('change',{accent:key})"><Check v-if="look.accent===key"/></button>
    </div></div>
    <label class="option">玻璃材质<input type="checkbox" :checked="look.material" @change="$emit('change',{material:!look.material})"></label>
    <label class="option">界面动效<input type="checkbox" :checked="look.motion" @change="$emit('change',{motion:!look.motion})"></label>
  </section>
</template>
