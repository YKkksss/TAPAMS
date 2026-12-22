const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {createReadStream} = require('node:fs');

const managed = /^(?:(?:template|source|art)-(?:raw|thumb)-[a-f0-9]{64}|limit|key)$/;
const same = (a,b) => path.relative(a,b)==='';
const nested = (parent,child) => {
  const relative=path.relative(parent,child);
  return !path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep);
};
async function digest(filename) {
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
async function existing(filename) {
  try { return await fs.lstat(filename); }
  catch (err) { if (err.code!=='ENOENT') throw err; }
}

// 配置跟随本机用户和当前公司，不把登录目录、会话或其他公司的缓存搬走。
function cacheLocation(directory,scope,signal) {
  const config=path.join(directory,'cache-location-'+scope+'.json');
  const defaultDir=path.join(directory,'image-cache-v1');
  let base=defaultDir;
  const root=()=>path.join(base,scope);
  const custom=()=>!same(base,defaultDir);
  async function load() {
    base=defaultDir;
    if (await existing(config)) {
      const location=JSON.parse(await fs.readFile(config,'utf8'));
      if (typeof location.parent!=='string' || !path.isAbsolute(location.parent)) throw Error('location');
      base=path.join(location.parent,'TAPAMS-image-cache');
    }
    // 外接盘离线时不新建同名目录或替换原有密钥。
    if (custom() && !(await existing(root()))?.isDirectory()) throw Error('missing');
  }
  async function resetUnavailable() {
    if (!custom()) throw Error('location');
    await fs.mkdir(path.join(defaultDir,scope),{recursive:true,mode:0o700});
    await fs.unlink(config);
    base=defaultDir;
  }
  async function persist(parent) {
    if (!parent) return fs.unlink(config);
    const tmp=config+'.'+randomUUID()+'.tmp';
    try {
      await fs.writeFile(tmp,JSON.stringify({parent}),{flag:'wx',mode:0o600});
      await fs.rename(tmp,config);
    } finally { await fs.rm(tmp,{force:true}).catch(()=>{}); }
  }
  async function move(selected) {
    const old=root();
    const source=await fs.realpath(old);
    if (!(await fs.lstat(old)).isDirectory()) throw Error('unsafe');
    const parent=selected && await fs.realpath(selected);
    const next=parent?path.join(parent,'TAPAMS-image-cache'):defaultDir;
    if (same(next,base) || (parent && same(parent,base))) return {};
    if (parent && nested(source,parent)) throw Error('nested');
    await fs.mkdir(next,{recursive:true,mode:0o700});
    if (!(await fs.lstat(next)).isDirectory()) throw Error('unsafe');
    const target=path.join(await fs.realpath(next),scope);
    if (same(source,target)) return {};
    if (nested(source,target) || nested(target,source)) throw Error('nested');
    if (await existing(target)) throw Error('occupied');

    // 先在目标盘隔离复制，逐个校验密文和保留访问时间，再原子发布目录及配置。
    const staging=await fs.mkdtemp(path.join(next,'.moving-'));
    const copied=[];
    let published=false;
    try {
      for (const item of await fs.readdir(source,{withFileTypes:true})) {
        signal.throwIfAborted();
        if (!managed.test(item.name)) continue;
        if (!item.isFile()) throw Error('unsafe');
        const from=path.join(source,item.name), to=path.join(staging,item.name);
        const stat=await fs.stat(from);
        await fs.copyFile(from,to,fs.constants.COPYFILE_EXCL);
        copied.push(item.name);
        if (await digest(from)!==await digest(to)) throw Error('verify');
        await fs.utimes(to,stat.atime,stat.mtime);
      }
      signal.throwIfAborted();
      await fs.rename(staging,target);
      published=true;
      await persist(parent);
    } catch (err) {
      const dir=published?target:staging;
      for (const name of copied) await fs.unlink(path.join(dir,name)).catch(()=>{});
      await fs.rmdir(dir).catch(()=>{});
      throw err;
    }
    base=next;
    // 切换后旧副本清理失败不能反向覆盖新缓存。绝不递归删除用户目录。
    let leftovers=false;
    for (const name of copied) {
      try { await fs.unlink(path.join(source,name)); }
      catch { leftovers=true; }
    }
    await fs.rmdir(source).catch(()=>{});
    return {moved:true,leftovers};
  }
  return {load,move,resetUnavailable,root,custom,get path(){return base;}};
}

module.exports={cacheLocation};
