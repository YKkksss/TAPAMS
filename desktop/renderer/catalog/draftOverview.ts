import type {Draft} from '../ProductDraftPage.vue'
import type {CollectBoxItem,Publication,Shop} from '../model'
import {record,validShop,type DraftSKU} from './tk'
import {previewListing,resolvePrice,validTHB} from './listing'
import {draftPair,draftPictures} from '../../workbench/composition-layout.mjs'

export type Receipt=CollectBoxItem & {verified?:boolean}
export type DraftEvent={id:string;shop:string;kind:string;label:string;state:string;date:string;detail?:string;error:string;queryID?:string}

export function draftEvents(receipts:Receipt[],publications:Publication[],shops:Shop[]):DraftEvent[]{
  const labels:Record<string,string>={submitting:'提交中',created:'已创建 · 待核实',verified:'已创建 · 已核实',publish_failed:'已创建 · 正式发布失败',uncertain:'结果待核实',failed:'失败',published:'已发布',cancelled:'已取消'}
 const events=receipts.map((r):DraftEvent=>{
  let state:string=r.state==='created'&&r.verified?'verified':r.state
  let label=labels[state]
  let queryID:string|undefined
  if(r.state==='created'&&r.verified&&r.publish_status){
   const pending=r.publish_status==='unknown'
   if(r.publish_status==='submitting'){
    queryID=r.id;state='submitting';label='已入箱 · 正在提交上架'
   }else if(pending||r.publish_status==='accepted'){
    queryID=r.id
    state=pending?'uncertain':'accepted'
    label=pending?'已入箱 · 上架待核实':'已入箱 · 上架已受理'
   }else if(r.publish_status==='skipped'){
    state='publish_failed'
    label='已入箱 · 未提交上架'
   }
  }
  if(r.state==='created'&&r.published){
   state='published';label=labels.published
  }else if(r.state==='created'&&r.publish_status!=='skipped'&&r.publish_status!=='unknown'&&(r.publish_error||r.publish_status==='failed')){
   state='publish_failed';label=labels.publish_failed
  }
  return {id:'box:'+r.id,shop:shops.find(s=>s.id===r.shop_id)?.name||r.shop_id,kind:'妙手采集箱',
   state,label,queryID,date:r.updated_at||r.created_at||'',detail:r.detail_id,error:r.publish_error||r.last_error}
 })
 return [...events,...publications.map(r=>({
  id:'pub:'+r.id,shop:r.shop_name||r.shop_id,kind:'商品发布',label:labels[r.state]||'进行中',
  state:r.state,date:r.updated_at||r.created_at||'',error:r.last_error
 }))].sort((a,b)=>b.date.localeCompare(a.date))
}

export function skuPrice(d:Draft,row:DraftSKU){
 if(d.base.style.currency==='CNY'){
  const amount=d.overrides?.[row.sku]?.price_thb||String(d.base.style.logistics?.priceTHB||'')
  return validTHB(amount)?amount:''
 }
 const style=d.base.style
 const option=record(record(style.attributes?.option_prices)[row.color_code]).price
 try{return resolvePrice(String(style.price),option?String(option):undefined,d.overrides?.[row.sku]?.price,undefined,style.currency).amount}
 catch{return ''}
}
export function priceRange(d:Draft){
 const prices=d.skus.map(s=>skuPrice(d,s))
 if(!prices.length||prices.includes(''))return d.base.style.currency==='CNY'?'待补泰铢价':'未定价'
 const values=prices.map(Number),min=Math.min(...values),max=Math.max(...values)
 return (min===max?min:min+' ~ '+max)+' '+(d.base.style.currency==='CNY'?'THB':d.base.style.currency)
}
export function draftChart(d:Draft){
 return d.chart_cover||d.images.find(i=>i.transform.size_chart)?.asset_id||d.size_chart?.asset_id
}
export function packageDimensions(d:Draft){
 const style=d.base.style,raw=record(style.attributes?.miaoshou)
 return ['packageLength','packageWidth','packageHeight'].map(k=>Number(style.logistics?.[k]??raw[k]))
}

// 已绑定店铺的稿件同时核对店铺参数。最终提交仍需选店后的实时预检。
type Check={running?:boolean;issues?:string[];warning?:string}
export function overview(d:Draft,events:DraftEvent[],failed:Set<string>,historyMissing:boolean,check?:Check,shop?:Shop){
 const style=d.base.style,attrs=style.attributes||{},raw=record(attrs.miaoshou),meta=record(attrs.miaoshou_metadata)
 const issues:string[]=[],warnings:string[]=[]
 const colors=new Set(d.skus.map(s=>s.color_code))
 const price=priceRange(d)
 const title=d.title_th.trim(),weight=d.weight_g??style.weight_g
 if(!title)issues.push('请补充泰语标题')
 else if(!/[ก-ฮ]/u.test(title)||Array.from(title).length<25||Array.from(title).length>255)issues.push('泰语标题须为 25～255 个字符')
 if(!d.description_th.trim()||Array.from(d.description_th).length>10000)issues.push('请核对商品描述')
 if(check?.issues)issues.push(...check.issues)
 if(check?.warning)warnings.push(check.warning)
 if(!/^[1-9]\d{0,19}$/.test(String(raw.cid)))issues.push('请在类目与属性中选择末级类目')
 if((attrs.pending_tk||meta.version!==2)&&!check?.issues?.length&&!check?.warning&&!check?.running)
  issues.push(d.shop_product?'请核对绑定店铺的类目、仓库和销售规格':'请在编辑中选择店铺并确认发布配置')
 if(!(weight>0&&weight<=100000)||!packageDimensions(d).every(n=>n>0&&n<=1000))issues.push('请补齐包裹重量和尺寸')
 if(price==='未定价')issues.push('请核对 SKU 售价')
 if(price==='待补泰铢价')issues.push('请补充有效的泰铢税前售价')
 if(!d.skus.length)issues.push('缺少可售 SKU')
 if(d.skus.some(s=>{
  const n=d.overrides?.[s.sku]?.stock??record(attrs.pending_tk).stock??meta.stock
  return n==null||n===''||!Number.isSafeInteger(Number(n))||Number(n)<0||Number(n)>99999999
 }))issues.push('请核对 SKU 库存')
 const pictures=draftPictures(d)
 const chart=draftChart(d)
 if((d.picture_layout&&!d.picture_layout.detail.length)||
  (record(attrs.product_detail).omit_template_images!==true&&!pictures.some(i=>i.kind==='detail'&&!i.transform.size_chart&&i.asset_id!==chart)))issues.push('请添加详情图')
 const covers=pictures.filter(i=>i.kind==='main'&&i.asset_id)
 if(!covers.length||covers.length>9)issues.push('展示图须为 1～9 张')
 const skuImages=new Set(pictures.filter(i=>i.kind==='sku'&&i.asset_id).map(i=>i.color_code))
 const missing=[...colors].filter(c=>!skuImages.has(c))
 if(missing.length)issues.push('缺少选色图：'+missing.join('、'))
 if(meta.size_chart_required&&!chart)issues.push('缺少尺码图')
 // 模板缺少某个颜色图时，组合引擎会复用同套系中已就绪的成品图。
 // 复用是已支持的发布策略，不应再把发布稿标成“待核对”或阻断选店。
 if(pictures.some(i=>failed.has(i.asset_id))||d.product_detail?.asset_ids?.some(id=>failed.has(id))||chart&&failed.has(chart))warnings.push('图片加载失败，请重试')
 if(historyMissing)warnings.push('投店记录未完整加载')
 if(d.shop_product&&!historyMissing&&!events.length){
  if(!shop||!validShop(shop))issues.push('请检查绑定店铺的授权和启用状态')
  else if(!attrs.pending_tk&&meta.version===2&&!issues.length&&!warnings.length)
   previewListing({...d,images:pictures},shop,{},issues)
 }
 const states=events.map(r=>r.state)
  const status=states.some(s=>s==='uncertain'||s==='created')?'待核实':
   states.includes('publish_failed')||states.includes('failed')?'投店失败':states.some(s=>!['published','verified','cancelled'].includes(s))?'进行中':
  states.includes('published')?'已发布':states.includes('verified')?'已创建采集箱':
  check?.running?'核对中':issues.length?'待完善':warnings.length?'待核对':'可选店'
 return {draft:d,pair:draftPair(d),events,status,price,colors:colors.size,issues:[...new Set([...issues,...warnings])]}
}
export type DraftOverview=ReturnType<typeof overview>
