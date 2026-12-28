export type FileAction = 'choose'|'retry'|'cancel'|'download'
export type ImageCacheAction='stats'|'limit'|'clear'|'choose'|'reset'|'resetUnavailable'
export type ImageCacheStats={used:number;limit:number;count:number;available:boolean;directory:string;custom:boolean;moved?:boolean;leftovers?:boolean;unreachable?:boolean}
export type ManualPlan={mode:'upload'|'extract'}|{mode:'variation';variations:number}
export type LocalTask = {
  savedShopDrafts?:string[]
  key:string;name:string;progress:number;state:string;category?:Category;kind?:'upload'|'extract'|'download'|'compose'|'export';error?:string;printGroup?:string;manualGroup?:string;manualSkipped?:boolean;manualNote?:string
  createdAt?:string;queued?:boolean;imageTotal?:number;imageDone?:number;draftTotal?:number;savedCount?:number;pendingTitles?:number
}
export type Runtime = {
  imports?:LocalTask[]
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
  id:string; kind:string; mode?:string; state:string; created_at:string
  row_version:number
  counts:Record<'total'|'succeeded'|'pending'|'cancelled'|'failed'|'uncertain'|'queued'|'running'|'waiting_human'|'waiting_device'|'waiting_external'|'blocked',number>
}
export type Shop = {id:string;platform:string;site:string;external_shop_id:string;name:string;enabled:boolean;publish_enabled?:boolean;removed:boolean;auth_state:string;auth_expires_at?:string;last_synced_at?:string;sync_stale?:boolean;provider?:string;row_version:number;created_at?:string;updated_at?:string}
export type ShopCandidate = {parent_shop_id?:string;is_cb?:number|null;is_cnsc?:number|null;platform:string;site:string;external_shop_id:string;name:string;auth_state:string;auth_expires_at?:string;last_auth_at?:string;selected:boolean;removed:boolean;local_id?:string;row_version?:number}
export type Publication = {
  id:string; batch_id:string; product_id:string; shop_id:string; step_id:string
  shop_name:string; platform:string; site:string; product_title:string; print_code:string; state:string; step_state:string
  progress:number; step_row_version:number; last_error:string; created_at:string; updated_at:string; row_version:number
}
export type PublicationAttemptHistory = {
  id:string; attempt_no:number; call_id:string; state:string; channel:string; operation:string; operation_key:string
  call_state:string; provider_task_id:string; payload_hash:string; requested_at:string; finished_at?:string; updated_at:string
}
export type PublicationReceiptHistory = {
  id:string; attempt_id:string; event_key:string; source:string; provider_state:string; mapped_state:string
  platform_item_id:string; reason_code:string; reason_text:string; observed_at:string
}
export type PublicationHistory = {publication_id:string; attempts:PublicationAttemptHistory[]; receipts:PublicationReceiptHistory[]}
export type MiaoshouCategoryAttributeValue = {id:string; name:string; valueNameAlias?:string}
export type MiaoshouCategoryAttribute = {
  attrId:string; name:string; attributeNameAlias?:string; attributeType?:number
  isMandatory?:boolean; isMultipleSelected?:boolean; isCustomized?:boolean
  values?:MiaoshouCategoryAttributeValue[]
}
export type MiaoshouCategoryMetadata = {
  categoryConfig?:Record<string, unknown>
  categorySaleAttrList?:MiaoshouCategoryAttribute[]
  categoryProductAttrList?:MiaoshouCategoryAttribute[]
}
export type MiaoshouCategoryNode = {
  cid:number|string; aid?:number|string; fid?:number|string; name?:string; nameChinese?:string
  isLastLevel?:boolean|string; disabled?:boolean; children?:Record<string, MiaoshouCategoryNode>
}
export type CollectBoxItem = {
  can_confirm_absent?:boolean
  job_id?:string; print_code?:string; shop_name?:string; verified?:boolean; shop_ids?:string[]; publish_requested?:boolean
  phase?:string; image_done?:number; image_total?:number; reused?:number; error_code?:string
  id:string; draft_id:string; shop_id:string; state:'submitting'|'created'|'failed'|'uncertain'; detail_id:string; last_error:string; published?:boolean; publish_error?:string
  publish_status?:'submitting'|'accepted'|'published'|'failed'|'skipped'|'unknown'|''; message?:string
  created_at?:string; updated_at?:string; row_version?:number
}
export type Result<T> = {ok:true; value:T} | {ok:false; error:string; detail?:string; code?:string}
export type Category='print'|'garment'
export type Source={
  id:string;name:string;revision:number;batch_id:string;captured_at:string;asset_id:string;sha256:string
  width:number;height:number;size_bytes:number;auto_category:Category;category:Category;confidence:number
  uploaded_by?:string;corrected_by?:string
  intents:{id:string;route:'extract'|'generate'|'direct';count:number;side:'front'|'back';partner_id:string|null;confirmed_by?:string}[]
}
export type PrintPosition={box:number[];garment_box?:number[];source_size:number[];side:string;where:string;motif:string;skipped?:string[]}
export type PrintRegion={part:string;revision:number;link_group?:string;position?:PrintPosition}
export type Design={
  manual_upload?:boolean
  id:string; source_id:string; source_ids?:string[]; origin:string; label?:string; version_id:string; version_no:number
  face_mode:'front'|'back'|'pair'; state:'candidate'|'approved'|'rejected'|'draft'; created_at:string
  faces:{id:string;side:'front'|'back';region?:PrintRegion;art_asset_id:string;reference_image_id?:string;art_asset?:{sha256:string;state:string;size_bytes:number};placement?:Record<string,unknown>;quality?:Record<string,unknown>}[]
  print_code?:string; review_decision?:string; review_reason?:string; inspection_state?:Record<string,string>
}
export type Appearance = {theme:'dark'|'light'; accent:'ocean'|'emerald'|'violet'; material:boolean; motion:boolean}
export type IntegrationField = {key:string; configured:boolean; masked_value?:string; secret:boolean}
export type IntegrationConfig = {
  provider:string; label:string; auth_mode:string; base_url?:string; fields:string[]; required:string[]; note:string
  configured:boolean; state:string; updated_at?:string; credential_fields:IntegrationField[]
}
export type GeneralAIResult = {id:string;content:string;finish_reason?:string;usage?:Record<string,unknown>}
export type CreativePromptSettings = {cutout_prompt:string;variation_prompt:string;title_prompt:string;default_title_prompt?:string;updated_at?:string}
export type CollectionSettings = {echotik_retention_days:number;temu_retention_days:number;updated_at?:string}
export type EchoTikStrategy = {id:string;name:string;config:{regions:string[];keywords:string[];boards:string[];target_count:number;max_pages:number;skip_collected:boolean;exclude_terms:string[];new_days:number;schedule_enabled?:boolean;schedule_interval_minutes?:number};enabled:boolean;updated_at?:string}
export type EchoTikRun = {id:string;strategy_id:string;state:string;total_count:number;new_count:number;skipped_count:number;failed_count:number;last_error?:string;created_at?:string;started_at?:string;finished_at?:string}
export type EchoTikItem = {id:string;product_id:string;product_name:string;region:string;category_key:string;keyword:string;board:string;rank_no?:number;status:string;payload:Record<string,unknown>;detail:Record<string,unknown>;image_urls:string[];last_error?:string;first_seen_at?:string;last_seen_at?:string;collected_at?:string}
export type TemuRun = {id:string;browser_key:string;keyword:string;region:string;state:string;target_count:number;total_count:number;new_count:number;skipped_count:number;failed_count:number;last_error?:string;created_at?:string;started_at?:string;finished_at?:string}
export type TemuItem = {id:string;platform:string;channel:string;source_item_id:string;title:string;source_url:string;region:string;keyword:string;collection_box_detail_id:string;status:string;match_method:string;match_confidence?:number;payload:Record<string,unknown>;detail:Record<string,unknown>;image_urls:string[];last_error?:string;failure_count:number;created?:boolean;first_seen_at?:string;last_seen_at?:string;collected_at?:string}
export type MiaoshouBrowser = {key:string;name:string;type:'chrome';connectionMode:'dedicated'|'existing';debugPort?:number;pluginId:string;pluginInstalled?:boolean|null}
export type MiaoshouBrowserState = {state:string;connected:boolean;key?:string;name?:string;connectionMode?:string;debugPort?:number;pluginId:string;pluginInstalled?:boolean|null;erpOpen:boolean;loggedIn:boolean|null;message:string;checkedAt?:string}
export type MiaoshouShopBinding = {shopId:string;platform?:string;site?:string;updatedAt:string}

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
      drop(files:File[],manual?:boolean,plan?:ManualPlan):Promise<Result<string|null>>
      steps(id:string):Promise<Result<Steps>>
      assetPreview(id:string):Promise<Result<string>>
      canvasPreview(id:string):Promise<Result<string>>
      assetOriginal(id:string):Promise<Result<string>>
      sourceImageAsset(source:'echotik'|'temu',itemId:string,index:number):Promise<Result<{asset_id:string;mime_type?:string;width_px?:number;height_px?:number}>>
      imageCache(action:ImageCacheAction,limit?:number):Promise<Result<ImageCacheStats>>
      subscribe(callback:(message:{state?:Runtime;expired?:boolean;snapshot?:boolean})=>void):()=>void
      batches():Promise<Result<Batch[]>>
      integrations():Promise<Result<IntegrationConfig[]>>
      creativePrompts():Promise<Result<CreativePromptSettings>>
      saveCreativePrompts(prompts:Pick<CreativePromptSettings,'cutout_prompt'|'variation_prompt'|'title_prompt'>):Promise<Result<CreativePromptSettings>>
      collectionSettings():Promise<Result<CollectionSettings>>
      saveCollectionSettings(settings:Pick<CollectionSettings,'echotik_retention_days'|'temu_retention_days'>):Promise<Result<CollectionSettings>>
      echotik(action:'strategies'|'saveStrategy'|'createRun'|'getRun'|'items'|'item'|'extract'|'link',params?:unknown):Promise<Result<unknown>>
      temu(action:'items'|'item'|'createRun'|'getRun'|'updateRun'|'saveItem'|'recover'|'extract',params?:unknown):Promise<Result<unknown>>
      saveIntegration(provider:string,fields:Record<string,string>):Promise<Result<IntegrationConfig>>
      deleteIntegration(provider:string):Promise<Result<{provider:string;configured:boolean}>>
      generalAI(params:{listing?:{style_version_id:string;version_id:string};prompt:string;image_data_url?:string;max_tokens?:number;temperature?:number}):Promise<Result<GeneralAIResult>>
      catalog(action:string,params?:unknown):Promise<Result<unknown>>
      catalogFile(file:File|null,params?:unknown):Promise<Result<unknown>>
      shops(action:'list'|'candidates'|'create'|'select'|'update'|'delete'|'restore'|'sync',params?:unknown):Promise<Result<Shop[]|Shop|ShopCandidate[]|{candidates:ShopCandidate[];count:number;refreshed?:number;targets?:number;warnings?:string[];synced_at?:string}|{id:string;removed:boolean;count?:number;restored?:number;platform?:string;site?:string}>>
      miaoshouCategoryTree(params:{refresh?:boolean;site:string}):Promise<Result<unknown>>
      miaoshouCategoryMetadata(params:{refresh?:boolean;site:string;cid:number;shop_ids:(string|number)[];style_code?:string}):Promise<Result<unknown>>
      miaoshouTkWarehouses(params:{refresh?:boolean;shop_ids:(string|number)[]}):Promise<Result<unknown>>
      miaoshouTkBrands(params:{refresh?:boolean;shop_id:string|number;brand_name?:string;next_page_token?:string}):Promise<Result<unknown>>
      miaoshouTkManufacturers(params:{refresh?:boolean;shop_id:string|number}):Promise<Result<unknown>>
      miaoshouTkResponsiblePersons(params:{refresh?:boolean;shop_id:string|number}):Promise<Result<unknown>>
      miaoshouTkPriceTemplates(params:{refresh?:boolean;name?:string;site?:string;site_type?:string;page_no?:number;page_size?:number}):Promise<Result<unknown>>
      miaoshouTkSiteDefaults(params?:{refresh?:boolean}):Promise<Result<unknown>>
      miaoshouCollectBoxDetail(params:{detail_id:number;shop_id:number}):Promise<Result<unknown>>
      publications(action:'list'|'get'|'history'|'matrix'|'retry'|'collectBox'|'collectBoxList',params?:{id?:string;state?:string;draft_id?:string;shop_ids?:string[];version?:number;reason?:string;config?:Record<string,unknown>}):Promise<Result<Publication[]|Publication|PublicationHistory|CollectBoxItem[]|CollectBoxItem|{batch_id:string;publication_ids:string[];count:number;reused:boolean}|{items:CollectBoxItem[];count:number}|{id:string;state:string}>>
      taskControl(op:'cancelBatch'|'retryStep'|'resumeStep',params:{id:string;version:number;reason?:string}):Promise<Result<unknown>>
      miaoshouBrowser(action:'list'|'save'|'suggestPort'|'inspect'|'openLogin'|'bindShop'|'openTemu'|'readCollectionBox'|'startTemuCollection'|'temuCollectionStatus'|'stopTemuCollection',params?:Record<string,unknown>):Promise<Result<{browsers:MiaoshouBrowser[];shopBindings:Record<string,MiaoshouShopBinding>;pluginId:string}|MiaoshouBrowser|MiaoshouBrowserState|{debugPort:number}|{opened:boolean;message:string}|MiaoshouShopBinding|{readOnly:boolean;response:unknown}|{id:string;state:string;message?:string;submitted?:number;skipped?:number;failed?:number}>>
    }
    WorkspaceAppearance:{current:Appearance; update(data:Partial<Appearance>):void}
  }
}
