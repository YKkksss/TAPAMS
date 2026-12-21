/**
 * P14 任务中心状态层（纯 TypeScript，零外部依赖）。
 *
 * 汇总两类任务：
 * - 服务端批次：复用现有 window.pod.batches()/steps() 与 SSE 快照刷新，不新增后端接口；
 * - 本机印花提取任务：由 SourcingPage 发起，在本模块内串行执行并发布标准化任务事件。
 *
 * 任务行与事件只包含业务标识、阶段状态、计数、素材名称与脱敏错误，不包含图片二进制、
 * Base64 预览数据或本机绝对路径。本机预览图由独立预览缓存供 SourcingPage 使用，不进入
 * 任务中心 TaskRow。切换页面不会停止或丢失本次工作台会话内的本机任务；退出/换会话时
 * 由 App 调用 clearLocalExtractionSession() 使旧请求结果失效。
 */

export type TaskSource = 'server' | 'local'
export type TaskDisplayStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'partial_failed'
  | 'failed'
  | 'cancelled'
  | 'uncertain'
  | 'unknown'

export const TASK_STATUS_LABELS: Record<TaskDisplayStatus, string> = {
  pending: '待执行',
  running: '进行中',
  succeeded: '已完成',
  partial_failed: '部分失败',
  failed: '失败',
  cancelled: '已取消',
  uncertain: '待核实',
  unknown: '未知状态',
}

export const TASK_KIND_LABELS: Record<string, string> = {
  trend: '趋势采集',
  link: '链接采集',
  upload: '文件上传',
  extract: '印花提取',
  generate: '印花裂变',
  inspect: '印花检查',
  archive: '编号归档',
  compose: '合图',
  publish: '逐店发布',
  reconcile: '发布核对',
  shop_sync: '店铺同步',
  production: '商品生产',
}

export function taskKindLabel(kind: string): string {
  return TASK_KIND_LABELS[kind] || kind || '未知任务'
}

export function taskSourceLabel(source: TaskSource): string {
  return source === 'local' ? '本机' : '服务端'
}

export type BatchCounts = {
  total: number
  succeeded: number
  pending: number
  cancelled: number
  failed: number
  uncertain: number
}

export type BatchInput = {
  id: string
  kind: string
  state: string
  created_at: string
  counts: BatchCounts
}

export type StepInput = {
  id: string
  kind: string
  state: string
  progress: number
  error: string
}

export type StepsInput = {
  rows: readonly StepInput[]
  more: boolean
}

export type Result<T> = {ok: true; value: T} | {ok: false; error: string}

export type ExtractPreview = {side: 'front' | 'back'; data: string}

export type ExtractionMode = 'front' | 'back' | 'pair'
export type ExtractionStatus = 'registering' | 'processing' | 'success' | 'failed'

export type ExtractionVersionFace = {
  side: 'front' | 'back'
  asset_id?: string
  reference_asset_id?: string
}

/** 仅保存版本元数据，不保存图片数据或本地路径。 */
export type ExtractionVersion = {
  id: string
  design_id?: string
  source_id?: string
  version_no: number
  state: string
  face_mode?: 'front' | 'back' | 'pair'
  faces: ExtractionVersionFace[]
  intent_id?: string
}

export type LocalExtractionTask = {
  key: string
  intent_id: string
  source_id: string
  source_ids: string[]
  source_names: string[]
  mode: ExtractionMode
  status: ExtractionStatus
  attempts: number
  error: string
  reasons: string[]
  version?: ExtractionVersion
  created_at: string
  updated_at: string
}

export type ExtractionBridge = <T>(action: string, params?: Record<string, unknown>) => Promise<Result<T>>

export type ExtractionRuntime = {
  source: ExtractionBridge
  design?: ExtractionBridge
  now?: () => string
}

export type ExtractionInput = {id: string; name: string}

export type TaskAction = 'steps' | 'details' | 'retry'

export type TaskRow = {
  key: string
  id: string
  source: TaskSource
  kind: string
  label: string
  subject: string
  status: TaskDisplayStatus
  raw_status: string
  progress: number | null
  counts: BatchCounts
  created_at: string
  updated_at: string
  actions: TaskAction[]
  retryable: boolean
  error?: string
  intent_id?: string
  attempts?: number
  mode?: ExtractionMode
  version?: ExtractionVersion
  source_names?: string[]
}

export type TaskCenterStatusFilter = 'all' | 'attention' | TaskDisplayStatus
export type TaskCenterSort = 'recent' | 'oldest' | 'progress'

export type TaskCenterView = {
  status: TaskCenterStatusFilter
  kind: string
  sort: TaskCenterSort
}

export const DEFAULT_TASK_CENTER_VIEW: TaskCenterView = {status: 'all', kind: 'all', sort: 'recent'}
export const TASK_CENTER_VIEW_STORAGE_KEY = 'tapams.task-center.view.v1'
export const TASK_CENTER_FALLBACK_MS = 30000

export type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 脱敏任务/步骤错误文本：隐藏本机路径、URL 签名和凭据样式片段。 */
export function sanitizeTaskError(value: unknown): string {
  if (typeof value !== 'string') return ''
  let text = value.trim()
  if (!text) return ''
  text = text.replace(/[A-Za-z]:\\[^\s"'<>|]+/g, '[本地路径已隐藏]')
  text = text.replace(/\\\\[^\s"'<>|]+/g, '[网络路径已隐藏]')
  text = text.replace(/\/(?:home|Users|tmp|var|opt|srv)\/[^\s"'<>]+/g, '[路径已隐藏]')
  text = text.replace(/https?:\/\/[^\s"'<>]+/g, '[链接已隐藏]')
  text = text.replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[凭据已隐藏]')
  text = text.replace(
    /(?:[?&][A-Za-z0-9_.-]*)?(?:signature|token|access_token|refresh_token|credential|password|secret|authorization|api[_-]?key|sig)(?:=|:)\s*[^\s&"'<>]+/gi,
    '[凭据已隐藏]',
  )
  return text.slice(0, 300)
}

function timeValue(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function compareRecent(a: TaskRow, b: TaskRow): number {
  const byUpdated = timeValue(b.updated_at) - timeValue(a.updated_at)
  if (byUpdated !== 0) return byUpdated
  const byCreated = timeValue(b.created_at) - timeValue(a.created_at)
  if (byCreated !== 0) return byCreated
  return a.key.localeCompare(b.key)
}

function compareOldest(a: TaskRow, b: TaskRow): number {
  const byCreated = timeValue(a.created_at) - timeValue(b.created_at)
  if (byCreated !== 0) return byCreated
  return a.key.localeCompare(b.key)
}

export function batchProgress(batch: Pick<BatchInput, 'state' | 'counts'>): number | null {
  const counts = batch.counts
  const total = counts.total
  if (!Number.isFinite(total) || total <= 0) return null
  if (batch.state === 'succeeded') return 100
  const done = counts.succeeded + counts.failed + counts.cancelled + counts.uncertain
  return Math.round(clamp(done, 0, total) / total * 100)
}

function serverStatus(state: string): TaskDisplayStatus {
  switch (state) {
    case 'created': return 'pending'
    case 'running': return 'running'
    case 'succeeded': return 'succeeded'
    case 'failed': return 'failed'
    case 'partial_failed': return 'partial_failed'
    case 'cancelled': return 'cancelled'
    default: return 'unknown'
  }
}

function localStatus(status: ExtractionStatus): TaskDisplayStatus {
  switch (status) {
    case 'registering': return 'pending'
    case 'processing': return 'running'
    case 'success': return 'succeeded'
    case 'failed': return 'failed'
  }
}

function copyCounts(counts: BatchCounts): BatchCounts {
  return {
    total: counts.total,
    succeeded: counts.succeeded,
    pending: counts.pending,
    cancelled: counts.cancelled,
    failed: counts.failed,
    uncertain: counts.uncertain,
  }
}

function cloneVersion(version: ExtractionVersion): ExtractionVersion {
  const copy: ExtractionVersion = {
    id: version.id,
    version_no: version.version_no,
    state: version.state,
    faces: version.faces.map(face => ({...face})),
  }
  if (version.design_id !== undefined) copy.design_id = version.design_id
  if (version.source_id !== undefined) copy.source_id = version.source_id
  if (version.face_mode !== undefined) copy.face_mode = version.face_mode
  if (version.intent_id !== undefined) copy.intent_id = version.intent_id
  return copy
}

function cloneLocalTask(task: LocalExtractionTask): LocalExtractionTask {
  const copy: LocalExtractionTask = {
    key: task.key,
    intent_id: task.intent_id,
    source_id: task.source_id,
    source_ids: [...task.source_ids],
    source_names: [...task.source_names],
    mode: task.mode,
    status: task.status,
    attempts: task.attempts,
    error: task.error,
    reasons: [...task.reasons],
    created_at: task.created_at,
    updated_at: task.updated_at,
  }
  if (task.version) copy.version = cloneVersion(task.version)
  return copy
}

function serverRow(batch: BatchInput): TaskRow {
  const raw = typeof batch.state === 'string' ? batch.state : ''
  return {
    key: `server:${batch.id}`,
    id: batch.id,
    source: 'server',
    kind: batch.kind,
    label: taskKindLabel(batch.kind),
    subject: batch.id,
    status: serverStatus(raw),
    raw_status: raw,
    progress: batchProgress(batch),
    counts: copyCounts(batch.counts),
    created_at: batch.created_at,
    updated_at: batch.created_at,
    actions: ['steps'],
    retryable: false,
  }
}

function localRow(task: LocalExtractionTask): TaskRow {
  const row: TaskRow = {
    key: `local:${task.key}`,
    id: task.key,
    source: 'local',
    kind: 'extract',
    label: taskKindLabel('extract'),
    subject: task.source_names.join(' + ') || '本机提取任务',
    status: localStatus(task.status),
    raw_status: task.status,
    progress: null,
    counts: {
      total: 1,
      succeeded: task.status === 'success' ? 1 : 0,
      failed: task.status === 'failed' ? 1 : 0,
      pending: task.status === 'registering' || task.status === 'processing' ? 1 : 0,
      cancelled: 0,
      uncertain: 0,
    },
    created_at: task.created_at,
    updated_at: task.updated_at,
    actions: task.status === 'failed' ? ['retry', 'details'] : ['details'],
    retryable: task.status === 'failed',
    intent_id: task.intent_id,
    attempts: task.attempts,
    mode: task.mode,
    source_names: [...task.source_names],
  }
  if (task.error) row.error = sanitizeTaskError(task.error)
  if (task.version) row.version = cloneVersion(task.version)
  return row
}

/** 合并服务端批次与本机会话任务；按稳定 ID 去重，默认按最近更新/创建时间倒序。 */
export function buildTaskRows(
  batches: readonly BatchInput[],
  localTasks: readonly LocalExtractionTask[],
): TaskRow[] {
  const rows = new Map<string, TaskRow>()
  for (const batch of batches) {
    if (!batch || !isNonBlank(batch.id)) continue
    rows.set(`server:${batch.id}`, serverRow(batch))
  }
  for (const task of localTasks) {
    if (!task || !isNonBlank(task.key)) continue
    rows.set(`local:${task.key}`, localRow(task))
  }
  return [...rows.values()].sort(compareRecent)
}

/**
 * 合并服务端批次快照：同一 ID 以新快照覆盖旧内容，保留本次会话已加载但快照未返回的其他批次，
 * 保证断线恢复/增量刷新不产生重复行、不丢失已有状态。
 */
export function mergeBatchSnapshot<T extends BatchInput>(current: readonly T[], incoming: readonly T[]): T[] {
  const merged = new Map<string, T>()
  for (const item of current) {
    if (item && typeof item.id === 'string') merged.set(item.id, item)
  }
  for (const item of incoming) {
    if (item && typeof item.id === 'string') merged.set(item.id, item)
  }
  return [...merged.values()]
}

function matchesStatus(row: TaskRow, filter: TaskCenterStatusFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'attention') {
    return (
      row.status === 'failed' ||
      row.status === 'partial_failed' ||
      row.status === 'uncertain' ||
      row.counts.failed > 0 ||
      row.counts.uncertain > 0
    )
  }
  return row.status === filter
}

export function filterAndSortTaskRows(rows: readonly TaskRow[], view: TaskCenterView): TaskRow[] {
  const filtered = rows.filter(row => {
    if (view.kind !== 'all' && row.kind !== view.kind) return false
    return matchesStatus(row, view.status)
  })
  const sorted = [...filtered]
  if (view.sort === 'oldest') sorted.sort(compareOldest)
  else if (view.sort === 'progress') {
    sorted.sort((a, b) => {
      const left = a.progress === null ? -1 : a.progress
      const right = b.progress === null ? -1 : b.progress
      if (right !== left) return right - left
      return compareRecent(a, b)
    })
  } else sorted.sort(compareRecent)
  return sorted
}

export function listTaskKinds(rows: readonly TaskRow[]): {kind: string; label: string}[] {
  const map = new Map<string, string>()
  for (const row of rows) {
    if (!map.has(row.kind)) map.set(row.kind, row.label)
  }
  return [...map.entries()].map(([kind, label]) => ({kind, label})).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
}

function browserLocalStorage(): StorageLike | null {
  try {
    const storage = (globalThis as {localStorage?: StorageLike}).localStorage
    if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') return storage
  } catch {
    // 存储不可用时退回默认视图，不影响任务显示。
  }
  return null
}

const STATUS_FILTERS: readonly TaskCenterStatusFilter[] = [
  'all', 'attention', 'pending', 'running', 'succeeded', 'partial_failed', 'failed', 'cancelled', 'uncertain', 'unknown',
]
const SORTS: readonly TaskCenterSort[] = ['recent', 'oldest', 'progress']

export function loadTaskCenterView(storage?: StorageLike | null): TaskCenterView {
  const target = storage === undefined ? browserLocalStorage() : storage
  if (!target) return {...DEFAULT_TASK_CENTER_VIEW}
  try {
    const raw = target.getItem(TASK_CENTER_VIEW_STORAGE_KEY)
    if (!raw) return {...DEFAULT_TASK_CENTER_VIEW}
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return {...DEFAULT_TASK_CENTER_VIEW}
    const status = typeof parsed.status === 'string' && (STATUS_FILTERS as readonly string[]).includes(parsed.status)
      ? parsed.status as TaskCenterStatusFilter
      : 'all'
    const kind = isNonBlank(parsed.kind) ? parsed.kind : 'all'
    const sort = typeof parsed.sort === 'string' && (SORTS as readonly string[]).includes(parsed.sort)
      ? parsed.sort as TaskCenterSort
      : 'recent'
    return {status, kind, sort}
  } catch {
    return {...DEFAULT_TASK_CENTER_VIEW}
  }
}

export function saveTaskCenterView(view: TaskCenterView, storage?: StorageLike | null): void {
  const target = storage === undefined ? browserLocalStorage() : storage
  if (!target) return
  try {
    target.setItem(TASK_CENTER_VIEW_STORAGE_KEY, JSON.stringify(view))
  } catch {
    // 视图偏好保存失败不阻断任务中心。
  }
}

/* -------------------------------------------------------------------------- */
/* 本机印花提取任务：共享会话状态与串行执行器                                 */
/* -------------------------------------------------------------------------- */

type SourceIntentLike = {
  id: string
  route: string
  side: 'front' | 'back'
  partner_id: string | null
}

type SourceDetailLike = {
  id: string
  name: string
  intents: SourceIntentLike[]
}

type ConfirmedTarget = {
  intent_id: string
  source_id: string
  source_ids: string[]
  source_names: string[]
}

type DesignProcessValue =
  | {status: 'saved'; version: unknown}
  | {status: 'review' | 'skipped' | 'cancelled'; reasons?: unknown}

const reasonLabels: Record<string, string> = {
  missing_face: '缺少背面图',
  low_resolution: '图片分辨率不足',
  needs_review: '需要人工复核',
  missing_asset: '缺少原图或透明结果',
  invalid_asset: '原图校验失败',
}

const designErrorMessages: Record<string, string> = {
  BUSY: '本机正在处理另一项提取，请稍后重试提取。',
  DENIED: '当前会话无权执行本机提取。',
  INVALID_INPUT: '素材或处理参数无效，无法执行本机提取。',
  CONFLICT: '已有提取记录与当前素材不一致，请核对后重试提取。',
  UNCERTAIN: '提取结果暂未确认，请稍后重试提取并重新打开核对。',
}

function designErrorText(code: string): string {
  return designErrorMessages[code] || '本机提取器暂不可用或处理失败，请稍后重试提取。'
}

function reasonText(reasons?: unknown): string {
  const list = Array.isArray(reasons) ? reasons.filter((item): item is string => typeof item === 'string') : []
  const labels = Array.from(new Set(list.map(reason => reasonLabels[reason] || '需要人工复核')))
  return labels.length ? labels.join('、') : '未返回可用透明结果'
}

function readSourceDetail(value: unknown): SourceDetailLike | null {
  if (!isRecord(value) || !isNonBlank(value.id) || !isNonBlank(value.name)) return null
  const intents: SourceIntentLike[] = []
  if (Array.isArray(value.intents)) {
    for (const raw of value.intents) {
      if (!isRecord(raw) || !isNonBlank(raw.id) || typeof raw.route !== 'string') continue
      if (raw.side !== 'front' && raw.side !== 'back') continue
      const partner = raw.partner_id === null || raw.partner_id === undefined
        ? null
        : typeof raw.partner_id === 'string' ? raw.partner_id : null
      intents.push({id: raw.id, route: raw.route, side: raw.side, partner_id: partner})
    }
  }
  return {id: value.id, name: value.name, intents}
}

function readDesignVersion(value: unknown): ExtractionVersion | null {
  if (!isRecord(value)) return null
  if (!isNonBlank(value.id)) return null
  if (typeof value.version_no !== 'number' || !Number.isInteger(value.version_no) || value.version_no <= 0) return null
  if (!isNonBlank(value.state)) return null
  if (!Array.isArray(value.faces) || value.faces.length < 1 || value.faces.length > 2) return null
  const faces: ExtractionVersionFace[] = []
  for (const raw of value.faces) {
    if (!isRecord(raw) || (raw.side !== 'front' && raw.side !== 'back')) return null
    const face: ExtractionVersionFace = {side: raw.side}
    if (isNonBlank(raw.asset_id)) face.asset_id = raw.asset_id
    if (isNonBlank(raw.reference_asset_id)) face.reference_asset_id = raw.reference_asset_id
    faces.push(face)
  }
  const version: ExtractionVersion = {id: value.id, version_no: value.version_no, state: value.state, faces}
  if (isNonBlank(value.design_id)) version.design_id = value.design_id
  if (isNonBlank(value.source_id)) version.source_id = value.source_id
  if (value.face_mode === 'front' || value.face_mode === 'back' || value.face_mode === 'pair') version.face_mode = value.face_mode
  if (isNonBlank(value.intent_id)) version.intent_id = value.intent_id
  return version
}

async function callBridge<T>(
  bridge: ExtractionBridge | undefined,
  action: string,
  params: Record<string, unknown>,
): Promise<Result<T>> {
  if (typeof bridge !== 'function') return {ok: false, error: 'UNAVAILABLE'}
  try {
    const reply = await bridge<T>(action, params)
    if (!isRecord(reply) || typeof reply.ok !== 'boolean') return {ok: false, error: 'UNAVAILABLE'}
    return reply
  } catch {
    return {ok: false, error: 'UNAVAILABLE'}
  }
}

function makeBridge(fn: unknown): ExtractionBridge | undefined {
  if (typeof fn !== 'function') return undefined
  return function bridge<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
    return Promise.resolve()
      .then(() => (fn as (action: string, params?: Record<string, unknown>) => unknown)(action, params))
      .then((reply: unknown): Result<T> => {
        if (!isRecord(reply) || typeof reply.ok !== 'boolean') return {ok: false, error: 'UNAVAILABLE'}
        if (reply.ok) return {ok: true, value: reply.value as T}
        return {ok: false, error: typeof reply.error === 'string' ? reply.error : 'UNAVAILABLE'}
      })
      .catch((): Result<T> => ({ok: false, error: 'UNAVAILABLE'}))
  }
}

export function defaultExtractionRuntime(): ExtractionRuntime {
  const pod = (globalThis as {pod?: {source?: unknown; design?: unknown}}).pod
  const source = makeBridge(pod?.source) ?? (async <T>(): Promise<Result<T>> => ({ok: false, error: 'UNAVAILABLE'}))
  return {
    source,
    design: makeBridge(pod?.design),
    now: () => new Date().toISOString(),
  }
}

let taskSerial = 0
let sessionGeneration = 0
let localTasks: LocalExtractionTask[] = []
let queue: {key: string; runtime: ExtractionRuntime}[] = []
let running = false
const listeners = new Set<(tasks: LocalExtractionTask[]) => void>()
const previewCache = new Map<string, {versionId: string; previews: ExtractPreview[]}>()

function runtimeNow(runtime: ExtractionRuntime): string {
  const value = runtime.now?.()
  return isNonBlank(value) ? value : new Date().toISOString()
}

export function getLocalExtractionTasks(): LocalExtractionTask[] {
  return localTasks.map(cloneLocalTask)
}

/** 订阅本机提取任务状态变化；订阅时立即收到当前快照，返回取消订阅函数。 */
export function subscribeLocalExtractionTasks(listener: (tasks: LocalExtractionTask[]) => void): () => void {
  listeners.add(listener)
  try {
    listener(getLocalExtractionTasks())
  } catch {
    // 单个订阅者异常不影响任务执行。
  }
  return () => {
    listeners.delete(listener)
  }
}

function notifyLocalTasks(): void {
  for (const listener of [...listeners]) {
    try {
      listener(getLocalExtractionTasks())
    } catch {
      // 忽略订阅者异常，保持其他页面更新。
    }
  }
}

/** 仅供 SourcingPage 使用的本机透明预览缓存，不进入任务中心任务状态。 */
export function getLocalExtractionPreviews(key: string): ExtractPreview[] {
  const hit = previewCache.get(key)
  if (!hit) return []
  const task = localTasks.find(item => item.key === key)
  if (!task || task.status !== 'success' || !task.version || task.version.id !== hit.versionId) return []
  return hit.previews.map(preview => ({...preview}))
}

function setLocalTask(task: LocalExtractionTask): void {
  const index = localTasks.findIndex(item => item.key === task.key)
  if (index >= 0) localTasks[index] = task
  else localTasks.push(task)
}

function failTask(task: LocalExtractionTask, messageText: string, now: string): void {
  task.status = 'failed'
  task.error = sanitizeTaskError(messageText) || '本机提取处理失败，请重试提取。'
  task.reasons = []
  task.updated_at = now
  if (task.version) delete task.version
}

function nextTaskKey(): string {
  taskSerial += 1
  return `local-extract-${taskSerial}`
}

async function resolveTaskTarget(task: LocalExtractionTask, runtime: ExtractionRuntime): Promise<{ok: true; target: ConfirmedTarget} | {ok: false; error: string}> {
  if (task.mode === 'pair') {
    if (task.source_ids.length !== 2) return {ok: false, error: '处理意图已登记，但正背配对素材不完整，请重新确认处理。'}
    const replies = await Promise.all(task.source_ids.map(id => callBridge<unknown>(runtime.source, 'detail', {id})))
    for (const reply of replies) {
      if (!reply.ok) return {ok: false, error: '处理意图已登记，但读取素材详情失败，请重试提取。'}
    }
    const details: SourceDetailLike[] = []
    for (const reply of replies) {
      if (!reply.ok) return {ok: false, error: '处理意图已登记，但读取素材详情失败，请重试提取。'}
      const detail = readSourceDetail(reply.value)
      if (!detail) return {ok: false, error: '处理意图已登记，但素材详情格式无效，请重试提取。'}
      details.push(detail)
    }
    const ids = new Set(details.map(item => item.id))
    for (const current of details) {
      for (const intent of current.intents) {
        if (intent.route !== 'extract' || !intent.partner_id || !ids.has(intent.partner_id)) continue
        const partner = details.find(item => item.id === intent.partner_id)
        const other = partner?.intents.find(candidate => candidate.id === intent.id)
        if (!partner || !other) continue
        const front = intent.side === 'front' ? current : other.side === 'front' ? partner : undefined
        const back = intent.side === 'back' ? current : other.side === 'back' ? partner : undefined
        if (front && back) return {
          ok: true,
          target: {intent_id: intent.id, source_id: front.id, source_ids: [front.id, back.id], source_names: [front.name, back.name]},
        }
      }
    }
    return {ok: false, error: '处理意图已登记，但未找到配对的正背提取记录，请重试提取。'}
  }
  for (const id of task.source_ids) {
    const reply = await callBridge<unknown>(runtime.source, 'detail', {id})
    if (!reply.ok) return {ok: false, error: '处理意图已登记，但读取素材详情失败，请重试提取。'}
    const current = readSourceDetail(reply.value)
    if (!current) return {ok: false, error: '处理意图已登记，但素材详情格式无效，请重试提取。'}
    const intent = current.intents.find(item => item.route === 'extract' && item.side === task.mode && item.partner_id === null)
    if (!intent) return {ok: false, error: '处理意图已登记，但未找到可用的提取记录，请重试提取。'}
    return {ok: true, target: {intent_id: intent.id, source_id: current.id, source_ids: [current.id], source_names: [current.name]}}
  }
  return {ok: false, error: '处理意图已登记，但未找到可用的提取记录，请重试提取。'}
}

async function executeTask(key: string, runtime: ExtractionRuntime, token: number): Promise<void> {
  if (token !== sessionGeneration) return
  const task = localTasks.find(item => item.key === key)
  if (!task) return
  const now = runtimeNow(runtime)
  task.error = ''
  task.reasons = []
  task.attempts += 1
  task.updated_at = now
  previewCache.delete(key)
  if (task.version) delete task.version
  try {
    if (!task.intent_id) {
      task.status = 'registering'
      task.updated_at = runtimeNow(runtime)
      notifyLocalTasks()
      const resolved = await resolveTaskTarget(task, runtime)
      if (token !== sessionGeneration) return
      if (!resolved.ok) {
        failTask(task, resolved.error, runtimeNow(runtime))
        notifyLocalTasks()
        return
      }
      task.intent_id = resolved.target.intent_id
      task.source_id = resolved.target.source_id
      task.source_ids = [...resolved.target.source_ids]
      task.source_names = [...resolved.target.source_names]
    }
    if (token !== sessionGeneration) return
    task.status = 'processing'
    task.updated_at = runtimeNow(runtime)
    notifyLocalTasks()
    const reply = await callBridge<DesignProcessValue>(runtime.design, 'process', {
      source_id: task.source_id,
      intent_id: task.intent_id,
    })
    if (token !== sessionGeneration) return
    if (!reply.ok) {
      failTask(task, designErrorText(reply.error), runtimeNow(runtime))
      notifyLocalTasks()
      return
    }
    const value: unknown = reply.value
    if (!isRecord(value) || typeof value.status !== 'string') {
      failTask(task, '本机提取结果格式无效，未获得透明印花，请重试提取。', runtimeNow(runtime))
      notifyLocalTasks()
      return
    }
    if (value.status !== 'saved') {
      if (value.status === 'cancelled') failTask(task, '本机提取已取消，可重试提取。', runtimeNow(runtime))
      else if (value.status === 'review') failTask(task, `本机提取未通过：${reasonText(value.reasons)}，请修正素材或重试提取。`, runtimeNow(runtime))
      else if (value.status === 'skipped') failTask(task, '当前素材未进入本机提取（已跳过），请确认素材类型后重试提取。', runtimeNow(runtime))
      else failTask(task, '本机提取未返回可用透明印花，请重试提取。', runtimeNow(runtime))
      notifyLocalTasks()
      return
    }
    const version = readDesignVersion(value.version)
    if (!version) {
      failTask(task, '本机提取结果校验失败，未获得可用透明印花，请重试提取。', runtimeNow(runtime))
      notifyLocalTasks()
      return
    }
    const previews: ExtractPreview[] = []
    for (const face of version.faces) {
      const picture = await callBridge<string>(runtime.design, 'picture', {id: version.id, side: face.side, kind: 'art', large: true})
      if (token !== sessionGeneration) return
      if (!picture.ok || typeof picture.value !== 'string' || !picture.value.startsWith('data:image/png;base64,')) {
        failTask(task, '已生成提取版本，但透明印花预览不可用，请重试提取。', runtimeNow(runtime))
        notifyLocalTasks()
        return
      }
      previews.push({side: face.side, data: picture.value})
    }
    if (!previews.length) {
      failTask(task, '本机提取未返回透明印花预览，请重试提取。', runtimeNow(runtime))
      notifyLocalTasks()
      return
    }
    previewCache.set(key, {versionId: version.id, previews})
    task.status = 'success'
    task.version = version
    task.error = ''
    task.reasons = []
    task.updated_at = runtimeNow(runtime)
    notifyLocalTasks()
  } catch {
    if (token !== sessionGeneration) return
    failTask(task, '本机提取处理失败，请重试提取。', runtimeNow(runtime))
    notifyLocalTasks()
  }
}

async function runQueue(): Promise<void> {
  if (running) return
  running = true
  const token = sessionGeneration
  try {
    while (queue.length > 0 && token === sessionGeneration) {
      const next = queue.shift()
      if (!next) break
      await executeTask(next.key, next.runtime, token)
    }
  } finally {
    if (token === sessionGeneration) running = false
  }
}

/**
 * 创建并排队本机提取任务：每个服装素材（pair 为两张一组）创建稳定任务行，
 * 串行执行；同步发布 registering 事件。返回当前新建任务的脱敏快照。
 */
export function startLocalExtractionTasks(
  items: readonly ExtractionInput[],
  mode: ExtractionMode,
  runtime?: ExtractionRuntime,
): LocalExtractionTask[] {
  const unique = new Map<string, ExtractionInput>()
  for (const item of items) {
    if (!item || !isNonBlank(item.id) || !isNonBlank(item.name)) continue
    if (!unique.has(item.id)) unique.set(item.id, {id: item.id, name: item.name})
  }
  if (unique.size === 0) return []
  const runRuntime = runtime ?? defaultExtractionRuntime()
  const now = runtimeNow(runRuntime)
  const created: LocalExtractionTask[] = []
  if (mode === 'pair') {
    const pair = [...unique.values()].slice(0, 2)
    const task: LocalExtractionTask = {
      key: nextTaskKey(),
      intent_id: '',
      source_id: pair[0].id,
      source_ids: pair.map(item => item.id),
      source_names: pair.map(item => item.name),
      mode: 'pair',
      status: 'registering',
      attempts: 0,
      error: '',
      reasons: [],
      created_at: now,
      updated_at: now,
    }
    created.push(task)
  } else {
    for (const item of unique.values()) {
      created.push({
        key: nextTaskKey(),
        intent_id: '',
        source_id: item.id,
        source_ids: [item.id],
        source_names: [item.name],
        mode,
        status: 'registering',
        attempts: 0,
        error: '',
        reasons: [],
        created_at: now,
        updated_at: now,
      })
    }
  }
  const snapshot = created.map(cloneLocalTask)
  for (const task of created) {
    setLocalTask(task)
    queue.push({key: task.key, runtime: runRuntime})
  }
  notifyLocalTasks()
  void runQueue()
  return snapshot
}

/**
 * 重试失败的本机提取任务：同步把该任务置为处理中/登记中并排队，防重复点击；
 * 若已有 intent_id 则复用同一意图与来源，不重新登记处理意图，也不新建任务行。
 */
export function retryLocalExtraction(key: string, runtime?: ExtractionRuntime): boolean {
  const task = localTasks.find(item => item.key === key)
  if (!task || task.status !== 'failed') return false
  const runRuntime = runtime ?? defaultExtractionRuntime()
  const now = runtimeNow(runRuntime)
  task.status = task.intent_id ? 'processing' : 'registering'
  task.error = ''
  task.reasons = []
  task.updated_at = now
  previewCache.delete(key)
  if (task.version) delete task.version
  queue.push({key: task.key, runtime: runRuntime})
  notifyLocalTasks()
  void runQueue()
  return true
}

/** 会话退出/切换账号时清空本机会话任务并作废旧请求结果，避免覆盖新会话状态。 */
export function clearLocalExtractionSession(): void {
  sessionGeneration += 1
  localTasks = []
  queue = []
  previewCache.clear()
  running = false
  notifyLocalTasks()
}
