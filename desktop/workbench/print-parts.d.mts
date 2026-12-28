import type {Template} from '../renderer/CompositionPage.vue'
export function facePart(face:Pick<Design['faces'][number],'side'|'region'>):string
export function designParts(design:Design):string
export function linkGroup(design:Design):string
export function linkedPrints(designs:Design[],selected:Design[]):Design[]
export function editableParts(design:Design):boolean
export function needsPartPicker(template:Template,design:Design):boolean
export type PrintPart={part:string;side:'front'|'back'}
export const presets:PrintPart[]
export function defaultPart(side?:string):string
export function partName(region:{part?:string;side?:string}):string
export function validPart(part:unknown):part is string
export function printParts(template:Template):PrintPart[]
import type {Design} from '../renderer/model'
export type SourceFace={version_id:string;source_side:'front'|'back';art_asset_id:string;print_code:string}
export type PartChoice=PrintPart&Pick<SourceFace,'version_id'|'source_side'>
export type BoundPart=PrintPart&SourceFace
export function namedTemplate(template:Template):boolean
export function sourceFaces(design:Design):SourceFace[]
export function initialParts(template:Template,design:Design,historical?:boolean):PartChoice[]
export function productionParts(design:Design):BoundPart[]|undefined
export function needsPartCode(choices:PartChoice[],design:Design):boolean
export function matchingChoices(choices:PartChoice[],from:Design,to:Design,designs:Design[]):PartChoice[]|undefined
export function partProblem(choices:PartChoice[],design:Design):string
export function bindParts(template:Template,design:Design,choices:PartChoice[]|undefined,designs:Design[],preview?:boolean):Design&{parts?:BoundPart[]}
export function partKey(parts:PartChoice[]):string
export function draftParts(draft:{images:{transform:object}[]}):BoundPart[]
