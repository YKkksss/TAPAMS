/**
 * TASK-013 本机提取与受控回传测试。
 * 仅使用合成图片、受控内存 API 替身、真实本机 Python 规则模式及 TAPAMS-016-* / tapams-design-* 运行临时目录。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {deflateSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {createDesignRuntime} from '../../workbench/design-runtime.cjs';
import {createSession} from '../../workbench/session.cjs';

if (typeof process.env.P08_PYTHON !== 'string' || process.env.P08_PYTHON.length === 0) {
  throw new Error('缺少 P08_PYTHON：必须提供本机 Python 绝对路径');
}
const PYTHON = resolve(process.env.P08_PYTHON);
const STORAGE_ORIGIN = 'https://storage.invalid';
const OPERATOR = ['listSources', 'assetRead', 'assetDownload', 'assetUpload', 'assetComplete', 'createSource'];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// ---------- 合成 PNG（不依赖真实样本） ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const kind = Buffer.from(type, 'ascii');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
  return Buffer.concat([length, kind, data, checksum]);
}
function encodePng(width, height, channels, pixels) {
  assert.ok(channels === 3 || channels === 4);
  assert.equal(pixels.length, width * height * channels);
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([
    PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))
  ]);
}
function ringImage({width = 220, height = 200, cx = 110, cy = 100, outer = 80, inner = 20,
  color = [220, 75, 110]} = {}) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const distance = (x - cx) ** 2 + (y - cy) ** 2;
      if (distance <= outer ** 2) {
        data[index] = color[0]; data[index + 1] = color[1]; data[index + 2] = color[2]; data[index + 3] = 255;
      }
      if (distance <= inner ** 2) {
        data[index] = 0; data[index + 1] = 0; data[index + 2] = 0; data[index + 3] = 0;
      }
    }
  }
  return encodePng(width, height, 4, data);
}
function bodyImage({cloth = [80, 116, 170], ring = [252, 252, 252], marker = false} = {}) {
  const width = 360, height = 480;
  const data = new Uint8Array(width * height * 3);
  const set = (x, y, r, g, b) => {
    const index = (y * width + x) * 3;
    data[index] = r; data[index + 1] = g; data[index + 2] = b;
  };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) set(x, y, 245, 245, 245);
  if (marker) set(0, 0, 243, 244, 246);
  for (let y = 50; y <= 435; y += 1) for (let x = 55; x <= 305; x += 1) set(x, y, cloth[0], cloth[1], cloth[2]);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distance = (x - 180) ** 2 + (y - 210) ** 2;
      if (distance <= 66 ** 2) set(x, y, ring[0], ring[1], ring[2]);
      if (distance <= 22 ** 2) set(x, y, cloth[0], cloth[1], cloth[2]);
    }
  }
  return encodePng(width, height, 3, data);
}

// ---------- 受控 API 与对象存储替身 ----------
function createHarness(t) {
  const state = {
    sources: new Map(), assets: new Map(), pendingAssets: new Map(), blobs: new Map(),
    versions: [], uploads: [], requests: [], storageCalls: [], writes: [], queries: [],
    offline: false, dropNextSaveResponse: false, dropNextSaveResponseOffline: false,
    dropNextSaveBeforeStore: false, ignoreIntentFilter: false,
    saveGate: null, onSaveStarted: null, saveEntered: false
  };
  const storage = async (url, options = {}) => {
    const addr = new URL(String(url));
    state.storageCalls.push({url: String(url), method: options.method, headers: options.headers || {},
      redirect: options.redirect, credentials: options.credentials});
    if (addr.origin !== STORAGE_ORIGIN) throw new Error('unexpected_storage');
    if (options.redirect !== 'error' || options.credentials !== 'omit') throw new Error('unsafe_direct');
    if (options.headers?.Authorization) throw new Error('authorization_leak');
    if (options.method === 'PUT') {
      if (options.headers?.['Content-Type'] !== 'image/png') throw new Error('unexpected_content_type');
      const id = addr.pathname.split('/').pop();
      state.blobs.set('/blob/' + id, Buffer.from(options.body));
      return new Response(null, {status: 200});
    }
    if (options.method === 'GET') {
      const data = state.blobs.get(addr.pathname);
      return data ? new Response(data, {status: 200}) : new Response(null, {status: 404});
    }
    throw new Error('unexpected_method');
  };
  const abort = signal => {
    if (signal?.aborted) {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
  };
  const clone = value => value === undefined ? undefined : structuredClone(value);
  const ticket = (id, method, field) => ({
    ...(method === 'PUT' ? {method: 'PUT'} : {}), asset_id: id, [field]: `${STORAGE_ORIGIN}/blob/${id}?signature=secret`,
    expires_at: new Date(Date.now() + 60000).toISOString()
  });
  function makeVersion(body) {
    return {
      id: randomUUID(), design_id: randomUUID(), source_id: body.source_id, version_no: 1, state: 'draft',
      face_mode: body.face_mode, faces: clone(body.faces), row_version: 1, origin: 'extracted',
      created_at: new Date().toISOString(), created_by: 'member-1', intent_id: body.intent_id
    };
  }
  async function api(url, method = 'GET', body, options = {}) {
    abort(options.signal);
    state.requests.push({url, method, body: clone(body), key: options.key});
    if (state.offline) throw new Error('offline');
    const parsed = new URL(url, 'https://api.invalid');
    const path = parsed.pathname;
    if (method === 'GET' && path.startsWith('/sources/')) {
      const source = state.sources.get(path.slice('/sources/'.length));
      if (!source) throw new Error('offline');
      return clone(source);
    }
    if (method === 'GET' && path === '/assets/uploads') throw new Error('unexpected');
    if (method === 'FILTER') throw new Error('unexpected');
    if (method === 'GET' && path.startsWith('/assets/')) {
      const asset = state.assets.get(path.slice('/assets/'.length));
      if (!asset) throw new Error('offline');
      return clone(asset);
    }
    if (method === 'POST' && path === '/assets/uploads') {
      assert.equal(typeof options.key, 'string');
      assert.match(options.key, /^[0-9a-f-]{36}$/i);
      assert.deepEqual(Object.keys(body).sort(), ['kind', 'mime_type', 'sha256', 'size_bytes']);
      const id = randomUUID();
      state.pendingAssets.set(id, {...body});
      state.uploads.push({assetId: id, key: options.key, meta: clone(body)});
      return ticket(id, 'PUT', 'upload_url');
    }
    if (method === 'POST' && path.startsWith('/assets/') && path.endsWith('/download')) {
      const id = path.split('/')[2];
      if (!state.assets.has(id)) throw new Error('offline');
      return ticket(id, 'GET', 'download_url');
    }
    if (method === 'POST' && path.startsWith('/assets/') && path.endsWith('/complete')) {
      const id = path.split('/')[2];
      const pending = state.pendingAssets.get(id);
      if (!pending) throw new Error('conflict');
      const bytes = state.blobs.get('/blob/' + id);
      if (!bytes || bytes.byteLength !== pending.size_bytes || sha256(bytes) !== pending.sha256) {
        throw new Error('integrity');
      }
      state.pendingAssets.delete(id);
      const asset = {id, kind: pending.kind, state: 'ready', mime_type: pending.mime_type,
        size_bytes: pending.size_bytes, sha256: pending.sha256, width_px: 8, height_px: 8};
      state.assets.set(id, asset);
      return clone(asset);
    }
    if (method === 'GET' && path === '/design-versions') {
      state.queries.push(url);
      let items = state.versions.slice();
      for (const key of ['state', 'face_mode', 'source_id', 'design_id', 'intent_id']) {
        if (key === 'intent_id' && state.ignoreIntentFilter) continue;
        if (parsed.searchParams.has(key)) items = items.filter(item => item[key] === parsed.searchParams.get(key));
      }
      return {items: clone(items)};
    }
    if (method === 'GET' && path.startsWith('/design-versions/')) {
      const item = state.versions.find(version => version.id === path.slice('/design-versions/'.length));
      if (!item) throw new Error('offline');
      return clone(item);
    }
    if (method === 'POST' && path === '/design-versions') {
      state.writes.push({key: options.key, body: clone(body)});
      state.saveEntered = true;
      state.onSaveStarted?.();
      if (state.saveGate) await state.saveGate;
      abort(options.signal);
      if (state.dropNextSaveBeforeStore) {
        state.dropNextSaveBeforeStore = false;
        throw new Error('offline');
      }
      const existing = state.versions.find(version => version.intent_id === body.intent_id);
      if (existing) {
        const same = JSON.stringify(existing.faces) === JSON.stringify(body.faces) &&
          existing.source_id === body.source_id && existing.face_mode === body.face_mode;
        if (!same) throw new Error('conflict');
        return clone(existing);
      }
      const version = makeVersion(body);
      state.versions.push(version);
      if (state.dropNextSaveResponse) {
        state.dropNextSaveResponse = false;
        throw new Error('offline');
      }
      if (state.dropNextSaveResponseOffline) {
        state.dropNextSaveResponseOffline = false;
        state.offline = true;
        throw new Error('offline');
      }
      return clone(version);
    }
    throw new Error('unexpected_api');
  }
  function addAsset(id, bytes, {kind = 'source', mime_type = 'image/png', width_px = 220, height_px = 200} = {}) {
    const asset = {id, kind, state: 'ready', mime_type, size_bytes: bytes.byteLength, sha256: sha256(bytes),
      width_px, height_px};
    state.assets.set(id, asset);
    state.blobs.set('/blob/' + id, Buffer.from(bytes));
    return asset;
  }
  function addSource({id = randomUUID(), assetId = randomUUID(), bytes, category, route, side, intentId = randomUUID(),
    partnerId = null, count = 0, width = 220, height = 200}) {
    addAsset(assetId, bytes, {kind: 'source', mime_type: 'image/png', width_px: width, height_px: height});
    const source = {
      id, revision: 1, name: 'synthetic.png', auto_category: category, confidence: 90, batch_id: randomUUID(),
      asset_id: assetId, channel: 'upload', sha256: sha256(bytes), size_bytes: bytes.byteLength,
      width, height, captured_at: '2026-12-21T15:20:00+08:00', category,
      intents: [{id: intentId, route, count, side, partner_id: partnerId, confirmed_by: 'member'}],
      uploaded_by: 'member', corrected_by: ''
    };
    state.sources.set(id, source);
    return {id, assetId, intentId, bytes};
  }
  const harness = {state, api, transport: storage, addAsset, addSource, storageOrigin: STORAGE_ORIGIN};
  return harness;
}

function createRuntime(harness, {permissions = OPERATOR, extraction = {python: PYTHON}, preview, signal} = {}) {
  const grant = new Set(permissions);
  const controller = signal ? null : new AbortController();
  return createDesignRuntime({
    api: harness.api, signal: signal || controller.signal, allowed: name => grant.has(name),
    storageOrigin: harness.storageOrigin, transport: harness.transport, extraction, preview
  });
}

function assertNoSensitive(value, secrets = []) {
  const text = JSON.stringify(value);
  for (const secret of secrets) assert.ok(!text.includes(secret), `不得包含敏感信息 ${secret}`);
  assert.doesNotMatch(text, /storage\.invalid|signature=secret|tapams-design-|tapams-extract-|TAPAMS-013-|TAPAMS-016-/);
}

async function noTempLeft(before) {
  await delay(20);
  return (await readdir(tmpdir())).filter(name =>
    name.startsWith('tapams-design-') && !before.has(name));
}

async function waitForTempDir(before, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = (await readdir(tmpdir())).find(name => name.startsWith('tapams-design-') && !before.has(name));
    if (found) return found;
    await delay(2);
  }
  throw new Error('等待本机提取临时目录超时');
}

async function beforeTemp() {
  return new Set((await readdir(tmpdir())).filter(name => name.startsWith('tapams-design-')));
}

test('AC01 透明单面与双面服装（背面发起）经真实本机提取和替身 API saved，请求与质量字段正确', {timeout: 120000}, async t => {
  const h = createHarness(t);
  const runtime = createRuntime(h);
  const before = await beforeTemp();
  let root;
  t.after(async () => {
    if (root) await rm(root, {recursive: true, force: true, maxRetries: 4});
  });

  const ringBytes = ringImage();
  const single = h.addSource({bytes: ringBytes, category: 'print', route: 'direct', side: 'back', width: 220, height: 200});
  const singleResult = await runtime.call({action: 'process', source_id: single.id, intent_id: single.intentId});
  assert.ok(singleResult.ok, JSON.stringify(singleResult));
  assert.equal(singleResult.value.status, 'saved');
  assert.equal(singleResult.value.version.intent_id, single.intentId);
  assert.equal(singleResult.value.version.source_id, single.id);
  assert.equal(singleResult.value.version.state, 'draft');
  assert.equal(h.state.uploads.length, 1);
  const singleBody = h.state.writes[0].body;
  assert.equal(h.state.writes[0].key, single.intentId);
  assert.equal(singleBody.source_id, single.id);
  assert.equal(singleBody.intent_id, single.intentId);
  assert.equal(singleBody.face_mode, 'back');
  assert.equal(singleBody.faces.length, 1);
  assert.equal(singleBody.faces[0].side, 'back');
  assert.equal(singleBody.faces[0].reference_asset_id, single.assetId);
  assert.equal(singleBody.faces[0].asset_id, h.state.uploads[0].assetId);
  assert.deepEqual(singleBody.faces[0].quality, {issues: [], crop: [0, 0, 220, 200]});
  assert.equal(h.state.assets.get(singleBody.faces[0].asset_id).kind, 'print_art');
  assert.deepEqual(h.state.uploads[0].meta.kind, 'print_art');
  assert.equal(h.state.storageCalls.filter(call => call.method === 'PUT').length, 1);
  assert.ok(h.state.storageCalls.every(call => call.credentials === 'omit' && call.redirect === 'error'));

  // 双面服装由背面来源发起，POST 主来源仍为正面，faces 按正背序。
  const pairIntent = randomUUID();
  const frontId = randomUUID(), backId = randomUUID();
  const front = h.addSource({id: frontId, bytes: bodyImage(), category: 'garment', route: 'extract', side: 'front',
    intentId: pairIntent, partnerId: backId, width: 360, height: 480});
  const back = h.addSource({id: backId, bytes: bodyImage({marker: true}),
    category: 'garment', route: 'extract', side: 'back', intentId: pairIntent, partnerId: frontId, width: 360, height: 480});
  const pairResult = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.ok(pairResult.ok, JSON.stringify(pairResult));
  assert.equal(pairResult.value.status, 'saved', JSON.stringify(pairResult));
  const pairBody = h.state.writes[1].body;
  assert.equal(h.state.writes[1].key, pairIntent);
  assert.equal(pairBody.source_id, front.id, 'source_id 必须是正面主来源');
  assert.equal(pairBody.face_mode, 'pair');
  assert.deepEqual(pairBody.faces.map(face => face.side), ['front', 'back']);
  assert.deepEqual(pairBody.faces.map(face => face.reference_asset_id), [front.assetId, back.assetId]);
  assert.equal(new Set(pairBody.faces.map(face => face.asset_id)).size, 2);
  assert.equal(h.state.uploads.length, 3);
  for (const face of pairBody.faces) {
    assert.deepEqual(Object.keys(face.quality).filter(key => !['issues', 'source_placement', 'crop'].includes(key)), []);
    assert.ok(Array.isArray(face.quality.issues));
    if (face.quality.source_placement !== undefined) {
      assert.ok(Object.values(face.quality.source_placement).every(value => Number.isFinite(value)));
    }
    if (face.quality.crop !== undefined) assert.equal(face.quality.crop.length, 4);
  }
  const allOutput = {singleResult, pairResult, writes: h.state.writes, uploads: h.state.uploads};
  assertNoSensitive(allOutput);
  assert.deepEqual(await noTempLeft(before), []);
  assert.equal(h.state.versions.length, 2);
});

test('AC02 损坏、摘要错、缺背、低质量与 generate 均不产生错误版本，非法参数与路径被拒', {timeout: 120000}, async t => {
  const h = createHarness(t);
  const runtime = createRuntime(h);
  const before = await beforeTemp();

  // 损坏图片：真实解码失败，返回 UNAVAILABLE，不进入回传。
  const broken = Buffer.from('not-a-png-at-all');
  const damaged = h.addSource({bytes: broken, category: 'garment', route: 'extract', side: 'front',
    width: 360, height: 480});
  const damagedResult = await runtime.call({action: 'process', source_id: damaged.id, intent_id: damaged.intentId});
  assert.deepEqual(damagedResult, {ok: false, error: 'UNAVAILABLE'});

  // 摘要错：资产实际字节被篡改，下载核对拒绝。
  const tampered = h.addSource({bytes: ringImage({color: [10, 180, 80]}), category: 'print', route: 'direct', side: 'front'});
  h.state.blobs.set('/blob/' + tampered.assetId, Buffer.from('tampered-bytes'));
  const tamperedResult = await runtime.call({action: 'process', source_id: tampered.id, intent_id: tampered.intentId});
  assert.deepEqual(tamperedResult, {ok: false, error: 'UNAVAILABLE'});

  // 缺背：背面字节无法解码，真实结果 review(missing_face)，不保存。
  const pairIntent = randomUUID();
  const frontId = randomUUID(), backId = randomUUID();
  const front = h.addSource({id: frontId, bytes: bodyImage(), category: 'garment', route: 'extract', side: 'front',
    intentId: pairIntent, partnerId: backId, width: 360, height: 480});
  const back = h.addSource({id: backId, bytes: Buffer.from('synthetic-broken-back'), category: 'garment',
    route: 'extract', side: 'back', intentId: pairIntent, partnerId: frontId, width: 360, height: 480});
  const missingBack = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.ok(missingBack.ok, JSON.stringify(missingBack));
  assert.equal(missingBack.value.status, 'review');
  assert.ok(missingBack.value.reasons.includes('missing_face'), JSON.stringify(missingBack.value.reasons));
  assert.equal(missingBack.value.version, undefined);
  assert.ok(!JSON.stringify(missingBack).includes('print.png'));

  // 低质量：小尺寸透明原稿真实触发 low_resolution，仅 review。
  const small = ringImage({width: 80, height: 72, cx: 40, cy: 36, outer: 30, inner: 10});
  const low = h.addSource({bytes: small, category: 'print', route: 'direct', side: 'front', width: 80, height: 72});
  const lowResult = await runtime.call({action: 'process', source_id: low.id, intent_id: low.intentId});
  assert.ok(lowResult.ok, JSON.stringify(lowResult));
  assert.equal(lowResult.value.status, 'review');
  assert.ok(lowResult.value.reasons.includes('low_resolution'), JSON.stringify(lowResult.value.reasons));

  // generate 不进入提取或回传，即使本机 Python 未配置也必须返回 skipped。
  const generate = h.addSource({bytes: ringImage(), category: 'print', route: 'generate', side: 'front', count: 5});
  const noRuntime = createRuntime(h, {extraction: {}});
  const skipped = await noRuntime.call({action: 'process', source_id: generate.id, intent_id: generate.intentId});
  assert.deepEqual(skipped, {ok: true, value: {status: 'skipped', reasons: ['generate_out_of_scope']}});
  assert.equal(h.state.uploads.length, 0);
  assert.equal(h.state.writes.length, 0);
  assert.equal(h.state.versions.length, 0);

  // 严格参数白名单：URL、路径、脚本、凭据与非 UUID 标识均被拒绝，且不触发业务请求。
  const requestCount = h.state.requests.length;
  for (const input of [
    {action: 'process', source_id: front.id, intent_id: pairIntent, url: 'https://evil.invalid'},
    {action: 'process', source_id: front.id, intent_id: pairIntent, path: 'C:\\secret\\file.png'},
    {action: 'process', source_id: front.id, intent_id: pairIntent, script: 'run'},
    {action: 'process', source_id: '../sources/x', intent_id: pairIntent},
    {action: 'list', extra: 'x'},
    {action: 'detail', id: 'C:\\secret'},
    {action: 'picture', id: '../assets/x', side: 'front', kind: 'art'},
    {action: 'cancel', intent_id: 'not-uuid'},
  ]) {
    const response = await runtime.call(input);
    assert.equal(response.ok, false, JSON.stringify(input));
    assert.equal(response.error, 'INVALID_INPUT', JSON.stringify(input));
    assertNoSensitive(response, ['secret', 'evil.invalid']);
  }
  assert.equal(h.state.requests.length, requestCount);
  assert.deepEqual(await noTempLeft(before), []);
  assert.equal(h.state.versions.length, 0);
});

test('F01 重试命中旧版本先完成路线结构预检并核对意图、主来源、face_mode、逐面与原图', {timeout: 120000}, async t => {
  const h = createHarness(t);
  const runtime = createRuntime(h);
  const before = await beforeTemp();
  const pairIntent = randomUUID();
  const frontId = randomUUID(), backId = randomUUID();
  const front = h.addSource({id: frontId, bytes: bodyImage(), category: 'garment', route: 'extract', side: 'front',
    intentId: pairIntent, partnerId: backId, width: 360, height: 480});
  const back = h.addSource({id: backId, bytes: bodyImage({marker: true}), category: 'garment', route: 'extract',
    side: 'back', intentId: pairIntent, partnerId: frontId, width: 360, height: 480});
  const first = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.ok(first.ok, JSON.stringify(first));
  assert.equal(first.value.status, 'saved');
  const versionId = first.value.version.id;
  assert.equal(h.state.uploads.length, 2);
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.state.versions.length, 1);

  // 正确重放：先通过结构预检并核对缓存命中版本；不重新上传、不再次写库。
  const replay = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.ok(replay.ok, JSON.stringify(replay));
  assert.equal(replay.value.status, 'saved');
  assert.equal(replay.value.version.id, versionId);
  assert.equal(h.state.uploads.length, 2);
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.state.versions.length, 1);

  const original = structuredClone(h.state.versions[0]);
  const restore = () => { h.state.versions[0] = structuredClone(original); };
  const unchanged = () => {
    assert.equal(h.state.uploads.length, 2);
    assert.equal(h.state.writes.length, 1);
    assert.equal(h.state.versions.length, 1);
  };

  // 缓存命中缺背：读取详情仍可展示缺面，但重试处理不得报 saved。
  h.state.versions[0].faces = h.state.versions[0].faces.filter(face => face.side === 'front');
  const missingDetail = await runtime.call({action: 'detail', id: versionId});
  assert.ok(missingDetail.ok, JSON.stringify(missingDetail));
  assert.equal(missingDetail.value.faces.length, 1);
  const missingBack = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.deepEqual(missingBack, {ok: false, error: 'CONFLICT'});
  unchanged();
  restore();

  // 缓存命中但某一面原图资产错配。
  h.state.versions[0].faces[1].reference_asset_id = front.assetId;
  const wrongReference = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.deepEqual(wrongReference, {ok: false, error: 'CONFLICT'});
  unchanged();
  restore();

  // 缓存命中但 face_mode 或主来源错误。
  h.state.versions[0].face_mode = 'front';
  const wrongMode = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.deepEqual(wrongMode, {ok: false, error: 'CONFLICT'});
  unchanged();
  restore();

  h.state.versions[0].source_id = back.id;
  const wrongSource = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.deepEqual(wrongSource, {ok: false, error: 'CONFLICT'});
  unchanged();
  restore();

  // 缓存命中记录的 intent_id 与请求不一致：不当作当前意图的 saved。
  h.state.versions[0].intent_id = randomUUID();
  h.state.ignoreIntentFilter = true;
  const wrongIntent = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.deepEqual(wrongIntent, {ok: false, error: 'CONFLICT'});
  unchanged();
  h.state.ignoreIntentFilter = false;
  restore();

  // 类别纠正：已有版本仍在，但预检发现 extract 路线与 print 类别冲突，必须 review 而非 saved。
  h.state.sources.get(front.id).category = 'print';
  h.state.sources.get(back.id).category = 'print';
  const corrected = await runtime.call({action: 'process', source_id: back.id, intent_id: pairIntent});
  assert.ok(corrected.ok, JSON.stringify(corrected));
  assert.equal(corrected.value.status, 'review');
  assert.deepEqual(corrected.value.reasons, ['needs_review']);
  assert.equal(corrected.value.version, undefined);
  unchanged();

  // generate 即使异常存在同名旧版本记录，也只能 skipped，不得报 saved。
  const generatedHarness = createHarness(t);
  const generatedRuntime = createRuntime(generatedHarness);
  const generate = generatedHarness.addSource({bytes: ringImage(), category: 'print', route: 'generate',
    side: 'front', count: 5});
  generatedHarness.state.versions.push({
    id: randomUUID(), design_id: randomUUID(), source_id: generate.id, version_no: 1, state: 'draft',
    face_mode: 'front', faces: [{side: 'front', asset_id: randomUUID(), reference_asset_id: generate.assetId,
      quality: {issues: []}}], row_version: 1, origin: 'extracted', created_at: new Date().toISOString(),
    created_by: 'member-1', intent_id: generate.intentId
  });
  const generated = await generatedRuntime.call({action: 'process', source_id: generate.id,
    intent_id: generate.intentId});
  assert.deepEqual(generated, {ok: true, value: {status: 'skipped', reasons: ['generate_out_of_scope']}});
  assert.equal(generatedHarness.state.uploads.length, 0);
  assert.equal(generatedHarness.state.writes.length, 0);
  assert.equal(generatedHarness.state.versions.length, 1);

  assertNoSensitive({replay, missingBack, wrongReference, wrongMode, wrongSource, wrongIntent, corrected, generated,
    writes: h.state.writes, uploads: h.state.uploads});
  assert.deepEqual(await noTempLeft(before), []);
});

test('AC03 忙碌防重、取消/退出回收、写入阶段不虚报取消、写后断线核对与重试幂等', {timeout: 180000}, async t => {
  const h = createHarness(t);
  const runtime = createRuntime(h);
  const before = await beforeTemp();

  // 重复点击：并发第二次 BUSY；完成后再次调用返回原版本，不新增上传或版本。
  const single = h.addSource({bytes: ringImage(), category: 'print', route: 'direct', side: 'front'});
  const first = runtime.call({action: 'process', source_id: single.id, intent_id: single.intentId});
  const second = await runtime.call({action: 'process', source_id: single.id, intent_id: single.intentId});
  assert.deepEqual(second, {ok: false, error: 'BUSY'});
  const saved = await first;
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.equal(saved.value.status, 'saved');
  assert.equal(h.state.uploads.length, 1);
  assert.equal(h.state.versions.length, 1);
  const replay = await runtime.call({action: 'process', source_id: single.id, intent_id: single.intentId});
  assert.ok(replay.ok);
  assert.equal(replay.value.version.id, saved.value.version.id);
  assert.equal(h.state.uploads.length, 1);
  assert.equal(h.state.writes.length, 1);
  assert.ok(h.state.queries.some(query => query.includes('intent_id=' + single.intentId)));

  // 显式取消：在提取临时目录出现后取消，返回 cancelled，回收目录且无版本。
  const cancelSource = h.addSource({bytes: ringImage({color: [30, 150, 210]}), category: 'print',
    route: 'direct', side: 'back'});
  const cancelPromise = runtime.call({action: 'process', source_id: cancelSource.id, intent_id: cancelSource.intentId});
  const cancelDir = await waitForTempDir(before);
  assert.ok(cancelDir.startsWith('tapams-design-'));
  const cancelled = await runtime.call({action: 'cancel', intent_id: cancelSource.intentId});
  assert.deepEqual(cancelled, {ok: true, value: {cancelled: true}});
  const cancelResult = await cancelPromise;
  assert.deepEqual(cancelResult, {ok: true, value: {status: 'cancelled', reasons: ['cancelled']}});
  assert.equal(h.state.versions.length, 1);
  assert.equal(h.state.uploads.length, 1);
  assert.equal(h.state.writes.length, 1);
  assert.equal((await readdir(tmpdir())).includes(cancelDir), false);
  assert.deepEqual(await runtime.call({action: 'cancel', intent_id: cancelSource.intentId}),
    {ok: true, value: {cancelled: false}});

  // 外部会话退出（AbortSignal）：中止提取并清理临时目录，不保存版本。
  const exitHarness = createHarness(t);
  const exitController = new AbortController();
  const exitRuntime = createRuntime(exitHarness, {signal: exitController.signal});
  const exitSource = exitHarness.addSource({bytes: bodyImage(), category: 'garment', route: 'extract', side: 'front',
    width: 360, height: 480});
  const exitPromise = exitRuntime.call({action: 'process', source_id: exitSource.id, intent_id: exitSource.intentId});
  await waitForTempDir(before);
  exitController.abort();
  const exitResult = await exitPromise;
  assert.deepEqual(exitResult, {ok: true, value: {status: 'cancelled', reasons: ['cancelled']}});
  assert.equal(exitHarness.state.versions.length, 0);
  assert.equal(exitHarness.state.uploads.length, 0);

  // 写入阶段：取消返回 false，不虚报取消；请求完成后正常 saved。
  const writeSource = h.addSource({bytes: ringImage({color: [120, 30, 180]}), category: 'print',
    route: 'direct', side: 'front'});
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  h.state.saveGate = gate.promise;
  h.state.onSaveStarted = () => entered.resolve();
  const writePromise = runtime.call({action: 'process', source_id: writeSource.id, intent_id: writeSource.intentId});
  await entered.promise;
  const lateCancel = await runtime.call({action: 'cancel', intent_id: writeSource.intentId});
  assert.deepEqual(lateCancel, {ok: true, value: {cancelled: false}});
  h.state.saveGate = null;
  h.state.onSaveStarted = null;
  gate.resolve();
  const writeResult = await writePromise;
  assert.ok(writeResult.ok, JSON.stringify(writeResult));
  assert.equal(writeResult.value.status, 'saved');
  assert.equal(h.state.versions.length, 2);

  // 写后断线：服务端已落库但响应丢失，核对后返回原 saved 版本；重试不新增记录与上传。
  const dropSource = h.addSource({bytes: ringImage({color: [200, 140, 20]}), category: 'print',
    route: 'direct', side: 'back'});
  h.state.dropNextSaveResponse = true;
  const uploadsBeforeDrop = h.state.uploads.length;
  const writesBeforeDrop = h.state.writes.length;
  const dropped = await runtime.call({action: 'process', source_id: dropSource.id, intent_id: dropSource.intentId});
  assert.ok(dropped.ok, JSON.stringify(dropped));
  assert.equal(dropped.value.status, 'saved');
  assert.equal(h.state.versions.length, 3);
  assert.equal(h.state.uploads.length, uploadsBeforeDrop + 1);
  assert.equal(h.state.writes.length, writesBeforeDrop + 1);
  const retryDrop = await runtime.call({action: 'process', source_id: dropSource.id, intent_id: dropSource.intentId});
  assert.ok(retryDrop.ok);
  assert.equal(retryDrop.value.version.id, dropped.value.version.id);
  assert.equal(h.state.versions.length, 3);
  assert.equal(h.state.uploads.length, uploadsBeforeDrop + 1);
  assert.equal(h.state.writes.length, writesBeforeDrop + 1);

  // 真实断线：服务端已落库但响应丢失且查询也不可达（UNCERTAIN）；恢复后同意图先查再返回 saved。
  const offlineSource = h.addSource({bytes: ringImage({color: [210, 90, 150]}), category: 'print',
    route: 'direct', side: 'front'});
  const uploadsBeforeOffline = h.state.uploads.length;
  const writesBeforeOffline = h.state.writes.length;
  const versionsBeforeOffline = h.state.versions.length;
  h.state.dropNextSaveResponseOffline = true;
  const offlineSave = await runtime.call({action: 'process', source_id: offlineSource.id,
    intent_id: offlineSource.intentId});
  assert.deepEqual(offlineSave, {ok: false, error: 'UNCERTAIN'});
  assert.equal(h.state.versions.length, versionsBeforeOffline + 1);
  assert.equal(h.state.uploads.length, uploadsBeforeOffline + 1);
  assert.equal(h.state.offline, true);
  h.state.offline = false;
  const recovered = await runtime.call({action: 'process', source_id: offlineSource.id,
    intent_id: offlineSource.intentId});
  assert.ok(recovered.ok, JSON.stringify(recovered));
  assert.equal(recovered.value.status, 'saved');
  assert.equal(h.state.versions.length, versionsBeforeOffline + 1);
  assert.equal(h.state.uploads.length, uploadsBeforeOffline + 1);
  assert.equal(h.state.writes.length, writesBeforeOffline + 1);
  assert.equal(h.state.versions.find(version => version.intent_id === offlineSource.intentId).id,
    recovered.value.version.id);

  // 写入不明且未查到记录：返回 UNCERTAIN，不宣称成功；重试同意图后只落一个版本。
  const uncertainSource = h.addSource({bytes: ringImage({color: [80, 170, 170]}), category: 'print',
    route: 'direct', side: 'front'});
  h.state.dropNextSaveBeforeStore = true;
  const uncertain = await runtime.call({action: 'process', source_id: uncertainSource.id,
    intent_id: uncertainSource.intentId});
  assert.deepEqual(uncertain, {ok: false, error: 'UNCERTAIN'});
  assert.equal(h.state.versions.length, versionsBeforeOffline + 1);
  const retried = await runtime.call({action: 'process', source_id: uncertainSource.id,
    intent_id: uncertainSource.intentId});
  assert.ok(retried.ok, JSON.stringify(retried));
  assert.equal(retried.value.status, 'saved');
  assert.equal(h.state.versions.length, versionsBeforeOffline + 2);
  assert.equal(new Set(h.state.versions.map(version => version.intent_id)).size, versionsBeforeOffline + 2);
  assertNoSensitive({results: [saved, replay, cancelled, cancelResult, exitResult, writeResult, dropped, retryDrop,
    offlineSave, recovered, uncertain, retried], writes: h.state.writes, uploads: h.state.uploads});
  assert.deepEqual(await noTempLeft(before), []);
});

test('AC04 受控桥（Node 替身）：列表筛选、详情与按版本解析逐面图片，拒绝任意下载', async t => {
  const h = createHarness(t);
  const previews = [];
  const runtime = createRuntime(h, {preview: (bytes, large) => {
    previews.push({bytes: Buffer.from(bytes), large});
    return 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
  }});
  const versionId = randomUUID(), designId = randomUUID();
  const ring = ringImage();
  const body = bodyImage();
  const artFront = randomUUID(), refFront = randomUUID(), artBack = randomUUID(), refBack = randomUUID();
  h.addAsset(artFront, Buffer.from(ring), {kind: 'print_art', mime_type: 'image/png', width_px: 220, height_px: 200});
  h.addAsset(refFront, Buffer.from(body), {kind: 'source', mime_type: 'image/png', width_px: 360, height_px: 480});
  h.addAsset(artBack, Buffer.from(ring), {kind: 'print_art', mime_type: 'image/png', width_px: 220, height_px: 200});
  h.addAsset(refBack, Buffer.from(body), {kind: 'source', mime_type: 'image/png', width_px: 360, height_px: 480});
  h.state.versions.push({
    id: versionId, design_id: designId, source_id: randomUUID(), version_no: 1, state: 'ready', face_mode: 'pair',
    faces: [
      {side: 'front', asset_id: artFront, reference_asset_id: refFront, quality: {issues: []}},
      {side: 'back', asset_id: artBack, reference_asset_id: refBack, quality: {issues: ['blur']}}
    ], row_version: 1, origin: 'extracted', created_at: '2026-12-21T15:30:00+08:00', created_by: 'member-1',
    intent_id: randomUUID()
  });

  const list = await runtime.call({action: 'list', state: 'ready', face_mode: 'pair', design_id: designId, limit: 20});
  assert.ok(list.ok, JSON.stringify(list));
  assert.equal(list.value.items.length, 1);
  assert.equal(list.value.next_cursor, undefined);
  assert.match(h.state.queries.at(-1), /limit=20/);
  assert.match(h.state.queries.at(-1), /state=ready/);
  assert.match(h.state.queries.at(-1), /face_mode=pair/);
  assert.match(h.state.queries.at(-1), /design_id=/);

  const detail = await runtime.call({action: 'detail', id: versionId});
  assert.ok(detail.ok);
  assert.equal(detail.value.id, versionId);

  const art = await runtime.call({action: 'picture', id: versionId, side: 'front', kind: 'art'});
  assert.ok(art.ok, JSON.stringify(art));
  assert.match(art.value, /^data:image\/png;base64,/);
  assert.equal(previews.at(-1).large, false);
  assert.equal(previews.at(-1).bytes.equals(Buffer.from(ring)), true);

  const reference = await runtime.call({action: 'picture', id: versionId, side: 'back', kind: 'reference', large: true});
  assert.ok(reference.ok, JSON.stringify(reference));
  assert.equal(previews.at(-1).large, true);
  assert.equal(previews.at(-1).bytes.equals(Buffer.from(body)), true);
  assert.ok(h.state.storageCalls.every(call => call.credentials === 'omit' && call.redirect === 'error'));

  // 任何附加 URL/路径/资产 ID 均不进入下载解析；缺面只返回安全错误。
  const callsBefore = h.state.requests.length;
  for (const input of [
    {action: 'picture', id: versionId, side: 'front', kind: 'art', asset_id: artBack},
    {action: 'picture', id: versionId, side: 'front', kind: 'art', url: 'https://evil.invalid/x'},
    {action: 'picture', id: versionId, side: 'left', kind: 'art'},
    {action: 'picture', id: versionId, side: 'front', kind: 'other'},
    {action: 'picture', id: versionId, side: 'front', kind: 'art', large: 'yes'},
  ]) {
    const response = await runtime.call(input);
    assert.equal(response.ok, false);
    assert.equal(response.error, 'INVALID_INPUT');
  }
  assert.equal(h.state.requests.length, callsBefore);
  const onlyFront = randomUUID();
  h.state.versions.push({...structuredClone(h.state.versions[0]), id: onlyFront, faces: [h.state.versions[0].faces[0]]});
  const missing = await runtime.call({action: 'picture', id: onlyFront, side: 'back', kind: 'art'});
  assert.deepEqual(missing, {ok: false, error: 'UNAVAILABLE'});

  const noPermission = createRuntime(h, {permissions: ['listSources']});
  assert.deepEqual(await noPermission.call({action: 'picture', id: versionId, side: 'front', kind: 'art'}),
    {ok: false, error: 'DENIED'});
  assert.deepEqual(await noPermission.call({action: 'process', source_id: randomUUID(), intent_id: randomUUID()}),
    {ok: false, error: 'DENIED'});
});

test('AC04 既有会话装配：design 桥走 Bearer 会话，退出时中止并清空', async t => {
  const account = {organization_id: randomUUID(), member_id: randomUUID(), device_id: randomUUID(),
    display_name: '测试成员', role: 'operator', permissions: [...OPERATOR]};
  const sourceId = randomUUID(), intentId = randomUUID(), assetId = randomUUID();
  let designBridge;
  let allowedCalls = 0;
  const authHeaders = [];
  let block = false;
  const blockedStarted = Promise.withResolvers();
  const transport = async (url, options = {}) => {
    const parsed = new URL(String(url));
    if (parsed.origin !== 'https://example.invalid') throw new Error('unexpected_origin');
    const path = parsed.pathname;
    if (options.headers?.Authorization) authHeaders.push(options.headers.Authorization);
    if (path === '/api/v1/sessions' && options.method === 'POST') {
      return Response.json({account, access_token: 'token-1', refresh_token: 'refresh-1'});
    }
    if (path === '/api/v1/me') return Response.json(account);
    if (path === '/api/v1/design-versions') return Response.json({items: []});
    if (path === '/api/v1/sources/' + sourceId) {
      if (block) {
        blockedStarted.resolve();
        await new Promise((_, reject) => {
          const abort = () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); };
          if (options.signal?.aborted) abort();
          else options.signal?.addEventListener('abort', abort, {once: true});
        });
      }
      return Response.json({
        id: sourceId, asset_id: assetId, sha256: 'a'.repeat(64), size_bytes: 100, width: 10, height: 10,
        category: 'print', intents: [{id: intentId, route: 'generate', count: 5, side: 'front', partner_id: null}]
      });
    }
    if (path === '/api/v1/sessions/current' && options.method === 'DELETE') return new Response(null, {status: 204});
    throw new Error('unexpected_api');
  };
  const call = createSession({
    origin: 'https://example.invalid', version: '1', transport,
    onDesign(controller) { designBridge = controller || undefined; if (controller) allowedCalls += 1; }
  });
  t.after(() => call.close());
  const login = await call('login', {username: 'demo', password: 'password', remember: false});
  assert.ok(login.ok, JSON.stringify(login));
  assert.ok(designBridge, '登录后应装配受控 design 桥');
  assert.equal(allowedCalls, 1);
  const bridge = designBridge;
  const skipped = await bridge.call({action: 'process', source_id: sourceId, intent_id: intentId});
  assert.deepEqual(skipped, {ok: true, value: {status: 'skipped', reasons: ['generate_out_of_scope']}});
  assert.ok(authHeaders.includes('Bearer token-1'), 'design 请求必须沿用会话访问令牌');
  assert.ok(authHeaders.every(header => header === 'Bearer token-1'));

  block = true;
  const active = bridge.call({action: 'process', source_id: sourceId, intent_id: intentId});
  await blockedStarted.promise;
  const logout = await call('logout');
  assert.ok(logout.ok, JSON.stringify(logout));
  assert.equal(designBridge, undefined, '退出时清空桥引用');
  const aborted = await active;
  assert.deepEqual(aborted, {ok: true, value: {status: 'cancelled', reasons: ['cancelled']}});
  assert.deepEqual(await bridge.call({action: 'list'}),
    {ok: false, error: 'UNAVAILABLE'}, '旧会话桥中止后不可再使用');
  block = false;
});
