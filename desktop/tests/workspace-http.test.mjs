import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {createWorkbench} from '../src/server.mjs';
import {writeWorkbook} from '../src/workbook.mjs';

async function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-http-')),calls={images:0,plans:0,erpWrites:0,publications:0,collections:0};
  const unexpected=name=>async()=>{calls[name]++;throw new Error('Unexpected external operation: '+name);};
  const app=createWorkbench({dataDirectory:path.join(directory,'data'),configuration:{WORKBENCH_FRESH:'true'},provider:unexpected('images'),planner:unexpected('plans'),sourcingClient:unexpected('collections'),collectionAdapter:{preflight:unexpected('collections'),importProduct:unexpected('collections')},erpAdapter:{runDraft:unexpected('erpWrites'),publishDraft:unexpected('publications')}});
  app.preferences.update({revision:0,browsers:[{key:'browser-one',type:'chrome',name:'独立浏览器',debugPort:9355}],erpConnections:[{key:'erp-one',provider:'dianxiaomi',name:'店小秘',browserKey:'browser-one'}],stores:[{key:'temu-one',platform:'temu',expectedStore:'Temu 店',expectedSite:'加拿大站',erpKey:'erp-one',templates:[{key:'mother-one',name:'已验证原母稿',draftId:'123456789'}]},{key:'amazon-one',platform:'amazon',expectedStore:'Amazon 店',expectedSite:'美国站',erpKey:'erp-one',templates:[]}]});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.server.address().port;
  const session=await fetch(base+'/api/session').then(r=>r.json());
  const request=async(route,{method='GET',data,token=session.token,headers={}}={})=>{
    const response=await fetch(base+route,{method,headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Workbench-Token':token}:{}),...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});
    const body=response.headers.get('content-type')?.includes('json')?await response.json():await response.text();
    return {status:response.status,body};
  };
  const post=(route,data,options={})=>request(route,{method:'POST',data,...options});
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));fs.rmSync(directory,{recursive:true,force:true});});
  return {app,directory,calls,request,post,base};
}
const noExternalCalls=calls=>assert.deepEqual(calls,{images:0,plans:0,erpWrites:0,publications:0,collections:0});

test('M04 内容制作的 Temu 裂变使用商品原图，成品入口仍核对指定成品',async t=>{
  const f=await fixture(t);
  const image=async(size,color)=>f.app.saveImage(await sharp({create:{width:size,height:size,channels:3,background:color}}).png().toBuffer());
  const original=await image(160,'#4065ad'),finished=await image(1024,'#dd8100');
  const {body:product}=await f.post('/api/workspace/products',{name:'原图裂变测试画',description:'单幅蓝色挂画',productCode:'ART-01',images:[original]});
  const selected=await f.post('/api/workspace/context',{productId:product.id,storeKey:'temu-one',platform:'temu'});
  assert.equal(selected.status,200);
  const context=await chromium.launchPersistentContext(path.join(f.directory,'edge'),{channel:'msedge',headless:true,serviceWorkers:'block',env:{...process.env,TEMP:f.directory,TMP:f.directory}});
  try{
    await context.route('**/*',route=>new URL(route.request().url()).origin===f.base?route.continue():route.abort());
    const page=await context.newPage();
    const openContent=async()=>{
      await page.goto(f.base+'/content');
      await page.waitForFunction(id=>document.querySelector('#contentProduct')?.value===id,product.id);
    };
    const sourceRows=page.locator('#productInputs [data-product]'),reviewRows=page.locator('#productRows .listing-row');
    const checkFission=async()=>{
      await openContent();
      const [handoff]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname==='/api/workspace/listing-source'),
        page.click('#openBatchDesign')
      ]);
      assert.equal(handoff.status(),200,await handoff.text());
      await page.waitForFunction(()=>document.querySelector('#productInputs [data-product],#productRows .listing-row,.platform-capability-note[role=alert]'));
      const alert=await page.locator('.platform-capability-note[role=alert]').allTextContents();
      assert.equal(await sourceRows.count(),1,'应有一行原图输入；成品行 '+await reviewRows.count()+'；'+alert.join(''));
      assert.equal(await reviewRows.count(),0);
      assert.equal(await sourceRows.locator('[data-field=name]').inputValue(),product.name);
      assert.equal(await sourceRows.locator('[data-field=description]').inputValue(),product.description);
      assert.equal(await sourceRows.locator('[data-field=productCode]').inputValue(),product.productCode);
      assert.deepEqual(await sourceRows.locator('img').evaluateAll(images=>images.map(img=>img.getAttribute('src'))),[original]);
      assert.equal(f.app.store.state.drafts.length,0);
      assert.equal(f.app.products.list().length,0);
    };
    await t.test('仅有一张原图',checkFission);
    const version={id:'m04-finished',platform:'temu',status:'completed',images:[finished]};
    assert.equal((await f.post('/api/workspace/products/'+product.id,{version})).status,200);
    await t.test('同一商品已有成品，仍从原图重新裂变，保存批次后归入原商品',async()=>{
      await checkFission();
      await page.locator('#productInputs [data-field=count]').fill('3');
      const [saved]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname==='/api/products'&&response.request().method()==='POST'),
        page.click('#createBatch')
      ]);
      const batch=await saved.json();
      assert.equal(saved.status(),200,JSON.stringify(batch));
      assert.equal(batch.phase,'draft');
      assert.equal(batch.storeKey,'temu-one');
      assert.equal(batch.products.length,1);
      assert.equal(batch.products[0].count,3);
      assert.equal(batch.products[0].templateKey,'mother-one');
      assert.deepEqual(batch.products[0].images.map(img=>img.url),[original]);
      const catalog=(await f.request('/api/workspace')).body.products;
      assert.deepEqual(catalog.map(p=>p.id),[product.id]);
      assert.ok(catalog[0].versions.some(v=>v.source?.batchId===batch.id));
      await page.goto(f.base+'/products');
      await page.locator('.ws-product-card').first().waitFor();
      assert.equal(await page.locator('.ws-product-card').count(),1);
    });
    await t.test('点击已有成品上架，仍进入成品核对',async()=>{
      await openContent();
      const versions=page.locator('[data-action="version-select"][data-platform="temu"]');
      if(await versions.count())await versions.selectOption(version.id);
      await page.click('[data-action="list-version"][data-platform="temu"]');
      await reviewRows.first().waitFor();
      assert.equal(await reviewRows.count(),1);
      assert.deepEqual(f.app.store.state.drafts.map(draft=>draft.images),[[finished]]);
    });
    noExternalCalls(f.calls);
    assert.equal(f.app.store.state.charges.length,0);
    assert.equal(f.app.erp.list().length,0);
  }finally{await context.close();}
});

test('H05 旧设计客户端和并发写入不能覆盖最新的商品资料',async t=>{
  const f=await fixture(t),source={kind:'single-design'};
  const original={name:'小台灯',description:'20 cm',images:[{url:'/media/old.png'}]};
  const created=await f.post('/api/workspace/products',original);
  assert.equal(created.status,201);
  assert.equal(created.body.sourceRevision,undefined);
  const route='/api/workspace/products/'+created.body.id;
  async function designRevision(){
    const page=await f.request('/design?platform=amazon&product='+created.body.id);
    assert.equal(page.status,200);
    const boot=JSON.parse(page.body.match(/window\.WorkspaceDesignBoot=(.*?)<\/script>/)[1]);
    return boot.product.sourceRevision;
  }
  const base=await designRevision();
  assert.deepEqual(Object.keys(base).sort(),['description','images','name']);
  const stored=fs.readFileSync(f.app.store.file);
  for(const fields of [{},original]){
    const checked=await f.post(route,{...fields,source,expectedSourceRevision:base});
    assert.equal(checked.status,200);
    assert.equal(checked.body.updatedAt,created.body.updatedAt);
  }
  assert.deepEqual(fs.readFileSync(f.app.store.file),stored);

  // 两个窗口从同一基线提交修改，只有先被受理的请求可以更新商品。
  const outcomes=await Promise.all(['大台灯','床头灯'].map(name=>f.post(route,{name,source,expectedSourceRevision:base})));
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
  const winner=outcomes.find(r=>r.status===200).body;
  assert.notEqual(winner.sourceRevision.name,base.name);
  assert.equal(winner.sourceRevision.description,base.description);
  assert.equal(winner.sourceRevision.images,base.images);

  const corrected=await f.post(route,{description:'40 cm',images:[{url:'/media/new.png'}]});
  assert.equal(corrected.status,200);
  assert.equal(corrected.body.sourceRevision,undefined);
  const current=await designRevision();
  assert.equal(current.name,winner.sourceRevision.name);
  assert.notEqual(current.description,base.description);
  assert.notEqual(current.images,base.images);
  const afterEdit=fs.readFileSync(f.app.store.file);
  for(const expectedSourceRevision of [undefined,{name:current.name},base,{...current,description:base.description},{...current,images:base.images}]){
    const rejected=await f.post(route,{...original,source,expectedSourceRevision});
    assert.equal(rejected.status,409);
    assert.match(rejected.body.error,/刷新.*核对/);
  }
  assert.deepEqual(fs.readFileSync(f.app.store.file),afterEdit);
  noExternalCalls(f.calls);
});

test('H02 中文商品子目录移出再导入时保留原档案、货号和平台成品',async t=>{
  const f=await fixture(t),folder=path.join(f.directory,'原图');
  const png=color=>sharp({create:{width:16,height:16,channels:3,background:color}}).png().toBuffer();
  async function addFolder(name,color){
    const productDir=path.join(folder,name);
    fs.mkdirSync(productDir,{recursive:true});
    fs.writeFileSync(path.join(productDir,'商品资料.txt'),name+'的原始资料');
    fs.writeFileSync(path.join(productDir,'原图.png'),await png(color));
  }
  async function importProducts(sourceFolder=folder){
    const response=await f.post('/api/workspace/import-folder',{folder:sourceFolder});
    assert.equal(response.status,200,JSON.stringify(response.body));
    return response.body.products;
  }
  async function originalColor(product){
    const response=await fetch(new URL(product.images[0].url,f.base));
    assert.equal(response.status,200);
    const pixels=await sharp(Buffer.from(await response.arrayBuffer())).removeAlpha().raw().toBuffer();
    return [...pixels.subarray(0,3)];
  }
  await addFolder('乙','#0000ff');
  await addFolder('甲','#ff0000');
  const initial=await importProducts();
  assert.equal(initial.length,2);
  const first=initial.find(p=>p.name==='甲'),second=initial.find(p=>p.name==='乙');
  assert.notEqual(first.id,second.id);
  assert.notEqual(first.productCode,second.productCode);
  assert.deepEqual(await originalColor(first),[255,0,0]);
  assert.deepEqual(await originalColor(second),[0,0,255]);
  const versions=[];
  for(const [platform,color] of [['amazon','#00ff00'],['temu','#ffff00']]){
    versions.push({id:'乙-'+platform,platform,status:'completed',images:[{url:f.app.saveImage(await png(color)),kind:'main'}]});
  }
  const saved=await f.post('/api/workspace/products/'+second.id,{versions});
  assert.equal(saved.status,200);
  assert.deepEqual(saved.body.versions.map(v=>v.platform).sort(),['amazon','temu']);

  const outside=path.join(f.directory,'暂存乙');
  fs.renameSync(path.join(folder,'乙'),outside);
  const remaining=await importProducts();
  assert.equal(remaining.length,1);
  assert.equal(remaining[0].id,first.id,'重导的甲必须仍落在甲的原档案');
  assert.equal(remaining[0].productCode,first.productCode);
  assert.deepEqual(await originalColor(remaining[0]),[255,0,0]);
  assert.deepEqual(remaining[0].versions,[]);
  const library=(await f.request('/api/workspace')).body.products;
  assert.equal(library.length,2);
  assert.deepEqual(library.find(p=>p.id===second.id),saved.body,'移出的乙应完整保留原图、资料及两个平台的成品');
  assert.deepEqual(library.map(p=>p.name).sort(),['乙','甲']);

  await addFolder('丙','#ffffff');
  const third=(await importProducts()).find(p=>p.name==='丙');
  assert.ok(third&&!initial.some(p=>p.id===third.id||p.productCode===third.productCode),'新商品不能复用保留中的档案或货号');
  fs.renameSync(outside,path.join(folder,'乙'));
  const returned=await importProducts();
  assert.equal(returned.length,3);
  for(const original of [first,second,third]){
    const current=returned.find(p=>p.name===original.name);
    assert.equal(current.id,original.id);
    assert.equal(current.productCode,original.productCode);
  }
  const restored=returned.find(p=>p.id===second.id);
  assert.deepEqual(await originalColor(restored),[0,0,255]);
  assert.deepEqual(restored.versions,saved.body.versions);
  const directFolder=path.join(folder,'甲');
  const [direct]=await importProducts(process.platform==='win32'?directFolder.toLowerCase():directFolder);
  assert.equal(direct.id,first.id);
  assert.equal(direct.productCode,first.productCode);
  assert.equal((await f.request('/api/workspace')).body.products.length,3);
  noExternalCalls(f.calls);
});

test('H02 旧版 Excel 固定货号的标题与新目录同名、同图时保留原成品归属',async t=>{
  const f=await fixture(t),folder=path.join(f.directory,'货号与中文目录');
  const fixedFolder=path.join(folder,'P001'),newFolder=path.join(folder,'甲'),sheet=path.join(folder,'商品.xlsx');
  fs.mkdirSync(fixedFolder,{recursive:true});
  const image=await sharp({create:{width:16,height:16,channels:3,background:'#5077aa'}}).png().toBuffer();
  fs.writeFileSync(path.join(fixedFolder,'原图.png'),image);
  writeWorkbook([{productCode:'P001',title:'甲',englishTitle:'Fixed item'}],sheet);
  const imported=await f.post('/api/workspace/import-folder',{folder});
  assert.equal(imported.status,200,JSON.stringify(imported.body));
  const [fixed]=imported.body.products;
  assert.equal(fixed.name,'甲');
  assert.equal(fixed.productCode,'P001');

  // 还原旧版的主键和来源字段；其余资料仍来自真实 Excel 导入。
  const sourceFolder=imported.body.sourceFolder;
  const legacyId='local_'+createHash('sha256').update(sourceFolder+'\nP001').digest('hex').slice(0,24);
  const records=f.app.store.state.workspace.products;
  const legacy={...records[fixed.id],id:legacyId,source:{kind:'local-folder',folder:sourceFolder,productCode:'P001'}};
  delete records[fixed.id];
  records[legacyId]=legacy;
  f.app.store.save();
  const versions=['amazon','temu'].map(platform=>({id:'P001-'+platform,platform,status:'completed',images:[{url:f.app.saveImage(image),kind:'main'}]}));
  const saved=await f.post('/api/workspace/products/'+legacyId,{versions});
  assert.equal(saved.status,200);
  assert.deepEqual(saved.body.versions.map(version=>version.platform).sort(),['amazon','temu']);

  fs.renameSync(sheet,path.join(f.directory,'移出的商品.xlsx'));
  fs.mkdirSync(newFolder);
  fs.copyFileSync(path.join(fixedFolder,'原图.png'),path.join(newFolder,'原图.png'));
  const again=await f.post('/api/workspace/import-folder',{folder});
  assert.equal(again.status,200,JSON.stringify(again.body));
  assert.equal(again.body.products.length,2);
  const fixedResult=again.body.products.find(item=>item.name==='P001');
  const newResult=again.body.products.find(item=>item.name==='甲');
  assert.equal(fixedResult.productCode,'P001');
  assert.notEqual(newResult.id,legacyId,'新目录不能沿用同标题的旧档案');
  assert.notEqual(newResult.id,fixedResult.id);
  assert.notEqual(newResult.productCode,fixedResult.productCode);
  assert.deepEqual(newResult.versions,[]);
  const library=(await f.request('/api/workspace')).body.products;
  const original=library.find(item=>item.id===legacyId);
  assert.equal(original.productCode,'P001');
  assert.deepEqual(original.versions,saved.body.versions);
  assert.deepEqual(library.filter(item=>item.versions.length).map(item=>item.id),[legacyId]);
  noExternalCalls(f.calls);
});

test('workspace mutation routes require a same-origin local session, including import and listing handoff',async t=>{
  const f=await fixture(t);
  for(const [route,data] of [
    ['/api/workspace/products',{name:'拒绝保存'}],
    ['/api/workspace/context',{platform:'temu'}],
    ['/api/workspace/design-state?key=blank:amazon',{data:{name:'拒绝保存'}}],
    ['/api/workspace/ui-state?key=listing:intake',{data:{products:[]}}],
    ['/api/workspace/import-folder',{folder:'C:\\missing'}],
    ['/api/workspace/listing-source',{productId:'missing',platform:'temu'}]
  ])assert.equal((await f.post(route,data,{token:null})).status,403,route);
  assert.equal((await f.post('/api/workspace/products',{name:'拒绝保存'},{headers:{Origin:'https://untrusted.invalid'}})).status,403);
  assert.equal((await f.request('/api/workspace',{headers:{Origin:'https://untrusted.invalid'}})).status,403);
  assert.equal((await f.request('/api/workspace')).body.products.length,0);
  noExternalCalls(f.calls);
});

test('shared HTTP selections and page drafts reject stale writes and immediately observe connection changes',async t=>{
  const f=await fixture(t);
  const created=await f.post('/api/workspace/products',{name:'共享商品',description:'商品事实',images:[]});assert.equal(created.status,201);
  const selected=await f.post('/api/workspace/context',{revision:0,productId:created.body.id,storeKey:'amazon-one'});assert.equal(selected.status,200);assert.equal(selected.body.platform,'amazon');
  const stale=await f.post('/api/workspace/context',{revision:0,platform:'temu'});assert.equal(stale.status,409);
  const designKey=encodeURIComponent(created.body.id+':amazon');
  assert.equal((await f.post('/api/workspace/design-state?key='+designKey,{revision:0,data:{design_scope:'main_6_old_aplus'}})).status,200);
  assert.equal((await f.post('/api/workspace/design-state?key='+designKey,{revision:0,data:{design_scope:'main_only'}})).status,409);
  assert.equal((await f.post('/api/workspace/ui-state?key=listing:intake',{revision:0,data:{products:[{productCode:'ONE'}]}})).status,200);
  assert.equal((await f.post('/api/workspace/ui-state?key=listing:intake',{revision:0,data:{products:[]}})).status,409);
  const before=(await f.request('/api/settings')).body;
  const stores=before.stores.map(s=>s.key==='amazon-one'?{...s,expectedStore:'已重命名 Amazon 店',expectedSite:'加拿大站'}:s);
  const saved=await f.post('/api/settings',{revision:before.revision,stores});assert.equal(saved.status,200,JSON.stringify(saved.body));
  const view=(await f.request('/api/workspace')).body,shop=view.stores.find(s=>s.key==='amazon-one');
  assert.equal(shop.expectedStore,'已重命名 Amazon 店');assert.equal(shop.expectedSite,'加拿大站');assert.equal(shop.executionSupported,false);
  assert.equal(view.context.storeKey,'amazon-one');assert.equal(view.context.productId,created.body.id);
  const key='listing:review:550e8400-e29b-41d4-a716-446655440000';
  assert.equal((await f.post('/api/workspace/ui-state?key='+key,{data:{rows:[],GB_APP_KEY:'do-not-store'}})).status,400);
  assert.ok(!fs.readFileSync(f.app.store.file,'utf8').includes('do-not-store'));
  noExternalCalls(f.calls);
});

test('reading the shared library and opening historical content never mutates or resubmits old work',async t=>{
  const f=await fixture(t),at='2026-11-19T00:00:00.000Z';
  f.app.store.state.productBatches.legacy={id:'legacy',label:'旧成功批次',platform:'temu',phase:'completed',site:'加拿大站',createdAt:at,connectionBinding:{browserConfig:{key:'historic-browser'}},products:[{id:'legacy-product',name:'桌面商品',description:'原始商品事实',images:[],count:1,status:'completed'}]};
  f.app.store.state.tasks['agent_tasks/history']={status:'running',payload:{agent_task_id:'history',product_name:'历史单品',product_desc:'正在运行记录',platform:'amazon'},createdAt:at};
  f.app.store.state.drafts.push({id:'legacy-draft',title:'旧图草稿',platform:'amazon',images:[],createdAt:at});
  f.app.store.save();
  const before=fs.readFileSync(f.app.store.file),erpBefore=fs.readFileSync(path.join(f.directory,'data/erp/state.json'));
  for(let i=0;i<2;i++){
    const response=await f.request('/api/workspace');assert.equal(response.status,200);
    assert.equal(response.body.tasks.find(row=>row.id==='product-batch:legacy').status,'completed');
    assert.equal(response.body.tasks.find(row=>row.id==='design:history').status,'running');
    assert.equal(response.body.tasks.find(row=>row.id==='product-batch:legacy').url,'/temu/listings?product=legacy');
    assert.equal((await f.request('/design?platform=amazon&product='+encodeURIComponent('single-design:history'))).status,200);
  }
  assert.deepEqual(fs.readFileSync(f.app.store.file),before);assert.deepEqual(fs.readFileSync(path.join(f.directory,'data/erp/state.json')),erpBefore);
  noExternalCalls(f.calls);
});

test('listing handoff reuses local Temu results idempotently without generating, billing, or submitting ERP',async t=>{
  const f=await fixture(t),png=await sharp({create:{width:1024,height:1024,channels:3,background:'#ead9c3'}}).png().toBuffer(),image=f.app.saveImage(png);
  const created=(await f.post('/api/workspace/products',{name:'统一上架商品',description:'已完成图片',images:[image]})).body;
  const version={id:'single:completed-temu',platform:'temu',status:'completed',images:[{url:image,slot:0,kind:'main'}],source:{kind:'single-design',id:'completed-temu'}};
  assert.equal((await f.post('/api/workspace/products/'+created.id,{version})).status,200);
  const first=await f.post('/api/workspace/listing-source',{productId:created.id,platform:'temu'});assert.equal(first.status,200,JSON.stringify(first.body));
  const repeated=await f.post('/api/workspace/listing-source',{productId:created.id,platform:'temu'});assert.equal(repeated.status,200);assert.equal(repeated.body.draftId,first.body.draftId);
  assert.equal(f.app.store.state.drafts.length,1);assert.deepEqual(f.app.store.state.drafts[0].images,[image]);assert.equal(f.app.store.state.drafts[0].published,false);
  assert.equal((await f.request('/api/workspace')).body.products.find(p=>p.id===created.id).versions.length,1);
  assert.equal(f.app.store.state.charges.length,0);assert.equal(f.app.erp.list().length,0);
  // The existing runner remains the gate even if callers bypass the UI selector.
  const preview=await f.post('/api/temu/erp/import-generated',{draftId:first.body.draftId});assert.equal(preview.status,200);
  const refused=await f.post('/api/temu/erp/prepare',{previewId:preview.body.id,storeKey:'amazon-one',rows:[]});assert.equal(refused.status,409);
  const productBatch=await f.post('/api/products',{platform:'amazon',storeKey:'amazon-one'});assert.equal(productBatch.status,409);
  noExternalCalls(f.calls);
});

test('Temu 两个入口并发复用同一套竖图草稿，不按相同图片串商品或版本',async t=>{
  const f=await fixture(t);
  const bytes=await sharp({create:{width:1152,height:1536,channels:3,background:'#decabb'}}).png().toBuffer();
  const image=f.app.saveImage(bytes),productRoute='/api/workspace/products';
  const a=(await f.post(productRoute,{name:'商品 A',images:[image]})).body;
  const b=(await f.post(productRoute,{name:'商品 B',images:[image]})).body;
  async function addVersion(product,versionId){
    const version={id:versionId,platform:'temu',status:'completed',images:[{url:image,kind:'main',width:1152,height:1536,ratio:'3:4'}]};
    assert.equal((await f.post(productRoute+'/'+product.id,{version})).status,200);
  }
  const catalog=(product,versionId)=>f.post('/api/workspace/listing-source',{productId:product.id,platform:'temu',versionId});
  const design=(product,versionId,id)=>f.post('/api/drafts',{id,workspaceProductId:product.id,workspaceVersionId:versionId,platform:'temu',image_ratio:'3:4',title:product.name,images:[image],skus:[]});
  await addVersion(a,'portrait-one');
  await addVersion(a,'portrait-two');
  await addVersion(b,'portrait-one');
  const [edited,opened,reopened]=await Promise.all([design(a,'portrait-one'),catalog(a,'portrait-one'),design(a,'portrait-one')]);
  for(const result of [edited,opened,reopened])assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(opened.body.draftId,edited.body.id);
  assert.equal(reopened.body.id,edited.body.id);
  assert.equal(f.app.store.state.drafts.length,1);
  assert.equal(f.app.store.state.drafts[0].imageRatio,'3:4');

  assert.equal((await f.post(productRoute+'/'+a.id,{name:'更正后的商品 A',description:'补充资料'})).status,200);
  assert.equal((await catalog(a,'portrait-one')).body.draftId,edited.body.id);
  const otherVersion=await catalog(a,'portrait-two'),otherProduct=await catalog(b,'portrait-one');
  for(const result of [otherVersion,otherProduct])assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(new Set([edited.body.id,otherVersion.body.draftId,otherProduct.body.draftId]).size,3);
  assert.equal((await design(b,'portrait-one',edited.body.id)).status,409);
  assert.equal(f.app.store.state.drafts.length,3);
  assert.equal((await design(b,'portrait-one')).body.id,otherProduct.body.draftId);
  noExternalCalls(f.calls);
});

test('Temu 旧设计草稿的商品和成品版本都能确认时才恢复原编号',async t=>{
  const f=await fixture(t);
  const image=f.app.saveImage(await sharp({create:{width:1024,height:1024,channels:3,background:'#aabbaa'}}).png().toBuffer());
  const product=(await f.post('/api/workspace/products',{name:'历史商品',images:[image]})).body;
  const versionId='previous-version',draft={platform:'temu',image_ratio:'1:1',title:'旧图',images:[image],skus:[]};
  await f.post('/api/workspace/products/'+product.id,{version:{id:versionId,platform:'temu',status:'completed',images:[image]}});
  const older=(await f.post('/api/drafts',draft)).body;
  const handoff=()=>f.post('/api/workspace/listing-source',{productId:product.id,platform:'temu',versionId});
  const adapter={draftId:older.id,draftFingerprint:JSON.stringify([image]),workspaceVersion:{productId:product.id,id:versionId}};
  assert.equal((await f.post('/api/workspace/design-state?key=blank:temu',{revision:0,data:{adapter}})).status,200);
  const restored=await handoff();
  assert.equal(restored.status,200);
  assert.equal(restored.body.draftId,older.id);

  const other=(await f.post('/api/workspace/products',{name:'另一商品',images:[image]})).body;
  await f.post('/api/workspace/products/'+other.id,{version:{id:versionId,platform:'temu',status:'completed',images:[image]}});
  const unresolved=(await f.post('/api/drafts',draft)).body;
  assert.equal((await f.post('/api/workspace/design-state?key=blank:temu',{revision:1,data:{adapter:{draftId:unresolved.id,draftFingerprint:adapter.draftFingerprint}}})).status,200);
  const independent=await f.post('/api/workspace/listing-source',{productId:other.id,platform:'temu',versionId});
  assert.equal(independent.status,200);
  assert.ok(![older.id,unresolved.id].includes(independent.body.draftId));
  noExternalCalls(f.calls);
});

test('Amazon versions never become Temu drafts or enter the Temu executor through platform selection',async t=>{
  const f=await fixture(t),png=await sharp({create:{width:1464,height:600,channels:3,background:'#aaaaff'}}).png().toBuffer(),image=f.app.saveImage(png);
  const created=(await f.post('/api/workspace/products',{name:'Amazon A+',images:[image]})).body;
  await f.post('/api/workspace/products/'+created.id,{version:{id:'single:amazon-finished',platform:'amazon',status:'completed',images:[{url:image,kind:'aplus',originalImageUrl:image}]}});
  const before=fs.readFileSync(f.app.store.file);
  const handoff=await f.post('/api/workspace/listing-source',{productId:created.id,platform:'amazon'});assert.equal(handoff.status,200);assert.equal(handoff.body.executionSupported,false);assert.equal(handoff.body.draftId,undefined);
  assert.deepEqual(fs.readFileSync(f.app.store.file),before);
  assert.equal((await f.post('/api/workspace/listing-source',{productId:created.id,platform:'temu',versionId:'single:amazon-finished'})).status,400);
  await f.post('/api/workspace/products/'+created.id,{version:{id:'wrong-shape',platform:'temu',status:'completed',images:[image]}});
  assert.equal((await f.post('/api/workspace/listing-source',{productId:created.id,platform:'temu',versionId:'wrong-shape'})).status,400);
  assert.equal(f.app.store.state.drafts.length,0);assert.equal(f.app.erp.list().length,0);noExternalCalls(f.calls);
});

test('a saved single design and its live task share one version while retaining original exports and slot zero',async t=>{
  const f=await fixture(t),created=(await f.post('/api/workspace/products',{name:'共享版本商品',images:[]})).body;
  f.app.store.state.tasks['agent_tasks/single-live']={status:'completed',payload:{agent_task_id:'single-live',workspace_product_id:created.id,product_name:created.name,product_desc:'同一商品',platform:'amazon'},singleDesign:{phase:'generating',tasks:[{taskId:'image-live',slot:0}]}};
  f.app.store.state.tasks['hyrule_tasks/image-live']={status:'completed',imageUrl:'/media/output.png',originalImageUrl:'/media/original.png'};
  const live=(await f.request('/api/workspace')).body.products.find(p=>p.id===created.id);
  assert.equal(live.versions[0].id,'single:single-live');assert.equal(live.versions[0].images[0].slot,'0');
  const version={id:'single:single-live',platform:'amazon',status:'completed',source:{kind:'single-design',id:'single-live'},images:[{url:'/media/output.png',originalImageUrl:'/media/original.png',kind:'aplus',slot:0,width:1464,height:600}]};
  assert.equal((await f.post('/api/workspace/products/'+created.id,{version})).status,200);
  const saved=(await f.request('/api/workspace')).body.products.find(p=>p.id===created.id);
  assert.equal(saved.versions.length,1);assert.equal(saved.versions[0].images[0].kind,'aplus');assert.equal(saved.versions[0].images[0].slot,'0');assert.equal(saved.versions[0].images[0].originalImageUrl,'/media/original.png');
  noExternalCalls(f.calls);
});

test('listing source checks the actual group platform before returning a Temu handoff',async t=>{
  const f=await fixture(t),created=(await f.post('/api/workspace/products',{name:'跨平台引用检查',images:[]})).body;
  f.app.store.state.multisets['amazon-group']={id:'amazon-group',source:{platform:'amazon',product_name:'Amazon旧套图'},count:1,slots:[{slot:0}],sets:[],recommendation:{status:'completed'},createdAt:'2026-11-19T00:00:00Z'};
  await f.post('/api/workspace/products/'+created.id,{version:{id:'wrong-source-platform',platform:'temu',status:'completed',images:['/media/reference.png'],source:{kind:'multiset',id:'amazon-group'}}});
  const result=await f.post('/api/workspace/listing-source',{productId:created.id,platform:'temu',versionId:'wrong-source-platform'});
  assert.equal(result.status,400,JSON.stringify(result.body));assert.equal(f.app.store.state.drafts.length,0);noExternalCalls(f.calls);
});

test('partial or failed single-design results cannot enter listing, while saved legacy image drafts remain usable',async t=>{
  const f=await fixture(t),png=await sharp({create:{width:1024,height:1024,channels:3,background:'#ccbbaa'}}).png().toBuffer(),first=f.app.saveImage(png),second=f.app.saveImage(png);
  const created=(await f.post('/api/workspace/products',{name:'两张图片的完整商品',images:[first]})).body;
  f.app.store.state.tasks['agent_tasks/incomplete']={status:'completed',payload:{agent_task_id:'incomplete',workspace_product_id:created.id,product_name:created.name,platform:'temu'},singleDesign:{phase:'generating',tasks:[{taskId:'first-image',slot:0},{taskId:'second-image',slot:1}]}};
  f.app.store.state.tasks['hyrule_tasks/first-image']={status:'completed',imageUrl:first};
  f.app.store.state.tasks['hyrule_tasks/second-image']={status:'running'};
  const handoff=()=>f.post('/api/workspace/listing-source',{productId:created.id,platform:'temu',versionId:'single:incomplete'});
  const partial=(await f.request('/api/workspace')).body.products.find(p=>p.id===created.id).versions[0];
  assert.equal(partial.images.length,1);assert.equal(partial.status,'generating');assert.equal((await handoff()).status,409);
  // A client-side status alone cannot override the authoritative child tasks.
  await f.post('/api/workspace/products/'+created.id,{version:{id:'single:incomplete',platform:'temu',status:'completed',images:[first],source:{kind:'single-design',id:'incomplete'}}});
  assert.equal((await handoff()).status,409);
  f.app.store.state.tasks['hyrule_tasks/second-image']={status:'failed'};assert.equal((await handoff()).status,409);
  f.app.store.state.tasks['hyrule_tasks/second-image']={status:'completed',imageUrl:second};assert.equal((await handoff()).status,409,'a partial saved export must not become complete just because the second task finished');
  assert.equal(f.app.store.state.drafts.length,0);
  await f.post('/api/workspace/products/'+created.id,{version:{id:'single:incomplete',platform:'temu',status:'completed',images:[first,second],source:{kind:'single-design',id:'incomplete'}}});
  assert.equal((await handoff()).status,200);
  f.app.store.state.drafts.push({id:'legacy-saved',title:'旧版图片草稿',platform:'temu',status:'draft',images:[first],createdAt:'2026-11-18T00:00:00Z'});
  const recovered=await f.post('/api/workspace/listing-source',{productId:'draft:legacy-saved',platform:'temu',versionId:'legacy-saved'});
  assert.equal(recovered.status,200);
  assert.equal(recovered.body.draftId,'legacy-saved');
  assert.equal(f.app.store.state.charges.length,0);assert.equal(f.app.erp.list().length,0);noExternalCalls(f.calls);
});

test('Amazon multiset history opens its existing design and bound product without redirecting to the product index',async t=>{
  const f=await fixture(t),created=(await f.post('/api/workspace/products',{name:'历史套图商品',images:[]})).body;
  const group={id:'amazon-history',source:{platform:'amazon',workspace_product_id:created.id,product_name:created.name},count:1,slots:[{slot:0}],sets:[],recommendation:{status:'completed'},createdAt:'2026-11-19T00:00:00Z'};
  f.app.store.state.multisets[group.id]=group;
  const view=(await f.request('/api/workspace')).body,task=view.tasks.find(t=>t.id==='multiset:'+group.id),version=view.products.find(p=>p.id===created.id).versions.find(v=>v.id===group.id);
  assert.equal(task.url,version.url);
  const destination=new URL(task.url,f.base);assert.equal(destination.pathname,'/design');assert.equal(destination.searchParams.get('platform'),'amazon');assert.equal(destination.searchParams.get('group'),group.id);assert.equal(destination.searchParams.get('product'),created.id);assert.equal(destination.searchParams.has('view'),false);assert.equal(destination.hash,'#multisets');
  const page=await fetch(destination,{redirect:'manual'});assert.equal(page.status,200);assert.equal(page.headers.get('location'),null);assert.match(await page.text(),/WorkspaceDesignBoot/);
  noExternalCalls(f.calls);
});

test('display branding never rewrites product titles or local folder paths inside shared page boot data',async t=>{
  const f=await fixture(t),png=await sharp({create:{width:100,height:100,channels:3,background:'#dddddd'}}).png().toBuffer(),image=f.app.saveImage(png);
  const folder='C:\\Users\\merchant\\Desktop\\极鲸云素材',title='极鲸云商品 原始标题';
  const preview=await f.app.erp.makePreview({label:title,rows:[{rowId:'row-one',productCode:'ONE',title,folder:'images'}],folders:[{name:'images',files:[path.join(f.app.mediaDirectory,path.basename(image))]}]});
  const intake={folderPath:folder,generation:{sourceFolder:folder,products:[{name:title}]}},review={storeKey:'temu-one',rows:[{rowId:'row-one',title}]};
  assert.equal((await f.post('/api/workspace/ui-state?key=listing:intake',{data:intake})).status,200);
  assert.equal((await f.post('/api/workspace/ui-state?key='+encodeURIComponent('listing:review:'+preview.id),{data:review})).status,200);
  const response=await f.request('/temu/listings');assert.equal(response.status,200);
  const encodedBoot=response.body.match(/window\.WorkspacePageBoot=(.+?)<\/script>/s)?.[1];assert.ok(encodedBoot);
  const boot=JSON.parse(encodedBoot);
  assert.deepEqual(boot.uiStates['listing:intake'].data,intake);
  assert.deepEqual(boot.uiStates['listing:review:'+preview.id].data,review);
  noExternalCalls(f.calls);
});

test('legacy sourcing and settings bookmarks keep their query and enter the shared shell',async t=>{
  const f=await fixture(t);
  for(const [alias,destination] of [['/sourcing.html?platform=temu&search=history','/sourcing?platform=temu&search=history'],['/merchant.html?newStore=1','/settings?newStore=1']]){
    const redirect=await fetch(f.base+alias,{redirect:'manual'});assert.equal(redirect.status,302);assert.equal(redirect.headers.get('location'),destination);
    const response=await f.request(destination);assert.equal(response.status,200);assert.match(response.body,/\/local\/workspace-shell\.js/);assert.match(response.body,/window\.WorkspacePageBoot=/);
  }
  noExternalCalls(f.calls);
});

test('两个采集入口使用采集箱绑定选择平台，并与作图上下文隔离',async t=>{
  const f=await fixture(t);
  const boot=async route=>{
    const response=await f.request(route);
    assert.equal(response.status,200,route);
    return JSON.parse(response.body.match(/window\.WorkspacePageBoot=(.+?)<\/script>/s)[1]);
  };
  const sourcing=async(requested,expected)=>{
    for(const route of ['/sourcing','/listings?mode=sourcing']){
      const url=new URL(route,f.base);
      if(requested)url.searchParams.set('platform',requested);
      const state=await boot(url.pathname+url.search);
      assert.equal(state.page,'sourcing');
      assert.equal(state.platform,expected,url.pathname+url.search);
    }
  };
  const selected=await f.post('/api/workspace/context',{storeKey:'amazon-one'});
  assert.equal(selected.status,200);
  await sourcing(null,'temu');
  await sourcing('amazon','temu');

  const shein={key:'shein-a',erpKey:'erp-one',platform:'shein',storeName:'希音店'};
  const tiktok={key:'tiktok-a',erpKey:'erp-one',platform:'tiktok',storeName:'TikTok 店'};
  const temu={key:'temu-ca',erpKey:'erp-one',platform:'temu',storeName:'Temu 加拿大',site:'加拿大站'};
  const configure=async patch=>{
    const {revision}=(await f.request('/api/settings')).body;
    const result=await f.post('/api/settings',{revision,...patch});
    assert.equal(result.status,200,JSON.stringify(result.body));
  };
  await configure({collectionStores:[shein,tiktok]});
  await sourcing(null,'shein');
  await sourcing('temu','shein');
  await sourcing('tiktok','tiktok');
  assert.deepEqual((await f.request('/api/workspace/context')).body,selected.body);
  assert.equal((await boot('/listings?mode=images')).platform,'amazon');

  await configure({stores:[],collectionStores:[shein,tiktok,temu,{...temu,key:'temu-us',storeName:'Temu 美国',site:'美国站'}]});
  await sourcing(null,'temu');
  await sourcing('amazon','temu');
  await sourcing('shein','shein');
  for(const route of ['/sourcing?platform=unknown','/listings?mode=sourcing&platform=unknown','/listings?mode=images&platform=shein','/temu/listings?platform=tiktok']){
    assert.equal((await f.request(route)).status,400,route);
  }
  noExternalCalls(f.calls);
});

test('业务页原地切换全局外观并保留输入，其他窗口与总览同步',async t=>{
  const f=await fixture(t);
  t.after(()=>assert.equal(fs.existsSync(f.directory),false));
  const context=await chromium.launchPersistentContext(path.join(f.directory,'edge'),{
    channel:'msedge',headless:true,viewport:{width:1440,height:900},serviceWorkers:'block',
    env:{...process.env,TEMP:f.directory,TMP:f.directory}
  });
  try{
    await context.route('**/*',route=>new URL(route.request().url()).origin===f.base?route.continue():route.abort());
    const overview=await context.newPage(),page=await context.newPage();
    await overview.goto(f.base+'/tasks');
    await overview.goto(f.base+'/cockpit.html');
    await overview.locator('#orbitView').click();
    const url=f.base+'/products?from=appearance#current';
    await page.goto(url);
    const search=page.locator('#productSearch');
    await search.fill('尚未提交的筛选词');
    const originalField=await search.elementHandle();
    const originalColor=await search.evaluate(el=>getComputedStyle(el).backgroundColor);
    await page.locator('#workspaceShellAppearance').click();
    const dialog=page.getByRole('dialog',{name:'外观与动效'});
    await dialog.waitFor();
    assert.equal(page.url(),url);
    await dialog.locator('[data-theme="light"]').click();
    await dialog.locator('[data-accent="violet"]').click();
    await dialog.locator('#motionToggle').uncheck();
    await dialog.locator('#materialToggle').uncheck();
    await dialog.locator('#appearanceDone').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(page.url(),url);
    assert.ok(await originalField.evaluate(el=>el===document.querySelector('#productSearch')));
    assert.equal(await search.inputValue(),'尚未提交的筛选词');
    assert.notEqual(await search.evaluate(el=>getComputedStyle(el).backgroundColor),originalColor);
    assert.equal(await page.locator('html').getAttribute('data-cockpit-theme'),'light');
    assert.equal(await page.locator('html').getAttribute('data-cockpit-accent'),'violet');

    await overview.waitForFunction(()=>document.documentElement.dataset.cockpitAccent==='violet'&&document.body.dataset.motion==='off'&&document.body.dataset.material==='off');
    assert.equal(await overview.locator('#orbitView').getAttribute('aria-pressed'),'true');
    await overview.locator('#appearanceOpen').click();
    await overview.getByRole('dialog',{name:'外观与动效'}).locator('[data-theme="dark"]').click();
    await overview.keyboard.press('Escape');
    await page.waitForFunction(()=>document.documentElement.dataset.cockpitTheme==='dark');
    assert.equal(await page.locator('html').getAttribute('data-cockpit-accent'),'violet');
    await page.setViewportSize({width:390,height:844});
    await page.goto(f.base+'/tasks');
    await page.locator('#workspaceMenuToggle').click();
    await page.locator('#workspaceShellAppearance').click();
    await dialog.waitFor();
    assert.equal(page.url(),f.base+'/tasks');
    assert.equal(await dialog.locator('[data-theme="dark"]').getAttribute('aria-pressed'),'true');
    assert.equal(await dialog.locator('[data-accent="violet"]').getAttribute('aria-pressed'),'true');
    assert.equal(await dialog.locator('#motionToggle').isChecked(),false);
    assert.equal(await dialog.locator('#materialToggle').isChecked(),false);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    noExternalCalls(f.calls);
  }finally{await context.close();}
});
