import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {adapterRoot} from '../src/adapter-root.mjs';
import builder from '../desktop/builder.cjs';
import profile from '../desktop/profile.cjs';
import windowOptions from '../desktop/window-options.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('开发、隔离预览和构建使用同一仓内脚本目录', () => {
  const settings = profile.desktopProfile({root, packaged: false, env: {WORKBENCH_DESKTOP_DATA: 'preview'}});
  assert.equal(settings.configuration.WORKBENCH_ADAPTER_ROOT, adapterRoot);
  const [resource] = builder.extraResources;
  assert.equal(path.resolve(root, resource.from), adapterRoot);
  assert.deepEqual(resource.filter, ['lib/*.mjs', 'inspect-draft.mjs']);
  for (const name of ['lib/chrome-owner.mjs', 'lib/bit-cdp.mjs', 'inspect-draft.mjs']) {
    assert.ok(fs.statSync(path.join(adapterRoot, name)).isFile());
  }
});

test('Sharp 可生成测试 PNG，Playwright 可加载', async () => {
  const image = await sharp({create: {width: 8, height: 8, channels: 4, background: '#0000'}}).png().toBuffer();
  assert.equal((await sharp(image).metadata()).format, 'png');
  assert.equal(chromium.name(), 'chromium');
});

test('真实 Electron 隔离启动静态侧栏，不连接旧业务服务', t => {
  const prefs = windowOptions('P04').webPreferences;
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.nodeIntegration, false);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tapams-p04-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 5}));
  const env = {...process.env, TEMP: directory, TMP: directory};
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(path.join(root, 'node_modules/electron/dist/electron.exe'),
    ['--user-data-dir=' + directory, path.join(root, 'tests/fixtures/desktop-shell.cjs')],
    {env, cwd: root, timeout: 25000, encoding: 'utf8', windowsHide: true});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /P04_SHELL_READY/);
});
