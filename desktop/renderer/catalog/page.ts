/**
 * P06 商品库本地页面状态与纯逻辑编排。
 *
 * 规则全部由调用方传入 TASK-017～022 的纯函数（CatalogRules），本文件仅负责：
 * - 本地商品、规格与模板版本状态（浏览器本地会话可持久化）；
 * - 草稿隔离、切换恢复、损坏数据清理；
 * - 将规则错误整理成可定位到字段的中文提示。
 * 不访问真实接口、Node 环境变量或任意文件。
 */
import type {FieldPrecheckOptions, FieldPrecheckResult, FieldSpec} from './fields'
import type {StyleEditorState, StyleScope, StyleValidationResult} from './style'
import type {ResolvedVariant, VariantResolution} from './variants'
import type {
  ImageKind,
  Placement,
  Side,
  TemplateCoverage,
  TemplateRegionIn,
  TemplateRuleContext,
  TemplateSlotIn,
  TemplateValidationResult,
  TemplateWrite,
} from './templates'
import type {
  Template,
  TemplateEditBase,
  TemplateEditDecision,
} from './versions'

export type CatalogStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type CatalogRules = {
  validateStyleBase(input: unknown, fieldSpec?: FieldSpec | null): StyleValidationResult
  switchStyleContext(state: StyleEditorState, next: Partial<StyleScope>): StyleEditorState
  resolveSelectedVariants(styleCode: unknown, selected: unknown): VariantResolution
  precheckFields(fieldSpec: unknown, attributes: unknown, options?: FieldPrecheckOptions): FieldPrecheckResult
  validateTemplateWrite(input: unknown, context: TemplateRuleContext): TemplateValidationResult
  captureTemplateEditBase(template: Template): TemplateEditBase
  pickLatestTemplateVersion(templates: readonly Template[], styleId: string, setKey: string): Template | null
  decideTemplateEdit(input: unknown): TemplateEditDecision
}

export const CATALOG_STORAGE_KEY = 'tapams.p06.catalog.v1'

/** 本地脱敏字段字典；不是平台真实字段，仅用于演示字段校验与条件属性。 */
export const LOCAL_FIELD_SPEC: FieldSpec = {
  schema_version: 'catalog-v1',
  max_image_bytes: 2_000_000,
  fields: [
    {key: 'fabric', label: '面料', type: 'text', required: true},
    {
      key: 'season',
      label: '季节',
      type: 'option',
      required: false,
      options: [
        {value: 'summer', label: '夏季'},
        {value: 'winter', label: '冬季'},
      ],
    },
    {
      key: 'care',
      label: '洗护方式',
      type: 'multi_option',
      required: false,
      options: [
        {value: 'wash', label: '水洗'},
        {value: 'dry', label: '干燥'},
        {value: 'iron', label: '熨烫'},
      ],
    },
    {key: 'organic', label: '有机棉', type: 'boolean', required: false},
    {key: 'gsm', label: '面料克重', type: 'decimal', required: false, unit: 'g/m²'},
    {key: 'pack_qty', label: '每包件数', type: 'integer', required: false},
  ],
}

export type LocalBaseAsset = {
  id: string
  label: string
  kind: ImageKind
  color: string
}

/** 本地底图替身，只用于槽位校验与页面预览，不读取任何本机文件。 */
export const LOCAL_BASE_ASSETS: readonly LocalBaseAsset[] = Object.freeze([
  {id: '10000000-0000-4000-8000-000000000101', label: '正面底图 A', kind: 'main', color: '#3b6ea8'},
  {id: '10000000-0000-4000-8000-000000000102', label: '背面底图 B', kind: 'main', color: '#6c5ca8'},
  {id: '10000000-0000-4000-8000-000000000103', label: '详情底图 C', kind: 'detail', color: '#3d8a7a'},
])

export type TemplateDraft = {
  product_id: string
  set_key: string
  name: string
  slots: TemplateSlotIn[]
  required_sides: Side[]
  is_new_set: boolean
  base: TemplateEditBase | null
  version_conflict?: boolean
}

export type ProductDraft = {
  style_code: string
  name: string
  platform: string
  site: string
  category_id: string
  schema_version: string
  price: string
  currency: string
  weight_g: number
  logistics: Record<string, unknown>
  attributes: Record<string, unknown>
  variants: Array<{
    color_code: string
    color_label: string
    size_code: string
    size_label: string
    merchant_sku?: string
  }>
}

export type ProductMaterialKind = 'model' | 'blank' | 'size' | 'detail'

export function displayFileName(fileName: string): string {
  const value = fileName.trim()
  const extensionIndex = value.lastIndexOf('.')
  return extensionIndex > 0 ? value.slice(0, extensionIndex) : value
}

export type ProductMaterial = {
  asset_id: string
  file_name: string
  kind: ProductMaterialKind
  color_code?: string
  side?: 'front' | 'back' | 'pair' | 'unknown'
  processing?: 'print' | 'original' | 'pending'
  region_scheme_id?: string
  sort_no: number
}

export type PrintRegionScheme = {
  id: string
  name: string
  sample_asset_id: string
  regions: TemplateRegionIn[]
}

/**
 * 从历史模板槽位补建商品素材清单。
 *
 * 早期版本只保存了模板槽位，没有保存独立的 product_materials；该函数只做
 * 兼容迁移，不修改模板，也不删除任何素材。相同资产在多个模板中被引用时只保留一条。
 */
export function deriveProductMaterialsFromTemplates(templates: readonly Template[]): ProductMaterial[] {
  const seen = new Set<string>()
  const materials: ProductMaterial[] = []
  for (const template of templates) {
    for (const slot of template.slots) {
      const assetId = typeof slot.base_asset_id === 'string' ? slot.base_asset_id.trim() : ''
      if (!assetId || seen.has(assetId)) continue
      seen.add(assetId)
      materials.push({
        asset_id: assetId,
        file_name: template.name || '商品素材',
        kind: slot.kind === 'detail' ? 'detail' : slot.kind === 'sku' ? 'blank' : 'model',
        ...(slot.color_code ? {color_code: slot.color_code} : {}),
        side: 'unknown',
        processing: slot.kind === 'detail' ? 'original' : 'pending',
        sort_no: materials.length,
      })
    }
  }
  return materials
}

/** 合并素材登记，按资产 ID 去重，并重新计算排序号。 */
export function mergeProductMaterials(
  current: readonly ProductMaterial[],
  additions: readonly ProductMaterial[],
): ProductMaterial[] {
  const merged: ProductMaterial[] = []
  const seen = new Set<string>()
  for (const item of [...current, ...additions]) {
    const assetId = typeof item.asset_id === 'string' ? item.asset_id.trim() : ''
    if (!assetId || seen.has(assetId)) continue
    seen.add(assetId)
    merged.push({...item, asset_id: assetId, sort_no: merged.length})
  }
  return merged
}

export type ProductRecord = {
  style_version_id?: string
  conflict?: boolean
  id: string
  style_code: string
  name: string
  platform: string
  site: string
  category_id: string
  schema_version: string
  price: string
  currency: string
  weight_g: number
  logistics: Record<string, unknown>
  attributes: Record<string, unknown>
  variants: ResolvedVariant[]
  templates: Template[]
  frozen_templates: Record<string, boolean>
  created_at: string
  updated_at: string
}

export type CatalogState = {
  schema: 1
  products: ProductRecord[]
  product_drafts: Record<string, ProductDraft>
  selected_key: string
  selected_tab: 'product' | 'template'
  template_drafts: Record<string, TemplateDraft>
  active_template_key: string | null
}

export type CatalogFieldError = {
  field: string
  message: string
  code?: string
  side?: string
}

export type CatalogSaveOptions = {
  idGenerator?: () => string
  now?: () => string
  fieldSpec?: FieldSpec
}

export type ProductValidation = {
  ok: boolean
  errors: CatalogFieldError[]
  warnings: CatalogFieldError[]
  resolved: ResolvedVariant[]
}

export type ProductSaveResult =
  | {ok: true; product: ProductRecord; warnings: CatalogFieldError[]}
  | {ok: false; errors: CatalogFieldError[]; warnings: CatalogFieldError[]}

export type TemplateValidation = {
  ok: boolean
  errors: CatalogFieldError[]
  coverage: TemplateCoverage | null
}

export type TemplateSaveResult =
  | {
      ok: true
      action: 'created' | 'overwrite' | 'create_version'
      template: Template
      coverage: TemplateCoverage | null
    }
  | {
      ok: false
      action: 'blocked_frozen' | 'reload' | 'reject'
      errors: CatalogFieldError[]
      coverage: TemplateCoverage | null
    }

export type TemplateSaveOptions = CatalogSaveOptions & {
  mode?: 'save' | 'save_as_new'
  product_id?: string
  key?: string
}

export type TemplateFreezeResult =
  | {ok: true; template: Template}
  | {ok: false; errors: CatalogFieldError[]}

export type TemplateEditorOpenResult =
  | {ok: true; key: string; draft: TemplateDraft}
  | {ok: false; errors: CatalogFieldError[]}

export type TemplateSetSummary = {
  set_key: string
  latest: Template
  versions: Template[]
  frozen: boolean
}

export type LoadCatalogResult = {
  state: CatalogState
  notice: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function defaultNow(): string {
  return new Date().toISOString()
}

function defaultId(): string {
  const crypto = globalThis.crypto
  if (crypto && typeof crypto.randomUUID === 'function') return 'local-' + crypto.randomUUID()
  return 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function dedupeErrors(errors: CatalogFieldError[]): CatalogFieldError[] {
  const seen = new Set<string>()
  const result: CatalogFieldError[] = []
  for (const error of errors) {
    const key = `${error.field}|${error.code ?? ''}|${error.message}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(error)
  }
  return result
}

function defaultAttributes(): Record<string, unknown> {
  return {fabric: '', season: '', care: [], organic: false, gsm: '', pack_qty: null}
}

export function emptyProductDraft(): ProductDraft {
  return {
    style_code: '',
    name: '',
    platform: '',
    site: '',
    category_id: '',
    schema_version: LOCAL_FIELD_SPEC.schema_version,
    price: '',
    currency: 'CNY',
    weight_g: 180,
    logistics: {originCurrency:'CNY'},
    attributes: defaultAttributes(),
    variants: [{color_code: '', color_label: '', size_code: '', size_label: ''}],
  }
}

export function draftFromProduct(product: ProductRecord): ProductDraft {
  return {
    style_code: product.style_code,
    name: product.name,
    platform: product.platform,
    site: product.site,
    category_id: product.category_id,
    schema_version: product.schema_version,
    price: product.price,
    currency: product.currency,
    weight_g: product.weight_g,
    logistics: cloneJson(product.logistics),
    attributes: cloneJson(product.attributes),
    variants: product.variants.map(variant => ({
      color_code: variant.color_code,
      color_label: variant.color_label,
      size_code: variant.size_code,
      size_label: variant.size_label,
      ...(variant.merchant_sku ? {merchant_sku: variant.merchant_sku} : {}),
    })),
  }
}

function defaultState(): CatalogState {
  return {
    schema: 1,
    products: [],
    product_drafts: {new: emptyProductDraft()},
    selected_key: 'new',
    selected_tab: 'product',
    template_drafts: {},
    active_template_key: null,
  }
}

export function createMemoryStorage(initial: Record<string, string> = {}): CatalogStorage {
  const data = new Map<string, string>(Object.entries(initial))
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) ?? null : null
    },
    setItem(key, value) {
      data.set(key, value)
    },
    removeItem(key) {
      data.delete(key)
    },
  }
}

function isProductDraft(value: unknown): value is ProductDraft {
  return isRecord(value)
    && typeof value.style_code === 'string'
    && typeof value.name === 'string'
    && typeof value.platform === 'string'
    && typeof value.site === 'string'
    && typeof value.category_id === 'string'
    && typeof value.schema_version === 'string'
    && typeof value.price === 'string'
    && typeof value.currency === 'string'
    && typeof value.weight_g === 'number'
    && isRecord(value.logistics)
    && isRecord(value.attributes)
    && Array.isArray(value.variants)
    && value.variants.every(item => isRecord(item))
}

function isTemplateDraft(value: unknown): value is TemplateDraft {
  return isRecord(value)
    && typeof value.product_id === 'string'
    && typeof value.set_key === 'string'
    && typeof value.name === 'string'
    && Array.isArray(value.slots)
    && Array.isArray(value.required_sides)
    && typeof value.is_new_set === 'boolean'
    && (value.base === null || isRecord(value.base))
}

function isProductRecord(value: unknown): value is ProductRecord {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.style_code === 'string'
    && typeof value.name === 'string'
    && typeof value.platform === 'string'
    && typeof value.site === 'string'
    && typeof value.category_id === 'string'
    && typeof value.schema_version === 'string'
    && typeof value.price === 'string'
    && typeof value.currency === 'string'
    && typeof value.weight_g === 'number'
    && isRecord(value.logistics)
    && isRecord(value.attributes)
    && Array.isArray(value.variants)
    && Array.isArray(value.templates)
    && isRecord(value.frozen_templates)
    && typeof value.created_at === 'string'
    && typeof value.updated_at === 'string'
}

function isValidCatalogState(value: unknown): value is CatalogState {
  if (!isRecord(value) || value.schema !== 1) return false
  if (!Array.isArray(value.products) || !value.products.every(isProductRecord)) return false
  if (!isRecord(value.product_drafts)) return false
  if (!Object.values(value.product_drafts).every(isProductDraft)) return false
  if (typeof value.selected_key !== 'string') return false
  if (value.selected_tab !== 'product' && value.selected_tab !== 'template') return false
  if (!isRecord(value.template_drafts)) return false
  if (!Object.values(value.template_drafts).every(isTemplateDraft)) return false
  if (value.active_template_key !== null && typeof value.active_template_key !== 'string') return false
  return true
}

/** 从本地会话恢复；数据不存在时返回空状态，结构损坏时清空并给出提示。 */
export function loadCatalogState(storage: CatalogStorage): LoadCatalogResult {
  let raw: string | null
  try {
    raw = storage.getItem(CATALOG_STORAGE_KEY)
  } catch {
    return {state: defaultState(), notice: '无法读取本地商品库草稿，已使用空状态。'}
  }
  if (raw === null || raw === '') return {state: defaultState(), notice: ''}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && ['publish','size','detail'].includes(String(parsed.selected_tab))) parsed.selected_tab = 'product'
    if (!isValidCatalogState(parsed)) throw new Error('invalid_catalog_state')
    const state = parsed
    if (!state.product_drafts.new) state.product_drafts.new = emptyProductDraft()
    if (state.selected_key !== 'new' && !state.products.some(product => product.id === state.selected_key)) {
      state.selected_key = 'new'
      state.selected_tab = 'product'
    }
    if (state.selected_key === 'new') {
      state.selected_tab = 'product'
    } else if (!state.product_drafts[state.selected_key]) {
      const product = state.products.find(item => item.id === state.selected_key)
      if (product) state.product_drafts[state.selected_key] = draftFromProduct(product)
    }
    if (state.active_template_key !== null && !state.template_drafts[state.active_template_key]) {
      state.active_template_key = null
    }
    return {state, notice: ''}
  } catch {
    try {
      storage.removeItem(CATALOG_STORAGE_KEY)
    } catch {
      // 存储不可用时仍返回干净状态。
    }
    return {state: defaultState(), notice: '本地商品库草稿数据损坏，已清空并恢复默认状态。'}
  }
}

export function saveCatalogState(storage: CatalogStorage, state: CatalogState): boolean {
  try {
    storage.setItem(CATALOG_STORAGE_KEY, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

export function findProduct(state: CatalogState, productId: string | null | undefined): ProductRecord | undefined {
  if (!productId) return undefined
  return state.products.find(product => product.id === productId)
}

export function selectedProduct(state: CatalogState): ProductRecord | undefined {
  return findProduct(state, state.selected_key)
}

export function selectCatalogKey(state: CatalogState, key: string): boolean {
  if (key === 'new') {
    if (!state.product_drafts.new) state.product_drafts.new = emptyProductDraft()
    state.selected_key = 'new'
    state.selected_tab = 'product'
    return true
  }
  const product = findProduct(state, key)
  if (!product) return false
  if (!state.product_drafts[key]) state.product_drafts[key] = draftFromProduct(product)
  state.selected_key = key
  return true
}

export function selectCatalogTab(state: CatalogState, tab: CatalogState['selected_tab']): boolean {
  if (tab !== 'product' && !selectedProduct(state)) return false
  state.selected_tab = tab
  return true
}

export function startNewProduct(state: CatalogState): ProductDraft {
  if (!state.product_drafts.new) state.product_drafts.new = emptyProductDraft()
  state.selected_key = 'new'
  state.selected_tab = 'product'
  return state.product_drafts.new
}

export function resetProductDraft(state: CatalogState): ProductDraft {
  const key = state.selected_key
  if (key === 'new') {
    state.product_drafts.new = emptyProductDraft()
    return state.product_drafts.new
  }
  const product = findProduct(state, key)
  if (product) {
    state.product_drafts[key] = draftFromProduct(product)
    return state.product_drafts[key]
  }
  state.selected_key = 'new'
  state.selected_tab = 'product'
  state.product_drafts.new = emptyProductDraft()
  return state.product_drafts.new
}

export function activeProductDraft(state: CatalogState): ProductDraft {
  const key = state.selected_key
  if (!state.product_drafts[key]) {
    const product = findProduct(state, key)
    state.product_drafts[key] = product ? draftFromProduct(product) : emptyProductDraft()
  }
  return state.product_drafts[key]
}

function colorMaps(attributes: ProductDraft['attributes']) {
  const maps = [attributes.plain_options, attributes.option_prices]
  for (const metadata of [attributes.miaoshou_metadata, attributes.pending_tk]) {
    if (!isRecord(metadata) || !isRecord(metadata.choices)) continue
    const color = metadata.choices.color
    if (isRecord(color)) maps.push(color.values)
  }
  return maps.filter(isRecord)
}

export function colorEditError(draft: ProductDraft, from: string, code: string, name: string) {
  if (!code.trim()) return '请输入颜色编码'
  if (/\s/.test(code)) return '颜色编码不能包含空格'
  if (/[+@]/.test(code)) return '颜色编码不能包含 + 或 @'
  if (!name.trim()) return '请输入颜色名称'
  if (!draft.variants.some(v => v.color_code === from)) return '颜色已变更，请重新选择'
  if (from !== code && (Object.hasOwn(Object.prototype, code) || draft.variants.some(v => v.color_code === code)
      || colorMaps(draft.attributes).some(map => Object.hasOwn(map, code)))) {
    return '颜色编码已被占用，请换一个编码'
  }
  return ''
}

// 同一色码下的所有尺码一起变更。仅更新草稿，不改已保存的版本。
export function editDraftColor(draft: ProductDraft, from: string, code: string, name: string) {
  const error = colorEditError(draft, from, code, name)
  if (error) return error
  for (const row of draft.variants) {
    if (row.color_code !== from) continue
    row.color_code = code
    row.color_label = name.trim()
  }
  if (from === code) return ''
  const attrs = draft.attributes
  if (Array.isArray(attrs.excluded_variants)) {
    attrs.excluded_variants = attrs.excluded_variants.map(key =>
      typeof key === 'string' && key.startsWith(from + '+') ? code + key.slice(from.length) : key)
  }
  if (Array.isArray(attrs.plain_colors)) {
    attrs.plain_colors = attrs.plain_colors.map(value => value === from ? code : value)
  }
  for (const map of colorMaps(attrs)) {
    if (!Object.hasOwn(map, from)) continue
    map[code] = map[from]
    delete map[from]
  }
  return ''
}

export function addVariantRow(draft: ProductDraft): void {
  draft.variants.push({color_code: '', color_label: '', size_code: '', size_label: ''})
}

export function removeVariantRow(draft: ProductDraft, index: number): void {
  if (index < 0 || index >= draft.variants.length) return
  draft.variants.splice(index, 1)
}

/** 通过 style.switchStyleContext 处理平台/站点/类目/字段版本切换，变更时清空旧属性。 */
export function applyProductContext(
  state: CatalogState,
  rules: CatalogRules,
  key: string,
  patch: Partial<StyleScope>,
): ProductDraft | null {
  const draft = state.product_drafts[key]
  if (!draft) return null
  const stateInput: StyleEditorState = {
    style_code: draft.style_code,
    name: draft.name,
    platform: draft.platform,
    site: draft.site,
    category_id: draft.category_id,
    schema_version: draft.schema_version,
    price: draft.price,
    currency: draft.currency,
    weight_g: draft.weight_g,
    logistics: cloneJson(draft.logistics),
    attributes: cloneJson(draft.attributes),
    variants: cloneJson(draft.variants),
  }
  const next = rules.switchStyleContext(stateInput, patch)
  draft.platform = next.platform
  draft.site = next.site
  draft.category_id = next.category_id
  draft.schema_version = next.schema_version
  draft.attributes = cloneJson(next.attributes)
  draft.logistics = cloneJson(next.logistics)
  return draft
}

export function validateProductDraft(
  draft: ProductDraft,
  rules: CatalogRules,
  fieldSpec: FieldSpec = LOCAL_FIELD_SPEC,
): ProductValidation {
  const errors: CatalogFieldError[] = []
  const warnings: CatalogFieldError[] = []
  const styleResult = rules.validateStyleBase({
    style_code: draft.style_code,
    name: draft.name,
    platform: draft.platform,
    site: draft.site,
    category_id: draft.category_id,
    schema_version: draft.schema_version,
    price: draft.price,
    currency: draft.currency,
    weight_g: draft.weight_g,
    logistics: draft.logistics,
    attributes: draft.attributes,
  })
  if (!styleResult.ok) {
    for (const issue of styleResult.issues) {
      errors.push({field: issue.field, code: issue.code, message: issue.message})
    }
  }
  // Excel 原始商家编码只作本地留档，不属于 VariantIn 的四个可编辑字段。
  const variants = draft.variants.map(({merchant_sku: _original, ...row}) => row)
  const variantResult = rules.resolveSelectedVariants(draft.style_code, variants)
  if (!variantResult.ok) {
    for (const issue of variantResult.errors) {
      errors.push({field: issue.path, code: issue.code, message: issue.message})
    }
  }
  // 只有生产属性使用生产字段字典；模板、图库、可印区域方案和平台配置各自校验并原样保留。
  const internal = new Set(['product_type','product_materials','print_region_schemes','template_asset_ids','template_prices','plain_options','plain_colors','option_prices','excluded_variants','product_detail','size_chart','miaoshou','miaoshou_metadata','pending_tk'])
  const fields = Object.fromEntries(Object.entries(draft.attributes).filter(([key])=>!internal.has(key)))
  const fieldResult = rules.precheckFields(fieldSpec, fields, {
    expected_schema_version: draft.schema_version,
  })
  for (const issue of [...fieldResult.errors, ...fieldResult.pending]) {
    errors.push({field: issue.field, code: issue.code, message: issue.message})
  }
  for (const issue of fieldResult.warnings) {
    warnings.push({field: issue.field, code: issue.code, message: issue.message})
  }
  return {
    ok: errors.length === 0,
    errors: dedupeErrors(errors),
    warnings: dedupeErrors(warnings),
    resolved: variantResult.ok ? variantResult.value : [],
  }
}

export function saveProductDraft(
  state: CatalogState,
  rules: CatalogRules,
  options: CatalogSaveOptions & {key?: string} = {},
): ProductSaveResult {
  const key = options.key ?? state.selected_key
  const draft = state.product_drafts[key]
  if (!draft) {
    return {
      ok: false,
      errors: [{field: 'input', code: 'DRAFT_MISSING', message: '未找到可保存的商品草稿'}],
      warnings: [],
    }
  }
  const validation = validateProductDraft(draft, rules, options.fieldSpec ?? LOCAL_FIELD_SPEC)
  if (!validation.ok) {
    return {ok: false, errors: validation.errors, warnings: validation.warnings}
  }
  const idGenerator = options.idGenerator ?? defaultId
  const now = (options.now ?? defaultNow)()
  const existing = key === 'new' ? undefined : findProduct(state, key)
  const id = existing ? existing.id : idGenerator()
  const baseFields = {
    style_code: draft.style_code,
    name: draft.name,
    platform: draft.platform,
    site: draft.site,
    category_id: draft.category_id,
    schema_version: draft.schema_version,
    price: draft.price,
    currency: draft.currency,
    weight_g: draft.weight_g,
    logistics: cloneJson(draft.logistics),
    attributes: cloneJson(draft.attributes),
  }
  const product: ProductRecord = existing
    ? {
        ...existing,
        ...baseFields,
        variants: validation.resolved.map((variant, index) => ({
          ...variant,
          ...(draft.variants[index]?.merchant_sku ? {merchant_sku: draft.variants[index].merchant_sku} : {}),
        })),
        updated_at: now,
      }
    : {
        id,
        ...baseFields,
        variants: validation.resolved.map((variant, index) => ({
          ...variant,
          ...(draft.variants[index]?.merchant_sku ? {merchant_sku: draft.variants[index].merchant_sku} : {}),
        })),
        templates: [],
        frozen_templates: {},
        created_at: now,
        updated_at: now,
      }
  if (existing) {
    state.products = state.products.map(item => (item.id === id ? product : item))
  } else {
    state.products.push(product)
  }
  if (key === 'new') {
    delete state.product_drafts.new
    state.product_drafts[id] = draftFromProduct(product)
    state.selected_key = id
    if (state.selected_tab === 'template') state.selected_tab = 'product'
  }
  return {ok: true, product, warnings: validation.warnings}
}

export function productValidationErrorsAt(errors: readonly CatalogFieldError[], field: string): CatalogFieldError[] {
  return errors.filter(error => error.field === field)
}

export function templateKey(productId: string, setKey: string, isNew: boolean): string {
  return `${productId}::${isNew ? '*' : setKey}`
}

export function templateDraftKey(productId: string, setKey: string, isNew: boolean): string {
  return templateKey(productId, setKey, isNew)
}

function defaultPlacement(): Placement {
  return {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}
}

function defaultSlot(): TemplateSlotIn {
  return {
    slot_key: 'main',
    kind: 'main',
    base_asset_id: LOCAL_BASE_ASSETS[0].id,
    sort_no: 0,
    regions: [],
  }
}

// 去除服务端回传槽位中附带的展示扩展字段（如 asset_meta），避免严格契约校验报 UNKNOWN_FIELD。
function cleanTemplateSlot(slot: TemplateSlotIn): TemplateSlotIn {
  const cleaned: TemplateSlotIn = {
    slot_key: slot.slot_key,
    kind: slot.kind,
    base_asset_id: slot.base_asset_id,
    sort_no: slot.sort_no,
    regions: cloneJson(slot.regions),
  }
  if (slot.color_code !== undefined) cleaned.color_code = slot.color_code
  return cleaned
}

function cleanTemplateForRules(template: Template): Template {
  return {
    id: template.id,
    style_id: template.style_id,
    set_key: template.set_key,
    name: template.name,
    slots: template.slots.map(cleanTemplateSlot),
    template_version_id: template.template_version_id,
    version_no: template.version_no,
    row_version: template.row_version,
  }
}

function requiredSidesFromSlots(slots: readonly TemplateSlotIn[]): Side[] {
  const sides: Side[] = []
  for (const side of ['front', 'back'] as const) {
    if (slots.some(slot => slot.regions.some(region => region.side === side))) sides.push(side)
  }
  return sides
}

export function nextTemplateSetKey(product: ProductRecord): string {
  let max = 0
  for (const template of product.templates) {
    const match = /^set-(\d+)$/.exec(template.set_key)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `set-${max + 1}`
}

function draftFromTemplate(template: Template, rules: CatalogRules): TemplateDraft {
  return {
    product_id: template.style_id,
    set_key: template.set_key,
    name: template.name,
    slots: template.slots.map(cleanTemplateSlot),
    required_sides: requiredSidesFromSlots(template.slots),
    is_new_set: false,
    base: rules.captureTemplateEditBase(template),
  }
}

function matchesTemplate(draft: TemplateDraft, template: Template, allowLegacyRegions = false): boolean {
  if (draft.name !== template.name || draft.slots.length !== template.slots.length) return false
  if (draft.required_sides.join() !== requiredSidesFromSlots(template.slots).join()) return false
  return draft.slots.every((slot, i) => {
    const saved = template.slots[i]
    if (slot.slot_key !== saved.slot_key || slot.base_asset_id !== saved.base_asset_id ||
        slot.kind !== saved.kind || slot.color_code !== saved.color_code || slot.sort_no !== saved.sort_no) return false
    if (!Array.isArray(slot.regions)) return false
    if (slot.regions.length === saved.regions.length) return JSON.stringify(slot.regions) === JSON.stringify(saved.regions)
    // 旧缓存可能只剩新版快照。仅兼容从无部位名的正背面框升级到多部位的情况。
    return allowLegacyRegions && slot.regions.length > 0 && slot.regions.length < saved.regions.length &&
      slot.regions.every(region => !region.part) && saved.regions.slice(slot.regions.length).every(region => region.part) &&
      JSON.stringify(slot.regions) === JSON.stringify(saved.regions.slice(0, slot.regions.length))
  })
}

// 套系刷新时一并处理尚未展开的草稿。原位保存只会增加行版本，另存才会增加套系版本。
export function syncTemplateDrafts(state: CatalogState, rules: CatalogRules, product: ProductRecord, incoming: Template[]): void {
  for (const setKey of new Set(incoming.map(t => t.set_key))) {
    const key = templateDraftKey(product.id, setKey, false)
    const draft = state.template_drafts[key]
    const base = draft?.base
    if (!base || draft.is_new_set || draft.product_id !== product.id || draft.set_key !== setKey ||
        base.style_id !== product.id || base.set_key !== setKey) continue
    const latest = rules.pickLatestTemplateVersion(incoming, product.id, setKey)
    if (!latest || !latest.slots.length) continue
    const updatedInPlace = latest.version_no === base.version_no && latest.template_version_id === base.template_version_id &&
      latest.row_version > base.row_version
    if (!updatedInPlace && latest.version_no <= base.version_no) continue
    const previous = product.templates.find(t => t.style_id === product.id && t.set_key === setKey &&
      t.template_version_id === base.template_version_id && t.row_version === base.row_version && t.version_no === base.version_no)
    if ((previous && matchesTemplate(draft, previous)) || matchesTemplate(draft, latest, !previous && !draft.version_conflict)) {
      state.template_drafts[key] = draftFromTemplate(latest, rules)
    } else {
      // 下一次刷新时旧快照已被替换，不能再将用户主动删除的区域判断为历史缺失。
      draft.version_conflict = true
    }
  }
}

export function openTemplateEditor(
  state: CatalogState,
  rules: CatalogRules,
  productId: string,
  setKey: string | null = null,
): TemplateEditorOpenResult {
  const product = findProduct(state, productId)
  if (!product) {
    return {ok: false, errors: [{field: 'product', code: 'NOT_FOUND', message: '商品不存在，无法维护模板'}]}
  }
  if (setKey === null) {
    const key = templateKey(product.id, '*', true)
    let draft = state.template_drafts[key]
    if (!draft) {
      const nextKey = nextTemplateSetKey(product)
      draft = {
        product_id: product.id,
        set_key: nextKey,
        name: `新模板 ${nextKey}`,
        slots: [defaultSlot()],
        required_sides: [],
        is_new_set: true,
        base: null,
      }
      state.template_drafts[key] = draft
    }
    state.selected_key = product.id
    state.selected_tab = 'template'
    state.active_template_key = key
    return {ok: true, key, draft}
  }
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, setKey)
  if (!latest) {
    return {
      ok: false,
      errors: [{field: 'set_key', code: 'TEMPLATE_NOT_FOUND', message: `未找到模板套系 ${setKey}`}],
    }
  }
  const key = templateDraftKey(product.id, setKey, false)
  let draft = state.template_drafts[key]
  if (!draft) {
    draft = draftFromTemplate(latest, rules)
    state.template_drafts[key] = draft
  }
  state.selected_key = product.id
  state.selected_tab = 'template'
  state.active_template_key = key
  return {ok: true, key, draft}
}

export function activeTemplateDraft(state: CatalogState): TemplateDraft | null {
  if (!state.active_template_key) return null
  return state.template_drafts[state.active_template_key] ?? null
}

export function closeTemplateEditor(state: CatalogState, discard = false): void {
  const key = state.active_template_key
  if (key && discard) delete state.template_drafts[key]
  state.active_template_key = null
}

export function reloadTemplateDraft(
  state: CatalogState,
  rules: CatalogRules,
  productId: string,
  key?: string,
): TemplateEditorOpenResult {
  const product = findProduct(state, productId)
  const mapKey = key ?? state.active_template_key
  if (!product || !mapKey) {
    return {ok: false, errors: [{field: 'template', code: 'NOT_FOUND', message: '未找到可重新加载的模板'}]}
  }
  const draft = state.template_drafts[mapKey]
  if (!draft || draft.is_new_set) {
    return {ok: false, errors: [{field: 'template', code: 'NOT_FOUND', message: '新模板套系无需重新加载'}]}
  }
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, draft.set_key)
  if (!latest) {
    return {
      ok: false,
      errors: [{field: 'set_key', code: 'TEMPLATE_NOT_FOUND', message: `未找到模板套系 ${draft.set_key}`}],
    }
  }
  Object.assign(draft, draftFromTemplate(latest, rules))
  delete draft.version_conflict
  state.active_template_key = mapKey
  state.selected_key = product.id
  state.selected_tab = 'template'
  return {ok: true, key: mapKey, draft}
}

export function validateTemplateDraft(
  state: CatalogState,
  rules: CatalogRules,
  productId: string,
  key?: string,
): TemplateValidation {
  const product = findProduct(state, productId)
  const draftKey = key ?? state.active_template_key
  const draft = draftKey ? state.template_drafts[draftKey] : undefined
  if (!product || !draft) {
    return {
      ok: false,
      errors: [{field: 'template', code: 'DRAFT_MISSING', message: '未找到可校验的模板草稿'}],
      coverage: null,
    }
  }
  const productDraft = state.product_drafts[product.id]
  const registeredMaterialIDs = productDraft?.attributes && Array.isArray(productDraft.attributes.product_materials)
    ? productDraft.attributes.product_materials
      .map((item: unknown) => {
        if (!item || typeof item !== 'object') return ''
        const assetID = (item as {asset_id?: unknown}).asset_id
        return typeof assetID === 'string' ? assetID.trim() : ''
      })
      .filter(Boolean)
    : []
  const templateOnlyAssetIDs = productDraft?.attributes && Array.isArray(productDraft.attributes.template_asset_ids)
    ? productDraft.attributes.template_asset_ids
      .map((item: unknown) => typeof item === 'string' ? item.trim() : '')
      .filter(Boolean)
    : []
  const existingTemplateAssetIDs = product.templates
    .flatMap(template => template.slots)
    .map(slot => typeof slot.base_asset_id === 'string' ? slot.base_asset_id.trim() : '')
    .filter(Boolean)
  const context: TemplateRuleContext = {
    allowedColorCodes: Array.from(new Set(product.variants.map(variant => variant.color_code))),
    // 商品素材与当前模板刚上传的独立底图都可以作为槽位引用；模板不应强制素材必须另存到图库。
    baseAssetIds: Array.from(new Set([...LOCAL_BASE_ASSETS.map(asset => asset.id), ...registeredMaterialIDs, ...templateOnlyAssetIDs, ...existingTemplateAssetIDs])),
    requiredSides: draft.required_sides,
  }
  const write: TemplateWrite = {
    set_key: draft.set_key,
    name: draft.name,
    slots: draft.slots.map(cleanTemplateSlot),
  }
  const validation = rules.validateTemplateWrite(write, context)
  const errors: CatalogFieldError[] = validation.issues.map(issue => ({
    field: issue.path,
    code: issue.code,
    message: issue.message,
    ...(issue.side ? {side: issue.side} : {}),
  }))
  if (draft.is_new_set && product.templates.some(template => template.set_key === draft.set_key)) {
    errors.push({
      field: 'set_key',
      code: 'DUPLICATE_SET_KEY',
      message: `套系键 ${draft.set_key} 已存在，请更换或编辑已有套系`,
    })
  }
  const deduped = dedupeErrors(errors)
  return {ok: deduped.length === 0, errors: deduped, coverage: validation.coverage}
}

export function saveTemplateDraft(
  state: CatalogState,
  rules: CatalogRules,
  options: TemplateSaveOptions = {},
): TemplateSaveResult {
  const draftKey = options.key ?? state.active_template_key
  const draft = draftKey ? state.template_drafts[draftKey] : undefined
  if (!draft) {
    return {
      ok: false,
      action: 'reject',
      errors: [{field: 'template', code: 'DRAFT_MISSING', message: '未找到可保存的模板草稿'}],
      coverage: null,
    }
  }
  const product = findProduct(state, options.product_id ?? draft.product_id)
  if (!product) {
    return {
      ok: false,
      action: 'reject',
      errors: [{field: 'product', code: 'NOT_FOUND', message: '商品不存在，无法保存模板'}],
      coverage: null,
    }
  }
  const validation = validateTemplateDraft(state, rules, product.id, draftKey ?? undefined)
  if (!validation.ok) {
    return {ok: false, action: 'reject', errors: validation.errors, coverage: validation.coverage}
  }
  const idGenerator = options.idGenerator ?? defaultId
  const now = (options.now ?? defaultNow)()

  if (draft.is_new_set) {
    const template: Template = {
      id: idGenerator(),
      style_id: product.id,
      set_key: draft.set_key,
      name: draft.name,
      slots: draft.slots.map(cleanTemplateSlot),
      template_version_id: idGenerator(),
      version_no: 1,
      row_version: 1,
    }
    product.templates.push(template)
    product.frozen_templates[template.template_version_id] = false
    product.updated_at = now
    const newKey = templateDraftKey(product.id, draft.set_key, false)
    if (draftKey) delete state.template_drafts[draftKey]
    draft.is_new_set = false
    draft.set_key = template.set_key
    draft.slots = cloneJson(template.slots)
    draft.base = rules.captureTemplateEditBase(template)
    state.template_drafts[newKey] = draft
    state.active_template_key = newKey
    return {ok: true, action: 'created', template, coverage: validation.coverage}
  }

  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, draft.set_key)
  if (!latest) {
    return {
      ok: false,
      action: 'reject',
      errors: [{field: 'set_key', code: 'TEMPLATE_NOT_FOUND', message: `未找到模板套系 ${draft.set_key}`}],
      coverage: validation.coverage,
    }
  }
  const base = draft.base ?? rules.captureTemplateEditBase(latest)
  const frozen = product.frozen_templates[latest.template_version_id] === true
  const decision = rules.decideTemplateEdit({
    style_id: product.id,
    set_key: draft.set_key,
    base,
    templates: product.templates.map(cleanTemplateForRules),
    frozen,
    references: [],
    draft: {
      set_key: draft.set_key,
      name: draft.name,
      slots: draft.slots.map(cleanTemplateSlot),
    },
  })
  if (!decision.ok) {
    return {
      ok: false,
      action: decision.action === 'reload' ? 'reload' : 'reject',
      errors: decision.errors.map(issue => ({
        field: issue.path,
        code: issue.code,
        message: issue.message,
      })),
      coverage: validation.coverage,
    }
  }

  if (decision.action === 'create_version' && options.mode !== 'save_as_new') {
    const frozenReason = decision.reason === 'frozen' || decision.reason === 'frozen_and_referenced'
    return {
      ok: false,
      action: 'blocked_frozen',
      errors: [{
        field: 'template',
        code: frozenReason ? 'FROZEN_VERSION' : 'REFERENCED_VERSION',
        message: frozenReason
          ? '当前模板版本已冻结，不能直接修改；请另存新版本。'
          : '当前模板版本已被生产引用，不能直接修改；请另存新版本。',
      }],
      coverage: validation.coverage,
    }
  }

  if (decision.action === 'overwrite' && options.mode !== 'save_as_new') {
    const updated: Template = {
      ...latest,
      name: draft.name,
      slots: draft.slots.map(cleanTemplateSlot),
      row_version: latest.row_version + 1,
    }
    product.templates = product.templates.map(template =>
      template.template_version_id === latest.template_version_id ? updated : template,
    )
    product.updated_at = now
    draft.base = rules.captureTemplateEditBase(updated)
    return {ok: true, action: 'overwrite', template: updated, coverage: validation.coverage}
  }

  const created: Template = {
    id: latest.id,
    style_id: product.id,
    set_key: draft.set_key,
    name: draft.name,
    slots: draft.slots.map(cleanTemplateSlot),
    template_version_id: idGenerator(),
    version_no: latest.version_no + 1,
    row_version: 1,
  }
  product.templates.push(created)
  product.frozen_templates[created.template_version_id] = false
  product.updated_at = now
  draft.base = rules.captureTemplateEditBase(created)
  draft.slots = cloneJson(created.slots)
  return {ok: true, action: 'create_version', template: created, coverage: validation.coverage}
}

export function freezeTemplateVersion(
  state: CatalogState,
  rules: CatalogRules,
  productId: string,
  setKey: string,
  options: CatalogSaveOptions = {},
): TemplateFreezeResult {
  const product = findProduct(state, productId)
  if (!product) {
    return {ok: false, errors: [{field: 'product', code: 'NOT_FOUND', message: '商品不存在，无法冻结模板'}]}
  }
  const latest = rules.pickLatestTemplateVersion(product.templates, product.id, setKey)
  if (!latest) {
    return {
      ok: false,
      errors: [{field: 'set_key', code: 'TEMPLATE_NOT_FOUND', message: `未找到模板套系 ${setKey}`}],
    }
  }
  product.frozen_templates[latest.template_version_id] = true
  product.updated_at = (options.now ?? defaultNow)()
  return {ok: true, template: cloneJson(latest)}
}

export function listTemplateSets(product: ProductRecord, rules: CatalogRules): TemplateSetSummary[] {
  const grouped = new Map<string, Template[]>()
  for (const template of product.templates) {
    const list = grouped.get(template.set_key) ?? []
    list.push(template)
    grouped.set(template.set_key, list)
  }
  const result: TemplateSetSummary[] = []
  for (const setKey of Array.from(grouped.keys()).sort()) {
    const versions = (grouped.get(setKey) ?? []).slice().sort((a, b) => a.version_no - b.version_no)
    const latest = rules.pickLatestTemplateVersion(product.templates, product.id, setKey)
    if (!latest) continue
    result.push({
      set_key: setKey,
      latest,
      versions,
      frozen: product.frozen_templates[latest.template_version_id] === true,
    })
  }
  return result
}

export function addTemplateSlot(draft: TemplateDraft): void {
  const index = draft.slots.length
  draft.slots.push({
    slot_key: `slot-${index + 1}`,
    kind: 'sku',
    color_code: '',
    base_asset_id: LOCAL_BASE_ASSETS[0].id,
    sort_no: index,
    regions: [{side: 'front', placement: defaultPlacement()}],
  })
}

export function removeTemplateSlot(draft: TemplateDraft, index: number): void {
  if (index < 0 || index >= draft.slots.length) return
  draft.slots.splice(index, 1)
}

export function addTemplateRegion(draft: TemplateDraft, slotIndex: number): void {
  const slot = draft.slots[slotIndex]
  if (!slot) return
  // 默认交替新增，维护者可在界面改为同面多区；同一面允许声明多个独立区域。
  const side: Side = slot.regions.length % 2 === 0 ? 'front' : 'back'
  slot.regions.push({side, placement: defaultPlacement()})
}

export function removeTemplateRegion(draft: TemplateDraft, slotIndex: number, regionIndex: number): void {
  const slot = draft.slots[slotIndex]
  if (!slot || regionIndex < 0 || regionIndex >= slot.regions.length) return
  slot.regions.splice(regionIndex, 1)
}

export function templateRegionSummary(region: TemplateRegionIn): string {
  const p = region.placement
  return `${region.side === 'front' ? '正面' : '背面'} x=${p.x} y=${p.y} 宽=${p.width} 高=${p.height} 旋转=${p.rotation_deg}°${p.print_width_mm !== undefined ? ` 宽${p.print_width_mm}mm` : ''}`
}

const PINNED_PRODUCT_STYLE_CODES = ['DS01', 'LM03', 'JRLM'] as const
const PINNED_PRODUCT_NAMES = ['短袖', '连帽卫衣', '加绒卫衣'] as const

function productDisplayRank(product: Pick<ProductRecord, 'style_code' | 'name'>): number {
  const code = product.style_code.trim().toUpperCase()
  const codeIndex = PINNED_PRODUCT_STYLE_CODES.indexOf(code as (typeof PINNED_PRODUCT_STYLE_CODES)[number])
  if (codeIndex >= 0) return codeIndex
  const name = product.name.trim()
  const nameIndex = PINNED_PRODUCT_NAMES.indexOf(name as (typeof PINNED_PRODUCT_NAMES)[number])
  return nameIndex >= 0 ? nameIndex : PINNED_PRODUCT_STYLE_CODES.length
}

/** 按常用款式顺序排列商品列表：短袖、连帽卫衣、加绒卫衣置顶，其余保持原顺序。 */
export function sortCatalogProducts<T extends Pick<ProductRecord, 'style_code' | 'name'>>(products: readonly T[]): T[] {
  return products
    .map((item, index) => ({item, index, rank: productDisplayRank(item)}))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.item)
}
