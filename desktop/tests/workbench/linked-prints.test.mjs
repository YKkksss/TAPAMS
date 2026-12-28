import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presets,matchingChoices,linkedPrints,linkGroup,initialParts,bindParts,needsPartPicker,facePart} from '../../workbench/print-parts.mjs'

const parts=['前胸大图','前下摆','左袖','右袖']
const designs=Array.from({length:20},(_,i)=>({
 version_id:'v'+i,origin:'generated',state:'candidate',face_mode:'front',
 faces:[{side:'front',art_asset_id:'a'+i,region:{part:parts[i%4],revision:1,link_group:'g'+Math.floor(i/4)}}]
}))
const template={slots:[{regions:presets}]}
test('十个固定部位与历史正背面一致，历史稿恢复时不使用后改的部位',()=>{
 assert.deepEqual(presets.map(p=>p.part),['前胸大图','左胸小标','右胸小标','前下摆','左前下摆','右前下摆','后背大图','后领小标','左袖','右袖'])
 assert.equal(facePart({side:'back'}),'后背大图')
 assert.equal(initialParts(template,designs[2])[0].part,'左袖')
 assert.equal(initialParts(template,designs[2],true)[0].part,'前胸大图')
 const legacy={slots:[{regions:[{side:'front'}]}]}
 assert.equal(needsPartPicker(legacy,designs[2]),true)
 assert.deepEqual(initialParts(legacy,designs[2]),[])
})
test('未审核和未发号也按裂变组次关联，缺一张不串组，补齐后恢复',()=>{
 for(let i=0;i<20;i+=4){
  const selected=[designs[i]]
  assert.deepEqual(linkedPrints(designs,selected),designs.slice(i+1,i+4))
  assert.deepEqual(linkedPrints(designs.filter(d=>d!==designs[i+3]),selected),designs.slice(i+1,i+3))
 }
 const unlinked={...designs[0],faces:[{region:{part:'左袖',revision:2},quality:{pair_group_id:'g1',batch_id:'old',variant_no:1}}]}
 assert.equal(linkGroup(unlinked),'')
 assert.deepEqual(linkedPrints(designs,[unlinked]),[])
})
test('组合贴图允许替换、移除关联图，拒绝未审核印花、重复位置和虚构素材',()=>{
 const approved=designs.map((d,i)=>({...d,origin:'extracted',state:'approved',review_decision:'approve',print_code:String(100001+i)}))
 const choices=approved.slice(0,4).flatMap(d=>initialParts(template,d))
 const bind=(list,pool=approved)=>bindParts(template,approved[0],list,pool).parts
 assert.equal(bind(choices).length,4)
 assert.equal(bind(choices.slice(1)).length,3)
 const mapped=matchingChoices(choices,approved[0],approved[4],approved)
 assert.deepEqual(mapped.map(c=>c.version_id),['v4','v5','v6','v7'])
 assert.equal(matchingChoices(choices,approved[0],approved[4],approved.filter(d=>d.version_id!=='v7')),undefined)
 assert.equal(bind(choices.slice(0,2)).length,2)
 const replacement={...choices[1],version_id:'v9',art_asset_id:'unexpected'}
 assert.equal(bind([choices[0],replacement]).find(r=>r.part==='前下摆').art_asset_id,'a9')
 assert.throws(()=>bind(choices,[...approved.slice(0,3),designs[3]]),/approval/)
 assert.throws(()=>bind([...choices,replacement]),/parts/)
})
