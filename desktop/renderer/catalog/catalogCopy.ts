import {defaultChartAsset} from '../../workbench/composition-layout.mjs'
import type {ProductMaterial,ProductRecord} from './page'
import {plainDetail} from './listing'
import {readBlocks} from './detail'
import {flag,inheritProductChoices,record,type Choices} from './tk'
import type {Section,ShopProduct} from './shopProducts'

// 只取本款已保存资料，不复制店铺绑定、历史价格、远端图片或鉴权信息。
export function productFields(base:ProductRecord,materials:ProductMaterial[],colors:string[],sizes:string[],templates:string[],target:ShopProduct,sections:Section[]){
 const values:Partial<ShopProduct>={},missing:string[]=[]
 const attrs=base.attributes,detail=record(attrs.product_detail),raw=record(attrs.miaoshou)
 const meta=record(attrs.pending_tk||attrs.miaoshou_metadata),pkg=base.logistics
 const title=String(detail.title||attrs.title_th||raw.title||'').trim()
 if(sections.includes('title')){
  values.name=base.name
  if(title)values.title=title
  else missing.push('泰语标题')
 }
 if(sections.includes('description')){
  const layout=readBlocks(detail)
  const description=plainDetail(layout)
  if(description){values.description=description;values.layout=layout}
  else missing.push('商品描述')
 }
 if(sections.includes('category')){
  const cid=String(base.category_id||'')
  if(/^[1-9]\d*$/.test(cid)){
   const choices:Choices={product:{},color:{attr:'',values:{}},size:{attr:'',values:{}}}
   if(String(meta.cid)===cid){
    for(const [k,v] of Object.entries(record(record(meta.choices).product))){
     if(/^\d+$/.test(k)&&Array.isArray(v)&&v.length&&v.every(id=>/^\d+$/.test(String(id))))choices.product[k]=v.map(String)
    }
   }
   if(String(raw.cid)===cid)inheritProductChoices(choices,raw.productAttributes)
   values.cid=cid
   if(Object.keys(choices.product).length||cid!==target.cid)values.attributes=choices.product
   if(!Object.keys(choices.product).length)missing.push('类目属性')
  }else missing.push('类目')
 }
 if(sections.includes('images')){
  if(templates.length===1)values.template=templates[0]
  else if(!templates.includes(target.template))missing.push('图片模板（请手选）')
  const chart=defaultChartAsset(record(attrs.size_chart),materials)
  if(chart)values.chart=chart
  else missing.push('尺码图')
 }
 if(sections.includes('variants')){
  if(colors.length&&sizes.length){values.colors=colors;values.sizes=sizes}
  else missing.push('销售规格')
 }
 if(sections.includes('pricing')){
  if(Number(base.price)>0&&base.currency==='CNY'&&Number(Number(base.price).toFixed(2))===Number(base.price))values.price=Number(base.price).toFixed(2)
  else missing.push('人民币售价')
  if(Number(pkg.originPrice)>0&&pkg.originCurrency==='CNY'&&Number(Number(pkg.originPrice).toFixed(2))===Number(pkg.originPrice))values.cost=Number(pkg.originPrice).toFixed(2)
  else missing.push('人民币货源价')
  if(meta.stock!=null&&Number.isInteger(Number(meta.stock))&&Number(meta.stock)>=0)values.stock=Number(meta.stock)
  else missing.push('默认库存')
 }
 if(sections.includes('shipping')){
  const dims={weight:base.weight_g,length:pkg.packageLength,width:pkg.packageWidth,height:pkg.packageHeight}
  for(const [k,v] of Object.entries(dims))if(Number.isInteger(Number(v))&&Number(v)>0)Object.assign(values,{[k]:Number(v)})
  if(Object.keys(dims).some(k=>!(k in values)))missing.push('部分重量或尺寸')
  if((meta.cod??raw.isCodOpen)!=null)values.cod=flag(meta.cod??raw.isCodOpen)
  else missing.push('货到付款')
 }
 return {values:JSON.parse(JSON.stringify(values)) as Partial<ShopProduct>,missing}
}
