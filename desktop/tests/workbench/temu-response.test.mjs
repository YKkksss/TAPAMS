import assert from 'node:assert/strict'
import test from 'node:test'
import {readCollectionList} from '../../renderer/temu-response.js'

test('解析妙手网页接口的顶层 detailList', () => {
  const row = {commonCollectBoxDetailId: '4233394525', status: 'success'}
  assert.deepEqual(readCollectionList({result: 'success', detailList: [row], total: 1}), [row])
})

test('兼容开放平台文档中的 data.detailList，并拒绝异常响应', () => {
  const row = {commonCollectBoxDetailId: 'legacy'}
  assert.deepEqual(readCollectionList({data: {detailList: [row]}}), [row])
  assert.deepEqual(readCollectionList({result: 'success'}), [])
  assert.deepEqual(readCollectionList(null), [])
})
