/**
 * TASK-004 / ORC-03 真实本机提取与候选结果校验测试。
 * 仅使用合成样本、本机 Python CPU 规则模式和系统临时目录；每个用例结束清理。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {cp, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {deflateSync, inflateSync} from 'node:zlib';
import {buildSourceJob} from './source-job.ts';
import {runSourceResult, validateSourceResult, SourceResultError} from './source-result.ts';

if (typeof process.env.P08_PYTHON !== 'string' || process.env.P08_PYTHON.length === 0) {
  throw new Error('缺少 P08_PYTHON：必须由 PowerShell 7 在 desktop/ 下提供本机 Python 绝对路径，不能跳过真实提取');
}
const PYTHON = resolve(process.env.P08_PYTHON);
const pythonStat = await lstat(PYTHON).catch(() => null);
if (!pythonStat || !pythonStat.isFile()) {
  throw new Error(`P08_PYTHON 指向的本机 Python 不存在或不是文件：${PYTHON}`);
}

// ---------- 合成 PNG 编解码（无第三方依赖，输出像素在 Node 中独立重新解码） ----------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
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
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodePng(bytes) {
  assert.ok(bytes.length > 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE), 'PNG 签名');
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
    assert.equal(crc32(Buffer.concat([bytes.subarray(offset + 4, offset + 8), data])), expectedCrc, 'PNG CRC');
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, '仅解码 8 位 PNG');
      const colorType = data[9];
      if (colorType === 6) channels = 4;
      else if (colorType === 2) channels = 3;
      else throw new Error(`不支持的 PNG 颜色类型 ${colorType}`);
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  assert.ok(width > 0 && height > 0 && channels > 0);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  assert.equal(raw.length, (stride + 1) * height);
  const pixels = new Uint8Array(width * height * channels);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value;
      if (filter === 0) value = row[x];
      else if (filter === 1) value = row[x] + left;
      else if (filter === 2) value = row[x] + up;
      else if (filter === 3) value = row[x] + Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        value = row[x] + predictor;
      } else {
        throw new Error(`未知 PNG 过滤器 ${filter}`);
      }
      current[x] = value & 0xff;
    }
    pixels.set(current, y * stride);
    previous = current;
  }
  return {width, height, channels, data: pixels};
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function alphaStats(png) {
  let transparent = 0;
  let opaque = 0;
  let partial = 0;
  for (let index = 3; index < png.data.length; index += 4) {
    const alpha = png.data[index];
    if (alpha === 0) transparent += 1;
    else if (alpha === 255) opaque += 1;
    else partial += 1;
  }
  return {total: png.width * png.height, transparent, opaque, partial};
}

function rgbaAt(png, x, y) {
  const index = (y * png.width + x) * 4;
  return [...png.data.subarray(index, index + 4)];
}

// 与 test_pipeline.py 的 sample() 像素一致：360×480 衣身、矩形布色、白色圆环和内部圆孔。
function sampleBodyImage() {
  const width = 360;
  const height = 480;
  const data = new Uint8Array(width * height * 3);
  const set = (x, y, r, g, b) => {
    const index = (y * width + x) * 3;
    data[index] = r;
    data[index + 1] = g;
    data[index + 2] = b;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) set(x, y, 245, 245, 245);
  }
  for (let y = 50; y <= 435; y += 1) {
    for (let x = 55; x <= 305; x += 1) set(x, y, 80, 116, 170);
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distance = (x - 180) ** 2 + (y - 210) ** 2;
      if (distance <= 66 ** 2) set(x, y, 252, 252, 252);
      if (distance <= 22 ** 2) set(x, y, 80, 116, 170);
    }
  }
  return {width, height, channels: 3, data};
}

// 与 test_pipeline.py 的 sample(True) 一致：220×200 透明圆环，外圈 RGBA(220,75,110,255)，中心透明。
function ringImage({
  width = 220,
  height = 200,
  cx = 110,
  cy = 100,
  outer = 80,
  inner = 20,
  color = [220, 75, 110],
} = {}) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const distance = (x - cx) ** 2 + (y - cy) ** 2;
      if (distance <= outer ** 2) {
        data[index] = color[0];
        data[index + 1] = color[1];
        data[index + 2] = color[2];
        data[index + 3] = 255;
      }
      if (distance <= inner ** 2) {
        data[index] = 0;
        data[index + 1] = 0;
        data[index + 2] = 0;
        data[index + 3] = 0;
      }
    }
  }
  return {width, height, channels: 4, data};
}

function secondRingImage() {
  return ringImage({width: 180, height: 160, cx: 90, cy: 80, outer: 60, inner: 25, color: [40, 200, 90]});
}

function flatImage() {
  const width = 200;
  const height = 200;
  const data = new Uint8Array(width * height * 3).fill(123);
  return {width, height, channels: 3, data};
}

function pngBytes(image) {
  return encodePng(image.width, image.height, image.channels, image.data);
}

// ---------- ORC-02 输入构造（只用于本机离线合成样本） ----------

function makeIntent({id, route, side = 'front', partnerId = null, count = 0}) {
  return {id, route, count, side, partner_id: partnerId};
}

function makeSource({id, assetId, bytes, category, intents, width, height}) {
  return {
    id,
    asset_id: assetId,
    category,
    width,
    height,
    size_bytes: bytes.byteLength,
    sha256: sha256(bytes),
    intents,
  };
}

function singlePrintBackSource(image, bytes) {
  return buildSourceJob({
    sources: [makeSource({
      id: 'source-back',
      assetId: 'asset-back',
      bytes,
      category: 'print',
      width: image.width,
      height: image.height,
      intents: [makeIntent({id: 'intent-direct', route: 'direct', side: 'back', partnerId: null})],
    })],
    intentId: 'intent-direct',
    bytesByAssetId: new Map([['asset-back', bytes]]),
  });
}

function singleGarmentFrontSource(image, bytes) {
  return buildSourceJob({
    sources: [makeSource({
      id: 'source-front',
      assetId: 'asset-front',
      bytes,
      category: 'garment',
      width: image.width,
      height: image.height,
      intents: [makeIntent({id: 'intent-extract', route: 'extract', side: 'front', partnerId: null})],
    })],
    intentId: 'intent-extract',
    bytesByAssetId: new Map([['asset-front', bytes]]),
  });
}

function pairPrintSources(frontImage, frontBytes, backImage, backBytes) {
  return buildSourceJob({
    sources: [
      makeSource({
        id: 'source-front',
        assetId: 'asset-front',
        bytes: frontBytes,
        category: 'print',
        width: frontImage.width,
        height: frontImage.height,
        intents: [makeIntent({id: 'intent-pair', route: 'direct', side: 'front', partnerId: 'source-back'})],
      }),
      makeSource({
        id: 'source-back',
        assetId: 'asset-back',
        bytes: backBytes,
        category: 'print',
        width: backImage.width,
        height: backImage.height,
        intents: [makeIntent({id: 'intent-pair', route: 'direct', side: 'back', partnerId: 'source-front'})],
      }),
    ],
    intentId: 'intent-pair',
    bytesByAssetId: new Map([['asset-front', frontBytes], ['asset-back', backBytes]]),
  });
}

function pairGarmentWithBadBack(frontBytes) {
  const badBack = Buffer.from('synthetic-broken-back-image');
  return buildSourceJob({
    sources: [
      makeSource({
        id: 'source-front',
        assetId: 'asset-front',
        bytes: frontBytes,
        category: 'garment',
        width: 360,
        height: 480,
        intents: [makeIntent({id: 'intent-pair', route: 'extract', side: 'front', partnerId: 'source-back'})],
      }),
      makeSource({
        id: 'source-back',
        assetId: 'asset-back',
        bytes: badBack,
        category: 'garment',
        width: 360,
        height: 480,
        intents: [makeIntent({id: 'intent-pair', route: 'extract', side: 'back', partnerId: 'source-front'})],
      }),
    ],
    intentId: 'intent-pair',
    bytesByAssetId: new Map([['asset-front', frontBytes], ['asset-back', badBack]]),
  });
}

async function withTempRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'p08-source-result-'));
  try {
    return await fn(root);
  } finally {
    await rm(root, {recursive: true, force: true});
    assert.equal(existsSync(root), false, '测试临时目录必须清理');
  }
}

async function runReal(sourceJob, output) {
  return runSourceResult({
    sourceJob,
    runtime: {python: PYTHON, threads: 2},
    output,
  });
}

async function expectSourceResultError(promise, code) {
  let caught;
  await assert.rejects(promise, (error) => {
    caught = error;
    assert.ok(error instanceof SourceResultError, `应抛出 SourceResultError，实际 ${error}`);
    assert.equal(error.name, 'SourceResultError');
    assert.equal(error.code, code);
    return true;
  });
  return caught;
}

async function expectUnsafeDirectory(promise) {
  return expectSourceResultError(promise, 'UNSAFE_DIRECTORY');
}

// ---------- AC01 ----------

test('AC01 单张背面 direct 透明圆环走 ORC-02 和真实提取器，输出独立透明 print.png 且不当作审核通过', async (t) => {
  const ring = ringImage();
  const bytes = pngBytes(ring);
  const sourceJob = singlePrintBackSource(ring, bytes);
  assert.equal(sourceJob.status, 'ready');
  assert.equal(sourceJob.job.face_mode, 'back');

  await withTempRoot(async (root) => {
    const output = join(root, 'ac01');
    const result = await runReal(sourceJob, output);

    assert.equal(result.status, 'candidate');
    assert.equal(result.complete, true);
    assert.equal(result.audit_status, 'not_reviewed');
    assert.equal(result.persisted, false);
    assert.equal(result.intent_id, 'intent-direct');
    assert.equal(result.report_version, 'p08-cpu-1');
    assert.equal(result.output, resolve(output));
    assert.deepEqual(result.excluded, []);
    assert.deepEqual(result.issues, []);
    assert.equal(result.groups.length, 1);
    assert.equal(result.entries.length, 1);

    const group = result.groups[0];
    assert.equal(group.status, 'candidate');
    assert.equal(group.complete, true);
    assert.equal(group.report_status, 'candidate');
    assert.deepEqual(group.reasons, []);
    assert.deepEqual(group.issues, []);
    assert.deepEqual(group.missing_sides, []);
    assert.deepEqual(group.missing_asset_ids, []);
    assert.equal(group.selected.length, 1);

    const entry = result.entries[0];
    assert.equal(entry.intent_id, 'intent-direct');
    assert.equal(entry.source_id, 'source-back');
    assert.equal(entry.asset_id, 'asset-back');
    assert.equal(entry.side, 'back');
    assert.equal(entry.kind, 'artwork');
    assert.equal(entry.route, 'direct');
    assert.equal(entry.category, 'print');
    assert.equal(entry.status, 'selected');
    assert.equal(entry.directory, '01-back');
    assert.equal(entry.source_placement, null);
    assert.deepEqual(entry.crop, [0, 0, 220, 200]);
    assert.deepEqual(entry.issues, []);

    const ref = entry.print;
    assert.ok(ref);
    assert.deepEqual(Object.keys(ref).sort(), [
      'bytes', 'directory', 'height', 'path', 'relative_path', 'sha256', 'width',
    ]);
    assert.equal(ref.directory, '01-back');
    assert.equal(ref.relative_path, '01-back/print.png');
    assert.equal(ref.path, join(resolve(output), '01-back', 'print.png'));
    assert.ok(ref.path.endsWith(join('01-back', 'print.png')));
    assert.equal(ref.width, 220);
    assert.equal(ref.height, 200);

    const rawFile = await readFile(ref.path);
    assert.equal(ref.bytes, rawFile.byteLength);
    assert.equal(ref.sha256, sha256(rawFile));
    assert.ok(rawFile.subarray(0, 8).equals(PNG_SIGNATURE));
    const decoded = decodePng(rawFile);
    assert.equal(decoded.width, 220);
    assert.equal(decoded.height, 200);
    assert.equal(decoded.channels, 4);
    assert.deepEqual(Buffer.from(decoded.data), Buffer.from(ring.data), '解码后 RGBA 必须与原稿一致');
    const stats = alphaStats(decoded);
    assert.equal(stats.total, 220 * 200);
    assert.ok(stats.opaque > 0 && stats.transparent > 0);
    assert.deepEqual(rgbaAt(decoded, 110, 100), [0, 0, 0, 0], '中心圆孔透明');
    assert.deepEqual(rgbaAt(decoded, 110, 30), [220, 75, 110, 255], '外环原色保留');

    // 预览文件由算法同时生成，但结果引用只指向独立 print.png。
    const directoryFiles = (await readdir(join(output, '01-back'))).sort();
    assert.ok(directoryFiles.includes('print.png'));
    assert.ok(directoryFiles.includes('dark.png') && directoryFiles.includes('light.png'));
    assert.equal(entry.print.relative_path.endsWith('dark.png'), false);
    assert.equal(entry.print.relative_path.endsWith('light.png'), false);

    const diskReport = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    assert.deepEqual(diskReport.excluded, []);
    assert.equal(diskReport.groups[0].selected[0], '01-back');
    assert.equal(diskReport.groups[0].inputs[0].source_placement, null);
    assert.equal(diskReport.groups[0].inputs[0].png_sha256, ref.sha256);

    t.diagnostic(`AC01 status=${result.status} complete=${result.complete} audit=${result.audit_status} persisted=${result.persisted} ref=${ref.relative_path} dims=${decoded.width}x${decoded.height} transparent=${stats.transparent} opaque=${stats.opaque} placement=${JSON.stringify(entry.source_placement)}`);
  });
});

// ---------- AC02 ----------

test('AC02 合成衣身正面 extract 真实产出透明候选，保留位置与实际状态，不是整张衣身或回贴图', async (t) => {
  const body = sampleBodyImage();
  const bytes = pngBytes(body);
  const sourceJob = singleGarmentFrontSource(body, bytes);
  assert.equal(sourceJob.status, 'ready');
  assert.equal(sourceJob.job.items[0].kind, 'photo');

  await withTempRoot(async (root) => {
    const output = join(root, 'ac02');
    const result = await runReal(sourceJob, output);

    assert.equal(result.status, 'candidate');
    assert.equal(result.complete, true);
    assert.equal(result.audit_status, 'not_reviewed');
    assert.equal(result.persisted, false);
    assert.equal(result.entries.length, 1);
    assert.equal(result.groups.length, 1);

    const group = result.groups[0];
    assert.equal(group.status, 'candidate');
    assert.equal(group.report_status, 'candidate');
    assert.deepEqual(group.reasons, []);
    assert.equal(group.selected.length, 1);

    const entry = result.entries[0];
    assert.equal(entry.intent_id, 'intent-extract');
    assert.equal(entry.source_id, 'source-front');
    assert.equal(entry.asset_id, 'asset-front');
    assert.equal(entry.side, 'front');
    assert.equal(entry.kind, 'photo');
    assert.equal(entry.status, 'selected');
    assert.equal(entry.directory, '01-front');
    assert.ok(entry.crop);
    assert.equal(entry.crop.length, 4);
    assert.notDeepEqual(entry.crop, [0, 0, 360, 480], '裁框不能是整张衣身');
    assert.ok(entry.source_placement, '照片提取必须保留 source_placement');
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.equal(typeof entry.source_placement[key], 'number');
      assert.ok(Number.isFinite(entry.source_placement[key]));
    }
    assert.ok(entry.source_placement.x >= 0 && entry.source_placement.x < 1);
    assert.ok(entry.source_placement.y >= 0 && entry.source_placement.y < 1);
    assert.ok(entry.source_placement.width > 0 && entry.source_placement.width < 1);
    assert.ok(entry.source_placement.height > 0 && entry.source_placement.height < 1);
    assert.equal(entry.source_placement.rotation_deg, 0);

    const ref = entry.print;
    assert.ok(ref);
    assert.ok(ref.path.endsWith(join('01-front', 'print.png')));
    const decoded = decodePng(await readFile(ref.path));
    assert.equal(decoded.channels, 4);
    assert.equal(ref.width, decoded.width);
    assert.equal(ref.height, decoded.height);
    assert.equal(ref.sha256, sha256(await readFile(ref.path)));

    const cropWidth = entry.crop[2] - entry.crop[0];
    const cropHeight = entry.crop[3] - entry.crop[1];
    assert.equal(decoded.width, cropWidth);
    assert.equal(decoded.height, cropHeight);
    assert.ok(decoded.width < body.width && decoded.height < body.height, '不能输出整张衣身');
    assert.ok(decoded.width * decoded.height < body.width * body.height);

    const stats = alphaStats(decoded);
    assert.equal(stats.total, decoded.width * decoded.height);
    assert.ok(stats.transparent > 0, '必须存在透明像素');
    assert.ok(stats.opaque > 0, '必须存在非透明印花像素');
    assert.ok(stats.opaque < stats.total, '不能整块不透明');
    const center = rgbaAt(decoded, Math.floor(decoded.width / 2), Math.floor(decoded.height / 2));
    assert.equal(center[3], 0, '圆环内部圆孔应为透明，而不是回贴衣身色');
    let brightOpaque = 0;
    for (let index = 0; index < decoded.data.length; index += 4) {
      if (decoded.data[index + 3] === 255 &&
          decoded.data[index] > 200 && decoded.data[index + 1] > 200 && decoded.data[index + 2] > 200) {
        brightOpaque += 1;
      }
    }
    assert.ok(brightOpaque > 0, '应保留白色印花像素');

    // 回贴预览 overlay.png 是另一份文件，不能作为 print.png 结果。
    const overlay = await readFile(join(output, '01-front', 'overlay.png'));
    assert.notEqual(sha256(overlay), ref.sha256);
    assert.ok((await lstat(join(output, '01-front', 'location.png'))).isFile());
    assert.notEqual(ref.relative_path, '01-front/overlay.png');

    t.diagnostic(`AC02 status=${result.status} complete=${result.complete} dims=${decoded.width}x${decoded.height} crop=${JSON.stringify(entry.crop)} placement=${JSON.stringify(entry.source_placement)} alpha(total=${stats.total},transparent=${stats.transparent},opaque=${stats.opaque},partial=${stats.partial})`);
  });
});

// ---------- AC03 ----------

test('AC03 两张可区分透明原稿按正背真实运行 pair，独立 print.png 与资产逐一对应，缺面或改文件不报完整套', async (t) => {
  const front = ringImage();
  const back = secondRingImage();
  const frontBytes = pngBytes(front);
  const backBytes = pngBytes(back);
  assert.notEqual(sha256(frontBytes), sha256(backBytes));
  assert.notDeepEqual([front.width, front.height], [back.width, back.height]);
  const sourceJob = pairPrintSources(front, frontBytes, back, backBytes);
  assert.equal(sourceJob.status, 'ready');
  assert.equal(sourceJob.job.face_mode, 'pair');

  await withTempRoot(async (root) => {
    const output = join(root, 'ac03');
    const result = await runReal(sourceJob, output);

    assert.equal(result.status, 'candidate');
    assert.equal(result.complete, true);
    assert.equal(result.groups.length, 1);
    assert.equal(result.entries.length, 2);
    assert.equal(result.groups[0].selected.length, 2);
    assert.deepEqual(result.groups[0].missing_sides, []);
    assert.deepEqual(result.groups[0].missing_asset_ids, []);

    const frontEntry = result.entries.find((entry) => entry.side === 'front');
    const backEntry = result.entries.find((entry) => entry.side === 'back');
    assert.ok(frontEntry && backEntry);
    assert.equal(frontEntry.asset_id, 'asset-front');
    assert.equal(backEntry.asset_id, 'asset-back');
    assert.equal(frontEntry.directory, '01-front');
    assert.equal(backEntry.directory, '01-back');
    assert.equal(frontEntry.source_placement, null);
    assert.equal(backEntry.source_placement, null);
    assert.ok(frontEntry.print && backEntry.print);
    assert.notEqual(frontEntry.print.path, backEntry.print.path);
    assert.notEqual(frontEntry.print.sha256, backEntry.print.sha256);

    const frontPng = decodePng(await readFile(frontEntry.print.path));
    const backPng = decodePng(await readFile(backEntry.print.path));
    assert.deepEqual(Buffer.from(frontPng.data), Buffer.from(front.data), '正面 print.png 对应正面原稿');
    assert.deepEqual(Buffer.from(backPng.data), Buffer.from(back.data), '背面 print.png 对应背面原稿');
    assert.equal(frontPng.width, 220);
    assert.equal(frontPng.height, 200);
    assert.equal(backPng.width, 180);
    assert.equal(backPng.height, 160);
    assert.deepEqual(rgbaAt(frontPng, 110, 30), [220, 75, 110, 255]);
    assert.deepEqual(rgbaAt(backPng, 90, 35), [40, 200, 90, 255]);
    const frontStats = alphaStats(frontPng);
    const backStats = alphaStats(backPng);
    assert.ok(frontStats.transparent > 0 && frontStats.opaque > 0);
    assert.ok(backStats.transparent > 0 && backStats.opaque > 0);
    assert.equal(frontEntry.print.sha256, sha256(await readFile(frontEntry.print.path)));
    assert.equal(backEntry.print.sha256, sha256(await readFile(backEntry.print.path)));

    const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    assert.deepEqual(report.groups[0].selected, ['01-front', '01-back']);

    // 去掉背面选中目录再校验：不得报告完整套。
    const missingSelection = structuredClone(report);
    missingSelection.groups[0].selected = missingSelection.groups[0].selected.filter((name) => name !== '01-back');
    const missingSelectionResult = await validateSourceResult({sourceJob, report: missingSelection, output});
    assert.equal(missingSelectionResult.status, 'invalid');
    assert.equal(missingSelectionResult.complete, false);
    assert.ok(missingSelectionResult.groups[0].missing_sides.includes('back'));
    assert.ok(missingSelectionResult.groups[0].missing_asset_ids.includes('asset-back'));
    assert.ok(missingSelectionResult.issues.includes('candidate_missing_sides:back'));
    assert.equal(missingSelectionResult.groups[0].selected.length, 1);
    const missingBackEntry = missingSelectionResult.entries.find((entry) => entry.side === 'back');
    assert.equal(missingBackEntry.status, 'not_selected');
    assert.equal(missingBackEntry.print, null);
    assert.equal(missingSelectionResult.entries.find((entry) => entry.side === 'front').status, 'selected');

    // 去掉背面输入行但 selected 仍指向其目录：不得报告完整套。
    const missingRow = structuredClone(report);
    missingRow.groups[0].inputs = missingRow.groups[0].inputs.filter((row) => row.asset_id !== 'asset-back');
    const missingRowResult = await validateSourceResult({sourceJob, report: missingRow, output});
    assert.equal(missingRowResult.status, 'invalid');
    assert.equal(missingRowResult.complete, false);
    assert.ok(missingRowResult.issues.includes('selected_unmapped:01-back'));
    assert.ok(missingRowResult.issues.includes('input_missing:1'));
    assert.equal(missingRowResult.entries.find((entry) => entry.side === 'back').status, 'missing');
    assert.equal(missingRowResult.groups[0].selected.length, 1);

    // 隔离副本中删除背面 print.png：缺文件不得报告成功，仍保留正面可用诊断。
    const missingFileOutput = join(root, 'ac03-missing-file');
    await cp(output, missingFileOutput, {recursive: true});
    await rm(join(missingFileOutput, '01-back', 'print.png'));
    const missingFileResult = await validateSourceResult({
      sourceJob,
      report,
      output: missingFileOutput,
    });
    assert.equal(missingFileResult.status, 'invalid');
    assert.equal(missingFileResult.complete, false);
    assert.ok(missingFileResult.issues.includes('selected_file_missing:01-back'));
    assert.equal(missingFileResult.groups[0].selected.length, 1);
    assert.ok(missingFileResult.groups[0].selected[0].path.startsWith(missingFileOutput));
    assert.equal(missingFileResult.entries.find((entry) => entry.side === 'back').print, null);

    // 隔离副本中把正面 print.png 换到背面位置：摘要/非本次文件不得被接受。
    const swappedOutput = join(root, 'ac03-swapped');
    await cp(output, swappedOutput, {recursive: true});
    await copyFile(
      join(swappedOutput, '01-front', 'print.png'),
      join(swappedOutput, '01-back', 'print.png'),
    );
    const swappedResult = await validateSourceResult({sourceJob, report, output: swappedOutput});
    assert.equal(swappedResult.status, 'invalid');
    assert.equal(swappedResult.complete, false);
    assert.ok(swappedResult.issues.includes('selected_hash_mismatch:01-back'));
    assert.equal(swappedResult.entries.find((entry) => entry.side === 'back').print, null);
    assert.equal(swappedResult.groups[0].selected.length, 1);

    // 预览图路径不能作为选中目录。
    const previewSelection = structuredClone(report);
    previewSelection.groups[0].selected = ['01-back/dark.png'];
    await expectUnsafeDirectory(validateSourceResult({
      sourceJob,
      report: previewSelection,
      output,
    }));

    // review 报告原样保留原因，即使两个文件都存在也不得升级为完整候选。
    const reviewReport = structuredClone(report);
    reviewReport.groups[0].status = 'review';
    reviewReport.groups[0].reasons = ['manual_check'];
    const reviewResult = await validateSourceResult({sourceJob, report: reviewReport, output});
    assert.equal(reviewResult.status, 'review');
    assert.equal(reviewResult.complete, false);
    assert.deepEqual(reviewResult.groups[0].reasons, ['manual_check']);
    assert.equal(reviewResult.groups[0].complete, false);

    t.diagnostic(`AC03 pair status=${result.status} complete=${result.complete} dirs=${frontEntry.directory},${backEntry.directory} front=${frontPng.width}x${frontPng.height}(${frontStats.transparent}/${frontStats.opaque}) back=${backPng.width}x${backPng.height}(${backStats.transparent}/${backStats.opaque}) tamper=missing_face,missing_row,missing_file,hash_mismatch,preview,review`);
  });
});

// ---------- AC04 ----------

test('AC04 构造的异常报告：空组选中、空组列表、越界目录、预览名均无伪成功', async (t) => {
  const ring = ringImage();
  const bytes = pngBytes(ring);
  const sourceJob = singlePrintBackSource(ring, bytes);
  assert.equal(sourceJob.status, 'ready');

  await withTempRoot(async (root) => {
    const output = join(root, 'ac04-report');
    const baseline = await runReal(sourceJob, output);
    assert.equal(baseline.status, 'candidate');
    assert.equal(baseline.complete, true);
    const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));

    // 空组选中：候选报告却没有任何 selected。
    const emptySelected = structuredClone(report);
    emptySelected.groups[0].selected = [];
    const emptyResult = await validateSourceResult({sourceJob, report: emptySelected, output});
    assert.equal(emptyResult.status, 'invalid');
    assert.equal(emptyResult.complete, false);
    assert.equal(emptyResult.groups[0].status, 'invalid');
    assert.equal(emptyResult.groups[0].report_status, 'candidate');
    assert.deepEqual(emptyResult.groups[0].selected, []);
    assert.ok(emptyResult.issues.includes('candidate_missing_sides:back'));
    assert.ok(emptyResult.issues.includes('candidate_incomplete'));
    assert.equal(emptyResult.entries[0].status, 'not_selected');
    assert.equal(emptyResult.entries[0].print, null);

    // 空 groups 列表。
    const emptyGroups = structuredClone(report);
    emptyGroups.groups = [];
    const emptyGroupsResult = await validateSourceResult({sourceJob, report: emptyGroups, output});
    assert.equal(emptyGroupsResult.status, 'invalid');
    assert.equal(emptyGroupsResult.complete, false);
    assert.equal(emptyGroupsResult.groups.length, 1);
    assert.equal(emptyGroupsResult.groups[0].report_status, null);
    assert.ok(emptyGroupsResult.issues.includes('group_missing'));
    assert.ok(emptyGroupsResult.issues.includes('input_missing:0'));
    assert.equal(emptyGroupsResult.entries[0].status, 'missing');
    assert.equal(emptyGroupsResult.entries[0].print, null);

    // 越界路径、绝对路径、预览文件路径和分隔符均直接拒绝。
    const unsafeSelections = [
      '../escape',
      '..\\escape',
      '01-back/../../escape',
      '/tmp/outside',
      'C:\\outside',
      '01-back/print.png',
      '01-back/dark.png',
      '..',
      '.',
    ];
    for (const selection of unsafeSelections) {
      const tampered = structuredClone(report);
      tampered.groups[0].selected = [selection];
      await expectUnsafeDirectory(validateSourceResult({sourceJob, report: tampered, output}));
    }

    // 预览文件名本身不是目录映射，不得产出 print 引用。
    for (const selection of ['dark.png', 'print.png']) {
      const tampered = structuredClone(report);
      tampered.groups[0].selected = [selection];
      const result = await validateSourceResult({sourceJob, report: tampered, output});
      assert.equal(result.status, 'invalid');
      assert.equal(result.complete, false);
      assert.ok(result.issues.includes(`selected_unmapped:${selection}`));
      assert.equal(result.groups[0].selected.length, 0);
      assert.equal(result.entries[0].print, null);
    }

    t.diagnostic(`AC04 invalid reports: emptySelected=${emptyResult.status}/${emptyResult.complete} emptyGroups=${emptyGroupsResult.status}/${emptyGroupsResult.complete} unsafeRejected=${unsafeSelections.length} previewNamesRejected=2`);
  });
});

test('AC04 真实 review：缺背面且排除损坏输入时保留原因、诊断和已选正面，不升级', async (t) => {
  const body = sampleBodyImage();
  const bytes = pngBytes(body);
  const sourceJob = pairGarmentWithBadBack(bytes);
  assert.equal(sourceJob.status, 'ready');
  assert.equal(sourceJob.job.face_mode, 'pair');

  await withTempRoot(async (root) => {
    const output = join(root, 'ac04-review');
    const result = await runReal(sourceJob, output);

    assert.equal(result.status, 'review');
    assert.equal(result.complete, false);
    assert.equal(result.audit_status, 'not_reviewed');
    assert.equal(result.persisted, false);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].status, 'review');
    assert.equal(result.groups[0].report_status, 'review');
    assert.equal(result.groups[0].complete, false);
    assert.ok(result.groups[0].reasons.includes('missing_face'));
    assert.ok(result.groups[0].missing_sides.includes('back'));
    assert.ok(result.groups[0].missing_asset_ids.includes('asset-back'));
    assert.equal(result.excluded.length, 1);
    assert.deepEqual(result.excluded[0], {
      index: 1,
      asset_id: 'asset-back',
      side: 'back',
      reason: 'decode_error',
    });

    const frontEntry = result.entries.find((entry) => entry.side === 'front');
    const backEntry = result.entries.find((entry) => entry.side === 'back');
    assert.equal(frontEntry.status, 'selected');
    assert.ok(frontEntry.print);
    assert.equal(frontEntry.print.relative_path, '01-front/print.png');
    assert.ok(frontEntry.source_placement);
    assert.equal(backEntry.status, 'excluded');
    assert.deepEqual(backEntry.reasons, ['decode_error']);
    assert.equal(backEntry.print, null);
    assert.equal(result.groups[0].selected.length, 1);

    t.diagnostic(`AC04 review status=${result.status} complete=${result.complete} reasons=${JSON.stringify(result.groups[0].reasons)} excluded=${JSON.stringify(result.excluded)} selected=${result.groups[0].selected.map((ref) => ref.relative_path).join(',')}`);
  });
});

test('AC04 真实 failed：无可提取候选时不得报告成功或返回伪 print 引用', async (t) => {
  const flat = flatImage();
  const bytes = pngBytes(flat);
  const sourceJob = singleGarmentFrontSource(flat, bytes);
  assert.equal(sourceJob.status, 'ready');

  await withTempRoot(async (root) => {
    const output = join(root, 'ac04-failed');
    const result = await runReal(sourceJob, output);

    assert.equal(result.status, 'failed');
    assert.equal(result.complete, false);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].status, 'failed');
    assert.equal(result.groups[0].report_status, 'failed');
    assert.equal(result.groups[0].complete, false);
    assert.ok(result.groups[0].reasons.includes('no_candidate'));
    assert.deepEqual(result.groups[0].selected, []);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].status, 'not_selected');
    assert.ok(result.entries[0].reasons.includes('no_print'));
    assert.equal(result.entries[0].print, null);
    assert.equal(result.entries[0].crop, null);
    assert.equal(result.entries[0].source_placement, null);
    assert.deepEqual(await readdir(output), ['report.json']);

    t.diagnostic(`AC04 failed status=${result.status} complete=${result.complete} reasons=${JSON.stringify(result.groups[0].reasons)} entryStatus=${result.entries[0].status} entryReasons=${JSON.stringify(result.entries[0].reasons)} outputFiles=${JSON.stringify(await readdir(output))}`);
  });
});

test('AC04 预先取消可识别，不创建输出或提取暂存目录，临时目录清理后无遗留', async (t) => {
  const ring = ringImage();
  const bytes = pngBytes(ring);
  const sourceJob = singlePrintBackSource(ring, bytes);
  assert.equal(sourceJob.status, 'ready');
  const stagingBefore = new Set((await readdir(tmpdir())).filter((name) => name.startsWith('tapams-extract-')));

  await withTempRoot(async (root) => {
    const output = join(root, 'ac04-aborted');
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      runSourceResult({
        sourceJob,
        runtime: {python: PYTHON, threads: 2},
        output,
        signal: controller.signal,
      }),
      (error) => {
        assert.equal(error.name, 'AbortError');
        return true;
      },
    );
    assert.equal(existsSync(output), false);
    assert.deepEqual(await readdir(root), [], '取消后不得在临时根目录生成文件');
    const stagingAfter = (await readdir(tmpdir())).filter((name) => name.startsWith('tapams-extract-'));
    const leftStaging = stagingAfter.filter((name) => !stagingBefore.has(name));
    assert.deepEqual(leftStaging, [], '取消不得遗留 Python 输入暂存目录');
    t.diagnostic(`AC04 pre-abort name=AbortError outputExists=${existsSync(output)} rootEntries=${(await readdir(root)).length} stagingLeftover=${leftStaging.length}`);
  });
});

test('AC04 重复使用已有目录拒绝且不覆盖，真实成功后再次复用同样拒绝', async (t) => {
  const ring = ringImage();
  const bytes = pngBytes(ring);
  const sourceJob = singlePrintBackSource(ring, bytes);
  assert.equal(sourceJob.status, 'ready');

  await withTempRoot(async (root) => {
    // 1) 已存在带哨兵的目录：不启动覆盖、不改动原内容。
    const occupied = join(root, 'occupied');
    await mkdir(join(occupied, '01-back'), {recursive: true});
    await writeFile(join(occupied, 'report.json'), 'sentinel-report', 'utf8');
    await writeFile(join(occupied, '01-back', 'print.png'), 'sentinel-print', 'utf8');
    await expectSourceResultError(runReal(sourceJob, occupied), 'OUTPUT_EXISTS');
    assert.equal(await readFile(join(occupied, 'report.json'), 'utf8'), 'sentinel-report');
    assert.equal(await readFile(join(occupied, '01-back', 'print.png'), 'utf8'), 'sentinel-print');
    assert.deepEqual((await readdir(root)).sort(), ['occupied']);

    // 2) 真实成功后原样复用输出目录：拒绝且已有 print.png 字节不变。
    const output = join(root, 'reuse');
    const first = await runReal(sourceJob, output);
    assert.equal(first.status, 'candidate');
    assert.equal(first.complete, true);
    const printPath = join(output, '01-back', 'print.png');
    const before = await readFile(printPath);
    const digestBefore = sha256(before);
    await expectSourceResultError(runReal(sourceJob, output), 'OUTPUT_EXISTS');
    const after = await readFile(printPath);
    assert.equal(sha256(after), digestBefore);
    assert.deepEqual((await readdir(root)).sort(), ['occupied', 'reuse']);
    assert.deepEqual((await readdir(output)).sort(), ['01-back', 'report.json']);
    t.diagnostic(`AC04 reuse occupiedRejected=OUTPUT_EXISTS sentinelPreserved=true realRunStatus=${first.status} reuseRejected=OUTPUT_EXISTS printShaUnchanged=${sha256(after) === digestBefore}`);
  });
});

test('ORC-02 skipped 结果不启动提取器也不触碰输出目录', async (t) => {
  const ring = ringImage();
  const bytes = pngBytes(ring);
  const skipped = buildSourceJob({
    sources: [makeSource({
      id: 'source-gen',
      assetId: 'asset-gen',
      bytes,
      category: 'print',
      width: ring.width,
      height: ring.height,
      intents: [makeIntent({id: 'intent-gen', route: 'generate', side: 'front', partnerId: null, count: 4})],
    })],
    intentId: 'intent-gen',
    bytesByAssetId: new Map([['asset-gen', bytes]]),
  });
  assert.equal(skipped.status, 'skipped');
  await withTempRoot(async (root) => {
    const output = join(root, 'skipped-output');
    const result = await runSourceResult({
      sourceJob: skipped,
      runtime: {python: PYTHON, threads: 2},
      output,
    });
    assert.deepEqual(result, {
      status: 'skipped',
      complete: false,
      audit_status: 'not_reviewed',
      persisted: false,
      reason: 'generate_out_of_scope',
      intent_id: 'intent-gen',
      source_id: 'source-gen',
      asset_id: 'asset-gen',
      output: null,
    });
    assert.equal(existsSync(output), false);
    assert.deepEqual(await readdir(root), []);
    t.diagnostic(`skipped status=${result.status} outputCreated=${existsSync(output)}`);
  });
});

function withItemBytes(sourceJob, transform) {
  return {
    ...sourceJob,
    job: {
      ...sourceJob.job,
      items: sourceJob.job.items.map((item, index) => ({
        ...item,
        bytes: transform(item, index),
      })),
    },
  };
}

test('F01-A 运行前实际传入字节被交换、截断或篡改均按资产追溯拒绝，不创建输出', async (t) => {
  const front = ringImage();
  const back = secondRingImage();
  const frontBytes = pngBytes(front);
  const backBytes = pngBytes(back);
  const sourceJob = pairPrintSources(front, frontBytes, back, backBytes);
  assert.equal(sourceJob.status, 'ready');
  assert.notEqual(sourceJob.assets[0].sha256, sourceJob.assets[1].sha256);

  const swapped = withItemBytes(sourceJob, (_item, index) => sourceJob.job.items[1 - index].bytes);
  const truncated = withItemBytes(sourceJob, (item, index) =>
    index === 0 ? item.bytes.subarray(0, item.bytes.byteLength - 1) : item.bytes);
  const tampered = withItemBytes(sourceJob, (item, index) => {
    if (index !== 0) return item.bytes;
    const copy = new Uint8Array(item.bytes);
    copy[Math.floor(copy.length / 2)] ^= 0xff;
    return copy;
  });

  // 原 sourceJob 不应被上述构造改动；正常字节仍与资产追溯一致。
  assert.equal(sha256(sourceJob.job.items[0].bytes), sourceJob.assets[0].sha256);
  assert.equal(sha256(sourceJob.job.items[1].bytes), sourceJob.assets[1].sha256);

  await withTempRoot(async (root) => {
    const cases = [
      ['swapped', swapped],
      ['truncated', truncated],
      ['tampered', tampered],
    ];
    for (const [label, mutated] of cases) {
      const output = join(root, `f01a-${label}`);
      const error = await expectSourceResultError(
        runSourceResult({
          sourceJob: mutated,
          runtime: {python: PYTHON, threads: 2},
          output,
        }),
        'SOURCE_MISMATCH',
      );
      assert.equal(error.code, 'SOURCE_MISMATCH', label);
      assert.equal(existsSync(output), false, `${label} 拒绝前不得创建输出目录`);
    }
    assert.deepEqual(await readdir(root), [], '拒绝路径不得遗留输出或暂存文件');

    // 复核入口同样拒绝字节与资产追溯不一致的 sourceJob，即使提供正常报告。
    const firstOut = join(root, 'f01a-normal-check');
    const normal = await runReal(sourceJob, firstOut);
    assert.equal(normal.status, 'candidate');
    assert.equal(normal.complete, true);
    const report = JSON.parse(await readFile(join(firstOut, 'report.json'), 'utf8'));
    await expectSourceResultError(
      validateSourceResult({sourceJob: swapped, report, output: firstOut}),
      'SOURCE_MISMATCH',
    );
    await expectSourceResultError(
      validateSourceResult({sourceJob: truncated, report, output: firstOut}),
      'SOURCE_MISMATCH',
    );

    t.diagnostic(`F01-A swappedRejected=SOURCE_MISMATCH truncatedRejected=SOURCE_MISMATCH tamperedRejected=SOURCE_MISMATCH normalStatus=${normal.status}/${normal.complete} outputsBeforeNormal=0`);
  });
});

test('F01-B 另一套相反原图配第一组真实报告拒绝且不暴露错面引用，输入 sha256 缺失或无效不得放行', async (t) => {
  const red = ringImage();
  const green = secondRingImage();
  const redBytes = pngBytes(red);
  const greenBytes = pngBytes(green);
  const groupA = pairPrintSources(red, redBytes, green, greenBytes);
  assert.equal(groupA.status, 'ready');
  assert.equal(groupA.assets[0].sha256, sha256(redBytes));
  assert.equal(groupA.assets[1].sha256, sha256(greenBytes));

  // 第二组沿用完全相同标识、面别和意图，但正面原图内容为绿环、背面为红环。
  const groupB = buildSourceJob({
    sources: [
      makeSource({
        id: 'source-front',
        assetId: 'asset-front',
        bytes: greenBytes,
        category: 'print',
        width: green.width,
        height: green.height,
        intents: [makeIntent({id: 'intent-pair', route: 'direct', side: 'front', partnerId: 'source-back'})],
      }),
      makeSource({
        id: 'source-back',
        assetId: 'asset-back',
        bytes: redBytes,
        category: 'print',
        width: red.width,
        height: red.height,
        intents: [makeIntent({id: 'intent-pair', route: 'direct', side: 'back', partnerId: 'source-front'})],
      }),
    ],
    intentId: 'intent-pair',
    bytesByAssetId: new Map([['asset-front', greenBytes], ['asset-back', redBytes]]),
  });
  assert.equal(groupB.status, 'ready');
  assert.equal(groupB.assets[0].asset_id, groupA.assets[0].asset_id);
  assert.equal(groupB.assets[0].side, groupA.assets[0].side);
  assert.equal(groupB.assets[1].asset_id, groupA.assets[1].asset_id);
  assert.equal(groupB.assets[1].side, groupA.assets[1].side);
  assert.equal(groupB.assets[0].sha256, groupA.assets[1].sha256, '第二组正面内容应等于第一组背面');
  assert.equal(groupB.assets[1].sha256, groupA.assets[0].sha256, '第二组背面内容应等于第一组正面');

  await withTempRoot(async (root) => {
    const output = join(root, 'f01b');
    const resultA = await runReal(groupA, output);
    assert.equal(resultA.status, 'candidate');
    assert.equal(resultA.complete, true);
    const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    const rowsByAsset = new Map(report.groups[0].inputs.map((row) => [row.asset_id, row]));
    assert.equal(rowsByAsset.get('asset-front').sha256, groupA.assets[0].sha256);
    assert.equal(rowsByAsset.get('asset-back').sha256, groupA.assets[1].sha256);

    // 第一组真实输出/报告配第二组 sourceJob：两行输入摘要均不匹配，不得返回完整候选或错面引用。
    const mismatched = await validateSourceResult({sourceJob: groupB, report, output});
    assert.equal(mismatched.status, 'invalid');
    assert.equal(mismatched.complete, false);
    assert.equal(mismatched.groups[0].complete, false);
    assert.deepEqual(mismatched.groups[0].selected, []);
    assert.equal(mismatched.groups[0].missing_sides.length, 2);
    assert.ok(mismatched.issues.includes('input_sha256_mismatch:0'));
    assert.ok(mismatched.issues.includes('input_sha256_mismatch:1'));
    assert.ok(mismatched.issues.includes('selected_invalid_input:01-front'));
    assert.ok(mismatched.issues.includes('selected_invalid_input:01-back'));
    for (const entry of mismatched.entries) {
      assert.equal(entry.status, 'invalid');
      assert.equal(entry.directory, null);
      assert.equal(entry.print, null);
    }

    // 候选输入摘要缺失：不得放行，也不得暴露选中引用。
    const missingSha = structuredClone(report);
    for (const row of missingSha.groups[0].inputs) delete row.sha256;
    const missingResult = await validateSourceResult({sourceJob: groupA, report: missingSha, output});
    assert.equal(missingResult.status, 'invalid');
    assert.equal(missingResult.complete, false);
    assert.deepEqual(missingResult.groups[0].selected, []);
    assert.ok(missingResult.issues.includes('input_sha256_missing:0'));
    assert.ok(missingResult.issues.includes('input_sha256_missing:1'));
    for (const entry of missingResult.entries) {
      assert.equal(entry.status, 'invalid');
      assert.equal(entry.print, null);
    }

    // 候选输入摘要无效（非 64 位十六进制）或错误摘要：对应面不得产生引用，整体不完整。
    for (const [label, invalidValue, expectedIssue] of [
      ['malformed', 'not-a-sha256', 'input_sha256_invalid:0'],
      ['wrong-digest', 'f'.repeat(64), 'input_sha256_mismatch:0'],
    ]) {
      const badRow = structuredClone(report);
      badRow.groups[0].inputs.find((row) => row.asset_id === 'asset-front').sha256 = invalidValue;
      const badResult = await validateSourceResult({sourceJob: groupA, report: badRow, output});
      assert.equal(badResult.status, 'invalid', label);
      assert.equal(badResult.complete, false, label);
      assert.ok(badResult.issues.includes(expectedIssue), `${label} 应含 ${expectedIssue}`);
      const frontBad = badResult.entries.find((entry) => entry.side === 'front');
      assert.equal(frontBad.status, 'invalid', label);
      assert.equal(frontBad.print, null, label);
      assert.equal(badResult.groups[0].selected.some((ref) => ref.directory === '01-front'), false, label);
      // 背面输入摘要仍匹配，可保留其独立引用作诊断，但整体绝不能报告完整候选。
      assert.equal(badResult.groups[0].selected.length, 1, label);
      assert.equal(badResult.groups[0].selected[0].directory, '01-back', label);
    }

    // 原报告的输入摘要只应来自 Python 实际输入，而不是输出 png_sha256。
    const pngOnly = structuredClone(report);
    for (const row of pngOnly.groups[0].inputs) {
      row.sha256 = row.png_sha256;
    }
    const pngOnlyResult = await validateSourceResult({sourceJob: groupA, report: pngOnly, output});
    assert.equal(pngOnlyResult.status, 'invalid');
    assert.equal(pngOnlyResult.complete, false);
    assert.deepEqual(pngOnlyResult.groups[0].selected, []);

    t.diagnostic(`F01-B crossStatus=${mismatched.status}/${mismatched.complete} crossSelected=${mismatched.groups[0].selected.length} issues=${JSON.stringify(mismatched.issues)} missingSha=${missingResult.status}/${missingResult.complete} missingSelected=${missingResult.groups[0].selected.length} pngOnly=${pngOnlyResult.status}/${pngOnlyResult.complete}`);
  });
});
