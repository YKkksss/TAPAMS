import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';
import {motherRow,sourceStep,storeIdle} from './merchant-ui.mjs';

test('L01：设置保留母稿校验的多项原因，并在详情和提示中逐项换行',async()=>{
  const issues=['第 1 行 SKU 货号为空','第 1 行 SKU 预览图读取到 0 张，需要一张 SKU 预览图'];
  const multipleIssues=Object.assign(new Error(issues.join('；')),{issues});
  let validationError=multipleIssues;
  const fixture=await merchantFixture({erpAdapter:{
    validateMother:async()=>{throw validationError;}
  }});
  let browser;
  try{
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.base?route.continue():route.abort());
    const page=await context.newPage();
    const saved=await fixture.api('/api/settings');
    await page.goto(fixture.base+'/settings#storeSettings');
    await page.locator('[data-store-edit="merchant-ca"]').click();
    await sourceStep(page,0);
    const row=motherRow(page,0);
    async function check(expected){
      const [response]=await Promise.all([
        page.waitForResponse(response=>response.url()===fixture.base+'/api/temu/erp/mother-check'
          &&response.request().method()==='POST'),
        row.getByRole('button',{name:'读取并校验母稿'}).click()
      ]);
      assert.equal(response.status(),200);
      const result=await response.json();
      assert.equal(result.valid,false);
      assert.deepEqual(result.issues,expected);
      await storeIdle(page);
      const notice=page.locator('#notice.error');
      await notice.waitFor();
      assert.equal(await row.locator('[data-binding-state]').textContent(),'需要处理');
      for(const message of [row.locator('[data-template-status]'),notice]){
        assert.equal(await message.textContent(),expected.join('\n'));
        assert.equal(await message.evaluate(node=>getComputedStyle(node).whiteSpace),'pre-wrap');
      }
    }
    await check(issues);
    validationError=new Error('请先登录关联的店小秘账号');
    await check([validationError.message]);

    validationError=multipleIssues;
    await row.locator('[data-field="draftId"]').fill('123456789');
    const [saveResponse]=await Promise.all([
      page.waitForResponse(response=>response.url()===fixture.base+'/api/settings'&&response.request().method()==='POST'),
      page.locator('#saveStore').click()
    ]);
    assert.equal(saveResponse.status(),409);
    const {error}=await saveResponse.json();
    assert.ok(error.endsWith(issues.join('\n')));
    await storeIdle(page);
    for(const message of [page.locator('#storeSaveStatus.error'),page.locator('#notice.error')]){
      await message.waitFor();
      assert.ok((await message.textContent()).endsWith(issues.join('\n')));
      assert.equal(await message.evaluate(node=>getComputedStyle(node).whiteSpace),'pre-wrap');
    }
    assert.deepEqual(await fixture.api('/api/settings'),saved);
    assert.deepEqual(fixture.writes,[]);
  }finally{
    try{await browser?.close();}finally{await fixture.close();}
    assert.equal(fs.existsSync(fixture.dir),false);
  }
});
