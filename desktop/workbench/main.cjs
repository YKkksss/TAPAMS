const {app, BrowserWindow, ipcMain, dialog, safeStorage, clipboard} = require('electron');
const {sessionStore} = require('./session-store.cjs');
const {accountPreference} = require('./account-preference.cjs');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const windowOptions = require('../desktop/window-options.cjs');
const {createSession} = require('./session.cjs');
const {createMiaoshouBrowser} = require('./miaoshou-browser.cjs');

if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), 'TAPAMS'));
}
// 仅标识同一台电脑上的任务执行器，不是登录凭据。
function deviceKey() {
  const file = path.join(app.getPath('userData'),'client-id');
  try { fs.writeFileSync(file,randomUUID(),{flag:'wx'}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return fs.readFileSync(file,'utf8');
}

async function start() {
  const origin = process.env.TAPAMS_API_ORIGIN || 'http://191.40.41.139:18080';
  const options = windowOptions('泰国服装 POD 工作台');
  options.webPreferences.preload = path.join(__dirname,'preload.cjs');
  options.backgroundColor = '#080e12';
  const win = new BrowserWindow(options);
  const entry = pathToFileURL(path.join(__dirname,'../renderer/dist/index.html')).href;
  const contents = win.webContents;
  const miaoshouBrowser = createMiaoshouBrowser({directory: app.getPath('userData')});
  const call = createSession({
    cacheOptions:{directory:app.getPath('userData'),origin,safeStorage},
    origin, version:require('../package.json').version, deviceKey,
    store:sessionStore({directory:app.getPath('userData'),origin,deviceKey,safeStorage}),
    accountStore:accountPreference({directory:app.getPath('userData'),origin}),
    // 服务端签发的图片 URL 直接指向雨云对象存储访问域名，避免经过应用服务器中转。
    storageOrigin:process.env.TAPAMS_STORAGE_ORIGIN || 'https://tapams-assets.cn-nb2.rains3.com',
    notify(message) {
      if (!contents.isDestroyed() && contents.getURL().split('#')[0] === entry) {
        contents.send('pod:update',message);
      }
    },
    dialogs:{
      async cacheDirectory() {
        const result=await dialog.showOpenDialog(win,{title:'选择图片缓存位置（将自动迁移已有缓存）',properties:['openDirectory','createDirectory']});
        return result.canceled ? null : result.filePaths[0];
      },
      async draftDirectory(){
        const result=await dialog.showOpenDialog(win,{title:'导出发布资料包',properties:['openDirectory','createDirectory']});
        return result.canceled?null:result.filePaths[0];
      },
      copyCode: code => clipboard.writeText(code),
      async printWorkbook() {
        const stamp=new Date().toISOString().replace(/\D/g,'').slice(0,14);
        const result=await dialog.showSaveDialog(win,{title:'导出印花数据',defaultPath:'印花数据-'+stamp+'.xlsx',
          filters:[{name:'Excel 工作簿',extensions:['xlsx']}]});
        return result.canceled ? null : result.filePath;
      },
      async printDirectory() {
        const result=await dialog.showOpenDialog(win,{title:'选择印花原图保存目录',properties:['openDirectory','createDirectory']});
        return result.canceled ? null : result.filePaths[0];
      },
      async multiple() {
        const result=await dialog.showOpenDialog(win,{title:'上传本地素材',properties:['openFile','multiSelections'],
          filters:[{name:'图片',extensions:['png','jpg','jpeg','webp','avif','gif','bmp','tif','tiff','svg','heic','heif']},{name:'所有文件',extensions:['*']}]});
        return result.canceled ? [] : result.filePaths;
      },
      async templateDirectory() {
        const result = await dialog.showOpenDialog(win, {
          title: '选择服装模板目录',
          properties: ['openDirectory']
        });
        return result.canceled ? null : result.filePaths[0];
      },
      async open() {
        const result = await dialog.showOpenDialog(win,{title:'上传素材',properties:['openFile'],
          filters:[{name:'图片',extensions:['png','jpg','jpeg','webp','avif','gif','bmp','tif','tiff','svg','heic','heif']},{name:'所有文件',extensions:['*']}]});
        return result.canceled ? null : result.filePaths[0];
      },
      async save(defaultPath) {
        const result = await dialog.showSaveDialog(win,{title:'下载素材',defaultPath});
        return result.canceled ? null : result.filePath;
      }
    }
  });
  win.once('closed',call.close);
  contents.setWindowOpenHandler(() => ({action:'deny'}));
  contents.on('will-navigate', event => event.preventDefault());
  contents.session.setPermissionRequestHandler((_wc,_permission,done) => done(false));
  for (const name of ['connect','rememberedUsername','saveRememberedUsername','login','register','logout','batches','file','steps','assetPreview','sourceImageAsset','imageCache','source','integrations','creativePrompts','saveCreativePrompts','collectionSettings','saveCollectionSettings','saveIntegration','deleteIntegration','generalAI','echotik','temu','catalog','catalogFile','shops','miaoshouCategoryMetadata','miaoshouCategoryTree',
    'miaoshouTkWarehouses','miaoshouTkBrands','miaoshouTkManufacturers','miaoshouTkResponsiblePersons','miaoshouTkPriceTemplates','miaoshouTkSiteDefaults','miaoshouCollectBoxDetail','publications','taskControl']) {
    ipcMain.handle('pod:' + name, (event, input) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame.url.split('#')[0] !== entry) return {ok:false,error:'denied'};
      return call(name, input);
    });
  }
  ipcMain.handle('pod:miaoshouBrowser', async (event, input) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url.split('#')[0] !== entry) return {ok:false,error:'denied'};
    try {
      return {ok:true,value:await miaoshouBrowser.run(input?.action, input)};
    } catch (error) {
      return {ok:false,error:typeof error?.message === 'string' ? error.message : '妙手浏览器操作失败。'};
    }
  });
  app.on('second-instance', () => { win.restore(); win.focus(); });
  await win.loadURL(entry);
  win.show();
}
if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch(() => {
  console.error('工作台启动失败，请检查构建结果和服务地址。');
  app.exit(1);
});
app.on('window-all-closed', () => app.quit());
