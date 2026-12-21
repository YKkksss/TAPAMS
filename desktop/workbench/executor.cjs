const {randomUUID} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// 仅由本机内置模块注册。浏览器写操作必须等单独的许可流程接入。
function createExecutor({api, handlers = {}, signal, update, retryMs = 1500}) {
  const capabilities = ['extract', 'compose', 'recognize_text', 'browser_read']
    .filter(key => typeof handlers[key] === 'function');
  let running = false;
  let requestKey;

  async function attempt(task) {
    const {step_id, attempt_id, generation, lease_token, capability, input} = task;
    let until = task.localDeadline;
    if (!uuid.test(step_id) || !uuid.test(attempt_id) || !Number.isSafeInteger(generation) ||
        generation < 1 || typeof lease_token !== 'string' || !lease_token ||
        !capabilities.includes(capability) || !Number.isFinite(until) || until <= performance.now()) throw Error('invalid');

    const lease = {attempt_id, generation, lease_token};
    const local = new AbortController();
    const active = AbortSignal.any([signal, local.signal]);
    const base = '/device-tasks/' + step_id;
    let progress = 0;
    let deadline;
    const guard = () => {
      active.throwIfAborted();
      if (performance.now() >= until) throw Error('expired');
    };
    const watch = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => local.abort(), Math.max(0, until - performance.now()));
    };
    const renew = async () => {
      while (!active.aborted) {
        await delay(Math.max(20, (until - performance.now()) / 3), undefined, {signal:active});
        guard();
        const next = await api(base + '/heartbeat', 'POST', {...lease, progress}, {signal:active});
        guard();
        if (next?.generation !== generation || next.step_id !== step_id ||
            !Number.isFinite(next.localDeadline) || next.localDeadline <= performance.now()) throw Error('lost');
        until = next.localDeadline;
        watch();
      }
    };
    watch();
    const renewing = renew().catch(() => local.abort());
    try {
      guard();
      update({task:'running', progress});
      let result;
      try {
        result = await handlers[capability](input, {
          signal:active, guard,
          report(value) {
            guard();
            if (!Number.isInteger(value) || value < progress || value > 99) return;
            progress = value;
            update({progress});
          }
        });
        if (!['succeeded','failed','waiting_human','uncertain'].includes(result?.outcome)) throw Error('invalid');
      } catch {
        guard();
        result = {outcome:'failed', error_code:'LOCAL_FAILURE', reason:'本地步骤执行失败'};
      }
      // 网络异常只重传同一尝试、同一份结果，绝不重跑本机处理器。
      const body = {...result, ...lease};
      for (let i = 0; ; i++) {
        guard();
        try {
          const saved = await api(base + '/result', 'POST', body, {signal:active});
          if (saved?.id !== step_id || saved.generation !== generation) throw Error('invalid');
          update({task:'idle', progress:0});
          return;
        } catch (err) {
          if (i >= 2 || ['invalid','denied','expired','input','conflict'].includes(err.message)) throw err;
          await delay(retryMs, undefined, {signal:active});
        }
      }
    } finally {
      clearTimeout(deadline);
      local.abort();
      await renewing;
    }
  }

  async function wake() {
    if (running || signal.aborted || !capabilities.length) return;
    running = true;
    try {
      requestKey ??= randomUUID();
      const next = await api('/device-tasks/claim', 'POST', {available_capabilities:capabilities}, {key:requestKey,signal});
      requestKey = undefined;
      if (next && !signal.aborted) await attempt(next);
    } catch (error) {
      if (['conflict','input','expired','denied'].includes(error.message)) requestKey = undefined;
      if (!signal.aborted) update({task:'interrupted'});
    } finally { running = false; }
  }
  return {capabilities,wake};
}
module.exports = {createExecutor,uuid};
