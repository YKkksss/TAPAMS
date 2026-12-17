import {isDeepStrictEqual as equal} from 'node:util';
import {workConnection,connect,pageById,poll} from './bit-cdp.mjs';
import {readPage} from '../inspect-draft.mjs';
import {motherSkuPreviewPolicy,readSkuPreviewImage,validateMotherSkuPreview} from './erp-image-rules.mjs';
import {navigateAndWait} from './erp-page-state.mjs';

const field=(s,label)=>s.items.find(i=>i.label===label);
const values=i=>i&&({selections:i.selections,checked:i.checked,controls:i.controls});
const numericFields={price:'价格',skuLength:'包裹长度',skuWidth:'包裹宽度',skuHeight:'包裹高度',weight:'重量',stock:'库存'};
const fieldLabels={...numericFields,variationSku:'SKU 货号',identifierCode:'识别码'};
const validationError=issues=>Object.assign(new Error(issues.join('；')),{issues});
export const skuSpecKey=specs=>JSON.stringify(specs.map(({kind,value})=>[kind,value]).sort(([a],[b])=>a<b?-1:a>b?1:0));
export const readMotherExtras=readPage;
export function checkMother(mother,extra){
  const issues=[];
  if(mother.carouselReadIssue)issues.push(mother.carouselReadIssue);
  for(const label of ['产品分类','承诺发货时效','运费模板']){
    const i=field(mother,label);if(!i||![...i.selections,...i.checked,...i.controls.map(c=>c.value)].some(v=>String(v).trim()))issues.push(`母稿未填写${label}`);
  }
  const fields=mother.variantFields;
  const skuCount=fields.variationSku.length;
  const variants=mother.variants||extra.variants;
  if(mother.skuCoverageIssue)issues.push(mother.skuCoverageIssue);
  if(mother.variants&&!equal(mother.variants,extra.variants))issues.push('母稿规格在读取期间发生变化，请重读');
  if(!skuCount)issues.push('母稿没有可读取的 SKU 行');
  if(!variants.length&&!mother.explicitlyUnvaried)issues.push('未读取到销售规格控件，也未找到无规格选项，请核对母稿规格区');
  if(variants.some(v=>!v.kind||v.values.some(value=>!value)||new Set(v.values).size!==v.values.length)
    ||new Set(variants.map(v=>v.kind)).size!==variants.length)issues.push('母稿有空白或重复的销售规格名称或规格值，请核对规格区');
  const filledSkus=[];
  for(const [index,input] of fields.variationSku.entries()){
    const sku=input.trim();
    if(sku)filledSkus.push(sku);
    else issues.push(`第 ${index+1} 行 SKU 货号为空`);
  }
  if(new Set(filledSkus).size!==filledSkus.length)issues.push('母稿存在重复的 SKU 货号');
  const active=variants.filter(v=>v.values.length);
  if(mother.skuRows){
    const keys=new Set();
    for(const [index,row] of mother.skuRows.entries()){
      const label=`第 ${index+1} 行 SKU`;
      const unmatched=active.filter(v=>!v.values.includes(row.specs.find(s=>s.kind===v.kind)?.value));
      if(unmatched.length)issues.push(label+' 的'+unmatched.map(v=>'“'+v.kind+'”').join('、')+'未能与规格选项对应，请核对 SKU 表的规格列');
      else if(row.specs.length!==active.length)issues.push(label+' 的规格数量与母稿不符');
      else if(keys.has(skuSpecKey(row.specs)))issues.push(label+' 的规格组合重复，请核对 SKU 表');
      keys.add(skuSpecKey(row.specs));
      if(row.fields.variationSku!==fields.variationSku[index])issues.push(label+' 的货号控件无法定位');
      if(row.previewImages.length!==1)issues.push(`${label} 需要一张 SKU 预览图，实际读取到 ${row.previewImages.length} 张`);
      if(skuCount>1){
        for(const [name,entries] of Object.entries(fields))if(entries.length&&!Object.hasOwn(row.fields,name))
          issues.push(label+' 无法对应'+(fieldLabels[name]||name));
      }
    }
    const assigned=new Set(mother.skuRows.flatMap(row=>row.previewImages));
    if(mother.media.skuPreviewImages.some(url=>!assigned.has(url)))issues.push('存在未能对应 SKU 行的预览图，请核对 SKU 表');
  }else{
    if(skuCount!==1||active.some(v=>v.values.length!==1))issues.push('旧快照仅能确认单 SKU 的规格，请重新读取母稿');
    if(mother.media.skuPreviewImages.length!==1)issues.push(`母稿需要一张 SKU 预览图，实际读取到 ${mother.media.skuPreviewImages.length} 张`);
  }
  for(const [name,label] of Object.entries(numericFields)){
    const numbers=Array.isArray(fields[name])?fields[name].map(Number):[];
    if(numbers.length!==skuCount)issues.push(`母稿${label}读取到 ${numbers.length} 个值，与 ${skuCount} 行 SKU 不一致`);
    if(numbers.some(value=>!Number.isFinite(value)||value<=0))issues.push(`母稿${label}需大于 0`);
  }
  if(extra.warehouses.length!==1||extra.warehouses[0].includes('...'))issues.push('母稿需选择一个可完整识别的仓库');
  return issues;
}
function inheritedMediaIssues(mother,copy){
  const issues=[];
  if(copy.carouselReadIssue)issues.push(copy.carouselReadIssue);
  const expected=mother.inheritedMainImages??mother.media.mainImages;
  if(!equal(expected,copy.media.mainImages)){
    issues.push(expected.length===copy.media.mainImages.length
      ? '引用副本的轮播图内容或顺序与母稿不一致'
      : `引用副本应继承 ${expected.length} 张轮播图，实际读取到 ${copy.media.mainImages.length} 张`);
  }
  if(!equal(mother.media.detailImages,copy.media.detailImages))issues.push('引用副本的详情图片与母稿不一致');
  if(!equal([...mother.media.skuPreviewImages].sort(),[...copy.media.skuPreviewImages].sort()))issues.push('引用副本的 SKU 预览图片与母稿不一致');
  return issues;
}
export function checkMotherCopy(mother,copy,extra,copiedExtra){
  const issues=[];
  if(copy.skuCoverageIssue)issues.push(copy.skuCoverageIssue);
  const multi=mother.skuRows?.length>1;
  // 表内已定位的控件按真实组合比对，其余商品控件仍按原顺序检查。
  const formValue=item=>{
    const data=values(item);
    if(data&&multi)data.controls=data.controls.filter(control=>!Object.hasOwn(mother.variantFields,control.name));
    return data;
  };
  for(const i of mother.items)if(!equal(formValue(i),formValue(field(copy,i.label))))issues.push(`引用副本的${i.label}与母稿不一致`);
  const rowsBySpec=rows=>Object.fromEntries(rows.map(row=>[skuSpecKey(row.specs),row]));
  const sortedFields=fields=>Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,[...v].sort()]));
  if((mother.skuRows&&(!copy.skuRows||copy.skuRows.length!==mother.skuRows.length||!equal(rowsBySpec(mother.skuRows),rowsBySpec(copy.skuRows))))
     ||!equal(sortedFields(mother.variantFields),sortedFields(copy.variantFields)))issues.push('引用副本的 SKU 组合、行数据或预览图与母稿不一致');
  issues.push(...inheritedMediaIssues(mother,copy));
  for(const key of ['variants','warehouses','description'])if(!equal(extra[key],copiedExtra[key]))issues.push(`引用副本的${{variants:'变种',warehouses:'仓库',description:'描述'}[key]}与母稿不一致`);
  return issues;
}
function readMotherControls({pathname,draftId,copy,expectedStore,expectedSite,expectedAccount}){
  if(!['www.dianxiaomi.com','dianxiaomi.com'].includes(location.hostname)||location.pathname!==pathname||new URL(location.href).searchParams.get('id')!==draftId)return false;
  const visible=e=>e.getClientRects().length>0;
  const issues=[];
  for(const [name,label] of [['variationSku','SKU 输入框'],['stock','库存输入框']]){
    const controls=[...document.getElementsByName(name)];
    if(!controls.some(visible))issues.push(label+'未出现');
    else if(copy&&name==='stock'){
      const count=[...document.getElementsByName('variationSku')].filter(visible).length;
      if(controls.filter(visible).length!==count)issues.push(`引用副本应有 ${count} 个${label}，实际有 ${controls.filter(visible).length} 个`);
    }
  }
  if(!document.querySelector('#wirelessDescContentBox'))issues.push('商品描述区域未出现');

  // 表单尚未齐全时，仅用已显示的选中值判断错配，给异步加载的空选项留出时间。
  const account=document.querySelector('.btn-user .user-name')?.textContent.trim();
  if(issues.length&&account&&(!expectedAccount||expectedAccount===account)&&
     ![...document.querySelectorAll('.d-page-loading,.ant-spin-spinning,.vxe-loading.is--visible')].some(visible)){
    const fields=[...document.querySelectorAll('.ant-form-item')].filter(visible);
    for(const [label,expected] of [['店铺账号',expectedStore],['经营站点',expectedSite]]){
      const selected=fields.filter(item=>item.querySelector('.ant-form-item-label')?.textContent.replace(/[：:*]/g,'').trim()===label)
        .flatMap(item=>[...item.querySelectorAll('.ant-select-selection-item')].filter(el=>visible(el)&&el.closest('.ant-form-item')===item))
        .map(el=>el.textContent.replace(/\s+/g,' ').trim()).filter(Boolean);
      if(selected.length&&!selected.includes(expected))return {issues,bindingIssue:`母稿${label}为“${selected.join('、')}”，当前配置为“${expected}”。`};
    }
  }
  return {issues};
}
export function waitForMotherForm(page,store,{copy=false,timeout=40000}={}){
  if(!/^\d{6,30}$/.test(store.draftId))throw new Error('母稿 ID 无效');
  const pathname=copy?'/web/popTemu/quoteEdit':'/web/popTemu/edit';
  const expected={pathname,copy,draftId:store.draftId,expectedStore:store.expectedStore,expectedSite:store.expectedSite,expectedAccount:store.erpConnection?.expectedAccount};
  return navigateAndWait(page,'https://www.dianxiaomi.com'+pathname+'?id='+store.draftId,readMotherControls,expected,{
    label:copy?'引用副本表单加载':'母稿表单加载',timeout,
    pendingReason:({issues,bindingIssue})=>{
      const detail=issues.join('；');
      if(bindingIssue)throw new Error(bindingIssue+detail);
      return detail;
    }
  });
}
export async function readMother(page,store){
  await waitForMotherForm(page,store);
  const extra=await page.evaluate(readMotherExtras);
  if(!extra.account)throw new Error('请先登录关联的店小秘账号');
  if(store.erpConnection?.expectedAccount&&store.erpConnection.expectedAccount!==extra.account)throw new Error('母稿所在店小秘登录账号与绑定账号不一致');
  const mother=await page.evaluate(readPage,store),issues=checkMother(mother,extra);
  if(issues.length)throw validationError(issues);
  const policy=motherSkuPreviewPolicy(mother);
  if(policy){
    const checked=new Map();
    for(const row of mother.skuRows){
      const url=row.previewImages[0];
      if(checked.has(url))continue;
      try {checked.set(url,validateMotherSkuPreview(await page.evaluate(readSkuPreviewImage,{url,maximumBytes:policy.maximumBytes}),policy));}
      catch(error){throw new Error(`SKU ${row.fields.variationSku}：${error.message}`,{cause:error});}
    }
    extra.skuPreviewCheck=mother.skuRows.length===1?[...checked.values()][0]:{category:policy.category,checked:true,imageCount:checked.size};
  }
  return {mother,extra};
}

// quoteEdit is the ERP's own "create with existing content" route. It loads the
// exact product ID with an empty save ID; /edit is never authorized for mutation.
export async function copyMother(page,store,mother,extra){
  await waitForMotherForm(page,store,{copy:true});
  const expected={...store,isNew:true,quoteSourceId:store.draftId};
  const initial=await page.evaluate(readPage,expected);
  if(initial.skuCoverageIssue)throw new Error(initial.skuCoverageIssue);
  const copiedExtra=await page.evaluate(readMotherExtras);
  if(copiedExtra.account!==extra.account)throw new Error('引用母稿期间店小秘账号发生变化');
  if(!equal(copiedExtra.warehouses,extra.warehouses))throw new Error('引用副本的仓库与母稿不一致');
  if(!equal(initial.variants,mother.variants)||initial.skuRows.length!==mother.skuRows.length)throw new Error('引用副本的销售规格或 SKU 行数与母稿不一致');
  const originals=new Map(mother.skuRows.map(row=>[skuSpecKey(row.specs),row]));
  const stockChanges=[];
  for(const row of initial.skuRows){
    const key=skuSpecKey(row.specs),original=originals.get(key);
    if(!original||row.fields.variationSku!==original.fields.variationSku)throw new Error('引用副本的规格组合或 SKU 货号与母稿不一致');
    originals.delete(key);
    if(row.fields.stock===original.fields.stock)continue;
    if(row.fields.stock!=='')throw new Error('引用副本的 SKU 库存与母稿不一致');
    stockChanges.push({sku:original.fields.variationSku,value:original.fields.stock});
  }
  await page.evaluate(id=>{if(location.pathname!=='/web/popTemu/quoteEdit'||new URL(location.href).searchParams.get('id')!==id)throw new Error('引用页面已变化');document.documentElement.dataset.workbenchMotherId=id;},store.draftId);
  // 引用时店小秘可能清空库存。只在经过核对的副本内，按原 SKU 找到本行的空库存。
  for(const change of stockChanges){
    await page.evaluate(({draftId,sku,value})=>{
      if(!['www.dianxiaomi.com','dianxiaomi.com'].includes(location.hostname)||location.pathname!=='/web/popTemu/quoteEdit'||new URL(location.href).searchParams.get('id')!==draftId||document.documentElement.dataset.workbenchMotherId!==draftId)
        throw new Error('库存回填前引用页面已变化');
      const visible=el=>el.getClientRects().length>0;
      const skus=[...document.getElementsByName('variationSku')].filter(visible),found=skus.filter(el=>el.value===sku);
      if(found.length!==1)throw new Error('无法唯一定位副本 SKU '+sku);
      const container=skus.length===1?document:found[0].closest('tr');
      const stocks=container?[...container.querySelectorAll('input[name="stock"]')].filter(visible):[];
      if(stocks.length!==1||stocks[0].value!=='')throw new Error('副本 SKU '+sku+' 的空库存无法唯一定位');
      const stock=stocks[0];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(stock,value);
      stock.dispatchEvent(new Event('input',{bubbles:true}));
      stock.dispatchEvent(new Event('change',{bubbles:true}));
    },{draftId:store.draftId,...change});
  }
  // 图片晚于表单出现，等待和最终校验使用同一份预期图片清单。
  let pendingImages=[];
  try{
    await poll(async()=>{
      pendingImages=inheritedMediaIssues(mother,await page.evaluate(readPage,expected));
      return !pendingImages.length;
    },{timeout:30000,label:'引用副本完整继承母稿图片'});
  }catch(error){
    if(error.code==='ERP_WAIT_TIMEOUT'&&pendingImages.length)error.message+=' '+pendingImages.join('；');
    throw error;
  }
  const copy=await page.evaluate(readPage,expected),issues=checkMotherCopy(mother,copy,extra,await page.evaluate(readMotherExtras));
  if(issues.length)throw validationError(issues);
  return copy;
}
export async function validateMother({store,browserConfig}){
  const info=await workConnection(browserConfig),browser=await connect(info.ws),pages=[],targets=[];
  const open=async()=>{const {targetId}=await browser.send('Target.createTarget',{url:'about:blank'});targets.push(targetId);const p=await pageById(info,targetId);pages.push(p);return p;};
  try{
    const source=await open(),{mother,extra}=await readMother(source,store);
    await copyMother(await open(),store,mother,extra);
    const after=await source.evaluate(readPage,store);
    if(after.skuCoverageIssue)throw new Error(after.skuCoverageIssue);
    if(after.carouselReadIssue)throw new Error(after.carouselReadIssue);
    if(!equal(mother.items,after.items)||!equal(mother.variantFields,after.variantFields)||!equal(mother.media,after.media)||!equal(mother.inheritedMainImages,after.inheritedMainImages)||!equal(mother.skuRows,after.skuRows)||!equal(mother.variants,after.variants))throw new Error('校验期间母稿发生变化，请重新读取');
    return {valid:true,issues:[],sourceMode:'product',draftId:store.draftId,account:extra.account,actualStore:mother.store.join('、'),actualSite:mother.site.join('、'),sourceTitle:field(mother,'产品标题')?.controls[0]?.value||'',category:field(mother,'产品分类')?.selections.join('、')||'',shippingTemplate:field(mother,'运费模板')?.selections.join('、')||'',skuCount:mother.skuRows.length,variantKinds:mother.variants.filter(v=>v.values.length).map(v=>v.kind),skuPreviewCheck:extra.skuPreviewCheck||{checked:false,reason:'该类目图片规则尚未纳入自动校验'},checkedAt:new Date().toISOString()};
  }finally{for(const p of pages)p.close();for(const targetId of targets)await browser.send('Target.closeTarget',{targetId}).catch(()=>{});browser.close();}
}
export async function openMotherSource({store,browserConfig}){
  const info=await workConnection(browserConfig),browser=await connect(info.ws);
  try{await browser.send('Target.createTarget',{url:'https://www.dianxiaomi.com/web/popTemu/edit?id='+store.draftId});return {message:'已打开母稿。修改后请在店小秘保存商品，再返回工作台点击“读取并校验母稿”。'};}
  finally{browser.close();}
}
