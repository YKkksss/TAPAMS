import {test} from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {normalizeDesktopImage} from '../../workbench/runtime.cjs'

test('非常规图片预览统一转换为 PNG', async () => {
  const png = await sharp({
    create: {width: 4, height: 4, channels: 4, background: {r: 20, g: 80, b: 140, alpha: 1}}
  }).png().toBuffer()
  const webp = await sharp(png).webp().toBuffer()
  const normalized = await normalizeDesktopImage(webp, 'image/webp')
  assert.equal(normalized.mime, 'image/png')
  assert.deepEqual(normalized.data.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'))
})

test('PNG 预览不重复转码', async () => {
  const png = await sharp({
    create: {width: 2, height: 2, channels: 4, background: {r: 240, g: 240, b: 240, alpha: 1}}
  }).png().toBuffer()
  const normalized = await normalizeDesktopImage(png, 'image/png')
  assert.equal(normalized.mime, 'image/png')
  assert.strictEqual(normalized.data, png)
})
