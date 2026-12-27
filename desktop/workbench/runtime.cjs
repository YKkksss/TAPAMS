const {createExecutor} = require('./executor.cjs');
const {createFiles} = require('./files.cjs');
const sharp = require('sharp');
const path = require('node:path');
const {preview} = require('./classify.cjs');
const {createImageCache} = require('./image-cache.cjs');
const {createSourcing} = require('./sourcing.cjs');
const {subscribe} = require('./events.cjs');

const directPreviewMimes = new Set(['image/png','image/jpeg']);
const supportedPreviewMimes = new Set([
  'image/png','image/jpeg','image/jpg','image/webp','image/avif','image/gif',
  'image/bmp','image/tiff','image/svg+xml','image/heic','image/heif'
]);

function previewMime(mimeType) {
  return String(mimeType || '').toLowerCase().split(';',1)[0];
}

function validPreviewMime(mimeType) {
  return supportedPreviewMimes.has(previewMime(mimeType));
}

async function normalizeDesktopImage(data, mimeType) {
  const mime = previewMime(mimeType);
  if (directPreviewMimes.has(mime)) return {data, mime};
  const converted = await sharp(data, {animated:false, limitInputPixels:32000000})
    .png()
    .toBuffer();
  if (!converted.length) throw Error('integrity');
  return {data:converted, mime:'image/png'};
}

async function decodeDesktopImage(data, mimeType) {
  const {nativeImage} = require('electron');
  const mime = previewMime(mimeType);
  if (directPreviewMimes.has(mime)) {
    const image = nativeImage.createFromBuffer(data);
    if (!image.isEmpty()) return image;
  }
  const normalized = await normalizeDesktopImage(data, mime);
  const image = nativeImage.createFromBuffer(normalized.data);
  if (image.isEmpty()) throw Error('integrity');
  return image;
}

function startRuntime({api,user,version,handlers,dialogs,storageOrigin,notify,transport,cacheOptions,heartbeatMs=30000}) {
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
  const disk=createImageCache({...cacheOptions,organization:user.organization_id,signal,chooseDirectory:dialogs?.cacheDirectory});
  const metadata=new Map();
  // 只接收主进程已鉴权的列表响应。旧服务器缺少指纹时重新查询资产详情。
  function registerAsset(id,meta) {
    if (!meta || meta.id!==id) metadata.delete(id);
    else metadata.set(id,meta);
    if (metadata.size>2048) metadata.delete(metadata.keys().next().value);
  }
  // 只在当前会话复用缩略图；大底图逐张下载和解码，不占用登录、退出队列。
  const thumbnails = new Map();
  let previewQueue = Promise.resolve();
  async function loadPreview(meta,epoch) {
    signal.throwIfAborted();
    const {id}=meta;
    if (meta.state !== 'ready' || !['template','print_art','source','main','sku','detail'].includes(meta.kind) ||
        !/^[a-f0-9]{64}$/.test(meta.sha256) || !Number.isSafeInteger(meta.size_bytes) || meta.size_bytes<=0 ||
        !validPreviewMime(meta.mime_type) ||
        !(meta.width_px > 0 && meta.height_px > 0 && meta.width_px*meta.height_px <= 32000000)) {
      throw Error('integrity');
    }
    const thumbnail=await disk.get(meta,'thumb',async()=>{
      const receive=createFiles({api,signal,storageOrigin,transport,source:{preview:true,job:{id,meta}}});
      const bytes=meta.kind==='template'
        ? await disk.get(meta,'raw',()=>receive(signal),epoch)
        : await receive(signal);
      const image = await decodeDesktopImage(bytes,meta.mime_type);
      return Buffer.from(preview(image,384));
    },epoch);
    return thumbnail.toString();
  }
  async function assetPreview(id,original=false,canvas=false) {
    const epoch=disk.revision;
    const meta=metadata.get(id) || await api('/assets/'+id);
    if (meta?.id!==id || meta.state!=='ready' || epoch!==disk.revision) throw Error('invalid');
    if (original) {
      // 发布稿主图、详情图和 SKU 图也需要支持原图展示；缩略图接口不受此限制。
      const originalKinds=canvas?['template','print_art','source','main','detail','sku']:['print_art','source','main','detail','sku'];
      if (!originalKinds.includes(meta.kind) || !validPreviewMime(meta.mime_type)
        || !(meta.width_px>0 && meta.height_px>0 && meta.width_px*meta.height_px<=32000000)) throw Error('invalid');
      const receive=createFiles({api,signal,storageOrigin,transport,source:{preview:true,job:{id,meta}}});
      const bytes=await disk.get(meta,'raw',()=>receive(signal),epoch);
      if(canvas){
        const layer=sharp(bytes,{animated:false,limitInputPixels:32000000})
        if(meta.kind!=='print_art')layer.rotate()
        const scaled=await layer.resize(1200,1600,{fit:'inside',withoutEnlargement:true}).png().toBuffer()
        return 'data:image/png;base64,'+scaled.toString('base64')
      }
      const normalized=await normalizeDesktopImage(bytes,meta.mime_type);
      return 'data:'+normalized.mime+';base64,'+normalized.data.toString('base64');
    }
    const key=[id,meta.sha256,meta.size_bytes].join(':');
    if (thumbnails.has(key)) return thumbnails.get(key);
    const result = previewQueue.then(()=>loadPreview(meta,epoch));
    thumbnails.set(key,result);
    if (thumbnails.size > 48) thumbnails.delete(thumbnails.keys().next().value);
    previewQueue = result.then(()=>{},()=>{
      if (thumbnails.get(key) === result) thumbnails.delete(key);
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
  const source=createSourcing({recovery:require('./compose-recovery.cjs').recovery(cacheOptions,user),api,signal,dialogs,storageOrigin,transport,update,allowed,disk,registerAsset});
  return {
    state, presence, assetPreview, registerAsset, source,
    uploadAssetPath(filePath, kind = 'template') {
      if (!allowed('assetUpload') || !allowed('assetComplete') || !allowed('assetRead')) throw Error('denied');
      return files.uploadPath(filePath, kind);
    },
    async chooseUploadAsset(kind = 'template') {
      if (!allowed('assetUpload') || !allowed('assetComplete') || !allowed('assetRead')) throw Error('denied');
      const filePath = await dialogs?.open?.();
      if (!filePath) return null;
      const asset = await files.uploadPath(filePath, kind);
      return {...asset, file_name:path.basename(filePath)};
    },
    async chooseUploadAssets(kind = 'template') {
      if (!allowed('assetUpload') || !allowed('assetComplete') || !allowed('assetRead')) throw Error('denied');
      const filePaths = await dialogs?.multiple?.();
      if (!filePaths?.length) return null;
      const assets = [];
      const failures = [];
      for (const filePath of filePaths) {
        const fileName = path.basename(filePath);
        try {
          const asset = await files.uploadPath(filePath, kind);
          if (!asset?.id || asset.state !== 'ready') throw Error('offline');
          assets.push({...asset, file_name:fileName});
        } catch (error) {
          failures.push({file_name:fileName, reason:error?.code || error?.message || 'upload_failed'});
        }
      }
      return {assets, failures};
    },
    chooseTemplateDirectory() {
      if (!dialogs?.templateDirectory) return null;
      return dialogs.templateDirectory();
    },
    manageCache(action,limit) {
      if (action==='clear') {
        thumbnails.clear();
        source.clearPreviews();
      }
      return disk.manage(action,limit);
    },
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
module.exports = {startRuntime, normalizeDesktopImage};
