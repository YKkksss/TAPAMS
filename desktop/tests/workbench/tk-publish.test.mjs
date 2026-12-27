import test from 'node:test'
import assert from 'node:assert/strict'
import {buildAttributes,buildSKUMap,configForDraft,suggest,validShop,warehouses,normalizeAttribute,ensureSalesMappings,sampleMappingsComplete} from '../../renderer/catalog/tk.ts'

const d={variants:[{color_code:'BK',color_label:'黑色',size_code:'M',size_label:'M'},{color_code:'WH',color_label:'白色',size_code:'M',size_label:'M'}]}
const sales=[
  {attrId:'10',name:'Color',values:[{id:'9012345678901234567',name:'Black',valueNameAlias:'黑'},{id:'8',name:'White',valueNameAlias:'白色'}]},
  {attrId:'11',name:'Size',values:[{id:'12',name:'M'}]}
]
const products=[{attrId:'23',name:'Material',isMandatory:true,values:[{id:'3',name:'Cotton'},{id:'4',name:'Other'}]}]
function fixture(){
  const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{23:['3']}}
  for(const axis of ['color','size'])suggest(d,axis,sales,choices[axis])
  return choices
}
test('只用稿件实际规格生成 SKU，保留长编号和分店库存',()=>{
  const choices=fixture()
  const raw=buildAttributes(d,sales,products,choices)
  const config=configForDraft({miaoshou:raw,miaoshou_metadata:{version:2,stock:5,choices,warehouses:{1:'9876543210123456789',2:'30'}}},[{...d.variants[0],sku:'test+@1'}],99,0.25)
  assert.deepEqual(Object.keys(config.skuMap),[';12;9012345678901234567;'])
  const sku=Object.values(config.skuMap)[0]
  assert.deepEqual(sku.shopIdToWarehouseIdAndStockMap,{1:{'9876543210123456789':'5'},2:{30:'5'}})
  assert.equal(sku.itemNum,'test+@1')
  assert.equal(config.skuPropertyList[0].attrValueList.length,1)
  assert.equal(config.productAttributes[0].attributeValues[0].valueId,'3')
})
test('缺失、重复及多选非法不允许保存',()=>{
  const c=fixture()
  c.product[23]=[]
  assert.throws(()=>buildAttributes(d,sales,products,c),/必填/)
  c.product[23]=['3','4']
  assert.throws(()=>buildAttributes(d,sales,products,c),/重新选择/)
  c.product[23]=['3']
  c.color.values.WH=c.color.values.BK
  assert.throws(()=>buildAttributes(d,sales,products,c),/重复/)
  assert.doesNotThrow(()=>buildSKUMap([{sku:'a',color_code:'X',size_code:'M'}],c,{},1,2,3))
})
test('兼容妙手销售属性值字段并自动匹配常见颜色',()=>{
  const normalized=normalizeAttribute({attrId:'10',name:'Color',attrValueList:[
    {attrValueId:'1',attrValue:'Navy Blue'},
    {attrValueId:'2',attrValue:'Apricot'}
  ]})
  assert.deepEqual(normalized.values.map(v=>[v.id,v.name]),[['1','Navy Blue'],['2','Apricot']])
  const d2={variants:[
    {color_code:'darkblue',color_label:'darkblue',size_code:'100',size_label:'100'},
    {color_code:'apricot',color_label:'apricot',size_code:'100',size_label:'100'}
  ]}
  const attrs=[{attrId:'10',name:'Color',values:[
    {id:'1',name:'Navy Blue'},{id:'2',name:'Apricot'}
  ]},{attrId:'11',name:'Size',values:[{id:'3',name:'100'}]}]
  const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}
  suggest(d2,'color',attrs,choices.color)
  suggest(d2,'size',attrs,choices.size)
  assert.equal(choices.color.attr,'10')
  assert.deepEqual(choices.color.values,{darkblue:'1',apricot:'2'})
  assert.equal(choices.size.attr,'11')
  assert.equal(choices.size.values['100'],'3')
})
test('妙手没有销售值字典时沿用商品库规格并生成稳定编号',()=>{
  const product={variants:[
    {color_code:'black',color_label:'black',size_code:'100',size_label:'100'},
    {color_code:'white',color_label:'white',size_code:'110',size_label:'110'}
  ]}
  const sales=[{attrId:'10',name:'Color',values:[]},{attrId:'11',name:'Size',values:[]}]
  const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}
  const result=buildAttributes(product,sales,[],choices)
  assert.equal(result.skuPropertyList[0].attrValueList[0].attrValue,'black')
  assert.equal(result.skuPropertyList[1].attrValueList[0].attrValue,'100')
  assert.match(result.skuPropertyList[0].attrValueList[0].attrValueId,/^\d{18}$/)
  assert.equal(result.skuPropertyList[0].attrValueList[0].attrValueId,
    buildAttributes(product,sales,[],{color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}).skuPropertyList[0].attrValueList[0].attrValueId)
  const skuMap=buildSKUMap(product.variants.map(v=>({...v,sku:v.color_code+'+'+v.size_code})),choices,{},1,88,0.3)
  assert.equal(Object.keys(skuMap).length,2)
})
test('店铺和仓库必须属于本店且授权有效',()=>{
  const s={platform:'tiktok',site:'TH',provider:'miaoshou',enabled:true,auth_state:'active',external_shop_id:'10'}
  assert.ok(validShop(s))
  for(const change of [{site:'US'},{platform:'shopee'},{removed:true},{auth_state:'unknown'},{auth_expires_at:'2000-01-01'}])assert.ok(!validShop({...s,...change}))
  const data={shopWarehouseList:[{shopId:10,warehouseList:[{warehouseId:'7',warehouseName:'旧仓',warehouseEffectStatus:'inactive',isDefault:'1'},{shopId:'11',warehouseId:'3',warehouseName:'异店'}]}]}
  assert.equal(warehouses(data,'10').length,1)
  assert.ok(warehouses(data,'10')[0].disabled)
})
test('旧样板按商品库名称迁移颜色尺码，完整后继续沿用样板组合',()=>{
 const product={variants:[
  {color_code:'black',color_label:'黑色',size_code:'M',size_label:'M'},
  {color_code:'white',color_label:'白色',size_code:'M',size_label:'M'}
 ]}
 const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}
 const sampleAxes=[
  {attrId:'100000',name:'颜色',values:[{id:'blk01',name:'Black'},{id:'wht01',name:'White'}]},
  {attrId:'100007',name:'尺码',values:[{id:'sizeM',name:'M'}]}
 ]
 const keys=[';blk01;sizeM;',';wht01;sizeM;']
 ensureSalesMappings(product,sampleAxes,choices,keys,sampleAxes)
 assert.deepEqual(choices.color.values,{black:'blk01',white:'wht01'})
 assert.equal(choices.size.values.M,'sizeM')
 assert.equal(sampleMappingsComplete(product,choices,keys),true)
})
test('不完整旧样板配置回退商品库稳定编号，不再抛出 SKU 映射错误',()=>{
 const product={variants:[{color_code:'black',color_label:'黑色',size_code:'M',size_label:'M'}]}
 const choices={color:{attr:'100000',values:{}},size:{attr:'100007',values:{}},product:{}}
 const attrs={miaoshou:{cid:'1201296',skuPropertyList:[
  {attrId:'100000',attrName:'颜色',attrValueList:[{attrValueId:'oldBlack',attrValue:'黑色'}]},
  {attrId:'100007',attrName:'尺码',attrValueList:[{attrValueId:'oldM',attrValue:'M'}]}
 ]},miaoshou_metadata:{version:2,stock:5,choices,warehouses:{'20027987':'warehouse-1'},sample_cid:'1201296',sample_shop:'20027987',sample_keys:[';oldBlack;oldM;']}}
 const config=configForDraft(attrs,[{...product.variants[0],sku:'black+M'}],99,0.25)
 assert.equal(Object.keys(config.skuMap).length,1)
 assert.match(Object.keys(config.skuMap)[0],/^;\d+;\d+;$/)
})
