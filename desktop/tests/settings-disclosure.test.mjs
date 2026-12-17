import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

test('设置标题可独立收展，保留未保存输入，并按深链接打开目标设置', async () => {
  const fixture = await merchantFixture({settingsCodec:{
    encode: value => Buffer.from(value).toString('base64'),
    decode: value => Buffer.from(value, 'base64').toString()
  }});
  let browser;
  try {
    fixture.app.preferences.update({
      revision: fixture.app.preferences.view().revision,
      browsers: [], erpConnections: [], stores: []
    });
    browser = await chromium.launch({channel:'msedge', headless:true});
    const page = await browser.newPage({viewport:{width:390, height:844}});
    const writes = [];
    await page.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin !== fixture.base) return route.abort();
      if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
      return route.continue();
    });
    const keys = page.locator('#modelSettings');
    const connections = page.locator('#connectionSettings');
    const keyHeading = keys.locator(':scope > summary.settings-disclosure');
    const connectionHeading = connections.locator(':scope > summary.settings-disclosure');
    const isOpen = section => section.evaluate(element => element.open);
    const visit = route => page.goto(fixture.base + route);
    await visit('/settings');
    await page.locator('#serviceKeysOverview').filter({hasText:'已配置 0/4 项'}).waitFor();
    await page.locator('#connectionOverview').filter({hasText:'下一步：连接浏览器'}).waitFor();
    assert.deepEqual([await isOpen(keys), await isOpen(connections)], [false, false]);
    assert.equal(await page.locator('#modelForm').isVisible(), false);
    assert.equal(await page.locator('#browserDefault').isVisible(), false);

    await keyHeading.click();
    await page.locator('#imageApiKey').fill('fixture-unsaved-image-key');
    await connectionHeading.focus();
    await connectionHeading.press('Enter');
    const steps = [
      ['browserSettings', /^第\s*1\s*步\s*准备浏览器$/, '#browserDefault', ['browserForm']],
      ['erpSettings', /^第\s*2\s*步\s*登录\s*ERP$/, '#resetErp', ['erpForm']],
      ['storeSettings', /^第\s*3\s*步\s*选择上架方式$/, '#newCollectionStore', ['collectionStoreForm', 'storeForm']]
    ];
    for (const [id, title, action, forms] of steps) {
      const section = connections.locator(`section#${id}`);
      await section.waitFor({state:'visible'});
      await section.getByRole('heading', {name:title}).waitFor({state:'visible'});
      await section.locator(action).waitFor({state:'visible'});
      assert.deepEqual(await section.locator('form').evaluateAll(items => items.map(form => form.id).sort()), forms);
    }
    await page.locator('#newCollectionStore').click();
    const storeName = page.locator('#collectionStoreForm [name="storeName"]');
    await storeName.fill('待保存的测试店铺');
    await connectionHeading.click();
    assert.deepEqual([await isOpen(keys), await isOpen(connections)], [true, false]);
    await keyHeading.click();
    await keyHeading.focus();
    await keyHeading.press('Space');
    assert.equal(await page.locator('#imageApiKey').inputValue(), 'fixture-unsaved-image-key');
    assert.equal(await page.locator('#serviceKeysOverview').innerText(), '已配置 0/4 项');
    await connectionHeading.click();
    assert.equal(await storeName.inputValue(), '待保存的测试店铺');

    await keyHeading.click();
    await connectionHeading.click();
    await visit('/settings#collectionStores');
    await page.locator('#collectionStoresTitle').waitFor();
    assert.deepEqual([await isOpen(keys), await isOpen(connections)], [false, true]);
    await visit('/settings?newStore=1');
    await page.locator('#storeEditorTitle').filter({hasText:'新增店铺'}).waitFor();
    assert.deepEqual([await isOpen(keys), await isOpen(connections)], [false, true]);
    assert.equal(await page.locator('#storeForm [name="expectedStore"]').isVisible(), true);
    assert.deepEqual(writes, []);

    await keyHeading.click();
    await page.locator('#imageApiKey').fill('fixture-saved-image-key');
    await page.locator('#modelForm button[type="submit"]').click();
    const partialCount = page.locator('#serviceKeysOverview').filter({hasText:'已配置 1/4 项'});
    await partialCount.waitFor();
    await visit('/settings');
    await partialCount.waitFor();
    assert.equal(await isOpen(keys), false);
    assert.deepEqual(writes, ['/api/settings']);
  } finally {
    try { await browser?.close(); } finally { await fixture.close(); }
  }
});
