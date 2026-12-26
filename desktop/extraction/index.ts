/** 仅供受信任的本机执行器使用。上层按资产权限取得字节，任务不能指定程序或文件路径。 */
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';

type Side = 'front' | 'back';
type Rect = [number, number, number, number];
export type PrintSource = {
  asset_id: string;
  bytes: Uint8Array;
  group_key?: string;
  side?: Side | 'unknown';
  panels?: [Side, Side];
  kind?: 'photo' | 'artwork' | 'auto' | 'ignore';
  region?: Rect;
  body?: Rect;
  quad?: [number, number][];
  anchors?: Rect[];
  occluded?: boolean;
  distorted?: boolean;
};

export type PrintJob = {
  items: PrintSource[];
  face_mode?: Side | 'pair' | 'auto';
  min_long_edge?: number;
  smooth_texture?: boolean;
  sharpen?: boolean;
};

type Runtime = {python: string; models?: string; threads?: 1 | 2};
type Report = {
  version: string;
  excluded: {index:number; reason:string}[];
  groups: {
    group_key: string | null;
    status: 'failed' | 'review' | 'candidate';
    selected: string[];
    reasons: string[];
    inputs: {index:number; asset_id:string; side:Side|'unknown'; directory?:string;
      crop?:Rect; source_placement?:Record<string, unknown>|null; issues?:string[]}[];
  }[];
};

export function createPrintExtractor({python, models, threads = 2}: Runtime) {
  if (!isAbsolute(python) || (models && !isAbsolute(models))) throw new Error('运行路径应为绝对路径');
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  return async function extract(job:PrintJob, output:string, signal?:AbortSignal) {
    if (!isAbsolute(output) || !job.items.length || job.items.length > 32) {
      throw new Error('需要绝对输出路径和 1 至 32 张图片');
    }
    signal?.throwIfAborted();
    const staging = await mkdtemp(join(tmpdir(), 'tapams-extract-'));
    try {
      const paths:string[] = [];
      const items = [];
      for (const {bytes,...item} of job.items) {
        signal?.throwIfAborted();
        if (!(bytes instanceof Uint8Array) || bytes.byteLength > 32*1024*1024) {
          throw new Error('输入需要为不超过 32 MiB 的图片字节');
        }
        const path = join(staging, String(paths.length));
        await writeFile(path, bytes, {flag:'wx',mode:0o600});
        paths.push(path);
        items.push(item);
      }
      const manifest = JSON.stringify({...job,items});
      if (Buffer.byteLength(manifest) > 131072) throw new Error('任务元数据过大');
      await new Promise<void>((resolve,reject)=>{
        const args = ['-E','-s','-B','-m','extraction','--manifest','--output',output,
          '--threads',String(threads),...(models ? ['--models',models] : []),'--',...paths];
        const child = spawn(python,args,{cwd,windowsHide:true,signal,stdio:['pipe','ignore','pipe']});
        let failure:Error|undefined;
        let stderr = '';
        child.once('error', error=>{ failure=error; });
        child.stdin.on('error', error=>{ failure=error; });
        child.stderr.on('data', chunk=>{ stderr=(stderr+chunk).slice(-512); });
        child.once('close', code=>{
          if (failure) return reject(failure);
          if (code === 0) return resolve();
          const reason = stderr.match(/"error": "([a-zA-Z_]+)"/)?.[1] ?? String(code);
          reject(new Error('印花提取进程失败 '+reason));
        });
        child.stdin.end(manifest);
      });
      return JSON.parse(await readFile(join(output,'report.json'),'utf8')) as Report;
    } finally {
      await rm(staging,{recursive:true,force:true});
    }
  };
}
