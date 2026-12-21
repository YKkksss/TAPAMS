/**
 * P08 本机提取与受控回传。
 *
 * 只在 Electron 主进程会话上下文中运行：
 * - 通过既有 session.authorized/api 访问业务接口，不保存或信任渲染器传入的组织、身份或路径。
 * - 输出目录仅由本机在系统临时目录内新建，结束后清理；不把本机目录或完整报告回传。
 * - 单机一次只处理一个意图；取消只在中止安全阶段生效，写入阶段不宣称已取消。
 */
const {randomUUID} = require('node:crypto');
const {mkdtemp, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {fetchAsset, downloadAsset, uploadArtifact} = require('./files.cjs');
const {uuid} = require('./executor.cjs');

const ACTIONS = ['list', 'detail', 'picture', 'process', 'cancel'];
const STATES = new Set(['draft', 'ready', 'in_review', 'approved', 'rejected', 'retired']);
const FACE_MODES = new Set(['front', 'back', 'pair']);
const SIDES = new Set(['front', 'back']);
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const JOB_INVALID = new Set([
  'INTENT_REQUIRED', 'INTENT_NOT_FOUND', 'INTENT_AMBIGUOUS', 'INVALID_INPUT', 'INVALID_SOURCE',
  'INVALID_INTENT', 'PARTNER_ID_MISSING', 'DUPLICATE_SOURCE', 'SIDE_MISSING', 'COUNT_NOT_ZERO',
  'SAME_SOURCE', 'PARTNER_NOT_FOUND', 'PARTNER_INTENT_MISSING', 'PARTNER_NOT_MUTUAL', 'SAME_SIDE',
  'MIXED_CATEGORY', 'MIXED_ROUTE', 'ASSET_BYTES_MISSING', 'METADATA_MISSING', 'METADATA_ZERO',
  'METADATA_INVALID', 'SIZE_LIMIT_EXCEEDED', 'LONG_EDGE_EXCEEDED', 'PIXEL_LIMIT_EXCEEDED',
  'SIZE_MISMATCH', 'HASH_INVALID', 'HASH_MISMATCH'
]);

class DesignError extends Error {
  constructor(code, reason) {
    super(reason || code);
    this.name = 'DesignError';
    this.code = code;
  }
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid() {
  return new DesignError('INVALID_INPUT');
}

function abortError() {
  const error = new Error('cancelled');
  error.name = 'AbortError';
  return error;
}

function onlyKeys(input, keys) {
  return Object.keys(input).every((key) => keys.includes(key));
}

function safeString(value, maxLength = 1024) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/[\r\n\0]/.test(value);
}

function defaultPreview(bytes, large) {
  let nativeImage;
  try {
    ({nativeImage} = require('electron'));
  } catch {
    throw new DesignError('UNAVAILABLE');
  }
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') throw new DesignError('UNAVAILABLE');
  const image = nativeImage.createFromBuffer(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  if (!image || typeof image.isEmpty !== 'function' || image.isEmpty()) throw new DesignError('UNAVAILABLE');
  const {width, height} = image.getSize();
  if (!(width > 0 && height > 0)) throw new DesignError('UNAVAILABLE');
  const max = large ? 1400 : 300;
  const sized = Math.max(width, height) <= max ? image :
    image.resize(width >= height ? {width: max} : {height: max});
  const url = sized.toDataURL();
  if (typeof url !== 'string' || !url.startsWith('data:image/')) throw new DesignError('UNAVAILABLE');
  return url;
}

function createDesignRuntime({
  api, signal, allowed, storageOrigin, transport = fetch, extraction = {}, preview = defaultPreview
}) {
  if (typeof api !== 'function' || typeof allowed !== 'function' || !signal) {
    throw new Error('无效的设计运行配置');
  }
  let active;
  let modulesPromise;

  function canList() {
    return allowed('listSources');
  }
  function canPicture() {
    return allowed('listSources') && allowed('assetRead') && allowed('assetDownload');
  }
  function canProcess() {
    return ['listSources', 'assetRead', 'assetDownload', 'assetUpload', 'assetComplete', 'createSource']
      .every((name) => allowed(name));
  }

  function modules() {
    if (!modulesPromise) {
      const base = path.join(__dirname, '../extraction');
      modulesPromise = Promise.all([
        import(pathToFileURL(path.join(base, 'source-job.ts')).href),
        import(pathToFileURL(path.join(base, 'source-result.ts')).href),
        import(pathToFileURL(path.join(base, 'design-result.ts')).href)
      ]).then(([job, result, design]) => ({job, result, design})).catch(() => {
        modulesPromise = undefined;
        throw new DesignError('UNAVAILABLE');
      });
    }
    return modulesPromise;
  }

  async function version(id, requestSignal) {
    const raw = await api('/design-versions/' + id, 'GET', undefined, {signal: requestSignal});
    if (!record(raw) || raw.id !== id) throw new DesignError('UNAVAILABLE');
    try {
      const {design} = await modules();
      return design.validateDesignVersion(raw);
    } catch (error) {
      if (error instanceof DesignError) throw error;
      throw new DesignError('UNAVAILABLE');
    }
  }

  async function list(input, requestSignal) {
    if (!canList()) throw new DesignError('DENIED');
    if (!onlyKeys(input, ['action', 'cursor', 'limit', 'state', 'face_mode', 'source_id', 'design_id'])) {
      throw invalid();
    }
    const query = new URLSearchParams();
    if (input.cursor !== undefined) {
      if (!safeString(input.cursor, 4096)) throw invalid();
      query.set('cursor', input.cursor);
    }
    if (input.limit !== undefined) {
      if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) throw invalid();
      query.set('limit', String(input.limit));
    }
    if (input.state !== undefined) {
      if (typeof input.state !== 'string' || !STATES.has(input.state)) throw invalid();
      query.set('state', input.state);
    }
    if (input.face_mode !== undefined) {
      if (typeof input.face_mode !== 'string' || !FACE_MODES.has(input.face_mode)) throw invalid();
      query.set('face_mode', input.face_mode);
    }
    for (const name of ['source_id', 'design_id']) {
      if (input[name] !== undefined) {
        if (!uuid.test(input[name])) throw invalid();
        query.set(name, input[name]);
      }
    }
    const suffix = query.toString() ? '?' + query.toString() : '';
    const page = await api('/design-versions' + suffix, 'GET', undefined, {signal: requestSignal});
    if (!record(page) || !Array.isArray(page.items) ||
        (page.next_cursor !== undefined && !safeString(page.next_cursor, 4096))) {
      throw new DesignError('UNAVAILABLE');
    }
    try {
      const {design} = await modules();
      for (const item of page.items) design.validateDesignVersion(item);
    } catch (error) {
      if (error instanceof DesignError) throw error;
      throw new DesignError('UNAVAILABLE');
    }
    return page.next_cursor ? {items: page.items, next_cursor: page.next_cursor} : {items: page.items};
  }

  async function detail(input, requestSignal) {
    if (!canList()) throw new DesignError('DENIED');
    if (!onlyKeys(input, ['action', 'id']) || !uuid.test(input.id)) throw invalid();
    return version(input.id, requestSignal);
  }

  async function picture(input, requestSignal) {
    if (!canPicture()) throw new DesignError('DENIED');
    if (!onlyKeys(input, ['action', 'id', 'side', 'kind', 'large']) ||
        !uuid.test(input.id) || !SIDES.has(input.side) ||
        (input.kind !== 'art' && input.kind !== 'reference') ||
        (input.large !== undefined && typeof input.large !== 'boolean')) {
      throw invalid();
    }
    const info = await version(input.id, requestSignal);
    const face = info.faces.find((item) => item.side === input.side);
    if (!face) throw new DesignError('UNAVAILABLE');
    let assetId;
    let expectedKind;
    let allowedMimes;
    if (input.kind === 'art') {
      assetId = face.asset_id;
      expectedKind = 'print_art';
      allowedMimes = new Set(['image/png']);
    } else {
      assetId = face.reference_asset_id;
      expectedKind = 'source';
      allowedMimes = IMAGE_MIMES;
    }
    if (!uuid.test(assetId)) throw new DesignError('UNAVAILABLE');
    const asset = await fetchAsset({api, id: assetId, signal: requestSignal});
    if (asset.state !== 'ready' || asset.kind !== expectedKind ||
        !allowedMimes.has(asset.mime_type) ||
        typeof asset.sha256 !== 'string' || !Number.isSafeInteger(asset.size_bytes)) {
      throw new DesignError('UNAVAILABLE');
    }
    const bytes = await downloadAsset({api, asset, signal: requestSignal, storageOrigin, transport});
    try {
      return preview(bytes, input.large === true);
    } catch (error) {
      if (error instanceof DesignError) throw error;
      throw new DesignError('UNAVAILABLE');
    }
  }

  function sourceJobOutcome(error, allowMissingBytes) {
    if (!error || error.name !== 'SourceJobError') throw error;
    if (error.code === 'NEEDS_REVIEW') return {status: 'review', reasons: ['needs_review']};
    if (allowMissingBytes && error.code === 'ASSET_BYTES_MISSING') return undefined;
    if (JOB_INVALID.has(error.code)) throw new DesignError('INVALID_INPUT');
    throw new DesignError('UNAVAILABLE');
  }

  async function getSource(id, requestSignal) {
    const source = await api('/sources/' + id, 'GET', undefined, {signal: requestSignal});
    if (!record(source) || source.id !== id || !Array.isArray(source.intents)) throw invalid();
    return source;
  }

  function validateSourceMetadata(source, jobModule) {
    if (typeof source.asset_id !== 'string' || !uuid.test(source.asset_id) ||
        typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(source.sha256) ||
        !Number.isSafeInteger(source.size_bytes) || source.size_bytes < 1 ||
        source.size_bytes > jobModule.MAX_SOURCE_BYTES ||
        !Number.isSafeInteger(source.width) || source.width < 1 || source.width > jobModule.MAX_SOURCE_LONG_EDGE ||
        !Number.isSafeInteger(source.height) || source.height < 1 || source.height > jobModule.MAX_SOURCE_LONG_EDGE ||
        source.width * source.height > jobModule.MAX_SOURCE_PIXELS) {
      throw invalid();
    }
  }

  async function originalBytes(source, jobModule, requestSignal) {
    validateSourceMetadata(source, jobModule);
    const asset = await fetchAsset({api, id: source.asset_id, signal: requestSignal});
    if (asset.id !== source.asset_id || asset.state !== 'ready' || asset.kind !== 'source' ||
        !IMAGE_MIMES.has(asset.mime_type) ||
        asset.size_bytes !== source.size_bytes ||
        asset.sha256 !== source.sha256.toLowerCase() ||
        asset.width_px !== source.width || asset.height_px !== source.height) {
      throw new DesignError('UNAVAILABLE');
    }
    return downloadAsset({api, asset, signal: requestSignal, storageOrigin, transport});
  }

  function runtimeConfig() {
    const python = extraction?.python;
    const models = extraction?.models;
    if (typeof python !== 'string' || !python || !path.isAbsolute(python)) {
      throw new DesignError('UNAVAILABLE');
    }
    if (models !== undefined && models !== null && models !== '' &&
        (typeof models !== 'string' || !path.isAbsolute(models))) {
      throw new DesignError('UNAVAILABLE');
    }
    return {python, ...(typeof models === 'string' && models ? {models} : {}), threads: 2};
  }

  async function findSavedVersion(intentId, requestSignal, design) {
    const page = await api('/design-versions?intent_id=' + encodeURIComponent(intentId), 'GET', undefined,
      {signal: requestSignal});
    if (!record(page) || !Array.isArray(page.items)) throw new DesignError('UNAVAILABLE');
    if (page.items.some((item) => !record(item) || item.intent_id !== intentId)) {
      throw new DesignError('CONFLICT');
    }
    const found = page.items;
    if (found.length === 0) return null;
    if (found.length > 1) throw new DesignError('CONFLICT');
    try {
      return design.validateDesignVersion(found[0], {intentId});
    } catch {
      throw new DesignError('UNAVAILABLE');
    }
  }

  async function reconcile(job, design, expected, requestSignal) {
    job.stage = 'reconciling';
    job.cancellable = false;
    let existing;
    try {
      existing = await findSavedVersion(expected.intentId, requestSignal, design);
    } catch (error) {
      if (error instanceof DesignError && error.code === 'CONFLICT') throw error;
      return null;
    }
    if (!existing) return null;
    try {
      return design.validateDesignVersion(existing, expected);
    } catch {
      throw new DesignError('CONFLICT');
    }
  }

  function expectedSavedStructure(sources, intentId) {
    const faces = [];
    for (const candidate of sources) {
      const matches = candidate.intents.filter((intent) => record(intent) && intent.id === intentId);
      if (matches.length !== 1) throw invalid();
      const intent = matches[0];
      if (!SIDES.has(intent.side) || !uuid.test(candidate.id) || !uuid.test(candidate.asset_id)) throw invalid();
      faces.push({side: intent.side, source_id: candidate.id, reference_asset_id: candidate.asset_id});
    }
    let faceMode;
    if (faces.length === 1) {
      faceMode = faces[0].side;
    } else if (faces.length === 2) {
      faces.sort((a, b) => (a.side === 'front' ? 0 : 1) - (b.side === 'front' ? 0 : 1));
      if (faces[0].side !== 'front' || faces[1].side !== 'back') throw invalid();
      faceMode = 'pair';
    } else {
      throw invalid();
    }
    return {
      intentId,
      sourceId: faces[0].source_id,
      faceMode,
      faces: faces.map(({side, reference_asset_id}) => ({side, reference_asset_id}))
    };
  }

  async function runProcess(job, input, cancelSignal) {
    const {job: jobModule, result: resultModule, design} = await modules();
    const source = await getSource(input.source_id, cancelSignal);
    const matches = source.intents.filter((intent) => record(intent) && intent.id === input.intent_id);
    if (matches.length !== 1) throw invalid();
    const intent = matches[0];
    if (!Object.hasOwn(intent, 'partner_id') || intent.partner_id === undefined) throw invalid();
    const partnerId = intent.partner_id;
    if (partnerId !== null && (typeof partnerId !== 'string' || !uuid.test(partnerId))) throw invalid();
    if (partnerId === input.source_id) throw invalid();
    const partner = partnerId ? await getSource(partnerId, cancelSignal) : null;
    const sources = partner ? [source, partner] : [source];

    // 先做路线、类别、配对与来源元数据预检；缓存命中不得绕过预检。
    try {
      const preflight = jobModule.buildSourceJob({sources, intentId: input.intent_id, bytesByAssetId: new Map()});
      if (preflight.status === 'skipped') return {status: 'skipped', reasons: ['generate_out_of_scope']};
    } catch (error) {
      const outcome = sourceJobOutcome(error, true);
      if (outcome) return outcome;
    }
    for (const candidate of sources) validateSourceMetadata(candidate, jobModule);
    const expected = expectedSavedStructure(sources, input.intent_id);

    const existing = await findSavedVersion(input.intent_id, cancelSignal, design);
    if (existing) {
      try {
        return {status: 'saved', version: design.validateDesignVersion(existing, expected)};
      } catch {
        throw new DesignError('CONFLICT');
      }
    }

    const runtime = runtimeConfig();
    const bytesByAssetId = new Map();
    for (const candidate of sources) {
      if (cancelSignal.aborted) throw abortError();
      bytesByAssetId.set(candidate.asset_id, await originalBytes(candidate, jobModule, cancelSignal));
    }
    if (cancelSignal.aborted) throw abortError();

    let sourceJob;
    try {
      sourceJob = jobModule.buildSourceJob({sources, intentId: input.intent_id, bytesByAssetId});
    } catch (error) {
      const outcome = sourceJobOutcome(error, false);
      if (outcome) return outcome;
      throw new DesignError('UNAVAILABLE');
    }
    if (sourceJob.status === 'skipped') return {status: 'skipped', reasons: ['generate_out_of_scope']};
    if (sourceJob.status !== 'ready') throw new DesignError('UNAVAILABLE');

    job.tempParent = await mkdtemp(path.join(tmpdir(), 'tapams-design-'));
    const output = path.join(job.tempParent, 'result');
    job.stage = 'extracting';
    job.cancellable = true;
    let sourceResult;
    try {
      sourceResult = await resultModule.runSourceResult({sourceJob, runtime, output, signal: cancelSignal});
    } catch (error) {
      if (cancelSignal.aborted || error?.name === 'AbortError') throw abortError();
      throw new DesignError('UNAVAILABLE');
    }
    if (cancelSignal.aborted) throw abortError();
    if (sourceResult.status === 'skipped') return {status: 'skipped', reasons: ['generate_out_of_scope']};

    let summary;
    try {
      summary = design.summarizeSourceResult(sourceResult);
    } catch {
      throw new DesignError('UNAVAILABLE');
    }
    if (summary.status === 'review') return {status: 'review', reasons: summary.reasons};
    if (summary.status !== 'candidate') throw new DesignError('UNAVAILABLE');

    let faces;
    try {
      faces = await design.collectDesignFaces(sourceJob, sourceResult);
    } catch {
      throw new DesignError('UNAVAILABLE');
    }
    if (!Array.isArray(faces) || faces.length < 1 || faces.length > 2) throw new DesignError('UNAVAILABLE');

    job.stage = 'uploading';
    job.cancellable = true;
    const assetIdsBySide = {};
    for (const face of faces) {
      if (cancelSignal.aborted) throw abortError();
      let asset;
      try {
        asset = await uploadArtifact({
          api, bytes: face.bytes, kind: 'print_art', mimeType: 'image/png', key: randomUUID(),
          signal: cancelSignal, storageOrigin, transport
        });
      } catch (error) {
        if (cancelSignal.aborted) throw abortError();
        throw new DesignError('UNAVAILABLE');
      }
      if (!asset || !uuid.test(asset.id)) throw new DesignError('UNAVAILABLE');
      assetIdsBySide[face.side] = asset.id;
    }
    if (cancelSignal.aborted) throw abortError();

    let body;
    try {
      body = design.buildDesignVersionRequest({sourceJob, sourceResult, assetIdsBySide});
    } catch {
      throw new DesignError('UNAVAILABLE');
    }
    if (body.source_id !== expected.sourceId || body.intent_id !== input.intent_id) {
      throw new DesignError('UNAVAILABLE');
    }
    if (cancelSignal.aborted) throw abortError();

    job.stage = 'saving';
    job.cancellable = false;
    let saved;
    try {
      const response = await api('/design-versions', 'POST', body, {key: input.intent_id, signal: cancelSignal});
      saved = design.validateDesignVersion(response, {intentId: input.intent_id, sourceId: expected.sourceId, body});
      return {status: 'saved', version: saved};
    } catch (error) {
      if (error instanceof DesignError) throw error;
      if (error?.name === 'DesignPayloadError') {
        const found = await reconcile(job, design, {intentId: input.intent_id, sourceId: expected.sourceId, body}, cancelSignal);
        if (found) return {status: 'saved', version: found};
        throw new DesignError('UNCERTAIN');
      }
      if (signal.aborted) throw new DesignError('UNCERTAIN');
      const failure = error?.message;
      if (failure === 'input' || failure === 'integrity') throw new DesignError('INVALID_INPUT');
      if (failure === 'denied') throw new DesignError('DENIED');
      if (failure === 'limited') throw new DesignError('UNAVAILABLE');
      if (failure === 'conflict') {
        const found = await reconcile(job, design, {intentId: input.intent_id, sourceId: expected.sourceId, body}, cancelSignal);
        if (found) return {status: 'saved', version: found};
        throw new DesignError('CONFLICT');
      }
      const found = await reconcile(job, design, {intentId: input.intent_id, sourceId: expected.sourceId, body}, cancelSignal);
      if (found) return {status: 'saved', version: found};
      throw new DesignError('UNCERTAIN');
    }
  }

  async function processDesign(input) {
    if (active) throw new DesignError('BUSY');
    if (!canProcess()) throw new DesignError('DENIED');
    if (!onlyKeys(input, ['action', 'source_id', 'intent_id']) ||
        !uuid.test(input.source_id) || !uuid.test(input.intent_id)) {
      throw invalid();
    }
    if (signal.aborted) throw new DesignError('UNAVAILABLE');
    const job = {
      intentId: input.intent_id,
      sourceId: input.source_id,
      controller: new AbortController(),
      cancelled: false,
      cancellable: true,
      stage: 'preparing',
      tempParent: null
    };
    active = job;
    const cancelSignal = AbortSignal.any([signal, job.controller.signal]);
    try {
      return await runProcess(job, input, cancelSignal);
    } catch (error) {
      if (error?.name === 'AbortError' || cancelSignal.aborted) {
        if (job.stage === 'saving' || job.stage === 'reconciling') throw new DesignError('UNCERTAIN');
        return {status: 'cancelled', reasons: ['cancelled']};
      }
      if (error instanceof DesignError) throw error;
      if (error?.name === 'SourceJobError') {
        const outcome = sourceJobOutcome(error, false);
        if (outcome) return outcome;
      }
      if (error?.message === 'denied') throw new DesignError('DENIED');
      throw new DesignError('UNAVAILABLE');
    } finally {
      if (job.tempParent) {
        const directory = job.tempParent;
        job.tempParent = null;
        await rm(directory, {recursive: true, force: true, maxRetries: 3}).catch(() => {});
      }
      if (active === job) active = null;
    }
  }

  async function cancel(input) {
    if (!canList()) throw new DesignError('DENIED');
    if (!onlyKeys(input, ['action', 'intent_id']) || !uuid.test(input.intent_id)) throw invalid();
    if (!active || active.intentId !== input.intent_id || !active.cancellable) {
      return {cancelled: false};
    }
    active.cancelled = true;
    if (!active.controller.signal.aborted) active.controller.abort();
    return {cancelled: true};
  }

  async function call(input) {
    if (!record(input) || typeof input.action !== 'string' || !ACTIONS.includes(input.action)) {
      return {ok: false, error: 'INVALID_INPUT'};
    }
    try {
      if (signal.aborted) throw new DesignError('UNAVAILABLE');
      let value;
      switch (input.action) {
        case 'list':
          value = await list(input, signal);
          break;
        case 'detail':
          value = await detail(input, signal);
          break;
        case 'picture':
          value = await picture(input, signal);
          break;
        case 'process':
          value = await processDesign(input);
          break;
        case 'cancel':
          value = await cancel(input);
          break;
        default:
          throw invalid();
      }
      return {ok: true, value};
    } catch (error) {
      if (error instanceof DesignError) return {ok: false, error: error.code};
      if (error?.message === 'denied') return {ok: false, error: 'DENIED'};
      return {ok: false, error: 'UNAVAILABLE'};
    }
  }

  return {call};
}

module.exports = {createDesignRuntime};
