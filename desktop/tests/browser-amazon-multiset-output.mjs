import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {createWorkbench} from '../src/server.mjs';

test('Amazon 批量裂变按界面选定的每套张数生成并导出 ZIP', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ec-amazon-multiset-output-'));
  let browser, app;
  try {
    const image = await sharp({create:{width:128, height:128, channels:3, background:'#90a4ae'}}).png().toBuffer();
    let imageCalls = 0;
    app = createWorkbench({dataDirectory:directory, configuration:{WORKBENCH_FRESH:'true'}, provider:async () => {
      imageCalls++;
      return image;
    }});
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const {token} = await (await fetch(base + '/api/session')).json();
    const productResponse = await fetch(base + '/api/workspace/products', {
      method:'POST', headers:{'Content-Type':'application/json', 'X-Workbench-Token':token},
      body:JSON.stringify({name:'测试画框', description:'蓝色方形画框，可以摆在桌面上。', images:[{url:app.saveImage(image), category:'产品主体图'}]})
    });
    assert.ok(productResponse.ok);
    const product = await productResponse.json();
    browser = await chromium.launch({channel:'msedge', headless:true});
    const context = await browser.newContext({acceptDownloads:true});
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('dialog', dialog => dialog.accept());
    await page.goto(base + '/content?platform=amazon&product=' + encodeURIComponent(product.id));
    await page.locator('#openBatchDesign').click();
    await page.locator('[data-action="source"]').click();
    await page.locator('#modeBtn_fast').click();
    await page.waitForFunction(() => document.querySelector('#prodName').value === '测试画框');

    for (const [scope, perSet] of [['main_count',2], ['custom',2], ['main_and_6',7]]) {
      const before = imageCalls;
      await page.locator('#designScope').selectOption(scope);
      if (scope === 'main_count') await page.locator('#mainImageCount').selectOption(String(perSet));
      if (scope === 'custom') {
        await page.locator('#clMain').fill('1');
        await page.locator('#clSub').fill('1');
        await page.locator('#clAplus').fill('0');
        await page.locator('#customConfirmBtn').click();
      }
      await page.locator('#multiSetBtn').click();
      await page.locator('#msCount').selectOption('2');
      assert.equal(await page.locator('#msEstimate').innerText(), `每套 ${perSet} 张 × 2 套 = ${2 * perSet} 张`);
      if (scope === 'main_count') assert.match(await page.locator('#msSettings').innerText(), /1 张白底主图、1 张卖点图/);
      const [response] = await Promise.all([
        page.waitForResponse(res => new URL(res.url()).pathname === '/api/multisets' && res.request().method() === 'POST'),
        page.locator('#msRecommend').click()
      ]);
      assert.equal(response.status(), 202, await response.text());
      const source = response.request().postDataJSON().source;
      assert.equal(source.categorized_images[0].filename, path.basename(product.images[0].url));
      if (scope === 'main_count') assert.equal(source.image_count, perSet);
      await page.locator('#msPlanAll').click();
      await page.locator('#msGenerateAll').click();
      await page.locator('#msGroup .ms-count').filter({hasText:`已生成 ${2 * perSet} / ${2 * perSet} 张`}).waitFor();
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="download-all"]').click()]);
      const bytes = await fs.readFile(await download.path());
      const folders = await page.evaluate(async encoded => {
        const zip = await JSZip.loadAsync(encoded, {base64:true, checkCRC32:true});
        const result = {};
        for (const entry of Object.values(zip.files)) {
          if (!/\.(png|jpg|webp)$/.test(entry.name)) continue;
          const [folder, name] = entry.name.split('/');
          (result[folder] ||= []).push(name);
        }
        return Object.values(result);
      }, bytes.toString('base64'));
      assert.equal(folders.length, 2);
      for (const files of folders) {
        assert.equal(files.length, perSet);
        if (scope === 'main_count') assert.deepEqual(files.sort().map(name => path.parse(name).name), ['01-【主图】','02-【卖点图1】']);
      }
      assert.equal(imageCalls - before, 2 * perSet);
      await page.locator('[data-action="source"]').click();
    }
  } finally {
    await browser?.close();
    if (app?.server.listening) await new Promise(resolve => app.server.close(resolve));
    await fs.rm(directory, {recursive:true, force:true});
  }
});
