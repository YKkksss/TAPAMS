/**
 * P06 商品模板版本编辑决策：按冻结 OpenAPI Template 字段核对归属、最新版本、
 * 编辑起始 row_version、冻结与生产引用状态，并给出纯函数保存决策。
 * 不生成服务端 ID，不修改输入，不执行存储或网络动作。
 */

import {validPart} from '../../workbench/print-parts.mjs'

export type TemplateSide = 'front' | 'back'
export type TemplateSlotKind = 'main' | 'sku' | 'detail'
export type TemplateProductState = 'draft' | 'rendering' | 'ready' | 'frozen' | 'retired'

export type TemplatePlacement = {
  x: number
  y: number
  width: number
  height: number
  rotation_deg: number
  print_width_mm?: number
}

export type TemplateRegion = {
  part?: string
  side: TemplateSide
  placement: TemplatePlacement
}

/** OpenAPI TemplateSlotIn。 */
export type TemplateSlotIn = {
  slot_key: string
  kind: TemplateSlotKind
  color_code?: string
  base_asset_id: string
  asset_meta?: {
    sha256?: string
    mime_type?: string
    size_bytes?: number
    width_px?: number
    height_px?: number
  }
  sort_no: number
  regions: TemplateRegion[]
}

/** OpenAPI TemplateWrite 字段；供决策返回深拷贝草稿，不附带服务端生成的 ID。 */
export type TemplateWriteDraft = {
  set_key: string
  name: string
  slots: TemplateSlotIn[]
}

/** OpenAPI Template（由 listTemplates/getTemplate 返回的版本视图）。 */
export type Template = {
  id: string
  style_id: string
  set_key: string
  name: string
  slots: TemplateSlotIn[]
  template_version_id: string
  version_no: number
  row_version: number
}

/** 引用模板版本的商品/发布稿字段子集（冻结 OpenAPI Product / ReleaseDraft）。 */
export type TemplateUsageReference = {
  id: string
  template_version_id: string
  state: TemplateProductState
}

/** 用户开始编辑时从当前最新 Template 抓取的基准。 */
export type TemplateEditBase = {
  style_id: string
  set_key: string
  template_version_id: string
  version_no: number
  row_version: number
}

export type TemplateEditInput = {
  /** 商品详情所属款式 ID。 */
  style_id: string
  /** 本次编辑目标模板套系键。 */
  set_key: string
  /** 打开编辑时抓取的最新 Template 基准，含 row_version。 */
  base: TemplateEditBase
  /** 当前服务端返回的模板版本列表，可包含历史版本与同一商品的其他套系。 */
  templates: Template[]
  /** 当前最新版本是否冻结：true=已冻结，false=未冻结，缺省/null/'unknown'=状态不明。 */
  frozen?: boolean | 'unknown' | null
  /** 引用模板版本的商品或发布稿；空数组=确认无引用，缺省/null=状态不明。 */
  references?: TemplateUsageReference[] | null
  /** 用户编辑后的完整模板内容（TemplateWrite）。 */
  draft: TemplateWriteDraft
}

export type TemplateEditIssueCode =
  | 'INVALID_INPUT'
  | 'REQUIRED'
  | 'UNKNOWN_FIELD'
  | 'MISMATCH_STYLE'
  | 'MISMATCH_SET'
  | 'TEMPLATE_NOT_FOUND'
  | 'AMBIGUOUS_VERSION'
  | 'STALE_VERSION'
  | 'UNKNOWN_STATUS'

export type TemplateEditIssue = {
  /** 可定位字段路径，如 base.row_version、templates[1].style_id、draft.slots[0].regions[0].placement.x */
  path: string
  code: TemplateEditIssueCode
  /** 中文说明。 */
  message: string
}

export type TemplateVersionSummary = {
  /** 套系 ID（Template.id）。 */
  template_id: string
  style_id: string
  set_key: string
  template_version_id: string
  version_no: number
  row_version: number
}

export type TemplateEditAction = 'overwrite' | 'create_version' | 'reload' | 'reject'
export type TemplateEditReason = 'editable' | 'frozen' | 'referenced' | 'frozen_and_referenced'

export type TemplateEditDecision =
  | {
      ok: true
      action: 'overwrite' | 'create_version'
      reason: TemplateEditReason
      style_id: string
      set_key: string
      /** 目标套系 ID（现有 Template.id）。 */
      template_id: string
      /** 当前最新模板版本 ID（现有 Template.template_version_id）。 */
      latest_template_version_id: string
      latest_version_no: number
      /** 用户开始编辑时的 row_version。 */
      start_row_version: number
      /** 当前最新 row_version，供提交时做并发版本依据。 */
      expected_row_version: number
      /** 当前最新版本冻结状态；null 表示状态不明但不影响已确认的另存决定。 */
      frozen: boolean | null
      /** 引用当前最新版本的生产记录 ID；null 表示引用状态不明，空数组表示明确无引用。 */
      referenced_product_ids: string[] | null
      /** 用户提交内容的深拷贝，不含服务端生成的 ID、版本号或行版本。 */
      draft: TemplateWriteDraft
    }
  | {
      ok: false
      action: 'reload' | 'reject'
      errors: TemplateEditIssue[]
      latest?: TemplateVersionSummary
    }

type ParsedTemplate = {
  index: number
  template: Template
}

type ParsedSlotResult = {
  slot: TemplateSlotIn | null
}

const EDIT_INPUT_KEYS: ReadonlySet<string> = new Set([
  'style_id',
  'set_key',
  'base',
  'templates',
  'frozen',
  'references',
  'draft',
])
const BASE_KEYS: ReadonlySet<string> = new Set([
  'style_id',
  'set_key',
  'template_version_id',
  'version_no',
  'row_version',
])
const TEMPLATE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'style_id',
  'set_key',
  'name',
  'slots',
  'template_version_id',
  'version_no',
  'row_version',
])
const REFERENCE_KEYS: ReadonlySet<string> = new Set(['id', 'template_version_id', 'state'])
const DRAFT_KEYS: ReadonlySet<string> = new Set(['set_key', 'name', 'slots'])
const SLOT_KEYS: ReadonlySet<string> = new Set([
  'slot_key',
  'kind',
  'color_code',
  'base_asset_id',
  'sort_no',
  'regions',
])
const REGION_KEYS: ReadonlySet<string> = new Set(['side', 'placement', 'part'])
const PLACEMENT_KEYS: ReadonlySet<string> = new Set([
  'x',
  'y',
  'width',
  'height',
  'rotation_deg',
  'print_width_mm',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function pushUnknownFields(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  errors: TemplateEditIssue[],
): boolean {
  let ok = true
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      errors.push({
        path: prefix ? `${prefix}.${key}` : key,
        code: 'UNKNOWN_FIELD',
        message: `不支持的字段 ${key}`,
      })
      ok = false
    }
  }
  return ok
}

function readRequiredString(
  value: unknown,
  path: string,
  label: string,
  errors: TemplateEditIssue[],
): string | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: `${label}不能为空`})
    return null
  }
  if (typeof value !== 'string') {
    errors.push({path, code: 'INVALID_INPUT', message: `${label}必须是字符串`})
    return null
  }
  if (value.trim() === '') {
    errors.push({path, code: 'REQUIRED', message: `${label}不能为空或仅包含空白`})
    return null
  }
  return value
}

function readPositiveInteger(
  value: unknown,
  path: string,
  label: string,
  errors: TemplateEditIssue[],
): number | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: `${label}不能为空`})
    return null
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    errors.push({path, code: 'INVALID_INPUT', message: `${label}必须是正整数`})
    return null
  }
  return value
}

function readNonNegativeInteger(
  value: unknown,
  path: string,
  label: string,
  errors: TemplateEditIssue[],
): number | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: `${label}不能为空`})
    return null
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    errors.push({path, code: 'INVALID_INPUT', message: `${label}必须是非负整数`})
    return null
  }
  return value
}

function readRangedNumber(
  value: unknown,
  path: string,
  label: string,
  min: number,
  max: number,
  exclusiveMin: boolean,
  errors: TemplateEditIssue[],
): number | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: `${label}不能为空`})
    return null
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({path, code: 'INVALID_INPUT', message: `${label}必须是有限数字`})
    return null
  }
  if ((exclusiveMin && value <= min) || (!exclusiveMin && value < min) || value > max) {
    errors.push({
      path,
      code: 'INVALID_INPUT',
      message: `${label}必须${exclusiveMin ? '大于' : '不小于'} ${min} 且不大于 ${max}`,
    })
    return null
  }
  return value
}

function readSlotKind(
  value: unknown,
  path: string,
  errors: TemplateEditIssue[],
): TemplateSlotKind | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: '槽位用途不能为空'})
    return null
  }
  if (value === 'main' || value === 'sku' || value === 'detail') return value
  errors.push({path, code: 'INVALID_INPUT', message: '槽位用途必须是 main、sku 或 detail'})
  return null
}

function readSide(
  value: unknown,
  path: string,
  errors: TemplateEditIssue[],
): TemplateSide | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: '可印面别不能为空'})
    return null
  }
  if (value === 'front' || value === 'back') return value
  errors.push({path, code: 'INVALID_INPUT', message: '可印面别必须是 front 或 back'})
  return null
}

function readProductState(
  value: unknown,
  path: string,
  errors: TemplateEditIssue[],
): TemplateProductState | null {
  if (value === undefined) {
    errors.push({path, code: 'REQUIRED', message: '引用状态不能为空'})
    return null
  }
  if (
    value === 'draft'
    || value === 'rendering'
    || value === 'ready'
    || value === 'frozen'
    || value === 'retired'
  ) {
    return value
  }
  errors.push({
    path,
    code: 'INVALID_INPUT',
    message: '引用状态必须是 draft、rendering、ready、frozen 或 retired',
  })
  return null
}

function readPlacement(
  raw: unknown,
  path: string,
  errors: TemplateEditIssue[],
): TemplatePlacement | null {
  if (raw === undefined) {
    errors.push({path, code: 'REQUIRED', message: '贴图位置不能为空'})
    return null
  }
  if (!isRecord(raw)) {
    errors.push({path, code: 'INVALID_INPUT', message: '贴图位置必须是对象'})
    return null
  }
  let ok = pushUnknownFields(raw, PLACEMENT_KEYS, path, errors)
  const x = readRangedNumber(own(raw, 'x'), `${path}.x`, '横向位置 x', 0, 1, false, errors)
  const y = readRangedNumber(own(raw, 'y'), `${path}.y`, '纵向位置 y', 0, 1, false, errors)
  const width = readRangedNumber(own(raw, 'width'), `${path}.width`, '宽度 width', 0, 1, true, errors)
  const height = readRangedNumber(own(raw, 'height'), `${path}.height`, '高度 height', 0, 1, true, errors)
  const rotation = readRangedNumber(
    own(raw, 'rotation_deg'),
    `${path}.rotation_deg`,
    '旋转角 rotation_deg',
    -180,
    180,
    false,
    errors,
  )
  let printWidth: number | undefined
  if (Object.hasOwn(raw, 'print_width_mm')) {
    const parsed = readPositiveInteger(
      own(raw, 'print_width_mm'),
      `${path}.print_width_mm`,
      '印刷宽度 print_width_mm',
      errors,
    )
    if (parsed === null) ok = false
    else printWidth = parsed
  }
  if (
    !ok
    || x === null
    || y === null
    || width === null
    || height === null
    || rotation === null
  ) {
    return null
  }
  return {
    x,
    y,
    width,
    height,
    rotation_deg: rotation,
    ...(printWidth !== undefined ? {print_width_mm: printWidth} : {}),
  }
}

function readRegion(
  raw: unknown,
  path: string,
  errors: TemplateEditIssue[],
): TemplateRegion | null {
  if (!isRecord(raw)) {
    errors.push({path, code: 'INVALID_INPUT', message: '可印区域必须是对象'})
    return null
  }
  let ok = pushUnknownFields(raw, REGION_KEYS, path, errors)
  const side = readSide(own(raw, 'side'), `${path}.side`, errors)
  if (side === null) ok = false
  const placement = readPlacement(own(raw, 'placement'), `${path}.placement`, errors)
  if (placement === null) ok = false
  if (!ok || side === null || placement === null) return null
  const part = own(raw, 'part')
  if (part !== undefined && !validPart(part)) {
    errors.push({path: `${path}.part`, code: 'INVALID_INPUT', message: '部位名称应为 1 至 24 个字符'})
    return null
  }
  return {side, placement, ...(part ? {part} : {})}
}

function readSlot(
  raw: unknown,
  path: string,
  errors: TemplateEditIssue[],
): ParsedSlotResult {
  if (!isRecord(raw)) {
    errors.push({path, code: 'INVALID_INPUT', message: '模板槽位必须是对象'})
    return {slot: null}
  }
  let ok = pushUnknownFields(raw, SLOT_KEYS, path, errors)
  const slotKey = readRequiredString(own(raw, 'slot_key'), `${path}.slot_key`, '槽位键', errors)
  if (slotKey === null) ok = false
  const kind = readSlotKind(own(raw, 'kind'), `${path}.kind`, errors)
  if (kind === null) ok = false
  let colorCode: string | undefined
  if (Object.hasOwn(raw, 'color_code')) {
    const parsed = readRequiredString(own(raw, 'color_code'), `${path}.color_code`, '颜色编码', errors)
    if (parsed === null) ok = false
    else colorCode = parsed
  }
  const baseAssetId = readRequiredString(
    own(raw, 'base_asset_id'),
    `${path}.base_asset_id`,
    '基础素材 ID',
    errors,
  )
  if (baseAssetId === null) ok = false
  const sortNo = readNonNegativeInteger(own(raw, 'sort_no'), `${path}.sort_no`, '槽位排序号', errors)
  if (sortNo === null) ok = false

  let regions: TemplateRegion[] | null = null
  const rawRegions = own(raw, 'regions')
  if (rawRegions === undefined) {
    errors.push({path: `${path}.regions`, code: 'REQUIRED', message: '可印区域列表不能为空'})
    ok = false
  } else if (!Array.isArray(rawRegions)) {
    errors.push({path: `${path}.regions`, code: 'INVALID_INPUT', message: '可印区域列表必须是数组'})
    ok = false
  } else {
    const parsedRegions: TemplateRegion[] = []
    let regionsOk = true
    for (let index = 0; index < rawRegions.length; index += 1) {
      const region = readRegion(rawRegions[index], `${path}.regions[${index}]`, errors)
      if (region === null) regionsOk = false
      else parsedRegions.push(region)
    }
    if (regionsOk) regions = parsedRegions
    else ok = false
  }

  if (
    !ok
    || slotKey === null
    || kind === null
    || baseAssetId === null
    || sortNo === null
    || regions === null
  ) {
    return {slot: null}
  }
  return {
    slot: {
      slot_key: slotKey,
      kind,
      ...(colorCode !== undefined ? {color_code: colorCode} : {}),
      base_asset_id: baseAssetId,
      sort_no: sortNo,
      regions,
    },
  }
}

function readTemplateSlots(
  raw: unknown,
  path: string,
  minItems: number,
  errors: TemplateEditIssue[],
): TemplateSlotIn[] | null {
  if (raw === undefined) {
    errors.push({path, code: 'REQUIRED', message: '槽位列表不能为空'})
    return null
  }
  if (!Array.isArray(raw)) {
    errors.push({path, code: 'INVALID_INPUT', message: '槽位列表必须是数组'})
    return null
  }
  if (raw.length < minItems) {
    errors.push({path, code: 'REQUIRED', message: `槽位列表至少需要 ${minItems} 个槽位`})
    return null
  }
  const slots: TemplateSlotIn[] = []
  let ok = true
  for (let index = 0; index < raw.length; index += 1) {
    const parsed = readSlot(raw[index], `${path}[${index}]`, errors)
    if (parsed.slot === null) ok = false
    else slots.push(parsed.slot)
  }
  return ok ? slots : null
}

function readTemplate(
  raw: unknown,
  index: number,
  path: string,
  targetStyleId: string | null,
  errors: TemplateEditIssue[],
): ParsedTemplate | null {
  if (!isRecord(raw)) {
    errors.push({path, code: 'INVALID_INPUT', message: '模板版本必须是对象'})
    return null
  }
  let ok = pushUnknownFields(raw, TEMPLATE_KEYS, path, errors)
  const id = readRequiredString(own(raw, 'id'), `${path}.id`, '模板套系 ID', errors)
  if (id === null) ok = false
  const styleId = readRequiredString(own(raw, 'style_id'), `${path}.style_id`, '模板款式 ID', errors)
  if (styleId === null) ok = false
  const setKey = readRequiredString(own(raw, 'set_key'), `${path}.set_key`, '模板套系键', errors)
  if (setKey === null) ok = false
  const name = readRequiredString(own(raw, 'name'), `${path}.name`, '模板名称', errors)
  if (name === null) ok = false
  const templateVersionId = readRequiredString(
    own(raw, 'template_version_id'),
    `${path}.template_version_id`,
    '模板版本 ID',
    errors,
  )
  if (templateVersionId === null) ok = false
  const versionNo = readPositiveInteger(
    own(raw, 'version_no'),
    `${path}.version_no`,
    '模板版本号',
    errors,
  )
  if (versionNo === null) ok = false
  const rowVersion = readPositiveInteger(
    own(raw, 'row_version'),
    `${path}.row_version`,
    '模板行版本',
    errors,
  )
  if (rowVersion === null) ok = false
  const slots = readTemplateSlots(own(raw, 'slots'), `${path}.slots`, 1, errors)
  if (slots === null) ok = false

  if (styleId !== null && targetStyleId !== null && styleId !== targetStyleId) {
    errors.push({
      path: `${path}.style_id`,
      code: 'MISMATCH_STYLE',
      message: `模板属于款式 ${styleId}，与目标商品款式 ${targetStyleId} 不一致，拒绝跨商品使用`,
    })
    ok = false
  }

  if (
    !ok
    || id === null
    || styleId === null
    || setKey === null
    || name === null
    || templateVersionId === null
    || versionNo === null
    || rowVersion === null
    || slots === null
  ) {
    return null
  }
  return {
    index,
    template: {
      id,
      style_id: styleId,
      set_key: setKey,
      name,
      slots,
      template_version_id: templateVersionId,
      version_no: versionNo,
      row_version: rowVersion,
    },
  }
}

function readReference(
  raw: unknown,
  path: string,
  errors: TemplateEditIssue[],
): TemplateUsageReference | null {
  if (!isRecord(raw)) {
    errors.push({path, code: 'INVALID_INPUT', message: '生产引用必须是对象'})
    return null
  }
  let ok = pushUnknownFields(raw, REFERENCE_KEYS, path, errors)
  const id = readRequiredString(own(raw, 'id'), `${path}.id`, '引用记录 ID', errors)
  if (id === null) ok = false
  const templateVersionId = readRequiredString(
    own(raw, 'template_version_id'),
    `${path}.template_version_id`,
    '引用模板版本 ID',
    errors,
  )
  if (templateVersionId === null) ok = false
  const state = readProductState(own(raw, 'state'), `${path}.state`, errors)
  if (state === null) ok = false
  if (!ok || id === null || templateVersionId === null || state === null) return null
  return {id, template_version_id: templateVersionId, state}
}

function summarize(template: Template): TemplateVersionSummary {
  return {
    template_id: template.id,
    style_id: template.style_id,
    set_key: template.set_key,
    template_version_id: template.template_version_id,
    version_no: template.version_no,
    row_version: template.row_version,
  }
}

/** 从已加载的 Template 版本抓取编辑基准（含用户开始编辑时的 row_version），返回新对象。 */
export function captureTemplateEditBase(template: Template): TemplateEditBase {
  return {
    style_id: template.style_id,
    set_key: template.set_key,
    template_version_id: template.template_version_id,
    version_no: template.version_no,
    row_version: template.row_version,
  }
}

/**
 * 按款式与套系挑选 version_no 最大的模板版本；同一最新版本号重复时返回 null（歧义不猜测）。
 * 其他款式或其他套系的条目不会影响结果。
 */
export function pickLatestTemplateVersion(
  templates: readonly Template[],
  styleId: string,
  setKey: string,
): Template | null {
  let latest: Template | null = null
  let ambiguous = false
  for (const template of templates) {
    if (template.style_id !== styleId || template.set_key !== setKey) continue
    if (latest === null || template.version_no > latest.version_no) {
      latest = template
      ambiguous = false
    } else if (template.version_no === latest.version_no) {
      ambiguous = true
    }
  }
  return ambiguous ? null : latest
}

/**
 * 对商品详情模板编辑给出纯函数决策：
 * - 核对目标款式/套系归属与当前最新版本；
 * - 起始 row_version 或版本已过期时返回 reload，禁止覆盖；
 * - 已冻结或被生产引用时仅返回 create_version（另存新版本），绝不覆盖；
 * - 冻结或引用状态不明且没有已确认的另存理由时返回 reload，禁止直接覆盖；
 * - 返回的草稿是用户输入的深拷贝，不生成任何服务端 ID 或版本号。
 */
export function decideTemplateEdit(input: unknown): TemplateEditDecision {
  if (!isRecord(input)) {
    return {
      ok: false,
      action: 'reject',
      errors: [{path: 'input', code: 'INVALID_INPUT', message: '模板编辑决策输入必须是对象'}],
    }
  }

  const errors: TemplateEditIssue[] = []
  pushUnknownFields(input, EDIT_INPUT_KEYS, '', errors)

  const styleId = readRequiredString(own(input, 'style_id'), 'style_id', '目标款式 ID', errors)
  const setKey = readRequiredString(own(input, 'set_key'), 'set_key', '目标套系键', errors)

  let base: TemplateEditBase | null = null
  const rawBase = own(input, 'base')
  if (rawBase === undefined) {
    errors.push({path: 'base', code: 'REQUIRED', message: '编辑基准不能为空'})
  } else if (!isRecord(rawBase)) {
    errors.push({path: 'base', code: 'INVALID_INPUT', message: '编辑基准必须是对象'})
  } else {
    pushUnknownFields(rawBase, BASE_KEYS, 'base', errors)
    const baseStyleId = readRequiredString(
      own(rawBase, 'style_id'),
      'base.style_id',
      '基准款式 ID',
      errors,
    )
    const baseSetKey = readRequiredString(
      own(rawBase, 'set_key'),
      'base.set_key',
      '基准套系键',
      errors,
    )
    const baseVersionId = readRequiredString(
      own(rawBase, 'template_version_id'),
      'base.template_version_id',
      '基准模板版本 ID',
      errors,
    )
    const baseVersionNo = readPositiveInteger(
      own(rawBase, 'version_no'),
      'base.version_no',
      '基准模板版本号',
      errors,
    )
    const baseRowVersion = readPositiveInteger(
      own(rawBase, 'row_version'),
      'base.row_version',
      '开始编辑时的 row_version',
      errors,
    )
    if (baseStyleId !== null && styleId !== null && baseStyleId !== styleId) {
      errors.push({
        path: 'base.style_id',
        code: 'MISMATCH_STYLE',
        message: `编辑基准属于款式 ${baseStyleId}，与目标商品款式 ${styleId} 不一致，拒绝跨商品编辑`,
      })
    }
    if (baseSetKey !== null && setKey !== null && baseSetKey !== setKey) {
      errors.push({
        path: 'base.set_key',
        code: 'MISMATCH_SET',
        message: `编辑基准属于套系 ${baseSetKey}，与目标套系 ${setKey} 不一致，拒绝错套系编辑`,
      })
    }
    if (
      baseStyleId !== null
      && baseSetKey !== null
      && baseVersionId !== null
      && baseVersionNo !== null
      && baseRowVersion !== null
    ) {
      base = {
        style_id: baseStyleId,
        set_key: baseSetKey,
        template_version_id: baseVersionId,
        version_no: baseVersionNo,
        row_version: baseRowVersion,
      }
    }
  }

  let latest: Template | null = null
  const rawTemplates = own(input, 'templates')
  if (rawTemplates === undefined) {
    errors.push({path: 'templates', code: 'REQUIRED', message: '模板版本列表不能为空'})
  } else if (!Array.isArray(rawTemplates)) {
    errors.push({path: 'templates', code: 'INVALID_INPUT', message: '模板版本列表必须是数组'})
  } else if (rawTemplates.length === 0) {
    errors.push({path: 'templates', code: 'REQUIRED', message: '模板版本列表至少需要一个版本'})
  } else {
    const parsedTemplates: ParsedTemplate[] = []
    for (let index = 0; index < rawTemplates.length; index += 1) {
      const parsed = readTemplate(rawTemplates[index], index, `templates[${index}]`, styleId, errors)
      if (parsed !== null) parsedTemplates.push(parsed)
    }
    const candidates = styleId !== null && setKey !== null
      ? parsedTemplates.filter(
        entry => entry.template.style_id === styleId && entry.template.set_key === setKey,
      )
      : []
    if (styleId !== null && setKey !== null && candidates.length === 0) {
      errors.push({
        path: 'templates',
        code: 'TEMPLATE_NOT_FOUND',
        message: `未找到款式 ${styleId} 的模板套系 ${setKey}，拒绝编辑`,
      })
    }
    if (candidates.length > 0) {
      const firstTemplateId = candidates[0].template.id
      for (let index = 1; index < candidates.length; index += 1) {
        const entry = candidates[index]
        if (entry.template.id !== firstTemplateId) {
          errors.push({
            path: `templates[${entry.index}].id`,
            code: 'MISMATCH_SET',
            message: `模板套系 ${setKey} 出现不一致的模板 ID，拒绝串套系操作`,
          })
        }
      }
      let maxVersionNo = 0
      for (const entry of candidates) {
        if (entry.template.version_no > maxVersionNo) maxVersionNo = entry.template.version_no
      }
      const maxEntries = candidates.filter(entry => entry.template.version_no === maxVersionNo)
      latest = maxEntries[0].template
      for (let index = 1; index < maxEntries.length; index += 1) {
        errors.push({
          path: `templates[${maxEntries[index].index}].version_no`,
          code: 'AMBIGUOUS_VERSION',
          message: `模板套系 ${setKey} 存在重复的最新版本号 ${maxVersionNo}，无法确定最新版本`,
        })
      }
    }
  }

  let frozenKnown: boolean | null = null
  const rawFrozen = own(input, 'frozen')
  if (rawFrozen !== undefined && rawFrozen !== null && rawFrozen !== 'unknown') {
    if (rawFrozen === true || rawFrozen === false) frozenKnown = rawFrozen
    else {
      errors.push({
        path: 'frozen',
        code: 'INVALID_INPUT',
        message: '冻结状态必须是 true、false 或 "unknown"',
      })
    }
  }

  let parsedReferences: TemplateUsageReference[] | null = null
  const rawReferences = own(input, 'references')
  if (rawReferences !== undefined && rawReferences !== null) {
    if (!Array.isArray(rawReferences)) {
      errors.push({path: 'references', code: 'INVALID_INPUT', message: '生产引用列表必须是数组'})
    } else {
      const references: TemplateUsageReference[] = []
      let referencesOk = true
      for (let index = 0; index < rawReferences.length; index += 1) {
        const reference = readReference(rawReferences[index], `references[${index}]`, errors)
        if (reference === null) referencesOk = false
        else references.push(reference)
      }
      if (referencesOk) parsedReferences = references
    }
  }

  let draftClone: TemplateWriteDraft | null = null
  const rawDraft = own(input, 'draft')
  if (rawDraft === undefined) {
    errors.push({path: 'draft', code: 'REQUIRED', message: '模板提交内容不能为空'})
  } else if (!isRecord(rawDraft)) {
    errors.push({path: 'draft', code: 'INVALID_INPUT', message: '模板提交内容必须是对象'})
  } else {
    let draftOk = pushUnknownFields(rawDraft, DRAFT_KEYS, 'draft', errors)
    const draftSetKey = readRequiredString(
      own(rawDraft, 'set_key'),
      'draft.set_key',
      '提交套系键',
      errors,
    )
    if (draftSetKey === null) draftOk = false
    else if (setKey !== null && draftSetKey !== setKey) {
      errors.push({
        path: 'draft.set_key',
        code: 'MISMATCH_SET',
        message: `提交套系 ${draftSetKey} 与目标套系 ${setKey} 不一致，拒绝跨套系提交`,
      })
      draftOk = false
    }
    const draftName = readRequiredString(own(rawDraft, 'name'), 'draft.name', '模板名称', errors)
    if (draftName === null) draftOk = false
    const draftSlots = readTemplateSlots(own(rawDraft, 'slots'), 'draft.slots', 1, errors)
    if (draftSlots === null) draftOk = false
    if (draftOk && draftSetKey !== null && draftName !== null && draftSlots !== null) {
      draftClone = {set_key: draftSetKey, name: draftName, slots: draftSlots}
    }
  }

  const latestSummary = latest !== null ? summarize(latest) : undefined
  if (errors.length > 0) {
    return latestSummary !== undefined
      ? {ok: false, action: 'reject', errors, latest: latestSummary}
      : {ok: false, action: 'reject', errors}
  }
  if (latest === null || base === null || draftClone === null) {
    return {
      ok: false,
      action: 'reject',
      errors: [{path: 'input', code: 'INVALID_INPUT', message: '模板编辑信息不完整，无法给出决策'}],
    }
  }

  const current = summarize(latest)
  const staleErrors: TemplateEditIssue[] = []
  if (base.row_version !== latest.row_version) {
    staleErrors.push({
      path: 'base.row_version',
      code: 'STALE_VERSION',
      message: `模板已过期：开始编辑时 row_version 为 ${base.row_version}，当前最新为 ${latest.row_version}，请重新加载最新版本，禁止直接覆盖`,
    })
  }
  if (base.template_version_id !== latest.template_version_id) {
    staleErrors.push({
      path: 'base.template_version_id',
      code: 'STALE_VERSION',
      message: `模板版本已变化：开始编辑时为 ${base.template_version_id}，当前最新为 ${latest.template_version_id}，请重新加载最新版本`,
    })
  }
  if (base.version_no !== latest.version_no) {
    staleErrors.push({
      path: 'base.version_no',
      code: 'STALE_VERSION',
      message: `模板版本号已变化：开始编辑时为 ${base.version_no}，当前最新为 ${latest.version_no}，请重新加载最新版本`,
    })
  }
  if (staleErrors.length > 0) {
    return {ok: false, action: 'reload', errors: staleErrors, latest: current}
  }

  const referencedIds: string[] | null = parsedReferences === null
    ? null
    : Array.from(
      new Set(
        parsedReferences
          .filter(reference => reference.template_version_id === latest.template_version_id)
          .map(reference => reference.id),
      ),
    )
  const frozenRestricted = frozenKnown === true
  const referencedRestricted = referencedIds !== null && referencedIds.length > 0

  if (frozenRestricted || referencedRestricted) {
    const reason: TemplateEditReason = frozenRestricted && referencedRestricted
      ? 'frozen_and_referenced'
      : frozenRestricted
        ? 'frozen'
        : 'referenced'
    return {
      ok: true,
      action: 'create_version',
      reason,
      style_id: latest.style_id,
      set_key: latest.set_key,
      template_id: latest.id,
      latest_template_version_id: latest.template_version_id,
      latest_version_no: latest.version_no,
      start_row_version: base.row_version,
      expected_row_version: latest.row_version,
      frozen: frozenKnown,
      referenced_product_ids: referencedIds,
      draft: draftClone,
    }
  }

  if (frozenKnown === null || referencedIds === null) {
    const statusErrors: TemplateEditIssue[] = []
    if (frozenKnown === null) {
      statusErrors.push({
        path: 'frozen',
        code: 'UNKNOWN_STATUS',
        message: '冻结状态不明，禁止直接覆盖，请重新加载当前模板版本状态',
      })
    }
    if (referencedIds === null) {
      statusErrors.push({
        path: 'references',
        code: 'UNKNOWN_STATUS',
        message: '生产引用状态不明，禁止直接覆盖，请重新加载当前模板版本引用状态',
      })
    }
    return {ok: false, action: 'reload', errors: statusErrors, latest: current}
  }

  return {
    ok: true,
    action: 'overwrite',
    reason: 'editable',
    style_id: latest.style_id,
    set_key: latest.set_key,
    template_id: latest.id,
    latest_template_version_id: latest.template_version_id,
    latest_version_no: latest.version_no,
    start_row_version: base.row_version,
    expected_row_version: latest.row_version,
    frozen: false,
    referenced_product_ids: [],
    draft: draftClone,
  }
}
