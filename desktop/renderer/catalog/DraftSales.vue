<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {RotateCcw} from '@lucide/vue'
import type {Draft} from '../CompositionPage.vue'

const props=defineProps<{draft:Draft;stock?:number}>()
const d=props.draft
const style=d.base.style
const colors=[...new Set(d.skus.map(s=>s.color_code))]
const sizes=[...new Set(d.skus.map(s=>s.size_code))]
const color=ref(''),size=ref(''),query=ref('')
const price=ref(''),stock=ref<number|''>('')
const selected=ref<string[]>([])
const rows=computed(()=>d.skus.filter(row=>
  (!color.value||row.color_code===color.value)&&(!size.value||row.size_code===size.value)
  &&row.sku.toLowerCase().includes(query.value.trim().toLowerCase())))
watch([color,size,query],()=>{selected.value=[]})
const all=computed(()=>!!rows.value.length&&rows.value.length===selected.value.length)
const previous=ref<Record<string,{price?:string;stock?:number}>>()
const amount=/^[0-9]{1,10}(\.[0-9]{1,4})?$/
const valid=computed(()=>(price.value!==''||stock.value!=='')&&(!price.value||(amount.test(price.value)&&Number(price.value)>0))
 &&(stock.value===''||(Number.isInteger(stock.value)&&stock.value>=0&&stock.value<=99999999)))
function apply(){
 if(!valid.value||!d.overrides)return
 const keys=selected.value.length?selected.value:rows.value.map(r=>r.sku)
 previous.value=Object.fromEntries(keys.map(key=>[key,{...d.overrides![key]}]))
 for(const key of keys){
  if(price.value)d.overrides[key].price=price.value
  if(stock.value!=='')d.overrides[key].stock=stock.value
 }
 price.value='';stock.value=''
}
function undo(){
 if(d.overrides&&previous.value)Object.assign(d.overrides,previous.value)
 previous.value=undefined
}
</script>
<template>
 <div v-if="draft.overrides" class="sku-editor">
  <div class="filters">
   <b>SKU 列表</b><small>已选 {{selected.length}} / {{rows.length}}</small>
   <select v-model="color" aria-label="按颜色筛选"><option value="">全部颜色</option><option v-for="c in colors" :key="c">{{c}}</option></select>
   <select v-model="size" aria-label="按尺码筛选"><option value="">全部尺码</option><option v-for="s in sizes" :key="s">{{s}}</option></select>
   <input type="search" v-model="query" placeholder="搜索 SKU" aria-label="筛选 SKU"/>
   <input inputmode="decimal" v-model.trim="price" placeholder="统一售价" aria-label="统一售价"/>
   <input type="number" v-model.number="stock" min="0" max="99999999" placeholder="统一库存" aria-label="统一库存"/>
   <button type="button" :disabled="!rows.length||!valid" @click="apply">应用到 {{selected.length||rows.length}} 个 SKU</button>
   <button type="button" v-if="previous" title="撤销批量修改" aria-label="撤销批量修改" @click="undo"><RotateCcw :size="15"/></button>
  </div>
  <div class="sheet">
   <table>
    <thead><tr>
     <th><input type="checkbox" aria-label="全选筛选结果" :checked="all" :indeterminate="!!selected.length&&!all" @change="selected=all?[]:rows.map(r=>r.sku)"/></th>
     <th>颜色</th><th>尺码</th><th>货源价格</th><th>售价 · {{style.currency}}</th><th>库存</th><th>平台 SKU</th>
    </tr></thead>
    <tbody @input="previous=undefined">
     <tr v-for="s in rows" :key="s.sku" :class="{picked:selected.includes(s.sku)}">
      <td><input type="checkbox" :aria-label="'选择 '+s.sku" :value="s.sku" v-model="selected"/></td>
      <td>{{s.color_code}}</td><td>{{s.size_code}}</td>
      <td>{{style.logistics?.originCurrency}} {{style.logistics?.originPrice||'未填'}}</td>
      <td><input inputmode="decimal" :aria-label="s.sku+' 售价'" :placeholder="String(style.price)" v-model.trim="draft.overrides[s.sku].price"/></td>
      <td><input type="number" min="0" max="99999999" :aria-label="s.sku+' 库存'" :placeholder="String(props.stock??'未设置')" v-model.number="draft.overrides[s.sku].stock"/></td>
      <td>{{s.sku}}</td>
     </tr>
    </tbody>
   </table>
   <p v-if="!rows.length">没有匹配的 SKU</p>
  </div>
 </div>
</template>
<style scoped>
.sku-editor{min-width:0;margin-top:18px}
.filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.filters small{margin-right:auto;color:var(--muted)}
.filters button{min-height:34px;padding:0 10px;border-radius:5px;color:var(--accent)}
.filters input,.filters select,td input:not([type=checkbox]){width:108px;color:inherit;border:1px solid var(--line);background:var(--cockpit-input);padding:7px 9px;font:inherit;border-radius:5px}
input[type=checkbox]{width:15px;height:15px;accent-color:var(--accent)}
.sheet{max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:6px;overscroll-behavior:contain}
table{width:100%;border-collapse:separate;border-spacing:0;text-align:left;font-variant-numeric:tabular-nums}
th,td{padding:8px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
th{background:var(--cockpit-input);position:sticky;top:0;z-index:1;color:var(--muted);font-weight:500}
td:last-child{font-family:monospace}
.picked,tbody tr:hover{background:var(--soft)}
.sheet p{padding:18px;text-align:center}
</style>
