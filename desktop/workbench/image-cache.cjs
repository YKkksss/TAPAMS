const fs = require('node:fs/promises');
const path = require('node:path');
const {cacheLocation} = require('./cache-location.cjs');
const {createHash,randomBytes,createCipheriv,createDecipheriv} = require('node:crypto');

const GiB = 1024 ** 3;
const sourceTTL = 7 * 86400000;
const hash = value => createHash('sha256').update(value).digest('hex');
const validLimit = n => Number.isInteger(n) && n >= 1 && n <= 50;

// 目录、文件名均由主进程生成，不接受页面路径、URL 或文件名。
function createImageCache({directory,origin,organization,safeStorage,signal,chooseDirectory}) {
  const scope = hash(JSON.stringify([origin,organization]));
  const location = directory && cacheLocation(directory,scope,signal);
  const entries = new Map();
  let used=0, limit=5, revision=0, key, initialized=false, unreadableKey=false;
  let tail=Promise.resolve();
  function serial(fn) {
    const result=tail.then(fn);
    tail=result.catch(()=>{});
    return result;
  }
  const file=name=>path.join(location.root(),name);
  async function write(name,data) {
    const tmp=file(name+'.tmp');
    try {
      await fs.writeFile(tmp,data,{mode:0o600,flag:'wx'});
      await fs.rename(tmp,file(name));
    } finally { await fs.rm(tmp,{force:true}); }
  }
  async function remove(name) {
    await fs.rm(file(name),{force:true});
    used-=entries.get(name).size;
    entries.delete(name);
  }
  async function trim() {
    const cutoff=Date.now()-sourceTTL;
    for (const [name,item] of entries) {
      if (name.startsWith('source-') && item.time<cutoff) await remove(name);
    }
    if (used<=limit*GiB) return;
    const priority=name=>Number(name.startsWith('template-'));
    const oldest=[...entries].sort(([a,x],[b,y])=>priority(a)-priority(b) || x.time-y.time);
    for (const [name] of oldest) {
      if (used<=limit*GiB) break;
      await remove(name);
    }
  }
  async function init() {
    if (initialized || !location) return;
    await location.load();
    const root=location.root();
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const files=await fs.readdir(root,{withFileTypes:true});
    used=0;
    entries.clear();
    for (const entry of files) {
      if (!entry.isFile()) continue;
      const name=entry.name;
      if (!/^(?:(?:template|source|art)-(?:raw|thumb)-[a-f0-9]{64}|limit|key)(?:\.tmp)?$/.test(name)) continue;
      if (name.endsWith('.tmp')) { await fs.rm(file(name),{force:true}); continue; }
      if (name==='limit') {
        const saved=Number(await fs.readFile(file(name),'utf8'));
        if (validLimit(saved)) limit=saved;
      } else if (name!=='key') {
        const stat=await fs.stat(file(name));
        entries.set(name,{size:stat.size,time:stat.mtimeMs});
        used+=stat.size;
      }
    }
    await trim();
    if (await safeStorage.isAsyncEncryptionAvailable() &&
        (process.platform!=='linux' || safeStorage.getSelectedStorageBackend()!=='basic_text')) {
      if (files.some(item=>item.name==='key')) {
        try {
          const {result}=await safeStorage.decryptStringAsync(await fs.readFile(file('key')));
          if (!/^[0-9a-f]{64}$/.test(result)) throw Error('invalid key');
          key=Buffer.from(result,'hex');
        } catch { unreadableKey=true; }
      } else {
        const fresh=randomBytes(32);
        await write('key',await safeStorage.encryptStringAsync(fresh.toString('hex')));
        key=fresh;
      }
    }
    initialized=true;
  }
  function nameFor(meta,variant) {
    const group=meta.kind==='template'?'template':meta.kind==='source'?'source':'art';
    return group+'-'+variant+'-'+hash([meta.id,meta.sha256,meta.size_bytes].join(':'));
  }
  async function read(name) {
    await init();
    const entry=entries.get(name);
    if (!entry || !key) return;
    if (name.startsWith('source-') && Date.now()-entry.time>sourceTTL) {
      await remove(name);
      return;
    }
    try {
      if (entry.size>64*1024*1024+28) throw Error('size');
      const blob=await fs.readFile(file(name));
      const cipher=createDecipheriv('aes-256-gcm',key,blob.subarray(0,12));
      cipher.setAAD(Buffer.from(scope+name));
      cipher.setAuthTag(blob.subarray(12,28));
      const data=Buffer.concat([cipher.update(blob.subarray(28)),cipher.final()]);
      entry.time=Date.now();
      await fs.utimes(file(name),new Date(entry.time),new Date(entry.time));
      return data;
    } catch { await remove(name); }
  }
  async function save(name,data,epoch) {
    await init();
    if (!key || epoch!==revision || signal.aborted || data.length+28>limit*GiB) return;
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(scope+name));
    const encrypted=Buffer.concat([cipher.update(data),cipher.final()]);
    const blob=Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
    await write(name,blob);
    used+=blob.length-(entries.get(name)?.size||0);
    entries.set(name,{size:blob.length,time:Date.now()});
    if (used>limit*GiB) await trim();
  }
  // 网络读取不占磁盘队列。清空之后，旧请求不能把刚删的缓存重新写回来。
  async function get(meta,variant,load,epoch=revision) {
    const name=nameFor(meta,variant);
    const data=await serial(()=>read(name)).catch(()=>undefined);
    signal.throwIfAborted();
    if (data && (variant!=='raw' || (data.length===meta.size_bytes && hash(data)===meta.sha256))) return data;
    const fresh=await load();
    signal.throwIfAborted();
    if (variant==='raw' && (fresh.length!==meta.size_bytes || hash(fresh)!==meta.sha256)) throw Error('integrity');
    await serial(()=>save(name,fresh,epoch)).catch(()=>{ /* 磁盘不可写仍能在线预览。 */ });
    return fresh;
  }
  async function manage(action,value) {
    const selected=action==='choose'?await chooseDirectory():null;
    if (action==='clear') revision++;
    return serial(async()=>{
      signal.throwIfAborted();
      try {
        if (initialized && location.custom() && !(await fs.lstat(location.root())).isDirectory()) throw Error('missing');
        await init();
      }
      catch (error) {
        if (!location?.custom()) throw error;
        if (action==='stats') return {available:false,unreachable:true,directory:location.path,custom:true,count:0,used:0,limit};
        if (action!=='resetUnavailable') throw error;
        await location.resetUnavailable();
        initialized=false;
        revision++;
        key=undefined;
        unreadableKey=false;
        limit=5;
        await init();
      }
      signal.throwIfAborted();
      let changes={};
      if (action==='clear') {
        for (const name of entries.keys()) await remove(name);
        if (unreadableKey) {
          await fs.rm(file('key'),{force:true});
          initialized=false;
          unreadableKey=false;
          await init();
        }
      } else if (action==='limit') {
        if (!validLimit(value)) throw Error('limit');
        await write('limit',String(value));
        limit=value;
      } else if (action==='choose'||action==='reset'||action==='resetUnavailable') {
        if (selected || (action!=='choose' && location.custom())) changes=await location.move(selected);
      } else if (action!=='stats') throw Error('action');
      await trim();
      return {used,limit,count:entries.size,available:!!key,directory:location?.path,custom:!!location?.custom(),...changes};
    });
  }
  return {get,manage,get revision(){return revision;}};
}

module.exports={createImageCache};
