import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import {createComposition,render} from '../../workbench/composition.cjs'
import {plan,shopPlan,partCoverage} from '../../workbench/composition-layout.mjs'
import {presets,printParts,bindParts,partProblem,initialParts,needsPartCode,draftParts} from '../../workbench/print-parts.mjs'

const adjust={original:false,scale:100,x:0,y:0}
const prints=['100011','100012'].map(print_code=>({
 version_id:randomUUID(),print_code,origin:'uploaded',state:'approved',review_decision:'approve',face_mode:'front',
 faces:[{side:'front',art_asset_id:randomUUID()}]
}))
const region=(part,x)=>({part,side:'front',placement:{x,y:.3,width:.12,height:.12,rotation_deg:0}})
const regions=[region('前胸大图',.4),region('左胸小标',.6),region('袖口',.1),region('袖口',.8)]
const slot=(kind,color_code)=>({id:randomUUID(),base_asset_id:randomUUID(),slot_key:kind+color_code,kind,color_code,processing:'print',regions})
const template={template_version_id:randomUUID(),slots:[slot('main',''),slot('sku','red'),slot('sku','blue'),{...slot('detail',''),processing:'original',regions:[region('不可用',.2)]}]}
const choice=(part,index=0)=>({part,side:'front',version_id:prints[index].version_id,source_side:'front'})
const parts=[choice('左胸小标'),choice('袖口',1)]
const colors=['red','blue']
test('前下摆保留原名，左前下摆和右前下摆可各自指定正面印花',()=>{
 const names=['前下摆','左前下摆','右前下摆']
 assert.deepEqual(presets.filter(p=>p.part.endsWith('下摆')),names.map(part=>({part,side:'front'})))
 const hems={...template,slots:template.slots.slice(0,3).map(s=>({...s,regions:names.map((part,i)=>region(part,.1+.25*i))}))}
 const design=bindParts(hems,prints[0],[choice(names[1]),choice(names[2],1)],prints)
 assert.deepEqual(plan(hems,design,colors,adjust)[0].transforms.map(t=>[t.region_index,t.print_code]),[[1,'100011'],[2,'100012']])
})
test('部位面板包含十预设和自定义部位，按底图去重计数并核对颜色，不启用原图或坏框',()=>{
 const sample={slots:[
  {...slot('sku','red'),regions:{placements:regions}},
  {...slot('sku','blue'),regions:[region('前胸大图',.3),region('左胸小标',1.2)]},
  {...slot('detail',''),regions:[region('左袖',.2)],processing:'original'}
 ]}
 const all=partCoverage(sample,colors)
 assert.deepEqual(all.map(r=>r.part.part),[...presets.map(p=>p.part),'袖口'])
 assert.equal(all[0].count,2)
 assert.deepEqual(all[1].missing,['blue'])
 assert.equal(all.at(-1).count,1)
 assert.equal(all.find(r=>r.part.part==='左袖').drawn,false)
 assert.deepEqual(partCoverage(sample,['red'])[1].missing,[])
 const legacy=partCoverage({slots:[{regions:[{side:'back',x:0,y:0,width:.3,height:.3}]}]},colors)
 assert.deepEqual(legacy.filter(r=>r.drawn).map(r=>r.part.part),['后背大图'])
})
test('只列实际画好的部位，默认仅前胸，明确取消后不能生成，旧模板仍使用全部原框',()=>{
 assert.deepEqual(printParts(template).map(p=>p.part),['前胸大图','左胸小标','袖口'])
 assert.deepEqual(initialParts(template,prints[0]),[choice('前胸大图')])
 assert.equal(needsPartCode([choice('前胸大图')],prints[0]),false)
 assert.equal(needsPartCode([choice('左胸小标')],prints[0]),true)
 assert.deepEqual(plan(template,prints[0],colors,adjust)[0].transforms.map(t=>t.region_index),[0])
 assert.ok(partProblem([],prints[0]))
 assert.throws(()=>bindParts(template,prints[0],[],prints),/parts/)
 const legacy={slots:[{...slot('main',''),regions:regions.map(({side,placement})=>({side,placement}))}]}
 assert.equal(plan(legacy,prints[0],colors,adjust)[0].transforms.length,4)
})
test('多个部位单独指定印花，预览、颜色图、高清图片、生产快照和重新打开一致',async()=>{
 const design=bindParts(template,prints[0],parts,prints)
 const images=shopPlan(template,design,colors,adjust)
 const first=images[0]
 assert.deepEqual(first.transforms.map(t=>t.region_index),[1,2,3])
 assert.deepEqual(first.transforms.map(t=>t.print_code),['100011','100012','100012'])
 assert.equal(images.length,4)
 assert.equal(images[3].original,true)
 assert.deepEqual(draftParts({images}).map(p=>p.part),['左胸小标','袖口'])
 const frozen={...prints[0],faces:[{...prints[0].faces[0],quality:{print_parts:design.parts}}]}
 assert.deepEqual(plan(template,frozen,colors,adjust)[1].transforms,first.transforms)
 const solid=background=>sharp({create:{width:100,height:100,channels:3,background}}).png().toBuffer()
 const art={[prints[0].faces[0].art_asset_id]:await solid('red'),[prints[1].faces[0].art_asset_id]:await solid('blue')}
 const jpg=await render(await solid('white'),art,first.transforms)
 const bytes=await sharp(jpg).removeAlpha().raw().toBuffer()
 const rgb=x=>[...bytes.subarray((360000+x)*3,(360000+x)*3+3)]
 assert.ok(rgb(460).every(v=>v>240))
 assert.ok(rgb(660)[0]>230&&rgb(660)[2]<20)
 assert.ok(rgb(160)[2]>230&&rgb(860)[2]>230)
})
test('缺少颜色部位、重复部位、伪造图源和已拒绝印花在入队前拦截',()=>{
 const design=bindParts(template,prints[0],parts,prints)
 const bad={slots:template.slots.slice(1).map(s=>s.color_code==='blue'?{...s,regions:[regions[1]]}:s)}
 assert.throws(()=>shopPlan(bad,design,colors,adjust),e=>e.missing.includes('blue 袖口'))
 assert.throws(()=>bindParts(template,prints[0],[parts[0],parts[0]],prints),/parts/)
 assert.throws(()=>bindParts(template,prints[0],[choice('不存在')],prints),/parts/)
 assert.throws(()=>bindParts(template,prints[0],parts,[prints[0],{...prints[1],review_decision:'reject'}]),/approval/)
 assert.notEqual(bindParts(template,prints[0],[{...parts[0],art_asset_id:'bad'}],prints).parts[0].art_asset_id,'bad')
})
test('两家店共享同一组合编号，提交只引用原版本，未确认时不发号',async()=>{
 const jobs=[],calls=[]
 const stores=['a','b'].map((shop,i)=>({shop,template:template.template_version_id,colors:[colors[i]],sizes:['100'],cid:'91',name:shop,description:'商品 {print_code}'}))
 const api=async(route,method,body)=>{
  if(route.includes('/shop-catalog?'))return {revision:1,shops:stores}
  if(route.startsWith('/styles/'))return [template]
  if(route.startsWith('/designs?'))return prints
  if(route==='/designs/pair'){calls.push(body);return {version_id:randomUUID(),print_code:'100099'}}
  throw Error(route)
 }
 const run=createComposition({api,allowed:()=>true,signal:AbortSignal.abort()},jobs,()=>{})
 const input={op:'create',style:randomUUID(),stores:['a','b'],catalogRevision:1,colors,adjust,pairs:[{design:prints[0].version_id,template:template.template_version_id,parts}]}
 assert.equal((await run(input)).error,'parts')
 const duplicate={...input.pairs[0],design:prints[1].version_id,parts:parts.slice().reverse()}
 assert.equal((await run({...input,confirmPair:true,pairs:[...input.pairs,duplicate]})).error,'duplicate')
 assert.equal(calls.length,0)
 assert.deepEqual(await run({...input,confirmPair:true}),{count:2})
 assert.deepEqual(calls,[{confirm:true,parts}])
 assert.equal(jobs.length,2)
 assert.ok(jobs.every(j=>j.draft.print_code==='100099'&&j.draft.description_th==='商品 100099'))
})
