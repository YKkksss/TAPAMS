import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

// 读取浏览器实际生成的星号，能同时发现漏标、重复标记及共享样式未加载。
function starCount(control) {
  const titles = new Set();
  for (const label of control.labels || []) {
    for (const title of [label, ...label.querySelectorAll('.required-label-text,[data-required-label]')]) {
      if (getComputedStyle(title, '::after').content.startsWith('"*"')) titles.add(title);
    }
  }
  return titles.size;
}

const fixture = await merchantFixture();
let browser;
try {
  browser = await chromium.launch({channel:'msedge', headless:true});
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === fixture.base || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
  });
  const visit = path => page.goto(fixture.base + path, {waitUntil:'load'});
  const check = async (selector, expected) => {
    assert.equal(await page.locator(selector).evaluate(starCount), expected, selector);
  };
  for (const path of ['/cockpit.html','/products','/content','/tasks','/settings','/sourcing','/sourcing/free','/sourcing/listing','/listings?platform=temu','/listings?platform=amazon','/design?platform=amazon','/design?platform=temu']) {
    await visit(path);
    for (const control of await page.locator('input[required]:enabled, select[required]:enabled, textarea[required]:enabled').all()) {
      assert.equal(await control.evaluate(starCount), 1, path + ' ' + await control.evaluate(el => el.id || el.name));
    }
  }
  await visit('/settings#browserSettings');
  await page.locator('#browserEditor > summary').click();
  await page.locator('#newChromeWindow').click();
  await check('#chromeConnectionMode', 1);
  await check('#chromeConnectionName', 1);
  await check('#savedChromeWindow', 0);
  await page.selectOption('#chromeConnectionMode','dedicated');
  await check('#chromeDebugPort', 1);
  await page.selectOption('#chromeConnectionMode','existing');
  await check('#chromeDebugPort', 0);
  await visit('/products');
  await page.locator('#productsPage > .ws-page-heading [data-action="new-product"]').click();
  await check('#editProductName', 1);
  await check('#editProductDescription', 0);
  const title = page.locator('label:has(#editProductName) .required-label-text');
  for (const theme of ['light','dark']) {
    await page.evaluate(theme => document.documentElement.dataset.cockpitTheme = theme, theme);
    const style = await title.evaluate(el => {
      const star = getComputedStyle(el,'::after');
      return {align:star.verticalAlign, rgb:star.color.match(/\d+/g).map(Number)};
    });
    assert.equal(style.align,'super');
    const [red, green, blue] = style.rgb;
    assert.ok(red > green && red > blue, theme);
  }
  await page.locator('#productDialog [data-close="productDialog"]').first().click();
  await page.locator('#productsPage > .ws-page-heading [data-action="import"]').click();
  await check('#importFolder', 1);
  await check('#importOutput', 0);
  console.log('已核对 12 个工作台入口、条件必填项、可选字段及两种主题。');
} finally {
  try { await browser?.close(); }
  finally { await fixture.close(); }
}
