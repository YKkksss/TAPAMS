import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {Store} from '../src/store.mjs';
import {createWorkspace} from '../src/workspace.mjs';
import {createSettings} from '../src/settings.mjs';
import {createErpService} from '../src/erp.mjs';
import {requireListingProvider} from '../src/erp-providers.mjs';

function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'shared-workspace-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const store=new Store(directory),configuration={};
  const preferences=createSettings({directory:path.join(directory,'preferences'),configuration});
  const browsers=[{key:'chrome-one',type:'chrome',name:'商家专用浏览器',debugPort:9344}];
  const erpConnections=[{key:'dxm-one',provider:'dianxiaomi',name:'店小秘账号',browserKey:'chrome-one'}];
  const shops=[{key:'temu-one',platform:'temu',expectedStore:'Temu 店铺',expectedSite:'加拿大站',erpKey:'dxm-one',templates:[{key:'mother',name:'原商品母稿',draftId:'123456789'}]},{key:'amazon-one',platform:'amazon',expectedStore:'Amazon 店铺',expectedSite:'美国站',erpKey:'dxm-one',templates:[]}];
  preferences.update({revision:0,browsers,erpConnections,stores:shops});
  return {directory,store,preferences,configuration,browsers,erpConnections,shops};
}

test('Amazon binds without Temu mothers while the original execution boundary stays closed',t=>{
  const f=fixture(t),saved=f.preferences.view();
  assert.equal(saved.stores.find(s=>s.key==='amazon-one').templates.length,0);
  const reopened=createSettings({directory:path.join(f.directory,'preferences'),configuration:{}});
  assert.deepEqual(reopened.view().stores,saved.stores);
  assert.throws(()=>requireListingProvider(saved.erpConnections[0],'amazon'),e=>e.status===409);
  let executed=0;
  const erp=createErpService({directory:path.join(f.directory,'erp'),mediaDirectory:path.join(f.directory,'media'),store:f.store,preferences:f.preferences,multisets:{list:()=>[]},adapter:{runDraft(){executed++;}},configuration:{}});
  assert.throws(()=>erp.storeConnection('amazon-one'),e=>e.status===409);
  const before=f.preferences.view();
  assert.throws(()=>f.preferences.update({revision:before.revision,stores:before.stores.map(s=>s.platform==='temu'?{...s,templates:[]}:s)}),/母稿/);
  assert.throws(()=>f.preferences.update({revision:before.revision,erpConnections:[{...before.erpConnections[0],provider:'miaoshou'}]}),/尚未接入/);
  assert.deepEqual(f.preferences.view(),before);
  assert.equal(erp.storeConnection('temu-one').target.draftId,'123456789');
  assert.equal(executed,0);
});

test('legacy products and task statuses are referenced without copying or replaying history',t=>{
  const f=fixture(t),at='2026-11-19T00:00:00.000Z';
  f.store.state.productBatches={old:{id:'old',platform:'temu',label:'已成功批次',phase:'completed',connectionBinding:{account:'private-binding'},createdAt:at,products:[{id:'p-old',name:'装饰画',description:'旧商品',images:[{url:'/media/input.png'}],groupId:'g-old',status:'completed'}]}};
  f.store.state.multisets={'g-old':{id:'g-old',phase:'completed',source:{platform:'temu',product_name:'装饰画'},createdAt:at,sets:[{images:[{taskId:'img-old',slot:'main_1'}]}]}};
  f.store.state.tasks={'hyrule_tasks/img-old':{status:'completed',imageUrl:'/media/output.png'},'agent_tasks/planning-old':{status:'running',payload:{agent_task_id:'planning-old',platform:'amazon',product_name:'正在构思',product_desc:'保留原状态'},createdAt:at}};
  f.store.state.drafts=[{id:'legacy-amazon',title:'亚马逊历史草稿',images:['/media/amazon.png'],createdAt:at}];
  const legacy=structuredClone(f.store.state);
  let writes=0;const realSave=f.store.save.bind(f.store);f.store.save=()=>{writes++;realSave();};
  const products={get:id=>structuredClone(f.store.state.productBatches[id]),create:()=>assert.fail('must never replay product creation')};
  const multisets={get:id=>structuredClone(f.store.state.multisets[id]),generate:()=>assert.fail('must never generate')};
  const batches=[{id:'erp-old',label:'已有发布记录',status:'publication-unknown',createdAt:at,store:{platform:'temu',browserKey:'private-profile'},rows:[{status:'publication-unknown'}]}];
  const erp={list:()=>structuredClone(batches),start:()=>assert.fail('must never submit')};
  const sourcing={view:()=>({searches:[{id:'search-old',status:'needs-review',filters:{keywords:['画']},createdAt:at}],batches:[]}),startBatch:()=>assert.fail('must never collect')};
  const workspace=createWorkspace({...f,products,multisets,erp,sourcing}),afterInitialization=writes;
  const first=workspace.view(),second=workspace.view();
  assert.deepEqual(first,second);assert.equal(writes,afterInitialization);
  assert.equal(first.products.filter(p=>p.name==='装饰画').length,1);
  const product=first.products.find(p=>p.id==='product-batch:old:p-old');
  assert.deepEqual(product.versions[0].images,[{url:'/media/output.png',slot:'main_1',kind:'generated'}]);
  assert.equal(first.tasks.find(t=>t.id==='product-batch:old').url,'/temu/listings?product=old');
  assert.equal(first.tasks.find(t=>t.id==='erp:erp-old').status,'publication-unknown');
  assert.equal(first.tasks.find(t=>t.id==='design:planning-old').status,'running');
  assert.equal(first.tasks.find(t=>t.id==='sourcing-search:search-old').status,'needs-review');
  assert.ok(!JSON.stringify(first).includes('private-binding'));assert.ok(!JSON.stringify(first).includes('private-profile'));
  workspace.updateProduct(product.id,{name:'新的资料备注',version:{id:'amazon-new',platform:'amazon',images:[{url:'/media/new-amazon.png'}]}});
  for(const key of Object.keys(legacy))assert.deepEqual(f.store.state[key],legacy[key],key);
  assert.equal(workspace.view().products.find(p=>p.id===product.id).versions.length,2);
  assert.equal(workspace.view().stores.find(s=>s.platform==='amazon').executionSupported,false);
  assert.equal(workspace.view().stores.find(s=>s.platform==='temu').executionSupported,true);
});

test('任务记录区分仅构思、构思排队、逐图进度与失败位置',t=>{
  const f=fixture(t),workspace=createWorkspace(f),tasks=f.store.state.tasks;
  const payload={product_name:'隔离测试',platform:'amazon'};
  const plan=tasks['agent_tasks/design']={status:'pending',payload,singleDesign:{phase:'planning',tasks:[{taskId:'main',slot:0},{taskId:'aplus',slot:7}]}};
  const current=()=>workspace.view().tasks.find(row=>row.id==='design:design');
  assert.deepEqual(current().designProgress,{planStatus:'pending',total:2,completed:0,failedImages:[]});
  plan.status='running';
  assert.equal(current().designProgress.planStatus,'running');
  plan.status='failed';
  assert.equal(current().status,'failed');
  assert.equal(current().designProgress.planStatus,'failed');
  plan.status='completed';
  plan.singleDesign.phase='generating';
  tasks['hyrule_tasks/aplus']={status:'failed'};
  assert.equal(current().status,'generating');
  assert.deepEqual(current().designProgress.failedImages,[2]);
  tasks['hyrule_tasks/main']={status:'completed'};
  assert.equal(current().status,'failed');
  assert.deepEqual(current().designProgress,{planStatus:'completed',total:2,completed:1,failedImages:[2]});
  tasks['hyrule_tasks/aplus'].status='completed';
  assert.equal(current().status,'completed');
  assert.equal(current().designProgress.completed,2);
  tasks['agent_tasks/review']={status:'completed',payload};
  assert.deepEqual(workspace.view().tasks.find(row=>row.id==='design:review').designProgress,{planStatus:'completed'});
});

test('all pages share durable context, separate design forms, and append-only platform versions',t=>{
  const f=fixture(t),workspace=createWorkspace(f);
  const product=workspace.createProduct({requestId:'manual-product-001',name:'统一商品',description:'同一份商品事实',images:['/media/input.png']});
  const same=workspace.createProduct({requestId:'manual-product-001',name:'统一商品',description:'同一份商品事实',images:['/media/input.png']});
  assert.equal(same.id,product.id);
  assert.throws(()=>workspace.createProduct({requestId:'manual-product-001',name:'改了内容'}),e=>e.status===409);
  const selected=workspace.context({revision:0,productId:product.id,storeKey:'amazon-one'});
  assert.equal(selected.platform,'amazon');assert.equal(selected.erpKey,'dxm-one');
  assert.throws(()=>workspace.context({revision:0,platform:'temu'}),e=>e.status===409);
  assert.throws(()=>workspace.context({platform:'temu',storeKey:'amazon-one'}),/不一致/);
  const switched=workspace.context({platform:'temu'});assert.equal(switched.storeKey,'');assert.equal(switched.productId,product.id);
  const amazon={id:'single:amz',platform:'amazon',status:'completed',images:[{url:'/media/amazon.png',originalImageUrl:'/media/amazon-original.png',kind:'aplus',slot:'aplus_1',width:1464,height:600}]};
  workspace.updateProduct(product.id,{version:amazon});
  workspace.updateProduct(product.id,{version:{id:'single:temu',platform:'temu',status:'completed',images:['/media/temu.png']}});
  const updated=workspace.updateProduct(product.id,{version:amazon});assert.equal(updated.versions.length,2);
  assert.equal(updated.versions[0].images[0].originalImageUrl,'/media/amazon-original.png');
  const key=product.id+':amazon';
  const saved=workspace.designState(key,{revision:0,data:{productName:'统一商品',outputScope:'main7+premium5',imageRatio:'1464:600'}});
  assert.equal(saved.revision,1);assert.throws(()=>workspace.designState(key,{revision:0,data:{productName:'过期表单'}}),e=>e.status===409);
  workspace.designState(product.id+':temu',{data:{imageRatio:'1:1',outputScope:'main7'}});
  const persisted=new Store(f.directory),reopened=createWorkspace({...f,store:persisted});
  assert.equal(reopened.context().productId,product.id);assert.equal(reopened.context().platform,'temu');
  assert.equal(reopened.view().products[0].versions.length,2);
  assert.equal(reopened.designState(key).data.outputScope,'main7+premium5');
  assert.equal(reopened.designState(product.id+':temu').data.imageRatio,'1:1');
  const response=reopened.view();response.products[0].name='外部误改';assert.equal(reopened.view().products[0].name,'统一商品');
});

test('legacy UI draft persistence uses scoped keys and refuses stale updates and credentials',t=>{
  const f=fixture(t),workspace=createWorkspace(f),key='listing:review:550e8400-e29b-41d4-a716-446655440000';
  assert.deepEqual(workspace.uiState(key),{key,revision:0,data:null});
  workspace.uiState(key,{revision:0,data:{storeKey:'temu-one',rows:[{productCode:'A-1',title:'待核对'}]}});
  assert.throws(()=>workspace.uiState(key,{revision:0,data:{rows:[]}}),e=>e.status===409);
  assert.throws(()=>workspace.uiState('listing:review:../../settings',{data:{}}),/编号无效/);
  assert.throws(()=>workspace.uiState('settings:secrets',{data:{}}),/编号无效/);
  for(const data of [{models:{PLANNER_API_KEY:'do-not-persist'}},{password:'hidden'},JSON.parse('{"__proto__":{"polluted":true}}')])assert.throws(()=>workspace.uiState('settings:editor',{data}),/凭据|特殊/);
  assert.throws(()=>workspace.designState('blank:amazon',{data:{image:{url:'x',credentials:{token:'no'}}}}),/凭据/);
  assert.equal({}.polluted,undefined);
  const reopened=createWorkspace({...f,store:new Store(f.directory)});assert.equal(reopened.uiState(key).data.rows[0].productCode,'A-1');
  workspace.uiState('listing:intake',{data:null});assert.equal(workspace.uiState('listing:intake').data,null);
  assert.throws(()=>workspace.createProduct({name:'bad image',images:['javascript:alert(1)']}),/图片/);
  assert.throws(()=>workspace.createProduct({name:'bad image',images:['/media/%2e%2e/private.json']}),/图片/);
});

test('local folder ingestion reuses the existing importer and stable catalog identity',async t=>{
  const f=fixture(t),calls=[],folder=path.join(f.directory,'原图产品'),sourceDirectory=path.join(folder,'CANVAS');
  fs.mkdirSync(sourceDirectory,{recursive:true});
  const products={importFolder:async input=>{calls.push(input);return {sourceFolder:folder,outputParent:path.join(f.directory,'results'),label:'原图产品',ignoredFolders:[],products:[{id:'old-import-id',sourceDirectory,automaticCode:false,productCode:'CANVAS',name:'画',description:'原始事实',count:2,templateKey:'mother',images:[{url:'/media/original.png',filename:'产品主体图-1.png'}]}]};},create:()=>assert.fail('import must not create execution batch')};
  const workspace=createWorkspace({...f,products});
  const result=await workspace.importFolder({folder});
  const repeat=await workspace.importFolder({folder});
  assert.equal(result.products[0].id,repeat.products[0].id);assert.equal(workspace.view().products.length,1);
  assert.equal(result.products[0].productCode,'CANVAS');assert.equal(result.products[0].count,2);assert.equal(result.products[0].templateKey,'mother');
  assert.equal(result.products[0].source.kind,'local-folder');assert.equal(calls.length,2);
  assert.equal(f.store.state.productBatches,undefined);
});

async function writeFolderMedia(directory){
  const media=path.join(directory,'media');
  fs.mkdirSync(media,{recursive:true});
  for(const [label,background] of [['A','#ff0000'],['B','#0000ff']]){
    const png=await sharp({create:{width:1,height:1,channels:3,background}}).png({compressionLevel:0}).toBuffer();
    for(const prefix of ['old','new'])fs.writeFileSync(path.join(media,prefix+'-'+label+'.png'),png);
  }
  return media;
}

function addLegacyFolderProduct(store,folder,name,productCode,image,versions){
  const id='local_'+createHash('sha256').update(folder+'\n'+productCode).digest('hex').slice(0,24);
  const product={id,name,productCode,images:[{url:image}],versions,description:'旧资料',source:{kind:'local-folder',folder,productCode},createdAt:'2026-11-20T12:00:00.000Z',updatedAt:'2026-11-20T12:00:00.000Z'};
  store.state.workspace.products[id]=product;
  return structuredClone(product);
}

async function legacyFolderFixture(t,firstProductName){
  const f=fixture(t),parent=path.join(f.directory,'商品原图'),remaining=path.join(parent,'甲');
  fs.mkdirSync(remaining,{recursive:true});
  const media=await writeFolderMedia(f.directory);
  const products={importFolder:async({folder})=>{
    assert.ok(folder===parent||folder===remaining);
    return {sourceFolder:folder,products:[{sourceDirectory:remaining,automaticCode:true,productCode:'P001',name:'甲',description:'甲的新资料',images:[{url:'/media/new-A.png'}]}]};
  }};
  const workspace=createWorkspace({...f,products});
  const firstImage=firstProductName==='甲'?'/media/old-A.png':'/media/old-B.png';
  const first=addLegacyFolderProduct(f.store,parent,firstProductName,'P001',firstImage,['amazon','temu'].map(platform=>({id:platform+'-B',platform,status:'completed',images:[{url:'/media/'+platform+'-B.png'}]})));
  const second=addLegacyFolderProduct(f.store,parent,'甲','P002','/media/old-A.png',[]);
  workspace.context({productId:first.id});
  workspace.designState(second.id+':amazon',{data:{productId:second.id,name:'甲的设计草稿'}});
  const reopen=()=>createWorkspace({...f,products,store:new Store(f.directory)});
  return {parent,remaining,first,second,media,reopen};
}

for(const initialRoute of ['父目录','商品目录']){
  test('首次从'+initialRoute+'重导旧档案时保留原商品 ID、货号和成品归属',async t=>{
    const {parent,remaining,first,second,reopen}=await legacyFolderFixture(t,'乙');
    const routes=initialRoute==='父目录'?[parent,remaining]:[remaining,parent];
    for(const folder of routes){
      const workspace=reopen();
      const {products:[imported]}=await workspace.importFolder({folder});
      assert.equal(imported.id,second.id);
      assert.equal(imported.productCode,'P002');
      assert.equal(imported.description,'甲的新资料');
      assert.deepEqual(imported.images,[{url:'/media/new-A.png'}]);
      assert.deepEqual(imported.versions,[]);
      const saved=workspace.view().products;
      assert.equal(saved.length,2);
      const archived=saved.find(product=>product.id===first.id);
      assert.equal(archived.name,'乙');
      assert.deepEqual(archived.images,first.images);
      assert.deepEqual(archived.versions,first.versions);
      assert.equal(workspace.context().productId,first.id);
      assert.equal(workspace.designState(imported.id+':amazon').data.productId,second.id);
    }
  });
}

test('旧档案目录名称出现歧义时，重导创建独立商品并保留两份旧档案',async t=>{
  const {parent,remaining,first,second,reopen}=await legacyFolderFixture(t,'甲');
  const workspace=reopen(),{products:[imported]}=await workspace.importFolder({folder:parent});
  assert.notEqual(imported.id,first.id);
  assert.notEqual(imported.id,second.id);
  assert.deepEqual(imported.versions,[]);
  const saved=workspace.view().products;
  assert.equal(saved.length,3);
  for(const original of [first,second]){
    const archived=saved.find(product=>product.id===original.id);
    assert.deepEqual(archived.images,original.images);
    assert.deepEqual(archived.versions,original.versions);
  }
  const {products:[again]}=await reopen().importFolder({folder:remaining});
  assert.equal(again.id,imported.id);
});

test('旧档案名称相符但原图内容不符时，成品保留在原档案',async t=>{
  const {parent,first,second,media,reopen}=await legacyFolderFixture(t,'乙');
  const oldImage=path.join(media,'old-A.png'),newImage=path.join(media,'new-A.png');
  fs.copyFileSync(path.join(media,'old-B.png'),newImage);
  assert.equal(fs.statSync(oldImage).size,fs.statSync(newImage).size);
  assert.notDeepEqual(fs.readFileSync(oldImage),fs.readFileSync(newImage));
  const workspace=reopen();
  const original=workspace.updateProduct(second.id,{version:{id:'amazon-A',platform:'amazon',status:'completed',images:[{url:'/media/amazon-A.png'}]}});
  const {products:[imported]}=await workspace.importFolder({folder:parent});
  assert.notEqual(imported.id,second.id);
  assert.notEqual(imported.id,first.id);
  assert.deepEqual(imported.versions,[]);
  assert.deepEqual(imported.images,[{url:'/media/new-A.png'}]);
  const saved=reopen().view().products;
  assert.equal(saved.length,3);
  for(const old of [first,original]){
    const archived=saved.find(product=>product.id===old.id);
    assert.deepEqual(archived.images,old.images);
    assert.deepEqual(archived.versions,old.versions);
  }
});

test('曾分别导入且旧货号均为 P001 的两个商品，一起重导保留各自 ID 和成品并分配不同货号',async t=>{
  const f=fixture(t),parent=path.join(f.directory,'商品原图');
  await writeFolderMedia(f.directory);
  const entries=[{name:'甲',label:'A',platform:'amazon'},{name:'乙',label:'B',platform:'temu'}];
  const items=entries.map(({name,label},index)=>{
    const sourceDirectory=path.join(parent,name);
    fs.mkdirSync(sourceDirectory,{recursive:true});
    return {sourceDirectory,automaticCode:true,productCode:'P00'+(index+1),name,images:[{url:'/media/new-'+label+'.png'}]};
  });
  const products={importFolder:async({folder})=>{
    assert.equal(folder,parent);
    return {sourceFolder:parent,products:structuredClone(items)};
  }};
  createWorkspace({...f,products});
  const originals=entries.map(({name,label,platform},index)=>{
    const version={id:platform+'-'+label,platform,status:'completed',images:[{url:'/media/'+platform+'-'+label+'.png'}]};
    return addLegacyFolderProduct(f.store,items[index].sourceDirectory,name,'P001','/media/old-'+label+'.png',[version]);
  });
  f.store.save();
  const reopen=()=>createWorkspace({...f,products,store:new Store(f.directory)});
  async function importAndCheck(){
    const {products:imported}=await reopen().importFolder({folder:parent});
    assert.equal(imported.length,2);
    for(const old of originals){
      const current=imported.find(product=>product.name===old.name);
      assert.equal(current.id,old.id);
      assert.deepEqual(current.versions,old.versions);
    }
    const codes=imported.map(product=>product.productCode);
    assert.equal(new Set(codes).size,2);
    assert.equal(reopen().view().products.length,2);
    return codes;
  }
  const codes=await importAndCheck();
  assert.deepEqual(await importAndCheck(),codes);
});

test('selected sourcing records enter the catalog through read-only views without paid detail requests',t=>{
  const f=fixture(t),batch={id:'selected-batch',searchId:'search',createdAt:'2026-11-19T00:00:00Z',rows:[{goodsId:'123456789',title:'已选择商品',status:'needs-review',sourceUrl:'https://www.temu.com/g-123456789.html'}]};
  const sourcing={view:()=>({batches:[batch],searches:[]}),getBatch:()=>structuredClone(batch),getSearch:()=>({rows:[{goodsId:'123456789',raw:{thumbnail:'https://img.kwcdn.com/image.jpg'}}]}),startBatch:()=>assert.fail('must not resubmit collection')};
  const workspace=createWorkspace({...f,sourcing}),product=workspace.view().products[0];
  assert.equal(product.id,'sourcing:selected-batch:123456789');assert.equal(product.versions[0].status,'needs-review');
  assert.equal(product.images[0].category,'来源缩略图');assert.equal(product.source.batchId,batch.id);
  assert.deepEqual(batch.rows[0].status,'needs-review');
});
