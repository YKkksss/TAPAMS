const {randomUUID, createHash} = require('node:crypto');
const {startRuntime} = require('./runtime.cjs');
const {uuid} = require('./executor.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

class Failure extends Error {}
const valid = value => typeof value === 'string' && value.trim() && !/[\r\n\0]/.test(value);

// 服装模板目录必须先匹配当前款号，避免把总目录中的其他款式挂到当前商品。
const CLOTHING_TEMPLATE_DIRECTORY_RULES = Object.freeze({
  FS05: ['防晒衣', '防晒', 'sun'],
  BS02: ['冰丝裤', '冰丝', '裤', 'pants'],
  DS01: ['短袖', 't恤', 't-shirt', 'tshirt', 'tee'],
  TT02: ['圆领卫衣', '圆领', 'crewneck'],
  LM03: ['连帽卫衣', '连帽', 'hoodie'],
  JRLM: ['连帽卫衣', '连帽', '加绒卫衣', '加绒', '羊羔绒', '抓绒', 'fleece'],
});

function templateDirectoryMatchesStyle(directory, styleCode) {
  const tokens = CLOTHING_TEMPLATE_DIRECTORY_RULES[String(styleCode || '').trim().toUpperCase()];
  if (!tokens) return true;
  const value = String(directory || '').trim().toLowerCase();
  return tokens.some(token => value.includes(String(token).toLowerCase()));
}
function check(ok) {
  if (!ok) throw new Failure('invalid');
}
function account(raw) {
  const {organization_id, member_id, device_id, display_name, role, permissions} = raw || {};
  check([organization_id, member_id, device_id, display_name, role].every(valid)
    && Array.isArray(permissions) && permissions.every(valid));
  return {organization_id, member_id, device_id, display_name, role, permissions};
}
const same = (a, b) => ['organization_id','member_id','device_id'].every(k => a[k] === b[k]);
// 权限集合由服务器按角色动态计算，发布新模块后可能增加权限。
// 刷新令牌只需校验会话身份和角色没有串换，权限应以服务器最新结果为准，
// 不能因为旧会话缺少新权限就把本次刷新判成无效。
const sameAccess = (a,b) => same(a,b) && a.role === b.role;

// 抠图提交会同步执行一次通用 AI 图片分析，服务端允许最长 3 分钟。
// 客户端不能继续使用默认 8 秒，否则会在分析完成前主动取消请求。
function requestTimeoutMs(path) {
  if (path === '/publication-drafts/collect-one') return 200000;
  if (path === '/publication-drafts/collect-jobs') return 20000;
  // 服务端预检会按需更新妙手字典，等待其 25 秒超时后再结束请求。
  if (path === '/publication-drafts/preflight') return 30000;
  if (path === '/collect-box-items/publish-result' || path === '/collect-box-items/confirm-absent') return 25000;
  // 等待服务端完成妙手读取及历史快照回退，不能早于服务端的 20 秒超时。
  if (path.startsWith('/miaoshou/category-') || path.startsWith('/miaoshou/tk/')) return 25000;
  if (path === '/ai/general/chat') return 125000;
  if (path === '/temu/recover') return 120000;
  if (path === '/echotik/extract-ai' || path === '/temu/extract-ai' || path === '/sources/extract-ai') return 180000;
  // 图片元数据和选品图片懒加载都允许完整等待 60 秒，避免并发加载时过早判定失败。
  if (path.startsWith('/temu/items') || path.startsWith('/assets/') || path.startsWith('/source-image-assets/')) return 60000;
  return 8000;
}

function createSession({origin, version, store, accountStore, deviceKey = randomUUID, transport = fetch, notify = () => {}, ...runtimeOptions}) {
  const url = new URL(origin);
  const local = url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname);
  const allowedRemoteOrigins = ['http://107.151.245.182:18080', 'http://191.40.41.139:18080'];
  if (url.origin !== origin || (!local && url.protocol !== 'https:' && !allowedRemoteOrigins.includes(origin))) {
    throw new Error('无效的服务地址');
  }
  let current;
  const rejected = error => ['unauthorized','invalid','input','denied'].includes(error.message);
  async function persist(session) {
    if (!session.remember || session !== current || !store?.save) return;
    try { await store.save(session.refresh, session.user); }
    catch {
      session.remember=false;
      session.saveFailed=true;
      try { store.clear?.(); } catch {}
    }
  }
  async function restore() {
    const stored=await store?.read();
    if (!stored) throw new Failure('signedOut');
    try {
      const session=tokens(await request('/sessions/refresh','POST',{refresh_token:stored.refresh}));
      check(same(session.user,stored.identity));
      session.remember=true;
      current=session;
      await persist(session);
    } catch (error) {
      if (!rejected(error)) throw error;
      try { store.clear?.(); } catch {}
      throw new Failure('expired');
    }
  }
  function clear(session) {
    session?.runtime?.stop();
    if (session === current) current = undefined;
  }
  function expire(session) {
    if (current === session) {
      clear(session);
      store?.clear();
      notify({expired:true});
    }
    throw new Failure('expired');
  }
  async function request(path, method = 'GET', body, token, options = {}) {
    const headers = {Accept:options.stream ? 'text/event-stream' : 'application/json'};
    if (options.cursor) headers['Last-Event-ID'] = options.cursor;
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (options.key) headers['Idempotency-Key'] = options.key;
    if (options.ifMatch) headers['If-Match'] = options.ifMatch;
    const signals = options.signal ? [options.signal] : [];
    if (!options.stream) signals.push(AbortSignal.timeout(requestTimeoutMs(path)));
    const started = performance.now();
    const response = await transport(origin + '/api/v1' + path, {
      method, headers, body: JSON.stringify(body), redirect:'error', signal:AbortSignal.any(signals)
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const failure = new Failure(({400:'input',401:'unauthorized',403:'denied',409:'conflict',410:'conflict',422:'integrity',429:'limited'})[response.status] || 'offline');
      failure.code = typeof payload?.code === 'string' ? payload.code : failure.message;
      failure.status = response.status;
      failure.detail = typeof payload?.message === 'string' ? payload.message : '';
      throw failure;
    }
    if (options.stream) return response;
    if (response.status === 204) return;
    const value = await response.json();
    if (path.startsWith('/device-tasks/') && value?.lease_until) {
      // 用同一响应的服务器时间换算剩余租期，扣除整次往返和 HTTP 日期的秒级误差。
      const serverTime = Date.parse(response.headers.get('date'));
      check(Number.isFinite(serverTime));
      value.localDeadline = started + (Date.parse(value.lease_until) - serverTime) - 1000;
    }
    return value;
  }

  function tokens(raw) {
    check(valid(raw?.access_token) && valid(raw.refresh_token));
    return {access:raw.access_token, refresh:raw.refresh_token, user:account(raw.account)};
  }
  async function authorized(path, method, body, options = {}) {
    const session = current;
    if (!session) throw new Failure('expired');
    const original = session.access;
    if (path === '/devices/current/heartbeat') options = {...options,key:randomUUID()};
    const send = async () => {
      if (session !== current) throw new Failure('expired');
      const value = await request(path, method, body, session.access, options);
      if (session !== current) throw new Failure('expired');
      return value;
    };
    try { return await send(); }
    catch (error) {
      if (error.message !== 'unauthorized' || path === '/publication-drafts/collect-one' || path === '/publication-drafts/collect-jobs') throw error;
    }
    try {
      // SSE、设备和文件共享一次刷新，迟到的 401 不能再次轮换。
      if (session === current && original === session.access) {
        session.refreshing ??= request('/sessions/refresh','POST',{refresh_token:session.refresh})
          .then(async raw => {
            const next = tokens(raw);
            check(sameAccess(next.user,session.user));
            Object.assign(session,next);
            await persist(session);
          }).finally(() => { session.refreshing = undefined; });
        await session.refreshing;
      }
    } catch (error) {
      if (!rejected(error)) throw error;
      expire(session);
    }
    try { return await send(); }
    catch (error) {
      if (error.message !== 'unauthorized') throw error;
      expire(session);
    }
  }

  async function profile() {
    const user = account(await authorized('/me'));
    const session = current;
    if (!session || !sameAccess(user,session.user)) expire(session);
    if (!session.runtime) {
      const runtime = startRuntime({...runtimeOptions,user,version,transport,notify,
        api(path,method,body,opts={}) {
          if (session !== current || runtime.signal.aborted) throw new Failure('expired');
          const signal = opts.signal ? AbortSignal.any([runtime.signal,opts.signal]) : runtime.signal;
          return authorized(path,method,body,{...opts,signal});
        }
      });
      session.runtime = runtime;
      session.user = user;
      try { await runtime.presence(); }
      catch (error) { runtime.stop(); session.runtime = undefined; throw error; }
      runtime.start();
    } else {
      await session.runtime.presence();
    }
    const runtime = session.runtime.state;
    return {username:user.display_name,permissions:user.permissions,label:'工作台电脑',version,saveFailed:session.saveFailed,
      state:runtime.device || 'readonly',lastSeen:runtime.lastSeen,runtime};
  }

  async function run(action, input) {
    if (action === 'rememberedUsername') {
      return accountStore?.read() || null;
    }
    if (action === 'saveRememberedUsername') {
      if (input?.remember === true) accountStore?.save(input.username);
      else accountStore?.clear();
      return null;
    }
    if (action === 'logout') {
      const session = current;
      if (session) session.remember=false;
      store?.clear();
      if (!session) return null;
      session.runtime?.stop();
      try {
        await session.refreshing;
        await authorized('/sessions/current','DELETE');
      } finally { clear(session); }
      return null;
    }
    if (action === 'login' || action === 'register') {
      if (current) throw new Failure('conflict');
      check(valid(input?.username) && valid(input?.password));
      current = tokens(await request(action === 'login' ? '/sessions' : '/accounts','POST',{
        username:input.username.trim(),password:input.password,device_key:deviceKey(),client_version:version
      }));
      current.remember = input?.remember === true;
      try {
        if (current.remember) await persist(current);
        else {
          try { store?.clear?.(); } catch {}
        }
        return await profile();
      }
      catch (error) { clear(current); throw error; }
    }
    if (action === 'connect') {
      if (!current) {
        await restore();
      }
      try { return await profile(); }
      catch (error) {
        if (rejected(error)) expire(current);
        throw error;
      }
    }
    if (!current) throw new Failure('expired');
    if (action==='source' && current.user.permissions.includes('listSources')) {
      const session=current;
      const reply=await session.runtime.source(input);
      if (session!==current || session.runtime.signal.aborted) throw new Failure('expired');
      return reply;
    }
    if (action === 'file' && ['choose','cancel','retry','download'].includes(input)) {
      if (!current.runtime.transfer(input)) throw new Failure('denied');
      return null;
    }
    if (action === 'steps' && current.user.permissions.includes('listSteps')) {
      check(typeof input === 'string' && uuid.test(input));
      const page = await authorized('/batches/' + input + '/steps?limit=100');
      check(Array.isArray(page?.items));
      const rows = page.items.map(({id,batch_id,kind,state,progress,last_error,row_version,allowed_actions}) => {
        check(batch_id === input && [id,kind,state].every(valid) && Number.isInteger(progress));
        check(Number.isSafeInteger(row_version) && row_version > 0 && Array.isArray(allowed_actions));
        return {id,kind,state,progress,error:valid(last_error) ? last_error : '',row_version,allowed_actions:allowed_actions.filter(valid)};
      });
      return {rows,more:!!page.next_cursor};
    }
    if (action === 'imageCache') {
      check(['stats','clear','limit','choose','reset','resetUnavailable'].includes(input?.action));
      try { return await current.runtime.manageCache(input.action,input.limit); }
      catch (err) {
        if (['occupied','nested','unsafe'].includes(err.message)) throw new Failure(err.message);
        if (err.code==='ENOSPC') throw new Failure('ENOSPC');
        throw err;
      }
    }
    if (action === 'assetPreview' && current.user.permissions.includes('assetDownload') && current.user.permissions.includes('assetRead')) {
      const id=typeof input==='string'?input:input?.canvas??input?.original;
      check(typeof id === 'string' && uuid.test(id));
      const session = current;
      const image = await session.runtime.assetPreview(id,typeof input!=='string',!!input?.canvas);
      if (session !== current || session.runtime.signal.aborted) throw new Failure('expired');
      return image;
    }
    if (action === 'sourceImageAsset') {
      check(['echotik','temu'].includes(input?.source) && uuid.test(input?.itemId) && Number.isSafeInteger(input?.index) && input.index >= 0 && input.index <= 100);
      const reply = await authorized('/source-image-assets/' + encodeURIComponent(input.source) + '/' + encodeURIComponent(input.itemId) + '/' + encodeURIComponent(String(input.index)));
      check(uuid.test(reply?.asset_id));
      return reply;
    }
    if (action === 'batches' && current.user.permissions.includes('listBatches')) {
      const page = await authorized('/batches?limit=20');
      check(Array.isArray(page?.items));
      return page.items.map(({id,kind,state,created_at,row_version,step_counts}) => {
        check([id,kind,state].every(valid) && Number.isFinite(Date.parse(created_at)));
        const counts = {};
        for (const key of ['total','succeeded','failed','uncertain','cancelled','pending','queued','running','waiting_human','waiting_device','waiting_external','blocked']) {
          const value = step_counts?.[key] ?? 0;
          check(Number.isSafeInteger(value) && value >= 0);
          counts[key] = value;
        }
        check(Number.isSafeInteger(row_version) && row_version > 0);
        return {id,kind,state,created_at,row_version,counts};
      });
    }
    if (action === 'taskControl') {
      check(['cancelBatch','retryStep','resumeStep'].includes(input?.op) && uuid.test(input.id) && Number.isSafeInteger(input.version) && input.version > 0);
      if (input.op === 'cancelBatch' && !current.user.permissions.includes('cancelBatch')) throw new Failure('denied');
      if (input.op !== 'cancelBatch' && !current.user.permissions.includes(input.op === 'retryStep' ? 'retryStep' : 'resumeStep')) throw new Failure('denied');
      const path = (input.op === 'cancelBatch' ? '/batches/' : '/steps/') + encodeURIComponent(input.id) + (input.op === 'cancelBatch' ? '/cancel' : '/' + (input.op === 'retryStep' ? 'retry' : 'resume'));
      return await authorized(path,'POST',{reason:typeof input.reason==='string'?input.reason:''},{key:randomUUID(),ifMatch:JSON.stringify(String(input.version))});
    }
    if (action === 'integrations' && current.user.permissions.includes('getIntegrationSettings')) {
      const items = await authorized('/integrations/config');
      check(Array.isArray(items));
      return items;
    }
    if (action === 'creativePrompts' && current.user.permissions.includes('getIntegrationSettings')) {
      const prompts = await authorized('/creative-prompts');
      check(typeof prompts?.cutout_prompt === 'string' && typeof prompts?.variation_prompt === 'string');
      return prompts;
    }
    if (action === 'saveCreativePrompts' && current.user.permissions.includes('saveIntegrationSettings')) {
      check(typeof input?.cutout_prompt === 'string' && typeof input?.variation_prompt === 'string');
      check(input.cutout_prompt.trim().length > 0 && input.variation_prompt.trim().length > 0);
      check(input.cutout_prompt.length <= 6000 && input.variation_prompt.length <= 6000);
      if(input.title_prompt!==undefined)check(typeof input.title_prompt==='string'&&input.title_prompt.trim().length>0&&input.title_prompt.length<=6000);
      return await authorized('/creative-prompts','PUT',{cutout_prompt:input.cutout_prompt,variation_prompt:input.variation_prompt,title_prompt:input.title_prompt});
    }
    if (action === 'collectionSettings' && current.user.permissions.includes('getIntegrationSettings')) {
      return await authorized('/collection-settings');
    }
    if (action === 'saveCollectionSettings' && current.user.permissions.includes('saveIntegrationSettings')) {
      check(Number.isSafeInteger(input?.echotik_retention_days) && Number.isSafeInteger(input?.temu_retention_days));
      check(input.echotik_retention_days >= 1 && input.echotik_retention_days <= 3650);
      check(input.temu_retention_days >= 1 && input.temu_retention_days <= 3650);
      return await authorized('/collection-settings','PUT',{
        echotik_retention_days:input.echotik_retention_days,
        temu_retention_days:input.temu_retention_days,
      });
    }
    if (action === 'saveIntegration' && current.user.permissions.includes('saveIntegrationSettings')) {
      check(valid(input?.provider) && input.provider.length <= 64 && input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields));
      const fields = {};
      for (const [key, value] of Object.entries(input.fields)) {
        check(valid(key) && typeof value === 'string' && value.length <= 4096);
        fields[key] = value;
      }
      return await authorized('/integrations/config/' + encodeURIComponent(input.provider), 'PUT', {fields});
    }
    if (action === 'deleteIntegration' && current.user.permissions.includes('saveIntegrationSettings')) {
      check(valid(input) && input.length <= 64);
      return await authorized('/integrations/config/' + encodeURIComponent(input), 'DELETE');
    }
    if (action === 'generalAI') {
      const params = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      check(typeof params.prompt === 'string' && params.prompt.trim().length > 0 && params.prompt.length <= 12000);
      check(params.image_data_url === undefined || (typeof params.image_data_url === 'string' && params.image_data_url.length <= 18 * 1024 * 1024));
      check(params.max_tokens === undefined || (Number.isSafeInteger(params.max_tokens) && params.max_tokens > 0 && params.max_tokens <= 4000));
      check(params.temperature === undefined || (typeof params.temperature === 'number' && params.temperature >= 0 && params.temperature <= 2));
      return await authorized('/ai/general/chat', 'POST', params, {key:randomUUID(), timeoutMs:120000});
    }
    if (action === 'echotik') {
      check(['strategies','saveStrategy','createRun','getRun','items','item','extract','link'].includes(input?.action));
      // EchoTik 的最终权限由服务端按当前会话角色校验。这里不再使用桌面进程
      // 启动时缓存的旧权限列表提前拦截，避免后端新增权限后必须重新登录才能使用。
      const params = input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {};
      if (input.action === 'strategies') return await authorized('/echotik/strategies');
      if (input.action === 'saveStrategy') return await authorized('/echotik/strategies','POST',params,{key:randomUUID()});
      if (input.action === 'createRun') return await authorized('/echotik/runs','POST',params,{key:randomUUID()});
      if (input.action === 'extract') return await authorized('/echotik/extract-ai','POST',params,{key:randomUUID()});
      if (input.action === 'link') return await authorized('/echotik/link','POST',params,{key:randomUUID()});
      if (input.action === 'getRun' || input.action === 'item') {
        check(valid(params.id));
        return await authorized('/echotik/' + (input.action === 'getRun' ? 'runs/' : 'items/') + encodeURIComponent(params.id));
      }
      return await authorized('/echotik/items?limit=' + encodeURIComponent(String(params.limit || 40)) + '&offset=' + encodeURIComponent(String(params.offset || 0)));
    }
    if (action === 'temu') {
      check(['items','item','createRun','getRun','updateRun','saveItem','recover','extract'].includes(input?.action));
      const params = input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {};
      if (input.action === 'items') return await authorized('/temu/items?limit=' + encodeURIComponent(String(params.limit || 40)) + '&offset=' + encodeURIComponent(String(params.offset || 0)));
      if (input.action === 'item') { check(valid(params.id)); return await authorized('/temu/items/' + encodeURIComponent(params.id)); }
      if (input.action === 'extract') return await authorized('/temu/extract-ai','POST',params,{key:randomUUID()});
      if (input.action === 'createRun') return await authorized('/temu/runs','POST',params,{key:randomUUID()});
      if (input.action === 'saveItem') return await authorized('/temu/items','POST',params,{key:randomUUID()});
      if (input.action === 'recover') return await authorized('/temu/recover','POST',params,{key:randomUUID(),timeoutMs:120000});
      if (input.action === 'updateRun') { check(valid(params.id)); return await authorized('/temu/runs/' + encodeURIComponent(params.id),'PATCH',params,{key:randomUUID()}); }
      check(valid(params.id)); return await authorized('/temu/runs/' + encodeURIComponent(params.id));
    }
    if (action === 'catalog') {
      check(valid(input?.action));
      const params = input?.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {};
      const op = input.action;
      if (['listStyles','getStyle','listTemplates','getTemplate'].includes(op) && !current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      if (['createStyle','copyStyle','updateStyle','saveMaterials','createTemplate','saveTemplate','archiveStyle','archiveTemplate','importTemplateAssets'].includes(op) && !current.user.permissions.includes('manageCatalog')) throw new Failure('denied');
      if (op === 'importTemplateAssets') {
        check(valid(params.style_id));
        check(params.style_code === undefined || valid(params.style_code));
        const knownAssets = new Map();
        if (Array.isArray(params.known_assets)) {
          for (const item of params.known_assets) {
            if (valid(item?.asset_id) && /^[a-f0-9]{64}$/i.test(item?.sha256)) {
              knownAssets.set(String(item.sha256).toLowerCase(), {
                asset_id:String(item.asset_id), mime_type:typeof item.mime_type==='string'?item.mime_type:'',
                size_bytes:Number.isSafeInteger(item.size_bytes)?item.size_bytes:0,
                width_px:Number.isSafeInteger(item.width_px)?item.width_px:0,
                height_px:Number.isSafeInteger(item.height_px)?item.height_px:0,
              });
            }
          }
        }
        const directory = await current.runtime.chooseTemplateDirectory();
        if (!directory) return {cancelled:true, items:[]};
        const root = path.resolve(directory);
        const files = [];
        async function walk(currentPath) {
          const entries = await fs.readdir(currentPath, {withFileTypes:true});
          for (const entry of entries) {
            const full = path.join(currentPath, entry.name);
            if (entry.isDirectory()) await walk(full);
            else if (entry.isFile()) files.push(full);
          }
        }
        await walk(root);
        files.sort((a,b) => a.localeCompare(b, 'zh-CN'));
        if (files.length === 0) throw new Failure('input');
        const items = [];
        const failures = [];
        const seen = new Set();
        const rootName = path.basename(root);
        const rootMatchesStyle = params.style_code && templateDirectoryMatchesStyle(rootName, params.style_code);
        for (const filePath of files) {
          const relative = path.relative(root, filePath).replaceAll(path.sep, '/');
          const fileName = path.basename(filePath);
          const relativeDirectory = path.dirname(relative) === '.' ? path.basename(root) : path.dirname(relative).split('/')[0];
          if (params.style_code && !rootMatchesStyle && !templateDirectoryMatchesStyle(relativeDirectory, params.style_code)) {
            failures.push({
              file_name: fileName,
              relative_path: relative,
              reason: 'product_mismatch',
              message: `目录“${relativeDirectory}”与当前商品 ${params.style_code} 不匹配，已跳过`,
            });
            continue;
          }
          if (!/\.(png|jpe?g|webp)$/i.test(fileName)) {
            failures.push({file_name:fileName, relative_path:relative, reason:'unsupported_format', message:'不支持的格式，目前支持 PNG、JPEG、WebP'});
            continue;
          }
          try {
            const bytes = await fs.readFile(filePath);
            const digest = createHash('sha256').update(bytes).digest('hex');
            if (seen.has(digest)) {
              failures.push({file_name:fileName, relative_path:relative, reason:'duplicate', message:'与本次导入中的另一张图片内容相同，已跳过重复资产'});
              continue;
            }
            seen.add(digest);
            const known = knownAssets.get(digest);
            if (known) {
              items.push({
                asset_id: known.asset_id, file_name: fileName, relative_path: relative,
                directory: path.dirname(relative) === '.' ? path.basename(root) : path.dirname(relative),
                mime_type: known.mime_type, size_bytes: known.size_bytes, width_px: known.width_px, height_px: known.height_px,
              });
              continue;
            }
            const asset = await current.runtime.uploadAssetPath(filePath, 'template');
            if (!asset?.id || asset.state !== 'ready') throw new Failure('offline');
            items.push({
              asset_id: asset.id,
              file_name: fileName,
              relative_path: relative,
              directory: path.dirname(relative) === '.' ? path.basename(root) : path.dirname(relative),
              mime_type: asset.mime_type,
              size_bytes: asset.size_bytes,
              width_px: asset.width_px,
              height_px: asset.height_px,
            });
          } catch (error) {
            const code = error?.code || error?.message || 'upload_failed';
            const messages = {
              unsupported_format:'不支持的格式，目前支持 PNG、JPEG、WebP',
              invalid_file:'文件无效或为空',
              size_limit:'文件超过 64 MiB 限制',
              integrity:'文件完整性校验失败',
              offline:'对象存储不可用或上传失败',
            };
            failures.push({file_name:fileName, relative_path:relative, reason:String(code), message:messages[code] || '图片上传失败，请重试'});
          }
        }
        return {cancelled:false, root_name:path.basename(root), items, failures};
      }
      let requestPath;
      if (op === 'listStyles') requestPath = '/styles?keyword=' + encodeURIComponent(typeof params.keyword === 'string' ? params.keyword : '') + '&include_archived=' + (params.include_archived === true ? 'true' : 'false');
      else if (op === 'createStyle') requestPath = '/styles';
      else if (op === 'copyStyle') { check(valid(params.id)); requestPath = '/styles/' + encodeURIComponent(params.id) + '/copy'; }
      else if (op === 'getStyle' || op === 'updateStyle' || op === 'saveMaterials' || op === 'archiveStyle' || op === 'listTemplates') {
        check(valid(params.id));
        requestPath = '/styles/' + encodeURIComponent(params.id)
          + (op === 'listTemplates' ? '/templates' : op === 'saveMaterials' ? '/materials' : '');
      }
      else if (op === 'createTemplate') { check(valid(params.style_id)); requestPath = '/styles/' + encodeURIComponent(params.style_id) + '/templates'; }
      else if (op === 'getTemplate' || op === 'saveTemplate' || op === 'archiveTemplate') { check(valid(params.id)); requestPath = '/templates/' + encodeURIComponent(params.id); }
      else throw new Failure('invalid');
      const method = ['createStyle','copyStyle','createTemplate'].includes(op) ? 'POST' : ['updateStyle','saveTemplate'].includes(op) ? 'PUT' : op === 'saveMaterials' ? 'PATCH' : ['archiveStyle','archiveTemplate'].includes(op) ? 'DELETE' : 'GET';
      // 路径参数只用于 URL，不能再混入严格解码的请求体；PUT 也必须携带业务字段。
      const body = ['POST','PATCH','PUT'].includes(method)
        ? op === 'createTemplate'
          ? Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'style_id'))
          : ['copyStyle','updateStyle','saveMaterials','saveTemplate'].includes(op)
            ? Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'id'))
            : params
        : undefined;
      const session=current;
      const result=await authorized(requestPath,method,body);
      if (['listTemplates','getTemplate','createTemplate','saveTemplate'].includes(op)) {
        for (const template of Array.isArray(result)?result:[result]) {
          for (const slot of template?.slots||[]) session.runtime.registerAsset(slot.base_asset_id,slot.base_asset);
        }
      }
      return result;
    }
    if (action === 'catalogFile') {
      if (!current.user.permissions.includes('manageCatalog')) throw new Failure('denied');
      if (input?.params?.multiple === true) {
        return await current.runtime.chooseUploadAssets(input?.params?.kind === 'template' ? 'template' : 'template');
      }
      const asset = valid(input?.path)
        ? await current.runtime.uploadAssetPath(input.path, input?.params?.kind === 'template' ? 'template' : 'template')
        : await current.runtime.chooseUploadAsset(input?.params?.kind === 'template' ? 'template' : 'template');
      if (!asset) return null;
      if (!asset?.id || asset.state !== 'ready') throw new Failure('offline');
      return asset;
    }
    if (action === 'shops') {
      check(['list','candidates','create','select','update','delete','restore','sync'].includes(input?.action));
      const op=input.action, params=input.params && typeof input.params==='object'&&!Array.isArray(input.params)?input.params:{};
      if (op==='list') {
        if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
        const keyword=typeof params.keyword==='string'?params.keyword:'';
        const includeRemoved=params.include_removed===true?'true':'false';
        return await authorized('/shops?keyword='+encodeURIComponent(keyword)+'&include_removed='+includeRemoved);
      }
      if (op==='candidates') {
        if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
        const platform=typeof params.platform==='string'?params.platform:'';
        const site=typeof params.site==='string'?params.site:'';
        return await authorized('/shops/candidates?platform='+encodeURIComponent(platform)+'&site='+encodeURIComponent(site));
      }
      if (!current.user.permissions.includes('manageCatalog')) throw new Failure('denied');
      let path='/shops',method='POST',body=params;
      if(op==='sync'){path='/shops/sync';method='POST';body=params;}
      else if(op==='select'){path='/shops/select';method='POST';body=params;}
      else if(op==='update'){check(valid(params.id));path+='/'+encodeURIComponent(params.id);method='PUT';body=params.body;}
      else if(op==='delete'){check(valid(params.id));path+='/'+encodeURIComponent(params.id);method='DELETE';body=undefined;}
      else if(op==='restore'){check(valid(params.id));path+='/'+encodeURIComponent(params.id)+'/restore';method='POST';body=undefined;}
      return await authorized(path,method,body);
    }
    const tkID = id => (typeof id==='string'||Number.isSafeInteger(id)) && /^[1-9]\d{0,18}$/.test(String(id)) && BigInt(id)<=9223372036854775807n
    const dictionary = path => {
      check(input?.refresh === undefined || typeof input.refresh === 'boolean');
      const query = (path.includes('?') ? '&' : '?') + 'snapshot=1&refresh=' + (input?.refresh === true ? '1' : '0');
      return authorized('/miaoshou/' + path + query);
    };
    if (action === 'miaoshouCategoryMetadata') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(typeof input?.site === 'string' && input.site.trim().toUpperCase() === 'TH' && Number.isSafeInteger(input.cid) && input.cid > 0 && Array.isArray(input.shop_ids) && input.shop_ids.length <= 100);
      const ids = input.shop_ids.map(id => { check(tkID(id)); return id; });
      const style = String(input.style_code || '').trim().toUpperCase();
      const queryStyle = ids.length && /^[A-Z0-9][A-Z0-9_.-]{0,63}$/.test(style) ? '&style_code=' + encodeURIComponent(style) : '';
      return await dictionary('category-metadata?site=TH&cid=' + input.cid + (ids.length ? '&shop_ids=' + ids.join(',') : '') + queryStyle);
    }
    if (action === 'miaoshouCategoryTree') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(typeof input?.site === 'string' && input.site.trim().toUpperCase() === 'TH');
      return await dictionary('category-tree?site=' + encodeURIComponent(input.site.trim()));
    }
    if (action === 'miaoshouTkWarehouses') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(Array.isArray(input?.shop_ids) && input.shop_ids.length > 0 && input.shop_ids.length <= 100);
      const ids = input.shop_ids.map(id => { check(tkID(id)); return id; });
      return await dictionary('tk/warehouses?shop_ids=' + ids.join(','));
    }
    if (action === 'miaoshouTkBrands') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(tkID(input?.shop_id));
      const name = typeof input.brand_name === 'string' ? input.brand_name.trim() : '';
      const token = typeof input.next_page_token === 'string' ? input.next_page_token.trim() : '';
      check(name.length <= 255 && token.length <= 255 && !/[\r\n]/.test(name + token));
      const query = 'shop_id=' + input.shop_id + (name ? '&brand_name=' + encodeURIComponent(name) : '') + (token ? '&next_page_token=' + encodeURIComponent(token) : '');
      return await dictionary('tk/brands?' + query);
    }
    if (action === 'miaoshouTkManufacturers' || action === 'miaoshouTkResponsiblePersons') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(tkID(input?.shop_id));
      const path = action === 'miaoshouTkManufacturers' ? 'tk/manufacturers' : 'tk/responsible-persons';
      return await dictionary(path + '?shop_id=' + input.shop_id);
    }
    if (action === 'miaoshouTkPriceTemplates') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(input && typeof input === 'object');
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      const site = typeof input.site === 'string' ? input.site.trim() : '';
      const siteType = typeof input.site_type === 'string' ? input.site_type.trim() : '';
      const pageNo = input.page_no === undefined ? 1 : input.page_no;
      const pageSize = input.page_size === undefined ? 20 : input.page_size;
      check(name.length <= 255 && site.length <= 40 && ['','mainland','cross_border'].includes(siteType) && !/[\r\n]/.test(name + site) && Number.isSafeInteger(pageNo) && pageNo > 0 && Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= 20);
      let query = 'page_no=' + pageNo + '&page_size=' + pageSize;
      if (name) query += '&name=' + encodeURIComponent(name);
      if (site) query += '&site=' + encodeURIComponent(site);
      if (siteType) query += '&site_type=' + encodeURIComponent(siteType);
      return await dictionary('tk/price-templates?' + query);
    }
    if (action === 'miaoshouTkSiteDefaults') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      return await dictionary('tk/site-defaults');
    }
    if (action === 'miaoshouCollectBoxDetail') {
      if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
      check(Number.isSafeInteger(input?.detail_id) && input.detail_id > 0 && Number.isSafeInteger(input?.shop_id) && input.shop_id > 0);
      return await authorized('/miaoshou/collect-box/' + input.detail_id + '/shop/' + input.shop_id);
    }
    if (action === 'publications') {
      check(['list','get','history','attempts','receipts','matrix','retry','collectBox','collectBoxList'].includes(input?.action));
      const op = input.action;
      if (op === 'list') {
        if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
        const state = typeof input.state === 'string' ? input.state : '';
        check(state.length <= 32 && !/[\r\n]/.test(state));
        const page = await authorized('/publications' + (state ? '?state=' + encodeURIComponent(state) : ''));
        check(Array.isArray(page?.items));
        return page.items;
      }
      if (op === 'get') {
        if (!current.user.permissions.includes('listCatalog') || !uuid.test(input.id)) throw new Failure('denied');
        return await authorized('/publications/' + encodeURIComponent(input.id));
      }
      if (op === 'history') {
        if (!current.user.permissions.includes('listCatalog') || !uuid.test(input.id)) throw new Failure('denied');
        return await authorized('/publications/' + encodeURIComponent(input.id) + '/history');
      }
      if (op === 'attempts') {
        if (!current.user.permissions.includes('listCatalog') || !uuid.test(input.id)) throw new Failure('denied');
        return await authorized('/publications/' + encodeURIComponent(input.id) + '/attempts');
      }
      if (op === 'receipts') {
        if (!current.user.permissions.includes('listCatalog') || !uuid.test(input.id)) throw new Failure('denied');
        return await authorized('/publication-attempts/' + encodeURIComponent(input.id) + '/receipts');
      }
      if (op === 'retry') {
        if (!current.user.permissions.includes('retryStep') || !uuid.test(input.id) || !Number.isSafeInteger(input.version) || input.version < 1) throw new Failure('denied');
        return await authorized('/publications/' + encodeURIComponent(input.id) + '/retry','POST',{version:input.version,reason:typeof input.reason==='string'?input.reason:''});
      }
      if (op === 'collectBoxList') {
        if (!current.user.permissions.includes('listCatalog')) throw new Failure('denied');
        const draftID = typeof input.draft_id === 'string' && input.draft_id ? '?draft_id=' + encodeURIComponent(input.draft_id) : '';
        const page = await authorized('/collect-box-items' + draftID);
        check(Array.isArray(page?.items));
        return page.items;
      }
      if (!current.user.permissions.includes('authorizeSubmission')) throw new Failure('denied');
      check(uuid.test(input.draft_id) && Array.isArray(input.shop_ids) && input.shop_ids.length > 0 && input.shop_ids.length <= 100);
      const ids = input.shop_ids.map(id => { check(uuid.test(id)); return id; });
      // 本期仅预检，旧版渲染页也不能直接提交妙手。
      if (op === 'collectBox') throw new Failure('denied');
      return await authorized('/publications/matrix','POST',{draft_id:input.draft_id,shop_ids:ids});
    }
    throw new Failure('denied');
  }

  // 按接收顺序处理，避免并发请求重复轮换同一刷新令牌。
  let queue = Promise.resolve();
  function call(action, input) {
    // 私有预览下载不能阻塞退出、取消或会话刷新。
    if (action==='assetPreview' || action==='sourceImageAsset' || (action==='source' && input?.action==='picture')) {
      return run(action,input).then(value=>({ok:true,value}),()=>({ok:false,error:'offline'}));
    }
    // EchoTik 采集接口是独立的短请求，不能被素材传输、缓存迁移或其他长任务占住。
    // 服务端仍会执行会话和角色权限校验。
    if (action === 'echotik') {
      return run(action,input).then(value=>({ok:true,value}),
        error => ({
          ok:false,
          error:error instanceof Failure ? error.message : 'offline',
          ...(error instanceof Failure && error.detail ? {detail:error.detail} : {}),
          ...(error instanceof Failure && error.code ? {code:error.code} : {}),
        }));
    }
    queue = queue.then(() => run(action,input)).then(value => ({ok:true,value}),
      error => {
        // 传输层只返回白名单错误码，避免把路径、URL 或底层响应泄露到渲染进程，
        // 同时让素材上传失败能够区分格式、完整性、对象存储和会话问题。
        const safeCode = error instanceof Failure
          ? error.code
          : (['integrity','unsupported_format','invalid_file','size_limit','transfer','offline','denied','expired','busy'].includes(error?.code || error?.message)
            ? (error.code || error.message)
            : 'offline');
        const detail = error instanceof Failure
          ? error.detail
          : error?.name === 'TimeoutError'
            ? '请求超时：服务器或外部平台未在规定时间内返回结果。'
            : error?.name === 'AbortError'
              ? '请求被中止：请检查服务器连接后重试。'
              : error?.message
                ? `网络请求失败：${String(error.message).slice(0, 180)}`
                : '网络请求失败：未收到服务器响应。';
        return {ok:false,error:error instanceof Failure ? error.message : (safeCode || 'offline'),
          ...(detail ? {detail} : {}),
          ...(safeCode ? {code:safeCode} : {})};
      });
    return queue;
  }
  call.close = () => clear(current);
  return call;
}
module.exports = {createSession, templateDirectoryMatchesStyle, requestTimeoutMs};
