<script setup lang="ts">
import {computed, nextTick, ref, useId, watch} from 'vue'
import {Check, ChevronDown, ChevronLeft, ChevronRight, Search} from '@lucide/vue'
import type {MiaoshouCategoryOption as Option} from './category'

const props = defineProps<{options: Option[]; selected?: Option; loading: boolean}>()
const emit = defineEmits<{select: [cid: string]}>()
const id = useId()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const search = ref<HTMLInputElement>()
const open = ref(false)
const trail = ref<string[]>([])
const query = ref('')
const limit = ref(40)

// 只提供能走到有效末级的分支。浏览中的路径与表单已保存的类目分开。
const levels = computed(() => {
  const branches = new Set(props.options.filter(o => !o.disabled).flatMap(o => o.parents))
  const groups = new Map<string, Option[]>()
  for (const option of props.options) {
    if (option.disabled && !branches.has(option.cid)) continue
    const parent = option.parents.at(-1) ?? ''
    if (!groups.has(parent)) groups.set(parent, [])
    groups.get(parent)!.push(option)
  }
  return groups
})
const columns = computed(() => ['', ...trail.value].map(key => levels.value.get(key) ?? []))
const currentBranch = computed(() => columns.value.at(-2)?.find(o => o.cid === trail.value.at(-1)))
const normalize = (s: string) => s.toLowerCase().replace(/[\s/]+/g, '')
const keyword = computed(() => normalize(query.value))
const results = computed(() => keyword.value
  ? props.options.filter(o => !o.disabled && normalize(o.path).includes(keyword.value))
  : [])
watch(keyword, () => { limit.value = 40 })
watch(() => props.options, () => panel.value?.hidePopover())

function reveal(focus = false, previous?: string) {
  nextTick(() => {
    const lists = panel.value?.querySelectorAll<HTMLElement>('.level')
    if (!lists) return
    for (const list of lists) {
      const active = list.querySelector<HTMLButtonElement>('.active')
      if (active) active.scrollIntoView({block:'nearest', inline:'nearest'})
    }
    const last = lists[lists.length - 1]
    last?.scrollIntoView({block:'nearest', inline:'nearest'})
    if (focus && last) {
      const index = columns.value.at(-1)?.findIndex(o => o.cid === previous) ?? -1
      const item = index < 0 ? last.querySelector<HTMLButtonElement>('.active') : last.querySelectorAll('button')[index]
      const target = item ?? last.querySelector('button')
      target?.focus()
    }
  })
}
function toggle(event: ToggleEvent) {
  open.value = event.newState === 'open'
  if (!open.value) return
  query.value = ''
  trail.value = props.selected?.parents.slice() ?? []
  reveal()
}
function choose(option: Option) {
  if (option.disabled) {
    trail.value = [...option.parents, option.cid]
    reveal(true)
    return
  }
  panel.value?.hidePopover()
  trigger.value?.focus({preventScroll:true})
  emit('select', option.cid)
}
function back(depth: number) {
  const previous = trail.value[depth]
  trail.value = trail.value.slice(0, depth)
  reveal(true, previous)
}
function move(event: KeyboardEvent) {
  const target = event.target
  if (event.isComposing || !(target instanceof HTMLElement)) return
  if (target === search.value) {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (results.value.length === 1) choose(results.value[0])
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      reveal(true)
    }
    return
  }
  if (!target.matches('.level button')) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const sibling = event.key === 'ArrowDown' ? target.nextElementSibling : target.previousElementSibling
    if (sibling instanceof HTMLButtonElement) sibling.focus()
    else if (event.key === 'ArrowUp') search.value?.focus()
  } else if (event.key === 'ArrowRight' && target.hasAttribute('aria-expanded')) {
    event.preventDefault()
    target.click()
  } else if (event.key === 'ArrowLeft' && !keyword.value) {
    event.preventDefault()
    const depth = Number(target.parentElement?.dataset.depth)
    if (depth > 0) back(depth - 1)
    else search.value?.focus()
  }
}
</script>

<template>
  <div class="picker">
    <label :for="id + '-trigger'">商品类目</label>
    <button ref="trigger" type="button" class="trigger" :id="id + '-trigger'" :popovertarget="id"
      :disabled="loading || !columns[0].length" :aria-expanded="open" aria-haspopup="dialog">
      <span :class="{placeholder:!selected}">{{ loading ? '读取中…' : selected?.path || (columns[0].length ? '请选择商品类目' : '暂无可用类目') }}</span>
      <ChevronDown :size="16"/>
    </button>
    <div ref="panel" :id="id" popover="auto" role="dialog" aria-label="选择商品类目" class="menu"
      :style="{'--columns': columns.length}" @beforetoggle="toggle" @keydown="move">
      <div class="search">
        <Search :size="16"/>
        <input type="search" ref="search" autofocus aria-label="搜索类目" placeholder="搜索类目" v-model="query">
      </div>
      <div v-if="keyword" :key="keyword" class="level matches">
        <button v-for="o in results.slice(0, limit)" :key="o.cid" type="button" :class="{active:o.cid===selected?.cid}" @click="choose(o)">
          <span>{{o.path}}</span><Check v-if="o.cid===selected?.cid" :size="16"/>
        </button>
        <button v-if="results.length>limit" type="button" @click="limit+=40">更多结果</button>
        <p v-if="!results.length" role="status">没有匹配的类目</p>
      </div>
      <template v-else>
        <button v-if="currentBranch" type="button" class="back" @click="back(trail.length-1)">
          <ChevronLeft :size="16"/>{{currentBranch.name}}
        </button>
        <div class="columns">
          <div v-for="(items, depth) in columns" :key="trail[depth-1] ?? 'root'" class="level"
            :data-depth="depth" role="group" :aria-label="'第'+(depth+1)+'级类目'">
            <button v-for="o in items" :key="o.cid" type="button" @click="choose(o)"
              :aria-expanded="o.disabled ? trail[depth]===o.cid : undefined"
              :aria-current="o.cid===selected?.cid || undefined"
              :class="{active:trail[depth]===o.cid || o.cid===selected?.cid}">
              <span>{{o.name}}</span>
              <ChevronRight v-if="o.disabled" :size="15"/>
              <Check v-else-if="o.cid===selected?.cid" :size="16"/>
            </button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.picker{display:grid;gap:7px;min-width:0;grid-template-columns:minmax(0,1fr);container-type:inline-size}
.picker button{font:inherit;display:flex;align-items:center;justify-content:space-between;gap:8px;color:inherit;cursor:pointer;text-align:left}
.picker svg{flex:none}
.trigger{min-height:37px;border:1px solid var(--line);border-radius:6px;padding:7px 10px;background:var(--cockpit-input)}
.trigger span,.menu button{overflow-wrap:anywhere}
.trigger svg,.placeholder,.search,.matches p{color:var(--muted)}
.trigger:disabled{cursor:default}
.trigger:not(:disabled):hover,.trigger[aria-expanded=true]{border-color:var(--accent)}
.trigger[aria-expanded=true] svg{transform:rotate(180deg);color:var(--accent)}
.menu{
  position:fixed;inset:auto;position-area:bottom span-right;position-try-fallbacks:flip-block;position-try-order:most-height;
  justify-self:start;margin:6px 0;padding:0;overflow:hidden;
  width:min(anchor-size(width),max(320px,calc(var(--columns)*220px)));height:348px;max-height:calc(100% - 12px);
  border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--cockpit-text);
  box-shadow:0 10px 30px #0002;
}
.menu:has(.matches){width:min(anchor-size(width),600px)}
.menu:popover-open{display:flex;flex-direction:column}
.search{display:flex;flex:none;align-items:center;gap:9px;padding:0 14px;border-bottom:1px solid var(--line)}
.picker .menu .search input{min-width:0;flex:1;height:43px;padding:0;outline:none;background:transparent;color:var(--cockpit-text);border:0;font:inherit}
.search:focus-within{color:var(--accent);border-color:var(--accent)}
.columns{display:flex;min-height:0;flex:1;overflow-x:auto}
.level{flex:1 0 min(158px,100%);min-height:0;padding:6px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.level+.level{border-left:1px solid var(--line)}
.picker .menu button{width:100%;background:transparent;border:0;border-radius:5px;min-height:34px;padding:6px 9px}
.picker .menu button:hover{background:var(--cockpit-hover)}
.picker .menu button.active{color:var(--accent);background:var(--soft);font-weight:600}
.picker .menu button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.menu .back{display:none;justify-content:flex-start;color:var(--accent)}
.matches{flex:1}
.matches p{text-align:center;padding:12px}
@container(max-width:640px){
  .columns .level:not(:last-child){display:none}
  .columns .level{border:0}
  .menu .back{display:flex}
}
@media(prefers-reduced-motion:no-preference){
  .trigger svg{transition:transform .14s ease}
  .menu:popover-open{animation:appear .12s ease-out}
  @keyframes appear{from{opacity:0}}
}
</style>
