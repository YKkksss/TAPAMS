/**
 * TASK-013 AC04 Electron 实际运行时验证。
 * 使用真实 Electron 主进程、真实 preload.cjs、真实 design-runtime.cjs、真实 TS 加载与 nativeImage；
 * 仅 API 与对象存储使用进程内替身，仅合成 PNG，不打开用户工作台数据或网络。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {_electron} from 'playwright';
import sharp from 'sharp';

const desktop = fileURLToPath(new URL('../../', import.meta.url));
const runtimePath = resolve(desktop, 'workbench/design-runtime.cjs');
const preloadPath = resolve(desktop, 'workbench/preload.cjs');

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('AC04 Electron 实际加载 TS 设计桥、preload 与 nativeImage 逐面图片，generate 不处理', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'TAPAMS-013-'));
  let app;
  t.after(async () => {
    try { await app?.close(); } finally { await rm(root, {recursive: true, force: true, maxRetries: 6}); }
  });
  const art = await sharp({create: {width: 64, height: 64, channels: 4,
    background: {r: 220, g: 75, b: 110, alpha: 0.6}}}).png().toBuffer();
  const reference = await sharp({create: {width: 64, height: 64, channels: 3,
    background: {r: 80, g: 116, b: 170}}}).png().toBuffer();
  await writeFile(join(root, 'art.png'), art);
  await writeFile(join(root, 'reference.png'), reference);
  await writeFile(join(root, 'index.html'), '<!doctype html><html><body>design bridge</body></html>');
  const versionId = randomUUID(), sourceId = randomUUID(), intentId = randomUUID();
  const designId = randomUUID(), artId = randomUUID(), refId = randomUUID();
  const fixture = `
const {app, BrowserWindow, ipcMain} = require('electron');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');
const {createDesignRuntime} = require(process.env.TAPAMS_013_RUNTIME);
const root = process.env.TAPAMS_013_ROOT;
const versionId = process.env.TAPAMS_013_VERSION;
const sourceId = process.env.TAPAMS_013_SOURCE;
const intentId = process.env.TAPAMS_013_INTENT;
const artId = process.env.TAPAMS_013_ART;
const refId = process.env.TAPAMS_013_REF;
const art = readFileSync(join(root, 'art.png'));
const reference = readFileSync(join(root, 'reference.png'));
const {createHash} = require('node:crypto');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const asset = (id, kind, bytes) => ({id, kind, state: 'ready', mime_type: 'image/png',
  size_bytes: bytes.byteLength, sha256: sha(bytes), width_px: 64, height_px: 64});
const assets = new Map([[artId, asset(artId, 'print_art', art)], [refId, asset(refId, 'source', reference)]]);
const version = {id: versionId, design_id: '${designId}', source_id: '${randomUUID()}', version_no: 1, state: 'ready',
  face_mode: 'front', faces: [{side: 'front', asset_id: artId, reference_asset_id: refId, quality: {issues: []}}],
  row_version: 1, origin: 'extracted', created_at: '2026-12-21T15:30:00+08:00', created_by: 'member-1', intent_id: '${randomUUID()}'};
const api = async (url, method = 'GET') => {
  if (method === 'GET' && url.startsWith('/design-versions?')) return {items: [structuredClone(version)]};
  if (method === 'GET' && url === '/design-versions/${versionId}') return structuredClone(version);
  if (method === 'GET' && url.startsWith('/assets/')) {
    const item = assets.get(url.slice('/assets/'.length));
    if (!item) throw Error('offline');
    return structuredClone(item);
  }
  if (method === 'POST' && url.startsWith('/assets/') && url.endsWith('/download')) {
    const id = url.split('/')[2];
    return {asset_id: id, download_url: 'https://storage.invalid/blob/' + id + '?signature=secret',
      expires_at: new Date(Date.now() + 60000).toISOString()};
  }
  if (method === 'GET' && url === '/sources/${sourceId}') {
    return {id: sourceId, asset_id: refId, sha256: sha(reference), size_bytes: reference.byteLength,
      width: 64, height: 64, category: 'print',
      intents: [{id: intentId, route: 'generate', count: 5, side: 'front', partner_id: null}]};
  }
  throw Error('unexpected_api');
};
const transport = async (url, options) => {
  if (options.method !== 'GET') throw Error('unexpected_transport');
  const id = new URL(String(url)).pathname.split('/').pop();
  return new Response(id === artId ? art : reference, {status: 200});
};
const controller = new AbortController();
const runtime = createDesignRuntime({api, signal: controller.signal, storageOrigin: 'https://storage.invalid',
  transport, allowed: name => ['listSources', 'assetRead', 'assetDownload', 'assetUpload', 'assetComplete', 'createSource'].includes(name),
  extraction: {}});
ipcMain.handle('pod:design', (_event, input) => runtime.call(input));
app.setPath('userData', root);
app.whenReady().then(async () => {
  const win = new BrowserWindow({show: false, webPreferences: {
    preload: process.env.TAPAMS_013_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true
  }});
  await win.loadURL(pathToFileURL(join(root, 'index.html')).href);
}).catch(error => { console.error(error); app.exit(1); });
`;
  const fixturePath = join(root, 'main.cjs');
  await writeFile(fixturePath, fixture);
  app = await _electron.launch({
    args: [fixturePath, '--user-data-dir=' + root],
    env: {...process.env, TAPAMS_013_ROOT: root, TAPAMS_013_RUNTIME: runtimePath,
      TAPAMS_013_PRELOAD: preloadPath, TAPAMS_013_VERSION: versionId, TAPAMS_013_SOURCE: sourceId,
      TAPAMS_013_INTENT: intentId, TAPAMS_013_ART: artId, TAPAMS_013_REF: refId},
    timeout: 20000
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const result = await page.evaluate(async ({versionId, sourceId, intentId}) => {
    const list = await window.pod.design('list', {limit: 20, face_mode: 'front'});
    const detail = await window.pod.design('detail', {id: versionId});
    const artPicture = await window.pod.design('picture', {id: versionId, side: 'front', kind: 'art'});
    const refPicture = await window.pod.design('picture', {id: versionId, side: 'front', kind: 'reference', large: true});
    const skipped = await window.pod.design('process', {source_id: sourceId, intent_id: intentId});
    let invalid;
    try { await window.pod.design('evil', {}); } catch (error) { invalid = 'threw:' + error.message; }
    const callable = await window.pod.design('cancel', {intent_id: intentId});
    return {list, detail, artPicture, refPicture, skipped, invalid, callable, hasDesign: typeof window.pod.design};
  }, {versionId, sourceId, intentId});
  assert.equal(result.hasDesign, 'function');
  assert.ok(result.list.ok, JSON.stringify(result.list));
  assert.equal(result.list.value.items.length, 1);
  assert.equal(result.list.value.items[0].id, versionId);
  assert.ok(result.detail.ok);
  assert.equal(result.detail.value.id, versionId);
  assert.ok(result.artPicture.ok, JSON.stringify(result.artPicture));
  assert.match(result.artPicture.value, /^data:image\/png;base64,/);
  assert.ok(result.artPicture.value.length > 200, 'nativeImage 应实际生成缩略图 data URL');
  assert.ok(result.refPicture.ok, JSON.stringify(result.refPicture));
  assert.match(result.refPicture.value, /^data:image\/png;base64,/);
  assert.ok(result.refPicture.value.length > 200);
  assert.deepEqual(result.skipped, {ok: true, value: {status: 'skipped', reasons: ['generate_out_of_scope']}});
  assert.equal(result.invalid, 'threw:操作无效');
  assert.deepEqual(result.callable, {ok: true, value: {cancelled: false}});
});
