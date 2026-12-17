import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import electron from 'electron';
import {merchantFixture} from './merchant-fixture.mjs';

const main=fileURLToPath(new URL('../desktop/main.cjs',import.meta.url));
const run=promisify(execFile);
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));

async function openDesktop(fixture){
  const entry=path.join(fixture.dir,'observe-desktop.cjs');
  const result=path.join(fixture.dir,'desktop-outcome.json');
  fs.rmSync(result,{force:true});
  // 仅把窗口和错误框的实际结果写给测试进程，启动走真实主入口。
  fs.writeFileSync(entry,`
    const {app,dialog}=require('electron');
    const fs=require('node:fs');
    const record=value=>fs.writeFileSync(process.env.TEST_OUTCOME,JSON.stringify(value));
    dialog.showErrorBox=(title,message)=>record({title,message});
    app.on('browser-window-created',(_event,win)=>{
      win.show=()=>{record({url:win.webContents.getURL()});setImmediate(()=>app.quit());};
    });
    require(process.env.TEST_DESKTOP_MAIN);
  `);
  const data=fixture.app.store.directory;
  const env={...process.env,WORKBENCH_DESKTOP_DATA:data,WORKBENCH_DESKTOP_PRIMARY:'true',WORKBENCH_DESKTOP_TEST:'false',
    WORKBENCH_DESKTOP_PORT:new URL(fixture.base).port,TEST_OUTCOME:result,TEST_DESKTOP_MAIN:main};
  delete env.ELECTRON_RUN_AS_NODE;
  await run(electron,[entry,'--user-data-dir='+data,'--disable-gpu'],{env,cwd:fixture.dir,windowsHide:true,timeout:30000});
  return readJson(result);
}

test('H06 桌面复用或启动失败时，正在运行的后台独占任务恢复',async t=>{
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  const fixture=await merchantFixture({
    provider:async()=>{await held;return fs.readFileSync(path.join(fixture.input,'CANVAS-A','01.png'));},
    erpAdapter:{publishDraft:async({onProgress})=>{onProgress('publishing');await held;return {publicationStatus:'submitted'};}}
  });
  const {app}=fixture;
  t.after(async()=>{
    release();
    try{
      await fixture.wait('/api/status',status=>!status.busy);
    }finally{
      await fixture.close();
      assert.equal(fs.existsSync(fixture.dir),false);
    }
  });
  const taskId='h06-image';
  await fixture.api('/api/generate',{prompt:'展示商品',firebase_tasks:[{taskId,slot:0}]});
  const preview=await app.erp.makePreview({label:'H06',source:{kind:'generated'},
    rows:[{rowId:'row',productCode:'CANVAS-A',title:'Canvas Art',englishTitle:'Canvas Art'}],
    folders:[{name:'CANVAS-A',files:[path.join(fixture.input,'CANVAS-A','01.png')]}]});
  const batch=app.erp.prepare({previewId:preview.id,storeKey:fixture.stores[0].key,executionMode:'publish',
    rows:[{...preview.rows[0],imageIds:preview.folders[0].images.map(image=>image.id)}]});
  app.erp.start(batch.id);
  await fixture.wait('/api/temu/erp/batches/'+batch.id,value=>value.rows[0].status==='publishing');
  const key='hyrule_tasks/'+taskId;
  const states=(task,erp)=>({image:task.status,batch:erp.status,row:erp.rows[0].status});
  const running={image:'running',batch:'running',row:'publishing'};
  function assertRunning(){
    assert.deepEqual(states(app.store.state.tasks[key],app.erp.get(batch.id)),running,'原后台内存中的任务状态');
    const savedErp=readJson(path.join(app.store.directory,'erp','state.json'));
    assert.deepEqual(states(readJson(app.store.file).tasks[key],savedErp.batches[batch.id]),running,'磁盘上的任务状态');
  }
  assertRunning();
  await t.test('及时响应时复用原后台',async()=>{
    assert.deepEqual(await openDesktop(fixture),{url:fixture.base+'/cockpit.html'});
    assertRunning();
  });
  await t.test('状态响应延迟 1950 毫秒，第二进程启动失败',async()=>{
    const [handle]=app.server.listeners('request');
    let delayed=0;
    app.server.removeListener('request',handle);
    const slow=async(req,res)=>{
      if(req.url==='/api/status'){delayed++;await delay(1950);}
      if(!res.destroyed)handle(req,res);
    };
    app.server.on('request',slow);
    try{
      const outcome=await openDesktop(fixture);
      assert.equal(outcome.title,'工作台启动失败');
      assert.match(outcome.message,/端口.*占用/);
      assert.ok(delayed>0);
      assertRunning();
    }finally{app.server.removeListener('request',slow);app.server.on('request',handle);}
  });
});
