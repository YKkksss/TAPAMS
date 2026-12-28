<script setup lang="ts">
import {defineAsyncComponent,computed,onMounted,onUnmounted,reactive,ref,watch} from 'vue'
import {PackagePlus,PackageOpen,Plus,Save,Trash2,Pencil,Snowflake,Layers,X,Check,RefreshCw,RotateCcw,Upload,FileText,Ruler,ChevronDown,Copy,MoreHorizontal,ArrowLeft,ArrowRight,Star} from '@lucide/vue'
import TkPublish from './catalog/TkPublish.vue'
import {defaultChartAsset} from '../workbench/composition-layout.mjs'
import {record} from './catalog/tk'
import ShopProducts from './catalog/ShopProducts.vue'
import {flattenMiaoshouCategoryTree,unwrapMiaoshouCategoryTree} from './catalog/category'
import type {MiaoshouCategoryNode, Profile, Result} from './model'
import AssetPreview from './AssetPreview.vue'
import RegionSchemeDialog from './catalog/RegionSchemeDialog.vue'
import type {SchemeSavePayload} from './catalog/RegionSchemeDialog.vue'
import {validateStyleBase, switchStyleContext} from './catalog/style'
import {garmentCodeFor, resolveSelectedVariants} from './catalog/variants'
import {precheckFields} from './catalog/fields'
import {validateTemplateWrite} from './catalog/templates'
import type {ImageKind, Placement, TemplateRegionIn} from './catalog/templates'
import {captureTemplateEditBase, decideTemplateEdit, pickLatestTemplateVersion} from './catalog/versions'
import {createProductInfoSeed, importedProductsToRecords, parseProductInfoWorkbook} from './catalog/product-info'
import type {CatalogFieldError, CatalogRules, PrintRegionScheme, ProductMaterial, ProductMaterialKind, ProductRecord, TemplateDraft} from './catalog/page'
import {
  applySchemeBindings,
  cloneSchemeRegions,
  createSchemeId,
  deriveMaterialSideFromRegions,
  deriveRequiredSidesFromSlots,
  findSchemeById,
  normalizeRegionSchemes,
  regionFrames,
  removeSchemeFromMaterials,
  resolveMaterialRegions,
  summarizeRegionSides,
  syncUnfrozenTemplateSlots,
} from './catalog/region-schemes'
import type {Template as CatalogTemplate} from './catalog/versions'
import {
  LOCAL_BASE_ASSETS,
  LOCAL_FIELD_SPEC,
  activeProductDraft,
  activeTemplateDraft,
  addTemplateRegion,
  addTemplateSlot,
  addVariantRow,
  colorEditError,
  editDraftColor,
  closeTemplateEditor,
  displayFileName,
  draftFromProduct,
  freezeTemplateVersion,
  listTemplateSets,
  loadCatalogState,
  openTemplateEditor,
  productValidationErrorsAt,
  reloadTemplateDraft,
  syncTemplateDrafts,
  removeTemplateRegion,
  removeTemplateSlot,
  removeVariantRow,
  resetProductDraft,
  deriveProductMaterialsFromTemplates,
  mergeProductMaterials,
  saveCatalogState,
  saveProductDraft,
  saveTemplateDraft,
  selectCatalogKey,
  selectCatalogTab,
  selectedProduct,
  sortCatalogProducts,
  startNewProduct,
} from './catalog/page'

const props = defineProps<{profile: Profile}>()
const previewSides: readonly ('front' | 'back')[] = ['front', 'back']
const storage = window.localStorage
const loaded = loadCatalogState(storage)
const notice = ref(loaded.notice)
const state = reactive(loaded.state)
const rules: CatalogRules = {
  validateStyleBase,
  switchStyleContext,
  resolveSelectedVariants,
  precheckFields,
  validateTemplateWrite,
  captureTemplateEditBase,
  pickLatestTemplateVersion,
  decideTemplateEdit,
}
let disposed = false
watch(state, () => {
  if (disposed) return
  if (!saveCatalogState(storage, state)) notice.value = '本地会话保存失败，刷新后可能丢失草稿。'
}, {deep: true})
onUnmounted(() => {
  disposed = true
  endRegionPointer()
})

const products = computed(() => sortCatalogProducts(state.products))
const draft = computed(() => activeProductDraft(state))
// 兼容旧泰铢货源价，只有用户补录人民币后才更换主币种。
const costCNY = computed({
  get:()=>draft.value.logistics.originCurrency==='CNY'?String(draft.value.logistics.originPrice??''):'',
  set:(value:string)=>{
    const pkg=draft.value.logistics
    if(pkg.originCurrency==='THB')pkg.originPriceTHB=String(pkg.originPrice??'')
    pkg.originCurrency='CNY'
    pkg.originPrice=value
  }
})
const tkEditor = ref<InstanceType<typeof TkPublish> | null>(null)
const draftGeneration = ref(0)
const productRecord = computed(() => selectedProduct(state))
const isNew = computed(() => state.selected_key === 'new')
const activeTab = computed(() => state.selected_tab)
const shopTab=ref(false)
const shopEditor=ref<InstanceType<typeof ShopProducts>>()
watch(()=>state.selected_key,()=>{shopTab.value=false})
const productErrors = ref<CatalogFieldError[]>([])
const productWarnings = ref<CatalogFieldError[]>([])
const productMessage = ref('')
const copyDialogOpen = ref(false)
const copying = ref(false)
const copySource = ref<ProductRecord | null>(null)
const copyError = ref('')
const copyForm = reactive({style_code: '', name: '', copy_templates: true})
const productActionMenuId = ref<string | null>(null)
const templateErrors = ref<CatalogFieldError[]>([])
const templateMessage = ref('')
const canReloadTemplate = ref(false)
const templateSets = computed(() => {
  const product = productRecord.value
  return product ? listTemplateSets(product, rules) : []
})
const legacyProductAssets = computed(() => {
  return deriveProductMaterialsFromTemplates(templateSets.value.map(set => set.latest))
})
const materialFilter = ref<'all' | ProductMaterialKind>('all')
const materialSearch = ref('')
const materialPageSize = ref<10 | 20 | 50 | 100>(10)
const materialPage = ref(1)
type MaterialUploadItem = {
  key: string
  file: File
  file_name: string
  kind: ProductMaterialKind
  side: 'front' | 'back' | 'pair' | 'unknown'
  color_code?: string
  state: 'queued' | 'uploading' | 'uploaded' | 'failed' | 'save_failed'
  asset?: ProductMaterial
  error?: string
}
const materialUploads = ref<MaterialUploadItem[]>([])
const productMaterials = computed<ProductMaterial[]>(() => {
  const raw = draft.value?.attributes?.product_materials
  if (Array.isArray(raw)) {
    return raw.filter((item): item is ProductMaterial => {
      if (!item || typeof item !== 'object') return false
      const value = item as Record<string, unknown>
      return typeof value.asset_id === 'string' && value.asset_id.trim() !== ''
        && ['model', 'blank', 'size', 'detail'].includes(String(value.kind))
    }).map((item, index) => ({
      asset_id: item.asset_id,
      file_name: typeof item.file_name === 'string' ? item.file_name : '商品素材',
      kind: item.kind,
      ...(typeof item.color_code === 'string' && item.color_code ? {color_code: item.color_code} : {}),
      ...(item.side === 'front' || item.side === 'back' || item.side === 'pair' || item.side === 'unknown' ? {side: item.side} : {}),
      processing: item.kind === 'size' ? 'original' : item.processing === 'print' || item.processing === 'original' || item.processing === 'pending'
        ? item.processing
        : item.kind === 'detail' ? 'original' : 'pending',
      ...(typeof item.region_scheme_id === 'string' && item.region_scheme_id.trim() ? {region_scheme_id: item.region_scheme_id.trim()} : {}),
      sort_no: Number.isInteger(item.sort_no) ? item.sort_no : index,
    })).sort((a, b) => a.sort_no - b.sort_no)
  }
  return legacyProductAssets.value
})
const printRegionSchemes = computed<PrintRegionScheme[]>(() =>
  normalizeRegionSchemes(draft.value?.attributes?.print_region_schemes),
)
const unfrozenTemplateSets = computed(() => templateSets.value.filter((set) => !set.frozen))
const bindableMaterialCount = computed(() => productMaterials.value.filter((item) => item.kind !== 'size').length)
const filteredProductMaterials = computed(() => {
  const keyword = materialSearch.value.trim().toLowerCase()
  const activeUploadAssetIDs = new Set(materialUploads.value.map(item => item.asset?.asset_id).filter(Boolean))
  return productMaterials.value.filter(item => {
    if (activeUploadAssetIDs.has(item.asset_id)) return false
    const kindMatch = materialFilter.value === 'all' || item.kind === materialFilter.value
    const textMatch = !keyword || `${item.file_name} ${item.color_code || ''}`.toLowerCase().includes(keyword)
    return kindMatch && textMatch
  })
})
const materialPageCount = computed(() => Math.max(1, Math.ceil(filteredProductMaterials.value.length / materialPageSize.value)))
const currentMaterialPage = computed(() => Math.min(Math.max(materialPage.value, 1), materialPageCount.value))
const visibleProductMaterials = computed(() => {
  const start = (currentMaterialPage.value - 1) * materialPageSize.value
  return filteredProductMaterials.value.slice(start, start + materialPageSize.value)
})
watch([materialFilter, materialSearch, materialPageSize], () => {
  materialPage.value = 1
})
const visibleMaterialUploads = computed(() => {
  const keyword = materialSearch.value.trim().toLowerCase()
  return materialUploads.value.filter(item => {
    const kindMatch = materialFilter.value === 'all' || item.kind === materialFilter.value
    const textMatch = !keyword || `${item.file_name} ${item.color_code || ''}`.toLowerCase().includes(keyword)
    return kindMatch && textMatch
  })
})
const materialPendingCount = computed(() => materialUploads.value.filter(item => !item.asset && (item.state === 'queued' || item.state === 'uploading')).length)
const materialTotalCount = computed(() => productMaterials.value.length + materialUploads.value.filter(item => !item.asset).length)
const assetSearch=ref('')
const templateAssetPickerMaterials = computed(() => productMaterials.value.filter(item =>
  (templateAssetPickerFilter.value==='all'||item.kind===templateAssetPickerFilter.value)&&
  (item.file_name+' '+(item.color_code||'')).toLowerCase().includes(assetSearch.value.trim().toLowerCase())))
type Rule={mode:'base'|'fixed'|'delta';amount:string}
const priceRules=computed(()=>record(draft.value.attributes.template_prices) as Record<string,Rule>)
function changeRule(id:string,patch:Partial<Rule>){
  draft.value.attributes.template_prices={...priceRules.value,[id]:{mode:'base',amount:'',...record(priceRules.value[id]),...patch}}
}
function amountFor(id:string){
 const rule=priceRules.value[id]
 return (!rule||rule.mode==='base'?Number(draft.value.price):(rule.mode==='fixed'?0:Number(draft.value.price))+Number(rule.amount)).toFixed(2)
}
const activeDraft = computed(() => {
  return activeTemplateDraft(state)
})
const visibleTemplateSets = computed(() => {
  const sets = templateSets.value.slice()
  const current = activeDraft.value
  if (current?.is_new_set) {
    sets.unshift({
      set_key: current.set_key,
      latest: {
        id: 'draft', style_id: current.product_id, set_key: current.set_key, name: current.name,
        template_version_id: 'draft', version_no: 0, row_version: 0, slots: current.slots,
      } as CatalogTemplate,
      versions: [], frozen: false,
    })
  }
  return sets
})
const allowedColors = computed(() => {
  const product = productRecord.value
  if (!product) return []
  return Array.from(new Set(product.variants.map(variant => variant.color_code)))
})
const activeFrozen = computed(() => {
  const product = productRecord.value
  const editor = activeDraft.value
  if (!product || !editor || editor.is_new_set) return false
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, editor.set_key)
  return latest ? product.frozen_templates[latest.template_version_id] === true : false
})
const previewVariant = computed(() => (draft.value.variants.length ? draft.value.variants[0] : null))
const miaoshouCategoryOptions = computed(() => flattenMiaoshouCategoryTree(miaoshouCategoryTree.value))
const importInput = ref<HTMLInputElement | null>(null)
const importing = ref(false)
const remoteSyncing = ref(false)
const remoteError = ref('')
const templateImporting = ref(false)
const templateImportMessage = ref('')
const templateImportWarnings = ref<string[]>([])
const templateImageInput = ref<HTMLInputElement | null>(null)
const templateImageUploading = ref(false)
const templateUploadDialogOpen = ref(false)
const templateUploadTargetKind = ref<ImageKind>('main')
const templateUploadFiles = ref<File[]>([])
const templateUploadAddToMaterials = ref(true)
const templateAssetPickerOpen = ref(false)
const templateAssetPickerKind = ref<ImageKind>('main')
const templateAssetPickerFilter = ref<'all' | ProductMaterialKind>('all')
const templateAssetPickerSelected = ref<string[]>([])
const templateAssetPickerReplaceIndex = ref<number | null>(null)
const templateSaving = ref(false)
const materialImageInput = ref<HTMLInputElement | null>(null)
const materialUploading = ref(false)
const materialSaveState = ref<'saved' | 'pending' | 'saving'>('saved')
const materialSaveError = ref('')
const materialKind = ref<ProductMaterialKind>('model')
const materialSide = ref<'front' | 'back' | 'pair' | 'unknown'>('unknown')
const materialColor = ref('')
type MaterialEditDraft = {
  index: number
  file_name: string
  kind: ProductMaterialKind
  side: 'front' | 'back' | 'pair' | 'unknown'
  color_code: string
  processing: 'print' | 'original' | 'pending'
  region_scheme_id: string
}
const materialEdit = ref<MaterialEditDraft | null>(null)
const regionDialogOpen = ref(false)
const regionDialogMode = ref<'scheme' | 'slot'>('scheme')
const editingScheme = ref<PrintRegionScheme | null>(null)
const editingSchemeBoundIds = ref<string[]>([])
const editingSlotIndex = ref<number | null>(null)
const regionDialogSaving = ref(false)
const regionDialogError = ref('')
const staleTree = ref(false)
let treeRevision=0
const miaoshouCategoryTree = ref<Record<string, MiaoshouCategoryNode> | null>(null)
const miaoshouCategoryTreeBusy = ref(false)
const miaoshouCategoryTreeError = ref('')
const DetailEditor=defineAsyncComponent(()=>import('./catalog/DetailEditor.vue'))
const detailEditor=ref<InstanceType<typeof DetailEditor> | null>(null)
// 商品编辑页的主要内容默认展开，用户仍可通过标题手动收起。
const detailOpen=ref(true)
const chartOpen=ref(true)
const detailText=computed(()=>String(record(draft.value.attributes.product_detail).description||'').trim())
watch(()=>state.selected_key,()=>{chartOpen.value=true;detailOpen.value=true})
const invalidDetailColors=computed(()=>[...new Set(draft.value.variants.map(v=>v.color_code).filter(code=>/\s/.test(code)))])
function isProductSuccessMessage(message: string): boolean {
  return /^已(保存|自动保存|导入|清空|恢复)/.test(message)
}
function changeDetail(value:Record<string,unknown>){
  draft.value.attributes.product_detail=value
  productMessage.value=''
}
const chartAsset=computed({
  get:()=>defaultChartAsset(record(draft.value.attributes.size_chart),productMaterials.value),
  set:(asset_id:string)=>{
    draft.value.attributes.size_chart={...record(draft.value.attributes.size_chart),asset_id}
    productMessage.value=''
  }
})
const chartRows=ref<{size:string;chest:string;length:string}[]>([])
const styleSearch=ref(''),bulkColors=ref(''),bulkSizes=ref('')
function parseCodes(raw:string){
  return Array.from(new Map(raw.split(/[,，\n]+/).map(t=>t.trim()).filter(Boolean).map(t=>{
    const [code,...label]=t.split(/[:：]/)
    return [code.trim(),label.join(':').trim()||code.trim()] as const
  })))
}
const additions=computed(()=>parseCodes(bulkColors.value).flatMap(([color_code,color_label])=>
  parseCodes(bulkSizes.value).map(([size_code,size_label])=>({color_code,color_label,size_code,size_label}))))
const missing=computed(()=>additions.value.filter(a=>!draft.value.variants.some(b=>a.color_code===b.color_code&&a.size_code===b.size_code)))
function addMissing(){
  const rows=missing.value
  draft.value.variants=draft.value.variants.filter(v=>v.color_code||v.size_code||v.color_label||v.size_label).concat(rows)
  bulkColors.value=bulkSizes.value=''
}
const salesOptions=computed(()=>Array.from(new Set(draft.value.variants.map(v=>v.color_code).filter(Boolean))))
const colorLabels=computed(()=>new Map(draft.value.variants.map(row=>[row.color_code,row.color_label])))
const colorDialog=ref<HTMLDialogElement>()
const colorEdit=reactive({from:'',code:'',name:''})
const colorError=computed(()=>colorEditError(draft.value,colorEdit.from,colorEdit.code,colorEdit.name))
const colorCount=computed(()=>draft.value.variants.filter(v=>v.color_code===colorEdit.from).length)
const linkedColor=computed(()=>productMaterials.value.some(m=>m.color_code===colorEdit.from)
  ||templateSets.value.some(set=>set.latest.slots.some(slot=>slot.color_code===colorEdit.from)))
function openColorEditor(code:string){
  Object.assign(colorEdit,{from:code,code,name:colorLabels.value.get(code)||code})
  colorDialog.value?.showModal()
}
function confirmColorEdit(){
  if(remoteSyncing.value||editDraftColor(draft.value,colorEdit.from,colorEdit.code,colorEdit.name))return
  productErrors.value=[]
  productMessage.value=''
  colorDialog.value?.close()
}
watch(()=>state.selected_key,()=>colorDialog.value?.close())
const sizes=computed(()=>Array.from(new Set(draft.value.variants.map(v=>v.size_code).filter(Boolean))))
function includeSizes(){
  for(const size of sizes.value)if(!chartRows.value.some(r=>r.size===size))chartRows.value.push({size,chest:'',length:''})
}
function setRange(color:string,size:string,checked:boolean){
  const rows=draft.value.variants
  const excluded=new Set(exclusions.value)
  for(const row of rows)if((!color||row.color_code===color)&&(!size||row.size_code===size)){
    const key=row.color_code+'+'+row.size_code
    if(checked)excluded.delete(key);else excluded.add(key)
  }
  draft.value.attributes.excluded_variants=Array.from(excluded)
}
const exclusions=computed(()=>Array.isArray(draft.value.attributes.excluded_variants)?draft.value.attributes.excluded_variants as string[]:[])
const selectCount=computed(()=>draft.value.variants.filter(v=>!exclusions.value.includes(v.color_code+'+'+v.size_code)).length)
const packageFields={packageLength:'长',packageWidth:'宽',packageHeight:'高'}
function initBasics(){
 const d=draft.value
 d.platform||='Tiktok shop'
 d.site||='TH'
 d.category_id||='pending'
 const old=record(d.attributes.miaoshou)
 for(const k of Object.keys(packageFields))if(d.logistics[k]==null&&old[k]!=null)d.logistics[k]=old[k]
 if(!Array.isArray(d.attributes.plain_colors))d.attributes.plain_colors=[]
 d.attributes.plain_options??={}
 for(const color of d.attributes.plain_colors as string[])addPlain(color)
}
type PlainOption={sizes:string[];price:string;stock:number|string;image:string}
const plainOptions=computed(()=>draft.value.attributes.plain_options as Record<string,PlainOption>)
const plainColors=computed(()=>draft.value.attributes.plain_colors as string[])
function addPlain(color:string){
 const options=plainOptions.value
 if(!Object.hasOwn(options,color))draft.value.attributes.plain_options={...options,[color]:{
  sizes:draft.value.variants.filter(v=>v.color_code===color).map(v=>v.size_code),
  stock:'',price:'',image:''
 }}
}
watch(draft, (current,_,onCleanup) => {
  draftGeneration.value++
  initBasics()
  const chart=record(current.attributes.size_chart)
  chartRows.value=Array.isArray(chart.rows)?chart.rows.map(r=>({size:String(r.size??''),chest:String(r.chest??''),length:String(r.length??'')})):[]
  // 只在用户编辑后写回当前款草稿，不给未设置尺码表的商品补空数据。
  onCleanup(watch(chartRows,()=>{
    current.attributes.size_chart={...record(current.attributes.size_chart),unit:'cm',rows:chartRows.value.map(row=>({...row,size:row.size.trim()}))}
    productMessage.value=''
  },{deep:true}))
}, {immediate: true})
type RegionHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
type RegionDrag = {
  slotIndex: number; regionIndex: number; handle: RegionHandle
  startX: number; startY: number; canvasWidth: number; canvasHeight: number
  initial: {x: number; y: number; width: number; height: number}
}
const regionDrag = ref<RegionDrag | null>(null)

if (state.products.length === 0) {
  const seed = sortCatalogProducts(createProductInfoSeed())
  state.products.push(...seed)
  for (const product of seed) state.product_drafts[product.id] = draftFromProduct(product)
  state.selected_key = seed[0]?.id ?? 'new'
  state.selected_tab = 'product'
  saveCatalogState(storage, state)
}

function inputValue(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement).value
}

const styleVersions=new Map<string,string>()
function remoteStyleToProduct(raw: any): ProductRecord | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.style_code !== 'string') return null
  if(typeof raw.style_version_id==='string')styleVersions.set(raw.id,raw.style_version_id)
  const now = new Date().toISOString()
  return {
    id: raw.id, style_version_id:raw.style_version_id, style_code: raw.style_code, name: raw.name || raw.style_code,
    platform: raw.platform || '', site: raw.site || '', category_id: raw.category_id || '',
    schema_version: raw.schema_version || 'catalog-v1', price: String(raw.price ?? '0'), currency: raw.currency || 'THB',
    weight_g: Number(raw.weight_g) || 180, logistics: raw.logistics && typeof raw.logistics === 'object' ? raw.logistics : {},
    attributes: raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : {},
    variants: Array.isArray(raw.variants) ? raw.variants.map((v: any) => ({
      color_code: String(v.color_code || ''), color_label: String(v.color_label || ''), size_code: String(v.size_code || ''),
      size_label: String(v.size_label || ''), garment_code: String(v.garment_code || `${raw.style_code}+${v.color_code}+${v.size_code}`),
      ...(v.merchant_sku ? {merchant_sku: String(v.merchant_sku)} : {}),
    })) : [],
    templates: [], frozen_templates: {}, created_at: raw.created_at || now, updated_at: raw.updated_at || now,
  }
}

const DEFAULT_REGION_PLACEMENT = {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}

function finiteOr(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function normalizeTemplateRegions(raw: unknown): TemplateRegionIn[] {
  const rows = Array.isArray(raw) ? raw : record(raw).placements
  if (!Array.isArray(rows)) return []
  return rows.map((region: unknown) => {
    const source = record(region)
    const rawPlacement = source.placement && typeof source.placement === 'object'
      ? record(source.placement)
      : source
    return {
      side: source.side === 'back' ? 'back' : 'front',
      ...(typeof source.part === 'string' && source.part.trim() ? {part:source.part.trim()} : {}),
      placement: {
        x: finiteOr(rawPlacement.x, DEFAULT_REGION_PLACEMENT.x),
        y: finiteOr(rawPlacement.y, DEFAULT_REGION_PLACEMENT.y),
        width: finiteOr(rawPlacement.width, DEFAULT_REGION_PLACEMENT.width),
        height: finiteOr(rawPlacement.height, DEFAULT_REGION_PLACEMENT.height),
        rotation_deg: finiteOr(rawPlacement.rotation_deg, DEFAULT_REGION_PLACEMENT.rotation_deg),
        ...(Number.isFinite(Number(rawPlacement.print_width_mm))
          ? {print_width_mm: Number(rawPlacement.print_width_mm)}
          : {}),
      },
    }
  })
}

function normalizeTemplateDraft(draft: TemplateDraft | null | undefined): void {
  if (!draft) return
  for (const slot of draft.slots) {
    const normalized = normalizeTemplateRegions(slot.regions)
    if (JSON.stringify(slot.regions) !== JSON.stringify(normalized)) slot.regions = normalized
  }
  // 历史草稿可能沿用了双面默认值；没有背面可印区时不能继续声称需要背面。
  const actualSides = ['front', 'back'].filter(side => draft.slots.some(slot => slot.regions.some(region => region.side === side))) as Array<'front' | 'back'>
  if (!actualSides.length) {
    draft.required_sides = []
    return
  }
  const hasBackRegion = draft.slots.some(slot => slot.regions.some(region => region.side === 'back'))
  if (!hasBackRegion && draft.required_sides.includes('back')) draft.required_sides = ['front']
}

function remoteTemplateToTemplate(raw: any): CatalogTemplate | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.style_id !== 'string') return null
  return {
    id: raw.id, style_id: raw.style_id, set_key: String(raw.set_key || ''), name: String(raw.name || ''),
    template_version_id: String(raw.template_version_id || ''), version_no: Number(raw.version_no) || 1,
    row_version: Number(raw.row_version) || 1,
    slots: Array.isArray(raw.slots) ? raw.slots.map((slot: any) => ({
      slot_key: String(slot.slot_key || ''), kind: slot.kind, color_code: slot.color_code || undefined,
      base_asset_id: String(slot.base_asset_id || ''), sort_no: Number(slot.sort_no) || 0,
      asset_meta: slot.base_asset && typeof slot.base_asset === 'object' ? {
        sha256: typeof slot.base_asset.sha256 === 'string' ? slot.base_asset.sha256 : undefined,
        mime_type: typeof slot.base_asset.mime_type === 'string' ? slot.base_asset.mime_type : undefined,
        size_bytes: Number(slot.base_asset.size_bytes) || undefined,
        width_px: Number(slot.base_asset.width_px) || undefined,
        height_px: Number(slot.base_asset.height_px) || undefined,
      } : undefined,
      regions: normalizeTemplateRegions(slot.regions),
    })) : [],
  }
}

function applyRemoteTemplates(product: ProductRecord, rawTemplates: unknown[]): void {
  // 始终写入 state.products 中的响应式代理，确保 templateSets 计算属性与模板列表及时刷新。
  const target = state.products.find(item => item.id === product.id) || product
  const mapped = rawTemplates.map(remoteTemplateToTemplate).filter((item): item is CatalogTemplate => !!item)
  syncTemplateDrafts(state, rules, target, mapped)
  target.templates = mapped
  const source = rawTemplates.filter((item): item is {id: string; template_version_id?: string; frozen?: boolean} => !!item && typeof item === 'object' && typeof (item as {id?: unknown}).id === 'string')
  target.frozen_templates = Object.fromEntries(mapped.map(template => {
    const raw = source.find(item => item.id === template.id && item.template_version_id === template.template_version_id)
    return [template.template_version_id, raw?.frozen === true]
  }))
}

async function loadRemoteTemplates(product: ProductRecord): Promise<boolean> {
  const templates = await window.pod.catalog('listTemplates', {id: product.id})
  if (!templates.ok || !Array.isArray(templates.value)) {
    remoteError.value = '服务器模板暂不可用，当前保留本地内容。'
    return false
  }
  applyRemoteTemplates(product, templates.value)
  remoteError.value = ''
  return true
}

async function loadRemoteCatalog(preferredId = ''): Promise<void> {
  remoteSyncing.value = true
  const reply = await window.pod.catalog('listStyles', {})
  if (disposed) return
  if (!reply.ok || !Array.isArray(reply.value)) {
    remoteError.value = '服务器商品库暂不可用，当前显示本地草稿。'
    remoteSyncing.value = false
    return
  }
  const remote = sortCatalogProducts(
    reply.value.map(remoteStyleToProduct).filter((item): item is ProductRecord => !!item),
  )
  let templateLoadFailed = false
  if (remote.length) {
    const before=new Map(state.products.map(p=>[p.id,p]))
    const preferred=preferredId||state.selected_key
    state.products = remote
    // 遍历响应式代理而非原始数组，避免绕过 Vue Proxy 导致切页回来后模板不展示。
    for (const product of state.products) {
      // 上传成功但商品版本保存失败时，保留本地素材登记，避免切页重新加载后图片消失。
      const localDraft = state.product_drafts[product.id]
      const previous=before.get(product.id)
      if (previous) {
        product.templates = previous.templates
        product.frozen_templates = previous.frozen_templates
      }
      const dirty=previous&&localDraft&&JSON.stringify(draftFromProduct(previous))!==JSON.stringify(localDraft)
      if(!dirty) state.product_drafts[product.id]=draftFromProduct(product)
      else if(previous.conflict||previous.style_version_id!==product.style_version_id){
        product.conflict=true
        notice.value='商品版本已变化，已保留本机修改。核对后可放弃本机修改并载入新版。'
      }
      if (!await loadRemoteTemplates(product)) templateLoadFailed = true
      if (disposed) return
    }
    closeTemplateEditor(state, false)
    const nextKey = state.products.some(item => item.id === preferred) ? preferred : state.products[0].id
    const productChanged = state.selected_key !== nextKey
    state.selected_key = nextKey
    if (productChanged || state.selected_key === 'new') state.selected_tab = 'product'
    const selected = selectedProduct(state)
    const selectedDraft = state.product_drafts[state.selected_key]
    materialSaveState.value = selected && Array.isArray(selectedDraft?.attributes?.product_materials)
      && JSON.stringify(selectedDraft.attributes.product_materials) !== JSON.stringify(selected.attributes?.product_materials)
      ? 'pending' : 'saved'
  }
  if (!templateLoadFailed) remoteError.value = ''
  remoteSyncing.value = false
}

function templateKeyPart(value: string): string {
  return value.trim().toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'template'
}

function normalizedColor(value: string): string {
  return value.trim().toLowerCase().replace(/[色\s_-]/g, '')
}

function colorForTemplateFile(fileName: string, product: ProductRecord): string {
  const name = normalizedColor(fileName.replace(/\.[^.]+$/, ''))
  const aliases: Record<string, string[]> = {
    '浅灰': ['灰', '浅灰', 'lightgrey', 'lightgray'],
    '灰': ['灰', '浅灰', 'lightgrey', 'lightgray'],
    '宝蓝': ['宝蓝', '深蓝', '蓝', 'darkblue'],
    '蓝': ['宝蓝', '深蓝', '蓝', 'darkblue'],
    '咖啡': ['咖啡', '棕', 'brown', 'darkbrown'],
  }
  const variants = product.variants.filter((item, index, list) =>
    list.findIndex(candidate => candidate.color_code === item.color_code) === index)
  const match = variants.find(item => {
    const label = normalizedColor(item.color_label)
    const candidates = [label, normalizedColor(item.color_code), ...(aliases[item.color_label] || aliases[label] || []).map(normalizedColor)]
    return candidates.some(candidate => candidate && (name.includes(candidate) || candidate.includes(name)))
  })
  return match?.color_code || ''
}

function defaultTemplateRegion() {
  // 导入阶段不替用户判断正面或背面；面别和可印区由模板维护者确认。
  return []
}

function templateKindLabel(kind: ImageKind): string {
  return kind === 'main' ? '展示模板图' : kind === 'sku' ? '各颜色 SKU 图' : '详情图与尺码'
}

function slotsForKind(kind: ImageKind): Array<{slot: NonNullable<typeof activeDraft.value>['slots'][number]; index: number}> {
  const editor = activeDraft.value
  if (!editor) return []
  return editor.slots
    .map((slot, index) => ({slot, index}))
    .filter(item => item.slot.kind === kind)
}

function colorLabel(colorCode: string | undefined): string {
  if (!colorCode) return '未指定颜色'
  const row = draft.value.variants.find(item => item.color_code === colorCode)
  return row ? `${row.color_label} · ${colorCode}` : colorCode
}

function materialForAsset(assetID: string): ProductMaterial | undefined {
  return productMaterials.value.find(item => item.asset_id === assetID)
}

function slotPosition(kind: ImageKind, index: number): number {
  return slotsForKind(kind).findIndex(item => item.index === index) + 1
}

function openTemplateImagePicker(kind: ImageKind = 'main'): void {
  if (!activeDraft.value || activeFrozen.value) return
  templateUploadTargetKind.value = kind
  templateUploadFiles.value = []
  templateUploadAddToMaterials.value = true
  templateUploadDialogOpen.value = true
}

function chooseTemplateImageFiles(): void {
  templateImageInput.value?.click()
}

function setTemplateUploadFiles(files: File[]): void {
  templateUploadFiles.value = files.filter(file => file.type.startsWith('image/'))
  if (templateUploadFiles.value.length !== files.length) {
    templateImportWarnings.value = ['已忽略非图片文件，请只选择 PNG、JPEG、WebP 等图片。']
  } else {
    templateImportWarnings.value = []
  }
}

function selectTemplateImageFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  setTemplateUploadFiles(Array.from(input.files || []))
  input.value = ''
}

function dropTemplateImageFiles(event: DragEvent): void {
  setTemplateUploadFiles(Array.from(event.dataTransfer?.files || []))
}

function closeTemplateUploadDialog(): void {
  if (templateImageUploading.value) return
  templateUploadDialogOpen.value = false
  templateUploadFiles.value = []
}

function openTemplateAssetPicker(kind: ImageKind, replaceIndex: number | null = null): void {
  if (!activeDraft.value || activeFrozen.value) return
  templateAssetPickerKind.value = kind
  templateAssetPickerFilter.value = 'all'
  assetSearch.value=''
  templateAssetPickerReplaceIndex.value = replaceIndex
  templateAssetPickerSelected.value = []
  templateAssetPickerOpen.value = true
}

function toggleTemplateAssetSelection(assetID: string): void {
  templateAssetPickerSelected.value = templateAssetPickerSelected.value.includes(assetID)
    ? templateAssetPickerSelected.value.filter(id => id !== assetID)
    : [...templateAssetPickerSelected.value, assetID]
}

function closeTemplateAssetPicker(): void {
  templateAssetPickerOpen.value = false
  templateAssetPickerSelected.value = []
  templateAssetPickerReplaceIndex.value = null
}

function schemeForMaterial(material: ProductMaterial | undefined): PrintRegionScheme | null {
  return findSchemeById(printRegionSchemes.value, material?.region_scheme_id)
}

function schemeBoundCount(schemeId: string): number {
  return productMaterials.value.filter((item) => item.region_scheme_id === schemeId).length
}

function miniRegionStyle(placement: Placement, color: string): Record<string, string> {
  const x = Math.min(1, Math.max(0, Number.isFinite(placement.x) ? placement.x : 0))
  const y = Math.min(1, Math.max(0, Number.isFinite(placement.y) ? placement.y : 0))
  const width = Math.min(1, Math.max(0.01, Number.isFinite(placement.width) ? placement.width : 0.1))
  const height = Math.min(1, Math.max(0.01, Number.isFinite(placement.height) ? placement.height : 0.1))
  const rotation = Number.isFinite(placement.rotation_deg) ? placement.rotation_deg : 0
  return {
    '--frame-color': color,
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${width * 100}%`,
    height: `${height * 100}%`,
    transform: `rotate(${rotation}deg)`,
  }
}

function slotRegionSummary(regions: readonly TemplateRegionIn[]): string {
  return summarizeRegionSides(regions).label
}

function slotRegionLabel(regions: readonly TemplateRegionIn[]): string {
  return regions.length > 2 ? `${regions.length} 个区域` : slotRegionSummary(regions)
}

function openRegionSchemeDialog(scheme: PrintRegionScheme | null, preferredSampleAssetId = ''): void {
  if (!productRecord.value) return
  regionDialogError.value = ''
  regionDialogMode.value = 'scheme'
  editingSlotIndex.value = null
  if (scheme) {
    editingScheme.value = {
      id: scheme.id,
      name: scheme.name,
      sample_asset_id: scheme.sample_asset_id,
      regions: cloneSchemeRegions(scheme.regions),
    }
    editingSchemeBoundIds.value = productMaterials.value
      .filter((item) => item.region_scheme_id === scheme.id)
      .map((item) => item.asset_id)
  } else {
    const sampleId =
      preferredSampleAssetId ||
      productMaterials.value.find((item) => item.kind === 'model' || item.kind === 'blank')?.asset_id ||
      productMaterials.value.find((item) => item.kind !== 'size')?.asset_id ||
      ''
    editingScheme.value = {
      id: createSchemeId(printRegionSchemes.value.map((item) => item.id)),
      name: '',
      sample_asset_id: sampleId,
      regions: [],
    }
    editingSchemeBoundIds.value = []
  }
  regionDialogOpen.value = true
}

function openSlotRegionDialog(slotIndex: number): void {
  const editor = activeDraft.value
  if (!editor || !editor.slots[slotIndex] || activeFrozen.value) return
  regionDialogError.value = ''
  regionDialogMode.value = 'slot'
  editingScheme.value = null
  editingSchemeBoundIds.value = []
  editingSlotIndex.value = slotIndex
  regionDialogOpen.value = true
}

function closeRegionDialog(): void {
  if (regionDialogSaving.value) return
  regionDialogOpen.value = false
  regionDialogError.value = ''
}

const editingSlotEntry = computed(() => {
  const index = editingSlotIndex.value
  const editor = activeDraft.value
  if (index === null || !editor || !editor.slots[index]) return null
  const slot = editor.slots[index]
  const asset = materialForAsset(slot.base_asset_id)
  const scheme = schemeForMaterial(asset)
  return {
    index,
    slot,
    title: `${templateKindLabel(slot.kind)} · ${materialDisplayName(slot.base_asset_id, slot.slot_key)}`,
    schemeRegions: scheme ? scheme.regions : [],
    schemeName: scheme?.name || '',
  }
})

async function handleSaveScheme(payload: SchemeSavePayload): Promise<void> {
  if (!productRecord.value || regionDialogSaving.value) return
  regionDialogSaving.value = true
  regionDialogError.value = ''
  try {
    const existing = printRegionSchemes.value.slice()
    const schemeIndex = existing.findIndex((item) => item.id === payload.scheme.id)
    const nextSchemes =
      schemeIndex >= 0
        ? existing.map((item, idx) => (idx === schemeIndex ? payload.scheme : item))
        : [...existing, payload.scheme]
    const nextMaterials = applySchemeBindings(materialListForEdit(), payload.scheme, payload.boundAssetIds)
    const saved = await saveMaterialList(nextMaterials, nextSchemes)
    if (!saved) {
      regionDialogError.value = materialSaveError.value || '保存可印区域方案失败，请重试。'
      return
    }
    const boundSet = new Set(payload.boundAssetIds)
    let syncedCount = 0
    let failedSyncCount = 0
    if (payload.syncUnfrozenTemplates && boundSet.size > 0) {
      const editor = activeDraft.value
      if (editor && !activeFrozen.value) {
        const syncedDraft = syncUnfrozenTemplateSlots(editor.slots, boundSet, payload.scheme.regions)
        if (syncedDraft.changed) {
          editor.slots = syncedDraft.slots
          editor.required_sides = deriveRequiredSidesFromSlots(editor.slots)
        }
      }
      const product = productRecord.value
      for (const set of unfrozenTemplateSets.value) {
        const synced = syncUnfrozenTemplateSlots(set.latest.slots, boundSet, payload.scheme.regions)
        if (!synced.changed) continue
        try {
          const reply = await window.pod.catalog('saveTemplate', {
            id: set.latest.id,
            ...templatePayload({...set.latest, slots: synced.slots}),
          })
          if (reply.ok) syncedCount += 1
          else failedSyncCount += 1
        } catch (_error) {
          failedSyncCount += 1
        }
      }
      if (syncedCount > 0 && product) {
        await loadRemoteTemplates(product)
      }
    }
    regionDialogOpen.value = false
    const syncNote =
      syncedCount > 0
        ? `，已同步更新 ${syncedCount} 套未冻结模板`
        : failedSyncCount > 0
          ? `，但有 ${failedSyncCount} 套未冻结模板同步失败`
          : ''
    templateMessage.value = `已保存可印区域方案「${payload.scheme.name}」，绑定 ${payload.boundAssetIds.length} 张素材${syncNote}。`
  } finally {
    regionDialogSaving.value = false
  }
}

async function deleteRegionScheme(scheme: PrintRegionScheme): Promise<void> {
  if (!productRecord.value) return
  const count = schemeBoundCount(scheme.id)
  const confirmText = count > 0
    ? `确定删除可印区域方案「${scheme.name}」吗？已绑定的 ${count} 张素材将解除关联，已有模板槽位不受影响。`
    : `确定删除可印区域方案「${scheme.name}」吗？`
  if (!window.confirm(confirmText)) return
  const nextSchemes = printRegionSchemes.value.filter((item) => item.id !== scheme.id)
  const nextMaterials = removeSchemeFromMaterials(materialListForEdit(), scheme.id)
  if (await saveMaterialList(nextMaterials, nextSchemes)) {
    templateMessage.value = `已删除可印区域方案「${scheme.name}」。`
  }
}

function handleSaveSlotRegions(regions: TemplateRegionIn[]): void {
  const index = editingSlotIndex.value
  const editor = activeDraft.value
  if (index === null || !editor || !editor.slots[index]) {
    regionDialogOpen.value = false
    return
  }
  editor.slots[index].regions = cloneSchemeRegions(regions)
  editor.required_sides = deriveRequiredSidesFromSlots(editor.slots)
  regionDialogOpen.value = false
  templateMessage.value = '已更新该槽位的可印区域（仅影响当前模板图，不改动共享方案）。'
}

function onTemplateSlotAssetChange(slotIndex: number): void {
  const editor = activeDraft.value
  const slot = editor?.slots[slotIndex]
  if (!editor || !slot) return
  const asset = materialForAsset(slot.base_asset_id)
  const schemeRegions = resolveMaterialRegions(asset, printRegionSchemes.value)
  if (schemeRegions.length > 0) {
    slot.regions = schemeRegions
    editor.required_sides = deriveRequiredSidesFromSlots(editor.slots)
  }
}

function appendTemplateSlot(kind: ImageKind, asset: ProductMaterial | null, assetID = ''): boolean {
  const editor = activeDraft.value
  if (!editor) return false
  if (kind === 'main' && slotsForKind('main').length >= 9) {
    templateMessage.value = '展示模板最多选择 9 张图片，请先移除一张再添加。'
    return false
  }
  const resolvedID = assetID || asset?.asset_id || ''
  const resolvedAsset = asset || materialForAsset(resolvedID)
  const schemeRegions = resolveMaterialRegions(resolvedAsset, printRegionSchemes.value)
  const colorCode = kind === 'sku' ? resolvedAsset?.color_code : undefined
  const slotIndex = editor.slots.length
  editor.slots.push({
    slot_key: `${kind}-${Date.now().toString(36)}-${slotIndex + 1}`,
    kind,
    ...(colorCode ? {color_code: colorCode} : {}),
    base_asset_id: resolvedID,
    sort_no: slotIndex,
    regions: schemeRegions.length
      ? schemeRegions
      : kind === 'detail'
        ? []
        : [{side: 'front', placement: {...DEFAULT_REGION_PLACEMENT}}],
  })
  if (schemeRegions.length) {
    editor.required_sides = deriveRequiredSidesFromSlots(editor.slots)
  }
  return true
}

function confirmTemplateAssetPicker(): void {
  const editor = activeDraft.value
  if (!editor || !templateAssetPickerSelected.value.length) return
  const kind = templateAssetPickerKind.value
  const replaceIndex = templateAssetPickerReplaceIndex.value
  if (replaceIndex !== null && editor.slots[replaceIndex]) {
    const assetID = templateAssetPickerSelected.value[0]
    const asset = productMaterials.value.find(item => item.asset_id === assetID)
    const targetSlot = editor.slots[replaceIndex]
    targetSlot.base_asset_id = assetID
    if (kind === 'sku' && asset?.color_code) targetSlot.color_code = asset.color_code
    const schemeRegions = resolveMaterialRegions(asset, printRegionSchemes.value)
    if (schemeRegions.length > 0) {
      targetSlot.regions = schemeRegions
      editor.required_sides = deriveRequiredSidesFromSlots(editor.slots)
    } else if (targetSlot.kind !== 'detail' && targetSlot.regions.length === 0) {
      targetSlot.regions = [{side: 'front', placement: {...DEFAULT_REGION_PLACEMENT}}]
    }
    closeTemplateAssetPicker()
    return
  }
  const existing = new Set(editor.slots.filter(slot => slot.kind === kind).map(slot => slot.base_asset_id))
  for (const assetID of templateAssetPickerSelected.value) {
    if (existing.has(assetID)) continue
    const asset = productMaterials.value.find(item => item.asset_id === assetID)
    appendTemplateSlot(kind, asset || null, assetID)
    existing.add(assetID)
  }
  closeTemplateAssetPicker()
}

function openMaterialImagePicker(): void {
  if (materialUploading.value || !productRecord.value) return
  templateImportWarnings.value = []
  materialImageInput.value?.click()
}

function materialKindLabel(kind: ProductMaterialKind): string {
  return ({model: '模特图', blank: '光板图', size: '尺码图', detail: '详情图'})[kind]
}

function materialDisplayName(assetID: string, fallback: string): string {
  const asset = materialForAsset(assetID)
  return asset ? displayFileName(asset.file_name) : fallback
}

function materialListForEdit(): ProductMaterial[] {
  return productMaterials.value.map((item, index) => ({...item, sort_no: index}))
}

// Electron 的 contextBridge 不能传递 Vue 响应式代理；跨进程前统一生成普通 JSON 对象。
function plainIpcValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

async function saveMaterialList(materials: ProductMaterial[], schemes?: PrintRegionScheme[]): Promise<boolean> {
  if (!productRecord.value) return false
  const prevMaterials = draft.value.attributes.product_materials
  const prevSchemes = draft.value.attributes.print_region_schemes
  draft.value.attributes.product_materials = materials.map((item, index) => ({...item, sort_no: index}))
  if (schemes !== undefined) {
    draft.value.attributes.print_region_schemes = schemes
  }
  materialSaveState.value = 'saving'
  materialSaveError.value = ''
  const product = productRecord.value
  let saved = false
  try {
    if (product.id.startsWith('local-')) {
      // 新建商品尚未有服务端 ID，先走完整商品保存以创建商品版本。
      saved = await saveProduct()
    } else {
      const reply = await window.pod.catalog('saveMaterials', {
        id: product.id,
        product_materials: plainIpcValue(draft.value.attributes.product_materials),
        ...(schemes !== undefined ? {print_region_schemes: plainIpcValue(schemes)} : {}),
      })
      if (reply.ok) {
        const remote = remoteStyleToProduct(reply.value)
        if (remote) {
          product.attributes = {
            ...product.attributes,
            product_materials: draft.value.attributes.product_materials,
            ...(schemes !== undefined ? {print_region_schemes: draft.value.attributes.print_region_schemes} : {}),
          }
          product.updated_at = remote.updated_at
        }
        productMessage.value = schemes !== undefined ? '已自动保存商品素材与可印区域方案。' : '已自动保存商品素材。'
        saved = true
      } else {
        const failure = reply as unknown as {error?: string; detail?: string; code?: string}
        const reason = failure.detail || failure.error || failure.code || '服务器未接受素材登记'
        materialSaveError.value = `商品素材自动保存失败：${reason}`
      }
    }
  } catch (error) {
    const failure = error as {detail?: string; error?: string; code?: string; message?: string}
    const reason = failure.detail || failure.error || failure.code || failure.message || '服务器请求未完成'
    materialSaveError.value = `商品素材自动保存失败：${reason}`
  }
  if (!saved && schemes !== undefined) {
    draft.value.attributes.product_materials = prevMaterials
    draft.value.attributes.print_region_schemes = prevSchemes
  }
  if (!saved && !materialSaveError.value) {
    const reason = productErrors.value.map(error => error.message).filter(Boolean).join('；')
      || productMessage.value
      || remoteError.value
      || '服务器未接受素材登记'
    materialSaveError.value = `商品素材自动保存失败：${reason}`
  }
  materialSaveState.value = saved ? 'saved' : 'pending'
  return saved
}

async function uploadProductMaterials(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!productRecord.value || !files.length || materialUploading.value) return
  const product = productRecord.value
  const selectedKind = materialKind.value
  const selectedSide = materialSide.value
  const selectedColor = materialColor.value.trim()
  const batch = files.map((file, index): MaterialUploadItem => {
    const guessedColor = selectedColor || colorForTemplateFile(file.name, product)
    return {
      key: `${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      file_name: file.name,
      kind: selectedKind,
      ...(guessedColor ? {color_code: guessedColor} : {}),
      side: selectedSide,
      state: 'queued',
    }
  })
  materialUploads.value.push(...batch)
  materialUploading.value = true
  const originalMaterials = materialListForEdit()
  const uploadedMaterials = new Map<string, ProductMaterial>()
  try {
    for (const item of batch) {
      item.state = 'uploading'
      const reply = await window.pod.catalogFile(item.file, {kind: 'template'})
      if (!reply.ok || !reply.value || typeof reply.value !== 'object' || typeof (reply.value as any).id !== 'string') {
        const failure = reply as unknown as {error?: string; code?: string; detail?: string}
        const reason = failure.detail || failure.code || failure.error || '未知错误'
        item.state = 'failed'
        item.error = reason
        templateImportWarnings.value.push(`${item.file_name}：素材上传失败（${reason}），请检查格式、大小和对象存储连接`)
        continue
      }
      const material: ProductMaterial = {
        asset_id: String((reply.value as any).id),
        file_name: item.file_name,
        kind: item.kind,
        ...(item.color_code ? {color_code: item.color_code} : {}),
        side: item.side,
        processing: item.kind === 'size' || item.kind === 'detail' ? 'original' : 'pending',
        sort_no: originalMaterials.length + uploadedMaterials.size,
      }
      item.asset = material
      item.state = 'uploaded'
      uploadedMaterials.set(item.key, material)
      // 保持用户选择顺序，即使某张图片先上传完成，也不会改变最终素材顺序。
      const materials = mergeProductMaterials(originalMaterials, batch.filter(upload => upload.asset).map(upload => upload.asset!))
      if (await saveMaterialList(materials)) {
        for (const upload of batch) {
          if (upload.state === 'save_failed' && upload.asset) upload.state = 'uploaded'
        }
        templateMessage.value = `已上传并保存 ${uploadedMaterials.size} 张商品素材，可在下方模板中任意选图。`
      } else {
        item.state = 'save_failed'
        item.error = '服务器未完成素材登记'
        templateImportWarnings.value.push(`${item.file_name}：图片已上传，但商品素材登记失败；系统会保留图片并允许稍后重试。`)
      }
    }
  } finally {
    materialUploading.value = false
  }
}

async function retryMaterialUpload(key: string): Promise<void> {
  const item = materialUploads.value.find(upload => upload.key === key)
  if (!item || materialUploading.value || !productRecord.value || !['failed', 'save_failed'].includes(item.state)) return
  if (item.state === 'save_failed' && item.asset) {
    materialUploading.value = true
    item.state = 'uploading'
    try {
      if (await saveMaterialList(mergeProductMaterials(materialListForEdit(), [item.asset]))) {
        item.state = 'uploaded'
        item.error = undefined
      } else {
        item.state = 'save_failed'
      }
    } finally {
      materialUploading.value = false
    }
    return
  }
  materialUploading.value = true
  item.state = 'uploading'
  item.error = undefined
  try {
    const reply = await window.pod.catalogFile(item.file, {kind: 'template'})
    if (!reply.ok || !reply.value || typeof reply.value !== 'object' || typeof (reply.value as any).id !== 'string') {
      const failure = reply as unknown as {error?: string; code?: string; detail?: string}
      item.state = 'failed'
      item.error = failure.detail || failure.error || failure.code || '未知错误'
      return
    }
    item.asset = {
      asset_id: String((reply.value as any).id), file_name: item.file_name, kind: item.kind,
      ...(item.color_code ? {color_code: item.color_code} : {}), side: item.side,
      processing: item.kind === 'size' || item.kind === 'detail' ? 'original' : 'pending', sort_no: productMaterials.value.length,
    }
    if (await saveMaterialList(mergeProductMaterials(materialListForEdit(), [item.asset]))) item.state = 'uploaded'
    else { item.state = 'save_failed'; item.error = '服务器未完成素材登记' }
  } finally {
    materialUploading.value = false
  }
}

function removeMaterialUpload(key: string): void {
  const index = materialUploads.value.findIndex(upload => upload.key === key)
  const item = index >= 0 ? materialUploads.value[index] : undefined
  if (!item || item.asset || item.state === 'uploading') return
  materialUploads.value.splice(index, 1)
}

function openMaterialEditor(index: number): void {
  const item = productMaterials.value[index]
  if (!item) return
  materialEdit.value = {
    index,
    file_name: item.file_name,
    kind: item.kind,
    side: item.side || 'unknown',
    color_code: item.color_code || '',
    processing: item.processing || 'pending',
    region_scheme_id: item.region_scheme_id || '',
  }
}

function closeMaterialEditor(): void {
  if (materialSaveState.value === 'saving') return
  materialEdit.value = null
}

async function saveMaterialEdit(): Promise<void> {
  const edit = materialEdit.value
  if (!edit) return
  const materials = materialListForEdit()
  const item = materials[edit.index]
  if (!item) {
    materialEdit.value = null
    return
  }
  const fileName = edit.file_name.trim()
  if (!fileName) {
    materialSaveError.value = '图片名称不能为空。'
    return
  }
  item.file_name = fileName
  item.kind = edit.kind
  item.side = edit.side
  item.processing = edit.kind === 'size' ? 'original' : edit.processing
  if (edit.color_code.trim()) item.color_code = edit.color_code.trim()
  else delete item.color_code
  const nextScheme = edit.kind === 'size' ? undefined : findSchemeById(printRegionSchemes.value, edit.region_scheme_id)
  if (nextScheme) {
    item.region_scheme_id = nextScheme.id
    const derivedSide = deriveMaterialSideFromRegions(nextScheme.regions)
    if (derivedSide !== 'unknown') item.side = derivedSide
    if (item.kind !== 'size') item.processing = 'print'
  } else {
    delete item.region_scheme_id
  }
  if (await saveMaterialList(materials)) {
    const pending = materialUploads.value.find(upload => upload.asset?.asset_id === item.asset_id)
    if (pending) pending.asset = {...item}
    materialEdit.value = null
  }
}

async function removeMaterial(index: number): Promise<void> {
  const item = productMaterials.value[index]
  if (!item || !window.confirm(`确定从商品素材中移除“${item.file_name}”吗？历史发布稿不会受影响。`)) return
  const materials = materialListForEdit().filter((_, itemIndex) => itemIndex !== index)
  await saveMaterialList(materials)
}

async function removeUploadedMaterial(key: string): Promise<void> {
  const upload = materialUploads.value.find(item => item.key === key)
  const assetID = upload?.asset?.asset_id
  if (!upload || !assetID) return
  const index = productMaterials.value.findIndex(item => item.asset_id === assetID)
  const item = productMaterials.value[index]
  if (!item || !window.confirm(`确定从商品素材中移除“${item.file_name}”吗？历史发布稿不会受影响。`)) return
  const materials = materialListForEdit().filter((_, itemIndex) => itemIndex !== index)
  if (await saveMaterialList(materials)) {
    materialUploads.value = materialUploads.value.filter(current => current.key !== key)
  }
}

async function confirmTemplateImageUpload(): Promise<void> {
  const editor = activeDraft.value
  const files = templateUploadFiles.value.slice()
  if (!editor || !files.length || templateImageUploading.value) return
  if (templateUploadTargetKind.value === 'main' && slotsForKind('main').length >= 9) {
    templateImportWarnings.value = ['展示模板最多选择 9 张图片，请先移除一张再上传。']
    return
  }
  templateImageUploading.value = true
  templateImportWarnings.value = []
  let uploaded = 0
  const materials = materialListForEdit()
  const knownMaterialIDs = new Set(materials.map(item => item.asset_id))
  const kind = templateUploadTargetKind.value
  try {
    for (const file of files) {
      const reply = await window.pod.catalogFile(file, {kind: 'template'})
      if (!reply.ok || !reply.value || typeof reply.value !== 'object' || typeof (reply.value as any).id !== 'string') {
        const failure = reply as unknown as {error?: string; code?: string; detail?: string}
        const reason = failure.detail || failure.code || failure.error || '未知错误'
        templateImportWarnings.value.push(`${file.name}：上传失败（${reason}），请检查格式、大小和对象存储连接`)
        continue
      }
      const asset = reply.value as {id: string; file_name?: string}
      const fileName = asset.file_name || file.name
      const guessedColor = colorForTemplateFile(fileName, productRecord.value!)
      if (!appendTemplateSlot(kind, null, asset.id)) {
        templateImportWarnings.value.push(`${fileName}：展示模板已达到 9 张上限，未加入当前模板。`)
        continue
      }
      if (kind === 'sku' && guessedColor) editor.slots[editor.slots.length - 1].color_code = guessedColor
      const shouldAddToMaterials = templateUploadAddToMaterials.value
      if (!shouldAddToMaterials) {
        const currentTemplateAssets = Array.isArray(draft.value.attributes.template_asset_ids)
          ? draft.value.attributes.template_asset_ids.filter((item: unknown): item is string => typeof item === 'string')
          : []
        if (!currentTemplateAssets.includes(asset.id)) currentTemplateAssets.push(asset.id)
        draft.value.attributes.template_asset_ids = currentTemplateAssets
      }
      if (shouldAddToMaterials && !knownMaterialIDs.has(asset.id)) {
        materials.push({
          asset_id: asset.id,
          file_name: fileName,
          kind: kind === 'main' ? 'model' : kind === 'sku' ? 'blank' : 'detail',
          ...(guessedColor ? {color_code: guessedColor} : {}),
          side: 'unknown',
          processing: kind === 'detail' ? 'original' : 'pending',
          sort_no: materials.length,
        })
        knownMaterialIDs.add(asset.id)
      }
      uploaded += 1
    }
    if (uploaded && templateUploadAddToMaterials.value && !await saveMaterialList(materials)) {
      templateImportWarnings.value.push('模板图片已加入编辑器，但商品素材独立登记保存失败，请修复商品字段后重试。')
    }
    templateImportMessage.value = uploaded
      ? `已上传 ${uploaded} 张${templateKindLabel(kind)}，${templateUploadAddToMaterials.value ? '并已加入本商品素材图库。' : '仅作为当前模板图片使用。'}`
      : '没有上传模板图片。'
    if (uploaded) closeTemplateUploadDialog()
  } finally {
    templateImageUploading.value = false
  }
}

async function importClothingTemplates(): Promise<void> {
  const product = productRecord.value
  if (!product || templateImporting.value) return
  templateImporting.value = true
  templateImportMessage.value = ''
  templateImportWarnings.value = []
  try {
    const known_assets = product.templates.flatMap(template => template.slots)
      .map(slot => ({asset_id: slot.base_asset_id, ...(slot.asset_meta || {})}))
      .filter(asset => asset.asset_id && asset.sha256)
    const reply = await window.pod.catalog('importTemplateAssets', {
      style_id: product.id,
      style_code: product.style_code,
      known_assets,
    })
    if (!reply.ok || !reply.value || typeof reply.value !== 'object') {
      templateImportMessage.value = '模板导入失败，请检查目录、登录状态和对象存储。'
      return
    }
    const result = reply.value as {cancelled?: boolean; items?: any[]; failures?: Array<{file_name?: string; relative_path?: string; message?: string; reason?: string}>}
    if (result.cancelled) return
    const items = Array.isArray(result.items) ? result.items : []
    const failures = Array.isArray(result.failures) ? result.failures : []
    if (!items.length && !failures.length) {
      templateImportMessage.value = '所选目录没有可导入的 PNG、JPEG 或 WebP 图片。'
      return
    }
    const groups = new Map<string, any[]>()
    for (const item of items) {
      const directory = String(item.directory || '服装模板')
      const list = groups.get(directory) || []
      list.push(item)
      groups.set(directory, list)
    }
    const importedMaterials: ProductMaterial[] = items
      .map((item): ProductMaterial | null => {
        const assetID = String(item.asset_id || '').trim()
        if (!assetID) return null
        const fileName = String(item.file_name || '商品素材')
        const colorCode = colorForTemplateFile(fileName, product)
        return {
          asset_id: assetID,
          file_name: fileName,
          kind: 'model' as const,
          ...(colorCode ? {color_code: colorCode} : {}),
          side: 'unknown' as const,
          processing: 'pending' as const,
          sort_no: 0,
        }
      })
      .filter((item): item is ProductMaterial => item !== null)
    let created = 0
    for (const [directory, assets] of groups) {
      const slots = assets.map((asset, index) => {
        const colorCode = colorForTemplateFile(String(asset.file_name || ''), product)
        if (!colorCode) templateImportWarnings.value.push(`${directory}/${asset.file_name} 未识别颜色，已作为通用槽位，需人工确认`)
        return {
          // 同一颜色目录通常包含多张主图，槽位键必须在套系内保持唯一。
          slot_key: `${colorCode ? 'sku-' + templateKeyPart(colorCode) : 'main'}-${index + 1}`,
          kind: colorCode ? 'sku' : 'main',
          ...(colorCode ? {color_code: colorCode} : {}),
          base_asset_id: String(asset.asset_id),
          sort_no: index,
          regions: defaultTemplateRegion(),
        }
      })
      const setKey = `${templateKeyPart(product.style_code)}-${templateKeyPart(directory)}`
      const existing = product.templates.find(template => template.set_key === setKey)
      if (existing) {
        templateImportWarnings.value.push(`${directory} 已存在，已复用现有模板套系，不重复创建`)
        continue
      }
      const createdReply = await window.pod.catalog('createTemplate', {
        style_id: product.id,
        set_key: setKey,
        name: directory,
        layout_schema: 1,
        slots,
      })
      if (!createdReply.ok) {
        templateImportWarnings.value.push(`${directory} 创建模板失败，可能已存在同名套系`)
        continue
      }
      created += 1
    }
    if (importedMaterials.length) {
      const mergedMaterials = mergeProductMaterials(materialListForEdit(), importedMaterials)
      if (!await saveMaterialList(mergedMaterials)) {
        templateImportWarnings.value.push('模板已创建，但商品素材独立登记保存失败，请修复商品字段后重试。')
      }
    }
    await loadRemoteCatalog(product.id)
    state.selected_tab = 'template'
    const failureText = failures.length ? `，${failures.length} 个文件未导入` : ''
    templateImportMessage.value = created
      ? `已导入 ${items.length} 张模板图片，创建 ${created} 套待配置模板${failureText}；请由维护者逐槽位设置正面/背面和可印区域。`
      : failures.length
        ? `没有创建模板：${failures.length} 个文件被跳过，请确认选择的是 ${product.name} 对应的模板目录。`
        : '没有新模板需要导入。'
    for (const failure of failures) {
      templateImportWarnings.value.push(`${failure.relative_path || failure.file_name || '未知文件'}：${failure.message || failure.reason || '导入失败'}`)
    }
  } finally {
    templateImporting.value = false
  }
}

function productSaveError(code: string): string {
  switch (code) {
    case 'CATALOG_CONFLICT': case 'conflict': return '商品版本或款号冲突，请核对服务器版本和款号。本地草稿已保留。'
    case 'INVALID_ARGUMENT': case 'input': return '商品参数未通过服务器校验，请核对基础资料和规格。本地草稿已保留。'
    case 'FORBIDDEN': case 'denied': return '当前账号没有保存商品的权限。本地草稿已保留。'
    case 'SESSION_EXPIRED': case 'expired': return '登录已过期，请重新登录后再保存。本地草稿已保留。'
    case 'NOT_FOUND': return '服务器上找不到该商品，请核对商品是否已停用。本地草稿已保留。'
    case 'CATALOG_UNAVAILABLE': return '商品库服务暂不可用，请稍后重试。本地草稿已保留。'
    case 'offline': return '未收到服务器保存确认，请检查网络并核对商品版本。本地草稿已保留。'
    default: return '服务器保存失败，当前商品仍保留在本地草稿中。'
  }
}

async function saveRemoteProduct(product: ProductRecord): Promise<Result<ProductRecord>> {
  if(state.products.find(p=>p.id===product.id)?.conflict)return {ok:false, error:'conflict'}
  const payload = plainIpcValue({
    style_code: product.style_code, name: product.name, platform: product.platform, site: product.site,
    category_id: product.category_id, price: product.price, currency: product.currency, weight_g: product.weight_g,
    logistics: product.logistics, attributes: product.attributes, schema_version: product.schema_version,
    variants: product.variants.map(v => ({color_code: v.color_code, color_label: v.color_label, size_code: v.size_code, size_label: v.size_label})),
  })
  const action = product.id.startsWith('local-') ? 'createStyle' : 'updateStyle'
  const input = action === 'createStyle' ? payload : {id: product.id,expected_version_id:styleVersions.get(product.id), ...payload}
  const reply = await window.pod.catalog(action, input)
  if (!reply.ok) return reply
  const row=record(reply.value)
  if(!row.style_version_id||typeof row.style_version_id!=='string'||(action==='updateStyle'&&row.id!==product.id))return {ok:false, error:'offline'}
  const remote = remoteStyleToProduct(reply.value)
  return remote ? {ok:true, value:remote} : {ok:false, error:'offline'}
}

onMounted(() => {
  normalizeTemplateDraft(activeTemplateDraft(state))
  void loadRemoteCatalog()
})
function eventChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked
}

function errorList(field: string): CatalogFieldError[] {
  return productValidationErrorsAt(productErrors.value, field)
}
function attributeErrors(key: string): CatalogFieldError[] {
  return errorList(`attributes.${key}`)
}
function attributeText(key: string): string {
  const value = draft.value.attributes[key]
  return typeof value === 'string' ? value : ''
}
function setAttributeText(key: string, value: string): void {
  draft.value.attributes[key] = value
}
function attributeBool(key: string): boolean {
  return draft.value.attributes[key] === true
}
function setAttributeBool(key: string, checked: boolean): void {
  draft.value.attributes[key] = checked
}
function attributeInteger(key: string): string | number {
  const value = draft.value.attributes[key]
  return typeof value === 'number' ? value : ''
}
function setAttributeInteger(key: string, raw: string): void {
  if (raw.trim() === '') draft.value.attributes[key] = null
  else draft.value.attributes[key] = Number(raw)
}
function attributeMultiHas(key: string, option: string): boolean {
  const value = draft.value.attributes[key]
  return Array.isArray(value) && value.includes(option)
}
function toggleAttributeMulti(key: string, option: string, checked: boolean): void {
  const value = draft.value.attributes[key]
  const current = Array.isArray(value) ? value.slice() : []
  if (checked) {
    if (!current.includes(option)) current.push(option)
  }
  draft.value.attributes[key] = current.filter(item => checked ? true : item !== option)
}
function rowCode(index: number): string {
  const row = draft.value.variants[index]
  if (!row || !draft.value.style_code || !row.color_code || !row.size_code) return '填写款号、颜色和尺码编码后显示服装编码'
  return garmentCodeFor(draft.value.style_code, row.color_code, row.size_code)
}
function variantRowError(index: number): CatalogFieldError[] {
  return productErrors.value.filter(error => error.field === `variants[${index}]`)
}
function variantGeneralErrors(): CatalogFieldError[] {
  return productErrors.value.filter(error => error.field === 'variants')
}

function chooseProduct(key: string): void {
  if(remoteSyncing.value)return
  if(key!==state.selected_key&&shopEditor.value&&!shopEditor.value.canLeave())return
  productActionMenuId.value = null
  bulkColors.value=bulkSizes.value=''
  if (materialUploading.value) {
    productMessage.value = '当前还有商品素材正在上传，请完成后再切换商品。'
    return
  }
  materialUploads.value = []
  // 切换商品时关闭当前编辑器，但保留草稿；不能让上一个商品的编辑器继续显示。
  closeTemplateEditor(state, false)
  if (!selectCatalogKey(state, key)) return
  const selected = selectedProduct(state)
  const selectedDraft = state.product_drafts[key]
  materialSaveState.value = Array.isArray(selectedDraft?.attributes?.product_materials)
    && JSON.stringify(selectedDraft.attributes.product_materials) !== JSON.stringify(selected?.attributes?.product_materials)
    ? 'pending' : 'saved'
  selectCatalogTab(state, 'product')
  productErrors.value = []
  productWarnings.value = []
  productMessage.value = ''
  templateErrors.value = []
  templateMessage.value = ''
  canReloadTemplate.value = false
}

function nextCopyStyleCode(source: ProductRecord): string {
  const base = (source.style_code.trim() || 'STYLE').replace(/[+@\s]+/g, '-')
  let index = 1
  let candidate = `${base}-COPY-${String(index).padStart(3, '0')}`
  const existing = new Set(state.products.map(item => item.style_code.trim().toLowerCase()))
  while (existing.has(candidate.toLowerCase())) {
    index += 1
    candidate = `${base}-COPY-${String(index).padStart(3, '0')}`
  }
  return candidate
}

function openCopyDialog(source = productRecord.value): void {
  if (!source || remoteSyncing.value) return
  productActionMenuId.value = null
  copySource.value = source
  copyForm.style_code = nextCopyStyleCode(source)
  copyForm.name = `${source.name}（复制）`
  copyForm.copy_templates = true
  copyError.value = ''
  copyDialogOpen.value = true
}

function toggleProductActionMenu(id: string): void {
  productActionMenuId.value = productActionMenuId.value === id ? null : id
}

function closeCopyDialog(): void {
  if (copying.value) return
  copyDialogOpen.value = false
  copyError.value = ''
  copySource.value = null
}

function copyStyleError(code: string, detail?: string): string {
  switch (code) {
    case 'CATALOG_CONFLICT': case 'conflict': return '新款号已存在，请换一个款号后重试。'
    case 'INVALID_ARGUMENT': case 'input': return '款号或商品名称不符合要求，请检查后重试。'
    case 'FORBIDDEN': case 'denied': return '当前账号没有复制商品的权限。'
    case 'NOT_FOUND': return '服务器上找不到原商品，可能已被停用或删除。'
    case 'SESSION_EXPIRED': case 'expired': return '登录已过期，请重新登录后再复制。'
    case 'offline': return '未收到服务器复制确认，请检查网络连接后重试。'
    default: return detail || '商品复制失败，请稍后重试。'
  }
}

async function submitCopy(): Promise<void> {
  if (copying.value) return
  const source = copySource.value
  const styleCode = copyForm.style_code.trim()
  const name = copyForm.name.trim()
  if (!source || !styleCode || !name) {
    copyError.value = '请填写新款号和商品名称。'
    return
  }
  if (/[+@\s]/.test(styleCode)) {
    copyError.value = '款号不能包含 +、@ 或空白字符。'
    return
  }
  if (state.products.some(item => item.id !== source.id && item.style_code.trim().toLowerCase() === styleCode.toLowerCase())) {
    copyError.value = '新款号已存在，请换一个款号后重试。'
    return
  }
  copying.value = true
  copyError.value = ''
  try {
    const reply = await window.pod.catalog('copyStyle', {
      id: source.id,
      style_code: styleCode,
      name,
      copy_templates: copyForm.copy_templates,
    }).catch(() => ({ok: false, error: 'offline'} as const))
    if (!reply.ok) {
      copyError.value = copyStyleError(('code' in reply && reply.code) || reply.error, 'detail' in reply ? reply.detail : undefined)
      return
    }
    const remote = remoteStyleToProduct(reply.value)
    if (!remote) {
      copyError.value = '服务器返回的新商品数据不完整，复制未完成。'
      return
    }
    state.products.push(remote)
    state.product_drafts[remote.id] = draftFromProduct(remote)
    await loadRemoteTemplates(remote)
    state.selected_key = remote.id
    state.selected_tab = 'product'
    productErrors.value = []
    productWarnings.value = []
    productMessage.value = `已复制商品：${remote.style_code} · ${remote.name}`
    copyDialogOpen.value = false
    copyError.value = ''
    copySource.value = null
  } finally {
    copying.value = false
  }
}

function newProduct(): void {
  if(remoteSyncing.value)return
  if (materialUploading.value) {
    productMessage.value = '当前还有商品素材正在上传，请完成后再新建商品。'
    return
  }
  materialUploads.value = []
  startNewProduct(state)
  productErrors.value = []
  productWarnings.value = []
  productMessage.value = ''
  templateErrors.value = []
  templateMessage.value = ''
  canReloadTemplate.value = false
}

// 泰国站类目树按站点复用，商品切换只需加载新的末级类目属性。
watch(activeTab, tab => {
  if (tab === 'product' && !miaoshouCategoryTree.value && !miaoshouCategoryTreeBusy.value) {
    void loadMiaoshouCategoryTree()
  }
}, {immediate: true})

async function loadMiaoshouCategoryTree(refresh=false): Promise<void> {
  const rev=++treeRevision
  miaoshouCategoryTreeError.value=''
  miaoshouCategoryTreeBusy.value=true
  try {
    const reply=await window.pod.miaoshouCategoryTree({site:'TH',refresh})
    if(rev!==treeRevision)return
    if(!reply.ok)throw Error(reply.detail||'无法读取泰国类目，请核对妙手授权后重试。')
    const tree=unwrapMiaoshouCategoryTree(reply.value)
    if(!Object.keys(tree).length)throw Error('妙手没有返回可用类目。')
    staleTree.value=record(reply.value).source==='fallback'
    miaoshouCategoryTree.value=tree
  } catch(e) {
    if(rev===treeRevision)miaoshouCategoryTreeError.value=e instanceof Error?e.message:'妙手类目读取失败'
  } finally {
    if(rev===treeRevision)miaoshouCategoryTreeBusy.value=false
  }
}



function openProductImport(): void {
  importInput.value?.click()
}

async function importProductWorkbook(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const result = parseProductInfoWorkbook(await file.arrayBuffer())
    if (result.products.length === 0) {
      productMessage.value = '没有识别到有效的产品或基础 SKU，请检查工作表格式。'
      return
    }
    const imported = importedProductsToRecords(result.products)
    const byStyle = new Map(state.products.map(product => [product.style_code, product]))
    for (const record of imported) {
      const previous = byStyle.get(record.style_code)
      if (previous) {
        record.id = previous.id
        record.templates = previous.templates
        record.frozen_templates = previous.frozen_templates
        record.created_at = previous.created_at
      }
      byStyle.set(record.style_code, record)
    }
    state.products = Array.from(byStyle.values())
    for (const record of imported) state.product_drafts[record.id] = draftFromProduct(record)
    state.selected_key = imported[0]?.id ?? 'new'
    state.selected_tab = 'product'
    productErrors.value = []
    productWarnings.value = []
    productMessage.value = `已导入 ${result.product_count} 个商品、${result.sku_count} 个基础 SKU${result.warnings.length ? `；${result.warnings.length} 个工作表未找到 SKU` : ''}`
  } catch (error) {
    productMessage.value = `导入失败：${error instanceof Error ? error.message : '文件无法读取'}`
  } finally {
    importing.value = false
  }
}
function switchTab(tab: 'product' | 'template'): void {
  if(shopEditor.value&&!shopEditor.value.canLeave())return
  shopTab.value=false
  if (!selectCatalogTab(state, tab)) {
    productMessage.value = '请先保存商品，再维护模板。'
    return
  }
  normalizeTemplateDraft(activeDraft.value)
  productMessage.value = ''
}
async function saveProduct(): Promise<boolean> {
  if(remoteSyncing.value)return false
  productErrors.value = []
  if(productRecord.value?.conflict){productMessage.value='版本冲突，请先核对本机修改，再取消编辑以载入最新版本';return false}
  const submittedTab = activeTab.value
  initBasics()
  const {originPrice,originCurrency}=draft.value.logistics
  if(originCurrency!=='CNY'||!/^\d{1,9}(\.\d{1,4})?$/.test(String(originPrice))||Number(originPrice)<=0){productMessage.value='请填写人民币货源价，须为正数且最多四位小数';return false}
  const pkg=draft.value.logistics
  for(const v of [pkg.originPriceTHB,pkg.priceTHB,pkg.priceCNY]){
    if(v!=null&&v!==''&&(!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(String(v))||Number(v)<=0)){
      productMessage.value='双币补充价格须为正数，最多八位整数、两位小数';return false
    }
  }
  if(products.value.some(p=>p.id!==state.selected_key&&p.style_code===draft.value.style_code.trim())){productMessage.value='此款号已存在';return false}
  if(Object.keys(packageFields).some(k=>{const v=draft.value.logistics[k];return v!=null&&v!==''&&!(Number(v)>0&&Number(v)<=1000)})){productMessage.value='请检查包装尺寸';return false}
  if(Object.entries(priceRules.value).some(([key,rule])=>rule.mode!=='base'&&(!/^-?\d{1,10}(\.\d{1,4})?$/.test(rule.amount)||Number(amountFor(key))<=0))){productMessage.value='请检查套系价格，最终售价必须大于零';return false}
  if(!selectCount.value&&draft.value.variants.length){productMessage.value='请至少保留一种在售规格';return false}
  const rowSizes=chartRows.value.map(r=>r.size.trim())
  if(rowSizes.includes('')||new Set(rowSizes).size!==rowSizes.length){
    chartOpen.value=true
    productMessage.value=rowSizes.includes('')?'请填写尺码或移除空行':'尺码表存在重复尺码'
    return false
  }
  if(detailEditor.value?.problem){
    detailOpen.value=true
    productMessage.value=detailEditor.value.problem
    return false
  }
  if(invalidDetailColors.value.length){productMessage.value='生产色码不能包含空格，请将颜色名称与生产码分开';return false}
  for(const code of plainColors.value){
    const v=plainOptions.value[code]
    if(!v?.sizes.length||v.sizes.some(size=>!draft.value.variants.some(row=>row.color_code===code&&row.size_code===size))||
      !/^\d{1,10}(\.\d{1,4})?$/.test(v.price)||Number(v.price)<=0||!Number.isInteger(v.stock)||Number(v.stock)<0||Number(v.stock)>99999999||
      !productMaterials.value.some(m=>m.asset_id===v.image&&m.processing==='original'&&m.color_code===code)){
      productMessage.value='请核对 '+code+' 光板的尺码、价格、独立库存与原样选色图';return false
    }
  }
  const configNote = submittedTab === 'product' ? tkEditor.value?.prepareProduct() : ''
  const chart=record(draft.value.attributes.size_chart)
  if(chartAsset.value&&!chart.asset_id){
    draft.value.attributes.size_chart={unit:'cm',rows:[],...chart,asset_id:chartAsset.value}
  }
  const originalKey=state.selected_key
  const submitted=JSON.stringify(draft.value)
  const result = saveProductDraft(plainIpcValue(state), rules)
  if (!result.ok) {
    productErrors.value = result.errors
    productWarnings.value = result.warnings
    productMessage.value = ''
    return false
  }
  productErrors.value = []
  productWarnings.value = result.warnings
  productMessage.value = ''
  remoteSyncing.value = true
  const reply = await saveRemoteProduct(result.product).catch(() => ({ok:false, error:'offline'} as const))
  remoteSyncing.value = false
  if (!reply.ok) {
    if (!disposed && state.selected_key === originalKey && activeTab.value === submittedTab) {
      productMessage.value = productSaveError(('code' in reply && reply.code) || reply.error)
    }
    return false
  }
  if(disposed)return true
  const remote = reply.value
  const index=state.products.findIndex(p=>p.id===remote.id)
  if(index<0)state.products.push(remote)
  else state.products[index]={...remote,templates:state.products[index].templates,frozen_templates:state.products[index].frozen_templates}
  const local=state.product_drafts[originalKey]
  const changed=JSON.stringify(local)!==submitted
  if(originalKey!==remote.id)delete state.product_drafts[originalKey]
  state.product_drafts[remote.id]=changed?local:draftFromProduct(remote)
  if(state.selected_key===originalKey)state.selected_key=remote.id
  if(state.selected_key!==remote.id)return true
  const current=state.product_drafts[remote.id]
  if(current&&Array.isArray(remote.attributes.product_materials))current.attributes.product_materials=remote.attributes.product_materials
  if(current&&Array.isArray(remote.attributes.print_region_schemes))current.attributes.print_region_schemes=remote.attributes.print_region_schemes
  if (disposed || state.selected_key !== remote.id || activeTab.value !== submittedTab) return true
  productMessage.value = changed?'已保存提交版本，后续修改尚未保存':`已保存到服务器：${remote.style_code} · ${remote.name}${configNote ? '。' + configNote : ''}`
  return true
}
function cancelProduct(): void {
  const wasNew = isNew.value
  if(productRecord.value?.conflict){
    if(!window.confirm('放弃本机未保存的修改并载入服务器版本？'))return
    delete productRecord.value.conflict
  }
  resetProductDraft(state)
  productErrors.value = []
  productWarnings.value = []
  productMessage.value = wasNew ? '已清空新建商品草稿。' : '已恢复为上次保存的商品内容。'
}

function slotErrors(slotIndex: number): CatalogFieldError[] {
  const root = `slots[${slotIndex}]`
  return templateErrors.value.filter(error =>
    error.field === root
    || (error.field.startsWith(`${root}.`) && !error.field.startsWith(`${root}.regions`)),
  )
}
function regionErrors(slotIndex: number, regionIndex: number): CatalogFieldError[] {
  const root = `slots[${slotIndex}].regions[${regionIndex}]`
  return templateErrors.value.filter(error => error.field === root || error.field.startsWith(`${root}.`))
}
function topTemplateErrors(): CatalogFieldError[] {
  return templateErrors.value.filter(error => !error.field.startsWith('slots['))
}
function openTemplate(setKey: string | null): void {
  const product = productRecord.value
  if (!product) return
  const result = openTemplateEditor(state, rules, product.id, setKey)
  if (result.ok) normalizeTemplateDraft(result.draft)
  templateErrors.value = result.ok ? [] : result.errors
  templateMessage.value = ''
  canReloadTemplate.value = false
}
function templatePayload(template: CatalogTemplate) {
  return plainIpcValue({
    set_key: template.set_key,
    name: template.name,
    layout_schema: 1,
    slots: template.slots.map(slot => ({
      slot_key: slot.slot_key,
      kind: slot.kind,
      ...(slot.color_code ? {color_code: slot.color_code} : {}),
      base_asset_id: slot.base_asset_id,
      sort_no: slot.sort_no,
      regions: slot.regions,
    })),
  })
}

function prepareTemplateDraftForSave(product: ProductRecord | null | undefined, editor: TemplateDraft | null): CatalogFieldError[] {
  if (!editor) return []
  normalizeTemplateDraft(editor)
  const precheckErrors: CatalogFieldError[] = []
  editor.slots.forEach((slot, index) => {
    slot.sort_no = index
    // 兼容新增模板套系时默认槽位仅替换了真实素材、但未展开高级可印区编辑器的场景；优先继承素材绑定的可印区域方案。
    if (slot.kind !== 'detail' && slot.regions.length === 0 && slot.base_asset_id && !isLocalBaseAsset(slot.base_asset_id)) {
      const schemeRegions = resolveMaterialRegions(materialForAsset(slot.base_asset_id), printRegionSchemes.value)
      slot.regions = schemeRegions.length ? schemeRegions : [{side: 'front', placement: {...DEFAULT_REGION_PLACEMENT}}]
    }
    if (product && !product.id.startsWith('local-') && isLocalBaseAsset(slot.base_asset_id)) {
      precheckErrors.push({
        field: `slots[${index}].base_asset_id`,
        code: 'PLACEHOLDER_BASE_ASSET',
        message: `第 ${index + 1} 张槽位仍使用本地占位图，请先更换为已上传素材或移除该槽位。`,
      })
    }
  })
  return precheckErrors
}

async function saveTemplate(mode: 'save' | 'save_as_new'): Promise<void> {
  if (templateSaving.value) return
  const product = productRecord.value
  templateSaving.value = true
  templateErrors.value = []
  templateMessage.value = '正在保存模板…'
  try {
    // Vue reactive 代理不能直接交给 structuredClone，统一使用 plainIpcValue 生成普通快照。
    const beforeTemplates = product ? plainIpcValue(product.templates) : []
    const beforeFrozen = product ? plainIpcValue(product.frozen_templates) : {}
    const beforeTemplateDrafts = plainIpcValue(state.template_drafts)
    const beforeActiveTemplateKey = state.active_template_key

    const precheckErrors = prepareTemplateDraftForSave(product, activeDraft.value)
    if (precheckErrors.length) {
      templateErrors.value = precheckErrors
      templateMessage.value = ''
      canReloadTemplate.value = false
      return
    }

    const result = saveTemplateDraft(state, rules, {mode})
    if (!result.ok) {
      templateErrors.value = result.errors
      templateMessage.value = ''
      canReloadTemplate.value = result.action === 'reload'
      return
    }
    if (!product) {
      templateMessage.value = ''
      return
    }
    let remoteReply
    try {
      remoteReply = result.action === 'created'
        ? await window.pod.catalog('createTemplate', {style_id: product.id, ...templatePayload(result.template)})
        : await window.pod.catalog('saveTemplate', {id: result.template.id, ...templatePayload(result.template)})
    } catch (error) {
      const detail = error instanceof Error && error.message ? error.message : '服务器请求未完成'
      remoteReply = {ok: false, error: detail}
    }
    if (!remoteReply.ok) {
      product.templates = beforeTemplates
      product.frozen_templates = beforeFrozen
      state.template_drafts = beforeTemplateDrafts
      state.active_template_key = beforeActiveTemplateKey
      const failure = remoteReply as unknown as {detail?: string; error?: string; code?: string}
      const reason = failure.detail || failure.error || failure.code || ''
      templateErrors.value = [{
        field: 'template',
        code: 'REMOTE_SAVE_FAILED',
        message: reason
          ? `模板保存失败（${reason}），已保留当前编辑内容，请核对后重试。`
          : '模板已通过本地校验，但服务器保存失败或连接超时，已保留当前编辑内容，请检查连接后重试。',
      }]
      templateMessage.value = ''
      return
    }
    const setKey = result.template.set_key
    let reloaded = false
    try {
      reloaded = await loadRemoteTemplates(product)
    } catch (_error) {
      reloaded = false
    }
    if (!reloaded) {
      templateErrors.value = [{field: 'template', code: 'REMOTE_RELOAD_FAILED', message: '模板已提交，但服务器最新版本暂时无法回读。'}]
      templateMessage.value = '模板已提交，正在等待服务器同步。'
      return
    }
    closeTemplateEditor(state, true)
    openTemplate(setKey)
    templateErrors.value = []
    canReloadTemplate.value = false
    templateMessage.value = result.action === 'created'
      ? `已保存模板套系 ${result.template.set_key}`
      : result.action === 'create_version'
        ? '已保存为新的模板配置，当前页面已切换到最新配置'
        : '已保存模板修改，当前页面已更新为最新配置'
  } catch (error) {
    const detail = error instanceof Error && error.message ? error.message : '未知错误'
    templateErrors.value = [{field: 'template', code: 'SAVE_EXCEPTION', message: `保存模板时发生异常：${detail}`}]
    templateMessage.value = ''
  } finally {
    templateSaving.value = false
  }
}
function cancelTemplate(): void {
  closeTemplateEditor(state, true)
  templateErrors.value = []
  templateMessage.value = ''
  canReloadTemplate.value = false
}
function reloadTemplate(): void {
  const product = productRecord.value
  if (!product) return
  if (!window.confirm('重新加载将替换这套模板在本机未保存的修改，确定继续吗？')) return
  const result = reloadTemplateDraft(state, rules, product.id)
  if (!result.ok) {
    templateErrors.value = result.errors
    return
  }
  normalizeTemplateDraft(result.draft)
  templateErrors.value = []
  templateMessage.value = '已重新加载最新模板版本，请确认后再保存。'
  canReloadTemplate.value = false
}
async function freezeTemplate(setKey: string): Promise<void> {
  const product = productRecord.value
  if (!product) return
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, setKey)
  if (!latest) return
  const remoteReply = await window.pod.catalog('freezeTemplate', {id: latest.id})
  if (!remoteReply.ok) {
    templateErrors.value = [{field: 'template', code: 'REMOTE_FREEZE_FAILED', message: '服务器冻结失败，请重试。'}]
    return
  }
  const result = freezeTemplateVersion(state, rules, product.id, setKey)
  if (!result.ok) {
    templateErrors.value = result.errors
    return
  }
  await loadRemoteTemplates(product)
  templateErrors.value = []
  templateMessage.value = `已冻结模板套系 ${setKey} 的当前配置`
}
async function unfreezeTemplate(setKey: string): Promise<void> {
  const product = productRecord.value
  if (!product) return
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, setKey)
  if (!latest) return
  const remoteReply = await window.pod.catalog('unfreezeTemplate', {id: latest.id})
  if (!remoteReply.ok) {
    templateErrors.value = [{field: 'template', code: 'REMOTE_UNFREEZE_FAILED', message: '服务器解除冻结失败，请重试。'}]
    return
  }
  if (!await loadRemoteTemplates(product)) {
    templateErrors.value = [{field: 'template', code: 'REMOTE_RELOAD_FAILED', message: '已解除冻结，但服务器模板状态暂时无法回读。'}]
    return
  }
  templateErrors.value = []
  templateMessage.value = `已解除模板套系 ${setKey} 当前版本的冻结`
}
async function ensureIndependentProductMaterials(): Promise<boolean> {
  if (Array.isArray(draft.value.attributes.product_materials)) return true
  // 历史商品可能只有模板槽位。先把槽位引用升级为独立素材登记，再允许删除模板。
  const materials = productMaterials.value.map((item, index) => ({...item, sort_no: index}))
  draft.value.attributes.product_materials = materials
  return saveProduct()
}
async function deleteTemplate(setKey: string): Promise<void> {
  const product = productRecord.value
  if (!product) return
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, setKey)
  if (!latest) return
  if (!window.confirm(`确定删除模板套系“${setKey}”吗？只删除模板，商品素材和历史发布稿会保留。`)) return
  if (!await ensureIndependentProductMaterials()) {
    templateErrors.value = [{field: 'template', code: 'MATERIAL_DETACH_FAILED', message: '模板删除已停止：商品素材独立登记保存失败，请修复商品字段或服务器连接后重试。'}]
    return
  }
  const remoteReply = await window.pod.catalog('archiveTemplate', {id: latest.id})
  if (!remoteReply.ok) {
    templateErrors.value = [{field: 'template', code: 'REMOTE_DELETE_FAILED', message: '删除模板失败，请重试。'}]
    return
  }
  if (activeDraft.value?.set_key === setKey) closeTemplateEditor(state, true)
  await loadRemoteTemplates(productRecord.value || product)
  templateErrors.value = []
  templateMessage.value = `已删除模板套系 ${setKey}`
}
function setSlotColor(slotIndex: number, event: Event): void {
  const editor = activeDraft.value
  if (!editor) return
  const value = inputValue(event)
  if (value) editor.slots[slotIndex].color_code = value
  else delete editor.slots[slotIndex].color_code
}
function setPrintWidth(slotIndex: number, regionIndex: number, event: Event): void {
  const editor = activeDraft.value
  if (!editor) return
  const raw = inputValue(event)
  const placement = editor.slots[slotIndex].regions[regionIndex].placement
  if (raw === '') delete placement.print_width_mm
  else placement.print_width_mm = Number(raw)
}
function toggleRequiredSide(side: 'front' | 'back', checked: boolean): void {
  const editor = activeDraft.value
  if (!editor) return
  if (checked) {
    if (!editor.required_sides.includes(side)) editor.required_sides.push(side)
  } else {
    editor.required_sides = editor.required_sides.filter(item => item !== side)
  }
}
function addSlot(): void {
  if (activeDraft.value) addTemplateSlot(activeDraft.value)
}
function removeSlot(index: number): void {
  if (activeDraft.value) removeTemplateSlot(activeDraft.value, index)
}
function copyRegionsToSimilarSlots(index: number): void {
  const editor = activeDraft.value
  const source = editor?.slots[index]
  if (!editor || !source || !source.regions.length) {
    templateMessage.value = '当前槽位还没有可复制的可印区。'
    return
  }
  const targets = editor.slots.filter((slot, slotIndex) => slotIndex !== index && slot.kind === source.kind)
  if (!targets.length) {
    templateMessage.value = '没有找到用途相同的其他底图槽位。'
    return
  }
  if (!window.confirm(`将 ${source.regions.length} 个可印区复制到 ${targets.length} 个同用途底图槽位吗？`)) return
  for (const target of targets) target.regions = cloneSchemeRegions(source.regions)
  templateMessage.value = `已复制可印区到 ${targets.length} 个相似底图槽位，请逐个核对衣服版型。`
}
function moveSlot(index: number, direction: -1 | 1): void {
  const editor = activeDraft.value
  if (!editor) return
  const target = index + direction
  if (target < 0 || target >= editor.slots.length) return
  const current = editor.slots[index]
  editor.slots[index] = editor.slots[target]
  editor.slots[target] = current
  editor.slots.forEach((slot, slotIndex) => { slot.sort_no = slotIndex })
}

function promote(index:number){
  const position=slotPosition('main',index)
  for(let n=position-1;n>0;n--)moveSlotWithinKind(slotsForKind('main')[n].index,-1)
}
function moveSlotWithinKind(index: number, direction: -1 | 1): void {
  const editor = activeDraft.value
  const slot = editor?.slots[index]
  if (!editor || !slot) return
  const indexes = editor.slots.map((item, itemIndex) => item.kind === slot.kind ? itemIndex : -1).filter(itemIndex => itemIndex >= 0)
  const position = indexes.indexOf(index)
  const target = indexes[position + direction]
  if (position < 0 || target === undefined) return
  const current = editor.slots[index]
  editor.slots[index] = editor.slots[target]
  editor.slots[target] = current
  editor.slots.forEach((item, itemIndex) => { item.sort_no = itemIndex })
}
function addRegion(slotIndex: number): void {
  if (activeDraft.value) addTemplateRegion(activeDraft.value, slotIndex)
}
function removeRegion(slotIndex: number, regionIndex: number): void {
  if (activeDraft.value) removeTemplateRegion(activeDraft.value, slotIndex, regionIndex)
}
function shadowItem(assetId: string) {
  return LOCAL_BASE_ASSETS.find(asset => asset.id === assetId)
}
function isLocalBaseAsset(assetId: string): boolean {
  return LOCAL_BASE_ASSETS.some(asset => asset.id === assetId)
}
function placementStyle(placement: unknown) {
  const value = placement && typeof placement === 'object' ? placement as Record<string, unknown> : {}
  const x = Math.max(0, Math.min(1, finiteOr(value.x, DEFAULT_REGION_PLACEMENT.x)))
  const y = Math.max(0, Math.min(1, finiteOr(value.y, DEFAULT_REGION_PLACEMENT.y)))
  const width = Math.max(0, Math.min(1, finiteOr(value.width, DEFAULT_REGION_PLACEMENT.width)))
  const height = Math.max(0, Math.min(1, finiteOr(value.height, DEFAULT_REGION_PLACEMENT.height)))
  const rotation = finiteOr(value.rotation_deg, DEFAULT_REGION_PLACEMENT.rotation_deg)
  return {
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${width * 100}%`,
    height: `${height * 100}%`,
    transform: `rotate(${rotation}deg)`,
  }
}
function clampUnit(value: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, value))
}
function startRegionPointer(slotIndex: number, regionIndex: number, event: PointerEvent, handle: RegionHandle): void {
  const editor = activeDraft.value
  const canvas = (event.currentTarget as HTMLElement)?.closest('.preview-canvas') as HTMLElement | null
  const region = editor?.slots[slotIndex]?.regions[regionIndex]
  if (!editor || !canvas || !region) return
  const rect = canvas.getBoundingClientRect()
  const placement = region.placement
  regionDrag.value = {
    slotIndex, regionIndex, handle, startX: event.clientX, startY: event.clientY,
    canvasWidth: rect.width, canvasHeight: rect.height,
    initial: {x: finiteOr(placement.x, 0.1), y: finiteOr(placement.y, 0.1), width: finiteOr(placement.width, 0.8), height: finiteOr(placement.height, 0.8)},
  }
  event.preventDefault()
  event.stopPropagation()
  window.addEventListener('pointermove', moveRegionPointer)
  window.addEventListener('pointerup', endRegionPointer, {once: true})
}
function moveRegionPointer(event: PointerEvent): void {
  const drag = regionDrag.value
  const editor = activeDraft.value
  const region = drag && editor?.slots[drag.slotIndex]?.regions[drag.regionIndex]
  if (!drag || !region) return
  const dx = (event.clientX - drag.startX) / drag.canvasWidth
  const dy = (event.clientY - drag.startY) / drag.canvasHeight
  const minSize = 0.02
  let {x, y, width, height} = drag.initial
  if (drag.handle === 'move') {
    x = clampUnit(x + dx, 0, 1 - width)
    y = clampUnit(y + dy, 0, 1 - height)
  } else {
    if (drag.handle.includes('w')) {
      const nextX = clampUnit(x + dx, 0, x + width - minSize)
      width += x - nextX
      x = nextX
    }
    if (drag.handle.includes('e')) width = clampUnit(width + dx, minSize, 1 - x)
    if (drag.handle.includes('n')) {
      const nextY = clampUnit(y + dy, 0, y + height - minSize)
      height += y - nextY
      y = nextY
    }
    if (drag.handle.includes('s')) height = clampUnit(height + dy, minSize, 1 - y)
  }
  Object.assign(region.placement, {x, y, width, height})
}
function endRegionPointer(): void {
  window.removeEventListener('pointermove', moveRegionPointer)
  regionDrag.value = null
}
function regionOnSide(editor: TemplateDraft, slotIndex: number, side: 'front' | 'back') {
  return regionFrames(editor.slots[slotIndex].regions)
    .filter(item => item.region.side === side)
}
function variantDraftSummary(): string {
  const row = previewVariant.value
  if (!row) return '尚未填写颜色尺码组合'
  return `${draft.value.variants.length} 个组合`
}
</script>

<template>
  <section class="catalog">
    <div class="catalog-toolbar">
      <div class="catalog-title">
        <h2><PackageOpen/>商品库</h2>
        <small>{{ remoteSyncing ? '正在同步服务器商品库…' : '服务器商品库 · 本地草稿自动保留' }} · {{ props.profile.username }}</small>
      </div>
      <div class="catalog-toolbar-actions">
        <input ref="importInput" class="visually-hidden" type="file" accept=".xlsx" aria-label="选择产品信息 Excel" @change="importProductWorkbook" />
        <button type="button" :disabled="importing" @click="openProductImport"><Upload/>{{ importing ? '导入中…' : '导入产品信息.xlsx' }}</button>
        <button class="primary" type="button" @click="newProduct"><PackagePlus/>新建商品</button>
      </div>
    </div>

    <p v-if="notice" class="notice" role="alert"><X/>{{ notice }}</p>
    <p v-if="remoteError" class="notice" role="alert"><X/>{{ remoteError }}</p>

    <div class="catalog-layout">
      <aside class="product-side" aria-label="商品列表">
        <button
          type="button"
          class="product-item new-item"
          :aria-pressed="isNew"
          @click="chooseProduct('new')"
        >
          <span class="item-icon"><PackagePlus/></span>
          <span class="item-copy">
            <strong>新建商品草稿</strong>
            <small>{{ state.product_drafts.new ? '填写基础资料与规格' : '点击新建' }}</small>
          </span>
        </button>
        <input type="search" v-model="styleSearch" aria-label="搜索商品" placeholder="搜索款号或名称">
        <div v-if="!products.length" class="empty small-empty">
          <PackageOpen :size="34"/>
          <span>暂无已保存商品</span>
          <small>填写右侧表单并保存后，商品会显示在这里</small>
        </div>
        <div
          v-for="item in products.filter(p=>(p.style_code+p.name).toLowerCase().includes(styleSearch.trim().toLowerCase()))"
          :key="item.id"
          class="product-row"
        >
          <button
            type="button"
            class="product-item"
            :aria-pressed="state.selected_key===item.id"
            @click="chooseProduct(item.id)"
          >
            <span class="item-icon"><PackageOpen/></span>
            <span class="item-copy">
              <strong>{{ item.style_code }} · {{ item.name }}</strong>
              <small>{{item.templates.length?'可组合 · '+item.templates.length+' 个模板套系':'待配模板'}} · {{record(item.attributes.miaoshou_metadata).path||'待配类目'}}</small>
            </span>
          </button>
          <div class="product-actions">
            <button type="button" class="icon-button" title="商品操作" aria-label="打开商品操作菜单" :aria-expanded="productActionMenuId===item.id" @click.stop="toggleProductActionMenu(item.id)"><MoreHorizontal :size="18"/></button>
            <div v-if="productActionMenuId===item.id" class="product-action-menu" role="menu">
              <button type="button" role="menuitem" @click.stop="openCopyDialog(item)"><Copy :size="15"/>复制为新商品</button>
            </div>
          </div>
        </div>
      </aside>

      <div class="catalog-main">
        <div class="tabs" role="tablist" aria-label="商品区域">
          <button type="button" :aria-pressed="!shopTab&&activeTab==='product'" @click="switchTab('product')"><PackageOpen/>商品资料</button>
          <button
            type="button"
            :aria-pressed="!shopTab&&activeTab==='template'"
            :disabled="!productRecord"
            :title="!productRecord ? '请先保存商品' : '维护本商品图片、可印区和展示模板'"
            @click="switchTab('template')"
          ><Layers/>图片与模板</button>
          <button :disabled="!productRecord" :aria-pressed="shopTab" @click="shopTab=true"><Copy/>刊登配置</button>
        </div>

        <ShopProducts v-if="shopTab&&productRecord" ref="shopEditor" :key="productRecord.id" :product="productRecord" :categories="miaoshouCategoryOptions" :loading="miaoshouCategoryTreeBusy" @reload="loadMiaoshouCategoryTree(true)"/>
        <template v-else-if="activeTab==='product'">
          <div class="editor-head">
            <h2>{{ isNew ? '新建商品' : `编辑商品 · ${draft.style_code || '未命名'}` }}</h2>
            <div class="editor-head-meta">
              <button v-if="productRecord" type="button" class="secondary" :disabled="remoteSyncing" @click="openCopyDialog()"><Copy :size="15"/>复制为新商品</button>
              <small v-if="productRecord">草稿已自动保存在当前会话；上次保存 {{ productRecord.updated_at.slice(0,19).replace('T',' ') }}</small>
              <small v-else>新草稿会先本地校验，再尝试写入服务器商品库</small>
            </div>
          </div>

          <form class="product-form" novalidate @submit.prevent="saveProduct">
            <fieldset class="form-block basic-fields">
              <legend>基础资料</legend>
              <div class="form-grid">
                <label>
                  <span>款号 <b>*</b></span>
                  <input v-model="draft.style_code" placeholder="例如 DS01" aria-label="款号" />
                  <small v-for="(error, index) in errorList('style_code')" :key="`style-code-${index}`" class="field-error">{{ error.message }}</small>
                </label>
                <label>
                  <span>商品名称 <b>*</b></span>
                  <input v-model="draft.name" placeholder="例如 儿童短袖" aria-label="商品名称" />
                  <small v-for="(error, index) in errorList('name')" :key="`name-${index}`" class="field-error">{{ error.message }}</small>
                </label>
                <label><span>货源价 · CNY（入箱）<b>*</b></span><input v-model.trim="costCNY" inputmode="decimal" required aria-label="货源价 CNY" /></label>
                <label><span>货源价 · THB（参考）</span>
                  <input v-if="draft.logistics.originCurrency==='THB'" v-model.trim="draft.logistics.originPrice" inputmode="decimal" aria-label="货源价 THB" />
                  <input v-else v-model.trim="draft.logistics.originPriceTHB" inputmode="decimal" aria-label="货源价 THB" placeholder="选填" />
                </label>
                <label v-if="draft.currency==='THB'"><span>税前售价 · CNY（参考）</span><input v-model.trim="draft.logistics.priceCNY" inputmode="decimal" aria-label="税前售价 CNY" placeholder="选填" /></label>
                <label>
                  <span>税前售价 · {{draft.currency}} {{draft.currency==='CNY'?'（参考）':'（入箱）'}}<b>*</b></span>
                  <input v-model.trim="draft.price" inputmode="decimal" :aria-label="'税前售价 '+draft.currency" />
                  <small v-for="(error, index) in errorList('price')" :key="`price-${index}`" class="field-error">{{ error.message }}</small>
                  <small v-for="(error, index) in errorList('currency')" :key="`currency-${index}`" class="field-error">{{ error.message }}</small>
                </label>
                <label v-if="draft.currency!=='THB'"><span>税前售价 · THB（入箱）</span><input v-model.trim="draft.logistics.priceTHB" inputmode="decimal" aria-label="税前售价 THB" placeholder="例如 88，可在发布稿补填" /></label>
              </div>
              <div class="form-grid package-fields">
                <label>
                  <span>包裹实重（克） <b>*</b></span>
                  <input v-model.number="draft.weight_g" type="number" min="1" max="100000" step="1" aria-label="克重" />
                  <small v-for="(error, index) in errorList('weight_g')" :key="`weight-${index}`" class="field-error">{{ error.message }}</small>
                </label>
                <label v-for="(title,k) in packageFields" :key="k"><span>包装{{title}}（cm）</span><input type="number" min="1" max="1000" step="0.1" v-model="draft.logistics[k]" /></label>
              </div>
            </fieldset>

            <fieldset class="form-block">
              <legend>生产资料</legend>
              <div class="form-grid attributes-grid">
                <label v-for="field in LOCAL_FIELD_SPEC.fields" :key="field.key">
                  <span>{{ field.label }} <b v-if="field.required">*</b> <small v-if="field.unit">{{ field.unit }}</small></span>
                  <template v-if="field.type==='text'">
                    <input :value="attributeText(field.key)" :aria-label="field.label" @input="setAttributeText(field.key, inputValue($event))" />
                  </template>
                  <template v-else-if="field.type==='decimal'">
                    <input :value="attributeText(field.key)" inputmode="decimal" :aria-label="field.label" @input="setAttributeText(field.key, inputValue($event))" />
                  </template>
                  <template v-else-if="field.type==='integer'">
                    <input :value="attributeInteger(field.key)" type="number" step="1" :aria-label="field.label" @input="setAttributeInteger(field.key, inputValue($event))" />
                  </template>
                  <template v-else-if="field.type==='option'">
                    <select :value="attributeText(field.key)" :aria-label="field.label" @change="setAttributeText(field.key, inputValue($event))">
                      <option value="">未选择</option>
                      <option v-for="option in field.options" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                  </template>
                  <template v-else-if="field.type==='multi_option'">
                    <span class="checks">
                      <label v-for="option in field.options" :key="option.value" class="check">
                        <input
                          type="checkbox"
                          :checked="attributeMultiHas(field.key, option.value)"
                          @change="toggleAttributeMulti(field.key, option.value, eventChecked($event))"
                        />{{ option.label }}
                      </label>
                    </span>
                  </template>
                  <template v-else-if="field.type==='boolean'">
                    <label class="check"><input type="checkbox" :checked="attributeBool(field.key)" @change="setAttributeBool(field.key, eventChecked($event))"/>是</label>
                  </template>
                  <small v-for="(error, index) in attributeErrors(field.key)" :key="`${field.key}-${index}`" class="field-error">{{ error.message }}</small>
                </label>
              </div>
            </fieldset>

            <fieldset class="form-block">
              <legend>颜色尺码组合 <small>{{ variantDraftSummary() }} · 在售 {{selectCount}} 组</small></legend>
              <div class="measure"><label>颜色编码与名称<input v-model="bulkColors" placeholder="black:黑色, white:白色"></label><label>尺码<input v-model="bulkSizes" placeholder="100,110,120"></label>
                <button type="button" :disabled="!missing.length" @click="addMissing">添加 {{missing.length}} 组</button><small v-if="additions.length">已有 {{additions.length-missing.length}} 组</small></div>
              <div class="sales-matrix" v-if="salesOptions.length && sizes.length"><table>
                <thead><tr><th>颜色</th><th v-for="size in sizes" :key="size"><input type="checkbox" :aria-label="size+' 整列'" :checked="!exclusions.some(k=>k.endsWith('+'+size))" @change="setRange('',size,eventChecked($event))"> {{size}}</th><th>光板原款</th></tr></thead>
                <tbody><tr v-for="color in salesOptions" :key="color"><th scope="row">
                  <div class="color-cell" :class="{invalid:invalidDetailColors.includes(color)}">
                    <input type="checkbox" :aria-label="color+' 整行'" :checked="!exclusions.some(k=>k.startsWith(color+'+'))" @change="setRange(color,'',eventChecked($event))">
                    <span :title="color">{{color}}</span>
                    <button type="button" class="color-pencil" :disabled="remoteSyncing" :aria-label="'编辑颜色 '+color" :title="invalidDetailColors.includes(color)?'修改含空格的颜色编码':'编辑颜色编码与名称'" @click="openColorEditor(color)"><Pencil :size="14"/></button>
                    <small v-if="colorLabels.get(color)!==color" :title="colorLabels.get(color)">{{colorLabels.get(color)}}</small>
                  </div>
                </th>
                  <td v-for="size in sizes" :key="size"><input v-if="draft.variants.some(v=>v.color_code===color&&v.size_code===size)" type="checkbox" :aria-label="color+' '+size" :checked="!exclusions.includes(color+'+'+size)" @change="setRange(color,size,($event.target as HTMLInputElement).checked)" /></td>
                  <td><input type="checkbox" :aria-label="color+' 光板原款'" v-model="draft.attributes.plain_colors" :value="color" @change="addPlain(color)"></td>
                </tr></tbody>
              </table></div>
              <section v-for="color in plainColors" :key="color" class="plain-row">
                <strong>{{color}} · 光板原款</strong>
                <label v-for="v in draft.variants.filter(v=>v.color_code===color)" :key="v.size_code"><input type="checkbox" v-model="plainOptions[color].sizes" :value="v.size_code">{{v.size_code}}</label>
                <label>独立售价 {{draft.currency}}<input inputmode="decimal" v-model.trim="plainOptions[color].price"></label>
                <label>独立库存<input type="number" min="0" max="99999999" v-model.number="plainOptions[color].stock"></label>
                <label>原样选色图<select v-model="plainOptions[color].image"><option value="">请选择</option><option v-for="m in productMaterials.filter(m=>m.processing==='original'&&m.color_code===color)" :key="m.asset_id" :value="m.asset_id">{{displayFileName(m.file_name)}}</option></select></label>
                <small>履约码待确认，仅保存选项，不混入印花 SKU。</small>
              </section>
              <div v-if="invalidDetailColors.length" class="error-summary" role="status">生产色码包含空格：{{invalidDetailColors.join('、')}}。<button type="button" @click="openColorEditor(invalidDetailColors[0])">修改颜色编码</button></div>
              <details><summary>维护生产编码与组合</summary>
              <div v-for="(row, index) in draft.variants" :key="index" class="variant-row">
                <label>
                  <span>颜色编码</span>
                  <input v-model="row.color_code" :aria-label="`第 ${index + 1} 个组合颜色编码`" placeholder="black" />
                  <small v-for="(error, n) in errorList(`variants[${index}].color_code`)" :key="n" class="field-error">{{ error.message }}</small>
                </label>
                <label>
                  <span>颜色名称</span>
                  <input v-model="row.color_label" :aria-label="`第 ${index + 1} 个组合颜色名称`" placeholder="黑色" />
                  <small v-for="(error, n) in errorList(`variants[${index}].color_label`)" :key="n" class="field-error">{{ error.message }}</small>
                </label>
                <label>
                  <span>尺码编码</span>
                  <input v-model="row.size_code" :aria-label="`第 ${index + 1} 个组合尺码编码`" placeholder="100" />
                  <small v-for="(error, n) in errorList(`variants[${index}].size_code`)" :key="n" class="field-error">{{ error.message }}</small>
                </label>
                <label>
                  <span>尺码名称</span>
                  <input v-model="row.size_label" :aria-label="`第 ${index + 1} 个组合尺码名称`" placeholder="100 码" />
                  <small v-for="(error, n) in errorList(`variants[${index}].size_label`)" :key="n" class="field-error">{{ error.message }}</small>
                </label>
                <div class="variant-side">
                  <code class="garment-code">{{ rowCode(index) }}</code>
                  <small v-if="row.merchant_sku" class="merchant-sku">基础 SKU：{{ row.merchant_sku }}</small>
                  <button type="button" class="icon-button" title="移除组合" aria-label="移除组合" @click="removeVariantRow(draft, index)"><Trash2/></button>
                </div>
                <small v-for="(error, n) in variantRowError(index)" :key="`row-${n}`" class="field-error row-error">{{ error.message }}</small>
              </div>
              <div class="inline-actions">
                <button type="button" @click="addVariantRow(draft)"><Plus/>添加组合</button>
                <small v-if="draft.variants.length===0" class="field-error">至少显式选择一个有效组合</small>
                <small v-for="(error, n) in variantGeneralErrors()" :key="`vg-${n}`" class="field-error">{{ error.message }}</small>
              </div>
              </details>
            </fieldset>

            <details class="product-section" :open="chartOpen" @toggle="chartOpen=($event.target as HTMLDetailsElement).open">
              <summary><Ruler/>尺码表<small>{{chartRows.length}} 个尺码 · {{chartAsset?'已选择尺码图':'未选择尺码图'}}</small><ChevronDown/></summary>
              <fieldset class="form-block"><legend>尺码表 · cm</legend>
                <div class="inline-actions"><button type="button" @click="includeSizes"><Plus/>补齐商品尺码</button><button type="button" @click="chartRows.push({size:'',chest:'',length:''})"><Plus/>新增尺码</button></div>
                <small v-if="chartRows.some(r=>!r.length||!r.chest)||sizes.some(s=>!chartRows.some(r=>r.size===s))">尚有尺码或测量值未填写</small>
                <div v-for="(row,i) in chartRows" :key="i" class="measure">
                  <label>尺码<input v-model="row.size"></label><label>{{draft.name.includes('裤')?'腰围':'胸围'}}<input v-model="row.chest"></label><label>{{draft.name.includes('裤')?'裤长':'衣长'}}<input v-model="row.length"></label>
                  <button type="button" title="移除测量行" @click="chartRows.splice(i,1)"><Trash2/></button>
                </div>
              </fieldset>
              <fieldset class="form-block"><legend>尺码图素材</legend><button v-if="chartAsset" type="button" @click="chartAsset=''">取消选择</button><div class="material-picker"><label v-for="asset in productMaterials.filter(item=>item.kind==='size')" :key="asset.asset_id" class="material-choice"><input type="radio" v-model="chartAsset" :value="asset.asset_id"><AssetPreview :id="asset.asset_id" :alt="asset.file_name" /><span>{{asset.file_name}}</span></label><small v-if="!productMaterials.some(item=>item.kind==='size')">暂无尺码图，请先到“图片与模板”上传。</small></div></fieldset>
            </details>
            <TkPublish ref="tkEditor" :key="draftGeneration" embedded :draft="draft" :busy="remoteSyncing" :categories="miaoshouCategoryOptions"
              :stale-tree="staleTree" :tree-busy="miaoshouCategoryTreeBusy" :tree-error="miaoshouCategoryTreeError"
              @reload="loadMiaoshouCategoryTree(true)">
              <template #before-pricing>
                <details class="product-section" :open="detailOpen" @toggle="detailOpen=($event.target as HTMLDetailsElement).open">
                  <summary><FileText/>商品详情<small>{{detailText || '未填写描述'}}</small><ChevronDown/></summary>
                  <DetailEditor ref="detailEditor" embedded :name="draft.name" :materials="productMaterials" :value="record(draft.attributes.product_detail)" :chart="chartAsset" :saving="remoteSyncing" @change="changeDetail"/>
                </details>
              </template>
            </TkPublish>
            <p v-if="productMessage" role="status" :class="isProductSuccessMessage(productMessage) ? 'success' : 'error-summary'"><Check v-if="isProductSuccessMessage(productMessage)"/>{{ productMessage }}</p>
            <div v-if="productErrors.length" class="error-summary" role="alert">
              <strong>保存未完成，请修正以下问题：</strong>
              <span v-for="(error, index) in productErrors" :key="`e-${index}-${error.field}-${error.code}`">{{ error.message }}</span>
            </div>
            <div v-if="productWarnings.length" class="warning-summary">
              <span v-for="(warning, index) in productWarnings" :key="`w-${index}-${warning.field}`">{{ warning.message }}</span>
            </div>
            <div class="form-actions">
              <button type="submit" class="primary" :disabled="remoteSyncing"><Save/>{{remoteSyncing ? '保存中…' : '保存商品'}}</button>
              <button type="button" :disabled="remoteSyncing" @click="cancelProduct"><RotateCcw/>取消编辑</button>
            </div>
          </form>
        </template>

        <template v-else>
          <div class="editor-head">
            <h2><Layers/>图片与模板</h2>
            <small v-if="productRecord">{{ productRecord.style_code }} · {{ productRecord.name }} · {{ templateSets.length }} 套模板</small>
          </div>
          <p v-if="templateMessage" role="status" class="success"><Check/>{{ templateMessage }}</p>
          <div v-if="templateErrors.length" class="error-summary" role="alert">
            <strong>模板操作未完成，请修正以下问题：</strong>
            <span v-for="(error, index) in templateErrors" :key="`te-${index}-${error.field}-${error.code}`">{{ error.message }}</span>
            <button v-if="canReloadTemplate" type="button" @click="reloadTemplate"><RefreshCw/>重新加载最新版本</button>
          </div>

          <div v-if="!productRecord" class="empty">
            <Layers :size="36"/>
            <span>请先保存商品，再维护模板与版本</span>
          </div>
          <template v-else>
            <section class="scheme-library" aria-labelledby="region-schemes-title">
              <div class="scheme-library-head">
                <div>
                  <h3 id="region-schemes-title">可印区域方案</h3>
                  <small>选部位，在一张底图上画框，再勾选同姿势的其他颜色。模板套系会继承这些区域。</small>
                </div>
                <button
                  type="button"
                  class="primary"
                  :disabled="bindableMaterialCount === 0"
                  :title="bindableMaterialCount === 0 ? '请先上传模特图、光板图或详情图素材' : '创建可复用的可印区域方案'"
                  @click="openRegionSchemeDialog(null)"
                >
                  <Plus :size="15" />新建可印区域方案
                </button>
              </div>
              <div v-if="!printRegionSchemes.length" class="scheme-library-empty">
                尚未创建可印区域方案。先选一张模特图或光板图画框，再手动勾选需要绑定的其他底图。
              </div>
              <div v-else class="scheme-strip">
                <article
                  v-for="scheme in printRegionSchemes"
                  :key="scheme.id"
                  class="scheme-card"
                >
                  <div class="scheme-card-thumb">
                    <AssetPreview :id="scheme.sample_asset_id" :alt="scheme.name" />
                    <span
                      v-for="{region, index: rIdx, color} in regionFrames(scheme.regions)"
                      :key="`${scheme.id}-r-${rIdx}`"
                      class="card-region-overlay"
                      :style="miniRegionStyle(region.placement, color)"
                    />
                  </div>
                  <div class="scheme-card-info">
                    <strong :title="scheme.name">{{ scheme.name }}</strong>
                    <small>{{ slotRegionSummary(scheme.regions) }} · 已绑定 {{ schemeBoundCount(scheme.id) }} 张</small>
                    <div class="scheme-card-actions">
                      <button type="button" class="material-card-action" @click="openRegionSchemeDialog(scheme)">
                        <Pencil :size="13" />编辑与批量绑定
                      </button>
                      <button
                        type="button"
                        class="icon-button danger-button"
                        title="删除方案"
                        :aria-label="`删除方案 ${scheme.name}`"
                        @click="deleteRegionScheme(scheme)"
                      >
                        <Trash2 :size="14" />
                      </button>
                    </div>
                  </div>
                </article>
              </div>
            </section>
            <section class="asset-library" aria-labelledby="product-assets-title">
              <div class="asset-library-head">
                <div><h3 id="product-assets-title">本商品素材</h3><small>这款商品可复用的模特图、光板图、尺码图和详情图统一放在这里；模板只负责选图和排序。</small></div>
                <div class="asset-library-actions">
                  <select v-model="materialKind" aria-label="上传素材类型">
                    <option value="model">模特图</option>
                    <option value="blank">光板图</option>
                    <option value="size">尺码图</option>
                    <option value="detail">详情图</option>
                  </select>
                  <select v-model="materialSide" aria-label="上传素材面别">
                    <option value="unknown">未指定面别</option>
                    <option value="front">正面</option>
                    <option value="back">背面</option>
                    <option value="pair">正背同框</option>
                  </select>
                  <input v-model="materialColor" placeholder="颜色编码（可选）" aria-label="上传素材颜色编码" />
                  <button type="button" :disabled="materialUploading" @click="openMaterialImagePicker"><Upload/>{{ materialUploading ? '上传中…' : '上传商品素材' }}</button>
                  <input ref="materialImageInput" class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp,image/tiff,image/svg+xml,image/heic,image/heif" multiple aria-label="选择商品素材" @change="uploadProductMaterials" />
                </div>
                  <div class="asset-save-state" :class="materialSaveState"><span>{{ materialSaveState==='saving' ? '正在自动保存到服务器' : materialSaveState==='pending' ? '等待自动同步' : '已自动保存到服务器' }}</span><span class="badge">{{ materialTotalCount }} 张素材<span v-if="materialPendingCount"> · {{ materialPendingCount }} 张处理中</span></span></div>
                 <p v-if="materialSaveError" class="asset-save-error" role="alert"><X/>{{ materialSaveError }}</p>
              </div>
               <div v-if="productMaterials.length || materialUploads.length" class="asset-library-filter" aria-label="筛选商品素材">
                 <div class="asset-filter-tabs"><button type="button" :aria-pressed="materialFilter==='all'" @click="materialFilter='all'">全部 {{ materialTotalCount }}</button><button type="button" :aria-pressed="materialFilter==='model'" @click="materialFilter='model'">模特图</button><button type="button" :aria-pressed="materialFilter==='blank'" @click="materialFilter='blank'">光板图</button><button type="button" :aria-pressed="materialFilter==='size'" @click="materialFilter='size'">尺码图</button><button type="button" :aria-pressed="materialFilter==='detail'" @click="materialFilter='detail'">详情图</button></div>
                 <input v-model="materialSearch" type="search" placeholder="搜索文件名或颜色" aria-label="搜索商品素材" />
                 <small v-if="filteredProductMaterials.length!==productMaterials.length || visibleMaterialUploads.length!==materialUploads.length">显示 {{ filteredProductMaterials.length + visibleMaterialUploads.length }} 张</small>
              </div>
               <div v-if="!productMaterials.length && !materialUploads.length" class="asset-library-empty">暂无商品素材。先上传模特图、光板图或尺码图，再创建展示模板。</div>
               <div v-else-if="!visibleProductMaterials.length && !visibleMaterialUploads.length" class="asset-library-empty">没有匹配的商品素材，请清空筛选或修改关键词。</div>
              <div v-else class="asset-library-grid">
                 <article v-for="upload in visibleMaterialUploads" :key="upload.key" class="asset-library-card asset-upload-card" :class="{uploaded: upload.state==='uploaded', failed: upload.state==='failed' || upload.state==='save_failed'}">
                   <div class="asset-upload-preview">
                     <AssetPreview v-if="upload.asset" :id="upload.asset.asset_id" :alt="`${materialKindLabel(upload.kind)} ${upload.file_name}`" />
                     <div v-else class="asset-upload-status"><Upload :size="22"/><strong>{{ upload.state==='queued' ? '等待上传' : '上传中…' }}</strong><small>请稍候，完成后会自动显示图片</small></div>
                   </div>
                  <div><strong :title="displayFileName(upload.file_name)">{{ displayFileName(upload.file_name) }}</strong><small>{{ materialKindLabel(upload.kind) }} · {{ upload.color_code || '通用' }} · {{ upload.side === 'front' ? '正面' : upload.side === 'back' ? '背面' : upload.side === 'pair' ? '正背同框' : '未指定面别' }} · {{ upload.state === 'failed' ? `上传失败：${upload.error || '未知错误'}` : upload.state === 'save_failed' ? '图片已上传，等待登记' : upload.state === 'uploaded' ? '已上传' : '正在处理' }}</small></div>
                   <div v-if="upload.asset || upload.state==='failed' || upload.state==='save_failed'" class="asset-library-card-actions">
                     <template v-if="upload.asset">
                       <button type="button" class="material-card-action" :disabled="materialUploading" @click="openMaterialEditor(productMaterials.findIndex(item => item.asset_id===upload.asset?.asset_id))"><Pencil :size="15"/>编辑</button>
                       <button type="button" class="material-card-action danger" :disabled="materialUploading" @click="removeUploadedMaterial(upload.key)"><Trash2 :size="15"/>删除</button>
                     </template>
                     <template v-else>
                       <button type="button" class="material-card-action" :disabled="materialUploading" @click="retryMaterialUpload(upload.key)"><RotateCcw :size="15"/>重试</button>
                       <button type="button" class="material-card-action danger" :disabled="materialUploading" @click="removeMaterialUpload(upload.key)"><Trash2 :size="15"/>移除</button>
                     </template>
                   </div>
                 </article>
                <article v-for="asset in visibleProductMaterials" :key="asset.asset_id" class="asset-library-card">
                  <div class="material-preview-box">
                    <AssetPreview :id="asset.asset_id" :alt="displayFileName(asset.file_name)" />
                    <span
                      v-for="{region, index: rIdx, color} in regionFrames(schemeForMaterial(asset)?.regions || [])"
                      :key="`card-ov-${asset.asset_id}-${rIdx}`"
                      class="card-region-overlay"
                      :style="miniRegionStyle(region.placement, color)"
                    />
                  </div>
                  <div>
                    <strong :title="displayFileName(asset.file_name)">{{ displayFileName(asset.file_name) }}</strong>
                    <small>{{ materialKindLabel(asset.kind) }} · {{ asset.color_code || '通用' }} · {{ asset.side === 'front' ? '正面' : asset.side === 'back' ? '背面' : asset.side === 'pair' ? '正背同框' : '未指定面别' }} · {{ asset.processing === 'original' ? '原样保留' : asset.processing === 'print' ? '需要贴图' : '待确认' }}</small>
                    <button
                      v-if="schemeForMaterial(asset)"
                      type="button"
                      class="scheme-pill bound"
                      :title="`点击编辑方案「${schemeForMaterial(asset)?.name}」或批量绑定`"
                      @click="openRegionSchemeDialog(schemeForMaterial(asset))"
                    >
                      方案：{{ schemeForMaterial(asset)?.name }} · {{ slotRegionSummary(schemeForMaterial(asset)?.regions || []) }}
                    </button>
                  </div>
                  <div class="asset-library-card-actions">
                    <button type="button" class="material-card-action" @click="openMaterialEditor(productMaterials.findIndex(item => item.asset_id===asset.asset_id))"><Pencil :size="15"/>编辑</button>
                    <button type="button" class="material-card-action danger" @click="removeMaterial(productMaterials.findIndex(item => item.asset_id===asset.asset_id))"><Trash2 :size="15"/>删除</button>
                  </div>
                </article>
              </div>
              <div v-if="filteredProductMaterials.length" class="material-pagination" aria-label="商品素材分页">
                <button type="button" :disabled="currentMaterialPage<=1" @click="materialPage = currentMaterialPage - 1">上一页</button>
                <span>第 {{ currentMaterialPage }} / {{ materialPageCount }} 页 · {{ filteredProductMaterials.length }} 张</span>
                <button type="button" :disabled="currentMaterialPage>=materialPageCount" @click="materialPage = currentMaterialPage + 1">下一页</button>
                <label class="material-page-size"><span>每页</span><select v-model.number="materialPageSize" aria-label="每页素材数量"><option :value="10">10</option><option :value="20">20</option><option :value="50">50</option><option :value="100">100</option></select><span>张</span></label>
              </div>
            </section>
            <div class="template-toolbar">
              <button type="button" class="primary" @click="openTemplate(null)"><Plus/>新增模板套系</button>
               <button type="button" :disabled="templateImporting" @click="importClothingTemplates"><Upload/>{{ templateImporting ? '导入中…' : '导入服装模板目录' }}</button>
              <small>底图已关联服务器素材；模板保存前会校验槽位、可印区与版本冻结状态。</small>
            </div>
             <p v-if="templateImportMessage" role="status" class="success"><Check/>{{ templateImportMessage }}</p>
             <div v-if="templateImportWarnings.length" class="warning-summary">
               <span v-for="(warning, index) in templateImportWarnings" :key="`template-warning-${index}`">{{ warning }}</span>
             </div>

            <div v-if="!visibleTemplateSets.length" class="empty small-empty">
              <Layers :size="34"/>
              <span>尚未维护模板</span>
              <small>点击“新增模板套系”开始配置主图 / SKU / 详情图槽位与正背可印区</small>
            </div>

            <div v-else class="template-sets">
              <article v-for="set in visibleTemplateSets" :key="set.set_key" class="set-card" :class="{frozen:set.frozen, 'is-editing': activeDraft?.set_key===set.set_key}">
                <div class="set-head">
                  <div>
                    <div class="template-thumbs" v-if="activeDraft?.set_key!==set.set_key&&set.latest.slots.length">
                      <AssetPreview :id="(set.latest.slots.find(s=>s.kind==='main')||set.latest.slots[0]).base_asset_id" alt="模板预览"/>
                    </div>
                    <strong>{{ set.set_key }} · {{ set.latest.name }}</strong>
                    <div class="badges">
                      <span v-if="set.latest.version_no" class="badge">v{{ set.latest.version_no }}</span>
                      <span v-if="set.frozen" class="badge frozen"><Snowflake/>已冻结</span>
                      <span v-else class="badge editable">可编辑</span>
                    </div>
                  </div>
                  <div class="set-actions">
                    <button type="button" @click="openTemplate(set.set_key)"><Pencil/>编辑模板</button>
                    <button v-if="set.frozen" type="button" @click="unfreezeTemplate(set.set_key)"><RotateCcw/>解除冻结</button>
                    <button v-else type="button" @click="freezeTemplate(set.set_key)"><Snowflake/>冻结当前版本</button>
                    <button type="button" class="danger-button" @click="deleteTemplate(set.set_key)"><Trash2/>删除模板</button>
                  </div>
                </div>
                <div class="inline-actions">
                  <select aria-label="套系价格" :value="priceRules[set.latest.template_version_id]?.mode||'base'" @change="changeRule(set.latest.template_version_id,{mode:inputValue($event) as Rule['mode']})">
                    <option value="base">跟随基础价</option><option value="fixed">固定售价</option><option value="delta">加减差价</option>
                  </select>
                  <input v-if="['fixed','delta'].includes(priceRules[set.latest.template_version_id]?.mode)" type="number" step="0.01" aria-label="金额" :value="priceRules[set.latest.template_version_id]?.amount" @input="changeRule(set.latest.template_version_id,{amount:inputValue($event)})">
                  <strong>{{amountFor(set.latest.template_version_id)}} {{draft.currency}}</strong>
                  <button type="button" :disabled="remoteSyncing||!(Number(amountFor(set.latest.template_version_id))>0)" @click="saveProduct">保存套系价</button>
                </div>
               <form v-if="activeDraft && activeDraft.set_key===set.set_key" class="template-editor inline-template-editor" novalidate @submit.prevent="saveTemplate('save')">
              <div class="editor-head">
                <h2>{{ activeDraft.is_new_set ? '新增模板套系' : `编辑模板套系 · ${activeDraft.set_key}` }}</h2>
                <span v-if="activeFrozen" class="badge frozen"><Snowflake/>当前版本已冻结，直接保存会被阻止，只能另存新版本</span>
                  <button type="button" :disabled="templateImageUploading || activeFrozen" @click="openTemplateImagePicker()"><Upload/>{{ templateImageUploading ? '上传中…' : '上传模板图片' }}</button>
                  <input class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp,image/tiff,image/svg+xml,image/heic,image/heif" multiple aria-label="选择模板图片" @change="selectTemplateImageFiles" />
              </div>
              <div v-if="activeDraft.base && activeDraft.version_conflict" class="warning-summary" role="status">
                <span v-if="activeDraft.base.version_no < set.latest.version_no">当前显示本机草稿 v{{ activeDraft.base.version_no }}，服务器已更新至 v{{ set.latest.version_no }}。已保留本机修改。</span>
                <span v-else>服务器上的模板内容已更新。当前显示本机草稿，已保留本机修改。</span>
                <button type="button" @click="reloadTemplate"><RefreshCw/>重新加载最新版本</button>
              </div>
              <div class="form-grid">
                <label>
                  <span>套系键 <b>*</b></span>
                  <input v-model="activeDraft.set_key" :disabled="!activeDraft.is_new_set" aria-label="模板套系键" />
                  <small v-for="(error, n) in topTemplateErrors().filter(item => item.field==='set_key')" :key="n" class="field-error">{{ error.message }}</small>
                </label>
                <label>
                  <span>模板名称 <b>*</b></span>
                  <input v-model="activeDraft.name" aria-label="模板名称" />
                  <small v-for="(error, n) in topTemplateErrors().filter(item => item.field==='name')" :key="n" class="field-error">{{ error.message }}</small>
                </label>
              </div>
               <div class="template-builder-intro">
                 <div><strong>按发布用途整理图片，系统会在组合贴图后自动归类。</strong><small>展示图最多 9 张；SKU 图按颜色绑定；详情图与尺码独立维护。</small></div>
                 <span class="template-builder-count">{{ activeDraft.slots.length }} 张已配置</span>
               </div>

               <section class="template-builder-section">
                 <header class="template-builder-section-head">
                   <div><span class="template-section-index">01</span><div><h3>展示模板图</h3><small>第 1 张作为主图，其余按顺序作为轮播图。</small></div></div>
                   <div class="template-section-actions"><button type="button" @click="openTemplateAssetPicker('main')"><Layers :size="15"/>从素材库添加</button><button type="button" @click="openTemplateImagePicker('main')"><Upload :size="15"/>上传模板图片</button></div>
                 </header>
                 <div v-if="slotsForKind('main').length" class="template-image-grid">
                   <article v-for="(entry, position) in slotsForKind('main')" :key="entry.slot.slot_key" class="template-image-card">
                     <div class="template-image-preview" :style="{backgroundColor: shadowItem(entry.slot.base_asset_id)?.color || '#25384a'}">
                       <AssetPreview v-if="entry.slot.base_asset_id && !isLocalBaseAsset(entry.slot.base_asset_id)" :id="entry.slot.base_asset_id" :alt="`展示图 ${position + 1}`" />
                       <span v-else>{{ shadowItem(entry.slot.base_asset_id)?.label || '请选择图片' }}</span>
                       <span
                         v-for="{region, index: rIdx, color} in regionFrames(entry.slot.regions)"
                         :key="`main-ov-${entry.slot.slot_key}-${rIdx}`"
                         class="card-region-overlay"
                         :style="miniRegionStyle(region.placement, color)"
                       />
                       <b v-if="position === 0" class="cover-badge"><Star aria-hidden="true" fill="currentColor"/>主图</b>
                       <b v-else>轮播 {{ position + 1 }}</b>
                     </div>
                     <div class="template-image-card-body">
                       <div class="template-image-title">
                         <strong>展示图 {{ position + 1 }}</strong>
                         <button v-if="position > 0" type="button" :title="`将展示图 ${position + 1} 设为主图`" @click="promote(entry.index)">
                           <Star aria-hidden="true"/>设主图
                         </button>
                       </div>
                       <small>{{ materialDisplayName(entry.slot.base_asset_id, entry.slot.base_asset_id ? '当前模板图片' : '尚未选择素材') }}</small>
                       <div class="slot-region-bar">
                         <span class="slot-region-badge" :title="slotRegionSummary(entry.slot.regions)">{{ slotRegionLabel(entry.slot.regions) }}</span>
                         <button type="button" class="slot-region-edit-btn" :disabled="activeFrozen" @click="openSlotRegionDialog(entry.index)">调整区域</button>
                       </div>
                       <select v-model="entry.slot.base_asset_id" :aria-label="`展示图 ${position + 1} 素材`" @change="onTemplateSlotAssetChange(entry.index)">
                         <option value="">请选择素材</option>
                         <option v-if="entry.slot.base_asset_id && !materialForAsset(entry.slot.base_asset_id)" :value="entry.slot.base_asset_id">当前模板图片</option>
                         <option v-for="asset in productMaterials" :key="asset.asset_id" :value="asset.asset_id">{{ displayFileName(asset.file_name) }}</option>
                       </select>
                     </div>
                     <div class="template-image-card-actions">
                       <button type="button" @click="openTemplateAssetPicker('main', entry.index)"><Pencil aria-hidden="true"/>更换</button>
                       <div class="template-image-order">
                         <button type="button" title="前移" :aria-label="`上移展示图 ${position + 1}`" :disabled="position === 0" @click="moveSlotWithinKind(entry.index, -1)"><ArrowLeft/></button>
                         <button type="button" title="后移" :aria-label="`下移展示图 ${position + 1}`" :disabled="position === slotsForKind('main').length - 1" @click="moveSlotWithinKind(entry.index, 1)"><ArrowRight/></button>
                       </div>
                       <button type="button" class="danger-button" title="移除" :aria-label="`移除展示图 ${position + 1}`" @click="removeSlot(entry.index)"><Trash2/></button>
                     </div>
                   </article>
                 </div>
                 <div v-else class="template-section-empty"><Layers :size="20"/><span>还没有展示图片</span><small>从本商品素材中选择，或上传一张新的模板图片。</small></div>
               </section>

               <section class="template-builder-section">
                 <header class="template-builder-section-head">
                   <div><span class="template-section-index">02</span><div><h3>各颜色 SKU 图</h3><small>每个颜色绑定一张选色图，发布时按颜色属性自动匹配。</small></div></div>
                   <div class="template-section-actions"><button type="button" @click="openTemplateAssetPicker('sku')"><Layers :size="15"/>从素材库添加</button><button type="button" @click="openTemplateImagePicker('sku')"><Upload :size="15"/>上传 SKU 图</button></div>
                 </header>
                 <div v-if="slotsForKind('sku').length" class="sku-image-grid">
                   <article v-for="entry in slotsForKind('sku')" :key="entry.slot.slot_key" class="sku-image-card">
                     <div class="sku-image-preview" :style="{backgroundColor: shadowItem(entry.slot.base_asset_id)?.color || '#25384a'}">
                       <AssetPreview v-if="entry.slot.base_asset_id && !isLocalBaseAsset(entry.slot.base_asset_id)" :id="entry.slot.base_asset_id" :alt="colorLabel(entry.slot.color_code)" />
                       <span v-else>{{ shadowItem(entry.slot.base_asset_id)?.label || '选择图片' }}</span>
                       <span
                         v-for="{region, index: rIdx, color} in regionFrames(entry.slot.regions)"
                         :key="`sku-ov-${entry.slot.slot_key}-${rIdx}`"
                         class="card-region-overlay"
                         :style="miniRegionStyle(region.placement, color)"
                       />
                     </div>
                     <div class="sku-image-content">
                       <strong>{{ colorLabel(entry.slot.color_code) }}</strong>
                       <small>{{ materialDisplayName(entry.slot.base_asset_id, '尚未绑定选色图') }}</small>
                       <div class="slot-region-bar">
                         <span class="slot-region-badge" :title="slotRegionSummary(entry.slot.regions)">{{ slotRegionLabel(entry.slot.regions) }}</span>
                         <button type="button" class="slot-region-edit-btn" :disabled="activeFrozen" @click="openSlotRegionDialog(entry.index)">调整区域</button>
                       </div>
                       <select :value="entry.slot.color_code || ''" :aria-label="`SKU 图 ${entry.index + 1} 颜色`" @change="setSlotColor(entry.index, $event)">
                         <option value="">请选择颜色</option>
                         <option v-for="color in allowedColors" :key="color" :value="color">{{ colorLabel(color) }}</option>
                       </select>
                       <button type="button" class="text-button" @click="openTemplateAssetPicker('sku', entry.index)"><Pencil :size="14"/>更换图片</button>
                     </div>
                     <button type="button" class="icon-button danger-button" title="移除 SKU 图" aria-label="移除 SKU 图" @click="removeSlot(entry.index)"><Trash2 :size="14"/></button>
                   </article>
                 </div>
                 <div v-else class="template-section-empty"><Layers :size="20"/><span>还没有 SKU 图</span><small>可以先配置部分颜色，剩余颜色稍后补齐。</small></div>
               </section>

               <section class="template-builder-section">
                 <header class="template-builder-section-head">
                   <div><span class="template-section-index">03</span><div><h3>详情图与尺码</h3><small>详情图、面料图和尺码表独立维护；尺码图默认原样保留。</small></div></div>
                   <div class="template-section-actions"><button type="button" @click="openTemplateAssetPicker('detail')"><Layers :size="15"/>从素材库添加</button><button type="button" @click="openTemplateImagePicker('detail')"><Upload :size="15"/>上传详情图</button></div>
                 </header>
                 <div v-if="slotsForKind('detail').length" class="detail-image-list">
                   <article v-for="entry in slotsForKind('detail')" :key="entry.slot.slot_key" class="detail-image-row"><div class="detail-image-preview" :style="{backgroundColor: shadowItem(entry.slot.base_asset_id)?.color || '#25384a'}"><AssetPreview v-if="entry.slot.base_asset_id && !isLocalBaseAsset(entry.slot.base_asset_id)" :id="entry.slot.base_asset_id" :alt="`详情图 ${slotPosition('detail', entry.index)}`" /><span v-else>{{ shadowItem(entry.slot.base_asset_id)?.label || '选择图片' }}</span></div><div class="detail-image-content"><strong>{{ materialKindLabel(materialForAsset(entry.slot.base_asset_id)?.kind || 'detail') }}</strong><small>{{ materialDisplayName(entry.slot.base_asset_id, entry.slot.base_asset_id ? '当前模板图片' : '尚未选择详情素材') }}</small><select v-model="entry.slot.base_asset_id" :aria-label="`详情图 ${slotPosition('detail', entry.index)} 素材`"><option value="">请选择素材</option><option v-if="entry.slot.base_asset_id && !materialForAsset(entry.slot.base_asset_id)" :value="entry.slot.base_asset_id">当前模板图片</option><option v-for="asset in productMaterials" :key="asset.asset_id" :value="asset.asset_id">{{ materialKindLabel(asset.kind) }} · {{ displayFileName(asset.file_name) }}</option></select></div><button type="button" :disabled="slotPosition('detail',entry.index)===1" @click="moveSlotWithinKind(entry.index,-1)">上移</button><button type="button" :disabled="slotPosition('detail',entry.index)===slotsForKind('detail').length" @click="moveSlotWithinKind(entry.index,1)">下移</button><button type="button" @click="openTemplateAssetPicker('detail', entry.index)"><Pencil :size="14"/>更换</button><button type="button" class="icon-button danger-button" title="移除详情图" aria-label="移除详情图" @click="removeSlot(entry.index)"><Trash2 :size="14"/></button></article>
                 </div>
                 <div v-else class="template-section-empty"><FileText :size="20"/><span>还没有详情图或尺码图</span><small>可以从素材图库选择，也可以直接上传。</small></div>
               </section>

               <details class="advanced-template-settings" open>
                 <summary>高级设置：可印面别、可印区和内部字段</summary>
                 <div class="advanced-template-body">
                   <div class="required-sides"><span>所需可印面别：</span><label class="check"><input type="checkbox" :checked="activeDraft.required_sides.includes('front')" @change="toggleRequiredSide('front', eventChecked($event))"/>正面</label><label class="check"><input type="checkbox" :checked="activeDraft.required_sides.includes('back')" @change="toggleRequiredSide('back', eventChecked($event))"/>背面</label></div>
                 </div>
               </details>

               <div v-if="activeDraft" class="legacy-template-editor">
               <div class="required-sides">
                <span>所需可印面别：</span>
                <label class="check"><input type="checkbox" :checked="activeDraft.required_sides.includes('front')" @change="toggleRequiredSide('front', eventChecked($event))"/>正面</label>
                <label class="check"><input type="checkbox" :checked="activeDraft.required_sides.includes('back')" @change="toggleRequiredSide('back', eventChecked($event))"/>背面</label>
              </div>
              <small v-for="(error, n) in topTemplateErrors().filter(item => item.field!=='set_key' && item.field!=='name')" :key="`top-${n}`" class="field-error">{{ error.message }}</small>

              <div class="slots">
                <article v-for="(slot, slotIndex) in activeDraft.slots" :key="slotIndex" class="slot-card">
                  <div class="slot-head">
                    <strong>槽位 #{{ slotIndex + 1 }} · {{ slot.slot_key || '未命名' }}</strong>
                     <div class="slot-order-actions"><button type="button" class="icon-button" title="上移槽位" :aria-label="`上移槽位 ${slotIndex + 1}`" :disabled="slotIndex===0" @click="moveSlot(slotIndex,-1)">↑</button><button type="button" class="icon-button" title="下移槽位" :aria-label="`下移槽位 ${slotIndex + 1}`" :disabled="slotIndex===activeDraft.slots.length-1" @click="moveSlot(slotIndex,1)">↓</button></div>
                     <button type="button" class="copy-region-button" :disabled="!slot.regions.length" @click="copyRegionsToSimilarSlots(slotIndex)"><Layers/>复制可印区</button>
                    <button type="button" class="icon-button" title="移除槽位" aria-label="移除槽位" @click="removeSlot(slotIndex)"><Trash2/></button>
                  </div>
                  <div class="form-grid slot-grid">
                    <label>
                      <span>槽位键 <b>*</b></span>
                      <input v-model="slot.slot_key" :aria-label="`槽位 ${slotIndex + 1} 键`" />
                      <small v-for="(error, n) in slotErrors(slotIndex).filter(item => item.field===`slots[${slotIndex}].slot_key`)" :key="n" class="field-error">{{ error.message }}</small>
                    </label>
                    <label>
                      <span>用途 <b>*</b></span>
                      <select v-model="slot.kind" :aria-label="`槽位 ${slotIndex + 1} 用途`">
                        <option value="main">主图 main</option>
                        <option value="sku">SKU 图 sku</option>
                        <option value="detail">详情图 detail</option>
                      </select>
                      <small v-for="(error, n) in slotErrors(slotIndex).filter(item => item.field===`slots[${slotIndex}].kind`)" :key="n" class="field-error">{{ error.message }}</small>
                    </label>
                    <label>
                      <span>颜色（SKU 必填）</span>
                      <select :value="slot.color_code ?? ''" :aria-label="`槽位 ${slotIndex + 1} 颜色`" @change="setSlotColor(slotIndex, $event)">
                        <option value="">不指定颜色（主图/详情可用）</option>
                        <option v-for="color in allowedColors" :key="color" :value="color">{{ color }}</option>
                      </select>
                      <small v-for="(error, n) in slotErrors(slotIndex).filter(item => item.field===`slots[${slotIndex}].color_code`)" :key="n" class="field-error">{{ error.message }}</small>
                    </label>
                    <label>
                      <span>底图资产 <b>*</b></span>
                      <select v-model="slot.base_asset_id" :aria-label="`槽位 ${slotIndex + 1} 底图`">
                        <option value="">请选择底图</option>
                        <option v-if="slot.base_asset_id && !isLocalBaseAsset(slot.base_asset_id)" :value="slot.base_asset_id">已上传底图 · {{ slot.color_code || '通用' }}</option>
                        <option v-for="asset in productMaterials" :key="`material-${asset.asset_id}`" :value="asset.asset_id">{{ displayFileName(asset.file_name) }}</option>
                        <option v-for="asset in LOCAL_BASE_ASSETS" :key="asset.id" :value="asset.id">{{ asset.label }}</option>
                      </select>
                      <small v-for="(error, n) in slotErrors(slotIndex).filter(item => item.field===`slots[${slotIndex}].base_asset_id`)" :key="n" class="field-error">{{ error.message }}</small>
                    </label>
                    <label>
                      <span>排序号</span>
                      <input v-model.number="slot.sort_no" type="number" min="0" step="1" :aria-label="`槽位 ${slotIndex + 1} 排序`" />
                      <small v-for="(error, n) in slotErrors(slotIndex).filter(item => item.field===`slots[${slotIndex}].sort_no`)" :key="n" class="field-error">{{ error.message }}</small>
                    </label>
                  </div>
                  <small v-for="(error, n) in slotErrors(slotIndex).filter(item => !['slot_key','kind','color_code','base_asset_id','sort_no'].some(key => item.field===`slots[${slotIndex}].${key}`))" :key="`slot-${n}`" class="field-error">{{ error.message }}</small>

                  <div class="slot-preview">
                    <div v-for="side in previewSides" :key="side" class="side-preview">
                      <small>{{ side==='front' ? '正面' : '背面' }}可印区</small>
                      <div class="preview-canvas" :style="{backgroundColor:shadowItem(slot.base_asset_id)?.color ?? '#31465a'}">
                        <AssetPreview v-if="!remoteSyncing && !remoteError && slot.base_asset_id && !isLocalBaseAsset(slot.base_asset_id)" class="slot-preview-image" :id="slot.base_asset_id" :alt="`${slot.color_code || '通用'} 底图`" />
                        <div
                          v-for="item in regionOnSide(activeDraft, slotIndex, side)"
                          :key="item.index"
                          class="region-box"
                          :style="[placementStyle(item.region.placement), {'--frame-color': item.color}]"
                          @pointerdown="startRegionPointer(slotIndex, item.index, $event, 'move')"
                        >
                          <span v-for="handle in ['nw','n','ne','e','se','s','sw','w']" :key="handle" class="region-handle" :class="`handle-${handle}`" @pointerdown.stop="startRegionPointer(slotIndex, item.index, $event, handle as RegionHandle)" />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div class="regions">
                    <div v-for="(region, regionIndex) in slot.regions" :key="regionIndex" class="region-card">
                      <div class="region-head">
                        <strong>可印区 #{{ regionIndex + 1 }}</strong>
                        <button type="button" class="icon-button" title="移除可印区" aria-label="移除可印区" @click="removeRegion(slotIndex, regionIndex)"><X/></button>
                      </div>
                      <div class="form-grid region-grid">
                        <label>
                          <span>面别</span>
                          <select v-model="region.side" :disabled="!!region.part" :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} 面别`">
                            <option value="front">正面 front</option>
                            <option value="back">背面 back</option>
                          </select>
                        </label>
                        <label>
                          <span>X</span>
                          <input v-model.number="region.placement.x" type="number" step="0.05" :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} X`" />
                        </label>
                        <label>
                          <span>Y</span>
                          <input v-model.number="region.placement.y" type="number" step="0.05" :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} Y`" />
                        </label>
                        <label>
                          <span>宽</span>
                          <input v-model.number="region.placement.width" type="number" step="0.05" :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} 宽`" />
                        </label>
                        <label>
                          <span>高</span>
                          <input v-model.number="region.placement.height" type="number" step="0.05" :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} 高`" />
                        </label>
                        <label>
                          <span>旋转°</span>
                          <input v-model.number="region.placement.rotation_deg" type="number" min="-180" max="180" step="1" :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} 旋转`" />
                        </label>
                        <label>
                          <span>印刷宽mm</span>
                          <input
                            :value="region.placement.print_width_mm ?? ''"
                            type="number"
                            min="1"
                            step="1"
                            :aria-label="`槽位 ${slotIndex + 1} 区域 ${regionIndex + 1} 印刷宽`"
                            @input="setPrintWidth(slotIndex, regionIndex, $event)"
                          />
                        </label>
                      </div>
                      <small v-for="(error, n) in regionErrors(slotIndex, regionIndex)" :key="`re-${n}`" class="field-error">{{ error.message }}</small>
                    </div>
                    <button type="button" @click="addRegion(slotIndex)"><Plus/>添加可印区</button>
                  </div>
                </article>
                <button type="button" @click="addSlot"><Plus/>添加槽位</button>
              </div>
               </div>

              <p v-if="templateMessage" role="status" class="success"><Check/>{{ templateMessage }}</p>
              <div v-if="templateErrors.length" class="error-summary" role="alert">
                <strong>模板未能保存，请修正以下问题：</strong>
                <span v-for="(error, index) in templateErrors" :key="`inline-te-${index}-${error.field}-${error.code}`">{{ error.message }}</span>
                <button v-if="canReloadTemplate" type="button" @click="reloadTemplate"><RefreshCw/>重新加载最新版本</button>
              </div>
              <div class="form-actions">
                <button type="submit" class="primary" :disabled="templateSaving"><Save/>{{ templateSaving ? '保存中…' : '保存模板' }}</button>
                <button v-if="!activeDraft.is_new_set" type="button" :disabled="templateSaving" @click="saveTemplate('save_as_new')"><Layers/>另存新版本</button>
                <button type="button" :disabled="templateSaving" @click="cancelTemplate"><X/>取消编辑</button>
                <small v-if="activeFrozen" class="danger">当前版本已冻结：直接保存会被阻止；请使用“另存新版本”。</small>
              </div>
             </form>
               </article>
             </div>
          </template>
        </template>
      </div>
    </div>
  <div v-if="templateAssetPickerOpen" class="material-dialog-backdrop" role="presentation" @click.self="closeTemplateAssetPicker">
    <section class="template-picker-dialog" role="dialog" aria-modal="true" aria-labelledby="template-picker-title">
      <header class="material-dialog-head"><div><span class="section-kicker">选择已有素材</span><h2 id="template-picker-title">添加{{ templateKindLabel(templateAssetPickerKind) }}</h2></div><button type="button" class="icon-button" title="关闭" aria-label="关闭素材选择" @click="closeTemplateAssetPicker"><X :size="18"/></button></header>
      <div class="template-picker-body"><p class="template-picker-help">默认展示本商品素材库中的全部图片。可以多选，选中的图片会按当前顺序加入模板。</p><div class="template-picker-controls"><input type="search" v-model="assetSearch" placeholder="搜索文件名或颜色"><label><span>素材类型</span><select v-model="templateAssetPickerFilter" aria-label="筛选模板素材类型"><option value="all">全部图片</option><option value="model">模特图</option><option value="blank">光板图 / SKU 图</option><option value="detail">详情图</option><option value="size">尺码图</option></select></label></div><div v-if="!templateAssetPickerMaterials.length" class="template-section-empty"><Layers :size="20"/><span>暂无可用素材</span><small>请先上传到本商品素材图库，或修改素材类型筛选。</small></div><div v-else class="template-picker-grid"><button v-for="asset in templateAssetPickerMaterials" :key="asset.asset_id" type="button" class="template-picker-card" :class="{selected:templateAssetPickerSelected.includes(asset.asset_id)}" @click="toggleTemplateAssetSelection(asset.asset_id)"><span class="template-picker-check"><Check v-if="templateAssetPickerSelected.includes(asset.asset_id)" :size="14"/></span><span class="template-picker-preview"><AssetPreview :id="asset.asset_id" :alt="displayFileName(asset.file_name)" /><span v-for="{region, index: rIdx, color} in regionFrames(schemeForMaterial(asset)?.regions || [])" :key="`pick-ov-${asset.asset_id}-${rIdx}`" class="card-region-overlay" :style="miniRegionStyle(region.placement, color)" /></span><strong :title="displayFileName(asset.file_name)">{{ displayFileName(asset.file_name) }}</strong><small>{{ materialKindLabel(asset.kind) }} · {{ asset.color_code || '通用' }}</small></button></div></div>
      <footer class="material-dialog-actions"><span class="template-picker-selected">已选 {{ templateAssetPickerSelected.length }} 张</span><div><button type="button" @click="closeTemplateAssetPicker">取消</button><button type="button" class="primary" :disabled="!templateAssetPickerSelected.length" @click="confirmTemplateAssetPicker"><Check :size="15"/>添加到模板</button></div></footer>
    </section>
  </div>
  <div v-if="templateUploadDialogOpen" class="material-dialog-backdrop" role="presentation" @click.self="closeTemplateUploadDialog">
    <section class="template-picker-dialog upload-template-dialog" role="dialog" aria-modal="true" aria-labelledby="template-upload-title">
      <header class="material-dialog-head"><div><span class="section-kicker">上传新图片</span><h2 id="template-upload-title">上传{{ templateKindLabel(templateUploadTargetKind) }}</h2></div><button type="button" class="icon-button" title="关闭" aria-label="关闭模板图片上传" :disabled="templateImageUploading" @click="closeTemplateUploadDialog"><X :size="18"/></button></header>
      <div class="template-picker-body"><button type="button" class="template-upload-dropzone" :disabled="templateImageUploading" @click="chooseTemplateImageFiles" @dragover.prevent @drop.prevent="dropTemplateImageFiles"><Upload :size="24"/><strong>点击选择图片，或拖拽到这里</strong><small>支持单选或多选图片，上传后会自动加入当前模板。</small></button><input ref="templateImageInput" class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp,image/tiff,image/svg+xml,image/heic,image/heif" multiple aria-label="选择模板图片" @change="selectTemplateImageFiles" /><div v-if="templateUploadFiles.length" class="template-upload-file-list"><div v-for="file in templateUploadFiles" :key="`${file.name}-${file.size}-${file.lastModified}`" class="template-upload-file"><FileText :size="16"/><span>{{ file.name }}</span><small>{{ (file.size / 1024 / 1024).toFixed(2) }} MB</small></div></div><label class="template-upload-toggle"><input v-model="templateUploadAddToMaterials" type="checkbox" /><span><strong>同时添加到本商品素材图库</strong><small>勾选后，图片会同时出现在商品素材区，后续其他模板也可以复用。</small></span></label><p v-if="templateImportWarnings.length" class="field-error" role="alert">{{ templateImportWarnings[0] }}</p></div>
      <footer class="material-dialog-actions"><span class="template-picker-selected">{{ templateUploadFiles.length ? `已选择 ${templateUploadFiles.length} 张` : '尚未选择图片' }}</span><div><button type="button" :disabled="templateImageUploading" @click="closeTemplateUploadDialog">取消</button><button type="button" class="primary" :disabled="!templateUploadFiles.length || templateImageUploading" @click="confirmTemplateImageUpload"><Upload :size="15"/>{{ templateImageUploading ? '上传中…' : '开始上传' }}</button></div></footer>
    </section>
  </div>
  <dialog ref="colorDialog" aria-labelledby="color-title" class="material-dialog color-dialog">
    <form @submit.prevent="confirmColorEdit">
      <header class="material-dialog-head">
        <h2 id="color-title">编辑颜色</h2>
        <button type="button" class="icon-button" aria-label="关闭" @click="colorDialog?.close()"><X :size="16"/></button>
      </header>
      <div class="material-edit-grid">
        <label><span>颜色编码 <b>*</b></span><input v-model="colorEdit.code" aria-label="颜色编码" autocomplete="off" autofocus required /></label>
        <button v-if="/\s/.test(colorEdit.code)" type="button" class="compact-code" @click="colorEdit.code=colorEdit.code.replace(/\s/g,'')">去掉空格</button>
        <label><span>颜色名称 <b>*</b></span><input v-model="colorEdit.name" aria-label="颜色名称" autocomplete="off" required /></label>
        <span v-if="colorError" role="alert" class="field-error">{{colorError}}</span>
        <small v-if="colorEdit.code!==colorEdit.from&&linkedColor">已有图片或模板使用原编码，保存后请在「图片与模板」核对颜色。</small>
      </div>
      <footer class="material-dialog-actions">
        <small>同步修改 {{colorCount}} 个尺码</small>
        <div>
          <button type="button" @click="colorDialog?.close()">取消</button>
          <button type="submit" class="primary" :disabled="!!colorError||remoteSyncing"><Check :size="16"/>确认</button>
        </div>
      </footer>
    </form>
  </dialog>
  <div v-if="materialEdit" class="material-dialog-backdrop" role="presentation" @click.self="closeMaterialEditor">
    <section class="material-dialog" role="dialog" aria-modal="true" aria-labelledby="material-dialog-title">
      <header class="material-dialog-head">
        <div><span class="section-kicker">素材设置</span><h2 id="material-dialog-title">编辑商品素材</h2></div>
        <button type="button" class="icon-button" title="关闭" aria-label="关闭编辑商品素材" :disabled="materialSaveState==='saving'" @click="closeMaterialEditor"><X :size="18"/></button>
      </header>
      <div class="material-dialog-body">
        <div class="material-dialog-preview"><AssetPreview :id="productMaterials[materialEdit.index]?.asset_id || ''" alt="当前商品素材" /></div>
        <div class="form-grid material-edit-grid">
          <label><span>图片名称 <b>*</b></span><input v-model="materialEdit.file_name" autocomplete="off" /></label>
          <label><span>素材类型</span><select v-model="materialEdit.kind"><option value="model">模特图</option><option value="blank">光板图</option><option value="size">尺码图</option><option value="detail">详情图</option></select></label>
          <label><span>面别</span><select v-model="materialEdit.side"><option value="unknown">未指定面别</option><option value="front">正面</option><option value="back">背面</option><option value="pair">正背同框</option></select></label>
          <label><span>颜色编码</span><input v-model="materialEdit.color_code" placeholder="通用素材可留空" autocomplete="off" /></label>
          <small v-if="materialEdit.kind==='size'">尺码图自动使用原图，无需贴图。</small>
          <label v-else><span>处理方式</span><select v-model="materialEdit.processing"><option value="pending">待确认</option><option value="print">需要贴图</option><option value="original">原样保留</option></select></label>
          <label v-if="materialEdit.kind!=='size'">
            <span>可印区域方案</span>
            <select v-model="materialEdit.region_scheme_id" aria-label="素材绑定可印区域方案">
              <option value="">不绑定方案</option>
              <option v-for="scheme in printRegionSchemes" :key="scheme.id" :value="scheme.id">{{ scheme.name }}（{{ slotRegionSummary(scheme.regions) }}）</option>
            </select>
          </label>
        </div>
        <p class="material-dialog-help">这些信息只用于模板选择和贴图判断；不确定时可以保持默认值，后续仍可修改。</p>
      </div>
      <footer class="material-dialog-actions">
        <span v-if="materialSaveError" class="field-error" role="alert">{{ materialSaveError }}</span>
        <div><button type="button" :disabled="materialSaveState==='saving'" @click="closeMaterialEditor">取消</button><button type="button" class="primary" :disabled="materialSaveState==='saving'" @click="saveMaterialEdit"><Save :size="15"/>{{ materialSaveState==='saving' ? '保存中…' : '保存修改' }}</button></div>
      </footer>
    </section>
  </div>
  <div v-if="copyDialogOpen" class="material-dialog-backdrop" role="presentation" @click.self="closeCopyDialog">
    <section class="material-dialog copy-dialog" role="dialog" aria-modal="true" aria-labelledby="copy-dialog-title">
      <header class="material-dialog-head">
        <div><span class="section-kicker">商品复制</span><h2 id="copy-dialog-title">复制为新商品</h2></div>
        <button type="button" class="icon-button" title="关闭" aria-label="关闭商品复制" :disabled="copying" @click="closeCopyDialog"><X :size="18"/></button>
      </header>
      <div class="material-dialog-body copy-dialog-body">
        <div class="copy-source"><span>复制来源</span><strong>{{ copySource?.style_code }} · {{ copySource?.name }}</strong></div>
        <div class="form-grid material-edit-grid">
          <label><span>新款号 <b>*</b></span><input v-model="copyForm.style_code" autocomplete="off" autofocus /></label>
          <label><span>商品名称 <b>*</b></span><input v-model="copyForm.name" autocomplete="off" /></label>
          <label class="check copy-template-check"><input v-model="copyForm.copy_templates" type="checkbox" />复制当前图片与模板套系</label>
        </div>
        <p class="material-dialog-help">会复制基础资料、规格、商品素材登记、可印区域和模板布局，并生成新的商品、版本、模板及方案编号。妙手店铺、仓库、品牌等平台配置需重新核对；发布记录、店铺状态和任务记录不会复制。</p>
        <p v-if="copyError" class="field-error" role="alert">{{ copyError }}</p>
      </div>
      <footer class="material-dialog-actions">
        <span>新商品创建后会自动打开编辑页</span>
        <div><button type="button" :disabled="copying" @click="closeCopyDialog">取消</button><button type="button" class="primary" :disabled="copying" @click="submitCopy"><Copy :size="15"/>{{ copying ? '复制中…' : '复制并打开新商品' }}</button></div>
      </footer>
    </section>
  </div>
  <RegionSchemeDialog
    :open="regionDialogOpen"
    :mode="regionDialogMode"
    :scheme="editingScheme"
    :slot-title="editingSlotEntry?.title || ''"
    :slot-asset-id="editingSlotEntry?.slot.base_asset_id || ''"
    :slot-regions="editingSlotEntry?.slot.regions || []"
    :slot-scheme-regions="editingSlotEntry?.schemeRegions || []"
    :slot-scheme-name="editingSlotEntry?.schemeName || ''"
    :materials="productMaterials"
    :schemes="printRegionSchemes"
    :known-regions="[...templateSets.flatMap(set=>set.latest.slots.flatMap(slot=>slot.regions)), ...(activeDraft?.slots.flatMap(slot=>slot.regions) || [])]"
    :initial-bound-asset-ids="editingSchemeBoundIds"
    :unfrozen-template-count="unfrozenTemplateSets.length"
    :saving="regionDialogSaving"
    :error="regionDialogError"
    @close="closeRegionDialog"
    @save-scheme="handleSaveScheme"
    @save-slot="handleSaveSlotRegions"
  />
  </section>
</template>

<style scoped>
.sales-matrix{overflow:auto;max-height:340px;margin:12px 0}
.sales-matrix table{width:100%;border-collapse:collapse}
.sales-matrix :is(th,td){padding:9px 12px;text-align:center;border-bottom:1px solid var(--line);white-space:nowrap}
.sales-matrix input[type=checkbox]{width:17px;height:17px;min-height:0;accent-color:var(--accent)}
.color-cell{display:flex;align-items:center;gap:6px;text-align:left}
.color-cell :is(span,small){overflow:hidden;text-overflow:ellipsis;max-width:130px}
.color-cell small,.color-dialog small{color:var(--muted);font-weight:400}
.catalog .color-pencil{display:grid;place-items:center;min-height:28px;width:28px;height:28px;padding:0;border:0;background:transparent;color:var(--muted)}
.color-cell.invalid :is(span,.color-pencil){color:var(--cockpit-danger)}
.catalog .color-pencil:is(:hover,:focus-visible){background:var(--soft);color:var(--accent)}
.catalog dialog.color-dialog{padding:0;margin:auto;width:min(410px,calc(100% - 32px));color:var(--cockpit-text);border-radius:8px}
.color-dialog::backdrop{background:rgba(5,12,18,.64)}
.catalog .color-dialog .material-edit-grid{padding:18px 20px;grid-template-columns:minmax(0,1fr) auto;align-items:end}
.color-dialog .material-edit-grid :is(label,small,.field-error){grid-column:1/-1}
.color-dialog .material-edit-grid label:first-child:has(+.compact-code){grid-column:1}
.color-dialog .compact-code{height:42px;color:var(--accent)}
.color-dialog .material-dialog-actions{flex-wrap:wrap}
.product-section{min-width:0;border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:0 16px;margin-bottom:14px}
.product-section>summary{display:flex;align-items:center;gap:9px;min-height:52px;list-style:none;font-size:14px;font-weight:650;cursor:pointer}
.product-section>summary small{flex:1;min-width:0;font-size:12px;font-weight:400;line-height:1.5;text-align:right;color:var(--muted);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.product-section>summary svg{width:16px;height:16px;color:var(--accent)}
.product-section[open]>summary svg:last-child{transform:rotate(180deg)}
@media(prefers-reduced-motion:no-preference){.product-section>summary svg:last-child{transition:transform .15s ease-out}}
.measure{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:12px;align-items:end;margin-top:10px}
.measure label{display:grid;gap:6px;min-width:0}
.catalog {min-height:65vh}
.catalog-toolbar,.catalog-title,.catalog-toolbar button,.editor-head,.inline-actions,.form-actions,.template-toolbar,.set-head,.set-actions,.slot-head,.region-head,.checks,.check,.required-sides {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.catalog-toolbar {justify-content:space-between;align-items:flex-start;margin-bottom:16px}
.catalog-toolbar-actions {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.visually-hidden {position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.catalog-title {align-items:flex-start;flex-direction:column;gap:2px}
.asset-library {border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:14px;margin-bottom:14px}
.asset-library-head {display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:12px}
.asset-library-head h3 {margin:0 0 4px;font-size:15px}
.asset-library-head small,.asset-library-card small {display:block;color:var(--muted);font-size:12px}
.asset-library-filter{display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:10px 0;margin-bottom:12px}.asset-filter-tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.asset-filter-tabs button{border:1px solid var(--line);border-radius:6px;padding:6px 9px;color:var(--muted);background:var(--cockpit-input);font-size:12px}.asset-filter-tabs button[aria-pressed=true]{border-color:var(--accent);background:var(--soft);color:var(--accent)}.asset-library-filter>input{max-width:220px;margin-left:auto}.asset-library-filter>small{color:var(--muted)}.catalog label.material-page-size{display:inline-flex;flex-direction:row;align-items:center;gap:6px;white-space:nowrap;color:var(--muted);font-size:12px}.catalog label.material-page-size select{width:auto;min-width:64px;padding:6px 10px}.material-pagination{display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;margin-top:16px;color:var(--muted);font-size:12px}.material-pagination button{border:1px solid var(--line);border-radius:6px;padding:6px 10px;background:var(--cockpit-input);color:var(--cockpit-text)}.material-pagination button:disabled{opacity:.45;cursor:not-allowed}
.plain-row{display:flex;align-items:end;gap:12px;flex-wrap:wrap;padding:12px 0;border-bottom:1px solid var(--line)}.plain-row label{display:grid;gap:6px;max-width:180px}.plain-row small{color:var(--muted)}
.asset-library-actions {display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}.asset-library-actions input,.asset-library-actions select {max-width:150px}.asset-save-state{display:flex;align-items:center;gap:8px;color:var(--accent);font-size:12px;white-space:nowrap}.asset-save-state.pending{color:#d98c62}.asset-save-state.saving{color:var(--muted)}.asset-library-card-actions {display:flex;align-items:center;gap:8px;padding:0 12px 12px!important}.material-card-action {display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:1;min-width:0;padding:8px 9px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:var(--cockpit-text);font-size:12px}.material-card-action:hover:not(:disabled) {border-color:var(--accent);color:var(--accent);background:var(--soft)}.material-card-action.danger:hover:not(:disabled) {border-color:var(--cockpit-danger);color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 8%,transparent)}
.asset-save-error {display:flex;align-items:flex-start;gap:6px;flex-basis:100%;margin:4px 0 0;color:var(--cockpit-danger);font-size:12px}
.asset-library-grid {display:grid;grid-template-columns:repeat(auto-fill,200px);justify-content:start;gap:16px}
.asset-library-card {width:200px;min-width:0;border:1px solid var(--line);border-radius:9px;overflow:hidden;background:var(--cockpit-input);box-shadow:0 4px 14px rgba(0,0,0,.12)}
.asset-library-card .asset-preview {aspect-ratio:1;background:#fff;min-height:200px}
.asset-upload-card {border-color:color-mix(in srgb,var(--cockpit-danger) 72%,var(--line));transition:border-color .18s ease,box-shadow .18s ease}
.asset-upload-card.uploaded {border-color:color-mix(in srgb,var(--accent) 62%,var(--line))}
.asset-upload-card.failed {border-color:var(--cockpit-danger);box-shadow:0 0 0 1px color-mix(in srgb,var(--cockpit-danger) 22%,transparent)}
.asset-upload-preview {position:relative;display:grid;place-items:center;aspect-ratio:1;min-height:200px;background:color-mix(in srgb,var(--cockpit-danger) 5%,var(--cockpit-input));color:var(--cockpit-danger)}
.asset-upload-preview>.asset-preview {position:absolute;inset:0}
.asset-upload-status {display:grid;place-items:center;gap:8px;padding:20px;text-align:center}
.asset-upload-status strong {font-size:13px;color:var(--cockpit-text)}
.asset-upload-status small {min-height:0;color:var(--muted);font-size:11px}
.asset-library-card>div:not(.asset-library-card-actions):not(.material-preview-box) {padding:11px 12px;min-width:0}
.asset-library-card strong {display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;font-size:13px;line-height:1.4;min-height:19px;overflow:hidden;overflow-wrap:anywhere;white-space:normal}
.asset-library-card small {display:block;margin-top:5px;color:var(--muted);font-size:11px;line-height:1.45;min-height:32px;overflow:hidden;white-space:normal;overflow-wrap:anywhere}
.asset-library-empty {padding:18px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:7px}
.material-dialog-backdrop {position:fixed;inset:0;z-index:1000;display:grid;place-items:center;padding:24px;background:rgba(5,12,18,.64);backdrop-filter:blur(8px);animation:material-dialog-in .18s ease-out}
.material-dialog {width:min(560px,100%);max-height:min(720px,calc(100vh - 48px));overflow:auto;border:1px solid var(--line);border-radius:12px;background:var(--panel);box-shadow:0 24px 70px rgba(0,0,0,.35);animation:material-dialog-rise .22s cubic-bezier(.2,.8,.2,1)}
.material-dialog-head {display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:18px 20px;border-bottom:1px solid var(--line)}
.material-dialog-head h2 {margin:3px 0 0;font-size:18px}
.material-dialog-body {display:grid;grid-template-columns:150px minmax(0,1fr);gap:18px;padding:18px 20px}
.material-dialog-preview {width:150px;aspect-ratio:1;overflow:hidden;border:1px solid var(--line);border-radius:8px;background:#fff}
.material-dialog-preview .asset-preview {width:100%;height:100%}
.material-edit-grid {grid-template-columns:repeat(2,minmax(0,1fr));align-content:start;gap:12px}
.material-edit-grid label:first-child {grid-column:1/-1}
.material-dialog-help {grid-column:1/-1;margin:0;color:var(--muted);font-size:12px;line-height:1.5}
.material-dialog-actions {display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;border-top:1px solid var(--line);background:var(--cockpit-input)}
.material-dialog-actions>div {display:flex;gap:8px;margin-left:auto}
.material-dialog-actions button {display:inline-flex;align-items:center;gap:6px}
@keyframes material-dialog-in {from {opacity:0} to {opacity:1}}
@keyframes material-dialog-rise {from {opacity:0;transform:translateY(8px) scale(.985)} to {opacity:1;transform:translateY(0) scale(1)}}
@media (max-width:620px) {.material-dialog-backdrop {padding:12px}.material-dialog-body {grid-template-columns:1fr}.material-dialog-preview {width:120px}.material-edit-grid {grid-template-columns:1fr}.material-dialog-actions {align-items:flex-start;flex-direction:column}.material-dialog-actions>div {width:100%;margin-left:0}.material-dialog-actions>div button {flex:1}}
@media (prefers-reduced-motion:reduce) {.material-dialog-backdrop,.material-dialog {animation:none}}
.catalog-title h2 {margin:0}
.catalog .primary {background:var(--accent);color:var(--cockpit-bg);font-weight:650}
.catalog .primary:hover {filter:brightness(1.08)}
.catalog button {padding:8px 12px;border:1px solid var(--line);background:var(--cockpit-input)}
.catalog button.primary {border-color:transparent}
.catalog .icon-button {padding:7px;width:34px;height:34px;color:var(--muted)}
.catalog .icon-button:hover {color:var(--cockpit-danger)}
.catalog input,.catalog select {width:100%;min-width:0;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);padding:8px 10px;font:inherit;color:inherit}
.catalog input:disabled {opacity:.65}
.catalog label {display:flex;flex-direction:column;gap:5px;font-size:13px;min-width:0}
.catalog label > span {color:var(--muted)}
.catalog label b {color:var(--cockpit-danger);font-weight:600}
.material-dialog .material-edit-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 14px;align-content:start}
.material-dialog .material-edit-grid label {display:grid;grid-template-rows:auto 42px;gap:7px;align-content:start;min-width:0}
.material-dialog .material-edit-grid label:first-child {grid-column:1/-1}
.material-dialog .material-edit-grid label > span {display:block;color:var(--cockpit-text);font-size:12px;font-weight:600;line-height:1.35}
.material-dialog .material-edit-grid input,.material-dialog .material-edit-grid select {height:42px;width:100%;padding:0 12px;border:1px solid color-mix(in srgb,var(--accent) 18%,var(--line));border-radius:8px;background:var(--cockpit-input);color:var(--cockpit-text);box-shadow:inset 0 1px 0 rgba(255,255,255,.025);outline:none;transition:border-color .15s,box-shadow .15s,background-color .15s}
.material-dialog .material-edit-grid input::placeholder {color:var(--muted)}
.material-dialog .material-edit-grid select {appearance:none;padding-right:36px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16' fill='none'%3E%3Cpath d='m4 6 4 4 4-4' stroke='%2367ddd5' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 12px center;background-size:16px}
.material-dialog .material-edit-grid input:hover,.material-dialog .material-edit-grid select:hover {border-color:color-mix(in srgb,var(--accent) 45%,var(--line));background-color:color-mix(in srgb,var(--cockpit-input) 88%,var(--accent))}
.material-dialog .material-edit-grid input:focus,.material-dialog .material-edit-grid select:focus {border-color:var(--accent);box-shadow:0 0 0 3px var(--soft);background-color:var(--cockpit-input)}
.material-dialog .material-dialog-help {margin:18px 0 0;color:var(--muted);font-size:12px;line-height:1.55}
.material-dialog .material-dialog-actions {min-height:64px}
.catalog .check {flex-direction:row;align-items:center;gap:6px;color:inherit}
.catalog .check input {width:16px;height:16px;padding:0;accent-color:var(--accent)}
.catalog-layout {display:grid;grid-template-columns:minmax(210px,250px) minmax(0,1fr);gap:22px;align-items:start}
.product-side {display:flex;flex-direction:column;gap:8px;border-right:1px solid var(--line);padding-right:16px;min-height:220px}
.product-item {justify-content:flex-start;text-align:left;gap:10px;border-color:var(--line);background:var(--panel);padding:10px;min-width:0}
.product-item[aria-pressed=true] {border-color:var(--accent);color:var(--accent);background:var(--soft)}
.item-icon {width:30px;height:30px;border-radius:8px;display:grid;place-items:center;background:var(--cockpit-input);flex:none}
.item-copy {display:flex;flex-direction:column;gap:2px;min-width:0}
.item-copy strong,.item-copy small {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.item-copy small {color:var(--muted);font-weight:400}
.new-item {border-style:dashed}
.product-row {position:relative;display:flex;align-items:stretch;gap:6px;min-width:0}
.product-row .product-item {flex:1;min-width:0}
.product-actions {position:relative;display:flex;align-items:center}
.product-actions>.icon-button {height:100%;min-width:34px;padding:7px;color:var(--muted);background:var(--panel)}
.product-actions>.icon-button:hover {color:var(--accent);border-color:var(--accent)}
.product-action-menu {position:absolute;z-index:20;top:calc(100% + 4px);right:0;min-width:150px;padding:5px;border:1px solid var(--line);border-radius:7px;background:var(--panel);box-shadow:0 12px 28px rgba(0,0,0,.25)}
.product-action-menu button {display:flex;align-items:center;gap:7px;width:100%;padding:8px 9px;border:0;background:transparent;text-align:left;white-space:nowrap}
.product-action-menu button:hover {color:var(--accent);background:var(--soft)}
.catalog-main {min-width:0}
.editor-head {justify-content:space-between;align-items:baseline;margin-bottom:12px}
.editor-head h2 {margin:0;font-size:18px}
.editor-head-meta {display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap}
.editor-head-meta .secondary {display:inline-flex;align-items:center;gap:6px;color:var(--cockpit-text);background:var(--cockpit-input)}
.editor-head-meta .secondary:hover:not(:disabled) {border-color:var(--accent);color:var(--accent)}
.copy-dialog {width:min(620px,100%)}
.copy-dialog-body {display:block}
.copy-source {display:grid;gap:4px;margin-bottom:16px;padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);font-size:12px}
.copy-source span {color:var(--muted)}
.copy-template-check {display:flex!important;flex-direction:row!important;align-items:center;gap:7px!important;grid-column:1/-1}
.copy-template-check input {width:16px!important;height:16px!important;accent-color:var(--accent)}
.copy-dialog-body .material-dialog-help {margin-bottom:0}
.notice,.error-summary,.warning-summary,.success {display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;border-radius:8px;padding:10px 12px;margin:10px 0;font-size:13px}
.notice,.error-summary {border:1px solid var(--cockpit-danger);color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 8%,transparent)}
.warning-summary {border:1px solid var(--line);color:var(--muted);background:var(--cockpit-input)}
.success {border:1px solid var(--accent);color:var(--accent);background:var(--soft)}
.error-summary {flex-direction:column;gap:4px}
.error-summary button {margin-top:4px}
.form-block {border:1px solid var(--line);border-radius:9px;background:var(--panel);padding:14px 16px 16px;margin:0 0 16px}
.form-block legend {padding:0 6px;font-weight:650;font-size:14px}
.form-block legend small {font-weight:400}
.form-grid {display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px 14px}
.basic-fields {display:flex;flex-wrap:wrap;gap:12px 14px;container-type:inline-size}
.basic-fields .form-grid {flex:6 1 970px;min-width:0;grid-template-columns:repeat(6,minmax(0,1fr))}
.basic-fields .package-fields {flex:4 1 642px;grid-template-columns:repeat(4,minmax(0,1fr))}
@container (560px < width <= 940px) {
  .basic-fields .form-grid:not(.package-fields){grid-template-columns:repeat(4,minmax(0,1fr))}
  .basic-fields .form-grid:first-of-type label:nth-child(-n+2){grid-column:span 2}
}
@container (max-width:560px) {.basic-fields .form-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.json-field {display:grid;gap:8px}.json-field textarea {width:100%;font-family:Consolas,'Courier New',monospace;line-height:1.45;resize:vertical}
.material-picker {display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}.material-choice {display:grid;gap:6px;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);cursor:pointer}.material-choice .asset-preview {aspect-ratio:1;background:#fff}.material-choice span {font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.attributes-grid {grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}
.field-error {color:var(--cockpit-danger);font-size:12px;line-height:1.45}
.metadata-toolbar{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap}.metadata-toolbar label{display:grid;gap:6px;min-width:220px;flex:1}.metadata-toolbar button{height:34px;display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:6px;padding:0 11px;color:var(--cockpit-text);background:var(--cockpit-input)}.metadata-toolbar button:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}.metadata-toolbar button:disabled{opacity:.65}.metadata-toolbar .spin{animation:catalog-spin .9s linear infinite}.metadata-result{display:grid;gap:12px;margin-top:12px;padding:12px;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input)}.metadata-summary{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px}.metadata-summary span{color:var(--muted)}.metadata-group{display:grid;gap:8px}.metadata-group h4{margin:0;font-size:12px}.metadata-attribute{padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--panel)}.metadata-attribute-head{display:flex;align-items:baseline;gap:9px;justify-content:space-between}.metadata-attribute-head small{color:var(--muted);font-size:10px}.metadata-options{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.metadata-options label{display:inline-flex;align-items:center;gap:5px;font-size:11px}.metadata-empty{display:block;margin-top:7px;color:var(--muted);font-size:11px}.metadata-result .secondary{justify-self:start;display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:6px;padding:7px 10px;color:var(--cockpit-text);background:var(--panel)}.metadata-result .secondary:hover{border-color:var(--accent);color:var(--accent)}
 .inline-tool{display:inline-flex;align-items:center;gap:5px;height:30px;border:1px solid var(--line);border-radius:6px;padding:0 9px;color:var(--muted);background:var(--cockpit-input);font-size:11px}.inline-tool:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}.inline-tool:disabled{opacity:.65}
@keyframes catalog-spin{to{transform:rotate(360deg)}}
.row-error {grid-column:1/-1}
.variant-row {display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) minmax(150px,auto);gap:10px;align-items:end;border-top:1px solid var(--line);padding:12px 0}
.variant-row:first-of-type {border-top:none}
.variant-side {display:flex;align-items:center;gap:6px;min-width:0;padding-bottom:2px}
.garment-code {display:block;font-size:12px;border:1px solid var(--line);border-radius:6px;padding:8px;background:var(--cockpit-input);overflow-wrap:anywhere;flex:1}
.inline-actions {margin-top:8px}
.form-actions {margin-top:16px}
.form-actions small {margin-left:auto}
.template-toolbar {justify-content:space-between;margin-bottom:14px}
.template-sets {display:grid;gap:12px;margin-bottom:18px}
.set-card {border:1px solid var(--line);border-radius:9px;background:var(--panel);padding:14px}
.set-card.frozen {border-color:var(--accent);background:color-mix(in srgb,var(--accent) 4%,var(--panel))}
.set-head {justify-content:space-between;align-items:flex-start}
.set-head strong {font-size:14px}
.badges {display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.badge {display:inline-flex;align-items:center;gap:4px;border:1px solid var(--line);border-radius:999px;padding:2px 8px;font-size:12px;color:var(--muted);background:var(--cockpit-input)}
.badge svg {width:13px;height:13px}
.badge.frozen {color:var(--accent);border-color:var(--accent)}
.badge.editable {color:var(--cockpit-muted)}
.set-actions {justify-content:flex-end}
.set-actions button {font-size:12px;padding:6px 9px}
.version-history {display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;font-size:12px;color:var(--muted)}
.history-item {border:1px solid var(--line);border-radius:5px;padding:1px 6px}
.slot-summary {display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.slot-chip {font-size:12px;color:var(--muted);border:1px dashed var(--line);border-radius:6px;padding:2px 7px}
.template-thumbs {display:inline-block;width:56px;vertical-align:middle;margin-right:10px}
.template-thumbs .asset-preview {border:1px solid var(--line);border-radius:6px}
.template-editor {border:1px solid var(--accent);border-radius:10px;padding:16px;background:var(--panel);margin-top:8px}
.inline-template-editor {margin:16px -1px -1px;border-radius:0 0 9px 9px;border-left:0;border-right:0;border-bottom:0}
.template-editor .form-grid {margin-bottom:12px}
.required-sides {margin:6px 0 10px;font-size:13px;color:var(--muted)}
.slots {display:grid;gap:14px;margin-top:12px}
.slot-card {border:1px solid var(--line);border-radius:9px;padding:12px;background:var(--cockpit-input)}
 .slot-head,.region-head {justify-content:space-between;margin-bottom:10px}.slot-order-actions{display:flex;gap:4px;margin-left:auto}.slot-order-actions .icon-button{font-size:14px;padding:4px;width:30px;height:30px}.copy-region-button{font-size:12px!important;padding:6px 8px!important;color:var(--accent);display:inline-flex;align-items:center;gap:5px}.copy-region-button svg{width:14px;height:14px}
.slot-preview {display:grid;grid-template-columns:repeat(2,minmax(0,240px));gap:14px;margin:14px 0}
.side-preview {display:flex;flex-direction:column;gap:4px}
.preview-canvas {position:relative;width:100%;aspect-ratio:1;border-radius:7px;border:1px solid var(--line);overflow:hidden}
.slot-preview-image {position:absolute;inset:0}
.region-box {position:absolute;pointer-events:auto;border:1.5px solid var(--frame-color);background:color-mix(in srgb,var(--frame-color) 18%,transparent);box-shadow:0 0 0 1px rgba(0,0,0,.25);transform-origin:center;cursor:move;touch-action:none}
.region-handle {position:absolute;width:10px;height:10px;border:1px solid var(--cockpit-bg);background:var(--accent);border-radius:50%;z-index:2}
.handle-nw{left:-6px;top:-6px;cursor:nwse-resize}.handle-n{left:calc(50% - 5px);top:-6px;cursor:ns-resize}.handle-ne{right:-6px;top:-6px;cursor:nesw-resize}.handle-e{right:-6px;top:calc(50% - 5px);cursor:ew-resize}.handle-se{right:-6px;bottom:-6px;cursor:nwse-resize}.handle-s{left:calc(50% - 5px);bottom:-6px;cursor:ns-resize}.handle-sw{left:-6px;bottom:-6px;cursor:nesw-resize}.handle-w{left:-6px;top:calc(50% - 5px);cursor:ew-resize}
.danger-button {color:var(--cockpit-danger);border-color:color-mix(in srgb,var(--cockpit-danger) 55%,var(--line))}
.regions {display:flex;flex-direction:column;gap:8px}
.region-card {border:1px dashed var(--line);border-radius:8px;padding:10px;background:var(--panel)}
.region-grid {grid-template-columns:repeat(auto-fit,minmax(100px,1fr))}
.small-empty {padding:36px 0;font-size:13px}
.empty.small-empty {gap:6px}
.catalog .empty {min-height:140px}
@media(max-width:980px){.catalog-layout{grid-template-columns:1fr}.product-side{border-right:none;border-bottom:1px solid var(--line);padding:0 0 12px;flex-direction:row;flex-wrap:wrap}.product-item{flex:1 1 220px}.variant-row{grid-template-columns:repeat(2,minmax(0,1fr))}.variant-side{grid-column:1/-1}}
@media(max-width:640px){.form-grid,.attributes-grid,.region-grid,.slot-preview{grid-template-columns:1fr}.slot-preview{grid-template-columns:repeat(2,minmax(0,1fr))}.catalog-toolbar{align-items:stretch;flex-direction:column}.catalog-toolbar .primary{align-self:flex-start}}

.template-builder-intro{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:16px 0;padding:14px 16px;border:1px solid color-mix(in srgb,var(--accent) 30%,var(--line));border-radius:8px;background:color-mix(in srgb,var(--accent) 6%,var(--panel))}.template-builder-intro strong{display:block;font-size:14px}.template-builder-intro small{display:block;margin-top:4px;color:var(--muted)}.template-builder-count{white-space:nowrap;color:var(--accent);font-size:12px;border:1px solid color-mix(in srgb,var(--accent) 45%,var(--line));border-radius:999px;padding:5px 9px}
.legacy-template-editor{display:none}
.template-builder-section{margin-top:14px;padding:16px;border:1px solid var(--line);border-radius:9px;background:var(--panel)}.template-builder-section-head{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:14px}.template-builder-section-head>div:first-child{display:flex;align-items:flex-start;gap:10px}.template-section-index{display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--accent);color:#071015;font-size:11px;font-weight:700}.template-builder-section h3{margin:0;font-size:15px}.template-builder-section-head small{display:block;margin-top:4px;color:var(--muted)}.template-section-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.template-section-actions button{display:inline-flex;align-items:center;gap:6px;padding:7px 10px;font-size:12px}
.template-image-grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px}
.template-image-card {display:flex;flex-direction:column;min-width:0;overflow:hidden;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}
.template-image-preview {position:relative;display:grid;place-items:center;aspect-ratio:1;overflow:hidden;color:var(--muted);font-size:12px}
.template-image-preview>.asset-preview,.sku-image-preview>.asset-preview,.detail-image-preview>.asset-preview {position:absolute;inset:0}
.template-image-preview>b {position:absolute;left:8px;top:8px;display:flex;align-items:center;gap:4px;padding:4px 8px;border-radius:6px;background:rgba(7,16,21,.78);color:#fff;font-size:11px}
.template-image-preview>.cover-badge {background:var(--accent);color:var(--cockpit-bg)}
.template-image-preview>.cover-badge svg {width:12px;height:12px}
.template-image-card-body {display:grid;grid-template-columns:minmax(0,1fr);gap:5px;padding:8px 10px 10px}
.template-image-title {display:flex;align-items:center;justify-content:space-between;min-height:26px;font-size:13px}
.template-image-title button {gap:4px;white-space:nowrap;height:26px;padding:0 5px;border:0;border-radius:5px;color:var(--accent);background:transparent;font-size:12px}
.template-image-title button svg {width:14px;height:14px}
.template-image-card-body small,.sku-image-content small,.detail-image-content small {overflow:hidden;color:var(--muted);text-overflow:ellipsis;white-space:nowrap}
.template-image-card-body select,.sku-image-content select,.detail-image-content select {width:100%;min-width:0}
.template-image-card-body select {height:34px;padding:0 7px;font-size:12px;text-overflow:ellipsis}
.template-image-card-actions {display:grid;grid-template-columns:1fr 64px 32px;gap:6px;margin-top:auto;padding:0 10px 10px}
.template-image-card-actions button {height:32px;gap:5px;padding:0;white-space:nowrap;border-radius:6px;font-size:12px;color:var(--cockpit-text)}
.template-image-card-actions svg {width:15px;height:15px}
.template-image-card-actions .danger-button {color:var(--muted)}
.template-image-order {display:grid;grid-template-columns:1fr 1fr}
.template-image-order button:first-child {border-radius:6px 0 0 6px}
.template-image-order button:last-child {border-radius:0 6px 6px 0;margin-left:-1px}
.template-image-order button:disabled {opacity:1;color:color-mix(in srgb,var(--muted) 38%,transparent)}
.template-image-order button:is(:hover,:focus-visible) {z-index:1}
.template-image-title button:hover,.template-image-card-actions button:enabled:hover {color:var(--accent);background:var(--soft);border-color:var(--accent)}
.template-image-card-actions .danger-button:enabled:hover {color:var(--cockpit-danger);border-color:var(--cockpit-danger);background:color-mix(in srgb,var(--cockpit-danger) 10%,transparent)}
.text-button {display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:6px;padding:6px 8px;background:transparent;color:var(--cockpit-text);font-size:12px}
.text-button:hover {border-color:var(--accent);color:var(--accent)}
.template-section-empty{display:grid;place-items:center;gap:6px;min-height:130px;padding:18px;border:1px dashed var(--line);border-radius:8px;color:var(--muted);text-align:center}.template-section-empty span{color:var(--cockpit-text);font-size:13px}.template-section-empty small{font-size:12px}
.sku-image-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}.sku-image-card{display:grid;grid-template-columns:82px minmax(0,1fr) auto;gap:10px;align-items:center;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}.sku-image-preview{position:relative;display:grid;place-items:center;aspect-ratio:1;overflow:hidden;border-radius:6px;color:var(--muted);font-size:11px}.sku-image-content{display:grid;gap:5px;min-width:0}.sku-image-content strong{font-size:13px}.text-button{justify-self:start;padding:4px 0;border:0}.sku-image-card>.icon-button{width:28px;height:28px;padding:5px}
.detail-image-list{display:grid;gap:9px}.detail-image-row{display:grid;grid-template-columns:76px minmax(0,1fr) auto auto;gap:12px;align-items:center;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}.detail-image-preview{position:relative;display:grid;place-items:center;aspect-ratio:1;overflow:hidden;border-radius:6px;color:var(--muted);font-size:11px}.detail-image-content{display:grid;gap:5px;min-width:0}.detail-image-content strong{font-size:13px}.detail-image-row>button:not(.icon-button){display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:6px;padding:6px 8px;background:transparent;color:var(--cockpit-text);font-size:12px}.detail-image-row>button:not(.icon-button):hover{border-color:var(--accent);color:var(--accent)}.advanced-template-settings{margin-top:14px;border:1px dashed var(--line);border-radius:8px;background:color-mix(in srgb,var(--cockpit-input) 55%,transparent)}.advanced-template-settings summary{cursor:pointer;padding:11px 13px;color:var(--muted);font-size:12px}.advanced-template-body{padding:0 13px 13px}.advanced-slot-row{padding:12px 0;border-top:1px solid var(--line)}.advanced-slot-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.advanced-slot-head>div{display:flex;align-items:center;gap:6px}.advanced-slot-fields{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:10px;margin:10px 0}.advanced-slot-fields label{display:grid;gap:5px}.advanced-slot-fields span{color:var(--muted);font-size:11px}.advanced-region-list{display:grid;gap:8px}
.material-dialog-backdrop{z-index:20}.template-picker-dialog{width:min(760px,calc(100vw - 32px));max-height:min(760px,calc(100vh - 40px));display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line);border-radius:10px;background:var(--panel);box-shadow:0 22px 70px rgba(0,0,0,.35)}.template-picker-body{overflow:auto;padding:16px}.template-picker-help{margin:0 0 14px;color:var(--muted);font-size:13px}.template-picker-controls{display:flex;align-items:center;gap:10px;margin-bottom:14px}.template-picker-controls label{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:12px}.template-picker-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}.template-picker-card{position:relative;display:grid;grid-template-columns:minmax(0,1fr);gap:6px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input);color:var(--cockpit-text);text-align:left}.template-picker-card:hover,.template-picker-card.selected{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,var(--cockpit-input))}.template-picker-card strong,.template-picker-card small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.template-picker-card small{color:var(--muted);font-size:11px}.template-picker-preview{position:relative;display:block;width:100%;aspect-ratio:1;overflow:hidden;border-radius:6px;background:#25384a}.template-picker-preview>.asset-preview{position:absolute;inset:0}.template-picker-check{position:absolute;z-index:1;right:10px;top:10px;display:grid;place-items:center;width:22px;height:22px;border:1px solid var(--line);border-radius:50%;background:var(--panel);color:var(--accent)}.template-picker-selected{color:var(--muted);font-size:12px}.template-upload-dropzone{display:grid;place-items:center;gap:8px;width:100%;min-height:170px;border:1px dashed color-mix(in srgb,var(--accent) 55%,var(--line));border-radius:8px;background:color-mix(in srgb,var(--accent) 5%,var(--cockpit-input));color:var(--cockpit-text);cursor:pointer}.template-upload-dropzone:hover:not(:disabled){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--cockpit-input))}.template-upload-dropzone small{color:var(--muted)}.template-upload-file-list{display:grid;gap:6px;margin-top:12px}.template-upload-file{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);font-size:12px}.template-upload-file span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.template-upload-file small{margin-left:auto;color:var(--muted)}.template-upload-toggle{display:flex;align-items:flex-start;gap:8px;margin-top:14px;padding:11px 12px;border:1px solid var(--line);border-radius:7px;background:var(--cockpit-input);font-size:13px}.template-upload-toggle>input{flex:0 0 auto;margin-top:2px}.template-upload-toggle>span{display:grid;gap:3px;min-width:0}.template-upload-toggle>span strong{font-weight:600;color:var(--cockpit-text)}.template-upload-toggle>span small{color:var(--muted);font-size:11px}
@media(max-width:720px){.template-builder-section-head{align-items:stretch;flex-direction:column}.template-section-actions{justify-content:flex-start}.template-builder-intro{align-items:flex-start;flex-direction:column}.sku-image-card{grid-template-columns:68px minmax(0,1fr) auto}.detail-image-row{grid-template-columns:64px minmax(0,1fr) auto}.detail-image-row>.icon-button{grid-column:3;grid-row:1}.detail-image-row>button:not(.icon-button){grid-column:2;justify-self:start}.advanced-slot-fields{grid-template-columns:1fr}}
.scheme-library{border:1px solid var(--line);border-radius:8px;background:var(--panel);padding:14px;margin-bottom:14px}
.scheme-library-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.scheme-library-head h3{margin:0 0 4px;font-size:15px}
.scheme-library-head small{display:block;color:var(--muted);font-size:12px}
.scheme-library-head button{display:inline-flex;align-items:center;gap:6px}
.scheme-library-empty{padding:12px 14px;border:1px dashed var(--line);border-radius:7px;color:var(--muted);font-size:12px}
.scheme-strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(310px,100%),1fr));gap:12px}
.scheme-card{display:grid;grid-template-columns:76px minmax(0,1fr);gap:11px;align-items:center;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--cockpit-input)}
.scheme-card-thumb{position:relative;width:76px;aspect-ratio:1;border-radius:6px;overflow:hidden;background:#fff;border:1px solid var(--line)}
.scheme-card-thumb .asset-preview{width:100%;height:100%}
.scheme-card-info{display:flex;flex-direction:column;gap:4px;min-width:0}
.scheme-card-info strong{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.scheme-card-info small{font-size:11px;color:var(--muted)}
.scheme-card-actions{display:flex;align-items:center;gap:6px;margin-top:4px}
.catalog .scheme-card-actions .material-card-action{white-space:nowrap;padding:7px 10px}
.catalog .scheme-card-actions .material-card-action svg{flex:none}
.catalog .scheme-card-actions .icon-button{flex:none}
.material-preview-box{position:relative;aspect-ratio:1;min-height:200px;background:#fff;overflow:hidden}
.material-preview-box .asset-preview{width:100%;height:100%;min-height:200px}
.card-region-overlay{position:absolute;box-sizing:border-box;border:1.5px dashed var(--frame-color);background:color-mix(in srgb,var(--frame-color) 18%,transparent);pointer-events:none;z-index:2}
.scheme-pill{display:block;width:100%;margin-top:6px;padding:4px 7px;border:1px solid color-mix(in srgb,var(--accent) 45%,var(--line));border-radius:6px;background:var(--soft);color:var(--accent);font-size:11px;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.scheme-pill:hover{filter:brightness(1.08)}
.slot-region-bar{display:flex;align-items:center;justify-content:space-between;min-width:0;gap:6px;margin:2px 0}
.slot-region-badge{overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--accent);background:var(--soft);border:1px solid color-mix(in srgb,var(--accent) 35%,var(--line));border-radius:999px;padding:2px 7px;white-space:nowrap}
.slot-region-edit-btn{padding:3px 7px!important;font-size:11px!important;border-radius:5px;border:1px solid var(--line);background:transparent;color:var(--cockpit-text);white-space:nowrap}
.slot-region-edit-btn:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}
</style>
