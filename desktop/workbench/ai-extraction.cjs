// AI 抠图任务：复用服务端创作队列和算舟请求，但不经过本地 Python 抠图。
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function runAIExtraction({api, signal, source, revision, onCreated, onProgress}) {
  const created = await api('/sources/extract-ai', 'POST', {id: source, revision});
  const id = created?.id;
  if (!id) throw new Error('AI 抠图任务创建失败');
  onCreated?.(id);

  const started = Date.now();
  while (!signal.aborted) {
    const job = await api('/generations/' + encodeURIComponent(id));
    const step = Array.isArray(job?.steps) ? job.steps[0] : null;
    const state = step?.state || job?.state || 'running';
    const progress = Number.isFinite(step?.progress) ? step.progress : Math.min(92, 10 + Math.floor((Date.now() - started) / 5000));
    onProgress?.(progress);
    if (state === 'succeeded') {
      if (!step?.result?.faces?.length) throw new Error('AI 抠图完成但没有返回有效印花');
      await api('/generations/' + encodeURIComponent(id) + '/adopt', 'POST', {steps: [step.id]});
      onProgress?.(100);
      return {status: 'succeeded', images: [], generation_id: id};
    }
    if (['failed', 'cancelled'].includes(state)) {
      throw new Error(step?.error || 'AI 抠图处理失败');
    }
    if (state === 'uncertain') {
      throw new Error(step?.error || 'AI 抠图结果待核对，未自动重复提交');
    }
    await sleep(2200);
  }
  throw new Error('用户取消 AI 抠图');
}

module.exports = {runAIExtraction};
