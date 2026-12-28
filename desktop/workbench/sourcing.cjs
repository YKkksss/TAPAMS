const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {createFiles}=require('./files.cjs');
const {createManualUploader,manualFailure}=require('./manual-upload.cjs');
const {uuid}=require('./executor.cjs');
const {analyze,preview}=require('./classify.cjs');
const {runAIExtraction}=require('./ai-extraction.cjs');
const {createPrintDownload,validCode}=require('./print-download.cjs');
const {productionParts}=require('./print-parts.mjs');
const {productionPair}=require('./composition-layout.mjs');

function createSourcing(options) {
  const {api,signal,dialogs,update,allowed,storageOrigin,transport,disk,registerAsset}=options;
  const jobs=[], cache=new Map(), sources=new Map();
  const manualUpload=createManualUploader();
  let running=false, tick=0;
  function publish() {
    update({imports:jobs.map(({key,name,state,progress,category,error,kind,printOnly,manual,group,manualSkipped,manualNote,
      createdAt,controller,imageTotal,imageDone,children,savedCount,pendingTitles})=>({
      ...(kind==='compose'?{createdAt,imageTotal,imageDone,draftTotal:children?.length||1,savedCount,pendingTitles,
        savedShopDrafts:children?.slice(0,savedCount||0).map(child=>child.id),
        queued:state==='composing'&&!controller}:{}),
      key,name,state,progress,category,error,kind,printGroup:printOnly?group:undefined,manualGroup:manual?group:undefined,manualSkipped,manualNote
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
    function phase(name){if(job.manual)job.phase=name}
    async function finish(row,duplicate,opts) {
      if(job.manual){
        const items=[{id:row.id,revision:row.revision}];
        phase('加入自主上传列表');
        const result=await api('/sources/manual','POST',{items},opts);
        duplicate=result.changed===0;
        if(job.plan && job.plan.mode!=='upload'){
          // 每张单独登记，重试时服务器仍检查处理中和已成功的任务。
          const variations=job.plan.mode==='variation'?job.plan.variations:0;
          phase('登记抠图任务');
          job.aiRequested=true;
          try{
            await api('/sources/manual/extract','POST',{items,variations},opts);
          }catch(error){
            if(!['EXTRACTION_IN_PROGRESS','EXTRACTION_ALREADY_SUCCEEDED'].includes(error.code)){
              tick++;
              throw error;
            }
            job.manualSkipped=true;
          }
        }
      }else if(job.printOnly) await confirmUpload(row,opts);
      job.category=row.category;
      job.state=duplicate?'duplicate':'ready';
    }
    const source={job,phase,
      async exists(hash,opts) {
        phase('查询重复图片');
        const page=await api('/sources?sha256='+hash,'GET',undefined,opts);
        if (!page.items.length) return false;
        await finish(page.items[0],true,opts);
        return true;
      },
      async complete(data,meta,opts) {
        phase('解析原图');
        job.state='classifying';
        job.progress=92;
        publish();
        const {image,prediction}=analyze(data,meta);
        cancel.throwIfAborted();
        phase('登记原图');
        const result=await api('/sources/upload','POST',{
          group_id:job.group,asset_id:meta.id,name:job.name,...prediction
        },opts);
        await finish(result.item,result.duplicate,opts);
        try{
          const thumb=preview(image,300);
          remember([meta.id,meta.sha256,meta.size_bytes].join(':'),thumb);
          if (disk) await disk.get({...meta,kind:'source'},'thumb',()=>Buffer.from(thumb));
        }catch(error){
          // 自主上传已经成功登记，本地缩略图缓存失败不应触发再次提交。
          if(!job.manual)throw error;
        }
      }
    };
    const transfer=createFiles({...options,source,update:({file})=>{
      if (file.state==='ready') return;
      Object.assign(job,{state:file.state,progress:file.progress});
      publish();
    }});
    try {
      if(job.manual)await manualUpload(job,transfer,cancel,publish);
      else await transfer(cancel);
      job.progress=100;
      tick++;
    } catch (e) {
      job.state=cancel.aborted?'cancelled':'failed';
      job.error=({
        unsupported_format:'图片格式不支持；支持 JPEG、PNG、WebP、AVIF、GIF、BMP、TIFF、SVG、HEIC、HEIF，其他格式请转换后重试',
        UNSUPPORTED_IMAGE_FORMAT:'图片格式不支持；支持 JPEG、PNG、WebP、AVIF、GIF、BMP、TIFF、SVG、HEIC、HEIF，其他格式请转换后重试',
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
      })[e.code || e.message] || e.detail || (!job.manual&&e.message) || '请检查文件和网络后重试';
      if(job.manual)job.error=cancel.aborted?'已取消':manualFailure(job,e,job.error);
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
  function requeue(job){
    Object.assign(job,{state:'queued',progress:0,error:'',manualSkipped:false,manualNote:undefined});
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
    const task={key,name:selected.length===1?'AI 抠取印花 · '+selected[0].name:'AI 抠取印花 · '+selected.length+' 张服装素材',state:'extracting',progress:1,category:'garment',kind:'extract',generationIds:[],extractInput:{items:input.items.map(item=>({id:item.id,revision:item.revision})),face_mode:input.face_mode||'front'}};
    task.controller=new AbortController();
    const taskSignal=AbortSignal.any([signal,task.controller.signal]);
    jobs.push(task);
    publish();
    try {
      let result={status:'succeeded',images:[],generation_ids:[]};
      for (let index=0; index<selected.length; index++) {
        const item=selected[index];
        const current=await runAIExtraction({api,signal:taskSignal,source:item.id,revision:item.revision,onCreated(id){task.generationIds.push(id)},onProgress(progress){
          const overall=((index*100)+progress)/selected.length;
          task.progress=Math.max(1,Math.min(99,Math.floor(overall)));
          publish();
        }});
        result.generation_ids.push(current.generation_id);
      }
      task.progress=99;
      publish();
      task.progress=100;
      task.state='ready';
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
    if (action==='downloadPrints') return downloadPrints(input.items,undefined,input.format);
    if (action==='retry' || action==='cancel') {
      const job=jobs.find(item=>item.kind==='download' && item.key===id);
      if (job) {
        if (action==='cancel') job.controller?.abort();
        else if (['failed','cancelled'].includes(job.state)) return downloadPrints(job.remaining,job);
        return null;
      }
    }
    if (action==='manual') {
      if(input.op==='retryFailed'){
        if(!allowed('createSource'))throw Error('denied');
        if(!uuid.test(input.group))throw Error('input');
        const failed=jobs.filter(job=>job.manual&&job.group===input.group&&job.state==='failed'&&!job.controller);
        if(failed.some(job=>job.plan&&job.plan.mode!=='upload')&&!allowed('confirmSources'))throw Error('denied');
        for(const job of failed)requeue(job);
        publish();
        void drain();
        return {changed:failed.length};
      }
      if(input.op==='list' && allowed('listSources')){
        const params=new URLSearchParams({page:String(input.page),limit:String(input.limit)});
        return api('/sources/manual?'+params);
      }
      const extract=input.op==='extract';
      if ((!extract&&input.op!=='remove') || !allowed(extract?'confirmSources':'createSource')) throw Error('denied');
      if (!Array.isArray(input.items)||!input.items.length||input.items.length>(extract?20:100)) throw Error('input');
      const items=input.items.map(({id,revision})=>{
        if(!uuid.test(id)||!Number.isSafeInteger(revision)||revision<1) throw Error('input');
        return {id,revision};
      });
      return api('/sources/manual/'+input.op,'POST',extract?{items,allow_duplicate:input.allow_duplicate===true}:{items});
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
      const all=await api('/designs'+(input.state?'?state='+encodeURIComponent(input.state):''));
      // 素材库、裂变和新建组合共用此入口。微调另存只补回原稿引用的生产版本。
      const designs=all.filter(d=>!(productionPair(d)||productionParts(d))||d.version_id===input.draftVersion);
      for (const design of designs) for (const face of design.faces) {
        registerAsset?.(face.art_asset_id,face.art_asset);
        delete face.download_url;
      }
      return designs;
    }
    if (action==='reviewDesign' && uuid.test(id) && allowed('confirmSources')) return api('/designs/'+id+'/review','POST',input.body);
    if (action==='updateDesign' && uuid.test(id) && allowed('confirmSources')) return api('/designs/'+id,'PATCH',input.body);
    if (action==='deleteDesign' && uuid.test(id) && allowed('confirmSources')) return api('/designs/'+id,'DELETE');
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
      const plan=input.plan;
      if(plan){
        if(input.manual!==true || input.printOnly || !['upload','extract','variation'].includes(plan.mode)) throw Error('input');
        if(plan.mode!=='upload'&&!allowed('confirmSources')) throw Error('denied');
        if(plan.mode==='variation'&&(!Number.isInteger(plan.variations)||plan.variations<5||plan.variations>10))throw Error('input');
      }
      if(input.printOnly && !allowed('confirmSources')) throw Error('denied');
      const files=action==='drop'?input.files:await dialogs.multiple();
      if (signal.aborted || !files?.length) return null;
      const imports=jobs.filter(j=>j.kind!=='download'&&j.kind!=='compose');
      if (files.length>100 || files.length+imports.filter(j=>!['ready','duplicate'].includes(j.state)).length>200) return 'limit';
      for (let n=imports.length+files.length;n>200;n--) jobs.splice(jobs.findIndex(j=>['ready','duplicate'].includes(j.state)),1);
      const group=randomUUID();
      if(input.printOnly||input.manual)printGroup=group;
      for (const file of files) {
        const valid=path.isAbsolute(file)&&/\.(png|jpe?g)$/i.test(file);
        jobs.push({key:randomUUID(),group,kind:'upload',manual:input.manual===true,plan,printOnly:input.printOnly===true,name:path.basename(file),path:file,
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
        if (job.generationIds?.length) {
          for (const generationId of job.generationIds) {
            try { await api('/generations/'+generationId+'/cancel','POST',{}); } catch {}
          }
        }
      }
      if (action==='retry' && job.extractInput && ['failed','cancelled'].includes(job.state)) {
        void extract(job.extractInput);
        return null;
      }
      if (action==='retry' && ['failed','cancelled'].includes(job.state)) {
        if(job.manual&&job.plan&&job.plan.mode!=='upload'&&!allowed('confirmSources'))throw Error('denied');
        requeue(job);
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
