const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {uuid}=require('./executor.cjs');
const {createFiles}=require('./files.cjs');

const validCode=code=>typeof code==='string' && /^\d{1,64}$/.test(code);

// 只采用服务端审核后的版本和面别。渲染进程不提供文件路径、资产地址或文件名。
async function saveDesign(options,folder,design,code,signal) {
  if (design?.state!=='approved' || design.print_code!==code || design.review_decision!=='approve') throw Error('changed');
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
    } catch {
      job.state=cancel.aborted?'cancelled':'failed';
      if (!cancel.aborted) job.error='无法核对印花编号，请重试';
    } finally {
      job.remaining=[...pending];
      delete job.controller;
      publish();
    }
  }
  return async function start(items,previous) {
    if (!allowed('assetDownload') || !allowed('assetRead')) throw Error('denied');
    if (!Array.isArray(items) || !items.length || items.length>100 ||
        items.some(item=>!uuid.test(item?.id) || !validCode(item.code)) ||
        new Set(items.map(item=>item.code)).size!==items.length) throw Error('input');
    if (jobs.some(job=>job.kind==='download' && job.controller)) return 'busy';
    const folder=await dialogs.printDirectory();
    if (!folder || signal.aborted) return null;
    const job=previous || {key:'download-'+randomUUID(),kind:'download',name:'印花原图 · '+items.length+' 套',
      total:items.length,remaining:items.map(({id,code})=>({id,code})),progress:0};
    if (!previous) jobs.push(job);
    void run(job,folder);
    return job.key;
  };
}

module.exports={createPrintDownload,validCode};
