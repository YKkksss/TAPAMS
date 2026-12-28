/**
 * P06 商品库 · 款式级「可印区域方案」纯逻辑模块。
 *
 * 面向“同一姿势多颜色底图”的复用场景：
 * - 在 1 张代表素材上框定 1~N 个归一化 [0, 1] 印花区域，每个区域显式标明正面(front)或背面(back)；
 * - 通过批量绑定将同一方案复用到不同颜色的同款素材；
 * - 模板套系选入素材时自动继承该素材绑定的方案区域，同时保留单槽位独立微调能力；
 * - 更新方案时仅按需同步未冻结模板，已冻结版本保持不可变。
 */
import type {
  Placement,
  Side,
  TemplateRegionIn,
  TemplateSlotIn,
} from './templates'
import type {PrintRegionScheme, ProductMaterial} from './page'
import {partName,presets,validPart} from '../../workbench/print-parts.mjs'

// 预设部位固定配色。自定义部位和同部位的其他框从剩余颜色中取色，不写入方案数据。
const frameColors = [
  '#19bd84', '#3885ff', '#f05a91', '#e4a21b', '#995ef5', '#0ab6d0',
  '#fa7540', '#c954ce', '#82b91c', '#f54650', '#3c55d6', '#008f85',
  '#ba6d3b', '#bc3763', '#7285ad', '#167fc0', '#8f45ab', '#d3bd22',
  '#008f46', '#df5c16',
]
const presetColors = new Map(presets.map((p, i) => [p.part, frameColors[i]]))

export function regionFrames(regions: readonly TemplateRegionIn[]) {
  const used = new Set<string>()
  const colors = regions.map(region => {
    const color = presetColors.get(partName(region))
    if (!color || used.has(color)) return
    used.add(color)
    return color
  })
  const remaining = frameColors.filter(color => !used.has(color))
  return regions.map((region, index) => ({
    region, index, color: colors[index] ?? remaining.pop() ?? frameColors[index % frameColors.length],
  }))
}

export const DEFAULT_FRONT_PLACEMENT: Placement = Object.freeze({
  x: 0.25,
  y: 0.24,
  width: 0.5,
  height: 0.48,
  rotation_deg: 0,
})

export const DEFAULT_BACK_PLACEMENT: Placement = Object.freeze({
  x: 0.28,
  y: 0.22,
  width: 0.44,
  height: 0.46,
  rotation_deg: 0,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function roundCoord(value: number): number {
  return Math.round(value * 10000) / 10000
}

export function clonePlacement(placement: Placement): Placement {
  const next: Placement = {
    x: roundCoord(placement.x),
    y: roundCoord(placement.y),
    width: roundCoord(placement.width),
    height: roundCoord(placement.height),
    rotation_deg: Math.round(placement.rotation_deg * 100) / 100,
  }
  if (typeof placement.print_width_mm === 'number' && Number.isFinite(placement.print_width_mm) && placement.print_width_mm > 0) {
    next.print_width_mm = Math.round(placement.print_width_mm)
  }
  return next
}

export function cloneSchemeRegions(regions: readonly TemplateRegionIn[]): TemplateRegionIn[] {
  return regions.map((region) => ({
    side: region.side === 'back' ? 'back' : 'front',
    ...(region.part ? {part:region.part} : {}),
    placement: clonePlacement(region.placement),
  }))
}

export function createSchemeId(existingIds: readonly string[]): string {
  const used = new Set(existingIds)
  for (let index = 1; index < 10000; index += 1) {
    const candidate = `scheme-${index}`
    if (!used.has(candidate)) return candidate
  }
  return `scheme-${Date.now()}`
}

function validateSchemePlacement(placement: unknown): string | null {
  if (!isRecord(placement)) return '坐标必须是对象'
  const {x, y, width, height, rotation_deg: rotation, print_width_mm: printWidth} = placement
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof width !== 'number' || !Number.isFinite(width) ||
    typeof height !== 'number' || !Number.isFinite(height) ||
    typeof rotation !== 'number' || !Number.isFinite(rotation)
  ) {
    return '坐标参数必须为有限数字'
  }
  if (x < 0 || x > 1 || y < 0 || y > 1) return '坐标 X/Y 必须在 0 到 1 之间'
  if (width <= 0 || width > 1 || height <= 0 || height > 1) return '宽高必须大于 0 且不超过 1'
  if (rotation < -180 || rotation > 180) return '旋转角度必须在 -180 到 180 之间'
  if (printWidth !== undefined) {
    if (typeof printWidth !== 'number' || !Number.isFinite(printWidth) || !Number.isInteger(printWidth) || printWidth < 1 || printWidth > 2000) {
      return '印刷宽度必须为 1~2000 的正整数毫米'
    }
  }
  const halfW = width / 2
  const halfH = height / 2
  const cx = x + halfW
  const cy = y + halfH
  const rad = (rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const offsets: Array<[number, number]> = [
    [-halfW, -halfH],
    [halfW, -halfH],
    [halfW, halfH],
    [-halfW, halfH],
  ]
  for (const [dx, dy] of offsets) {
    const px = cx + dx * cos - dy * sin
    const py = cy + dx * sin + dy * cos
    if (px < -1e-6 || px > 1 + 1e-6 || py < -1e-6 || py > 1 + 1e-6) {
      return '可印区域旋转后的四角越界，定位框必须完整位于归一化底图 [0,1] 内'
    }
  }
  return null
}

export function normalizeRegionSchemes(raw: unknown): PrintRegionScheme[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: PrintRegionScheme[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const sampleAssetId = typeof item.sample_asset_id === 'string' ? item.sample_asset_id.trim() : ''
    if (!id || !name || !sampleAssetId || seen.has(id) || !Array.isArray(item.regions)) continue
    const regions: TemplateRegionIn[] = []
    for (const rawRegion of item.regions) {
      if (!isRecord(rawRegion)) continue
      const side: Side | null = rawRegion.side === 'front' ? 'front' : rawRegion.side === 'back' ? 'back' : null
      if (!side || !isRecord(rawRegion.placement)) continue
      if (validateSchemePlacement(rawRegion.placement) !== null) continue
      const rawPlacement = rawRegion.placement as unknown as Placement
      if (rawRegion.part !== undefined && !validPart(rawRegion.part)) continue
      regions.push({side, ...(rawRegion.part ? {part: rawRegion.part} : {}), placement: clonePlacement(rawPlacement)})
    }
    if (!regions.length) continue
    seen.add(id)
    out.push({id, name, sample_asset_id: sampleAssetId, regions})
  }
  return out
}

export function validateRegionScheme(scheme: PrintRegionScheme): string | null {
  if (!scheme.id.trim()) return '方案标识不能为空'
  if (!scheme.name.trim()) return '请填写可印区域方案名称'
  if (scheme.name.trim().length > 128) return '方案名称不能超过 128 个字符'
  if (!scheme.sample_asset_id.trim()) return '请选择一张代表素材作为参照底图'
  if (!Array.isArray(scheme.regions) || scheme.regions.length === 0) return '至少需要框定 1 个可印区域'
  if (scheme.regions.length > 20) return '单个方案最多支持 20 个可印区域'
  for (let index = 0; index < scheme.regions.length; index += 1) {
    const region = scheme.regions[index]
    if (region.side !== 'front' && region.side !== 'back') {
      return `第 ${index + 1} 个区域必须标明正面或背面`
    }
    if (region.part !== undefined && !validPart(region.part)) return `第 ${index+1} 个区域的部位名称无效`
    const placementError = validateSchemePlacement(region.placement)
    if (placementError) {
      return `第 ${index + 1} 个区域：${placementError}`
    }
  }
  return null
}

export function deriveMaterialSideFromRegions(
  regions: readonly TemplateRegionIn[],
): 'front' | 'back' | 'pair' | 'unknown' {
  let hasFront = false
  let hasBack = false
  for (const region of regions) {
    if (region.side === 'front') hasFront = true
    else if (region.side === 'back') hasBack = true
  }
  if (hasFront && hasBack) return 'pair'
  if (hasFront) return 'front'
  if (hasBack) return 'back'
  return 'unknown'
}

export function summarizeRegionSides(regions: readonly TemplateRegionIn[]): {
  front: number
  back: number
  label: string
} {
  let front = 0
  let back = 0
  for (const region of regions) {
    if (region.side === 'front') front += 1
    else if (region.side === 'back') back += 1
  }
  const parts: string[] = []
  if (front > 0) parts.push(`正面 ${front}`)
  if (back > 0) parts.push(`背面 ${back}`)
  if (regions.some(r=>r.part)) return {front,back,label:[...new Set(regions.map(partName))].join(' · ')}
  return {front, back, label: parts.join(' · ') || '未配置区域'}
}

export function findSchemeById(
  schemes: readonly PrintRegionScheme[],
  schemeId?: string | null,
): PrintRegionScheme | null {
  const id = typeof schemeId === 'string' ? schemeId.trim() : ''
  if (!id) return null
  return schemes.find((item) => item.id === id) ?? null
}

export function resolveMaterialRegions(
  material: ProductMaterial | undefined,
  schemes: readonly PrintRegionScheme[],
): TemplateRegionIn[] {
  if (!material) return []
  const scheme = findSchemeById(schemes, material.region_scheme_id)
  if (!scheme) return []
  return cloneSchemeRegions(scheme.regions)
}

/**
 * 将某个可印区域方案的批量绑定结果应用到商品素材列表：
 * - 被勾选的素材写入 region_scheme_id，自动同步面别，且对非尺码/详情图标记 processing='print'；
 * - 原本绑定该方案但本次取消勾选的素材仅解除 region_scheme_id，不破坏其他方案的绑定。
 */
export function applySchemeBindings(
  materials: readonly ProductMaterial[],
  scheme: PrintRegionScheme,
  selectedAssetIds: readonly string[],
): ProductMaterial[] {
  const selectedSet = new Set(selectedAssetIds.map((id) => id.trim()).filter(Boolean))
  const derivedSide = deriveMaterialSideFromRegions(scheme.regions)
  return materials.map((material) => {
    if (selectedSet.has(material.asset_id)) {
      return {
        ...material,
        region_scheme_id: scheme.id,
        side: derivedSide !== 'unknown' ? derivedSide : material.side,
        processing: material.kind === 'size' ? material.processing : 'print',
      }
    }
    if (material.region_scheme_id === scheme.id) {
      const next: ProductMaterial = {...material}
      delete next.region_scheme_id
      return next
    }
    return {...material}
  })
}

export function removeSchemeFromMaterials(
  materials: readonly ProductMaterial[],
  schemeId: string,
): ProductMaterial[] {
  return materials.map((material) => {
    if (material.region_scheme_id !== schemeId) return {...material}
    const next: ProductMaterial = {...material}
    delete next.region_scheme_id
    return next
  })
}

function regionsEqual(a: readonly TemplateRegionIn[], b: readonly TemplateRegionIn[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (left.side !== right.side || left.part !== right.part) return false
    if (
      roundCoord(left.placement.x) !== roundCoord(right.placement.x) ||
      roundCoord(left.placement.y) !== roundCoord(right.placement.y) ||
      roundCoord(left.placement.width) !== roundCoord(right.placement.width) ||
      roundCoord(left.placement.height) !== roundCoord(right.placement.height) ||
      Math.round(left.placement.rotation_deg * 100) !== Math.round(right.placement.rotation_deg * 100) ||
      (left.placement.print_width_mm ?? null) !== (right.placement.print_width_mm ?? null)
    ) {
      return false
    }
  }
  return true
}

/**
 * 按绑定底图集合同步未冻结模板的槽位可印区域（跳过无印花的 detail 槽位除非原本有区或绑定底图）。
 * 调用方须确保仅对 `!template.frozen` 的模板执行同步。
 */
export function syncUnfrozenTemplateSlots(
  slots: readonly TemplateSlotIn[],
  boundAssetIds: ReadonlySet<string>,
  regions: readonly TemplateRegionIn[],
): {changed: boolean; slots: TemplateSlotIn[]} {
  let changed = false
  const nextSlots = slots.map((slot) => {
    if (!boundAssetIds.has(slot.base_asset_id)) return slot
    const nextRegions = cloneSchemeRegions(regions)
    if (regionsEqual(slot.regions, nextRegions)) return slot
    changed = true
    return {
      ...slot,
      regions: nextRegions,
    }
  })
  return {changed, slots: nextSlots}
}

export function deriveRequiredSidesFromSlots(slots: readonly TemplateSlotIn[]): Side[] {
  const hasFront = slots.some((slot) => slot.regions.some((region) => region.side === 'front'))
  const hasBack = slots.some((slot) => slot.regions.some((region) => region.side === 'back'))
  const sides: Side[] = []
  if (hasFront) sides.push('front')
  if (hasBack) sides.push('back')
  return sides.length ? sides : ['front']
}
