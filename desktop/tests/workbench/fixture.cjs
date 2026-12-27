const {app,dialog} = require('electron');
const pathOf = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const source = pathOf.join(process.env.P04_TEST_ROOT,'fixture.png');
const saved = pathOf.join(process.env.P04_TEST_ROOT,'download.png');
const batch = randomUUID(), asset = randomUUID();
const style = randomUUID(), template = randomUUID(), base = 'a2eaf59e-7678-41b1-9d5e-1a05de172381';
function baseMetadata() {
  const data=require('node:fs').readFileSync(source);
  return {id:base,kind:'template',state:'ready',width_px:640,height_px:480,
    mime_type:'image/png',size_bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
}
let previewAttempts = 0;
dialog.showOpenDialog = async (_win,options) => ({filePaths:[options.properties.includes('openDirectory')?process.env.P04_TEST_ROOT:source]});
dialog.showSaveDialog = async () => ({filePath:saved});
let metadata, bytes;
const prints=['100000','00009'].map((print_code,index)=>({
  version_id:randomUUID(),print_code,review_decision:'approve',state:'approved',face_mode:index?'front':'pair',
  created_at:'2026-12-20T08:00:00Z',faces:(index?['front']:['back','front']).map(side=>({
    id:randomUUID(),side,art_asset_id:randomUUID()
  }))
}));
const art=new Map(prints.flatMap(item=>item.faces.map(face=>[face.art_asset_id,face.side])));
if (process.env.TEST_PRODUCTION_PAIR) {
  const [native,front]=prints;
  Object.assign(native,{label:'正面 00009 · 背面 00010',origin:'generated'});
  Object.assign(front,{label:'单面',origin:'uploaded'});
  const back={...front,version_id:randomUUID(),face_mode:'back',print_code:'00010',faces:[native.faces[0]]};
  prints.push(back,{...native,version_id:randomUUID(),label:'生产用组合',print_code:'00011',
    faces:[front,back].map(d=>({...d.faces[0],quality:{paired_from_version_id:d.version_id,paired_from_print_code:d.print_code}}))});
}
const artBytes=side=>require('node:fs').readFileSync(pathOf.join(process.env.P04_TEST_ROOT,side+'.png'));
const uploadedSource={id:randomUUID(),revision:1,category:'print'}
if (process.env.TEST_PRINT_UPLOAD) prints.length=0
if (process.env.TEST_PRINT_LAYOUT) {
  Object.assign(prints[0],{label:'山脉 · 正背双面',origin:'extracted'})
  Object.assign(prints[1],{label:'落日.png',origin:'uploaded'})
  const single={origin:'uploaded',created_at:prints[0].created_at,face_mode:'front',faces:prints[1].faces}
  prints.unshift({...single,version_id:randomUUID(),state:'candidate',label:'待审图案.png'})
  prints.push({...single,version_id:randomUUID(),state:'rejected',review_reason:'图案边缘裁切',label:'几何图案.png'})
}
let studioJob
app.setPath('appData', process.env.P04_TEST_ROOT);
const account = {organization_id:'org', member_id:'member', device_id:'device', display_name:'测试成员',
  role:'operator',permissions:['listBatches','devicePresence','assetUpload','assetComplete','assetRead','assetDownload','listSteps','listSources','createSource','listCatalog','confirmSources']};
global.fetch = async (url, options) => {
  if (process.env.P04_OFFLINE === '1') throw new Error('offline');
  if (new URL(url).origin === 'https://storage.invalid') {
    if (options.headers.Authorization || options.redirect !== 'error') throw Error('异常传输');
    const side=art.get(new URL(url).pathname.slice(1));
    if (side) return new Response(artBytes(side));
    if (new URL(url).pathname === '/preview') {
      if (!previewAttempts++) return new Response(null,{status:403});
      return new Response(require('node:fs').readFileSync(source));
    }
    if (options.method === 'PUT') {
      bytes = options.body;
      await new Promise(resolve=>setTimeout(resolve,450));
      return new Response(null);
    }
    return new Response(bytes);
  }
  const path = new URL(url).pathname;
  const body = JSON.parse(options.body || 'null');
  const expires_at = new Date(Date.now()+60000).toISOString();
  if (path === '/api/v1/assets/uploads') {
    if (body.kind!=='source') return new Response(null,{status:400});
    metadata = body;
    return Response.json({method:'PUT',asset_id:asset,upload_url:'https://storage.invalid/data',expires_at});
  }
  if (path === '/api/v1/assets/' + asset + '/complete') {
    return Response.json({...metadata,id:asset,state:'ready',width_px:32,height_px:32});
  }
  if (path === '/api/v1/assets/' + asset + '/download') {
    return Response.json({asset_id:asset,download_url:'https://storage.invalid/data',expires_at});
  }
  if (path === '/api/v1/batches/' + batch + '/steps') {
    return Response.json({items:[{id:randomUUID(),batch_id:batch,state:'failed',kind:'compose',progress:20,last_error:'模板缺失'}]});
  }
  if (path === '/api/v1/sessions') {
    return Response.json({account,access_token:'access-test',refresh_token:'refresh-test'});
  }
  if (path === '/api/v1/sessions/refresh' && body.refresh_token==='refresh-test') {
    return Response.json({account,access_token:'access-next',refresh_token:'refresh-next'});
  }
  if (!['Bearer access-test','Bearer access-next'].includes(options.headers.Authorization)) return new Response(null,{status:401});
  if (path === '/api/v1/sessions/current') return new Response(null,{status:204});
  if (path === '/api/v1/me') return Response.json(account);
  if (path === '/api/v1/compliance/policy') return Response.json({check_enabled:true,ip_enabled:false,ip_configured:false});
  if (path.startsWith('/api/v1/generations')) {
    if (path.endsWith('/adopt')) {
      if(!body.steps.includes(studioJob.steps[0].id))return new Response(null,{status:400})
      studioJob.steps[0].result.version_id=prints[0].version_id
      return Response.json({id:studioJob.id})
    }
    if(options.method==='POST'){
      if(body.model!=='simulation'||body.mode!=='trial'||body.count!==1||body.versions[0]!==prints[0].version_id)return new Response(null,{status:400})
      studioJob={id:randomUUID(),state:'succeeded',settings:body,created_at:new Date().toISOString(),
        steps:[{id:randomUUID(),state:'succeeded',input:{label:'正背配对',slot:1,faces:prints[0].faces},result:{elapsed_ms:100,faces:prints[0].faces}}]}
      return Response.json({id:studioJob.id})
    }
    return Response.json(path.endsWith('/generations')?[studioJob]:studioJob)
  }
  if (path === '/api/v1/designs') {
    for (const item of prints) for (const face of item.faces) {
      const data=artBytes(face.side);
      face.art_asset={id:face.art_asset_id,kind:'print_art',state:'ready',mime_type:'image/png',
        width_px:32,height_px:32,size_bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
    }
    return Response.json(prints);
  }
  if (process.env.TEST_PRINT_UPLOAD && path==='/api/v1/designs/'+prints[0]?.version_id+'/review') {
    if (body.decision!=='reject'||!body.reason?.trim()) return new Response(null,{status:400});
    Object.assign(prints[0],{state:'rejected',review_reason:body.reason});
    return Response.json({decision:'reject',reason:body.reason});
  }
  const assetID=path.split('/')[4];
  if (art.has(assetID) && path.endsWith('/download')) {
    return Response.json({asset_id:assetID,download_url:'https://storage.invalid/'+assetID,expires_at});
  }
  if (path === '/api/v1/styles') return Response.json([{id:style,style_code:'TEST01',name:'预览测试'}]);
  if (path === '/api/v1/publication-drafts' && (!options.method || options.method==='GET')) return Response.json([]);
  if (path === '/api/v1/styles/'+style+'/templates') return Response.json([{
    id:template,style_id:style,set_key:'test',name:'模板预览',template_version_id:randomUUID(),version_no:1,row_version:1,
    slots:[{slot_key:'main',kind:'main',base_asset_id:base,base_asset:process.env.CACHE_ONLY ? baseMetadata() : undefined,sort_no:0,regions:[
      {side:'front',placement:{x:0.1,y:0.1,width:0.8,height:0.8,rotation_deg:0}}
    ]}]
  }]);
  if (process.env.CACHE_ONLY && path.startsWith('/api/v1/assets/')) throw Error('本轮禁止逐图查询和下载');
  if (path === '/api/v1/assets/'+base) return Response.json(baseMetadata());
  if (path === '/api/v1/assets/'+base+'/download') {
    return Response.json({asset_id:base,download_url:'https://storage.invalid/preview',expires_at});
  }
  if (path === '/api/v1/sources') return Response.json({items:[]});
  if (path === '/api/v1/sources/upload' && body.asset_id===asset && body.auto_category==='print') {
    return Response.json({item:uploadedSource,duplicate:false});
  }
  if (path === '/api/v1/sources/confirm' && body.items[0].id===uploadedSource.id && !body.generate) {
    prints.push({version_id:randomUUID(),label:'新印花',origin:'uploaded',state:'candidate',face_mode:'front',
      created_at:new Date().toISOString(),faces:[{id:randomUUID(),side:'front',art_asset_id:asset}]});
    return Response.json({changed:1});
  }
  if (path === '/api/v1/devices/current/heartbeat') return Response.json({id:'device', state:'online', last_seen_at:'2026-12-20T08:00:00Z'});
  if (path === '/api/v1/batches') return Response.json({items:['extract','compose'].map((kind,i) => ({
    id:i ? batch : 'sample-0', kind, state:i ? 'failed' : 'succeeded', created_at:'2026-12-20T08:01:00Z',
    step_counts:{total:3, failed:i, succeeded:3-i, pending:0, uncertain:0, cancelled:0}
  }))});
  throw new Error('未知请求');
};
require('../../workbench/main.cjs');
