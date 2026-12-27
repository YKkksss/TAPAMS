import type {MiaoshouCategoryAttribute as Attribute, Shop} from '../model'
import type {ProductDraft} from './page'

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

// 只匹配语义确定的同色名称，不把相近色或光板款合并成同一规格。
const basicColors=new Map([
  ['black','black'],['黑','black'],['สีดำ','black'],
  ['white','white'],['白','white'],['สีขาว','white'],
  ['red','red'],['红','red'],['สีแดง','red'],
  ['purple','purple'],['紫','purple'],['สีม่วง','purple'],
  ['pink','pink'],['粉','pink'],['粉红','pink'],['สีชมพู','pink'],
  ['green','green'],['绿','green'],['สีเขียว','green'],
  ['darkblue','darkblue'],['深蓝','darkblue'],['藏青','darkblue'],['navy','darkblue'],['navyblue','darkblue'],
  ['darkbrown','darkbrown'],['深棕','darkbrown'],['咖啡','brown'],['棕','brown'],
  ['lightgrey','lightgrey'],['lightgray','lightgrey'],['浅灰','lightgrey'],
  ['apricot','apricot'],['杏','apricot'],['杏色','apricot']
])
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
function colorName(s:string){
  const key=compact(s).replace(/色$/,'')
  return basicColors.get(key)??key
}

// 运营已确认的同款样板用色，仅在该店该类目的短袖上补空缺，值 ID 始终取自样板。
const shirtColors=new Map([['apricot','米'],['darkbrown','brown'],['darkblue','蓝']])
export function matchSampleColors(d:ProductDraft,sample:ReturnType<typeof sampleVariants>,mapping:Mapping){
  if(!sample||d.site!=='TH'||d.style_code?.trim().toUpperCase()!=='DS01'||
     sample.sample_shop!=='20027987'||sample.sample_cid!=='1201296'||mapping.attr!=='100000')return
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
export function buildProductAttributes(products:Attribute[],choices:Choices){
  const required=requiredAttributes(products,choices)
  const productAttributes=products.map(a=>{
    const selected=choices.product[a.attrId]||[]
    const values=(a.values||[]).filter(v=>selected.includes(v.id))
    if(values.length!==selected.length||(!flag(a.isMultipleSelected)&&values.length>1))throw Error('请重新选择'+label(a))
    return {attributeId:a.attrId,attributeName:a.name,attributeNameAlias:a.attributeNameAlias,
      attributeValues:values.map(v=>({valueId:v.id,valueName:v.name||v.valueNameAlias}))}
  }).filter(a=>a.attributeValues.length)
  for(const id of required) if(!productAttributes.some(a=>a.attributeId===id)){
    const a=products.find(v=>v.attrId===id)
    throw Error(a?'请补齐必填属性：'+label(a):'妙手未返回关联必填属性，请刷新类目')
  }
  return productAttributes
}
export function buildAttributes(d:ProductDraft,sales:Attribute[],products:Attribute[],choices:Choices,sampleKeys:string[]=[]){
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
      return {attrValueId:id,attrValue:v.name||v.valueNameAlias||name}
    })
    return {attrId:a.attrId,attrName:a.name||a.attributeNameAlias,attrValueList}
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
