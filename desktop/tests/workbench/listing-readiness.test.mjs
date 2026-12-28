import {test} from 'node:test'
import assert from 'node:assert/strict'

// 外部契约替身没有网络实现，未知结果绝不自动重放。
const examples={
 picture:{picturePath:'https://img.example.org/p.jpg',pictureId:'01',width:1000,height:1000},
 collect:{detailId:21},
 read:{shopCollectItemInfo:{shopId:12,detailId:21,site:'TH'}},
 titles:{titles:['一','二','三']}
}
function fixture(kind,status,calls){
 return async ()=>{
  calls.push(kind)
  if(status==='unknown')throw Error('timeout')
  if(status==='denied')return {result:'error',code:403}
  return {result:'success',code:0,data:structuredClone(examples[kind])}
 }
}
test('M0 四类外部服务的成功、拒绝、结果未知隔离样本',async()=>{
 for(const kind of Object.keys(examples)){
  const calls=[]
  assert.deepEqual((await fixture(kind,'ok',calls)()).data,examples[kind])
  assert.equal((await fixture(kind,'denied',calls)()).code,403)
  await assert.rejects(fixture(kind,'unknown',calls),/timeout/)
  assert.equal(calls.length,3)
 }
})
import {randomUUID} from 'node:crypto'
import {createComposition} from '../../workbench/composition.cjs'
import {validShop,requiredAttributes,requiredCertificates} from '../../renderer/catalog/tk.ts'
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const title='เสื้อยืดแขนสั้นสำหรับเด็กพิมพ์ลายกราฟิก'
test('多店不同排版复用同一次生成，截断时保留图并仅按确认重试标题',async()=>{
 for(const truncated of [false,true]){
  const group=randomUUID(),style_version_id=randomUUID(),template_version_id=randomUUID(),version_id=randomUUID()
  const tasks=[1,2].map(n=>{
   const key=randomUUID()
   return {key,kind:'compose',state:'failed',items:[{}],titleSpec:{group,auto:true,category:'女童短袖'},
    draft:{id:key,style_version_id,template_version_id,version_id,print_code:'123',images:[{asset_id:randomUUID()}],title_th:''},
    children:[{id:key,description_th:n+'a'},{id:randomUUID(),description_th:n+'b'}]}
  })
  const saved=[],calls=[]
  const asset=tasks[0].draft.images[0].asset_id
  const run=createComposition({signal:new AbortController().signal,allowed:()=>true,api:async(path,method,input)=>{
   if(path==='/ai/general/chat'){
    calls.push(input)
    return {finish_reason:truncated&&calls.length===1?'length':'stop',content:JSON.stringify({titles:['bad',title,title]})}
   }
   assert.equal(path,'/publication-drafts');saved.push(input)
  }},tasks,()=>{})
  await run({op:'retry',id:tasks[0].key});await tick()
  assert.deepEqual(calls,[{prompt:'生成泰语标题',listing:{style_version_id,version_id,category_name:'女童短袖'}}])
  if(truncated){
   assert.equal(tasks[0].state,'needsTitle')
   assert.equal(saved.length,0)
   await assert.rejects(run({op:'retryTitle',id:tasks[0].key}))
   await run({op:'retryTitle',id:tasks[0].key,confirm:true});await tick()
   assert.equal(calls.length,2)
   assert.equal(tasks[1].draft.title_th,'')
  }else{
   await run({op:'retry',id:tasks[1].key});await tick()
   assert.equal(calls.length,1)
  }
  assert.equal(saved.length,truncated?2:4)
  assert.ok(saved.every(d=>d.title_th===title+' 123'))
  assert.equal(saved[0].images[0].asset_id,asset)
  assert.deepEqual(saved.slice(0,2).map(d=>d.description_th),['1a','1b'])
 }
})
test('成品就绪后只调用一次替身，未配置、预算、限流、未知和不合格均保留原稿',async()=>{
 for(const status of ['未配置','预算','限流','超时','格式','无候选','正常','手填']){
  const key=randomUUID(),asset_id=randomUUID()
  const draft={id:key,style_version_id:randomUUID(),version_id:randomUUID(),template_version_id:randomUUID(),print_code:'123',images:[{asset_id}],title_th:status==='手填'?title:''}
  const task={key,items:[{}],draft,kind:'compose',state:'failed'}
  let calls=0
  const saved=[]
  const run=createComposition({signal:new AbortController().signal,allowed:()=>true,api:async(path,method,input)=>{
    if(path.startsWith('/publication-drafts?'))return []
    assert.equal(path,'/publication-drafts');saved.push(input)
  },
    titleProvider:async req=>{
     calls++
     assert.equal(req.id,key)
     if(status==='正常')return {titles:[title,title,title],usage:70}
     if(status==='无候选')return {titles:['','','']}
     if(status==='格式')return {}
     throw Error(status)
    }
  },[task],()=>{})
  await run({op:'retry',id:key});await tick()
  if(status==='正常')assert.equal(task.titleRequest.usage,70)
  else if(status!=='手填'){
   assert.equal(task.state,'needsTitle')
   assert.equal(saved.length,0)
   await assert.rejects(run({op:'completeTitle',id:key,title:'123'}))
   await run({op:'completeTitle',id:key,title});await tick()
  }
  assert.equal(calls,status==='手填'?0:1)
  assert.equal(saved.length,1)
  assert.equal(saved[0].images[0].asset_id,asset_id)
  assert.equal(saved[0].id,key)
  assert.equal(saved[0].title_th,status==='正常'?title+' 123':title)
 }
})
test('泰国站关联规则按选择重算，多来源、循环和长店号',()=>{
 const shop={enabled:true,auth_state:'active',site:'TH',platform:'tiktok',provider:'miaoshou'}
 assert.ok(validShop({...shop,external_shop_id:'9223372036854775807'}))
 assert.ok(!validShop({...shop,external_shop_id:'9223372036854775808'}))
 const attrs=['1','2'].map(attrId=>({attrId,requiredRegions:attrId==='1'?['TH']:[],valueIdAndRequiredAttrIdsMap:{x:['2','1']},valueIdAndRequiredCertificationIdsMap:{x:['C']}}))
 const choices={product:{1:['x'],2:['x']}}
 for(const id of [1,2]){
  assert.deepEqual([...requiredAttributes(attrs,choices)],['1','2'])
  assert.deepEqual(requiredCertificates(attrs,choices),['C'])
  choices.product[id]=[]
 }
 assert.deepEqual([...requiredAttributes(attrs,choices)],['1'])
 assert.deepEqual(requiredCertificates(attrs,choices),[])
})
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
const ts=stripTypeScriptTypes(readFileSync(new URL('../../renderer/catalog/listing.ts',import.meta.url),'utf8')).replace("'./tk'","'"+new URL('../../renderer/catalog/tk.ts',import.meta.url).href+"'")
 .replace("'../../workbench/composition-layout.mjs'","'"+new URL('../../workbench/composition-layout.mjs',import.meta.url).href+"'")
const {verifyCertificate,resolvePrice,plainRows}=await import('data:text/javascript;base64,'+Buffer.from(ts).toString('base64'))
test('认证材料严格匹配组织店铺类目和期限',()=>{
 const file={organization:'o',shop:'s',cid:'c',id:'id',type:'PDF',url:'https://test.invalid/f',expiration:'2026-12-01T00:00:00Z'}
 const now=Date.parse(file.expiration)-1000
 assert.ok(verifyCertificate(file,'o','s','c',now))
 for(const patch of [{organization:'other'},{cid:'other'},{type:'EXE'},{expiration:new Date(now).toISOString()}])assert.equal(verifyCertificate({...file,...patch},'o','s','c',now),false)
})
test('同色原样选色图复用与价格顺序',()=>{
 const attrs={plain_colors:['white'],plain_options:{white:{image:'w',sizes:['100','110'],price:'78',stock:0}}}
 const material={asset_id:'w',color_code:'white',processing:'original'}
 assert.throws(()=>plainRows(attrs,[{...material,processing:'print'}]))
 assert.deepEqual(plainRows(attrs,[material]).map(r=>r.asset_id),['w','w'])
 for(const [draft,shop,want] of [['','',78],['88','',88],['88','90',90]])assert.equal(Number(resolvePrice('77','78',draft,shop,'THB').amount),want)
 assert.throws(()=>resolvePrice('77','','','',''))
})
import {checkOutput} from '../../workbench/composition.cjs'
test('主图、选色和长详情在上传前按登记规格核对',()=>{
 for(const kind of ['main','sku','detail']){
  checkOutput(kind,1000,1000,1999999,72)
  assert.throws(()=>checkOutput(kind,1000,1000,2000000,150),/size/)
  assert.throws(()=>checkOutput(kind,1000,1000,10,151),/density/)
 }
 checkOutput('detail',1000,2000,1000,96)
 assert.throws(()=>checkOutput('main',1500,1500,1000,96),/dimensions/)
})
