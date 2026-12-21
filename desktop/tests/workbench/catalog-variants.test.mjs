import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {
  garmentCodeFor,
  resolveSelectedVariants,
  validateSelectedVariants,
} from '../../renderer/catalog/variants.ts'

const black = {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100码'}

test('AC01 正例：显式组合生成稳定服装编码，不追加印花后缀', () => {
  const selected = [
    black,
    {color_code: 'white', color_label: '白色 / White', size_code: '200', size_label: '200 (3-4Y)'},
  ]
  const before = structuredClone(selected)
  const result = resolveSelectedVariants('DS01', selected)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, [
    {
      color_code: 'black',
      color_label: '黑色',
      size_code: '100',
      size_label: '100码',
      garment_code: 'DS01+black+100',
    },
    {
      color_code: 'white',
      color_label: '白色 / White',
      size_code: '200',
      size_label: '200 (3-4Y)',
      garment_code: 'DS01+white+200',
    },
  ])
  assert.equal(Object.hasOwn(result.value[0], 'sku'), false)
  assert.equal(result.value[0].garment_code.includes('@'), false)
  assert.deepEqual(validateSelectedVariants('DS01', selected), [])
  assert.deepEqual(selected, before)
  assert.equal(garmentCodeFor('DS01', 'black', '100'), 'DS01+black+100')
})

test('AC01 前导零尺码与数字样式编码按字符串原样保留，不按数值合并', () => {
  const selected = [
    {color_code: '007', color_label: '黑色', size_code: '100', size_label: '100码'},
    {color_code: '007', color_label: '黑色', size_code: '0100', size_label: '0100码'},
    {color_code: '07', color_label: '藏青', size_code: '00100', size_label: '00100码'},
  ]
  const result = resolveSelectedVariants('DS01', selected)
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.value.map(item => [item.color_code, item.size_code, item.garment_code]),
    [
      ['007', '100', 'DS01+007+100'],
      ['007', '0100', 'DS01+007+0100'],
      ['07', '00100', 'DS01+07+00100'],
    ],
  )
  assert.equal(garmentCodeFor('DS01', 'black', '0010'), 'DS01+black+0010')
})

test('AC01 非矩形显式选中组合不多算，输入顺序稳定', () => {
  const selected = [
    {color_code: 'black', color_label: '黑色', size_code: '200', size_label: '200码'},
    {color_code: 'white', color_label: '白色', size_code: '100', size_label: '100码'},
  ]
  const result = resolveSelectedVariants('DS01', selected)
  assert.equal(result.ok, true)
  assert.equal(result.value.length, selected.length)
  assert.deepEqual(
    result.value.map(item => item.garment_code),
    ['DS01+black+200', 'DS01+white+100'],
  )
  const codes = new Set(result.value.map(item => item.garment_code))
  assert.equal(codes.has('DS01+black+100'), false)
  assert.equal(codes.has('DS01+white+200'), false)
  assert.deepEqual(resolveSelectedVariants('DS01', selected), result)

  const reversed = resolveSelectedVariants('DS01', [...selected].reverse())
  assert.equal(reversed.ok, true)
  assert.deepEqual(
    reversed.value.map(item => item.garment_code),
    ['DS01+white+100', 'DS01+black+200'],
  )
})

test('AC02 空白与缺标签：中文错误定位到字段', () => {
  const result = resolveSelectedVariants('   ', [
    {color_code: '', color_label: '  ', size_code: '100'},
  ])
  assert.equal(result.ok, false)
  const byPath = new Map(result.errors.map(issue => [issue.path, issue]))
  assert.deepEqual(result.errors.map(issue => issue.path), [
    'style_code',
    'variants[0].color_code',
    'variants[0].color_label',
    'variants[0].size_label',
  ])
  assert.equal(byPath.get('style_code').code, 'BLANK')
  assert.equal(byPath.get('style_code').index, null)
  assert.match(byPath.get('style_code').message, /款号.*空白/)
  assert.equal(byPath.get('variants[0].color_code').code, 'BLANK')
  assert.equal(byPath.get('variants[0].color_code').index, 0)
  assert.equal(byPath.get('variants[0].color_code').field, 'color_code')
  assert.match(byPath.get('variants[0].color_code').message, /颜色编码/)
  assert.equal(byPath.get('variants[0].color_label').code, 'BLANK')
  assert.match(byPath.get('variants[0].color_label').message, /颜色名称/)
  assert.equal(byPath.get('variants[0].size_label').code, 'REQUIRED')
  assert.match(byPath.get('variants[0].size_label').message, /尺码名称/)
  assert.equal(byPath.has('variants[0].size_code'), false)
})

test('AC02 编码含 +、@ 或空白字符可定位，标签允许普通空格', () => {
  const result = resolveSelectedVariants('DS+01', [
    {
      color_code: 'bl@ck',
      color_label: '黑色 / Black',
      size_code: '10+0',
      size_label: '100码',
    },
    {
      color_code: 'bl ack',
      color_label: '白色',
      size_code: ' 100',
      size_label: '100码',
    },
  ])
  assert.equal(result.ok, false)
  const byPath = new Map(result.errors.map(issue => [issue.path, issue]))
  assert.deepEqual([...byPath.keys()], [
    'style_code',
    'variants[0].color_code',
    'variants[0].size_code',
    'variants[1].color_code',
    'variants[1].size_code',
  ])
  assert.equal(byPath.get('style_code').code, 'FORBIDDEN_CHAR')
  assert.match(byPath.get('style_code').message, /\+/)
  assert.equal(byPath.get('variants[0].color_code').code, 'FORBIDDEN_CHAR')
  assert.match(byPath.get('variants[0].color_code').message, /@/)
  assert.equal(byPath.get('variants[0].size_code').code, 'FORBIDDEN_CHAR')
  assert.equal(byPath.get('variants[1].color_code').code, 'WHITESPACE')
  assert.match(byPath.get('variants[1].color_code').message, /空白/)
  assert.equal(byPath.get('variants[1].size_code').code, 'WHITESPACE')
  assert.equal(byPath.has('variants[0].color_label'), false)
  assert.equal(byPath.has('variants[1].size_label'), false)
})

test('AC02 重复组合可定位到后项并关联首项', () => {
  const result = resolveSelectedVariants('DS01', [
    black,
    {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100码'},
  ])
  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 1)
  const issue = result.errors[0]
  assert.equal(issue.path, 'variants[1]')
  assert.equal(issue.index, 1)
  assert.equal(issue.field, null)
  assert.equal(issue.code, 'DUPLICATE_COMBINATION')
  assert.equal(issue.related_index, 0)
  assert.match(issue.message, /第 1 个组合/)
  assert.match(issue.message, /重复/)
  assert.match(issue.message, /颜色编码和尺码编码/)
})

test('AC02 同码异名可定位：颜色与尺码分别校验', () => {
  const colorConflict = resolveSelectedVariants('DS01', [
    black,
    {color_code: 'black', color_label: 'Black', size_code: '200', size_label: '200码'},
  ])
  assert.equal(colorConflict.ok, false)
  assert.equal(colorConflict.errors.length, 1)
  assert.equal(colorConflict.errors[0].path, 'variants[1].color_label')
  assert.equal(colorConflict.errors[0].field, 'color_label')
  assert.equal(colorConflict.errors[0].code, 'CONFLICTING_LABEL')
  assert.equal(colorConflict.errors[0].related_index, 0)
  assert.match(colorConflict.errors[0].message, /black/)
  assert.match(colorConflict.errors[0].message, /颜色名称/)

  const sizeConflict = resolveSelectedVariants('DS01', [
    black,
    {color_code: 'white', color_label: '白色', size_code: '100', size_label: '大码'},
  ])
  assert.equal(sizeConflict.ok, false)
  assert.equal(sizeConflict.errors.length, 1)
  assert.equal(sizeConflict.errors[0].path, 'variants[1].size_label')
  assert.equal(sizeConflict.errors[0].field, 'size_label')
  assert.equal(sizeConflict.errors[0].code, 'CONFLICTING_LABEL')
  assert.equal(sizeConflict.errors[0].related_index, 0)
  assert.match(sizeConflict.errors[0].message, /100/)
  assert.match(sizeConflict.errors[0].message, /尺码名称/)

  const consistent = resolveSelectedVariants('DS01', [
    black,
    {color_code: 'black', color_label: '黑色', size_code: '200', size_label: '200码'},
    {color_code: 'white', color_label: '白色', size_code: '100', size_label: '100码'},
  ])
  assert.equal(consistent.ok, true)
  assert.equal(consistent.value.length, 3)
})

test('AC02 输入类型、空选择、额外字段与错误顺序稳定', () => {
  assert.deepEqual(
    resolveSelectedVariants(123, 'not-array').errors.map(issue => [issue.path, issue.code]),
    [
      ['style_code', 'INVALID_TYPE'],
      ['variants', 'INVALID_TYPE'],
    ],
  )
  assert.deepEqual(
    resolveSelectedVariants('DS01', []).errors.map(issue => [issue.path, issue.code]),
    [['variants', 'REQUIRED']],
  )
  const shapes = resolveSelectedVariants('DS01', [null, 'x', [], {color_code: 'black'}])
  assert.equal(shapes.ok, false)
  assert.deepEqual(
    shapes.errors.slice(0, 3).map(issue => [issue.path, issue.code]),
    [
      ['variants[0]', 'INVALID_TYPE'],
      ['variants[1]', 'INVALID_TYPE'],
      ['variants[2]', 'INVALID_TYPE'],
    ],
  )
  assert.deepEqual(
    shapes.errors.slice(3).map(issue => [issue.path, issue.code]),
    [
      ['variants[3].color_label', 'REQUIRED'],
      ['variants[3].size_code', 'REQUIRED'],
      ['variants[3].size_label', 'REQUIRED'],
    ],
  )
  const extra = resolveSelectedVariants('DS01', [{...black, sku: 'DS01+black+100+@1'}])
  assert.equal(extra.ok, false)
  assert.deepEqual(extra.errors.map(issue => [issue.path, issue.code]), [
    ['variants[0].sku', 'UNKNOWN_FIELD'],
  ])

  const messy = [
    {color_code: 'a+b', color_label: '', size_code: '@', size_label: ' '},
    {color_code: 'ok', color_label: '好', size_code: '1', size_label: '一号'},
    {color_code: 'ok', color_label: '坏', size_code: '1', size_label: '一号'},
  ]
  const first = validateSelectedVariants('DS01', messy)
  const second = validateSelectedVariants('DS01', messy)
  assert.deepEqual(first, second)
  assert.deepEqual(first.map(issue => issue.path), [
    'variants[0].color_code',
    'variants[0].color_label',
    'variants[0].size_code',
    'variants[0].size_label',
    'variants[2]',
    'variants[2].color_label',
  ])
  assert.deepEqual(first.map(issue => issue.code), [
    'FORBIDDEN_CHAR',
    'BLANK',
    'FORBIDDEN_CHAR',
    'BLANK',
    'DUPLICATE_COMBINATION',
    'CONFLICTING_LABEL',
  ])
})

test('AC03 纯函数不改动冻结输入，输出独立且多次调用一致', () => {
  const frozenVariant = Object.freeze({...black})
  const frozenSelection = Object.freeze([frozenVariant])
  const snapshot = JSON.stringify(frozenSelection)

  const first = resolveSelectedVariants('DS01', frozenSelection)
  const second = resolveSelectedVariants('DS01', frozenSelection)
  assert.equal(first.ok, true)
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(frozenSelection), snapshot)
  assert.notEqual(first.value, frozenSelection)
  assert.notEqual(first.value[0], frozenVariant)
  assert.equal(Object.isFrozen(first.value[0]), false)

  first.value[0].garment_code = 'DS01+changed+999'
  assert.equal(frozenVariant.color_code, 'black')
  assert.equal(JSON.stringify(frozenSelection), snapshot)
  assert.equal(second.value[0].garment_code, 'DS01+black+100')

  const frozenInvalid = Object.freeze([
    Object.freeze({color_code: 'a+b', color_label: ' ', size_code: '1', size_label: '一号'}),
  ])
  const errorsFirst = validateSelectedVariants('DS+01', frozenInvalid)
  const errorsSecond = validateSelectedVariants('DS+01', frozenInvalid)
  assert.deepEqual(errorsFirst, errorsSecond)
  assert.equal(errorsFirst.length, 3)
  errorsFirst[0].message = 'changed'
  assert.notEqual(errorsSecond[0].message, 'changed')
  assert.equal(frozenInvalid[0].color_code, 'a+b')
})

test('AC03 模块零依赖、无运行环境副作用且不引用夹具', async () => {
  const source = await readFile(new URL('../../renderer/catalog/variants.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /^\s*import\s/m)
  assert.doesNotMatch(source, /\brequire\s*\(/)
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|process|localStorage|sessionStorage|globalThis)\b/)
  assert.doesNotMatch(source, /\bDate\b|\bMath\.random\b|\bconsole\./)
  assert.doesNotMatch(source, /fixture/i)
})
