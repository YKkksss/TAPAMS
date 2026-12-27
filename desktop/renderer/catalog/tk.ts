import type {MiaoshouCategoryAttribute as Attribute, Shop} from '../model'
import type {ProductDraft} from './page'

export type Data = Record<string,unknown>
export const record = (v:unknown):Data => v && typeof v==='object' && !Array.isArray(v) ? v as Data : {}
export const list = (v:unknown):Data[] => Array.isArray(v) ? v.map(record) : []
export const flag = (v:unknown) => /^(1|true|yes)$/i.test(String(v))
export const label = (a:Attribute) => a.attributeNameAlias || a.name

// 妙手接口的销售属性在历史快照中出现过 values、attrValueList 和 attributeValues
// 三种等价结构。统一后，页面只把官方字典用于识别属性；销售值可安全沿用商品库本地名称。
export function normalizeAttribute(value:unknown):Attribute|undefined {
  const raw=record(value)
  const attrId=String(raw.attrId??raw.attributeId??'').trim()
  if(!attrId)return
  const name=String(raw.name??raw.attrName??raw.attributeName??'').trim()
  const alias=String(raw.attributeNameAlias??raw.nameAlias??'').trim()
  const rawValues=Array.isArray(raw.values)?raw.values:
    Array.isArray(raw.attrValueList)?raw.attrValueList:
    Array.isArray(raw.attributeValues)?raw.attributeValues:
    Array.isArray(raw.valueList)?raw.valueList:[]
  const values=rawValues.map(value=>{
    const item=record(value)
    const id=String(item.id??item.attrValueId??item.valueId??'').trim()
    const alias=String(item.valueNameAlias??item.nameAlias??'').trim()
    const name=String(item.name??item.attrValue??item.valueName??alias).trim()
    return id&&name?{id,name,valueNameAlias:alias||undefined}:undefined
  }).filter((item):item is {id:string;name:string;valueNameAlias:string|undefined}=>!!item)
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
export function variantOptions(d:ProductDraft,axis:Axis){
  const excluded=d.attributes?.excluded_variants
  const active=d.variants.filter(v=>!Array.isArray(excluded)||!excluded.includes(v.color_code+'+'+v.size_code))
  return Array.from(new Map(active.map(v=>[v[axis+'_code' as 'color_code'|'size_code'],v[axis+'_label' as 'color_label'|'size_label']])).entries(),
    ([code,name])=>({code,name:name||code}))
}

// 没有妙手样板时，销售属性值来自商品库而不是类目枚举。为每个草稿生成稳定的数字编号，
// 只用于妙手 skuPropertyList / skuMap 的内部关联，不改变用户看到的颜色、尺码名称。
export function localValueId(axis:Axis,code:string){
  const seed=`tapams:${axis}:${code.normalize('NFC').trim().toLowerCase()}`
  let hash=2166136261
  for(const char of seed){
    hash^=char.codePointAt(0)??0
    hash=Math.imul(hash,16777619)
  }
  return String(100000000000000000+(hash>>>0))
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
  ['darkbrown','darkbrown'],['深棕','darkbrown'],['咖啡','darkbrown'],['brown','darkbrown'],
  ['lightgrey','lightgrey'],['lightgray','lightgrey'],['浅灰','lightgrey'],
  ['apricot','apricot'],['杏','apricot'],['杏色','apricot']
])
export function suggest(d:ProductDraft,axis:Axis,attrs:Attribute[],mapping:Mapping){
  const re=axis==='color'?/^(颜色|颜色分类|colou?r|สี)$/i:/^(尺码|尺寸|size|ขนาด)$/i
  const matches=attrs.filter(a=>re.test(a.name)||re.test(a.attributeNameAlias||''))
  if(!mapping.attr &&  matches.length===1) mapping.attr=matches[0].attrId
  const attr=attrs.find(a=>a.attrId===mapping.attr)
  const norm=(s:string)=>{
    const key=s.trim().toLowerCase().replace(/[\s_-]+/g,'')
    if(axis==='size')return key
    const color=key.replace(/色$/,'')
    return basicColors.get(color)??color
  }
  for(const {code,name} of variantOptions(d,axis)){
    if(Object.hasOwn(mapping.values,code)) continue
    const candidates=attr?.values?.filter(v=>[v.name,v.valueNameAlias].some(s=>s&&norm(s)===norm(name)))
    if(candidates?.length===1) mapping.values[code]=candidates[0].id
  }
}

function optionKey(axis:Axis,value:string){
  const key=value.trim().toLowerCase().replace(/[\s_-]+/g,'')
  if(axis==='size')return key
  return basicColors.get(key.replace(/色$/,''))??key
}

function sampleValue(d:ProductDraft,axis:Axis,name:string,attr:Attribute|undefined){
  const key=optionKey(axis,name)
  return attr?.values?.find(v=>optionKey(axis,v.valueNameAlias||v.name)===key)?.id
}

// 自动补齐商品库已有的颜色/尺码值。旧稿中的样板快照优先按名称迁移；
// 样板无法覆盖当前商品时，调用方会清除样板并回退到商品库稳定编号。
export function ensureSalesMappings(d:ProductDraft,sales:Attribute[],choices:Choices,sampleKeys:string[]=[],sampleAxes:Attribute[]=[]){
  for(const axis of axes){
    const mapping=choices[axis]
    suggest(d,axis,sales,mapping)
    const sample=sampleAxes[axes.indexOf(axis)]
    if(sample){
      if(!mapping.attr)mapping.attr=sample.attrId
      for(const {code,name} of variantOptions(d,axis)){
        const value=sampleValue(d,axis,name,sample)
        if(value)mapping.values[code]??=value
      }
    }
    if(sampleKeys.length)continue
    for(const {code} of variantOptions(d,axis))mapping.values[code]??=localValueId(axis,code)
  }
}

export function sampleMappingsComplete(d:ProductDraft,choices:Choices,sampleKeys:string[]){
  if(!sampleKeys.length)return false
  const known=new Set(sampleKeys)
  return axes.every(axis=>variantOptions(d,axis).every(v=>/^[a-zA-Z0-9]{1,32}$/.test(String(choices[axis].values[v.code]||'')))) &&
    d.variants.every(row=>{
      const color=choices.color.values[row.color_code],size=choices.size.values[row.size_code]
      return known.has(';'+color+';'+size+';')||known.has(';'+size+';'+color+';')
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
  }))
  if(attrs.length!==2||attrs[0].attrId!=='100000'||attrs[1].attrId!=='100007'||!keys.length||
    keys.some(k=>!/^;[a-zA-Z0-9]{1,32};[a-zA-Z0-9]{1,32};$/.test(k))||
    attrs.some(a=>!a.name||!a.values.length||a.values.some(v=>!v.name||!/^[a-zA-Z0-9]{1,32}$/.test(v.id))))return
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
      if(!id || !(sampleKeys.length?/^[a-zA-Z0-9]{1,32}$/:/^\d{1,20}$/).test(id))throw Error('缺少销售规格：'+name)
      if(taken.has(id))throw Error('重复映射了'+label(a)+'：'+name)
      taken.add(id)
      if(axis==='color')skuImageColorByValue[id]=code
      return {attrValueId:id,attrValue:v?.name||v?.valueNameAlias||name}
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
    if(!known.size){
      choices.color.values[row.color_code]??=localValueId('color',row.color_code)
      choices.size.values[row.size_code]??=localValueId('size',row.size_code)
    }
    const ids=[choices.color.values[row.color_code],choices.size.values[row.size_code]]
    if(!row.sku||row.sku.length>50||ids[0]===ids[1]||ids.some(id=>!id||!(known.size?/^[a-zA-Z0-9]{1,32}$/:/^[1-9]\d{0,19}$/).test(id)))throw Error('请核对 SKU 与颜色尺码映射')
    // 妙手要求值 ID 按数值排序，不能将长 ID 转成浮点数。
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
  const usableKeys=keys.length&&saved.sample_cid===raw.cid&&Object.keys(warehouses).length===1&&Object.hasOwn(warehouses,String(saved.sample_shop)) &&
    rows.every(row=>{
      const color=choices.color?.values?.[row.color_code],size=choices.size?.values?.[row.size_code]
      return color&&size&&(keys.includes(';'+color+';'+size+';')||keys.includes(';'+size+';'+color+';'))
    }) ? keys : []
  for(const row of rows){
    if(keys.length&&!usableKeys.length){
      choices.color.values[row.color_code]=localValueId('color',row.color_code)
      choices.size.values[row.size_code]=localValueId('size',row.size_code)
    }else{
      choices.color.values[row.color_code]??=localValueId('color',row.color_code)
      choices.size.values[row.size_code]??=localValueId('size',row.size_code)
    }
  }
  const skuMap=buildSKUMap(rows,choices,warehouses,Number(saved.stock),price,weight,usableKeys)
  const skuPropertyList=list(raw.skuPropertyList).map((attr,i)=>{
    const ids=new Set(rows.map(r=>i===0?choices.color.values[r.color_code]:choices.size.values[r.size_code]))
    const attrValueList=list(attr.attrValueList).filter(v=>ids.has(String(v.attrValueId)))
    if(usableKeys.length&&ids.size!==attrValueList.length) throw Error('请重新核对 SKU 规格')
    return {...attr,attrValueList}
  })
  return {...raw,skuMap,skuPropertyList}
}
