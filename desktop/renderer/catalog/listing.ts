import {record,list,configForDraft,type DraftSKU,type Data,validShop,needsThaiSales,shopListingAttributes} from './tk'
import type {Shop} from '../model'
import {ordered,orderedBlocks,insertAssets,type PictureOrder} from '../../workbench/composition-layout.mjs'

const fingerprint=(s:string)=>s.normalize('NFC').toLowerCase().replace(/[\s\p{P}\d]+/gu,'')
export function titleCandidates(raw:string,existing:string[],code:string){
 const reply=record(JSON.parse(raw))
 if(!Array.isArray(reply.titles)||reply.titles.length!==3||reply.titles.some(s=>typeof s!=='string'))throw Error('候选格式不正确')
 const used=new Set(existing.map(fingerprint))
 const titles:string[]=[]
 for(const value of reply.titles){
   const text=String(value).normalize('NFC').trim().replace(/\s+/gu,' ')
   const title=text+' '+code
   const key=fingerprint(text)
   if(!/[ก-ฮ]/u.test(text)||/[<>\p{Script=Han}\d]|https?:|ฟรี|แท้|ดีที่สุด|กันน้ำ|ผ้าฝ้าย|คอตตอน|ลดราคา|รับประกัน|nike|adidas/iu.test(text)||used.has(key)||Array.from(text).length<25||Array.from(title).length>255)continue
   used.add(key);titles.push(title)
 }
 if(!titles.length)throw Error('没有符合要求的泰语标题')
 return titles
}
export type DetailRun={text:string;bold?:boolean;italic?:boolean;underline?:boolean}
export type DetailBlock={kind:'p'|'ul'|'ol'|'asset'|'template'|'chart';runs?:DetailRun[];id?:string}
export const plainDetail=(blocks:DetailBlock[])=>blocks.filter(b=>b.runs).map(b=>b.runs!.map(r=>r.text).join('')).join('\n').trim()
const escapeText=(v:string)=>v.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&#34;').replaceAll("'","&#39;")
export function renderDetail(blocks:DetailBlock[],body:string,templates:string[],chart?:string){
 let html='',group='',count=0
 const seen=new Set<string>()
 const custom=body.trim()!==plainDetail(blocks)
 let inserted=false
 const override=()=>{if(!inserted){html+=body.split(/\r?\n/).map(t=>'<p>'+escapeText(t)+'</p>').join('');inserted=true}}
 const close=()=>{if(group)html+='</'+group+'>';group=''}
 for(const b of blocks){
  if(b.kind==='template'||b.kind==='asset'||b.kind==='chart'){
   close()
   const key=b.id||b.kind
   if(seen.has(key))throw Error('详情图不能重复插入')
   seen.add(key)
   const ids=b.kind==='template'?templates:[b.kind==='chart'?chart:b.id]
   if(!ids.length)throw Error('模板缺少详情图')
   for(const id of ids){
    if(!id)throw Error('未设置尺码图或公共图片')
    html+='<img src="'+asset(id)+'">';count++
   }
   continue
  }
  if(custom){override();continue}
  const list=b.kind==='ul'||b.kind==='ol'?b.kind:''
  if(group!==list){close();group=list;if(group)html+='<'+group+'>'}
  const tag=list?'li':'p'
  html+='<'+tag+'>'
  for(const run of b.runs||[]){
   let s=escapeText(run.text)
   if(run.underline)s='<u>'+s+'</u>'
   if(run.italic)s='<em>'+s+'</em>'
   if(run.bold)s='<strong>'+s+'</strong>'
   html+=s
  }
  html+='</'+tag+'>'
 }
 close()
 if(custom&&!inserted)override()
 return {html,count}
}
export function description(attributes:Data,fallback:string){
 const detail=record(attributes.product_detail)
 const lines=[detail.description,...(Array.isArray(detail.sections)?detail.sections:[]),detail.care]
 return lines.filter(v=>typeof v==='string'&&v.trim()).join('\n\n')||fallback
}

type PreviewDraft={
 picture_order?:PictureOrder;colors?:string[]
 picture_layout?:{main:string[];detail:string[]}
 sku_covers?:Record<string,string>;chart_cover?:string;title_th:string;description_th:string;cover?:string;weight_g?:number;size_chart?:{asset_id?:string;rows:unknown[]}
 base:{style_code?:string;style:{attributes?:Data;logistics?:Data;weight_g:number;price:number;currency:string}}
 images:{kind:string;asset_id:string;slot_id?:string;color_code:string;transform:{fallback?:boolean;size_chart?:boolean}}[]
 product_detail?:{asset_ids:string[]};skus:DraftSKU[];overrides?:Record<string,{originPrice?:string;price?:string;stock?:number}>
}
export function verifyCertificate(file:Data,org:string,shop:string,cid:string,now=Date.now()){
 return !!org&&!!shop&&!!cid&&file.organization===org&&file.shop===shop&&file.cid===cid&&!!file.id&&
  ['PDF','PNG','JPEG'].includes(String(file.type))&&/^https:\/\/[^\s<>"'@#]+$/.test(String(file.url))&&Date.parse(String(file.expiration))>now
}
export function resolvePrice(base:string,option:string|undefined,draft:string|undefined,shop:string|undefined,currency:string){
 const amount=shop||draft||option||base
 if(!/^[A-Za-z]{3}$/.test(currency)||!/^\d{1,10}(\.\d{1,4})?$/.test(amount)||Number(amount)<=0)throw Error('请检查售价与币种')
 return {amount,source:shop?'目标店':draft?'发布稿':option?'销售选项':'商品及套系',currency}
}
export function compositionIssue(variants:{garment_code:string;color_code:string;color_label:string}[],pairs:{code:string;template:string;name:string}[],price:string|number|undefined,rules:Data){
 const longest=pairs.reduce((n,p)=>Math.max(n,p.code.length),0)
 const invalid=new Set(variants.filter(v=>!v.garment_code||/\s/.test(v.garment_code)||Array.from(v.garment_code).length+2+longest>50).map(v=>v.color_label||v.color_code))
 if(invalid.size)return '请取消选择或在商品库修正服装编码：'+[...invalid].join('、')+'。编码不能为空、含空格，拼入印花号后不能超过 50 个字符。'
 if(price==null)return ''
 const missing=pairs.find(p=>{
  const rule=record(rules[p.template])
  const value=rule.mode==='fixed'?Number(rule.amount):Number(price)+(rule.mode==='delta'?Number(rule.amount):0)
  return !Number.isFinite(value)||value<=0
 })
 return missing?'「'+missing.name+'」售价须大于 0，请在商品库设置基础售价或模板价格。':''
}

export function plainRows(attrs:Data,materials:Data[]){
 const options=record(attrs.plain_options)
 const colors=Array.isArray(attrs.plain_colors)?attrs.plain_colors:[]
 return colors.flatMap(code=>{
   const op=record(options[String(code)])
   const image=materials.find(m=>m.asset_id===op.image&&m.color_code===code&&m.processing==='original')
   if(!image||!Array.isArray(op.sizes))throw Error('光板选项缺少同色原样图或尺码')
   return op.sizes.map(size=>({color:code,size,asset_id:image.asset_id,price:op.price,stock:op.stock}))
 })
}
function asset(id:string){
 if(!/^[0-9a-f-]{36}$/i.test(id))throw Error('图片引用不合法')
 return 'asset:'+id
}
// 与服务端一致，覆盖价在最后一步按泰铢分四舍五入。
export function thaiPrice(amount:string,currency:string,rate:string){
 if(currency!=='THB'&&currency!=='CNY')throw Error('请确认税前售价使用 CNY 或 THB')
 if(currency==='CNY'&&(!/^\d{1,3}(\.\d{1,6})?$/.test(rate)||!(Number(rate)>0)))throw Error('请填写妙手人民币兑泰铢汇率')
 if(!/^\d{1,10}(\.\d{1,4})?$/.test(amount))throw Error('请核对税前售价')
 const scaled=(v:string,n:number)=>{const [a,b='']=v.split('.');return BigInt(a+b.padEnd(n,'0'))}
 const cents=(scaled(amount,4)*scaled(currency==='CNY'?rate:'1',6)+50000000n)/100000000n
 if(cents<=0n||cents>=1000000000000n)throw Error('折算后的泰铢售价超出范围')
 return Number(cents)/100
}

export function previewListing(d:PreviewDraft,shop:Shop,local:{price?:string;stock?:string},issues:string[],rate=''){
 const style=d.base.style,log=style.logistics||{}
 const shopKey=shop.external_shop_id,shopId=Number.isSafeInteger(Number(shopKey))?Number(shopKey):shopKey
 if(!validShop(shop))return
 // 旧稿可能为同一图位生成多个资产编号，按实际选用的图位检查跨色复用。
 const reused=new Map<string,string>()
 for(const image of d.images){
  if(image.kind!=='sku'||!image.slot_id||!image.transform.fallback)continue
  const selected=d.sku_covers?.[image.color_code]
  if(selected&&selected!==image.asset_id)continue
  const prior=reused.get(image.slot_id)
  if(prior&&prior!==image.color_code){
   issues.push('多个颜色复用了同一张备用选色图，请补齐对应颜色的图位后重新贴图')
   break
  }
  reused.set(image.slot_id,image.color_code)
 }
 let attrs:Data
 try{attrs=shopListingAttributes(style.attributes||{},shopKey,d.base.style_code||'',d.skus)}
 catch(e){issues.push(e instanceof Error?e.message:'请核对本店销售规格');return}
 const meta=record(attrs.miaoshou_metadata)
 if(attrs.pending_tk)issues.push('发布配置尚未确认')
 if(Array.isArray(attrs.plain_colors)&&attrs.plain_colors.length)issues.push('光板原款履约规则待确认')
 if(meta.version!==2||!(Date.parse(String(meta.fetched_at))>Date.now()-86400000))issues.push('请重新核对类目、属性及店铺资料')
 const title=d.title_th.trim()
 if(!/[ก-ฮ]/u.test(title)||Array.from(title).length<25||Array.from(title).length>255)issues.push('泰语标题须为 25～255 字符')
 const weight=Number(d.weight_g??style.weight_g)/1000
  const warehouses=record(meta.warehouses)
  const rules=record(meta.shop_rules)
  // 兼容历史稿：旧版本可能使用本地店铺 UUID 或只保存了唯一仓库值。
  const warehouse=String(warehouses[shopKey]||warehouses[shop.id]||record(rules[shopKey]).warehouse||
    (Object.keys(warehouses).length===1?Object.values(warehouses)[0]:'')||'')
 if(!warehouse)issues.push('本店未配置仓库')
 if(!(weight>0&&weight<=100))issues.push('包裹重量不合法')
 const raw=record(attrs.miaoshou)
 const dims=['packageLength','packageWidth','packageHeight'].map(k=>Number(log[k]??raw[k]))
 if(!dims.every(n=>n>0&&n<=1000))issues.push('请补齐包裹长宽高')
 if(!/^[1-9]\d{0,19}$/.test(String(raw.cid)))issues.push('缺少有效末级类目 CID')
 const main=d.images.filter(i=>i.kind==='main').sort((a,b)=>Number(b.asset_id===d.cover)-Number(a.asset_id===d.cover))
 if(main.length<1||main.length>9)issues.push('展示图须为 1～9 张')
  // 模板缺少某个颜色图时会复用已有成品图。它属于需要人工留意的提示，
  // 不能因为这个提示阻断 SKU、仓库和配置均已有效的发布稿。
 const chart=d.chart_cover||d.images.find(i=>i.transform.size_chart)?.asset_id||d.size_chart?.asset_id
 if(meta.size_chart_required&&!chart)issues.push('该类目需要尺码图')
 const inserts=[...d.images.filter(i=>i.kind==='detail'&&!i.transform.size_chart&&i.asset_id!==chart).map(i=>i.asset_id),...ordered(insertAssets(d),d.picture_order?.inserts).filter(id=>id!==chart)]
 let layout=record(attrs.product_detail).layout
 if(Array.isArray(layout))layout=orderedBlocks(layout,d.picture_order?.inserts)
 if(d.picture_layout){
  if(!d.picture_layout.detail.length)issues.push('请添加详情图')
  if(Array.isArray(layout)&&!layout.some(v=>v.kind==='template'))layout=[...layout,{kind:'template'}]
 }
 try{
  const paragraphs=(value:string)=>value.split(/\r?\n/).map(line=>'<p>'+escapeText(line)+'</p>').join('')
  const measure=record(attrs.product_detail).measurement
  const rendered=Array.isArray(layout)?renderDetail(layout,d.description_th,d.images.filter(i=>i.kind==='detail'&&!i.transform.size_chart&&i.asset_id!==chart).map(i=>i.asset_id),chart):undefined
  if((rendered?.count??inserts.length)>30)issues.push('详情插图超过 30 张')
  const notes=rendered?.html??paragraphs(d.description_th)+inserts.map(id=>'<img src="'+asset(id)+'">').join('')+(typeof measure==='string'&&measure?paragraphs(measure):'')
  if(!d.description_th.trim()||Array.from(notes).length>10000)issues.push('请核对商品描述和插图长度')
  if(meta.version!==2)throw Error('缺少已确认的规格映射')
  const cfg=configForDraft(attrs,d.skus,Number(style.price),weight)
  if(needsThaiSales(raw))issues.push('旧稿需更新泰语规格，请点击「修正本稿」后保存，已匹配的规格会自动转换')
  const target=list(raw.collectBoxDetailShopList).find(s=>String(s.shopId)===shopKey&&s.site==='TH')
  if(!target)issues.push('缺少本店品牌与合规配置')
  const skuMap=record(cfg.skuMap)
  const items=new Set<string>()
  const sources:Record<string,ReturnType<typeof resolvePrice>>={}
  const reference=record(meta.pricing_reference)
  if(meta.price_template_id&&(!reference.stock_source||!reference.version||reference.currency!==style.currency||!Array.isArray(reference.shops)||!reference.shops.includes(shopKey)))issues.push('定价模板或库存依据已失效')
   const shopRules=record(record(meta.shop_rules)[shopKey]||record(meta.shop_rules)[shop.id])
  if(meta.shop_rules){
     if(shopRules.warehouse&&shopRules.warehouse!==warehouse||shopRules.brand&&shopRules.brand!==target?.brandId)issues.push('品牌或仓库与该店快照不符')
     for(const [required,allowed,selected] of [[shopRules.maker,shopRules.makers,target?.manufacturerIds],[shopRules.person,shopRules.people,target?.responsiblePersonIds]]){
      if(required&&(!Array.isArray(selected)||!selected.length)||Array.isArray(selected)&&selected.some(id=>!Array.isArray(allowed)||!allowed.includes(id)))issues.push('制造商或责任人不适用于本店')
    }
     if(shopRules.cod&&!['0','1'].includes(String(raw.isCodOpen)))issues.push('请核实本店货到付款选项')
  }
  for(const v of Object.values(skuMap)){
   const row=record(v),sku=String(row.itemNum)
   if(items.has(sku)||sku.length>50||/\s/.test(sku))throw Error('生产 SKU 重复、过长或包含空格')
   items.add(sku)
   const manual=d.overrides?.[sku]
   const variant=d.skus.find(v=>v.sku===sku)
   const option=record(record(attrs.option_prices)[variant?.color_code||''])
   const value = resolvePrice(String(style.price),option.price?String(option.price):undefined,manual?.price,local.price,style.currency)
   if(meta.price_template_id&&!/^\d+(?:\.\d{1,2}0*)?$/.test(value.amount))throw Error('售价精度与定价模板不一致')
   sources[sku]=value
   const amount=value.amount
   const stock=local.stock?Number(local.stock):manual?.stock??Number(meta.stock)
   if(!/^\d{1,10}(\.\d{1,4})?$/.test(amount)||Number(amount)<=0||!Number.isSafeInteger(stock)||stock<0||stock>99999999||!!local.stock&&!/^\d+$/.test(local.stock))throw Error('请检查售价与库存')
   row.price=thaiPrice(amount,style.currency,rate);row.priceIncludeVat=row.price;row.stock=stock
    const originPrice=manual?.originPrice||String(log.originPrice||'')
    if(Number(originPrice)>0)row.originPrice=Number(originPrice)
   row.shopIdToWarehouseIdAndStockMap=warehouse?{[shopKey]:{[String(warehouse)]:String(stock)}}:{}
  }
  const skuPropertyList=list(cfg.skuPropertyList).map((a,i)=>({attrId:a.attrId,attrName:a.attrName,attrValueList:list(a.attrValueList).map(v=>{
   const color=record(raw.skuImageColorByValue)[String(v.attrValueId)]
   const image=i===0?d.images.find(img=>img.kind==='sku'&&img.color_code===color&&(!d.sku_covers?.[String(color)]||img.asset_id===d.sku_covers[String(color)])):undefined
   if(i===0&&!image)issues.push('缺少选色图：'+String(color||v.attrValue))
   return {attrValueId:v.attrValueId,attrValue:v.attrValue,...(image?{imgUrl:asset(image.asset_id)}:{})}
  })}))
  if(d.picture_order?.sku?.length&&d.colors&&skuPropertyList[0]){
   const colors=ordered(d.colors,d.picture_order.sku)
   const code=record(raw.skuImageColorByValue)
   const rank=(id:unknown)=>colors.indexOf(String(code[String(id)]))
   skuPropertyList[0].attrValueList.sort((a,b)=>rank(a.attrValueId)-rank(b.attrValueId))
  }
  if(raw.deliveryOptionSetType!=='default')issues.push('配送模式待核实')
  if(raw.editModel!==undefined&&!['shop','site'].includes(String(raw.editModel)))issues.push('编辑模式值不在已核对范围')
  // 接口版本由后端按当前妙手协议补齐，不再把历史草稿缺少 version 当作试点阻断条件。
  if(raw.productCertifications===undefined&&record(raw.categoryConfig).eprIsRequired)issues.push('类目要求认证材料，但稿件没有认证引用')
  if(raw.mainImgVideoUrl)issues.push('视频引用尚未接入只读资产校验')
  if(log.originCurrency!=='CNY'||!/^[0-9]{1,9}(?:\.\d{1,4})?$/.test(String(log.originPrice))||!(Number(log.originPrice)>0))
    issues.push('请补充有效的人民币货源价')
  const plain=plainRows(attrs,list(attrs.product_materials))
  const detailShop=target?{shopId,site:'TH',brandId:target.brandId||undefined,manufacturerIds:target.manufacturerIds,responsiblePersonIds:target.responsiblePersonIds}:undefined
  // 预览同时保留请求根级店号和详情副本，后续组装器只取根级 shopIds，避免把店铺字段误塞进 itemDetail。
  const itemDetail={title,notes,imgUrls:main.map(i=>asset(i.asset_id)),weight,packageLength:dims[0],packageWidth:dims[1],packageHeight:dims[2],
   cid:String(raw.cid||''),skuMap,skuPropertyList,productAttributes:raw.productAttributes,
   ...(chart?{sizeChartType:'image',sizeChart:asset(chart)}:{}),isCodOpen:raw.isCodOpen,deliveryOptionSetType:raw.deliveryOptionSetType||'default',
   ...(['shop','site'].includes(String(raw.editModel))?{editModel:raw.editModel}:{}),...(/^[0-9]$/.test(String(raw.version))?{version:raw.version}:{}),
   ...(raw.editModel==='shop'?{shopId}:{}),


   ...(detailShop?{collectBoxDetailShopList:[detailShop]}:{})}
  // 兼容旧预览消费者读取 itemDetail.shopIds，但序列化时不把根级字段混入妙手详情。
  Object.defineProperty(itemDetail,'shopIds',{value:[shopId],enumerable:false,configurable:true})
  return {shopIds:[shopId],itemDetail,sources,plain}
 }catch(e){issues.push(e instanceof Error?e.message:'请核对 SKU 配置');return}
}
