import test from 'node:test'
import assert from 'node:assert/strict'
import {inheritProductChoices,buildProductAttributes,buildAttributes,buildSKUMap,configForDraft,suggest,validShop,warehouses,normalizeAttribute,ensureSalesMappings,sampleMappingsComplete,matchSampleColors,sampleVariants,previousSales,reuseSales,saleOptionLabel,needsThaiSales} from '../../renderer/catalog/tk.ts'

const d={variants:[{color_code:'BK',color_label:'黑色',size_code:'M',size_label:'M'},{color_code:'WH',color_label:'白色',size_code:'M',size_label:'M'}]}
const sales=[
  {attrId:'10',name:'Color',values:[{id:'9012345678901234567',name:'Black',valueNameAlias:'黑'},{id:'8',name:'White',valueNameAlias:'白色'}]},
  {attrId:'11',name:'Size',values:[{id:'12',name:'M'}]}
]
const products=[{attrId:'23',name:'Material',isMandatory:true,values:[{id:'3',name:'Cotton'},{id:'4',name:'Other'}]}]
test('同名属性按各自编号继承，保留手动清空并拦截过期值',()=>{
  const choices={product:{24:[]}}
  const field=id=>({attributeId:id,attributeValues:[{valueId:'3'}]})
  inheritProductChoices(choices,[field('23'),field('24'),{attributeId:'25',attributeValues:[{valueName:'自定义'}]}])
  assert.deepEqual(choices.product,{23:['3'],24:[]})
  const fields=[...products,{...products[0],attrId:'24',isMandatory:false}]
  assert.deepEqual(buildProductAttributes(fields,choices).map(a=>a.attributeId),['23'])
  choices.product[23]=['99']
  assert.throws(()=>buildProductAttributes(fields,choices),/23/)
})
function fixture(){
  const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{23:['3']}}
  for(const axis of ['color','size'])suggest(d,axis,sales,choices[axis])
  return choices
}
test('只用稿件实际规格生成 SKU，保留长编号和分店库存',()=>{
  const choices=fixture()
  const raw=buildAttributes(d,sales,products,choices)
  const config=configForDraft({miaoshou:raw,miaoshou_metadata:{version:2,sales_mapping_source:'miaoshou_category',stock:5,choices,warehouses:{1:'9876543210123456789',2:'30'}}},[{...d.variants[0],sku:'test+@1'}],99,0.25)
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
  assert.throws(()=>buildSKUMap([{sku:'a',color_code:'X',size_code:'M'}],c,{},1,2,3),/官方颜色和尺码 ID/)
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
test('空字典兼容旧字段，保留长编号，多个来源不混用',()=>{
  const attr={attrId:'100000',name:'Color',values:[],attrValueList:[{attrValueId:'',attrValue:'无效'}],
    attributeValues:[{attributeValueId:'9123456789012345678',attributeValueName:'Apricot'}]}
  const normalized=normalizeAttribute(attr)
  assert.equal(normalized.values[0].id,'9123456789012345678')
  assert.equal(normalized.values[0].name,'Apricot')
  assert.deepEqual(normalizeAttribute({...attr,values:[{id:'9',name:'Black'}]}).values.map(v=>v.id),['9'])
  assert.equal(normalizeAttribute({attrId:'1',values:[{id:Number.MAX_SAFE_INTEGER+1,name:'丢失精度'}]}).values.length,0)
})
test('同名样板值不取第一项，已排除的 SKU 不要求匹配，双向组合冲突时阻断',()=>{
  const product={...d,attributes:{excluded_variants:['WH+M']}}
  const sample=[{attrId:'100000',name:'颜色',values:[{id:'a',name:'Black'},{id:'b',name:'黑色'}]},
    {attrId:'100007',name:'尺码',values:[{id:'m',name:'M'}]}]
  const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}
  const keys=[';a;m;',';b;m;']
  ensureSalesMappings(product,sample,choices,keys,sample)
  assert.deepEqual(choices.color.values,{})
  choices.color.values.BK='b'
  assert.ok(sampleMappingsComplete(product,choices,keys))
  assert.ok(!sampleMappingsComplete(product,choices,[...keys,';m;b;']))
})
test('纯数字样板也不能跨店沿用或在缺少组合时自动拼键',()=>{
  const choices=fixture()
  const raw={...buildAttributes(d,sales,products,choices),cid:'20'}
  const meta={version:2,sales_mapping_source:'miaoshou_category',stock:5,choices,warehouses:{1:'2'},sample_shop:'9',sample_cid:'20',sample_keys:[';8;12;']}
  const build=()=>configForDraft({miaoshou:raw,miaoshou_metadata:meta},[{...d.variants[0],sku:'test'}],99,0.25)
  assert.throws(build,/店铺或类目/)
  meta.sample_shop='1'
  assert.throws(build,/样板缺少/)
})
test('妙手没有销售值字典时必须阻断，不能生成本地伪编号',()=>{
  const product={variants:[
    {color_code:'black',color_label:'black',size_code:'100',size_label:'100'},
    {color_code:'white',color_label:'white',size_code:'110',size_label:'110'}
  ]}
  const sales=[{attrId:'10',name:'Color',values:[]},{attrId:'11',name:'Size',values:[]}]
  const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}
  assert.throws(()=>buildAttributes(product,sales,[],choices),/未匹配妙手官方销售规格/)
  assert.throws(()=>buildSKUMap(product.variants.map(v=>({...v,sku:v.color_code+'+'+v.size_code})),choices,{},1,88,0.3),/官方颜色和尺码 ID/)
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
test('不完整旧样板配置必须阻断，不能回退本地伪编号',()=>{
 const product={variants:[{color_code:'black',color_label:'黑色',size_code:'M',size_label:'M'}]}
 const choices={color:{attr:'100000',values:{}},size:{attr:'100007',values:{}},product:{}}
 const attrs={miaoshou:{cid:'1201296',skuPropertyList:[
  {attrId:'100000',attrName:'颜色',attrValueList:[{attrValueId:'oldBlack',attrValue:'黑色'}]},
  {attrId:'100007',attrName:'尺码',attrValueList:[{attrValueId:'oldM',attrValue:'M'}]}
 ]},miaoshou_metadata:{version:2,stock:5,choices,warehouses:{'20027987':'warehouse-1'},sample_cid:'1201296',sample_shop:'20027987',sample_keys:[';oldBlack;oldM;']}}
 assert.throws(()=>configForDraft(attrs,[{...product.variants[0],sku:'black+M'}],99,0.25),/销售规格不是妙手官方 ID/)
})

test('本店短袖按中文样板匹配 17 项，保留每个 SKU 的实际键顺序和本稿数据',()=>{
 const colors=['black','white','lightgrey','apricot','pink','purple','red','darkbrown','green','darkblue']
 const names=['黑色','白色','浅灰色','米色','粉色','紫色','红色','棕色','绿色','蓝色']
 const sizes=['100','110','120','130','140','150','160']
 const colorIds=colors.map((_,i)=>i===3?'0012345678':'c0ffee'+i)
 const sizeIds=sizes.map(size=>'d00d'+size)
 const rows=colors.flatMap((color_code,i)=>sizes.map((size_code,j)=>({
  color_code,size_code,sku:'DS01+'+color_code+'+'+size_code+'+@000001',
  key:(i+j)%2?';'+colorIds[i]+';'+sizeIds[j]+';':';'+sizeIds[j]+';'+colorIds[i]+';'
 })))
 const product={style_code:'DS01',site:'TH',variants:rows}
 const sample=sampleVariants({shopId:20027987,cid:1201296,skuPropertyList:[
  {attrId:100007,attrName:'尺码',attrValueList:sizes.map((attrValue,i)=>({attrValue,attrValueId:sizeIds[i]}))},
  {attrId:100000,attrName:'颜色',attrValueList:names.map((attrValue,i)=>({attrValue,attrValueId:colorIds[i]})).reverse()}
 ],skuMap:Object.fromEntries(rows.map(r=>[r.key,{stock:555,itemNum:'OLD'}]))})
 const choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}}
 ensureSalesMappings(product,sample.sample_axes,choices,sample.sample_keys,sample.sample_axes)
 assert.equal(Object.keys(choices.color.values).length,7)
 matchSampleColors(product,sample,choices.color)
 assert.deepEqual(colors.map(c=>choices.color.values[c]),colorIds)
 assert.deepEqual(sizes.map(s=>choices.size.values[s]),sizeIds)
 assert.ok(sampleMappingsComplete(product,choices,sample.sample_keys))
 const scope={shop:'20027987',cid:'1201296'}
 const raw={...buildAttributes(product,sample.sample_axes,[],choices,sample.sample_keys,true),cid:scope.cid}
 const meta={...sample,version:2,site:'TH',cid:scope.cid,shop_ids:[scope.shop],sales_mapping_source:'miaoshou_category',choices,warehouses:{20027987:'42'},stock:6}
 const cfg=configForDraft({miaoshou:raw,miaoshou_metadata:meta},rows,88,0.3)
 const thai=['สีดำ','สีขาว','สีเทาอ่อน','สีเบจ','สีชมพู','สีม่วง','สีแดง','สีน้ำตาล','สีเขียว','สีน้ำเงิน']
 assert.deepEqual(cfg.skuPropertyList,[
  {attrId:'100000',attrName:'สี',attrValueList:thai.map((attrValue,i)=>({attrValue,attrValueId:colorIds[i]}))},
  {attrId:'100007',attrName:'ขนาด',attrValueList:sizes.map((attrValue,i)=>({attrValue,attrValueId:sizeIds[i]}))}
 ])
 assert.equal(needsThaiSales(raw),false)
 assert.equal(needsThaiSales(buildAttributes(product,sample.sample_axes,[],choices,sample.sample_keys)),true)
 assert.deepEqual(sample.sample_axes[0].values.map(v=>v.name),[...names].reverse())
 const source=sampleVariants({...cfg,shopId:scope.shop})
 const blank=()=>({color:{attr:'',values:{}},size:{attr:'',values:{}},product:{}})
 const matched=blank()
 ensureSalesMappings(product,source.sample_axes,matched,source.sample_keys,source.sample_axes)
 matchSampleColors(product,source,matched.color)
 assert.deepEqual(matched,choices)
 assert.deepEqual(source.sample_axes[0].values.map(v=>saleOptionLabel('color',v).split(' · ')[0]),names)
 const attrs={miaoshou:raw,miaoshou_metadata:meta}
 const official=sample.sample_axes.map(a=>({...a,values:[]}))
 const prior=previousSales(attrs,scope.shop,scope.cid)
 assert.deepEqual(reuseSales(product,official,blank(),prior),choices)
 assert.equal(previousSales(attrs,'9',scope.cid),undefined)
 assert.equal(previousSales(attrs,scope.shop,'21'),undefined)
 assert.equal(previousSales({...attrs,pending_tk:{}},scope.shop,scope.cid),undefined)
 const cleared=blank()
 cleared.color.values.black=''
 assert.equal(reuseSales(product,official,cleared,prior),undefined)
 for(const keys of [sample.sample_keys.slice(1),[...sample.sample_keys,';'+colorIds[0]+';'+sizeIds[0]+';']]){
  assert.equal(reuseSales(product,official,blank(),{...prior,sample:{...prior.sample,sample_keys:keys}}),undefined)
 }
 assert.equal(Object.keys(cfg.skuMap).length,70)
 for(const row of rows){
  assert.equal(cfg.skuMap[row.key].itemNum,row.sku)
  assert.equal(cfg.skuMap[row.key].stock,6)
  assert.deepEqual(cfg.skuMap[row.key].shopIdToWarehouseIdAndStockMap,{20027987:{42:'6'}})
 }
 assert.equal(raw.skuImageColorByValue[colorIds[3]],'apricot')
 assert.equal(raw.skuImageColorByValue[colorIds[7]],'darkbrown')
 assert.equal(raw.skuImageColorByValue[colorIds[9]],'darkblue')
})

test('未知颜色禁止猜译或套用其他颜色，非泰国站保持原值',()=>{
 const product={site:'TH',variants:[{color_code:'BK',size_code:'M'}]}
 const attrs=[{attrId:'100000',name:'颜色',values:[{id:'001',name:'Special ink'}]},
  {attrId:'100007',name:'尺码',values:[{id:'002',name:'M'}]}]
 const choices={color:{attr:'100000',values:{BK:'001'}},size:{attr:'100007',values:{M:'002'}},product:{}}
 assert.throws(()=>buildAttributes(product,attrs,[],choices,[],true),/未找到泰语颜色名称/)
 assert.equal(buildAttributes({...product,site:'VN'},attrs,[],choices,[],true).skuPropertyList[0].attrValueList[0].attrValue,'Special ink')
})

test('本款颜色对应不跨店、站点、类目或款号，不抢占手选与歧义值',()=>{
 const d={style_code:'DS01',site:'TH',variants:[{color_code:'apricot'}]}
 const sample={sample_shop:'20027987',sample_cid:'1201296',sample_axes:[{attrId:'100000',values:[{id:'m',name:'米色'}]}]}
 const match=(product,source,values={})=>{
  matchSampleColors(product,source,{attr:'100000',values})
  return values
 }
 assert.deepEqual(match(d,sample),{apricot:'m'})
 for(const patch of [{sample_shop:'9'},{sample_cid:'30'}])assert.deepEqual(match(d,{...sample,...patch}),{})
 for(const patch of [{style_code:'LM03'},{site:'VN'}])assert.deepEqual(match({...d,...patch},sample),{})
 for(const values of [{apricot:'manual'},{apricot:''},{other:'m'}])assert.deepEqual(match(d,sample,{...values}),values)
 sample.sample_axes[0].values.push({id:'other',name:'米色'})
 assert.deepEqual(match(d,sample),{})
})
