import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {checkConnection,checkRejectedDraft,reconcileDraft,runDraft} from '../workspace-support/auto-listing/scripts/lib/temu-runner.mjs';
import {createDraftSession} from '../workspace-support/auto-listing/scripts/lib/draft-session.mjs';
import {variantControls,variantTable} from './fixtures/temu-variant-form.mjs';
import {createErpService} from '../src/erp.mjs';
import {createSettings} from '../src/settings.mjs';

// Entire ERP, file upload receipt and persistence are fixtures. No live account or network.
async function runnerFixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'erp-runner-stability-'));
  let context;
  t.after(async()=>{try{await context?.close();}finally{fs.rmSync(directory,{recursive:true,force:true});}});
  const bytes=await sharp({create:{width:800,height:800,channels:3,background:'#abc'}}).png().toBuffer();
  const imageFile=path.join(directory,'image.png');fs.writeFileSync(imageFile,bytes);
  const saved=new Map(),saves=[],saveAttempts=[],navigations=[],created=[];
  const profile=path.join(directory,'browser');
  context=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:true,serviceWorkers:'block',
    env:{...process.env,TEMP:directory,TMP:directory},args:['--remote-debugging-port=0']});
  const [port,wsPath]=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
  const cdpOrigin='http://127.0.0.1:'+port,bitOrigin='http://127.0.0.1:1';
  const browserConfig={key:'fixture',name:'隔离浏览器',browserId:'fixture',browserSequence:1,localApi:bitOrigin};
  const bitReplies={'/health':{},'/browser/list':{list:[{id:'fixture'}]},'/browser/pids':{fixture:1},'/browser/open':{http:cdpOrigin,ws:'ws://127.0.0.1:'+port+wsPath}};
  const imageHost='https://wxalbum-10001658-file.dianxiaomi.com/',motherId='12345678';
  const cdnHost='https://img.cdnfe.com/product/';
  const skuPreview=cdnHost+'mother-sku.png';
  const mother={title:'Mother',englishTitle:'Mother English',code:'MOTHER',sku:'MOTHER-SKU',price:'18',skuPreview,main:[imageHost+'source.png'],details:[]};
  const scenario={afterSave:()=>{},duplicateSku:null,pendingDraftId:null,uploadBytes:bytes};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    const target=new URL(url);
    if(target.origin===bitOrigin&&Object.hasOwn(bitReplies,target.pathname))return Response.json({success:true,data:bitReplies[target.pathname]});
    if(target.href===cdpOrigin+'/json/list')return originalFetch(url,options);
    assert.ok(target.href.startsWith(imageHost)||target.href.startsWith(cdnHost),'unexpected network: '+url);
    return new Response(scenario.uploadBytes);
  };
  t.after(()=>{globalThis.fetch=originalFetch;});
  await context.exposeBinding('fixtureSave',({page},data)=>{
    assert.ok(page.url().includes('/quoteEdit?id='+motherId),'must not save a mother or an existing draft');
    saveAttempts.push(data.sku);
    if(scenario.rejectSave)return null;
    const id=String(87654320+saved.size);assert.ok(!saves.includes(data.sku),'duplicate save');saved.set(id,data);saves.push(data.sku);scenario.afterSave(data);return id;
  });
  const field=(label,content)=>`<div class="ant-form-item"><label class="ant-form-item-label">${label}</label>${content}</div>`;
  const selection=value=>`<span class="ant-select-selection-item">${value}</span>`;
  const img=url=>`<img src="${url}">`;
  const placeholder=() => scenario.galleryPlaceholder ? '<img class="add-placeholder" src="https://img.cdnfe.com/assets/addImg-fixture.svg">' : '';
  function carousel(data,quoted){
    const urls=quoted&&data.selectedMain ? data.selectedMain : data.main;
    return urls.map(url=>{
      const checked=!quoted&&data.selectedMain?.includes(url);
      const box=data.selectedMain?`<label class="image-checkbox-in-box"><input type="checkbox" ${checked?'checked':''}></label>`:'';
      return `<div class="single-image img-item"><div class="image-checkbox-in-box-wrap"><img class="img-css" src="${url}">${box}</div><a class="icon_delete" onclick="this.parentElement.remove()">删除</a></div>`;
    }).join('');
  }
  const form=(data,quoted)=>`<meta charset="utf-8"><style>
    body{font:14px sans-serif;margin:12px}input{width:180px}button{min-width:90px;height:30px}img{width:35px;height:35px}#wirelessDescBox{width:500px;min-height:100px;background:#eee}.mainImage{width:600px}.mainImage .img-list{display:flex}.upload-trigger,.menu-button,.batch-trigger{position:relative;display:inline-block;min-width:130px;min-height:30px;background:#ddd}
    .popup{display:none;position:absolute;left:0;top:25px;min-width:150px;background:#eee;z-index:50;padding:6px}.upload-trigger:hover>.popup,.menu-button:hover>.popup,.batch-trigger:hover>.popup{display:block}
    .ant-modal{position:fixed;top:130px;left:40px;width:800px;min-height:240px;padding:15px;background:white;border:1px solid #999;z-index:10}.picker{top:330px;z-index:30}.batch-smt-image-content{margin-top:80px;background:#ccc;padding:15px}.smt-content-center{width:700px;min-height:150px}.img-item .label{display:inline-block;width:60px;height:45px}.selected-box{min-height:45px}
    </style><div class="btn-user"><span class="user-name">fixture</span></div>
    ${field('店铺账号',selection('店铺1'))}${field('经营站点',selection('加拿大站'))}${field('产品分类',selection('太阳镜'))}${field('承诺发货时效',selection('2天'))}${field('运费模板',selection('加拿大'))}
    ${field('产品标题',`<input id="title" value="${data.title}">`)}${field('英文标题',`<input id="englishTitle" value="${data.englishTitle}">`)}${field('产品货号',`<input id="code" value="${data.code}">`)}
    ${variantControls(data.variants||[{kind:'风格',values:['A']},{kind:'颜色',values:[]}])}
    <div class="in-selector ant-select-multiple ant-select-allow-clear">${selection('加拿大仓')}</div>
    ${data.variantRows?variantTable(data.variants,data.variantRows.map(row=>({...row,fields:{...row.fields,stock:quoted?'':row.fields.stock}}))):
      ['variationSku','price','skuLength','skuWidth','skuHeight','weight','stock','identifierCode'].map(n=>`<input name="${n}" value="${n==='variationSku'?data.sku:n==='price'?data.price:n==='stock'&&quoted?'':'10'}">`).join('')+'<div class="sku-image">'+img(data.skuPreview)+'</div>'}
    <div class="ant-form-item mainImage"><label class="ant-form-item-label">产品轮播图</label><div class="upload-trigger"><button>选择图片</button><div class="popup" role="menuitem" onclick="chooseFile()">本地图片</div></div><div class="img-list">${placeholder()}${carousel(data,quoted)}</div></div>
    <div id="wirelessDescBox"><div id="baiduStatisticsSmtNewEditorEditClickNum"><button onclick="openEditor()">编辑描述</button></div><div id="wirelessDescContentBox">${data.details.map(img).join('')}</div></div>
    <button onclick="saveProduct()">保存</button>
    <script>
    const imageHost=${JSON.stringify(scenario.uploadHost||imageHost)};
    const urls=selector=>Array.from(document.querySelectorAll(selector),e=>e.src);
    const images=list=>list.map(u=>'<img src="'+u+'">').join('');
    const productUrls=()=>urls('.mainImage .img-list img:not(.add-placeholder)');
    function chooseFile(){const input=document.createElement('input');input.type='file';input.id='localFileUploadInp';document.body.appendChild(input);input.onchange=()=>setTimeout(()=>{document.querySelector('.mainImage .img-list').innerHTML=${JSON.stringify(placeholder())}+images([imageHost+document.querySelector('#code').value+'.png']);input.remove()},200);}
    function openEditor(){const modal=document.createElement('div');modal.className='ant-modal editor';modal.innerHTML='<div class="smt-content-center"><div class="menu-button">批量操作<div class="popup custom-batch-btn"><li onclick="openBatch()">批量传图</li></div></div><div class="desc-img-box"></div></div><button onclick="saveDescription()">保存</button>';document.body.appendChild(modal);}
    function openBatch(){const box=document.createElement('div');box.className='batch-smt-image-content';box.innerHTML='<div class="batch-trigger"><button>选择图片</button><div class="popup" role="menuitem" onclick="openPicker()">引用产品轮播图</div></div><div class="img-list"></div>';document.querySelector('.editor').appendChild(box);document.querySelector('.editor').insertAdjacentHTML('beforeend','<button id="confirm-batch" onclick="confirmBatch()">确定</button>');}
    function openPicker(){const modal=document.createElement('div');modal.className='ant-modal picker';modal.innerHTML='引用产品图片'+productUrls().map(u=>'<div class="img-item"><label class="label" onclick="selectImage(this)">'+images([u])+'</label></div>').join('')+'<div class="selected-box"></div><button onclick="confirmPicker()">选择</button>';document.body.appendChild(modal);}
    function selectImage(label){const u=label.querySelector('img').src;setTimeout(()=>document.querySelector('.selected-box').insertAdjacentHTML('beforeend',images([u])),100);}
    function confirmPicker(){document.querySelector('.batch-smt-image-content .img-list').innerHTML=images(urls('.selected-box img'));document.querySelector('.picker').remove();}
    function confirmBatch(){document.querySelector('.desc-img-box').innerHTML=images(urls('.batch-smt-image-content .img-list img'));document.querySelector('.batch-smt-image-content').remove();document.querySelector('#confirm-batch').remove();}
    function saveDescription(){document.querySelector('#wirelessDescContentBox').innerHTML=images(urls('.desc-img-box img'));document.querySelector('.editor').remove();}
    async function saveProduct(){const data={title:document.querySelector('#title').value,englishTitle:document.querySelector('#englishTitle').value,code:document.querySelector('#code').value,sku:document.querySelector('[name=variationSku]').value,price:document.querySelector('[name=price]').value,skuPreview:document.querySelector('.sku-image img').src,main:productUrls(),details:urls('#wirelessDescContentBox img')};
      if(document.querySelector('#skuMatrix')){
        data.variants=${JSON.stringify(data.variants||[])};
        data.variantRows=[...document.querySelectorAll('#skuMatrix tbody tr')].map(tr=>({
          specs:[...tr.querySelectorAll('[data-spec]')].map(td=>td.textContent),
          fields:Object.fromEntries([...tr.querySelectorAll('input')].map(el=>[el.name,el.value])),
          preview:tr.querySelector('.sku-image img').src
        }));
      }
      const id=await window.fixtureSave(data);if(!id)return;
      const modal=document.createElement('div');modal.className='ant-modal';modal.innerHTML='您的产品已保存到「待发布」<button>继续编辑</button>';modal.querySelector('button').onclick=()=>location.href='/web/popTemu/edit?id='+id;document.body.appendChild(modal);}
    </script>`;
  await context.route('**/*',async route=>{
    const u=new URL(route.request().url());assert.equal(route.request().method(),'GET');
    if(u.origin===new URL(cdnHost).origin||u.origin===new URL(imageHost).origin)return route.fulfill({contentType:'image/png',body:bytes});
    assert.equal(u.hostname,'www.dianxiaomi.com');
    navigations.push({path:u.pathname,id:u.searchParams.get('id')});
    if(u.pathname.endsWith('/offline')){
      await scenario.beforePendingResponse?.();
      const rows=[...saved].map(([id,d])=>`<tr rowid="${scenario.pendingDraftId||id}"><td>${d.variantRows?d.variantRows.map(row=>row.fields.variationSku).join(' '):d.sku}</td></tr>`);
      if(scenario.duplicateSku)rows.push(`<tr rowid="98765432"><td>${scenario.duplicateSku}</td></tr>`);
      return route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset="utf-8"><div class="btn-user"><span class="user-name">${scenario.pendingAccount||'fixture'}</span></div>共 ${scenario.pendingTotal??rows.length} 条记录<table>${rows.join('')}</table>`});
    }
    const id=u.searchParams.get('id');assert.ok(id===motherId||saved.has(id));
    return route.fulfill({contentType:'text/html; charset=utf-8',body:form(saved.get(id)||mother,u.pathname.endsWith('quoteEdit'))});
  });
  const targets=new Map();let sequence=0;
  const transport={connection:async()=>({ws:'fixture',targets:async()=>[...targets.keys()].map(id=>({id,type:'page'}))}),connect:async()=>({send:async(method,params)=>{
    if(method==='Target.createTarget'){
      const targetId=String(++sequence),page=await context.newPage(),cdp=await context.newCDPSession(page);
      const visited=[];
      // 导航请求可能早于 Playwright 绑定页面，在页面导航完成时记录具体目标页。
      page.on('framenavigated',frame=>{
        if(frame!==page.mainFrame())return;
        const url=new URL(frame.url());
        if(url.hostname==='www.dianxiaomi.com')visited.push(url);
      });
      targets.set(targetId,{page,cdp});
      created.push({...params,targetId,page,visited});
      return {targetId};
    }
    if(method==='Target.closeTarget'){await targets.get(params.targetId).page.close();targets.delete(params.targetId);return {success:true};}
    throw new Error(method);
  },close(){}}),pageById:async(_info,id)=>({send:(...args)=>targets.get(id).cdp.send(...args),evaluate:(...args)=>targets.get(id).page.evaluate(...args),close(){}})};
  const store={draftId:motherId,expectedStore:'店铺1',expectedSite:'加拿大站'};
  return {directory,context,bytes,imageFile,saves,saveAttempts,saved,navigations,created,transport,targets,store,mother,scenario,browserConfig,imageHost,cdnHost,skuPreview};
}

test('专用窗口首次打开时账号待核对，读到登录账号后再判断是否匹配',async t=>{
  const {browserConfig,transport,targets}=await runnerFixture(t);
  const check=expectedAccount=>checkConnection(browserConfig,{expectedAccount});
  const empty=await check('fixture');
  assert.equal(empty.loggedIn,false);
  assert.equal(empty.accountMatched,null);
  const session=await createDraftSession(browserConfig,transport);
  try{
    const {targetId}=await session.page('inspector');
    await targets.get(targetId).page.goto('https://www.dianxiaomi.com/web/popTemu/pageList/offline');
    const matched=await check('fixture');
    assert.equal(matched.account,'fixture');
    assert.equal(matched.accountMatched,true);
    assert.equal((await check('other')).accountMatched,false);
  }finally{await session.close();}
});

test('real runner saves and verifies three fixture products using two tabs and no editor verification detours',async t=>{
  const {directory,bytes,imageFile,saves,saved,created,transport,targets,store,imageHost,cdnHost,skuPreview,mother,scenario}=await runnerFixture(t);
  mother.main=Array.from({length:7},(_,i)=>cdnHost+'carousel-'+i+'.png');
  mother.selectedMain=mother.main.slice(0,6);
  const motherId=store.draftId,draftSession=await createDraftSession({},transport);
  for(let i=1;i<=3;i++){
    scenario.uploadHost=i===1?cdnHost:imageHost;
    scenario.galleryPlaceholder=i===2;
    const row={productCode:'ITEM'+i,sku:'ITEM'+i+'-SKU',title:'Product '+i,englishTitle:'English '+i,images:[{file:imageFile,name:'image.png',sha256:crypto.createHash('sha256').update(bytes).digest('hex')}]};
    const evidenceDirectory=path.join(directory,'runs','batch',row.productCode);
    const result=await runDraft({store,row,browserKey:'fixture',browserConfig:{key:'fixture'},draftSession,evidenceDirectory,onProgress:(_phase,detail)=>Object.assign(row,detail)});
    assert.equal(result.sourceUnchanged,true);assert.equal(result.published,false);assert.equal(result.checks.uniquePendingSku,true);
    const {motherAfter,readback}=JSON.parse(fs.readFileSync(path.join(evidenceDirectory,'verification.json'),'utf8'));
    assert.deepEqual(motherAfter.media.skuPreviewImages,[skuPreview]);
    assert.deepEqual(motherAfter.media.mainImages,mother.main);
    assert.deepEqual(motherAfter.inheritedMainImages,mother.selectedMain);
    assert.deepEqual(readback.media.skuPreviewImages,[skuPreview]);
    assert.deepEqual(readback.media.mainImages,[scenario.uploadHost+row.productCode+'.png']);
    assert.deepEqual(readback.media.detailImages,readback.media.mainImages);
    if(i===2){
      const main=saved.get(result.draftId).main;
      main.push('data:image/png;base64,'+bytes.toString('base64'));
      await assert.rejects(reconcileDraft({store,row,draftId:result.draftId,draftSession,evidenceDirectory}),/尚未识别的商品图片/);
      main.pop();
    }
  }
  assert.deepEqual(saves,['ITEM1-SKU','ITEM2-SKU','ITEM3-SKU']);assert.equal(created.length,2);
  const {visited}=created.find(c=>!c.background);
  assert.ok(visited.length);
  assert.ok(visited.every(url=>url.pathname.endsWith('quoteEdit')||url.pathname.endsWith('edit')&&url.searchParams.get('id')!==motherId),'editor must not navigate to mother/list for verification');
  await draftSession.close();assert.equal(targets.size,0);
});

async function waitForBatch(service,id){
  const until=Date.now()+90000;
  while(service.isBusy()){
    if(Date.now()>=until)assert.fail('隔离执行器未在预期时间内结束');
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  return service.get(id);
}

test('M10：原副本只剩一张主图时查待发布列表，有相同 SKU 仍待核对，无记录才确认未保存',async t=>{
  const {directory,context,imageFile,saves,saveAttempts,navigations,store,scenario,browserConfig}=await runnerFixture(t);
  const preferences=createSettings({directory:path.join(directory,'preferences'),configuration:{},legacyDirectory:null});
  preferences.update({revision:0,browsers:[browserConfig],
    erpConnections:[{key:'erp',name:'模拟店小秘',browserKey:browserConfig.key,expectedAccount:'fixture'}],
    stores:[{key:'temu',platform:'temu',erpKey:'erp',expectedStore:store.expectedStore,expectedSite:store.expectedSite,
      templates:[{key:'first',name:'默认母稿',draftId:'23456789'},{key:'selected',name:'本条指定母稿',draftId:store.draftId}]}]});
  const quoteUrl='https://www.dianxiaomi.com/web/popTemu/quoteEdit?id='+store.draftId;
  const attemptToken=crypto.randomUUID();
  let original,publications=0;
  scenario.rejectSave=true;
  scenario.galleryPlaceholder=true;
  const adapter={checkRejectedDraft,runDraft:async({store:rowStore,row,onProgress,evidenceDirectory})=>{
    assert.equal(rowStore.draftId,store.draftId);
    fs.mkdirSync(evidenceDirectory,{recursive:true});
    original=await context.newPage();
    await original.goto(quoteUrl);
    await original.evaluate(({motherId,token,sku})=>{
      const root=document.documentElement.dataset;
      root.workbenchMotherId=motherId;
      root.workbenchAttempt=token;
      root.workbenchAttemptSku=sku;
      document.querySelector('.mainImage').insertAdjacentHTML('beforeend','<p>最少选用 3 张</p>');
      const placeholder=document.querySelector('.mainImage .add-placeholder');
      placeholder.after(placeholder.cloneNode());
    },{motherId:rowStore.draftId,token:attemptToken,sku:row.sku});
    await original.locator('input[name="variationSku"]').fill(row.sku);
    const session=await context.newCDPSession(original);
    const {targetInfo}=await session.send('Target.getTargetInfo');
    await session.detach();
    onProgress('saving',{targetId:targetInfo.targetId,attemptToken,skuCodes:[row.sku]});
    await original.getByRole('button',{name:'保存',exact:true}).click();
    throw new Error('模拟保存回执中断');
  },publishDraft:async()=>{publications++;throw new Error('不应发布');}};
  const options={directory:path.join(directory,'erp'),mediaDirectory:directory,store:{state:{drafts:[]}},preferences,adapter};
  const service=createErpService(options);
  const productCode='M10-TEST',rowId='row';
  const preview=await service.makePreview({label:'M10',rows:[{rowId,folder:'商品',productCode,title:'Fixture product',englishTitle:'Fixture product',templateKey:'selected'}],
    folders:[{name:'商品',files:[imageFile]}]});
  const batch=service.prepare({previewId:preview.id,storeKey:'temu',executionMode:'publish',rows:preview.rows});
  service.start(batch.id);
  const {rows:[row]}=await waitForBatch(service,batch.id);
  assert.equal(row.status,'needs-review');
  assert.match(row.error,/模拟保存回执中断/);
  assert.deepEqual(saveAttempts,[row.sku]);

  const reconcile=()=>service.reconcile(batch.id,{rowId,checkNotSaved:true});
  const listReads=()=>navigations.filter(entry=>entry.path.endsWith('/offline')).length;
  const evidence=path.join(directory,'erp','runs',batch.id,productCode,'rejected-save-verification.json');
  await assert.rejects(checkRejectedDraft({row,browserConfig}),/缺少本次保存的店铺和母稿绑定/);
  await assert.rejects(checkRejectedDraft({store,row:{...row,draftId:'34567890'},browserConfig}),/已有草稿编号/);

  // 原编辑页指向其他母稿时，与该保存尝试无关，即使其余字段相同也不能查证。
  await original.evaluate(()=>history.replaceState(null,'','?id=23456789'));
  await assert.rejects(reconcile(),/母稿|没有确认图片数量|原编辑/);
  await original.evaluate(url=>history.replaceState(null,'',url),quoteUrl);
  const setAttempt=token=>original.evaluate(value=>document.documentElement.dataset.workbenchAttempt=value,token);
  await setAttempt('another-attempt');
  await assert.rejects(reconcile(),/原编辑页.*本次保存记录不一致/);
  await setAttempt(attemptToken);
  const setAccount=account=>original.locator('.btn-user .user-name').evaluate((el,value)=>el.textContent=value,account);
  await setAccount('other');
  await assert.rejects(reconcile(),/登录账号.*绑定账号不一致/);
  await setAccount('fixture');
  assert.equal(listReads(),0);

  // 原页状态满足校验时仍需读取待发布列表，发现相同 SKU 就保留待核对。
  scenario.duplicateSku=row.sku;
  await assert.rejects(reconcile(),/待发布已存在.*SKU/);
  assert.equal(listReads(),1);
  assert.equal(service.get(batch.id).rows[0].status,'needs-review');
  assert.equal(fs.existsSync(evidence),false);
  assert.throws(()=>service.start(batch.id),/待核对/);

  scenario.duplicateSku=null;
  scenario.pendingAccount='other';
  await assert.rejects(reconcile(),/登录账号.*绑定账号不一致/);
  scenario.pendingAccount=null;
  scenario.pendingTotal=1;
  await assert.rejects(reconcile(),/待发布列表.*无法完整核对/);
  scenario.pendingTotal=null;
  scenario.beforePendingResponse=()=>setAttempt('changed-during-check');
  await assert.rejects(reconcile(),/原编辑页.*本次保存记录不一致/);
  scenario.beforePendingResponse=null;
  await setAttempt(attemptToken);
  assert.equal(listReads(),4);
  assert.equal(service.get(batch.id).rows[0].status,'needs-review');
  assert.equal(fs.existsSync(evidence),false);

  const stateFile=path.join(options.directory,'state.json');
  const legacyState=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  const modern=await reconcile();
  assert.equal(listReads(),5);
  assert.equal(modern.rows[0].status,'failed');
  assert.equal(modern.rows[0].saveRejection.confirmedNotSaved,true);

  // 历史任务只保存单一 SKU 和原目标窗口，重启后仍可核对。
  const legacyRow=legacyState.batches[batch.id].rows[0];
  delete legacyRow.attemptToken;
  delete legacyRow.skuCodes;
  fs.writeFileSync(stateFile,JSON.stringify(legacyState));
  await original.evaluate(()=>delete document.documentElement.dataset.workbenchAttempt);
  const resumed=createErpService(options);
  const checked=await resumed.reconcile(batch.id,{rowId,checkNotSaved:true});
  assert.equal(listReads(),6);
  assert.equal(checked.rows[0].status,'failed');
  assert.equal(checked.rows[0].saveRejection.confirmedNotSaved,true);
  assert.match(checked.rows[0].saveRejection.reason,/至少需要 3 张.*当前只有 1 张/);
  const proof=JSON.parse(fs.readFileSync(evidence,'utf8'));
  assert.equal(proof.pending.total,0);
  assert.equal(proof.form.count,1);
  assert.deepEqual(proof.form.skus,[row.sku]);
  assert.equal(original.url(),quoteUrl);
  assert.deepEqual(saveAttempts,[row.sku]);
  assert.deepEqual(saves,[]);
  assert.equal(publications,0);
});

test('历史快照仍逐张核对已记录图片，额外的 CDN 主图或详情图需要人工核对',async t=>{
  const f=await runnerFixture(t);
  const draftSession=await createDraftSession({},f.transport);
  t.after(()=>draftSession.close());
  const row={productCode:'LEGACY',sku:'LEGACY-SKU',title:'历史商品',englishTitle:'Legacy product',
    images:[{file:f.imageFile,name:'image.png',sha256:crypto.createHash('sha256').update(f.bytes).digest('hex')}]};
  const evidenceDirectory=path.join(f.directory,'runs','batch',row.productCode);
  const args={store:f.store,row,draftSession,evidenceDirectory};
  const {draftId}=await runDraft({...args,browserKey:'fixture',browserConfig:f.browserConfig});
  const preparedFile=path.join(evidenceDirectory,'prepared.json');
  const prepared=JSON.parse(fs.readFileSync(preparedFile,'utf8'));
  delete prepared.inheritedMainImages;
  fs.writeFileSync(preparedFile,JSON.stringify(prepared));
  const motherFile=path.join(evidenceDirectory,'mother-before.json');
  const evidence=JSON.parse(fs.readFileSync(motherFile,'utf8'));
  delete evidence.mother.inheritedMainImages;
  fs.writeFileSync(motherFile,JSON.stringify(evidence));
  const recover=()=>reconcileDraft({...args,draftId});
  assert.equal((await recover()).reconciled,true);
  const saved=f.saved.get(draftId),extra=f.cdnHost+'additional.png';
  for(const field of ['main','details']){
    saved[field].push(extra);
    await assert.rejects(recover(),/新草稿.*人工核对历史证据/);
    saved[field].pop();
  }
  f.mother.main.push(extra);
  await assert.rejects(recover(),/母稿.*人工核对历史证据/);
  f.mother.main.pop();
  // 替换历史中已有的图片，即使新地址同样来自 CDN，也属于真实的不一致。
  saved.main=[extra];
  await assert.rejects(recover(),error=>error.code==='ERP_WAIT_TIMEOUT'&&error.waitLabel.includes('新草稿'));
  assert.deepEqual(f.saves,[row.sku]);
});

test('两行 SKU 的执行和恢复逐组合校验，次行重复或数据错配均不能通过',async t=>{
  const f=await runnerFixture(t);
  const variants=[{kind:'材质',values:['棉','羊毛']},{kind:'尺码',values:['S','L']}];
  const dimensions={skuLength:'10',skuWidth:'8',skuHeight:'4',weight:'0.5',identifierCode:'0358'};
  f.mother.variants=variants;
  f.mother.variantRows=[
    {specs:['棉','S'],fields:{...dimensions,variationSku:'COTTON',stock:'10',price:'25'},preview:f.skuPreview},
    {specs:['羊毛','L'],fields:{...dimensions,variationSku:'WOOL',stock:'30',price:'45'},preview:f.imageHost+'wool.png'}
  ];
  const draftSession=await createDraftSession({},f.transport);
  t.after(()=>draftSession.close());
  function operation(productCode) {
    const row={productCode,sku:productCode+'-SKU1',title:'两种衣料',englishTitle:'Two fabrics',images:[{file:f.imageFile,name:'image.png',sha256:crypto.createHash('sha256').update(f.bytes).digest('hex')}]};
    return {row,store:f.store,browserKey:'fixture',browserConfig:f.browserConfig,draftSession,
      evidenceDirectory:path.join(f.directory,'runs','batch',productCode),onProgress:(_phase,detail)=>Object.assign(row,detail)};
  }
  const args=operation('FABRIC');
  const completed=await runDraft(args);
  const saved=f.saved.get(completed.draftId);
  assert.ok(saved);
  assert.deepEqual(saved.variantRows,f.mother.variantRows.map((source,i)=>({...source,fields:{...source.fields,variationSku:'FABRIC-SKU'+(i+1)}})));
  assert.equal(completed.checks.uniquePendingSku,true);
  const recover=()=>reconcileDraft({...args,draftId:completed.draftId});
  f.scenario.duplicateSku='FABRIC-SKU2';
  await assert.rejects(recover(),/SKU|货号/);
  f.scenario.duplicateSku=null;
  [saved.variantRows[0].specs,saved.variantRows[1].specs]=[saved.variantRows[1].specs,saved.variantRows[0].specs];
  await assert.rejects(recover(),/规格|SKU|草稿/);
  [saved.variantRows[0].specs,saved.variantRows[1].specs]=[saved.variantRows[1].specs,saved.variantRows[0].specs];
  saved.variantRows.reverse();
  assert.equal((await recover()).reconciled,true);
  f.scenario.duplicateSku='「店铺」 OTHER-SKU,SECOND-SKU2';
  await assert.rejects(runDraft(operation('SECOND')),/SKU|货号/);
  f.scenario.duplicateSku='OTHER-SKU +1';
  await assert.rejects(runDraft(operation('THIRD')),/SKU|展开/);
  assert.deepEqual(f.saves,['FABRIC-SKU1']);
});

for(const fault of ['待发布列表 SKU 重复','母稿价格由 18 变为 99']){
  test('H03：'+fault+'时核对已有草稿仍待核对，修正后可只读恢复',async t=>{
    const {directory,imageFile,saves,saved,store,mother,scenario,browserConfig}=await runnerFixture(t);
    const preferences=createSettings({directory:path.join(directory,'preferences'),configuration:{},legacyDirectory:null});
    preferences.update({revision:0,browsers:[browserConfig],
      erpConnections:[{key:'erp',name:'模拟店小秘',browserKey:browserConfig.key,expectedAccount:'fixture'}],
      stores:[{key:'temu',platform:'temu',erpKey:'erp',expectedStore:store.expectedStore,expectedSite:store.expectedSite,
        templates:[{key:'mother',name:'模拟母稿',draftId:store.draftId}]}]});
    let publications=0;
    const adapter={createDraftSession,reconcileDraft,runDraft:args=>{
      scenario.uploadBytes=fs.readFileSync(args.row.images[0].file);
      return runDraft(args);
    },publishDraft:async()=>{publications++;return {publicationStatus:'submitted',published:false};}};
    const service=createErpService({directory:path.join(directory,'erp'),mediaDirectory:directory,
      store:{state:{drafts:[]}},preferences,adapter});
    const productCode='H03-TEST',rowId='row';
    const preview=await service.makePreview({label:'H03',rows:[{rowId,folder:'商品',productCode,title:'Fixture product',englishTitle:'Fixture product'}],
      folders:[{name:'商品',files:[imageFile]}]});
    const batch=service.prepare({previewId:preview.id,storeKey:'temu',executionMode:'publish',rows:preview.rows});
    scenario.afterSave=data=>{
      if(fault==='待发布列表 SKU 重复')scenario.duplicateSku=data.sku;
      else mother.price='99';
    };
    service.start(batch.id);
    const stopped=await waitForBatch(service,batch.id),row=stopped.rows[0];
    assert.equal(row.status,'needs-review',row.error);
    assert.match(row.error,fault==='待发布列表 SKU 重复'?/SKU 重复/:/母稿/);
    assert.deepEqual(saves,[row.sku]);assert.equal(publications,0);
    const draftId=row.draftId;
    assert.ok(saved.has(draftId),'必须用实际已保存的新草稿进行核对');

    // 模拟用户依次点击“核对现有草稿”和“继续”。记录两次操作后的实际状态。
    let recoveryError,continueError;
    try{await service.reconcile(batch.id,{rowId,draftId});}catch(error){recoveryError=error;}
    const recoveryStatus=service.get(batch.id).rows[0].status;
    try{service.start(batch.id);}catch(error){continueError=error;}
    await waitForBatch(service,batch.id);
    assert.deepEqual({recoveryStatus,saves:saves.length,publications},{recoveryStatus:'needs-review',saves:1,publications:0});
    assert.match(recoveryError.message,fault==='待发布列表 SKU 重复'?/SKU|货号/:/母稿/);
    assert.match(continueError.message,/待核对/);

    // 同一编号、同一份保存前快照。仅撤销外部异常后才允许恢复。
    scenario.duplicateSku=null;mother.price='18';
    const reconcile=()=>service.reconcile(batch.id,{rowId,draftId});
    if(fault==='待发布列表 SKU 重复'){
      // 货号只出现一次，但属于另一条待发布记录。
      scenario.pendingDraftId='98765432';
      await assert.rejects(reconcile(),/待发布|草稿|SKU/);
      scenario.pendingDraftId=null;
      const motherFile=path.join(directory,'erp','runs',batch.id,productCode,'mother-before.json');
      const original=fs.readFileSync(motherFile,'utf8'),wrongMother=JSON.parse(original);
      fs.unlinkSync(motherFile);
      await assert.rejects(reconcile(),/母稿|快照/);
      wrongMother.mother.draftId='98765432';
      fs.writeFileSync(motherFile,JSON.stringify(wrongMother));
      await assert.rejects(reconcile(),/母稿|快照/);
      fs.writeFileSync(motherFile,original);
      assert.equal(service.get(batch.id).rows[0].status,'needs-review');
    }
    const recovered=await reconcile();
    assert.equal(recovered.rows[0].status,'verified');
    assert.equal(recovered.rows[0].draftId,draftId);
    assert.deepEqual(saves,[row.sku]);assert.equal(publications,0);
    if(fault==='待发布列表 SKU 重复'){
      scenario.duplicateSku=row.sku;
      service.start(batch.id);
      const paused=await waitForBatch(service,batch.id);
      assert.equal(paused.rows[0].status,'needs-review');
      assert.match(paused.rows[0].error,/SKU|货号/);
      assert.equal(publications,0);
      scenario.duplicateSku=null;
      await reconcile();
    }
    service.start(batch.id);
    assert.equal((await waitForBatch(service,batch.id)).rows[0].status,'submitted');
    assert.deepEqual(saves,[row.sku]);assert.equal(publications,1);
  });
}
