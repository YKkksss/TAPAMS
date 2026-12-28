<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {RotateCcw,X} from '@lucide/vue'
import type {Draft} from '../ProductDraftPage.vue'
import {validTHB} from './listing'

const props=defineProps<{draft:Draft;stock?:number}>()
const d=props.draft
const style=d.base.style
const colors=[...new Set(d.skus.map(s=>s.color_code))]
const sizes=[...new Set(d.skus.map(s=>s.size_code))]
const color=ref(''),size=ref(''),query=ref('')
const selected=ref<string[]>([])
const rows=computed(()=>d.skus.filter(row=>
  (!color.value||row.color_code===color.value)&&(!size.value||row.size_code===size.value)
  &&row.sku.toLowerCase().includes(query.value.trim().toLowerCase())))
watch([color,size,query],()=>{selected.value=[]})
const all=computed(()=>!!rows.value.length&&rows.value.length===selected.value.length)
const previous=ref<Record<string,{originPrice?:string;price?:string;price_thb?:string;stock?:number}>>()
const amount=/^[0-9]{1,10}(\.[0-9]{1,4})?$/
type BatchField='originPrice'|'price'|'price_thb'|'stock'
const batchDialog=ref<HTMLDialogElement>()
const batchField=ref<BatchField>('price')
const batchValue=ref<string|number>('')
const batchScope=ref<'all'|'selected'>('all')
const displayCurrency=computed(()=>batchField.value==='price_thb'?'THB':batchField.value==='originPrice'?(style.logistics?.originCurrency||'未设币种'):style.currency)
const fieldLabels={originPrice:'货源价格',price:style.currency==='CNY'?'人民币参考价':'税前售价',price_thb:'税前售价',stock:'库存'}
const fields=(Object.keys(fieldLabels) as BatchField[]).filter(k=>k!=='price_thb'||style.currency==='CNY')
const batchLabel=computed(()=>fieldLabels[batchField.value])
const batchTitle=computed(()=>'批量修改'+batchLabel.value)
const batchKeys=computed(()=>batchScope.value==='selected'?selected.value:rows.value.map(row=>row.sku))
const batchValid=computed(()=>{
  const value=String(batchValue.value).trim()
  if(batchField.value==='stock')return /^\d+$/.test(value)&&Number(value)>=0&&Number(value)<=99999999
  if(batchField.value==='price_thb')return validTHB(value)
  return amount.test(value)&&Number(value)>0
})
function openBatch(field:BatchField){
  batchField.value=field
  batchValue.value=''
  batchScope.value='all'
  batchDialog.value?.showModal()
}
function applyBatch(){
  if(!batchValid.value||!d.overrides||!batchKeys.value.length)return
  const keys=batchKeys.value
  previous.value=Object.fromEntries(keys.map(key=>[key,{...d.overrides![key]}]))
  for(const key of keys){
    const override=d.overrides[key]??(d.overrides[key]={})
    if(batchField.value==='originPrice')override.originPrice=String(batchValue.value).trim()
    else if(batchField.value!=='stock')override[batchField.value]=String(batchValue.value).trim()
    else override.stock=Number(batchValue.value)
  }
  batchDialog.value?.close()
  batchValue.value=''
}
function undo(){
  if(!d.overrides||!previous.value)return
  for(const [key,before] of Object.entries(previous.value)){
    const target=d.overrides[key]??(d.overrides[key]={})
    delete target.originPrice
    delete target.price
    delete target.price_thb
    delete target.stock
    Object.assign(target,before)
  }
  previous.value=undefined
}
function originPrice(sku:string){return d.overrides?.[sku]?.originPrice||String(style.logistics?.originPrice||'未填')}
</script>
<template>
 <div v-if="draft.overrides" class="sku-editor">
  <div class="filters">
   <b>SKU 列表</b><small>已选 {{selected.length}} / {{rows.length}}</small>
   <select v-model="color" aria-label="按颜色筛选"><option value="">全部颜色</option><option v-for="c in colors" :key="c">{{c}}</option></select>
   <select v-model="size" aria-label="按尺码筛选"><option value="">全部尺码</option><option v-for="s in sizes" :key="s">{{s}}</option></select>
   <input type="search" v-model="query" placeholder="搜索 SKU" aria-label="筛选 SKU"/>
   <button type="button" v-if="previous" title="撤销批量修改" aria-label="撤销批量修改" @click="undo"><RotateCcw :size="15"/></button>
  </div>
  <div class="sheet">
   <table>
    <thead><tr>
     <th><input type="checkbox" aria-label="全选筛选结果" :checked="all" :indeterminate="!!selected.length&&!all" @change="selected=all?[]:rows.map(r=>r.sku)"/></th>
     <th>颜色</th><th>尺码</th>
     <th v-for="field in fields" :key="field">{{fieldLabels[field]}} <button type="button" class="batch-link" @click="openBatch(field)">批量</button></th>
     <th>平台 SKU</th>
    </tr></thead>
    <tbody @input="previous=undefined">
     <tr v-for="s in rows" :key="s.sku" :class="{picked:selected.includes(s.sku)}">
      <td><input type="checkbox" :aria-label="'选择 '+s.sku" :value="s.sku" v-model="selected"/></td>
      <td><span :title="s.color_code">{{s.color_code}}</span></td><td><span :title="s.size_code">{{s.size_code}}</span></td>
      <td><span class="money"><span class="currency">{{style.logistics?.originCurrency||'未设币种'}}</span><span>{{originPrice(s.sku)}}</span></span><small v-if="style.logistics?.originPriceTHB" class="cost-ref">商品参考 THB {{style.logistics.originPriceTHB}}</small></td>
      <td><span class="money"><span class="currency">{{style.currency}}</span><input inputmode="decimal" :aria-label="s.sku+' '+fieldLabels.price" :placeholder="String(style.price)" v-model.trim="draft.overrides[s.sku].price"/></span></td>
      <td v-if="style.currency==='CNY'"><span class="money"><span class="currency">THB</span><input inputmode="decimal" :aria-label="s.sku+' 税前售价 THB'" :placeholder="String(style.logistics?.priceTHB||'待补填')" v-model.trim="draft.overrides[s.sku].price_thb"/></span></td>
      <td><input type="number" min="0" max="99999999" :aria-label="s.sku+' 库存'" :placeholder="String(props.stock??'未设置')" v-model.number="draft.overrides[s.sku].stock"/></td>
      <td>{{s.sku}}</td>
     </tr>
    </tbody>
   </table>
   <p v-if="!rows.length">没有匹配的 SKU</p>
  </div>
  <dialog ref="batchDialog" class="batch-modal" :aria-label="batchTitle">
   <form @submit.prevent="applyBatch">
    <header><strong>{{batchTitle}}</strong><button type="button" title="关闭" aria-label="关闭" @click="batchDialog?.close()"><X :size="18"/></button></header>
    <div class="batch-body">
     <label class="batch-value">统一设置{{batchLabel}}<span class="batch-input"><span v-if="batchField!=='stock'" class="currency">{{displayCurrency}}</span><input v-if="batchField!=='stock'" v-model.trim="batchValue" :aria-label="'统一设置'+batchLabel" inputmode="decimal" placeholder="请输入数值"/><input v-else v-model.number="batchValue" :aria-label="'统一设置'+batchLabel" type="number" min="0" max="99999999" step="1" placeholder="请输入库存"/></span></label>
     <fieldset><legend>修改范围</legend>
      <label><input type="radio" value="all" v-model="batchScope"/>此产品全部 SKU</label>
      <label><input type="radio" value="selected" v-model="batchScope" :disabled="!selected.length"/>指定规格的 SKU <small v-if="selected.length">（{{selected.length}} 个）</small></label>
     </fieldset>
    </div>
    <footer><button type="button" @click="batchDialog?.close()">取消</button><button type="submit" class="primary" :disabled="!batchValid||!batchKeys.length">确定</button></footer>
   </form>
  </dialog>
 </div>
</template>
<style scoped>
.sku-editor{min-width:0;margin-top:18px}
.filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.filters small{margin-right:auto;color:var(--muted)}
.filters button{min-height:34px;padding:0 10px;border-radius:5px;color:var(--accent)}
.filters input,.filters select,td>input[type=number]{width:108px;color:inherit;border:1px solid var(--line);background:var(--cockpit-input);padding:7px 9px;font:inherit;border-radius:5px}
input[type=checkbox]{width:15px;height:15px;accent-color:var(--accent)}
.sheet{--check:46px;--color:118px;scroll-padding:46px 0 0 calc(var(--check) + var(--color) + 80px);max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:6px;overscroll-behavior:contain}
table{width:100%;border-collapse:separate;border-spacing:0;text-align:left;font-variant-numeric:tabular-nums}
th,td{padding:8px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
th{background:var(--cockpit-input);position:sticky;top:0;z-index:2;color:var(--muted);font-weight:500}
td:last-child{font-family:monospace}
tr>:nth-child(-n+3){position:sticky;z-index:1}
tr>th:nth-child(-n+3){z-index:3}
tr>td:nth-child(-n+3){background:var(--panel)}
tr:is(.picked,:hover)>td:nth-child(-n+3){background:color-mix(in srgb,var(--panel) 90%,var(--accent))}
tr>:first-child{left:0;width:var(--check);min-width:var(--check);padding-inline:8px;text-align:center}
tr>:nth-child(2){left:var(--check);width:var(--color);min-width:var(--color)}
tr>:nth-child(3){left:calc(var(--check) + var(--color));box-shadow:1px 0 var(--line),4px 0 8px #00000008}
td:is(:nth-child(2),:nth-child(3)) span{display:block;overflow:hidden;text-overflow:ellipsis;max-width:calc(var(--color) - 24px)}
td:nth-child(3) span{max-width:64px}
.picked,tbody tr:hover{background:var(--soft)}
.batch-link{margin-left:5px;border:0;border-bottom:1px solid currentColor;border-radius:0;background:transparent;color:var(--accent);padding:0 2px;font:inherit;cursor:pointer}
.batch-link:hover{color:var(--cockpit-text)}
.sheet p{padding:18px;text-align:center}
.batch-modal{width:min(560px,calc(100% - 32px));padding:0;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--cockpit-text)}
.batch-modal::backdrop{background:rgba(5,12,18,.58)}
.batch-modal form{display:grid;gap:0}
.batch-modal header,.batch-modal footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 18px}
.batch-modal header{border-bottom:1px solid var(--line)}
.batch-modal header button{display:grid;place-items:center;border:0;background:transparent;color:var(--muted);cursor:pointer}
.batch-body{display:grid;gap:18px;padding:20px 18px}
.batch-value{display:grid;grid-template-columns:110px minmax(0,1fr);align-items:center;gap:12px}
.money,.batch-input{display:inline-flex;align-items:center;gap:7px;min-width:0;min-height:36px;padding:0 9px;border:1px solid var(--line);border-radius:5px;background:var(--cockpit-input);font-variant-numeric:tabular-nums}
.money{min-width:132px}
.cost-ref{display:block;color:var(--muted);margin-top:3px}
.currency{flex:none;border-right:1px solid var(--line);padding-right:7px;font-size:12px;line-height:1.2;color:var(--muted);font-weight:500}
.money input,.batch-input input{flex:1;min-width:0;width:0;padding:7px 0;border:0;background:transparent;color:inherit;font:inherit;outline:none}
.money:focus-within,.batch-input:focus-within{border-color:var(--accent);outline:1px solid var(--accent)}
.batch-modal fieldset{display:grid;gap:10px;border:0;padding:0;margin:0}
.batch-modal legend{margin-bottom:2px;color:var(--muted);font-size:12px}
.batch-modal fieldset label{display:flex;align-items:center;gap:8px}
.batch-modal fieldset input{accent-color:var(--accent)}
.batch-modal footer{justify-content:flex-end;border-top:1px solid var(--line)}
.batch-modal footer button{min-height:34px;border:1px solid var(--line);border-radius:6px;background:var(--cockpit-input);color:var(--cockpit-text);padding:7px 14px;font:inherit;cursor:pointer}
.batch-modal footer button.primary{border-color:transparent;background:var(--accent);color:var(--cockpit-bg)}
.batch-modal footer button:disabled{opacity:.5;cursor:not-allowed}
</style>
