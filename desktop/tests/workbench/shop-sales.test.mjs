import test from 'node:test'
import assert from 'node:assert/strict'
import {shopSalePlan,shopListingAttributes} from '../../renderer/catalog/tk.ts'

const rows=[{sku:'S+darkblue+110+@1',color_code:'darkblue',size_code:'110'}]
const sample={shop:'12',cid:'20',style:'S',colors:{darkblue:{name:'สีน้ำเงินเข้ม',id:'c'}},sizes:{110:{name:'110 (เด็ก)',id:'s'}},keys:[';s;c;']}
test('同店同类目按本稿子集选值，保留样板尺码描述和本稿色图索引',()=>{
 const plan=shopSalePlan(sample,'12','20','S',rows)
 assert.equal(plan.skuPropertyList[1].attrValueList[0].attrValue,'110 (เด็ก)')
 assert.deepEqual(plan.skuImageColorByValue,{c:'darkblue'})
 assert.equal(plan.choices.color.values.darkblue,'c')
})
test('缺失或歧义组合、跨类目、跨店和跨款均不回退到第一家店',()=>{
 for(const keys of [[],[';x;s;'],[';c;s;',';s;c;']]){
  assert.throws(()=>shopSalePlan({...sample,keys},'12','20','S',rows))
 }
 for(const [shop,cid,style] of [['11','20','S'],['12','21','S'],['12','20','S2']]){
  assert.throws(()=>shopSalePlan(sample,shop,cid,style,rows))
 }
 const attrs={miaoshou:{cid:'20'},miaoshou_metadata:{site:'TH',cid:'20',warehouses:{12:'9'},shop_sales:{12:sample}}}
 assert.throws(()=>shopListingAttributes(attrs,'13','S',rows))
 assert.throws(()=>shopListingAttributes(attrs,'12','S',[{...rows[0],color_code:'blue'}]))
 assert.deepEqual(attrs.miaoshou,{cid:'20'})
})
