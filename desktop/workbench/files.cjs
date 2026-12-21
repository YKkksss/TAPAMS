const {randomUUID, createHash} = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const {uuid} = require('./executor.cjs');

const limit = 64 * 1024 * 1024;
const sha = data => createHash('sha256').update(data).digest('hex');
function verify(ok) {
  if (!ok) throw Error('integrity');
}
function mime(data) {
  if (data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  throw Error('integrity');
}

function createFiles({api, signal, dialogs, update, storageOrigin, transport = fetch, source}) {
  let job, active;
  function send(state, progress, error) {
    update({file:{name:job.name, id:job.ready ? job.id : undefined, state, progress, error}});
  }
  async function direct(ticket, method, cancel, body) {
    const addr = new URL(body ? ticket.upload_url : ticket.download_url);
    verify(addr.origin === storageOrigin && !addr.username && !addr.password &&
      (addr.protocol === 'https:' || storageOrigin === 'http://192.168.110.86:19000' || addr.hostname === '127.0.0.1'));
    verify(Date.parse(ticket.expires_at) > Date.now());
    const response = await transport(addr, {
      method, body, signal:AbortSignal.any([cancel, AbortSignal.timeout(90000)]),
      headers:body ? {'Content-Type':job.meta.mime_type} : {}, redirect:'error', credentials:'omit'
    });
    if (!response.ok) throw Error('transfer');
    return response;
  }

  async function upload(cancel) {
    send('uploading', 5);
    const file = await fs.open(job.path,'r');
    let data;
    try {
      const stat = await file.stat();
      verify(stat.isFile() && stat.size > 0 && stat.size <= limit);
      data = Buffer.alloc(stat.size);
      verify((await file.read(data)).bytesRead === data.length);
    } finally { await file.close(); }
    const digest = sha(data);
    verify(!job.meta || job.meta.sha256 === digest);
    job.meta = {kind:'source',mime_type:mime(data),size_bytes:data.length,sha256:digest};
    const opts = {signal:cancel};
    if (source && await source.exists(digest,opts)) return;
    let status;
    if (job.id) status = await api('/assets/' + job.id, 'GET', undefined, opts);
    if (status?.state !== 'ready') {
      if (!job.sent) {
        const ticket = await api('/assets/uploads','POST',job.meta,{...opts,key:job.key});
        verify(ticket?.method === 'PUT' && uuid.test(ticket.asset_id) && (!job.id || ticket.asset_id === job.id));
        job.id = ticket.asset_id;
        send('uploading', 25);
        await direct(ticket,'PUT',cancel,data);
        job.sent = true;
      }
      send('verifying', 85);
      status = await api('/assets/' + job.id + '/complete','POST',undefined,opts);
    }
    verify(status?.id === job.id && status.state === 'ready' && status.sha256 === digest && status.size_bytes === data.length);
    if (source) await source.complete(data,status,opts);
    job.ready = true;
    send('ready',100);
  }

  async function receive(cancel) {
    verify(uuid.test(job.id) && job.meta.size_bytes>0 && job.meta.size_bytes<=limit);
    const ticket = await api('/assets/' + job.id + '/download','POST',undefined,{signal:cancel});
    verify(ticket?.asset_id === job.id);
    const response = await direct(ticket,'GET',cancel);
    const data = Buffer.alloc(job.meta.size_bytes);
    let offset = 0, progress = 0;
    for await (const chunk of response.body) {
      verify(offset + chunk.length <= data.length);
      data.set(chunk,offset);
      offset += chunk.length;
      const percent = Math.floor(offset * 100 / data.length);
      if (!source && percent >= progress + 5) send('downloading',progress = percent);
    }
    verify(offset === data.length && sha(data) === job.meta.sha256);
    cancel.throwIfAborted();
    return data;
  }

  async function download(cancel) {
    const ext = job.meta.mime_type === 'image/png' ? '.png' : '.jpg';
    const save = await dialogs.save(job.id + ext);
    if (!save) return;
    cancel.throwIfAborted();
    verify(path.extname(save).toLowerCase() === ext);
    send('downloading',0);
    const data = await receive(cancel);
    // 不覆盖已有文件；只在完成校验后写出。
    const target = await fs.open(save,'wx');
    try { await target.writeFile(data); }
    catch (error) {
      await target.close();
      await fs.unlink(save).catch(() => {});
      throw error;
    }
    await target.close();
    send('saved',100);
  }

  if (source) {
    job=source.job;
    return source.preview ? receive : upload;
  }
  return async function transfer(action) {
    if (action === 'cancel') { active?.abort(); return; }
    if (active || signal.aborted) return;
    active = new AbortController();
    const cancel = AbortSignal.any([signal, active.signal]);
    try {
      if (action === 'choose') {
        const selected = await dialogs.open();
        if (!selected || cancel.aborted) return;
        job = {path:selected,name:path.basename(selected),key:randomUUID()};
      }
      if (!job) return;
      if (action === 'download' && job.ready) await download(cancel);
      else if (!job.ready && action !== 'download') await upload(cancel);
    } catch (error) {
      if (job && !signal.aborted) send(cancel.aborted ? 'cancelled':'failed',0,
        error.code === 'EEXIST' ? 'exists' : error.message === 'integrity' ? 'integrity':'transfer');
    } finally { active = undefined; }
  };
}

// 受控资产回传/读取共用同一来源、协议、有效期和摘要核对。
function directAddress(value, storageOrigin) {
  verify(typeof storageOrigin === 'string' && storageOrigin.length > 0);
  const addr = new URL(value);
  verify(addr.origin === storageOrigin && !addr.username && !addr.password &&
    (addr.protocol === 'https:' || storageOrigin === 'http://192.168.110.86:19000' ||
     addr.hostname === '127.0.0.1'));
  return addr;
}

function ticketExpiry(ticket) {
  verify(typeof ticket?.expires_at === 'string' && Date.parse(ticket.expires_at) > Date.now());
}

async function fetchAsset({api, id, signal}) {
  verify(uuid.test(id) && typeof api === 'function');
  const asset = await api('/assets/' + id, 'GET', undefined, signal ? {signal} : {});
  verify(asset && asset.id === id && typeof asset.kind === 'string' &&
    typeof asset.state === 'string' && asset.kind.length > 0);
  if (asset.sha256 !== undefined) verify(typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/.test(asset.sha256));
  if (asset.size_bytes !== undefined) verify(Number.isSafeInteger(asset.size_bytes) &&
    asset.size_bytes > 0 && asset.size_bytes <= limit);
  if (asset.width_px !== undefined) verify(Number.isSafeInteger(asset.width_px) && asset.width_px > 0);
  if (asset.height_px !== undefined) verify(Number.isSafeInteger(asset.height_px) && asset.height_px > 0);
  return asset;
}

async function downloadAsset({api, asset, signal, storageOrigin, transport = fetch}) {
  verify(asset && uuid.test(asset.id) && asset.state === 'ready' &&
    typeof asset.mime_type === 'string' && asset.mime_type.startsWith('image/') &&
    typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/.test(asset.sha256) &&
    Number.isSafeInteger(asset.size_bytes) && asset.size_bytes > 0 && asset.size_bytes <= limit);
  const cancel = signal || new AbortController().signal;
  cancel.throwIfAborted();
  const ticket = await api('/assets/' + asset.id + '/download', 'POST', undefined, {signal: cancel});
  verify(ticket?.asset_id === asset.id);
  const addr = directAddress(ticket.download_url, storageOrigin);
  ticketExpiry(ticket);
  const response = await transport(addr, {
    method: 'GET', signal: AbortSignal.any([cancel, AbortSignal.timeout(90000)]),
    headers: {}, redirect: 'error', credentials: 'omit'
  });
  verify(response.ok && response.body);
  const data = Buffer.alloc(asset.size_bytes);
  let offset = 0;
  for await (const chunk of response.body) {
    verify(offset + chunk.length <= data.length);
    data.set(chunk, offset);
    offset += chunk.length;
  }
  cancel.throwIfAborted();
  verify(offset === data.length && sha(data) === asset.sha256);
  return data;
}

async function uploadArtifact({api, bytes, kind, mimeType, key, signal, storageOrigin, transport = fetch}) {
  verify(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= limit &&
    kind === 'print_art' && mimeType === 'image/png' && uuid.test(key));
  verify(Buffer.from(bytes.buffer, bytes.byteOffset, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
  const cancel = signal || new AbortController().signal;
  cancel.throwIfAborted();
  const digest = sha(bytes);
  const meta = {kind, mime_type: mimeType, size_bytes: bytes.byteLength, sha256: digest};
  const ticket = await api('/assets/uploads', 'POST', meta, {key, signal: cancel});
  verify(ticket?.method === 'PUT' && uuid.test(ticket.asset_id));
  const addr = directAddress(ticket.upload_url, storageOrigin);
  ticketExpiry(ticket);
  cancel.throwIfAborted();
  const response = await transport(addr, {
    method: 'PUT', body: bytes,
    signal: AbortSignal.any([cancel, AbortSignal.timeout(90000)]),
    headers: {'Content-Type': mimeType}, redirect: 'error', credentials: 'omit'
  });
  verify(response.ok);
  cancel.throwIfAborted();
  const complete = await api('/assets/' + ticket.asset_id + '/complete', 'POST', undefined, {signal: cancel});
  verify(complete?.id === ticket.asset_id && complete.state === 'ready' && complete.kind === kind &&
    complete.mime_type === mimeType && complete.sha256 === digest && complete.size_bytes === bytes.byteLength);
  if (complete.width_px !== undefined) verify(Number.isSafeInteger(complete.width_px) && complete.width_px > 0);
  if (complete.height_px !== undefined) verify(Number.isSafeInteger(complete.height_px) && complete.height_px > 0);
  return complete;
}
module.exports = {createFiles, fetchAsset, downloadAsset, uploadArtifact};
