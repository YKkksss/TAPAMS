import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {merchantFixture} from './merchant-fixture.mjs';
import {buildPlan} from '../src/planner.mjs';

const designRequirement='单张正面构图，保留暖色光源';

async function setup(t,platform){
  const fixture=await merchantFixture({planner:async payload=>buildPlan(payload,[])});
  let browser;
  t.after(async()=>{
    try{await browser?.close();}finally{await fixture.close();}
  });
  const source=async(name,description,background)=>{
    const bytes=await sharp({create:{width:80,height:80,channels:3,background}}).png().toBuffer();
    return {name,description,images:[{url:fixture.app.saveImage(bytes),filename:name+'.png',category:'产品主体图'}]};
  };
  const old=await source('小台灯','高度 20 cm','#244f76');
  const updated=await source('大台灯','高度 40 cm','#fe9329');
  const product=await fixture.api('/api/workspace/products',old);
  const url=fixture.base+'/design?platform='+platform+'&product='+encodeURIComponent(product.id);
  const update=fields=>fixture.api('/api/workspace/products/'+product.id,fields);
  const readCatalog=async()=>(await fixture.api('/api/workspace')).products.find(item=>item.id===product.id);
  const appState={prodName:old.name,prodDesc:old.description,materialMeta:old.images.map(image=>({...image,id:'主图'})),
    generationMode:'fast',designScope:'main_count',mainImageCount:1,modelChoice:'gpt-image-2',strictReq:designRequirement,
    imageSlots:Array(14).fill(null),activeKieTasks:[]};
  const draft=await fixture.api('/api/workspace/design-state?key='+encodeURIComponent(product.id+':'+platform),{data:{appState}});
  browser=await chromium.launch({channel:'msedge',headless:true,env:{...process.env,TEMP:fixture.dir,TMP:fixture.dir}});
  const context=await browser.newContext();
  await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.base?route.continue():route.abort());
  const page=await context.newPage(),generation=[];
  page.on('request',request=>{
    if(request.url()===fixture.base+'/api/single-design'&&request.method()==='POST')generation.push(request.postDataJSON());
  });
  async function open(){
    await page.goto(url);
    await page.waitForFunction(()=>typeof __idbRestored!=='undefined'&&__idbRestored&&document.querySelector('#generateReviewedPlan')&&!document.querySelector('#mainBtn').disabled);
  }
  return {page,open,update,readCatalog,old,updated,draft,generation,base:fixture.base,productId:product.id};
}

function checkSource(catalog,expected){
  assert.deepEqual([catalog.name,catalog.description,catalog.images.map(image=>image.url)],
    [expected.name,expected.description,expected.images.map(image=>image.url)]);
}

async function generate(f,expected,platform){
  await f.page.locator('#mainBtn').click();
  await f.page.waitForFunction(()=>document.querySelector('#singleGenerationStatus')?.textContent.includes('已保存到商品库'));
  const catalog=await f.readCatalog();
  checkSource(catalog,expected);
  assert.equal(f.generation.length,1);
  const [sent]=f.generation;
  assert.equal(sent.strict_requirements,designRequirement);
  assert.deepEqual([sent.workspace_product_id,sent.product_name,sent.product_desc,sent.categorized_images.map(image=>image.url)],
    [f.productId,expected.name,expected.description,expected.images.map(image=>image.url)]);
  const versions=catalog.versions.filter(version=>version.platform===platform&&version.source.kind==='single-design');
  assert.equal(versions.length,1);
  assert.equal(versions[0].images.length,1);
}

test('H05 从旧 Amazon 草稿生成时使用商品库更正的名称、尺寸和原图',async t=>{
  const f=await setup(t,'amazon');
  await f.update(f.updated);
  await f.open();
  await generate(f,f.updated,'amazon');
});

test('H05 商品名不变只换原图时，IndexedDB 中的旧图完整缓存不能替代新图',async t=>{
  const f=await setup(t,'amazon');
  // 在同源页面预置旧编辑器的完整缓存，再正常打开设计页触发 IndexedDB 恢复。
  await f.page.goto(f.base+'/api/status');
  await f.page.evaluate(async draft=>{
    const state=structuredClone(draft.data.appState),material=state.materialMeta[0];
    const photo=await (await fetch(material.url)).blob();
    material.preview=await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.readAsDataURL(photo);});
    material.base64=material.preview.split(',')[1];
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('hyrule_persist',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('state');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try{
      const tx=db.transaction('state','readwrite');
      tx.objectStore('state').put(state,'workspace::'+draft.key+'::'+draft.revision+'::'+location.host);
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    }finally{db.close();}
  },f.draft);
  const edited={...f.old,images:f.updated.images};
  await f.update({images:edited.images});
  await f.open();
  await generate(f,edited,'amazon');
});

test('H05 商品库在设计页打开后被修改时阻止旧任务，重新打开后可提交本次主动编辑',async t=>{
  const f=await setup(t,'temu');
  await f.open();
  await f.page.evaluate(()=>window.WorkspaceSaveDesign());
  await f.update(f.updated);
  await f.page.locator('#mainBtn').click();
  await f.page.waitForFunction(()=>!document.querySelector('#mainBtn').disabled);
  assert.match(await f.page.locator('#singleGenerationStatus').textContent(),/刷新|重新打开|重新载入/);
  assert.equal(f.generation.length,0);
  checkSource(await f.readCatalog(),f.updated);

  await f.open();
  assert.equal(await f.page.locator('#prodName').inputValue(),f.updated.name);
  assert.equal(await f.page.locator('#prodDesc').inputValue(),f.updated.description);
  const edited={...f.updated,name:'阅读台灯',description:'高度 40 cm，适合书桌'};
  for(const [field,value] of [['prodName',edited.name],['prodDesc',edited.description]]){
    await f.page.locator('#'+field).click();
    await f.page.locator('#feTextarea').fill(value);
    await f.page.getByRole('button',{name:'确认填入'}).click();
  }
  await f.page.evaluate(()=>window.WorkspaceSaveDesign());
  await f.open();
  assert.equal(await f.page.locator('#prodName').inputValue(),edited.name);
  await generate(f,edited,'temu');
});
