/**
 * P07 已确认的处理意图 → P08 输入（PrintJob）的纯转换。
 *
 * 只做本机离线元数据预检与原始字节核对：
 * - 必须显式提供 intentId，不按列表顺序或第一条意图猜测面别/路线。
 * - 只读取来源最终 category、id、asset_id、sha256、size_bytes、width、height 以及
 *   intents 中的 id、route、count、side、partner_id；忽略 auto_category 等历史字段。
 * - 不联网、不访问数据库、不启动子进程；不解码图片，不代替鉴权、质量判定或透明性检测。
 * - 按白名单重建 PrintJob 与映射，不透传路径、命令、模型参数或额外字节。
 */
import {createHash} from 'node:crypto';
import type {PrintJob, PrintSource} from './index.ts';

/** 与 desktop/extraction/index.ts、README.md 保持一致的 P08 输入上限。 */
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_SOURCE_LONG_EDGE = 10000;
export const MAX_SOURCE_PIXELS = 20_000_000;

export type IntentRoute = 'direct' | 'extract' | 'generate';
export type IntentSide = 'front' | 'back';
export type JobKind = 'artwork' | 'photo';

/** 与 FindSources 返回的 intents 元素结构一致（仅列转换读取的字段）。 */
export type SourceIntent = {
  id: string;
  route: IntentRoute | string;
  count: number;
  side: IntentSide | string;
  partner_id: string | null;
  confirmed_by?: string;
};

/** 与 OpenAPI SourceItem 返回结构一致（仅列转换读取的字段）。 */
export type SourceItem = {
  id: string;
  category: 'print' | 'garment' | string;
  asset_id: string;
  sha256: string;
  size_bytes: number;
  width: number;
  height: number;
  intents: readonly SourceIntent[];
  [key: string]: unknown;
};

export type SourceJobErrorCode =
  | 'INTENT_REQUIRED'
  | 'INTENT_NOT_FOUND'
  | 'INTENT_AMBIGUOUS'
  | 'INVALID_INPUT'
  | 'INVALID_SOURCE'
  | 'INVALID_INTENT'
  | 'PARTNER_ID_MISSING'
  | 'DUPLICATE_SOURCE'
  | 'SIDE_MISSING'
  | 'COUNT_NOT_ZERO'
  | 'NEEDS_REVIEW'
  | 'SAME_SOURCE'
  | 'PARTNER_NOT_FOUND'
  | 'PARTNER_INTENT_MISSING'
  | 'PARTNER_NOT_MUTUAL'
  | 'SAME_SIDE'
  | 'MIXED_CATEGORY'
  | 'MIXED_ROUTE'
  | 'ASSET_BYTES_MISSING'
  | 'METADATA_MISSING'
  | 'METADATA_ZERO'
  | 'METADATA_INVALID'
  | 'SIZE_LIMIT_EXCEEDED'
  | 'LONG_EDGE_EXCEEDED'
  | 'PIXEL_LIMIT_EXCEEDED'
  | 'SIZE_MISMATCH'
  | 'HASH_INVALID'
  | 'HASH_MISMATCH';

/** 可按 code 分类断言的转换错误；抛出时不会返回任何可执行任务。 */
export class SourceJobError extends Error {
  readonly code: SourceJobErrorCode;
  readonly detail?: string;

  constructor(code: SourceJobErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'SourceJobError';
    this.code = code;
    this.detail = detail;
  }
}

/** 来源及资产的追溯映射，顺序与 PrintJob.items 一致（成套时 front 在前）。 */
export type SourceTrace = {
  source_id: string;
  asset_id: string;
  category: 'print' | 'garment';
  intent_id: string;
  route: 'direct' | 'extract';
  count: 0;
  side: IntentSide;
  partner_id: string | null;
  kind: JobKind;
};

export type AssetTrace = {
  asset_id: string;
  source_id: string;
  intent_id: string;
  sha256: string;
  size_bytes: number;
  width: number;
  height: number;
  side: IntentSide;
  kind: JobKind;
};

export type ReadySourceJob = {
  status: 'ready';
  job: PrintJob;
  sources: SourceTrace[];
  assets: AssetTrace[];
};

/** 二创（generate）明确不属于本环节，不隐式直通、不生成任务。 */
export type SkippedSourceJob = {
  status: 'skipped';
  reason: 'generate_out_of_scope';
  intent_id: string;
  source_id: string;
  asset_id: string;
};

export type SourceJobResult = ReadySourceJob | SkippedSourceJob;

export type BuildSourceJobInput = {
  /** 来源列表，可为接口返回的完整列表；只读取其中含指定意图的记录。 */
  sources: readonly SourceItem[];
  /** 显式选择的意图 ID；不提供默认值。 */
  intentId: string;
  /** 按 asset_id 映射的已授权原图原始字节。 */
  bytesByAssetId: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>;
};

type VerifiedIntent = {
  id: string;
  route: IntentRoute;
  count: number;
  side: unknown;
  partner_id: string | null;
};

type MatchedIntent = {source: SourceItem; intent: VerifiedIntent};

function fail(code: SourceJobErrorCode, message: string, detail?: string): never {
  throw new SourceJobError(code, message, detail);
}

function readSource(raw: unknown): SourceItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID_SOURCE', '来源记录格式无效');
  }
  const source = raw as Record<string, unknown>;
  if (typeof source.id !== 'string' || source.id.length === 0) {
    fail('INVALID_SOURCE', '来源缺少 id');
  }
  if (typeof source.asset_id !== 'string' || source.asset_id.length === 0) {
    fail('INVALID_SOURCE', '来源缺少 asset_id', source.id);
  }
  if (typeof source.category !== 'string' || source.category.length === 0) {
    fail('INVALID_SOURCE', '来源缺少最终类别', source.id);
  }
  if (!Array.isArray(source.intents)) {
    fail('INVALID_SOURCE', '来源 intents 必须为数组', source.id);
  }
  return raw as SourceItem;
}

function readIntent(raw: unknown): VerifiedIntent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID_INTENT', '意图记录格式无效');
  }
  const intent = raw as Record<string, unknown>;
  if (typeof intent.id !== 'string' || intent.id.length === 0) {
    fail('INVALID_INTENT', '意图缺少 id');
  }
  if (intent.route !== 'direct' && intent.route !== 'extract' && intent.route !== 'generate') {
    fail('INVALID_INTENT', '意图路线无效', intent.id);
  }
  if (typeof intent.count !== 'number' || !Number.isInteger(intent.count) || intent.count < 0) {
    fail('INVALID_INTENT', '意图数量无效', intent.id);
  }
  let partnerId: string | null;
  if (!Object.hasOwn(intent, 'partner_id') || intent.partner_id === undefined) {
    fail('PARTNER_ID_MISSING', '意图缺少 partner_id 字段；独立单面必须显式传 null', intent.id);
  } else if (intent.partner_id === null) {
    partnerId = null;
  } else if (typeof intent.partner_id === 'string' && intent.partner_id.length > 0) {
    partnerId = intent.partner_id;
  } else {
    fail('INVALID_INTENT', '意图 partner_id 无效', intent.id);
  }
  return {
    id: intent.id,
    route: intent.route,
    count: intent.count,
    side: intent.side,
    partner_id: partnerId,
  };
}

function assertRouteCategory(route: IntentRoute, category: string, sourceId: string) {
  const expected = route === 'extract' ? 'garment' : 'print';
  if (category !== expected) {
    fail('NEEDS_REVIEW', '来源当前类别与历史意图路线冲突，需人工复核', `${sourceId}:${route}:${category}`);
  }
}

function readSide(side: unknown, intentId: string, owner: string): IntentSide {
  if (side !== 'front' && side !== 'back') {
    fail('SIDE_MISSING', `意图缺少有效面别（${owner}）`, intentId);
  }
  return side;
}

function assertCountZero(count: number, intentId: string, owner: string) {
  if (count !== 0) {
    fail('COUNT_NOT_ZERO', `非二创意图数量必须为 0（${owner}）`, intentId);
  }
}

function readMetadata(source: SourceItem, field: 'width' | 'height' | 'size_bytes') {
  const value = source[field];
  if (value === undefined || value === null) {
    fail('METADATA_MISSING', `缺少声明字段 ${field}`, source.asset_id);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('METADATA_INVALID', `声明字段 ${field} 不是有效数字`, source.asset_id);
  }
  if (value === 0) {
    fail('METADATA_ZERO', `声明字段 ${field} 不能为 0`, source.asset_id);
  }
  if (!Number.isInteger(value) || value < 0) {
    fail('METADATA_INVALID', `声明字段 ${field} 必须为正整数`, source.asset_id);
  }
  return value;
}

function lookupBytes(
  map: BuildSourceJobInput['bytesByAssetId'],
  assetId: string,
): Uint8Array | undefined {
  if (map instanceof Map) {
    return map.get(assetId);
  }
  if (map && typeof map === 'object' && !Array.isArray(map) && Object.hasOwn(map, assetId)) {
    return (map as Record<string, Uint8Array>)[assetId];
  }
  return undefined;
}

function verifyAssetBytes(source: SourceItem, map: BuildSourceJobInput['bytesByAssetId']): Uint8Array {
  const width = readMetadata(source, 'width');
  const height = readMetadata(source, 'height');
  const sizeBytes = readMetadata(source, 'size_bytes');

  const rawHash = source.sha256;
  if (rawHash === undefined || rawHash === null || rawHash === '') {
    fail('METADATA_MISSING', '缺少声明字段 sha256', source.asset_id);
  }
  if (typeof rawHash !== 'string') {
    fail('METADATA_INVALID', '声明字段 sha256 必须为字符串', source.asset_id);
  }
  if (!/^[a-fA-F0-9]{64}$/.test(rawHash)) {
    fail('HASH_INVALID', '声明字段 sha256 不是 64 位十六进制', source.asset_id);
  }

  if (sizeBytes > MAX_SOURCE_BYTES) {
    fail('SIZE_LIMIT_EXCEEDED', '声明大小超过 32 MiB 上限', source.asset_id);
  }
  if (width > MAX_SOURCE_LONG_EDGE || height > MAX_SOURCE_LONG_EDGE) {
    fail('LONG_EDGE_EXCEEDED', '声明宽高超过 10000 像素长边上限', source.asset_id);
  }
  if (width * height > MAX_SOURCE_PIXELS) {
    fail('PIXEL_LIMIT_EXCEEDED', '声明宽高超过 2000 万像素上限', source.asset_id);
  }

  const bytes = lookupBytes(map, source.asset_id);
  if (!(bytes instanceof Uint8Array)) {
    fail('ASSET_BYTES_MISSING', '缺少按 asset_id 映射的原图字节', source.asset_id);
  }
  if (bytes.byteLength > MAX_SOURCE_BYTES) {
    fail('SIZE_LIMIT_EXCEEDED', '原图字节超过 32 MiB 上限', source.asset_id);
  }
  if (bytes.byteLength !== sizeBytes) {
    fail('SIZE_MISMATCH', '原图字节长度与声明 size_bytes 不符', source.asset_id);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== rawHash.toLowerCase()) {
    fail('HASH_MISMATCH', '原图字节 SHA-256 与声明不符', source.asset_id);
  }
  return bytes;
}

function buildReady(
  entries: Array<{source: SourceItem; intent: VerifiedIntent; side: IntentSide; kind: JobKind; isPair: boolean}>,
  map: BuildSourceJobInput['bytesByAssetId'],
): ReadySourceJob {
  const items: PrintSource[] = [];
  const sources: SourceTrace[] = [];
  const assets: AssetTrace[] = [];

  // 先全部核对完毕再构造输出；任一资产不通过都会在返回前抛错，不会交付部分任务。
  const verified = entries.map((entry) => ({
    ...entry,
    category: entry.source.category as 'print' | 'garment',
    bytes: verifyAssetBytes(entry.source, map),
  }));

  for (const entry of verified) {
    const baseItem = {
      asset_id: entry.source.asset_id,
      bytes: entry.bytes,
      ...(entry.isPair ? {group_key: entry.intent.id} : {}),
      side: entry.side,
      kind: entry.kind,
    };
    items.push(baseItem);
    sources.push({
      source_id: entry.source.id,
      asset_id: entry.source.asset_id,
      category: entry.category,
      intent_id: entry.intent.id,
      route: entry.intent.route as 'direct' | 'extract',
      count: 0,
      side: entry.side,
      partner_id: entry.intent.partner_id,
      kind: entry.kind,
    });
    assets.push({
      asset_id: entry.source.asset_id,
      source_id: entry.source.id,
      intent_id: entry.intent.id,
      sha256: entry.source.sha256.toLowerCase(),
      size_bytes: entry.source.size_bytes,
      width: entry.source.width,
      height: entry.source.height,
      side: entry.side,
      kind: entry.kind,
    });
  }

  const job: PrintJob = {
    face_mode: entries.length === 2 ? 'pair' : entries[0].side,
    items,
  };
  return {status: 'ready', job, sources, assets};
}

/**
 * 将一条显式选中的 P07 处理意图转换为 P08 PrintJob。
 *
 * 正常单面/成套返回 `status: 'ready'`，二创返回 `status: 'skipped'`；
 * 其余不合法或需复核情形抛出带 `code` 的 SourceJobError，不产生可执行任务。
 */
export function buildSourceJob(input: BuildSourceJobInput): SourceJobResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_INPUT', '输入必须为对象');
  }
  const {sources: rawSources, intentId, bytesByAssetId} = input;
  if (typeof intentId !== 'string' || intentId.length === 0 || intentId.trim().length === 0) {
    fail('INTENT_REQUIRED', '必须显式指定 intentId');
  }
  if (!Array.isArray(rawSources)) {
    fail('INVALID_INPUT', 'sources 必须为数组');
  }
  if (
    !(bytesByAssetId instanceof Map) &&
    (!bytesByAssetId || typeof bytesByAssetId !== 'object' || Array.isArray(bytesByAssetId))
  ) {
    fail('INVALID_INPUT', 'bytesByAssetId 必须为按 asset_id 映射的 Map 或对象');
  }

  const byId = new Map<string, SourceItem>();
  for (const raw of rawSources) {
    const source = readSource(raw);
    if (byId.has(source.id)) {
      fail('DUPLICATE_SOURCE', '来源 id 重复', source.id);
    }
    byId.set(source.id, source);
  }

  const matches: MatchedIntent[] = [];
  for (const source of byId.values()) {
    for (const rawIntent of source.intents) {
      if (
        rawIntent &&
        typeof rawIntent === 'object' &&
        !Array.isArray(rawIntent) &&
        (rawIntent as {id?: unknown}).id === intentId
      ) {
        matches.push({source, intent: readIntent(rawIntent)});
      }
    }
  }
  if (matches.length === 0) {
    fail('INTENT_NOT_FOUND', '指定意图不存在', intentId);
  }
  if (matches.length > 2) {
    fail('INTENT_AMBIGUOUS', '指定意图匹配到异常数量的来源记录', intentId);
  }
  if (matches.length === 2 && matches[0].source.id === matches[1].source.id) {
    fail('INTENT_AMBIGUOUS', '同一来源内指定意图重复', intentId);
  }

  if (matches.length === 1) {
    const {source, intent} = matches[0];
    assertRouteCategory(intent.route, source.category, source.id);

    if (intent.route === 'generate') {
      return {
        status: 'skipped',
        reason: 'generate_out_of_scope',
        intent_id: intent.id,
        source_id: source.id,
        asset_id: source.asset_id,
      };
    }

    const side = readSide(intent.side, intent.id, source.id);
    assertCountZero(intent.count, intent.id, source.id);
    if (intent.partner_id !== null) {
      if (intent.partner_id === source.id) {
        fail('SAME_SOURCE', '成套意图的伙伴不能指向自身', intent.id);
      }
      if (!byId.has(intent.partner_id)) {
        fail('PARTNER_NOT_FOUND', '成套意图的伙伴来源缺失', intent.id);
      }
      fail('PARTNER_INTENT_MISSING', '伙伴来源缺少配对意图', intent.id);
    }

    const kind: JobKind = intent.route === 'direct' ? 'artwork' : 'photo';
    return buildReady([{source, intent, side, kind, isPair: false}], bytesByAssetId);
  }

  const [first, second] = matches;
  if (first.source.category !== second.source.category) {
    fail('MIXED_CATEGORY', '成套的两条来源类别不同', intentId);
  }
  if (first.intent.route !== second.intent.route) {
    fail('MIXED_ROUTE', '成套的两条来源意图路线不同', intentId);
  }
  assertRouteCategory(first.intent.route, first.source.category, first.source.id);
  assertRouteCategory(second.intent.route, second.source.category, second.source.id);

  if (first.intent.route === 'generate') {
    return {
      status: 'skipped',
      reason: 'generate_out_of_scope',
      intent_id: intentId,
      source_id: first.source.id,
      asset_id: first.source.asset_id,
    };
  }

  const firstSide = readSide(first.intent.side, first.intent.id, first.source.id);
  const secondSide = readSide(second.intent.side, second.intent.id, second.source.id);
  assertCountZero(first.intent.count, first.intent.id, first.source.id);
  assertCountZero(second.intent.count, second.intent.id, second.source.id);

  if (
    first.intent.partner_id !== second.source.id ||
    second.intent.partner_id !== first.source.id
  ) {
    fail('PARTNER_NOT_MUTUAL', '成套意图的伙伴关系未互指', intentId);
  }
  if (firstSide === secondSide) {
    fail('SAME_SIDE', '成套意图必须一张正面、一张背面', intentId);
  }

  const kind: JobKind = first.intent.route === 'direct' ? 'artwork' : 'photo';
  const entries = [
    {source: first.source, intent: first.intent, side: firstSide, kind, isPair: true},
    {source: second.source, intent: second.intent, side: secondSide, kind, isPair: true},
  ];
  entries.sort((a, b) => (a.side === 'front' ? 0 : 1) - (b.side === 'front' ? 0 : 1));
  return buildReady(entries, bytesByAssetId);
}
