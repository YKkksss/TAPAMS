export type FileAction = 'choose'|'retry'|'cancel'|'download'
export type Runtime = {
  imports?:{key:string;name:string;progress:number;state:string;category?:Category;error?:string}[]
  sourceTick?:number
  events:'connecting'|'online'|'offline'|'disabled'
  task:'idle'|'running'|'interrupted'; progress:number; device?:string; lastSeen?:string
  file?:{name:string;state:string;id?:string;progress:number;error?:string}
}
export type Steps = {rows:{id:string;kind:string;state:string;progress:number;error:string}[];more:boolean}
export type Profile = {
  saveFailed?:boolean
  username:string
  runtime:Runtime
  permissions:string[]; label:string; state:string; lastSeen?:string; version:string
}
export type Batch = {
  id:string; kind:string; state:string; created_at:string
  counts:Record<'total'|'succeeded'|'pending'|'cancelled'|'failed'|'uncertain',number>
}
export type Result<T> = {ok:true; value:T} | {ok:false; error:string}
export type Category='print'|'garment'
export type Source={
  id:string;name:string;revision:number;batch_id:string;captured_at:string
  width:number;height:number;size_bytes:number;auto_category:Category;category:Category;confidence:number
  uploaded_by?:string;corrected_by?:string
  intents:{id:string;route:'extract'|'generate'|'direct';count:number;side:'front'|'back';partner_id:string|null;confirmed_by?:string}[]
}
export type Appearance = {theme:'dark'|'light'; accent:'ocean'|'emerald'|'violet'; material:boolean; motion:boolean}

declare global {
  interface Window {
    pod: {
      connect():Promise<Result<Profile>>
      login(data:{username:string;password:string;remember:boolean}):Promise<Result<Profile>>
      register(data:{username:string;password:string;remember:boolean}):Promise<Result<Profile>>
      logout():Promise<Result<null>>
      file(action:FileAction):Promise<Result<null>>
      source<T>(action:string,params?:object):Promise<Result<T>>
      drop(files:File[]):Promise<Result<string|null>>
      steps(id:string):Promise<Result<Steps>>
      subscribe(callback:(message:{state?:Runtime;expired?:boolean;snapshot?:boolean})=>void):()=>void
      batches():Promise<Result<Batch[]>>
    }
    WorkspaceAppearance:{current:Appearance; update(data:Partial<Appearance>):void}
  }
}
