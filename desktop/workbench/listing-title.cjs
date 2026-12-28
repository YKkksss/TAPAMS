const {randomUUID}=require('node:crypto')

const clean=(text,max)=>typeof text==='string'?[...text.replace(/https?:\/\/\S+|<[^>]*>|\{print_code\}/giu,' ').replace(/\s+/gu,' ').trim()].slice(0,max).join(''):''
const words=(items,max=40)=>[...new Set((Array.isArray(items)?items:[]).map(s=>clean(s,max)).filter(Boolean))].sort()
const readable=(name,alias)=>words([name,alias],64).join(' / ')

// 只将当前已选属性转成可读文字，缺少字典时保留分组差异，不把选项编号当作属性值。
function titleFacts(profile,dictionary,category,code){
 const selected=profile.attributes||{}
 const attributes=[]
 for(const field of Array.isArray(dictionary)?dictionary:[]){
  const ids=selected[field.attrId]||[]
  const custom=words(profile.custom?.[field.attrId],80)
  if(!Array.isArray(ids)||(!ids.length&&!custom.length))continue
  const name=readable(field.name,field.attributeNameAlias)
  const official=(field.values||[]).filter(v=>ids.includes(v.id)).map(v=>readable(v.name,v.valueNameAlias))
  const values=words([...official,...custom],80)
  if(name&&values.length)attributes.push({name,values})
 }
 if(!attributes.length&&Array.isArray(profile.official)){
  for(const a of profile.official){
   const name=readable(a.attributeName,a.attributeNameAlias)
   const values=words(a.attributeValues?.map(v=>v.valueName),80)
   if(name&&values.length)attributes.push({name,values})
  }
 }
 const facts={category_name:clean(category,120),colors:words(profile.colors).slice(0,100),sizes:words(profile.sizes).slice(0,100),attributes:[]}
 const budget=()=>JSON.stringify(facts).length
 for(const a of attributes){
  if(budget()+JSON.stringify(a).length>3400)break
  facts.attributes.push(a)
 }
 facts.description=clean(profile.description,1000).replace(/\d+/g,n=>n===String(code)?'':n).trim()
 return facts
}

function planTitles(draft,profiles,input,groups){
 const plans=[]
 for(const [index,p] of profiles.entries()){
  const facts=titleFacts(p,input.titleDictionaries?.[p.cid],input.categoryNames?.[p.cid],draft.print_code)
  const selection=Object.keys(p.attributes||{}).sort().filter(id=>p.attributes[id]?.length).map(id=>[id,words(p.attributes[id],120)])
  const key=JSON.stringify([draft.version_id,p.cid,selection,facts])
  if(!groups.has(key))groups.set(key,randomUUID())
  const group=groups.get(key)
  const existing=plans.find(plan=>plan.group===group)
  if(existing)existing.indices.push(index)
  else plans.push({group,facts,indices:[index]})
 }
 return plans
}

const fingerprint=s=>s.normalize('NFC').toLowerCase().replace(/[\s\p{P}\d]+/gu,'')
function titleCandidates(raw,existing,code){
 const reply=JSON.parse(raw)
 if(!Array.isArray(reply?.titles)||reply.titles.length!==3||reply.titles.some(s=>typeof s!=='string')||!/^\d+$/.test(code))throw Error('invalid')
 const used=new Set(existing.map(fingerprint))
 const titles=[]
 for(const value of reply.titles){
  let text=value.normalize('NFC').trim().replace(/\s+/gu,' ')
  while(text.endsWith(code)&&!/\d$/.test(text.slice(0,-code.length)))text=text.slice(0,-code.length).replace(/[@#\s]+$/u,'')
  if(text.match(/\d+/g)?.includes(String(code)))continue
  const title=text+' '+code
  const key=fingerprint(text)
  if(!/[ก-ฮ]/u.test(text)||/[<>{}\p{Script=Han}]|https?:|ฟรี|แท้|ดีที่สุด|กันน้ำ|ลดราคา|รับประกัน|nike|adidas/iu.test(text)||used.has(key)||[...text].length<25||[...text].length>245||[...title].length>255)continue
  used.add(key);titles.push(title)
 }
 if(!titles.length)throw Error('invalid')
 return titles.sort((a,b)=>b.length-a.length)
}

// 参考图只在内存中生成，不写入恢复记录或发布稿。
async function titleImage(faces,images,read,signal){
 const art=[...new Set(faces.filter(Boolean).sort((a,b)=>Number(a.side==='back')-Number(b.side==='back')).map(f=>f.art_asset_id).filter(Boolean))].slice(0,2)
 const cover=images.find(i=>i.kind==='main'&&!i.transform?.original&&!i.transform?.fallback)?.asset_id
 for(const ids of [art,cover?[cover]:[]]){
  if(!ids.length)continue
  try{
   const sharp=require('sharp')
   const side=ids.length===2?448:720
   const layers=[]
   for(const id of ids){
    const input=await sharp(await read(id,signal)).rotate().resize(side,side,{fit:'contain',background:'#eeeeee'}).png().toBuffer()
    layers.push({input,left:layers.length*side,top:0})
   }
   const jpeg=await sharp({create:{width:side*ids.length,height:side,channels:3,background:'#eeeeee'}}).composite(layers).jpeg({quality:82}).toBuffer()
   return {reference:ids===art?(ids.length===2?'左正面印花，右背面印花':'印花'):'合成商品图',image_data_url:'data:image/jpeg;base64,'+jpeg.toString('base64')}
  }catch{signal.throwIfAborted()}
 }
 return {}
}

module.exports={titleFacts,planTitles,titleCandidates,titleImage}
