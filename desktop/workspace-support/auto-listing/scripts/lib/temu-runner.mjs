import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {connection,workConnection,connect,pageById,poll,config,root} from './bit-cdp.mjs';
import {readPage} from '../inspect-draft.mjs';
import {isErpProductImage,withoutGalleryPlaceholders,mainImageLimits,validateMainImageCount} from './erp-image-rules.mjs';
import {createDraftSession} from './draft-session.mjs';
import {navigateAndWait,navigating,readAutomationState} from './erp-page-state.mjs';
export {createDraftSession} from './draft-session.mjs';
export {publishDraft,checkPublication} from './temu-publish.mjs';
import {readPendingSkuPage} from './temu-publish.mjs';
export {validateMother,openMotherSource} from './temu-mothers.mjs';
import {readMother,copyMother,skuSpecKey} from './temu-mothers.mjs';
import {fill,click,menu,
  clearInheritedDescription,clearInheritedMainImages,fillEmptyDescriptionFromMainImages} from './draft-ui.mjs';

const equal=(a,b,label)=>assert.deepEqual(a,b,label);
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const selected=(s,label)=>s.items.find(i=>i.label===label);
const value=(s,label)=>selected(s,label)?.controls[0]?.value;

function skuDetails(rows){
  const keyed=new Map();
  for(const {specs,fields,previewImages} of rows){
    const key=skuSpecKey(specs);
    if(keyed.has(key))throw new Error('母稿存在相同规格组合的多行 SKU，无法确认对应关系');
    keyed.set(key,{fields,previewImages});
  }
  return keyed;
}

function assignedSkus(mother,row){
  const count=mother.variantFields.variationSku.length;
  if(!count||(!mother.skuRows&&count!==1))throw new Error('缺少可核对的母稿 SKU 行快照');
  const codes=Array.from({length:count},(_,i)=>i===0?row.sku:row.productCode+'-SKU'+(i+1));
  if(!row.sku||new Set(codes).size!==count)throw new Error('本条商品的 SKU 编码无效或重复');
  return codes;
}

function verifyPreparedSkus(mother,prepared,codes){
  if(prepared.skuCoverageIssue)throw new Error(prepared.skuCoverageIssue);
  if(!mother.skuRows){
    equal(prepared.variantFields.variationSku,codes,'保存前快照的 SKU 与本条商品不一致');
    return;
  }
  equal(prepared.variants,mother.variants,'新稿的销售规格与母稿不同');
  equal(prepared.explicitlyUnvaried,mother.explicitlyUnvaried,'新稿的无规格状态与母稿不同');
  const expected=mother.skuRows.map((r,i)=>({...r,fields:{...r.fields,variationSku:codes[i]}}));
  equal(skuDetails(prepared.skuRows),skuDetails(expected),'新稿规格与 SKU、价格、库存、包装或预览图的对应关系不符');
  equal([...prepared.variantFields.variationSku].sort(),[...codes].sort(),'保存前快照的 SKU 与本条商品不一致');
}

function stable(s,expected){
  const state={store:s.store,site:s.site,items:s.items,variantFields:s.variantFields,media:s.media,
    warehouseContext:s.warehouseContext.map(t=>t.replaceAll('内计共含','共计内含'))};
  // 历史单 SKU 快照没有按行数据，仍核对原来保存的全部字段。
  if(expected.skuRows){
    state.variants=s.variants;
    state.explicitlyUnvaried=s.explicitlyUnvaried;
    state.skuRows=skuDetails(s.skuRows);
    if(expected.skuRows.length>1){
      // 店小秘可以重排表格行。行内值靠上面的规格组合核对，独立字段仍需完全相同。
      state.items=s.items.map(item=>({...item,controls:item.controls.filter(control=>!Object.hasOwn(s.variantFields,control.name))}));
      state.variantFields=Object.fromEntries(Object.entries(s.variantFields).map(([name,entries])=>[name,[...entries].sort()]));
      state.media={...s.media,skuPreviewImages:[...s.media.skuPreviewImages].sort()};
      if(expected.canonicalWarehouseContext)state.warehouseContext=s.canonicalWarehouseContext;
    }
  }
  return state;
}

export async function checkConnection(browserConfig=config,erpConfig={}){
  const info=await connection(browserConfig);const targets=await info.targets();
  let account='';const pages=targets.filter(t=>t.type==='page'&&/^https:\/\/(www\.)?dianxiaomi\.com\//.test(t.url));
  for(const t of pages){let page;try{page=await pageById(info,t.id);account=await page.evaluate(()=>document.querySelector('.btn-user .user-name')?.textContent.trim()||'');if(account)break;}finally{page?.close();}}
  const accountMatched=account&&erpConfig.expectedAccount?erpConfig.expectedAccount===account:null;
  return {connected:true,browserKey:browserConfig.key||browserConfig.browserId,erpOpen:!!pages.length,loggedIn:!!account,account,accountMatched,checkedAt:new Date().toISOString()};
}
export async function openLogin(browserConfig){
  const info=await workConnection(browserConfig),browser=await connect(info.ws);
  try{await browser.send('Target.createTarget',{url:'https://www.dianxiaomi.com/web/popTemu/pageList/offline'});return {opened:true,message:'店小秘窗口已打开，请在该窗口完成登录，再点击“检查登录”。'};}finally{browser.close();}
}
async function checkAccount(page,store){
  if(!store.erpConnection?.expectedAccount)return;
  const account=await page.evaluate(()=>document.querySelector('.btn-user .user-name')?.textContent.trim()||'');
  if(account!==store.erpConnection.expectedAccount)throw new Error('店小秘当前登录账号与绑定账号不一致，请检查连接设置');
}

export async function reconcileDraft({store,row,draftId,browserConfig,evidenceDirectory,draftSession}){
  if(!/^\d{6,30}$/.test(draftId)||draftId===store.draftId)throw new Error('请输入新建草稿的编辑链接，不是母稿链接');
  if(row.draftId&&row.draftId!==draftId)throw new Error('输入的草稿编号与本条保存回执不一致');
  const preparedFile=path.join(evidenceDirectory,'prepared.json');
  if(!fs.existsSync(preparedFile))throw new Error('缺少保存前快照，不能自动确认该条结果');
  const motherFile=path.join(evidenceDirectory,'mother-before.json');
  if(!fs.existsSync(motherFile))throw new Error('缺少执行前的母稿快照，不能确认母稿是否发生变化');
  const prepared=JSON.parse(fs.readFileSync(preparedFile,'utf8'));
  const {mother}=JSON.parse(fs.readFileSync(motherFile,'utf8'));
  if(!mother||mother.draftId!==store.draftId)throw new Error('执行前的母稿快照与本条绑定的母稿编号不一致');
  verifyPreparedSkus(mother,prepared,assignedSkus(mother,row));
  // 独立核对保存结果只连接原浏览器；批次主动开始时使用自己的会话。
  const session=draftSession||await createDraftSession(browserConfig,{connection,connect,pageById});
  try{
    const {page}=await session.page('inspector');
    const {result,...snapshots}=await verifySavedDraft({page,store,row,draftId,prepared,mother});
    result.reconciled=true;
    fs.writeFileSync(path.join(evidenceDirectory,'reconciled.json'),JSON.stringify({result,...snapshots},null,2));
    return result;
  }finally{if(!draftSession)await session.close();}
}

async function rejectedDraftForm(page,store,row,codes){
  const {urls,sameAttempt,...form}=await page.evaluate(({attemptToken,sku})=>{
    const {dataset}=document.documentElement;
    return {
      protocol:location.protocol,host:location.hostname,path:location.pathname,id:new URL(location.href).searchParams.get('id'),
      skus:[...document.getElementsByName('variationSku')].filter(el=>el.getClientRects().length).map(el=>el.value),
      urls:[...document.querySelectorAll('.mainImage .img-list img')].map(el=>el.src),
      rules:document.querySelector('.mainImage')?.innerText||'',
      sameAttempt:!attemptToken||(dataset.workbenchAttempt===attemptToken&&dataset.workbenchAttemptSku===sku)
    };
  },{attemptToken:row.attemptToken,sku:row.sku});
  const knownHost=form.protocol==='https:'&&['www.dianxiaomi.com','dianxiaomi.com'].includes(form.host);
  const originalForm=form.path==='/web/popTemu/add'&&form.id===null
    ||form.path==='/web/popTemu/quoteEdit'&&form.id&&form.id===store.draftId;
  if(!knownHost||!originalForm||!sameAttempt||!isDeepStrictEqual(form.skus.sort(),[...codes].sort())){
    throw new Error('原编辑页、母稿或 SKU 与本次保存记录不一致，请继续核对现有草稿');
  }
  await checkAccount(page,store);
  form.count=withoutGalleryPlaceholders(urls).length;
  const {minimum}=mainImageLimits(form.rules);
  if(minimum===null||form.count>=minimum)throw new Error('没有确认图片数量校验阻止了保存，请继续核对现有草稿');
  return {...form,minimum};
}

export async function checkRejectedDraft({store,row,browserConfig,evidenceDirectory}){
  if(!store)throw new Error('缺少本次保存的店铺和母稿绑定，无法确认未保存');
  if(row.draftId)throw new Error('已有草稿编号，请使用草稿链接回读核对');
  if(!row.targetId)throw new Error('缺少原编辑窗口，无法确认未保存');
  const codes=row.skuCodes||[row.sku];
  if(!codes.length||codes.some(code=>!code))throw new Error('缺少本次保存的 SKU，无法确认未保存');
  const info=await connection(browserConfig),browser=await connect(info.ws);let original,page,targetId;
  try{
    original=await pageById(info,row.targetId);
    await rejectedDraftForm(original,store,row,codes);
    ({targetId}=await browser.send('Target.createTarget',{url:'about:blank',background:true}));page=await pageById(info,targetId);
    const pending=await pendingList(page,store);
    if(pending.rows.some(r=>r.tokens.some(token=>codes.includes(token))))throw new Error('待发布已存在本条商品的 SKU，请使用草稿链接回读核对');
    // 列表可能需要翻页，返回结果前再次核对原编辑页。
    const form=await rejectedDraftForm(original,store,row,codes);
    const result={confirmedNotSaved:true,checkedAt:new Date().toISOString(),reason:`至少需要 ${form.minimum} 张主图，当前只有 ${form.count} 张；原页面仍未保存，待发布中不存在该 SKU。`};
    fs.writeFileSync(path.join(evidenceDirectory,'rejected-save-verification.json'),JSON.stringify({result,form,pending},null,2));
    return result;
  }finally{original?.close();page?.close();if(targetId)await browser.send('Target.closeTarget',{targetId}).catch(()=>{});browser.close();}
}

async function readDraft(page,store,id,expected){
  if(expected.carouselReadIssue)throw new Error(expected.carouselReadIssue);
  const expectedState=stable(expected,expected);
  const legacySnapshot=!Array.isArray(expected.inheritedMainImages);
  await navigateAndWait(page,'https://www.dianxiaomi.com/web/popTemu/edit?id='+id,({id,count})=>location.pathname==='/web/popTemu/edit'&&new URL(location.href).searchParams.get('id')===id
    &&[...document.getElementsByName('variationSku')].filter(el=>el.getClientRects().length).length===count
    &&document.getElementsByName('stock').length>0,{id,count:expected.variantFields.variationSku.length},{label:'核验页完整加载'});
  await checkAccount(page,store);
  return poll(()=>navigating(async()=>{
    const actual=await page.evaluate(readPage,{...store,draftId:id,legacyCarouselChecks:legacySnapshot});
    if(actual.skuCoverageIssue || actual.carouselReadIssue)throw new Error(actual.skuCoverageIssue || actual.carouselReadIssue);
    // 原稿既要保持全部图片，也要保持将被引用的图片及顺序。旧快照沿用原有证据。
    if(id===store.draftId && expected.inheritedMainImages && !isDeepStrictEqual(actual.inheritedMainImages,expected.inheritedMainImages))return null;
    const actualState=stable(actual,expected);
    if(isDeepStrictEqual(actualState,expectedState))return actual;
    if(legacySnapshot){
      // 旧版只记录原图床的主图和详情。只有其余证据全部吻合时才提示这一特定缺口。
      const {mainImages,detailImages}=actualState.media;
      const previouslyRecorded=urls=>urls.filter(url=>!url.startsWith('https://img.cdnfe.com/'));
      const oldMedia={...actualState.media,mainImages:previouslyRecorded(mainImages),detailImages:previouslyRecorded(detailImages)};
      if(isDeepStrictEqual({...actualState,media:oldMedia},expectedState)){
        const subject=id===store.draftId?'母稿':'新草稿';
        throw new Error(`${subject}当前有历史快照未记录的 CDN 主图或详情图，无法确认这些图片当时是否已存在。请人工核对历史证据。`);
      }
    }
    return null;
  }),{timeout:30000,label:id===store.draftId?'母稿内容与执行前快照一致':'新草稿内容与保存前快照一致（含 SKU 预览图）'});
}

async function pendingList(page,store){
  await navigateAndWait(page,'https://www.dianxiaomi.com/web/popTemu/pageList/offline',()=>/共\s*\d+\s*条记录/.test(document.body?.innerText||''),undefined,{label:'待发布列表加载'});
  if(store)await checkAccount(page,store);
  // Only a complete inventory may be used for duplicate checks.
  const list=await page.evaluate(readPendingSkuPage);
  while(list.rows.length<list.total){
    const previous=list.rows.map(r=>r.id);
    const moved=await page.evaluate(()=>{const next=document.querySelector('.ant-pagination-next:not(.ant-pagination-disabled)');if(!next||next.getAttribute('aria-disabled')==='true')return false;next.click();return true;});
    if(!moved)break;
    const next=await poll(()=>page.evaluate(readPendingSkuPage,{previous}),{timeout:30000,label:'待发布列表下一页加载'});
    if(next.total!==list.total)throw new Error('核对期间待发布记录数量已变化，请重新核对');
    list.rows.push(...next.rows);
    if(list.rows.length>10000)throw new Error('待发布数据过多，请先清理历史草稿或按店铺筛选后核对');
  }
  if(list.total!==list.rows.length)throw new Error('待发布列表存在分页或筛选，当前无法完整核对重复商品；未创建新稿。');
  return list;
}

// 首次保存和恢复都必须在同一次核对中确认草稿、原母稿和完整待发布列表。
async function verifySavedDraft({page,store,row,draftId,prepared,mother,progress=()=>{}}){
  const readback=await readDraft(page,store,draftId,prepared);
  const codes=assignedSkus(mother,row);
  verifyPreparedSkus(mother,readback,codes);
  progress('checking-mother','核验母稿未变');
  const motherAfter=await readDraft(page,store,store.draftId,mother);
  progress('checking-saved-sku','核验待发布 SKU 唯一');
  const pending=await pendingList(page);
  for(const code of codes){
    const matches=pending.rows.filter(record=>record.tokens.includes(code));
    if(!matches.length)throw new Error('待发布列表未找到本条商品的 SKU：'+code);
    equal(matches.length,1,'待发布 SKU 重复：'+code);
    equal(matches[0].id,draftId,'待发布 SKU 所属草稿编号与本次核对的草稿不一致');
  }
  const result={draftId,skuCodes:codes,url:'https://www.dianxiaomi.com/web/popTemu/edit?id='+draftId,verifiedAt:new Date().toISOString(),published:false,sourceUnchanged:true,
    checks:{store:true,site:true,mainAndDetail:true,skuPreview:true,serverPersistence:true,uniquePendingSku:true},
    limitations:['沿用母稿的类目、规格、价格、库存与运费设置；本步骤不验证正式发布条件']};
  return {result,readback,motherAfter,pending};
}

export async function uploadMainImages(page,images,identity,{timeout=60000}={}){
  const read=async()=>{
    let state;
    try{state=await page.evaluate(({motherId,attemptToken,sku,skuCodes})=>{
      const codes=[...document.getElementsByName('variationSku')].filter(el=>el.getClientRects().length).map(el=>el.value);
      return {
      same:['www.dianxiaomi.com','dianxiaomi.com'].includes(location.hostname)
        &&location.pathname==='/web/popTemu/quoteEdit'&&new URL(location.href).searchParams.get('id')===motherId
        &&document.documentElement.dataset.workbenchMotherId===motherId
        &&document.documentElement.dataset.workbenchAttempt===attemptToken
        &&document.documentElement.dataset.workbenchAttemptSku===sku
        &&codes.length===skuCodes.length&&skuCodes.every(code=>codes.includes(code)),
      urls:[...document.querySelectorAll('.mainImage .img-list img')].map(e=>e.src)
      };
    },{...identity,skuCodes:identity.skuCodes||[identity.sku]});}catch(e){if(!/Execution context was destroyed|Cannot find context|Inspected target navigated|Cannot find default execution context/i.test(e.message))throw e;}
    if(!state?.same)throw Object.assign(new Error('编辑页在上传期间刷新或发生变化，已停止；尚未提交保存，请核对失败页后继续。'),{code:'ERP_EDITOR_RESET'});
    return withoutGalleryPlaceholders(state.urls);
  };
  equal((await read()).length,0,'新稿已有主图，请核对');
  // Upload one at a time so completion order cannot reorder the gallery.
  const urls=[];
  for(const im of images){
    await read();
    if(sha(fs.readFileSync(im.file))!==im.sha256)throw new Error('执行文件已变化：'+im.name);
    await menu(page,{selector:'.mainImage button',text:'选择图片'},'本地图片');
    await poll(()=>page.evaluate(()=>Boolean(document.querySelector('#localFileUploadInp'))),{label:`第 ${urls.length+1} 张主图的上传控件`});
    const document=await page.send('DOM.getDocument',{depth:1});
    const {nodeId}=await page.send('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#localFileUploadInp'});
    if(!nodeId)throw new Error('没有找到主图上传控件');
    await page.send('DOM.setFileInputFiles',{nodeId,files:[im.file]});
    const next=await poll(async()=>{const a=await read();return a.length===urls.length+1&&a.every(isErpProductImage)?a:null;},{timeout,label:`第 ${urls.length+1} 张主图上传完成`});
    equal(next.slice(0,-1),urls,'上传期间主图顺序改变');
    const response=await fetch(next.at(-1),{signal:AbortSignal.timeout(30000),redirect:'error'});
    if(!response.ok||sha(Buffer.from(await response.arrayBuffer()))!==im.sha256)throw new Error('上传图片与本地执行文件不一致，未保存商品');
    urls.push(next.at(-1));
  }
  await read();
  return urls;
}

export async function runDraft({store,row,browserKey,browserConfig=config,onProgress=()=>{},evidenceDirectory,draftSession}){
  if(!browserConfig||browserKey!==(browserConfig.key||browserConfig.browserId))throw new Error('比特窗口与配置不一致');
  const configured=[store];
  fs.mkdirSync(evidenceDirectory,{recursive:true});
  const evidence=(name,data)=>fs.writeFileSync(path.join(evidenceDirectory,name+'.json'),JSON.stringify(data,null,2));
  const lock=path.resolve(evidenceDirectory,'../../..','erp-execution.lock');fs.mkdirSync(path.dirname(lock),{recursive:true});
  let lockFd;
  if(fs.existsSync(lock)){
    let previous;try{previous=JSON.parse(fs.readFileSync(lock,'utf8'));}catch{}
    if(Number.isInteger(previous?.pid)&&previous.pid>0){try{process.kill(previous.pid,0);}catch(e){if(e.code==='ESRCH')fs.unlinkSync(lock);}}
  }
  try{lockFd=fs.openSync(lock,'wx');fs.writeFileSync(lockFd,JSON.stringify({pid:process.pid,at:new Date().toISOString(),code:row.productCode}));}
  catch{throw new Error('另一个执行器持有浏览器任务锁，请核对正在运行的任务');}
  let session=draftSession,page,targetId,claimed=false,phase='连接浏览器';
  const progress=(name,label,detail={})=>{phase=label;onProgress(name,{step:label,...detail});};
  try{
    progress('connecting','连接浏览器');session??=await createDraftSession(browserConfig);session.begin();
    // A manual retry may retire only its own identified, still-unsaved failed editor.
    await session.retireFailure(row,store);
    const inspector=await session.page('inspector');page=inspector.page;targetId=inspector.targetId;
    progress('checking-duplicates','核对待发布列表中的重复 SKU');
    const initial=await pendingList(page);evidence('pending-before',initial);
    progress('reading-mother','读取母稿');const {mother,extra}=await readMother(page,store);
    const codes=assignedSkus(mother,row);
    const existing=new Set(initial.rows.flatMap(r=>r.tokens));
    const duplicate=codes.find(code=>existing.has(code));
    if(duplicate)throw new Error('店小秘已有相同 SKU，请先核对现有商品：'+duplicate);
    evidence('mother-before',{mother,extra});
    ({page,targetId}=await session.page('editor'));
    progress('building','引用母稿创建副本',{targetId,attemptToken:null});
    const copy=await copyMother(page,store,mother,extra);
    const attemptToken=await session.claim(page,store,row);claimed=true;
    progress('filling','填写商品字段',{targetId,attemptToken});
    validateMainImageCount(row.images.length,await page.evaluate(()=>document.querySelector('.mainImage')?.innerText||''));
    await fill(page,{formLabel:'产品标题',descendant:'input:not([type=hidden]),textarea'},row.title);
    await fill(page,{formLabel:'英文标题',descendant:'input:not([type=hidden]),textarea'},row.englishTitle);
    await fill(page,{formLabel:'产品货号',descendant:'input'},row.productCode);
    // 副本的价格、库存、包装和预览图已经按规格核对。只填写本条商品的新 SKU。
    const codesBySpec=new Map(mother.skuRows.map((variant,index)=>[skuSpecKey(variant.specs),codes[index]]));
    for(const [index,variant] of copy.skuRows.entries()){
      const code=codesBySpec.get(skuSpecKey(variant.specs));
      if(!code)throw new Error('引用副本的规格组合与母稿不一致');
      await fill(page,{selector:'input[name="variationSku"]',index,expectedValue:variant.fields.variationSku},code);
    }
    progress('clearing-description','清空副本继承的旧详情');await clearInheritedDescription(page,extra.description);
    progress('clearing-images','清空副本继承的旧主图');
    await clearInheritedMainImages(page,copy.media.mainImages);
    progress('uploading','上传新主图');const urls=await uploadMainImages(page,row.images,{motherId:store.draftId,attemptToken,sku:row.sku,skuCodes:codes});
    progress('description','将主图写入详情');await fillEmptyDescriptionFromMainImages(page);
    const prepared=await page.evaluate(readPage,{...store,isNew:true,quoteSourceId:store.draftId});
    if(prepared.carouselReadIssue)throw new Error(prepared.carouselReadIssue);
    equal(value(prepared,'产品标题'),row.title);equal(value(prepared,'英文标题'),row.englishTitle);equal(value(prepared,'产品货号'),row.productCode);
    equal(prepared.media.mainImages,urls);equal(prepared.media.detailImages,urls);
    equal([...prepared.media.skuPreviewImages].sort(),[...mother.media.skuPreviewImages].sort(),'SKU 预览图与母稿不同');
    verifyPreparedSkus(mother,prepared,codes);
    evidence('prepared',prepared);
    // Journal before the one irreversible-in-this-run save attempt. No automatic replay on ambiguity.
    progress('saving','保存到待发布',{skuCodes:codes});await click(page,{selector:'button',text:'保存',index:0});
    await poll(()=>page.evaluate(()=>[...document.querySelectorAll('.ant-modal')].some(e=>e.getClientRects().length&&e.innerText.includes('您的产品已保存到「待发布」'))),{timeout:45000,label:'店小秘保存成功回执'});
    await click(page,{selector:'.ant-modal button',text:'继续编辑'});
    const draftId=await poll(()=>navigating(()=>page.evaluate(()=>location.pathname==='/web/popTemu/edit'?new URL(location.href).searchParams.get('id'):null)),{timeout:30000,label:'保存后的新草稿 ID'});
    if(configured.some(s=>s.draftId===draftId))throw new Error('保存结果指向母稿，停止');
    const url='https://www.dianxiaomi.com/web/popTemu/edit?id='+draftId;progress('reading-back','回读核验已保存商品',{draftId,url});
    page=inspector.page;targetId=inspector.targetId;
    const {result,...snapshots}=await verifySavedDraft({page,store,row,draftId,prepared,mother,progress});
    evidence('verification',{...result,...snapshots});
    return result;
  }catch(error){
    if(claimed)session.keepEditor();
    let state;try{state=page&&await page.evaluate(readAutomationState);}catch{}
    const wait=error.waitLabel?error:error.cause||error;
    const message=`${row.productCode} · ${phase}：${error.message}`;
    const failure={at:new Date().toISOString(),message,productCode:row.productCode,phase,targetId,waitLabel:wait.waitLabel,waitMs:wait.waitMs,state,stack:error.stack};
    evidence('error',failure);
    // Preserve each attempt's diagnostics instead of overwriting the only failure record.
    evidence('error-'+failure.at.replace(/[:.]/g,'-'),failure);
    if(page)try{const shot=await page.send('Page.captureScreenshot',{format:'png'}),bytes=Buffer.from(shot.data,'base64');fs.writeFileSync(path.join(evidenceDirectory,'failure.png'),bytes);fs.writeFileSync(path.join(evidenceDirectory,'failure-'+failure.at.replace(/[:.]/g,'-')+'.png'),bytes);}catch{}
    throw Object.assign(new Error(message,{cause:error}),{code:error.code,step:phase,waitLabel:wait.waitLabel,waitMs:wait.waitMs});
  }finally{try{if(!draftSession)await session?.close();}finally{if(lockFd!==undefined){fs.closeSync(lockFd);fs.unlinkSync(lock);}}}
}
