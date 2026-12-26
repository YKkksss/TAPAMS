import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'

test('选品详情弹窗内展示错误提示与提交中状态，避免弹窗遮挡导致无反馈', async () => {
  const sourcing = await readFile(new URL('../../renderer/SourcingPage.vue', import.meta.url), 'utf8')
  const dialogMatch = sourcing.match(/<dialog ref="detailDialog"[\s\S]*?<\/dialog>/)
  assert.ok(dialogMatch, 'SourcingPage.vue 缺少 detailDialog 弹窗')
  const dialog = dialogMatch[0]

  // EchoTik 与 Temu 两个弹窗模板都必须在弹窗内部展示错误告警，否则被原生 backdrop 遮挡。
  const alertMatches = dialog.match(/class="notice danger dialog-notice" role="alert"/g) || []
  assert.equal(alertMatches.length, 2, 'EchoTik 和 Temu 详情弹窗都应内嵌错误告警')

  // 提交中按钮文案应明确反馈，且重复提交时按钮处于禁用状态。
  const submittingMatches = dialog.match(/extracting\?'提交中…':'提取印花'/g) || []
  assert.equal(submittingMatches.length, 2, 'EchoTik 和 Temu 详情弹窗提取按钮应显示提交中状态')

  // 重新打开详情弹窗时应清理上一次残留的错误提示。
  assert.match(sourcing, /function openDetail\([^)]*\)\{error\.value='';/)
  assert.match(sourcing, /function openTemuDetail\([^)]*\)\{error\.value='';/)

  // 重复抠图确认后应携带 allow_duplicate: true 重新提交。
  assert.match(sourcing, /result\.code==='EXTRACTION_ALREADY_SUCCEEDED'/)
  assert.match(sourcing, /result=await call\(true\)/)
})

test('任务中心区分抠图批次中的 AI 抠图分析与 AI 抠取印花步骤文案', async () => {
  const inbox = await readFile(new URL('../../renderer/InboxPage.vue', import.meta.url), 'utf8')
  assert.match(
    inbox,
    /const remoteStepKind=\(row:Batch,kind:string\)=>row\.kind==='generate'&&row\.mode==='extract'\?\(kind==='extract'\?'AI 抠图分析':kind==='generate'\?'AI 抠取印花':kinds\[kind\]\|\|kind\):kinds\[kind\]\|\|kind/,
  )
})
