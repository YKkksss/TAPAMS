/**
 * TASK-019 P06 模板槽位与可印区校验的 Node 回归。
 * 纯 TypeScript 模块由 Node 24 原生类型剥离加载；不启动服务、不写文件、无额外依赖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePlacement,
  validateTemplateSlotIn,
  validateTemplateWrite,
} from '../../renderer/catalog/templates.ts';

const ASSET = {
  model: '11111111-1111-4111-8111-111111111111',
  flat: '22222222-2222-4222-8222-222222222222',
  detail: '33333333-3333-4333-8333-333333333333',
  other: '44444444-4444-4444-8444-444444444444',
};

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function makeContext(overrides = {}) {
  return {
    allowedColorCodes: ['black', 'white', 'navy'],
    baseAssetIds: [ASSET.model, ASSET.flat, ASSET.detail],
    requiredSides: ['front', 'back'],
    ...overrides,
  };
}

function placement(overrides = {}) {
  return {x: 0.1, y: 0.1, width: 0.3, height: 0.3, rotation_deg: 0, ...overrides};
}

function region(side, overrides = {}) {
  return {side, placement: placement(overrides)};
}

function slot(overrides = {}) {
  const base = {
    slot_key: 'main-1',
    kind: 'main',
    base_asset_id: ASSET.model,
    sort_no: 0,
    regions: [
      region('front', {x: 0.2, y: 0.1, width: 0.5, height: 0.5}),
      region('back', {x: 0.1, y: 0.2, width: 0.4, height: 0.4}),
    ],
  };
  return {...base, ...overrides};
}

function template(slots, overrides = {}) {
  return {set_key: 'model', name: '模特套系', slots, ...overrides};
}

function findIssue(result, path, code) {
  const issue = result.issues.find((item) => item.path === path && (code === undefined || item.code === code));
  assert.ok(issue, `应存在定位到 ${path}${code ? ' / ' + code : ''} 的问题，实际：${JSON.stringify(result.issues)}`);
  return issue;
}

test('AC01 同商品两套模板互不串色：正背覆盖、同色多图、无印花详情与合法边界通过', () => {
  const context = makeContext();
  const templateA = template([
    slot({slot_key: 'main-1', kind: 'main', sort_no: 0}),
    slot({slot_key: 'sku-black-1', kind: 'sku', color_code: 'black', base_asset_id: ASSET.model, sort_no: 1,
      regions: [
        region('front', {x: 0.3, y: 0.3, width: 0.2, height: 0.2}),
        region('back', {x: 0.4, y: 0.4, width: 0.2, height: 0.2}),
      ]}),
    slot({slot_key: 'sku-black-2', kind: 'sku', color_code: 'black', base_asset_id: ASSET.flat, sort_no: 2,
      regions: [region('front', {x: 0.5, y: 0.5, width: 0.2, height: 0.2})]}),
    slot({slot_key: 'detail-blank', kind: 'detail', base_asset_id: ASSET.detail, sort_no: 3, regions: []}),
    slot({slot_key: 'detail-black', kind: 'detail', color_code: 'black', base_asset_id: ASSET.detail, sort_no: 4,
      regions: [region('front', {x: 0.1, y: 0.1, width: 0.8, height: 0.8})]}),
  ], {set_key: 'model', name: '模特套系'});
  const templateB = template([
    slot({slot_key: 'main-1', kind: 'main', base_asset_id: ASSET.flat, sort_no: 0,
      regions: [region('front', {x: 0.15, y: 0.15, width: 0.7, height: 0.7})]}),
    slot({slot_key: 'sku-navy', kind: 'sku', color_code: 'navy', base_asset_id: ASSET.flat, sort_no: 1,
      regions: [
        region('front', {x: 0.2, y: 0.2, width: 0.6, height: 0.6}),
        region('back', {x: 0.25, y: 0.25, width: 0.5, height: 0.5}),
      ]}),
    slot({slot_key: 'detail-blank', kind: 'detail', base_asset_id: ASSET.detail, sort_no: 2, regions: []}),
  ], {set_key: 'flat', name: '平铺套系'});

  deepFreeze(templateA);
  deepFreeze(templateB);
  deepFreeze(context);
  const snapshotA = JSON.stringify(templateA);
  const snapshotB = JSON.stringify(templateB);
  const snapshotContext = JSON.stringify(context);

  const resultA = validateTemplateWrite(templateA, context);
  const resultB = validateTemplateWrite(templateB, context);
  assert.equal(resultA.ok, true, JSON.stringify(resultA.issues));
  assert.equal(resultB.ok, true, JSON.stringify(resultB.issues));
  assert.deepEqual(resultA.issues, []);
  assert.deepEqual(resultB.issues, []);
  assert.deepEqual(resultA.value, templateA);
  assert.deepEqual(resultB.value, templateB);
  assert.notEqual(resultA.value, templateA);
  assert.notEqual(resultA.value.slots, templateA.slots);
  assert.notEqual(resultA.value.slots[0].regions[0].placement, templateA.slots[0].regions[0].placement);

  assert.deepEqual(resultA.coverage.requiredSides, ['front', 'back']);
  assert.deepEqual(resultA.coverage.missingSides, []);
  assert.deepEqual(resultA.coverage.bySide.front.slotKeys, ['main-1', 'sku-black-1', 'sku-black-2', 'detail-black']);
  assert.deepEqual(resultA.coverage.bySide.front.colorCodes, ['black']);
  assert.equal(resultA.coverage.bySide.front.regionCount, 4);
  assert.deepEqual(resultA.coverage.bySide.back.slotKeys, ['main-1', 'sku-black-1']);
  assert.deepEqual(resultA.coverage.bySide.back.colorCodes, ['black']);
  assert.equal(resultA.coverage.bySide.back.regionCount, 2);

  assert.deepEqual(resultB.coverage.requiredSides, ['front', 'back']);
  assert.deepEqual(resultB.coverage.missingSides, []);
  assert.deepEqual(resultB.coverage.bySide.front.slotKeys, ['main-1', 'sku-navy']);
  assert.deepEqual(resultB.coverage.bySide.front.colorCodes, ['navy'], '模板 B 不应混入模板 A 的 black');
  assert.deepEqual(resultB.coverage.bySide.back.slotKeys, ['sku-navy']);
  assert.deepEqual(resultB.coverage.bySide.back.colorCodes, ['navy']);
  assert.equal(resultB.coverage.bySide.front.regionCount, 2);
  assert.equal(resultB.coverage.bySide.back.regionCount, 1);

  assert.equal(JSON.stringify(templateA), snapshotA);
  assert.equal(JSON.stringify(templateB), snapshotB);
  assert.equal(JSON.stringify(context), snapshotContext);
});

test('AC01 合法边界：Placement 四角、旋转范围、print_width_mm、无印花详情与无必需面别', () => {
  const placements = [
    {x: 0, y: 0, width: 1, height: 1, rotation_deg: 0},
    {x: 0, y: 0, width: 1, height: 1, rotation_deg: 180},
    {x: 0, y: 0, width: 1, height: 1, rotation_deg: -180},
    {x: 0, y: 0, width: 1, height: 1, rotation_deg: 90},
    {x: 0.25, y: 0.25, width: 0.5, height: 0.5, rotation_deg: 45},
    {x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation_deg: -90},
    {x: 0, y: 0, width: 1, height: 0.5, rotation_deg: 0, print_width_mm: 1},
  ];
  for (const value of placements) {
    deepFreeze(value);
    const snapshot = JSON.stringify(value);
    const result = validatePlacement(value);
    assert.equal(result.ok, true, `${JSON.stringify(value)}：${JSON.stringify(result.issues)}`);
    assert.deepEqual(result.value, value);
    assert.notEqual(result.value, value);
    assert.equal(JSON.stringify(value), snapshot);
  }

  // detail 槽允许 regions 为空；显式 requiredSides 为空时不应凭空补面。
  const displayOnly = template([
    slot({slot_key: 'detail-only', kind: 'detail', base_asset_id: ASSET.detail, regions: []}),
  ], {set_key: 'display', name: '纯展示'});
  deepFreeze(displayOnly);
  const before = JSON.stringify(displayOnly);
  const noRequired = validateTemplateWrite(displayOnly, makeContext({requiredSides: []}));
  assert.equal(noRequired.ok, true, JSON.stringify(noRequired.issues));
  assert.deepEqual(noRequired.coverage.requiredSides, []);
  assert.deepEqual(noRequired.coverage.coveredSides, []);
  assert.deepEqual(noRequired.coverage.missingSides, []);
  assert.equal(JSON.stringify(displayOnly), before);
  assert.equal(displayOnly.slots[0].regions.length, 0, '不得凭空补出可印面');
  assert.equal(displayOnly.slots.length, 1, '不得凭空补出槽位');

  // 重复的 requiredSides 视为同一显式要求，不产生重复缺失。
  const repeatedRequired = validateTemplateWrite(template([slot()]), makeContext({
    requiredSides: ['front', 'front', 'back', 'back'],
  }));
  assert.equal(repeatedRequired.ok, true, JSON.stringify(repeatedRequired.issues));
  assert.deepEqual(repeatedRequired.coverage.requiredSides, ['front', 'back']);
});

test('AC02 异常边界：重复槽位键、错误底图、未知/缺失颜色、空尺寸与越界均可定位', () => {
  const context = makeContext({requiredSides: ['front']});

  const duplicate = validateTemplateWrite(template([
    slot({slot_key: 'main-1'}),
    slot({slot_key: 'main-1', sort_no: 1, regions: [region('front')]}),
  ]), context);
  assert.equal(duplicate.ok, false);
  findIssue(duplicate, 'slots[1].slot_key', 'DUPLICATE_SLOT_KEY');
  assert.equal(duplicate.value, null);

  const unknownAsset = validateTemplateWrite(template([slot({base_asset_id: ASSET.other})]), context);
  findIssue(unknownAsset, 'slots[0].base_asset_id', 'UNKNOWN_BASE_ASSET');

  const invalidAsset = validateTemplateWrite(template([slot({base_asset_id: 'not-a-uuid'})]), context);
  findIssue(invalidAsset, 'slots[0].base_asset_id', 'INVALID_ASSET');

  const unknownColor = validateTemplateWrite(template([
    slot({kind: 'sku', color_code: 'red', regions: [region('front')]}),
  ]), context);
  findIssue(unknownColor, 'slots[0].color_code', 'UNKNOWN_COLOR');

  const missingColor = validateTemplateWrite(template([
    slot({kind: 'sku', regions: [region('front')]}),
  ]), context);
  findIssue(missingColor, 'slots[0].color_code', 'MISSING_COLOR');

  const invalidKind = validateTemplateWrite(template([slot({kind: 'other'})]), context);
  findIssue(invalidKind, 'slots[0].kind', 'INVALID_VALUE');

  const badSort = validateTemplateWrite(template([slot({sort_no: -1})]), context);
  findIssue(badSort, 'slots[0].sort_no', 'OUT_OF_RANGE');
  const fractionalSort = validateTemplateWrite(template([slot({sort_no: 1.5})]), context);
  findIssue(fractionalSort, 'slots[0].sort_no', 'OUT_OF_RANGE');

  const emptyWidth = validateTemplateWrite(template([slot({
    regions: [region('front', {width: 0})],
  })]), context);
  findIssue(emptyWidth, 'slots[0].regions[0].placement.width', 'EMPTY_DIMENSION');
  const emptyHeight = validateTemplateWrite(template([slot({
    regions: [region('front', {height: -0.1})],
  })]), context);
  findIssue(emptyHeight, 'slots[0].regions[0].placement.height', 'EMPTY_DIMENSION');

  const axisOut = validateTemplateWrite(template([slot({
    regions: [region('front', {x: 0.8, y: 0.1, width: 0.3, height: 0.3})],
  })]), context);
  findIssue(axisOut, 'slots[0].regions[0].placement', 'OUT_OF_BOUNDS');
  assert.equal(axisOut.ok, false);

  const rotatedOut = validateTemplateWrite(template([slot({
    regions: [region('front', {x: 0, y: 0, width: 0.9, height: 0.9, rotation_deg: 45})],
  })]), context);
  findIssue(rotatedOut, 'slots[0].regions[0].placement', 'OUT_OF_BOUNDS');

  for (const [field, bad] of [
    ['x', -0.01], ['y', 1.01], ['width', 1.01], ['height', 1.01], ['rotation_deg', 180.01], ['rotation_deg', -180.01],
  ]) {
    const result = validateTemplateWrite(template([slot({
      regions: [region('front', {[field]: bad})],
    })]), context);
    findIssue(result, `slots[0].regions[0].placement.${field}`, 'OUT_OF_RANGE');
  }
});

test('AC02 非有限值、空区域、重复面别、缺字段/缺面与未知字段均可定位', () => {
  const context = makeContext({requiredSides: ['front']});

  for (const [field, bad] of [
    ['x', Number.NaN], ['y', Number.POSITIVE_INFINITY], ['width', Number.NaN],
    ['height', Number.POSITIVE_INFINITY], ['rotation_deg', Number.NaN],
  ]) {
    const result = validateTemplateWrite(template([slot({
      regions: [region('front', {[field]: bad})],
    })]), context);
    findIssue(result, `slots[0].regions[0].placement.${field}`, 'NON_FINITE');
  }
  const badPrintWidth = validatePlacement(placement({print_width_mm: Number.POSITIVE_INFINITY}));
  findIssue(badPrintWidth, 'placement.print_width_mm', 'NON_FINITE');
  for (const bad of [0, -1, 1.5]) {
    const result = validatePlacement(placement({print_width_mm: bad}));
    findIssue(result, 'placement.print_width_mm', 'OUT_OF_RANGE');
  }
  const stringPrintWidth = validatePlacement(placement({print_width_mm: '10'}));
  findIssue(stringPrintWidth, 'placement.print_width_mm', 'INVALID_TYPE');

  const nanSort = validateTemplateWrite(template([slot({sort_no: Number.NaN})]), context);
  findIssue(nanSort, 'slots[0].sort_no', 'NON_FINITE');

  const mainEmpty = validateTemplateWrite(template([
    slot({slot_key: 'main-empty', kind: 'main', regions: []}),
  ]), makeContext({requiredSides: []}));
  findIssue(mainEmpty, 'slots[0].regions', 'EMPTY_REGIONS');
  const skuEmpty = validateTemplateWrite(template([
    slot({slot_key: 'sku-empty', kind: 'sku', color_code: 'black', regions: []}),
  ]), makeContext({requiredSides: []}));
  findIssue(skuEmpty, 'slots[0].regions', 'EMPTY_REGIONS');

  const duplicateSide = validateTemplateWrite(template([
    slot({regions: [region('front'), region('front', {x: 0.2, y: 0.2, width: 0.2, height: 0.2})]}),
  ]), makeContext({requiredSides: ['front']}));
  const dup = findIssue(duplicateSide, 'slots[0].regions[1].side', 'DUPLICATE_REGION_SIDE');
  assert.equal(dup.side, 'front');

  // 缺要求面别：不报成功、不补面、保留缺失汇总；输入保持不变。
  const frontOnly = template([
    slot({slot_key: 'front-only', regions: [region('front')]}),
  ]);
  deepFreeze(frontOnly);
  const snapshot = JSON.stringify(frontOnly);
  const missing = validateTemplateWrite(frontOnly, makeContext({requiredSides: ['front', 'back']}));
  assert.equal(missing.ok, false);
  assert.equal(missing.value, null);
  assert.deepEqual(missing.coverage.missingSides, ['back']);
  assert.deepEqual(missing.coverage.coveredSides, ['front']);
  const missingIssue = findIssue(missing, 'coverage.missing', 'MISSING_REQUIRED_SIDE');
  assert.equal(missingIssue.side, 'back');
  assert.match(missingIssue.message, /back/);
  assert.equal(JSON.stringify(frontOnly), snapshot);
  assert.equal(frontOnly.slots.length, 1);
  assert.equal(frontOnly.slots[0].regions.length, 1);

  // 无印花详情不提供任何覆盖；requiredSides 非空时仍报告缺失，不伪造面别。
  const detailOnly = validateTemplateWrite(template([
    slot({slot_key: 'detail-only', kind: 'detail', regions: []}),
  ]), makeContext({requiredSides: ['front', 'back']}));
  assert.equal(detailOnly.ok, false);
  assert.deepEqual(detailOnly.coverage.missingSides, ['front', 'back']);
  assert.equal(detailOnly.issues.filter((item) => item.code === 'MISSING_REQUIRED_SIDE').length, 2);

  const missingFields = validateTemplateWrite({set_key: '  ', name: '', slots: []}, context);
  findIssue(missingFields, 'set_key', 'INVALID_VALUE');
  findIssue(missingFields, 'name', 'INVALID_VALUE');
  findIssue(missingFields, 'slots', 'EMPTY_SLOTS');

  const missingPlacement = validatePlacement({x: 0.1, y: 0.1, width: 0.2, height: 0.2});
  findIssue(missingPlacement, 'placement.rotation_deg', 'REQUIRED');

  const missingRegionSide = validateTemplateWrite(template([
    slot({regions: [{placement: placement()}]}),
  ]), context);
  findIssue(missingRegionSide, 'slots[0].regions[0].side', 'REQUIRED');

  const badRegionSide = validateTemplateWrite(template([
    slot({regions: [{side: 'left', placement: placement()}]}),
  ]), context);
  findIssue(badRegionSide, 'slots[0].regions[0].side', 'INVALID_VALUE');

  const unknownFields = validateTemplateWrite({
    ...template([slot()]), extra: true,
  }, context);
  findIssue(unknownFields, 'template.extra', 'UNKNOWN_FIELD');
  const slotExtra = validateTemplateWrite(template([slot({extra: 1})]), context);
  findIssue(slotExtra, 'slots[0].extra', 'UNKNOWN_FIELD');
  const regionExtra = validateTemplateWrite(template([
    slot({regions: [{...region('front'), extra: 1}]}),
  ]), context);
  findIssue(regionExtra, 'slots[0].regions[0].extra', 'UNKNOWN_FIELD');
  const placementExtra = validateTemplateWrite(template([
    slot({regions: [{side: 'front', placement: placement({extra: 1})}]}),
  ]), context);
  findIssue(placementExtra, 'slots[0].regions[0].placement.extra', 'UNKNOWN_FIELD');

  const badContext = validateTemplateWrite(template([slot()]), {
    allowedColorCodes: ['black', ''],
    baseAssetIds: [''],
    requiredSides: ['left'],
  });
  findIssue(badContext, 'context.allowedColorCodes[1]', 'INVALID_VALUE');
  findIssue(badContext, 'context.baseAssetIds[0]', 'INVALID_ASSET');
  findIssue(badContext, 'context.requiredSides[0]', 'INVALID_VALUE');
});

test('AC02 独立校验入口与未传 requiredSides 的槽位上下文', () => {
  const context = {allowedColorCodes: ['black', 'white'], baseAssetIds: [ASSET.model, ASSET.flat]};
  const good = slot({slot_key: 'sku-black', kind: 'sku', color_code: 'black', base_asset_id: ASSET.model});
  deepFreeze(good);
  deepFreeze(context);
  const result = validateTemplateSlotIn(good, context);
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.deepEqual(result.value, good);
  assert.notEqual(result.value, good);
  assert.notEqual(result.value.regions[0], good.regions[0]);

  const unknownAsset = validateTemplateSlotIn(slot({base_asset_id: ASSET.other}), context);
  assert.equal(unknownAsset.ok, false);
  assert.equal(unknownAsset.value, null);
  findIssue(unknownAsset, 'slot.base_asset_id', 'UNKNOWN_BASE_ASSET');

  const customPath = validateTemplateSlotIn(slot({kind: 'sku', color_code: 'red'}), context, 'slots[2]');
  findIssue(customPath, 'slots[2].color_code', 'UNKNOWN_COLOR');

  const badPlacement = validatePlacement({...placement(), width: 0}, 'custom.placement');
  findIssue(badPlacement, 'custom.placement.width', 'EMPTY_DIMENSION');
  assert.equal(badPlacement.value, null);
});

test('AC03 无越界、无依赖、纯函数无副作用：输入不变且返回独立结果', () => {
  const input = template([
    slot({slot_key: 'main-1', sort_no: 0}),
    slot({slot_key: 'sku-black', kind: 'sku', color_code: 'black', sort_no: 1, base_asset_id: ASSET.flat}),
    slot({slot_key: 'detail-empty', kind: 'detail', sort_no: 2, regions: []}),
  ]);
  const context = makeContext({allowedColorCodes: ['black'], requiredSides: ['front', 'back']});
  deepFreeze(input);
  deepFreeze(context);
  const inputSnapshot = JSON.stringify(input);
  const contextSnapshot = JSON.stringify(context);

  const first = validateTemplateWrite(input, context);
  const second = validateTemplateWrite(input, context);
  assert.equal(first.ok, true, JSON.stringify(first.issues));
  assert.deepEqual(first, second);
  assert.deepEqual(first.value, input);
  assert.notEqual(first.value, input);
  assert.notEqual(first.value.slots[0], input.slots[0]);
  assert.notEqual(first.value.slots[0].regions[0], input.slots[0].regions[0]);
  assert.notEqual(first.value.slots[0].regions[0].placement, input.slots[0].regions[0].placement);

  // 修改返回值副本不得影响再次调用或原输入。
  first.value.slots[0].slot_key = 'changed';
  first.value.slots[0].regions[0].placement.x = 0.9;
  assert.equal(JSON.stringify(input), inputSnapshot);
  assert.equal(JSON.stringify(context), contextSnapshot);
  const third = validateTemplateWrite(input, context);
  assert.equal(third.ok, true);
  assert.deepEqual(third.value, input);
  assert.equal(third.value.slots[0].slot_key, 'main-1');
  assert.equal(third.value.slots[0].regions[0].placement.x, 0.2);

  // 异常输入同样不修改原对象。
  const invalidInput = {...structuredClone(input), extra: 'x'};
  deepFreeze(invalidInput);
  const invalidSnapshot = JSON.stringify(invalidInput);
  const invalid = validateTemplateWrite(invalidInput, context);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.value, null);
  assert.equal(JSON.stringify(invalidInput), invalidSnapshot);
  assert.equal(JSON.stringify(context), contextSnapshot);
});
