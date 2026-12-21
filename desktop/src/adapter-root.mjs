import {fileURLToPath} from 'node:url';

// 仅作为源码运行时的默认值，打包应用由主进程指定 resources/erp-scripts。
export const adapterRoot = fileURLToPath(new URL('../workspace-support/auto-listing/scripts', import.meta.url));
