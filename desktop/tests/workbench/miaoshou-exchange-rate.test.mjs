import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getMiaoshouExchangeRate, thbToCny} from '../../renderer/miaoshouExchangeRate.ts'

const fetchedAt = '2026-12-28T10:00:00Z'
const template = (id, rate = '5.1000') => ({
  priceTemplateId: id, site: 'TH', currency: 'THB', exchangeRate: rate
})
const page = (rows, fields = {}) => ({
  ok: true,
  value: {
    source: 'live', fetched_at: fetchedAt,
    data: {priceTemplateList: rows, total: rows.length, pageNo: 1, pageSize: 20, ...fields}
  }
})

test('只在调用时读取泰国模板，等值汇率合并，返回人民币兑泰铢方向和读取时间', async t => {
  const calls = []
  const previous = globalThis.window
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  globalThis.window = {pod: {miaoshouTkPriceTemplates: async params => {
    calls.push(params)
    return page([template(11), template(12, 5.1), {...template(13, 4), site: 'MY', currency: 'MYR'}])
  }}}
  const quote = await getMiaoshouExchangeRate()
  assert.deepEqual(calls, [{site: 'TH', page_no: 1, page_size: 20, refresh: true}])
  assert.deepEqual(quote, {
    source: 'miaoshou_price_template', base: 'CNY', quote: 'THB',
    rate: '5.1', templateId: '11', fetchedAt
  })
  assert.deepEqual(['88', '148', '71.41'].map(amount => thbToCny(amount, quote.rate)),
    ['17.25', '29.02', '14.00'])
  assert.equal(calls.length, 1)
})

test('每页都要求刷新，未指定模板时检测跨页冲突，指定模板时按编号精确匹配', async () => {
  const first = Array.from({length: 20}, (_, i) => template(i + 1))
  const calls = []
  const read = async params => {
    calls.push(params)
    const rows = params.page_no === 1 ? first : [template('21', '5.0926')]
    return page(rows, {total: 21, pageNo: params.page_no})
  }
  await assert.rejects(getMiaoshouExchangeRate({}, read), /汇率不一致/)
  calls.length = 0
  const quote = await getMiaoshouExchangeRate({templateId: 21, siteType: 'mainland'}, read)
  assert.equal(quote.rate, '5.0926')
  assert.equal(quote.templateId, '21')
  assert.deepEqual(calls, [1, 2].map(page_no => ({
    site: 'TH', site_type: 'mainland', page_no, page_size: 20, refresh: true
  })))
})

test('翻页期间列表发生变化，拒绝用重复模板代替缺失项', async () => {
  const first = Array.from({length: 20}, (_, i) => template(i + 1))
  await assert.rejects(getMiaoshouExchangeRate({}, async ({page_no}) =>
    page(page_no === 1 ? first : [template('20')], {total: 21, pageNo: page_no})), /分页重复/)
})

test('不把缓存、回退、错误快照或缺页当作本次读取结果，不重试失败请求', async () => {
  const snapshot = page([template(1)]).value
  for (const override of [{source: 'fallback'}, {source: 'cache'}, {source: ''}, {fetched_at: '无效'}]) {
    await assert.rejects(getMiaoshouExchangeRate({}, async () => ({
      ok: true, value: {...snapshot, ...override}
    })), /缓存|快照/)
  }
  await assert.rejects(getMiaoshouExchangeRate({}, async () => page([template(1)], {total: 21})), /分页/)
  let calls = 0
  await assert.rejects(getMiaoshouExchangeRate({}, async () => {
    calls++
    return {ok: false, error: 'unavailable', detail: '请稍后重试'}
  }), /请稍后重试/)
  assert.equal(calls, 1)
})

test('指定模板不存在、币种不符、汇率无效时均不借用其他模板的价格', async () => {
  for (const rows of [[], [template(1)], [{...template(2), currency: 'USD'}], [{...template(2), site: 'MY'}]]) {
    await assert.rejects(getMiaoshouExchangeRate({templateId: '2'}, async () => page(rows)), /未找到/)
  }
  for (const value of [0, null, -1, '1e3', '5.10元', Infinity, true]) {
    await assert.rejects(getMiaoshouExchangeRate({templateId: 2}, async () =>
      page([template(1), template(2, value)])), /汇率/)
  }
})

test('泰铢折算人民币精确到分，半分进位，拒绝无效金额与零汇率', () => {
  assert.equal(thbToCny('2.01', '2'), '1.01')
  assert.equal(thbToCny('88.00', '5.0926'), '17.28')
  assert.equal(thbToCny('0', '5.10'), '0.00')
  assert.throws(() => thbToCny('88', '0'), /汇率/)
  for (const amount of ['-1', '', '88.999', '1e5']) assert.throws(() => thbToCny(amount, '5.1'), /泰铢金额/)
})
