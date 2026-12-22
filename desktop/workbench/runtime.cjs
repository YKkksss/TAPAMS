const {createExecutor} = require('./executor.cjs');
const {createFiles} = require('./files.cjs');
const {preview} = require('./classify.cjs');
const {createSourcing} = require('./sourcing.cjs');
const {subscribe} = require('./events.cjs');

function startRuntime({api,user,version,handlers,dialogs,storageOrigin,notify,transport,heartbeatMs=30000}) {
  const controller = new AbortController();
  const {signal} = controller;
  const state = {events:'connecting',task:'idle',progress:0};
  const allowed = name => user.permissions.includes(name);
  const update = patch => {
    if (signal.aborted) return;
    Object.assign(state,patch);
    notify({state:{...state}});
  };
  let pending;
  function snapshot() {
    if (pending || signal.aborted) return;
    pending = setTimeout(() => { pending = undefined; notify({snapshot:true}); },250);
  }
  const executor = createExecutor({api,signal,update,
    handlers:['devicePresence','claimTask','renewTask','returnTask'].every(allowed) ? handlers : {}});
  const files = createFiles({api,signal,dialogs,storageOrigin,transport,update});
  // 只在当前会话复用缩略图；大底图逐张下载和解码，不占用登录、退出队列。
  const thumbnails = new Map();
  let previewQueue = Promise.resolve();
  async function loadPreview(id) {
    signal.throwIfAborted();
    const meta = await api('/assets/'+id);
    if (meta?.id !== id || meta.state !== 'ready' || !['template','print_art'].includes(meta.kind) ||
        !['image/png','image/jpeg'].includes(meta.mime_type) ||
        !(meta.width_px > 0 && meta.height_px > 0 && meta.width_px*meta.height_px <= 32000000)) {
      throw Error('integrity');
    }
    const receive = createFiles({api,signal,storageOrigin,transport,source:{preview:true,job:{id,meta}}});
    const bytes = await receive(signal);
    const image = require('electron').nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw Error('integrity');
    return preview(image,384);
  }
  function assetPreview(id) {
    if (thumbnails.has(id)) return thumbnails.get(id);
    const result = previewQueue.then(()=>loadPreview(id));
    thumbnails.set(id,result);
    if (thumbnails.size > 48) thumbnails.delete(thumbnails.keys().next().value);
    previewQueue = result.then(()=>{},()=>{
      if (thumbnails.get(id) === result) thumbnails.delete(id);
    });
    return result;
  }
  let timer;
  async function presence() {
    if (!allowed('devicePresence')) return;
    const device = await api('/devices/current/heartbeat','POST',{client_version:version,capabilities:executor.capabilities});
    if (device?.id !== user.device_id || typeof device.state !== 'string') throw Error('invalid');
    update({device:device.state,lastSeen:device.last_seen_at});
  }
  async function tick() {
    try {
      await presence();
      if (state.events !== 'online') snapshot();
      if (state.device === 'active' || state.device === 'online') executor.wake();
    } catch { update({device:'offline'}); }
    if (!signal.aborted) timer = setTimeout(tick,heartbeatMs).unref();
  }
  return {
    state, presence, assetPreview,
    source:createSourcing({api,signal,dialogs,storageOrigin,transport,update,allowed}),
    start() {
      timer = setTimeout(tick,heartbeatMs).unref();
      if (allowed('subscribeEvents')) subscribe({api,signal,update,snapshot,wake:executor.wake});
      else update({events:'disabled'});
      executor.wake();
    },
    transfer(action) {
      if (action === 'cancel' || (action === 'download' ? allowed('assetDownload') :
          allowed('assetUpload') && allowed('assetComplete') && allowed('assetRead'))) {
        void files(action);
        return true;
      }
      return false;
    },
    stop() {
      controller.abort();
      thumbnails.clear();
      clearTimeout(timer);
      clearTimeout(pending);
    },
    signal
  };
}
module.exports = {startRuntime};
