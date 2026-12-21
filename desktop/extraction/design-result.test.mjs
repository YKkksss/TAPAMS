/**
 * TASK-013/TASK-016 纯数据转换测试：只使用合成 PNG 与本人独占临时目录 TAPAMS-016-*。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {buildSourceJob} from './source-job.ts';
import {
  buildDesignVersionRequest,
  collectDesignFaces,
  DesignPayloadError,
  summarizeSourceResult,
  validateDesignVersion,
} from './design-result.ts';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function source({id, assetId, bytes, category, intent}) {
  return {
    id,
    asset_id: assetId,
    category,
    width: 8,
    height: 8,
    size_bytes: bytes.byteLength,
    sha256: sha256(bytes),
    intents: [intent],
  };
}

async function transparentPng(color) {
  return sharp({create: {width: 8, height: 8, channels: 4, background: color}}).png().toBuffer();
}

function faceEntry({index, side, sourceId, assetId, intentId, directory, print}) {
  return {
    index,
    group_key: intentId,
    intent_id: intentId,
    source_id: sourceId,
    asset_id: assetId,
    category: 'print',
    route: 'direct',
    kind: 'artwork',
    side,
    status: 'selected',
    reasons: [],
    directory,
    crop: [0, 0, 8, 8],
    source_placement: side === 'front' ? {x: 0.1, y: 0.2, width: 0.3, height: 0.4, rotation_deg: 0} : null,
    issues: [],
    print,
  };
}

test('summarizeSourceResult 区分跳过、候选、复核与失败，并过滤非白名单原因', () => {
  assert.deepEqual(summarizeSourceResult({status: 'skipped', reason: 'generate_out_of_scope'}), {
    status: 'skipped', reasons: ['generate_out_of_scope']
  });
  assert.deepEqual(summarizeSourceResult({
    status: 'candidate', complete: true, groups: [{status: 'candidate', complete: true}], entries: []
  }), {status: 'candidate', reasons: []});
  assert.deepEqual(summarizeSourceResult({
    status: 'review', complete: false,
    groups: [{status: 'review', complete: false, reasons: ['missing_face', '/tmp/secret.png'], issues: []}],
    entries: [{status: 'selected', reasons: [], issues: ['blur']}],
    excluded: [{reason: 'C:\\secret.png'}]
  }), {status: 'review', reasons: ['missing_face', 'blur']});
  assert.deepEqual(summarizeSourceResult({
    status: 'failed', complete: false,
    groups: [{status: 'failed', complete: false, reasons: ['no_candidate'], issues: []}],
    entries: [{status: 'not_selected', reasons: ['no_print'], issues: []}]
  }), {status: 'failed', reasons: ['no_candidate', 'no_print']});
  assert.throws(() => summarizeSourceResult({status: 'candidate', complete: false}), DesignPayloadError);
});

test('collect 与 build 只接收完整候选、按正背序回传并保留允许的质量字段', async t => {
  const root = await mkdtemp(join(tmpdir(), 'TAPAMS-016-'));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 4}));
  const frontBytes = await transparentPng({r: 220, g: 75, b: 110, alpha: 0.8});
  const backBytes = await transparentPng({r: 40, g: 200, b: 90, alpha: 0.6});
  const ids = {
    sourceFront: randomUUID(), sourceBack: randomUUID(),
    assetFront: randomUUID(), assetBack: randomUUID(),
    intent: randomUUID(),
  };
  const frontIntent = {id: ids.intent, route: 'direct', count: 0, side: 'front', partner_id: ids.sourceBack};
  const backIntent = {id: ids.intent, route: 'direct', count: 0, side: 'back', partner_id: ids.sourceFront};
  const sourceJob = buildSourceJob({
    sources: [
      source({id: ids.sourceFront, assetId: ids.assetFront, bytes: frontBytes, category: 'print', intent: frontIntent}),
      source({id: ids.sourceBack, assetId: ids.assetBack, bytes: backBytes, category: 'print', intent: backIntent}),
    ],
    intentId: ids.intent,
    bytesByAssetId: new Map([[ids.assetFront, frontBytes], [ids.assetBack, backBytes]]),
  });
  assert.equal(sourceJob.status, 'ready');
  await mkdir(join(root, '01-front'));
  await mkdir(join(root, '02-back'));
  const frontPath = join(root, '01-front', 'print.png');
  const backPath = join(root, '02-back', 'print.png');
  await writeFile(frontPath, frontBytes);
  await writeFile(backPath, backBytes);
  const result = {
    status: 'candidate', complete: true, intent_id: ids.intent,
    groups: [{status: 'candidate', complete: true, reasons: [], issues: []}],
    entries: [
      faceEntry({index: 0, side: 'front', sourceId: ids.sourceFront, assetId: ids.assetFront,
        intentId: ids.intent, directory: '01-front',
        print: {path: frontPath, directory: '01-front', relative_path: '01-front/print.png',
          sha256: sha256(frontBytes), bytes: frontBytes.byteLength, width: 8, height: 8}}),
      faceEntry({index: 1, side: 'back', sourceId: ids.sourceBack, assetId: ids.assetBack,
        intentId: ids.intent, directory: '02-back',
        print: {path: backPath, directory: '02-back', relative_path: '02-back/print.png',
          sha256: sha256(backBytes), bytes: backBytes.byteLength, width: 8, height: 8}}),
    ],
    excluded: [], issues: [],
  };

  const faces = await collectDesignFaces(sourceJob, result);
  assert.deepEqual(faces.map(face => face.side), ['front', 'back']);
  assert.deepEqual(faces.map(face => face.reference_asset_id), [ids.assetFront, ids.assetBack]);
  assert.equal(faces[0].quality.source_placement.x, 0.1);
  assert.equal(faces[1].quality.source_placement, undefined);
  assert.deepEqual(faces[0].quality.crop, [0, 0, 8, 8]);
  assert.ok(faces.every(face => face.sha256 === sha256(face.bytes)));

  const assetIds = {front: randomUUID(), back: randomUUID()};
  const body = buildDesignVersionRequest({sourceJob, sourceResult: result, assetIdsBySide: assetIds});
  assert.equal(body.source_id, ids.sourceFront, '成套版本 source_id 必须为正面主来源');
  assert.equal(body.intent_id, ids.intent);
  assert.equal(body.face_mode, 'pair');
  assert.deepEqual(body.faces.map(face => face.side), ['front', 'back']);
  assert.deepEqual(body.faces.map(face => face.asset_id), [assetIds.front, assetIds.back]);
  assert.deepEqual(body.faces.map(face => face.reference_asset_id), [ids.assetFront, ids.assetBack]);
  assert.deepEqual(Object.keys(body).sort(), ['face_mode', 'faces', 'intent_id', 'source_id']);
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /print\.png|TAPAMS-016|01-front|02-back/);
  assert.throws(() => buildDesignVersionRequest({
    sourceJob, sourceResult: result, assetIdsBySide: {front: assetIds.front},
  }), error => error instanceof DesignPayloadError && error.code === 'INVALID_RESULT');

  const version = {
    id: randomUUID(), design_id: randomUUID(), source_id: body.source_id, intent_id: body.intent_id,
    version_no: 1, state: 'draft', face_mode: body.face_mode,
    faces: body.faces.map(face => ({...face, quality: structuredClone(face.quality)})),
    row_version: 1, origin: 'extracted', created_at: '2026-12-21T15:30:00+08:00', created_by: 'member-1',
  };
  const expected = {intentId: body.intent_id, sourceId: body.source_id, body};
  assert.equal(validateDesignVersion(version, expected), version);
  const replayExpected = {
    intentId: body.intent_id, sourceId: body.source_id, faceMode: body.face_mode,
    faces: body.faces.map(({side, reference_asset_id}) => ({side, reference_asset_id}))
  };
  assert.equal(validateDesignVersion(version, replayExpected), version);
  for (const mutate of [
    value => { value.faces.pop(); },
    value => { value.faces.reverse(); },
    value => { value.faces[1].reference_asset_id = randomUUID(); },
    value => { value.face_mode = 'front'; },
  ]) {
    const changed = structuredClone(version);
    mutate(changed);
    assert.throws(() => validateDesignVersion(changed, replayExpected),
      error => error instanceof DesignPayloadError && error.code === 'MISMATCH');
  }
  assert.deepEqual(validateDesignVersion({...version, intent_id: undefined, origin: undefined}), {
    ...version, intent_id: undefined, origin: undefined
  }, '旧记录可缺省追踪字段');
  for (const mutate of [
    value => { value.source_id = randomUUID(); },
    value => { value.intent_id = randomUUID(); },
    value => { value.faces[0].asset_id = randomUUID(); },
    value => { value.faces[0].reference_asset_id = randomUUID(); },
    value => { value.faces[0].quality.issues = ['changed']; },
    value => { value.faces[0].quality.crop = [1, 1, 2, 2]; },
    value => { value.faces.reverse(); },
  ]) {
    const changed = structuredClone(version);
    mutate(changed);
    assert.throws(() => validateDesignVersion(changed, expected),
      error => error instanceof DesignPayloadError && error.code === 'MISMATCH');
  }
  assert.throws(() => validateDesignVersion({...version, faces: []}, undefined),
    error => error instanceof DesignPayloadError && error.code === 'INVALID_VERSION');
});
