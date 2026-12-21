import assert from 'node:assert/strict'
import test from 'node:test'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {_electron} from 'playwright'

const desktop = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const builtIndex = join(desktop, 'renderer', 'dist', 'index.html')

const mainScript = `const {app, BrowserWindow} = require('electron')
const {pathToFileURL} = require('node:url')
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      preload: process.env.TASK028_PRELOAD,
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  await win.loadURL(pathToFileURL(process.env.TASK028_INDEX).href)
})
app.on('window-all-closed', () => app.quit())
`

const preloadScript = `const {contextBridge} = require('electron')
const {randomUUID} = require('node:crypto')
const config = JSON.parse(process.env.TASK028_CONFIG || '{}')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const counter = {n: 0}
const generatedId = () => '10000000-0000-4000-8000-' + String(++counter.n).padStart(12, '0')
const sources = (config.sources || []).map(item => ({
  ...item,
  revision: 1,
  batch_id: '20000000-0000-4000-8000-000000000001',
  captured_at: '2026-12-21T10:00:00Z',
  width: 360,
  height: 480,
  size_bytes: 2048,
  auto_category: item.category,
  confidence: 90,
  uploaded_by: 'stub',
  corrected_by: '',
  intents: [],
}))
const calls = {confirm: [], process: [], picture: [], detail: []}
const versions = new Map()
const failures = new Map()
const versionCount = {n: 0}
const gates = {confirmTokens: 0, processTokens: 0, confirmWaiters: [], processWaiters: []}
async function waitGate(kind) {
  if (!config.manualGates) return
  if (kind === 'confirm') {
    if (gates.confirmTokens > 0) { gates.confirmTokens -= 1; return }
    await new Promise(resolve => gates.confirmWaiters.push(resolve))
  } else {
    if (gates.processTokens > 0) { gates.processTokens -= 1; return }
    await new Promise(resolve => gates.processWaiters.push(resolve))
  }
}
function releaseGate(kind) {
  const waiters = kind === 'confirm' ? gates.confirmWaiters : gates.processWaiters
  if (waiters.length) waiters.shift()()
  else if (kind === 'confirm') gates.confirmTokens += 1
  else gates.processTokens += 1
}
const pngData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const behavior = config.design || {}

async function source(action, params) {
  const input = params || {}
  if (action === 'list') {
    const items = sources.filter(item => !input.category || item.category === input.category)
    return {ok: true, value: {items: clone(items)}}
  }
  if (action === 'detail') {
    calls.detail.push(input.id)
    const found = sources.find(item => item.id === input.id)
    return found ? {ok: true, value: clone(found)} : {ok: false, error: 'offline'}
  }
  if (action === 'picture') return {ok: true, value: pngData}
  if (action === 'confirm') {
    const body = clone(input.body || {})
    calls.confirm.push(body)
    await waitGate('confirm')
    if (config.confirmDelayMs) await delay(config.confirmDelayMs)
    if (behavior.confirmError) return {ok: false, error: behavior.confirmError}
    const items = body.items || []
    const pair = body.face_mode === 'pair'
    let changed = 0
    for (let index = 0; index < items.length; index += 1) {
      const item = sources.find(sourceItem => sourceItem.id === items[index].id)
      if (!item) continue
      const route = item.category === 'print' ? (body.generate ? 'generate' : 'direct') : 'extract'
      if (pair) {
        if (index > 0) break
        const other = items[1] && sources.find(sourceItem => sourceItem.id === items[1].id)
        if (!other) continue
        const duplicate = item.intents.some(intent => intent.route === route && intent.side === 'front' && intent.partner_id === other.id && intent.count === (body.count || 0))
        if (!duplicate) {
          const intentId = generatedId()
          item.intents.unshift({id: intentId, route, count: body.count || 0, side: 'front', partner_id: other.id, confirmed_by: 'stub'})
          other.intents.unshift({id: intentId, route, count: body.count || 0, side: 'back', partner_id: item.id, confirmed_by: 'stub'})
          changed += 1
        }
        break
      }
      const duplicate = item.intents.some(intent => intent.route === route && intent.side === body.face_mode && intent.partner_id === null && intent.count === (body.count || 0))
      if (!duplicate) {
        item.intents.unshift({id: generatedId(), route, count: body.generate ? body.count : 0, side: body.face_mode, partner_id: null, confirmed_by: 'stub'})
        changed += 1
      }
    }
    return {ok: true, value: {changed}}
  }
  if (action === 'correct') return {ok: true, value: {changed: 0}}
  return {ok: true, value: null}
}

async function design(action, params) {
  const input = params || {}
  if (action === 'process') {
    calls.process.push(clone(input))
    await waitGate('process')
    if (config.processDelayMs) await delay(config.processDelayMs)
    const sourceItem = sources.find(item => item.id === input.source_id)
    const intent = sourceItem && sourceItem.intents.find(item => item.id === input.intent_id)
    if (!intent) return {ok: false, error: 'INVALID_INPUT'}
    const failTimes = Number((behavior.failFirst || {})[sourceItem.name] || 0)
    const attempted = failures.get(input.intent_id) || 0
    if (attempted < failTimes) {
      failures.set(input.intent_id, attempted + 1)
      if (behavior.failStatus) {
        return {ok: true, value: {status: behavior.failStatus, reasons: behavior.failReasons || ['missing_face']}}
      }
      return {ok: false, error: behavior.failError || 'UNAVAILABLE'}
    }
    if (behavior.processError) return {ok: false, error: behavior.processError}
    if (behavior.review) {
      return {ok: true, value: {status: 'review', reasons: behavior.failReasons || ['low_resolution']}}
    }
    let version = versions.get(input.intent_id)
    if (!version) {
      versionCount.n += 1
      const faceSides = intent.partner_id ? ['front', 'back'] : [intent.side]
      version = {
        id: generatedId(),
        design_id: generatedId(),
        source_id: input.source_id,
        version_no: versionCount.n,
        state: 'draft',
        face_mode: intent.partner_id ? 'pair' : intent.side,
        faces: faceSides.map(side => ({side, asset_id: generatedId(), reference_asset_id: generatedId(), quality: {issues: []}})),
        row_version: 1,
        origin: 'extracted',
        created_at: new Date().toISOString(),
        created_by: 'stub',
        intent_id: input.intent_id,
      }
      versions.set(input.intent_id, version)
    }
    return {ok: true, value: {status: 'saved', version: clone(version)}}
  }
  if (action === 'picture') {
    calls.picture.push(clone(input))
    if (behavior.pictureError) return {ok: false, error: behavior.pictureError}
    return {ok: true, value: pngData}
  }
  if (action === 'cancel') return {ok: true, value: {cancelled: false}}
  if (action === 'detail') return {ok: false, error: 'UNAVAILABLE'}
  if (action === 'list') return {ok: true, value: {items: []}}
  return {ok: false, error: 'INVALID_INPUT'}
}

const profile = {
  username: 'stub',
  runtime: {events: 'disabled', task: 'idle', progress: 0},
  permissions: ['listSources', 'createSource', 'confirmSources'],
  label: '本地',
  state: 'local',
  version: 'test',
}

contextBridge.exposeInMainWorld('pod', {
  connect: () => Promise.resolve({ok: true, value: clone(profile)}),
  login: () => Promise.resolve({ok: false, error: 'unavailable'}),
  register: () => Promise.resolve({ok: false, error: 'unavailable'}),
  logout: () => Promise.resolve({ok: true, value: null}),
  file: () => Promise.resolve({ok: true, value: null}),
  source: (action, params) => source(action, params),
  design: (action, params) => design(action, params),
  drop: () => Promise.resolve({ok: true, value: null}),
  steps: () => Promise.resolve({ok: true, value: {rows: [], more: false}}),
  subscribe: () => () => {},
  batches: () => Promise.resolve({ok: true, value: []}),
})
contextBridge.exposeInMainWorld('__TASK028__', {
  state: () => clone({sources, confirmCalls: calls.confirm, processCalls: calls.process, pictureCalls: calls.picture, detailCalls: calls.detail}),
  releaseConfirm: () => releaseGate('confirm'),
  releaseProcess: () => releaseGate('process'),
})
`

test('TASK-028 商品确认后立即提取：处理中、透明预览、失败重试、透明稿直通与裂变登记保持', {timeout: 120000}, async t => {
  assert.ok(existsSync(builtIndex), '请先执行 npm run build:workbench 生成 renderer/dist')
  const dir = await mkdtemp(join(tmpdir(), 'TASK-028-'))
  let app
  t.after(async () => {
    try { await app?.close() } finally { await rm(dir, {recursive: true, force: true, maxRetries: 6}) }
  })
  const userDir = join(dir, 'user')
  await mkdir(userDir, {recursive: true})
  const mainPath = join(dir, 'main.cjs')
  const preloadPath = join(dir, 'preload.cjs')
  await writeFile(mainPath, mainScript, 'utf8')
  await writeFile(preloadPath, preloadScript, 'utf8')
  const config = {
    manualGates: true,
    design: {failFirst: {'garment-fail.png': 1}},
    sources: [
      {id: '30000000-0000-4000-8000-000000000001', name: 'garment-ok.png', category: 'garment'},
      {id: '30000000-0000-4000-8000-000000000002', name: 'garment-fail.png', category: 'garment'},
      {id: '30000000-0000-4000-8000-000000000003', name: 'print.png', category: 'print'},
    ],
  }
  app = await _electron.launch({
    args: [mainPath, '--user-data-dir=' + userDir],
    env: {
      ...process.env,
      TASK028_TEMP: dir,
      TASK028_INDEX: builtIndex,
      TASK028_PRELOAD: preloadPath,
      TASK028_CONFIG: JSON.stringify(config),
    },
    timeout: 20000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const state = () => page.evaluate(() => window.__TASK028__.state())
  const releaseConfirm = () => page.evaluate(() => window.__TASK028__.releaseConfirm())
  const releaseProcess = () => page.evaluate(() => window.__TASK028__.releaseProcess())
  const click = name => page.getByRole('button', {name, exact: true}).click()
  const pick = name => page.getByLabel('选择 ' + name, {exact: true}).check()

  await page.getByRole('heading', {name: '待办'}).waitFor()
  await page.getByRole('link', {name: '选品中心'}).click()
  await page.getByText('garment-ok.png', {exact: true}).waitFor()
  assert.equal((await state()).processCalls.length, 0, '确认前不得调用本机提取')

  // AC01 / AC02：服装图确认 -> 登记 -> 处理中 -> 透明印花预览与结果信息。
  await pick('garment-ok.png')
  await click('确认处理')
  await page.getByRole('dialog').getByRole('button', {name: '确认并提取', exact: true}).click()
  await page.getByRole('button', {name: '登记中…', exact: true}).waitFor()
  await releaseConfirm()
  await page.locator('.extract-card[data-status="processing"]').waitFor({timeout: 5000})
  const processingText = await page.locator('.extract-card[data-status="processing"]').innerText()
  assert.match(processingText, /处理中/)
  // 切换选择时旧提取任务继续更新自己的结果，不得写到新选中的素材上。
  await pick('print.png')
  await page.locator('.actions').getByText('已选 1', {exact: true}).waitFor()
  assert.equal(await page.getByRole('button', {name: '本机提取中…', exact: true}).isDisabled(), true)
  await releaseProcess()
  await page.locator('.extract-card[data-status="success"]').waitFor({timeout: 10000})
  assert.equal(await page.getByLabel('选择 print.png', {exact: true}).isChecked(), true)
  await page.getByLabel('选择 print.png', {exact: true}).uncheck()
  const successCard = page.locator('.extract-card[data-status="success"]')
  const successText = await successCard.innerText()
  assert.match(successText, /透明印花已生成/)
  assert.match(successText, /v1/)
  assert.match(successText, /draft/)
  assert.match(successText, /版本 ID/)
  assert.match(successText, /处理意图/)
  const preview = successCard.locator('img').first()
  await preview.waitFor()
  assert.match(await preview.getAttribute('src') || '', /^data:image\/png;base64,/)
  assert.match(await preview.getAttribute('alt') || '', /透明印花预览/)
  await page.locator('.grid article').filter({hasText: 'garment-ok.png'}).getByText('提取成功').waitFor()
  let snapshot = await state()
  assert.equal(snapshot.confirmCalls.length, 1)
  assert.equal(snapshot.confirmCalls[0].face_mode, 'front')
  assert.equal(snapshot.confirmCalls[0].generate, false)
  assert.equal(snapshot.processCalls.length, 1)
  const okIntent = snapshot.sources.find(item => item.name === 'garment-ok.png').intents[0]
  assert.equal(okIntent.route, 'extract')
  assert.equal(snapshot.processCalls[0].intent_id, okIntent.id)
  assert.equal(snapshot.processCalls[0].source_id, '30000000-0000-4000-8000-000000000001')
  assert.ok(snapshot.pictureCalls.length >= 1)

  // AC03：首次提取失败 -> 明确失败与脱敏错误 -> 重试同一意图成功。
  await pick('garment-fail.png')
  await click('确认处理')
  await page.getByRole('dialog').getByRole('button', {name: '确认并提取', exact: true}).click()
  await page.getByRole('button', {name: '登记中…', exact: true}).waitFor()
  await releaseConfirm()
  await page.locator('.extract-card[data-status="processing"]').waitFor({timeout: 5000})
  await releaseProcess()
  await page.locator('.extract-card[data-status="failed"]').waitFor({timeout: 10000})
  const failedCard = page.locator('.extract-card[data-status="failed"]')
  const failedText = await failedCard.innerText()
  assert.match(failedText, /提取失败/)
  assert.match(failedText, /暂不可用|处理失败/)
  assert.doesNotMatch(failedText, /TAPAMS-|tapams-design|C:\\|signature=/)
  await failedCard.getByRole('button', {name: '重试提取', exact: true}).waitFor()
  snapshot = await state()
  assert.equal(snapshot.confirmCalls.length, 2)
  assert.equal(snapshot.processCalls.length, 2)
  const failIntent = snapshot.sources.find(item => item.name === 'garment-fail.png').intents[0]
  assert.equal(snapshot.processCalls[1].intent_id, failIntent.id)
  await failedCard.getByRole('button', {name: '重试提取', exact: true}).click()
  await page.locator('.extract-card[data-status="processing"]').waitFor({timeout: 5000})
  await releaseProcess()
  await page.waitForFunction(() => document.querySelectorAll('.extract-card[data-status="success"]').length === 2)
  snapshot = await state()
  assert.equal(snapshot.confirmCalls.length, 2, '重试不得重复登记处理意图')
  assert.equal(snapshot.processCalls.length, 3)
  assert.equal(snapshot.processCalls[2].intent_id, failIntent.id, '重试必须复用同一处理意图')
  assert.equal(snapshot.processCalls[2].source_id, snapshot.processCalls[1].source_id)
  await page.locator('.grid article').filter({hasText: 'garment-fail.png'}).getByText('提取成功').waitFor()
  assert.equal(await page.locator('.extract-card[data-status="success"] img').count(), 2)

  // AC04：透明印花保持直通登记，不调用本机提取。
  await pick('print.png')
  await click('确认处理')
  await page.getByRole('dialog').getByText(/透明印花保持直通/).waitFor()
  await page.getByRole('dialog').getByRole('button', {name: '确认登记', exact: true}).click()
  await page.getByRole('button', {name: '登记中…', exact: true}).waitFor()
  await releaseConfirm()
  await page.getByText(/透明印花保持直通/).first().waitFor()
  await page.locator('.grid article').filter({hasText: 'print.png'}).getByText('待终审').waitFor()
  snapshot = await state()
  assert.equal(snapshot.confirmCalls.length, 3)
  assert.equal(snapshot.processCalls.length, 3, '透明印花不得触发抠图/提取调用')
  assert.equal(snapshot.confirmCalls[2].generate, false)
  assert.equal(snapshot.sources.find(item => item.name === 'print.png').intents[0].route, 'direct')

  // R05：生成裂变开关保留原数量校验和登记语义，不调用本机提取或第三方 AI。
  await pick('print.png')
  await click('确认处理')
  await page.getByLabel('登记 AI 裂变意图').check()
  const countInput = page.getByRole('dialog').locator('input[type=number]')
  await countInput.fill('4')
  assert.equal(await page.getByRole('dialog').getByRole('button', {name: '确认登记', exact: true}).isDisabled(), true)
  await countInput.fill('5')
  await page.getByRole('dialog').getByRole('button', {name: '确认登记', exact: true}).click()
  await page.getByRole('button', {name: '登记中…', exact: true}).waitFor()
  await releaseConfirm()
  await page.locator('.grid article').filter({hasText: 'print.png'}).getByText('待裂变').waitFor()
  snapshot = await state()
  assert.equal(snapshot.confirmCalls.length, 4)
  assert.equal(snapshot.processCalls.length, 3, '裂变登记不得调用本机提取')
  assert.equal(snapshot.confirmCalls[3].generate, true)
  assert.equal(snapshot.confirmCalls[3].count, 5)
  assert.equal(snapshot.sources.find(item => item.name === 'print.png').intents[0].route, 'generate')
})
