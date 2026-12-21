import assert from 'node:assert/strict'
import test from 'node:test'
import {switchStyleContext, validateStyleBase} from '../../renderer/catalog/style.ts'

const fieldSpec = {
  schema_version: 'v1',
  fields: [
    {key: 'brand', label: '品牌', type: 'text', required: true},
    {key: 'neckline', label: '领型', type: 'option', required: false, options: [{value: 'crew', label: '圆领'}]},
    {key: 'care', label: '洗护方式', type: 'multi_option', required: true},
    {key: 'is_new', label: '新品', type: 'boolean', required: true},
    {key: 'condition', label: '成色', type: 'text', required: false, required_when: {brand: '自有'}},
  ],
  max_image_bytes: 2000000,
}

function draft(overrides = {}) {
  return {
    style_code: 'DS01',
    name: '儿童短袖',
    platform: 'miaoshou',
    site: 'TH',
    category_id: 'cat-tshirt',
    schema_version: 'v1',
    price: '199.00',
    currency: 'THB',
    weight_g: 180,
    logistics: {shipping_template: 'std-th'},
    attributes: {brand: '自有', neckline: 'crew', care: ['cold wash'], is_new: false},
    ...overrides,
  }
}

const hasChinese = /[\u4e00-\u9fff]/

test('AC01 合法基础资料（DS01/THB）通过并保留原价格文本精度', () => {
  for (const price of ['0', '0.0001', '123.45', '001.2300', '12345678901234.1234', '99999999999999.9999']) {
    const input = draft({price})
    const snapshot = structuredClone(input)
    const result = validateStyleBase(input, fieldSpec)
    assert.equal(result.ok, true, `price=${price} 应通过`)
    assert.deepEqual(result.issues, [])
    assert.equal(result.value.price, price, '价格必须按原字符串保留，不转浮点、不丢前导或尾随零')
    for (const key of Object.keys(input)) assert.deepEqual(result.value[key], input[key])
    assert.deepEqual(input, snapshot, '不得修改原输入')
    assert.notEqual(result.value, input)
    assert.notEqual(result.value.attributes, input.attributes)
    assert.notEqual(result.value.logistics, input.logistics)
  }
})

test('AC01 基础字段允许合法最小克重与对象型物流/属性', () => {
  const result = validateStyleBase(draft({weight_g: 1, logistics: {}, attributes: {extra: null}}))
  assert.equal(result.ok, true)
  assert.equal(result.value.weight_g, 1)
  assert.deepEqual(result.value.logistics, {})
  assert.deepEqual(result.value.attributes, {extra: null})
})

test('AC02 空字段与缺失基础字段均精确定位到字段', () => {
  const input = {
    style_code: '',
    name: '   ',
    platform: '',
    site: ' ',
    category_id: '',
    schema_version: '\t',
    price: '',
    currency: '',
    weight_g: 100,
    logistics: {},
    attributes: {},
  }
  const result = validateStyleBase(input)
  assert.equal(result.ok, false)
  assert.equal(result.value, null)
  assert.deepEqual(result.issues.map(issue => issue.field), [
    'style_code', 'name', 'platform', 'site', 'category_id', 'schema_version', 'price', 'currency',
  ])
  for (const issue of result.issues) {
    assert.ok(hasChinese.test(issue.message), `${issue.field} 错误信息必须为中文`)
  }
  assert.deepEqual(input, {
    style_code: '', name: '   ', platform: '', site: ' ', category_id: '', schema_version: '\t',
    price: '', currency: '', weight_g: 100, logistics: {}, attributes: {},
  })
})

test('AC02 非法款号编码定位 style_code（+、@、空白）', () => {
  for (const style_code of ['DS+01', 'DS@01', 'DS 01', 'DS01 ', ' DS01', 'DS\t01', 'DS01\n']) {
    const result = validateStyleBase(draft({style_code}))
    assert.equal(result.ok, false, `款号 ${JSON.stringify(style_code)} 应被拒绝`)
    assert.deepEqual(result.issues.map(issue => issue.field), ['style_code'])
    assert.equal(result.issues[0].code, 'STYLE_CODE_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
  const missing = validateStyleBase(draft({style_code: undefined}))
  assert.equal(missing.ok, false)
  assert.equal(missing.issues[0].field, 'style_code')
  assert.equal(missing.issues[0].code, 'STYLE_CODE_REQUIRED')
})

test('AC02 浮点传价与价格格式边界精确定位 price 且不丢合法精度', () => {
  for (const price of [12.5, 12, -1, NaN, Infinity, null, undefined]) {
    const result = validateStyleBase(draft({price}))
    assert.equal(result.ok, false, `价格 ${String(price)} 不应被接受`)
    assert.deepEqual(result.issues.map(issue => issue.field), ['price'])
    assert.equal(result.issues[0].code, 'STYLE_PRICE_NOT_TEXT')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
  for (const price of ['12.34567', '123456789012345', '-1', '1e3', '12.', '.5', ' 12.00', '12.00 ', '1,000', '１２.３', '0x10']) {
    const result = validateStyleBase(draft({price}))
    assert.equal(result.ok, false, `价格 ${JSON.stringify(price)} 应被拒绝`)
    assert.deepEqual(result.issues.map(issue => issue.field), ['price'])
    assert.equal(result.issues[0].code, 'STYLE_PRICE_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
  // 边界：14 位整数 + 4 位小数通过；15 位整数或 5 位小数拒绝。
  assert.equal(validateStyleBase(draft({price: '99999999999999.9999'})).ok, true)
  assert.equal(validateStyleBase(draft({price: '100000000000000'})).ok, false)
  assert.equal(validateStyleBase(draft({price: '0.12345'})).ok, false)
})

test('AC02 币种、克重与对象字段的异常边界', () => {
  for (const currency of ['thb', 'TH', 'THB1', 'THB ', 'THAI', 123, '', null]) {
    const result = validateStyleBase(draft({currency}))
    assert.equal(result.ok, false)
    assert.deepEqual(result.issues.map(issue => issue.field), ['currency'])
    assert.equal(result.issues[0].code, 'STYLE_CURRENCY_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
  for (const weight_g of [0, -1, 1.5, '100', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null]) {
    const result = validateStyleBase(draft({weight_g}))
    assert.equal(result.ok, false, `克重 ${String(weight_g)} 应被拒绝`)
    assert.deepEqual(result.issues.map(issue => issue.field), ['weight_g'])
    assert.equal(result.issues[0].code, 'STYLE_WEIGHT_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
  for (const logistics of [null, [], 'none', 1, undefined]) {
    const result = validateStyleBase(draft({logistics}))
    assert.equal(result.ok, false)
    assert.deepEqual(result.issues.map(issue => issue.field), ['logistics'])
    assert.equal(result.issues[0].code, 'STYLE_LOGISTICS_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
  for (const attributes of [null, [], 'none', 1, undefined]) {
    const result = validateStyleBase(draft({attributes}))
    assert.equal(result.ok, false)
    assert.deepEqual(result.issues.map(issue => issue.field), ['attributes'])
    assert.equal(result.issues[0].code, 'STYLE_ATTRIBUTES_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
})

test('AC02 未显式提供 FieldSpec 时不臆造必填属性', () => {
  const input = draft({attributes: {}})
  assert.equal(validateStyleBase(input).ok, true)
  assert.equal(validateStyleBase(input, null).ok, true)
  const withOther = draft({attributes: {other_local_key: 'value'}})
  assert.equal(validateStyleBase(withOther, null).ok, true)
})

test('AC02 显式 FieldSpec 的必填属性缺失精确定位 attributes.<key>', () => {
  const result = validateStyleBase(draft({attributes: {}}), fieldSpec)
  assert.equal(result.ok, false)
  assert.deepEqual(result.issues.map(issue => issue.field), [
    'attributes.brand', 'attributes.care', 'attributes.is_new',
  ])
  for (const issue of result.issues) {
    assert.equal(issue.code, 'STYLE_ATTRIBUTE_REQUIRED')
    assert.ok(hasChinese.test(issue.message))
  }
  assert.match(result.issues[0].message, /品牌/)
  assert.ok(!result.issues.some(issue => issue.field === 'attributes.neckline'), '非必填属性不报错')
  assert.ok(!result.issues.some(issue => issue.field === 'attributes.condition'), 'required_when 未冻结语义，不臆造条件规则')

  // 空白文本、空数组、null、undefined 视为缺失；false、0 视为已填写。
  const missing = validateStyleBase(draft({
    attributes: {brand: '  ', care: [], is_new: false},
  }), fieldSpec)
  assert.equal(missing.ok, false)
  assert.deepEqual(missing.issues.map(issue => issue.field), ['attributes.brand', 'attributes.care'])
  const present = validateStyleBase(draft({
    attributes: {brand: '自有', care: ['wash'], is_new: false, extra_field: 'kept', neckline: 'crew'},
  }), fieldSpec)
  assert.equal(present.ok, true)
  assert.deepEqual(present.value.attributes, {brand: '自有', care: ['wash'], is_new: false, extra_field: 'kept', neckline: 'crew'})

  const emptySpec = {schema_version: 'v1', fields: [], max_image_bytes: 1024}
  assert.equal(validateStyleBase(draft({attributes: {}}), emptySpec).ok, true)
})

test('AC02 多字段错误一次返回且顺序稳定，适合编辑页逐项展示', () => {
  const input = {
    style_code: '', name: '', platform: '', site: '', category_id: '', schema_version: '',
    price: 12.5, currency: 'thb', weight_g: 0, logistics: null, attributes: {},
  }
  const first = validateStyleBase(input, fieldSpec)
  const second = validateStyleBase(input, fieldSpec)
  assert.equal(first.ok, false)
  assert.deepEqual(first.issues.map(issue => issue.field), [
    'style_code', 'name', 'platform', 'site', 'category_id', 'schema_version',
    'price', 'currency', 'weight_g', 'logistics',
    'attributes.brand', 'attributes.care', 'attributes.is_new',
  ])
  assert.deepEqual(first, second)
  assert.deepEqual(input, {
    style_code: '', name: '', platform: '', site: '', category_id: '', schema_version: '',
    price: 12.5, currency: 'thb', weight_g: 0, logistics: null, attributes: {},
  })
})

test('AC02 非对象输入返回根定位错误且不抛异常', () => {
  for (const input of [null, undefined, [], 'style', 1, true]) {
    const result = validateStyleBase(input, fieldSpec)
    assert.equal(result.ok, false)
    assert.equal(result.value, null)
    assert.equal(result.issues.length, 1)
    assert.equal(result.issues[0].field, '$')
    assert.equal(result.issues[0].code, 'STYLE_INVALID')
    assert.ok(hasChinese.test(result.issues[0].message))
  }
})

function frozenDraft() {
  return Object.freeze({
    ...draft(),
    variants: Object.freeze([Object.freeze({
      color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100码',
    })]),
    logistics: Object.freeze({shipping_template: 'std-th'}),
    attributes: Object.freeze({brand: '自有', neckline: 'crew'}),
    row_version: 3,
  })
}

test('AC01 相同平台/站点/类目/字段版本不误清属性，且原输入不变', () => {
  const state = frozenDraft()
  for (const next of [
    {},
    {platform: state.platform, site: state.site, category_id: state.category_id, schema_version: state.schema_version},
    {platform: undefined, site: undefined, category_id: undefined, schema_version: undefined},
  ]) {
    const result = switchStyleContext(state, next)
    assert.notEqual(result, state, '始终返回新对象')
    assert.deepEqual(result.attributes, {brand: '自有', neckline: 'crew'})
    assert.notEqual(result.attributes, state.attributes)
    for (const key of ['style_code', 'name', 'platform', 'site', 'category_id', 'schema_version', 'price', 'currency', 'weight_g']) {
      assert.equal(result[key], state[key])
    }
    assert.deepEqual(result.logistics, state.logistics)
    assert.notEqual(result.logistics, state.logistics)
    assert.deepEqual(result.variants, state.variants)
    assert.notEqual(result.variants, state.variants)
    assert.equal(result.row_version, 3)
    assert.deepEqual(state.attributes, {brand: '自有', neckline: 'crew'})
  }
})

test('AC02 切换平台/站点/类目/字段版本清理旧类目属性且保留基础资料', () => {
  const state = frozenDraft()
  const original = structuredClone(state)
  for (const [key, value] of [
    ['platform', 'tiktok'],
    ['site', 'US'],
    ['category_id', 'cat-hoodie'],
    ['schema_version', 'v2'],
  ]) {
    const result = switchStyleContext(state, {[key]: value})
    assert.notEqual(result, state)
    assert.equal(result[key], value)
    assert.deepEqual(result.attributes, {}, '上下文变化不得带入旧类目属性')
    assert.notEqual(result.attributes, state.attributes)
    for (const baseKey of ['style_code', 'name', 'price', 'currency', 'weight_g', 'logistics', 'variants']) {
      assert.deepEqual(result[baseKey], state[baseKey], `${baseKey} 应作为基础资料保留`)
    }
    for (const scopeKey of ['platform', 'site', 'category_id', 'schema_version']) {
      if (scopeKey !== key) assert.equal(result[scopeKey], state[scopeKey])
    }
    assert.equal(result.row_version, 3)
    assert.deepEqual(state, original, '原输入及其嵌套对象、规格数组均不得被修改')
  }

  const combined = switchStyleContext(state, {platform: 'tiktok', category_id: 'cat-hoodie'})
  assert.equal(combined.platform, 'tiktok')
  assert.equal(combined.category_id, 'cat-hoodie')
  assert.equal(combined.schema_version, 'v1')
  assert.equal(combined.site, 'TH')
  assert.deepEqual(combined.attributes, {})
  assert.deepEqual(switchStyleContext(state, {site: 'US'}).attributes, {})
  assert.deepEqual(state, original)
})

test('AC03 纯函数无副作用且输出确定，不依赖测试夹具或外部状态', () => {
  const state = frozenDraft()
  const a = validateStyleBase(draft({price: '99999999999999.9999'}), fieldSpec)
  const b = validateStyleBase(draft({price: '99999999999999.9999'}), fieldSpec)
  assert.deepEqual(a, b)
  const first = switchStyleContext(state, {category_id: 'cat-2'})
  const second = switchStyleContext(state, {category_id: 'cat-2'})
  assert.deepEqual(first, second)
  assert.notEqual(first, second)
  // 输出值与原输入不共享顶层可变对象，调用方修改返回值不会回写输入。
  const valid = validateStyleBase(draft({attributes: {brand: 'A', care: ['x'], is_new: true}}), fieldSpec)
  assert.equal(valid.ok, true)
  valid.value.attributes.brand = 'changed'
  valid.value.logistics.shipping_template = 'changed'
  assert.equal(state.attributes.brand, '自有')
  assert.equal(state.logistics.shipping_template, 'std-th')
})
