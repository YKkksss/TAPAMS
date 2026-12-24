import assert from 'node:assert/strict'
import test from 'node:test'
import { runAIExtraction } from '../../workbench/ai-extraction.cjs'

test('AI 抠图成功时轮询生成任务并自动入库候选', async () => {
  const calls = []
  let reads = 0
  const api = async (path, method, body) => {
    calls.push({path, method, body})
    if (path === '/sources/extract-ai') return {id: 'generation-1'}
    if (path === '/generations/generation-1') {
      reads++
      return reads === 1
        ? {state: 'running', steps: [{id: 'step-1', state: 'running'}]}
        : {state: 'succeeded', steps: [{id: 'step-1', state: 'succeeded', result: {faces: [{side: 'front'}]}}]}
    }
    if (path === '/generations/generation-1/adopt') return {id: 'version-1'}
    throw new Error('unexpected api call: ' + path)
  }
  const result = await runAIExtraction({api, signal: new AbortController().signal, source: 'source-1', revision: 2})
  assert.equal(result.status, 'succeeded')
  assert.deepEqual(calls.map(call => call.path), [
    '/sources/extract-ai', '/generations/generation-1', '/generations/generation-1', '/generations/generation-1/adopt'
  ])
  assert.deepEqual(calls[0].body, {id: 'source-1', revision: 2})
  assert.deepEqual(calls.at(-1).body, {steps: ['step-1']})
})

test('AI 抠图失败时透传服务端失败原因且不自动重发', async () => {
  const api = async (path) => {
    if (path === '/sources/extract-ai') return {id: 'generation-2'}
    return {state: 'failed', steps: [{id: 'step-2', state: 'failed', error: '算舟拒绝请求'}]}
  }
  await assert.rejects(
    runAIExtraction({api, signal: new AbortController().signal, source: 'source-2', revision: 1}),
    /算舟拒绝请求/
  )
})
