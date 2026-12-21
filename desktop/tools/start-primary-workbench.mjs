import path from 'node:path';
import {startWorkbench,root} from '../src/server.mjs';

const port=4196;
try {
  await startWorkbench(port,{dataDirectory:path.resolve(root,'../desktop-preview-data'),configuration:{WORKBENCH_FRESH:'true',WORKBENCH_ADAPTER_ROOT:path.resolve(root,'workspace-support/auto-listing/scripts')}});
} catch (error) {
  if(error.code==='EADDRINUSE')throw new Error('工作台端口 4196 已被占用，本次启动未打开工作台数据。',{cause:error});
  throw error;
}
console.log('Crossborder workspace: http://127.0.0.1:4196/cockpit.html');
