type RateOptions = {
  templateId?: string | number
  siteType?: 'mainland' | 'cross_border'
}

export type MiaoshouExchangeRate = {
  source: 'miaoshou_price_template'
  base: 'CNY'
  quote: 'THB'
  rate: string
  templateId: string
  fetchedAt: string
}

const pageSize = 20
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

function templateKey(value: unknown): string {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  throw Error('妙手定价模板 ID 无效')
}

function decimalRate(value: unknown): string {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
  if (!/^(0|[1-9]\d{0,8})(\.\d{1,18})?$/.test(text) || Number(text) <= 0) {
    throw Error('妙手定价模板缺少有效的人民币兑泰铢汇率')
  }
  const [whole, fraction] = text.split('.')
  const digits = fraction?.replace(/0+$/, '')
  return digits ? whole + '.' + digits : whole
}

/**
 * 按需刷新泰国 TikTok 定价模板。rate 表示 1 人民币折合的泰铢数。
 * fetchedAt 是服务端读取模板的时间，妙手未提供外汇行情时间。
 * 未指定模板时，只有各适用模板的汇率一致才返回结果。
 */
export async function getMiaoshouExchangeRate(
  {templateId, siteType}: RateOptions = {},
  read: Window['pod']['miaoshouTkPriceTemplates'] = window.pod.miaoshouTkPriceTemplates
): Promise<MiaoshouExchangeRate> {
  const target = templateId === undefined ? undefined : templateKey(templateId)
  const seen = new Set<string>()
  let match: MiaoshouExchangeRate | undefined
  let total: number | undefined
  for (let page = 1; ; page++) {
    const reply = await read({
      site: 'TH', ...(siteType ? {site_type: siteType} : {}),
      page_no: page, page_size: pageSize, refresh: true
    })
    if (!reply.ok) throw Error(reply.detail || '无法刷新妙手定价模板，请检查授权或稍后重试')
    const snapshot = reply.value
    if (!isRecord(snapshot) || snapshot.source !== 'live') {
      throw Error('未取得妙手最新定价模板，不能使用缓存汇率')
    }
    const {data, fetched_at: fetchedAt} = snapshot
    if (typeof fetchedAt !== 'string' || !Number.isFinite(Date.parse(fetchedAt)) ||
        !isRecord(data) || !Array.isArray(data.priceTemplateList)) {
      throw Error('妙手定价模板快照无效')
    }
    const rows: unknown[] = data.priceTemplateList
    const count = data.total
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
        (total !== undefined && total !== count) || (data.pageNo !== undefined && data.pageNo !== page) ||
        rows.length !== Math.min(pageSize, count - (page - 1) * pageSize)) {
      throw Error('妙手定价模板分页不完整或已变化，请重新读取')
    }
    total = count
    for (const row of rows) {
      if (!isRecord(row) || row.site !== 'TH' || row.currency !== 'THB') continue
      const id = templateKey(row.priceTemplateId)
      if (seen.has(id)) throw Error('妙手定价模板分页重复，请重新读取')
      seen.add(id)
      if (target && id !== target) continue
      const rate = decimalRate(row.exchangeRate)
      if (match && match.rate !== rate) throw Error('各定价模板汇率不一致，请指定妙手定价模板 ID')
      match ??= {source: 'miaoshou_price_template', base: 'CNY', quote: 'THB', rate, templateId: id, fetchedAt}
      if (target) return match
    }
    if (page * pageSize >= total) break
  }
  if (!match) throw Error('未找到符合条件的泰国 THB 定价模板')
  return match
}

/** 泰铢金额除以人民币兑泰铢汇率，按分四舍五入。仅返回参考金额，不写入货源价。 */
export function thbToCny(amount: string, rate: string): string {
  if (!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(amount)) throw Error('请提供最多两位小数的泰铢金额')
  const [baht, satang = ''] = amount.split('.')
  const [whole, digits = ''] = decimalRate(rate).split('.')
  const divisor = BigInt(whole + digits)
  const scaled = BigInt(baht + satang.padEnd(2, '0')) * 10n ** BigInt(digits.length)
  const cents = (scaled + divisor / 2n) / divisor
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}
