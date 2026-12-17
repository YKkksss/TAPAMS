import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Read the existing edit tab only. No navigation, form input, save, or publish.
const root = new URL('../', import.meta.url);
const config = await readFile(new URL('config/test-draft.json', root), 'utf8').then(JSON.parse).catch(()=>null);
const outputDir = new URL('outputs/', root);
const outputFile = new URL('draft-inspection.json', outputDir);

function assertLocal(url) {
  const parsed = new URL(url);
  if (!['http:', 'ws:'].includes(parsed.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw new Error('仅允许连接本机比特接口。');
  }
  return parsed;
}

async function localRequest(url, options = {}) {
  assertLocal(url);
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(25000) });
  if (!response.ok) throw new Error(`本地接口 HTTP ${response.status}`);
  return response.json();
}

async function bit(path, body = {}) {
  const result = await localRequest(`${config.localApi}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (result.success !== true) throw new Error(`比特接口 ${path} 未成功；未执行后续操作。`);
  return result.data;
}

export function readPage(expected) {
  const locationUrl = new URL(location.href);
  // CDP 将此函数序列化后在页面中执行。无参数调用只读取母稿的附加字段，复用同一套规格控件解析。
  const pageMatches = !expected ? ['/web/popTemu/edit','/web/popTemu/quoteEdit'].includes(locationUrl.pathname) : expected.isNew === true
    ? (locationUrl.pathname === '/web/popTemu/add' && !locationUrl.searchParams.has('id'))
      || (locationUrl.pathname === '/web/popTemu/quoteEdit' && /^\d{6,30}$/.test(expected.quoteSourceId || '') && locationUrl.searchParams.get('id') === expected.quoteSourceId)
    : locationUrl.pathname === '/web/popTemu/edit' && locationUrl.searchParams.get('id') === expected.draftId;
  if (!['www.dianxiaomi.com', 'dianxiaomi.com'].includes(locationUrl.hostname)
    || !pageMatches) {
    throw new Error('草稿页面已变化，停止读取。');
  }
  const visible = el => el.getClientRects().length > 0;
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  const variants = [...document.querySelectorAll('.theme-value-add')].filter(add=>visible(add.parentElement.parentElement)).map(add => {
    const group = add.parentElement.parentElement;
    return {
      kind: clean(group.querySelector('.ant-select-selection-item')?.textContent),
      values: [...group.querySelectorAll('.theme-value-text')].filter(visible).map(el => clean(el.textContent))
    };
  }).filter(v=>v.kind||v.values.length);
  if (!expected) return {
    account:clean(document.querySelector('.btn-user .user-name')?.textContent),variants,
    warehouses:[...document.querySelectorAll('.in-selector.ant-select-multiple.ant-select-allow-clear .ant-select-selection-item')].map(e=>e.getAttribute('title')||e.querySelector('[title]')?.getAttribute('title')||e.textContent.trim()),
    description:{images:[...document.querySelectorAll('#wirelessDescContentBox img:not(.smt-page-empty)')].map(e=>e.src),text:document.querySelector('#wirelessDescContentBox')?.innerText.trim()||''}
  };
  // 按页面顺序记录选中的轮播图。引用副本可以包含这些图，同时清空选图框。
  const imageKind = src => {
    const path = /^https:\/\/(?:wxalbum-10001658-file\.dianxiaomi\.com|img\.cdnfe\.com)\/(.+)/.exec(src)?.[1];
    if (!path) return 'unknown';
    return path.startsWith('assets/addImg-') ? 'placeholder' : 'product';
  };
  const imageCheckbox = '.image-checkbox-in-box input[type="checkbox"]';
  const mainImages = [], selectedMainImages = [];
  const imageChoices = new Set();
  let carouselReadIssue = '';
  for (const img of document.querySelectorAll('.mainImage .img-list img')) {
    const card = img.closest('.img-item');
    const kind = imageKind(img.src);
    if (kind !== 'product') {
      if (kind === 'unknown' && card && img.matches('.img-css')) {
        carouselReadIssue = '轮播图中有尚未识别的商品图片地址，请重新读取后核对';
      }
      continue;
    }
    mainImages.push(img.src);
    const choices = card?.querySelectorAll(imageCheckbox);
    if (choices?.length) {
      if (choices.length !== 1 || imageChoices.has(choices[0])) carouselReadIssue = '轮播图与选图框无法一一对应，请核对图片列表';
      imageChoices.add(choices[0]);
      if (choices[0].checked) selectedMainImages.push(img.src);
    }
  }
  if (imageChoices.size && imageChoices.size !== mainImages.length) carouselReadIssue = '部分轮播图无法对应选图框，请核对图片列表';
  const inheritedMainImages = selectedMainImages.length ? selectedMainImages : mainImages;
  const carouselToggle = el => el.matches('.mainImage .img-list .img-item ' + imageCheckbox)
    || (el.matches('.mainImage .batch-image-selection-bar input[type="checkbox"]') && clean(el.closest('label')?.textContent) === '全选');
  const items = [...document.querySelectorAll('.ant-form-item')].filter(visible).map(item => {
    const label = clean(item.querySelector('.ant-form-item-label')?.textContent).replace(/[：:*]/g, '').trim();
    if (!label || /token|password|secret|cookie|csrf|密码|密钥/i.test(label)) return null;
    const belongs = el => visible(el) && el.closest('.ant-form-item') === item;
    const controls = [...item.querySelectorAll('input,textarea,select')].filter(belongs)
      .filter(el => !['hidden', 'password', 'search', 'checkbox', 'radio', 'file'].includes(el.type))
      .filter(el => !/token|password|secret|cookie|csrf/i.test(`${el.name} ${el.id}`))
      .map(el => ({ name: el.name || null, value: el.value }));
    const selections = [...item.querySelectorAll('.ant-select-selection-item')].filter(belongs).map(el => clean(el.textContent));
    const checked = [...item.querySelectorAll('input:checked')].filter(belongs)
      .filter(el => expected.legacyCarouselChecks || !carouselToggle(el))
      .map(el => clean(el.closest('label')?.textContent));
    const placeholders = [...item.querySelectorAll('.ant-select-selection-placeholder')].filter(belongs).map(el => clean(el.textContent));
    return { label, controls, selections, checked, placeholders };
  }).filter(Boolean);
  const getSelections = label => items.filter(item => item.label === label).flatMap(item => item.selections);
  const store = getSelections('店铺账号');
  const site = getSelections('经营站点');
  if (!store.includes(expected.expectedStore) || !site.includes(expected.expectedSite)) {
    throw new Error(`母稿属于“${store.join('、') || '未选择店铺'} · ${site.join('、') || '未选择站点'}”，当前配置为“${expected.expectedStore} · ${expected.expectedSite}”；请使用对应店铺的母稿。`);
  }
  const fieldNames = ['variationSku', 'identifierCode', 'price', 'skuLength', 'skuWidth', 'skuHeight', 'weight', 'stock', 'skuCategoryNum', 'numberOfPiecesNew'];
  const variantFields = Object.fromEntries(fieldNames.map(name => [name,
    [...document.getElementsByName(name)].filter(visible).map(el => el.value),
  ]));
  const imageDimensions = [...document.querySelectorAll('img')].filter(visible)
    .filter(el => el.naturalWidth >= 800 && el.naturalHeight >= 800)
    .map(el => ({ width: el.naturalWidth, height: el.naturalHeight }));
  const warehouseTables = [...document.querySelectorAll('table')].filter(el => visible(el) && clean(el.innerText).includes('库存'));
  const warehouseContext = warehouseTables.map(el => clean(el.innerText).slice(0,700));
  const imageUrls = selector => [...document.querySelectorAll(selector)]
    .map(el => el.src).filter(src => imageKind(src) === 'product');
  const media = {
    mainImages,
    skuPreviewImages: imageUrls('.sku-image img'),
    detailImages: imageUrls('#wirelessDescContentBox img:not(.smt-page-empty)')
  };
  const active = variants.filter(v => v.values.length);
  const explicitlyUnvaried = items.some(item =>
    /^(商品规格|销售规格|变种信息|变种主题|规格类型|规格设置|规格)$/.test(item.label) &&
    [...item.checked,...item.selections].some(value => /^(无规格|无变种|无销售规格|单规格)$/.test(value)));
  const skuInputs = [...document.getElementsByName('variationSku')].filter(visible);
  // 部分组件只把当前页或滚动窗口内的行放进 DOM，这些行不能代表完整母稿。
  let skuCoverageIssue = '';
  const skuTables = new Set(skuInputs.map(input=>input.closest('table')).filter(Boolean));
  for (const table of skuTables) {
    const wrapper = table.closest('.vxe-grid,.ant-table-wrapper,.vxe-table,.ant-form-item,[role="grid"]') || table.parentElement;
    const subset = [...wrapper.querySelectorAll('.ant-pagination,.vxe-pager,.pagination,nav[aria-label*="分页"],nav[aria-label*="pagination" i],.ant-table-tbody-virtual,.vxe-table--y-space')].some(el=>visible(el)&&el.getBoundingClientRect().height>0)
      || /is--virtual|virtual--|virtual-scroll/.test(wrapper.className);
    const inputs = skuInputs.filter(input=>input.closest('table')===table);
    const declared = table.closest('[aria-rowcount]')?.getAttribute('aria-rowcount');
    const headerCount = table.tHead?.rows.length || 0;
    const declaredCount = Number(declared) - headerCount;
    const hidden = [...table.querySelectorAll('[name="variationSku"]')].some(el=>!visible(el));
    if (declared != null && declaredCount !== inputs.length) {
      skuCoverageIssue = declared.trim() && Number.isSafeInteger(declaredCount) && declaredCount >= 0
        ? `SKU 表未完整显示：SKU 行数不符，页面标明 ${declaredCount} 行，实际读取到 ${inputs.length} 行，请展开全部 SKU 后重读`
        : 'SKU 表未完整显示：无法核对页面标明的 SKU 行数，请展开全部 SKU 后重读';
    } else if (hidden) skuCoverageIssue = 'SKU 表未完整显示：部分 SKU 行已隐藏，请展开全部 SKU 后重读';
    else if (subset) skuCoverageIssue = 'SKU 表未完整显示：检测到分页或虚拟滚动，请展开全部 SKU 后重读';
    if (skuCoverageIssue) break;
  }
  // 展开真实表格的合并单元格，使同一颜色或预览图跨多行时仍归属于正确的 SKU。
  function tableGrid(table) {
    const grid = [];
    const rows = Array.from(table.rows);
    for (let i = 0; i < rows.length; i++) {
      const line = grid[i] ||= [];
      let col = 0;
      for (const cell of rows[i].cells) {
        while (line[col]) col++;
        const span = cell.rowSpan || (rows[i].parentElement.rows.length - rows[i].sectionRowIndex);
        for (let y = i; y < Math.min(i + span, rows.length); y++) {
          const target = grid[y] ||= [];
          for (let x = col; x < col + cell.colSpan; x++) target[x] = cell;
        }
        col += cell.colSpan;
      }
    }
    return grid;
  }
  const headerName = cell => clean(cell?.textContent).replace(/^[＊*]\s*|\s*[：:*＊]$/g,'');
  const tables = new Map();
  function layout(table) {
    if (tables.has(table)) return tables.get(table);
    const grid = tableGrid(table);
    let headings = grid.filter((_,i) => table.rows[i].closest('thead') || [...table.rows[i].cells].every(c => c.tagName === 'TH'));
    // 部分组件将滚动表头单独放在同一个表格组件下。
    if (!headings.length) {
      const wrapper = table.closest('.vxe-table,.ant-table');
      const headers = wrapper && [...wrapper.querySelectorAll('thead')].filter(visible);
      if (headers?.length === 1) headings = tableGrid(headers[0].closest('table')).slice(0, headers[0].rows.length);
    }
    const columns = active.map(v => {
      const indexes = new Set();
      for (const row of headings) row.forEach((cell,index) => { if (headerName(cell) === v.kind) indexes.add(index); });
      return indexes.size === 1 ? [...indexes][0] : -1;
    });
    const result = {grid,columns};
    tables.set(table,result);
    return result;
  }
  const specValue = cell => {
    if (!visible(cell)) return '';
    const selected = [...cell.querySelectorAll('.ant-select-selection-item')].filter(visible);
    if (selected.length) return selected.length === 1 ? clean(selected[0].textContent) : '';
    const inputs = [...cell.querySelectorAll('input:not([type="hidden"]):not([type="search"]),select')].filter(visible);
    if (inputs.length !== 1) return inputs.length ? '' : clean(cell.innerText);
    const input = inputs[0];
    return clean(input.tagName === 'SELECT' ? input.selectedOptions[0]?.textContent : input.value);
  };
  const skuRows = skuInputs.map(input => {
    const row = input.closest('tr'), table = row?.closest('table');
    const {grid,columns} = table ? layout(table) : {grid:[],columns:[]};
    const cells = row ? grid[row.rowIndex] || [] : [];
    const specs = active.map((variant,index) => {
      const cell = cells[columns[index]];
      // 原有单行表单没有重复展示唯一的规格值；多行表单必须能逐行核明实际组合。
      const value = cell ? specValue(cell) :
        skuInputs.length === 1 && variant.values.length === 1 ? variant.values[0] : '';
      return {kind:variant.kind,value};
    });
    const fields = {};
    for (const name of fieldNames) {
      const inputs = row ? [...row.querySelectorAll('[name="' + name + '"]')].filter(el => visible(el) && el.closest('tr') === row) : [];
      if (inputs.length === 1) fields[name] = inputs[0].value;
      else if (!inputs.length && skuInputs.length === 1 && variantFields[name].length === 1) fields[name] = variantFields[name][0];
    }
    const previews = [...new Set(cells)].flatMap(cell => [...cell.querySelectorAll('img')]
      .filter(img => img.closest('.sku-image') && imageKind(img.src) === 'product').map(img => img.src));
    return {specs,fields,previewImages:skuInputs.length === 1 ? media.skuPreviewImages : previews};
  });
  const canonicalWarehouseContext = skuInputs.length <= 1 ? warehouseContext : warehouseTables.map(table => {
    const {grid} = layout(table);
    const rows = Array.from(table.rows);
    const skuLines = rows.filter(row=>skuInputs.some(input=>input.closest('tr')===row));
    if (!skuLines.length) return clean(table.innerText);
    const line = row => [...new Set(grid[row.rowIndex])].map(cell=>clean(cell.innerText)).join('\t');
    return JSON.stringify([rows.filter(row=>!skuLines.includes(row)).map(line), skuLines.map(line).sort()]);
  });
  return { draftId: expected.isNew ? null : expected.draftId, url: location.origin + location.pathname + (expected.isNew ? '' : '?id=' + expected.draftId),
    title: document.title, store, site, items, variantFields, variants, explicitlyUnvaried, skuCoverageIssue, skuRows, imageDimensions, warehouseContext, canonicalWarehouseContext, media, inheritedMainImages, carouselReadIssue };
}

async function evaluateReadOnly(wsUrl, expression) {
  assertLocal(wsUrl);
  const ws = new WebSocket(wsUrl);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时。')), 15000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP 连接失败。')); }, { once: true });
    });
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('草稿读取超时。')), 15000);
      ws.addEventListener('close', () => { clearTimeout(timer); reject(new Error('浏览器连接已关闭。')); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP 读取连接异常。')); }, { once: true });
      ws.addEventListener('message', event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error || message.result?.exceptionDetails) {
          reject(new Error('草稿 DOM 读取或店铺/站点校验失败；没有修改页面。'));
        } else resolve(message.result?.result?.value);
      });
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    if (!result) throw new Error('没有获得草稿数据。');
    return result;
  } finally {
    ws.close(); // Disconnect only; leave the user's browser and tab open.
  }
}

async function main() {
  await bit('/health');
  const listed = await bit('/browser/list', { page: 0, pageSize: 10, seq: config.browserSequence });
  const profiles = (listed?.list ?? []).filter(item => item.id === config.browserId);
  if (profiles.length !== 1) throw new Error('未找到指定的比特窗口，停止。');
  const pids = await bit('/browser/pids', { ids: [config.browserId] });
  if (!pids?.[config.browserId]) throw new Error('请先打开指定的比特窗口；此脚本不创建新环境。');
  // Official BitBrowser API returns the connection endpoint for this already-open profile.
  const opened = await bit('/browser/open', { id: config.browserId });
  const endpoint = opened.http?.startsWith('http:') ? opened.http : `http://${opened.http}`;
  const targets = await localRequest(`${endpoint}/json/list`);
  const matching = targets.filter(target => {
    if (target.type !== 'page') return false;
    try {
      const url = new URL(target.url);
      return ['www.dianxiaomi.com', 'dianxiaomi.com'].includes(url.hostname)
        && url.pathname === '/web/popTemu/edit' && url.searchParams.get('id') === config.draftId;
    } catch { return false; }
  });
  if (matching.length !== 1) throw new Error('请在指定比特窗口中保留一个目标草稿编辑页；脚本不会自行跳转。');
  const expression = `(${readPage.toString()})(${JSON.stringify({ draftId: config.draftId, expectedStore: config.expectedStore, expectedSite: config.expectedSite })})`;
  const page = await evaluateReadOnly(matching[0].webSocketDebuggerUrl, expression);
  const snapshot = {
    capturedAt: new Date().toISOString(), mode: 'read-only', source: 'existing-browser-edit-page',
    browser: { id: config.browserId, name: profiles[0].name, sequence: profiles[0].seq }, page,
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(outputFile, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  const selected = label => page.items.filter(item => item.label === label);
  console.log(JSON.stringify({ success: true, draftId: page.draftId, store: page.store, site: page.site,
    titleFields: selected('产品标题').concat(selected('英文标题')),
    shippingTemplate: selected('运费模板'), variantFields: page.variantFields,
    output: fileURLToPath(outputFile), modified: false, published: false }, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
