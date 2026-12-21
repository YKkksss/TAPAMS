const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// 私钥仅通过系统密钥库加密落盘；交付人员只需将公钥登记到服务器。
function installation(directory, storage) {
  if (!storage.isEncryptionAvailable()) throw Error('本机密钥保护不可用');
  const file = path.join(directory,'workstation.key');
  let privateKey;
  if (fs.existsSync(file)) {
    privateKey = crypto.createPrivateKey(storage.decryptString(fs.readFileSync(file)));
  } else {
    privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
    const data = storage.encryptString(privateKey.export({format:'pem',type:'pkcs8'}));
    fs.writeFileSync(file,data,{flag:'wx',mode:0o600});
  }
  const key = crypto.createPublicKey(privateKey).export({format:'jwk'}).x;
  fs.writeFileSync(path.join(directory,'workstation.pub'),key,{mode:0o600});
  return version => {
    const nonce = crypto.randomUUID();
    const timestamp = String(Math.floor(Date.now()/1000));
    const data = Buffer.from(['tapams.station.v1',nonce,timestamp,version].join('\n'));
    return {nonce,timestamp,client_version:version,signature:crypto.sign(null,data,privateKey).toString('base64url')};
  };
}
module.exports = {installation};
