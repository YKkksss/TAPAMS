<script setup lang="ts">
import {computed, onBeforeUnmount, reactive, ref, watch} from 'vue'
import {Check, Eye, EyeOff, Plus, RotateCcw, RotateCw, Save, Trash2, X} from '@lucide/vue'
import {presets,partName,validPart,type PrintPart} from '../../workbench/print-parts.mjs'
import AssetPreview from '../AssetPreview.vue'
import {dragAngle, extent} from './compositionCanvas'
import type {Placement, Side, TemplateRegionIn} from './templates'
import {displayFileName, type PrintRegionScheme, type ProductMaterial} from './page'
import {
  cloneSchemeRegions,
  regionFrames,
  roundCoord,
  validateRegionScheme,
} from './region-schemes'

export type SchemeSavePayload = {
  scheme: PrintRegionScheme
  boundAssetIds: string[]
  syncUnfrozenTemplates: boolean
}

type RegionHandle = 'move' | 'rotate' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

type DragState = {
  regionIndex: number
  handle: RegionHandle
  startX: number
  startY: number
  canvasWidth: number
  canvasHeight: number
  centerX: number
  centerY: number
  initial: Placement
}

type DrawState = {
  side: Side
  startNormX: number
  startNormY: number
  canvasLeft: number
  canvasTop: number
  canvasWidth: number
  canvasHeight: number
  regionIndex: number
}

const props = withDefaults(
  defineProps<{
    open: boolean
    mode?: 'scheme' | 'slot'
    scheme?: PrintRegionScheme | null
    slotTitle?: string
    slotAssetId?: string
    slotRegions?: TemplateRegionIn[]
    slotSchemeRegions?: TemplateRegionIn[]
    slotSchemeName?: string
    materials: ProductMaterial[]
    schemes: PrintRegionScheme[]
    knownRegions: TemplateRegionIn[]
    initialBoundAssetIds?: string[]
    unfrozenTemplateCount?: number
    saving?: boolean
    error?: string
  }>(),
  {
    mode: 'scheme',
    scheme: null,
    slotTitle: '',
    slotAssetId: '',
    slotRegions: () => [],
    slotSchemeRegions: () => [],
    slotSchemeName: '',
    initialBoundAssetIds: () => [],
    unfrozenTemplateCount: 0,
    saving: false,
    error: '',
  },
)

const emit = defineEmits<{
  close: []
  'save-scheme': [payload: SchemeSavePayload]
  'save-slot': [regions: TemplateRegionIn[]]
}>()

const draft = reactive<{
  id: string
  name: string
  sample_asset_id: string
  regions: TemplateRegionIn[]
}>({
  id: '',
  name: '',
  sample_asset_id: '',
  regions: [],
})

const selectedRegionIndex = ref(-1)
const showAll = ref(false)
const frames = computed(() => regionFrames(draft.regions))
const visibleFrames = computed(() => showAll.value
  ? frames.value
  : frames.value.filter(frame => frame.index === selectedRegionIndex.value))
const drawing = ref<PrintPart | null>(null)
const extra = ref<PrintPart[]>([])
const naming = ref(false)
const newName = ref('')
const newSide = ref<Side>('front')
const parts = computed(() => {
  const map = new Map(presets.map(p=>[p.part,p]))
  for (const row of [...props.schemes.flatMap(s=>s.regions), ...props.knownRegions, ...draft.regions, ...extra.value]) {
    if (row.part && !map.has(row.part)) map.set(row.part, {part:row.part,side:row.side})
  }
  return [...map.values()]
})
const currentPart = computed(() => drawing.value?.part ?? (draft.regions[selectedRegionIndex.value] ? partName(draft.regions[selectedRegionIndex.value]) : ''))
const partRows = computed(() => parts.value.map(p => {
  const boxes = frames.value.filter(frame => partName(frame.region) === p.part)
  const current = boxes.find(box => box.index === selectedRegionIndex.value)
  return {p, count: boxes.length, color: current?.color ?? boxes[0]?.color}
}))
function selectRegion(index: number) {
  showAll.value = false
  selectedRegionIndex.value = index
  drawing.value = null
}
function toggleShowAll() {
  if (dragState.value || drawState.value) return
  selectedRegionIndex.value = -1
  drawing.value = null
  showAll.value = !showAll.value
}
function choosePart(p:PrintPart, another=false) {
  localError.value=''
  naming.value=false
  selectRegion(another ? -1 : draft.regions.findIndex(r=>partName(r)===p.part))
  drawing.value=selectedRegionIndex.value<0 ? p : null
}
function createPart(){
  const part=newName.value.trim()
  if (!validPart(part)) {localError.value='请输入 1 至 24 个字符的部位名称';return}
  if (parts.value.some(p=>p.part.toLowerCase()===part.toLowerCase())) {localError.value='已有这个部位，请直接选择';return}
  const next={part,side:newSide.value}
  extra.value.push(next)
  newName.value=''
  choosePart(next)
}
function assignPart(region:TemplateRegionIn,event:Event){
  const target=parts.value.find(p=>p.part===(event.target as HTMLSelectElement).value)
  if(target)Object.assign(region,target)
}
const boundIds = ref<string[]>([])
const materialFilter = ref<'all' | 'model' | 'blank' | 'detail'>('all')
const materialSearch = ref('')
const syncUnfrozenTemplates = ref(true)
const localError = ref('')
const canvasEl = ref<HTMLElement | null>(null)
const regionList = ref<HTMLElement | null>(null)
const dragState = ref<DragState | null>(null)
const drawState = ref<DrawState | null>(null)
const atCanvasEdge = ref(false)

const isSchemeMode = computed(() => props.mode === 'scheme')

const bindableMaterials = computed(() =>
  props.materials.filter((item) => item.kind !== 'size'),
)

const sampleMaterial = computed(() =>
  props.materials.find((item) => item.asset_id === draft.sample_asset_id),
)

const schemeNameById = computed(() => {
  const map = new Map<string, string>()
  for (const item of props.schemes) {
    map.set(item.id, item.name)
  }
  return map
})

const filteredBindableMaterials = computed(() => {
  const query = materialSearch.value.trim().toLowerCase()
  return bindableMaterials.value.filter((item) => {
    if (materialFilter.value !== 'all' && item.kind !== materialFilter.value) return false
    if (!query) return true
    return (
      item.file_name.toLowerCase().includes(query) ||
      (item.color_code ?? '').toLowerCase().includes(query)
    )
  })
})

const boundIdSet = computed(() => new Set(boundIds.value))
const allFilteredSelected = computed(() =>
  filteredBindableMaterials.value.length > 0 &&
  filteredBindableMaterials.value.every((item) => boundIdSet.value.has(item.asset_id)),
)

const displayError = computed(() => localError.value || props.error)

// 只滚动参数列表，避免选择靠后的框时整张底图跟着滚走。
watch(selectedRegionIndex, index => {
  const list = regionList.value
  const row = list?.children[index]
  if (!list || !row) return
  const bounds = list.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
  else if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top
}, {flush: 'post'})

function initState(): void {
  localError.value = ''
  materialSearch.value = ''
  materialFilter.value = 'all'
  selectRegion(0)
  naming.value = false
  newName.value = ''
  newSide.value = 'front'
  extra.value=[]
  syncUnfrozenTemplates.value = props.unfrozenTemplateCount > 0

  if (props.mode === 'slot') {
    draft.id = 'slot-override'
    draft.name = props.slotTitle || '单图可印区域微调'
    draft.sample_asset_id = props.slotAssetId
    draft.regions = props.slotRegions.length
      ? cloneSchemeRegions(props.slotRegions)
      : []
    if (!draft.regions.length) choosePart(presets[0])
    boundIds.value = []
    return
  }

  const fallbackAsset =
    props.scheme?.sample_asset_id ||
    bindableMaterials.value[0]?.asset_id ||
    props.materials[0]?.asset_id ||
    ''
  draft.id = props.scheme?.id || ''
  draft.name = props.scheme?.name || ''
  draft.sample_asset_id = fallbackAsset
  draft.regions = props.scheme?.regions.length
    ? cloneSchemeRegions(props.scheme.regions)
    : []
  if (!draft.regions.length) choosePart(presets[0])

  boundIds.value = Array.from(new Set(props.initialBoundAssetIds))
}

watch(
  () => [props.open, props.mode, props.scheme?.id, props.slotAssetId],
  ([open]) => {
    cancelDraw()
    if (open) initState()
  },
  {immediate: true},
)

function clampUnit(value: number, min: number, max: number): number {
  return roundCoord(Math.min(max, Math.max(min, value)))
}

// 四位小数向图内取整，避免恰好拖到边缘时因坐标舍入而越界。
function moveMargin(size: number, rotatedSize: number) {
  return Math.ceil((rotatedSize - size) / 2 * 10000 - 1e-6) / 10000
}

function placementStyle(placement: Placement): Record<string, string> {
  return {
    left: `${clampUnit(placement.x, 0, 1) * 100}%`,
    top: `${clampUnit(placement.y, 0, 1) * 100}%`,
    width: `${clampUnit(placement.width, 0.01, 1) * 100}%`,
    height: `${clampUnit(placement.height, 0.01, 1) * 100}%`,
    transform: `rotate(${Number.isFinite(placement.rotation_deg) ? placement.rotation_deg : 0}deg)`,
  }
}

// 标签独立于框的旋转，靠近底图右边时改为右对齐。
function regionTagStyle(p: Placement, color: string) {
  const box = extent(p.width, p.height, p.rotation_deg)
  const cx = p.x + p.width / 2, cy = p.y + p.height / 2
  const fromRight = cx > 0.5
  const offset = (fromRight ? 1 - cx : cx) - box.w / 2
  return {
    '--frame-color': color,
    [fromRight ? 'right' : 'left']: `calc(${Math.max(0, offset) * 100}% + 5px)`,
    top: `min(calc(${Math.max(0, cy - box.h / 2) * 100}% + 5px), 100% - 21px)`,
  }
}

// 优先放在上边中点。贴近底图边缘时换到有空间的一边，避免旋转手柄被裁掉。
function rotateAnchor(p: Placement) {
  const a = p.rotation_deg * Math.PI / 180
  const cx = p.x + p.width / 2
  const cy = p.y + p.height / 2
  const gap = 28 / (canvasEl.value?.clientWidth || 320)
  for (const [x, y, angle] of [[0,-1,0], [0,1,180], [1,0,90], [-1,0,-90]]) {
    const dx = x * (p.width / 2 + gap)
    const dy = y * (p.height / 2 + gap)
    const hx = cx + dx * Math.cos(a) - dy * Math.sin(a)
    const hy = cy + dx * Math.sin(a) + dy * Math.cos(a)
    if (Math.min(hx, hy, 1 - hx, 1 - hy) > gap / 2) {
      return {left: (1 + x) * 50 + '%', top: (1 + y) * 50 + '%', transform: `rotate(${angle}deg)`}
    }
  }
  return {left: '50%', top: '0%', transform: 'rotate(180deg)'}
}

function removeRegion(index:number) {
  draft.regions.splice(index,1)
  selectRegion(Math.min(index,draft.regions.length-1))
  if(!draft.regions.length) choosePart(presets[0])
  localError.value=''
}

function restoreFromScheme(): void {
  if (!props.slotSchemeRegions.length) return
  draft.regions = cloneSchemeRegions(props.slotSchemeRegions)
  selectRegion(0)
  localError.value = ''
}

function updatePrintWidth(index: number, event: Event): void {
  const raw = (event.target as HTMLInputElement).value.trim()
  const region = draft.regions[index]
  if (!region) return
  if (!raw) {
    delete region.placement.print_width_mm
  } else {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) {
      region.placement.print_width_mm = Math.round(parsed)
    }
  }
}

function startBoxDrag(index: number, handle: RegionHandle, event: PointerEvent): void {
  const canvas = canvasEl.value
  const region = draft.regions[index]
  if (!canvas || !region || drawing.value || !event.isPrimary || event.button !== 0) return
  const rect = (event.currentTarget as HTMLElement).closest('.region-box')?.getBoundingClientRect()
  if (!rect || !canvas.clientWidth || !canvas.clientHeight) return
  selectRegion(index)
  dragState.value = {
    regionIndex: index,
    handle,
    startX: event.clientX,
    startY: event.clientY,
    canvasWidth: canvas.clientWidth,
    canvasHeight: canvas.clientHeight,
    centerX: rect.left + rect.width / 2,
    centerY: rect.top + rect.height / 2,
    initial: {...region.placement},
  }
  event.preventDefault()
  event.stopPropagation()
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp, {once: true})
  window.addEventListener('pointercancel', cancelDraw, {once:true})
}

function startCanvasDraw(event: PointerEvent): void {
  const canvas = canvasEl.value
  if (!canvas || !event.isPrimary || event.button !== 0 || !drawing.value) return
  if (draft.regions.length >= 20) {
    localError.value = '单个方案最多支持 20 个可印区域'
    return
  }
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const startNormX = clampUnit((event.clientX - rect.left) / rect.width, 0, 0.96)
  const startNormY = clampUnit((event.clientY - rect.top) / rect.height, 0, 0.96)
  const newRegion: TemplateRegionIn = {
    ...drawing.value,
    placement: {x: startNormX, y: startNormY, width: 0.04, height: 0.04, rotation_deg: 0},
  }
  draft.regions.push(newRegion)
  const regionIndex = draft.regions.length - 1
  selectedRegionIndex.value = regionIndex
  drawState.value = {
    side: drawing.value.side,
    startNormX,
    startNormY,
    canvasLeft: rect.left,
    canvasTop: rect.top,
    canvasWidth: rect.width,
    canvasHeight: rect.height,
    regionIndex,
  }
  event.preventDefault()
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp, {once: true})
  window.addEventListener('pointercancel', cancelDraw, {once:true})
}

function onPointerMove(event: PointerEvent): void {
  if (!event.isPrimary) return
  const drag = dragState.value
  if (drag) {
    const region = draft.regions[drag.regionIndex]
    if (!region) return
    const dx = (event.clientX - drag.startX) / drag.canvasWidth
    const dy = (event.clientY - drag.startY) / drag.canvasHeight
    const p = drag.initial
    const next = {...p}
    if (drag.handle === 'rotate') {
      const {centerX, centerY} = drag
      const angle = dragAngle(p.rotation_deg, drag.startX - centerX, drag.startY - centerY,
        event.clientX - centerX, event.clientY - centerY)
      next.rotation_deg = Math.round(angle * 100) / 100
    } else if (drag.handle === 'move') {
      const box = extent(p.width, p.height, p.rotation_deg)
      const marginX = moveMargin(p.width, box.w)
      const marginY = moveMargin(p.height, box.h)
      next.x = clampUnit(p.x + dx, Math.max(0, marginX), 1 - p.width - marginX)
      next.y = clampUnit(p.y + dy, Math.max(0, marginY), 1 - p.height - marginY)
    } else {
      // 把鼠标位移投影到旋转后的框轴，缩放时固定对边或对角。
      const rad = p.rotation_deg * Math.PI / 180
      const cos = Math.cos(rad), sin = Math.sin(rad)
      const sx = drag.handle.includes('w') ? -1 : drag.handle.includes('e') ? 1 : 0
      const sy = drag.handle.includes('n') ? -1 : drag.handle.includes('s') ? 1 : 0
      if (sx) next.width = clampUnit(p.width + sx * (dx * cos + dy * sin), 0.03, 1)
      if (sy) next.height = clampUnit(p.height + sy * (dy * cos - dx * sin), 0.03, 1)
      const dw = (next.width - p.width) / 2, dh = (next.height - p.height) / 2
      next.x = roundCoord(p.x + sx * dw * cos - sy * dh * sin - dw)
      next.y = roundCoord(p.y + sx * dw * sin + sy * dh * cos - dh)
    }
    const box = extent(next.width, next.height, next.rotation_deg)
    const cx = next.x + next.width / 2, cy = next.y + next.height / 2
    atCanvasEdge.value = next.x < 0 || next.y < 0 ||
      Math.min(cx, 1 - cx) < box.w / 2 - 1e-6 || Math.min(cy, 1 - cy) < box.h / 2 - 1e-6
    if (!atCanvasEdge.value) Object.assign(region.placement, next)
    return
  }

  const draw = drawState.value
  if (draw) {
    const region = draft.regions[draw.regionIndex]
    if (!region) return
    const curX = clampUnit((event.clientX - draw.canvasLeft) / draw.canvasWidth, 0, 1)
    const curY = clampUnit((event.clientY - draw.canvasTop) / draw.canvasHeight, 0, 1)
    const x = Math.min(draw.startNormX, curX)
    const y = Math.min(draw.startNormY, curY)
    const width = clampUnit(Math.abs(curX - draw.startNormX), 0.03, 1 - x)
    const height = clampUnit(Math.abs(curY - draw.startNormY), 0.03, 1 - y)
    region.placement.x = x
    region.placement.y = y
    region.placement.width = width
    region.placement.height = height
  }
}

function cancelDraw():void{
  const drag = dragState.value
  if (drag && draft.regions[drag.regionIndex]) {
    Object.assign(draft.regions[drag.regionIndex].placement, drag.initial)
  }
  if(drawState.value){
    draft.regions.splice(drawState.value.regionIndex,1)
    selectedRegionIndex.value=-1
  }
  drawState.value=null
  onPointerUp()
}

function onPointerUp(event?:PointerEvent): void {
  if(drawState.value){
    const d=drawState.value
    if (!event || Math.abs(event.clientX-d.canvasLeft-d.startNormX*d.canvasWidth)<5 || Math.abs(event.clientY-d.canvasTop-d.startNormY*d.canvasHeight)<5){
      draft.regions.splice(d.regionIndex,1)
      selectedRegionIndex.value=-1
      localError.value='请按住鼠标拖动，画出部位范围'
    }else{
      drawing.value=null
      localError.value=''
    }
  }
  window.removeEventListener('pointercancel', cancelDraw)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointermove', onPointerMove)
  dragState.value = null
  drawState.value = null
  atCanvasEdge.value = false
}

onBeforeUnmount(cancelDraw)

function toggleBindAsset(assetId: string): void {
  if (boundIdSet.value.has(assetId)) {
    boundIds.value = boundIds.value.filter((id) => id !== assetId)
  } else {
    boundIds.value = [...boundIds.value, assetId]
  }
}

function toggleAllFiltered(): void {
  const next = new Set(boundIds.value)
  const deselect = allFilteredSelected.value
  for (const item of filteredBindableMaterials.value) {
    if (deselect) next.delete(item.asset_id)
    else next.add(item.asset_id)
  }
  boundIds.value = Array.from(next)
}

function clearBindings(): void {
  boundIds.value = draft.sample_asset_id ? [draft.sample_asset_id] : []
}

function materialKindText(kind: ProductMaterial['kind']): string {
  switch (kind) {
    case 'model':
      return '模特图'
    case 'blank':
      return '光板图'
    case 'size':
      return '尺码图'
    case 'detail':
      return '详情图'
  }
}

function submitDialog(): void {
  localError.value = ''
  if (drawState.value || dragState.value) return
  const cleanedRegions = cloneSchemeRegions(draft.regions)
  if (props.mode === 'slot') {
    const check = validateRegionScheme({
      id: 'slot-override',
      name: draft.name || '单图区域',
      sample_asset_id: draft.sample_asset_id || 'slot-asset',
      regions: cleanedRegions,
    })
    if (check) {
      localError.value = check
      return
    }
    emit('save-slot', cleanedRegions)
    return
  }

  const nextScheme: PrintRegionScheme = {
    id: draft.id,
    name: draft.name.trim(),
    sample_asset_id: draft.sample_asset_id.trim(),
    regions: cleanedRegions,
  }
  const check = validateRegionScheme(nextScheme)
  if (check) {
    localError.value = check
    return
  }
  emit('save-scheme', {
    scheme: nextScheme,
    boundAssetIds: Array.from(new Set(boundIds.value)),
    syncUnfrozenTemplates: syncUnfrozenTemplates.value,
  })
}
</script>

<template>
  <div
    v-if="open"
    class="scheme-backdrop"
    role="presentation"
    @click.self="!saving && emit('close')"
  >
    <section
      class="scheme-dialog"
      :class="{'slot-only': !isSchemeMode}"
      role="dialog"
      aria-modal="true"
      aria-labelledby="region-scheme-dialog-title"
    >
      <header class="scheme-head">
        <div>
          <span class="scheme-kicker">{{ isSchemeMode ? '可印区域方案 · 一次框定多色复用' : '单槽位区域微调 · 仅影响当前模板图' }}</span>
          <h2 id="region-scheme-dialog-title">
            {{ isSchemeMode ? (scheme?.name ? `编辑方案 · ${scheme.name}` : '新建可印区域方案') : (slotTitle || '调整可印区域') }}
          </h2>
        </div>
        <button
          type="button"
          class="icon-btn"
          aria-label="关闭可印区域弹窗"
          :disabled="saving"
          @click="emit('close')"
        >
          <X :size="18" />
        </button>
      </header>

      <div class="scheme-body" :class="{'two-col': isSchemeMode}">
        <aside class="part-pane">
          <div class="part-head"><strong>可印部位</strong><button type="button" @click="naming=!naming;localError=''"><Plus :size="14"/>新增部位</button></div>
          <div v-if="naming" class="part-create">
            <input v-model="newName" placeholder="例如：口袋上方" aria-label="新部位名称" @keydown.enter.prevent="createPart"/>
            <select v-model="newSide" aria-label="新部位所在面"><option value="front">正面</option><option value="back">背面</option></select>
            <button type="button" class="primary" @click="createPart">添加</button>
          </div>
          <div class="part-options">
            <button v-for="{p, count, color} in partRows" :key="p.part" type="button" :aria-pressed="currentPart===p.part"
              :title="p.part" @click="choosePart(p)">
              <i :style="{background: color}"/>
              <span>{{p.part}}</span>
              <small>{{count ? '已画 '+count : '未画'}}</small>
            </button>
          </div>
          <small>只画需要的部位。左右按穿衣人区分。自定义部位画好并保存后，同款其他底图也能选用。</small>
        </aside>
        <div class="scheme-canvas-pane">
          <div v-if="isSchemeMode" class="scheme-meta-row">
            <label>
              <span>方案名称 <b>*</b></span>
              <input
                v-model="draft.name"
                type="text"
                placeholder="例如：女童模特1-胸前 / 正背双面模特"
                aria-label="方案名称"
                autocomplete="off"
              />
            </label>
            <label>
              <span>参照底图 <b>*</b></span>
              <select
                v-model="draft.sample_asset_id"
                aria-label="参照底图"
                :title="sampleMaterial && displayFileName(sampleMaterial.file_name)"
              >
                <option
                  v-for="asset in bindableMaterials"
                  :key="asset.asset_id"
                  :value="asset.asset_id"
                >
                  {{ displayFileName(asset.file_name) }}
                </option>
              </select>
            </label>
          </div>

          <div class="canvas-toolbar">
            <strong v-if="drawing">在图上拖动画出「{{drawing.part}}」</strong>
            <strong v-else-if="showAll">已显示 {{ frames.length }} 个框，点选一个框即可调整</strong>
            <template v-else-if="draft.regions[selectedRegionIndex]">
              <strong :style="{'--frame-color': frames[selectedRegionIndex].color}" class="active-part">
                {{currentPart}} · {{draft.regions[selectedRegionIndex].placement.rotation_deg}}°
              </strong>
              <button type="button" class="icon-btn small" title="删除当前框" aria-label="删除当前框" @click="removeRegion(selectedRegionIndex)"><Trash2 :size="15"/></button>
              <button type="button" class="ghost-btn" @click="choosePart({part:currentPart,side:draft.regions[selectedRegionIndex].side},true)"><Plus :size="14"/>同部位再画一处</button>
            </template>
            <strong v-else>已隐藏全部区域，点击左侧部位可重新显示</strong>
            <button type="button" class="ghost-btn show-regions" :disabled="!frames.length" :aria-pressed="showAll" @click="toggleShowAll">
              <EyeOff v-if="showAll" :size="15"/><Eye v-else :size="15"/>
              {{ showAll ? '取消展示全部区域' : '显示全部' }}
            </button>
            <button v-if="!isSchemeMode && slotSchemeRegions.length" type="button" class="ghost-btn" @click="restoreFromScheme"><RotateCcw :size="14"/>还原自方案{{slotSchemeName}}</button>
          </div>
          <div class="canvas-stage-wrap">
            <div
              ref="canvasEl"
              class="scheme-canvas"
              :class="{drawing}"
              data-testid="region-scheme-canvas"
              @pointerdown="startCanvasDraw"
            >
              <AssetPreview
                v-if="draft.sample_asset_id"
                class="scheme-canvas-img"
                :id="draft.sample_asset_id"
                :alt="sampleMaterial ? displayFileName(sampleMaterial.file_name) : '参照底图'"
              />
              <div
                v-for="{region, index: idx, color} in visibleFrames"
                :key="`region-${idx}`"
                class="region-box"
                :class="{active: selectedRegionIndex === idx}"
                :style="[placementStyle(region.placement), {'--frame-color': color}]"
                @pointerdown.stop="startBoxDrag(idx, 'move', $event)"
              >
                <template v-if="selectedRegionIndex === idx && !drawing">
                  <span
                    v-for="handle in (['nw','n','ne','e','se','s','sw','w'] as RegionHandle[])"
                    :key="handle"
                    class="region-handle"
                    :class="`h-${handle}`"
                    @pointerdown.stop="startBoxDrag(idx, handle, $event)"
                  />
                  <span class="rotation-anchor" :style="rotateAnchor(region.placement)">
                    <span class="rotation-handle" title="拖动旋转区域" @pointerdown.stop.prevent="startBoxDrag(idx, 'rotate', $event)">
                      <RotateCw :size="14"/>
                    </span>
                  </span>
                </template>
              </div>
              <span
                v-for="{region, index: idx, color} in visibleFrames"
                :key="`tag-${idx}`"
                class="region-tag"
                :style="regionTagStyle(region.placement, color)"
              >{{ partName(region) }}{{ showAll ? ' #'+(idx+1) : '' }}</span>
            </div>
            <small v-if="atCanvasEdge" class="canvas-hint edge-warning">区域不能超出底图，请先将框移向图内或缩小。</small>
            <small v-else class="canvas-hint">已画 {{ frames.length }} 个框 · 拖动圆形手柄旋转，拖动方块缩放。隐藏不影响保存。</small>
          </div>

          <div ref="regionList" class="region-list">
            <div
              v-for="{region, index: idx, color} in frames"
              :key="`editor-region-${idx}`"
              class="region-row"
              :class="{active: selectedRegionIndex === idx}"
              :style="{'--frame-color': color}"
              @click="selectRegion(idx)"
            >
              <div class="region-row-head">
                <span class="region-dot" />
                <strong>区域 #{{ idx + 1 }}</strong>
                <select :value="partName(region)" class="region-side-select" :aria-label="`区域 ${idx+1} 部位`" @change="selectRegion(idx);assignPart(region,$event)">
                  <option v-for="p in parts" :key="p.part" :value="p.part">{{p.part}}</option>
                </select>
                <button
                  type="button"
                  class="icon-btn small"
                  title="删除该区域"
                  :aria-label="`删除区域 ${idx + 1}`"
                  @click.stop="removeRegion(idx)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
              <div v-if="selectedRegionIndex===idx" class="region-nums">
                <label>
                  <span>X</span>
                  <input
                    v-model.number="region.placement.x"
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    :aria-label="`区域 ${idx + 1} X`"
                  />
                </label>
                <label>
                  <span>Y</span>
                  <input
                    v-model.number="region.placement.y"
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    :aria-label="`区域 ${idx + 1} Y`"
                  />
                </label>
                <label>
                  <span>宽</span>
                  <input
                    v-model.number="region.placement.width"
                    type="number"
                    min="0.02"
                    max="1"
                    step="0.01"
                    :aria-label="`区域 ${idx + 1} 宽`"
                  />
                </label>
                <label>
                  <span>高</span>
                  <input
                    v-model.number="region.placement.height"
                    type="number"
                    min="0.02"
                    max="1"
                    step="0.01"
                    :aria-label="`区域 ${idx + 1} 高`"
                  />
                </label>
                <label>
                  <span>旋转°</span>
                  <input
                    v-model.number="region.placement.rotation_deg"
                    type="number"
                    min="-180"
                    max="180"
                    step="1"
                    :aria-label="`区域 ${idx + 1} 旋转`"
                  />
                </label>
                <label>
                  <span>印宽mm</span>
                  <input
                    :value="region.placement.print_width_mm ?? ''"
                    type="number"
                    min="1"
                    max="2000"
                    step="1"
                    placeholder="可选"
                    :aria-label="`区域 ${idx + 1} 印刷宽`"
                    @input="updatePrintWidth(idx, $event)"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        <div v-if="isSchemeMode" class="scheme-bind-pane">
          <div class="bind-head">
            <div>
              <h3>批量绑定同款素材</h3>
              <small>勾选同姿势的底图。缩略图跟随画布显示，保存时绑定方案内的全部区域。</small>
            </div>
            <span class="bind-count">已选 {{ boundIds.length }} 张</span>
          </div>

          <div class="bind-toolbar">
            <div class="bind-tabs">
              <button
                type="button"
                :aria-pressed="materialFilter === 'all'"
                @click="materialFilter = 'all'"
              >全部 {{ bindableMaterials.length }}</button>
              <button
                type="button"
                :aria-pressed="materialFilter === 'model'"
                @click="materialFilter = 'model'"
              >模特图</button>
              <button
                type="button"
                :aria-pressed="materialFilter === 'blank'"
                @click="materialFilter = 'blank'"
              >光板图</button>
              <button
                type="button"
                :aria-pressed="materialFilter === 'detail'"
                @click="materialFilter = 'detail'"
              >详情图</button>
            </div>
            <input
              v-model="materialSearch"
              type="search"
              placeholder="搜索文件名或颜色"
              aria-label="搜索可绑定素材"
            />
          </div>

          <div class="bind-quick-actions">
            <button type="button" :disabled="!filteredBindableMaterials.length" @click="toggleAllFiltered">
              {{ allFilteredSelected ? '取消当前筛选' : '全选当前筛选' }}
            </button>
            <button type="button" @click="clearBindings">仅保留参照图</button>
          </div>

          <div v-if="!filteredBindableMaterials.length" class="bind-empty">
            没有符合条件的素材图片。
          </div>
          <div v-else class="bind-grid">
            <button
              v-for="asset in filteredBindableMaterials"
              :key="asset.asset_id"
              type="button"
              class="bind-card"
              :class="{selected: boundIdSet.has(asset.asset_id)}"
              :aria-pressed="boundIdSet.has(asset.asset_id)"
              @click="toggleBindAsset(asset.asset_id)"
            >
              <span class="bind-check">
                <Check v-if="boundIdSet.has(asset.asset_id)" :size="13" />
              </span>
              <span class="bind-thumb">
                <AssetPreview :id="asset.asset_id" :alt="displayFileName(asset.file_name)" />
                <span
                  v-for="{region, index: rIdx, color} in visibleFrames"
                  :key="`mini-${asset.asset_id}-${rIdx}`"
                  class="mini-region-box"
                  :style="[placementStyle(region.placement), {'--frame-color': color}]"
                />
              </span>
              <strong :title="displayFileName(asset.file_name)">{{ displayFileName(asset.file_name) }}</strong>
              <small>{{ materialKindText(asset.kind) }} · {{ asset.color_code || '通用' }}</small>
              <em
                v-if="asset.region_scheme_id && asset.region_scheme_id !== draft.id && schemeNameById.get(asset.region_scheme_id)"
                class="other-scheme-note"
              >
                当前：{{ schemeNameById.get(asset.region_scheme_id) }}
              </em>
            </button>
          </div>
        </div>
      </div>

      <footer class="scheme-foot">
        <div class="scheme-foot-left">
          <label v-if="isSchemeMode && unfrozenTemplateCount > 0" class="sync-checkbox">
            <input v-model="syncUnfrozenTemplates" type="checkbox" />
            <span>同步更新 {{ unfrozenTemplateCount }} 个未冻结模板中已绑定底图的可印区域（已冻结版本不受影响）</span>
          </label>
          <span v-if="displayError" class="scheme-error" role="alert">{{ displayError }}</span>
        </div>
        <div class="scheme-foot-actions">
          <button type="button" :disabled="saving" @click="emit('close')">取消</button>
          <button type="button" class="primary" :disabled="saving" @click="submitDialog">
            <Save :size="15" />{{ saving ? '保存中…' : (isSchemeMode ? '保存方案并应用' : '确认调整') }}
          </button>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.scheme-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(5, 12, 18, 0.72);
  backdrop-filter: blur(8px);
}

.scheme-dialog {
  width: min(1390px, 100%);
  max-height: calc(100vh - 40px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel);
  color: var(--cockpit-text);
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
}

.scheme-dialog.slot-only {
  width: min(850px, 100%);
}

.scheme-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}

.scheme-kicker {
  display: block;
  font-size: 11px;
  color: var(--accent);
  letter-spacing: 0.03em;
}

.scheme-head h2 {
  margin: 4px 0 0;
  font-size: 17px;
}

.icon-btn {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--cockpit-input);
  color: var(--muted);
  cursor: pointer;
}

.icon-btn.small {
  width: 28px;
  height: 28px;
}

.icon-btn:hover:not(:disabled) {
  color: var(--cockpit-danger);
  border-color: var(--cockpit-danger);
}

.icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.scheme-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 18px 20px;
  display: grid;
  gap: 20px;
}

.scheme-body.two-col {
  grid-template-columns: 200px minmax(370px, 510px) minmax(0, 1fr);
  align-items: start;
}

.scheme-canvas-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.scheme-meta-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.scheme-meta-row label,
.region-nums label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  min-width: 0;
}

.scheme-meta-row label span,
.region-nums label span {
  color: var(--muted);
}

.scheme-meta-row b {
  color: var(--cockpit-danger);
}

.scheme-dialog input,
.scheme-dialog select {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--cockpit-input);
  color: var(--cockpit-text);
  padding: 7px 9px;
  font: inherit;
}

.canvas-toolbar {
  position: sticky;
  top: -18px;
  z-index: 5;
  padding-block: 4px;
  margin-block: -4px;
  background: var(--panel);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-height: 32px;
}

.canvas-toolbar strong {
  min-width: 0;
  overflow-wrap: anywhere;
}

.canvas-toolbar strong.active-part {
  color: color-mix(in srgb, var(--frame-color) 65%, var(--cockpit-text));
}

.show-regions {
  margin-left: auto;
}

.show-regions[aria-pressed=true] {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--soft);
}

.ghost-btn,
.bind-quick-actions button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--cockpit-input);
  color: var(--cockpit-text);
  font-size: 12px;
  cursor: pointer;
}

.canvas-stage-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scheme-canvas {
  position: relative;
  scroll-margin-top: 42px;
  width: min(100%, max(320px, 100vh - 430px));
  align-self: center;
  aspect-ratio: 1;
  border: 1px solid var(--line);
  border-radius: 9px;
  overflow: hidden;
  background: #fff;
  cursor: crosshair;
  user-select: none;
  touch-action: none;
}

.scheme-canvas-img {
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.region-box {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid var(--frame-color);
  background: color-mix(in srgb, var(--frame-color) 16%, transparent);
  box-shadow: 0 0 0 1px #ffffffb0;
  cursor: move;
}

.region-box.active {
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85);
  z-index: 3;
}

.region-tag {
  position: absolute;
  z-index: 4;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  background: rgba(11, 27, 36, 0.9);
  color: color-mix(in srgb, var(--frame-color) 55%, white);
  pointer-events: none;
  white-space: nowrap;
}

.rotation-anchor {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.rotation-anchor::before {
  content: '';
  position: absolute;
  bottom: 0;
  left: -1px;
  width: 2px;
  height: 16px;
  background: var(--frame-color);
}

.rotation-handle {
  position: absolute;
  box-sizing: border-box;
  left: -12px;
  top: -40px;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 2px solid var(--frame-color);
  background: white;
  color: #102330;
  box-shadow: 0 1px 4px #0003;
  cursor: grab;
  touch-action: none;
  pointer-events: auto;
}

.rotation-handle:active {
  cursor: grabbing;
}

.region-handle {
  position: absolute;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  border: 1px solid #0b1b24;
  background: #fff;
}

.region-handle.h-nw { left: -5px; top: -5px; cursor: nwse-resize; }
.region-handle.h-n { left: calc(50% - 5px); top: -5px; cursor: ns-resize; }
.region-handle.h-ne { right: -5px; top: -5px; cursor: nesw-resize; }
.region-handle.h-e { right: -5px; top: calc(50% - 5px); cursor: ew-resize; }
.region-handle.h-se { right: -5px; bottom: -5px; cursor: nwse-resize; }
.region-handle.h-s { left: calc(50% - 5px); bottom: -5px; cursor: ns-resize; }
.region-handle.h-sw { left: -5px; bottom: -5px; cursor: nesw-resize; }
.region-handle.h-w { left: -5px; top: calc(50% - 5px); cursor: ew-resize; }

.canvas-hint {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}

.canvas-hint.edge-warning {
  color: var(--cockpit-danger);
}

.region-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 240px;
  overflow: auto;
}

.region-row {
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--cockpit-input);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.region-row.active {
  border-color: var(--frame-color);
}

.region-row-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.region-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--frame-color);
  flex-shrink: 0;
}

.region-row-head strong {
  font-size: 12px;
}

.region-side-select {
  width: auto !important;
  min-width: 118px;
  padding: 4px 8px !important;
  font-size: 12px !important;
  margin-left: auto;
}

.region-nums {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}

.region-nums input {
  padding: 5px 6px;
  font-size: 12px;
}

.scheme-bind-pane {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.bind-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.bind-head h3 {
  margin: 0 0 3px;
  font-size: 15px;
}

.bind-head small {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}

.bind-count {
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.bind-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bind-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.bind-tabs button {
  padding: 5px 9px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--cockpit-input);
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}

.bind-tabs button[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--soft);
  color: var(--accent);
}

.bind-toolbar input {
  max-width: 210px;
  margin-left: auto;
  padding: 6px 9px;
  font-size: 12px;
}

.bind-quick-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bind-empty {
  padding: 28px;
  text-align: center;
  border: 1px dashed var(--line);
  border-radius: 8px;
  color: var(--muted);
  font-size: 13px;
}

.bind-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 10px;
  max-height: 560px;
  overflow: auto;
  padding-right: 4px;
}

.bind-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--cockpit-input);
  color: var(--cockpit-text);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.bind-card.selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--cockpit-input));
}

.bind-check {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 4;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.7);
  background: rgba(10, 22, 30, 0.75);
  display: grid;
  place-items: center;
  color: var(--cockpit-bg);
}

.bind-card.selected .bind-check {
  background: var(--accent);
  border-color: var(--accent);
}

.bind-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 1;
  border-radius: 6px;
  overflow: hidden;
  background: #fff;
}

.bind-thumb :deep(.asset-preview) {
  width: 100%;
  height: 100%;
}

.mini-region-box {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed var(--frame-color);
  background: color-mix(in srgb, var(--frame-color) 20%, transparent);
  pointer-events: none;
}

.bind-card strong {
  font-size: 12px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
  line-height: 1.4;
  overflow: hidden;
  white-space: normal;
}

.bind-card small {
  font-size: 11px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.other-scheme-note {
  font-style: normal;
  font-size: 10px;
  color: #f3b568;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scheme-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  background: var(--cockpit-input);
}

.scheme-foot-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.sync-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--cockpit-text);
  cursor: pointer;
}

.sync-checkbox input {
  width: 15px;
  height: 15px;
  padding: 0;
  accent-color: var(--accent);
}

.scheme-error {
  color: var(--cockpit-danger);
  font-size: 12px;
}

.scheme-foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.scheme-foot-actions button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel);
  color: var(--cockpit-text);
  cursor: pointer;
}

.scheme-foot-actions button.primary {
  background: var(--accent);
  border-color: transparent;
  color: var(--cockpit-bg);
  font-weight: 650;
}

.show-regions:disabled,
.bind-quick-actions button:disabled,
.scheme-foot-actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.scheme-body:not(.two-col){grid-template-columns:200px minmax(0,1fr)}
.part-pane,.part-options{display:flex;flex-direction:column;gap:7px;min-width:0}
.part-head,.part-pane button{display:flex;align-items:center;gap:6px;font-size:13px}
.part-head{justify-content:space-between;margin-bottom:4px}
.part-pane button{border:1px solid var(--line);border-radius:7px;padding:7px;background:var(--cockpit-input);cursor:pointer;color:inherit}
.part-head button,.part-create button,.canvas-toolbar strong{color:var(--accent);font-size:12px}
.part-pane button[aria-pressed=true],.part-pane button:hover{background:var(--soft);border-color:var(--accent);color:var(--accent)}
.part-options i{width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none}
.part-options span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.part-options small{margin-left:auto;white-space:nowrap;font-size:11px}
.part-create{display:grid;grid-template-columns:1fr auto;gap:6px}
.part-create input{grid-column:1/-1;min-width:0;width:100%}
.part-pane>small{line-height:1.7;margin-top:6px}
.scheme-canvas:not(.drawing){cursor:default}
.scheme-canvas.drawing .region-box{pointer-events:none}
.region-tag{max-width:160px;overflow:hidden;text-overflow:ellipsis}
.region-side-select{max-width:65%}
@media(min-width:761px){
  .part-pane{position:sticky;top:0;align-self:start;max-height:calc(100vh - 285px);overflow:auto}
  .part-head{position:sticky;top:0;background:var(--panel);z-index:1}
}
@media(min-width:1151px){
  .scheme-bind-pane{position:sticky;top:0;max-height:calc(100vh - 285px);overflow:auto}
  .bind-grid{min-height:130px}
}
@media(max-width:1150px){
  .scheme-body.two-col{grid-template-columns:180px minmax(0,1fr)}
  .scheme-bind-pane{grid-column:1/-1}
}
@media (max-width: 760px) {
  .scheme-body:not(.two-col),.scheme-body.two-col {
    grid-template-columns: 1fr;
  }
  .part-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  .part-options button{min-width:0}
  .region-nums {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
