import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {
  captureTemplateEditBase,
  decideTemplateEdit,
  pickLatestTemplateVersion,
} from '../../renderer/catalog/versions.ts'

function makePlacement(overrides = {}) {
  return {x: 0.1, y: 0.1, width: 0.8, height: 0.6, rotation_deg: 0, ...overrides}
}

function makeRegion(side = 'front', placementOverrides = {}) {
  return {side, placement: makePlacement(placementOverrides)}
}

function makeSlot(key = 'main', overrides = {}) {
  return {
    slot_key: key,
    kind: 'main',
    base_asset_id: `asset-${key}`,
    sort_no: 0,
    regions: [makeRegion('front')],
    ...overrides,
  }
}

function makeDraft(setKey = 'set-a', overrides = {}) {
  return {
    set_key: setKey,
    name: '新版模板',
    slots: [makeSlot('main', {base_asset_id: 'asset-draft-main'})],
    ...overrides,
  }
}

function makeTemplate(overrides = {}) {
  return {
    id: 'set-a-id',
    style_id: 'style-a',
    set_key: 'set-a',
    name: '主图模板',
    slots: [makeSlot('main', {base_asset_id: 'asset-a-main'})],
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
    ...overrides,
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

test('AC01 正例：未冻结未引用且未过期的目标模板允许更新并深拷贝草稿', () => {
  const tA1 = makeTemplate({
    template_version_id: 'tv-a-1',
    version_no: 1,
    row_version: 1,
    slots: [makeSlot('main', {base_asset_id: 'asset-a-old'})],
  })
  const tA2 = makeTemplate({
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
    slots: [makeSlot('main', {base_asset_id: 'asset-a-latest'})],
  })
  const tB = makeTemplate({
    id: 'set-b-id',
    set_key: 'set-b',
    name: 'B 套模板',
    template_version_id: 'tv-b-1',
    version_no: 1,
    row_version: 7,
    slots: [makeSlot('b-main', {kind: 'detail', base_asset_id: 'asset-b-main'})],
  })
  const templates = [tA1, tA2, tB]
  const base = captureTemplateEditBase(tA2)
  assert.deepEqual(base, {
    style_id: 'style-a',
    set_key: 'set-a',
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
  })
  assert.notEqual(base, tA2)
  assert.equal(pickLatestTemplateVersion(templates, 'style-a', 'set-a'), tA2)
  assert.equal(pickLatestTemplateVersion(templates, 'style-a', 'set-b'), tB)
  assert.equal(pickLatestTemplateVersion(templates, 'style-a', 'set-c'), null)

  const draftInput = makeDraft('set-a', {
    name: '更新主图 v3',
    slots: [
      makeSlot('main', {
        base_asset_id: 'asset-draft-main',
        sort_no: 2,
        regions: [
          {side: 'front', placement: {x: 0, y: 0, width: 1, height: 1, rotation_deg: 0, print_width_mm: 250}},
          {side: 'back', placement: makePlacement({x: 0.2, y: 0.2, width: 0.5, height: 0.5, rotation_deg: 45})},
        ],
      }),
      makeSlot('detail', {kind: 'detail', base_asset_id: 'asset-draft-detail'}),
    ],
  })
  const input = {
    style_id: 'style-a',
    set_key: 'set-a',
    base,
    templates,
    frozen: false,
    references: [],
    draft: draftInput,
  }
  const before = JSON.stringify(input)
  const result = decideTemplateEdit(input)
  assert.equal(result.ok, true)
  assert.equal(result.action, 'overwrite')
  assert.equal(result.reason, 'editable')
  assert.equal(result.style_id, 'style-a')
  assert.equal(result.set_key, 'set-a')
  assert.equal(result.template_id, 'set-a-id')
  assert.equal(result.latest_template_version_id, 'tv-a-2')
  assert.equal(result.latest_version_no, 2)
  assert.equal(result.start_row_version, 2)
  assert.equal(result.expected_row_version, 2)
  assert.equal(result.frozen, false)
  assert.deepEqual(result.referenced_product_ids, [])
  assert.deepEqual(result.draft, draftInput)
  assert.notEqual(result.draft, draftInput)
  assert.notEqual(result.draft.slots, draftInput.slots)
  assert.notEqual(result.draft.slots[0], draftInput.slots[0])
  assert.notEqual(result.draft.slots[0].regions, draftInput.slots[0].regions)
  assert.notEqual(result.draft.slots[0].regions[0], draftInput.slots[0].regions[0])
  assert.notEqual(result.draft.slots[0].regions[0].placement, draftInput.slots[0].regions[0].placement)
  assert.deepEqual(Object.keys(result.draft).sort(), ['name', 'set_key', 'slots'])
  assert.equal(Object.hasOwn(result.draft, 'id'), false)
  assert.equal(Object.hasOwn(result.draft, 'template_version_id'), false)
  assert.equal(Object.hasOwn(result.draft, 'version_no'), false)
  assert.equal(JSON.stringify(input), before)
  assert.deepEqual(decideTemplateEdit(input), result)
})

test('AC01 同一商品两套模板互不串：各自选择最新版本与 row_version', () => {
  const a1 = makeTemplate({
    template_version_id: 'tv-a-1',
    version_no: 1,
    row_version: 1,
    slots: [makeSlot('a-old')],
  })
  const a3 = makeTemplate({
    id: 'set-a-id',
    set_key: 'set-a',
    template_version_id: 'tv-a-3',
    version_no: 3,
    row_version: 5,
    slots: [makeSlot('a-latest')],
  })
  const b2 = makeTemplate({
    id: 'set-b-id',
    set_key: 'set-b',
    name: '背面套系',
    template_version_id: 'tv-b-2',
    version_no: 2,
    row_version: 9,
    slots: [makeSlot('b-old')],
  })
  const b4 = makeTemplate({
    id: 'set-b-id',
    set_key: 'set-b',
    name: '背面套系最新',
    template_version_id: 'tv-b-4',
    version_no: 4,
    row_version: 12,
    slots: [makeSlot('b-latest')],
  })
  const templates = [b2, a1, b4, a3]
  assert.equal(pickLatestTemplateVersion(templates, 'style-a', 'set-a'), a3)
  assert.equal(pickLatestTemplateVersion(templates, 'style-a', 'set-b'), b4)

  const draftA = makeDraft('set-a', {name: 'A 套更新'})
  const draftB = makeDraft('set-b', {
    name: 'B 套更新',
    slots: [makeSlot('b-main', {base_asset_id: 'asset-b-draft'})],
  })
  const resultA = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(a3),
    templates,
    frozen: false,
    references: [],
    draft: draftA,
  })
  assert.equal(resultA.ok, true)
  assert.equal(resultA.action, 'overwrite')
  assert.equal(resultA.template_id, 'set-a-id')
  assert.equal(resultA.latest_template_version_id, 'tv-a-3')
  assert.equal(resultA.latest_version_no, 3)
  assert.equal(resultA.start_row_version, 5)
  assert.equal(resultA.expected_row_version, 5)
  assert.equal(resultA.draft.name, 'A 套更新')

  const resultB = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-b',
    base: captureTemplateEditBase(b4),
    templates,
    frozen: false,
    references: [],
    draft: draftB,
  })
  assert.equal(resultB.ok, true)
  assert.equal(resultB.action, 'overwrite')
  assert.equal(resultB.template_id, 'set-b-id')
  assert.equal(resultB.latest_template_version_id, 'tv-b-4')
  assert.equal(resultB.latest_version_no, 4)
  assert.equal(resultB.start_row_version, 12)
  assert.equal(resultB.expected_row_version, 12)
  assert.equal(resultB.draft.name, 'B 套更新')
  assert.equal(resultA.template_id !== resultB.template_id, true)
})

test('AC02 跨商品与错套系拒绝，不返回覆盖计划', () => {
  const a2 = makeTemplate({template_version_id: 'tv-a-2', version_no: 2, row_version: 2})
  const b2 = makeTemplate({
    id: 'set-b-id',
    style_id: 'style-b',
    set_key: 'set-a',
    template_version_id: 'tv-b-2',
    version_no: 2,
    row_version: 3,
    name: '其他商品模板',
  })
  const draft = makeDraft('set-a')

  const crossBase = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(b2),
    templates: [a2, b2],
    frozen: false,
    references: [],
    draft,
  })
  assert.equal(crossBase.ok, false)
  assert.equal(crossBase.action, 'reject')
  assert.equal(crossBase.errors.some(error => error.code === 'MISMATCH_STYLE' && error.path === 'base.style_id'), true)
  assert.equal(crossBase.errors.some(error => error.code === 'MISMATCH_STYLE' && error.path === 'templates[1].style_id'), true)
  assert.equal(Object.hasOwn(crossBase, 'draft'), false)

  const crossTemplates = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(a2),
    templates: [b2],
    frozen: false,
    references: [],
    draft,
  })
  assert.equal(crossTemplates.ok, false)
  assert.equal(crossTemplates.action, 'reject')
  assert.equal(crossTemplates.errors.some(error => error.code === 'MISMATCH_STYLE' && error.path === 'templates[0].style_id'), true)
  assert.equal(crossTemplates.errors.some(error => error.code === 'TEMPLATE_NOT_FOUND' && error.path === 'templates'), true)

  const wrongDraftSet = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(a2),
    templates: [a2],
    frozen: false,
    references: [],
    draft: makeDraft('set-b'),
  })
  assert.equal(wrongDraftSet.ok, false)
  assert.equal(wrongDraftSet.action, 'reject')
  assert.equal(wrongDraftSet.errors.some(error => error.code === 'MISMATCH_SET' && error.path === 'draft.set_key'), true)

  const baseB = makeTemplate({
    id: 'set-b-id',
    set_key: 'set-b',
    template_version_id: 'tv-b-9',
    version_no: 9,
    row_version: 4,
  })
  const wrongBaseSet = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(baseB),
    templates: [a2, baseB],
    frozen: false,
    references: [],
    draft,
  })
  assert.equal(wrongBaseSet.ok, false)
  assert.equal(wrongBaseSet.action, 'reject')
  assert.equal(wrongBaseSet.errors.some(error => error.code === 'MISMATCH_SET' && error.path === 'base.set_key'), true)

  const missingSet = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-missing',
    base: captureTemplateEditBase(a2),
    templates: [a2],
    frozen: false,
    references: [],
    draft: makeDraft('set-missing'),
  })
  assert.equal(missingSet.ok, false)
  assert.equal(missingSet.action, 'reject')
  assert.equal(missingSet.errors.some(error => error.code === 'TEMPLATE_NOT_FOUND' && error.path === 'templates'), true)
})

test('AC02 过期版本触发重新加载，禁止覆盖', () => {
  const oldTemplate = makeTemplate({
    template_version_id: 'tv-a-1',
    version_no: 1,
    row_version: 1,
    slots: [makeSlot('old')],
  })
  const staleBase = captureTemplateEditBase(oldTemplate)
  const current = makeTemplate({
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
    slots: [makeSlot('current')],
  })
  const draft = makeDraft('set-a', {name: '基于旧版本的编辑'})
  const stale = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: staleBase,
    templates: [current],
    frozen: true,
    references: [],
    draft,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.action, 'reload')
  assert.equal(stale.errors.every(error => error.code === 'STALE_VERSION'), true)
  assert.deepEqual(
    stale.errors.map(error => error.path).sort(),
    ['base.row_version', 'base.template_version_id', 'base.version_no'],
  )
  assert.deepEqual(stale.latest, {
    template_id: 'set-a-id',
    style_id: 'style-a',
    set_key: 'set-a',
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
  })
  assert.equal(Object.hasOwn(stale, 'draft'), false)

  const sameVersionNewRow = makeTemplate({
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 5,
  })
  const rowStale = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(current),
    templates: [sameVersionNewRow],
    frozen: false,
    references: [],
    draft,
  })
  assert.equal(rowStale.ok, false)
  assert.equal(rowStale.action, 'reload')
  assert.equal(rowStale.errors.length, 1)
  assert.equal(rowStale.errors[0].code, 'STALE_VERSION')
  assert.equal(rowStale.errors[0].path, 'base.row_version')
  assert.match(rowStale.errors[0].message, /row_version/)
  assert.equal(rowStale.latest.row_version, 5)
  assert.equal(draft.name, '基于旧版本的编辑')
})

test('AC02 已冻结或已被生产引用只能创建新版本', () => {
  const latest = makeTemplate({
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
    slots: [makeSlot('latest')],
  })
  const base = captureTemplateEditBase(latest)
  const draft = makeDraft('set-a', {name: '另存新版本'})
  const common = {
    style_id: 'style-a',
    set_key: 'set-a',
    base,
    templates: [latest],
    draft,
  }

  const frozenOnly = decideTemplateEdit({...common, frozen: true, references: []})
  assert.equal(frozenOnly.ok, true)
  assert.equal(frozenOnly.action, 'create_version')
  assert.equal(frozenOnly.reason, 'frozen')
  assert.equal(frozenOnly.frozen, true)
  assert.deepEqual(frozenOnly.referenced_product_ids, [])
  assert.deepEqual(frozenOnly.draft, draft)
  assert.notEqual(frozenOnly.draft, draft)
  assert.equal(frozenOnly.latest_template_version_id, 'tv-a-2')
  assert.equal(frozenOnly.expected_row_version, 2)
  assert.equal(frozenOnly.start_row_version, 2)
  assert.deepEqual(Object.keys(frozenOnly.draft).sort(), ['name', 'set_key', 'slots'])

  const referencedOnly = decideTemplateEdit({
    ...common,
    frozen: false,
    references: [
      {id: 'product-1', template_version_id: 'tv-a-2', state: 'ready'},
      {id: 'product-2', template_version_id: 'tv-a-1', state: 'frozen'},
      {id: 'product-3', template_version_id: 'tv-a-2', state: 'retired'},
    ],
  })
  assert.equal(referencedOnly.ok, true)
  assert.equal(referencedOnly.action, 'create_version')
  assert.equal(referencedOnly.reason, 'referenced')
  assert.equal(referencedOnly.frozen, false)
  assert.deepEqual(referencedOnly.referenced_product_ids, ['product-1', 'product-3'])
  assert.equal(referencedOnly.latest_version_no, 2)

  const both = decideTemplateEdit({
    ...common,
    frozen: true,
    references: [{id: 'product-9', template_version_id: 'tv-a-2', state: 'frozen'}],
  })
  assert.equal(both.ok, true)
  assert.equal(both.action, 'create_version')
  assert.equal(both.reason, 'frozen_and_referenced')
  assert.deepEqual(both.referenced_product_ids, ['product-9'])

  const frozenWithUnknownReferences = decideTemplateEdit({...common, frozen: true, references: undefined})
  assert.equal(frozenWithUnknownReferences.ok, true)
  assert.equal(frozenWithUnknownReferences.action, 'create_version')
  assert.equal(frozenWithUnknownReferences.reason, 'frozen')
  assert.equal(frozenWithUnknownReferences.frozen, true)
  assert.equal(frozenWithUnknownReferences.referenced_product_ids, null)

  const referencedWithUnknownFrozen = decideTemplateEdit({
    ...common,
    frozen: 'unknown',
    references: [{id: 'product-7', template_version_id: 'tv-a-2', state: 'draft'}],
  })
  assert.equal(referencedWithUnknownFrozen.ok, true)
  assert.equal(referencedWithUnknownFrozen.action, 'create_version')
  assert.equal(referencedWithUnknownFrozen.reason, 'referenced')
  assert.equal(referencedWithUnknownFrozen.frozen, null)
  assert.deepEqual(referencedWithUnknownFrozen.referenced_product_ids, ['product-7'])

  const onlyOtherVersionReferenced = decideTemplateEdit({
    ...common,
    frozen: false,
    references: [{id: 'product-old', template_version_id: 'tv-a-1', state: 'frozen'}],
  })
  assert.equal(onlyOtherVersionReferenced.ok, true)
  assert.equal(onlyOtherVersionReferenced.action, 'overwrite')
  assert.deepEqual(onlyOtherVersionReferenced.referenced_product_ids, [])
  assert.equal(draft.name, '另存新版本')
})

test('AC02 状态不明不允许直接覆盖', () => {
  const latest = makeTemplate({template_version_id: 'tv-a-2', version_no: 2, row_version: 2})
  const base = captureTemplateEditBase(latest)
  const draft = makeDraft('set-a')
  const common = {
    style_id: 'style-a',
    set_key: 'set-a',
    base,
    templates: [latest],
    draft,
  }

  const frozenUnknown = decideTemplateEdit({...common, frozen: undefined, references: []})
  assert.equal(frozenUnknown.ok, false)
  assert.equal(frozenUnknown.action, 'reload')
  assert.deepEqual(
    frozenUnknown.errors.map(error => [error.path, error.code]),
    [['frozen', 'UNKNOWN_STATUS']],
  )
  assert.match(frozenUnknown.errors[0].message, /冻结状态不明/)
  assert.match(frozenUnknown.errors[0].message, /禁止直接覆盖/)

  const referencesUnknown = decideTemplateEdit({...common, frozen: false, references: undefined})
  assert.equal(referencesUnknown.ok, false)
  assert.equal(referencesUnknown.action, 'reload')
  assert.deepEqual(
    referencesUnknown.errors.map(error => [error.path, error.code]),
    [['references', 'UNKNOWN_STATUS']],
  )
  assert.match(referencesUnknown.errors[0].message, /生产引用状态不明/)

  const referencesNull = decideTemplateEdit({...common, frozen: false, references: null})
  assert.equal(referencesNull.ok, false)
  assert.equal(referencesNull.action, 'reload')
  assert.equal(referencesNull.errors[0].path, 'references')

  const bothUnknown = decideTemplateEdit({...common, frozen: 'unknown', references: null})
  assert.equal(bothUnknown.ok, false)
  assert.equal(bothUnknown.action, 'reload')
  assert.deepEqual(
    bothUnknown.errors.map(error => error.path),
    ['frozen', 'references'],
  )

  const invalidFrozen = decideTemplateEdit({...common, frozen: 'yes', references: []})
  assert.equal(invalidFrozen.ok, false)
  assert.equal(invalidFrozen.action, 'reject')
  assert.equal(invalidFrozen.errors.some(error => error.path === 'frozen' && error.code === 'INVALID_INPUT'), true)

  const invalidReference = decideTemplateEdit({
    ...common,
    frozen: false,
    references: [{id: 'p1', template_version_id: 'tv-a-2', state: 'unknown'}],
  })
  assert.equal(invalidReference.ok, false)
  assert.equal(invalidReference.action, 'reject')
  assert.equal(
    invalidReference.errors.some(error => error.path === 'references[0].state' && error.code === 'INVALID_INPUT'),
    true,
  )
})

test('AC02 重复最新版本或套系 ID 不一致时拒绝，不猜测覆盖目标', () => {
  const latestA = makeTemplate({
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
  })
  const latestB = makeTemplate({
    template_version_id: 'tv-a-2-other',
    version_no: 2,
    row_version: 3,
  })
  const base = captureTemplateEditBase(latestA)
  const draft = makeDraft('set-a')
  const ambiguous = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base,
    templates: [latestA, latestB],
    frozen: false,
    references: [],
    draft,
  })
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.action, 'reject')
  assert.equal(
    ambiguous.errors.some(error => error.code === 'AMBIGUOUS_VERSION' && error.path === 'templates[1].version_no'),
    true,
  )
  assert.equal(pickLatestTemplateVersion([latestA, latestB], 'style-a', 'set-a'), null)

  const otherSetId = makeTemplate({
    id: 'set-a-other-id',
    template_version_id: 'tv-a-3',
    version_no: 3,
    row_version: 4,
  })
  const inconsistentSet = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base,
    templates: [latestA, otherSetId],
    frozen: false,
    references: [],
    draft,
  })
  assert.equal(inconsistentSet.ok, false)
  assert.equal(inconsistentSet.action, 'reject')
  assert.equal(
    inconsistentSet.errors.some(error => error.code === 'MISMATCH_SET' && error.path === 'templates[1].id'),
    true,
  )
})

test('AC02 冻结输入、输出深层独立、旧版本槽位与用户输入不被修改', () => {
  const latest = makeTemplate({
    template_version_id: 'tv-a-2',
    version_no: 2,
    row_version: 2,
    slots: [
      makeSlot('main', {
        base_asset_id: 'asset-old-main',
        regions: [
          {side: 'front', placement: {x: 0.15, y: 0.2, width: 0.6, height: 0.5, rotation_deg: 15, print_width_mm: 200}},
          {side: 'back', placement: makePlacement({x: 0.3, y: 0.1, width: 0.4, height: 0.7, rotation_deg: -30})},
        ],
      }),
    ],
  })
  const draft = makeDraft('set-a', {
    name: '冻结测试草稿',
    slots: [
      makeSlot('main', {
        base_asset_id: 'asset-new-main',
        regions: [{side: 'front', placement: makePlacement({print_width_mm: 180})}],
      }),
    ],
  })
  const input = deepFreeze({
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(latest),
    templates: [latest],
    frozen: false,
    references: [],
    draft,
  })
  const snapshot = JSON.stringify(input)

  const result = decideTemplateEdit(input)
  assert.equal(result.ok, true)
  assert.equal(result.action, 'overwrite')
  assert.equal(JSON.stringify(input), snapshot)
  assert.equal(Object.isFrozen(input), true)
  assert.equal(Object.isFrozen(input.templates[0].slots[0].regions[0].placement), true)
  assert.equal(Object.isFrozen(input.draft.slots[0].regions[0].placement), true)
  assert.deepEqual(result.draft, draft)
  assert.notEqual(result.draft, input.draft)
  assert.notEqual(result.draft.slots, input.draft.slots)
  assert.notEqual(result.draft.slots[0], input.draft.slots[0])
  assert.notEqual(result.draft.slots[0].regions, input.draft.slots[0].regions)
  assert.notEqual(result.draft.slots[0].regions[0], input.draft.slots[0].regions[0])
  assert.notEqual(result.draft.slots[0].regions[0].placement, input.draft.slots[0].regions[0].placement)

  result.draft.slots[0].regions[0].placement.x = 0.9
  result.draft.slots[0].regions.push(makeRegion('back'))
  result.draft.name = '在输出上修改'
  assert.equal(input.draft.slots[0].regions[0].placement.x, 0.1)
  assert.equal(input.draft.slots[0].regions.length, 1)
  assert.equal(input.draft.name, '冻结测试草稿')
  assert.equal(JSON.stringify(input), snapshot)

  const frozenResult = decideTemplateEdit({
    ...input,
    frozen: true,
    references: [{id: 'product-1', template_version_id: 'tv-a-2', state: 'frozen'}],
  })
  assert.equal(frozenResult.ok, true)
  assert.equal(frozenResult.action, 'create_version')
  assert.deepEqual(frozenResult.draft, draft)
  assert.notEqual(frozenResult.draft.slots[0].regions[0].placement, input.draft.slots[0].regions[0].placement)
  assert.equal(JSON.stringify(input), snapshot)

  const invalidCross = decideTemplateEdit({
    ...input,
    draft: {...draft, set_key: 'set-b'},
  })
  assert.equal(invalidCross.ok, false)
  assert.equal(invalidCross.action, 'reject')
  assert.equal(JSON.stringify(input), snapshot)
})

test('AC02 校验错误使用中文并定位到具体字段，重复调用结果稳定', () => {
  const validBase = captureTemplateEditBase(makeTemplate())
  const invalidInput = {
    style_id: '   ',
    set_key: 'set-a',
    base: {
      style_id: 'style-a',
      set_key: 'set-a',
      template_version_id: 'tv-a-2',
      version_no: 0,
      row_version: 2,
    },
    templates: [makeTemplate({id: ''})],
    frozen: false,
    references: [],
    draft: {
      set_key: 'set-a',
      name: '',
      slots: [
        makeSlot('main', {
          regions: [{side: 'top', placement: {x: 0, y: 0, width: 0, height: 1, rotation_deg: 0}}],
        }),
      ],
      extra: true,
    },
  }
  const first = decideTemplateEdit(invalidInput)
  const second = decideTemplateEdit(invalidInput)
  assert.deepEqual(first, second)
  assert.equal(first.ok, false)
  assert.equal(first.action, 'reject')
  const paths = first.errors.map(error => error.path)
  for (const path of [
    'style_id',
    'base.version_no',
    'templates[0].id',
    'draft.name',
    'draft.slots[0].regions[0].side',
    'draft.slots[0].regions[0].placement.width',
    'draft.extra',
  ]) {
    assert.equal(paths.includes(path), true, `缺少错误路径 ${path}`)
  }
  assert.equal(first.errors.every(error => /[\u4e00-\u9fff]/.test(error.message)), true)

  const shape = decideTemplateEdit({
    style_id: 'style-a',
    set_key: 'set-a',
    base: validBase,
    templates: 'bad',
    frozen: false,
    references: 'bad',
    draft: {set_key: 'set-a', name: '名称', slots: []},
  })
  assert.equal(shape.ok, false)
  assert.equal(shape.action, 'reject')
  assert.deepEqual(
    shape.errors.map(error => [error.path, error.code]),
    [
      ['templates', 'INVALID_INPUT'],
      ['references', 'INVALID_INPUT'],
      ['draft.slots', 'REQUIRED'],
    ],
  )
  assert.equal(decideTemplateEdit({style_id: 'style-a'}).ok, false)
  assert.equal(decideTemplateEdit({style_id: 'style-a'}).action, 'reject')
})

test('AC03 纯函数零依赖、不生成 ID、无运行环境副作用且不引用夹具', async () => {
  const source = await readFile(new URL('../../renderer/catalog/versions.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /^\s*import\s/m)
  assert.doesNotMatch(source, /\brequire\s*\(/)
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|process|localStorage|sessionStorage|globalThis)\b/)
  assert.doesNotMatch(source, /\bDate\b|\bMath\.random\b|\bconsole\./)
  assert.doesNotMatch(source, /randomUUID|\bcrypto\b/i)
  assert.doesNotMatch(source, /fixture/i)

  assert.equal(typeof captureTemplateEditBase, 'function')
  assert.equal(typeof pickLatestTemplateVersion, 'function')
  assert.equal(typeof decideTemplateEdit, 'function')

  const template = makeTemplate()
  const input = {
    style_id: 'style-a',
    set_key: 'set-a',
    base: captureTemplateEditBase(template),
    templates: [template],
    frozen: false,
    references: [],
    draft: makeDraft('set-a'),
  }
  const first = decideTemplateEdit(input)
  const second = decideTemplateEdit(input)
  assert.deepEqual(first, second)
  assert.equal(first.template_id, template.id)
  assert.equal(first.latest_template_version_id, template.template_version_id)
  assert.equal(Object.hasOwn(first, 'new_template_version_id'), false)
  assert.deepEqual(Object.keys(first.draft).sort(), ['name', 'set_key', 'slots'])
})
