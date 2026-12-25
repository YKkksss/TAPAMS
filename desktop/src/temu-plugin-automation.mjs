import {productIdentity} from './temu-front-browser.mjs';

const now=()=>new Date().toISOString();
const copy=value=>structuredClone(value);
const terminal=new Set(['completed','paused','waiting-verification','waiting-plugin','waiting-login','waiting-network','failed','stopped']);

// 只编排浏览器动作；公共采集箱回收由后端 API 在浏览器任务完成后处理。
export async function runTemuPluginCollection({front,browserConfig,keyword,limit,stopRequested=()=>false,onProgress=()=>{},captchaPreflight=()=>({allowed:false,message:'验证码需要人工处理。'})}){
  if(!front||typeof front.search!=='function'||typeof front.collect!=='function')throw new Error('Temu 浏览器执行器不可用。');
  const requested=Number(limit);
  if(!Number.isInteger(requested)||requested<1||requested>30)throw new Error('自动采集数量必须是 1—30。');
  const tabs={},ownedTabs={},rows=[],seen=new Set();
  const job={state:'running',keyword,limit:requested,total:0,submitted:0,skipped:0,failed:0,rows,message:'正在读取 Temu 搜索结果。',startedAt:now()};
  const emit=(patch={})=>{Object.assign(job,patch,{updatedAt:now()});onProgress(copy(job));};
  const args={browserConfig,keyword,limit:requested,tabs,ownedTabs,isStopped:stopRequested,
    onTarget:(kind,targetId,metadata)=>{tabs[kind]=targetId;if(metadata?.owned)ownedTabs[targetId]={kind,owned:true,goodsId:metadata.goodsId,sourceUrl:metadata.sourceUrl};},
    onTargetClosed:(kind,targetId)=>{if(tabs[kind]===targetId)delete tabs[kind];delete ownedTabs[targetId];},
    captchaPreflight,
    beforeCaptcha:()=>{},
    beforeSubmit:()=>{}
  };
  const collectBatch=async candidates=>{
    for(const product of candidates){
      if(stopRequested()){emit({state:'stopped',message:'自动采集已停止，已保留浏览器页面和进度。'});return false;}
      const sourceUrl=String(product?.sourceUrl||'');
      const goodsId=productIdentity(sourceUrl);
      if(!goodsId||seen.has(goodsId))continue;
      seen.add(goodsId);job.total++;
      const row={goodsId,sourceUrl,title:String(product.title||goodsId).slice(0,500),status:'processing',startedAt:now()};
      rows.push(row);emit({message:`正在自动采集第 ${job.submitted+job.skipped+job.failed+1} 个商品：${row.title}`});
      let result;
      try{
        result=await front.collect({...args,...row});
      }catch(error){
        row.status='failed';row.error=String(error?.message||'浏览器采集失败').slice(0,700);job.failed++;emit({message:row.error});return false;
      }
      row.status=result.status;row.message=String(result.message||'').slice(0,700);row.receipt=result.receipt||null;row.finishedAt=now();
      if(result.status==='submitted')job.submitted++;
      else if(result.status==='skipped-duplicate')job.skipped++;
      else {job.failed++;emit({message:row.message||'采集未完成，任务已暂停。'});if(terminal.has(result.status)||result.status!=='ready'){emit({state:result.status==='waiting-verification'?'waiting-verification':'paused',message:row.message||'采集未完成，原页面已保留。'});return false;}}
      emit({message:result.status==='submitted'?'商品已提交到妙手插件，继续下一个商品。':'商品已判定为重复，已跳过并继续下一个商品。'});
      if(typeof front.returnToSearch==='function'&&['submitted','skipped-duplicate'].includes(result.status)){
        const returned=await front.returnToSearch({...args,...row,pluginReceipt:result.receipt,closeProduct:true});
        if(returned.status!=='ready'){emit({state:'paused',message:returned.message||'返回 Temu 搜索页失败，已保留页面。'});return false;}
      }
      if(job.submitted>=requested)break;
    }
    return true;
  };
  try{
    let remaining=requested;
    for(let round=0;round<4&&remaining>0;round++){
      if(stopRequested()){emit({state:'stopped',message:'自动采集已停止，已保留浏览器页面和进度。'});return copy(job);}
      const found=await front.search({...args,limit:Math.max(remaining,1),excludeGoodsIds:[...seen],allowPartial:true});
      if(found.status!=='ready'){
        const state=found.status==='waiting-verification'?'waiting-verification':found.status==='waiting-login'?'waiting-login':found.status==='waiting-network'?'waiting-network':'paused';
        emit({state,message:found.message||'Temu 搜索结果暂不可用，原页面已保留。'});return copy(job);
      }
      const products=Array.isArray(found.products)?found.products:[];
      if(!products.length){emit({state:'paused',message:'当前搜索页没有更多可采集商品。'});return copy(job);}
      if(!(await collectBatch(products)))return copy(job);
      remaining=requested-job.submitted;
    }
    if(job.submitted>=requested){emit({state:'completed',message:`自动采集完成，已提交 ${job.submitted} 个商品，跳过 ${job.skipped} 个重复商品。`,finishedAt:now()});}
    else emit({state:'paused',message:`已提交 ${job.submitted}/${requested} 个商品，搜索结果不足或存在未确认项目。`});
  }catch(error){emit({state:'failed',message:String(error?.message||'自动采集失败').slice(0,700),finishedAt:now()});}
  return copy(job);
}
