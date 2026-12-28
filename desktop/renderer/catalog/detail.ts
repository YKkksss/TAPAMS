import {Delta} from 'quill'
import {BlockEmbed} from 'quill/blots/block'
import {record,type Data} from './tk'
import {detailLayout,type DetailBlock,type DetailRun} from './listing'

// 只保存素材引用，不保存编辑器 HTML、图片数据或临时下载地址。
export class DetailSlot extends BlockEmbed{
 static blotName='detailSlot'
 static tagName='figure'
 static className='detail-slot'
 static create(key:string){
  const node=super.create() as HTMLElement
  node.contentEditable='false'
  node.dataset.slot=key
  node.textContent=key==='template'?'模板详情图 · 随印花替换':key==='chart'?'尺码图':'公共图片'
  return node
 }
 static value(node:HTMLElement){return node.dataset.slot}
}

export function readBlocks(detail:Data):DetailBlock[]{
 const layout=detailLayout(detail)
 if(layout)return layout
 const rows:DetailBlock[]=[]
 const paragraph=(v:unknown)=>{
  if(typeof v==='string'&&v.trim())for(const text of v.split(/\r?\n/))rows.push({kind:'p',runs:[{text}]})
 }
 paragraph(detail.description)
 if(Array.isArray(detail.sections))detail.sections.forEach(paragraph)
 paragraph(detail.care)
 if(!rows.length)rows.push({kind:'p',runs:[]})
 if(detail.omit_template_images!==true)rows.push({kind:'template'})
 if(Array.isArray(detail.asset_ids))for(const id of detail.asset_ids)rows.push({kind:'asset',id})
 paragraph(detail.measurement)
 return rows
}

export function toDelta(blocks:DetailBlock[]){
 const delta=new Delta()
 for(const b of blocks){
  if(b.kind==='template'||b.kind==='chart'||b.kind==='asset'){
   delta.insert({detailSlot:b.id||b.kind})
  }else{
   for(const r of b.runs||[])if(r.text)delta.insert(r.text,{...(r.bold&&{bold:true}),...(r.italic&&{italic:true}),...(r.underline&&{underline:true})})
   delta.insert('\n',b.kind==='ol'?{list:'ordered'}:b.kind==='ul'?{list:'bullet'}:{})
  }
 }
 if(['asset','template','chart'].includes(blocks.at(-1)?.kind||''))delta.insert('\n')
 return delta
}

export function fromDelta(delta:Delta){
 const rows:DetailBlock[]=[]
 let runs:DetailRun[]=[]
 for(const op of delta.ops){
  const a=op.attributes||{}
  if(typeof op.insert!=='string'){
   const key=record(op.insert).detailSlot
   if(typeof key==='string'){
    if(runs.length){rows.push({kind:'p',runs});runs=[]}
    rows.push(key==='template'||key==='chart'?{kind:key}:{kind:'asset',id:key})
   }
   continue
  }
  const parts=op.insert.split('\n')
  for(const [i,text] of parts.entries()){
   if(i){rows.push({kind:a.list==='ordered'?'ol':a.list==='bullet'?'ul':'p',runs});runs=[]}
   if(text)runs.push({text,...(a.bold===true&&{bold:true}),...(a.italic===true&&{italic:true}),...(a.underline===true&&{underline:true})})
  }
 }
 if(runs.length)rows.push({kind:'p',runs})
 return rows
}
