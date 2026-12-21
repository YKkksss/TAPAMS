import path from 'node:path';
import {startWorkbench,root} from '../src/server.mjs';
const dataDirectory=path.resolve(root,'../preview-data');
const port=Number(process.env.WORKBENCH_PREVIEW_PORT||4195);
function reportError(error) {
  console.error(error.code==='EADDRINUSE'?'预览端口已被占用，未连接或修改其他工作台。':error.message);
  process.exitCode=1;
}
try {
  const app=await startWorkbench(port,{dataDirectory,configuration:{WORKBENCH_FRESH:'true',WORKBENCH_STYLE_PREVIEW:'true',WORKBENCH_ADAPTER_ROOT:path.resolve(root,'workspace-support/auto-listing/scripts')}});
  app.server.on('error',reportError);
  console.log('跨境工作台独立预览：http://127.0.0.1:'+app.server.address().port+'/products\n数据目录：'+dataDirectory+'\n未复制原工作台密钥，也未启动生成或上架任务。');
} catch (error) {
  reportError(error);
}
