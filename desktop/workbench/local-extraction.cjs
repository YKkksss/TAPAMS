const {spawn} = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createFiles} = require('./files.cjs');

const MAX_BYTES = 32 * 1024 * 1024;
const ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(ROOT, '..');

function imageMime(name, declared) {
  if (['image/png', 'image/jpeg', 'image/webp'].includes(declared)) return declared;
  if (/\.png$/i.test(name || '')) return 'image/png';
  if (/\.webp$/i.test(name || '')) return 'image/webp';
  return 'image/jpeg';
}

async function existingFile(candidate) {
  if (!candidate) return undefined;
  try {
    const stat = await fs.stat(candidate);
    return stat.isFile() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

async function runtimePath() {
  const configured = await existingFile(process.env.P08_PYTHON);
  if (configured) return configured;
  const bundled = await existingFile(path.join(PROJECT_ROOT, 'data', 'cpu-cutout-01', '.venv', 'Scripts', 'python.exe'));
  if (bundled) return bundled;
  throw new Error('未找到本机 P08 Python。请配置 P08_PYTHON 或准备 data/cpu-cutout-01/.venv。');
}

async function modelPath() {
  const configured = process.env.P08_MODELS;
  if (configured) {
    try {
      if ((await fs.stat(configured)).isDirectory()) return configured;
    } catch {}
  }
  const bundled = path.join(PROJECT_ROOT, 'data', 'cpu-cutout-01', 'model');
  try {
    if ((await fs.stat(bundled)).isDirectory()) return bundled;
  } catch {}
  return undefined;
}

function spawnExtractor({python, models, output, inputPaths, manifest, signal}) {
  return new Promise((resolve, reject) => {
    const args = ['-E', '-s', '-B', '-m', 'extraction', '--manifest', '--output', output, '--threads', '2'];
    if (models) args.push('--models', models);
    args.push('--', ...inputPaths);
    const child = spawn(python, args, {cwd: ROOT, windowsHide: true, signal, stdio: ['pipe', 'ignore', 'pipe']});
    let stderr = '';
    let failure;
    child.once('error', error => { failure = error; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-800); });
    child.once('close', code => {
      if (failure) return reject(failure);
      if (code === 0) return resolve();
      const reason = stderr.match(/"error":\s*"([a-zA-Z_]+)"/)?.[1] || String(code);
      reject(new Error('印花提取进程失败 ' + reason));
    });
    child.stdin.on('error', error => { failure = error; });
    child.stdin.end(manifest);
  });
}

async function readCandidates(output, report) {
  const images = [];
  for (const group of report?.groups || []) {
    for (const directory of group.selected || []) {
      if (typeof directory !== 'string' || path.isAbsolute(directory) || directory.includes('..')) continue;
      const file = path.resolve(output, directory, 'print.png');
      if (!file.startsWith(path.resolve(output) + path.sep)) continue;
      try {
        const bytes = await fs.readFile(file);
        const side = /-(front|back)$/i.exec(directory)?.[1]?.toLowerCase() || null;
        images.push({
          group_key: group.group_key || null,
          placement:group.inputs?.find(row=>row.directory===directory)?.source_placement||null,
          status: group.status,
          side,
          file,
          data_url: 'data:image/png;base64,' + bytes.toString('base64'),
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        });
      } catch {
        // 报告中声明但文件缺失时不返回伪候选。
      }
    }
  }
  return images;
}

async function uploadCandidate({api, signal, storageOrigin, transport, file, sha256, index}) {
  let assetID;
  const job = {path:file, name:'print-' + index + '.png', assetKind:'print_art', key:'print-art-' + crypto.randomUUID()};
  const source = {
    job,
    async exists() { return false; },
    async complete(_data, meta) { assetID = meta.id; },
  };
  const transfer = createFiles({api, signal, storageOrigin, transport, update:()=>{}, source});
  await transfer(signal);
  if (!assetID) throw new Error('印花候选上传未完成');
  return assetID;
}

/** 下载已授权资产、调用本机 P08 Python 提取器，并将透明候选纳入私有资产库。 */
async function runLocalExtraction({api, signal, storageOrigin, transport, disk, sources, faceMode = 'front', persist = true, onProgress = () => {}}) {
  const python = await runtimePath();
  const models = await modelPath();
  if (!Array.isArray(sources) || !sources.length || sources.length > 2) {
    throw new Error('本机提取需要选择一至两张服装素材');
  }
  const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'tapams-ui-extract-'));
  const output = path.join(staging, 'output');
  try {
    const inputPaths = [];
    const items = [];
    onProgress(5);
    for (const [index, source] of sources.entries()) {
      if (!source?.asset_id || !Number.isSafeInteger(source.size_bytes) || source.size_bytes < 1 || source.size_bytes > MAX_BYTES) {
        throw new Error('素材资产信息无效，无法开始本机提取');
      }
      const mimeType = imageMime(source.name, source.mime_type);
      const job = {id: source.asset_id, meta: {size_bytes: source.size_bytes, sha256: source.sha256, mime_type: mimeType}};
      const receive = createFiles({api, signal, storageOrigin, transport, update: () => {}, source: {job, preview: true}});
      const bytes = disk ? await disk.get({...job.meta,id:job.id,kind:'source'},'raw',()=>receive(signal)) : await receive(signal);
      const extension = mimeType === 'image/png' ? '.png' : mimeType === 'image/webp' ? '.webp' : '.jpg';
      const inputPath = path.join(staging, 'source-' + index + extension);
      await fs.writeFile(inputPath, bytes, {flag: 'wx', mode: 0o600});
      inputPaths.push(inputPath);
      items.push({asset_id: source.asset_id, side: faceMode === 'pair' ? (index === 0 ? 'front' : 'back') : faceMode === 'back' ? 'back' : 'front', kind: 'photo'});
      onProgress(10 + Math.round(((index + 1) / sources.length) * 20));
    }
    const manifest = JSON.stringify({
      face_mode: faceMode,
      items,
    });
    onProgress(35);
    await spawnExtractor({python, models, output, inputPaths, manifest, signal});
    onProgress(75);
    const report = JSON.parse(await fs.readFile(path.join(output, 'report.json'), 'utf8'));
    const images = await readCandidates(output, report);
    onProgress(82);
    // 双面任务必须同时得到正、背面，缺面时只返回诊断预览，不上传不完整候选。
    if (faceMode === 'pair') {
      const sides = new Set(images.map(image => image.side));
      if (!sides.has('front') || !sides.has('back')) {
        for (const image of images) delete image.file;
        return {status: 'failed', complete: false, report_status: report.groups?.[0]?.status || null, images};
      }
    }
    for (const [index, image] of images.entries()) {
      if (persist) image.asset_id = await uploadCandidate({api, signal, storageOrigin, transport, file:image.file, sha256:image.sha256, index});
      delete image.file;
      onProgress(82 + Math.round(((index + 1) / Math.max(images.length, 1)) * 15));
    }
    return {
      status: images.length ? (report.groups?.[0]?.status || 'candidate') : 'failed',
      complete: images.length > 0 && (report.groups?.[0]?.status || 'failed') === 'candidate',
      report_status: report.groups?.[0]?.status || null,
      images,
    };
  } finally {
    await fs.rm(staging, {recursive: true, force: true});
  }
}

module.exports = {runLocalExtraction};
