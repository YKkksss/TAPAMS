import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {connect,connection,poll,workConnection} from '../workspace-support/auto-listing/scripts/lib/bit-cdp.mjs';
import {inspectChromeOwner} from '../workspace-support/auto-listing/scripts/lib/chrome-owner.mjs';

// 手动运行此项以验证已安装的 Chrome；日常测试无需打开真实窗口。
test('专用 Chrome 随任务冷启动、复用，关窗后再次工作沿用登录资料', {skip:process.platform!=='win32'}, async()=>{
  const listener=net.createServer();
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=listener.address().port;
  await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
  const tempRoot=await fs.realpath(os.tmpdir());
  const directory=await fs.mkdtemp(path.join(tempRoot,'workbench-chrome-job-'));
  const profile=path.join(directory,'专用 Chrome');
  const config={type:'chrome',connectionMode:'dedicated',debugPort:port,userDataDir:profile};

  async function closeOwnedBrowser(){
    if(await inspectChromeOwner(config)!=='owned')return;
    const browser=await connect((await connection(config)).ws);
    try {
      await browser.send('Browser.close').catch(error=>{if(error.message!=='CDP disconnected')throw error;});
    } finally {
      browser.close();
    }
    await poll(async()=>await inspectChromeOwner(config)==='closed',{label:'临时 Chrome 已退出'});
  }

  try {
    assert.equal(await inspectChromeOwner(config),'closed');
    await assert.rejects(connection(config));
    assert.equal(await inspectChromeOwner(config),'closed');
    await assert.rejects(fs.stat(profile),{code:'ENOENT'});

    const starts=await Promise.allSettled([workConnection(config),workConnection({...config})]);
    for(const result of starts)if(result.status==='rejected')throw result.reason;
    const first=starts[0].value;
    assert.equal(starts[1].value.ws,first.ws);
    assert.equal((await workConnection(config)).ws,first.ws);
    assert.equal((await first.targets()).filter(t=>t.type==='page'&&t.url==='about:blank').length,1);
    const wrongProfile={...config,userDataDir:path.join(directory,'其他配置')};
    await assert.rejects(workConnection(wrongProfile));
    await assert.rejects(fs.stat(wrongProfile.userDataDir),{code:'ENOENT'});

    // 仅为临时配置写入一个持久 Cookie，使用保留测试域名，无需访问任何网站。
    const cookie={name:'workbench_probe',value:'persisted',domain:'workbench.invalid',path:'/',expires:Math.floor(Date.now()/1000)+3600};
    const firstBrowser=await connect(first.ws);
    try { await firstBrowser.send('Storage.setCookies',{cookies:[cookie]}); }
    finally { firstBrowser.close(); }
    await closeOwnedBrowser();
    await assert.rejects(connection(config));
    const reopened=await workConnection(config);
    assert.notEqual(reopened.ws,first.ws);
    const secondBrowser=await connect(reopened.ws);
    try {
      const {cookies}=await secondBrowser.send('Storage.getCookies');
      assert.ok(cookies.some(c=>c.domain===cookie.domain&&c.name===cookie.name&&c.value===cookie.value));
    } finally { secondBrowser.close(); }
  } finally {
    await closeOwnedBrowser();
    assert.equal(path.dirname(await fs.realpath(directory)),tempRoot);
    await fs.rm(directory,{recursive:true,force:true,maxRetries:12,retryDelay:250});
    await assert.rejects(fs.stat(directory),{code:'ENOENT'});
  }
});
