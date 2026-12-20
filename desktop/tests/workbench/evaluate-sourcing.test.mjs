import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { samples } from './sourcing.mjs'
import { REVIEW_THRESHOLD, summarizeEvaluations } from '../../tools/evaluate-sourcing.mjs'

const desktopDir = fileURLToPath(new URL('../../', import.meta.url))
const toolPath = fileURLToPath(new URL('../../tools/evaluate-sourcing.mjs', import.meta.url))

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [toolPath, ...args], {
      cwd: desktopDir,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

async function withTempDir(run) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tapams-evaluate-'))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

function assertNoPathLeak(text, secrets) {
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), `输出不应包含路径或文件名：${secret}`)
  }
  assert.ok(!/[A-Za-z]:\\/.test(text), '输出不应包含盘符路径')
  assert.ok(!text.includes('data:image'), '输出不应包含原始图片')
  assert.ok(!text.includes('base64'), '输出不应包含原始图片编码')
}

test('AC01 合成入口运行两次：统计可解析、矩阵 [[2,0],[0,2]] 且两次一致', async () => {
  const first = await runCli(['--synthetic'])
  assert.equal(first.code, 0)
  const second = await runCli(['--synthetic'])
  assert.equal(second.code, 0)

  const one = JSON.parse(first.stdout)
  const two = JSON.parse(second.stdout)
  for (const report of [one, two]) {
    assert.equal(report.mode, 'synthetic')
    assert.equal(report.evaluation.kind, 'offline-pixel')
    assert.equal(report.evaluation.electronFlow, false)
    assert.equal(report.total, 4)
    assert.equal(report.valid, 4)
    assert.equal(report.failed, 0)
    assert.deepEqual(report.confusion.rows, ['print', 'garment'])
    assert.deepEqual(report.confusion.columns, ['print', 'garment'])
    assert.deepEqual(report.confusion.matrix, [[2, 0], [0, 2]])
    assert.equal(report.misclassifications.print_as_garment, 0)
    assert.equal(report.misclassifications.garment_as_print, 0)
    assert.equal(report.correct, 4)
    assert.equal(report.accuracy, 1)
    assert.equal(report.reviewThreshold, 75)
    assert.equal(report.reviewCount, report.items.filter(item => item.confidence < 75).length)
    assert.equal(report.reviewRate, report.reviewCount / 4)
    assert.equal(report.items.filter(item => item.label === 'print').length, 2)
    assert.equal(report.items.filter(item => item.label === 'garment').length, 2)
    assert.ok(report.items.every(item =>
      item.status === 'ok' &&
      typeof item.id === 'string' && item.id.length > 0 &&
      ['print', 'garment'].includes(item.label) &&
      ['print', 'garment'].includes(item.prediction) &&
      typeof item.confidence === 'number' &&
      item.review === (item.confidence < 75)
    ))
    assertNoPathLeak(JSON.stringify(report), ['TAPAMS', 'desktop', 'sourcing.mjs', '.png'])
  }
  assert.deepEqual(two, one)
})

test('AC02 统计函数：真实类别为行、预测为列，严格小于 75 才计复核', () => {
  const items = [
    { id: 'p1', label: 'print', status: 'ok', prediction: 'print', confidence: 74 },
    { id: 'p2', label: 'print', status: 'ok', prediction: 'garment', confidence: 75 },
    { id: 'g1', label: 'garment', status: 'ok', prediction: 'print', confidence: 80 },
    { id: 'g2', label: 'garment', status: 'ok', prediction: 'garment', confidence: 60 }
  ]
  const stats = summarizeEvaluations(items)
  assert.equal(REVIEW_THRESHOLD, 75)
  assert.equal(stats.total, 4)
  assert.equal(stats.valid, 4)
  assert.equal(stats.failed, 0)
  assert.deepEqual(stats.confusion.rows, ['print', 'garment'])
  assert.deepEqual(stats.confusion.columns, ['print', 'garment'])
  assert.deepEqual(stats.confusion.matrix, [[1, 1], [1, 1]])
  assert.equal(stats.misclassifications.print_as_garment, 1)
  assert.equal(stats.misclassifications.garment_as_print, 1)
  assert.equal(stats.correct, 2)
  assert.equal(stats.accuracy, 0.5)
  assert.equal(stats.reviewThreshold, 75)
  assert.equal(stats.reviewCount, 2)
  assert.equal(stats.reviewRate, 0.5)
})

test('AC03 混合正常与损坏、全部损坏：有效/失败分列、全坏两率为 null、均非零退出且不泄漏路径', async () => {
  const files = await samples()
  await withTempDir(async (dir) => {
    const goodPath = path.join(dir, 'normal.png')
    const brokenPath = path.join(dir, 'broken.png')
    await writeFile(goodPath, files[0])
    await writeFile(brokenPath, Buffer.from('this-is-not-a-png'))
    const secrets = [dir, 'normal.png', 'broken.png', 'mixed.json', 'all-broken.json']

    const mixedManifest = path.join(dir, 'mixed.json')
    await writeFile(mixedManifest, JSON.stringify([
      { id: 'anon-good', file: 'normal.png', label: 'print' },
      { id: 'anon-broken', file: 'broken.png', label: 'garment' }
    ]))
    const mixed = await runCli(['--manifest', mixedManifest])
    assert.equal(mixed.code, 1)
    assert.equal(mixed.stderr, '')
    const mixedReport = JSON.parse(mixed.stdout)
    assert.equal(mixedReport.mode, 'manifest')
    assert.equal(mixedReport.total, 2)
    assert.equal(mixedReport.valid, 1)
    assert.equal(mixedReport.failed, 1)
    assert.equal(mixedReport.correct, 1)
    assert.equal(mixedReport.accuracy, 1)
    assert.deepEqual(mixedReport.confusion.matrix, [[1, 0], [0, 0]])
    const good = mixedReport.items.find(item => item.id === 'anon-good')
    assert.deepEqual(good, {
      id: 'anon-good',
      label: 'print',
      status: 'ok',
      prediction: 'print',
      confidence: good.confidence,
      review: good.confidence < 75
    })
    const broken = mixedReport.items.find(item => item.id === 'anon-broken')
    assert.deepEqual(broken, {
      id: 'anon-broken',
      label: 'garment',
      status: 'failed',
      code: 'decode_failed'
    })
    assertNoPathLeak(mixed.stdout + mixed.stderr, secrets)
    assert.ok(!mixed.stdout.includes(files[0].toString('base64').slice(0, 40)))

    const allBrokenManifest = path.join(dir, 'all-broken.json')
    await writeFile(allBrokenManifest, JSON.stringify([
      { id: 'anon-only-bad', file: 'broken.png', label: 'print' }
    ]))
    const allBroken = await runCli(['--manifest', allBrokenManifest])
    assert.equal(allBroken.code, 1)
    assert.equal(allBroken.stderr, '')
    const allReport = JSON.parse(allBroken.stdout)
    assert.equal(allReport.total, 1)
    assert.equal(allReport.valid, 0)
    assert.equal(allReport.failed, 1)
    assert.equal(allReport.correct, 0)
    assert.equal(allReport.accuracy, null)
    assert.equal(allReport.reviewCount, 0)
    assert.equal(allReport.reviewRate, null)
    assert.deepEqual(allReport.confusion.matrix, [[0, 0], [0, 0]])
    assert.deepEqual(allReport.items, [{
      id: 'anon-only-bad',
      label: 'print',
      status: 'failed',
      code: 'decode_failed'
    }])
    assertNoPathLeak(allBroken.stdout + allBroken.stderr, secrets)
  })
})

test('AC03 清单内文件读取失败逐项单列且非零退出，不输出路径', async () => {
  await withTempDir(async (dir) => {
    const manifest = path.join(dir, 'missing.json')
    await writeFile(manifest, JSON.stringify([
      { id: 'anon-missing', file: 'missing.png', label: 'garment' }
    ]))
    const result = await runCli(['--manifest', manifest])
    assert.equal(result.code, 1)
    const report = JSON.parse(result.stdout)
    assert.equal(report.total, 1)
    assert.equal(report.valid, 0)
    assert.equal(report.failed, 1)
    assert.equal(report.accuracy, null)
    assert.equal(report.reviewRate, null)
    assert.deepEqual(report.items, [{
      id: 'anon-missing',
      label: 'garment',
      status: 'failed',
      code: 'read_failed'
    }])
    assertNoPathLeak(result.stdout + result.stderr, [dir, 'missing.png', 'missing.json'])
  })
})

test('AC04 清单含未知标签、重复 ID、越界路径分别被拒绝', async () => {
  const files = await samples()
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, 'image.png'), files[0])
    const cases = [
      {
        name: 'unknown-label',
        rows: [{ id: 'anon-1', file: 'image.png', label: 'shirt' }],
        reason: 'invalid_label'
      },
      {
        name: 'duplicate-id',
        rows: [
          { id: 'anon-dup', file: 'image.png', label: 'print' },
          { id: 'anon-dup', file: 'image.png', label: 'garment' }
        ],
        reason: 'duplicate_id'
      },
      {
        name: 'path-traversal',
        rows: [{ id: 'anon-1', file: '../outside.png', label: 'print' }],
        reason: 'path_outside_manifest'
      },
      {
        name: 'absolute-path',
        rows: [{ id: 'anon-1', file: path.join(dir, 'image.png'), label: 'print' }],
        reason: 'path_outside_manifest'
      }
    ]
    for (const item of cases) {
      const manifest = path.join(dir, `${item.name}.json`)
      await writeFile(manifest, JSON.stringify(item.rows))
      const result = await runCli(['--manifest', manifest])
      assert.notEqual(result.code, 0, `${item.name} 应拒绝`)
      assert.equal(result.code, 2, `${item.name} 应返回清单非法退出码`)
      assert.equal(result.stdout, '', `${item.name} 不应输出正常评测结果`)
      const error = JSON.parse(result.stderr)
      assert.deepEqual(error, { error: 'evaluation_failed', reason: item.reason })
      assertNoPathLeak(result.stdout + result.stderr, [dir, 'image.png', 'outside.png', manifest])
    }
  })
})

test('清单入口正常退出 0；预测来自真实 classify 内容而非文件名、标签或序号', async () => {
  const files = await samples()
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, 'garment-photo.png'), files[0])
    await writeFile(path.join(dir, 'another-garment.png'), files[1])
    await writeFile(path.join(dir, 'print-art.png'), files[2])
    const manifest = path.join(dir, 'manifest.json')
    await writeFile(manifest, JSON.stringify([
      { id: 'anon-1', file: 'garment-photo.png', label: 'print' },
      { id: 'anon-2', file: 'another-garment.png', label: 'garment' },
      { id: 'anon-3', file: 'print-art.png', label: 'garment' }
    ]))
    const result = await runCli(['--manifest', manifest])
    assert.equal(result.code, 0)
    assert.equal(result.stderr, '')
    const report = JSON.parse(result.stdout)
    assert.equal(report.mode, 'manifest')
    assert.equal(report.total, 3)
    assert.equal(report.valid, 3)
    assert.equal(report.failed, 0)
    assert.deepEqual(report.items.map(item => item.id), ['anon-1', 'anon-2', 'anon-3'])
    assert.deepEqual(report.items.map(item => item.prediction), ['print', 'print', 'garment'])
    assert.deepEqual(report.items.map(item => item.label), ['print', 'garment', 'garment'])
    assert.deepEqual(report.confusion.matrix, [[1, 0], [1, 1]])
    assert.equal(report.misclassifications.print_as_garment, 0)
    assert.equal(report.misclassifications.garment_as_print, 1)
    assert.equal(report.correct, 2)
    assert.equal(report.accuracy, 2 / 3)
    assertNoPathLeak(result.stdout + result.stderr, [dir, 'garment-photo.png', 'another-garment.png', 'print-art.png'])
  })
})
