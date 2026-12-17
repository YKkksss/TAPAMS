import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {readMother,copyMother,checkMother,checkMotherCopy,readMotherExtras,waitForMotherForm} from '../workspace-support/auto-listing/scripts/lib/temu-mothers.mjs';
import {domAction,clearInheritedMainImages} from '../workspace-support/auto-listing/scripts/lib/draft-ui.mjs';
import {readPage} from '../workspace-support/auto-listing/scripts/inspect-draft.mjs';
import {variantControls,variantTable} from './fixtures/temu-variant-form.mjs';

const imageHost = 'wxalbum-10001658-file.dianxiaomi.com';
const store = {draftId:'910000000000001001',expectedStore:'店铺1',expectedSite:'加拿大站'};

async function cdp(page) {
  const session = await page.context().newCDPSession(page);
  return {send:(...args)=>session.send(...args),evaluate:(...args)=>page.evaluate(...args)};
}

function motherForm({skuImages, mainImage, carousel, detailImage, shop = store.expectedStore, title = '测试母稿', stock = '12', rows = [{}],
  variants = [{kind:'风格',values:['日系']},{kind:'颜色',values:[]}], table}) {
  const selection = text => `<span class="ant-select-selection-item">${text}</span>`;
  const field = (label, content) => `<div class="ant-form-item"><label class="ant-form-item-label">${label}</label>${content}</div>`;
  const inputs = {variationSku:'QA-0',price:'10',skuLength:'10',skuWidth:'10',skuHeight:'10',weight:'10',stock};
  return `<meta charset="utf-8">
    <div class="btn-user"><span class="user-name">fixture</span></div>
    ${field('店铺账号',selection(shop))}
    ${field('经营站点',selection(store.expectedSite))}
    ${field('产品分类',selection('海报和印刷品'))}
    ${field('承诺发货时效',selection('2天'))}
    ${field('运费模板',selection('加拿大'))}
    ${field('产品标题',`<input value="${title}">`)}
    ${variantControls(variants)}
    <div class="in-selector ant-select-multiple ant-select-allow-clear">${selection('加拿大仓')}</div>
    ${table ?? (rows.map(row=>Object.entries({...inputs,...row}).map(([name,value])=>`<input name="${name}" value="${value}">`).join('')).join('') +
      `<div class="sku-image">${skuImages.map(url=>`<img src="${url}">`).join('')}</div>`)}
    ${carousel ?? `<div class="mainImage"><div class="img-list"><div><img src="${mainImage}"><a class="icon_delete" onclick="this.parentElement.remove()">删除</a></div></div></div>`}
    <div id="wirelessDescContentBox"><img src="${detailImage}"></div>`;
}

async function isolatedMotherContext(t, prefix) {
  const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),prefix));
  let context;
  t.after(async()=>{
    try {await context?.close();}
    finally {
      assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(os.tmpdir()));
      fs.rmSync(directory,{recursive:true,force:true,maxRetries:3});
      assert.equal(fs.existsSync(directory),false);
    }
  });
  context=await chromium.launchPersistentContext(path.join(directory,'edge'),{channel:'msedge',headless:true,
    serviceWorkers:'block',env:{...process.env,TEMP:directory,TMP:directory}});
  return context;
}

test('M01：母稿控件缺失、数据无效及异步加载能分别判断', {concurrency:true}, async t=>{
  const context=await isolatedMotherContext(t,'erp-mother-m01-');
  const image='https://'+imageHost+'/mother.jpg';
  const jpeg=await sharp({create:{width:800,height:800,channels:3,background:'#eee'}}).jpeg().toBuffer();
  await context.route('**/*',async route=>{
    assert.equal(route.request().method(),'GET');
    assert.equal(route.request().url(),image);
    await route.fulfill({contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:jpeg});
  });
  const read=async({controls='',stock,expectedSite=store.expectedSite,timeout,copy=false})=>{
    const page=await context.newPage();
    try {
      const html=motherForm({skuImages:[image],mainImage:image,detailImage:image,stock});
      const pathname=copy?'quoteEdit':'edit';
      await page.route('https://www.dianxiaomi.com/web/popTemu/'+pathname+'?id='+store.draftId,route=>{
        assert.equal(route.request().method(),'GET');
        return route.fulfill({contentType:'text/html; charset=utf-8',body:html+'<script>'+controls+'</script>'});
      });
      const source=await cdp(page),expected={...store,expectedSite};
      return timeout===undefined?await readMother(source,expected):await waitForMotherForm(source,expected,{timeout,copy});
    } finally {await page.close();}
  };
  const withoutDescription="document.querySelector('#wirelessDescContentBox').remove();";
  const withoutSkuAndStock="document.querySelector('[name=variationSku]').remove();document.querySelector('[name=stock]').remove();";
  await Promise.all([
    t.test('只有描述容器缺失',async()=>{
      await assert.rejects(read({controls:withoutDescription}),error=>{
        assert.match(error.message,/描述区域未出现/);
        assert.doesNotMatch(error.message,/SKU 输入框|库存输入框|需大于 0/);
        return true;
      });
    }),
    t.test('同时缺少 SKU 和库存控件',async()=>{
      await assert.rejects(read({controls:withoutSkuAndStock}),error=>{
        assert.match(error.message,/SKU 输入框未出现/);
        assert.match(error.message,/库存输入框未出现/);
        assert.doesNotMatch(error.message,/描述区域未出现|需大于 0/);
        return true;
      });
    }),
    t.test('库存控件存在但值为空',async()=>{
      await assert.rejects(read({stock:''}),/母稿库存需大于 0/);
    }),
    t.test('站点不匹配且 SKU 和库存未加载',async()=>{
      await assert.rejects(read({controls:withoutSkuAndStock,expectedSite:'美国站'}),error=>{
        assert.match(error.message,/加拿大站/);
        assert.match(error.message,/美国站/);
        return true;
      });
    }),
    t.test('等待中切换到其他母稿，不沿用原页面的缺失控件',async()=>{
      const controls=withoutDescription+"setTimeout(()=>history.replaceState(null,'','?id=9988776655'),1000);";
      await assert.rejects(read({controls,timeout:2400}),error=>{
        assert.equal(error.code,'ERP_WAIT_TIMEOUT');
        assert.doesNotMatch(error.message,/描述区域未出现/);
        return true;
      });
    }),
    t.test('引用副本的库存控件数须与 SKU 行数一致',async()=>{
      const controls="const stock=document.querySelector('[name=stock]');stock.after(stock.cloneNode());";
      await assert.rejects(read({controls,copy:true,timeout:1000}),/库存/);
    }),
    t.test('描述控件晚于 SKU 和库存出现后能够通过',async()=>{
      const controls="const box=document.querySelector('#wirelessDescContentBox');box.remove();setTimeout(()=>document.body.append(box),1100);";
      const {mother}=await read({controls});
      assert.deepEqual(mother.media.detailImages,[image]);
    })
  ]);
});

test('M02：区分母稿 SKU 行数、字段数量与实际数值错误', async t=>{
  const context=await isolatedMotherContext(t,'erp-mother-m02-');
  const page=await context.newPage();
  const source=await cdp(page);
  const editUrl='https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId;
  const image='https://'+imageHost+'/mother.jpg';
  const jpeg=await sharp({create:{width:800,height:800,channels:3,background:'#eee'}}).jpeg().toBuffer();
  const first={variationSku:'SKU-A',price:'74.26',skuLength:'20',skuWidth:'15',skuHeight:'3',weight:'0.4',stock:'500'};
  const second={variationSku:'SKU-B',price:'100.70',skuLength:'30',skuWidth:'25',skuHeight:'4',weight:'0.6',stock:'500'};
  const requests=[];
  let html;
  await context.route('**/*',async route=>{
    const request=route.request();
    requests.push({method:request.method(),url:request.url()});
    if(request.method()==='GET'&&request.url()===editUrl)return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    if(request.method()==='GET'&&request.url()===image)return route.fulfill({contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:jpeg});
    return route.abort();
  });
  const read=async(rows,extraInput='')=>{
    html=motherForm({rows,skuImages:[image],mainImage:image,detailImage:image})+extraInput;
    return readMother(source,store);
  };
  await t.test('两行均为正数但缺少可辨认的组合时，拒绝猜测行映射',async()=>{
    await assert.rejects(read([first,second]),error=>{
      assert.match(error.message,/规格|无法.*行|识别.*行/);
      assert.doesNotMatch(error.message,/仅支持单 SKU|需大于 0/);
      return true;
    });
    assert.deepEqual((await source.evaluate(readPage,store)).variantFields.stock,['500','500']);
  });
  await t.test('第二行出现无效重量时只追加重量错误',async()=>{
    await assert.rejects(read([first,{...second,weight:'0'}]),error=>{
      assert.match(error.message,/重量.*需大于 0/);
      assert.doesNotMatch(error.message,/价格需大于 0|库存需大于 0/);
      return true;
    });
  });
  await t.test('单行合法母稿通过数值和图片校验',async()=>{
    const {mother,extra}=await read([first]);
    assert.deepEqual(mother.variantFields.price,['74.26']);
    assert.equal(extra.skuPreviewCheck.checked,true);
  });
  await t.test('单行中空值、非数值及非正数均提示对应字段',async()=>{
    const invalid={...first,price:'0',skuLength:'-1',skuWidth:'abc',skuHeight:'',weight:'Infinity',stock:' '};
    await assert.rejects(read([invalid]),error=>{
      const issues=['价格','包裹长度','包裹宽度','包裹高度','重量','库存'].map(label=>'母稿'+label+'需大于 0');
      assert.deepEqual(error.message.split('；').sort(),issues.sort());
      return true;
    });
  });
  await t.test('单行中出现两个正数库存控件时提示数量异常',async()=>{
    await assert.rejects(read([first],'<input name="stock" value="500">'),error=>{
      assert.match(error.message,/库存/);
      assert.doesNotMatch(error.message,/需大于 0/);
      return true;
    });
  });
  assert.equal(requests.filter(request=>request.url===editUrl).length,5);
  assert.deepEqual(requests.filter(request=>request.method!=='GET'||![editUrl,image].includes(request.url)),[]);
});

test('exact link creates an unsaved copy; wrong shops, changed copied fields and original edit writes are rejected',async t=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});t.after(()=>browser.close());const context=await browser.newContext();const original=await context.newPage(),copy=await context.newPage();
 const source=await cdp(original),target=await cdp(copy);
 const seen=[];let wrongShop=false,wrongTitle=false;
 const image='https://'+imageHost+'/source.jpg';
 const square=await sharp({create:{width:800,height:800,channels:3,background:'#eee'}}).jpeg().toBuffer();let imageBytes=square;
 await context.route('**/*',async route=>{assert.equal(route.request().method(),'GET','mother validation must never save or publish');const u=new URL(route.request().url());if(u.hostname!=='www.dianxiaomi.com')return route.fulfill({status:200,contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:imageBytes});seen.push(u.pathname+u.search);const quoted=u.pathname.endsWith('quoteEdit');
  const html=motherForm({skuImages:[image],mainImage:image,detailImage:image,shop:wrongShop&&quoted?'店铺2':store.expectedStore,title:wrongTitle&&quoted?'另一商品':'source '+u.searchParams.get('id'),stock:quoted?'':'12'});
  await route.fulfill({contentType:'text/html; charset=utf-8',body:html});});
 imageBytes=await sharp({create:{width:1280,height:1949,channels:3,background:'#eee'}}).jpeg().toBuffer();
 await assert.rejects(readMother(source,store),/1280×1949.*方图/);assert.equal(seen.some(s=>s.includes('quoteEdit')),false);
 imageBytes=Buffer.from('broken image');await assert.rejects(readMother(source,store),/无法核验母稿 SKU 预览图/);
 imageBytes=square;
 const {mother,extra}=await readMother(source,store);await copyMother(target,store,mother,extra);assert.ok(seen.includes('/web/popTemu/quoteEdit?id='+store.draftId));assert.equal(await copy.locator('[name=stock]').inputValue(),'12');
 assert.equal(extra.skuPreviewCheck.checked,true);assert.equal(extra.skuPreviewCheck.width,800);
 await assert.rejects(source.evaluate(domAction,{locator:{selector:'input[name=stock]'},action:'fill',value:'999'}),/new unsaved/);assert.equal(await original.locator('[name=stock]').inputValue(),'12');
 await clearInheritedMainImages(target,mother.media.mainImages);assert.equal(await copy.locator('.mainImage img').count(),0);assert.equal(await original.locator('.mainImage img').count(),1);assert.equal(await copy.locator('.sku-image img').getAttribute('src'),image);
 await copy.goto('https://www.dianxiaomi.com/web/popTemu/quoteEdit?id=220114595118926212');await assert.rejects(target.evaluate(domAction,{locator:{selector:'input[name=stock]'},action:'fill',value:'999'}),/new unsaved/);
 wrongShop=true;await assert.rejects(copyMother(target,store,mother,extra),/母稿属于.*店铺2/);wrongShop=false;wrongTitle=true;await assert.rejects(copyMother(target,store,mother,extra),/产品标题.*不一致/);
 assert.deepEqual((await source.evaluate(readPage,store)).variantFields,mother.variantFields);
});

test('动态母稿只读取表格中实际出现的 SKU 组合，副本按组合恢复库存', async t=>{
  const context=await isolatedMotherContext(t,'erp-dynamic-mother-');
  const source=await cdp(await context.newPage()),copy=await cdp(await context.newPage());
  const variants=[{kind:'尺寸',values:['M','S']},{kind:'颜色',values:['蓝','红']}];
  const imageA='https://'+imageHost+'/blue.png',imageB='https://'+imageHost+'/red.png';
  const png=await sharp({create:{width:800,height:800,channels:3,background:'#d9f0ee'}}).png().toBuffer();
  const base={price:'12',skuLength:'10',skuWidth:'12',skuHeight:'3',weight:'0.2',identifierCode:'abc'};
  const first={specs:['M','蓝'],fields:{...base,variationSku:'BLUE-M',stock:'21'},preview:imageA};
  const second={specs:['S','红'],fields:{...base,variationSku:'RED-S',price:'18',stock:'32'},preview:imageB};
  let enabled=variants,rows=[first,second],quoteRows=rows,adjustTable=table=>table,modeField='';
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    assert.equal(request.method(),'GET');
    if([imageA,imageB].includes(url.href))return route.fulfill({contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:png});
    assert.equal(url.hostname,'www.dianxiaomi.com');
    assert.equal(url.searchParams.get('id'),store.draftId);
    assert.ok(['/web/popTemu/edit','/web/popTemu/quoteEdit'].includes(url.pathname));
    const displayed=url.pathname.endsWith('quoteEdit')?quoteRows.map(row=>({...row,fields:{...row.fields,stock:''}})):rows;
    const table=adjustTable(variantTable(enabled,displayed))+modeField;
    return route.fulfill({contentType:'text/html; charset=utf-8',body:motherForm({variants:enabled,mainImage:imageA,detailImage:imageA,table})});
  });
  const {mother,extra}=await readMother(source,store);
  assert.deepEqual(extra.variants,variants);
  const pairs=mother.skuRows.map(row=>[row.specs.map(spec=>[spec.kind,spec.value]),row.fields.variationSku,row.fields.stock,row.previewImages]);
  assert.deepEqual(pairs,[[[['尺寸','M'],['颜色','蓝']],'BLUE-M','21',[imageA]],[[['尺寸','S'],['颜色','红']],'RED-S','32',[imageB]]]);

  quoteRows=[second,first];
  const inherited=await copyMother(copy,store,mother,extra);
  assert.deepEqual(Object.fromEntries(inherited.skuRows.map(row=>[row.fields.variationSku,row.fields.stock])),{'BLUE-M':'21','RED-S':'32'});
  quoteRows=[{...first,preview:imageB},{...second,preview:imageA}];
  await assert.rejects(copyMother(copy,store,mother,extra),/不一致|预览图|图片/);
  rows=[first,{...second,specs:['S','']}];
  await assert.rejects(readMother(source,store),/规格|颜色|组合/);
  rows=[first,{...second,specs:first.specs}];
  await assert.rejects(readMother(source,store),/重复|相同|组合/);
  rows=[first,{...second,fields:{...second.fields,variationSku:first.fields.variationSku}}];
  await assert.rejects(readMother(source,store),/SKU.*重复|重复.*SKU/i);
  rows=[first,{...second,preview:''}];
  await assert.rejects(readMother(source,store),/预览图/);

  rows=[first,second];
  adjustTable=table=>'<div role="grid" aria-rowcount="20">'+table+'</div>';
  await assert.rejects(readMother(source,store),/SKU 表未完整显示/);
  adjustTable=table=>table;enabled=[{kind:'',values:['无法识别']}];
  await assert.rejects(readMother(source,store),/规格名称|规格名/);
  enabled=[...variants,{kind:'包装数量',values:['两件装']}];
  rows=[first,second].map(row=>({...row,specs:[...row.specs,'两件装']}));
  const threeDimensions=await readMother(source,store);
  assert.deepEqual(threeDimensions.mother.skuRows.map(row=>row.specs.map(spec=>spec.value)),[['M','蓝','两件装'],['S','红','两件装']]);
  enabled=[{kind:'容量',values:['250 ml']},{kind:'',values:[]}];rows=[{...first,specs:['250 ml','']}];
  const single=await readMother(source,store);
  assert.deepEqual(single.mother.skuRows[0].specs,[{kind:'容量',value:'250 ml'}]);

  enabled=[{kind:'尺寸',values:['M']},variants[1]];
  rows=[first,{...second,specs:['M','红'],preview:imageA}];
  adjustTable=table=>table.replace('<td data-spec>M</td>','<td rowspan="2" data-spec>M</td>')
    .replace('<td data-spec>M</td>','')
    .replace('<td><div class="sku-image">','<td rowspan="2"><div class="sku-image">')
    .replace('<td><div class="sku-image"><img src="'+imageA+'"></div></td>','');
  const merged=await readMother(source,store);
  assert.deepEqual(merged.mother.skuRows.map(row=>[row.specs.map(spec=>spec.value),row.previewImages]),
    [[['M','蓝'],[imageA]],[['M','红'],[imageA]]]);
  adjustTable=table=>table;enabled=[];rows=[{...first,specs:[]}];
  await assert.rejects(readMother(source,store),/未读取到销售规格|规格区/);
  modeField='<div class="ant-form-item"><label class="ant-form-item-label">销售规格</label><span class="ant-select-selection-item">无规格</span></div>';
  const unvaried=await readMother(source,store);
  assert.deepEqual(unvaried.mother.skuRows[0].specs,[]);
});

test('L01：母稿分别指出空货号、SKU 行数不符和未识别的预览图', async t=>{
  const context=await isolatedMotherContext(t,'erp-mother-l01-');
  const source=await cdp(await context.newPage());
  const editUrl='https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId;
  const image='https://'+imageHost+'/mother.jpg';
  const alternateImage='https://img.cdnfe.com/preview.jpg';
  const unknownImage='https://img.cdnfe.com.example.org/preview.jpg';
  const jpeg=await sharp({create:{width:800,height:800,channels:3,background:'#eee'}}).jpeg().toBuffer();
  const singleVariant=[{kind:'风格',values:['日系']}];
  const multipleVariants=[{kind:'风格',values:['日系','简约']},{kind:'颜色',values:['蓝','红']}];
  const fields={variationSku:'SKU-A',price:'10',skuLength:'10',skuWidth:'10',skuHeight:'10',weight:'10',stock:'10'};
  const first={specs:['日系'],fields,preview:image};
  const sparseRows=[
    {...first,specs:['日系','蓝']},
    {specs:['简约','红'],fields:{...fields,variationSku:'SKU-B'},preview:alternateImage}
  ];
  let html;
  await context.route('**/*',route=>{
    const request=route.request();
    assert.equal(request.method(),'GET');
    if(request.url()===editUrl)return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    if([image,alternateImage,unknownImage].includes(request.url())){
      return route.fulfill({contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:jpeg});
    }
    return route.abort();
  });
  function read(rows,variants=singleVariant,declaredRows){
    const table=variantTable(variants,rows);
    html=motherForm({variants,mainImage:image,detailImage:image,
      table:declaredRows===undefined?table:`<div role="grid" aria-rowcount="${declaredRows}">${table}</div>`});
    return readMother(source,store);
  }
  const emptySku={...first,fields:{...first.fields,variationSku:'  '}};
  const emptyCodeIssue=/第\s*1\s*行[^；]*SKU[^；]*货号[^；]*为空/;
  const unrecognizedPreviewIssue=/SKU[^；]*预览图[^；]*(?:识别|读取)到\s*0\s*张/;
  const rowCountIssue=/SKU[^；]*行数[^；]*3[^；]*2/;
  assert.deepEqual((await read([first])).mother.variantFields.variationSku,['SKU-A']);
  const sparse=await read(sparseRows,multipleVariants,3);
  assert.deepEqual(sparse.mother.skuRows.map(row=>row.specs.map(spec=>spec.value)),[['日系','蓝'],['简约','红']]);

  await t.test('只提示第 1 行 SKU 货号为空',async()=>{
    await assert.rejects(read([emptySku]),error=>{
      assert.equal(error.issues.length,1);
      assert.match(error.issues[0],emptyCodeIssue);
      return true;
    });
  });
  await t.test('表格声明有 3 行但只读到 2 行',async()=>{
    await assert.rejects(read(sparseRows,multipleVariants,4),error=>{
      assert.equal(error.issues.length,1);
      assert.match(error.issues[0],rowCountIssue);
      return true;
    });
  });
  await t.test('图片存在但域名未识别时明确提示读到 0 张',async()=>{
    await assert.rejects(read([{...first,preview:unknownImage}]),error=>{
      assert.equal(error.issues.length,1);
      assert.match(error.issues[0],unrecognizedPreviewIssue);
      return true;
    });
  });
  await t.test('同时空货号和读到 0 张时返回两条明细',async()=>{
    await assert.rejects(read([{...emptySku,preview:unknownImage}]),error=>{
      const {issues}=error;
      assert.equal(issues.length,2);
      assert.ok(issues.some(issue=>emptyCodeIssue.test(issue)),error.message);
      assert.ok(issues.some(issue=>unrecognizedPreviewIssue.test(issue)),error.message);
      assert.equal(error.message,issues.join('；'));
      return true;
    });
  });
});

test('产品轮播图按原稿勾选的图片和顺序核对引用副本', async t => {
  const context = await isolatedMotherContext(t,'erp-mother-carousel-');
  const sourcePage = await context.newPage();
  const copyPage = await context.newPage();
  const image = 'https://' + imageHost + '/sku.jpg';
  const urls = Array.from({length:7}, (_,i) =>
    'https://' + (i === 3 ? imageHost : 'img.cdnfe.com') + '/product/carousel-' + i + '.jpg');
  const inherited = urls.slice(0,6);
  const placeholder = 'https://img.cdnfe.com/assets/addImg-fixture.svg';
  const lookalike = 'https://img.cdnfe.com.example.org/product/carousel-9.jpg';
  const unknownPlaceholder = 'https://example.org/assets/addImg-unrecognized.jpg';
  const sourceUrl = 'https://www.dianxiaomi.com/web/popTemu/edit?id=' + store.draftId;
  const copyUrl = sourceUrl.replace('/edit?', '/quoteEdit?');
  const copyExpected = {...store,isNew:true,quoteSourceId:store.draftId};
  const bytes = await sharp({create:{width:800,height:800,channels:3,background:'#ddd'}}).jpeg().toBuffer();
  function carousel(images, checked) {
    const boxes = checked ? '<div class="batch-image-selection-bar"><label><input type="checkbox">全选</label></div>' : '';
    const cards = images.map((src,i) =>
      `<div class="single-image img-item"><div class="image-checkbox-in-box-wrap"><div class="img-out"><img class="img-css" src="${src}"></div>
       ${checked ? `<label class="image-checkbox-in-box"><span><input type="checkbox" ${checked.includes(i) ? 'checked' : ''}></span></label>` : ''}
       </div></div>`).join('');
    return `<div class="ant-form-item mainImage"><label class="ant-form-item-label">产品轮播图</label>
      ${boxes}<div class="img-list">${cards}<img src="${placeholder}"></div>
      <label><input id="image-option" type="checkbox" checked>保留图片比例</label></div>`;
  }
  await context.route('**/*',route=>{
    const request=route.request(), url=request.url();
    assert.equal(request.method(),'GET');
    if (url === sourceUrl || url === copyUrl) {
      const source = url === sourceUrl;
      return route.fulfill({contentType:'text/html; charset=utf-8',body:motherForm({
        skuImages:[image],detailImage:image,carousel:carousel(source ? urls : inherited,source ? [0,1,2,3,4,5] : [])
      })+'<div class="ant-form-item"><label class="ant-form-item-label">商品属性</label><label><input id="material-choice" type="checkbox" checked>木质</label></div>'});
    }
    assert.ok([image,placeholder,lookalike,unknownPlaceholder,...urls].includes(url),'意外的图片请求 '+url);
    return route.fulfill({contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:bytes});
  });
  const source = await cdp(sourcePage), copy = await cdp(copyPage);
  const {mother,extra} = await readMother(source,store);
  assert.deepEqual(mother.media.mainImages,urls);
  assert.deepEqual(mother.inheritedMainImages,inherited);
  const quoted = await copyMother(copy,store,mother,extra);
  assert.deepEqual(quoted.media.mainImages,inherited);
  const copiedExtra = await copy.evaluate(readMotherExtras);
  // 已经勾选的六张即使全部存在，副本中多出未选图、图片被替换或次序有变化仍应拒绝。
  for (const [caseName,images,checked] of [
    ['少图',inherited.slice(1),[]],
    ['多图，副本只勾了正确的六张',urls,[0,1,2,3,4,5]],
    ['换图',[urls[6],...inherited.slice(1)],[]],
    ['乱序',[inherited[1],inherited[0],...inherited.slice(2)],[]]
  ]) {
    await copyPage.locator('.mainImage').evaluate((el,html)=>{el.outerHTML=html;},carousel(images,checked));
    const changed = await copy.evaluate(readPage,copyExpected);
    assert.ok(checkMotherCopy(mother,changed,extra,copiedExtra).some(issue=>/轮播图|图片/.test(issue)),caseName);
  }
  await copyPage.goto(copyUrl);
  await copyPage.locator('#image-option').uncheck();
  assert.ok(checkMotherCopy(mother,await copy.evaluate(readPage,copyExpected),extra,copiedExtra).some(issue=>issue.includes('产品轮播图')));
  await copyPage.locator('#image-option').check();
  await copyPage.locator('#material-choice').uncheck();
  assert.ok(checkMotherCopy(mother,await copy.evaluate(readPage,copyExpected),extra,copiedExtra).some(issue=>issue.includes('商品属性')));

  const boxes = sourcePage.locator('.img-list input[type="checkbox"]');
  await boxes.last().check();
  await sourcePage.locator('.batch-image-selection-bar input').check();
  await copyPage.locator('#material-choice').check();
  await copyPage.locator('.mainImage').evaluate((el,html)=>{el.outerHTML=html;},carousel(urls,[]));
  const allSelected = await source.evaluate(readPage,store);
  assert.deepEqual(allSelected.inheritedMainImages,urls);
  assert.deepEqual(checkMotherCopy(allSelected,await copy.evaluate(readPage,copyExpected),extra,copiedExtra),[]);
  await sourcePage.locator('.batch-image-selection-bar input').uncheck();
  for (const box of await boxes.all()) await box.uncheck();
  await boxes.nth(4).check();
  assert.deepEqual((await source.evaluate(readPage,store)).inheritedMainImages,[urls[4]]);
  await boxes.nth(4).uncheck();
  assert.deepEqual((await source.evaluate(readPage,store)).inheritedMainImages,urls);
  await boxes.last().evaluate(input=>input.after(input.cloneNode()));
  assert.ok(checkMother(await source.evaluate(readPage,store),extra).some(issue=>issue.includes('轮播图')),'同一张图片有两个选图框');
  await sourcePage.locator('.image-checkbox-in-box').last().evaluate(el=>el.remove());
  assert.ok(checkMother(await source.evaluate(readPage,store),extra).some(issue=>issue.includes('轮播图')),'只有部分图片有选图框');
  await sourcePage.locator('.image-checkbox-in-box,.batch-image-selection-bar').evaluateAll(elements=>elements.forEach(el=>el.remove()));
  const legacy = await source.evaluate(readPage,store);
  assert.deepEqual(legacy.inheritedMainImages,urls);
  // 老版无选择器的母稿也须对照全部主图，不能自动接受只保留一部分的副本。
  assert.ok(checkMotherCopy(legacy,quoted,extra,copiedExtra).some(issue=>/轮播图|图片/.test(issue)));
  await sourcePage.locator('.img-list img').last().evaluate((el,url)=>{el.src=url;},lookalike);
  assert.deepEqual((await source.evaluate(readPage,store)).media.mainImages,urls);
  for (const url of [lookalike,unknownPlaceholder]) {
    await sourcePage.locator('.img-item img').first().evaluate((el,src)=>{el.src=src;},url);
    const unknownImage = await source.evaluate(readPage,store);
    assert.ok(checkMother(unknownImage,extra).some(issue=>issue.includes('轮播图')));
  }
});

test('H01：同一单 SKU 母稿只更换预览图域名，字段、原图和副本均通过校验', async t => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const context = await browser.newContext({serviceWorkers:'block'});
  const original = await context.newPage();
  const source = await cdp(original);
  const copy = await cdp(await context.newPage());
  const imageBytes = await sharp({create:{width:1000,height:1000,channels:3,background:'#eee'}}).jpeg().toBuffer();
  const mainImage = `https://${imageHost}/main.jpg`;
  const detailImage = `https://${imageHost}/detail.jpg`;
  let skuImages = [];

  await context.route('**/*', async route => {
    const request = route.request();
    assert.equal(request.method(),'GET');
    const url = new URL(request.url());
    if (url.hostname === 'www.dianxiaomi.com') {
      assert.ok(['/web/popTemu/edit','/web/popTemu/quoteEdit'].includes(url.pathname));
      assert.equal(url.searchParams.get('id'),store.draftId);
      const stock = url.pathname.endsWith('quoteEdit') ? '' : '12';
      return route.fulfill({contentType:'text/html; charset=utf-8',body:motherForm({skuImages,mainImage,detailImage,stock})});
    }
    assert.ok([mainImage,detailImage,...skuImages].includes(url.href));
    return route.fulfill({contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:imageBytes});
  });

  for (const host of [imageHost,'img.cdnfe.com']) {
    await t.test(host, async () => {
      skuImages = [`https://${host}/sku.jpg`];
      await original.goto(`https://www.dianxiaomi.com/web/popTemu/edit?id=${store.draftId}`);
      const loaded = await original.locator('.sku-image img').evaluate(async img => {
        await img.decode();
        return [img.naturalWidth,img.naturalHeight];
      });
      assert.deepEqual(loaded,[1000,1000]);
      const snapshot = await source.evaluate(readPage,store);
      const fields = await source.evaluate(readMotherExtras);
      assert.deepEqual(snapshot.variantFields.variationSku,['QA-0']);
      assert.deepEqual(fields.variants,[{kind:'风格',values:['日系']},{kind:'颜色',values:[]}]);
      assert.deepEqual(snapshot.media,{mainImages:[mainImage],skuPreviewImages:skuImages,detailImages:[detailImage]});
      assert.deepEqual(checkMother(snapshot,fields),[]);
      const {mother,extra} = await readMother(source,store);
      assert.deepEqual(extra.skuPreviewCheck,{width:1000,height:1000,format:'jpeg',bytes:imageBytes.length,category:'海报和印刷品',checked:true});
      const inherited = await copyMother(copy,store,mother,extra);
      assert.deepEqual(inherited.media,snapshot.media);
    });
  }

  const invalidPreviews = [
    ['0 张 SKU 图', []],
    ['2 张 SKU 图', [`https://${imageHost}/sku.jpg`,'https://img.cdnfe.com/second.jpg']],
    ['添加图片占位图', ['https://img.cdnfe.com/assets/addImg-fixture.svg']],
    ['域名不匹配的图片', ['https://img.cdnfe.com.example.org/sku.jpg']]
  ];
  for (const [description,images] of invalidPreviews) {
    await t.test(`${description}仍被拒绝`, async () => {
      skuImages = images;
      await assert.rejects(readMother(source,store),/需要一张 SKU 预览图/);
    });
  }
});
