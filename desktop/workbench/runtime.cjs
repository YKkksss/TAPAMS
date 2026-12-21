const {createExecutor} = require('./executor.cjs');
const {createFiles} = require('./files.cjs');
const {createSourcing} = require('./sourcing.cjs');
const {subscribe} = require('./events.cjs');
const {createDesignRuntime} = require('./design-runtime.cjs');

function startRuntime({api,user,version,handlers,dialogs,storageOrigin,notify,transport,heartbeatMs=30000,extraction,onDesign}) {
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
  const design = createDesignRuntime({api,signal,allowed,storageOrigin,transport,extraction});
  onDesign?.(design);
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
    state, presence,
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
      clearTimeout(timer);
      clearTimeout(pending);
      onDesign?.(null);
    },
    signal
  };
}
module.exports = {startRuntime};
