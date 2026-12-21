import assert from 'node:assert/strict'
import test from 'node:test'
import {precheckFields, validateFieldSpec} from '../../renderer/catalog/fields.ts'

const hasChinese = /[\u4e00-\u9fff]/

function makeSpec(overrides = {}) {
  return {
    schema_version: 'v1',
    max_image_bytes: 2000000,
    fields: [
      {key: 'brand', label: '品牌', type: 'text', required: true},
      {key: 'material', label: '材质', type: 'text', required: false},
      {key: 'grams', label: '克重', type: 'integer', required: true},
      {key: 'length_cm', label: '长度', type: 'decimal', required: false},
      {key: 'is_new', label: '新品', type: 'boolean', required: true},
      {
        key: 'neckline', label: '领型', type: 'option', required: false,
        options: [{value: 'crew', label: '圆领'}, {value: 'vneck', label: 'V领'}],
      },
      {
        key: 'care', label: '洗护', type: 'multi_option', required: false,
        options: [{value: 'cold', label: '冷水'}, {value: 'hang', label: '悬挂'}],
      },
      {
        key: 'sleeve', label: '袖长', type: 'option', required: false,
        options: [{value: 'short', label: '短袖'}, {value: 'long', label: '长袖'}],
        required_when: {brand: '自有'},
      },
    ],
    ...overrides,
  }
}

function validAttributes(overrides = {}) {
  return {
    brand: '自有',
    grams: 0,
    is_new: false,
    length_cm: '12.50',
    neckline: 'crew',
    care: ['cold', 'hang'],
    sleeve: 'short',
    ...overrides,
  }
}

const satisfied = {sleeve: 'satisfied'}
const notSatisfied = {sleeve: 'not_satisfied'}
const options = conditions => ({expected_schema_version: 'v1', conditions})

test('AC01 合法 FieldSpec 与六种属性类型通过，包含 false、0 与精确十进制', () => {
  const spec = makeSpec()
  assert.deepEqual(validateFieldSpec(spec), {ok: true, issues: []})
  assert.equal(validateFieldSpec(spec, 'v1').ok, true)
  const attributes = validAttributes()
  const snapshot = structuredClone(attributes)
  const result = precheckFields(spec, attributes, options(satisfied))
  assert.equal(result.ok, true)
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.pending, [])
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(attributes, snapshot, '不得修改原属性对象')
  // false 与 0 必须视为已填写，而不是缺失。
  const minimal = precheckFields(spec, {brand: '自有', grams: 0, is_new: false}, options(notSatisfied))
  assert.equal(minimal.ok, true)
  assert.equal(minimal.status, 'ok')
  // 其它合法 decimal/boolean 边界。
  for (const length_cm of ['0', '0.00', '-3.50', '12345678901234567890.123456']) {
    const r = precheckFields(spec, {brand: '自有', grams: 0, is_new: false, length_cm}, options(notSatisfied))
    assert.equal(r.ok, true, `decimal=${length_cm} 应通过`)
  }
  for (const is_new of [true, false]) {
    const r = precheckFields(spec, {brand: '自有', grams: 0, is_new}, options(notSatisfied))
    assert.equal(r.ok, true)
  }
  for (const grams of [0, 1, -5]) {
    const r = precheckFields(spec, {brand: '自有', grams, is_new: false}, options(notSatisfied))
    assert.equal(r.ok, true)
  }
})

test('AC01 未命中条件无需填写；命中但缺值准确报错；已填值仍按类型校验', () => {
  const spec = makeSpec()
  const base = {brand: '自有', grams: 0, is_new: false}
  const miss = precheckFields(spec, base, options(notSatisfied))
  assert.equal(miss.ok, true)
  assert.deepEqual(miss.errors, [])
  assert.deepEqual(miss.pending, [])

  const hitMissing = precheckFields(spec, base, options(satisfied))
  assert.equal(hitMissing.ok, false)
  assert.equal(hitMissing.status, 'invalid')
  assert.deepEqual(hitMissing.errors.map(issue => issue.field), ['attributes.sleeve'])
  assert.equal(hitMissing.errors[0].code, 'FIELD_CONDITION_REQUIRED')
  assert.ok(hasChinese.test(hitMissing.errors[0].message))

  const hitPresent = precheckFields(spec, {...base, sleeve: 'long'}, options(satisfied))
  assert.equal(hitPresent.ok, true)
  assert.equal(hitPresent.status, 'ok')

  const hitInvalid = precheckFields(spec, {...base, sleeve: 'skirt'}, options(satisfied))
  assert.equal(hitInvalid.ok, false)
  assert.equal(hitInvalid.errors[0].field, 'attributes.sleeve')
  assert.equal(hitInvalid.errors[0].code, 'FIELD_OPTION_INVALID')
})

test('AC02 未知/缺失条件结果一律待核对，不默认放行，不执行 required_when 内容', () => {
  const spec = makeSpec()
  const base = {brand: '自有', grams: 0, is_new: false}
  for (const conditions of [undefined, {}, {sleeve: 'unknown'}, {sleeve: 'yes'}, {sleeve: true}, {sleeve: false}]) {
    const result = precheckFields(spec, base, conditions === undefined ? options(undefined) : options(conditions))
    assert.equal(result.ok, false, `conditions=${String(conditions)} 不能报通过`)
    assert.equal(result.status, 'needs_review')
    assert.deepEqual(result.errors, [])
    assert.equal(result.pending.length, 1)
    assert.equal(result.pending[0].field, 'attributes.sleeve')
    assert.equal(result.pending[0].code, 'FIELD_CONDITION_UNRESOLVED')
    assert.ok(hasChinese.test(result.pending[0].message))
  }
  // 即使显式填了值，条件规则不明仍返回待核对（禁止默认放行）。
  const presentUnknown = precheckFields(spec, {...base, sleeve: 'short'}, options({sleeve: 'unknown'}))
  assert.equal(presentUnknown.ok, false)
  assert.equal(presentUnknown.status, 'needs_review')
  assert.equal(presentUnknown.pending[0].field, 'attributes.sleeve')
  // required_when 内是纯数据；包含代码样式字符串也不会执行，仅保持待核对。
  const dangerous = makeSpec({
    fields: [
      {key: 'brand', label: '品牌', type: 'text', required: true},
      {key: 'x', label: '危险字段', type: 'text', required: false, required_when: {expr: 'process.exit(1)', cmd: 'rm -rf /'}},
    ],
  })
  assert.equal(validateFieldSpec(dangerous).ok, true)
  const dangerResult = precheckFields(dangerous, {brand: 'A'}, options({}))
  assert.equal(dangerResult.status, 'needs_review')
  assert.equal(dangerResult.pending[0].field, 'attributes.x')
  // 只读取调用方显式给出的受控结果；其它字段的条件结果不干扰。
  assert.equal(precheckFields(dangerous, {brand: 'A'}, options({x: 'not_satisfied'})).ok, true)
})

test('AC02 字段版本冲突与 FieldSpec 格式错误均不能通过且定位到具体位置', () => {
  const spec = makeSpec()
  const conflict = validateFieldSpec(spec, 'v2')
  assert.equal(conflict.ok, false)
  assert.equal(conflict.issues[0].field, 'fieldSpec.schema_version')
  assert.equal(conflict.issues[0].code, 'FIELD_SPEC_VERSION_CONFLICT')
  assert.ok(hasChinese.test(conflict.issues[0].message))
  const precheckConflict = precheckFields(spec, validAttributes(), {expected_schema_version: 'v2', conditions: satisfied})
  assert.equal(precheckConflict.ok, false)
  assert.equal(precheckConflict.errors[0].code, 'FIELD_SPEC_VERSION_CONFLICT')

  const cases = [
    {name: '非对象', spec: null, field: 'fieldSpec', code: 'FIELD_SPEC_INVALID'},
    {name: '空版本', spec: makeSpec({schema_version: ''}), field: 'fieldSpec.schema_version', code: 'FIELD_SPEC_VERSION_REQUIRED'},
    {name: '版本非字符串', spec: makeSpec({schema_version: 1}), field: 'fieldSpec.schema_version', code: 'FIELD_SPEC_VERSION_REQUIRED'},
    {name: '图片上限为0', spec: makeSpec({max_image_bytes: 0}), field: 'fieldSpec.max_image_bytes', code: 'FIELD_SPEC_MAX_IMAGE_BYTES_INVALID'},
    {name: '图片上限为小数', spec: makeSpec({max_image_bytes: 1.5}), field: 'fieldSpec.max_image_bytes', code: 'FIELD_SPEC_MAX_IMAGE_BYTES_INVALID'},
    {name: '字段列表非数组', spec: makeSpec({fields: {}}), field: 'fieldSpec.fields', code: 'FIELD_SPEC_FIELDS_INVALID'},
    {name: '字典未知属性', spec: makeSpec({extra: true}), field: 'fieldSpec.extra', code: 'FIELD_SPEC_UNKNOWN_FIELD'},
    {
      name: '字段定义非对象', spec: makeSpec({fields: ['bad']}),
      field: 'fieldSpec.fields[0]', code: 'FIELD_SPEC_FIELD_INVALID',
    },
    {
      name: '字段key为空', spec: makeSpec({fields: [{key: ' ', label: '品牌', type: 'text', required: true}]}),
      field: 'fieldSpec.fields[0].key', code: 'FIELD_SPEC_KEY_REQUIRED',
    },
    {
      name: '字段key重复',
      spec: makeSpec({fields: [
        {key: 'brand', label: '品牌', type: 'text', required: true},
        {key: 'brand', label: '品牌2', type: 'text', required: false},
      ]}),
      field: 'fieldSpec.fields[1].key', code: 'FIELD_SPEC_KEY_DUPLICATE',
    },
    {
      name: '字段label为空', spec: makeSpec({fields: [{key: 'brand', label: '', type: 'text', required: true}]}),
      field: 'fieldSpec.fields[0].label', code: 'FIELD_SPEC_LABEL_REQUIRED',
    },
    {
      name: '未知字段类型', spec: makeSpec({fields: [{key: 'brand', label: '品牌', type: 'json', required: true}]}),
      field: 'fieldSpec.fields[0].type', code: 'FIELD_SPEC_TYPE_INVALID',
    },
    {
      name: 'required非布尔', spec: makeSpec({fields: [{key: 'brand', label: '品牌', type: 'text', required: 'yes'}]}),
      field: 'fieldSpec.fields[0].required', code: 'FIELD_SPEC_REQUIRED_INVALID',
    },
    {
      name: 'required_when非对象', spec: makeSpec({fields: [
        {key: 'brand', label: '品牌', type: 'text', required: true},
        {key: 'sleeve', label: '袖长', type: 'option', required: false, required_when: 'brand=自有', options: [{value: 'short', label: '短袖'}]},
      ]}),
      field: 'fieldSpec.fields[1].required_when', code: 'FIELD_SPEC_REQUIRED_WHEN_INVALID',
    },
    {
      name: 'unit为空', spec: makeSpec({fields: [{key: 'brand', label: '品牌', type: 'text', required: true, unit: ' '}]}),
      field: 'fieldSpec.fields[0].unit', code: 'FIELD_SPEC_UNIT_INVALID',
    },
    {
      name: 'options非数组', spec: makeSpec({fields: [{key: 'neckline', label: '领型', type: 'option', required: false, options: 'crew'}]}),
      field: 'fieldSpec.fields[0].options', code: 'FIELD_SPEC_OPTIONS_INVALID',
    },
    {
      name: 'option选项缺value', spec: makeSpec({fields: [
        {key: 'neckline', label: '领型', type: 'option', required: false, options: [{value: '', label: '圆领'}]},
      ]}),
      field: 'fieldSpec.fields[0].options[0].value', code: 'FIELD_SPEC_OPTION_VALUE_REQUIRED',
    },
    {
      name: 'option选项缺label', spec: makeSpec({fields: [
        {key: 'neckline', label: '领型', type: 'option', required: false, options: [{value: 'crew', label: ''}]},
      ]}),
      field: 'fieldSpec.fields[0].options[0].label', code: 'FIELD_SPEC_OPTION_LABEL_REQUIRED',
    },
    {
      name: '字典选项值重复', spec: makeSpec({fields: [
        {key: 'neckline', label: '领型', type: 'option', required: false, options: [
          {value: 'crew', label: '圆领'}, {value: 'crew', label: '另一个圆领'},
        ]},
      ]}),
      field: 'fieldSpec.fields[0].options[1].value', code: 'FIELD_SPEC_OPTION_DUPLICATE',
    },
    {
      name: 'option缺选项字典', spec: makeSpec({fields: [
        {key: 'neckline', label: '领型', type: 'option', required: false},
      ]}),
      field: 'fieldSpec.fields[0].options', code: 'FIELD_SPEC_OPTIONS_REQUIRED',
    },
    {
      name: 'multi_option空选项字典', spec: makeSpec({fields: [
        {key: 'care', label: '洗护', type: 'multi_option', required: false, options: []},
      ]}),
      field: 'fieldSpec.fields[0].options', code: 'FIELD_SPEC_OPTIONS_REQUIRED',
    },
    {
      name: 'option未知属性', spec: makeSpec({fields: [
        {key: 'neckline', label: '领型', type: 'option', required: false, options: [{value: 'crew', label: '圆领', extra: 1}]},
      ]}),
      field: 'fieldSpec.fields[0].options[0].extra', code: 'FIELD_SPEC_UNKNOWN_FIELD',
    },
    {
      name: '字段定义未知属性', spec: makeSpec({fields: [
        {key: 'brand', label: '品牌', type: 'text', required: true, legacy: true},
      ]}),
      field: 'fieldSpec.fields[0].legacy', code: 'FIELD_SPEC_UNKNOWN_FIELD',
    },
  ]
  for (const tc of cases) {
    const result = validateFieldSpec(tc.spec)
    assert.equal(result.ok, false, `${tc.name} 不应通过`)
    const issue = result.issues.find(item => item.field === tc.field && item.code === tc.code)
    assert.ok(issue, `${tc.name} 缺问题 ${tc.field}/${tc.code}: ${JSON.stringify(result.issues)}`)
    assert.ok(hasChinese.test(issue.message), `${tc.name} 错误信息必须为中文`)
    const precheck = precheckFields(tc.spec, validAttributes(), options(satisfied))
    assert.equal(precheck.ok, false, `${tc.name} precheck 不应通过`)
    assert.equal(precheck.status, 'invalid')
    assert.ok(precheck.errors.some(item => item.field === tc.field && item.code === tc.code))
  }
})

test('AC02 六种属性类型、选项及多选值异常精确定位 attributes.<key>', () => {
  const spec = makeSpec()
  const base = () => ({brand: '自有', grams: 0, is_new: false})
  const cases = [
    {name: 'text数字', patch: {brand: 123}, field: 'attributes.brand', code: 'FIELD_TEXT_INVALID'},
    {name: 'text布尔', patch: {material: true}, field: 'attributes.material', code: 'FIELD_TEXT_INVALID'},
    {name: 'decimal浮点', patch: {length_cm: 12.5}, field: 'attributes.length_cm', code: 'FIELD_DECIMAL_INVALID'},
    {name: 'decimal缺整数', patch: {length_cm: '.5'}, field: 'attributes.length_cm', code: 'FIELD_DECIMAL_INVALID'},
    {name: 'decimal缺小数', patch: {length_cm: '12.'}, field: 'attributes.length_cm', code: 'FIELD_DECIMAL_INVALID'},
    {name: 'decimal指数', patch: {length_cm: '1e3'}, field: 'attributes.length_cm', code: 'FIELD_DECIMAL_INVALID'},
    {name: 'decimal空白', patch: {length_cm: ' 12'}, field: 'attributes.length_cm', code: 'FIELD_DECIMAL_INVALID'},
    {name: 'decimal非数字', patch: {length_cm: 'abc'}, field: 'attributes.length_cm', code: 'FIELD_DECIMAL_INVALID'},
    {name: 'integer小数', patch: {grams: 1.5}, field: 'attributes.grams', code: 'FIELD_INTEGER_INVALID'},
    {name: 'integer字符串', patch: {grams: '0'}, field: 'attributes.grams', code: 'FIELD_INTEGER_INVALID'},
    {name: 'integer NaN', patch: {grams: NaN}, field: 'attributes.grams', code: 'FIELD_INTEGER_INVALID'},
    {name: 'integer Infinity', patch: {grams: Infinity}, field: 'attributes.grams', code: 'FIELD_INTEGER_INVALID'},
    {name: 'boolean字符串false', patch: {is_new: 'false'}, field: 'attributes.is_new', code: 'FIELD_BOOLEAN_INVALID'},
    {name: 'boolean数字0', patch: {is_new: 0}, field: 'attributes.is_new', code: 'FIELD_BOOLEAN_INVALID'},
    {name: 'boolean数字1', patch: {is_new: 1}, field: 'attributes.is_new', code: 'FIELD_BOOLEAN_INVALID'},
    {name: 'option未知值', patch: {neckline: 'turtleneck'}, field: 'attributes.neckline', code: 'FIELD_OPTION_INVALID'},
    {name: 'option非字符串', patch: {neckline: 123}, field: 'attributes.neckline', code: 'FIELD_OPTION_INVALID'},
    {name: 'multi_option非数组', patch: {care: 'cold'}, field: 'attributes.care', code: 'FIELD_MULTI_OPTION_INVALID'},
    {name: 'multi_option未知选项', patch: {care: ['cold', 'bleach']}, field: 'attributes.care', code: 'FIELD_MULTI_OPTION_INVALID'},
    {name: 'multi_option非字符串项', patch: {care: [1]}, field: 'attributes.care', code: 'FIELD_MULTI_OPTION_INVALID'},
    {name: 'multi_option重复项', patch: {care: ['cold', 'cold']}, field: 'attributes.care', code: 'FIELD_MULTI_OPTION_DUPLICATE'},
  ]
  for (const tc of cases) {
    const input = {...base(), ...tc.patch}
    // 保持未修改的必填字段：若 patch 覆盖了 grams/is_new/brand 则用其覆盖值。
    const result = precheckFields(spec, input, options(notSatisfied))
    assert.equal(result.ok, false, `${tc.name} 不应通过`)
    assert.equal(result.status, 'invalid')
    const issue = result.errors.find(item => item.field === tc.field && item.code === tc.code)
    assert.ok(issue, `${tc.name} 缺问题 ${tc.field}/${tc.code}: ${JSON.stringify(result.errors)}`)
    assert.ok(hasChinese.test(issue.message))
  }
  // 空字符串、null、空数组作为可选字段缺失处理，不报类型错。
  const emptyOptional = precheckFields(spec, {
    brand: '自有', grams: 0, is_new: false, material: '', length_cm: null, neckline: '', care: [],
  }, options(notSatisfied))
  assert.equal(emptyOptional.ok, true)
  // 必填字段的空值/缺失精确定位；false 与 0 不受影响。
  const missing = precheckFields(spec, {material: '棉'}, options(notSatisfied))
  assert.equal(missing.ok, false)
  assert.deepEqual(missing.errors.map(issue => issue.field), [
    'attributes.brand', 'attributes.grams', 'attributes.is_new',
  ])
  const blankRequired = precheckFields(spec, {brand: ' ', grams: 0, is_new: false}, options(notSatisfied))
  assert.deepEqual(blankRequired.errors.map(issue => issue.field), ['attributes.brand'])
  const nullRequired = precheckFields(spec, {brand: '自有', grams: 0, is_new: null}, options(notSatisfied))
  assert.deepEqual(nullRequired.errors.map(issue => issue.field), ['attributes.is_new'])
  for (const attributes of [null, undefined, [], 'x', 1]) {
    const result = precheckFields(spec, attributes, options(notSatisfied))
    assert.equal(result.ok, false)
    assert.equal(result.status, 'invalid')
    assert.equal(result.errors[0].field, 'attributes')
    assert.equal(result.errors[0].code, 'FIELD_ATTRIBUTES_INVALID')
    assert.ok(hasChinese.test(result.errors[0].message))
  }
})

test('AC02 未知字段保留诊断但不猜测其规则，输入保持不变', () => {
  const spec = makeSpec()
  const attributes = {brand: '自有', grams: 0, is_new: false, legacy_size: 'M', extra_flag: true}
  const snapshot = structuredClone(attributes)
  const result = precheckFields(spec, attributes, options(notSatisfied))
  assert.equal(result.ok, true)
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.pending, [])
  assert.deepEqual(result.warnings.map(item => item.field), ['attributes.extra_flag', 'attributes.legacy_size'])
  for (const warning of result.warnings) {
    assert.equal(warning.code, 'FIELD_UNKNOWN_ATTRIBUTE')
    assert.ok(hasChinese.test(warning.message))
  }
  assert.deepEqual(attributes, snapshot)
})

test('AC03 纯函数确定性、冻结输入无副作用且不依赖外部状态', () => {
  const spec = makeSpec({
    fields: [
      ...makeSpec().fields.slice(0, 7).map(field => field.options
        ? Object.freeze({...field, options: Object.freeze(field.options.map(option => Object.freeze({...option})))})
        : Object.freeze({...field})),
      Object.freeze({
        key: 'sleeve', label: '袖长', type: 'option', required: false,
        options: Object.freeze([Object.freeze({value: 'short', label: '短袖'}), Object.freeze({value: 'long', label: '长袖'})]),
        required_when: Object.freeze({brand: '自有'}),
      }),
    ],
  })
  Object.freeze(spec.fields)
  Object.freeze(spec)
  const attributes = Object.freeze({...validAttributes(), care: Object.freeze(['cold', 'hang'])})
  const conditions = Object.freeze({sleeve: 'satisfied'})
  const optionsInput = Object.freeze({expected_schema_version: 'v1', conditions})
  const a = precheckFields(spec, attributes, optionsInput)
  const b = precheckFields(spec, attributes, optionsInput)
  assert.equal(a.ok, true)
  assert.deepEqual(a, b)
  const specResult = validateFieldSpec(spec, 'v1')
  assert.equal(specResult.ok, true)
  assert.deepEqual(specResult, validateFieldSpec(spec, 'v1'))
  // 返回值是独立数组；修改结果不回写冻结输入或后续调用。
  a.errors.push({field: 'x', code: 'X', message: 'x'})
  assert.deepEqual(precheckFields(spec, attributes, optionsInput).errors, [])
})
