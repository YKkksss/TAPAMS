import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

test('L03：快速刷新后仍恢复核对阶段和两件商品的母稿',async()=>{
  const fixture=await merchantFixture();
  const responseGate=Promise.withResolvers();
  let browser;
  try{
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.base?route.continue():route.abort());
    const page=await context.newPage();
    page.on('dialog',dialog=>dialog.accept());
    await fixture.api('/api/workspace/context',{platform:'temu',storeKey:'merchant-ca'});
    await page.goto(fixture.base+'/listings?mode=images&platform=temu');
    await page.waitForFunction(()=>window.ListingWorkspace?.getState().ready&&document.querySelector('#targetStore').value==='merchant-ca');
    await page.fill('#folderPath',fixture.input);
    await page.click('#importFolder');
    const counts=page.locator('#productInputs [data-field="count"]');
    await counts.nth(1).waitFor();
    for(const count of await counts.all())await count.fill('1');
    await page.selectOption('#imageCount','1');
    await page.click('#createBatch');
    await page.locator('#planBatch:not([disabled])').waitFor();
    await page.click('#planBatch');
    await page.waitForFunction(()=>document.querySelector('#generationState').textContent==='方案与标题已就绪');
    await page.click('#generateBatch');
    await page.locator('#reviewGenerated:not([disabled])').waitFor();
    const batchId=await page.locator('#batchProducts').getAttribute('data-batch');
    const selectionKey='listing:selection';
    const selectionUrl='/api/workspace/ui-state?key='+encodeURIComponent(selectionKey);
    const active=item=>JSON.parse(item?.data?.items?.['listing-active-task']||'null');
    const checkpoint='workspace-checkpoint:ui:'+encodeURIComponent(selectionKey);
    const generation=await fixture.wait(selectionUrl,item=>active(item)?.kind==='product'&&active(item).id===batchId);
    await page.waitForFunction(({checkpoint,revision})=>JSON.parse(localStorage.getItem(checkpoint)||'null')?.revision===revision,{checkpoint,revision:generation.revision});

    // 服务先记下旧的生图阶段，页面在收到回执前进入核对并刷新。
    await page.route(fixture.base+selectionUrl,async route=>{
      if(route.request().method()!=='POST')return route.continue();
      const response=await route.fetch();
      await responseGate.promise;
      await route.fulfill({response}).catch(()=>{});
    });
    await page.selectOption('#executionMode','publish');
    await fixture.wait(selectionUrl,item=>item.revision>generation.revision&&active(item)?.kind==='product');
    await page.click('#reviewGenerated');
    const mothers=page.locator('#productRows [data-field="templateKey"]');
    const values=()=>mothers.evaluateAll(selects=>selects.map(select=>select.value));
    await mothers.nth(1).waitFor();
    await page.selectOption('#batchMother','canvas-b');
    assert.deepEqual(await values(),['canvas-b','canvas-b']);
    const previewId=await page.evaluate(()=>JSON.parse(localStorage.getItem('listing-active-task')).id);

    await page.reload();
    responseGate.resolve();
    await page.waitForFunction(()=>window.ListingWorkspace?.getState().ready);
    assert.equal(await page.locator('#reviewPanel').isVisible(),true,'刷新后应进入同一核对阶段');
    assert.deepEqual(await values(),['canvas-b','canvas-b']);
    assert.equal(new URL(page.url()).searchParams.get('preview'),previewId);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('listing-active-task')).id),previewId);

    await page.click('#backToGeneration');
    await page.locator('#reviewGenerated:not([disabled])').waitFor();
    assert.equal(new URL(page.url()).searchParams.has('preview'),false);
    await page.reload();
    await page.locator('#reviewGenerated:not([disabled])').waitFor();
    assert.equal(await page.locator('#reviewPanel').isVisible(),false,'主动返回生图阶段后刷新应停留在生图阶段');
    await page.click('#reviewGenerated');
    await mothers.nth(1).waitFor();
    assert.deepEqual(await values(),['canvas-b','canvas-b']);
    assert.deepEqual(fixture.writes,[]);
  }finally{
    responseGate.resolve();
    try{await browser?.close();}finally{await fixture.close();}
    assert.equal(fs.existsSync(fixture.dir),false);
  }
});
