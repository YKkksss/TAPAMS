const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const PLUGIN_ID = 'ecofkipcicjifkppbgnkaghcfofmpkia';
const LOGIN_URL = 'https://erp.91miaoshou.com/';
const validKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const trim = value => typeof value === 'string' ? value.trim() : '';

function createMiaoshouBrowser({directory}) {
  const file = path.join(directory, 'miaoshou-browser.json');
  const defaultProfile = path.join(directory, 'miaoshou-chrome');
  const temuJobs = new Map();

  function read() {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return value && typeof value === 'object' && Array.isArray(value.browsers)
        ? value
        : {version: 1, browsers: [], shopBindings: {}};
    } catch {
      return {version: 1, browsers: [], shopBindings: {}};
    }
  }
  function write(value) {
    fs.mkdirSync(directory, {recursive: true});
    const temp = file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), {encoding: 'utf8', mode: 0o600});
    fs.renameSync(temp, file);
  }
  function normalize(input, previous) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请填写 Chrome 浏览器配置。');
    const key = trim(input.key) || previous?.key || `miaoshou-chrome-${Date.now()}`;
    if (!validKey(key)) throw new Error('浏览器编号无效。');
    const name = trim(input.name) || previous?.name || '妙手 Temu 采集浏览器';
    const connectionMode = input.connectionMode || previous?.connectionMode || 'dedicated';
    if (!['dedicated', 'existing'].includes(connectionMode)) throw new Error('Chrome 连接方式无效。');
    if (connectionMode === 'existing') {
      const localAppData = process.env.LOCALAPPDATA;
      if (process.platform !== 'win32' || !localAppData) throw new Error('当前 Chrome 会话连接需要 Windows 本机用户目录。');
      return {key, type: 'chrome', name, connectionMode, userDataDir: path.join(localAppData, 'Google', 'Chrome', 'User Data'),
        pluginId: PLUGIN_ID};
    }
    const debugPort = Number(input.debugPort || previous?.debugPort || 9232);
    if (!Number.isInteger(debugPort) || debugPort < 1024 || debugPort > 65535) throw new Error('Chrome 调试端口应为 1024—65535 的整数。');
    const executable = trim(input.executable) || previous?.executable || '';
    if (executable && (!path.isAbsolute(executable) || path.basename(executable).toLowerCase() !== 'chrome.exe')) {
      throw new Error('Chrome 路径必须是 chrome.exe 的完整路径。');
    }
    return {key, type: 'chrome', name, connectionMode, debugPort, executable,
      userDataDir: previous?.userDataDir || path.join(defaultProfile, key), pluginId: PLUGIN_ID};
  }
  async function portAvailable(port) {
    return new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen({host: '127.0.0.1', port}, () => server.close(() => resolve(true)));
    });
  }
  async function suggestPort() {
    for (let port = 9232; port <= 65535; port++) if (await portAvailable(port)) return {debugPort: port};
    throw new Error('没有可用的 Chrome 调试端口。');
  }
  async function endpoint(config) {
    const response = await fetch(`http://127.0.0.1:${config.debugPort}/json/version`, {signal: AbortSignal.timeout(3000)});
    if (!response.ok) throw new Error('Chrome 调试端口不可用。');
    const version = await response.json();
    if (typeof version.webSocketDebuggerUrl !== 'string') throw new Error('Chrome 未返回调试地址。');
    return {version, targets: async () => {
      const result = await fetch(`http://127.0.0.1:${config.debugPort}/json/list`, {signal: AbortSignal.timeout(3000)});
      if (!result.ok) throw new Error('无法读取 Chrome 页面列表。');
      return result.json();
    }};
  }
  async function readBrowserFlags(targets) {
    let loggedIn = null;
    let pluginInstalled = null;
    const erpTarget = targets.find(item => item.type === 'page' && /^https:\/\/erp\.91miaoshou\.com\//.test(item.url || '') && item.webSocketDebuggerUrl);
    if (erpTarget) {
      const cdp = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(erpTarget.webSocketDebuggerUrl));
      try {
        const result = await cdp.send('Runtime.evaluate', {expression: '({title:document.title,url:location.href,body:(document.body?.innerText||\"\").slice(0,4000)})', returnByValue: true});
        const body = String(result?.result?.value?.body || '');
        loggedIn = /待办事项/.test(body) && /店铺授权/.test(body) && /订单/.test(body);
      } finally { cdp.close(); }
    }
    const extensionTarget = targets.find(item => item.type === 'page' && item.url === 'chrome://extensions/' && item.webSocketDebuggerUrl);
    if (extensionTarget) {
      const cdp = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(extensionTarget.webSocketDebuggerUrl));
      try {
        const result = await cdp.send('Runtime.evaluate', {expression: `document.querySelector('extensions-manager')?.shadowRoot?.querySelector('#itemsList')?.shadowRoot?.innerHTML?.includes(${JSON.stringify(PLUGIN_ID)}) === true`, returnByValue: true});
        pluginInstalled = result?.result?.value === true;
      } catch { pluginInstalled = null; }
      finally { cdp.close(); }
    }
    return {loggedIn, pluginInstalled};
  }
  async function inspect({key} = {}) {
    const state = read();
    const config = state.browsers.find(item => item.key === key) || state.browsers[0];
    if (!config) return {state: 'not_configured', connected: false, pluginId: PLUGIN_ID, message: '尚未保存妙手浏览器。'};
    try {
      let info;
      if (config.connectionMode === 'existing') {
        const mod = await import('../workspace-support/auto-listing/scripts/lib/chrome-existing.mjs');
        info = await mod.inspectExistingChrome(config);
        if (!info.connected && info.state !== 'available') return {...info, key: config.key, name: config.name, pluginId: PLUGIN_ID};
        const connection = await mod.connectExistingChrome(config);
        const cdp = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(connection.ws));
        let targets;
        try { targets = await connection.targets(); } finally { cdp.close(); }
        const erpOpen = targets.some(item => /^https:\/\/erp\.91miaoshou\.com\//.test(item.url || ''));
        const flags = await readBrowserFlags(targets);
        return {state: info.connected ? 'available' : info.state, connected: info.connected === true, key: config.key, name: config.name,
          connectionMode: config.connectionMode, pluginId: PLUGIN_ID, pluginInstalled: flags.pluginInstalled, erpOpen,
          loggedIn: flags.loggedIn ?? (erpOpen ? null : false), message: flags.loggedIn ? '妙手工作台已登录，插件状态已核对。' : erpOpen ? '妙手页面已打开，请确认账号是否完成登录。' : '浏览器已连接，请打开妙手登录页面。', checkedAt: new Date().toISOString()};
      }
      const owner = await import('../workspace-support/auto-listing/scripts/lib/chrome-owner.mjs').then(module => module.inspectChromeOwner(config));
      if (owner !== 'owned') throw new Error(owner === 'closed' ? '独立 Chrome 尚未启动，请点击打开妙手登录。' : 'Chrome 调试端口不属于当前独立窗口。');
      const current = await endpoint(config);
      const targets = await current.targets();
      const erpOpen = targets.some(item => /^https:\/\/erp\.91miaoshou\.com\//.test(item.url || ''));
      const flags = await readBrowserFlags(targets);
      return {state: 'available', connected: true, key: config.key, name: config.name, connectionMode: config.connectionMode,
        debugPort: config.debugPort, pluginId: PLUGIN_ID, pluginInstalled: flags.pluginInstalled, erpOpen,
        loggedIn: flags.loggedIn ?? (erpOpen ? null : false), message: flags.loggedIn ? '妙手工作台已登录，插件状态已核对。' : erpOpen ? '妙手页面已打开，请确认账号是否完成登录。' : '浏览器已连接，请打开妙手登录页面。', checkedAt: new Date().toISOString()};
    } catch (error) {
      return {state: 'unavailable', connected: false, key: config.key, name: config.name, connectionMode: config.connectionMode,
        debugPort: config.debugPort, pluginId: PLUGIN_ID, pluginInstalled: null, erpOpen: false, loggedIn: false,
        message: error.message || '无法连接 Chrome，请检查浏览器和调试端口。', checkedAt: new Date().toISOString()};
    }
  }
  async function openLogin({key} = {}) {
    const state = read();
    const config = state.browsers.find(item => item.key === key) || state.browsers[0];
    if (!config) throw new Error('请先保存妙手浏览器绑定。');
    const mod = await import('../workspace-support/auto-listing/scripts/lib/chrome-cdp.mjs');
    const info = await mod.openChrome(config);
    const browser = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(info.ws));
    try {
      const result = await browser.send('Target.createTarget', {url: LOGIN_URL});
      return {opened: true, targetId: result.targetId, message: '妙手登录页面已打开，请在浏览器中完成登录。'};
    } finally { browser.close(); }
  }
  async function connectConfig(config, {ensureErp = false} = {}) {
    if (config.connectionMode === 'existing') {
      const mod = await import('../workspace-support/auto-listing/scripts/lib/chrome-existing.mjs');
      const connection = await mod.connectExistingChrome(config);
      const cdp = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(connection.ws));
      let targets = await connection.targets();
      if (ensureErp && !targets.some(item => item.type === 'page' && /^https:\/\/erp\.91miaoshou\.com\//.test(item.url || ''))) {
        await cdp.send('Target.createTarget', {url: LOGIN_URL});
        targets = await connection.targets();
      }
      return {connection, cdp, targets};
    }
    const info = await import('../workspace-support/auto-listing/scripts/lib/chrome-cdp.mjs');
    const connection = await info.openChrome(config);
    const cdp = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(connection.ws));
    let targets = await connection.targets();
    if (ensureErp && !targets.some(item => item.type === 'page' && /^https:\/\/erp\.91miaoshou\.com\//.test(item.url || ''))) {
      await cdp.send('Target.createTarget', {url: LOGIN_URL});
      targets = await connection.targets();
    }
    return {connection, cdp, targets};
  }
  function configuredBrowser(key) {
    const state = read();
    const config = state.browsers.find(item => item.key === key) || state.browsers[0];
    if (!config) throw new Error('请先保存妙手浏览器绑定。');
    return config;
  }
  async function openTemu({key, url, keyword} = {}) {
    const config = configuredBrowser(key);
    const destination = trim(url) || `https://www.temu.com/s/${encodeURIComponent(trim(keyword) || '短袖')}.html`;
    const browser = await connectConfig(config);
    try {
      const result = await browser.cdp.send('Target.createTarget', {url: destination});
      return {opened: true, targetId: result.targetId, url: destination, message: 'Temu 商品页已打开，请使用妙手插件完成采集。'};
    } finally { browser.cdp.close(); }
  }
  async function readCollectionBox({key, detailId, sourceItemId, pageNo = 1, pageSize = 50} = {}) {
    const config = configuredBrowser(key);
    const browser = await connectConfig(config, {ensureErp: true});
    const target = browser.targets.find(item => item.type === 'page' && /^https:\/\/erp\.91miaoshou\.com\//.test(item.url || '') && item.webSocketDebuggerUrl);
    if (!target) { browser.cdp.close(); throw new Error('请先在独立浏览器中打开已登录的妙手页面。'); }
    const page = await import('../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs').then(module => module.connect(target.webSocketDebuggerUrl));
    try {
      // 妙手网页当前实际使用同源内部只读接口；开放平台文档路径在网页登录上下文中会返回 HTML 页面。
      const endpoint = detailId
        ? `/api/move/common_collect_box/getEditCommonBoxDetail?detailId=${encodeURIComponent(String(detailId))}`
        : '/api/move/common_collect_box/searchDetailList';
      const size = Math.min(Math.max(Number(pageSize) || 50, 1), 500);
      const request = detailId
        ? {method: 'GET', headers: {Accept: 'application/json'}}
        : (() => {
            const params = new URLSearchParams({
              pageNo: String(Math.max(Number(pageNo) || 1, 1)),
              pageSize: String(size),
              'filter[tabPaneName]': 'noClaimed',
              'filter[skuItemNumRp]': 'eq'
            });
            if (trim(sourceItemId)) params.set('filter[sourceItemIdKeyword]', trim(sourceItemId));
            return {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'}, body: params.toString()};
          })();
      const expression = `(async()=>{const r=await fetch(${JSON.stringify(endpoint)},${JSON.stringify(request)});const text=await r.text();if(!r.ok)return {status:r.status,error:'妙手公共采集箱接口返回 HTTP '+r.status};let body;try{body=JSON.parse(text)}catch{return {status:r.status,error:'妙手页面尚未完成登录或会话已过期，请在自动打开的妙手页面中登录后重试。'}}return {status:r.status,body};})()`;
      const result = await page.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      const value = result?.result?.value;
      if (!value) throw new Error('妙手公共采集箱读取失败。');
      if (value.error) throw new Error(value.error);
      if (value.status >= 400) throw new Error('妙手公共采集箱读取失败。');
      return {readOnly:true,endpoint,request, response:value.body};
    } finally { page.close(); browser.cdp.close(); }
  }
  async function startTemuCollection({key, keyword, limit = 5} = {}) {
    const config = configuredBrowser(key);
    const text = trim(keyword);
    const requested = Number(limit);
    if (!text || text.length > 200) throw new Error('请输入 Temu 搜索关键词。');
    if (!Number.isInteger(requested) || requested < 1 || requested > 30) throw new Error('自动采集数量应为 1—30。');
    const running = [...temuJobs.values()].find(item => ['starting', 'running'].includes(item.state));
    if (running) throw new Error('已有一个 Temu 自动采集任务正在运行。');
    const id = `miaoshou-temu-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const job = {id, key: config.key, keyword: text, limit: requested, state: 'starting', total: 0, submitted: 0, skipped: 0, failed: 0, rows: [], message: '正在启动 Temu 自动采集。', createdAt: new Date().toISOString()};
    temuJobs.set(id, job);
    void (async () => {
      try {
        const {createTemuFrontBrowser} = await import('../src/temu-front-browser.mjs');
        const {runTemuPluginCollection} = await import('../src/temu-plugin-automation.mjs');
        const front = createTemuFrontBrowser({WORKBENCH_ADAPTER_ROOT: path.join(__dirname, '../workspace-support/auto-listing/scripts')});
        job.state = 'running';
        job.message = '正在读取 Temu 搜索结果。';
        const result = await runTemuPluginCollection({
          front,
          browserConfig: config,
          keyword: text,
          limit: requested,
          stopRequested: () => job.stopRequested === true,
          captchaPreflight: () => ({allowed: false, message: 'Temu 出现验证码，请在绑定浏览器中完成验证后再继续。'}),
          onProgress: value => Object.assign(job, value)
        });
        Object.assign(job, result);
      } catch (error) {
        job.state = 'failed';
        job.message = error?.message || 'Temu 自动采集失败。';
        job.finishedAt = new Date().toISOString();
      }
    })();
    return {...job};
  }
  function temuCollectionStatus({id} = {}) {
    if (id) {
      const job = temuJobs.get(String(id));
      if (!job) throw new Error('Temu 自动采集任务不存在。');
      return {...job, rows: job.rows?.map(row => ({...row})) || []};
    }
    const jobs = [...temuJobs.values()].slice(-20).reverse().map(job => ({...job, rows: job.rows?.map(row => ({...row})) || []}));
    return {jobs, active: jobs.find(job => ['starting', 'running'].includes(job.state)) || null};
  }
  function stopTemuCollection({id} = {}) {
    const job = temuJobs.get(String(id));
    if (!job) throw new Error('Temu 自动采集任务不存在。');
    if (['completed', 'failed', 'stopped'].includes(job.state)) return {...job};
    job.stopRequested = true;
    job.message = '正在停止自动采集，当前商品核对完成后停止。';
    return {...job};
  }
  return {
    async run(action, input = {}) {
      if (action === 'list') {
        const state = read();
        return {browsers: state.browsers.map(item => ({...item, userDataDir: undefined})), shopBindings: state.shopBindings || {}, pluginId: PLUGIN_ID};
      }
      if (action === 'suggestPort') return suggestPort();
      if (action === 'save') {
        const state = read();
        const previous = state.browsers.find(item => item.key === input.browser?.key);
        const browser = normalize(input.browser, previous);
        const conflict = state.browsers.find(item => item.key !== browser.key && item.connectionMode === 'dedicated' && item.debugPort === browser.debugPort);
        if (conflict) throw new Error(`端口 ${browser.debugPort} 已被 ${conflict.name} 使用。`);
        state.browsers = state.browsers.filter(item => item.key !== browser.key).concat(browser);
        if (!state.shopBindings) state.shopBindings = {};
        write(state);
        return {...browser, userDataDir: undefined};
      }
      if (action === 'bindShop') {
        const state = read();
        if (!validKey(input.browserKey) || !trim(input.shopId)) throw new Error('请选择浏览器和妙手店铺。');
        state.shopBindings = {...(state.shopBindings || {}), [input.browserKey]: {shopId: trim(input.shopId), platform: trim(input.platform), site: trim(input.site), updatedAt: new Date().toISOString()}};
        write(state);
        return state.shopBindings[input.browserKey];
      }
      if (action === 'inspect') return inspect(input);
      if (action === 'openLogin') return openLogin(input);
      if (action === 'openTemu') return openTemu(input);
      if (action === 'readCollectionBox') return readCollectionBox(input);
      if (action === 'startTemuCollection') return startTemuCollection(input);
      if (action === 'temuCollectionStatus') return temuCollectionStatus(input);
      if (action === 'stopTemuCollection') return stopTemuCollection(input);
      throw new Error('不支持的妙手浏览器操作。');
    }
  };
}

module.exports = {createMiaoshouBrowser, PLUGIN_ID};
