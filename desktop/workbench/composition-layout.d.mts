import type {Design} from '../renderer/model'
import type {Template,TemplateSlot,RegionAdjustment,Edit} from '../renderer/CompositionPage.vue'
export type Layer={part?:string;print_code?:string;art_asset_id?:string;region_index:number;side:'front'|'back';x:number;y:number;width:number;height:number;angle:number}
export type Frame={slot:TemplateSlot;kind:string;color:string;face:Design['faces'][number];back?:Design['faces'][number];transforms:Layer[];original?:boolean}
export function shopPlan(template:Template,design:Design,colors:string[],adjust:Edit['adjust'],adjustments?:RegionAdjustment[]):Frame[]
export function plan(template:Template,design:Design,colors:string[],adjust:Edit['adjust'],adjustments?:RegionAdjustment[],preview?:boolean):Frame[]
export function partCoverage(template:Template,colors:string[]):{part:import('./print-parts.mjs').PrintPart;drawn:boolean;count:number;missing:string[]}[]
export function clamp(v:number,min:number,max:number):number
export function defaultChartAsset(chart:Record<string,unknown>,materials:{kind:string;asset_id:string}[]):string
export function pairDesign(front:Design,back:Design):Design & {pendingPair:true}
type PrintCodes={front:string;back:string}
export function productionPair(design:Design):PrintCodes|undefined
export function draftPair(draft:{images:{transform:object}[]}):PrintCodes|undefined
type Draft=import('../renderer/ProductDraftPage.vue').Draft
export function draftPictures(draft:Draft):Draft['images']
export type PictureOrder={sku?:number[];detail?:number[];inserts?:number[]}
export function ordered<T>(items:T[],order?:number[]):T[]
export function shuffled<T>(items:T[]):T[]
export function orderedBlocks<T extends {kind?:unknown}>(blocks:T[],order?:number[]):T[]
export function insertAssets(draft:{product_detail?:{asset_ids:string[]};size_chart?:{asset_id?:string}}):string[]
