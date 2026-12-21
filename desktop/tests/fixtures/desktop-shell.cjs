const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const windowOptions = require('../../desktop/window-options.cjs');

// 只加载静态导航片段，不导入旧 main.cjs、业务脚本或用户配置。
app.whenReady().then(async () => {
  const win = new BrowserWindow(windowOptions('P04'));
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({action: 'deny'}));
  contents.session.webRequest.onBeforeRequest({urls: ['http://*/*', 'https://*/*']},
    (_, done) => done({cancel: true}));
  await win.loadFile(path.join(__dirname, '../../public/local/workspace-shell.html'));
  const result = await contents.executeJavaScript(`({
    node: typeof require,
    bridge: Object.keys(window.desktop || {}),
    entries: document.querySelectorAll('[data-workspace-entry]').length
  })`);
  assert.equal(result.node, 'undefined');
  assert.deepEqual(result.bridge, ['chooseFolder']);
  assert.ok(result.entries > 0);
  console.log('P04_SHELL_READY');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
