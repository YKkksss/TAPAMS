import assert from 'node:assert/strict'
import test from 'node:test'
import {collectTemuImageUrls,normalizeTemuItem,readCollectionList} from '../../renderer/temu-response.js'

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

test('历史记录图片为空时归一化为空数组，不能导致列表渲染崩溃', () => {
  assert.deepEqual(normalizeTemuItem({id: 'old', image_urls: null}), {id: 'old', image_urls: []})
  assert.deepEqual(normalizeTemuItem({id: 'mixed', image_urls: ['https://img.example/a.jpg', null, 1]}), {id: 'mixed', image_urls: ['https://img.example/a.jpg']})
})

test('保留后端返回的对象存储签名图片 URL', () => {
  const signed = 'https://tapams-assets.cn-nb2.rains3.com/org/test/temu-images/a?X-Amz-Signature=redacted'
  assert.deepEqual(normalizeTemuItem({id: 'signed', image_urls: [signed]}).image_urls, [signed])
})

test('从妙手详情 imgUrls 和 CDN 字段提取图片', () => {
  const detail = {data: {editCommonCollectBoxDetail: {imgUrls: ['https://img.kwcdn.com/product/abc?x=1'], colorMap: {black: {imgUrl: 'https://cdn.example.com/black-image'}}}}}
  assert.deepEqual(collectTemuImageUrls(detail), ['https://img.kwcdn.com/product/abc?x=1', 'https://cdn.example.com/black-image'])
  assert.deepEqual(normalizeTemuItem({image_urls: [], detail}).image_urls, ['https://img.kwcdn.com/product/abc?x=1', 'https://cdn.example.com/black-image'])
})
