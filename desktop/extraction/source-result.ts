/**
 * ORC-02 的已确认 PrintJob → 真实本机 P08 Python 提取器 → 可追溯的结果摘要。
 *
 * 边界：
 * - 只接收 ORC-02 的 ReadySourceJob 或 skipped 结果，不解析路径、命令或模型参数。
 * - 按 assets 追溯核对实际传入字节长度和 SHA-256，并核对 report.inputs[].sha256；
 *   输出 png_sha256 只用于核对 print.png，不能代替输入原图摘要。
 * - Python 路径、模型目录、输出目录和取消信号由受信任宿主提供；输出必须是尚不存在的绝对目录。
 * - 只读取 report.json 中本次任务的 excluded、groups、inputs、selected、reasons，
 *   并且只把 selected 中的目录映射回本次 job 的输入和独立 `print.png`。
 * - 只返回候选摘要，不把 candidate 当作审核通过，也不写入数据库、版本库或对象存储。
 */
import {createHash} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {createPrintExtractor} from './index.ts';
import {MAX_SOURCE_BYTES} from './source-job.ts';
import type {
  AssetTrace,
  IntentSide,
  JobKind,
  ReadySourceJob,
  SourceJobResult,
  SourceTrace,
} from './source-job.ts';

export type SourceResultErrorCode =
  | 'INVALID_RUNTIME'
  | 'INVALID_JOB'
  | 'SOURCE_MISMATCH'
  | 'INVALID_OUTPUT'
  | 'OUTPUT_EXISTS'
  | 'INVALID_REPORT'
  | 'REPORT_MISMATCH'
  | 'UNSAFE_DIRECTORY';

export class SourceResultError extends Error {
  readonly code: SourceResultErrorCode;
  readonly detail?: string;

  constructor(code: SourceResultErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'SourceResultError';
    this.code = code;
    this.detail = detail;
  }
}

function fail(code: SourceResultErrorCode, message: string, detail?: string): never {
  throw new SourceResultError(code, message, detail);
}

type Rect = [number, number, number, number];
type ResultStatus = 'candidate' | 'review' | 'failed' | 'invalid';
type ReportStatus = 'candidate' | 'review' | 'failed';

/** 本次输出中独立的一个透明 print.png；不指向 dark/light/overlay/location 等预览文件。 */
export type ResultFileRef = {
  directory: string;
  relative_path: string;
  path: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
};

export type ExcludedSource = {
  index: number;
  asset_id: string | null;
  side: IntentSide | null;
  reason: string;
};

export type SourceResultEntry = {
  index: number;
  group_key: string | null;
  intent_id: string;
  source_id: string;
  asset_id: string;
  category: 'print' | 'garment';
  route: 'direct' | 'extract';
  kind: JobKind;
  side: IntentSide;
  status: 'selected' | 'not_selected' | 'excluded' | 'missing' | 'invalid';
  reasons: string[];
  directory: string | null;
  crop: Rect | null;
  source_placement: Record<string, unknown> | null;
  issues: string[];
  print: ResultFileRef | null;
};

export type SourceResultGroup = {
  group_key: string | null;
  report_status: ReportStatus | null;
  status: ResultStatus;
  complete: boolean;
  reasons: string[];
  issues: string[];
  missing_sides: IntentSide[];
  missing_asset_ids: string[];
  selected: ResultFileRef[];
};

export type SourceResult = {
  status: ResultStatus;
  /** 仅当报告为 candidate 且面别、资产、文件、摘要全部核对一致时才为 true。 */
  complete: boolean;
  /** 本模块不执行审核；结果永远不是审核通过或入库凭证。 */
  audit_status: 'not_reviewed';
  persisted: false;
  intent_id: string;
  output: string;
  report_version: string;
  groups: SourceResultGroup[];
  entries: SourceResultEntry[];
  excluded: ExcludedSource[];
  issues: string[];
};

export type SkippedSourceResult = {
  status: 'skipped';
  complete: false;
  audit_status: 'not_reviewed';
  persisted: false;
  reason: 'generate_out_of_scope';
  intent_id: string;
  source_id: string;
  asset_id: string;
  output: null;
};

export type SourceResultRuntime = {
  /** 受信任宿主提供的 Python 绝对路径。 */
  python: string;
  /** 可选的模型目录绝对路径；本任务不提供，使用 CPU 规则模式。 */
  models?: string;
  /** 1 或 2 线程；默认 2。 */
  threads?: 1 | 2;
};

export type RunSourceResultInput = {
  sourceJob: SourceJobResult;
  runtime: SourceResultRuntime;
  output: string;
  signal?: AbortSignal;
};

export type ValidateSourceResultInput = {
  sourceJob: ReadySourceJob;
  report: unknown;
  output: string;
  signal?: AbortSignal;
};

type ExpectedItem = {
  index: number;
  group_key: string | null;
  intent_id: string;
  source_id: string;
  asset_id: string;
  side: IntentSide;
  kind: JobKind;
  category: 'print' | 'garment';
  route: 'direct' | 'extract';
  sha256: string;
  size_bytes: number;
};

type ExpectedGroup = {group_key: string | null; items: ExpectedItem[]};

type ParsedJob = {
  intent_id: string;
  items: ExpectedItem[];
  groups: ExpectedGroup[];
};

type RawInputRow = {
  index: number;
  asset_id: string;
  side: string;
  /** Python source.read 记录的实际输入文件 SHA-256；不是输出 png_sha256。 */
  sha256: string | null;
  directory: string | null;
  crop: Rect | null;
  source_placement: Record<string, unknown> | null;
  issues: string[];
  reject: string | null;
  png_sha256: string | null;
};

type ParsedInputRow = RawInputRow & {
  mismatch: string[];
  selected_directory: string | null;
  print: ResultFileRef | null;
};

type ParsedGroup = {
  group_key: string | null;
  status: ReportStatus;
  selected: string[];
  reasons: string[];
  inputs: RawInputRow[];
};

type ParsedReport = {
  version: string;
  excluded: {index: number; reason: string}[];
  groups: ParsedGroup[];
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isMissingFileError(error: unknown): boolean {
  if (!isRecord(error) && !(error instanceof Error)) return false;
  const code = (error as {code?: unknown}).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function readRect(value: unknown): Rect | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  if (!value.every((part) => typeof part === 'number' && Number.isFinite(part))) return null;
  return [value[0], value[1], value[2], value[3]];
}

function readPlacement(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const valid = (entry: unknown): boolean => {
    if (typeof entry === 'number') return Number.isFinite(entry);
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return true;
    if (Array.isArray(entry)) return entry.every(valid);
    if (isRecord(entry)) return Object.values(entry).every(valid);
    return false;
  };
  return valid(value) ? value : null;
}

function readReadyJob(sourceJob: ReadySourceJob): ParsedJob {
  if (!isRecord(sourceJob) || sourceJob.status !== 'ready') {
    fail('INVALID_JOB', '需要 ORC-02 的 ready 结果');
  }
  const job = sourceJob.job;
  const sources = sourceJob.sources as SourceTrace[] | undefined;
  const assets = sourceJob.assets as AssetTrace[] | undefined;
  if (!isRecord(job) || !Array.isArray(job.items) || job.items.length < 1 || job.items.length > 32) {
    fail('INVALID_JOB', '任务必须包含 1 至 32 个输入');
  }
  if (!Array.isArray(sources) || !Array.isArray(assets) || sources.length !== job.items.length || assets.length !== job.items.length) {
    fail('INVALID_JOB', '任务追溯映射与 items 数量不一致');
  }

  const items: ExpectedItem[] = job.items.map((item, index) => {
    if (!isRecord(item)) fail('INVALID_JOB', '任务项格式无效', String(index));
    if (typeof item.asset_id !== 'string' || item.asset_id.length === 0) {
      fail('INVALID_JOB', '任务项缺少 asset_id', String(index));
    }
    if (item.side !== 'front' && item.side !== 'back') {
      fail('INVALID_JOB', '任务项缺少明确面别', String(index));
    }
    if (item.kind !== 'artwork' && item.kind !== 'photo') {
      fail('INVALID_JOB', '任务项类型无效', String(index));
    }
    if (!(item.bytes instanceof Uint8Array)) {
      fail('INVALID_JOB', '任务项缺少原图字节', String(index));
    }
    if (item.group_key !== undefined && (typeof item.group_key !== 'string' || item.group_key.length === 0)) {
      fail('INVALID_JOB', '任务项 group_key 无效', String(index));
    }
    const source = sources[index];
    const asset = assets[index];
    if (
      !isRecord(source) || !isRecord(asset) ||
      source.asset_id !== item.asset_id || source.side !== item.side || source.kind !== item.kind ||
      source.category !== (item.kind === 'artwork' ? 'print' : 'garment') ||
      asset.asset_id !== item.asset_id || asset.side !== item.side
    ) {
      fail('INVALID_JOB', '任务项与 ORC-02 来源/资产映射不一致', String(index));
    }
    if (typeof source.intent_id !== 'string' || source.intent_id.length === 0 ||
        typeof source.source_id !== 'string' || source.source_id.length === 0) {
      fail('INVALID_JOB', '任务项缺少意图或来源标识', String(index));
    }
    if (
      typeof asset.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(asset.sha256) ||
      typeof asset.size_bytes !== 'number' || !Number.isInteger(asset.size_bytes) ||
      asset.size_bytes < 1 || asset.size_bytes > MAX_SOURCE_BYTES
    ) {
      fail('INVALID_JOB', 'ORC-02 资产追溯缺少有效输入字节长度或摘要', String(index));
    }
    // 运行与复核前都按资产映射核对真实传入字节长度和 SHA-256，不能信任可变 items.bytes。
    if (item.bytes.byteLength !== asset.size_bytes) {
      fail(
        'SOURCE_MISMATCH',
        '任务项实际字节长度与资产追溯不符',
        `${index}:${item.bytes.byteLength}:${asset.size_bytes}`,
      );
    }
    const itemDigest = createHash('sha256').update(item.bytes).digest('hex');
    if (itemDigest !== asset.sha256.toLowerCase()) {
      fail('SOURCE_MISMATCH', '任务项实际字节摘要与资产追溯不符', `${index}:${itemDigest}`);
    }
    return {
      index,
      group_key: typeof item.group_key === 'string' ? item.group_key : null,
      intent_id: source.intent_id,
      source_id: source.source_id,
      asset_id: item.asset_id,
      side: item.side,
      kind: item.kind,
      category: source.category as 'print' | 'garment',
      route: source.route as 'direct' | 'extract',
      sha256: asset.sha256.toLowerCase(),
      size_bytes: asset.size_bytes,
    };
  });

  const intentId = items[0].intent_id;
  if (items.some((item) => item.intent_id !== intentId)) {
    fail('INVALID_JOB', '一次本机提取只能对应一个显式选中的意图');
  }

  const groupMap = new Map<string | null, ExpectedItem[]>();
  for (const item of items) {
    const list = groupMap.get(item.group_key) ?? [];
    list.push(item);
    groupMap.set(item.group_key, list);
  }
  const groups = [...groupMap.entries()].map(([groupKey, groupItems]) => ({
    group_key: groupKey,
    items: groupItems,
  }));
  return {intent_id: intentId, items, groups};
}

function parseInputRow(raw: unknown, location: string): RawInputRow {
  if (!isRecord(raw)) fail('INVALID_REPORT', '报告 inputs 含非对象记录', location);
  if (typeof raw.index !== 'number' || !Number.isInteger(raw.index) || raw.index < 0) {
    fail('INVALID_REPORT', '报告 input.index 无效', location);
  }
  if (typeof raw.asset_id !== 'string' || raw.asset_id.length === 0) {
    fail('INVALID_REPORT', '报告 input.asset_id 无效', location);
  }
  if (typeof raw.side !== 'string' || raw.side.length === 0) {
    fail('INVALID_REPORT', '报告 input.side 无效', location);
  }
  if (raw.directory !== undefined && raw.directory !== null && typeof raw.directory !== 'string') {
    fail('INVALID_REPORT', '报告 input.directory 无效', location);
  }
  if (raw.issues !== undefined && (!Array.isArray(raw.issues) || !raw.issues.every((item) => typeof item === 'string'))) {
    fail('INVALID_REPORT', '报告 input.issues 无效', location);
  }
  if (raw.reject !== undefined && raw.reject !== null && typeof raw.reject !== 'string') {
    fail('INVALID_REPORT', '报告 input.reject 无效', location);
  }
  if (raw.png_sha256 !== undefined && raw.png_sha256 !== null && typeof raw.png_sha256 !== 'string') {
    fail('INVALID_REPORT', '报告 input.png_sha256 无效', location);
  }
  if (raw.sha256 !== undefined && raw.sha256 !== null && typeof raw.sha256 !== 'string') {
    fail('INVALID_REPORT', '报告 input.sha256 无效', location);
  }
  return {
    index: raw.index,
    asset_id: raw.asset_id,
    side: raw.side,
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : null,
    directory: typeof raw.directory === 'string' ? raw.directory : null,
    crop: readRect(raw.crop),
    source_placement: readPlacement(raw.source_placement),
    issues: Array.isArray(raw.issues) ? raw.issues.slice() : [],
    reject: typeof raw.reject === 'string' ? raw.reject : null,
    png_sha256: typeof raw.png_sha256 === 'string' ? raw.png_sha256 : null,
  };
}

function parseReport(raw: unknown): ParsedReport {
  if (!isRecord(raw)) fail('INVALID_REPORT', 'report.json 必须是对象');
  if (typeof raw.version !== 'string' || raw.version.length === 0) {
    fail('INVALID_REPORT', '报告缺少版本');
  }
  if (!Array.isArray(raw.excluded)) fail('INVALID_REPORT', '报告 excluded 必须为数组');
  if (!Array.isArray(raw.groups)) fail('INVALID_REPORT', '报告 groups 必须为数组');

  const excluded = raw.excluded.map((entry, position) => {
    if (!isRecord(entry)) fail('INVALID_REPORT', '报告 excluded 记录无效', String(position));
    if (typeof entry.index !== 'number' || !Number.isInteger(entry.index) || entry.index < 0) {
      fail('INVALID_REPORT', '报告 excluded.index 无效', String(position));
    }
    if (typeof entry.reason !== 'string' || entry.reason.length === 0) {
      fail('INVALID_REPORT', '报告 excluded.reason 无效', String(position));
    }
    return {index: entry.index, reason: entry.reason};
  });

  const groups = raw.groups.map((rawGroup, position): ParsedGroup => {
    const where = String(position);
    if (!isRecord(rawGroup)) fail('INVALID_REPORT', '报告 group 记录无效', where);
    const groupKey = rawGroup.group_key;
    if (groupKey !== null && (typeof groupKey !== 'string' || groupKey.length === 0)) {
      fail('INVALID_REPORT', '报告 group_key 无效', where);
    }
    if (rawGroup.status !== 'candidate' && rawGroup.status !== 'review' && rawGroup.status !== 'failed') {
      fail('INVALID_REPORT', '报告 group.status 无效', where);
    }
    if (!Array.isArray(rawGroup.selected) || !rawGroup.selected.every((item) => typeof item === 'string')) {
      fail('INVALID_REPORT', '报告 group.selected 必须为字符串数组', where);
    }
    if (!Array.isArray(rawGroup.reasons) || !rawGroup.reasons.every((item) => typeof item === 'string')) {
      fail('INVALID_REPORT', '报告 group.reasons 必须为字符串数组', where);
    }
    if (!Array.isArray(rawGroup.inputs)) fail('INVALID_REPORT', '报告 group.inputs 必须为数组', where);
    return {
      group_key: groupKey,
      status: rawGroup.status,
      selected: rawGroup.selected.slice(),
      reasons: rawGroup.reasons.slice(),
      inputs: rawGroup.inputs.map((row, rowIndex) => parseInputRow(row, `${where}.${rowIndex}`)),
    };
  });

  return {version: raw.version, excluded, groups};
}

/** selected 只能是输出根目录下的单层目录名，不允许预览文件名、分隔符、盘符或越界路径。 */
function assertSafeDirectory(name: string, outputRoot: string): string {
  if (
    typeof name !== 'string' || name.length === 0 || name.length > 128 ||
    name === '.' || name === '..' || name.trim() !== name ||
    name.startsWith('.') || name.endsWith('.') ||
    name.includes('/') || name.includes('\\') || name.includes('\0') || name.includes(':') ||
    basename(name) !== name
  ) {
    fail('UNSAFE_DIRECTORY', '选中目录名不是安全的单层目录', String(name));
  }
  const directory = resolve(outputRoot, name);
  if (dirname(directory) !== outputRoot) {
    fail('UNSAFE_DIRECTORY', '选中目录越出本次输出目录', name);
  }
  return directory;
}

function parsePngHeader(bytes: Uint8Array): {width: number; height: number; bitDepth: number; colorType: number} | null {
  if (bytes.byteLength < 33) return null;
  if (!Buffer.from(bytes.buffer, bytes.byteOffset, 8).equals(PNG_SIGNATURE)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13) return null;
  const kind = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (kind !== 'IHDR') return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return null;
  return {width, height, bitDepth: bytes[24], colorType: bytes[25]};
}

type FileInspection = {print: ResultFileRef | null; issue: string | null};

async function inspectSelectedFile(
  outputRoot: string,
  directoryName: string,
  expectedHash: string | null,
): Promise<FileInspection> {
  const directory = assertSafeDirectory(directoryName, outputRoot);
  let directoryStat;
  try {
    directoryStat = await lstat(directory);
  } catch (error) {
    if (isMissingFileError(error)) {
      return {print: null, issue: `selected_directory_missing:${directoryName}`};
    }
    throw error;
  }
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    return {print: null, issue: `selected_directory_invalid:${directoryName}`};
  }

  // 只读取独立 print.png；不接受 dark/light/overlay/location 等预览文件。
  const filePath = join(directory, 'print.png');
  if (dirname(filePath) !== directory || basename(filePath) !== 'print.png') {
    fail('UNSAFE_DIRECTORY', '选中文件不是独立 print.png', directoryName);
  }
  let fileStat;
  try {
    fileStat = await lstat(filePath);
  } catch (error) {
    if (isMissingFileError(error)) {
      return {print: null, issue: `selected_file_missing:${directoryName}`};
    }
    throw error;
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    return {print: null, issue: `selected_file_invalid:${directoryName}`};
  }
  if (!expectedHash || !/^[a-fA-F0-9]{64}$/.test(expectedHash)) {
    return {print: null, issue: `selected_hash_missing:${directoryName}`};
  }

  const bytes = await readFile(filePath);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== expectedHash.toLowerCase()) {
    return {print: null, issue: `selected_hash_mismatch:${directoryName}`};
  }
  const header = parsePngHeader(bytes);
  if (!header || header.bitDepth !== 8 || header.colorType !== 6) {
    return {print: null, issue: `selected_png_invalid:${directoryName}`};
  }
  return {
    print: {
      directory: directoryName,
      relative_path: `${directoryName}/print.png`,
      path: filePath,
      sha256: digest,
      bytes: bytes.byteLength,
      width: header.width,
      height: header.height,
    },
    issue: null,
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

async function pathExistsNoFollow(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

/**
 * 独立校验报告与输出目录：只信任本次 job 的输入映射和 selected 指向的 print.png。
 * 构造或篡改的报告走同一入口；安全性问题直接拒绝，其余不一致降级为 invalid 并保留诊断。
 */
export async function validateSourceResult(input: ValidateSourceResultInput): Promise<SourceResult> {
  if (!isRecord(input)) fail('INVALID_JOB', '校验输入必须为对象');
  const {sourceJob, report: rawReport, output, signal} = input;
  signal?.throwIfAborted();
  if (typeof output !== 'string' || !isAbsolute(output)) {
    fail('INVALID_OUTPUT', '输出目录必须为绝对路径');
  }
  const outputRoot = resolve(output);
  const job = readReadyJob(sourceJob);
  const report = parseReport(rawReport);

  const excludedByIndex = new Map<number, ExcludedSource>();
  for (const entry of report.excluded) {
    if (entry.index >= job.items.length) {
      fail('INVALID_REPORT', '报告 excluded.index 超出本次输入范围', String(entry.index));
    }
    if (excludedByIndex.has(entry.index)) {
      fail('INVALID_REPORT', '报告 excluded.index 重复', String(entry.index));
    }
    const item = job.items[entry.index];
    excludedByIndex.set(entry.index, {
      index: entry.index,
      asset_id: item.asset_id,
      side: item.side,
      reason: entry.reason,
    });
  }

  const expectedKeys = new Set(job.groups.map((group) => group.group_key));
  const reportGroups = new Map<string | null, ParsedGroup>();
  for (const group of report.groups) {
    if (!expectedKeys.has(group.group_key)) {
      fail('REPORT_MISMATCH', '报告包含不属于本次任务的 group_key', String(group.group_key));
    }
    if (reportGroups.has(group.group_key)) {
      fail('INVALID_REPORT', '报告包含重复的 group_key', String(group.group_key));
    }
    reportGroups.set(group.group_key, group);
  }

  const rowsByIndex = new Map<number, ParsedInputRow>();
  const rowsByGroup = new Map<string | null, ParsedInputRow[]>();

  for (const expectedGroup of job.groups) {
    const reportGroup = reportGroups.get(expectedGroup.group_key);
    if (!reportGroup) {
      rowsByGroup.set(expectedGroup.group_key, []);
      continue;
    }
    const parsedRows: ParsedInputRow[] = [];
    for (const rawRow of reportGroup.inputs) {
      if (rawRow.index >= job.items.length) {
        fail('INVALID_REPORT', '报告 input.index 超出本次输入范围', String(rawRow.index));
      }
      if (rowsByIndex.has(rawRow.index)) {
        fail('INVALID_REPORT', '报告 input.index 重复出现', String(rawRow.index));
      }
      const item = job.items[rawRow.index];
      const mismatch: string[] = [];
      if (item.group_key !== expectedGroup.group_key) {
        mismatch.push(`input_group_mismatch:${rawRow.index}`);
      }
      if (rawRow.asset_id !== item.asset_id) {
        mismatch.push(`input_asset_mismatch:${rawRow.index}`);
      }
      if (rawRow.side !== item.side) {
        mismatch.push(`input_side_mismatch:${rawRow.index}`);
      }
      if (rawRow.sha256 === null || rawRow.sha256.length === 0) {
        mismatch.push(`input_sha256_missing:${rawRow.index}`);
      } else if (!/^[a-fA-F0-9]{64}$/.test(rawRow.sha256)) {
        mismatch.push(`input_sha256_invalid:${rawRow.index}`);
      } else if (rawRow.sha256.toLowerCase() !== item.sha256) {
        mismatch.push(`input_sha256_mismatch:${rawRow.index}`);
      }
      if (excludedByIndex.has(rawRow.index)) {
        mismatch.push(`excluded_also_input:${rawRow.index}`);
      }
      if (rawRow.directory !== null) {
        try {
          assertSafeDirectory(rawRow.directory, outputRoot);
        } catch (error) {
          if (error instanceof SourceResultError && error.code === 'UNSAFE_DIRECTORY') {
            mismatch.push(`input_directory_unsafe:${rawRow.index}`);
          } else {
            throw error;
          }
        }
      }
      const row: ParsedInputRow = {
        ...rawRow,
        mismatch,
        selected_directory: null,
        print: null,
      };
      parsedRows.push(row);
      rowsByIndex.set(row.index, row);
    }
    rowsByGroup.set(expectedGroup.group_key, parsedRows);
  }

  const groups: SourceResultGroup[] = [];
  const entriesByIndex = new Map<number, SourceResultEntry>();

  for (const expectedGroup of job.groups) {
    const reportGroup = reportGroups.get(expectedGroup.group_key);
    const groupIssues: string[] = [];
    const reasons = reportGroup ? reportGroup.reasons.slice() : [];
    const rows = rowsByGroup.get(expectedGroup.group_key) ?? [];

    for (const row of rows) {
      if (row.mismatch.length) groupIssues.push(...row.mismatch);
    }
    for (const item of expectedGroup.items) {
      if (!excludedByIndex.has(item.index) && !rowsByIndex.has(item.index)) {
        groupIssues.push(`input_missing:${item.index}`);
      }
    }

    const selectedRefs: ResultFileRef[] = [];
    const selectedIndices = new Set<number>();
    if (reportGroup) {
      const seenSelected = new Set<string>();
      for (const directory of reportGroup.selected) {
        // 任何越界、预览文件名或路径分隔都在这里直接拒绝。
        assertSafeDirectory(directory, outputRoot);
        if (seenSelected.has(directory)) {
          groupIssues.push(`selected_duplicate:${directory}`);
          continue;
        }
        seenSelected.add(directory);

        const matchingRows = rows.filter((row) => row.directory === directory);
        if (matchingRows.length === 0) {
          groupIssues.push(`selected_unmapped:${directory}`);
          continue;
        }
        if (matchingRows.length > 1) {
          groupIssues.push(`selected_ambiguous:${directory}`);
          continue;
        }
        const row = matchingRows[0];
        if (row.mismatch.length > 0) {
          groupIssues.push(`selected_invalid_input:${directory}`);
          continue;
        }
        if (row.reject !== null) {
          groupIssues.push(`selected_rejected:${directory}`);
          continue;
        }
        if (selectedIndices.has(row.index)) {
          groupIssues.push(`selected_duplicate_input:${row.index}`);
          continue;
        }
        const inspection = await inspectSelectedFile(outputRoot, directory, row.png_sha256);
        if (inspection.issue) {
          groupIssues.push(inspection.issue);
          continue;
        }
        if (!inspection.print) continue;
        row.selected_directory = directory;
        row.print = inspection.print;
        selectedIndices.add(row.index);
        selectedRefs.push(inspection.print);
      }
    }

    const missingSides = expectedGroup.items
      .filter((item) => !selectedIndices.has(item.index))
      .map((item) => item.side)
      .filter((side, position, all) => all.indexOf(side) === position);
    const missingAssetIds = expectedGroup.items
      .filter((item) => !selectedIndices.has(item.index))
      .map((item) => item.asset_id)
      .filter((assetId, position, all) => all.indexOf(assetId) === position);

    let status: ResultStatus;
    let complete = false;
    if (!reportGroup) {
      status = 'invalid';
      groupIssues.push('group_missing');
    } else if (reportGroup.status === 'review') {
      status = 'review';
    } else if (reportGroup.status === 'failed') {
      status = 'failed';
    } else {
      if (reasons.length > 0) groupIssues.push('candidate_with_reasons');
      if (missingSides.length > 0) groupIssues.push(`candidate_missing_sides:${missingSides.join(',')}`);
      if (missingAssetIds.length > 0) groupIssues.push(`candidate_missing_assets:${missingAssetIds.length}`);
      if (selectedRefs.length !== expectedGroup.items.length) {
        groupIssues.push('candidate_selection_count_mismatch');
      }
      const hasExcluded = expectedGroup.items.some((item) => excludedByIndex.has(item.index));
      if (hasExcluded) groupIssues.push('candidate_with_excluded_input');
      if (groupIssues.length === 0) {
        status = 'candidate';
        complete = true;
      } else {
        status = 'invalid';
        groupIssues.push('candidate_incomplete');
      }
    }

    const groupIssueList = uniqueStrings(groupIssues);
    const groupResult: SourceResultGroup = {
      group_key: expectedGroup.group_key,
      report_status: reportGroup ? reportGroup.status : null,
      status,
      complete,
      reasons,
      issues: groupIssueList,
      missing_sides: missingSides,
      missing_asset_ids: missingAssetIds,
      selected: selectedRefs,
    };
    groups.push(groupResult);

    for (const item of expectedGroup.items) {
      const excluded = excludedByIndex.get(item.index);
      const row = rowsByIndex.get(item.index);
      if (excluded) {
        entriesByIndex.set(item.index, {
          index: item.index,
          group_key: item.group_key,
          intent_id: item.intent_id,
          source_id: item.source_id,
          asset_id: item.asset_id,
          category: item.category,
          route: item.route,
          kind: item.kind,
          side: item.side,
          status: 'excluded',
          reasons: [excluded.reason],
          directory: null,
          crop: null,
          source_placement: null,
          issues: [],
          print: null,
        });
        continue;
      }
      if (!row) {
        entriesByIndex.set(item.index, {
          index: item.index,
          group_key: item.group_key,
          intent_id: item.intent_id,
          source_id: item.source_id,
          asset_id: item.asset_id,
          category: item.category,
          route: item.route,
          kind: item.kind,
          side: item.side,
          status: 'missing',
          reasons: [],
          directory: null,
          crop: null,
          source_placement: null,
          issues: [`input_missing:${item.index}`],
          print: null,
        });
        continue;
      }
      if (row.mismatch.length > 0) {
        entriesByIndex.set(item.index, {
          index: item.index,
          group_key: item.group_key,
          intent_id: item.intent_id,
          source_id: item.source_id,
          asset_id: item.asset_id,
          category: item.category,
          route: item.route,
          kind: item.kind,
          side: item.side,
          status: 'invalid',
          reasons: row.reject ? [row.reject] : [],
          directory: null,
          crop: row.crop,
          source_placement: row.source_placement,
          issues: uniqueStrings([...row.mismatch, ...row.issues]),
          print: null,
        });
        continue;
      }
      const selected = row.print && row.selected_directory !== null;
      entriesByIndex.set(item.index, {
        index: item.index,
        group_key: item.group_key,
        intent_id: item.intent_id,
        source_id: item.source_id,
        asset_id: item.asset_id,
        category: item.category,
        route: item.route,
        kind: item.kind,
        side: item.side,
        status: selected ? 'selected' : 'not_selected',
        reasons: row.reject ? [row.reject] : [],
        directory: selected ? row.selected_directory : null,
        crop: row.crop,
        source_placement: row.source_placement,
        issues: row.issues.slice(),
        print: selected ? row.print : null,
      });
    }
  }

  const entries = job.items.map((item) => {
    const entry = entriesByIndex.get(item.index);
    if (!entry) fail('INVALID_REPORT', '结果缺少输入映射', String(item.index));
    return entry;
  });
  const issues = uniqueStrings(groups.flatMap((group) => group.issues));
  const anyInvalid = groups.some((group) => group.status === 'invalid');
  const allCandidateComplete = groups.length > 0 && groups.every((group) => group.status === 'candidate' && group.complete);
  let status: ResultStatus;
  if (anyInvalid) status = 'invalid';
  else if (allCandidateComplete) status = 'candidate';
  else if (groups.some((group) => group.status === 'review')) status = 'review';
  else if (groups.some((group) => group.status === 'failed')) status = 'failed';
  else status = 'invalid';

  return {
    status,
    complete: status === 'candidate' && groups.every((group) => group.complete),
    audit_status: 'not_reviewed',
    persisted: false,
    intent_id: job.intent_id,
    output: outputRoot,
    report_version: report.version,
    groups,
    entries,
    excluded: [...excludedByIndex.values()],
    issues,
  };
}

function validateRuntime(runtime: unknown): SourceResultRuntime & {threads: 1 | 2} {
  if (!isRecord(runtime)) fail('INVALID_RUNTIME', '运行时配置必须为对象');
  if (typeof runtime.python !== 'string' || !isAbsolute(runtime.python)) {
    fail('INVALID_RUNTIME', 'python 必须为宿主提供的绝对路径');
  }
  if (runtime.models !== undefined && (typeof runtime.models !== 'string' || !isAbsolute(runtime.models))) {
    fail('INVALID_RUNTIME', 'models 若提供必须为绝对路径');
  }
  if (runtime.threads !== undefined && runtime.threads !== 1 && runtime.threads !== 2) {
    fail('INVALID_RUNTIME', 'threads 只能为 1 或 2');
  }
  return {
    python: runtime.python,
    ...(typeof runtime.models === 'string' ? {models: runtime.models} : {}),
    threads: runtime.threads === 1 ? 1 : 2,
  };
}

/**
 * 运行真实本机提取并校验结果。
 * - skipped 的 ORC-02 结果不启动提取器，不触碰输出目录。
 * - 输出目录必须尚不存在；失败或取消时由宿主清理本次新建目录。
 */
export async function runSourceResult(input: RunSourceResultInput): Promise<SourceResult | SkippedSourceResult> {
  if (!isRecord(input)) fail('INVALID_JOB', '运行输入必须为对象');
  const {sourceJob, runtime, output, signal} = input;
  signal?.throwIfAborted();

  if (!isRecord(sourceJob) || (sourceJob.status !== 'ready' && sourceJob.status !== 'skipped')) {
    fail('INVALID_JOB', 'sourceJob 必须为 ORC-02 的输出');
  }
  if (sourceJob.status === 'skipped') {
    return {
      status: 'skipped',
      complete: false,
      audit_status: 'not_reviewed',
      persisted: false,
      reason: sourceJob.reason,
      intent_id: sourceJob.intent_id,
      source_id: sourceJob.source_id,
      asset_id: sourceJob.asset_id,
      output: null,
    };
  }

  const readyJob = sourceJob as ReadySourceJob;
  const job = readReadyJob(readyJob);
  if (typeof output !== 'string' || !isAbsolute(output)) {
    fail('INVALID_OUTPUT', '输出目录必须为绝对路径');
  }
  const outputRoot = resolve(output);
  if (await pathExistsNoFollow(outputRoot)) {
    fail('OUTPUT_EXISTS', '输出目录已存在，禁止覆盖或重复使用', outputRoot);
  }
  const checkedRuntime = validateRuntime(runtime);
  signal?.throwIfAborted();

  const extract = createPrintExtractor({
    python: checkedRuntime.python,
    threads: checkedRuntime.threads,
    ...(checkedRuntime.models ? {models: checkedRuntime.models} : {}),
  });
  const report = await extract(readyJob.job, outputRoot, signal);
  signal?.throwIfAborted();
  const result = await validateSourceResult({
    sourceJob: readyJob,
    report,
    output: outputRoot,
    signal,
  });
  if (result.intent_id !== job.intent_id) {
    fail('REPORT_MISMATCH', '结果意图与输入不一致');
  }
  return result;
}
