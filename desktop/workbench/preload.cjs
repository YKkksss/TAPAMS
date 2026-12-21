const {contextBridge, ipcRenderer, webUtils} = require('electron');
contextBridge.exposeInMainWorld('pod', {
  connect: () => ipcRenderer.invoke('pod:connect'),
  login: data => ipcRenderer.invoke('pod:login',data),
  register: data => ipcRenderer.invoke('pod:register',data),
  file: action => ipcRenderer.invoke('pod:file',action),
  source: (action,params) => {
    if (!['choose','list','picture','detail','correct','confirm','cancel','retry','clear'].includes(action)) throw Error('操作无效');
    return ipcRenderer.invoke('pod:source',{...params,action});
  },
  design: (action,params = {}) => {
    if (!['list','detail','picture','process','cancel'].includes(action)) throw Error('操作无效');
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error('参数无效');
    return ipcRenderer.invoke('pod:design',{...params,action});
  },
  drop: files => ipcRenderer.invoke('pod:source',{action:'drop',files:files.map(file=>webUtils.getPathForFile(file))}),
  steps: id => ipcRenderer.invoke('pod:steps',id),
  subscribe(callback) {
    const receiver = (_event, message) => callback(message);
    ipcRenderer.on('pod:update',receiver);
    return () => ipcRenderer.removeListener('pod:update',receiver);
  },
  logout: () => ipcRenderer.invoke('pod:logout'),
  batches: () => ipcRenderer.invoke('pod:batches')
});
