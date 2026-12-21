import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {
  COMPLIANCE_STORAGE_KEY,
  DEFAULT_POLICY,
  LOCAL_RISK_TERMS,
  SEED_CANDIDATES,
  START_CODE_NUMBER,
  approvalBlockers,
  approveRecord,
  candidateSummaryIssues,
  createInitialComplianceState,
  evaluateChecks,
  evaluatePrintCheck,
  evaluateTitleCheck,
  loadComplianceState,
  refreshComplianceChecks,
  rejectRecord,
  saveComplianceState,
  updateCompliancePolicy,
} from '../../renderer/compliance/engine.ts'

const NOW = '2026-12-21T10:00:00Z'
const LATER = '2026-12-21T10:05:00Z'
const hasChinese = /[\u4e00-\u9fff]/

function fresh(now = NOW) {
  return createInitialComplianceState(now)
}
function byId(state, id) {
  const record = state.records.find(item => item.id === id)
  assert.ok(record, `缺少记录 ${id}`)
  return record
}
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    removed: [],
    failSet: false,
    failGet: false,
    getItem(key) {
      if (this.failGet) throw new Error('storage read failed')
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      if (this.failSet) throw new Error('storage write failed')
      map.set(key, String(value))
    },
    removeItem(key) {
      this.removed.push(key)
      map.delete(key)
    },
  }
}
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

test('AC01 默认种子：标题检查与印花检查独立显示，关闭印花检查为 skipped', () => {
  const state = fresh()
  assert.equal(state.version, 1)
  assert.deepEqual(state.policy, DEFAULT_POLICY)
  assert.equal(state.next_code_number, START_CODE_NUMBER)
  assert.equal(state.records.length, 4)
  assert.deepEqual(SEED_CANDIDATES.map(item => item.id), ['demo-001', 'demo-002', 'demo-003', 'demo-004'])
  assert.deepEqual(LOCAL_RISK_TERMS.map(item => item.term), ['TESTMARK', 'SAMPLEWORD'])

  const clean = byId(state, 'demo-001')
  assert.equal(clean.checks.title.state, 'clear')
  assert.equal(clean.checks.print.state, 'clear')
  assert.equal(clean.review, undefined)

  const titleRisk = byId(state, 'demo-002')
  assert.equal(titleRisk.checks.title.state, 'flagged')
  assert.deepEqual(titleRisk.checks.title.hits, ['TESTMARK'])
  assert.equal(titleRisk.checks.print.state, 'clear', '标题命中风险不影响印花检查独立状态')

  const printRisk = byId(state, 'demo-003')
  assert.equal(printRisk.checks.title.state, 'clear')
  assert.equal(printRisk.checks.print.state, 'flagged')
  assert.deepEqual(printRisk.checks.print.hits, ['SAMPLEWORD'])

  const missingAsset = byId(state, 'demo-004')
  assert.equal(missingAsset.checks.title.state, 'clear')
  assert.equal(missingAsset.checks.print.state, 'error')
  assert.match(missingAsset.checks.print.reason, /素材/)

  const snapshot = structuredClone(state)
  const printOff = updateCompliancePolicy(state, {print_check_enabled: false}, LATER)
  assert.notEqual(printOff, state)
  assert.equal(printOff.policy.print_check_enabled, false)
  assert.equal(printOff.policy.title_check_enabled, true)
  assert.equal(printOff.policy.ip_check_enabled, false)
  assert.equal(byId(printOff, 'demo-001').checks.title.state, 'clear')
  assert.equal(byId(printOff, 'demo-001').checks.print.state, 'skipped')
  assert.notEqual(byId(printOff, 'demo-001').checks.print.state, 'clear')
  assert.match(byId(printOff, 'demo-001').checks.print.reason, /不等同|不等于|未执行/)
  assert.equal(byId(printOff, 'demo-002').checks.title.state, 'flagged')
  assert.equal(byId(printOff, 'demo-002').checks.print.state, 'skipped')
  assert.deepEqual(state, snapshot, '切换开关不得修改原状态或原记录')

  const titleOff = updateCompliancePolicy(state, {title_check_enabled: false}, LATER)
  assert.equal(byId(titleOff, 'demo-001').checks.title.state, 'skipped')
  assert.equal(byId(titleOff, 'demo-001').checks.print.state, 'clear', '关闭标题检查不影响印花检查独立状态')
  assert.equal(byId(titleOff, 'demo-002').checks.title.state, 'skipped')
  assert.equal(byId(titleOff, 'demo-002').checks.print.state, 'clear')

  const bothOff = updateCompliancePolicy(printOff, {title_check_enabled: false}, LATER)
  assert.equal(byId(bothOff, 'demo-001').checks.title.state, 'skipped')
  assert.equal(byId(bothOff, 'demo-001').checks.print.state, 'skipped')
  assert.equal(updateCompliancePolicy(state, {}, LATER), state, '无变化时返回原状态')
})

test('AC01/AC02 专业 IP 未接入只显示 waiting_external，不能自动通过', () => {
  const state = fresh()
  const ipOn = updateCompliancePolicy(state, {ip_check_enabled: true}, LATER)
  const clean = byId(ipOn, 'demo-001')
  assert.equal(clean.checks.title.state, 'clear')
  assert.equal(clean.checks.print.state, 'waiting_external')
  assert.deepEqual(clean.checks.print.hits, [])
  assert.match(clean.checks.print.reason, /等待外部|未接入|未授权/)
  assert.ok(hasChinese.test(clean.checks.print.reason))
  assert.ok(approvalBlockers(clean, ipOn.policy).some(item => item.field === 'checks.print' && item.code === 'CHECK_WAITING_EXTERNAL'))
  const blocked = approveRecord(ipOn, 'demo-001', '审核员A', LATER)
  assert.equal(blocked.ok, false)
  assert.ok(blocked.errors.some(item => item.field === 'checks.print' && item.code === 'CHECK_WAITING_EXTERNAL' && hasChinese.test(item.message)))
  assert.equal(blocked.state, ipOn)
  assert.notEqual(clean.checks.print.state, 'clear')

  // 印花检查关闭时，即使 IP 开关打开也不执行外部检测，印花状态保持 skipped。
  const printOff = updateCompliancePolicy(ipOn, {print_check_enabled: false}, LATER)
  assert.equal(byId(printOff, 'demo-001').checks.print.state, 'skipped')
})

test('AC01/AC02 空记录、损坏记录与素材缺失显示 error，不进入放行', () => {
  for (const input of [null, undefined, [], 'bad', 1, {}]) {
    const checks = evaluateChecks(input, DEFAULT_POLICY, NOW)
    assert.equal(checks.title.state, 'error', `input=${JSON.stringify(input)} 标题检查应为 error`)
    assert.equal(checks.print.state, 'error', `input=${JSON.stringify(input)} 印花检查应为 error`)
    assert.ok(hasChinese.test(checks.title.reason))
    assert.ok(hasChinese.test(checks.print.reason))
  }
  const broken = {...structuredClone(SEED_CANDIDATES[0]), title: '', product: null}
  const issues = candidateSummaryIssues(broken)
  assert.ok(issues.some(item => item.field === 'title'))
  assert.ok(issues.some(item => item.field === 'product'))
  const brokenChecks = evaluateChecks(broken, DEFAULT_POLICY, NOW)
  assert.equal(brokenChecks.title.state, 'error')
  assert.equal(brokenChecks.print.state, 'error')

  const missingArt = byId(fresh(), 'demo-004')
  assert.equal(approvalBlockers(missingArt, DEFAULT_POLICY).some(item => item.code === 'CHECK_ERROR'), true)
  const forgedClear = {
    ...missingArt,
    checks: {
      title: {state: 'clear', hits: [], reason: 'ok', checked_at: NOW},
      print: {state: 'clear', hits: [], reason: 'ok', checked_at: NOW},
    },
  }
  assert.ok(approvalBlockers(forgedClear, DEFAULT_POLICY).some(item => item.field === 'print.available'))
  assert.equal(approveRecord({...fresh(), records: [forgedClear]}, 'demo-004', '审核员A', LATER).ok, false)
})

test('AC02 只有 clear 或明确 skipped 且策略一致时可通过；flagged/pending/error/waiting_external 阻止', () => {
  const state = fresh()
  const clean = byId(state, 'demo-001')
  assert.deepEqual(approvalBlockers(clean, state.policy), [])

  const flagged = approveRecord(state, 'demo-002', '审核员A', LATER)
  assert.equal(flagged.ok, false)
  assert.ok(flagged.errors.some(item => item.field === 'checks.title' && item.code === 'CHECK_FLAGGED'))

  const printFlagged = approveRecord(state, 'demo-003', '审核员A', LATER)
  assert.equal(printFlagged.ok, false)
  assert.ok(printFlagged.errors.some(item => item.field === 'checks.print' && item.code === 'CHECK_FLAGGED'))

  const errorRecord = approveRecord(state, 'demo-004', '审核员A', LATER)
  assert.equal(errorRecord.ok, false)
  assert.ok(errorRecord.errors.some(item => item.field === 'checks.print' && item.code === 'CHECK_ERROR'))

  const pendingRecord = {
    ...byId(state, 'demo-001'),
    checks: {
      title: {state: 'pending', hits: [], reason: '等待检查', checked_at: NOW},
      print: {state: 'clear', hits: [], reason: '本地检查通过', checked_at: NOW},
    },
  }
  const pendingState = {...state, records: [pendingRecord]}
  const pending = approveRecord(pendingState, 'demo-001', '审核员A', LATER)
  assert.equal(pending.ok, false)
  assert.ok(pending.errors.some(item => item.field === 'checks.title' && item.code === 'CHECK_PENDING'))

  // 状态为 skipped 但对应开关处于开启状态属于不一致，必须阻止。
  const mismatched = {
    ...clean,
    checks: {
      title: clean.checks.title,
      print: {state: 'skipped', hits: [], reason: '已跳过', checked_at: NOW},
    },
  }
  const mismatchState = {...state, records: [mismatched]}
  const mismatch = approveRecord(mismatchState, 'demo-001', '审核员A', LATER)
  assert.equal(mismatch.ok, false)
  assert.ok(mismatch.errors.some(item => item.field === 'checks.print' && item.code === 'CHECK_STATE_MISMATCH'))

  // 关闭印花检查后 skipped 属于明确无需检查，允许人工通过（不自动通过）。
  const printOff = updateCompliancePolicy(state, {print_check_enabled: false}, LATER)
  assert.deepEqual(approvalBlockers(byId(printOff, 'demo-001'), printOff.policy), [])
  const approvedOff = approveRecord(printOff, 'demo-001', '审核员A', LATER)
  assert.equal(approvedOff.ok, true)
  assert.equal(approvedOff.print_code, String(START_CODE_NUMBER))
  // 标题风险即使印花 skipped 仍阻止通过。
  assert.equal(approveRecord(printOff, 'demo-002', '审核员A', LATER).ok, false)
})

test('AC02 驳回必须填写原因；驳回在各类检查状态下都可用且不发号；状态可恢复', () => {
  const state = fresh()
  const snapshot = structuredClone(state)
  for (const reason of ['', '   ', '\t', null, undefined, 123]) {
    const result = rejectRecord(state, 'demo-002', '审核员A', reason, LATER)
    assert.equal(result.ok, false)
    assert.equal(result.errors[0].field, 'review.reason')
    assert.equal(result.errors[0].code, 'REJECT_REASON_REQUIRED')
    assert.ok(hasChinese.test(result.errors[0].message))
    assert.equal(result.state, state)
  }
  assert.deepEqual(state, snapshot)

  // flagged、waiting_external、error、clear 均可人工驳回。
  const ipOn = updateCompliancePolicy(state, {ip_check_enabled: true}, LATER)
  for (const [candidateState, id] of [[state, 'demo-001'], [state, 'demo-002'], [state, 'demo-003'], [state, 'demo-004'], [ipOn, 'demo-001']]) {
    const result = rejectRecord(candidateState, id, '审核员A', '  不符合上架要求，退回修改  ', LATER)
    assert.equal(result.ok, true, `${id} 应可驳回`)
    assert.equal(result.duplicate, false)
    assert.equal(result.review.decision, 'reject')
    assert.equal(result.review.reviewed_by, '审核员A')
    assert.equal(result.review.reviewed_at, LATER)
    assert.equal(result.review.reason, '不符合上架要求，退回修改')
    assert.equal(result.review.print_code, undefined)
    assert.equal(result.state.next_code_number, candidateState.next_code_number, '驳回不推进编号序列')
    assert.equal(result.state.next_code_number, START_CODE_NUMBER)
    assert.equal(result.record.review?.decision, 'reject')
    assert.equal(result.state.records.find(item => item.id === id).review.reason, '不符合上架要求，退回修改')
  }
  assert.deepEqual(state, snapshot, '驳回不得修改原状态')

  // 同记录重复驳回返回原审核记录；通过后不能改判驳回，驳回后不能通过。
  const rejected = rejectRecord(state, 'demo-002', '审核员A', '图案含受控风险词', LATER)
  assert.equal(rejected.ok, true)
  const duplicate = rejectRecord(rejected.state, 'demo-002', '审核员B', '另一个原因', '2026-12-21T11:00:00Z')
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.state, rejected.state)
  assert.equal(duplicate.review.reviewed_by, '审核员A')
  assert.equal(duplicate.review.reason, '图案含受控风险词')
  const rejectApproved = rejectRecord(approveRecord(state, 'demo-001', '审核员A', LATER).state, 'demo-001', '审核员B', '改判', LATER)
  assert.equal(rejectApproved.ok, false)
  assert.equal(rejectApproved.errors[0].code, 'ALREADY_REVIEWED')
  const approveRejected = approveRecord(rejected.state, 'demo-002', '审核员B', LATER)
  assert.equal(approveRejected.ok, false)
  assert.equal(approveRejected.errors[0].code, 'ALREADY_REVIEWED')

  const missing = rejectRecord(state, 'not-exists', '审核员A', '原因', LATER)
  assert.equal(missing.ok, false)
  assert.equal(missing.errors[0].code, 'NOT_FOUND')
  const noReviewer = rejectRecord(state, 'demo-001', '   ', '原因', LATER)
  assert.equal(noReviewer.ok, false)
  assert.equal(noReviewer.errors[0].code, 'REVIEWER_REQUIRED')
})

test('AC03 通过生成纯数字编码；重复提交不生成第二个编码；原状态不被修改', () => {
  const state = fresh()
  const snapshot = structuredClone(state)
  const first = approveRecord(state, 'demo-001', '审核员A', NOW)
  assert.equal(first.ok, true)
  assert.equal(first.duplicate, false)
  assert.equal(first.print_code, '12588')
  assert.match(first.print_code, /^[0-9]+$/)
  assert.equal(/[A-Za-z@+]/.test(first.print_code), false)
  assert.equal(first.review.decision, 'approve')
  assert.equal(first.review.reviewed_by, '审核员A')
  assert.equal(first.review.reviewed_at, NOW)
  assert.equal(first.review.print_code, '12588')
  assert.equal(first.review.reason, undefined)
  assert.equal(first.state.next_code_number, 12589)
  assert.equal(byId(first.state, 'demo-001').review.print_code, '12588')
  assert.deepEqual(state, snapshot, 'approveRecord 不得修改原状态')
  assert.notEqual(first.state, state)

  const afterFirst = deepFreeze(structuredClone(first.state))
  const repeat = approveRecord(afterFirst, 'demo-001', '审核员B', LATER)
  assert.equal(repeat.ok, true)
  assert.equal(repeat.duplicate, true)
  assert.equal(repeat.print_code, '12588')
  assert.equal(repeat.state, afterFirst)
  assert.equal(repeat.review.reviewed_by, '审核员A')
  assert.equal(repeat.review.reviewed_at, NOW)
  const issued = repeat.state.records.flatMap(item => item.review?.print_code ? [item.review.print_code] : [])
  assert.deepEqual(issued, ['12588'])
  assert.equal(repeat.state.next_code_number, 12589)

  // 第二条合格记录按顺序取得下一个编码，不重复。
  const secondCandidate = {
    ...structuredClone(SEED_CANDIDATES[0]),
    id: 'demo-005',
    design_version_id: 'dv-demo-005',
    title: 'เสื้อยืดเด็ก ลายเรือ',
    print: {name: 'เรือใบ', texts: ['BOAT'], palette: ['#67ddd5'], available: true},
  }
  const twoState = {...state, records: [...state.records, {...secondCandidate, checks: evaluateChecks(secondCandidate, state.policy, NOW)}]}
  const a = approveRecord(twoState, 'demo-001', '审核员A', NOW)
  const b = approveRecord(a.state, 'demo-005', '审核员A', LATER)
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.print_code, '12588')
  assert.equal(b.print_code, '12589')
  assert.notEqual(a.print_code, b.print_code)
  assert.equal(b.state.next_code_number, 12590)

  // 驳回不占号：先驳回再通过仍从原序列开始。
  const rejected = rejectRecord(state, 'demo-002', '审核员A', '风险词', NOW)
  const approvedAfterReject = approveRecord(rejected.state, 'demo-001', '审核员A', LATER)
  assert.equal(approvedAfterReject.ok, true)
  assert.equal(approvedAfterReject.print_code, '12588')
  assert.equal(approvedAfterReject.state.next_code_number, 12589)
})

test('AC03 编码重复与序列损坏时阻止写入并提示', () => {
  const state = fresh()
  const baseRecord = byId(state, 'demo-001')
  const approvedRecord = code => ({
    ...baseRecord,
    review: {id: 'review:dup', decision: 'approve', reviewed_by: '审核员A', reviewed_at: NOW, print_code: code},
  })
  const another = {...approvedRecord('12588'), id: 'demo-dup', design_version_id: 'dv-dup', title: '另一个印花'}
  const duplicateState = {...state, records: [approvedRecord('12588'), another, byId(state, 'demo-004')]}
  const blocked = approveRecord(duplicateState, 'demo-001', '审核员A', LATER)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.state, duplicateState)
  assert.ok(blocked.errors.some(item => item.code === 'DUPLICATE_PRINT_CODE' && hasChinese.test(item.message)))

  // 下一个序号已被占用时顺序跳到未使用编号，不生成重复编码。
  const usedState = {
    ...state,
    records: [
      byId(state, 'demo-001'),
      byId(state, 'demo-004'),
      {...approvedRecord('12588'), id: 'demo-used', design_version_id: 'dv-used', title: '已用号'},
    ],
  }
  const next = approveRecord(usedState, 'demo-001', '审核员A', LATER)
  assert.equal(next.ok, true)
  assert.equal(next.print_code, '12589')
  assert.equal(next.state.next_code_number, 12590)

  for (const next_code_number of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER]) {
    const corruptSequence = {...state, next_code_number}
    const result = approveRecord(corruptSequence, 'demo-001', '审核员A', LATER)
    assert.equal(result.ok, false, `next_code_number=${String(next_code_number)} 应阻止写号`)
    assert.equal(result.state, corruptSequence)
    assert.ok(result.errors.some(item => item.field === 'next_code_number' && item.code === 'SEQUENCE_INVALID'))
  }
})

test('AC04 审核结果、检查状态、策略与编码保存后刷新可恢复', () => {
  const storage = fakeStorage()
  const state = fresh()
  const approved = approveRecord(state, 'demo-001', '审核员A', NOW)
  assert.equal(approved.ok, true)
  const rejected = rejectRecord(approved.state, 'demo-002', '审核员A', '标题含风险词', LATER)
  assert.equal(rejected.ok, true)
  const printOff = updateCompliancePolicy(rejected.state, {print_check_enabled: false}, LATER)
  const saved = saveComplianceState(storage, printOff)
  assert.deepEqual(saved, {ok: true, message: ''})
  assert.ok(storage.map.has(COMPLIANCE_STORAGE_KEY))

  const loaded = loadComplianceState(storage, '2026-12-21T12:00:00Z')
  assert.equal(loaded.reset, false)
  assert.equal(loaded.notice, '')
  assert.deepEqual(loaded.state, printOff)
  assert.equal(byId(loaded.state, 'demo-001').review.decision, 'approve')
  assert.equal(byId(loaded.state, 'demo-001').review.print_code, '12588')
  assert.equal(byId(loaded.state, 'demo-001').review.reviewed_by, '审核员A')
  assert.equal(byId(loaded.state, 'demo-002').review.decision, 'reject')
  assert.equal(byId(loaded.state, 'demo-002').review.reason, '标题含风险词')
  assert.equal(byId(loaded.state, 'demo-002').review.print_code, undefined)
  assert.equal(loaded.state.policy.print_check_enabled, false)
  assert.equal(loaded.state.next_code_number, 12589)
  // 已终审记录保留历史检查快照。
  assert.equal(byId(loaded.state, 'demo-001').checks.print.state, 'clear')
  const storedCodes = loaded.state.records.flatMap(item => item.review?.print_code ? [item.review.print_code] : [])
  assert.deepEqual(storedCodes, ['12588'])
})

test('AC04 损坏本地数据清理并提示；缺失或读取失败安全回退初始演示记录', () => {
  const storage = fakeStorage()
  const freshState = loadComplianceState(storage, NOW)
  assert.equal(freshState.reset, false)
  assert.equal(freshState.notice, '')
  assert.deepEqual(freshState.state, createInitialComplianceState(NOW))

  const corrupt = fakeStorage({[COMPLIANCE_STORAGE_KEY]: '{not-json'})
  const jsonBroken = loadComplianceState(corrupt, NOW)
  assert.equal(jsonBroken.reset, true)
  assert.ok(hasChinese.test(jsonBroken.notice))
  assert.match(jsonBroken.notice, /损坏|清除/)
  assert.ok(corrupt.removed.includes(COMPLIANCE_STORAGE_KEY))
  assert.equal(corrupt.map.has(COMPLIANCE_STORAGE_KEY), false)
  assert.equal(byId(jsonBroken.state, 'demo-001').review, undefined)
  assert.equal(jsonBroken.state.next_code_number, START_CODE_NUMBER)

  const base = fresh()
  const approved = approveRecord(base, 'demo-001', '审核员A', NOW).state
  const rejected = rejectRecord(base, 'demo-002', '审核员A', '风险', NOW).state
  const make = mutate => {
    const copy = structuredClone(base)
    mutate(copy)
    return copy
  }
  const invalidStates = [
    make(s => { s.version = 2 }),
    make(s => { s.policy.print_check_enabled = 'yes' }),
    make(s => { s.next_code_number = 0 }),
    make(s => { s.records = {} }),
    make(s => { s.records.push(structuredClone(s.records[0])) }),
    make(s => { s.records[0].checks.title.state = 'weird' }),
    make(s => { s.records[0].checks.title.hits = 'TESTMARK' }),
    make(s => { s.records[0].review = {id: 'r', decision: 'approve', reviewed_by: 'A', reviewed_at: NOW} }),
    make(s => { s.records[0].review = {id: 'r', decision: 'reject', reviewed_by: 'A', reviewed_at: NOW} }),
    make(s => { s.records[0].review = {id: 'r', decision: 'reject', reviewed_by: 'A', reviewed_at: NOW, reason: 'x', print_code: '12588'} }),
    make(s => { s.records[0] = structuredClone(approved.records[0]); s.records[1] = {...structuredClone(approved.records[0]), id: 'dup', design_version_id: 'dv-dup'} }),
    make(s => { s.records = [structuredClone(rejected.records[1])]; s.records[0].review.decision = 'approve'; s.records[0].review.print_code = '' }),
  ]
  for (const invalid of invalidStates) {
    const store = fakeStorage({[COMPLIANCE_STORAGE_KEY]: JSON.stringify(invalid)})
    const result = loadComplianceState(store, LATER)
    assert.equal(result.reset, true, `损坏状态应被清除: ${JSON.stringify(invalid).slice(0, 120)}`)
    assert.ok(hasChinese.test(result.notice))
    assert.match(result.notice, /损坏|重复编码|清除/)
    assert.ok(store.removed.includes(COMPLIANCE_STORAGE_KEY))
    assert.equal(store.map.has(COMPLIANCE_STORAGE_KEY), false)
    assert.equal(result.state.records.some(item => item.review), false)
    assert.equal(result.state.next_code_number, START_CODE_NUMBER)
  }

  assert.equal(approveRecord(base, 'demo-001', '审核员A', NOW).ok, true)
  assert.equal(rejected.records[1].review.decision, 'reject')

  const readFail = fakeStorage()
  readFail.failGet = true
  const failedRead = loadComplianceState(readFail, NOW)
  assert.equal(failedRead.reset, true)
  assert.ok(hasChinese.test(failedRead.notice))
  assert.equal(failedRead.state.records.length, 4)

  const noStorage = loadComplianceState(null, NOW)
  assert.equal(noStorage.reset, false)
  assert.ok(hasChinese.test(noStorage.notice))
  assert.equal(noStorage.state.records.length, 4)
})

test('AC04 存储写入失败返回中文提示且不产生静默成功', () => {
  const state = fresh()
  const storage = fakeStorage()
  storage.failSet = true
  const saved = saveComplianceState(storage, state)
  assert.equal(saved.ok, false)
  assert.ok(hasChinese.test(saved.message))
  assert.match(saved.message, /无法写入|未保存/)
  assert.equal(storage.map.has(COMPLIANCE_STORAGE_KEY), false)
  const noStorage = saveComplianceState(null, state)
  assert.equal(noStorage.ok, false)
  assert.ok(hasChinese.test(noStorage.message))
  // 写入失败时页面不会更新内存状态；原状态保持未审核。
  assert.equal(byId(state, 'demo-001').review, undefined)
})

test('AC03 纯函数确定性、冻结输入无副作用且开关重算保留已终审快照', () => {
  const frozenState = deepFreeze(fresh())
  const printOff = updateCompliancePolicy(frozenState, {print_check_enabled: false}, LATER)
  assert.equal(byId(printOff, 'demo-001').checks.print.state, 'skipped')
  assert.equal(byId(frozenState, 'demo-001').checks.print.state, 'clear', '冻结原状态未被修改')
  assert.equal(updateCompliancePolicy(frozenState, {}, LATER), frozenState)

  const approved = approveRecord(frozenState, 'demo-001', '审核员A', NOW)
  assert.equal(approved.ok, true)
  const refreshed = refreshComplianceChecks(deepFreeze(approved.state), '2026-12-21T11:00:00Z')
  assert.notEqual(refreshed, approved.state)
  assert.deepEqual(byId(refreshed, 'demo-001'), byId(approved.state, 'demo-001'), '已终审记录检查快照与审核记录不被重算覆盖')
  assert.equal(byId(refreshed, 'demo-002').checks.title.checked_at, '2026-12-21T11:00:00Z')
  assert.equal(approved.state.next_code_number, 12589)

  // 同一输入重复计算结果一致。
  const a = evaluateChecks(SEED_CANDIDATES[0], DEFAULT_POLICY, NOW)
  const b = evaluateChecks(SEED_CANDIDATES[0], DEFAULT_POLICY, NOW)
  assert.deepEqual(a, b)
  assert.equal(a.title.state, 'clear')
  assert.equal(a.print.state, 'clear')
  const title = evaluateTitleCheck(SEED_CANDIDATES[1], DEFAULT_POLICY, NOW)
  const print = evaluatePrintCheck(SEED_CANDIDATES[1], DEFAULT_POLICY, NOW)
  assert.equal(title.state, 'flagged')
  assert.equal(print.state, 'clear')
  assert.ok(hasChinese.test(title.reason))
  assert.ok(hasChinese.test(print.reason))
})

test('AC04 无真实服务调用，页面调用核心模块且 App 注册合规入口', () => {
  const engine = readFileSync(new URL('../../renderer/compliance/engine.ts', import.meta.url), 'utf8')
  const page = readFileSync(new URL('../../renderer/CompliancePage.vue', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../../renderer/App.vue', import.meta.url), 'utf8')
  for (const [name, source] of [['engine.ts', engine], ['CompliancePage.vue', page]]) {
    for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'axios', 'http://', 'https://']) {
      assert.equal(source.includes(forbidden), false, `${name} 不应包含真实网络调用 ${forbidden}`)
    }
  }
  assert.ok(page.includes('本地单设备演示'))
  assert.ok(page.includes('跨设备'))
  assert.ok(page.includes('approveRecord'))
  assert.ok(page.includes('rejectRecord'))
  assert.ok(page.includes('updateCompliancePolicy'))
  assert.ok(page.includes('loadComplianceState'))
  assert.ok(page.includes('saveComplianceState'))
  assert.ok(page.includes('approvalBlockers'))
  assert.ok(app.includes('CompliancePage'))
  assert.ok(app.includes('#/compliance'))
  assert.ok(app.includes("page==='compliance'"))
  assert.ok(app.includes('ShieldCheck'))
})
