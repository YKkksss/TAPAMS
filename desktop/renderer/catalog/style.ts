/**
 * P06 商品库基础资料校验与上下文切换（纯 TypeScript，无运行时依赖）。
 *
 * 字段与规则对照 docs/tapams.openapi.json 的 StyleWrite / Style / FieldSpec 与
 * server/db/migrations/00008_products.sql。颜色尺码规格（variants）由独立模块
 * 校验，本模块不重复实现；物流与属性为任意 JSON 对象。
 *
 * 界面与后端共用同一份冻结字段名；本模块只表达本地可独立验证的基础字段规则，
 * 不代表平台字段或必填项已对齐。必填属性仅在调用方显式传入 FieldSpec 时按其
 * fields[].required 校验，不内置任何平台、站点或类目规则。
 */

export type FieldOption = {
  value: string
  label: string
}

export type FieldType = 'text' | 'decimal' | 'integer' | 'option' | 'multi_option' | 'boolean'

export type FieldSpecField = {
  key: string
  label: string
  type: FieldType
  required: boolean
  required_when?: Record<string, unknown>
  options?: readonly FieldOption[]
  unit?: string
}

export type FieldSpec = {
  schema_version: string
  fields: readonly FieldSpecField[]
  max_image_bytes: number
}

export type VariantIn = {
  color_code: string
  color_label: string
  size_code: string
  size_label: string
}

/** StyleWrite 中由本模块负责的基础字段，不含独立模块校验的 variants。 */
export type StyleBaseWrite = {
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
}

/** 与 OpenAPI StyleWrite 对齐的完整写入形状。 */
export type StyleWrite = StyleBaseWrite & {
  variants: readonly VariantIn[]
}

/** 编辑页可复用的状态形状；保留 variants 以支持切换上下文时不丢失规格。 */
export type StyleEditorState = StyleBaseWrite & {
  variants?: readonly VariantIn[]
}

export type StyleScope = Pick<StyleBaseWrite, 'platform' | 'site' | 'category_id' | 'schema_version'>

export type StyleIssue = {
  /** 精确到基础字段；必填属性使用 `attributes.<key>`。 */
  field: string
  code: string
  message: string
}

export type StyleValidationResult =
  | { ok: true; value: StyleBaseWrite; issues: StyleIssue[] }
  | { ok: false; value: null; issues: StyleIssue[] }

const STYLE_CODE_PATTERN = /^[^+@\s]+$/
// 与 OpenAPI StyleWrite.price 一致：最多 14 位整数、最多 4 位小数，按文本保留精度。
const PRICE_PATTERN = /^[0-9]{1,14}(\.[0-9]{1,4})?$/
const CURRENCY_PATTERN = /^[A-Z]{3}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isBlankText(value: unknown): boolean {
  return typeof value !== 'string' || value.trim().length === 0
}

/** 必填属性值是否存在；false、0 与空对象视为已填写，空白文本和空数组视为缺失。 */
function hasRequiredValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

/**
 * 校验 StyleWrite 的基础字段，不修改输入、不读取全局状态。
 * 按固定字段顺序返回全部问题，便于编辑页逐项定位；成功时返回保留原始精度与
 * 原始编码的浅拷贝值（price 始终为原字符串，不经过 Number 转换）。
 */
export function validateStyleBase(input: unknown, fieldSpec?: FieldSpec | null): StyleValidationResult {
  const issues: StyleIssue[] = []
  if (!isRecord(input)) {
    return {
      ok: false,
      value: null,
      issues: [{field: '$', code: 'STYLE_INVALID', message: '款式资料必须为对象'}],
    }
  }

  const styleCode = input.style_code
  if (isBlankText(styleCode)) {
    issues.push({field: 'style_code', code: 'STYLE_CODE_REQUIRED', message: '款号不能为空'})
  } else if (typeof styleCode !== 'string' || !STYLE_CODE_PATTERN.test(styleCode)) {
    issues.push({field: 'style_code', code: 'STYLE_CODE_INVALID', message: '款号不能包含 +、@ 或空白字符'})
  }

  const name = input.name
  if (isBlankText(name)) {
    issues.push({field: 'name', code: 'STYLE_NAME_REQUIRED', message: '名称不能为空'})
  }

  const platform = input.platform
  if (isBlankText(platform)) {
    issues.push({field: 'platform', code: 'STYLE_PLATFORM_REQUIRED', message: '平台不能为空'})
  }

  const site = input.site
  if (isBlankText(site)) {
    issues.push({field: 'site', code: 'STYLE_SITE_REQUIRED', message: '站点不能为空'})
  }

  const categoryId = input.category_id
  if (isBlankText(categoryId)) {
    issues.push({field: 'category_id', code: 'STYLE_CATEGORY_ID_REQUIRED', message: '类目不能为空'})
  }

  const schemaVersion = input.schema_version
  if (isBlankText(schemaVersion)) {
    issues.push({field: 'schema_version', code: 'STYLE_SCHEMA_VERSION_REQUIRED', message: '字段版本不能为空'})
  }

  const price = input.price
  if (typeof price !== 'string') {
    issues.push({
      field: 'price',
      code: 'STYLE_PRICE_NOT_TEXT',
      message: '价格必须以十进制字符串传入，不能使用浮点数或数字类型',
    })
  } else if (!PRICE_PATTERN.test(price)) {
    issues.push({
      field: 'price',
      code: 'STYLE_PRICE_INVALID',
      message: '价格须为非负十进制文本：最多 14 位整数、最多 4 位小数',
    })
  }

  const currency = input.currency
  if (typeof currency !== 'string' || !CURRENCY_PATTERN.test(currency)) {
    issues.push({field: 'currency', code: 'STYLE_CURRENCY_INVALID', message: '币种须为三位大写字母代码，例如 THB'})
  }

  const weight = input.weight_g
  if (typeof weight !== 'number' || !Number.isSafeInteger(weight) || weight < 1) {
    issues.push({
      field: 'weight_g',
      code: 'STYLE_WEIGHT_INVALID',
      message: '克重须为大于等于 1 的安全整数，单位为克',
    })
  }

  const logistics = input.logistics
  if (!isRecord(logistics)) {
    issues.push({field: 'logistics', code: 'STYLE_LOGISTICS_INVALID', message: '物流资料必须是对象'})
  }

  const attributes = input.attributes
  if (!isRecord(attributes)) {
    issues.push({field: 'attributes', code: 'STYLE_ATTRIBUTES_INVALID', message: '类目属性必须是对象'})
  } else if (fieldSpec && Array.isArray(fieldSpec.fields)) {
    // 只按显式提供的 FieldSpec 校验 required；required_when 等平台条件语义未冻结，不臆造。
    for (const field of fieldSpec.fields) {
      if (!field.required) continue
      const present = Object.prototype.hasOwnProperty.call(attributes, field.key) && hasRequiredValue(attributes[field.key])
      if (!present) {
        issues.push({
          field: `attributes.${field.key}`,
          code: 'STYLE_ATTRIBUTE_REQUIRED',
          message: `缺少必填属性：${field.label}（${field.key}）`,
        })
      }
    }
  }

  if (issues.length > 0) {
    return {ok: false, value: null, issues}
  }

  const value: StyleBaseWrite = {
    style_code: typeof styleCode === 'string' ? styleCode : '',
    name: typeof name === 'string' ? name : '',
    platform: typeof platform === 'string' ? platform : '',
    site: typeof site === 'string' ? site : '',
    category_id: typeof categoryId === 'string' ? categoryId : '',
    schema_version: typeof schemaVersion === 'string' ? schemaVersion : '',
    price: typeof price === 'string' ? price : '',
    currency: typeof currency === 'string' ? currency : '',
    weight_g: typeof weight === 'number' ? weight : 0,
    logistics: isRecord(logistics) ? {...logistics} : {},
    attributes: isRecord(attributes) ? {...attributes} : {},
  }
  return {ok: true, value, issues: []}
}

/**
 * 切换平台、站点、类目或字段版本时返回新的款式状态：
 * - 四项上下文中任一项变化：清空旧类目属性 attributes（置为新对象 {}），不把旧属性带入新上下文；
 * - 四项完全不变：不误清新属性，保留 attributes 的内容；
 * - 始终保留款号、名称、价格、币种、克重、物流、规格及其他附加字段，不修改原输入。
 */
export function switchStyleContext(state: StyleEditorState, next: Partial<StyleScope>): StyleEditorState {
  const platform = next.platform ?? state.platform
  const site = next.site ?? state.site
  const categoryId = next.category_id ?? state.category_id
  const schemaVersion = next.schema_version ?? state.schema_version
  const contextChanged =
    platform !== state.platform ||
    site !== state.site ||
    categoryId !== state.category_id ||
    schemaVersion !== state.schema_version
  const result: StyleEditorState = {
    ...state,
    platform,
    site,
    category_id: categoryId,
    schema_version: schemaVersion,
    logistics: {...state.logistics},
    attributes: contextChanged ? {} : {...state.attributes},
  }
  if (state.variants) result.variants = [...state.variants]
  return result
}
