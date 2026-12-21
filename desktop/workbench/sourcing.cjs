const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {createFiles}=require('./files.cjs');
const {uuid}=require('./executor.cjs');
const {analyze,preview}=require('./classify.cjs');

function createSourcing(options) {
  const {api,signal,dialogs,update,allowed}=options;
  const jobs=[], cache=new Map();
  let running=false, tick=0;
  function publish() {
    update({imports:jobs.map(({key,name,state,progress,category,error})=>({key,name,state,progress,category,error})),sourceTick:tick});
  }
  function remember(id,image) {
    if (cache.size>=48) cache.delete(cache.keys().next().value);
    cache.set(id,preview(image,300));
    return cache.get(id);
  }
  async function upload(job) {
    job.controller=new AbortController();
    const cancel=AbortSignal.any([job.controller.signal,signal]);
    const source={job,
      async exists(hash,opts) {
        const page=await api('/sources?sha256='+hash,'GET',undefined,opts);
        if (!page.items.length) return false;
        job.category=page.items[0].category;
        job.state='duplicate';
        return true;
      },
      async complete(data,meta,opts) {
        job.state='classifying';
        job.progress=92;
        publish();
        const {image,prediction}=analyze(data,meta);
        cancel.throwIfAborted();
        const result=await api('/sources/upload','POST',{
          group_id:job.group,asset_id:meta.id,name:job.name,...prediction
        },opts);
        job.category=result.item.category;
        job.state=result.duplicate?'duplicate':'ready';
        remember(result.item.id,image);
      }
    };
    const transfer=createFiles({...options,source,update:({file})=>{
      if (file.state==='ready') return;
      Object.assign(job,{state:file.state,progress:file.progress});
      publish();
    }});
    try {
      await transfer(cancel);
      job.progress=100;
      tick++;
    } catch (e) {
      job.state=cancel.aborted?'cancelled':'failed';
      job.error=e.message==='integrity'?'图片格式或尺寸不支持':'上传或登记失败';
    } finally {
      delete job.controller;
      publish();
    }
  }
  // 只保留当前一份原始文件和有限的缩略图；切换工作台页面不打断队列。
  async function drain() {
    if (running) return;
    running=true;
    try {
      while (!signal.aborted) {
        const job=jobs.find(j=>j.state==='queued');
        if (!job) break;
        await upload(job);
      }
    } finally { running=false; }
  }
  async function picture(id,large) {
    if (!uuid.test(id) || !allowed('assetDownload')) throw Error('invalid');
    if (!large && cache.has(id)) return cache.get(id);
    const row=await api('/sources/'+id);
    const job={id:row.asset_id,meta:row};
    const receive=createFiles({...options,source:{job,preview:true}});
    const bytes=await receive(signal);
    const {image}=analyze(bytes,{width_px:row.width,height_px:row.height});
    return large?preview(image,1400):remember(id,image);
  }
  return async function command(input) {
    const {action,id}=input;
    if (action==='picture') return picture(id,!!input.large);
    if (action==='list') {
      const params=new URLSearchParams({limit:'40'});
      if (input.category) params.set('category',input.category);
      if (input.day) params.set('day',input.day);
      if (input.batch) params.set('batch_id',input.batch);
      if (input.cursor) params.set('cursor',input.cursor);
      return api('/sources?'+params);
    }
    if (action==='detail' && uuid.test(id)) return api('/sources/'+id);
    if (action==='correct' && allowed('correctSources')) return api('/sources/classify','POST',input.body);
    if (action==='confirm' && allowed('confirmSources')) return api('/sources/confirm','POST',input.body);
    if (!allowed('createSource')) throw Error('invalid');
    if (action==='choose' || action==='drop') {
      const files=action==='drop'?input.files:await dialogs.multiple();
      if (signal.aborted || !files?.length) return null;
      if (files.length>100 || files.length+jobs.filter(j=>!['ready','duplicate'].includes(j.state)).length>200) return 'limit';
      while (jobs.length+files.length>200) jobs.splice(jobs.findIndex(j=>['ready','duplicate'].includes(j.state)),1);
      const group=randomUUID();
      for (const file of files) {
        const valid=path.isAbsolute(file)&&/\.(png|jpe?g)$/i.test(file);
        jobs.push({key:randomUUID(),group,name:path.basename(file),path:file,
          state:valid?'queued':'invalid',progress:0,error:valid?'':'仅支持 PNG、JPEG'});
      }
    } else if (action==='clear') {
      for (let i=jobs.length-1;i>=0;i--) if (!jobs[i].controller && jobs[i].state!=='queued') jobs.splice(i,1);
    } else {
      const job=jobs.find(j=>j.key===id);
      if (!job) return null;
      if (action==='cancel') {
        if (job.controller) job.controller.abort();
        else if (job.state==='queued') job.state='cancelled';
      }
      if (action==='retry' && ['failed','cancelled'].includes(job.state)) {
        Object.assign(job,{state:'queued',progress:0,error:''});
      }
    }
    publish();
    void drain();
    return null;
  };
}
module.exports={createSourcing};
