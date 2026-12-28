const {contextBridge, ipcRenderer, webUtils} = require('electron');
contextBridge.exposeInMainWorld('pod', {
  connect: () => ipcRenderer.invoke('pod:connect'),
  rememberedUsername: () => ipcRenderer.invoke('pod:rememberedUsername'),
  saveRememberedUsername: (remember, username) => ipcRenderer.invoke('pod:saveRememberedUsername',{remember,username}),
  login: data => ipcRenderer.invoke('pod:login',data),
  register: data => ipcRenderer.invoke('pod:register',data),
  file: action => ipcRenderer.invoke('pod:file',action),
  source: (action,params) => {
    if (!['choose','list','manual','picture','detail','correct','confirm','extract','designs','copyCode','downloadPrints','reviewDesign','updateDesign','deleteDesign','retryDesign','policy','savePolicy','cancel','retry','clear','studio','composition'].includes(action)) throw Error('操作无效');
    return ipcRenderer.invoke('pod:source',{...params,action});
  },
  drop: (files,manual=false,plan) => ipcRenderer.invoke('pod:source',{action:'drop',manual,plan,files:files.map(file=>webUtils.getPathForFile(file))}),
  steps: id => ipcRenderer.invoke('pod:steps',id),
  assetPreview: id => ipcRenderer.invoke('pod:assetPreview',id),
  canvasPreview: id => ipcRenderer.invoke('pod:assetPreview',{canvas:id}),
  assetOriginal: id => ipcRenderer.invoke('pod:assetPreview',{original:id}),
  sourceImageAsset: (source,itemId,index) => ipcRenderer.invoke('pod:sourceImageAsset',{source,itemId,index}),
  imageCache: (action,limit) => ipcRenderer.invoke('pod:imageCache',{action,limit}),
  subscribe(callback) {
    const receiver = (_event, message) => callback(message);
    ipcRenderer.on('pod:update',receiver);
    return () => ipcRenderer.removeListener('pod:update',receiver);
  },
  logout: () => ipcRenderer.invoke('pod:logout'),
  batches: () => ipcRenderer.invoke('pod:batches'),
  integrations: () => ipcRenderer.invoke('pod:integrations'),
  creativePrompts: () => ipcRenderer.invoke('pod:creativePrompts'),
  saveCreativePrompts: prompts => ipcRenderer.invoke('pod:saveCreativePrompts',prompts),
  collectionSettings: () => ipcRenderer.invoke('pod:collectionSettings'),
  saveCollectionSettings: settings => ipcRenderer.invoke('pod:saveCollectionSettings',settings),
  echotik: (action, params) => ipcRenderer.invoke('pod:echotik', {action, params}),
  temu: (action, params) => ipcRenderer.invoke('pod:temu', {action, params}),
  saveIntegration: (provider, fields) => ipcRenderer.invoke('pod:saveIntegration',{provider,fields}),
  deleteIntegration: provider => ipcRenderer.invoke('pod:deleteIntegration',provider),
  generalAI: params => ipcRenderer.invoke('pod:generalAI',params),
  catalog: (action, params) => ipcRenderer.invoke('pod:catalog',{action,params}),
  catalogFile: (file, params) => {
    const path = file ? webUtils.getPathForFile(file) : '';
    return ipcRenderer.invoke('pod:catalogFile',{path,params});
  }
  ,shops: (action, params) => ipcRenderer.invoke('pod:shops',{action,params})
  ,miaoshouCategoryMetadata: (params) => ipcRenderer.invoke('pod:miaoshouCategoryMetadata',params)
  ,miaoshouCategoryTree: (params) => ipcRenderer.invoke('pod:miaoshouCategoryTree',params)
  ,miaoshouTkWarehouses: (params) => ipcRenderer.invoke('pod:miaoshouTkWarehouses',params)
  ,miaoshouTkBrands: (params) => ipcRenderer.invoke('pod:miaoshouTkBrands',params)
  ,miaoshouTkManufacturers: (params) => ipcRenderer.invoke('pod:miaoshouTkManufacturers',params)
  ,miaoshouTkResponsiblePersons: (params) => ipcRenderer.invoke('pod:miaoshouTkResponsiblePersons',params)
  ,miaoshouTkPriceTemplates: (params) => ipcRenderer.invoke('pod:miaoshouTkPriceTemplates',params)
  ,miaoshouTkSiteDefaults: params => ipcRenderer.invoke('pod:miaoshouTkSiteDefaults',params)
  ,miaoshouCollectBoxDetail: (params) => ipcRenderer.invoke('pod:miaoshouCollectBoxDetail',params)
  ,miaoshouBrowser: (action, params = {}) => ipcRenderer.invoke('pod:miaoshouBrowser',{action,...params})
  ,publications: (action, params) => ipcRenderer.invoke('pod:publications',{action,...params})
  ,taskControl: (op, params) => ipcRenderer.invoke('pod:taskControl',{op,...params})
});
