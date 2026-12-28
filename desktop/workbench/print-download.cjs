const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {uuid}=require('./executor.cjs');
const {createFiles}=require('./files.cjs');
const {savePrintWorkbook}=require('./print-workbook.cjs');
const {productionParts}=require('./print-parts.mjs');
const {productionPair}=require('./composition-layout.mjs');

const validCode=code=>typeof code==='string' && /^\d{1,64}$/.test(code);

// 只采用服务端审核后的版本和面别。渲染进程不提供文件路径、资产地址或文件名。
async function saveDesign(options,folder,design,code,signal) {
  if (design?.state!=='approved' || design.print_code!==code || design.review_decision!=='approve' || (productionPair(design)||productionParts(design))) throw Error('changed');
  const sides=design.face_mode==='pair'?['front','back']:[design.face_mode];
  if (design.faces?.length!==sides.length) throw Error('changed');
  const written=[];
  try {
    for (const side of sides) {
      signal.throwIfAborted();
      const face=design.faces.find(item=>item.side===side);
      const meta=face?.art_asset;
      if (!['front','back'].includes(side) || !meta || meta.id!==face.art_asset_id ||
          meta.state!=='ready' || !(meta.kind==='print_art'||(design.origin==='uploaded'&&meta.kind==='source')) || !['image/png','image/jpeg','image/webp'].includes(meta.mime_type)) throw Error('changed');
      const ext=meta.mime_type==='image/png'?'.png':meta.mime_type==='image/webp'?'.webp':'.jpg';
      const name=code+(sides.length===2?'_'+side:'')+ext;
      const receive=createFiles({...options,source:{preview:true,job:{id:meta.id,meta}}});
      const data=await receive(signal);
      const target=path.join(folder,name);
      const file=await fs.open(target,'wx');
      written.push(target);
      try { await file.writeFile(data,{signal}); } finally { await file.close(); }
    }
  } catch (error) {
    // 正背面必须成套，失败仅撤回本次独占创建的文件。
    for (const file of written) await fs.unlink(file);
    throw error;
  }
}

function createPrintDownload(options,jobs,publish) {
  const {api,dialogs,signal,allowed}=options;
  async function run(job,folder) {
    job.controller=new AbortController();
    const cancel=AbortSignal.any([signal,job.controller.signal]);
    job.state='downloading';
    job.error='';
    publish();
    const pending=new Set(job.remaining);
    let failure='';
    try {
      if (job.format==='xlsx') {
        await savePrintWorkbook(options,folder,job.remaining,cancel,progress=>{
          job.progress=progress;
          publish();
        });
        pending.clear();
        job.progress=100;
        job.state='saved';
        return;
      }
      const approved=await api('/designs?state=approved','GET',undefined,{signal:cancel});
      const versions=new Map(approved.map(item=>[item.version_id,item]));
      for (const ref of job.remaining) {
        cancel.throwIfAborted();
        try {
          await saveDesign(options,folder,versions.get(ref.id),ref.code,cancel);
          pending.delete(ref);
        } catch (error) {
          cancel.throwIfAborted();
          const reason=error.code==='EEXIST'?'文件已存在':error.message==='changed'?'编号或原图异常':'下载或保存失败';
          failure ||= ref.code+' '+reason;
        }
        job.progress=Math.floor(100*(job.total-pending.size)/job.total);
        publish();
      }
      job.state=pending.size?'failed':'saved';
      if (pending.size) job.error=failure+'，未完成 '+pending.size+' 套';
    } catch (error) {
      job.state=cancel.aborted?'cancelled':'failed';
      if (!cancel.aborted) job.error='无法核对印花编号，请重试';
      if (!cancel.aborted && job.format==='xlsx') {
        job.error=error.code==='EEXIST'?'文件已存在，请换一个文件名重试':
          error.message==='changed'?'印花或审核状态已变化，请刷新后重新选择':
          error.message==='source'?'无法读取抠图使用的商品图，请核对来源后重试':
          error.message==='write'?'无法保存 Excel，请检查文件名和目录权限后重试':
          '导出失败，请检查网络和印花图片后重试';
      }
    } finally {
      job.remaining=[...pending];
      delete job.controller;
      publish();
    }
  }
  return async function start(items,previous,format=previous?.format) {
    if (!allowed('assetDownload') || !allowed('assetRead')) throw Error('denied');
    const workbook=format==='xlsx';
    if (!Array.isArray(items) || !items.length || items.length>100 ||
        items.some(item=>!uuid.test(item?.id) || !(validCode(item.code)||workbook&&item.code==='')) ||
        new Set(items.map(item=>workbook?item.id:item.code)).size!==items.length) throw Error('input');
    if (jobs.some(job=>job.kind==='download' && job.controller)) return 'busy';
    const folder=workbook?await dialogs.printWorkbook():await dialogs.printDirectory();
    if (!folder || signal.aborted) return null;
    const job=previous || {key:'download-'+randomUUID(),kind:'download',format,name:(workbook?'印花数据 Excel':'印花原图')+' · '+items.length+' 套',
      total:items.length,remaining:items.map(({id,code})=>({id,code})),progress:0};
    if (!previous) jobs.push(job);
    void run(job,folder);
    return job.key;
  };
}

module.exports={createPrintDownload,validCode};
