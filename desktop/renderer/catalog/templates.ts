/**
 * P06 商品库 · 模板槽位与可印区纯校验模块。
 *
 * 字段严格对齐冻结的 docs/tapams.openapi.json：
 * - TemplateWrite / TemplateSlotIn / Placement（含 regions 内的 side + placement）
 * - 坐标与图像处理方案一致：x、y 为未旋转定位框左上角，width、height 为归一化宽高；
 *   rotation_deg 绕框中心旋转、屏幕坐标下顺时针为正；旋转后四角必须仍在 [0,1] 内。
 *
 * 纯函数：不修改 input/context，不读写外部状态，不依赖测试夹具、Node 运行环境或外部库。
 * 校验问题用中文 message 与字段 path 定位；可印区覆盖按 side 汇总，不自动补面或补槽位。
 */

import {validPart} from '../../workbench/print-parts.mjs';

export type Side = 'front' | 'back';
export type ImageKind = 'main' | 'sku' | 'detail';

export interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation_deg: number;
  print_width_mm?: number;
}

export interface TemplateRegionIn {
  part?: string;
  side: Side;
  placement: Placement;
}

export interface TemplateSlotIn {
  slot_key: string;
  kind: ImageKind;
  base_asset_id: string;
  color_code?: string;
  sort_no: number;
  regions: TemplateRegionIn[];
}

export interface TemplateWrite {
  set_key: string;
  name: string;
  slots: TemplateSlotIn[];
}

/** 当前款允许颜色、可用底图 ID 与显式所需面别。 */
export interface TemplateRuleContext {
  allowedColorCodes: readonly string[];
  baseAssetIds: readonly string[];
  requiredSides: readonly Side[];
}

export type TemplateSlotRuleContext = Pick<TemplateRuleContext, 'allowedColorCodes' | 'baseAssetIds'>;

export type TemplateIssueCode =
  | 'INVALID_TYPE'
  | 'REQUIRED'
  | 'UNKNOWN_FIELD'
  | 'INVALID_VALUE'
  | 'NON_FINITE'
  | 'EMPTY_DIMENSION'
  | 'OUT_OF_RANGE'
  | 'OUT_OF_BOUNDS'
  | 'INVALID_ASSET'
  | 'UNKNOWN_BASE_ASSET'
  | 'UNKNOWN_COLOR'
  | 'MISSING_COLOR'
  | 'EMPTY_SLOTS'
  | 'TOO_MANY_SLOTS'
  | 'EMPTY_REGIONS'
  | 'DUPLICATE_SLOT_KEY'
  | 'DUPLICATE_REGION_SIDE'
  | 'MISSING_REQUIRED_SIDE';

export interface TemplateIssue {
  code: TemplateIssueCode;
  /** 字段路径，例如 slots[0].regions[0].placement.x 或 context.baseAssetIds[0]。 */
  path: string;
  message: string;
  side?: Side;
}

export interface ValidationResult<T> {
  ok: boolean;
  value: T | null;
  issues: TemplateIssue[];
}

export interface SideCoverage {
  covered: boolean;
  /** 覆盖该面别的槽位键，保持输入槽位顺序。 */
  slotKeys: string[];
  /** 这些槽位显式声明或适用的颜色代码（去重，保持出现顺序）。 */
  colorCodes: string[];
  /** 该面别在可印区域中出现的次数。 */
  regionCount: number;
}

export interface TemplateCoverage {
  bySide: Record<Side, SideCoverage>;
  requiredSides: Side[];
  coveredSides: Side[];
  missingSides: Side[];
}

export interface TemplateValidationResult extends ValidationResult<TemplateWrite> {
  coverage: TemplateCoverage;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SIDES: readonly Side[] = ['front', 'back'];
const KINDS: readonly ImageKind[] = ['main', 'sku', 'detail'];
const KIND_SET = new Set<string>(KINDS);
const PLACEMENT_FIELDS: readonly string[] = ['x', 'y', 'width', 'height', 'rotation_deg', 'print_width_mm'];
const REGION_FIELDS: readonly string[] = ['side', 'placement', 'part'];
const SLOT_FIELDS: readonly string[] = ['slot_key', 'kind', 'base_asset_id', 'color_code', 'sort_no', 'regions'];
const TEMPLATE_FIELDS: readonly string[] = ['set_key', 'name', 'slots'];
const BOUNDS_EPSILON = 1e-9;

type ParsedContext = {
  colors: Set<string>;
  assets: Set<string>;
  requiredSides: Side[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: TemplateIssue[],
  code: TemplateIssueCode,
  path: string,
  message: string,
  side?: Side,
): void {
  issues.push(side === undefined ? {code, path, message} : {code, path, message, side});
}

function rejectUnknownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  base: string,
  issues: TemplateIssue[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      addIssue(issues, 'UNKNOWN_FIELD', base ? `${base}.${key}` : key, `${label} 不支持字段 ${key}`);
    }
  }
}

function hasField(value: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(value, key) && value[key] !== undefined;
}

function readNonEmptyText(
  value: Record<string, unknown>,
  key: string,
  path: string,
  label: string,
  issues: TemplateIssue[],
): string | null {
  if (!hasField(value, key)) {
    addIssue(issues, 'REQUIRED', path, `缺少必填字段 ${label}`);
    return null;
  }
  const raw = value[key];
  if (typeof raw !== 'string') {
    addIssue(issues, 'INVALID_TYPE', path, `${label} 必须为字符串`);
    return null;
  }
  if (raw.trim() === '') {
    addIssue(issues, 'INVALID_VALUE', path, `${label} 不能为空白`);
    return null;
  }
  return raw;
}

function parseContext(
  context: unknown,
  withRequiredSides: boolean,
  issues: TemplateIssue[],
): ParsedContext {
  const parsed: ParsedContext = {colors: new Set<string>(), assets: new Set<string>(), requiredSides: []};
  if (!isRecord(context)) {
    addIssue(issues, 'INVALID_TYPE', 'context', '模板校验上下文必须为对象');
    return parsed;
  }
  const ctx = context;

  const readArray = (key: string, label: string): unknown[] | null => {
    const path = `context.${key}`;
    if (!hasField(ctx, key)) {
      addIssue(issues, 'REQUIRED', path, `缺少必填字段 ${label}`);
      return null;
    }
    const raw = ctx[key];
    if (!Array.isArray(raw)) {
      addIssue(issues, 'INVALID_TYPE', path, `${label} 必须为数组`);
      return null;
    }
    return raw;
  };

  const colors = readArray('allowedColorCodes', 'allowedColorCodes');
  if (colors !== null) {
    for (let index = 0; index < colors.length; index += 1) {
      const value = colors[index];
      const path = `context.allowedColorCodes[${index}]`;
      if (typeof value !== 'string' || value.trim() === '') {
        addIssue(issues, 'INVALID_VALUE', path, '允许颜色代码必须为非空字符串');
        continue;
      }
      parsed.colors.add(value);
    }
  }

  const assets = readArray('baseAssetIds', 'baseAssetIds');
  if (assets !== null) {
    for (let index = 0; index < assets.length; index += 1) {
      const value = assets[index];
      const path = `context.baseAssetIds[${index}]`;
      if (typeof value !== 'string' || value.trim() === '') {
        addIssue(issues, 'INVALID_ASSET', path, '可用底图 ID 必须为非空字符串');
        continue;
      }
      parsed.assets.add(value);
    }
  }

  if (withRequiredSides) {
    const sides = readArray('requiredSides', 'requiredSides');
    if (sides !== null) {
      for (let index = 0; index < sides.length; index += 1) {
        const value = sides[index];
        const path = `context.requiredSides[${index}]`;
        if (value !== 'front' && value !== 'back') {
          addIssue(issues, 'INVALID_VALUE', path, '所需面别必须为 front 或 back');
          continue;
        }
        if (!parsed.requiredSides.includes(value)) parsed.requiredSides.push(value);
      }
    }
  }
  return parsed;
}

function readFiniteNumber(
  value: Record<string, unknown>,
  key: string,
  path: string,
  label: string,
  issues: TemplateIssue[],
): number | null {
  if (!hasField(value, key)) {
    addIssue(issues, 'REQUIRED', path, `缺少必填字段 ${label}`);
    return null;
  }
  const raw = value[key];
  if (typeof raw !== 'number') {
    addIssue(issues, 'INVALID_TYPE', path, `${label} 必须为数字`);
    return null;
  }
  if (!Number.isFinite(raw)) {
    addIssue(issues, 'NON_FINITE', path, `${label} 必须为有限数字`);
    return null;
  }
  return raw;
}

function placementCorners(
  placement: Placement,
): Array<[number, number]> {
  const halfWidth = placement.width / 2;
  const halfHeight = placement.height / 2;
  const centerX = placement.x + halfWidth;
  const centerY = placement.y + halfHeight;
  const radians = placement.rotation_deg * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const offsets: Array<[number, number]> = [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight],
  ];
  return offsets.map(([dx, dy]): [number, number] => [
    centerX + dx * cos - dy * sin,
    centerY + dx * sin + dy * cos,
  ]);
}

function validatePlacementInto(
  input: unknown,
  path: string,
  issues: TemplateIssue[],
): Placement | null {
  const start = issues.length;
  if (!isRecord(input)) {
    addIssue(issues, 'INVALID_TYPE', path, '可印区 placement 必须为对象');
    return null;
  }
  rejectUnknownFields(input, PLACEMENT_FIELDS, path, issues, 'Placement');

  const x = readFiniteNumber(input, 'x', `${path}.x`, 'x', issues);
  if (x !== null && (x < 0 || x > 1)) {
    addIssue(issues, 'OUT_OF_RANGE', `${path}.x`, 'x 必须在 0 到 1 之间');
  }
  const y = readFiniteNumber(input, 'y', `${path}.y`, 'y', issues);
  if (y !== null && (y < 0 || y > 1)) {
    addIssue(issues, 'OUT_OF_RANGE', `${path}.y`, 'y 必须在 0 到 1 之间');
  }
  const width = readFiniteNumber(input, 'width', `${path}.width`, 'width', issues);
  if (width !== null) {
    if (width <= 0) addIssue(issues, 'EMPTY_DIMENSION', `${path}.width`, 'width 必须大于 0');
    else if (width > 1) addIssue(issues, 'OUT_OF_RANGE', `${path}.width`, 'width 不能超过 1');
  }
  const height = readFiniteNumber(input, 'height', `${path}.height`, 'height', issues);
  if (height !== null) {
    if (height <= 0) addIssue(issues, 'EMPTY_DIMENSION', `${path}.height`, 'height 必须大于 0');
    else if (height > 1) addIssue(issues, 'OUT_OF_RANGE', `${path}.height`, 'height 不能超过 1');
  }
  const rotation = readFiniteNumber(input, 'rotation_deg', `${path}.rotation_deg`, 'rotation_deg', issues);
  if (rotation !== null && (rotation < -180 || rotation > 180)) {
    addIssue(issues, 'OUT_OF_RANGE', `${path}.rotation_deg`, 'rotation_deg 必须在 -180 到 180 之间');
  }

  let printWidth: number | undefined;
  let printWidthValid = true;
  if (hasField(input, 'print_width_mm')) {
    const pathMm = `${path}.print_width_mm`;
    const raw = input.print_width_mm;
    if (typeof raw !== 'number') {
      addIssue(issues, 'INVALID_TYPE', pathMm, 'print_width_mm 必须为正整数毫米');
      printWidthValid = false;
    } else if (!Number.isFinite(raw)) {
      addIssue(issues, 'NON_FINITE', pathMm, 'print_width_mm 必须为有限数字');
      printWidthValid = false;
    } else if (!Number.isInteger(raw) || raw < 1) {
      addIssue(issues, 'OUT_OF_RANGE', pathMm, 'print_width_mm 必须为正整数毫米');
      printWidthValid = false;
    } else {
      printWidth = raw;
    }
  }

  if (x === null || y === null || width === null || height === null || rotation === null || !printWidthValid) {
    return null;
  }
  const validRanges =
    x >= 0 && x <= 1 && y >= 0 && y <= 1 &&
    width > 0 && width <= 1 && height > 0 && height <= 1 &&
    rotation >= -180 && rotation <= 180;
  if (validRanges) {
    const placement: Placement = {x, y, width, height, rotation_deg: rotation};
    if (printWidth !== undefined) placement.print_width_mm = printWidth;
    const corners = placementCorners(placement);
    const minX = Math.min(...corners.map(([cx]) => cx));
    const maxX = Math.max(...corners.map(([cx]) => cx));
    const minY = Math.min(...corners.map(([, cy]) => cy));
    const maxY = Math.max(...corners.map(([, cy]) => cy));
    if (minX < -BOUNDS_EPSILON || maxX > 1 + BOUNDS_EPSILON ||
        minY < -BOUNDS_EPSILON || maxY > 1 + BOUNDS_EPSILON) {
      addIssue(issues, 'OUT_OF_BOUNDS', path,
        '可印区域旋转后的四角越界，定位框必须完整位于归一化底图 [0,1] 内');
    }
  }
  if (issues.length > start) return null;
  const placement: Placement = {x, y, width, height, rotation_deg: rotation};
  if (printWidth !== undefined) placement.print_width_mm = printWidth;
  return placement;
}

/** 校验单个 Placement，不修改输入；成功时返回独立拷贝。 */
export function validatePlacement(input: unknown, path = 'placement'): ValidationResult<Placement> {
  const issues: TemplateIssue[] = [];
  const value = validatePlacementInto(input, path, issues);
  if (value !== null && issues.length === 0) return {ok: true, value, issues};
  return {ok: false, value: null, issues};
}

function validateSlotInto(
  input: unknown,
  path: string,
  context: ParsedContext,
  issues: TemplateIssue[],
): TemplateSlotIn | null {
  const start = issues.length;
  if (!isRecord(input)) {
    addIssue(issues, 'INVALID_TYPE', path, '模板槽位必须为对象');
    return null;
  }
  rejectUnknownFields(input, SLOT_FIELDS, path, issues, 'TemplateSlotIn');

  const slotKey = readNonEmptyText(input, 'slot_key', `${path}.slot_key`, 'slot_key', issues);

  let kind: ImageKind | null = null;
  const rawKind = input.kind;
  if (!hasField(input, 'kind')) {
    addIssue(issues, 'REQUIRED', `${path}.kind`, '缺少必填字段 kind');
  } else if (typeof rawKind !== 'string') {
    addIssue(issues, 'INVALID_TYPE', `${path}.kind`, 'kind 必须为字符串');
  } else if (!KIND_SET.has(rawKind)) {
    addIssue(issues, 'INVALID_VALUE', `${path}.kind`, 'kind 必须为 main、sku 或 detail');
  } else {
    kind = rawKind as ImageKind;
  }

  let baseAssetId: string | null = null;
  const rawBaseAsset = input.base_asset_id;
  if (!hasField(input, 'base_asset_id')) {
    addIssue(issues, 'REQUIRED', `${path}.base_asset_id`, '缺少必填字段 base_asset_id');
  } else if (typeof rawBaseAsset !== 'string' || rawBaseAsset.trim() === '') {
    addIssue(issues, 'INVALID_ASSET', `${path}.base_asset_id`, 'base_asset_id 必须为有效 UUID');
  } else if (!UUID.test(rawBaseAsset)) {
    addIssue(issues, 'INVALID_ASSET', `${path}.base_asset_id`, 'base_asset_id 必须为有效 UUID');
  } else if (!context.assets.has(rawBaseAsset)) {
    addIssue(issues, 'UNKNOWN_BASE_ASSET', `${path}.base_asset_id`,
      'base_asset_id 不属于当前款式可用底图');
  } else {
    baseAssetId = rawBaseAsset;
  }

  let colorCode: string | undefined;
  const hasColor = hasField(input, 'color_code');
  if (hasColor) {
    const raw = input.color_code;
    if (typeof raw !== 'string' || raw.trim() === '') {
      addIssue(issues, 'INVALID_VALUE', `${path}.color_code`, 'color_code 必须为非空字符串');
    } else if (!context.colors.has(raw)) {
      addIssue(issues, 'UNKNOWN_COLOR', `${path}.color_code`, 'color_code 不在当前款允许颜色中');
    } else {
      colorCode = raw;
    }
  } else if (kind === 'sku') {
    addIssue(issues, 'MISSING_COLOR', `${path}.color_code`, 'SKU 槽位必须指定当前款允许的 color_code');
  }

  let sortNo: number | null = null;
  const rawSortNo = input.sort_no;
  if (!hasField(input, 'sort_no')) {
    addIssue(issues, 'REQUIRED', `${path}.sort_no`, '缺少必填字段 sort_no');
  } else if (typeof rawSortNo !== 'number') {
    addIssue(issues, 'INVALID_TYPE', `${path}.sort_no`, 'sort_no 必须为数字');
  } else if (!Number.isFinite(rawSortNo)) {
    addIssue(issues, 'NON_FINITE', `${path}.sort_no`, 'sort_no 必须为有限数字');
  } else if (!Number.isInteger(rawSortNo) || rawSortNo < 0) {
    addIssue(issues, 'OUT_OF_RANGE', `${path}.sort_no`, 'sort_no 必须为非负整数');
  } else {
    sortNo = rawSortNo;
  }

  let regions: TemplateRegionIn[] | null = null;
  const rawRegionsValue = input.regions;
  if (!hasField(input, 'regions')) {
    addIssue(issues, 'REQUIRED', `${path}.regions`, '缺少必填字段 regions');
  } else if (!Array.isArray(rawRegionsValue)) {
    addIssue(issues, 'INVALID_TYPE', `${path}.regions`, 'regions 必须为数组');
  } else {
    const rawRegions = rawRegionsValue;
    if (kind !== null && kind !== 'detail' && rawRegions.length === 0) {
      addIssue(issues, 'EMPTY_REGIONS', `${path}.regions`, '主图和 SKU 槽位必须至少声明一个可印区域');
    }
    const list: TemplateRegionIn[] = [];
    for (let index = 0; index < rawRegions.length; index += 1) {
      const regionPath = `${path}.regions[${index}]`;
      const rawRegion = rawRegions[index];
      const regionStart = issues.length;
      if (!isRecord(rawRegion)) {
        addIssue(issues, 'INVALID_TYPE', regionPath, '可印区域必须为对象');
        continue;
      }
      rejectUnknownFields(rawRegion, REGION_FIELDS, regionPath, issues, 'TemplateRegionIn');

      let side: Side | null = null;
      const rawSide = rawRegion.side;
      if (!hasField(rawRegion, 'side')) {
        addIssue(issues, 'REQUIRED', `${regionPath}.side`, '缺少必填字段 side');
      } else if (rawSide !== 'front' && rawSide !== 'back') {
        addIssue(issues, 'INVALID_VALUE', `${regionPath}.side`, 'side 必须为 front 或 back');
      } else {
        side = rawSide;
      }

      let placement: Placement | null = null;
      if (!hasField(rawRegion, 'placement')) {
        addIssue(issues, 'REQUIRED', `${regionPath}.placement`, '缺少必填字段 placement');
      } else {
        placement = validatePlacementInto(rawRegion.placement, `${regionPath}.placement`, issues);
      }

      if (issues.length === regionStart && side !== null && placement !== null) {
        if (rawRegion.part !== undefined && !validPart(rawRegion.part)) {
          addIssue(issues, 'INVALID_VALUE', `${regionPath}.part`, '部位名称应为 1 至 24 个字符');
        } else list.push({side, placement, ...(rawRegion.part ? {part: rawRegion.part} : {})});
      }
    }
    regions = list.length === rawRegions.length ? list : null;
  }

  if (issues.length > start || slotKey === null || kind === null || baseAssetId === null ||
      sortNo === null || regions === null) {
    return null;
  }
  const slot: TemplateSlotIn = {
    slot_key: slotKey,
    kind,
    base_asset_id: baseAssetId,
    sort_no: sortNo,
    regions,
  };
  if (colorCode !== undefined) slot.color_code = colorCode;
  return slot;
}

/** 校验单个 TemplateSlotIn；需要当前款允许颜色与可用底图 ID，不检查跨槽位键或整体面别覆盖。 */
export function validateTemplateSlotIn(
  input: unknown,
  context: TemplateSlotRuleContext,
  path = 'slot',
): ValidationResult<TemplateSlotIn> {
  const issues: TemplateIssue[] = [];
  const parsed = parseContext(context, false, issues);
  const value = validateSlotInto(input, path, parsed, issues);
  if (value !== null && issues.length === 0) return {ok: true, value, issues};
  return {ok: false, value: null, issues};
}

function emptySideCoverage(): SideCoverage {
  return {covered: false, slotKeys: [], colorCodes: [], regionCount: 0};
}

function emptyCoverage(requiredSides: readonly Side[]): TemplateCoverage {
  return {
    bySide: {front: emptySideCoverage(), back: emptySideCoverage()},
    requiredSides: requiredSides.slice(),
    coveredSides: [],
    missingSides: [],
  };
}

/**
 * 校验 TemplateWrite：
 * - 套系标识/名称、槽位数组、唯一 slot_key、非负整数 sort_no、main/sku/detail 类型；
 * - 底图资产 UUID 且属于当前款可用底图，颜色属于当前款允许颜色，SKU 必须显式指定颜色；
 * - 每个槽位 regions 可在同一面声明多个区域，并逐一校验 Placement（含旋转后四角越界）；
 * - detail 允许 regions 为空（无印花展示图），main/sku 至少一个可印区域；
 * - 按 side 汇总覆盖，requiredSides 中未被任何槽位可印区域覆盖的面别报告缺失，不自动补面。
 */
export function validateTemplateWrite(
  input: unknown,
  context: TemplateRuleContext,
): TemplateValidationResult {
  const issues: TemplateIssue[] = [];
  const parsed = parseContext(context, true, issues);
  const coverage = emptyCoverage(parsed.requiredSides);

  if (!isRecord(input)) {
    addIssue(issues, 'INVALID_TYPE', 'template', '模板数据必须为对象');
    return {ok: false, value: null, issues, coverage};
  }
  rejectUnknownFields(input, TEMPLATE_FIELDS, 'template', issues, 'TemplateWrite');

  const setKey = readNonEmptyText(input, 'set_key', 'set_key', 'set_key', issues);
  const name = readNonEmptyText(input, 'name', 'name', 'name', issues);

  let slots: TemplateSlotIn[] | null = null;
  const rawSlotsValue = input.slots;
  if (!hasField(input, 'slots')) {
    addIssue(issues, 'REQUIRED', 'slots', '缺少必填字段 slots');
  } else if (!Array.isArray(rawSlotsValue)) {
    addIssue(issues, 'INVALID_TYPE', 'slots', 'slots 必须为数组');
  } else if (rawSlotsValue.length === 0) {
    addIssue(issues, 'EMPTY_SLOTS', 'slots', '至少需要一个模板槽位');
  } else if (rawSlotsValue.length > 1000) {
    addIssue(issues, 'TOO_MANY_SLOTS', 'slots', '模板槽位总数不能超过 1000 个');
  } else if (rawSlotsValue.filter((item) => isRecord(item) && item.kind === 'main').length > 9) {
    addIssue(issues, 'TOO_MANY_SLOTS', 'slots', '展示模板最多选择 9 张图片');
  } else {
    const rawSlots = rawSlotsValue;
    const validated: TemplateSlotIn[] = [];
    const seenKeys = new Set<string>();
    for (let index = 0; index < rawSlots.length; index += 1) {
      const slotPath = `slots[${index}]`;
      const raw = rawSlots[index];
      const slot = validateSlotInto(raw, slotPath, parsed, issues);
      if (isRecord(raw) && typeof raw.slot_key === 'string' && raw.slot_key.trim() !== '') {
        if (seenKeys.has(raw.slot_key)) {
          addIssue(issues, 'DUPLICATE_SLOT_KEY', `${slotPath}.slot_key`,
            `槽位键 ${raw.slot_key} 在当前模板套系内重复`);
        } else {
          seenKeys.add(raw.slot_key);
        }
      }
      if (slot === null) continue;
      validated.push(slot);
      for (const region of slot.regions) {
        const sideCoverage = coverage.bySide[region.side];
        sideCoverage.covered = true;
        if (!sideCoverage.slotKeys.includes(slot.slot_key)) sideCoverage.slotKeys.push(slot.slot_key);
        if (slot.color_code !== undefined && !sideCoverage.colorCodes.includes(slot.color_code)) {
          sideCoverage.colorCodes.push(slot.color_code);
        }
        sideCoverage.regionCount += 1;
      }
    }
    if (validated.length === rawSlots.length) slots = validated;
  }

  for (const side of parsed.requiredSides) {
    if (!coverage.bySide[side].covered) {
      addIssue(issues, 'MISSING_REQUIRED_SIDE', 'coverage.missing',
        `所需面别 ${side} 未被任何槽位的可印区域覆盖`, side);
    }
  }
  coverage.coveredSides = SIDES.filter((side) => coverage.bySide[side].covered);
  coverage.missingSides = parsed.requiredSides.filter((side) => !coverage.bySide[side].covered);

  let value: TemplateWrite | null = null;
  if (issues.length === 0 && setKey !== null && name !== null && slots !== null) {
    value = {set_key: setKey, name, slots};
  }
  const ok = value !== null;
  return {ok, value, issues, coverage};
}

/** 语义别名：校验整个 TemplateWrite。 */
export const validateTemplate = validateTemplateWrite;
/** 语义别名：校验单个 TemplateSlotIn。 */
export const validateTemplateSlot = validateTemplateSlotIn;
