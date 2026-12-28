import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applySchemeBindings,
  deriveMaterialSideFromRegions,
  normalizeRegionSchemes,
  regionFrames,
  removeSchemeFromMaterials,
  resolveMaterialRegions,
  syncUnfrozenTemplateSlots,
  validateRegionScheme,
} from '../../renderer/catalog/region-schemes.ts'
import {presets} from '../../workbench/print-parts.mjs'

test('每框独立配色，预设部位不受画框顺序影响，颜色不会写入方案', () => {
  const regions = [
    ...presets,
    ...Array.from({length: 10}, (_, i) => i % 2 ? presets[0] : {part: '口袋' + i, side: 'front'}),
  ]
  const frames = regionFrames(regions)
  assert.equal(frames.length, 20)
  assert.equal(new Set(frames.map(frame => frame.color)).size, 20)
  assert.equal(regionFrames([presets[1]])[0].color, frames[1].color)
  const repeated = regionFrames(Array(20).fill(presets[0]))
  assert.equal(new Set(repeated.map(frame => frame.color)).size, 20)
  assert.ok(regions.every(region => !('color' in region)))
})

test('多区域正背方案校验、归一化与面别推导', () => {
  const scheme = {
    id: 'scheme-1',
    name: '女童正背同框模特',
    sample_asset_id: 'asset-white-2',
    regions: [
      {side: 'front', placement: {x: 0.1, y: 0.25, width: 0.3, height: 0.4, rotation_deg: 0, print_width_mm: 240}},
      {side: 'back', placement: {x: 0.58, y: 0.24, width: 0.3, height: 0.4, rotation_deg: -2}},
    ],
  }
  assert.equal(validateRegionScheme(scheme), null)
  assert.equal(deriveMaterialSideFromRegions(scheme.regions), 'pair')
  assert.equal(deriveMaterialSideFromRegions([scheme.regions[0]]), 'front')
  assert.equal(deriveMaterialSideFromRegions([scheme.regions[1]]), 'back')

  const normalized = normalizeRegionSchemes([
    scheme,
    {id: '', name: '无效', sample_asset_id: 'a', regions: scheme.regions},
    {id: 'scheme-bad', name: '越界', sample_asset_id: 'a', regions: [{side: 'front', placement: {x: 0.8, y: 0.1, width: 0.5, height: 0.5, rotation_deg: 0}}]},
  ])
  assert.equal(normalized.length, 1)
  assert.equal(normalized[0].regions.length, 2)
})

test('失败与边界校验：空名称、空区域、旋转越界均被拒绝', () => {
  assert.match(
    validateRegionScheme({
      id: 's1',
      name: '   ',
      sample_asset_id: 'a1',
      regions: [{side: 'front', placement: {x: 0.2, y: 0.2, width: 0.4, height: 0.4, rotation_deg: 0}}],
    }) || '',
    /方案名称/,
  )
  assert.match(
    validateRegionScheme({
      id: 's1',
      name: '空区域',
      sample_asset_id: 'a1',
      regions: [],
    }) || '',
    /至少需要框定/,
  )
  assert.match(
    validateRegionScheme({
      id: 's1',
      name: '越界',
      sample_asset_id: 'a1',
      regions: [{side: 'back', placement: {x: 0.7, y: 0.2, width: 0.4, height: 0.4, rotation_deg: 0}}],
    }) || '',
    /越界/,
  )
})

test('手动选择素材后批量绑定与解除绑定', () => {
  const materials = [
    {asset_id: 'a-white-1', file_name: '女童短袖模板-1高清版-白色.jpg', kind: 'model', color_code: 'white', side: 'unknown', processing: 'pending', sort_no: 0},
    {asset_id: 'a-pink-1', file_name: '女童短袖模板-1高清版-粉色.jpg', kind: 'model', color_code: 'pink', side: 'unknown', processing: 'pending', sort_no: 1},
    {asset_id: 'a-black-1', file_name: '女童短袖模板-1高清版-黑色.jpg', kind: 'model', color_code: 'black', side: 'unknown', processing: 'pending', sort_no: 2},
    {asset_id: 'a-white-2', file_name: '女童短袖模板-2高清版-白色.jpg', kind: 'model', color_code: 'white', side: 'unknown', processing: 'pending', sort_no: 3},
    {asset_id: 'a-size', file_name: '尺码表.jpg', kind: 'size', side: 'unknown', processing: 'original', sort_no: 4},
  ]

  const selected = ['a-white-1', 'a-pink-1', 'a-black-1']

  const scheme = {
    id: 'scheme-pose-1',
    name: '女童模特1-正面',
    sample_asset_id: 'a-white-1',
    regions: [{side: 'front', placement: {x: 0.25, y: 0.3, width: 0.42, height: 0.4, rotation_deg: 0}}],
  }

  const bound = applySchemeBindings(materials, scheme, selected)
  assert.equal(bound[0].region_scheme_id, 'scheme-pose-1')
  assert.equal(bound[1].region_scheme_id, 'scheme-pose-1')
  assert.equal(bound[2].region_scheme_id, 'scheme-pose-1')
  assert.equal(bound[0].side, 'front')
  assert.equal(bound[1].processing, 'print')
  assert.equal(bound[3].region_scheme_id, undefined)

  // 继承解析返回独立副本，避免修改槽位污染方案
  const inherited = resolveMaterialRegions(bound[1], [scheme])
  assert.equal(inherited.length, 1)
  inherited[0].placement.x = 0.05
  assert.equal(scheme.regions[0].placement.x, 0.25)

  // 取消勾选黑色后仅解除黑色，保留白/粉
  const updated = applySchemeBindings(bound, scheme, ['a-white-1', 'a-pink-1'])
  assert.equal(updated[0].region_scheme_id, 'scheme-pose-1')
  assert.equal(updated[1].region_scheme_id, 'scheme-pose-1')
  assert.equal(updated[2].region_scheme_id, undefined)

  // 删除方案后清理全部绑定引用
  const cleaned = removeSchemeFromMaterials(updated, 'scheme-pose-1')
  assert.equal(cleaned.some((item) => item.region_scheme_id === 'scheme-pose-1'), false)
})

test('未冻结模板按绑定底图同步区域，未绑定槽位保持不变', () => {
  const slots = [
    {
      slot_key: 'main-1',
      kind: 'main',
      base_asset_id: 'a-white-1',
      sort_no: 0,
      regions: [{side: 'front', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}}],
    },
    {
      slot_key: 'main-2',
      kind: 'main',
      base_asset_id: 'a-other',
      sort_no: 1,
      regions: [{side: 'back', placement: {x: 0.2, y: 0.2, width: 0.5, height: 0.5, rotation_deg: 0}}],
    },
  ]
  const nextRegions = [
    {side: 'front', placement: {x: 0.2, y: 0.25, width: 0.35, height: 0.38, rotation_deg: 0}},
    {side: 'back', placement: {x: 0.58, y: 0.25, width: 0.32, height: 0.38, rotation_deg: 0}},
  ]
  const synced = syncUnfrozenTemplateSlots(slots, new Set(['a-white-1']), nextRegions)
  assert.equal(synced.changed, true)
  assert.equal(synced.slots[0].regions.length, 2)
  assert.equal(synced.slots[0].regions[1].side, 'back')
  assert.equal(synced.slots[1].regions.length, 1)
  assert.equal(synced.slots[1].regions[0].placement.x, 0.2)

  // 幂等：再次同步相同区域返回 changed=false
  const again = syncUnfrozenTemplateSlots(synced.slots, new Set(['a-white-1']), nextRegions)
  assert.equal(again.changed, false)
})
