const {randomUUID, createHash} = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const sharp = require('sharp');
const {uuid} = require('./executor.cjs');

const limit = 64 * 1024 * 1024;
const sha = data => createHash('sha256').update(data).digest('hex');
function verify(ok) {
  if (!ok) throw Error('integrity');
}
function mime(data) {
  if (data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  const error = Error('unsupported_format');
  error.code = 'unsupported_format';
  throw error;
}

async function normalizeImage(data) {
  if (data.length >= 54 && data.toString('ascii', 0, 2) === 'BM') {
    try {
      const converted = await bmpToPng(data);
      return {data:converted, mime_type:'image/png'};
    } catch {
      const formatError = Error('unsupported_format');
      formatError.code = 'unsupported_format';
      throw formatError;
    }
  }
  try {
    return {data, mime_type:mime(data)};
  } catch (error) {
    if (error?.code !== 'unsupported_format') throw error;
    try {
      // libvips 解码 AVIF、HEIC/HEIF、TIFF、BMP、GIF、SVG 等格式，统一输出无损 PNG。
      // 动画图片只取第一帧，避免把动图作为单张印花提交。
      const converted = await sharp(data, {animated:false, limitInputPixels:32000000})
        .png()
        .toBuffer();
      if (!converted.length || converted.length > limit) {
        const sizeError = Error('size_limit');
        sizeError.code = 'size_limit';
        throw sizeError;
      }
      return {data:converted, mime_type:'image/png'};
    } catch (convertError) {
      if (convertError?.code === 'size_limit') throw convertError;
      const formatError = Error('unsupported_format');
      formatError.code = 'unsupported_format';
      throw formatError;
    }
  }
}

async function bmpToPng(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const dibSize = view.getUint32(14, true);
  if (dibSize < 40) throw Error('unsupported_bmp_header');
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const planes = view.getUint16(26, true);
  const bits = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  const pixelOffset = view.getUint32(10, true);
  if (width <= 0 || rawHeight === 0 || planes !== 1 || compression !== 0 || ![24,32].includes(bits)) {
    throw Error('unsupported_bmp_variant');
  }
  const height = Math.abs(rawHeight);
  const rowSize = Math.ceil(width * bits / 32) * 4;
  if (pixelOffset + rowSize * height > data.length || width * height > 32000000) {
    throw Error('invalid_bmp_size');
  }
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sourceY = rawHeight > 0 ? height - 1 - y : y;
    const row = pixelOffset + sourceY * rowSize;
    for (let x = 0; x < width; x++) {
      const source = row + x * (bits / 8);
      const target = (y * width + x) * 4;
      pixels[target] = data[source + 2];
      pixels[target + 1] = data[source + 1];
      pixels[target + 2] = data[source];
      pixels[target + 3] = bits === 32 ? data[source + 3] : 255;
    }
  }
  return sharp(pixels, {raw:{width, height, channels:4}}).png().toBuffer();
}

function createFiles({api, signal, dialogs, update, storageOrigin, transport = fetch, source}) {
  let job, active;
  function send(state, progress, error) {
    update({file:{name:job.name, id:job.ready ? job.id : undefined, state, progress, error}});
  }
  async function direct(ticket, method, cancel, body) {
    const addr = new URL(body ? ticket.upload_url : ticket.download_url);
    const allowedStorageOrigins = new Set([
      storageOrigin,
      'https://cn-nb2.rains3.com',
      'https://tapams-assets.cn-nb2.rains3.com',
      'https://tapams-temp.cn-nb2.rains3.com',
      'http://107.151.245.182:19000',
      'http://191.40.41.139:19000',
    ]);
    verify(allowedStorageOrigins.has(addr.origin) && !addr.username && !addr.password &&
      (addr.protocol === 'https:' || addr.hostname === '127.0.0.1' ||
        ['http://107.151.245.182:19000', 'http://191.40.41.139:19000'].includes(addr.origin)));
    verify(Date.parse(ticket.expires_at) > Date.now());
    const response = await transport(addr, {
      // 对象存储图片读写统一使用 60 秒超时，与图片 API 请求保持一致。
      method, body, signal:AbortSignal.any([cancel, AbortSignal.timeout(60000)]),
      headers:body ? {'Content-Type':job.meta.mime_type} : {}, redirect:'error', credentials:'omit'
    });
    if (!response.ok) throw Object.assign(Error('transfer'),{status:response.status});
    return response;
  }

  async function upload(cancel) {
    send('uploading', 5);
    const file = await fs.open(job.path,'r');
    let data;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size <= 0) {
        const error = Error('invalid_file');
        error.code = 'invalid_file';
        throw error;
      }
      if (stat.size > limit) {
        const error = Error('size_limit');
        error.code = 'size_limit';
        throw error;
      }
      data = Buffer.alloc(stat.size);
      verify((await file.read(data)).bytesRead === data.length);
    } finally { await file.close(); }
    const normalized = await normalizeImage(data);
    data = normalized.data;
    const digest = sha(data);
    verify(!job.meta || job.meta.sha256 === digest);
    // 任务类型（如 upload）只用于任务中心，不能作为服务端资产类型。
    job.meta = {kind:job.assetKind || 'source',mime_type:normalized.mime_type,size_bytes:data.length,sha256:digest};
    const opts = {signal:cancel};
    if (source && await source.exists(digest,opts)) return;
    let status;
    if (job.id) {
      source?.phase?.('核对上传状态');
      status = await api('/assets/' + job.id, 'GET', undefined, opts);
    }
    // 直传中途断线时，文件可能已到达存储。先尝试核验，只有核验不通过才对同一对象补传。
    if (job.putUnconfirmed && status?.state==='pending') {
      source.phase('核验原图');
      try {
        status = await api('/assets/' + job.id + '/complete','POST',undefined,opts);
      } catch (error) {
        if (error.code!=='ASSET_INTEGRITY_FAILED') throw error;
        job.putUnconfirmed=false;
      }
    }
    if (status?.state !== 'ready') {
      if (!job.sent) {
        source?.phase?.('申请上传凭证');
        const ticket = await api('/assets/uploads','POST',job.meta,{...opts,key:job.key});
        verify(ticket?.method === 'PUT' && uuid.test(ticket.asset_id) && (!job.id || ticket.asset_id === job.id));
        job.id = ticket.asset_id;
        send('uploading', 25);
        source?.phase?.('上传原图到对象存储');
        if (job.manual) job.putUnconfirmed=true;
        await direct(ticket,'PUT',cancel,data);
        if (job.manual) job.putUnconfirmed=false;
        job.sent = true;
      }
      send('verifying', 85);
      source?.phase?.('核验原图');
      try {
        status = await api('/assets/' + job.id + '/complete','POST',undefined,opts);
      } catch (error) {
        if (job.manual && error.code==='ASSET_INTEGRITY_FAILED') job.sent=false;
        throw error;
      }
    }
    verify(status?.id === job.id && status.state === 'ready' && status.sha256 === digest && status.size_bytes === data.length);
    if (source) await source.complete(data,status,opts);
    job.ready = true;
    send('ready',100);
    return status;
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
    const ext = job.meta.mime_type === 'image/png' ? '.png' : job.meta.mime_type === 'image/webp' ? '.webp' : '.jpg';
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
  const transfer = async function transfer(action) {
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
  transfer.uploadPath = async function uploadPath(filePath, assetKind = 'template') {
    if (active || signal.aborted) throw Error('busy');
    active = new AbortController();
    const cancel = AbortSignal.any([signal, active.signal]);
    try {
      job = {path:filePath,name:path.basename(filePath),key:randomUUID(),assetKind};
      return await upload(cancel);
    } finally {
      active = undefined;
      job = undefined;
    }
  };
  return transfer;
}
module.exports = {createFiles};
