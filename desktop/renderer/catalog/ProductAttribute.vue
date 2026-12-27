<script setup lang="ts">
import {computed, nextTick, ref, useId, watch} from 'vue'
import {Check, ChevronDown, Plus, X} from '@lucide/vue'
import type {MiaoshouCategoryAttribute as Attribute} from '../model'
import {flag, label} from './tk'

const props = defineProps<{field:Attribute; ids:string[]; custom:string[]; required:boolean; example?:string}>()
const emit = defineEmits<{change:[ids:string[],custom:string[]]; clear:[]}>()
const uid = useId()
const anchor = '--attr-' + uid
const input = ref<HTMLInputElement>()
const panel = ref<HTMLElement>()
const open = ref(false)
const query = ref('')
const cursor = ref(-1)
const multiple = computed(() => flag(props.field.isMultipleSelected))
const editable = computed(() => flag(props.field.isCustomized))
const name = computed(() => label(props.field))
const normalized = (text:string) => text.normalize('NFC').trim().toLowerCase()
const typed = computed(() => query.value.normalize('NFC').trim())
const options = computed(() => (props.field.values ?? []).map(v => ({
  id:v.id, text:v.valueNameAlias || v.name, keys:[v.name,v.valueNameAlias || ''].map(normalized)
})))
const picked = computed(() => [
  ...props.ids.map(id => options.value.find(v => v.id===id)?.text || '原选项已失效'),
  ...props.custom
])
const items = computed(() => {
  const term = normalized(query.value)
  const rows = options.value.filter(v => v.keys.some(k => k.includes(term))).map(v => ({
    kind:'official', value:v.id, text:v.text, selected:props.ids.includes(v.id), exact:v.keys.includes(term)
  }))
  for (const text of props.custom) {
    if (normalized(text).includes(term)) rows.push({kind:'custom',value:text,text,selected:true,exact:normalized(text)===term})
  }
  if (!term && multiple.value) rows.sort((a,b)=>Number(b.selected)-Number(a.selected))
  if (term && editable.value && !rows.some(v => v.exact)) {
    rows.push({kind:'create',value:typed.value,text:typed.value,selected:false,exact:true})
  }
  return rows
})
function reveal() {
  nextTick(() => document.getElementById(uid+'-'+cursor.value)?.scrollIntoView({block:'nearest'}))
}
watch(query, () => {
  cursor.value = typed.value ? items.value.findIndex(v => v.exact) : -1
  if (cursor.value < 0 && typed.value && items.value.length) cursor.value = 0
  if (panel.value) panel.value.scrollTop=0
  if (cursor.value >= 0) reveal()
})
function show() {
  if (open.value) return
  open.value=true
  panel.value?.showPopover()
  cursor.value=items.value.findIndex(v=>v.selected)
  if (cursor.value>=0) reveal()
}
function close() {
  panel.value?.hidePopover()
  open.value=false
  query.value=''
  cursor.value=-1
}
function toggle() {
  if (open.value) return close()
  input.value?.focus()
  show()
}
function choose(index:number) {
  const row=items.value[index]
  if (!row) return
  const ids=multiple.value ? [...props.ids] : []
  const custom=multiple.value ? [...props.custom] : []
  const values=row.kind==='official' ? ids : custom
  const existing=values.indexOf(row.value)
  if (existing>=0) {
    if (typed.value) {query.value='';return}
    values.splice(existing,1)
  } else values.push(row.value)
  emit('change',ids,custom)
  query.value=''
  if (!multiple.value) close()
  else if (!typed.value) cursor.value=-1
}
function keydown(event:KeyboardEvent) {
  if (event.isComposing) return
  if (event.key==='Escape' && open.value) {
    event.preventDefault()
    event.stopPropagation()
    close()
  } else if (event.key==='Enter') {
    event.preventDefault()
    if (!open.value) show()
    else choose(cursor.value)
  } else if (event.key==='ArrowDown'||event.key==='ArrowUp') {
    event.preventDefault()
    show()
    const n=items.value.length
    if (!n) return
    cursor.value=event.key==='ArrowDown' ? (cursor.value+1)%n : cursor.value<=0 ? n-1 : cursor.value-1
    reveal()
  }
}
</script>

<template>
  <div class="attr-field">
    <label :for="uid">
      <span v-if="required" class="required">*</span>{{name}}
      <small v-if="field.name!==name">({{field.name}})</small>
    </label>
    <div class="control" :class="{open}" :style="{'anchor-name':anchor}">
      <div class="value">
        <input :id="uid" ref="input" role="combobox" autocomplete="off" aria-autocomplete="list" :aria-label="name"
          :aria-required="required" :aria-expanded="open" :aria-controls="uid+'-list'"
          :aria-activedescendant="open&&cursor>=0?uid+'-'+cursor:undefined"
          :title="picked.join('、')" v-model="query" maxlength="255"
          :placeholder="!open&&picked.length?'':example|| (editable?'选择或输入新值':'请选择')"
          @click="show" @input="show" @blur="close" @keydown="keydown">
        <div v-if="!open&&picked.length" class="summary">
          <span :class="{tag:multiple}">{{picked[0]}}</span>
          <span v-if="picked.length>1" class="tag">+{{picked.length-1}}</span>
        </div>
      </div>
      <button v-if="picked.length" type="button" class="icon" :aria-label="'清空'+name" title="清空" @mousedown.prevent @click="close();emit('clear')"><X :size="14"/></button>
      <button type="button" class="icon" tabindex="-1" :aria-label="'展开'+name" :title="open?'收起':'展开'" @mousedown.prevent
        @click="toggle"><ChevronDown :size="16"/></button>
    </div>
    <div ref="panel" :id="uid+'-list'" class="options" role="listbox" :aria-label="name" :aria-multiselectable="multiple"
      popover="manual" :style="{'position-anchor':anchor}" @mousedown.prevent>
      <template v-if="open">
        <button v-for="(item,i) in items" :key="item.kind+item.value" type="button" role="option"
          :id="uid+'-'+i" tabindex="-1" :aria-selected="item.selected" :class="{current:i===cursor}" @click="choose(i)">
          <template v-if="item.kind==='create'"><Plus :size="15"/>新增「{{item.text}}」</template>
          <template v-else>
            <span>{{item.text}}<small v-if="item.kind==='custom'"> · 自定义</small></span>
            <Check v-if="item.selected" :size="15"/>
          </template>
        </button>
        <p v-if="!items.length" role="status">{{typed?'没有匹配的官方选项':editable?'输入新值':'暂无可用选项'}}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.attr-field{min-width:0;display:grid;gap:7px;align-content:end}
.attr-field label{display:block;overflow-wrap:anywhere;line-height:1.5}
.required{color:var(--cockpit-danger);margin-right:4px}
small{color:var(--muted);font-size:12px;margin-left:5px}
.control{display:flex;align-items:center;gap:3px;height:37px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);padding:0 7px 0 10px;min-width:0}
.control:hover,.control.open,.control:focus-within{border-color:var(--accent)}
.value{position:relative;flex:1;min-width:0}
.attr-field .control input{width:100%;height:34px;min-width:0;color:inherit;font:inherit;background:none;border:none;padding:0}
.attr-field .control .value input:focus-visible{outline:none}
.control:focus-within{box-shadow:0 0 0 2px var(--soft)}
.control:not(.open) input{cursor:pointer;caret-color:transparent}
.summary{position:absolute;inset:0;display:flex;align-items:center;gap:5px;pointer-events:none}
.summary span{white-space:nowrap}
.summary span:first-child{overflow:hidden;text-overflow:ellipsis}
.tag{padding:1px 6px;border-radius:4px;background:var(--soft);color:var(--accent);font-size:12px}
.attr-field button{background:none;border:0;display:flex;align-items:center;color:inherit;font:inherit;cursor:pointer}
.control button.icon{height:30px;width:22px;justify-content:center;padding:0;color:var(--muted)}
.control button:hover,.control.open button:last-child{color:var(--accent)}
.control.open button:last-child svg{transform:rotate(180deg)}
.options{position:fixed;position-area:bottom;position-try-order:most-height;position-try-fallbacks:flip-block;inset:auto;
  width:anchor-size(width);max-height:min(276px,calc(100% - 12px));overflow-y:auto;overscroll-behavior:contain;
  padding:5px;margin:5px 0;background:var(--panel);color:var(--cockpit-text);border:1px solid var(--line);border-radius:7px;box-shadow:0 8px 22px #0002}
.options button{min-height:34px;width:100%;padding:6px 9px;gap:8px;justify-content:space-between;border-radius:4px;overflow-wrap:anywhere;text-align:left}
.options button:hover,.options button.current{background:var(--cockpit-hover)}
.options button[aria-selected=true]{color:var(--accent);background:var(--soft)}
.options p{padding:7px 9px;margin:0;color:var(--muted)}
@media(prefers-reduced-motion:no-preference){
  .control{transition:border-color .14s}
  .control svg{transition:transform .14s}
}
</style>
