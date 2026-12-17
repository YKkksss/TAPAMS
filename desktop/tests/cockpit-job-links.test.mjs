import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

test('L02：总览队列和全局搜索都能打开并定位免费选品和固定模板任务',async()=>{
  const fixture=await merchantFixture();
  const account={erpConnection:{name:'隔离账号'}};
  const free={id:'free-target',keyword:'定向免费选品',status:'completed',binding:account,rows:[],createdAt:'2026-12-04T01:00:00Z'};
  const fixed={id:'fixed-target',keyword:'定向固定模板',status:'completed',templateSnapshot:{name:'定向固定模板',platform:'temu',version:1},rows:[],createdAt:'2026-12-04T02:00:00Z'};
  fixture.app.freeSourcing.view=()=>({jobs:[{...free,id:'free-other',keyword:'其他选品'},free],pluginChecks:[]});
  fixture.app.listingWorkflow.view=()=>({jobs:[{...fixed,id:'fixed-other',keyword:'其他上架'},fixed]});
  let browser;
  try{
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext({viewport:{width:1200,height:720},reducedMotion:'reduce'});
    const writes=[],pageErrors=[];
    let holdJobResponse=null;
    await context.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==fixture.base)return route.abort();
      if(!['GET','HEAD'].includes(request.method())){writes.push(url.pathname);return route.abort();}
      if(holdJobResponse?.path===url.pathname)await holdJobResponse.done;
      return route.continue();
    });
    const page=await context.newPage();
    page.on('pageerror',error=>pageErrors.push(error.message));
    async function openOverview(){
      await page.goto(fixture.base+'/cockpit.html');
      await page.locator('#queueContent .queue-item').first().waitFor();
    }
    for(const [job,source,apiPath] of [[free,'free','/api/free-sourcing'],[fixed,'listing','/api/listing-workflow']]){
      const destination='/sourcing/'+source+'#job-'+job.id;
      for(const entry of ['queue','search']){
        await openOverview();
        const link=entry==='queue' ? page.locator('#queueContent').getByRole('link',{name:new RegExp(job.keyword)})
          : page.locator('#searchResults').getByRole('link',{name:new RegExp(job.keyword)});
        if(entry==='search')await page.locator('#globalSearch').fill(job.keyword);
        assert.equal(await link.getAttribute('href'),destination);
        const gate=Promise.withResolvers();
        holdJobResponse={path:apiPath,done:gate.promise};
        try{
          await link.click();
          await page.waitForURL(fixture.base+destination);
          await page.waitForLoadState();
          assert.equal(await page.locator('#job-'+job.id).count(),0,'先完成跳转，再异步渲染目标任务');
        }finally{holdJobResponse=null;gate.resolve();}
        const card=page.locator('#job-'+job.id);
        await card.waitFor();
        await page.waitForFunction(id=>{
          const title=document.getElementById('job-'+id)?.querySelector('h3');
          const bounds=title?.getBoundingClientRect();
          return bounds&&bounds.top>=0&&bounds.bottom<=innerHeight;
        },job.id);
        assert.equal(await card.getAttribute('data-job'),job.id);
        if(entry==='queue'){
          await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
          await page.waitForResponse(response=>new URL(response.url()).pathname===apiPath);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          assert.equal(await page.evaluate(()=>scrollY),0,'轮询更新不应把用户拉回任务卡片');
        }
      }
    }
    const workspace=await fixture.api('/api/workspace');
    await page.route('**/api/workspace',route=>route.fulfill({json:{...workspace,tasks:[
      {id:'external',title:'外部任务地址',url:'https://example.invalid/sourcing/free#job-free-target'},
      {id:'existing',title:'已有制作入口',url:'/content?product=fixture&platform=temu'}
    ]}}));
    await openOverview();
    for(const [title,href] of [['外部任务地址','/tasks'],['已有制作入口','/content?product=fixture&platform=temu']]){
      assert.equal(await page.locator('#queueContent').getByRole('link',{name:new RegExp(title)}).getAttribute('href'),href);
      await page.locator('#globalSearch').fill(title);
      assert.equal(await page.locator('#searchResults').getByRole('link',{name:new RegExp(title)}).getAttribute('href'),href);
    }
    assert.deepEqual(pageErrors,[]);
    assert.deepEqual(writes,[]);
    assert.deepEqual(fixture.writes,[]);
  }finally{
    try{await browser?.close();}finally{await fixture.close();}
    assert.equal(fs.existsSync(fixture.dir),false);
  }
});
