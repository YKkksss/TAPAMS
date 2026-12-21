/**
 * P06 商品字段字典与属性值本地预检（纯 TypeScript，无运行时依赖）。
 *
 * 对照 docs/tapams.openapi.json 的 FieldSpec 与 StyleWrite.attributes，
 * 只验证本地可确认的字段格式、字典与属性规则，不猜测平台真实字段、选项或条件。
 * required_when 为开放对象：不读取其内部内容、不执行字符串/函数；调用方只能通过
 * conditions 显式给出 satisfied / not_satisfied。无结果、unknown 或非法值均返回待核对，
 * 不会默认放行。
 */

export type FieldType = 'text' | 'decimal' | 'integer' | 'option' | 'multi_option' | 'boolean'

export type FieldOption = {
  value: string
  label: string
}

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

export type FieldIssue = {
  /** 字段路径：字段字典问题定位到 fieldSpec.*，属性问题定位到 attributes.<key>。 */
  field: string
  code: string
  message: string
}

export type ConditionOutcome = 'satisfied' | 'not_satisfied' | 'unknown'

/** 调用方对 required_when 的显式受控判定；只认 satisfied / not_satisfied。 */
export type ConditionResults = Readonly<Record<string, ConditionOutcome>>

export type FieldPrecheckOptions = {
  /** 期望的字段版本；提供且与 FieldSpec.schema_version 不同时报版本冲突。 */
  expected_schema_version?: string
  /** 按字段 key 给出 required_when 判定结果；缺少条目或 unknown 返回待核对。 */
  conditions?: ConditionResults
}

export type FieldSpecValidationResult = {
  ok: boolean
  issues: FieldIssue[]
}

export type FieldPrecheckStatus = 'ok' | 'invalid' | 'needs_review'

export type FieldPrecheckResult = {
  /** 只有 status === 'ok' 时为 true；待核对与错误均不算通过。 */
  ok: boolean
  status: FieldPrecheckStatus
  /** 阻断性问题（字典格式、版本、属性类型、必填缺失、非法多选等）。 */
  errors: FieldIssue[]
  /** 规则未确定，需要人工确认；不能当作通过。 */
  pending: FieldIssue[]
  /** 非阻断诊断（当前仅未知属性），保留但不影响 ok/status。 */
  warnings: FieldIssue[]
}

type ParsedField = {
  key: string
  label: string
  type: FieldType
  required: boolean
  conditional: boolean
  optionValues: ReadonlySet<string>
}

type ParsedFieldSpec = {
  schema_version: string
  fields: readonly ParsedField[]
  max_image_bytes: number
}

const FIELD_TYPES: readonly FieldType[] = ['text', 'decimal', 'integer', 'option', 'multi_option', 'boolean']
const FIELD_SPEC_KEYS: readonly string[] = ['schema_version', 'fields', 'max_image_bytes']
const FIELD_DEFINITION_KEYS: readonly string[] = ['key', 'label', 'type', 'required', 'required_when', 'options', 'unit']
const OPTION_KEYS: readonly string[] = ['value', 'label']
// 属性 decimal 使用不经过浮点转换的十进制字符串（可带负号），精度由调用方按需解释。
const DECIMAL_PATTERN = /^-?[0-9]+(\.[0-9]+)?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isNonBlankText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isFieldType(value: unknown): value is FieldType {
  return typeof value === 'string' && (FIELD_TYPES as readonly string[]).includes(value)
}

function own(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function unknownKeys(record: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(record).filter(key => !allowed.includes(key)).sort()
}

function addIssue(issues: FieldIssue[], field: string, code: string, message: string): void {
  issues.push({field, code, message})
}

function inspectFieldSpec(
  fieldSpec: unknown,
  expectedSchemaVersion?: string | null,
): {issues: FieldIssue[]; parsed: ParsedFieldSpec} {
  const issues: FieldIssue[] = []
  const empty: ParsedFieldSpec = {schema_version: '', fields: [], max_image_bytes: 0}
  if (!isRecord(fieldSpec)) {
    addIssue(issues, 'fieldSpec', 'FIELD_SPEC_INVALID', '字段字典必须为对象')
    return {issues, parsed: empty}
  }

  for (const key of unknownKeys(fieldSpec, FIELD_SPEC_KEYS)) {
    addIssue(issues, `fieldSpec.${key}`, 'FIELD_SPEC_UNKNOWN_FIELD', `字段字典包含未定义属性：${key}`)
  }

  const version = fieldSpec.schema_version
  if (!isNonBlankText(version)) {
    addIssue(issues, 'fieldSpec.schema_version', 'FIELD_SPEC_VERSION_REQUIRED', '字段版本不能为空')
  } else if (typeof expectedSchemaVersion === 'string' && version !== expectedSchemaVersion) {
    addIssue(
      issues,
      'fieldSpec.schema_version',
      'FIELD_SPEC_VERSION_CONFLICT',
      `字段版本冲突：字段字典版本为 ${version}，当前期望 ${expectedSchemaVersion}`,
    )
  }

  const maxImageBytes = fieldSpec.max_image_bytes
  if (typeof maxImageBytes !== 'number' || !Number.isSafeInteger(maxImageBytes) || maxImageBytes < 1) {
    addIssue(
      issues,
      'fieldSpec.max_image_bytes',
      'FIELD_SPEC_MAX_IMAGE_BYTES_INVALID',
      '图片字节上限必须为大于等于 1 的安全整数',
    )
  }

  const rawFields = fieldSpec.fields
  const fields: ParsedField[] = []
  if (!Array.isArray(rawFields)) {
    addIssue(issues, 'fieldSpec.fields', 'FIELD_SPEC_FIELDS_INVALID', '字段定义列表必须为数组')
    return {issues, parsed: empty}
  }

  const seenKeys = new Set<string>()
  rawFields.forEach((rawField: unknown, index: number) => {
    const path = `fieldSpec.fields[${index}]`
    if (!isRecord(rawField)) {
      addIssue(issues, path, 'FIELD_SPEC_FIELD_INVALID', '字段定义必须为对象')
      return
    }
    for (const key of unknownKeys(rawField, FIELD_DEFINITION_KEYS)) {
      addIssue(issues, `${path}.${key}`, 'FIELD_SPEC_UNKNOWN_FIELD', `字段定义包含未定义属性：${key}`)
    }

    const key = rawField.key
    if (!isNonBlankText(key)) {
      addIssue(issues, `${path}.key`, 'FIELD_SPEC_KEY_REQUIRED', '字段 key 不能为空')
    } else if (seenKeys.has(key)) {
      addIssue(issues, `${path}.key`, 'FIELD_SPEC_KEY_DUPLICATE', `字段定义重复：${key}`)
    } else {
      seenKeys.add(key)
    }

    const label = rawField.label
    if (!isNonBlankText(label)) {
      addIssue(issues, `${path}.label`, 'FIELD_SPEC_LABEL_REQUIRED', '字段名称不能为空')
    }

    const type = rawField.type
    let parsedType: FieldType = 'text'
    if (isFieldType(type)) {
      parsedType = type
    } else {
      addIssue(issues, `${path}.type`, 'FIELD_SPEC_TYPE_INVALID', '字段类型必须为 text/decimal/integer/option/multi_option/boolean 之一')
    }

    const required = rawField.required
    if (typeof required !== 'boolean') {
      addIssue(issues, `${path}.required`, 'FIELD_SPEC_REQUIRED_INVALID', 'required 必须为布尔值')
    }

    const hasCondition = own(rawField, 'required_when')
    if (hasCondition && !isRecord(rawField.required_when)) {
      addIssue(issues, `${path}.required_when`, 'FIELD_SPEC_REQUIRED_WHEN_INVALID', 'required_when 必须为开放对象')
    }

    const optionValues = new Set<string>()
    const hasOptions = own(rawField, 'options')
    const rawOptions = rawField.options
    if (hasOptions && !Array.isArray(rawOptions)) {
      addIssue(issues, `${path}.options`, 'FIELD_SPEC_OPTIONS_INVALID', '字段选项必须为数组')
    }
    if (Array.isArray(rawOptions)) {
      rawOptions.forEach((rawOption: unknown, optionIndex: number) => {
        const optionPath = `${path}.options[${optionIndex}]`
        if (!isRecord(rawOption)) {
          addIssue(issues, optionPath, 'FIELD_SPEC_OPTION_INVALID', '字典选项必须为对象')
          return
        }
        for (const unknown of unknownKeys(rawOption, OPTION_KEYS)) {
          addIssue(issues, `${optionPath}.${unknown}`, 'FIELD_SPEC_UNKNOWN_FIELD', `字典选项包含未定义属性：${unknown}`)
        }
        const value = rawOption.value
        if (!isNonBlankText(value)) {
          addIssue(issues, `${optionPath}.value`, 'FIELD_SPEC_OPTION_VALUE_REQUIRED', '字典选项值不能为空')
        } else if (optionValues.has(value)) {
          addIssue(issues, `${optionPath}.value`, 'FIELD_SPEC_OPTION_DUPLICATE', `字典选项值重复：${value}`)
        } else {
          optionValues.add(value)
        }
        if (!isNonBlankText(rawOption.label)) {
          addIssue(issues, `${optionPath}.label`, 'FIELD_SPEC_OPTION_LABEL_REQUIRED', '字典选项名称不能为空')
        }
      })
    }
    if (parsedType === 'option' || parsedType === 'multi_option') {
      if (!hasOptions || !Array.isArray(rawOptions) || rawOptions.length === 0) {
        addIssue(
          issues,
          `${path}.options`,
          'FIELD_SPEC_OPTIONS_REQUIRED',
          `字段「${typeof label === 'string' && label.length > 0 ? label : typeof key === 'string' ? key : parsedType}」必须提供至少一个字典选项`,
        )
      }
    }

    if (own(rawField, 'unit') && !isNonBlankText(rawField.unit)) {
      addIssue(issues, `${path}.unit`, 'FIELD_SPEC_UNIT_INVALID', '字段单位必须为非空字符串')
    }

    fields.push({
      key: typeof key === 'string' ? key : '',
      label: typeof label === 'string' ? label : '',
      type: parsedType,
      required: typeof required === 'boolean' ? required : false,
      conditional: hasCondition,
      optionValues,
    })
  })

  return {
    issues,
    parsed: {
      schema_version: typeof version === 'string' ? version : '',
      fields,
      max_image_bytes: typeof maxImageBytes === 'number' ? maxImageBytes : 0,
    },
  }
}

/** 校验 FieldSpec 本身的版本、必填结构、字段 key 唯一性、六种类型、选项字典及格式。 */
export function validateFieldSpec(fieldSpec: unknown, expectedSchemaVersion?: string | null): FieldSpecValidationResult {
  const {issues} = inspectFieldSpec(fieldSpec, expectedSchemaVersion)
  return {ok: issues.length === 0, issues}
}

function presentValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  // false 与 0 均为有效且已填写的值。
  return true
}

function readOutcome(conditions: ConditionResults | undefined, key: string): 'satisfied' | 'not_satisfied' | undefined {
  if (!isRecord(conditions) || !own(conditions, key)) return undefined
  const value = conditions[key]
  return value === 'satisfied' || value === 'not_satisfied' ? value : undefined
}

function validatePresentValue(
  field: ParsedField,
  value: unknown,
  errors: FieldIssue[],
): void {
  const fieldPath = `attributes.${field.key}`
  const name = `属性「${field.label || field.key}」`
  switch (field.type) {
    case 'text':
      if (typeof value !== 'string') {
        addIssue(errors, fieldPath, 'FIELD_TEXT_INVALID', `${name}必须为文本`)
      }
      break
    case 'decimal':
      if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
        addIssue(errors, fieldPath, 'FIELD_DECIMAL_INVALID', `${name}必须为十进制字符串`)
      }
      break
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        addIssue(errors, fieldPath, 'FIELD_INTEGER_INVALID', `${name}必须为整数`)
      }
      break
    case 'option':
      if (typeof value !== 'string' || !field.optionValues.has(value)) {
        addIssue(errors, fieldPath, 'FIELD_OPTION_INVALID', `${name}不在字段字典选项中`)
      }
      break
    case 'multi_option': {
      if (!Array.isArray(value)) {
        addIssue(errors, fieldPath, 'FIELD_MULTI_OPTION_INVALID', `${name}必须为多选值数组`)
        return
      }
      const seen = new Set<string>()
      value.forEach((item: unknown, index: number) => {
        if (typeof item !== 'string' || !field.optionValues.has(item)) {
          addIssue(errors, fieldPath, 'FIELD_MULTI_OPTION_INVALID', `${name}第 ${index + 1} 项不在字段字典选项中`)
          return
        }
        if (seen.has(item)) {
          addIssue(errors, fieldPath, 'FIELD_MULTI_OPTION_DUPLICATE', `${name}多选值重复：${item}`)
          return
        }
        seen.add(item)
      })
      break
    }
    case 'boolean':
      if (typeof value !== 'boolean') {
        addIssue(errors, fieldPath, 'FIELD_BOOLEAN_INVALID', `${name}必须为布尔值`)
      }
      break
  }
}

/**
 * 预检 FieldSpec 与属性值：校验字段字典、属性类型/选项/多选、必填与显式条件结果。
 * 不修改 fieldSpec、attributes 或 options；任何未确定条件都不会通过（status='needs_review'）。
 */
export function precheckFields(
  fieldSpec: unknown,
  attributes: unknown,
  options?: FieldPrecheckOptions,
): FieldPrecheckResult {
  const inspection = inspectFieldSpec(fieldSpec, options?.expected_schema_version)
  if (inspection.issues.length > 0) {
    return {ok: false, status: 'invalid', errors: inspection.issues, pending: [], warnings: []}
  }
  if (!isRecord(attributes)) {
    return {
      ok: false,
      status: 'invalid',
      errors: [{field: 'attributes', code: 'FIELD_ATTRIBUTES_INVALID', message: '类目属性必须为对象'}],
      pending: [],
      warnings: [],
    }
  }

  const errors: FieldIssue[] = []
  const pending: FieldIssue[] = []
  const warnings: FieldIssue[] = []
  const spec = inspection.parsed
  const known = new Set(spec.fields.map(field => field.key))

  for (const field of spec.fields) {
    const path = `attributes.${field.key}`
    const outcome = field.conditional ? readOutcome(options?.conditions, field.key) : undefined
    if (field.conditional && outcome === undefined) {
      pending.push({
        field: path,
        code: 'FIELD_CONDITION_UNRESOLVED',
        message: `条件必填规则未确认，待核对：${field.label || field.key}（${field.key}）`,
      })
    }
    const hasValue = own(attributes, field.key) && presentValue(attributes[field.key])
    const conditionallyRequired = field.conditional && outcome === 'satisfied'
    if (!hasValue) {
      if (field.required) {
        addIssue(errors, path, 'FIELD_REQUIRED', `缺少必填属性：${field.label || field.key}（${field.key}）`)
      } else if (conditionallyRequired) {
        addIssue(
          errors,
          path,
          'FIELD_CONDITION_REQUIRED',
          `满足条件时必填属性缺失：${field.label || field.key}（${field.key}）`,
        )
      }
      continue
    }
    validatePresentValue(field, attributes[field.key], errors)
  }

  for (const key of Object.keys(attributes).sort()) {
    if (!known.has(key)) {
      warnings.push({
        field: `attributes.${key}`,
        code: 'FIELD_UNKNOWN_ATTRIBUTE',
        message: `字段字典未定义属性：${key}`,
      })
    }
  }

  const status: FieldPrecheckStatus =
    errors.length > 0 ? 'invalid' : pending.length > 0 ? 'needs_review' : 'ok'
  return {ok: status === 'ok', status, errors, pending, warnings}
}
