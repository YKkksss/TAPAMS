import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {parseProductInfoWorkbook, createProductInfoSeed} from '../../renderer/catalog/product-info.ts'

test('产品信息 Excel 可解析为 6 个商品和 289 个基础 SKU', async () => {
  const workbook = await readFile(new URL('../../../docs/产品信息.xlsx', import.meta.url))
  const result = parseProductInfoWorkbook(workbook)

  assert.equal(result.product_count, 6)
  assert.equal(result.sku_count, 289)
  assert.deepEqual(result.products.map(item => [item.style_code, item.variants.length]), [
    ['FS05', 30],
    ['BS02', 42],
    ['DS01', 70],
    ['TT02', 63],
    ['LM03', 42],
    ['JRLM', 42],
  ])
  assert.equal(result.products.find(item => item.style_code === 'DS01')?.variants[0].merchant_sku, 'DS01-black-100')
})

test('本地初始商品资料保留基础 SKU，并生成独立服装编码', () => {
  let id = 0
  const products = createProductInfoSeed('2026-12-22T00:00:00.000Z', () => `seed-${++id}`)
  assert.equal(products.length, 6)
  assert.equal(products.reduce((sum, product) => sum + product.variants.length, 0), 289)
  const variant = products.find(item => item.style_code === 'DS01')?.variants[0]
  assert.equal(variant?.merchant_sku, 'DS01-black-100')
  assert.equal(variant?.garment_code, 'DS01+black+100')
})
