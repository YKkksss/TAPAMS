const path = require('node:path');

// 新旧入口共用窗口隔离策略，不在这里启动业务服务。
module.exports = function windowOptions(title) {
  return {
    width: 1440, height: 1000, minWidth: 1000, minHeight: 720,
    show: false, title, backgroundColor: '#f8fafc', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  };
};
