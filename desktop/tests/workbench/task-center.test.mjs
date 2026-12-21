import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import * as taskCenter from '../../renderer/task-center.ts'

const rendererDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../renderer')
const PNG_FRONT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BACK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII='
const NOW = '2026-12-21T12:00:00.000Z'

function readRenderer(name) {
  return readFileSync(join(rendererDir, name), 'utf8')
}

function batch(id, state, overrides = {}) {
  return {
    id,
    kind: overrides.kind ?? 'upload',
    state,
    created_at: overrides.created_at ?? '2026-12-21T10:00:00.000Z',
    counts: {
      total: 4,
      succeeded: 1,
      pending: 2,
      cancelled: 0,
      failed: 1,
      uncertain: 0,
      ...overrides.counts,
    },
  }
}

function version(overrides = {}) {
  return {
    id: 'ver-1',
    design_id: 'design-1',
    source_id: 'src-1',
    version_no: 1,
    state: 'draft',
    face_mode: 'front',
    faces: [{side: 'front', asset_id: 'asset-1'}],
    intent_id: 'intent-1',
    ...overrides,
  }
}

function sourceDetail(id, name, intents) {
  return {id, name, intents}
}

function extractionRuntime(options = {}) {
  const calls = {detail: [], process: [], picture: []}
  return {
    calls,
    runtime: {
      now: options.now ?? (() => NOW),
      source: async (action, params) => {
        if (action !== 'detail') return {ok: false, error: 'UNEXPECTED'}
        calls.detail.push(params.id)
        if (options.detail) {
          const special = options.detail(params, calls.detail.length)
          if (special !== undefined) return special
        }
        const hit = options.sources?.[params.id]
        return hit ? {ok: true, value: structuredClone(hit)} : {ok: false, error: 'not_found'}
      },
      design: async (action, params) => {
        if (action === 'process') {
          calls.process.push({...params})
          if (options.process) return options.process(params, calls.process.length)
          return {ok: true, value: {status: 'saved', version: options.version ?? version()}}
        }
        if (action === 'picture') {
          calls.picture.push({...params})
          if (options.picture) return options.picture(params, calls.picture.length)
          return {ok: true, value: params.side === 'back' ? PNG_BACK : PNG_FRONT}
        }
        return {ok: false, error: 'UNEXPECTED'}
      },
    },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return {promise, resolve, reject}
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

async function waitFor(predicate, label, tries = 400) {
  for (let index = 0; index < tries; index += 1) {
    if (predicate()) return
    await flush()
  }
  throw new Error(`等待超时：${label}`)
}

function memoryStorage() {
  const data = new Map()
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
  }
}

test('AC01 服务端批次转换为统一任务行并展示类型、时间、状态、进度、计数和动作', () => {
  const batches = [
    batch('b-created', 'created', {kind: 'upload', created_at: '2026-12-21T09:00:00.000Z', counts: {total: 4, succeeded: 1, pending: 2, failed: 1, cancelled: 0, uncertain: 0}}),
    batch('b-running', 'running', {kind: 'compose', created_at: '2026-12-21T10:00:00.000Z', counts: {total: 4, succeeded: 2, pending: 2, failed: 0, cancelled: 0, uncertain: 0}}),
    batch('b-done', 'succeeded', {kind: 'publish', created_at: '2026-12-21T11:00:00.000Z', counts: {total: 3, succeeded: 3, pending: 0, failed: 0, cancelled: 0, uncertain: 0}}),
    batch('b-partial', 'partial_failed', {kind: 'publish', created_at: '2026-12-21T08:00:00.000Z', counts: {total: 2, succeeded: 1, pending: 0, failed: 1, cancelled: 0, uncertain: 0}}),
    batch('b-empty', 'running', {kind: 'extract', created_at: '2026-12-21T07:00:00.000Z', counts: {total: 0, succeeded: 0, pending: 0, failed: 0, cancelled: 0, uncertain: 0}}),
    batch('b-unknown', 'archived', {kind: 'archive', created_at: '2026-12-21T06:00:00.000Z', counts: {total: 1, succeeded: 0, pending: 1, failed: 0, cancelled: 0, uncertain: 0}}),
    batch('b-created', 'succeeded', {kind: 'upload', created_at: '2026-12-21T09:00:00.000Z', counts: {total: 4, succeeded: 4, pending: 0, failed: 0, cancelled: 0, uncertain: 0}}),
  ]
  const rows = taskCenter.buildTaskRows(batches, [])
  assert.equal(rows.length, 6, '重复批次 ID 只保留一行')

  const created = rows.find(row => row.id === 'b-created')
  assert.equal(created.kind, 'upload')
  assert.equal(created.label, '文件上传')
  assert.equal(created.source, 'server')
  assert.equal(created.status, 'succeeded', '同一 ID 后到快照覆盖旧状态')
  assert.equal(created.progress, 100)
  assert.deepEqual(created.counts, {total: 4, succeeded: 4, pending: 0, failed: 0, cancelled: 0, uncertain: 0})
  assert.equal(created.created_at, '2026-12-21T09:00:00.000Z')
  assert.deepEqual(created.actions, ['steps'])
  assert.equal(created.retryable, false)

  const running = rows.find(row => row.id === 'b-running')
  assert.equal(running.status, 'running')
  assert.equal(running.progress, 50)

  const partial = rows.find(row => row.id === 'b-partial')
  assert.equal(partial.status, 'partial_failed')
  assert.equal(partial.progress, 100)
  assert.equal(partial.counts.failed, 1)

  const empty = rows.find(row => row.id === 'b-empty')
  assert.equal(empty.progress, null, '总数为 0 时不伪造精确百分比')

  const unknown = rows.find(row => row.id === 'b-unknown')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.raw_status, 'archived')
  assert.equal(unknown.label, '编号归档')

  assert.equal(taskCenter.batchProgress({state: 'succeeded', counts: {total: 0, succeeded: 0, pending: 0, failed: 0, cancelled: 0, uncertain: 0}}), null)
  assert.equal(taskCenter.batchProgress({state: 'succeeded', counts: {total: 3, succeeded: 1, pending: 2, failed: 0, cancelled: 0, uncertain: 0}}), 100)
  assert.equal(taskCenter.batchProgress({state: 'running', counts: {total: 2, succeeded: 5, pending: 0, failed: 2, cancelled: 0, uncertain: 0}}), 100)
  assert.deepEqual(rows.map(row => row.id), ['b-done', 'b-running', 'b-created', 'b-partial', 'b-empty', 'b-unknown'], '默认按最近更新/创建时间倒序')
})

test('AC01 本地任务行汇总失败脱敏、重试动作且不含预览数据', () => {
  const local = {
    key: 'local-demo-1',
    intent_id: 'intent-secret',
    source_id: 'src-1',
    source_ids: ['src-1'],
    source_names: ['蓝色T恤'],
    mode: 'front',
    status: 'failed',
    attempts: 2,
    error: '读取 C:\\Users\\alice\\AppData\\Local\\tmp\\a.png 失败 https://bucket.example/a.png?X-Amz-Signature=deadbeef123 token=abc123 Bearer eyJhbGciOi',
    reasons: [],
    created_at: '2026-12-21T12:00:00.000Z',
    updated_at: '2026-12-21T12:05:00.000Z',
  }
  const rows = taskCenter.buildTaskRows([], [local, {...local, key: 'local-demo-1', status: 'success'}])
  assert.equal(rows.length, 1, '本地任务按稳定 key 去重')
  const row = rows[0]
  assert.equal(row.source, 'local')
  assert.equal(row.kind, 'extract')
  assert.equal(row.label, '印花提取')
  assert.equal(row.subject, '蓝色T恤')
  assert.equal(row.status, 'succeeded')
  assert.equal(row.mode, 'front')
  assert.deepEqual(row.actions, ['details'])
  assert.equal(row.retryable, false)

  const failedRow = taskCenter.buildTaskRows([], [local])[0]
  assert.equal(failedRow.status, 'failed')
  assert.equal(failedRow.progress, null)
  assert.deepEqual(failedRow.counts, {total: 1, succeeded: 0, pending: 0, cancelled: 0, failed: 1, uncertain: 0})
  assert.deepEqual(failedRow.actions, ['retry', 'details'])
  assert.equal(failedRow.retryable, true)
  assert.match(failedRow.error, /本地路径已隐藏/)
  assert.match(failedRow.error, /链接已隐藏/)
  assert.match(failedRow.error, /凭据已隐藏/)
  for (const leak of ['C:\\Users', 'alice', 'a.png', 'https://', 'X-Amz-Signature', 'deadbeef123', 'abc123', 'eyJhbGciOi']) {
    assert.ok(!failedRow.error.includes(leak), `错误文本不得泄漏 ${leak}`)
  }
  const serialized = JSON.stringify(failedRow)
  assert.ok(!serialized.includes('previews'))
  assert.ok(!serialized.includes('base64'))
  assert.ok(!serialized.includes('data:image'))
})

test('R06/AC01 状态、类型筛选与排序不修改原任务数组', () => {
  const rows = [
    {...taskCenter.buildTaskRows([batch('b-old', 'running', {kind: 'upload', created_at: '2026-12-20T10:00:00.000Z', counts: {total: 4, succeeded: 1, pending: 3, failed: 0, cancelled: 0, uncertain: 0}})], [])[0], key: 'server:b-old', id: 'b-old'},
    {...taskCenter.buildTaskRows([batch('b-new', 'failed', {kind: 'publish', created_at: '2026-12-21T10:00:00.000Z', counts: {total: 2, succeeded: 1, pending: 0, failed: 1, cancelled: 0, uncertain: 0}})], [])[0], key: 'server:b-new', id: 'b-new'},
    {
      key: 'local:local-demo',
      id: 'local-demo',
      source: 'local',
      kind: 'extract',
      label: '印花提取',
      subject: '衬衫',
      status: 'failed',
      raw_status: 'failed',
      progress: null,
      counts: {total: 1, succeeded: 0, pending: 0, cancelled: 0, failed: 1, uncertain: 0},
      created_at: '2026-12-21T11:00:00.000Z',
      updated_at: '2026-12-21T11:00:00.000Z',
      actions: ['retry', 'details'],
      retryable: true,
    },
    {
      key: 'local:local-done',
      id: 'local-done',
      source: 'local',
      kind: 'extract',
      label: '印花提取',
      subject: '外套',
      status: 'succeeded',
      raw_status: 'success',
      progress: null,
      counts: {total: 1, succeeded: 1, pending: 0, cancelled: 0, failed: 0, uncertain: 0},
      created_at: '2026-12-21T09:00:00.000Z',
      updated_at: '2026-12-21T09:00:00.000Z',
      actions: ['details'],
      retryable: false,
    },
  ]
  const snapshot = JSON.stringify(rows)
  assert.deepEqual(
    taskCenter.filterAndSortTaskRows(rows, {status: 'attention', kind: 'all', sort: 'recent'}).map(row => row.id),
    ['local-demo', 'b-new'],
  )
  assert.deepEqual(
    taskCenter.filterAndSortTaskRows(rows, {status: 'all', kind: 'extract', sort: 'oldest'}).map(row => row.id),
    ['local-done', 'local-demo'],
  )
  assert.deepEqual(
    taskCenter.filterAndSortTaskRows(rows, {status: 'all', kind: 'upload', sort: 'recent'}).map(row => row.id),
    ['b-old'],
  )
  assert.deepEqual(
    taskCenter.filterAndSortTaskRows(rows, {status: 'all', kind: 'all', sort: 'progress'}).map(row => row.id),
    ['b-new', 'b-old', 'local-demo', 'local-done'],
    '进度排序按进度倒序，无可靠进度的本机任务排在已知进度之后，同进度按最近更新',
  )
  assert.equal(JSON.stringify(rows), snapshot, '筛选/排序不修改原数组或任务行')
  assert.deepEqual(taskCenter.listTaskKinds(rows).map(item => item.kind), ['publish', 'upload', 'extract'].sort((a, b) => taskCenter.taskKindLabel(a).localeCompare(taskCenter.taskKindLabel(b), 'zh-CN')))
})

test('AC02 快照合并去重、覆盖同 ID 状态并保留快照未返回的既有批次', () => {
  const current = [
    batch('a', 'created', {counts: {total: 3, succeeded: 0, pending: 3, failed: 0, cancelled: 0, uncertain: 0}}),
    batch('b', 'running', {counts: {total: 2, succeeded: 1, pending: 1, failed: 0, cancelled: 0, uncertain: 0}}),
  ]
  const updatedA = batch('a', 'running', {counts: {total: 3, succeeded: 2, pending: 1, failed: 0, cancelled: 0, uncertain: 0}})
  const addedC = batch('c', 'succeeded', {counts: {total: 1, succeeded: 1, pending: 0, failed: 0, cancelled: 0, uncertain: 0}})
  const incremental = taskCenter.mergeBatchSnapshot(current, [updatedA, addedC])
  assert.deepEqual(incremental.map(item => item.id), ['a', 'b', 'c'], 'SSE/增量快照不产生重复行，不丢已有批次')
  assert.equal(incremental.find(item => item.id === 'a').state, 'running')
  assert.equal(incremental.find(item => item.id === 'a').counts.succeeded, 2)

  const reconnectSnapshot = [
    batch('a', 'succeeded', {counts: {total: 3, succeeded: 3, pending: 0, failed: 0, cancelled: 0, uncertain: 0}}),
    batch('b', 'failed', {counts: {total: 2, succeeded: 1, pending: 0, failed: 1, cancelled: 0, uncertain: 0}}),
    batch('c', 'succeeded', {counts: {total: 1, succeeded: 1, pending: 0, failed: 0, cancelled: 0, uncertain: 0}}),
    addedC,
  ]
  const recovered = taskCenter.mergeBatchSnapshot(incremental, reconnectSnapshot)
  assert.deepEqual(recovered.map(item => item.id), ['a', 'b', 'c'], '断线恢复补查快照后同一任务只有一行')
  assert.equal(recovered.find(item => item.id === 'a').state, 'succeeded')
  assert.equal(recovered.find(item => item.id === 'b').state, 'failed')
  const rows = taskCenter.buildTaskRows(recovered, [])
  assert.equal(rows.filter(row => row.id === 'a').length, 1)
  assert.equal(rows.find(row => row.id === 'a').status, 'succeeded')

  const appSource = readRenderer('App.vue')
  assert.match(appSource, /window\.pod\.subscribe\(\(\{state,expired,snapshot\}\) => \{/)
  assert.match(appSource, /if \(snapshot\) void sync\(true\)/)
  assert.match(appSource, /window\.pod\.batches\(\)/)
  assert.match(appSource, /mergeBatchSnapshot\(batches\.value, result\.value\)/)
  assert.match(appSource, /:connection="station\.runtime\.events"/)
  assert.ok(!appSource.includes('setInterval'), '不新增独立高频轮询')
})

test('AC06 视图筛选偏好持久化并在损坏/不可用存储时安全回退', () => {
  assert.deepEqual(taskCenter.loadTaskCenterView(memoryStorage()), {status: 'all', kind: 'all', sort: 'recent'})
  const storage = memoryStorage()
  taskCenter.saveTaskCenterView({status: 'failed', kind: 'extract', sort: 'oldest'}, storage)
  assert.ok(storage.data.has('tapams.task-center.view.v1'))
  assert.deepEqual(taskCenter.loadTaskCenterView(storage), {status: 'failed', kind: 'extract', sort: 'oldest'})

  storage.data.set('tapams.task-center.view.v1', '{broken json')
  assert.deepEqual(taskCenter.loadTaskCenterView(storage), {status: 'all', kind: 'all', sort: 'recent'})

  storage.data.set('tapams.task-center.view.v1', JSON.stringify({status: 'bogus', kind: '', sort: 'random'}))
  assert.deepEqual(taskCenter.loadTaskCenterView(storage), {status: 'all', kind: 'all', sort: 'recent'})

  const throwing = {
    getItem() {
      throw new Error('blocked')
    },
    setItem() {
      throw new Error('quota')
    },
  }
  assert.deepEqual(taskCenter.loadTaskCenterView(throwing), {status: 'all', kind: 'all', sort: 'recent'})
  assert.doesNotThrow(() => taskCenter.saveTaskCenterView({status: 'attention', kind: 'all', sort: 'progress'}, throwing))
  assert.deepEqual(taskCenter.loadTaskCenterView(null), {status: 'all', kind: 'all', sort: 'recent'})
})

test('AC06 错误文本脱敏覆盖 Windows/Unix/UNC 路径、URL 签名与凭据', () => {
  const input = [
    '导出失败 C:\\Users\\alice\\AppData\\Local\\Temp\\preview.png',
    '/home/alice/private/source.png',
    '\\\\fileserver\\share\\客户\\a.png',
    '请求 https://bucket.example.com/a.png?X-Amz-Signature=abc&token=def 失败',
    'token=abc123 api_key: sk-live-xyz Authorization: Bearer eyJsecret',
    '访问 /api/export?signature=sig123&password=pw456',
  ].join(' | ')
  const output = taskCenter.sanitizeTaskError(input)
  for (const leak of ['C:\\Users', 'alice', 'preview.png', '/home/alice', 'fileserver', 'https://', 'bucket.example', 'abc123', 'sk-live-xyz', 'eyJsecret', 'sig123', 'pw456']) {
    assert.ok(!output.includes(leak), `脱敏结果不得包含 ${leak}：${output}`)
  }
  assert.match(output, /本地路径已隐藏/)
  assert.match(output, /路径已隐藏/)
  assert.match(output, /网络路径已隐藏/)
  assert.match(output, /链接已隐藏/)
  assert.match(output, /凭据已隐藏/)

  assert.equal(taskCenter.sanitizeTaskError(undefined), '')
  assert.equal(taskCenter.sanitizeTaskError('   '), '')
  assert.equal(taskCenter.sanitizeTaskError('正常错误：请重试'), '正常错误：请重试')
  assert.equal(taskCenter.sanitizeTaskError('x'.repeat(500)).length, 300)
})

test('AC03 单面本机提取任务经历登记中→处理中→成功，事件与预览分离', async () => {
  taskCenter.clearLocalExtractionSession()
  const gate = deferred()
  const {calls, runtime} = extractionRuntime({
    sources: {
      'src-1': sourceDetail('src-1', '蓝色T恤', [{id: 'intent-1', route: 'extract', side: 'front', partner_id: null}]),
    },
    process: () => gate.promise,
  })
  const seen = []
  const unsubscribe = taskCenter.subscribeLocalExtractionTasks(tasks => {
    seen.push(tasks.map(task => `${task.key}:${task.status}`))
  })
  try {
    assert.deepEqual(taskCenter.getLocalExtractionTasks(), [])
    const created = taskCenter.startLocalExtractionTasks([{id: 'src-1', name: '蓝色T恤'}], 'front', runtime)
    assert.equal(created.length, 1)
    assert.equal(created[0].status, 'registering')
    assert.equal(created[0].attempts, 0)
    const key = created[0].key

    await waitFor(() => calls.process.length === 1, '进入设计处理阶段')
    const processing = taskCenter.getLocalExtractionTasks()
    assert.equal(processing.length, 1)
    assert.equal(processing[0].key, key)
    assert.equal(processing[0].status, 'processing')
    assert.equal(processing[0].intent_id, 'intent-1')
    assert.equal(processing[0].source_id, 'src-1')
    assert.deepEqual(processing[0].source_names, ['蓝色T恤'])
    const runningRow = taskCenter.buildTaskRows([], processing)[0]
    assert.equal(runningRow.status, 'running')
    assert.equal(runningRow.progress, null, '无可靠进度时不伪造百分比')
    assert.deepEqual(runningRow.counts, {total: 1, succeeded: 0, pending: 1, cancelled: 0, failed: 0, uncertain: 0})
    assert.equal(taskCenter.getLocalExtractionPreviews(key).length, 0)

    gate.resolve({ok: true, value: {status: 'saved', version: version()}})
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'success', '提取成功')
    const done = taskCenter.getLocalExtractionTasks()[0]
    assert.equal(done.key, key)
    assert.equal(done.attempts, 1)
    assert.equal(done.error, '')
    assert.equal(done.version.id, 'ver-1')
    assert.equal(done.version.version_no, 1)
    assert.equal(done.version.state, 'draft')
    assert.deepEqual(done.version.faces, [{side: 'front', asset_id: 'asset-1'}])
    assert.equal(calls.process[0].intent_id, 'intent-1')
    assert.equal(calls.process[0].source_id, 'src-1')
    assert.equal(calls.picture.length, 1)
    assert.deepEqual(calls.picture[0], {id: 'ver-1', side: 'front', kind: 'art', large: true})

    const previews = taskCenter.getLocalExtractionPreviews(key)
    assert.deepEqual(previews, [{side: 'front', data: PNG_FRONT}])
    assert.ok(JSON.stringify(taskCenter.getLocalExtractionTasks()).indexOf('data:image') < 0, '任务状态不含图片预览数据')
    const row = taskCenter.buildTaskRows([], taskCenter.getLocalExtractionTasks())[0]
    assert.equal(row.source, 'local')
    assert.equal(row.status, 'succeeded')
    assert.equal(row.subject, '蓝色T恤')
    assert.equal(row.version.id, 'ver-1')
    assert.equal(row.error, undefined)
    assert.ok(!JSON.stringify(row).includes('data:image'))
    assert.ok(!JSON.stringify(row).includes('base64'))
    assert.equal(row.actions.includes('retry'), false)

    const statuses = seen.map(item => item[0]).filter(Boolean)
    assert.equal(statuses.at(0), `${key}:registering`)
    assert.ok(statuses.includes(`${key}:processing`))
    assert.equal(statuses.at(-1), `${key}:success`)

    const inbox = readRenderer('InboxPage.vue')
    const app = readRenderer('App.vue')
    assert.match(inbox, /defineProps<\{[\s\S]*localTasks:LocalExtractionTask\[\]/)
    assert.match(inbox, /local:.*本机|taskSourceLabel/)
    assert.match(inbox, /印花提取|taskKindLabel/)
    assert.match(inbox, /progress class="indeterminate"/)
    assert.match(inbox, /当前筛选条件下暂无任务|暂无任务/)
    assert.match(app, /subscribeLocalExtractionTasks\(tasks => \{ localTasks\.value = tasks \}\)/)
    assert.match(app, /clearLocalExtractionSession\(\)/)
    assert.match(readRenderer('SourcingPage.vue'), /startLocalExtractionTasks\(garmentInputs,mode\.value,extractionRuntime\(\)\)/)
  } finally {
    unsubscribe()
    taskCenter.clearLocalExtractionSession()
  }
})

test('AC03 正背配对提取生成一条任务行、复用同一意图并分别缓存正背预览', async () => {
  taskCenter.clearLocalExtractionSession()
  const {calls, runtime} = extractionRuntime({
    sources: {
      'src-front': sourceDetail('src-front', '正面图', [{id: 'intent-pair', route: 'extract', side: 'front', partner_id: 'src-back'}]),
      'src-back': sourceDetail('src-back', '背面图', [{id: 'intent-pair', route: 'extract', side: 'back', partner_id: 'src-front'}]),
    },
    version: version({id: 'ver-pair', version_no: 1, state: 'draft', face_mode: 'pair', faces: [{side: 'front'}, {side: 'back'}]}),
  })
  try {
    const created = taskCenter.startLocalExtractionTasks(
      [{id: 'src-front', name: '正面图'}, {id: 'src-back', name: '背面图'}],
      'pair',
      runtime,
    )
    assert.equal(created.length, 1)
    assert.equal(created[0].mode, 'pair')
    const key = created[0].key
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'success', '配对提取成功')
    const task = taskCenter.getLocalExtractionTasks()[0]
    assert.equal(task.intent_id, 'intent-pair')
    assert.equal(task.source_id, 'src-front')
    assert.deepEqual(task.source_ids, ['src-front', 'src-back'])
    assert.deepEqual(task.source_names, ['正面图', '背面图'])
    assert.equal(calls.process.length, 1)
    assert.deepEqual(calls.process[0], {source_id: 'src-front', intent_id: 'intent-pair'})
    assert.deepEqual(calls.picture.map(item => item.side), ['front', 'back'])
    assert.deepEqual(taskCenter.getLocalExtractionPreviews(key), [
      {side: 'front', data: PNG_FRONT},
      {side: 'back', data: PNG_BACK},
    ])
    const rows = taskCenter.buildTaskRows([], taskCenter.getLocalExtractionTasks())
    assert.equal(rows.length, 1)
    assert.equal(rows[0].subject, '正面图 + 背面图')
    assert.equal(rows[0].counts.succeeded, 1)
    assert.ok(!JSON.stringify(rows).includes('data:image'))
  } finally {
    taskCenter.clearLocalExtractionSession()
  }
})

test('AC04 提取失败显示脱敏错误，任务中心重试复用同一意图、防重复点击且不新增任务行', async () => {
  taskCenter.clearLocalExtractionSession()
  const retryGate = deferred()
  let phase = 'fail'
  const {calls, runtime} = extractionRuntime({
    sources: {
      'src-1': sourceDetail('src-1', '白色卫衣', [{id: 'intent-1', route: 'extract', side: 'front', partner_id: null}]),
    },
    process: async () => {
      if (phase === 'fail') return {ok: false, error: 'UNAVAILABLE'}
      return retryGate.promise
    },
  })
  const seen = []
  const unsubscribe = taskCenter.subscribeLocalExtractionTasks(tasks => {
    if (tasks[0]) seen.push(tasks[0].status)
  })
  try {
    const key = taskCenter.startLocalExtractionTasks([{id: 'src-1', name: '白色卫衣'}], 'front', runtime)[0].key
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'failed', '首次提取失败')
    const failed = taskCenter.getLocalExtractionTasks()[0]
    assert.equal(failed.intent_id, 'intent-1')
    assert.equal(failed.attempts, 1)
    assert.match(failed.error, /暂不可用|处理失败/)
    assert.match(failed.error, /重试提取/)
    assert.ok(!failed.error.includes('src-1\\') && !failed.error.includes('C:\\'))
    const failedRow = taskCenter.buildTaskRows([], [failed])[0]
    assert.equal(failedRow.retryable, true)
    assert.deepEqual(failedRow.actions, ['retry', 'details'])
    assert.equal(calls.detail.length, 1)
    assert.equal(calls.process.length, 1)

    phase = 'retry'
    assert.equal(taskCenter.retryLocalExtraction(key, runtime), true)
    const afterClick = taskCenter.getLocalExtractionTasks()
    assert.equal(afterClick.length, 1, '重试不新增任务行')
    assert.equal(afterClick[0].key, key)
    assert.equal(afterClick[0].status, 'processing')
    assert.equal(calls.process.length, 2, '首次重试只发起一次处理')
    assert.equal(taskCenter.retryLocalExtraction(key, runtime), false, '处理中重复点击被拦截')
    assert.equal(calls.process.length, 2, '重复点击不重复发起处理')

    retryGate.resolve({ok: true, value: {status: 'saved', version: version()}})
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'success', '重试提取成功')

    const done = taskCenter.getLocalExtractionTasks()
    assert.equal(done.length, 1)
    assert.equal(done[0].key, key)
    assert.equal(done[0].attempts, 2)
    assert.equal(done[0].error, '')
    assert.equal(done[0].version.id, 'ver-1')
    assert.equal(calls.detail.length, 1, '重试复用已登记意图，不重新读取/登记处理意图')
    assert.equal(calls.process.length, 2)
    assert.deepEqual(calls.process[0], calls.process[1], '重试复用同一 source/intent')
    assert.equal(calls.process[0].intent_id, 'intent-1')
    assert.deepEqual(taskCenter.getLocalExtractionPreviews(key), [{side: 'front', data: PNG_FRONT}])
    const rows = taskCenter.buildTaskRows([], done)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'succeeded')
    assert.equal(rows[0].counts.failed, 0)
    assert.equal(rows[0].counts.succeeded, 1)
    assert.equal(rows[0].retryable, false)

    const retrySequence = seen.slice(seen.lastIndexOf('failed'))
    assert.deepEqual(retrySequence, ['failed', 'processing', 'processing', 'success'], '重试不再回到登记阶段')

    const inbox = readRenderer('InboxPage.vue')
    assert.match(inbox, /@click="retryTask\(row\)"/)
    assert.match(inbox, /retryLocalExtraction\(row\.id\)/)
    assert.match(inbox, /重试提取/)
    assert.match(inbox, /sanitizeTaskError/)
  } finally {
    unsubscribe()
    taskCenter.clearLocalExtractionSession()
  }
})

test('AC04 失败后进入审核分支展示脱敏原因，重试可恢复并可拦截已完成任务重试', async () => {
  taskCenter.clearLocalExtractionSession()
  let phase = 'review'
  const {calls, runtime} = extractionRuntime({
    sources: {
      'src-2': sourceDetail('src-2', '条纹衬衫', [{id: 'intent-2', route: 'extract', side: 'back', partner_id: null}]),
    },
    process: async () => {
      if (phase === 'review') return {ok: true, value: {status: 'review', reasons: ['low_resolution', 'needs_review']}}
      return {ok: true, value: {status: 'saved', version: version({id: 'ver-2'})}}
    },
  })
  try {
    const key = taskCenter.startLocalExtractionTasks([{id: 'src-2', name: '条纹衬衫'}], 'back', runtime)[0].key
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'failed', '审核未通过')
    const failed = taskCenter.getLocalExtractionTasks()[0]
    assert.match(failed.error, /图片分辨率不足/)
    assert.match(failed.error, /需要人工复核/)
    assert.equal(failed.reasons.length, 0, '失败后不残留旧原因列表到任务事件')
    assert.equal(calls.process[0].intent_id, 'intent-2')

    phase = 'saved'
    assert.equal(taskCenter.retryLocalExtraction(key, runtime), true)
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'success', '重试成功')
    assert.equal(taskCenter.retryLocalExtraction(key, runtime), false, '已成功任务不能再次重试')
    assert.equal(calls.process.length, 2)
    assert.equal(taskCenter.getLocalExtractionTasks().length, 1)
    assert.equal(calls.detail.length, 1)
  } finally {
    taskCenter.clearLocalExtractionSession()
  }
})

test('AC06 退出/换会话后旧异步请求结果失效，不覆盖新会话任务', async () => {
  taskCenter.clearLocalExtractionSession()
  const staleGate = deferred()
  const staleKeyHolder = {}
  const stale = extractionRuntime({
    sources: {
      'src-old': sourceDetail('src-old', '旧会话素材', [{id: 'intent-old', route: 'extract', side: 'front', partner_id: null}]),
    },
    process: () => staleGate.promise,
  })
  const seen = []
  const unsubscribe = taskCenter.subscribeLocalExtractionTasks(tasks => {
    seen.push(tasks.map(task => task.key))
  })
  try {
    staleKeyHolder.key = taskCenter.startLocalExtractionTasks([{id: 'src-old', name: '旧会话素材'}], 'front', stale.runtime)[0].key
    await waitFor(() => stale.calls.process.length === 1, '旧会话进入处理中')
    taskCenter.clearLocalExtractionSession()
    assert.deepEqual(taskCenter.getLocalExtractionTasks(), [])
    assert.equal(taskCenter.getLocalExtractionPreviews(staleKeyHolder.key).length, 0)
    const notifiedAfterClear = seen.length

    const fresh = extractionRuntime({
      sources: {
        'src-new': sourceDetail('src-new', '新会话素材', [{id: 'intent-new', route: 'extract', side: 'front', partner_id: null}]),
      },
      version: version({id: 'ver-new', intent_id: 'intent-new'}),
    })
    const freshKey = taskCenter.startLocalExtractionTasks([{id: 'src-new', name: '新会话素材'}], 'front', fresh.runtime)[0].key
    await waitFor(() => taskCenter.getLocalExtractionTasks()[0]?.status === 'success', '新会话任务成功')

    staleGate.resolve({ok: true, value: {status: 'saved', version: version({id: 'ver-old', intent_id: 'intent-old'})}})
    for (let index = 0; index < 6; index += 1) await flush()
    const tasks = taskCenter.getLocalExtractionTasks()
    assert.equal(tasks.length, 1, '旧请求返回后不写入已清空的会话任务')
    assert.equal(tasks[0].key, freshKey)
    assert.equal(tasks[0].status, 'success')
    assert.equal(tasks[0].version.id, 'ver-new')
    assert.equal(taskCenter.getLocalExtractionPreviews(staleKeyHolder.key).length, 0)
    assert.deepEqual(taskCenter.getLocalExtractionPreviews(freshKey), [{side: 'front', data: PNG_FRONT}])
    assert.ok(seen.length > notifiedAfterClear, '清空会话后持续发布新会话任务事件')
    assert.ok(seen.slice(notifiedAfterClear).every(items => !items.includes(staleKeyHolder.key)), '旧异步请求返回后不再发布任务事件')
  } finally {
    unsubscribe()
    taskCenter.clearLocalExtractionSession()
  }
})

test('AC05 任务中心步骤读取、失败提示重试与错误脱敏约定', () => {
  const inbox = readRenderer('InboxPage.vue')
  assert.match(inbox, /window\.pod\.steps\(id\)/)
  assert.match(inbox, /if \(reply\.ok\) steps\.value=reply\.value/)
  assert.match(inbox, /步骤暂不可用，请稍后重试读取/)
  assert.match(inbox, /重试读取步骤/)
  assert.match(inbox, /@click="loadSteps\(row\.id\)"/)
  assert.match(inbox, /role="alert"/)
  assert.match(inbox, /stepErrorText\(step\.error\)/)
  assert.match(inbox, /step\.progress/)
  assert.match(inbox, /待核实/)
  assert.match(inbox, /taskKindLabel\(step\.kind\)/)
  assert.match(inbox, /canRead/)
  assert.match(inbox, /当前会话无权读取服务端批次与步骤/)
  assert.match(inbox, /当前会话无权读取服务端步骤/)
  assert.match(inbox, /loadTaskCenterView\(\)/)
  assert.match(inbox, /saveTaskCenterView\(next\)/)
  assert.match(readRenderer('task-center.ts'), /export function sanitizeTaskError/)
})
