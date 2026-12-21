// 离线像素评测：复用 workbench/classify.cjs 的真实 classify 函数和 sharp 解码方式。
// 这是离线像素评测，不是 Electron 全流程；只输出匿名结果和统计，不输出任何路径或原始图片。
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { classify } from '../workbench/classify.cjs'
import { samples } from '../tests/workbench/sourcing.mjs'

export const REVIEW_THRESHOLD = 75
export const LABELS = ['print', 'garment']
const MAX_PIXELS = 32000000

class ManifestError extends Error {
  constructor(reason) {
    super(reason)
    this.name = 'ManifestError'
    this.reason = reason
  }
}

function failure(id, label, code) {
  return { id, label, status: 'failed', code }
}

async function decodeAndClassify(bytes) {
  const image = sharp(bytes, { failOn: 'warning' })
  const meta = await image.metadata()
  if (!meta || !(meta.width > 0 && meta.height > 0) || meta.width * meta.height > MAX_PIXELS) {
    throw new Error('decode_failed')
  }
  if (meta.format !== 'png' && meta.format !== 'jpeg') throw new Error('decode_failed')
  const pixels = await sharp(bytes, { failOn: 'warning' })
    .resize(96, 96)
    .ensureAlpha()
    .raw()
    .toBuffer()
  return classify(pixels, meta.width / meta.height)
}

async function evaluateBytes(bytes, id, label) {
  try {
    const result = await decodeAndClassify(bytes)
    if (!LABELS.includes(result.auto_category) || typeof result.confidence !== 'number' || !Number.isFinite(result.confidence)) {
      return failure(id, label, 'decode_failed')
    }
    return {
      id,
      label,
      status: 'ok',
      prediction: result.auto_category,
      confidence: result.confidence,
      review: result.confidence < REVIEW_THRESHOLD
    }
  } catch {
    return failure(id, label, 'decode_failed')
  }
}

// 纯统计逻辑：真实类别为行、预测为列；两项比率分母均为有效数，全失败时为 null。
export function summarizeEvaluations(items) {
  const matrix = [[0, 0], [0, 0]]
  let valid = 0
  let failed = 0
  let correct = 0
  let reviewCount = 0
  for (const item of items) {
    if (!item || typeof item !== 'object') throw new Error('invalid_item')
    if (item.status === 'ok') {
      const row = LABELS.indexOf(item.label)
      const col = LABELS.indexOf(item.prediction)
      if (row < 0 || col < 0) throw new Error('invalid_item')
      if (typeof item.confidence !== 'number' || !Number.isFinite(item.confidence)) throw new Error('invalid_item')
      matrix[row][col]++
      valid++
      if (row === col) correct++
      if (item.confidence < REVIEW_THRESHOLD) reviewCount++
    } else if (item.status === 'failed') {
      if (typeof item.code !== 'string' || !item.code) throw new Error('invalid_item')
      failed++
    } else {
      throw new Error('invalid_item')
    }
  }
  const rate = (count) => (valid > 0 ? count / valid : null)
  return {
    total: valid + failed,
    valid,
    failed,
    confusion: {
      rows: [...LABELS],
      columns: [...LABELS],
      matrix
    },
    misclassifications: {
      print_as_garment: matrix[0][1],
      garment_as_print: matrix[1][0]
    },
    correct,
    accuracy: rate(correct),
    reviewThreshold: REVIEW_THRESHOLD,
    reviewCount,
    reviewRate: rate(reviewCount)
  }
}

function buildReport(mode, items) {
  return {
    mode,
    evaluation: {
      kind: 'offline-pixel',
      electronFlow: false,
      note: 'Offline pixel evaluation with sharp and classify() and original aspect ratio; not the Electron end-to-end flow; validates measurement only, not real-sample accuracy or customer acceptance.'
    },
    ...summarizeEvaluations(items),
    items
  }
}

export async function runSynthetic() {
  const files = await samples()
  const labels = ['print', 'print', 'garment', 'garment']
  if (files.length !== labels.length) throw new Error('invalid_synthetic_samples')
  const items = []
  for (let i = 0; i < files.length; i++) {
    const id = `synthetic-${String(i + 1).padStart(2, '0')}`
    items.push(await evaluateBytes(files[i], id, labels[i]))
  }
  return buildReport('synthetic', items)
}

function validateId(raw, seen) {
  if (typeof raw !== 'string') throw new ManifestError('invalid_id')
  const id = raw.trim()
  if (!id || id.length > 200 || /[\\/\x00-\x1f\x7f]/.test(id)) throw new ManifestError('invalid_id')
  if (seen.has(id)) throw new ManifestError('duplicate_id')
  seen.add(id)
  return id
}

function resolveManifestFile(dir, rawFile) {
  if (typeof rawFile !== 'string' || !rawFile || rawFile.includes('\0')) {
    throw new ManifestError('invalid_file')
  }
  if (path.isAbsolute(rawFile) || path.win32.isAbsolute(rawFile) || path.posix.isAbsolute(rawFile) ||
      /^[A-Za-z]:/.test(rawFile) || path.parse(rawFile).root) {
    throw new ManifestError('path_outside_manifest')
  }
  const resolved = path.resolve(dir, rawFile)
  const relative = path.relative(dir, resolved)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ManifestError('path_outside_manifest')
  }
  if (!/^\.(png|jpe?g)$/i.test(path.extname(resolved))) {
    throw new ManifestError('unsupported_file_type')
  }
  return resolved
}

function validateManifest(rows, dir) {
  if (!Array.isArray(rows)) throw new ManifestError('invalid_manifest')
  if (rows.length === 0) throw new ManifestError('empty_manifest')
  const seen = new Set()
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new ManifestError('invalid_entry')
    const id = validateId(row.id, seen)
    if (row.label !== 'print' && row.label !== 'garment') throw new ManifestError('invalid_label')
    const resolved = resolveManifestFile(dir, row.file)
    return { id, label: row.label, path: resolved }
  })
}

async function verifyContainment(entries, dir) {
  let realDir = dir
  try {
    realDir = await realpath(dir)
  } catch {
    // 目录实际不可读时，后续逐项读取会记录 read_failed。
  }
  for (const entry of entries) {
    let realFile
    try {
      realFile = await realpath(entry.path)
    } catch {
      // 不存在或不可访问的文件按读取失败逐项记录，不提前当作清单非法。
      continue
    }
    const relative = path.relative(realDir, realFile)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ManifestError('path_outside_manifest')
    }
  }
}

export async function runManifest(manifestPath) {
  const resolvedManifest = path.resolve(manifestPath)
  const dir = path.dirname(resolvedManifest)
  let text
  try {
    text = await readFile(resolvedManifest, 'utf8')
  } catch {
    throw new ManifestError('manifest_unreadable')
  }
  let rows
  try {
    rows = JSON.parse(text)
  } catch {
    throw new ManifestError('invalid_json')
  }
  const entries = validateManifest(rows, dir)
  await verifyContainment(entries, dir)
  const items = []
  for (const entry of entries) {
    let bytes
    try {
      bytes = await readFile(entry.path)
    } catch {
      items.push(failure(entry.id, entry.label, 'read_failed'))
      continue
    }
    items.push(await evaluateBytes(bytes, entry.id, entry.label))
  }
  return buildReport('manifest', items)
}

function parseArgs(args) {
  if (args.length === 1 && args[0] === '--synthetic') return { mode: 'synthetic' }
  if (args.length === 2 && args[0] === '--manifest' && args[1]) {
    return { mode: 'manifest', manifestPath: args[1] }
  }
  throw new ManifestError('invalid_arguments')
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv)
    const report = options.mode === 'synthetic'
      ? await runSynthetic()
      : await runManifest(options.manifestPath)
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return report.failed > 0 ? 1 : 0
  } catch (error) {
    const reason = error instanceof ManifestError ? error.reason : 'evaluation_error'
    process.stderr.write(`${JSON.stringify({ error: 'evaluation_failed', reason })}\n`)
    return 2
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (entry && entry === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main()
}
