/**
 * P08 本机提取结果到受控版本回传的纯数据转换与核对。
 *
 * 边界：
 * - 不访问网络、不访问数据库、不启动子进程；只读取本次已校验的 print.png 字节。
 * - 只接受 ready 的 ORC-02 任务与 candidate/complete 的 ORC-03 结果。
 * - 回传给后端的请求只含来源、意图、面别、打印资产引用、原图引用和允许的质量字段，
 *   不包含本机目录、完整报告、模型路径、命令或原图字节。
 */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute} from 'node:path';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const SAFE_REASON = /^[a-z0-9][a-z0-9_:-]{0,127}$/i;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PRINT_BYTES = 64 * 1024 * 1024;

type Side = 'front' | 'back';
type FaceMode = 'front' | 'back' | 'pair';
type Rect = [number, number, number, number];

export type DesignQuality = {
  issues: string[];
  source_placement?: Record<string, number>;
  crop?: Rect;
};

export type DesignVersionFace = {
  side: Side;
  asset_id: string;
  reference_asset_id: string;
  quality: DesignQuality;
};

export type DesignVersionRequest = {
  source_id: string;
  intent_id: string;
  face_mode: FaceMode;
  faces: DesignVersionFace[];
};

export type DesignUploadFace = {
  side: Side;
  reference_asset_id: string;
  quality: DesignQuality;
  bytes: Uint8Array;
  sha256: string;
};

export type SourceResultSummary = {
  status: 'candidate' | 'review' | 'failed' | 'skipped';
  reasons: string[];
};

type DesignErrorCode = 'INVALID_RESULT' | 'INVALID_VERSION' | 'MISMATCH';

export class DesignPayloadError extends Error {
  readonly code: DesignErrorCode;

  constructor(code: DesignErrorCode, message: string) {
    super(message);
    this.name = 'DesignPayloadError';
    this.code = code;
  }
}

function fail(code: DesignErrorCode, message: string): never {
  throw new DesignPayloadError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSide(value: unknown): value is Side {
  return value === 'front' || value === 'back';
}

function isFaceMode(value: unknown): value is FaceMode {
  return value === 'front' || value === 'back' || value === 'pair';
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function safeReason(value: unknown): string | null {
  return typeof value === 'string' && SAFE_REASON.test(value) ? value : null;
}

function uniqueReasons(values: unknown[], fallback: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const reason = safeReason(value);
    if (!reason || seen.has(reason)) continue;
    seen.add(reason);
    result.push(reason);
  }
  return result.length ? result : [fallback];
}

function collectReasons(raw: unknown): string[] {
  if (!isRecord(raw)) return [];
  const values: unknown[] = [];
  const addList = (list: unknown) => {
    if (Array.isArray(list)) values.push(...list);
  };
  addList(raw.issues);
  if (Array.isArray(raw.excluded)) {
    for (const entry of raw.excluded) if (isRecord(entry)) values.push(entry.reason);
  }
  if (Array.isArray(raw.groups)) {
    for (const group of raw.groups) {
      if (!isRecord(group)) continue;
      addList(group.reasons);
      addList(group.issues);
      if (Array.isArray(group.inputs)) {
        for (const input of group.inputs) if (isRecord(input)) addList(input.issues);
      }
    }
  }
  if (Array.isArray(raw.entries)) {
    for (const entry of raw.entries) {
      if (!isRecord(entry)) continue;
      addList(entry.reasons);
      addList(entry.issues);
    }
  }
  return values.filter((value) => typeof value === 'string') as string[];
}

/**
 * 区分候选、复核、失败与跳过；只返回白名单内的短原因码。
 * candidate 仍需后续完整性与回传核对，绝不表示审核通过。
 */
export function summarizeSourceResult(raw: unknown): SourceResultSummary {
  if (!isRecord(raw) || typeof raw.status !== 'string') {
    fail('INVALID_RESULT', '提取结果缺少状态');
  }
  if (raw.status === 'skipped') {
    return {status: 'skipped', reasons: uniqueReasons([raw.reason], 'generate_out_of_scope')};
  }
  if (raw.status === 'candidate') {
    if (raw.complete !== true) fail('INVALID_RESULT', '候选结果不完整');
    return {status: 'candidate', reasons: []};
  }
  if (raw.status === 'review') {
    return {status: 'review', reasons: uniqueReasons(collectReasons(raw), 'review')};
  }
  return {status: 'failed', reasons: uniqueReasons(collectReasons(raw), 'failed')};
}

function readIssues(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    fail('INVALID_RESULT', '质量字段 issues 无效');
  }
  return value.slice();
}

function readPlacement(value: unknown): Record<string, number> | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isRecord(value)) fail('INVALID_RESULT', 'source_placement 无效');
  const result: Record<string, number> = {};
  for (const [key, number] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]{0,31}$/i.test(key) || !isFiniteNumber(number)) {
      fail('INVALID_RESULT', 'source_placement 字段无效');
    }
    result[key] = number;
  }
  return Object.keys(result).length ? result : undefined;
}

function readCrop(value: unknown): Rect | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value) || value.length !== 4 || !value.every(isFiniteNumber)) {
    fail('INVALID_RESULT', 'crop 无效');
  }
  return [value[0], value[1], value[2], value[3]];
}

function buildQuality(entry: Record<string, unknown>): DesignQuality {
  const quality: DesignQuality = {issues: readIssues(entry.issues)};
  const placement = readPlacement(entry.source_placement);
  const crop = readCrop(entry.crop);
  if (placement) quality.source_placement = placement;
  if (crop) quality.crop = crop;
  return quality;
}

type FacePlan = {
  side: Side;
  reference_asset_id: string;
  quality: DesignQuality;
  print: {
    path: string;
    directory: string;
    sha256: string;
    bytes: number;
    width: number;
    height: number;
  };
};

type JobPlan = {
  intent_id: string;
  source_id: string;
  face_mode: FaceMode;
  faces: FacePlan[];
};

function planJob(sourceJob: unknown, sourceResult: unknown): JobPlan {
  if (!isRecord(sourceJob) || sourceJob.status !== 'ready' || !isRecord(sourceJob.job)) {
    fail('INVALID_RESULT', '任务不是 ready 的提取输入');
  }
  const job = sourceJob.job;
  if (!Array.isArray(job.items) || job.items.length < 1 || job.items.length > 2) {
    fail('INVALID_RESULT', '本机回传只允许单面或正背成套');
  }
  if (!isFaceMode(job.face_mode)) fail('INVALID_RESULT', '任务面别模式无效');
  const faceMode: FaceMode = job.face_mode;

  if (!isRecord(sourceResult) || sourceResult.status !== 'candidate' || sourceResult.complete !== true) {
    fail('INVALID_RESULT', '只有完整候选结果可以回传');
  }
  if (!Array.isArray(sourceResult.groups) || sourceResult.groups.length < 1 ||
      !sourceResult.groups.every((group) =>
        isRecord(group) && group.status === 'candidate' && group.complete === true)) {
    fail('INVALID_RESULT', '候选分组不完整');
  }
  if (!Array.isArray(sourceResult.entries) || sourceResult.entries.length !== job.items.length) {
    fail('INVALID_RESULT', '结果条目数与任务不匹配');
  }

  const sides = new Set<Side>();
  const faces: FacePlan[] = [];
  const intentIds = new Set<string>();
  for (let index = 0; index < job.items.length; index += 1) {
    const item = job.items[index];
    const entry = sourceResult.entries[index];
    if (!isRecord(item) || !isRecord(entry)) fail('INVALID_RESULT', '结果条目格式无效');
    if (!isSide(item.side) || entry.index !== index || entry.side !== item.side) {
      fail('INVALID_RESULT', '结果面别或顺序与任务不匹配');
    }
    if (entry.status !== 'selected') fail('INVALID_RESULT', '存在未选中的结果面');
    if (!isUuid(entry.intent_id) || !isUuid(entry.source_id) || !isUuid(entry.asset_id)) {
      fail('INVALID_RESULT', '结果缺少有效来源、意图或资产标识');
    }
    if (entry.asset_id !== item.asset_id || entry.kind !== item.kind) {
      fail('INVALID_RESULT', '结果资产或类型与任务不匹配');
    }
    if (sides.has(item.side)) fail('INVALID_RESULT', '结果包含重复面别');
    sides.add(item.side);
    intentIds.add(entry.intent_id);

    const print = entry.print;
    if (!isRecord(print) || typeof print.path !== 'string' || !isAbsolute(print.path) ||
        typeof print.directory !== 'string' || !print.directory ||
        print.relative_path !== `${print.directory}/print.png` || basename(print.path) !== 'print.png' ||
        basename(dirname(print.path)) !== print.directory ||
        !isPositiveInt(print.bytes) || print.bytes > MAX_PRINT_BYTES ||
        !isPositiveInt(print.width) || !isPositiveInt(print.height) ||
        typeof print.sha256 !== 'string' || !SHA256.test(print.sha256)) {
      fail('INVALID_RESULT', '独立透明 print.png 引用无效');
    }
    faces.push({
      side: item.side,
      reference_asset_id: entry.asset_id,
      quality: buildQuality(entry),
      print: {
        path: print.path,
        directory: print.directory,
        sha256: print.sha256.toLowerCase(),
        bytes: print.bytes,
        width: print.width,
        height: print.height,
      },
    });
  }
  if (intentIds.size !== 1 || ![...intentIds].every((id) => isUuid(id))) {
    fail('INVALID_RESULT', '结果不属于同一意图');
  }
  const intentId = [...intentIds][0];
  if (sourceResult.intent_id !== intentId) fail('INVALID_RESULT', '结果意图标识不一致');

  if (job.items.length === 1) {
    if (!isSide(faceMode) || faceMode !== sides.values().next().value) {
      fail('INVALID_RESULT', '单面结果与面别模式不一致');
    }
  } else if (faceMode !== 'pair' || sides.size !== 2 || !sides.has('front') || !sides.has('back')) {
    fail('INVALID_RESULT', '成套结果必须同时具有正背两面');
  }

  const sources = sourceJob.sources;
  if (!Array.isArray(sources) || sources.length !== faces.length) {
    fail('INVALID_RESULT', '任务追溯映射与结果不匹配');
  }
  for (const source of sources) {
    if (!isRecord(source) || !isUuid(source.source_id) || !isUuid(source.asset_id) ||
        source.intent_id !== intentId || !isSide(source.side) ||
        (source.route !== 'direct' && source.route !== 'extract')) {
      fail('INVALID_RESULT', '任务来源追溯信息无效');
    }
  }
  let sourceId: string | undefined;
  if (faceMode === 'pair') {
    const front = sources.find((source) => isRecord(source) && source.side === 'front');
    if (!front || !isRecord(front)) fail('INVALID_RESULT', '成套任务缺少正面主来源');
    sourceId = front.source_id as string;
  } else {
    const only = sources[0];
    if (!isRecord(only)) fail('INVALID_RESULT', '单面任务缺少主来源');
    sourceId = only.source_id as string;
  }

  faces.sort((a, b) => (a.side === 'front' ? 0 : 1) - (b.side === 'front' ? 0 : 1));
  return {intent_id: intentId, source_id: sourceId, face_mode: faceMode, faces};
}

function readPngHeader(bytes: Uint8Array): {width: number; height: number} | null {
  if (bytes.byteLength < 33) return null;
  if (!Buffer.from(bytes.buffer, bytes.byteOffset, 8).equals(PNG_SIGNATURE)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 ||
      String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== 'IHDR') return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height || bytes[24] !== 8 || bytes[25] !== 6) return null;
  return {width, height};
}

/**
 * 读取已校验结果中的独立 print.png，并核对引用、长度、SHA-256 和 8 位 RGBA PNG 头。
 * 路径只在本机模块内使用，绝不进入回传请求。
 */
export async function collectDesignFaces(
  sourceJob: unknown,
  sourceResult: unknown,
): Promise<DesignUploadFace[]> {
  const plan = planJob(sourceJob, sourceResult);
  const faces: DesignUploadFace[] = [];
  for (const face of plan.faces) {
    let bytes: Buffer;
    try {
      bytes = await readFile(face.print.path);
    } catch {
      fail('INVALID_RESULT', '无法读取已选的独立 print.png');
    }
    if (bytes.byteLength !== face.print.bytes || bytes.byteLength > MAX_PRINT_BYTES) {
      fail('INVALID_RESULT', 'print.png 长度与已校验结果不符');
    }
    const sha256 = digest(bytes);
    if (sha256 !== face.print.sha256) fail('INVALID_RESULT', 'print.png 摘要与已校验结果不符');
    const header = readPngHeader(bytes);
    if (!header || header.width !== face.print.width || header.height !== face.print.height) {
      fail('INVALID_RESULT', 'print.png 不是已校验的透明 RGBA PNG');
    }
    faces.push({
      side: face.side,
      reference_asset_id: face.reference_asset_id,
      quality: face.quality,
      bytes,
      sha256,
    });
  }
  return faces;
}

function readAssetIds(input: unknown): Map<Side, string> {
  if (!isRecord(input)) fail('INVALID_RESULT', '回传资产映射必须为对象');
  const result = new Map<Side, string>();
  for (const [key, value] of Object.entries(input)) {
    if (key !== 'front' && key !== 'back') fail('INVALID_RESULT', '回传资产面别无效');
    if (!isUuid(value)) fail('INVALID_RESULT', '回传资产标识无效');
    result.set(key, value);
  }
  return result;
}

/** 按正背序构造受控 POST /design-versions 请求体，source_id 固定为主来源（成套为正面）。 */
export function buildDesignVersionRequest(input: unknown): DesignVersionRequest {
  if (!isRecord(input)) fail('INVALID_RESULT', '回传请求输入无效');
  const plan = planJob(input.sourceJob, input.sourceResult);
  const assetIds = readAssetIds(input.assetIdsBySide);
  if (assetIds.size !== plan.faces.length) fail('INVALID_RESULT', '回传资产数量与面别不匹配');
  const faces: DesignVersionFace[] = plan.faces.map((face) => {
    const assetId = assetIds.get(face.side);
    if (!assetId) fail('INVALID_RESULT', '缺少对应印面的透明成品资产');
    return {
      side: face.side,
      asset_id: assetId,
      reference_asset_id: face.reference_asset_id,
      quality: face.quality,
    };
  });
  return {
    source_id: plan.source_id,
    intent_id: plan.intent_id,
    face_mode: plan.face_mode,
    faces,
  };
}

function sameStringArray(left: unknown, right: unknown): boolean {
  return Array.isArray(left) && Array.isArray(right) &&
    left.length === right.length && left.every((value, index) => value === right[index]);
}

function samePlacement(left: unknown, right: unknown): boolean {
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] &&
      isFiniteNumber(left[key]) && left[key] === right[key]);
}

function sameCrop(left: unknown, right: unknown): boolean {
  return Array.isArray(left) && Array.isArray(right) && left.length === 4 && right.length === 4 &&
    left.every((value, index) => isFiniteNumber(value) && value === right[index]);
}

function validateQuality(value: unknown): void {
  if (!isRecord(value)) fail('INVALID_VERSION', 'face.quality 必须为对象');
  readIssues(value.issues);
  readPlacement(value.source_placement);
  readCrop(value.crop);
}

function validateFace(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) fail('INVALID_VERSION', 'face 必须为对象');
  if (!isSide(raw.side) || !isUuid(raw.asset_id)) fail('INVALID_VERSION', 'face 缺少有效面别或成品资产');
  if (raw.reference_asset_id !== undefined && !isUuid(raw.reference_asset_id)) {
    fail('INVALID_VERSION', 'face 原图引用无效');
  }
  if (raw.quality !== undefined) validateQuality(raw.quality);
  return raw;
}

/**
 * 校验服务端返回的 DesignVersion 基本形状，并在提供 expected 时核对意图、来源与内容。
 * 兼容旧记录可缺省的追踪字段；本次写入的返回仍须与提交内容一致。
 */
export function validateDesignVersion(raw: unknown, expected?: unknown): Record<string, unknown> {
  if (!isRecord(raw)) fail('INVALID_VERSION', '版本必须为对象');
  if (!isUuid(raw.id) || !isUuid(raw.design_id) || !isUuid(raw.source_id) ||
      !isPositiveInt(raw.version_no) || !isPositiveInt(raw.row_version) ||
      !isFaceMode(raw.face_mode) ||
      !['draft', 'ready', 'in_review', 'approved', 'rejected', 'retired'].includes(String(raw.state))) {
    fail('INVALID_VERSION', '版本基本字段无效');
  }
  if (raw.intent_id !== undefined && !isUuid(raw.intent_id)) fail('INVALID_VERSION', 'intent_id 无效');
  if (raw.origin !== undefined && !['extracted', 'uploaded', 'generated'].includes(String(raw.origin))) {
    fail('INVALID_VERSION', 'origin 无效');
  }
  if (raw.created_at !== undefined &&
      (typeof raw.created_at !== 'string' || !Number.isFinite(Date.parse(raw.created_at)))) {
    fail('INVALID_VERSION', 'created_at 无效');
  }
  if (raw.created_by !== undefined && (typeof raw.created_by !== 'string' || !raw.created_by)) {
    fail('INVALID_VERSION', 'created_by 无效');
  }
  if (raw.print_code !== undefined && (typeof raw.print_code !== 'string' || !/^[0-9]+$/.test(raw.print_code))) {
    fail('INVALID_VERSION', 'print_code 无效');
  }
  if (raw.quality !== undefined && !isRecord(raw.quality)) fail('INVALID_VERSION', '版本 quality 无效');
  if (!Array.isArray(raw.faces) || raw.faces.length < 1 || raw.faces.length > 2) {
    fail('INVALID_VERSION', '版本 faces 数量无效');
  }
  const faces = raw.faces.map(validateFace);
  const sides = new Set(faces.map((face) => face.side));
  if (sides.size !== faces.length) fail('INVALID_VERSION', '版本包含重复面别');

  if (expected !== undefined) {
    if (!isRecord(expected)) fail('MISMATCH', '核对条件无效');
    if (typeof expected.intentId === 'string' && raw.intent_id !== expected.intentId) {
      fail('MISMATCH', '版本意图与请求不一致');
    }
    if (typeof expected.sourceId === 'string' && raw.source_id !== expected.sourceId) {
      fail('MISMATCH', '版本主来源与请求不一致');
    }
    if (expected.faceMode !== undefined || expected.faces !== undefined) {
      if (!isFaceMode(expected.faceMode) || !Array.isArray(expected.faces) ||
          expected.faces.length !== faces.length) {
        fail('MISMATCH', '版本面别模式或印面数量与来源意图不一致');
      }
      if (raw.face_mode !== expected.faceMode) {
        fail('MISMATCH', '版本 face_mode 与来源意图不一致');
      }
      for (let index = 0; index < faces.length; index += 1) {
        const actualFace = faces[index];
        const wanted = expected.faces[index];
        if (!isRecord(wanted) || !isSide(wanted.side) || !isUuid(wanted.reference_asset_id) ||
            actualFace.side !== wanted.side ||
            actualFace.reference_asset_id !== wanted.reference_asset_id) {
          fail('MISMATCH', '版本印面或原图资产与来源意图不一致');
        }
      }
    }
    if (expected.body !== undefined) {
      const body = expected.body;
      if (!isRecord(body) || !Array.isArray(body.faces)) fail('MISMATCH', '请求体无效');
      if (raw.source_id !== body.source_id || raw.intent_id !== body.intent_id ||
          raw.face_mode !== body.face_mode || faces.length !== body.faces.length) {
        fail('MISMATCH', '版本与提交的意图、来源或面别不一致');
      }
      for (let index = 0; index < faces.length; index += 1) {
        const actualFace = faces[index];
        const requested = body.faces[index];
        if (!isRecord(requested) || actualFace.side !== requested.side ||
            actualFace.asset_id !== requested.asset_id ||
            actualFace.reference_asset_id !== requested.reference_asset_id ||
            !isRecord(actualFace.quality) || !isRecord(requested.quality)) {
          fail('MISMATCH', '版本印面与提交内容不一致');
        }
        if (!sameStringArray(actualFace.quality.issues, requested.quality.issues)) {
          fail('MISMATCH', '版本质量 issues 与提交内容不一致');
        }
        if (requested.quality.source_placement === undefined) {
          if (actualFace.quality.source_placement !== undefined) {
            fail('MISMATCH', '版本含提交中未提供的 source_placement');
          }
        } else if (!samePlacement(actualFace.quality.source_placement, requested.quality.source_placement)) {
          fail('MISMATCH', '版本 source_placement 与提交内容不一致');
        }
        if (requested.quality.crop === undefined) {
          if (actualFace.quality.crop !== undefined) fail('MISMATCH', '版本含提交中未提供的 crop');
        } else if (!sameCrop(actualFace.quality.crop, requested.quality.crop)) {
          fail('MISMATCH', '版本 crop 与提交内容不一致');
        }
      }
    }
  }
  return raw;
}
