import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPrintExtractor} from './index.ts';

test('本机执行器从内存接收图片，隔离损坏来源并禁止覆盖已有结果', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'p08-interface-'));
  try {
    const src = await readFile(process.env.P08_IMAGE);
    const run = createPrintExtractor({python:process.env.P08_PYTHON, models:process.env.P08_MODELS});
    const output = join(temp, 'out');
    const job = {face_mode:'front', items:[
      {asset_id:'sample',bytes:src},
      {asset_id:'bad',bytes:Buffer.from('bad')},
    ]};
    const report=await run(job,output);
    assert.equal(report.excluded[0].reason,'decode_error');
    assert.equal(report.groups[0].selected[0],'01-front');
    const result=await readFile(join(output,'01-front','print.png'));
    assert.equal(result.toString('hex',0,8),'89504e470d0a1a0a');
    await assert.rejects(run(job,output),/FileExistsError/);
    await assert.rejects(run(job,join(temp,'new'),AbortSignal.abort()),{name:'AbortError'});
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
});
