import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {merchantFixture} from './merchant-fixture.mjs';

const publications=[],errors=[];
const f=await merchantFixture({erpAdapter:{publishDraft:async({row,store,onProgress})=>{
  publications.push({code:row.productCode,store:store.key,mother:store.draftId});
  onProgress('publishing');return {publicationStatus:'submitted',published:false};
}}});
const cfg=await f.api('/api/settings'),firstErp=cfg.stores[0].erpKey;
f.app.preferences.update({revision:cfg.revision,
  erpConnections:[...cfg.erpConnections,{key:'second-erp',name:'第二个 ERP',browserKey:cfg.browsers[0].key},{key:'empty-erp',name:'未关联店铺 ERP',browserKey:cfg.browsers[0].key}],
  stores:cfg.stores.map((s,i)=>({...s,erpKey:i?'second-erp':firstErp}))});
const source=f.app.saveImage(fs.readFileSync(path.join(f.input,'CANVAS-A','01.png')));
const browser=await chromium.launch({channel:'msedge',headless:true});
const context=await browser.newContext({viewport:{width:1440,height:1050}});
await context.route('**/*',route=>new URL(route.request().url()).origin===f.base?route.continue():route.abort());
await context.addInitScript(source=>{
  for(const key of ['aplus_newbie_tour_v1','hyrule_result_tour_done','hyrule_veteran'])localStorage.setItem(key,'true');
  const key='hyrule_state_v13::temu::'+location.host;
  if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({generationMode:'fast',designScope:'main_and_6',prodName:'蓝色帆布装饰画',prodDesc:'单幅无框帆布画。',materialMeta:[{id:'subject',filename:'产品主体图.png',category:'产品主体图',url:source}],modelChoice:'gpt-image-2',imageSlots:Array(14).fill(null),activeKieTasks:[]}));
},source);
const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
const starts=[];
page.on('request',request=>{if(request.method()==='POST'&&/\/api\/temu\/erp\/batches\/[^/]+\/start$/.test(new URL(request.url()).pathname))starts.push(request.url());});
const output=path.join(f.dir,'screenshots');fs.mkdirSync(output);
const entry=()=>page.locator('#view-adventure-log [data-single-listing]');
async function open(){await entry().click();await page.locator('#singleListingForm').waitFor();}
async function choose(erp=firstErp,store='merchant-ca',mother='canvas-b'){
  await page.selectOption('#singleListingErp',erp);await page.selectOption('#singleListingStore',store);await page.selectOption('#singleListingMother',mother);
}
async function titles(code){await page.fill('[name=productCode]',code);await page.fill('[name=title]','Blue Canvas Wall Art');await page.fill('[name=englishTitle]','Blue Canvas Wall Art');}
async function design(productId){
  await page.goto(f.base+(productId?'/design?platform=temu&product='+encodeURIComponent(productId):'/temu'));
  await page.click('#nav-notes');
  await page.waitForFunction(()=>!document.querySelector('#view-adventure-log [data-single-listing]').disabled);
}
async function openLibraryVersion(productId,versionId){
  await page.goto(f.base+'/content?platform=temu&product='+encodeURIComponent(productId));
  await page.waitForFunction(id=>document.querySelector('#contentProduct')?.value===id&&!document.querySelector('#contentStore').disabled,productId);
  // 公共上下文和这份成品选择的店铺不同，防止测试误用最近选择而通过。
  await page.selectOption('#contentStore','merchant-ca');
  await page.waitForFunction(()=>!document.querySelector('#contentStore').disabled);
  const versions=page.locator('[data-version-select="temu"]');
  if(await versions.count())await versions.selectOption(versionId);
  const [imported]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname==='/api/temu/erp/import-generated'&&response.request().method()==='POST'),
    page.click('[data-action="list-version"][data-platform="temu"]')
  ]);
  assert.equal(imported.status(),200);
  // 商品库先经过素材交接页，再由目标页面恢复这份草稿及执行记录。
  await page.waitForURL(url=>url.pathname==='/temu/listings'&&!url.search);
}
try{
  await page.goto(f.base+'/temu');await page.waitForFunction(()=>document.querySelector('#prodName').value==='蓝色帆布装饰画');
  assert.equal(await entry().isDisabled(),true,'empty results cannot submit');
  await page.selectOption('#designScope','main_count');await page.selectOption('#mainImageCount','2');
  await page.click('#agentBtn');await page.click('#agentConfirmOk');
  await page.waitForFunction(()=>document.querySelector('#sopText').value.includes('【卖点图1】')&&!document.querySelector('#championsOverlay').classList.contains('show'));
  await page.click('#mainBtn');
  await page.waitForFunction(()=>activeKieTasks.length===0&&document.querySelectorAll('#galleryContainer .quest-slot img').length===2);
  if(await page.locator('#_ratingSkip').isVisible())await page.click('#_ratingSkip');
  await page.waitForFunction(()=>!document.querySelector('#view-adventure-log [data-single-listing]').disabled);
  await page.screenshot({path:path.join(output,'result-button.png')});
  await open();assert.equal(await page.locator('.single-listing-images img').count(),2);
  assert.equal(await page.locator('#singleListingSubmit').isDisabled(),true);
  await page.selectOption('#singleListingErp','empty-erp');assert.match(await page.textContent('#singleListingBinding'),/尚未绑定/);
  await choose();assert.deepEqual(await page.locator('#singleListingStore option').evaluateAll(es=>es.map(e=>e.value)),['','merchant-ca']);
  await page.selectOption('#singleListingErp','second-erp');assert.equal(await page.inputValue('#singleListingStore'),'');assert.equal(await page.inputValue('#singleListingMother'),'');
  assert.deepEqual(await page.locator('#singleListingStore option').evaluateAll(es=>es.map(e=>e.value)),['','merchant-other']);
  await page.selectOption('#singleListingStore','merchant-other');await page.selectOption('#singleListingMother','canvas-b');
  assert.match(await page.textContent('#singleListingBinding'),/987654332/);
  const productId=await page.evaluate(()=>WorkspaceDesignBoot.productId);
  const firstDraft=f.app.store.state.drafts.find(d=>d.platform==='temu'&&d.images?.length===2);
  const product=(await f.api('/api/workspace')).products.find(p=>p.id===productId);
  const version=product.versions.find(v=>v.source?.kind==='single-design'&&v.images?.length===2);
  assert.ok(firstDraft&&version);
  const initialTasks=Object.keys(f.app.store.state.tasks).sort();
  await openLibraryVersion(productId,version.id);
  await page.locator('#productRows .listing-row').first().waitFor();
  assert.equal(await page.inputValue('#erpConnection'),'second-erp');
  assert.equal(await page.inputValue('#targetStore'),'merchant-other');
  assert.equal(await page.inputValue('#batchMother'),'canvas-b');
  assert.equal(starts.length,0);assert.equal(f.writes.length,0);
  await design();await open();
  assert.equal(await page.inputValue('#singleListingStore'),'merchant-other');
  assert.equal(await page.inputValue('#singleListingMother'),'canvas-b');
  await page.click('#singleListingCheck');await page.getByText('店小秘已登录：fixture-merchant',{exact:true}).waitFor();
  await page.click('#singleListingSubmit');assert.equal(f.writes.length,0,'missing English title must block execution');
  await titles('SINGLE-PUBLISH');assert.equal(await page.inputValue('#singleListingMode'),'publish');
  await page.screenshot({path:path.join(output,'select-store-mother.png')});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.locator('#temuSharedDialog').evaluate(el=>el.scrollWidth<=el.clientWidth),'dialog must not overflow on narrow screens');
  await page.screenshot({path:path.join(output,'mobile-form.png')});await page.setViewportSize({width:1440,height:1050});
  await page.click('#singleListingSubmit');await page.waitForURL('**/temu/listings*');
  await page.waitForFunction(()=>document.querySelector('#batchState').textContent==='全部完成');
  assert.equal(f.writes.length,1);assert.deepEqual(publications,[{code:'SINGLE-PUBLISH',store:'merchant-other',mother:'987654332'}]);
  assert.equal(await page.inputValue('#erpConnection'),'second-erp');assert.equal(await page.inputValue('#targetStore'),'merchant-other');assert.equal(await page.inputValue('#batchMother'),'canvas-b');
  assert.match(await page.textContent('#executionRows'),/已提交 · 等待平台结果/);
  const job=(await f.api('/api/temu/erp/batches'))[0];assert.equal(job.rows[0].images.length,2);
  await page.reload();await page.waitForFunction(()=>document.querySelector('#batchState').textContent==='全部完成');assert.equal(publications.length,1);
  await page.screenshot({path:path.join(output,'submitted-progress.png')});

  // 两个入口重开均复用原草稿及执行记录，过程不再次提交。
  await openLibraryVersion(productId,version.id);
  await page.waitForFunction(()=>document.querySelector('#batchState')?.textContent==='全部完成');
  assert.equal(await page.inputValue('#targetStore'),'merchant-other');
  assert.equal(await page.inputValue('#batchMother'),'canvas-b');
  await design();await open();
  assert.equal(await page.inputValue('#singleListingErp'),'second-erp');
  assert.equal(await page.inputValue('#singleListingStore'),'merchant-other');
  assert.equal(await page.inputValue('#singleListingMother'),'canvas-b');
  assert.deepEqual(f.app.store.state.drafts.filter(d=>d.platform==='temu').map(d=>d.id),[firstDraft.id]);
  assert.deepEqual(Object.keys(f.app.store.state.tasks).sort(),initialTasks);
  assert.equal(starts.length,1);
  assert.deepEqual((await f.api('/api/temu/erp/batches')).map(b=>b.id),[job.id]);
  assert.equal(new URL(await page.locator('#singleListingProgress').getAttribute('href'),f.base).searchParams.get('batch'),job.id);
  await page.click('#singleListingProgress');await page.waitForURL('**/temu/listings*');
  await page.waitForFunction(()=>document.querySelector('#batchState').textContent==='全部完成');assert.equal(f.writes.length,1);assert.equal(publications.length,1);

  const secondProduct=await f.api('/api/workspace/products',{name:'同图的另一件商品',images:[source]});
  const secondVersion={id:'second-product-version',platform:'temu',status:'completed',images:version.images};
  await f.api('/api/workspace/products/'+secondProduct.id,{version:secondVersion});
  await openLibraryVersion(secondProduct.id,secondVersion.id);
  await page.locator('#productRows .listing-row').first().waitFor();
  assert.notEqual(await page.inputValue('#targetStore'),'merchant-other');
  assert.equal(f.writes.length,1);assert.equal(publications.length,1);

  // Draft-only submission goes to the chosen store/mother without publication.
  await design(productId);await open();await choose();await titles('SINGLE-DRAFT');await page.selectOption('#singleListingMode','draft');
  await page.click('#singleListingSubmit');await page.waitForURL('**/temu/listings*');
  await page.waitForFunction(()=>document.querySelector('#batchState').textContent==='全部完成');assert.equal(f.writes.length,2);assert.equal(publications.length,1);
  assert.equal(f.writes.at(-1).mother,'987654322');assert.equal(await page.inputValue('#executionMode'),'draft');

  // A mother changed while the dialog is open must be reviewed before any ERP action.
  await design(productId);await open();await titles('SINGLE-CHANGED');
  const current=await f.api('/api/settings');f.app.preferences.update({revision:current.revision,stores:current.stores.map(s=>s.key==='merchant-ca'?{...s,templates:s.templates.map(t=>t.key==='canvas-b'?{...t,draftId:'987654399'}:t)}:s)});
  await page.click('#singleListingSubmit');await page.waitForFunction(()=>document.querySelector('#singleListingStatus').textContent.includes('配置已变化'));assert.equal(f.writes.length,2);
  assert.match(await page.textContent('#singleListingBinding'),/987654399/);

  // Losing the start response leaves a single recoverable execution, never an automatic retry.
  let interruptedStarts=0;
  await page.route('**/api/temu/erp/batches/*/start',async route=>{interruptedStarts++;await route.abort('failed');});
  await page.click('#singleListingSubmit');await page.locator('#singleListingProgress:not([hidden])').waitFor();
  await page.waitForFunction(()=>document.querySelector('#singleListingStatus').textContent.includes('执行清单已保留'));
  assert.equal(interruptedStarts,1);assert.equal(await page.locator('#singleListingSubmit').isDisabled(),true);assert.equal(f.writes.length,2);
  await page.unroute('**/api/temu/erp/batches/*/start');await page.click('#singleListingProgress');await page.locator('#startBatch').waitFor();
  await page.click('#startBatch');await page.waitForFunction(()=>document.querySelector('#batchState').textContent==='全部完成');assert.equal(f.writes.length,3);assert.equal(publications.length,1);

  // Saved drafts have the same shortcut, and an empty configuration remains actionable.
  await design(productId);await page.evaluate(()=>openLocalDraftEditor());await page.locator('[data-list]').waitFor();await page.click('[data-list]');await page.locator('#singleListingForm').waitFor();
  await choose();await titles('RECHECK-BINDING');
  await page.locator('#temuSharedDialog [data-close]').click();
  const oldMother=await f.api('/api/settings');
  f.app.preferences.update({revision:oldMother.revision,stores:oldMother.stores.map(store=>store.key==='merchant-ca'
    ? {...store,templates:store.templates.filter(mother=>mother.key==='canvas-b').map(mother=>({...mother,draftId:'987654388'}))}:store)});
  await openLibraryVersion(productId,version.id);
  await page.locator('#productRows .listing-row').first().waitFor();
  assert.equal(await page.inputValue('#targetStore'),'merchant-ca');
  assert.equal(await page.inputValue('#batchMother'),'','已更换的唯一母稿仍需重新选择');
  assert.match(await page.textContent('#listingNotice'),/母稿.*重新选择/);
  await design(productId);await open();
  assert.equal(await page.inputValue('#singleListingMother'),'');
  assert.equal(await page.locator('#singleListingSubmit').isDisabled(),true);
  assert.match(await page.textContent('#singleListingStatus'),/母稿.*重新选择/);
  await choose();
  await page.locator('#temuSharedDialog [data-close]').click();
  const priorSettings=await f.api('/api/settings');
  f.app.preferences.update({revision:priorSettings.revision,stores:priorSettings.stores.filter(store=>store.key!=='merchant-ca')});
  await design(productId);await open();
  assert.equal(await page.inputValue('#singleListingStore'),'');
  assert.equal(await page.inputValue('#singleListingMother'),'');
  assert.equal(await page.locator('#singleListingSubmit').isDisabled(),true);
  assert.match(await page.textContent('#singleListingStatus'),/店铺.*重新选择/);
  assert.equal(f.writes.length,3);assert.equal(publications.length,1);
  const finalConfig=await f.api('/api/settings');f.app.preferences.update({revision:finalConfig.revision,stores:[],erpConnections:[]});
  await page.click('#singleListingRefresh');await page.waitForFunction(()=>document.querySelector('#singleListingBinding').textContent.includes('尚未绑定可上架的 ERP'));
  assert.equal(await page.locator('#singleListingSubmit').isDisabled(),true);assert.ok(await page.getByRole('link',{name:'管理 ERP、店铺与母稿'}).isVisible());
  assert.deepEqual(errors,[]);
  console.log('Single-design direct listing passed: generated images, linked selectors, draft/publish, history recovery, duplicate protection, changed bindings, network failure, saved drafts and mobile. Fixtures only.');
}catch(error){
  console.error('页面复测失败',page.url(),errors,await page.locator('#listingNotice:not([hidden]),#singleListingStatus,#batchState').allTextContents());
  await page.screenshot({path:path.join(output,'failure.png')});throw error;
}
finally{await browser.close();await f.close();assert.equal(fs.existsSync(f.dir),false);}
