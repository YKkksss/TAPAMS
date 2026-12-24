export type FileAction = 'choose'|'retry'|'cancel'|'download'
export type ImageCacheAction='stats'|'limit'|'clear'|'choose'|'reset'|'resetUnavailable'
export type ImageCacheStats={used:number;limit:number;count:number;available:boolean;directory:string;custom:boolean;moved?:boolean;leftovers?:boolean;unreachable?:boolean}
export type Runtime = {
  imports?:{key:string;name:string;progress:number;state:string;category?:Category;kind?:'upload'|'extract'|'download'|'compose'|'export';error?:string;printGroup?:string}[]
  sourceTick?:number
  events:'connecting'|'online'|'offline'|'disabled'
  task:'idle'|'running'|'interrupted'; progress:number; device?:string; lastSeen?:string
  file?:{name:string;state:string;id?:string;progress:number;error?:string}
}
export type Steps = {rows:{id:string;kind:string;state:string;progress:number;error:string;row_version:number;allowed_actions:string[]}[];more:boolean}
export type Profile = {
  saveFailed?:boolean
  username:string
  runtime:Runtime
  permissions:string[]; label:string; state:string; lastSeen?:string; version:string
}
export type Batch = {
  id:string; kind:string; state:string; created_at:string
  row_version:number
  counts:Record<'total'|'succeeded'|'pending'|'cancelled'|'failed'|'uncertain',number>
}
export type Shop = {id:string;platform:string;site:string;external_shop_id:string;name:string;enabled:boolean;removed:boolean;auth_state:string;provider?:string;row_version:number;created_at?:string;updated_at?:string}
export type Publication = {
  id:string; batch_id:string; product_id:string; shop_id:string; step_id:string
  shop_name:string; platform:string; site:string; product_title:string; print_code:string; state:string; step_state:string
  progress:number; step_row_version:number; last_error:string; created_at:string; updated_at:string; row_version:number
}
export type Result<T> = {ok:true; value:T} | {ok:false; error:string}
export type Category='print'|'garment'
export type Source={
  id:string;name:string;revision:number;batch_id:string;captured_at:string;asset_id:string;sha256:string
  width:number;height:number;size_bytes:number;auto_category:Category;category:Category;confidence:number
  uploaded_by?:string;corrected_by?:string
  intents:{id:string;route:'extract'|'generate'|'direct';count:number;side:'front'|'back';partner_id:string|null;confirmed_by?:string}[]
}
export type Design={
  id:string; source_id:string; source_ids?:string[]; origin:string; label?:string; version_id:string; version_no:number
  face_mode:'front'|'back'|'pair'; state:'candidate'|'approved'|'rejected'|'draft'; created_at:string
  faces:{id:string;side:'front'|'back';art_asset_id:string;art_asset?:{sha256:string;state:string;size_bytes:number};quality?:Record<string,unknown>}[]
  print_code?:string; review_decision?:string; review_reason?:string; inspection_state?:Record<string,string>
}
export type Appearance = {theme:'dark'|'light'; accent:'ocean'|'emerald'|'violet'; material:boolean; motion:boolean}
export type IntegrationField = {key:string; configured:boolean; masked_value?:string; secret:boolean}
export type IntegrationConfig = {
  provider:string; label:string; auth_mode:string; base_url?:string; fields:string[]; required:string[]; note:string
  configured:boolean; state:string; updated_at?:string; credential_fields:IntegrationField[]
}

declare global {
  interface Window {
    pod: {
      connect():Promise<Result<Profile>>
      rememberedUsername():Promise<Result<string|null>>
      saveRememberedUsername(remember:boolean,username:string):Promise<Result<null>>
      login(data:{username:string;password:string;remember:boolean}):Promise<Result<Profile>>
      register(data:{username:string;password:string;remember:boolean}):Promise<Result<Profile>>
      logout():Promise<Result<null>>
      file(action:FileAction):Promise<Result<null>>
      source<T>(action:string,params?:object):Promise<Result<T>>
      drop(files:File[]):Promise<Result<string|null>>
      steps(id:string):Promise<Result<Steps>>
      assetPreview(id:string):Promise<Result<string>>
      assetOriginal(id:string):Promise<Result<string>>
      imageCache(action:ImageCacheAction,limit?:number):Promise<Result<ImageCacheStats>>
      subscribe(callback:(message:{state?:Runtime;expired?:boolean;snapshot?:boolean})=>void):()=>void
      batches():Promise<Result<Batch[]>>
      integrations():Promise<Result<IntegrationConfig[]>>
      saveIntegration(provider:string,fields:Record<string,string>):Promise<Result<IntegrationConfig>>
      deleteIntegration(provider:string):Promise<Result<{provider:string;configured:boolean}>>
      catalog(action:string,params?:unknown):Promise<Result<unknown>>
      catalogFile(file:File,params?:unknown):Promise<Result<unknown>>
      shops(action:'list'|'create'|'update'|'delete'|'sync',params?:unknown):Promise<Result<Shop[]|Shop|{id:string;removed:boolean;count?:number;platform?:string;site?:string}>>
      publications(action:'list'|'get'|'matrix'|'retry',params?:{id?:string;state?:string;draft_id?:string;shop_ids?:string[];simulation?:boolean;version?:number;reason?:string}):Promise<Result<Publication[]|Publication|{batch_id:string;publication_ids:string[];count:number;reused:boolean}|{id:string;state:string}>>
      taskControl(op:'cancelBatch'|'retryStep'|'resumeStep',params:{id:string;version:number;reason?:string}):Promise<Result<unknown>>
    }
    WorkspaceAppearance:{current:Appearance; update(data:Partial<Appearance>):void}
  }
}
