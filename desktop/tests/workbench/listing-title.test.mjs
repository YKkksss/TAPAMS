import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import {titleCandidates,titleImage,planTitles} from '../../workbench/listing-title.cjs'
import {createComposition} from '../../workbench/composition.cjs'

const title='เสื้อยืดแขนสั้นสำหรับเด็กสกรีนลายเลข 67 ไซซ์ 100-160'
const response=s=>JSON.stringify({titles:[s,s,s]})
test('泰语正文 245 个字符，保留真实数字，编号只追加一次，成品不超过 255',()=>{
 const full=title.padEnd(245,'ก')
 assert.deepEqual(titleCandidates(response(full+' 100057'),[],'100057'),[full+' 100057'])
 assert.throws(()=>titleCandidates(response(full+'ก'),[],'100057'))
 assert.throws(()=>titleCandidates(response(full),[],'1234567890'))
 assert.equal(titleCandidates(response(full.slice(1)),[],'1234567890')[0].length,255)
})

test('双面图按正背面顺序合成一张，印花不可用则退到成品，均失败用纯文本',async()=>{
 const signal=new AbortController().signal
 const faces=[{side:'back',art_asset_id:'blue'},{side:'front',art_asset_id:'red'}]
 const read=background=>sharp({create:{background,width:10,height:10,channels:3}}).png().toBuffer()
 const result=await titleImage(faces,[],read,signal)
 const img=sharp(Buffer.from(result.image_data_url.split(',')[1],'base64'))
 const data=await img.raw().toBuffer()
 assert.ok(data[0]>240&&data[600*3+2]>240)
 const missing=[{art_asset_id:'missing'}]
 assert.equal((await titleImage(missing,[{kind:'main',asset_id:'red'}],read,signal)).reference,'合成商品图')
 assert.deepEqual(await titleImage(missing,[],read,signal),{})
})

const tick=()=>new Promise(resolve=>setImmediate(resolve))
const dictionary=[{attrId:'12',name:'วัสดุ',attributeNameAlias:'材质',values:[{id:'secret',name:'聚酯纤维'}]}]
const profile={cid:'93',colors:['white'],sizes:['160','100'],attributes:{12:['secret']},description:'รายละเอียด {print_code}',warehouse:'private'}
const options={categoryNames:{93:'女童 / 上衣'},titleDictionaries:{93:dictionary}}
const makeDraft=()=>({id:randomUUID(),style_version_id:randomUUID(),version_id:randomUUID(),template_version_id:randomUUID(),print_code:'100057',title_th:'',images:[{asset_id:randomUUID()}]})
test('共享图片的子稿按规格分组，保存失败后重试不重复调用 AI',async()=>{
 const draft=makeDraft()
 const plans=planTitles(draft,[profile,{...profile,sizes:['100','160']},{...profile,sizes:['110']}],options,new Map())
 assert.equal(plans.length,2)
 const task={key:draft.id,kind:'compose',state:'failed',draft,items:[{}],titleSpec:{auto:true,plans},children:[1,2,3].map(()=>({id:randomUUID()}))}
 let calls=0,fail=true
 const saved=[]
 const run=createComposition({signal:new AbortController().signal,allowed:()=>true,api:async(path,method,data)=>{
  if(path==='/ai/general/chat'){
   calls++
   assert.match(JSON.stringify(data),/聚酯纤维/)
   assert.doesNotMatch(JSON.stringify(data),/secret|private|print_code/)
   return {content:response(title+' '+calls)}
  }
  if(fail){fail=false;throw Error('offline')}
  saved.push(data)
 }},[task],()=>{})
 for(const state of ['failed','saved']){
  await run({op:'retry',id:draft.id});await tick()
  assert.equal(task.state,state)
  assert.equal(calls,2)
 }
 assert.equal(saved[0].title_th,saved[1].title_th)
 assert.notEqual(saved[0].title_th,saved[2].title_th)
 assert.equal(saved[2].images[0].asset_id,draft.images[0].asset_id)
})
test('旧任务可以先存稿，不重贴图、不调用 AI。编辑时按最新属性生成候选',async()=>{
 const draft={...makeDraft(),revision:1,colors:['white'],skus:[{size_code:'110'}]}
 const task={key:draft.id,kind:'compose',state:'needsTitle',draft,items:[{}],titleSpec:{auto:true}}
 const calls=[]
 const run=createComposition({signal:new AbortController().signal,allowed:()=>true,api:async(path,method,data)=>{
  if(path.startsWith('/publication-drafts?'))return [draft]
  if(path.startsWith('/designs?'))return []
  calls.push(data)
  if(path==='/ai/general/chat')return {content:response(title)}
 }},[task],()=>{})
 await run({op:'saveUntitled',id:draft.id});await tick()
 assert.equal(task.state,'saved')
 assert.deepEqual(calls,[draft])
 const input={op:'draftTitles',id:draft.id,dictionary,attributes:profile.attributes,custom:{12:['混纺']},category:'童装',description:'修改过的描述'}
 await assert.rejects(run({...input,revision:2}))
 assert.deepEqual(await run({...input,revision:1}),[title+' 100057'])
 assert.equal(calls[1].listing.description,input.description)
 assert.deepEqual(calls[1].listing.sizes,['110'])
 assert.deepEqual(calls[1].listing.attributes[0].values,['混纺','聚酯纤维'])
})
