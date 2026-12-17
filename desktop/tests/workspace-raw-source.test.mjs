import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {merchantFixture} from './merchant-fixture.mjs';
import {writeWorkbook} from '../src/workbook.mjs';

async function fixture(t,options){
  const f=await merchantFixture(options);
  t.after(async()=>{
    await f.close();
    assert.equal(fs.existsSync(f.dir),false);
  });
  const raw=id=>f.api('/api/workspace/listing-source',{productId:id,platform:'temu',source:'raw'});
  return {...f,raw};
}

test('M04 旧成品草稿只能用后来补入的原图开始裂变，保存后仍归属原商品',async t=>{
  const f=await fixture(t);
  const original=f.app.saveImage(fs.readFileSync(path.join(f.input,'CANVAS-A','01.png')));
  const finished=f.app.saveImage(await sharp({create:{width:120,height:120,channels:3,background:'#010203'}}).png().toBuffer());
  const draft={id:'previously-finished',platform:'temu',title:'旧商品',status:'draft',images:[finished]};
  f.app.store.state.drafts.push(draft);
  const id='draft:'+draft.id;
  await assert.rejects(f.raw(id),/没有原图/);
  await f.api('/api/workspace/products/'+id,{images:[{url:finished},{url:original}],description:'原商品描述',productCode:'OLD01'});
  const result=await f.raw(id);
  assert.deepEqual(result.products[0].images,[{url:original}]);
  assert.equal(result.products[0].workspaceProductId,id);
  assert.equal(result.products[0].productCode,'OLD01');
  assert.equal(result.products[0].description,'原商品描述');
  assert.deepEqual(await f.api('/api/products'),[]);
  const saved=await f.api('/api/products',{requestId:'m04-raw-draft',platform:'temu',storeKey:'merchant-ca',products:result.products,imageCount:1,ratio:'1:1',mode:'fast'});
  assert.equal(saved.products[0].workspaceProductId,id);
  const catalog=(await f.api('/api/workspace')).products;
  assert.deepEqual(catalog.map(product=>product.id),[id]);
  assert.deepEqual(f.app.store.state.drafts,[draft]);
  assert.equal(f.writes.length,0);
});

test('M04 复用本地原图，读取其他图片时保持顺序，拒绝缺图、超量及不完整的导入',async t=>{
  const remote=await sharp({create:{width:32,height:32,channels:3,background:'#781307'}}).png().toBuffer();
  const truncated=remote.subarray(0,Math.floor(remote.length/2));
  assert.equal((await sharp(truncated).metadata()).width,32);
  const f=await fixture(t,{download:async url=>{
    if(url==='https://example.test/truncated.png')return truncated;
    if(url!=='https://example.test/source.png')throw new Error('模拟原图读取失败');
    return remote;
  }});
  const local=f.app.saveImage(fs.readFileSync(path.join(f.input,'CANVAS-A','01.png')));
  const name='混合来源',url='https://example.test/source.png',fileList=()=>fs.readdirSync(f.app.mediaDirectory).sort();
  const product=await f.api('/api/workspace/products',{name});
  const setImages=images=>f.api('/api/workspace/products/'+product.id,{images});
  await assert.rejects(f.raw(product.id),/没有原图/);
  await setImages(Array(9).fill(local));
  await assert.rejects(f.raw(product.id),/9 张.*1—8 张/);
  await setImages([url,'https://example.test/failure.png']);
  const before=fileList();
  await assert.rejects(f.raw(product.id),/模拟原图读取失败/);
  assert.deepEqual(fileList(),before);
  await setImages([url,'/media/missing-image.png']);
  await assert.rejects(f.raw(product.id),/原图不存在/);
  assert.deepEqual(fileList(),before);
  const broken=f.app.saveImage(truncated),withBroken=fileList();
  for(const invalid of [broken,'https://example.test/truncated.png']){
    await setImages([url,invalid]);
    await assert.rejects(f.raw(product.id),/第 2 张商品原图无法解码/);
    assert.deepEqual(fileList(),withBroken);
  }

  writeWorkbook([{productCode:'CANVAS-A',title:name,englishTitle:'Canvas A'}],path.join(f.input,'商品.xlsx'));
  const preview=await f.api('/api/temu/erp/import-folder',{folder:f.input});
  const cached=preview.folders[0].images[0].url;
  const cachedBytes=Buffer.from(await (await fetch(f.base+cached)).arrayBuffer());
  await setImages([local,url,cached]);
  const imported=await f.raw(product.id),[first,second,third]=imported.products[0].images;
  assert.equal(first.url,local);
  const remoteFile=path.join(f.app.mediaDirectory,path.basename(second.url));
  assert.deepEqual(fs.readFileSync(remoteFile),remote);
  assert.deepEqual(fs.readFileSync(path.join(f.app.mediaDirectory,path.basename(third.url))),cachedBytes);
  fs.writeFileSync(remoteFile,Buffer.alloc(remote.length));
  assert.deepEqual(await f.raw(product.id),imported);
  assert.deepEqual(fs.readFileSync(remoteFile),remote);
  assert.equal(fileList().length,withBroken.length+2);
  assert.deepEqual(await f.api('/api/products'),[]);
  assert.equal(f.app.store.state.drafts.length,0);
});
