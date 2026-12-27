import {record,list,configForDraft,type DraftSKU,type Data,validShop} from './tk'
import type {Shop} from '../model'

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
export function description(attributes:Data,fallback:string){
 const detail=record(attributes.product_detail)
 const lines=[detail.description,...(Array.isArray(detail.sections)?detail.sections:[])]
 return lines.filter(v=>typeof v==='string'&&v.trim()).join('\n\n')||fallback
}

type PreviewDraft={
 title_th:string;description_th:string;cover?:string;weight_g?:number;size_chart?:{asset_id?:string;rows:unknown[]}
 base:{style:{attributes?:Data;logistics?:Data;weight_g:number;price:number;currency:string}}
 images:{kind:string;asset_id:string;color_code:string;transform:{fallback?:boolean;size_chart?:boolean}}[]
 product_detail?:{asset_ids:string[]};skus:DraftSKU[];overrides?:Record<string,{price?:string;stock?:number}>
}
function asset(id:string){
 if(!/^[0-9a-f-]{36}$/i.test(id))throw Error('图片引用不合法')
 return 'asset:'+id
}
export function previewListing(d:PreviewDraft,shop:Shop,local:{price?:string;stock?:string},issues:string[]){
 const style=d.base.style,attrs=style.attributes||{},log=style.logistics||{},meta=record(attrs.miaoshou_metadata)
 const shopKey=shop.external_shop_id,shopId=Number(shopKey)
 if(!validShop(shop))return
 if(attrs.pending_tk)issues.push('发布配置尚未确认')
 if(Array.isArray(attrs.plain_colors)&&attrs.plain_colors.length)issues.push('光板原款履约规则待确认')
 if(meta.version!==2||!(Date.parse(String(meta.fetched_at))>Date.now()-86400000))issues.push('请重新核对类目、属性及店铺资料')
 const title=d.title_th.trim()
 if(!/[ก-ฮ]/u.test(title)||Array.from(title).length<25||Array.from(title).length>255)issues.push('泰语标题须为 25～255 字符')
 const weight=Number(d.weight_g??style.weight_g)/1000
 const warehouse=record(meta.warehouses)[shopKey]
 if(!warehouse)issues.push('本店未配置仓库')
 if(!(weight>0&&weight<=100))issues.push('包裹重量不合法')
 const raw=record(attrs.miaoshou)
 const dims=['packageLength','packageWidth','packageHeight'].map(k=>Number(log[k]??raw[k]))
 if(!dims.every(n=>n>0&&n<=1000))issues.push('请补齐包裹长宽高')
 if(!/^[1-9]\d{0,19}$/.test(String(raw.cid)))issues.push('缺少有效末级类目 CID')
 const main=d.images.filter(i=>i.kind==='main').sort((a,b)=>Number(b.asset_id===d.cover)-Number(a.asset_id===d.cover))
 if(main.length<1||main.length>9)issues.push('展示图须为 1～9 张')
 if(d.images.some(i=>i.transform.fallback))issues.push('存在自动复用的图片，请核对模板用途')
 const chart=d.images.find(i=>i.transform.size_chart)?.asset_id||d.size_chart?.asset_id
 if(meta.size_chart_required&&!chart)issues.push('该类目需要尺码图')
 const inserts=[...d.images.filter(i=>i.kind==='detail'&&!i.transform.size_chart).map(i=>i.asset_id),...(d.product_detail?.asset_ids||[]).filter(id=>id!==chart)]
 if(inserts.length>30)issues.push('详情插图超过 30 张')
 try{
  const notes=d.description_th.split(/\r?\n/).map(line=>'<p>'+line.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</p>').join('')+inserts.map(id=>'<img src="'+asset(id)+'">').join('')
  if(!d.description_th.trim()||Array.from(notes).length>10000)issues.push('请核对商品描述和插图长度')
  if(meta.version!==2)throw Error('缺少已确认的规格映射')
  const cfg=configForDraft(attrs,d.skus,Number(style.price),weight)
  const target=list(raw.collectBoxDetailShopList).find(s=>String(s.shopId)===shopKey&&s.site==='TH')
  if(!target)issues.push('缺少本店品牌与合规配置')
  const skuMap=record(cfg.skuMap)
  const items=new Set<string>()
  for(const v of Object.values(skuMap)){
   const row=record(v),sku=String(row.itemNum)
   if(items.has(sku)||sku.length>50||/\s/.test(sku))throw Error('生产 SKU 重复、过长或包含空格')
   items.add(sku)
   const manual=d.overrides?.[sku]
   const amount=local.price||manual?.price||String(style.price)
   const stock=local.stock?Number(local.stock):manual?.stock??Number(meta.stock)
   if(!/^\d{1,10}(\.\d{1,4})?$/.test(amount)||Number(amount)<=0||!Number.isSafeInteger(stock)||stock<0)throw Error('请检查售价与库存')
   row.price=Number(amount);row.stock=stock
   if(Number(log.originPrice)>0)row.originPrice=Number(log.originPrice)
   row.shopIdToWarehouseIdAndStockMap=warehouse?{[shopKey]:{[String(warehouse)]:String(stock)}}:{}
  }
  const skuPropertyList=list(cfg.skuPropertyList).map((a,i)=>({attrId:a.attrId,attrName:a.attrName,attrValueList:list(a.attrValueList).map(v=>{
   const color=record(raw.skuImageColorByValue)[String(v.attrValueId)]
   const image=i===0?d.images.find(img=>img.kind==='sku'&&img.color_code===color):undefined
   if(i===0&&!image)issues.push('缺少选色图：'+String(color||v.attrValue))
   return {attrValueId:v.attrValueId,attrValue:v.attrValue,...(image?{imgUrl:asset(image.asset_id)}:{})}
  })}))
  if(raw.deliveryOptionSetType!=='default')issues.push('配送模式待核实')
  if(raw.editModel!==undefined&&!['shop','site'].includes(String(raw.editModel)))issues.push('编辑模式值不在已核对范围')
  if(raw.version===undefined||raw.version===null||raw.version==='')issues.push('接口版本未核对')
  if(raw.productCertifications===undefined&&record(raw.categoryConfig).eprIsRequired)issues.push('类目要求认证材料，但稿件没有认证引用')
  if(raw.mainImgVideoUrl)issues.push('视频引用尚未接入只读资产校验')
  issues.push('计价协议待核实：售价 '+style.currency+'，货源价 '+String(log.originCurrency||'未设置')+'，税前价 '+String(raw.priceIncludeVat??'未设置'))
  const detailShop=target?{shopId,site:'TH',brandId:target.brandId||undefined,manufacturerIds:target.manufacturerIds,responsiblePersonIds:target.responsiblePersonIds}:undefined
  // 预览同时保留请求根级店号和详情副本，后续组装器只取根级 shopIds，避免把店铺字段误塞进 itemDetail。
  const itemDetail={title,notes,imgUrls:main.map(i=>asset(i.asset_id)),weight,packageLength:dims[0],packageWidth:dims[1],packageHeight:dims[2],
   cid:String(raw.cid||''),skuMap,skuPropertyList,productAttributes:raw.productAttributes,
   ...(chart?{sizeChartType:'image',sizeChart:asset(chart)}:{}),isCodOpen:raw.isCodOpen,deliveryOptionSetType:raw.deliveryOptionSetType||'default',
   ...(raw.editModel!==undefined?{editModel:raw.editModel}:{}),...(raw.version!==undefined?{version:raw.version}:{}),
   ...(raw.productCertifications!==undefined?{productCertifications:raw.productCertifications}:{}),
   ...(raw.mainImgVideoUrl?{mainImgVideoUrl:raw.mainImgVideoUrl}:{}),
   ...(detailShop?{collectBoxDetailShopList:[detailShop]}:{})}
  // 兼容旧预览消费者读取 itemDetail.shopIds，但序列化时不把根级字段混入妙手详情。
  Object.defineProperty(itemDetail,'shopIds',{value:[shopId],enumerable:false,configurable:true})
  return {shopIds:[shopId],itemDetail}
 }catch(e){issues.push(e instanceof Error?e.message:'请核对 SKU 配置');return}
}
