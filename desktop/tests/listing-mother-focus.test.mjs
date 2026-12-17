import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

test('上架中心切换标签及刷新后保留逐商品母稿，创建批次沿用各自选择',async()=>{
  const fixture=await merchantFixture();
  let browser;
  try{
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.base?route.continue():route.abort());
    const other=await context.newPage(),listing=await context.newPage();
    const tabSessions=await Promise.all([listing,other].map(page=>context.newCDPSession(page)));
    await fixture.api('/api/workspace/context',{platform:'temu',storeKey:'merchant-ca'});
    await listing.goto(fixture.base+'/listings?mode=images&platform=temu');
    await listing.waitForFunction(()=>window.ListingWorkspace?.getState().ready&&document.querySelector('#targetStore').value==='merchant-ca');
    await listing.fill('#folderPath',fixture.input);
    await listing.click('#importFolder');
    const mothers=listing.locator('#productInputs [data-field="templateKey"]');
    await mothers.nth(1).waitFor();
    const values=()=>mothers.evaluateAll(selects=>selects.map(select=>select.value));
    const mixed=['canvas-a','canvas-b'];
    await mothers.nth(1).selectOption('canvas-b');
    assert.deepEqual(await values(),mixed);

    async function switchTabs(updateContext){
      // 页面导航后 Playwright 可能重新启用聚焦模拟，两个标签都要恢复原生聚焦。
      for(const session of tabSessions)await session.send('Emulation.setFocusEmulationEnabled',{enabled:false});
      await listing.bringToFront();
      await listing.evaluate(()=>{
        window.listingTabEvents=[];
        for(const type of ['blur','focus'])window.addEventListener(type,event=>{
          if(event.isTrusted)window.listingTabEvents.push(type);
        },{once:true});
      });
      await other.bringToFront();
      assert.equal(await listing.evaluate(()=>document.hasFocus()),false);
      if(updateContext)await updateContext();
      const refreshed=listing.waitForResponse(response=>response.url()===fixture.base+'/api/workspace'&&response.ok());
      await listing.bringToFront();
      await (await refreshed).finished();
      await listing.waitForLoadState('networkidle');
      assert.equal(await listing.evaluate(()=>document.hasFocus()),true);
      assert.deepEqual(await listing.evaluate(()=>window.listingTabEvents),['blur','focus']);
    }
    await switchTabs();
    assert.equal(await listing.inputValue('#targetStore'),'merchant-ca');
    assert.deepEqual(await values(),mixed,'切回同一家店后，两件商品仍应分别使用母稿 A、B');
    assert.equal(await listing.inputValue('#batchMother'),'');

    await listing.reload();
    await mothers.nth(1).waitFor();
    await listing.waitForLoadState('networkidle');
    assert.deepEqual(await values(),mixed,'重新载入暂存商品后仍应保留各自的母稿');

    // 两家店的母稿使用相同的键，但对应不同 ERP 草稿。切换店铺时要重新选取。
    await switchTabs(()=>fixture.api('/api/workspace/context',{platform:'temu',storeKey:'merchant-other'}));
    assert.equal(await listing.inputValue('#targetStore'),'merchant-other');
    assert.deepEqual(await values(),['canvas-a','canvas-a']);
    assert.match(await listing.locator('#motherInfo a').getAttribute('href'),/987654331$/);
    await mothers.nth(1).selectOption('canvas-b');
    await switchTabs();
    assert.deepEqual(await values(),mixed);

    const created=listing.waitForResponse(response=>response.url()===fixture.base+'/api/products'&&response.request().method()==='POST');
    await listing.click('#createBatch');
    const response=await created;
    assert.equal(response.status(),200);
    const batch=await fixture.api('/api/products/'+(await response.json()).id);
    assert.equal(batch.storeKey,'merchant-other');
    assert.deepEqual(batch.products.map(product=>product.templateKey),mixed);
    assert.deepEqual(fixture.writes,[]);
  }finally{
    try{await browser?.close();}finally{await fixture.close();}
  }
});
