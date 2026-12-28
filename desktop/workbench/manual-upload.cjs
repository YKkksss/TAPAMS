const {setTimeout:wait}=require('node:timers/promises');

const retryDelays=[1000,2000,4000];
const faults={
  ECONNRESET:'连接中断', EPIPE:'连接中断', UND_ERR_SOCKET:'连接中断',
  ETIMEDOUT:'网络连接超时', UND_ERR_CONNECT_TIMEOUT:'连接超时',
  UND_ERR_HEADERS_TIMEOUT:'等待响应超时', UND_ERR_BODY_TIMEOUT:'数据传输超时',
  ENOTFOUND:'域名解析失败', EAI_AGAIN:'域名解析暂时失败',
  ENETUNREACH:'网络不可达', EHOSTUNREACH:'服务器不可达'
};

// 只显示固定文案和状态码，不把带签名的上传链接或本地文件路径传给界面。
function networkFault(error){
  const code=error.cause?.code||error.code;
  if(error.status){
    if(error.status===429)return {text:'请求过于频繁，请稍后重试'};
    if([408,500,502,503,504].includes(error.status))return {text:'服务暂时不可用（HTTP '+error.status+'）',retry:true};
    if(error.message==='transfer')return {text:'对象存储拒绝上传（HTTP '+error.status+'）'};
    return;
  }
  if(code==='ECONNREFUSED')return {text:'连接被拒绝，请稍后重试'};
  if(error.name==='TimeoutError')return {text:'请求超时',retry:true};
  if(Object.hasOwn(faults,code))return {text:faults[code],retry:true};
  if(error.message==='fetch failed'){
    if(code)return {text:'连接失败，请检查网络或代理设置'};
    return {text:'网络请求失败，请检查连接',retry:true};
  }
  if(error.message==='offline')return {text:'无法连接服务',retry:true};
}

// 仅对自主上传进行限速。等待期间可取消，其他页面的上传不受此间隔影响。
function createManualUploader(){
  let nextStart=0;
  return async function run(job,transfer,signal,publish){
    job.retries=0;
    job.aiRequested=false;
    try{
      const gap=nextStart-performance.now();
      if(gap>0)await wait(Math.ceil(gap),undefined,{signal});
      for(;;){
        signal.throwIfAborted();
        job.phase='读取图片';
        job.manualNote=undefined;
        try{
          await transfer(signal);
          return;
        }catch(error){
          const fault=networkFault(error);
          // AI 登记可能已经生效，即使客户端没有收到回执也不能自动重发。
          if(signal.aborted||job.aiRequested||!fault?.retry||job.retries>=retryDelays.length)throw error;
          const delay=retryDelays[job.retries++];
          job.manualNote=job.phase+'遇到'+fault.text+'，'+delay/1000+' 秒后自动重试（'+job.retries+'/3）';
          publish();
          await wait(delay,undefined,{signal});
        }
      }
    }finally{
      job.manualNote=undefined;
      nextStart=performance.now()+1000;
    }
  };
}

function manualFailure(job,error,fallback){
  const fault=networkFault(error);
  const reason=fault?.text||({ENOENT:'找不到文件，请重新选择',EACCES:'无权读取该文件'})[error.code]||fallback;
  const retries=job.retries?'（已自动重试 '+job.retries+' 次）':'';
  if(job.aiRequested&&fault)return '原图已上传，抠图登记结果待核对 · '+reason+'，请先查看任务中心';
  return job.phase+'失败'+retries+' · '+reason;
}

module.exports={createManualUploader,manualFailure};
