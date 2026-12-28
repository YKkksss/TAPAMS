import type {MiaoshouCategoryAttribute as Attribute, Shop} from '../model'
import type {ProductDraft} from './page'
import type {InjectionKey} from 'vue'

export type Data = Record<string,unknown>
export const record = (v:unknown):Data => v && typeof v==='object' && !Array.isArray(v) ? v as Data : {}
export const list = (v:unknown):Data[] => Array.isArray(v) ? v.map(record) : []
export const flag = (v:unknown) => /^(1|true|yes)$/i.test(String(v))
export const label = (a:Attribute) => a.attributeNameAlias || a.name

// 部分快照同时含空 values 和非空旧字段。只取第一组可用的官方值，不拼接不同字典。
export function normalizeAttribute(value:unknown):Attribute|undefined {
  const raw=record(value)
  const attrId=String(raw.attrId??raw.attributeId??'').trim()
  if(!attrId)return
  const name=String(raw.name??raw.attrName??raw.attributeName??'').trim()
  const alias=String(raw.attributeNameAlias??raw.nameAlias??'').trim()
  let values:NonNullable<Attribute['values']>=[]
  for(const field of [raw.values,raw.attrValueList,raw.attributeValues,raw.valueList]){
    values=list(field).flatMap(item=>{
      const key=item.id??item.attrValueId??item.valueId??item.attributeValueId
      if(typeof key!=='string'&&!Number.isSafeInteger(key))return []
      const id=String(key).trim()
      const alias=String(item.valueNameAlias??item.nameAlias??'').trim()
      const name=String(item.name||item.attrValue||item.valueName||item.attributeValueName||alias).trim()
      return id&&name?[{id,name,valueNameAlias:alias||undefined}]:[]
    })
    if(values.length)break
  }
  return {...raw,attrId,name,attributeNameAlias:alias||undefined,values} as Attribute
}

export function normalizeAttributes(values:unknown):Attribute[] {
  return list(values).map(normalizeAttribute).filter((item):item is Attribute=>!!item)
}
export const validShop = (s:Shop) => /^(tk|tiktok([ _]shop)?)$/i.test(s.platform) && s.site.toUpperCase()==='TH' &&
  s.provider==='miaoshou' && s.enabled && s.publish_enabled!==false && !s.removed && s.auth_state==='active' && (!s.auth_expires_at || Date.parse(s.auth_expires_at)>Date.now()) &&
  /^[1-9]\d*$/.test(s.external_shop_id) && s.external_shop_id.length<=19 && BigInt(s.external_shop_id)<=9223372036854775807n

export type Option = {id:string; name:string; disabled?:boolean; primary?:boolean}
export function options(data:unknown,id='id',name='name'):Option[]{
  return list(data).filter(row=>row[id] && row[name] && (typeof row[id]==='string'||Number.isSafeInteger(row[id])))
    .map(row=>({id:String(row[id]),name:String(row[name])}))
}
export function warehouses(data:Data,shop:string):Option[]{
  const row=list(data.shopWarehouseList).find(s=>String(s.shopId)===shop)
  return list(row?.warehouseList).filter(w=>!w.shopId||String(w.shopId)===shop).flatMap(w=>{
    const status=String(w.warehouseEffectStatus??'').toLowerCase()
    const disabled=/^(0|false|disabled|inactive|invalid|expired|ineffective|not_effective|deleted|closed|unavailable)$/.test(status)
    return options([w],'warehouseId','warehouseName').map(o=>({...o,primary:flag(w.isDefault),disabled,
      name:o.name+(flag(w.isDefault)?' · 默认':'')+(disabled?' · 不可用':status&&!/^(1|true|active|effective|available|enabled|normal)$/.test(status)?' · '+status:'')}))
  })
}

export const axes=['color','size'] as const
export type Axis=typeof axes[number]
export type Mapping={attr:string; values:Record<string,string>}
export type Choices={color:Mapping;size:Mapping;product:Record<string,string[]>}
function activeVariants(d:ProductDraft){
  const excluded=d.attributes?.excluded_variants
  return d.variants.filter(v=>!Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code))
}
export function variantOptions(d:ProductDraft,axis:Axis){
  const active=activeVariants(d)
  return Array.from(new Map(active.map(v=>[v[axis+'_code' as 'color_code'|'size_code'],v[axis+'_label' as 'color_label'|'size_label']])).entries(),
    ([code,name])=>({code,name:name||code}))
}

// 工作台名称与泰国站提交名称分开。字典只翻译文字，绝不能用它生成属性值 ID。
const colors=[
  ['black','黑色','สีดำ'],['white','白色','สีขาว'],['red','红色','สีแดง'],
  ['purple','紫色','สีม่วง'],['pink','粉色','สีชมพู','粉红'],['green','绿色','สีเขียว'],
  ['lightgrey','浅灰色','สีเทาอ่อน','lightgray'],['grey','灰色','สีเทา','gray'],
  ['beige','米色','สีเบจ'],['brown','棕色','สีน้ำตาล','咖啡'],['blue','蓝色','สีน้ำเงิน'],
  ['darkblue','深蓝色','สีน้ำเงินเข้ม','藏青','navy','navyblue'],['darkbrown','深棕色','สีน้ำตาลเข้ม'],
  ['apricot','杏色','สีแอปริคอต'],['lightblue','浅蓝色','สีฟ้า'],['khaki','卡其色','สีกากี'],
  ['yellow','黄色','สีเหลือง'],['orange','橙色','สีส้ม'],['royalblue','宝蓝色','สีน้ำเงินรอยัล']
]
const basicColors=new Map<string,string>()
for(const row of colors)for(const word of row)basicColors.set(compact(word).replace(/色$/,''),row[0])
const colorLabels=new Map(colors.map(row=>[row[0],row]))
export function saleOptionLabel(axis:Axis,option:{name:string;valueNameAlias?:string}){
  const row=axis==='color'&&colorLabels.get(colorName(option.name))
  if(row)return row[1]+' · '+row[0]
  return [...new Set([option.name,option.valueNameAlias].filter(Boolean))].join(' · ')
}
export function saleAxisLabel(a:Attribute){
  if(a.attrId==='100000')return '颜色 · Color'
  if(a.attrId==='100007')return '尺码 · Size'
  return label(a)
}
export function suggest(d:ProductDraft,axis:Axis,attrs:Attribute[],mapping:Mapping){
  const re=axis==='color'?/^(颜色|颜色分类|colou?r|สี)$/i:/^(尺码|尺寸|size|ขนาด)$/i
  const matches=attrs.filter(a=>re.test(a.name)||re.test(a.attributeNameAlias||''))
  if(!mapping.attr &&  matches.length===1) mapping.attr=matches[0].attrId
  const attr=attrs.find(a=>a.attrId===mapping.attr)
  const norm=(s:string)=>axis==='size'?compact(s):colorName(s)
  for(const {code,name} of variantOptions(d,axis)){
    if(Object.hasOwn(mapping.values,code)) continue
    const candidates=attr?.values?.filter(v=>[v.name,v.valueNameAlias].some(s=>s&&norm(s)===norm(name)))
    if(candidates?.length===1&&!Object.values(mapping.values).includes(candidates[0].id))mapping.values[code]=candidates[0].id
  }
}

function compact(s:string){return s.trim().toLowerCase().replace(/[\s_-]+/g,'')}
export function colorName(s:string){
  const key=compact(s).replace(/色$/,'')
  return basicColors.get(key)??key
}

// 运营已确认的同款样板用色，仅在该店该类目的短袖上补空缺，值 ID 始终取自样板。
const shirtColors=new Map([['apricot','beige'],['darkbrown','brown'],['darkblue','blue']])
function isShirtSample(d:ProductDraft,shop:string,cid:string){
  return d.site==='TH'&&d.style_code?.trim().toUpperCase()==='DS01'&&shop==='20027987'&&cid==='1201296'
}
export function matchSampleColors(d:ProductDraft,sample:ReturnType<typeof sampleVariants>,mapping:Mapping){
  if(!sample||!isShirtSample(d,sample.sample_shop,sample.sample_cid)||mapping.attr!=='100000')return
  const values=sample.sample_axes.find(a=>a.attrId===mapping.attr)?.values||[]
  const used=new Set(Object.values(mapping.values))
  const colors=variantOptions(d,'color')
  for(const {code,name} of colors){
    if(Object.hasOwn(mapping.values,code))continue
    const target=shirtColors.get(compact(code))
    if(!target)continue
    // 精确值优先；同名多值、独立米色/棕色/蓝色等情况留给用户核对。
    if(values.some(v=>colorName(v.name)===colorName(name))||
       colors.some(other=>other.code!==code&&colorName(other.name)===target))continue
    const candidates=values.filter(v=>colorName(v.name)===target)
    if(candidates.length!==1||used.has(candidates[0].id))continue
    mapping.values[code]=candidates[0].id
    used.add(candidates[0].id)
  }
}

// 按选中的官方选项翻译，保留手动匹配、色图索引、生产编码与样板组合键。
function thaiColor(value:string,alias:string|undefined){
  if(/[ก-ฮ]/u.test(value))return value
  const row=colorLabels.get(colorName(value))??(alias?colorLabels.get(colorName(alias)):undefined)
  if(row)return row[2]
  throw Error('未找到泰语颜色名称：'+value+'，请匹配本店泰语样板')
}

export function needsThaiSales(raw:Data){
  return list(raw.skuPropertyList).some(a=>
    String(a.attrId)==='100000'&&(a.attrName!=='สี'||list(a.attrValueList).some(v=>!/[ก-ฮ]/u.test(String(v.attrValue||''))))||
    String(a.attrId)==='100007'&&a.attrName!=='ขนาด')
}

// 仅使用类目字典或已核验的本店样板。商品库编码不能充当妙手销售属性 ID。
export function ensureSalesMappings(d:ProductDraft,sales:Attribute[],choices:Choices,sampleKeys:string[]=[],sampleAxes:Attribute[]=[]){
  for(const axis of axes){
    const mapping=choices[axis]
    if(mapping.attr && !sales.some(a=>a.attrId===mapping.attr))mapping.attr=''
    const sample=sampleKeys.length?sampleAxes[axes.indexOf(axis)]:undefined
    if(!mapping.attr&&sample&&sales.some(a=>a.attrId===sample.attrId))mapping.attr=sample.attrId
    const attr=sales.find(a=>a.attrId===mapping.attr)
    for(const {code} of variantOptions(d,axis)){
      const id=mapping.values[code]
      if(id && !attr?.values?.some(value=>value.id===id))delete mapping.values[code]
    }
    suggest(d,axis,sales,mapping)
  }
}

export function sampleMappingsComplete(d:ProductDraft,choices:Choices,sampleKeys:string[]){
  if(!sampleKeys.length)return false
  const known=new Set(sampleKeys)
  return axes.every(axis=>{
    const ids=variantOptions(d,axis).map(v=>choices[axis].values[v.code])
    return new Set(ids).size===ids.length&&ids.every(id=>id&&/^[a-zA-Z0-9]{1,32}$/.test(id))
  }) &&
    activeVariants(d).every(row=>{
      const color=choices.color.values[row.color_code],size=choices.size.values[row.size_code]
      return known.has(';'+color+';'+size+';')!==known.has(';'+size+';'+color+';')
    })
}

function regions(a:Attribute,key:string){
 const values=record(a)[key]
 return Array.isArray(values)?values.map(v=>String(v).toUpperCase()):[]
}
export function appliesTH(a:Attribute){
 const allowed=[...regions(a,'requiredRegions'),...regions(a,'optionalRegions')]
 return !allowed.length||allowed.includes('TH')
}
export function requiredCertificates(attrs:Attribute[],choices:Choices,rules:Data={}){
  const ids=new Set<string>()
  for(const attr of attrs){
    const map=record(record(attr).valueIdAndRequiredCertificationIdsMap)
    for(const selected of choices.product[attr.attrId]||[]){
      const linked=map[selected]
      if(Array.isArray(linked))for(const id of linked)ids.add(String(id))
    }
  }
  for(const cert of list(rules.productCertifications)){
    if(flag(cert.isMandatory)||flag(cert.isRequired)||list(cert.requirementConditions).some(c=>choices.product[String(c.attributeId)]?.includes(String(c.attributeValueId))))ids.add(String(cert.id))
  }
  return Array.from(ids)
}

export function requiredAttributes(products:Attribute[],choices:Choices){
  const required=new Set(products.filter(a=>appliesTH(a)&&(flag(a.isMandatory)||regions(a,'requiredRegions').includes('TH'))).map(a=>a.attrId))
  for(const a of products){
    const links=record(record(a).valueIdAndRequiredAttrIdsMap)
    for(const v of choices.product[a.attrId]||[]){
      const ids=links[v]
      if(Array.isArray(ids))for(const id of ids)required.add(String(id))
    }
  }
  return required
}
// 只保留规格字典和组合键，不复制样板图、库存、价格或原商品标识。
export function sampleVariants(item:Data){
  const keys=Object.keys(record(item.skuMap))
  const attrs=list(item.skuPropertyList).map(a=>({
    attrId:String(a.attrId),name:String(a.attrName||''),
    values:list(a.attrValueList).map(v=>({id:String(v.attrValueId||''),name:String(v.attrValue||'')}))
  })).sort((a,b)=>a.attrId.localeCompare(b.attrId))
  if(attrs.length!==2||attrs[0].attrId!=='100000'||attrs[1].attrId!=='100007'||!keys.length||
    keys.some(k=>!/^;[a-zA-Z0-9]{1,32};[a-zA-Z0-9]{1,32};$/.test(k))||
    attrs.some(a=>!a.name||!a.values.length||new Set(a.values.map(v=>v.id)).size!==a.values.length||
      a.values.some(v=>!v.name||!/^[a-zA-Z0-9]{1,32}$/.test(v.id))))return
  return {sample_shop:String(item.shopId),sample_cid:String(item.cid),sample_keys:keys,sample_axes:attrs}
}

export type SaleLookup=(shop:Shop,cid:string)=>Promise<Data[]>
export const saleLookupKey:InjectionKey<SaleLookup>=Symbol('同款发布稿销售规格')

// 只从已保存的单店配置提取规格。仓库、价格、库存、图片、详情编号都属于原稿。
export function previousSales(attrs:Data,shop:string,cid:string){
  const meta=record(attrs.miaoshou_metadata),raw=record(attrs.miaoshou)
  if(attrs.pending_tk||meta.version!==2||meta.site!=='TH'||meta.cid!==cid||raw.cid!==cid||
    meta.sales_mapping_source!=='miaoshou_category'||!Array.isArray(meta.shop_ids)||
    meta.shop_ids.length!==1||String(meta.shop_ids[0])!==shop)return
  const choices=record(meta.choices)
  if(!Array.isArray(meta.sample_keys)||!meta.sample_keys.length)return {choices}
  if(meta.sample_shop!==shop||meta.sample_cid!==cid)return
  const sample=sampleVariants({shopId:shop,cid,
    skuMap:Object.fromEntries(meta.sample_keys.map(k=>[k,{}])),
    skuPropertyList:list(meta.sample_axes).map(a=>({attrId:a.attrId,attrName:a.name,
      attrValueList:list(a.values).map(v=>({attrValueId:v.id,attrValue:v.name}))}))})
  if(sample)return {choices,sample}
}

export function reuseSales(d:ProductDraft,official:Attribute[],current:Choices,prior:NonNullable<ReturnType<typeof previousSales>>){
  const {sample}=prior
  const choices:Choices={color:{attr:'',values:{}},size:{attr:'',values:{}},product:current.product}
  for(const [index,axis] of axes.entries()){
    const old=record(prior.choices[axis]),savedValues=record(old.values)
    const attr=official.find(a=>a.attrId===old.attr)
    const sampleAxis=sample?.sample_axes[index]
    if(!attr||sampleAxis&&sampleAxis.attrId!==attr.attrId||current[axis].attr&&current[axis].attr!==attr.attrId)return
    const values=sampleAxis?.values??attr.values??[]
    const chosen=choices[axis]
    chosen.attr=attr.attrId
    for(const {code} of variantOptions(d,axis)){
      const id=current[axis].values[code]??savedValues[code]
      if(typeof id==='string'&&id&&values.some(v=>v.id===id))chosen.values[code]=id
      else if(Object.hasOwn(current[axis].values,code))return
    }
  }
  const sales=official.map(a=>sample?.sample_axes.find(s=>s.attrId===a.attrId)??a)
  ensureSalesMappings(d,sales,choices,sample?.sample_keys,sample?.sample_axes)
  matchSampleColors(d,sample,choices.color)
  if(sample&&!sampleMappingsComplete(d,choices,sample.sample_keys))return
  if(!sample){
    if(choices.color.attr===choices.size.attr)return
    for(const axis of axes){
      const ids=variantOptions(d,axis).map(v=>choices[axis].values[v.code])
      if(new Set(ids).size!==ids.length||ids.some(id=>!/^\d{1,20}$/.test(id)))return
    }
  }
  return choices
}
// 老商品可能只保存了官方属性列表。按属性编号恢复，保留发布稿手动清空的字段。
export function inheritProductChoices(choices:Choices,attrs:unknown){
  for(const a of list(attrs)){
    const id=String(a.attributeId??'')
    if(!/^\d+$/.test(id)||Object.hasOwn(choices.product,id))continue
    const ids=list(a.attributeValues).map(v=>String(v.valueId??''))
    if(ids.length&&ids.every(v=>/^\d+$/.test(v)))choices.product[id]=ids
  }
}
export function buildProductAttributes(products:Attribute[],choices:Choices){
  const required=requiredAttributes(products,choices)
  const productAttributes=products.map(a=>{
    const selected=choices.product[a.attrId]||[]
    const values=(a.values||[]).filter(v=>selected.includes(v.id))
    if(values.length!==selected.length||(!flag(a.isMultipleSelected)&&values.length>1))throw Error('请重新选择'+label(a)+'（属性 '+a.attrId+'）')
    return {attributeId:a.attrId,attributeName:a.name,attributeNameAlias:a.attributeNameAlias,
      attributeValues:values.map(v=>({valueId:v.id,valueName:v.name||v.valueNameAlias}))}
  }).filter(a=>a.attributeValues.length)
  for(const id of required) if(!productAttributes.some(a=>a.attributeId===id)){
    const a=products.find(v=>v.attrId===id)
    throw Error(a?'请补齐必填属性：'+label(a):'妙手未返回关联必填属性，请刷新类目')
  }
  return productAttributes
}
export function buildAttributes(d:ProductDraft,sales:Attribute[],products:Attribute[],choices:Choices,sampleKeys:string[]=[],forCollectBox=false){
  const thai=forCollectBox&&d.site==='TH'
  const productAttributes=buildProductAttributes(products,choices)
  ensureSalesMappings(d,sales,choices,sampleKeys)
  if(choices.color.attr===choices.size.attr) throw Error('颜色和尺码必须对应不同的销售属性')
  const skuImageColorByValue:Record<string,string>={}
  const skuPropertyList=axes.map(axis=>{
    const m=choices[axis]
    const a=sales.find(item=>item.attrId===m.attr)
    if(!a)throw Error('请选择对应的颜色和尺码属性')
    const taken=new Set<string>()
    const attrValueList=variantOptions(d,axis).map(({code,name})=>{
      const id=m.values[code]
      const v=a.values?.find(value=>value.id===id)
      if(!id || !v || !(sampleKeys.length?/^[a-zA-Z0-9]{1,32}$/:/^\d{1,20}$/).test(id))throw Error('未匹配妙手官方销售规格：'+name+'，请刷新类目资料后重新匹配')
      if(taken.has(id))throw Error('重复映射了'+label(a)+'：'+name)
      taken.add(id)
      if(axis==='color')skuImageColorByValue[id]=code
      const value=v.name||v.valueNameAlias||name
      const attrValue=thai&&axis==='color'?thaiColor(value,v.valueNameAlias):value
      return {attrValueId:id,attrValue}
    })
    const attrName=thai?(axis==='color'?'สี':'ขนาด'):a.name||a.attributeNameAlias
    return {attrId:a.attrId,attrName,attrValueList}
  })
  const extra=sales.find(a=>flag(a.isMandatory)&&!skuPropertyList.some(s=>s.attrId===a.attrId))
  if(extra)throw Error('此类目还要求销售规格：'+label(extra))
  return {productAttributes,skuPropertyList,skuImageColorByValue}
}

export type DraftSKU={color_code:string;size_code:string;sku:string}
export function buildSKUMap(rows:DraftSKU[],choices:Choices,warehouses:Record<string,string>,stock:number,price:number,weight:number,sampleKeys:string[]=[]){
  const known=new Set(sampleKeys)
  if(!rows.length||!Number.isSafeInteger(stock)||stock<0||!(price>0)||!(weight>0))throw Error('请核对售价、重量与库存')
  const skuMap:Data={}
  for(const row of rows){
    const ids=[choices.color.values[row.color_code],choices.size.values[row.size_code]]
    if(!row.sku||row.sku.length>50||ids[0]===ids[1]||ids.some(id=>!id||!(known.size?/^[a-zA-Z0-9]{1,32}$/:/^[1-9]\d{0,19}$/).test(id)))throw Error('请先匹配妙手官方颜色和尺码 ID')
    // 样板逐条保留实际键顺序。只有无样板的纯数字字典才按原规则排序。
    const match=[';'+ids[0]+';'+ids[1]+';',';'+ids[1]+';'+ids[0]+';'].filter(k=>known.has(k))
    if(known.size&&match.length!==1)throw Error('样板缺少对应的颜色尺码组合或组合不唯一：'+row.color_code+' / '+row.size_code)
    const key=known.size?match[0]:';'+ids.sort((a,b)=>a.length-b.length||a.localeCompare(b)).join(';')+';'
    if(skuMap[key])throw Error('颜色尺码组合重复')
    skuMap[key]={price,stock,itemNum:row.sku,isDelete:'0',weight,
      shopIdToWarehouseIdAndStockMap:Object.fromEntries(Object.entries(warehouses).map(([shop,w])=>[shop,{[w]:String(stock)}]))}
  }
  return skuMap
}

// 工作台使用生产编码。每个目标按本店样板独立还原规格、顺序和图片索引。
export function shopSalePlan(input:unknown,shop:string,cid:string,style:string,rows:Pick<DraftSKU,'color_code'|'size_code'>[]){
  const p=record(input)
  if(!shop||p.shop!==shop||!cid||p.cid!==cid||!style||p.style!==style.trim().toUpperCase()||!Array.isArray(p.keys)||!p.keys.length)
    throw Error('缺少本店同款、同类目的规格样板')
  const keys=p.keys.map(String)
  const choices:Choices={color:{attr:'100000',values:{}},size:{attr:'100007',values:{}},product:{}}
  const skuImageColorByValue:Record<string,string>={}
  const skuPropertyList=axes.map(axis=>{
    const color=axis==='color',dictionary=record(color?p.colors:p.sizes)
    const mapping=choices[axis],used=new Set<string>()
    const attrValueList=Array.from(new Set(rows.map(row=>color?row.color_code:row.size_code)),code=>{
      const value=record(dictionary[compact(code)]),id=String(value.id||'')
      if(!/^[a-zA-Z0-9]{1,32}$/.test(id)||typeof value.name!=='string'||!value.name||used.has(id))
        throw Error((color?'颜色':'尺码')+'未唯一匹配：'+code)
      mapping.values[code]=id
      used.add(id)
      if(color)skuImageColorByValue[id]=code
      return {attrValueId:id,attrValue:value.name}
    })
    return {attrId:mapping.attr,attrName:color?'สี':'ขนาด',attrValueList}
  })
  const known=new Set(keys)
  for(const row of rows){
    const c=choices.color.values[row.color_code],s=choices.size.values[row.size_code]
    if(c===s||known.has(';'+c+';'+s+';')===known.has(';'+s+';'+c+';'))
      throw Error('本店规格组合缺失或重复：'+row.color_code+' / '+row.size_code)
  }
  return {choices,keys,skuPropertyList,skuImageColorByValue}
}

export function shopListingAttributes(attrs:Data,shop:string,style:string,rows:DraftSKU[]){
  const meta=record(attrs.miaoshou_metadata)
  if(!meta.shop_sales)return attrs
  const raw=record(attrs.miaoshou),warehouse=record(meta.warehouses)[shop]
  if(!warehouse||meta.cid!==raw.cid||meta.site!=='TH')throw Error('请核对本店类目和仓库')
  const p=shopSalePlan(record(meta.shop_sales)[shop],shop,String(meta.cid),style,rows)
  return {...attrs,miaoshou:{...raw,skuPropertyList:p.skuPropertyList,skuImageColorByValue:p.skuImageColorByValue},
    miaoshou_metadata:{...meta,choices:p.choices,sample_shop:shop,sample_cid:meta.cid,sample_keys:p.keys,warehouses:{[shop]:warehouse}}}
}

export function configForDraft(attributes:Data,rows:DraftSKU[],price:number,weight:number){
  const raw=record(attributes.miaoshou)
  const saved=record(attributes.miaoshou_metadata)
  if(saved.version!==2)return raw
  if(saved.sales_mapping_source!=='miaoshou_category')throw Error('销售规格不是妙手官方 ID，请刷新类目资料并重新保存发布配置')
  const rawChoices=record(saved.choices)
  const choices={
    color:record(rawChoices.color) as Mapping,
    size:record(rawChoices.size) as Mapping,
    product:record(rawChoices.product) as Record<string,string[]>
  } as Choices
  choices.color.attr=String(choices.color.attr||'')
  choices.color.values=record(choices.color.values) as Record<string,string>
  choices.size.attr=String(choices.size.attr||'')
  choices.size.values=record(choices.size.values) as Record<string,string>
  const warehouses=record(saved.warehouses) as Record<string,string>
  const keys=Array.isArray(saved.sample_keys)?saved.sample_keys.map(String):[]
  if(keys.length&&(saved.sample_cid!==raw.cid||Object.keys(warehouses).length!==1||!Object.hasOwn(warehouses,String(saved.sample_shop)))){
    throw Error('样板店铺或类目已变化，请重新匹配妙手官方颜色和尺码 ID')
  }
  const skuMap=buildSKUMap(rows,choices,warehouses,Number(saved.stock),price,weight,keys)
  const skuPropertyList=list(raw.skuPropertyList).map((attr,i)=>{
    const ids=new Set(rows.map(r=>i===0?choices.color.values[r.color_code]:choices.size.values[r.size_code]))
    const attrValueList=list(attr.attrValueList).filter(v=>ids.has(String(v.attrValueId)))
    if(keys.length&&ids.size!==attrValueList.length) throw Error('请重新核对 SKU 规格')
    return {...attr,attrValueList}
  })
  return {...raw,skuMap,skuPropertyList}
}
