const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {createFiles}=require('./files.cjs');
const {uuid}=require('./executor.cjs');
const {analyze,preview}=require('./classify.cjs');
const {runLocalExtraction}=require('./local-extraction.cjs');
const {createPrintDownload,validCode}=require('./print-download.cjs');

function createSourcing(options) {
  const {api,signal,dialogs,update,allowed,storageOrigin,transport,disk,registerAsset}=options;
  const jobs=[], cache=new Map(), sources=new Map();
  let running=false, tick=0;
  function publish() {
    update({imports:jobs.map(({key,name,state,progress,category,error,kind,printOnly,group})=>({
      key,name,state,progress,category,error,kind,printGroup:printOnly?group:undefined
    })),sourceTick:tick});
  }
  const composition=require('./composition.cjs').createComposition(options,jobs,publish);
  const downloadPrints=createPrintDownload(options,jobs,publish);
  function remember(id,thumbnail) {
    if (cache.size>=48) cache.delete(cache.keys().next().value);
    cache.set(id,thumbnail);
    return thumbnail;
  }
  async function upload(job) {
    job.controller=new AbortController();
    const cancel=AbortSignal.any([job.controller.signal,signal]);
    const source={job,
      async exists(hash,opts) {
        const page=await api('/sources?sha256='+hash,'GET',undefined,opts);
        if (!page.items.length) return false;
        if(job.printOnly) await confirmUpload(page.items[0],opts);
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
        if(job.printOnly) await confirmUpload(result.item,opts);
        job.state=result.duplicate?'duplicate':'ready';
        const thumb=preview(image,300);
        remember([meta.id,meta.sha256,meta.size_bytes].join(':'),thumb);
        if (disk) await disk.get({...meta,kind:'source'},'thumb',()=>Buffer.from(thumb));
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
      job.error=({
        unsupported_format:'图片格式不支持，目前支持 PNG、JPEG、WebP',
        UNSUPPORTED_IMAGE_FORMAT:'图片格式不支持，目前支持 PNG、JPEG、WebP',
        invalid_file:'文件为空或无法读取',
        invalid_image:'图片文件损坏或无法解码',
        INVALID_IMAGE:'图片文件损坏或无法解码',
        dimension_limit:'图片尺寸无效或像素数超过 3200 万',
        IMAGE_DIMENSIONS_INVALID:'图片尺寸无效或像素数超过 3200 万',
        size_limit:'图片文件超过 64 MiB',
        integrity:'图片完整性校验失败，请重新选择原图',
        ASSET_INTEGRITY_FAILED:'图片完整性校验失败，请重新选择原图',
        input:'服务器拒绝上传参数',denied:'没有上传权限',
        conflict:'素材状态已变更，请刷新后重试',limited:'上传过于频繁，请稍后重试',
        offline:'无法连接服务，请稍后重试',transfer:'图片传输失败，请检查存储连接'
      })[e.code || e.message] || e.detail || e.message || '上传或登记失败';
    } finally {
      delete job.controller;
      publish();
    }
  }
  async function confirmUpload(row,opts){
    if(row.category!=='print')return;
    await api('/sources/confirm','POST',{items:[{id:row.id,revision:row.revision}],face_mode:'front',generate:false,count:0},opts);
    tick++;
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
    const row=sources.get(id) || await api('/sources/'+id);
    const key=[row.asset_id,row.sha256,row.size_bytes].join(':');
    if (!large && cache.has(key)) return cache.get(key);
    const meta={...row,id:row.asset_id,kind:'source'};
    const job={id:row.asset_id,meta};
    const receive=createFiles({...options,source:{job,preview:true}});
    const epoch=disk?.revision;
    const render=async()=>{
      const bytes=disk ? await disk.get(meta,'raw',()=>receive(signal),epoch) : await receive(signal);
      const {image}=analyze(bytes,{width_px:row.width,height_px:row.height});
      return Buffer.from(preview(image,large?1400:300));
    };
    const result=(!large && disk ? await disk.get(meta,'thumb',render,epoch) : await render()).toString();
    return large || epoch!==disk?.revision ? result : remember(key,result);
  }
  async function extract(input) {
    if (!allowed('confirmSources') || !Array.isArray(input.items) || !input.items.length) throw Error('denied');
    const selected=[];
    for (const ref of input.items) {
      if (!uuid.test(ref?.id)) throw Error('input');
      const row=await api('/sources/'+ref.id,'GET');
      if (row.category==='garment') selected.push(row);
    }
    if (!selected.length) return {status:'skipped',complete:false,images:[]};
    const key='extract-'+randomUUID();
    const task={key,name:selected.length===1?'本机提取 · '+selected[0].name:'本机提取 · '+selected.length+' 张服装素材',state:'extracting',progress:1,category:'garment',kind:'extract',extractInput:{items:input.items.map(item=>({id:item.id,revision:item.revision})),face_mode:input.face_mode||'front'}};
    task.controller=new AbortController();
    const taskSignal=AbortSignal.any([signal,task.controller.signal]);
    jobs.push(task);
    publish();
    try {
      const faceMode=input.face_mode||'front';
      const result=await runLocalExtraction({api,signal:taskSignal,storageOrigin,transport,disk,sources:selected,faceMode,onProgress(progress){
        task.progress=Math.max(1,Math.min(99,progress));
        publish();
      }});
      const groups=new Map();
      for (const image of result.images||[]) {
        const key=image.group_key||'default';
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(image);
      }
      const designs=[];
      for (const faces of groups.values()) {
        const normalized=faces.filter(face=>face.asset_id).map(face=>({
          side:face.side || (faceMode==='back'?'back':'front'),
          art_asset_id:face.asset_id,
          placement:face.placement||null,
          reference_source_id:face.side==='back' ? (selected[1]?.id||selected[0].id) : selected[0].id,
          quality:{status:face.status,group_key:face.group_key,processor:'local_cpu'},
        }));
        if (!normalized.length) continue;
        const saved=await api('/designs','POST',{source_id:selected[0].id,face_mode:faceMode,label:'本机提取 · '+selected[0].name,faces:normalized});
        designs.push(saved);
      }
      result.designs=designs;
      task.progress=100;
      task.state=designs.length?'ready':'failed';
      if (!designs.length) task.error='未得到可用候选，请查看素材或稍后重试';
      return result;
    } catch (error) {
      task.progress=100;
      task.state=taskSignal.aborted?'cancelled':'failed';
      task.error=taskSignal.aborted?'用户取消提取':(error?.message||'本机提取失败');
      throw error;
    } finally { delete task.controller; publish(); }
  }
  async function command(input) {
    const {action,id}=input;
    if (action==='composition')return composition(input);
    if (['cancel','retry'].includes(action)&&jobs.some(j=>j.key===id&&j.kind==='compose'))return composition({op:action,id});
    if (action==='studio') {
      const {op,body}=input;
      if (op==='history') return api('/generations'+(input.before?'?before='+encodeURIComponent(input.before):''));
      if (op==='get' && uuid.test(id)) return api('/generations/'+id);
      if (!allowed('confirmSources')) throw Error('denied');
      if (op==='create') return api('/generations','POST',body);
      if (['adopt','retry','cancel','recheck'].includes(op) && uuid.test(id)) return api('/generations/'+id+'/'+op,'POST',body);
      if (op==='reference' && allowed('assetUpload') && allowed('assetComplete')) {
        const file=await dialogs.open();
        if (!file) return null;
        const job={path:file,kind:'print_art',key:'studio-'+randomUUID()};
        const upload=createFiles({...options,update:()=>{},source:{job,exists:async()=>false,complete:async()=>{}}});
        await upload(signal);
        return job.id;
      }
      if (op==='download' && uuid.test(id) && allowed('assetRead') && allowed('assetDownload')) {
        const meta=await api('/assets/'+id);
        if(meta.state!=='ready'||meta.kind!=='print_art'||meta.mime_type!=='image/png') throw Error('invalid');
        const save=await dialogs.save('studio-'+id+'.png');
        if(!save)return null;
        if(path.extname(save).toLowerCase()!=='.png')throw Error('invalid');
        const bytes=await createFiles({...options,source:{preview:true,job:{id,meta}}})(signal);
        await require('node:fs/promises').writeFile(save,bytes,{flag:'wx',signal});
        return true;
      }
      throw Error('invalid');
    }
    if (action==='picture') return picture(id,!!input.large);
    if (action==='copyCode' && validCode(input.code)) {
      await dialogs.copyCode(input.code);
      return null;
    }
    if (action==='downloadPrints') return downloadPrints(input.items);
    if (action==='retry' || action==='cancel') {
      const job=jobs.find(item=>item.kind==='download' && item.key===id);
      if (job) {
        if (action==='cancel') job.controller?.abort();
        else if (['failed','cancelled'].includes(job.state)) return downloadPrints(job.remaining,job);
        return null;
      }
    }
    if (action==='list') {
      const params=new URLSearchParams({limit:'40'});
      if (input.category) params.set('category',input.category);
      if (input.day) params.set('day',input.day);
      if (input.batch) params.set('batch_id',input.batch);
      if (input.cursor) params.set('cursor',input.cursor);
      const page=await api('/sources?'+params);
      if (!input.cursor) sources.clear();
      for (const row of page.items) {
        sources.set(row.id,row);
        if (sources.size>400) sources.delete(sources.keys().next().value);
      }
      return page;
    }
    if (action==='detail' && uuid.test(id)) return api('/sources/'+id);
    if (action==='designs') {
      const designs=await api('/designs'+(input.state?'?state='+encodeURIComponent(input.state):''));
      for (const design of designs) for (const face of design.faces) {
        registerAsset?.(face.art_asset_id,face.art_asset);
        delete face.download_url;
      }
      return designs;
    }
    if (action==='reviewDesign' && uuid.test(id) && allowed('confirmSources')) return api('/designs/'+id+'/review','POST',input.body);
    if (action==='policy' && allowed('confirmSources')) return api('/compliance/policy');
    if (action==='savePolicy' && allowed('confirmSources')) return api('/compliance/policy','PUT',input.body);
    if (action==='correct' && allowed('correctSources')) return api('/sources/classify','POST',input.body);
    if (action==='confirm' && allowed('confirmSources')) return api('/sources/confirm','POST',input.body);
    if (action==='retryDesign' && allowed('confirmSources')) {
      const ids=Array.isArray(input.source_ids)?input.source_ids.filter(uuid.test):[];
      if (!ids.length) throw Error('input');
      const refs=[];
      for (const sourceID of ids) { const row=await api('/sources/'+sourceID,'GET'); refs.push({id:row.id,revision:row.revision}); }
      return extract({items:refs,face_mode:input.face_mode||'front'});
    }
    if (action==='extract') return extract(input);
    if (!allowed('createSource')) throw Error('invalid');
    let printGroup=null;
    if (action==='choose' || action==='drop') {
      if(input.printOnly && !allowed('confirmSources')) throw Error('denied');
      const files=action==='drop'?input.files:await dialogs.multiple();
      if (signal.aborted || !files?.length) return null;
      const imports=jobs.filter(j=>j.kind!=='download'&&j.kind!=='compose');
      if (files.length>100 || files.length+imports.filter(j=>!['ready','duplicate'].includes(j.state)).length>200) return 'limit';
      for (let n=imports.length+files.length;n>200;n--) jobs.splice(jobs.findIndex(j=>['ready','duplicate'].includes(j.state)),1);
      const group=randomUUID();
      if(input.printOnly)printGroup=group;
      for (const file of files) {
        const valid=path.isAbsolute(file)&&/\.(png|jpe?g)$/i.test(file);
        jobs.push({key:randomUUID(),group,kind:'upload',printOnly:input.printOnly===true,name:path.basename(file),path:file,
          state:valid?'queued':'invalid',progress:0,error:valid?'':'仅支持 PNG、JPEG'});
      }
    } else if (action==='clear') {
      for (let i=jobs.length-1;i>=0;i--) if (jobs[i].kind!=='download'&&jobs[i].kind!=='compose' && !jobs[i].controller && jobs[i].state!=='queued') jobs.splice(i,1);
    } else {
      const job=jobs.find(j=>j.key===id);
      if (!job) return null;
      if (action==='cancel') {
        if (job.controller) job.controller.abort();
        else if (job.state==='queued') job.state='cancelled';
      }
      if (action==='retry' && job.extractInput && ['failed','cancelled'].includes(job.state)) {
        void extract(job.extractInput);
        return null;
      }
      if (action==='retry' && ['failed','cancelled'].includes(job.state)) {
        Object.assign(job,{state:'queued',progress:0,error:''});
      }
    }
    publish();
    void drain();
    return printGroup;
  }
  command.clearPreviews=()=>cache.clear();
  return command;
}
module.exports={createSourcing};
