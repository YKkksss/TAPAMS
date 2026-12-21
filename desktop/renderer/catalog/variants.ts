/**
 * P06 商品规格：显式选中组合的有效性校验与服装编码稳定映射。
 * 字段遵循冻结 OpenAPI VariantIn，仅处理调用方显式选中的组合，不生成笛卡尔积。
 */

/** OpenAPI VariantIn（additionalProperties: false）。 */
export type VariantIn = {
  color_code: string
  color_label: string
  size_code: string
  size_label: string
}

/** 校验通过后的组合及稳定服装编码（款号+颜色编码+尺码编码）。 */
export type ResolvedVariant = VariantIn & {
  garment_code: string
  /** Excel 中的原始 SKU 商家编码；手工录入规格时可以为空。 */
  merchant_sku?: string
}

export type VariantIssueCode =
  | 'INVALID_TYPE'
  | 'REQUIRED'
  | 'BLANK'
  | 'WHITESPACE'
  | 'FORBIDDEN_CHAR'
  | 'UNKNOWN_FIELD'
  | 'DUPLICATE_COMBINATION'
  | 'CONFLICTING_LABEL'

export type VariantIssue = {
  /** 可定位字段路径，如 style_code、variants[0].color_code 或 variants[1] */
  path: string
  /** 选中组合下标；款号或 variants 数组级问题为 null */
  index: number | null
  /** 所在字段；组合级问题为 null */
  field: string | null
  code: VariantIssueCode
  /** 中文错误说明 */
  message: string
  /** 重复组合或同码异名首次出现的下标 */
  related_index?: number
}

export type VariantResolution =
  | { ok: true; value: ResolvedVariant[] }
  | { ok: false; errors: VariantIssue[] }

export type VariantField = keyof VariantIn

const VARIANT_FIELDS: readonly VariantField[] = [
  'color_code',
  'color_label',
  'size_code',
  'size_label',
]
const CODE_FIELDS: readonly VariantField[] = ['color_code', 'size_code']
const VARIANT_FIELD_SET: ReadonlySet<string> = new Set<string>(VARIANT_FIELDS)
const FIELD_LABELS: Record<VariantField, string> = {
  color_code: '颜色编码',
  color_label: '颜色名称',
  size_code: '尺码编码',
  size_label: '尺码名称',
}

type CheckedValue =
  | { value: string; issue: null }
  | { value: null; issue: VariantIssue }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkCodeField(
  raw: unknown,
  path: string,
  index: number | null,
  field: string,
  label: string,
): CheckedValue {
  if (raw === undefined) {
    return {
      value: null,
      issue: {path, index, field, code: 'REQUIRED', message: `${label}不能为空`},
    }
  }
  if (typeof raw !== 'string') {
    return {
      value: null,
      issue: {path, index, field, code: 'INVALID_TYPE', message: `${label}必须是字符串`},
    }
  }
  if (raw.trim() === '') {
    return {
      value: null,
      issue: {path, index, field, code: 'BLANK', message: `${label}不能为空或仅包含空白`},
    }
  }
  const forbidden = Array.from(new Set(raw.match(/[+@]/g) ?? []))
  if (forbidden.length > 0) {
    return {
      value: null,
      issue: {
        path,
        index,
        field,
        code: 'FORBIDDEN_CHAR',
        message: `${label}不能包含 ${forbidden.join('、')}`,
      },
    }
  }
  if (/\s/.test(raw)) {
    return {
      value: null,
      issue: {path, index, field, code: 'WHITESPACE', message: `${label}不能包含空白字符`},
    }
  }
  return {value: raw, issue: null}
}

function checkLabelField(
  raw: unknown,
  path: string,
  index: number | null,
  field: string,
  label: string,
): CheckedValue {
  if (raw === undefined) {
    return {
      value: null,
      issue: {path, index, field, code: 'REQUIRED', message: `${label}不能为空`},
    }
  }
  if (typeof raw !== 'string') {
    return {
      value: null,
      issue: {path, index, field, code: 'INVALID_TYPE', message: `${label}必须是字符串`},
    }
  }
  if (raw.trim() === '') {
    return {
      value: null,
      issue: {path, index, field, code: 'BLANK', message: `${label}不能为空或仅包含空白`},
    }
  }
  return {value: raw, issue: null}
}

/**
 * 按原样拼接已校验的款号、颜色编码和尺码编码。
 * 不裁剪、不改写大小写、不转换数字（保留前导零）、不追加印花后缀。
 */
export function garmentCodeFor(styleCode: string, colorCode: string, sizeCode: string): string {
  return `${styleCode}+${colorCode}+${sizeCode}`
}

/**
 * 校验显式选中组合并返回可达服装编码的组合；不修改输入，不生成未选中组合。
 * 错误按输入顺序与固定字段顺序返回，中文说明可通过 path/index/field 定位。
 */
export function resolveSelectedVariants(styleCode: unknown, selected: unknown): VariantResolution {
  const {issues, resolved} = inspectSelection(styleCode, selected)
  if (issues.length > 0) return {ok: false, errors: issues}
  return {ok: true, value: resolved}
}

/** 仅返回校验错误；合法时返回空数组。 */
export function validateSelectedVariants(styleCode: unknown, selected: unknown): VariantIssue[] {
  return inspectSelection(styleCode, selected).issues
}

function inspectSelection(
  styleCode: unknown,
  selected: unknown,
): {issues: VariantIssue[]; resolved: ResolvedVariant[]} {
  const issues: VariantIssue[] = []
  const resolved: ResolvedVariant[] = []

  const checkedStyle = checkCodeField(styleCode, 'style_code', null, 'style_code', '款号')
  if (checkedStyle.issue !== null) issues.push(checkedStyle.issue)
  const style = checkedStyle.value

  if (!Array.isArray(selected)) {
    issues.push({
      path: 'variants',
      index: null,
      field: null,
      code: 'INVALID_TYPE',
      message: '选中组合必须是数组',
    })
    return {issues, resolved}
  }
  if (selected.length === 0) {
    issues.push({
      path: 'variants',
      index: null,
      field: null,
      code: 'REQUIRED',
      message: '至少显式选择一个有效组合',
    })
    return {issues, resolved}
  }

  const colorLabels = new Map<string, {index: number; label: string}>()
  const sizeLabels = new Map<string, {index: number; label: string}>()
  const seenPairs = new Map<string, Map<string, number>>()

  for (let i = 0; i < selected.length; i += 1) {
    const item: unknown = selected[i]
    const prefix = `variants[${i}]`
    if (!isRecord(item)) {
      issues.push({
        path: prefix,
        index: i,
        field: null,
        code: 'INVALID_TYPE',
        message: '组合必须是对象',
      })
      continue
    }

    const values: Partial<Record<VariantField, string>> = {}
    for (const field of VARIANT_FIELDS) {
      const raw = Object.hasOwn(item, field) ? item[field] : undefined
      const path = `${prefix}.${field}`
      const label = FIELD_LABELS[field]
      const checked = CODE_FIELDS.includes(field)
        ? checkCodeField(raw, path, i, field, label)
        : checkLabelField(raw, path, i, field, label)
      if (checked.issue !== null) issues.push(checked.issue)
      else values[field] = checked.value
    }

    for (const key of Object.keys(item)) {
      if (!VARIANT_FIELD_SET.has(key)) {
        issues.push({
          path: `${prefix}.${key}`,
          index: i,
          field: key,
          code: 'UNKNOWN_FIELD',
          message: `不支持的字段 ${key}（VariantIn 仅含冻结字段）`,
        })
      }
    }

    const colorCode = values.color_code
    const colorLabel = values.color_label
    const sizeCode = values.size_code
    const sizeLabel = values.size_label

    if (colorCode !== undefined && sizeCode !== undefined) {
      let sizes = seenPairs.get(colorCode)
      if (sizes === undefined) {
        sizes = new Map<string, number>()
        seenPairs.set(colorCode, sizes)
      }
      const first = sizes.get(sizeCode)
      if (first === undefined) {
        sizes.set(sizeCode, i)
      } else {
        issues.push({
          path: prefix,
          index: i,
          field: null,
          code: 'DUPLICATE_COMBINATION',
          message: `与第 ${first + 1} 个组合重复：颜色编码和尺码编码均相同`,
          related_index: first,
        })
      }
    }

    if (colorCode !== undefined && colorLabel !== undefined) {
      const seen = colorLabels.get(colorCode)
      if (seen === undefined) {
        colorLabels.set(colorCode, {index: i, label: colorLabel})
      } else if (seen.label !== colorLabel) {
        issues.push({
          path: `${prefix}.color_label`,
          index: i,
          field: 'color_label',
          code: 'CONFLICTING_LABEL',
          message: `颜色编码 ${colorCode} 的颜色名称与第 ${seen.index + 1} 个组合不一致`,
          related_index: seen.index,
        })
      }
    }

    if (sizeCode !== undefined && sizeLabel !== undefined) {
      const seen = sizeLabels.get(sizeCode)
      if (seen === undefined) {
        sizeLabels.set(sizeCode, {index: i, label: sizeLabel})
      } else if (seen.label !== sizeLabel) {
        issues.push({
          path: `${prefix}.size_label`,
          index: i,
          field: 'size_label',
          code: 'CONFLICTING_LABEL',
          message: `尺码编码 ${sizeCode} 的尺码名称与第 ${seen.index + 1} 个组合不一致`,
          related_index: seen.index,
        })
      }
    }

    if (
      style !== null
      && colorCode !== undefined
      && colorLabel !== undefined
      && sizeCode !== undefined
      && sizeLabel !== undefined
    ) {
      resolved.push({
        color_code: colorCode,
        color_label: colorLabel,
        size_code: sizeCode,
        size_label: sizeLabel,
        garment_code: garmentCodeFor(style, colorCode, sizeCode),
      })
    }
  }

  return {issues, resolved}
}
