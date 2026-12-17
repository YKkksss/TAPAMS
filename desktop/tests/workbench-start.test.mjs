import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {startWorkbench} from '../src/server.mjs';

const close=server=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));

async function availablePort(){
  const probe=net.createServer();
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));
  const {port}=probe.address();
  await close(probe);
  return port;
}

function fixture(t){
  const base=fs.realpathSync(os.tmpdir());
  const directory=fs.mkdtempSync(path.join(base,'workbench-start-'));
  const servers=[];
  t.after(async()=>{
    try{
      for(const server of servers)await close(server);
    }finally{
      assert.equal(path.dirname(fs.realpathSync(directory)),base);
      fs.rmSync(directory,{recursive:true,force:true,maxRetries:3});
      assert.equal(fs.existsSync(directory),false);
    }
  });
  return {directory,async start(port,dataDirectory){
    const app=await startWorkbench(port,{dataDirectory,configuration:{WORKBENCH_FRESH:'true'}});
    servers.push(app.server);
    return app;
  }};
}

test('两个后台同时启动时，只有取得端口的一方创建业务目录',async t=>{
  const f=fixture(t),port=await availablePort();
  const paths=['first','second'].map(name=>path.join(f.directory,name));
  const results=await Promise.allSettled(paths.map(directory=>f.start(port,directory)));
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  for(const [index,result] of results.entries()){
    if(result.status==='rejected'){
      assert.equal(result.reason.code,'EADDRINUSE');
      assert.equal(fs.existsSync(paths[index]),false);
    }else{
      assert.equal(result.value.server.address().port,port);
      assert.ok(fs.existsSync(path.join(paths[index],'workbench.json')));
    }
  }
  const response=await fetch('http://127.0.0.1:'+port+'/api/status');
  assert.equal(response.status,200);
  assert.equal((await response.json()).workbenchVersion,'merchant-1');
});

test('占用端口后初始化失败会释放端口，下一次启动可以成功',async t=>{
  const f=fixture(t),port=await availablePort();
  const stateFile=path.join(f.directory,'workbench.json');
  fs.writeFileSync(stateFile,'{');
  await assert.rejects(f.start(port,f.directory),SyntaxError);
  assert.equal(fs.readFileSync(stateFile,'utf8'),'{');
  fs.writeFileSync(stateFile,JSON.stringify({version:1,tasks:{},batches:{},feedback:[],drafts:[],charges:[]}));
  const app=await f.start(port,f.directory);
  assert.equal(app.server.address().port,port);
});

test('正常冷启动仍会把上次中断的生图、ERP 批次和发布行状态写回磁盘',async t=>{
  const f=fixture(t);
  const stateFile=path.join(f.directory,'workbench.json'),erpFile=path.join(f.directory,'erp','state.json');
  fs.writeFileSync(stateFile,JSON.stringify({version:1,tasks:{'hyrule_tasks/example':{status:'running'}},batches:{},feedback:[],drafts:[],charges:[]}));
  fs.mkdirSync(path.dirname(erpFile));
  fs.writeFileSync(erpFile,JSON.stringify({previews:{},batches:{example:{id:'example',status:'running',rows:[{status:'publishing',images:[]}]}}}));
  const app=await f.start(0,f.directory);
  const disk=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  const erpDisk=JSON.parse(fs.readFileSync(erpFile,'utf8'));
  for(const state of [app.store.state,disk])assert.equal(state.tasks['hyrule_tasks/example'].status,'failed');
  for(const batch of [app.erp.get('example'),erpDisk.batches.example]){
    assert.equal(batch.status,'interrupted');
    assert.equal(batch.rows[0].status,'publication-unknown');
  }
});
