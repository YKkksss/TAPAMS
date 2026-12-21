/**
 * 产品信息.xlsx 导入与本地初始资料。
 *
 * 只读取工作簿中的产品、颜色、尺码和 SKU 商家编码，不读取或上传图片。
 * 原始商家 SKU 保存在 variant.merchant_sku，生产 SKU 仍由 garment_code + 印花编码生成。
 */
import * as XLSX from 'xlsx'
import type {ProductDraft, ProductRecord} from './page'

export type ImportedVariant = {
  color_code: string
  color_label: string
  size_code: string
  size_label: string
  merchant_sku: string
}

export type ImportedProduct = {
  style_code: string
  name: string
  product_type: string
  variants: ImportedVariant[]
}

export type ProductImportResult = {
  products: ImportedProduct[]
  product_count: number
  sku_count: number
  warnings: string[]
}

export function importedProductsToRecords(
  products: readonly ImportedProduct[],
  now = new Date().toISOString(),
  idGenerator: () => string = defaultId,
): ProductRecord[] {
  return products.map(product => ({
    id: idGenerator(),
    style_code: product.style_code,
    name: product.name,
    platform: 'Tiktok shop',
    site: 'TH',
    category_id: 'children-clothing',
    schema_version: 'catalog-v1',
    price: '0',
    currency: 'THB',
    weight_g: 180,
    logistics: {},
    attributes: {fabric: '待补充', season: '', care: [], organic: false, gsm: '', pack_qty: null},
    variants: product.variants.map(variant => ({
      ...variant,
      garment_code: `${product.style_code}+${variant.color_code}+${variant.size_code}`,
    })),
    templates: [],
    frozen_templates: {},
    created_at: now,
    updated_at: now,
  }))
}

type Cell = unknown

const STYLE_DEFINITIONS: readonly Omit<ImportedProduct, 'variants'>[] = [
  {style_code: 'FS05', name: '防晒衣', product_type: '防晒衣（童装）'},
  {style_code: 'BS02', name: '冰丝裤', product_type: '冰丝裤（童装）'},
  {style_code: 'DS01', name: '短袖', product_type: '素罗娜180g短袖T恤（童装）'},
  {style_code: 'TT02', name: '圆领卫衣', product_type: '套头圆领卫衣（童装）'},
  {style_code: 'LM03', name: '连帽卫衣', product_type: '连帽拉卫衣（童装）'},
  {style_code: 'JRLM', name: '加绒卫衣', product_type: '加绒连帽拉链卫衣（羊羔绒）'},
]

const SEED_COLORS: Record<string, readonly [string, string][]> = {
  FS05: [['light grey', '灰色'], ['pink', '粉色'], ['light blue', '浅蓝'], ['white', '白色'], ['purple', '紫色']],
  BS02: [['black', '黑色'], ['light grey', '灰色'], ['pink', '粉色'], ['purple', '紫色'], ['green', '绿色'], ['dark blue', '深蓝']],
  DS01: [['black', '黑色'], ['white', '白色'], ['light grey', '浅灰'], ['apricot', '杏色'], ['pink', '粉色'], ['purple', '紫色'], ['red', '红色'], ['dark brown', '咖啡色'], ['green', '绿色'], ['dark blue', '宝蓝']],
  TT02: [['black', '黑色'], ['white', '白色'], ['light grey', '浅灰'], ['khaki', '卡其色'], ['pink', '粉色'], ['purple', '紫色'], ['red', '红色'], ['yellow', '黄色'], ['light blue', '浅蓝色']],
  LM03: [['black', '黑色'], ['light grey', '浅灰'], ['apricot', '杏色'], ['pink', '粉色'], ['purple', '紫色'], ['red', '红色']],
  JRLM: [['black', '黑色'], ['light grey', '浅灰'], ['apricot', '杏色'], ['pink', '粉色'], ['purple', '紫色'], ['red', '红色']],
}

const SEED_SIZES: Record<string, readonly string[]> = {
  FS05: ['110', '120', '130', '140', '150', '160'],
  BS02: ['100', '110', '120', '130', '140', '150', '160'],
  DS01: ['100', '110', '120', '130', '140', '150', '160'],
  TT02: ['100', '110', '120', '130', '140', '150', '160'],
  LM03: ['100', '110', '120', '130', '140', '150', '160'],
  JRLM: ['100', '110', '120', '130', '140', '150', '160'],
}

function text(value: Cell): string {
  return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value).trim()
}

function styleCodeFrom(value: Cell): string {
  const match = /^[A-Z0-9]+/.exec(text(value).toUpperCase())
  return match?.[0] ?? ''
}

function parseSku(value: Cell): {style_code: string; color_code: string; size_code: string} | null {
  const sku = text(value)
  const match = /^([A-Z0-9]+)-(.+)-([A-Za-z0-9]+)$/.exec(sku)
  if (!match) return null
  return {style_code: match[1], color_code: match[2], size_code: match[3]}
}

function rowsFor(sheet: XLSX.WorkSheet): Cell[][] {
  return XLSX.utils.sheet_to_json<Cell[]>(sheet, {header: 1, defval: null, raw: false})
}

function addVariant(map: Map<string, ImportedProduct>, style: string, variant: ImportedVariant): void {
  const product = map.get(style)
  if (!product) return
  if (product.variants.some(item => item.merchant_sku === variant.merchant_sku)) return
  product.variants.push(variant)
}

/** 从 xlsx 二进制内容解析产品、颜色、尺码和基础商家 SKU。 */
export function parseProductInfoWorkbook(data: ArrayBuffer | Uint8Array): ProductImportResult {
  const workbook = XLSX.read(data, {type: 'array', cellFormula: false, cellText: true})
  const products = new Map<string, ImportedProduct>()
  for (const definition of STYLE_DEFINITIONS) {
    products.set(definition.style_code, {...definition, variants: []})
  }

  const summary = workbook.Sheets['现货款式']
  if (summary) {
    for (const row of rowsFor(summary).slice(2)) {
      const code = styleCodeFrom(row[1])
      const product = products.get(code)
      if (product && text(row[0])) product.product_type = text(row[0]).replace(/\s+/g, '')
    }
  }

  for (const name of workbook.SheetNames) {
    if (name === '现货款式' || name === 'WpsReserved_CellImgList') continue
    const rows = rowsFor(workbook.Sheets[name])
    const carriedColor = new Map<number, string>()
    for (const row of rows.slice(2)) {
      for (let column = 0; column < row.length; column += 1) {
        const parsed = parseSku(row[column])
        if (!parsed) continue
        const colorCell = text(row[column - 1])
        if (colorCell) carriedColor.set(column, colorCell)
        const colorLabel = carriedColor.get(column) ?? parsed.color_code
        addVariant(products, parsed.style_code, {
          color_code: parsed.color_code,
          color_label: colorLabel,
          size_code: parsed.size_code,
          size_label: parsed.size_code,
          merchant_sku: text(row[column]),
        })
      }
    }
  }

  const result = Array.from(products.values()).filter(product => product.variants.length > 0)
  return {
    products: result,
    product_count: result.length,
    sku_count: result.reduce((total, product) => total + product.variants.length, 0),
    warnings: result.filter(product => product.variants.length === 0).map(product => `未找到 ${product.style_code} 的基础 SKU`),
  }
}

/** 创建不依赖外部文件的初始商品资料，内容与 docs/产品信息.xlsx 对齐。 */
export function createProductInfoSeed(now = new Date().toISOString(), idGenerator: () => string = defaultId): ProductRecord[] {
  const products = STYLE_DEFINITIONS.map(definition => {
    const variants = (SEED_COLORS[definition.style_code] ?? []).flatMap(([colorCode, colorLabel]) =>
      (SEED_SIZES[definition.style_code] ?? []).map(size => ({
        color_code: colorCode,
        color_label: colorLabel,
        size_code: size,
        size_label: size,
        merchant_sku: `${definition.style_code}-${colorCode}-${size}`,
        garment_code: `${definition.style_code}+${colorCode}+${size}`,
      })),
    )
    return {...definition, variants}
  })
  return importedProductsToRecords(products, now, idGenerator)
}

function defaultId(): string {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return `local-${globalThis.crypto.randomUUID()}`
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
