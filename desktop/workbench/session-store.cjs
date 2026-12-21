const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

// 只在主进程使用，密文绑定当前服务地址和安装标识。
function sessionStore({directory, origin, deviceKey, safeStorage}) {
  const file = path.join(directory,'workbench-session.bin');
  let revision = 0;
  function clear() {
    revision++;
    fs.rmSync(file,{force:true});
  }
  async function available() {
    return await safeStorage.isAsyncEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
  }
  async function read() {
    if (!fs.existsSync(file)) return null;
    try {
      if (!await available()) throw Error('unavailable');
      const {result} = await safeStorage.decryptStringAsync(fs.readFileSync(file));
      const value = JSON.parse(result);
      if (value.origin === origin && value.device === deviceKey() &&
          typeof value.refresh === 'string' && value.refresh.length && value.identity) return value;
    } catch { /* 无法解密或内容损坏时不能继续使用旧凭据。 */ }
    clear();
    return null;
  }
  async function save(refresh,user) {
    const expected = ++revision;
    if (!await available()) throw Error('unavailable');
    const {organization_id,member_id,device_id} = user;
    const data = await safeStorage.encryptStringAsync(JSON.stringify({
      origin, device:deviceKey(), refresh, identity:{organization_id,member_id,device_id}
    }));
    // 退出登录后，延迟完成的加密操作不能再次保存旧会话。
    if (revision !== expected) return;
    const temp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(temp,data,{flag:'wx',mode:0o600});
      fs.renameSync(temp,file);
    } finally { fs.rmSync(temp,{force:true}); }
  }
  return {read,save,clear};
}
module.exports = {sessionStore};
