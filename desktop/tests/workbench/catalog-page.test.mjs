import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {validateStyleBase, switchStyleContext} from '../../renderer/catalog/style.ts'
import {resolveSelectedVariants} from '../../renderer/catalog/variants.ts'
import {precheckFields} from '../../renderer/catalog/fields.ts'
import {validateTemplateWrite} from '../../renderer/catalog/templates.ts'
import {
  captureTemplateEditBase,
  decideTemplateEdit,
  pickLatestTemplateVersion,
} from '../../renderer/catalog/versions.ts'
import {
  CATALOG_STORAGE_KEY,
  LOCAL_BASE_ASSETS,
  LOCAL_FIELD_SPEC,
  activeProductDraft,
  activeTemplateDraft,
  addTemplateRegion,
  addTemplateSlot,
  applyProductContext,
  closeTemplateEditor,
  createMemoryStorage,
  deriveProductMaterialsFromTemplates,
  draftFromProduct,
  editDraftColor,
  freezeTemplateVersion,
  listTemplateSets,
  loadCatalogState,
  mergeProductMaterials,
  openTemplateEditor,
  reloadTemplateDraft,
  removeTemplateRegion,
  resetProductDraft,
  saveCatalogState,
  saveProductDraft,
  saveTemplateDraft,
  selectCatalogKey,
  selectCatalogTab,
  sortCatalogProducts,
  syncTemplateDrafts,
  validateProductDraft,
  validateTemplateDraft,
} from '../../renderer/catalog/page.ts'

const rules = {
  validateStyleBase,
  switchStyleContext,
  resolveSelectedVariants,
  precheckFields,
  validateTemplateWrite,
  captureTemplateEditBase,
  pickLatestTemplateVersion,
  decideTemplateEdit,
}

function fillValidProduct(draft) {
  draft.style_code = 'DS01'
  draft.name = '儿童短袖'
  draft.platform = 'miaoshou'
  draft.site = 'TH'
  draft.category_id = 'children-tshirt'
  draft.schema_version = 'catalog-v1'
  draft.price = '199.0000'
  draft.currency = 'THB'
  draft.weight_g = 180
  draft.attributes = {
    fabric: '纯棉',
    season: 'summer',
    care: ['wash', 'dry'],
    organic: false,
    gsm: '180.5',
    pack_qty: 12,
  }
  draft.variants = [
    {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100 码'},
  ]
}

function deterministicOptions() {
  let next = 0
  return {
    idGenerator: () => `local-test-${++next}`,
    now: () => '2026-12-21T10:00:00.000Z',
  }
}

function savedProductState() {
  const storage = createMemoryStorage()
  const {state} = loadCatalogState(storage)
  fillValidProduct(activeProductDraft(state))
  const result = saveProductDraft(state, rules, deterministicOptions())
  assert.equal(result.ok, true, JSON.stringify(result))
  return {storage, state, product: result.product}
}

test('商品类型随草稿保存，不当作未知生产属性，其他未定义属性仍提示', () => {
  const {state} = savedProductState()
  Object.assign(activeProductDraft(state).attributes, {product_type: '童装短袖', other: '未定义'})
  const result = saveProductDraft(state, rules, deterministicOptions())
  assert.equal(result.ok, true)
  assert.equal(result.product.attributes.product_type, '童装短袖')
  assert.deepEqual(result.warnings.map(w => w.field), ['attributes.other'])
})

test('编辑颜色一次更新整行，保留停售尺码、光板、售价与妙手映射，保存前不改原商品', () => {
  const {state,product} = savedProductState()
  const draft = activeProductDraft(state)
  const from = 'dark brown'
  draft.variants.push(...['100','110'].map(size_code => ({
    color_code:from, color_label:'咖啡色', size_code, size_label:size_code+' 码', merchant_sku:'原始'+size_code,
  })))
  Object.assign(draft.attributes, {
    plain_colors:[from], plain_options:{[from]:{stock:10,price:'79'}},
    excluded_variants:[from+'+110','black+100'], option_prices:{[from]:{price:'88'}},
    miaoshou_metadata:{choices:{color:{values:{[from]:'11'}}}},
    pending_tk:{choices:{color:{values:{[from]:'12'}}}},
  })
  const original = structuredClone(draft)
  for (const code of ['','dark brown','brown+','brown@','black']) {
    assert.ok(editDraftColor(draft,from,code,'棕色'))
    assert.deepEqual(draft,original)
  }
  assert.ok(editDraftColor(draft,from,'brown','  '))
  assert.equal(editDraftColor(draft,from,'darkbrown','Dark Brown'),'')
  assert.deepEqual(draft.attributes.excluded_variants,['darkbrown+110','black+100'])
  assert.deepEqual(draft.attributes.plain_colors,['darkbrown'])
  assert.deepEqual(draft.attributes.plain_options,{darkbrown:{stock:10,price:'79'}})
  assert.deepEqual(draft.attributes.option_prices,{darkbrown:{price:'88'}})
  assert.deepEqual(draft.attributes.miaoshou_metadata.choices.color.values,{darkbrown:'11'})
  assert.deepEqual(draft.attributes.pending_tk.choices.color.values,{darkbrown:'12'})
  assert.equal(product.variants.length,1)
  const result = saveProductDraft(state,rules,deterministicOptions())
  assert.ok(result.ok,JSON.stringify(result))
  assert.deepEqual(result.product.variants.slice(1).map(v=>[v.garment_code,v.color_label,v.merchant_sku]),[
    ['DS01+darkbrown+100','Dark Brown','原始100'],['DS01+darkbrown+110','Dark Brown','原始110'],
  ])
})

test('模板删除只移除模板引用：历史槽位素材先独立登记，模板清空后素材仍保留', () => {
  const template = {
    id: 'template-1',
    style_id: 'style-1',
    set_key: 'black',
    name: '黑色短袖',
    template_version_id: 'version-1',
    version_no: 1,
    row_version: 1,
    slots: [
      {slot_key: 'front', kind: 'main', color_code: 'black', base_asset_id: 'asset-front', sort_no: 0, regions: []},
      {slot_key: 'back', kind: 'main', color_code: 'black', base_asset_id: 'asset-back', sort_no: 1, regions: []},
      {slot_key: 'front-copy', kind: 'main', color_code: 'black', base_asset_id: 'asset-front', sort_no: 2, regions: []},
    ],
  }
  const independent = deriveProductMaterialsFromTemplates([template])
  assert.deepEqual(independent.map(item => item.asset_id), ['asset-front', 'asset-back'])
  assert.equal(independent[0].kind, 'model')

  const afterTemplateArchive = mergeProductMaterials(independent, [])
  assert.deepEqual(afterTemplateArchive.map(item => item.asset_id), ['asset-front', 'asset-back'])
  assert.deepEqual(deriveProductMaterialsFromTemplates([]), [], '删除模板后不应再依赖模板反推素材')
})

test('AC01 空状态可进入商品库并新建商品，有效商品保存后显示服装编码并可重开', () => {
  const storage = createMemoryStorage()
  const {state, notice} = loadCatalogState(storage)
  assert.equal(notice, '')
  assert.deepEqual(state.products, [])
  assert.equal(state.selected_key, 'new')
  assert.equal(state.selected_tab, 'product')
  assert.equal(activeProductDraft(state).variants.length, 1)
  assert.equal(selectCatalogTab(state, 'template'), false, '未保存商品不应进入模板区')

  const draft = activeProductDraft(state)
  fillValidProduct(draft)
  const saved = saveProductDraft(state, rules, deterministicOptions())
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.equal(saved.product.style_code, 'DS01')
  assert.equal(saved.product.variants.length, 1)
  assert.equal(saved.product.variants[0].garment_code, 'DS01+black+100')
  assert.equal(state.products.length, 1, '保存后商品列表可见')
  assert.equal(state.selected_key, saved.product.id)
  assert.equal(activeProductDraft(state).style_code, 'DS01', '保存后保留当前商品草稿')
  assert.equal(draftFromProduct(saved.product).variants[0].size_code, '100')

  assert.equal(saveCatalogState(storage, state), true)
  const reopened = loadCatalogState(storage)
  assert.equal(reopened.notice, '')
  assert.equal(reopened.state.products.length, 1)
  assert.equal(reopened.state.selected_key, saved.product.id)
  assert.equal(activeProductDraft(reopened.state).variants[0].color_code, 'black')
})

test('AC02 有效非矩形组合保存准确，服装编码保留前导零和原始编码', () => {
  const {state} = loadCatalogState(createMemoryStorage())
  const draft = activeProductDraft(state)
  fillValidProduct(draft)
  draft.variants = [
    {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100 码'},
    {color_code: 'white', color_label: '白色', size_code: '010', size_label: '010 码'},
  ]
  const saved = saveProductDraft(state, rules, deterministicOptions())
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.deepEqual(saved.product.variants.map(item => item.garment_code), [
    'DS01+black+100',
    'DS01+white+010',
  ])
  assert.equal(new Set(saved.product.variants.map(item => item.garment_code)).size, 2)
})

test('AC02 缺字段、非法编码、重复组合、同码异名和字段字典错误阻止保存并定位字段', () => {
  const {state} = loadCatalogState(createMemoryStorage())
  const draft = activeProductDraft(state)
  fillValidProduct(draft)
  Object.assign(draft, {
    style_code: 'DS+01',
    name: '',
    platform: '',
    site: '',
    category_id: '',
    schema_version: '',
    price: '12.34567',
    currency: 'thb',
    weight_g: 0,
    attributes: {fabric: '', season: 'bad'},
  })
  const baseFailure = saveProductDraft(state, rules, deterministicOptions())
  assert.equal(baseFailure.ok, false)
  const fields = new Set(baseFailure.errors.map(error => error.field))
  for (const field of [
    'style_code', 'name', 'platform', 'site', 'category_id', 'schema_version',
    'price', 'currency', 'weight_g', 'fieldSpec.schema_version',
  ]) {
    assert.equal(fields.has(field), true, `缺少字段错误 ${field}`)
  }
  assert.equal(baseFailure.errors.every(error => /[\u4e00-\u9fff]/.test(error.message)), true)
  assert.equal(state.products.length, 0)
  assert.equal(draft.style_code, 'DS+01', '失败不改变草稿内容')

  const attrState = loadCatalogState(createMemoryStorage()).state
  const attrDraft = activeProductDraft(attrState)
  fillValidProduct(attrDraft)
  attrDraft.attributes = {fabric: '', season: 'bad'}
  const attrFailure = saveProductDraft(attrState, rules, deterministicOptions())
  assert.equal(attrFailure.ok, false)
  const attrFields = new Set(attrFailure.errors.map(error => error.field))
  assert.equal(attrFields.has('attributes.fabric'), true, '缺少字段字典必填属性错误')
  assert.equal(attrFields.has('attributes.season'), true, '缺少字段字典选项错误')
  assert.equal(attrState.products.length, 0)

  const second = loadCatalogState(createMemoryStorage()).state
  const badDraft = activeProductDraft(second)
  fillValidProduct(badDraft)
  badDraft.variants = [
    {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100 码'},
    {color_code: 'black', color_label: 'Black', size_code: '100', size_label: '100 码'},
    {color_code: 'a+b', color_label: '', size_code: '@', size_label: ' '},
  ]
  const variantFailure = saveProductDraft(second, rules, deterministicOptions())
  assert.equal(variantFailure.ok, false)
  const variantFields = new Set(variantFailure.errors.map(error => error.field))
  for (const field of [
    'variants[1]',
    'variants[1].color_label',
    'variants[2].color_code',
    'variants[2].color_label',
    'variants[2].size_code',
    'variants[2].size_label',
  ]) {
    assert.equal(variantFields.has(field), true, `缺少组合错误 ${field}`)
  }
  assert.equal(second.products.length, 0)
  assert.equal(badDraft.variants[1].color_label, 'Black', '失败保留用户输入')
})

test('AC02 上下文切换调用款式规则清空旧属性，保留其它字段和组合', () => {
  const {state} = loadCatalogState(createMemoryStorage())
  const draft = activeProductDraft(state)
  fillValidProduct(draft)
  const oldName = draft.name
  const oldVariants = JSON.parse(JSON.stringify(draft.variants))
  const changed = applyProductContext(state, rules, 'new', {
    platform: 'other',
    category_id: 'other-category',
  })
  assert.ok(changed)
  assert.equal(changed.platform, 'other')
  assert.equal(changed.category_id, 'other-category')
  assert.deepEqual(changed.attributes, {}, '上下文变化须清空旧属性')
  assert.equal(changed.name, oldName)
  assert.deepEqual(changed.variants, oldVariants)
  changed.attributes = {fabric: '涤纶'}
  applyProductContext(state, rules, 'new', {platform: 'other', site: 'TH', category_id: 'other-category', schema_version: 'catalog-v1'})
  assert.deepEqual(changed.attributes, {fabric: '涤纶'}, '四项上下文不变时保留属性')
  changed.schema_version = 'catalog-v2'
  const conflict = validateProductDraft(changed, rules)
  assert.equal(conflict.ok, false)
  assert.equal(conflict.errors.some(error => error.field === 'fieldSpec.schema_version'), true)
})

test('AC03 新增模板套系：默认不预设面别，由维护者确认正面或背面', () => {
  const {state, product} = savedProductState()
  assert.equal(selectCatalogTab(state, 'template'), true)
  assert.equal(listTemplateSets(product, rules).length, 0)
  const opened = openTemplateEditor(state, rules, product.id, null)
  assert.equal(opened.ok, true, JSON.stringify(opened))
  const draft = opened.draft
  assert.equal(draft.is_new_set, true)
  assert.equal(draft.set_key, 'set-1')
  assert.equal(draft.slots.length, 1)
  assert.equal(draft.slots[0].base_asset_id, LOCAL_BASE_ASSETS[0].id)
  assert.deepEqual(draft.slots[0].regions.map(region => region.side), [])
  assert.equal(draft.required_sides.includes('front'), false)
  assert.equal(draft.required_sides.includes('back'), false)

  addTemplateRegion(draft, 0)
  assert.deepEqual(draft.slots[0].regions.map(region => region.side), ['front'])
  draft.required_sides = ['front']
  const validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, true, JSON.stringify(validation.errors))
  assert.deepEqual(validation.coverage?.coveredSides, ['front'])
  const saved = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.equal(saved.action, 'created')
  assert.equal(saved.template.version_no, 1)
  assert.equal(saved.template.row_version, 1)
  assert.equal(saved.template.set_key, 'set-1')
  assert.equal(product.templates.length, 1)
  assert.equal(product.frozen_templates[saved.template.template_version_id], false)
  assert.equal(activeTemplateDraft(state)?.is_new_set, false)
  assert.equal(activeTemplateDraft(state)?.base?.template_version_id, saved.template.template_version_id)
  const sets = listTemplateSets(product, rules)
  assert.equal(sets.length, 1)
  assert.equal(sets[0].latest.version_no, 1)
  assert.equal(sets[0].frozen, false)
})

test('AC03 槽位重复、底图缺失、可印区越界/缺面、SKU 缺色阻止模板保存', () => {
  const {state, product} = savedProductState()
  const initial = openTemplateEditor(state, rules, product.id, null)
  addTemplateRegion(initial.draft, 0)
  initial.draft.required_sides = ['front']
  saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(product.templates.length, 1)

  const openExisting = () => {
    const result = openTemplateEditor(state, rules, product.id, 'set-1')
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.draft
  }
  let draft = openExisting()
  addTemplateSlot(draft)
  draft.slots[1].slot_key = 'main'
  draft.slots[1].color_code = 'black'
  let validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, false)
  assert.equal(validation.errors.some(error => error.code === 'DUPLICATE_SLOT_KEY' && error.field === 'slots[1].slot_key'), true)
  const slotSnapshot = JSON.stringify(draft.slots)
  let result = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(result.ok, false)
  assert.equal(result.action, 'reject')
  assert.equal(JSON.stringify(draft.slots), slotSnapshot, '保存失败不修改模板草稿')
  assert.equal(product.templates.length, 1)

  reloadTemplateDraft(state, rules, product.id)
  draft = openExisting()
  draft.slots[0].base_asset_id = '10000000-0000-4000-8000-000000000999'
  validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, false)
  assert.equal(validation.errors.some(error => error.code === 'UNKNOWN_BASE_ASSET' && error.field === 'slots[0].base_asset_id'), true)
  assert.equal(saveTemplateDraft(state, rules, deterministicOptions()).ok, false)

  reloadTemplateDraft(state, rules, product.id)
  draft = openExisting()
  draft.slots[0].regions[0].placement.x = 0.8
  draft.slots[0].regions[0].placement.width = 0.6
  validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, false)
  assert.equal(validation.errors.some(error => error.field === 'slots[0].regions[0].placement'), true)
  assert.equal(saveTemplateDraft(state, rules, deterministicOptions()).ok, false)

  reloadTemplateDraft(state, rules, product.id)
  draft = openExisting()
  draft.required_sides = ['front', 'back']
  draft.slots[0].regions.push({side: 'back', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}})
  removeTemplateRegion(draft, 0, 1)
  validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, false)
  assert.equal(validation.errors.some(error => error.code === 'MISSING_REQUIRED_SIDE' && error.side === 'back'), true)
  assert.equal(saveTemplateDraft(state, rules, deterministicOptions()).ok, false)

  reloadTemplateDraft(state, rules, product.id)
  draft = openExisting()
  draft.slots[0].kind = 'sku'
  delete draft.slots[0].color_code
  validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, false)
  assert.equal(validation.errors.some(error => error.code === 'MISSING_COLOR' && error.field === 'slots[0].color_code'), true)
  assert.equal(saveTemplateDraft(state, rules, deterministicOptions()).ok, false)

  closeTemplateEditor(state, true)
  const secondNew = openTemplateEditor(state, rules, product.id, null)
  assert.equal(secondNew.ok, true)
  secondNew.draft.set_key = 'set-1'
  validation = validateTemplateDraft(state, rules, product.id)
  assert.equal(validation.ok, false)
  assert.equal(validation.errors.some(error => error.code === 'DUPLICATE_SET_KEY' && error.field === 'set_key'), true)
  assert.equal(saveTemplateDraft(state, rules, deterministicOptions()).ok, false)
  assert.equal(product.templates.length, 1)
})

test('AC03 同一底图支持同面多个可印区域并保留各自坐标', () => {
  const {state, product} = savedProductState()
  const opened = openTemplateEditor(state, rules, product.id, null)
  assert.equal(opened.ok, true)
  const draft = opened.draft
  addTemplateRegion(draft, 0)
  addTemplateRegion(draft, 0)
  draft.slots[0].regions[0].side = 'front'
  draft.slots[0].regions[1].side = 'front'
  draft.slots[0].regions[1].placement.x = 0.15
  draft.slots[0].regions[1].placement.width = 0.3
  draft.required_sides = ['front']
  const result = validateTemplateDraft(state, rules, product.id)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(draft.slots[0].regions.length, 2)
  assert.deepEqual(draft.slots[0].regions.map(region => region.side), ['front', 'front'])
  assert.equal(draft.slots[0].regions[1].placement.x, 0.15)
})

test('AC03 展示模板最多选择 9 张图片', () => {
  const slot = (index) => ({
    slot_key: `image-${index}`,
    kind: 'main',
    base_asset_id: LOCAL_BASE_ASSETS[0].id,
    sort_no: index,
    regions: [{side: 'front', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}}],
  })
  const result = validateTemplateWrite({set_key: 'nine', name: '九张展示图', slots: Array.from({length: 10}, (_, index) => slot(index))}, {
    allowedColorCodes: ['black'],
    baseAssetIds: [LOCAL_BASE_ASSETS[0].id],
    requiredSides: ['front'],
  })
  assert.equal(result.ok, false)
  assert.equal(result.issues.some(issue => issue.code === 'TOO_MANY_SLOTS' && issue.path === 'slots'), true)
})

test('AC03 模板槽位按展示图限 9 张：2 张展示图 + 6 张 SKU 图 + 3 张详情图共 11 张可通过校验与保存', () => {
  const storage = createMemoryStorage()
  const {state} = loadCatalogState(storage)
  const productDraft = activeProductDraft(state)
  fillValidProduct(productDraft)
  const colors = ['white', 'pink', 'black', 'red', 'dark-brown', 'dark-blue']
  productDraft.variants = colors.map(color => ({
    color_code: color,
    color_label: color,
    size_code: '100',
    size_label: '100 码',
  }))
  const savedProduct = saveProductDraft(state, rules, deterministicOptions())
  assert.equal(savedProduct.ok, true, JSON.stringify(savedProduct))
  const product = savedProduct.product

  const opened = openTemplateEditor(state, rules, product.id, null)
  assert.equal(opened.ok, true)
  const frontRegion = () => [{side: 'front', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}}]
  opened.draft.slots = [
    {slot_key: 'main-1', kind: 'main', base_asset_id: LOCAL_BASE_ASSETS[0].id, sort_no: 0, regions: frontRegion()},
    {slot_key: 'main-2', kind: 'main', base_asset_id: LOCAL_BASE_ASSETS[1].id, sort_no: 1, regions: frontRegion()},
    ...colors.map((color, index) => ({
      slot_key: `sku-${index + 1}`,
      kind: 'sku',
      color_code: color,
      base_asset_id: LOCAL_BASE_ASSETS[0].id,
      sort_no: 2 + index,
      regions: frontRegion(),
    })),
    {slot_key: 'detail-1', kind: 'detail', base_asset_id: LOCAL_BASE_ASSETS[2].id, sort_no: 8, regions: []},
    {slot_key: 'detail-2', kind: 'detail', base_asset_id: LOCAL_BASE_ASSETS[2].id, sort_no: 9, regions: []},
    {slot_key: 'detail-3', kind: 'detail', base_asset_id: LOCAL_BASE_ASSETS[2].id, sort_no: 10, regions: []},
  ]
  const saved = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.equal(saved.action, 'created')
  assert.equal(saved.template.slots.length, 11)
})

test('AC03 编辑已同步服务端模板时自动忽略槽位展示字段 asset_meta，不触发 UNKNOWN_FIELD', () => {
  const {state, product} = savedProductState()
  product.templates.push({
    id: 'tpl-remote-1',
    style_id: product.id,
    set_key: 'set-1',
    name: '服务端模板',
    template_version_id: 'ver-remote-1',
    version_no: 1,
    row_version: 1,
    slots: [
      {
        slot_key: 'main-1',
        kind: 'main',
        base_asset_id: LOCAL_BASE_ASSETS[0].id,
        sort_no: 0,
        asset_meta: {sha256: 'a'.repeat(64), mime_type: 'image/png', size_bytes: 1024},
        regions: [{side: 'front', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}}],
      },
    ],
  })
  product.frozen_templates['ver-remote-1'] = false

  const opened = openTemplateEditor(state, rules, product.id, 'set-1')
  assert.equal(opened.ok, true, JSON.stringify(opened))
  assert.equal(Object.hasOwn(opened.draft.slots[0], 'asset_meta'), false)
  opened.draft.name = '服务端模板-已修改'

  const updated = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(updated.ok, true, JSON.stringify(updated))
  assert.equal(updated.action, 'overwrite')
  assert.equal(updated.template.name, '服务端模板-已修改')
  assert.equal(updated.template.row_version, 2)
})

function versionedTemplate(product, setKey, version, parts = []) {
  const placement = {x: 0.1, y: 0.1, width: 0.7, height: 0.7, rotation_deg: 0}
  return {
    id: setKey, style_id: product.id, set_key: setKey, name: setKey,
    version_no: version, template_version_id: setKey + '-' + version, row_version: 1,
    slots: [{
      slot_key: 'main-1', kind: 'main', sort_no: 0, base_asset_id: LOCAL_BASE_ASSETS[0].id,
      regions: [{side: 'front', placement}, ...parts.map(part => ({side: 'front', part, placement}))],
    }],
  }
}

test('服务器快照已更新时，补齐两套历史草稿的多部位区域，重开后仍使用新版', () => {
  const {state, product, storage} = savedProductState()
  product.templates = [versionedTemplate(product, 'set-1', 15), versionedTemplate(product, 'set-2', 1)]
  for (const t of product.templates) openTemplateEditor(state, rules, product.id, t.set_key)
  closeTemplateEditor(state, false)
  product.templates = [versionedTemplate(product, 'set-1', 20, ['左胸小标', '左袖']), versionedTemplate(product, 'set-2', 6, ['右袖'])]
  syncTemplateDrafts(state, rules, product, product.templates)
  saveCatalogState(storage, state)
  const restored = loadCatalogState(storage).state
  for (const latest of product.templates) {
    const {draft} = openTemplateEditor(restored, rules, product.id, latest.set_key)
    assert.deepEqual(draft.base, captureTemplateEditBase(latest))
    assert.deepEqual(draft.slots, latest.slots)
  }
})

test('基准快照还在时，未改动的草稿跟随新版坐标，有本机编辑则保留，反复刷新也不覆盖', () => {
  const {state, product} = savedProductState()
  const edits = {
    clean: () => {},
    name: draft => { draft.name = '我的改名' },
    asset: draft => { draft.slots[0].base_asset_id = LOCAL_BASE_ASSETS[1].id },
    moved: draft => { draft.slots[0].regions[0].placement.x = 0.25 },
    removed: draft => { draft.slots[0].regions.pop() },
    empty: draft => { draft.slots[0].regions = [] },
  }
  product.templates = Object.keys(edits).map(key => versionedTemplate(product, key, 1, ['左袖']))
  const originals = new Map()
  for (const [key, edit] of Object.entries(edits)) {
    const result = openTemplateEditor(state, rules, product.id, key)
    edit(result.draft)
    originals.set(key, structuredClone(result.draft))
  }
  syncTemplateDrafts(state, rules, product, product.templates)
  assert.equal(activeTemplateDraft(state).version_conflict, undefined)
  const incoming = Object.keys(edits).map(key => versionedTemplate(product, key, 2, ['左袖', '右袖']))
  incoming[0].slots[0].regions[0].placement.x = 0.2
  syncTemplateDrafts(state, rules, product, incoming)
  product.templates = incoming
  syncTemplateDrafts(state, rules, product, incoming)
  for (const latest of incoming) {
    const {draft} = openTemplateEditor(state, rules, product.id, latest.set_key)
    if (latest.set_key === 'clean') {
      assert.equal(draft.base.version_no, 2)
      assert.deepEqual(draft.slots, latest.slots)
    } else {
      assert.deepEqual(draft, {...originals.get(latest.set_key), version_conflict: true})
    }
  }
  const reloaded = reloadTemplateDraft(state, rules, product.id)
  assert.equal(reloaded.draft.version_conflict, undefined)
  assert.equal(reloaded.draft.base.version_no, 2)
  assert.deepEqual(reloaded.draft.slots, incoming.at(-1).slots)
})

test('原位保存只递增行版本时也同步区域，保留已改名草稿，忽略过期响应', () => {
  const {state, product} = savedProductState()
  product.templates = ['set-1', 'set-2'].map(key => versionedTemplate(product, key, 6))
  const first = openTemplateEditor(state, rules, product.id, 'set-1')
  const second = openTemplateEditor(state, rules, product.id, 'set-2')
  second.draft.name = '本机修改'
  const newer = product.templates.map(t => ({...versionedTemplate(product, t.set_key, 6, ['右袖']), row_version: 2}))
  syncTemplateDrafts(state, rules, product, newer)
  syncTemplateDrafts(state, rules, product, product.templates)
  assert.equal(state.template_drafts[first.key].base.row_version, 2)
  assert.deepEqual(state.template_drafts[first.key].slots, newer[0].slots)
  assert.equal(state.template_drafts[second.key].name, '本机修改')
  assert.equal(state.template_drafts[second.key].version_conflict, true)
})

test('AC03 可编辑版本更新后冻结，冻结版本直接修改被阻止，另存新版本保留旧版本', () => {
  const {state, product} = savedProductState()
  const initial = openTemplateEditor(state, rules, product.id, null)
  addTemplateRegion(initial.draft, 0)
  initial.draft.required_sides = ['front']
  const created = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(created.ok, true)
  const v1 = created.template

  const edit = openTemplateEditor(state, rules, product.id, 'set-1')
  assert.equal(edit.ok, true)
  edit.draft.name = '主图模板更新'
  const overwritten = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(overwritten.ok, true, JSON.stringify(overwritten))
  assert.equal(overwritten.action, 'overwrite')
  assert.equal(overwritten.template.version_no, 1)
  assert.equal(overwritten.template.row_version, 2)
  assert.equal(overwritten.template.name, '主图模板更新')
  assert.equal(product.templates.length, 1)
  assert.equal(v1.template_version_id, overwritten.template.template_version_id)

  const frozen = listTemplateSets(product, rules)[0]
  assert.equal(frozen.frozen, false)
  const freezeResult = freezeTemplateVersion(state, rules, product.id, 'set-1', deterministicOptions())
  assert.equal(freezeResult.ok, true)
  assert.equal(product.frozen_templates[overwritten.template.template_version_id], true)
  assert.equal(listTemplateSets(product, rules)[0].frozen, true)
  const frozenSnapshot = JSON.stringify(product.templates.find(item => item.template_version_id === overwritten.template.template_version_id))

  edit.draft.name = '冻结后修改'
  const blocked = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(blocked.ok, false)
  assert.equal(blocked.action, 'blocked_frozen')
  assert.equal(blocked.errors.some(error => error.code === 'FROZEN_VERSION'), true)
  assert.equal(product.templates.length, 1, '冻结版本直接保存不得覆盖或新增')
  assert.equal(product.templates[0].name, '主图模板更新')
  assert.equal(edit.draft.name, '冻结后修改', '失败不改变草稿')
  assert.equal(JSON.stringify(product.templates.find(item => item.template_version_id === overwritten.template.template_version_id)), frozenSnapshot)

  const savedNew = saveTemplateDraft(state, rules, {...deterministicOptions(), mode: 'save_as_new'})
  assert.equal(savedNew.ok, true, JSON.stringify(savedNew))
  assert.equal(savedNew.action, 'create_version')
  assert.equal(savedNew.template.version_no, 2)
  assert.equal(savedNew.template.row_version, 1)
  assert.equal(savedNew.template.template_version_id !== overwritten.template.template_version_id, true)
  assert.equal(product.templates.length, 2)
  assert.equal(product.frozen_templates[savedNew.template.template_version_id], false)
  const sets = listTemplateSets(product, rules)
  assert.equal(sets.length, 1)
  assert.equal(sets[0].latest.version_no, 2)
  assert.equal(sets[0].frozen, false)
  assert.deepEqual(sets[0].versions.map(item => item.version_no), [1, 2])
  assert.equal(sets[0].versions[0].name, '主图模板更新')
  assert.equal(JSON.stringify(product.templates.find(item => item.template_version_id === overwritten.template.template_version_id)), frozenSnapshot)
})

test('AC03 版本过期触发重新加载，不覆盖当前模板，重新加载后恢复基准', () => {
  const {state, product} = savedProductState()
  const initial = openTemplateEditor(state, rules, product.id, null)
  addTemplateRegion(initial.draft, 0)
  initial.draft.required_sides = ['front']
  const created = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(created.ok, true)
  const edit = openTemplateEditor(state, rules, product.id, 'set-1')
  assert.equal(edit.ok, true)
  edit.draft.name = '基于旧版本的修改'

  product.templates = product.templates.map(template =>
    template.template_version_id === created.template.template_version_id
      ? {...template, row_version: template.row_version + 1}
      : template,
  )
  const stale = saveTemplateDraft(state, rules, deterministicOptions())
  assert.equal(stale.ok, false)
  assert.equal(stale.action, 'reload')
  assert.equal(stale.errors.some(error => error.code === 'STALE_VERSION' && error.field === 'base.row_version'), true)
  assert.equal(product.templates[0].name, '新模板 set-1', '过期冲突不得覆盖')
  assert.equal(edit.draft.name, '基于旧版本的修改')

  const reloaded = reloadTemplateDraft(state, rules, product.id)
  assert.equal(reloaded.ok, true, JSON.stringify(reloaded))
  assert.equal(reloaded.draft.name, '新模板 set-1')
  assert.equal(reloaded.draft.base?.row_version, 2)
  assert.equal(reloaded.draft.base?.template_version_id, created.template.template_version_id)
})

test('AC04 切换商品/区域保留未提交表单，刷新后恢复草稿与模板草稿，损坏数据清空并提示', () => {
  const storage = createMemoryStorage()
  const {state} = loadCatalogState(storage)
  const saved = savedProductState()
  const productState = saved.state
  const productId = saved.product.id
  const productDraft = activeProductDraft(productState)
  productDraft.name = '已保存商品的未保存名称'
  assert.equal(selectCatalogKey(productState, 'new'), true)
  assert.equal(activeProductDraft(productState).name, '', '新草稿独立')
  activeProductDraft(productState).style_code = 'UNSAVED'
  assert.equal(selectCatalogKey(productState, productId), true)
  assert.equal(activeProductDraft(productState).name, '已保存商品的未保存名称', '切回商品草稿不丢')
  assert.equal(selectCatalogKey(productState, 'new'), true)
  assert.equal(activeProductDraft(productState).style_code, 'UNSAVED', '新草稿切换后仍保留')
  assert.equal(selectCatalogKey(productState, productId), true)

  const editor = openTemplateEditor(productState, rules, productId, null)
  assert.equal(editor.ok, true)
  editor.draft.name = '未保存模板草稿'
  assert.equal(selectCatalogTab(productState, 'product'), true)
  assert.equal(selectCatalogTab(productState, 'template'), true)
  assert.equal(activeTemplateDraft(productState)?.name, '未保存模板草稿', '切换区域不丢模板草稿')
  assert.equal(selectCatalogKey(productState, 'new'), true)
  assert.equal(selectCatalogKey(productState, productId), true)
  assert.equal(activeTemplateDraft(productState)?.name, '未保存模板草稿', '切换商品后模板草稿仍可恢复')

  assert.equal(saveCatalogState(storage, productState), true)
  const restored = loadCatalogState(storage)
  assert.equal(restored.notice, '')
  assert.equal(restored.state.products.length, 1)
  assert.equal(activeProductDraft(restored.state).name, '已保存商品的未保存名称')
  assert.equal(activeTemplateDraft(restored.state)?.name, '未保存模板草稿')

  const broken = createMemoryStorage({[CATALOG_STORAGE_KEY]: '{"schema":1,"products":['})
  const recovered = loadCatalogState(broken)
  assert.match(recovered.notice, /损坏/)
  assert.equal(recovered.state.products.length, 0)
  assert.equal(recovered.state.selected_key, 'new')
  assert.equal(broken.getItem(CATALOG_STORAGE_KEY), null, '损坏数据必须清空')

  const wrongShape = createMemoryStorage({[CATALOG_STORAGE_KEY]: JSON.stringify({schema: 1, products: [{bad: true}]})})
  const recoveredShape = loadCatalogState(wrongShape)
  assert.match(recoveredShape.notice, /损坏/)
  assert.equal(recoveredShape.state.products.length, 0)
  assert.equal(wrongShape.getItem(CATALOG_STORAGE_KEY), null)

  resetProductDraft(productState)
  assert.equal(activeProductDraft(productState).name, '儿童短袖')
})

test('AC01/AC04 页面接线与边界：App 导航、CatalogPage 复用规则并通过受控桥接同步服务端', async () => {
  const app = await readFile(new URL('../../renderer/App.vue', import.meta.url), 'utf8')
  const pageVue = await readFile(new URL('../../renderer/CatalogPage.vue', import.meta.url), 'utf8')
  const pageModule = await readFile(new URL('../../renderer/catalog/page.ts', import.meta.url), 'utf8')
  assert.match(app, /href="#\/catalog"/)
  assert.match(app, /商品库/)
  assert.match(app, /import CatalogPage from '\.\/CatalogPage\.vue'/)
  assert.match(app, /CatalogPage v-else-if="page==='catalog'"/)
  const navMatch = app.match(/<nav class="workbench-nav"[\s\S]*?<\/nav>/)
  assert.ok(navMatch, 'App.vue 缺少左侧导航栏')
  const navHrefs = Array.from(navMatch[0].matchAll(/href="(#\/[^"]+)"/g), item => item[1])
  assert.deepEqual(navHrefs, [
    '#/home',
    '#/sources',
    '#/prints',
    '#/studio',
    '#/catalog',
    '#/compose',
    '#/drafts',
    '#/inbox',
    '#/shops',
    '#/settings',
  ])
  const sorted = sortCatalogProducts([
    {style_code: 'BS02', name: '冰丝裤'},
    {style_code: 'FS05', name: '防晒衣'},
    {style_code: 'JRLM', name: '加绒卫衣'},
    {style_code: 'TT02', name: '圆领卫衣'},
    {style_code: 'DS01', name: '短袖'},
    {style_code: 'LM03', name: '连帽卫衣'},
  ])
  assert.deepEqual(sorted.map(item => item.style_code), ['DS01', 'LM03', 'JRLM', 'BS02', 'FS05', 'TT02'])
  assert.deepEqual(sortCatalogProducts([{style_code: 'X1', name: '新品A'}, {style_code: 'X2', name: '新品B'}]).map(item => item.style_code), ['X1', 'X2'])
  for (const text of ['新建商品', '商品库', '模板与版本', '新增模板套系', '保存模板', '另存新版本', '冻结当前版本', '已冻结', '取消编辑', '类目属性']) {
    assert.ok(pageVue.includes(text), `CatalogPage 缺少界面入口：${text}`)
  }
  for (const rule of ['validateStyleBase', 'switchStyleContext', 'resolveSelectedVariants', 'precheckFields', 'validateTemplateWrite', 'decideTemplateEdit']) {
    assert.ok(pageVue.includes(rule), `CatalogPage 未接入规则：${rule}`)
  }
  for (const helper of ['loadCatalogState', 'saveCatalogState', 'saveProductDraft', 'saveTemplateDraft', 'freezeTemplateVersion']) {
    assert.ok(pageVue.includes(helper), `CatalogPage 未调用页面逻辑：${helper}`)
  }
  assert.ok(pageVue.includes('window.localStorage'))
  assert.match(pageVue, /window\.pod\.catalog/)
  assert.match(pageVue, /catalog\('saveTemplate'/)
  assert.match(pageVue, /catalog\('freezeTemplate'/)
  assert.doesNotMatch(pageVue, /structuredClone\(/, 'Vue reactive 代理不能使用 structuredClone，需用 plainIpcValue')
  assert.match(pageVue, /function templatePayload\([\s\S]*?return plainIpcValue\(/)
  assert.match(pageVue, /class="template-editor inline-template-editor" novalidate/)
  assert.match(pageVue, /inline-te-/, '模板表单底部按钮附近应有内联错误提示')
  assert.match(pageVue, /state\.template_drafts = beforeTemplateDrafts/, '服务端保存失败时应恢复并保留用户模板草稿')
  assert.doesNotMatch(pageVue, /fetch\(|XMLHttpRequest|axios|WebSocket/)
  assert.doesNotMatch(pageModule, /window\.pod|fetch\(|XMLHttpRequest|axios|WebSocket|node:fs|process\.env/)
  assert.equal(LOCAL_FIELD_SPEC.schema_version, 'catalog-v1')
  assert.ok(LOCAL_BASE_ASSETS.every(asset => /^[0-9a-f-]{36}$/i.test(asset.id)))
})
