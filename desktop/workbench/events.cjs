const {createParser} = require('eventsource-parser');
const {setTimeout: delay} = require('node:timers/promises');

// 游标仅属于当前会话，不将事件载荷、签名或租约转发到页面。
async function subscribe({api, signal, update, snapshot, wake, backoff = 1000}) {
  let cursor = '';
  let wait = backoff;
  while (!signal.aborted) {
    const stream = new AbortController();
    const active = AbortSignal.any([signal, stream.signal]);
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stream.abort(), 40000);
    };
    try {
      arm();
      const response = await api('/events','GET',undefined,{stream:true,cursor,signal:active});
      if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) throw Error('invalid');
      update({events:'online'});
      snapshot();
      const parser = createParser({
        onEvent({event,id}) {
          if (event === 'snapshot.required') cursor = '';
          else if (/^evt-[0-9]+$/.test(id)) cursor = id;
          if (event === 'device-task.available') wake();
          else snapshot();
        }
      });
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        active.throwIfAborted();
        arm();
        wait = backoff;
        parser.feed(chunk);
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      clearTimeout(timer);
      stream.abort();
    }
    if (signal.aborted) return;
    update({events:'offline'});
    await delay(wait, undefined, {signal}).catch(() => {});
    wait = Math.min(wait * 2, 30000);
  }
}
module.exports = {subscribe};
