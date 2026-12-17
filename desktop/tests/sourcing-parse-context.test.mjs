import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

test('L04：一句话补充数值条件时保留类目，迟到的解析结果不覆盖新输入',{timeout:45000},async()=>{
  const prompt='仅筛选月销量至少100、价格不超过30的商品';
  const delayedPrompt='再次补充销量和价格条件';
  const modelSeen=Promise.withResolvers(),releaseModel=Promise.withResolvers();
  const requests=[],geekbiCalls=[];
  const model=http.createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks).toString());
    requests.push({path:req.url,input:payload.input});
    if(payload.input===delayedPrompt){modelSeen.resolve();await releaseModel.promise;}
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({output_text:JSON.stringify({
      keywords:payload.input==='榨汁机'?['榨汁机']:[],
      priceMax:30,monthSoldMin:100,catIds:[987],notes:'按选定站点核对价格'
    })}));
  }).listen(0,'127.0.0.1');
  await once(model,'listening');
  let fixture,browser;
  try{
    fixture=await merchantFixture({
      configuration:{WORKBENCH_FRESH:'true',PLANNER_API_KEY:'fixture-key',
        PLANNER_BASE_URL:'http://127.0.0.1:'+model.address().port,PLANNER_MODEL:'fixture-planner'},
      sourcingClient:async kind=>{
        geekbiCalls.push(kind);
        assert.equal(kind,'categories');
        return {data:[{catId:123,catName:'隔离测试类目',isLeaf:true}],chargedPoints:0};
      }
    });
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.base?route.continue():route.abort());
    const page=await context.newPage();
    await page.goto(fixture.base+'/sourcing');
    await page.getByText('选择类目（可选多个）',{exact:true}).click();
    await page.locator('#rootCategories').click();
    await page.locator('#category').selectOption('123');
    await page.locator('#addCategory').click();
    const chip=page.locator('#categoryChips [data-category="123"]');
    assert.match(await chip.textContent(),/隔离测试类目/);
    const monthly=page.locator('[name=monthSoldMin]'),price=page.locator('[name=priceMax]');
    const parseResponse=()=>page.waitForResponse(response=>
      response.url()===fixture.base+'/api/sourcing/parse'&&response.request().method()==='POST');
    await page.locator('#prompt').fill(prompt);
    const [first]=await Promise.all([parseResponse(),page.locator('#parse').click()]);
    assert.equal(first.status(),200,await first.text());
    assert.deepEqual(first.request().postDataJSON(),{prompt,catIds:[123]});
    const result=await first.json();
    assert.deepEqual(result.keywords,[]);
    assert.equal(result.priceMax,30);
    assert.equal(result.monthSoldMin,100);
    assert.ok(!Object.hasOwn(result,'catIds'),'解析结果不得用类目覆盖页面选择');
    await page.getByText('按选定站点核对价格',{exact:true}).waitFor();
    assert.equal(await monthly.inputValue(),'100');
    assert.equal(await price.inputValue(),'30');
    assert.equal(await chip.count(),1);

    await page.locator('#prompt').fill(delayedPrompt);
    const delayedResponse=parseResponse();
    await page.locator('#parse').click();
    await modelSeen.promise;
    await monthly.fill('250');
    await price.fill('45');
    await chip.click();
    releaseModel.resolve();
    assert.equal((await delayedResponse).status(),200);
    await page.getByText('解析期间需求或筛选条件已修改，请重新解析。',{exact:true}).waitFor();
    assert.equal(await chip.count(),0);
    assert.equal(await monthly.inputValue(),'250');
    assert.equal(await price.inputValue(),'45');

    await assert.rejects(fixture.api('/api/sourcing/parse',{prompt}),/请填写关键词或选择类目/);
    assert.deepEqual((await fixture.api('/api/sourcing/parse',{prompt:'榨汁机'})).keywords,['榨汁机']);
    const requestCount=requests.length;
    await assert.rejects(fixture.api('/api/sourcing/parse',{prompt,catIds:['invalid']}),/请选择|选择有效类目/);
    assert.equal(requests.length,requestCount,'无效类目在调用模型前拒绝');
    assert.deepEqual(requests.map(item=>item.path),['/responses','/responses','/responses','/responses']);
    assert.deepEqual(geekbiCalls,['categories']);
  }finally{
    releaseModel.resolve();
    try{await browser?.close();}finally{
      try{await fixture?.close();}finally{await new Promise((resolve,reject)=>model.close(error=>error?reject(error):resolve()));}
    }
    if(fixture)await assert.rejects(fs.access(fixture.dir),{code:'ENOENT'});
  }
});
