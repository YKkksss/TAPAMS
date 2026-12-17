import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

test('M10：按草稿编号是否已知提供对应的核对操作',async()=>{
  const knownDraftId='87654321',manualDraftId='87654322';
  const checks=[],attempts=[];
  let publicationCalls=0;
  const fixture=await merchantFixture({erpAdapter:{
    runDraft:async({row,onProgress})=>{
      attempts.push(row.productCode);
      onProgress('saving');
      if(row.productCode==='KNOWN')onProgress('reading-back',{draftId:knownDraftId});
      throw new Error('模拟保存回执核验中断');
    },
    reconcileDraft:async({row,draftId})=>{
      checks.push({productCode:row.productCode,draftId});
      return {draftId,published:false};
    },
    checkRejectedDraft:async({row})=>{
      checks.push({productCode:row.productCode,checkNotSaved:true});
      return {confirmedNotSaved:true,reason:'模拟原页主图不足且待发布无相同 SKU'};
    },
    publishDraft:async()=>{publicationCalls++;throw new Error('核对操作不应发布商品');}
  }});
  let browser;
  try{
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.base?route.continue():route.abort());
    const page=await context.newPage();
    const prompts=[];
    page.on('dialog',async dialog=>{
      if(dialog.type()==='prompt'){
        prompts.push(dialog.message());
        await dialog.accept(manualDraftId);
      }else await dialog.accept();
    });
    for(const productCode of ['KNOWN','UNKNOWN-SAVED','UNKNOWN-UNSAVED']){
      const rowId='test-'+productCode;
      const preview=await fixture.app.erp.makePreview({
        label:productCode,
        rows:[{rowId,productCode,folder:'fixture',title:'Fixture product',englishTitle:'Fixture product'}],
        folders:[{name:'fixture',files:[path.join(fixture.input,'CANVAS-A','01.png')]}]
      });
      const batch=await fixture.api('/api/temu/erp/prepare',{
        previewId:preview.id,storeKey:'merchant-ca',rows:preview.rows,
        executionMode:productCode==='KNOWN'?'publish':'draft'
      });
      const batchRoute='/api/temu/erp/batches/'+batch.id;
      await fixture.api(batchRoute+'/start',{});
      const interrupted=await fixture.wait(batchRoute,batch=>batch.status==='failed'&&!batch.cleaningUp);
      assert.equal(interrupted.rows[0].status,'needs-review');
      await page.goto(fixture.base+'/temu/listings?batch='+batch.id);
      const row=page.locator('#executionRows .execution-row');
      const existing=row.getByRole('button',{name:'核对现有草稿'});
      const notSaved=row.getByRole('button',{name:'检查是否未保存'});
      const publication=row.getByRole('button',{name:'核对发布结果'});
      await existing.waitFor();
      assert.equal(await notSaved.count(),productCode==='KNOWN'?0:1);
      assert.equal(await publication.count(),0);
      const [response]=await Promise.all([
        page.waitForResponse(response=>response.url()===fixture.base+batchRoute+'/reconcile'&&response.request().method()==='POST'),
        (productCode==='UNKNOWN-UNSAVED'?notSaved:existing).click()
      ]);
      const after=await response.json();
      assert.equal(response.ok(),true,after.error);
      assert.deepEqual(response.request().postDataJSON(),productCode==='UNKNOWN-UNSAVED'
        ?{rowId,checkNotSaved:true}
        :{rowId,draftId:productCode==='KNOWN'?knownDraftId:manualDraftId});
      assert.equal(after.rows[0].status,productCode==='UNKNOWN-UNSAVED'?'failed':'verified');
      if(productCode==='KNOWN')await publication.waitFor();
      assert.equal(prompts.length,productCode==='KNOWN'?0:1);
    }
    assert.deepEqual(attempts,['KNOWN','UNKNOWN-SAVED','UNKNOWN-UNSAVED']);
    assert.deepEqual(checks,[
      {productCode:'KNOWN',draftId:knownDraftId},
      {productCode:'UNKNOWN-SAVED',draftId:manualDraftId},
      {productCode:'UNKNOWN-UNSAVED',checkNotSaved:true}
    ]);
    assert.equal(publicationCalls,0);
  }finally{
    try{await browser?.close();}finally{await fixture.close();}
    assert.equal(fs.existsSync(fixture.dir),false);
  }
});
