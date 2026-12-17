import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import electron from 'electron';

const run=promisify(execFile);

async function observeDesktop(){
  const {app,dialog}=require('electron');
  const fs=require('node:fs');
  const {setTimeout:delay}=require('node:timers/promises');
  const result={prompts:[],closed:false};
  const record=()=>fs.writeFileSync(process.env.TEST_M11_RESULT,JSON.stringify(result));
  const fail=error=>{result.error=error.message;record();app.exit(1);};
  dialog.showErrorBox=(title,message)=>fail(new Error(title+'：'+message));
  // 记录真实关窗处理传给原生消息框的消息，避免测试弹窗干扰桌面。
  dialog.showMessageBox=(owner,options)=>{
    result.prompts.push({owner:owner.id,message:options.message,buttons:options.buttons});
    record();
    return Promise.resolve({response:0,checkboxChecked:false});
  };

  const {ReferenceLibrary}=await import(process.env.TEST_M11_LIBRARY);
  const originalDownload=ReferenceLibrary.prototype.downloadProduct;
  const imageUrl='https://m.media-amazon.com/images/I/workbench-m11-fixture.png';
  let entered,release,downloads=0;
  const started=new Promise(resolve=>{entered=resolve;});
  const held=new Promise(resolve=>{release=resolve;});
  ReferenceLibrary.prototype.downloadProduct=function(id){
    this.download=async address=>{
      if(address!==imageUrl)throw new Error('非测试图片地址');
      downloads++;
      entered();
      await held;
      return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEt8AAAAASUVORK5CYII=','base64');
    };
    return originalDownload.call(this,id);
  };

  app.once('browser-window-created',(_event,window)=>{
    window.show=()=>{};
    window.focus=()=>{};
    window.on('closed',()=>{result.closed=true;record();});
    window.webContents.once('did-finish-load',()=>setImmediate(()=>check(window).catch(fail)));
  });

  async function check(window){
    const base=new URL(window.webContents.getURL()).origin;
    const api=async (route,body)=>{
      const res=await fetch(base+'/api/'+route,body===undefined?{}:{
        method:'POST',headers:{'content-type':'application/json','x-workbench-token':token},body:JSON.stringify(body)
      });
      const value=await res.json();
      if(!res.ok)throw new Error(value.error);
      return value;
    };
    const {token}=await api('session');
    if(process.env.TEST_M11_REOPEN==='true'){
      const status=await api('status'),[job]=await api('research/jobs'),[product]=await api('research/products');
      result.reopened={busy:status.busy,job:job.status,downloaded:product.downloaded,downloads};
      record();
      window.close();
      return;
    }
    await api('research/import',{products:[{title:'M11 模拟商品',url:'https://www.amazon.com/dp/B000000001',brand:'Fixture',images:[imageUrl]}]});
    const [product]=await api('research/products');
    await api('research/jobs',{kind:'download',requestId:'m11-download',productIds:[product.id]});
    await started;
    const status=await api('status'),[job]=await api('research/jobs');
    result.during={windowId:window.id,busy:status.busy,active:status.active,queued:status.queued,job:job.status};
    record();

    window.close();
    if(!result.prompts.length)return;
    result.retained=!window.isDestroyed()&&(await api('research/jobs'))[0].status==='running';
    release();
    for(let i=0;i<100;i++){
      const [job]=await api('research/jobs');
      if(job.status==='completed'){
        const status=await api('status'),[product]=await api('research/products');
        result.after={busy:status.busy,job:job.status,downloaded:product.downloaded,downloads};
        break;
      }
      await delay(100);
    }
    record();
    window.close();
  }

  require(process.env.TEST_M11_MAIN);
}

test('M11：仅参考库下载时关窗提示并保留任务，下载完成后可关闭',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'m11-desktop-research-'));
  t.after(async()=>{
    assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:10});
    assert.equal(fs.existsSync(directory),false);
  });
  const entry=path.join(directory,'observe.cjs'),resultPath=path.join(directory,'outcome.json');
  fs.writeFileSync(entry,'('+observeDesktop.toString()+')().catch(error=>{console.error(error);process.exit(1);});');
  const env={...process.env,WORKBENCH_DESKTOP_DATA:path.join(directory,'data'),WORKBENCH_DESKTOP_TEST:'true',
    TEST_M11_RESULT:resultPath,TEST_M11_MAIN:fileURLToPath(new URL('../desktop/main.cjs',import.meta.url)),
    TEST_M11_LIBRARY:new URL('../src/reference-library.mjs',import.meta.url).href};
  delete env.ELECTRON_RUN_AS_NODE;
  async function observe(variables=env){
    await run(electron,[entry,'--disable-gpu'],{env:variables,cwd:os.tmpdir(),windowsHide:true,timeout:30000});
    return JSON.parse(fs.readFileSync(resultPath,'utf8'));
  }
  const actual=await observe();
  assert.ok(actual.during.windowId);
  assert.deepEqual(actual.during,{windowId:actual.during.windowId,busy:true,active:0,queued:0,job:'running'});
  assert.deepEqual(actual.prompts,[{owner:actual.during.windowId,message:'任务还在运行',buttons:['继续查看']}]);
  assert.equal(actual.retained,true);
  assert.deepEqual(actual.after,{busy:false,job:'completed',downloaded:1,downloads:1});
  assert.equal(actual.closed,true);
  const reopened=await observe({...env,TEST_M11_REOPEN:'true'});
  assert.deepEqual(reopened.reopened,{busy:false,job:'completed',downloaded:1,downloads:0});
  assert.deepEqual(reopened.prompts,[]);
  assert.equal(reopened.closed,true);
});
