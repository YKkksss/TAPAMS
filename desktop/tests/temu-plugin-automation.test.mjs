import test from 'node:test';
import assert from 'node:assert/strict';
import {runTemuPluginCollection} from '../src/temu-plugin-automation.mjs';

const browserConfig={type:'chrome',key:'miaoshou-test',debugPort:9232};

test('妙手自动采集按搜索结果逐件提交并达到目标数量',async()=>{
  const events=[];
  const front={
    async search(){events.push('search');return {status:'ready',products:[
      {sourceUrl:'https://www.temu.com/a-g-601100000001.html',title:'A'},
      {sourceUrl:'https://www.temu.com/b-g-601100000002.html',title:'B'}
    ]};},
    async collect(args){events.push(`collect:${args.goodsId}`);args.beforeSubmit();return {status:'submitted',message:'采集成功',receipt:{status:'success',sourceUrl:args.sourceUrl,observedAt:new Date().toISOString()}};},
    async returnToSearch(){events.push('return');return {status:'ready'};}
  };
  const result=await runTemuPluginCollection({front,browserConfig,keyword:'短袖',limit:2});
  assert.equal(result.state,'completed');
  assert.equal(result.submitted,2);
  assert.deepEqual(events,['search','collect:601100000001','return','collect:601100000002','return']);
});

test('验证码或页面暂停时保留进度且不继续点击',async()=>{
  let collected=0;
  const front={
    async search(){return {status:'waiting-verification',message:'Temu 出现验证码'};},
    async collect(){collected++;return {status:'submitted'};}
  };
  const result=await runTemuPluginCollection({front,browserConfig,keyword:'卫衣',limit:1});
  assert.equal(result.state,'waiting-verification');
  assert.equal(collected,0);
  assert.match(result.message,/验证码/);
});
