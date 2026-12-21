/**
 * P10 合规检查、人工终审与本地印花编号核心（纯 TypeScript，零依赖）。
 *
 * 本模块只做本地单设备演示规则：
 * - 标题敏感词检查与印花检查相互独立，各自记录
 *   pending / clear / flagged / skipped / error / waiting_external；
 * - 关闭“是否检查印花”时印花状态为 skipped，不等同于 clear/通过；
 * - 专业 IP 检测未接入，启用时只记录 waiting_external，不伪造通过；
 * - 人工通过要求标题检查与印花检查均为 clear 或明确 skipped，且无风险命中；
 * - 驳回必须填写原因且不发号；通过后按本地递增序列生成纯数字编码并保存审核记录；
 * - 本地编号与存储仅用于单设备演示，跨设备并发发号需后端事务另行实现。
 */

export const CHECK_STATES = ['pending', 'clear', 'flagged', 'skipped', 'error', 'waiting_external'] as const
export type CheckState = (typeof CHECK_STATES)[number]

export const CHECK_STATE_LABELS: Record<CheckState, string> = {
  pending: '待检查',
  clear: '检查通过',
  flagged: '命中风险',
  skipped: '已跳过（不等于通过）',
  error: '检查异常',
  waiting_external: '等待外部检测',
}

export type CheckResult = {
  state: CheckState
  hits: string[]
  reason: string
  checked_at?: string
}

export type CandidateChecks = {
  title: CheckResult
  print: CheckResult
}

export type PrintSummary = {
  name: string
  texts: string[]
  palette?: string[]
  available: boolean
}

export type ProductSummary = {
  style_code: string
  name: string
  color?: string
  size?: string
}

export type TemplateSummary = {
  name: string
  version: string
  side?: 'front' | 'back' | 'pair'
}

export type ComplianceCandidate = {
  id: string
  design_version_id: string
  title: string
  print: PrintSummary
  product: ProductSummary
  template: TemplateSummary
}

export type CompliancePolicy = {
  title_check_enabled: boolean
  print_check_enabled: boolean
  ip_check_enabled: boolean
}

export type ReviewDecision = 'approve' | 'reject'

export type ReviewDecisionRecord = {
  id: string
  decision: ReviewDecision
  reviewed_by: string
  reviewed_at: string
  reason?: string
  print_code?: string
}

export type ReviewRecord = ComplianceCandidate & {
  checks: CandidateChecks
  review?: ReviewDecisionRecord
}

export type ComplianceState = {
  version: 1
  policy: CompliancePolicy
  next_code_number: number
  records: ReviewRecord[]
}

export type CandidateIssue = {
  field: string
  message: string
}

export type ReviewIssue = {
  field: string
  code: string
  message: string
}

export type ReviewResult =
  | {
      ok: true
      state: ComplianceState
      record: ReviewRecord
      review: ReviewDecisionRecord
      duplicate: boolean
      print_code?: string
    }
  | {ok: false; state: ComplianceState; errors: ReviewIssue[]}

export type StoredLoadResult = {
  state: ComplianceState
  notice: string
  reset: boolean
}

export type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const DEFAULT_POLICY: CompliancePolicy = {
  title_check_enabled: true,
  print_check_enabled: true,
  ip_check_enabled: false,
}

export const START_CODE_NUMBER = 12588
export const COMPLIANCE_STORAGE_KEY = 'tapams.compliance.local.v1'

/** 本地脱敏演示词表（与业务规则中的受控测试词一致，不代表平台词库）。 */
export const LOCAL_RISK_TERMS = [
  {term: 'TESTMARK', level: 'block', label: '阻断词'},
  {term: 'SAMPLEWORD', level: 'warn', label: '风险词'},
] as const

/** 脱敏本地候选数据；不包含真实客户、店铺或平台数据。 */
export const SEED_CANDIDATES: readonly ComplianceCandidate[] = [
  {
    id: 'demo-001',
    design_version_id: 'dv-demo-001',
    title: 'เสื้อยืดเด็กสีขาว ลายดอกไม้',
    print: {
      name: '太阳花环',
      texts: ['FLOWER', 'SUN'],
      palette: ['#67ddd5', '#bfa8ff', '#f8fafc'],
      available: true,
    },
    product: {style_code: 'DS01', name: '儿童短袖', color: 'ขาว', size: '100'},
    template: {name: '模特展示', version: 'v1', side: 'front'},
  },
  {
    id: 'demo-002',
    design_version_id: 'dv-demo-002',
    title: 'เสื้อยืด TESTMARK ลายการ์ตูน',
    print: {
      name: 'การ์ตูนดาว',
      texts: ['STAR', 'MOON'],
      palette: ['#bfa8ff', '#102128'],
      available: true,
    },
    product: {style_code: 'DS02', name: '儿童长袖', color: 'ดำ', size: '110'},
    template: {name: '平铺展示', version: 'v2', side: 'front'},
  },
  {
    id: 'demo-003',
    design_version_id: 'dv-demo-003',
    title: 'เสื้อยืดผู้ใหญ่ ลายป่า',
    print: {
      name: 'ลายตัวอักษร주의',
      texts: ['SAMPLEWORD', 'LEAF'],
      palette: ['#75deac', '#334155'],
      available: true,
    },
    product: {style_code: 'DS03', name: '成人短袖', color: 'เขียว', size: 'M'},
    template: {name: '场景展示', version: 'v1', side: 'back'},
  },
  {
    id: 'demo-004',
    design_version_id: 'dv-demo-004',
    title: 'เสื้อยืดเด็ก ลายภูเขา',
    print: {
      name: 'ลายภูเขา',
      texts: [],
      palette: ['#67ddd5', '#94a3b8'],
      available: false,
    },
    product: {style_code: 'DS01', name: '儿童短袖', color: 'ฟ้า', size: '100'},
    template: {name: '模特展示', version: 'v1', side: 'front'},
  },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isNonBlankText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isCheckState(value: unknown): value is CheckState {
  return typeof value === 'string' && (CHECK_STATES as readonly string[]).includes(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function normalizePolicy(policy: CompliancePolicy): CompliancePolicy {
  return {
    title_check_enabled: policy.title_check_enabled === true,
    print_check_enabled: policy.print_check_enabled === true,
    ip_check_enabled: policy.ip_check_enabled === true,
  }
}

function cloneCandidate(candidate: ComplianceCandidate): ComplianceCandidate {
  const print: PrintSummary = {
    name: candidate.print.name,
    texts: [...candidate.print.texts],
    available: candidate.print.available,
  }
  if (candidate.print.palette !== undefined) print.palette = [...candidate.print.palette]
  const product: ProductSummary = {style_code: candidate.product.style_code, name: candidate.product.name}
  if (candidate.product.color !== undefined) product.color = candidate.product.color
  if (candidate.product.size !== undefined) product.size = candidate.product.size
  const template: TemplateSummary = {name: candidate.template.name, version: candidate.template.version}
  if (candidate.template.side !== undefined) template.side = candidate.template.side
  return {
    id: candidate.id,
    design_version_id: candidate.design_version_id,
    title: candidate.title,
    print,
    product,
    template,
  }
}

/** 校验待审记录摘要字段是否完整；空记录、损坏记录或缺失摘要会返回中文定位问题。 */
export function candidateSummaryIssues(candidate: unknown): CandidateIssue[] {
  const issues: CandidateIssue[] = []
  if (!isRecord(candidate)) return [{field: 'record', message: '待审记录为空或已损坏'}]
  if (!isNonBlankText(candidate.id)) issues.push({field: 'id', message: '待审记录缺少有效 ID'})
  if (!isNonBlankText(candidate.design_version_id)) {
    issues.push({field: 'design_version_id', message: '缺少印花版本 ID'})
  }
  if (!isNonBlankText(candidate.title)) issues.push({field: 'title', message: '标题不能为空'})

  const print = candidate.print
  if (!isRecord(print)) {
    issues.push({field: 'print', message: '印花摘要缺失或已损坏'})
  } else {
    if (!isNonBlankText(print.name)) issues.push({field: 'print.name', message: '印花名称不能为空'})
    if (!isStringArray(print.texts)) {
      issues.push({field: 'print.texts', message: '印花文字列表必须为字符串数组'})
    }
    if (typeof print.available !== 'boolean') {
      issues.push({field: 'print.available', message: '印花素材状态无效'})
    }
    if (print.palette !== undefined && !isStringArray(print.palette)) {
      issues.push({field: 'print.palette', message: '印花色板必须为字符串数组'})
    }
  }

  const product = candidate.product
  if (!isRecord(product)) {
    issues.push({field: 'product', message: '商品摘要缺失或已损坏'})
  } else {
    if (!isNonBlankText(product.style_code)) {
      issues.push({field: 'product.style_code', message: '商品款号不能为空'})
    }
    if (!isNonBlankText(product.name)) issues.push({field: 'product.name', message: '商品名称不能为空'})
    if (product.color !== undefined && typeof product.color !== 'string') {
      issues.push({field: 'product.color', message: '商品颜色格式无效'})
    }
    if (product.size !== undefined && typeof product.size !== 'string') {
      issues.push({field: 'product.size', message: '商品尺码格式无效'})
    }
  }

  const template = candidate.template
  if (!isRecord(template)) {
    issues.push({field: 'template', message: '模板摘要缺失或已损坏'})
  } else {
    if (!isNonBlankText(template.name)) issues.push({field: 'template.name', message: '模板名称不能为空'})
    if (!isNonBlankText(template.version)) {
      issues.push({field: 'template.version', message: '模板版本不能为空'})
    }
    if (template.side !== undefined && template.side !== 'front' && template.side !== 'back' && template.side !== 'pair') {
      issues.push({field: 'template.side', message: '模板印面格式无效'})
    }
  }
  return issues
}

function isValidCandidate(value: unknown): value is ComplianceCandidate {
  return candidateSummaryIssues(value).length === 0
}

function scanRiskTerms(text: string): string[] {
  const upper = text.toUpperCase()
  return LOCAL_RISK_TERMS.filter(item => upper.includes(item.term)).map(item => item.term)
}

function riskDetail(hits: readonly string[]): string {
  const levels = new Map<string, string>(LOCAL_RISK_TERMS.map(item => [item.term, item.label]))
  return hits.map(hit => `${hit}（${levels.get(hit) ?? '风险'}）`).join('、')
}

function checkResult(state: CheckState, hits: string[], reason: string, nowIso: string): CheckResult {
  return {state, hits, reason, checked_at: nowIso}
}

function errorCheck(issues: readonly CandidateIssue[], nowIso: string): CheckResult {
  const detail = issues.map(issue => `${issue.field}：${issue.message}`).join('；')
  return checkResult('error', [], `待审记录不完整或已损坏，无法检查（${detail}）`, nowIso)
}

export function evaluateTitleCheck(candidate: unknown, policy: CompliancePolicy, nowIso: string): CheckResult {
  const issues = candidateSummaryIssues(candidate)
  if (issues.length > 0) return errorCheck(issues, nowIso)
  if (!isValidCandidate(candidate)) return errorCheck(issues, nowIso)
  if (policy.title_check_enabled !== true) {
    return checkResult('skipped', [], '已关闭标题敏感词检查（skipped，不等于通过）', nowIso)
  }
  const hits = scanRiskTerms(candidate.title)
  if (hits.length > 0) {
    return checkResult('flagged', hits, `标题命中本地敏感词：${riskDetail(hits)}`, nowIso)
  }
  return checkResult('clear', [], '标题未命中本地敏感词（仅本地词表，不代表专业 IP 结论）', nowIso)
}

export function evaluatePrintCheck(candidate: unknown, policy: CompliancePolicy, nowIso: string): CheckResult {
  const issues = candidateSummaryIssues(candidate)
  if (issues.length > 0) return errorCheck(issues, nowIso)
  if (!isValidCandidate(candidate)) return errorCheck(issues, nowIso)
  if (candidate.print.available !== true) {
    return checkResult('error', [], '印花素材缺失或未就绪，无法执行印花检查', nowIso)
  }
  if (policy.print_check_enabled !== true) {
    return checkResult('skipped', [], '已关闭印花检查（skipped，不等于 clear 或通过；专业 IP 检测未执行）', nowIso)
  }
  const hits = scanRiskTerms(candidate.print.texts.join('\n'))
  if (hits.length > 0) {
    return checkResult('flagged', hits, `印花文字命中本地敏感词：${riskDetail(hits)}`, nowIso)
  }
  if (policy.ip_check_enabled === true) {
    return checkResult('waiting_external', [], '专业 IP 检测服务未接入或未授权，等待外部检测（不得自动通过）', nowIso)
  }
  return checkResult('clear', [], '本地印花文字检查通过；专业 IP 检测未启用（明确跳过，不等于专业 IP 通过）', nowIso)
}

/** 独立计算标题检查与印花检查，不读取/修改外部状态。 */
export function evaluateChecks(candidate: unknown, policy: CompliancePolicy, nowIso: string): CandidateChecks {
  return {
    title: evaluateTitleCheck(candidate, policy, nowIso),
    print: evaluatePrintCheck(candidate, policy, nowIso),
  }
}

/** 创建初始本地演示状态；全部记录为待审，检查结果按默认策略即时计算。 */
export function createInitialComplianceState(
  nowIso: string,
  policy: CompliancePolicy = DEFAULT_POLICY,
): ComplianceState {
  const normalized = normalizePolicy(policy)
  const records: ReviewRecord[] = SEED_CANDIDATES.map(seed => {
    const candidate = cloneCandidate(seed)
    return {...candidate, checks: evaluateChecks(candidate, normalized, nowIso)}
  })
  return {version: 1, policy: normalized, next_code_number: START_CODE_NUMBER, records}
}

/**
 * 切换检查开关并重算未终审记录的检查；已保存审核结果的记录保留原检查快照。
 * 返回新状态，不修改原状态或记录。
 */
export function updateCompliancePolicy(
  state: ComplianceState,
  patch: Partial<CompliancePolicy>,
  nowIso: string,
): ComplianceState {
  const nextPolicy: CompliancePolicy = {
    title_check_enabled:
      typeof patch.title_check_enabled === 'boolean' ? patch.title_check_enabled : state.policy.title_check_enabled,
    print_check_enabled:
      typeof patch.print_check_enabled === 'boolean' ? patch.print_check_enabled : state.policy.print_check_enabled,
    ip_check_enabled:
      typeof patch.ip_check_enabled === 'boolean' ? patch.ip_check_enabled : state.policy.ip_check_enabled,
  }
  if (
    nextPolicy.title_check_enabled === state.policy.title_check_enabled &&
    nextPolicy.print_check_enabled === state.policy.print_check_enabled &&
    nextPolicy.ip_check_enabled === state.policy.ip_check_enabled
  ) {
    return state
  }
  const records = state.records.map(record =>
    record.review ? record : {...record, checks: evaluateChecks(record, nextPolicy, nowIso)},
  )
  return {...state, policy: nextPolicy, records}
}

/** 按当前策略重新执行所有未终审记录的本地检查，保留已终审记录的历史检查快照。 */
export function refreshComplianceChecks(state: ComplianceState, nowIso: string): ComplianceState {
  const records = state.records.map(record =>
    record.review ? record : {...record, checks: evaluateChecks(record, state.policy, nowIso)},
  )
  return {...state, records}
}

function isValidCheckResult(value: unknown): value is CheckResult {
  if (!isRecord(value)) return false
  if (!isCheckState(value.state)) return false
  if (!isStringArray(value.hits)) return false
  if (typeof value.reason !== 'string') return false
  if (value.checked_at !== undefined && typeof value.checked_at !== 'string') return false
  return true
}

/**
 * 计算禁止通过的原因（纯函数）。错误、待检查、风险命中、等待外部检测、策略与状态不一致、
 * 损坏记录或缺少素材都会阻止提交；只有 clear 与明确 skipped 且无其它异常才返回空数组。
 */
export function approvalBlockers(record: ReviewRecord, policy: CompliancePolicy): ReviewIssue[] {
  const issues: ReviewIssue[] = []
  for (const item of candidateSummaryIssues(record)) {
    issues.push({field: item.field, code: 'CANDIDATE_INVALID', message: item.message})
  }
  if (isValidCandidate(record) && record.print.available !== true) {
    issues.push({
      field: 'print.available',
      code: 'PRINT_ASSET_UNAVAILABLE',
      message: '印花素材缺失或未就绪，不能通过',
    })
  }
  if (!isRecord(record.checks)) {
    issues.push({field: 'checks', code: 'CHECKS_INVALID', message: '检查状态缺失或已损坏，不能通过'})
    return issues
  }

  const entries: {key: 'title' | 'print'; label: string; enabled: boolean; check: unknown}[] = [
    {key: 'title', label: '标题敏感词检查', enabled: policy.title_check_enabled, check: record.checks.title},
    {key: 'print', label: '印花检查', enabled: policy.print_check_enabled, check: record.checks.print},
  ]
  for (const entry of entries) {
    const path = `checks.${entry.key}`
    if (!isValidCheckResult(entry.check)) {
      issues.push({field: path, code: 'CHECKS_INVALID', message: `${entry.label}状态缺失或已损坏，不能通过`})
      continue
    }
    const check = entry.check
    switch (check.state) {
      case 'clear':
        if (entry.key === 'print' && policy.print_check_enabled && policy.ip_check_enabled) {
          issues.push({
            field: path,
            code: 'CHECK_STATE_MISMATCH',
            message: '专业 IP 检测已开启但印花检查没有等待外部结果，请重新检查后再提交',
          })
        }
        break
      case 'skipped':
        if (entry.enabled) {
          issues.push({
            field: path,
            code: 'CHECK_STATE_MISMATCH',
            message: `${entry.label}已跳过但检查开关处于开启状态，请重新检查后再提交`,
          })
        }
        break
      case 'pending':
        issues.push({field: path, code: 'CHECK_PENDING', message: `${entry.label}尚未完成，不能通过`})
        break
      case 'flagged': {
        const evidence = check.hits.length > 0 ? `（${check.hits.join('、')}）` : ''
        issues.push({
          field: path,
          code: 'CHECK_FLAGGED',
          message: `${entry.label}存在风险命中${evidence}，不能通过`,
        })
        break
      }
      case 'error':
        issues.push({
          field: path,
          code: 'CHECK_ERROR',
          message: `${entry.label}异常或素材缺失，不能通过${check.reason ? `：${check.reason}` : ''}`,
        })
        break
      case 'waiting_external':
        issues.push({
          field: path,
          code: 'CHECK_WAITING_EXTERNAL',
          message: `${entry.label}等待外部检测结果，不能通过`,
        })
        break
    }
  }
  return issues
}

function isNumericPrintCode(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]+$/.test(value)
}

function validTimestamp(value: unknown): value is string {
  return isNonBlankText(value)
}

function validReviewer(value: unknown): value is string {
  return isNonBlankText(value)
}

function fail(state: ComplianceState, errors: ReviewIssue[]): ReviewResult {
  return {ok: false, state, errors}
}

function issuedCodeError(state: ComplianceState): ReviewIssue | null {
  const used = new Set<string>()
  for (const item of state.records) {
    if (!item.review) continue
    if (item.review.decision === 'approve') {
      const code = item.review.print_code
      if (!isNumericPrintCode(code)) {
        return {
          field: 'review.print_code',
          code: 'PRINT_CODE_INVALID',
          message: `记录 ${item.id} 的已发印花编码无效，已阻止写入`,
        }
      }
      if (used.has(code)) {
        return {
          field: 'records',
          code: 'DUPLICATE_PRINT_CODE',
          message: `本地状态存在重复印花编码 ${code}，已阻止写入`,
        }
      }
      used.add(code)
    } else if (item.review.decision !== 'reject') {
      return {field: 'review', code: 'STATE_CORRUPT', message: '本地审核记录损坏，已阻止写入'}
    }
  }
  return null
}

/**
 * 人工通过：校验当前检查状态与角色/时间，按本地递增序列分配纯数字编码。
 * 对同一已通过记录的重复提交返回原审核记录与原编码（duplicate=true），不生成第二个编码。
 */
export function approveRecord(
  state: ComplianceState,
  recordId: string,
  reviewer: string,
  nowIso: string,
): ReviewResult {
  const record = state.records.find(item => item.id === recordId)
  if (!record) {
    return fail(state, [{field: 'record_id', code: 'NOT_FOUND', message: '待审记录不存在'}])
  }
  if (!validReviewer(reviewer)) {
    return fail(state, [{field: 'reviewed_by', code: 'REVIEWER_REQUIRED', message: '审核人不能为空'}])
  }
  if (!validTimestamp(nowIso)) {
    return fail(state, [{field: 'reviewed_at', code: 'TIMESTAMP_REQUIRED', message: '审核时间无效'}])
  }
  const codeIssue = issuedCodeError(state)
  if (codeIssue) return fail(state, [codeIssue])
  if (record.review) {
    if (record.review.decision === 'approve') {
      if (!isNumericPrintCode(record.review.print_code)) {
        return fail(state, [
          {field: 'review.print_code', code: 'PRINT_CODE_INVALID', message: '已保存的印花编码无效，已阻止写入'},
        ])
      }
      return {
        ok: true,
        state,
        record,
        review: record.review,
        duplicate: true,
        print_code: record.review.print_code,
      }
    }
    return fail(state, [
      {field: 'review', code: 'ALREADY_REVIEWED', message: '该记录已驳回，不能再次通过；请使用新的印花版本'},
    ])
  }

  const blockers = approvalBlockers(record, state.policy)
  if (blockers.length > 0) return fail(state, blockers)

  const used = new Set<string>()
  for (const item of state.records) {
    if (item.review?.decision === 'approve' && item.review.print_code !== undefined) {
      used.add(item.review.print_code)
    }
  }
  let next = state.next_code_number
  if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < 1) {
    return fail(state, [
      {field: 'next_code_number', code: 'SEQUENCE_INVALID', message: '本地编号序列已损坏，无法生成印花编码'},
    ])
  }
  while (used.has(String(next))) next += 1
  if (!Number.isSafeInteger(next) || !Number.isSafeInteger(next + 1)) {
    return fail(state, [
      {field: 'next_code_number', code: 'SEQUENCE_INVALID', message: '本地编号序列已耗尽，无法生成印花编码'},
    ])
  }
  const printCode = String(next)
  if (!isNumericPrintCode(printCode)) {
    return fail(state, [
      {field: 'next_code_number', code: 'SEQUENCE_INVALID', message: '本地编号格式无效，无法生成印花编码'},
    ])
  }

  const review: ReviewDecisionRecord = {
    id: `review:${record.id}`,
    decision: 'approve',
    reviewed_by: reviewer.trim(),
    reviewed_at: nowIso,
    print_code: printCode,
  }
  const updatedRecord: ReviewRecord = {
    ...record,
    checks: {
      title: {...record.checks.title, hits: [...record.checks.title.hits]},
      print: {...record.checks.print, hits: [...record.checks.print.hits]},
    },
    review,
  }
  const updatedState: ComplianceState = {
    ...state,
    policy: {...state.policy},
    next_code_number: next + 1,
    records: state.records.map(item => (item.id === record.id ? updatedRecord : item)),
  }
  return {ok: true, state: updatedState, record: updatedRecord, review, duplicate: false, print_code: printCode}
}

/**
 * 人工驳回：必须提供非空原因；保存审核人、时间与原因，不生成印花编码、不推进编号序列。
 * 对同一已驳回记录的重复提交返回原审核记录（duplicate=true）。
 */
export function rejectRecord(
  state: ComplianceState,
  recordId: string,
  reviewer: string,
  reason: string,
  nowIso: string,
): ReviewResult {
  const record = state.records.find(item => item.id === recordId)
  if (!record) {
    return fail(state, [{field: 'record_id', code: 'NOT_FOUND', message: '待审记录不存在'}])
  }
  if (!validReviewer(reviewer)) {
    return fail(state, [{field: 'reviewed_by', code: 'REVIEWER_REQUIRED', message: '审核人不能为空'}])
  }
  if (!validTimestamp(nowIso)) {
    return fail(state, [{field: 'reviewed_at', code: 'TIMESTAMP_REQUIRED', message: '审核时间无效'}])
  }
  if (!isNonBlankText(reason)) {
    return fail(state, [{field: 'review.reason', code: 'REJECT_REASON_REQUIRED', message: '驳回必须填写原因'}])
  }
  const codeIssue = issuedCodeError(state)
  if (codeIssue) return fail(state, [codeIssue])
  if (record.review) {
    if (record.review.decision === 'reject') {
      return {ok: true, state, record, review: record.review, duplicate: true}
    }
    return fail(state, [
      {field: 'review', code: 'ALREADY_REVIEWED', message: '该记录已通过终审，不能改为驳回'},
    ])
  }

  const review: ReviewDecisionRecord = {
    id: `review:${record.id}`,
    decision: 'reject',
    reviewed_by: reviewer.trim(),
    reviewed_at: nowIso,
    reason: reason.trim(),
  }
  const updatedRecord: ReviewRecord = {...record, review}
  const updatedState: ComplianceState = {
    ...state,
    policy: {...state.policy},
    records: state.records.map(item => (item.id === record.id ? updatedRecord : item)),
  }
  return {ok: true, state: updatedState, record: updatedRecord, review, duplicate: false}
}

function isValidPolicy(value: unknown): value is CompliancePolicy {
  if (!isRecord(value)) return false
  return (
    typeof value.title_check_enabled === 'boolean' &&
    typeof value.print_check_enabled === 'boolean' &&
    typeof value.ip_check_enabled === 'boolean'
  )
}

function isValidReviewDecision(value: unknown): value is ReviewDecisionRecord {
  if (!isRecord(value)) return false
  if (!isNonBlankText(value.id) || !isNonBlankText(value.reviewed_by) || !isNonBlankText(value.reviewed_at)) {
    return false
  }
  if (value.decision === 'approve') {
    return isNumericPrintCode(value.print_code) && value.reason === undefined
  }
  if (value.decision === 'reject') {
    return isNonBlankText(value.reason) && value.print_code === undefined
  }
  return false
}

function isValidReviewRecord(value: unknown): value is ReviewRecord {
  if (!isRecord(value)) return false
  const raw: Record<string, unknown> = value
  if (!isValidCandidate(value)) return false
  const checks = raw.checks
  if (!isRecord(checks)) return false
  if (!isValidCheckResult(checks.title) || !isValidCheckResult(checks.print)) return false
  if (raw.review === undefined) return true
  return isValidReviewDecision(raw.review)
}

function isValidComplianceState(value: unknown): value is ComplianceState {
  if (!isRecord(value) || value.version !== 1) return false
  if (!isValidPolicy(value.policy)) return false
  if (
    typeof value.next_code_number !== 'number' ||
    !Number.isSafeInteger(value.next_code_number) ||
    value.next_code_number < 1
  ) {
    return false
  }
  if (!Array.isArray(value.records)) return false
  const ids = new Set<string>()
  const codes = new Set<string>()
  for (const item of value.records) {
    if (!isValidReviewRecord(item)) return false
    if (ids.has(item.id)) return false
    ids.add(item.id)
    if (item.review && item.review.decision === 'approve') {
      const code = item.review.print_code
      if (typeof code !== 'string' || codes.has(code)) return false
      codes.add(code)
    }
  }
  return true
}

function clearStored(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(key)
  } catch {
    // 清理失败不抛出，避免损坏本地数据阻断页面。
  }
}

/**
 * 读取本地状态：
 * - 无数据：返回初始演示状态；
 * - 有效数据：恢复审核结果、检查状态与已生成编码；
 * - 数据结构损坏或重复编码：清除并返回新初始状态，同时返回中文提示。
 */
export function loadComplianceState(
  storage: StorageLike | null | undefined,
  nowIso: string,
  key: string = COMPLIANCE_STORAGE_KEY,
): StoredLoadResult {
  const fresh = (): ComplianceState => createInitialComplianceState(nowIso)
  if (!storage) {
    return {state: fresh(), notice: '本地存储不可用，当前仅使用临时演示数据；刷新后不保留。', reset: false}
  }
  let raw: string | null
  try {
    raw = storage.getItem(key)
  } catch {
    clearStored(storage, key)
    return {state: fresh(), notice: '无法读取本地合规数据，已重新载入初始本地演示记录。', reset: true}
  }
  if (raw === null || raw === '') return {state: fresh(), notice: '', reset: false}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    clearStored(storage, key)
    return {state: fresh(), notice: '本地合规数据格式损坏，已清除并恢复为初始本地演示记录。', reset: true}
  }
  if (!isValidComplianceState(parsed)) {
    clearStored(storage, key)
    return {state: fresh(), notice: '本地合规数据损坏或存在重复编码，已清除并恢复为初始本地演示记录。', reset: true}
  }
  return {state: parsed, notice: '', reset: false}
}

/** 保存本地状态；失败时返回中文提示，由调用方阻止更新内存状态。 */
export function saveComplianceState(
  storage: StorageLike | null | undefined,
  state: ComplianceState,
  key: string = COMPLIANCE_STORAGE_KEY,
): {ok: boolean; message: string} {
  if (!storage) return {ok: false, message: '本地存储不可用，审核结果未保存'}
  try {
    storage.setItem(key, JSON.stringify(state))
    return {ok: true, message: ''}
  } catch {
    return {ok: false, message: '无法写入本地存储，审核结果未保存，请检查存储权限或容量'}
  }
}
