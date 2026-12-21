import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  buildSourceJob,
  SourceJobError,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_LONG_EDGE,
  MAX_SOURCE_PIXELS,
} from './source-job.ts';

const ID = {
  sourceA: '11111111-1111-4111-8111-111111111111',
  sourceB: '22222222-2222-4222-8222-222222222222',
  sourceC: '33333333-3333-4333-8333-333333333333',
  assetA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  assetB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  assetC: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  intentDirect: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  intentGenerate: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  intentPair: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
  intentOther: '99999999-9999-4999-8999-999999999999',
  batch: '12121212-1212-4212-8212-121212121212',
};

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// 合成字节只用于长度/摘要与映射核对；转换函数不做真实图片解码。
function raw(label) {
  return new TextEncoder().encode(`synthetic-image-bytes:${label}`);
}

// 测试构造器不补 partner_id 默认值：缺键、显式 undefined、显式 null 均按原样进入转换器。
function makeIntent({id, route, side = 'front', count = 0, ...extra}) {
  return {id, route, count, side, confirmed_by: '成员甲', ...extra};
}

function makeSource({
  id,
  assetId,
  bytes,
  category,
  intents,
  width = 1200,
  height = 1600,
  autoCategory = category,
  extra = {},
}) {
  return {
    id,
    revision: 3,
    name: '合成样本',
    auto_category: autoCategory,
    confidence: 88,
    batch_id: ID.batch,
    asset_id: assetId,
    channel: 'upload',
    sha256: sha256(bytes),
    width,
    height,
    size_bytes: bytes.byteLength,
    captured_at: '2026-12-21T03:00:00+08:00',
    category,
    intents,
    uploaded_by: '成员甲',
    corrected_by: '',
    ...extra,
  };
}

function expectError(fn, code) {
  let caught;
  assert.throws(fn, (error) => {
    caught = error;
    assert.ok(error instanceof SourceJobError, '应抛出 SourceJobError');
    assert.equal(error.name, 'SourceJobError');
    assert.equal(error.code, code);
    return true;
  });
  assert.equal(caught.code, code);
  return caught;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('AC01 显式选择 direct 印花意图，忽略旧自动分类并输出单张 artwork', () => {
  const bytes = raw('ac01-artwork');
  const src = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    autoCategory: 'garment',
    width: 900,
    height: 1200,
    intents: [
      makeIntent({id: ID.intentGenerate, route: 'generate', count: 6, side: 'front', partner_id: null}),
      makeIntent({id: ID.intentDirect, route: 'direct', count: 0, side: 'back', partner_id: null}),
    ],
  });
  const result = buildSourceJob({
    sources: [src],
    intentId: ID.intentDirect,
    bytesByAssetId: new Map([[ID.assetA, bytes]]),
  });

  assert.equal(result.status, 'ready');
  assert.deepEqual(Object.keys(result).sort(), ['assets', 'job', 'sources', 'status']);
  assert.deepEqual(Object.keys(result.job).sort(), ['face_mode', 'items']);
  assert.equal(result.job.face_mode, 'back');
  assert.equal(result.job.items.length, 1);

  const item = result.job.items[0];
  assert.deepEqual(Object.keys(item).sort(), ['asset_id', 'bytes', 'kind', 'side']);
  assert.equal(item.asset_id, ID.assetA);
  assert.equal(item.kind, 'artwork');
  assert.equal(item.side, 'back');
  assert.equal(item.group_key, undefined);
  assert.strictEqual(item.bytes, bytes);
  assert.equal(sha256(item.bytes), sha256(bytes));

  assert.deepEqual(result.sources, [{
    source_id: ID.sourceA,
    asset_id: ID.assetA,
    category: 'print',
    intent_id: ID.intentDirect,
    route: 'direct',
    count: 0,
    side: 'back',
    partner_id: null,
    kind: 'artwork',
  }]);
  assert.deepEqual(result.assets, [{
    asset_id: ID.assetA,
    source_id: ID.sourceA,
    intent_id: ID.intentDirect,
    sha256: sha256(bytes),
    size_bytes: bytes.byteLength,
    width: 900,
    height: 1200,
    side: 'back',
    kind: 'artwork',
  }]);
});

test('R02/R03 独立单面保留 front/back，direct+print 为 artwork，extract+garment 为 photo', () => {
  const printBytes = raw('single-print-front');
  const garmentBytes = raw('single-garment-back');

  const printSource = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: printBytes,
    category: 'print',
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  const garmentSource = makeSource({
    id: ID.sourceB,
    assetId: ID.assetB,
    bytes: garmentBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentOther, route: 'extract', side: 'back', partner_id: null})],
  });

  const printResult = buildSourceJob({
    sources: [printSource],
    intentId: ID.intentDirect,
    bytesByAssetId: new Map([[ID.assetA, printBytes]]),
  });
  assert.equal(printResult.status, 'ready');
  assert.equal(printResult.job.face_mode, 'front');
  assert.equal(printResult.job.items.length, 1);
  assert.equal(printResult.job.items[0].kind, 'artwork');
  assert.equal(printResult.job.items[0].side, 'front');
  assert.strictEqual(printResult.job.items[0].bytes, printBytes);
  assert.equal('group_key' in printResult.job.items[0], false);

  const garmentResult = buildSourceJob({
    sources: [garmentSource],
    intentId: ID.intentOther,
    bytesByAssetId: {[ID.assetB]: garmentBytes},
  });
  assert.equal(garmentResult.status, 'ready');
  assert.equal(garmentResult.job.face_mode, 'back');
  assert.equal(garmentResult.job.items.length, 1);
  assert.equal(garmentResult.job.items[0].kind, 'photo');
  assert.equal(garmentResult.job.items[0].side, 'back');
  assert.strictEqual(garmentResult.job.items[0].bytes, garmentBytes);
  assert.equal('group_key' in garmentResult.job.items[0], false);
  assert.deepEqual(garmentResult.sources.map((entry) => ({
    source_id: entry.source_id,
    asset_id: entry.asset_id,
    route: entry.route,
    count: entry.count,
    side: entry.side,
    kind: entry.kind,
  })), [{
    source_id: ID.sourceB,
    asset_id: ID.assetB,
    route: 'extract',
    count: 0,
    side: 'back',
    kind: 'photo',
  }]);
});

test('AC02 双面服装按背/正乱序及倒序输入均得到相同 pair、front/back 顺序与各自资产', () => {
  const frontBytes = raw('ac02-front-photo');
  const backBytes = raw('ac02-back-photo');

  function pairSources(first = 'back') {
    const frontSource = makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes: frontBytes,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceB})],
    });
    const backSource = makeSource({
      id: ID.sourceB,
      assetId: ID.assetB,
      bytes: backBytes,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'back', partner_id: ID.sourceA})],
    });
    return first === 'back' ? [backSource, frontSource] : [frontSource, backSource];
  }

  const bytes = new Map([[ID.assetA, frontBytes], [ID.assetB, backBytes]]);
  const fromReversed = buildSourceJob({sources: pairSources('back'), intentId: ID.intentPair, bytesByAssetId: bytes});
  const fromOrdered = buildSourceJob({sources: pairSources('front'), intentId: ID.intentPair, bytesByAssetId: bytes});

  assert.equal(fromReversed.status, 'ready');
  assert.equal(fromOrdered.status, 'ready');
  assert.deepEqual(fromReversed, fromOrdered);

  for (const result of [fromReversed, fromOrdered]) {
    assert.equal(result.job.face_mode, 'pair');
    assert.equal(result.job.items.length, 2);
    assert.deepEqual(result.job.items.map((item) => ({
      asset_id: item.asset_id,
      side: item.side,
      kind: item.kind,
      group_key: item.group_key,
    })), [
      {asset_id: ID.assetA, side: 'front', kind: 'photo', group_key: ID.intentPair},
      {asset_id: ID.assetB, side: 'back', kind: 'photo', group_key: ID.intentPair},
    ]);

    assert.strictEqual(result.job.items[0].bytes, frontBytes);
    assert.strictEqual(result.job.items[1].bytes, backBytes);
    assert.notStrictEqual(result.job.items[0].bytes, backBytes);
    assert.notStrictEqual(result.job.items[1].bytes, frontBytes);
    assert.equal(sha256(result.job.items[0].bytes), sha256(frontBytes));
    assert.equal(sha256(result.job.items[1].bytes), sha256(backBytes));

    assert.deepEqual(result.sources.map((entry) => ({
      source_id: entry.source_id,
      asset_id: entry.asset_id,
      side: entry.side,
      partner_id: entry.partner_id,
      route: entry.route,
      count: entry.count,
      kind: entry.kind,
    })), [
      {source_id: ID.sourceA, asset_id: ID.assetA, side: 'front', partner_id: ID.sourceB, route: 'extract', count: 0, kind: 'photo'},
      {source_id: ID.sourceB, asset_id: ID.assetB, side: 'back', partner_id: ID.sourceA, route: 'extract', count: 0, kind: 'photo'},
    ]);
    assert.deepEqual(result.assets.map((entry) => ({
      asset_id: entry.asset_id,
      source_id: entry.source_id,
      sha256: entry.sha256,
      side: entry.side,
      kind: entry.kind,
    })), [
      {asset_id: ID.assetA, source_id: ID.sourceA, sha256: sha256(frontBytes), side: 'front', kind: 'photo'},
      {asset_id: ID.assetB, source_id: ID.sourceB, sha256: sha256(backBytes), side: 'back', kind: 'photo'},
    ]);
  }
});

test('R03 成套印花 direct+print 输出两个 artwork 并按正背共用 group_key', () => {
  const frontBytes = raw('pair-print-front');
  const backBytes = raw('pair-print-back');
  const sources = [
    makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes: frontBytes,
      category: 'print',
      intents: [makeIntent({id: ID.intentPair, route: 'direct', side: 'front', partner_id: ID.sourceB})],
    }),
    makeSource({
      id: ID.sourceB,
      assetId: ID.assetB,
      bytes: backBytes,
      category: 'print',
      intents: [makeIntent({id: ID.intentPair, route: 'direct', side: 'back', partner_id: ID.sourceA})],
    }),
  ];
  const result = buildSourceJob({
    sources: [sources[1], sources[0]],
    intentId: ID.intentPair,
    bytesByAssetId: new Map([[ID.assetA, frontBytes], [ID.assetB, backBytes]]),
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.job.face_mode, 'pair');
  assert.deepEqual(result.job.items.map((item) => [item.asset_id, item.side, item.kind, item.group_key]), [
    [ID.assetA, 'front', 'artwork', ID.intentPair],
    [ID.assetB, 'back', 'artwork', ID.intentPair],
  ]);
});

test('AC03 缺背、伙伴来源/意图缺失或面别缺失均拒绝且不返回任务', () => {
  const frontBytes = raw('ac03-missing-back-front');
  const backBytes = raw('ac03-missing-back-back');
  const bytes = new Map([[ID.assetA, frontBytes], [ID.assetB, backBytes]]);

  const frontOnly = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: frontBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceB})],
  });

  let missingBack;
  expectError(() => {
    missingBack = buildSourceJob({sources: [frontOnly], intentId: ID.intentPair, bytesByAssetId: bytes});
  }, 'PARTNER_NOT_FOUND');
  assert.equal(missingBack, undefined);

  const partnerWithoutPairIntent = makeSource({
    id: ID.sourceB,
    assetId: ID.assetB,
    bytes: backBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentOther, route: 'extract', side: 'back', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({sources: [frontOnly, partnerWithoutPairIntent], intentId: ID.intentPair, bytesByAssetId: bytes}),
    'PARTNER_INTENT_MISSING',
  );

  const partnerMissingSide = makeSource({
    id: ID.sourceB,
    assetId: ID.assetB,
    bytes: backBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'unknown', partner_id: ID.sourceA})],
  });
  expectError(
    () => buildSourceJob({sources: [frontOnly, partnerMissingSide], intentId: ID.intentPair, bytesByAssetId: bytes}),
    'SIDE_MISSING',
  );
});

test('AC03 双正（同面）成套拒绝', () => {
  const frontBytes = raw('ac03-double-front-a');
  const otherBytes = raw('ac03-double-front-b');
  const sources = [
    makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes: frontBytes,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceB})],
    }),
    makeSource({
      id: ID.sourceB,
      assetId: ID.assetB,
      bytes: otherBytes,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceA})],
    }),
  ];
  expectError(
    () => buildSourceJob({
      sources,
      intentId: ID.intentPair,
      bytesByAssetId: new Map([[ID.assetA, frontBytes], [ID.assetB, otherBytes]]),
    }),
    'SAME_SIDE',
  );
});

test('AC03 伙伴非互指或错伙伴拒绝', () => {
  const frontBytes = raw('ac03-not-mutual-front');
  const backBytes = raw('ac03-not-mutual-back');
  const sources = [
    makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes: frontBytes,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceB})],
    }),
    makeSource({
      id: ID.sourceB,
      assetId: ID.assetB,
      bytes: backBytes,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'back', partner_id: ID.sourceC})],
    }),
  ];
  expectError(
    () => buildSourceJob({
      sources,
      intentId: ID.intentPair,
      bytesByAssetId: new Map([[ID.assetA, frontBytes], [ID.assetB, backBytes]]),
    }),
    'PARTNER_NOT_MUTUAL',
  );

  const selfPartner = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: frontBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceA})],
  });
  expectError(
    () => buildSourceJob({
      sources: [selfPartner],
      intentId: ID.intentPair,
      bytesByAssetId: new Map([[ID.assetA, frontBytes]]),
    }),
    'SAME_SOURCE',
  );
});

test('AC03 当前最终类别与历史意图路线冲突返回需复核', () => {
  const bytes = raw('ac03-category-conflict');
  const map = new Map([[ID.assetA, bytes]]);

  const directOnGarment = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({sources: [directOnGarment], intentId: ID.intentDirect, bytesByAssetId: map}),
    'NEEDS_REVIEW',
  );

  const extractOnPrint = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: [makeIntent({id: ID.intentDirect, route: 'extract', side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({sources: [extractOnPrint], intentId: ID.intentDirect, bytesByAssetId: map}),
    'NEEDS_REVIEW',
  );

  const generateOnGarment = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentGenerate, route: 'generate', count: 6, side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({sources: [generateOnGarment], intentId: ID.intentGenerate, bytesByAssetId: map}),
    'NEEDS_REVIEW',
  );
});

test('AC03 成品成套混类或混路线拒绝，非二创数量非零拒绝', () => {
  const bytesA = raw('ac03-mixed-a');
  const bytesB = raw('ac03-mixed-b');
  const map = new Map([[ID.assetA, bytesA], [ID.assetB, bytesB]]);

  const mixedCategory = [
    makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes: bytesA,
      category: 'print',
      intents: [makeIntent({id: ID.intentPair, route: 'direct', side: 'front', partner_id: ID.sourceB})],
    }),
    makeSource({
      id: ID.sourceB,
      assetId: ID.assetB,
      bytes: bytesB,
      category: 'garment',
      intents: [makeIntent({id: ID.intentPair, route: 'direct', side: 'back', partner_id: ID.sourceA})],
    }),
  ];
  expectError(
    () => buildSourceJob({sources: mixedCategory, intentId: ID.intentPair, bytesByAssetId: map}),
    'MIXED_CATEGORY',
  );

  const mixedRoute = [
    makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes: bytesA,
      category: 'print',
      intents: [makeIntent({id: ID.intentPair, route: 'direct', side: 'front', partner_id: ID.sourceB})],
    }),
    makeSource({
      id: ID.sourceB,
      assetId: ID.assetB,
      bytes: bytesB,
      category: 'print',
      intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'back', partner_id: ID.sourceA})],
    }),
  ];
  expectError(
    () => buildSourceJob({sources: mixedRoute, intentId: ID.intentPair, bytesByAssetId: map}),
    'MIXED_ROUTE',
  );

  const nonZeroCount = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: bytesA,
    category: 'print',
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', count: 2, side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({sources: [nonZeroCount], intentId: ID.intentDirect, bytesByAssetId: map}),
    'COUNT_NOT_ZERO',
  );
});

test('AC03 指定意图不存在或未显式选择时拒绝，不默认取第一条意图', () => {
  const bytes = raw('ac03-intent-missing');
  const src = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  const map = new Map([[ID.assetA, bytes]]);

  expectError(
    () => buildSourceJob({sources: [src], intentId: '00000000-0000-4000-8000-000000000000', bytesByAssetId: map}),
    'INTENT_NOT_FOUND',
  );
  expectError(
    () => buildSourceJob({sources: [src], intentId: '', bytesByAssetId: map}),
    'INTENT_REQUIRED',
  );
  expectError(
    () => buildSourceJob({sources: [src], bytesByAssetId: map}),
    'INTENT_REQUIRED',
  );
});

test('AC03 二创 generate 单独返回非本环节，跳过且无副作用', () => {
  const bytes = raw('ac03-generate');
  const sources = [makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: [
      makeIntent({id: ID.intentGenerate, route: 'generate', count: 7, side: 'front', partner_id: null}),
      makeIntent({id: ID.intentDirect, route: 'direct', count: 0, side: 'back', partner_id: null}),
    ],
  })];
  const before = structuredClone(sources);
  const emptyMap = new Map();

  const result = buildSourceJob({sources, intentId: ID.intentGenerate, bytesByAssetId: emptyMap});
  assert.deepEqual(result, {
    status: 'skipped',
    reason: 'generate_out_of_scope',
    intent_id: ID.intentGenerate,
    source_id: ID.sourceA,
    asset_id: ID.assetA,
  });
  assert.equal('job' in result, false);
  assert.equal(result.sources, undefined);
  assert.equal(result.assets, undefined);
  assert.deepEqual(sources, before);
  assert.equal(emptyMap.size, 0);
});

test('AC03/AC04 拒绝与跳过无副作用，成套后项校验失败不交付部分任务', () => {
  const frontBytes = raw('ac03-freeze-front');
  const backBytes = raw('ac03-freeze-back');
  const backSource = makeSource({
    id: ID.sourceB,
    assetId: ID.assetB,
    bytes: backBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'back', partner_id: ID.sourceA})],
    extra: {sha256: '0'.repeat(64)},
  });
  const frontSource = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: frontBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceB})],
  });
  const sources = deepFreeze([frontSource, backSource]);
  const before = structuredClone(sources);
  const bytes = new Map([[ID.assetA, frontBytes], [ID.assetB, backBytes]]);

  let output;
  expectError(() => {
    output = buildSourceJob({sources, intentId: ID.intentPair, bytesByAssetId: bytes});
  }, 'HASH_MISMATCH');
  assert.equal(output, undefined);
  assert.deepEqual(sources, before);
  assert.equal(bytes.size, 2);
  assert.strictEqual(bytes.get(ID.assetA), frontBytes);
  assert.strictEqual(bytes.get(ID.assetB), backBytes);
});

test('AC04 等于上限的 32 MiB、10000×2000 元数据允许', () => {
  const maxBytes = new Uint8Array(MAX_SOURCE_BYTES);
  maxBytes[0] = 0x89;
  maxBytes[MAX_SOURCE_BYTES - 1] = 0x42;
  const maxSource = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: maxBytes,
    category: 'print',
    width: 10000,
    height: 2000,
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  const maxResult = buildSourceJob({
    sources: [maxSource],
    intentId: ID.intentDirect,
    bytesByAssetId: new Map([[ID.assetA, maxBytes]]),
  });
  assert.equal(maxResult.status, 'ready');
  assert.strictEqual(maxResult.job.items[0].bytes, maxBytes);
  assert.equal(maxResult.assets[0].size_bytes, MAX_SOURCE_BYTES);
  assert.equal(maxResult.assets[0].sha256, sha256(maxBytes));

  const pixelsBytes = raw('ac04-exact-pixels');
  const pixelsSource = makeSource({
    id: ID.sourceB,
    assetId: ID.assetB,
    bytes: pixelsBytes,
    category: 'garment',
    width: 10000,
    height: 2000,
    intents: [makeIntent({id: ID.intentOther, route: 'extract', side: 'back', partner_id: null})],
  });
  const pixelsResult = buildSourceJob({
    sources: [pixelsSource],
    intentId: ID.intentOther,
    bytesByAssetId: new Map([[ID.assetB, pixelsBytes]]),
  });
  assert.equal(pixelsResult.status, 'ready');
  assert.equal(pixelsResult.assets[0].width, MAX_SOURCE_LONG_EDGE);
  assert.equal(pixelsResult.assets[0].width * pixelsResult.assets[0].height, MAX_SOURCE_PIXELS);
  assert.equal(pixelsResult.assets[0].width * pixelsResult.assets[0].height, 20_000_000);
  assert.equal(pixelsResult.job.items[0].kind, 'photo');
});

test('AC04 超过 32 MiB、2000 万像素或 10000 长边上限均拒绝', () => {
  const overSizeBytes = new Uint8Array(MAX_SOURCE_BYTES + 1);
  overSizeBytes[0] = 0x89;
  const overSize = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: overSizeBytes,
    category: 'print',
    width: 100,
    height: 100,
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({
      sources: [overSize],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, overSizeBytes]]),
    }),
    'SIZE_LIMIT_EXCEEDED',
  );

  const dimBytes = raw('ac04-over-dimensions');
  const overPixels = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: dimBytes,
    category: 'print',
    width: 5000,
    height: 4001,
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({
      sources: [overPixels],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, dimBytes]]),
    }),
    'PIXEL_LIMIT_EXCEEDED',
  );

  const overEdge = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: dimBytes,
    category: 'print',
    width: 10001,
    height: 100,
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
  });
  expectError(
    () => buildSourceJob({
      sources: [overEdge],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, dimBytes]]),
    }),
    'LONG_EDGE_EXCEEDED',
  );
});

test('AC04 摘要不符、长度不符、摘要格式错误均拒绝', () => {
  const bytes = raw('ac04-mismatch');
  const intent = [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})];

  const wrongHash = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: intent,
    extra: {sha256: 'f'.repeat(64)},
  });
  expectError(
    () => buildSourceJob({
      sources: [wrongHash],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'HASH_MISMATCH',
  );

  const wrongLength = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: intent,
    extra: {size_bytes: bytes.byteLength + 5},
  });
  expectError(
    () => buildSourceJob({
      sources: [wrongLength],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'SIZE_MISMATCH',
  );

  const badHashFormat = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: intent,
    extra: {sha256: 'not-a-sha256'},
  });
  expectError(
    () => buildSourceJob({
      sources: [badHashFormat],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'HASH_INVALID',
  );
});

test('AC04 声明或原图缺失、宽高大小零值与无效值均拒绝', () => {
  const bytes = raw('ac04-missing-zero');
  const intent = [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})];
  const make = (overrides = {}) => {
    const src = makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes,
      category: 'print',
      intents: intent,
      ...overrides,
    });
    return src;
  };

  expectError(
    () => buildSourceJob({
      sources: [make()],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map(),
    }),
    'ASSET_BYTES_MISSING',
  );

  for (const field of ['width', 'height', 'size_bytes', 'sha256']) {
    const missing = make();
    delete missing[field];
    expectError(
      () => buildSourceJob({
        sources: [missing],
        intentId: ID.intentDirect,
        bytesByAssetId: new Map([[ID.assetA, bytes]]),
      }),
      'METADATA_MISSING',
    );
  }

  expectError(
    () => buildSourceJob({
      sources: [make({width: 0})],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'METADATA_ZERO',
  );
  expectError(
    () => buildSourceJob({
      sources: [make({height: 0})],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'METADATA_ZERO',
  );
  expectError(
    () => buildSourceJob({
      sources: [make({extra: {size_bytes: 0}})],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'METADATA_ZERO',
  );
  expectError(
    () => buildSourceJob({
      sources: [make({width: -1})],
      intentId: ID.intentDirect,
      bytesByAssetId: new Map([[ID.assetA, bytes]]),
    }),
    'METADATA_INVALID',
  );
});

test('白名单构造 PrintJob，不透传路径、命令、模型参数或来源中的额外字节', () => {
  const bytes = raw('whitelist-real');
  const decoy = raw('whitelist-decoy');
  const src = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'print',
    intents: [makeIntent({id: ID.intentDirect, route: 'direct', side: 'front', partner_id: null})],
    extra: {
      path: 'C:/private/customer.png',
      command: 'python -m extraction',
      models: 'C:/private/model',
      threads: 8,
      output: 'C:/private/out',
      bytes: decoy,
    },
  });
  const input = {
    sources: [src],
    intentId: ID.intentDirect,
    bytesByAssetId: new Map([[ID.assetA, bytes]]),
    python: 'C:/private/python.exe',
    models: 'C:/private/model',
    output: 'C:/private/out',
    threads: 8,
    env: {SECRET: 'should-not-pass'},
  };
  const result = buildSourceJob(input);
  assert.equal(result.status, 'ready');
  const item = result.job.items[0];
  assert.strictEqual(item.bytes, bytes);
  assert.notStrictEqual(item.bytes, decoy);
  assert.deepEqual(Object.keys(result).sort(), ['assets', 'job', 'sources', 'status']);
  assert.deepEqual(Object.keys(result.job).sort(), ['face_mode', 'items']);
  assert.deepEqual(Object.keys(item).sort(), ['asset_id', 'bytes', 'kind', 'side']);
  assert.deepEqual(Object.keys(result.sources[0]).sort(), [
    'asset_id', 'category', 'count', 'intent_id', 'kind', 'partner_id', 'route', 'side', 'source_id',
  ]);
  assert.deepEqual(Object.keys(result.assets[0]).sort(), [
    'asset_id', 'height', 'intent_id', 'sha256', 'side', 'size_bytes', 'source_id', 'width', 'kind',
  ].sort());
  assert.equal(JSON.stringify({...result.job, items: result.job.items.map(({bytes: _bytes, ...rest}) => rest)}).includes('private'), false);
});

test('F01-A partner_id 缺键与显式 undefined 均拒绝，仅显式 null 可作独立单面', () => {
  const bytes = raw('f01-garment-front');
  const map = new Map([[ID.assetA, bytes]]);
  const omitted = makeIntent({id: ID.intentDirect, route: 'extract', side: 'front', count: 0});
  const explicitUndefined = makeIntent({
    id: ID.intentDirect,
    route: 'extract',
    side: 'front',
    count: 0,
    partner_id: undefined,
  });
  const explicitNull = makeIntent({
    id: ID.intentDirect,
    route: 'extract',
    side: 'front',
    count: 0,
    partner_id: null,
  });

  assert.equal(Object.hasOwn(omitted, 'partner_id'), false);
  assert.equal(Object.hasOwn(explicitUndefined, 'partner_id'), true);
  assert.equal(explicitUndefined.partner_id, undefined);
  assert.equal(Object.hasOwn(explicitNull, 'partner_id'), true);
  assert.equal(explicitNull.partner_id, null);

  for (const [label, intent] of [['缺键', omitted], ['显式 undefined', explicitUndefined]]) {
    const source = makeSource({
      id: ID.sourceA,
      assetId: ID.assetA,
      bytes,
      category: 'garment',
      intents: [intent],
    });
    let output;
    expectError(() => {
      output = buildSourceJob({sources: [source], intentId: ID.intentDirect, bytesByAssetId: map});
    }, 'PARTNER_ID_MISSING');
    assert.equal(output, undefined, label);
  }

  const invalidEmpty = makeIntent({
    id: ID.intentDirect,
    route: 'extract',
    side: 'front',
    count: 0,
    partner_id: '',
  });
  const invalidSource = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'garment',
    intents: [invalidEmpty],
  });
  expectError(
    () => buildSourceJob({sources: [invalidSource], intentId: ID.intentDirect, bytesByAssetId: map}),
    'INVALID_INTENT',
  );

  const singleSource = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes,
    category: 'garment',
    intents: [explicitNull],
  });
  const result = buildSourceJob({sources: [singleSource], intentId: ID.intentDirect, bytesByAssetId: map});
  assert.equal(result.status, 'ready');
  assert.equal(result.job.face_mode, 'front');
  assert.equal(result.job.items.length, 1);
  assert.deepEqual({
    asset_id: result.job.items[0].asset_id,
    side: result.job.items[0].side,
    kind: result.job.items[0].kind,
  }, {asset_id: ID.assetA, side: 'front', kind: 'photo'});
  assert.strictEqual(result.job.items[0].bytes, bytes);
  assert.equal(result.sources[0].source_id, ID.sourceA);
  assert.equal(result.sources[0].asset_id, ID.assetA);
  assert.equal(result.sources[0].route, 'extract');
  assert.equal(result.sources[0].side, 'front');
  assert.equal(result.sources[0].partner_id, null);
  assert.equal(result.assets[0].asset_id, ID.assetA);
  assert.equal(result.assets[0].source_id, ID.sourceA);
  assert.equal(result.assets[0].sha256, sha256(bytes));
});

test('F01-B 非空伙伴缺面仍拒绝，正常正背保留排序、分组与追溯映射', () => {
  const frontBytes = raw('f01-pair-front');
  const backBytes = raw('f01-pair-back');
  const map = new Map([[ID.assetA, frontBytes], [ID.assetB, backBytes]]);
  const frontSource = makeSource({
    id: ID.sourceA,
    assetId: ID.assetA,
    bytes: frontBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'front', partner_id: ID.sourceB})],
  });
  const backSource = makeSource({
    id: ID.sourceB,
    assetId: ID.assetB,
    bytes: backBytes,
    category: 'garment',
    intents: [makeIntent({id: ID.intentPair, route: 'extract', side: 'back', partner_id: ID.sourceA})],
  });

  let missingBack;
  expectError(() => {
    missingBack = buildSourceJob({sources: [frontSource], intentId: ID.intentPair, bytesByAssetId: map});
  }, 'PARTNER_NOT_FOUND');
  assert.equal(missingBack, undefined);

  const result = buildSourceJob({sources: [backSource, frontSource], intentId: ID.intentPair, bytesByAssetId: map});
  assert.equal(result.status, 'ready');
  assert.equal(result.job.face_mode, 'pair');
  assert.deepEqual(result.job.items.map((item) => ({
    asset_id: item.asset_id,
    side: item.side,
    kind: item.kind,
    group_key: item.group_key,
  })), [
    {asset_id: ID.assetA, side: 'front', kind: 'photo', group_key: ID.intentPair},
    {asset_id: ID.assetB, side: 'back', kind: 'photo', group_key: ID.intentPair},
  ]);
  assert.strictEqual(result.job.items[0].bytes, frontBytes);
  assert.strictEqual(result.job.items[1].bytes, backBytes);
  assert.deepEqual(result.sources.map((entry) => ({
    source_id: entry.source_id,
    asset_id: entry.asset_id,
    route: entry.route,
    count: entry.count,
    side: entry.side,
    partner_id: entry.partner_id,
    kind: entry.kind,
  })), [
    {source_id: ID.sourceA, asset_id: ID.assetA, route: 'extract', count: 0, side: 'front', partner_id: ID.sourceB, kind: 'photo'},
    {source_id: ID.sourceB, asset_id: ID.assetB, route: 'extract', count: 0, side: 'back', partner_id: ID.sourceA, kind: 'photo'},
  ]);
  assert.deepEqual(result.assets.map((entry) => ({
    asset_id: entry.asset_id,
    source_id: entry.source_id,
    intent_id: entry.intent_id,
    sha256: entry.sha256,
    side: entry.side,
    kind: entry.kind,
  })), [
    {asset_id: ID.assetA, source_id: ID.sourceA, intent_id: ID.intentPair, sha256: sha256(frontBytes), side: 'front', kind: 'photo'},
    {asset_id: ID.assetB, source_id: ID.sourceB, intent_id: ID.intentPair, sha256: sha256(backBytes), side: 'back', kind: 'photo'},
  ]);
});
