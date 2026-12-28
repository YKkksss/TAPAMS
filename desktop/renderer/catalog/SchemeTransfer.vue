<script setup lang="ts">
import {computed,ref} from 'vue'
import type {Shop} from '../model'
import {record,warehouses} from './tk'
import {copyFields,copyScheme,schemeKey,sectionsList,sections,type Section,type ShopCatalog,type ShopProduct} from './shopProducts'

const props=defineProps<{source:ShopProduct;catalog:ShopCatalog;shops:Shop[]}>()
const emit=defineEmits<{apply:[rows:ShopProduct[],created:boolean]}>()
const dialog=ref<HTMLDialogElement>()
const update=ref(false),busy=ref(false),error=ref(''),search=ref('')
const chosen=ref<string[]>([]),keys=ref<Section[]>([])
const candidates=computed(()=>props.shops.flatMap(s=>{
 const items=props.catalog.shops.filter(row=>row.shop===s.external_shop_id)
 const name=s.name
 return update.value?items.map(row=>({key:schemeKey(row),name,info:row.name+' · '+row.weight+' g · 类目 '+row.cid})):
  [{key:s.external_shop_id,name,info:items.length?'已有 '+items.length+' 套':'未配置'}]
}))
const visible=computed(()=>candidates.value.filter(row=>(row.name+' '+row.info).toLowerCase().includes(search.value.trim().toLowerCase())))
const all=computed(()=>visible.value.length>0&&visible.value.every(row=>chosen.value.includes(row.key)))
function selectVisible(){
 const ids=visible.value.map(row=>row.key)
 chosen.value=all.value?chosen.value.filter(id=>!ids.includes(id)):[...new Set([...chosen.value,...ids])]
}
function reset(edit=false){
 update.value=edit;error.value=search.value='';chosen.value=[];keys.value=[]
}
defineExpose({show(){reset();dialog.value?.showModal()}})
async function apply(){
 if(busy.value||!chosen.value.length)return
 const {catalog,source}=props
 error.value=''
 if(update.value){
  if(!keys.value.length)return
  const rows=catalog.shops.filter(p=>chosen.value.includes(schemeKey(p)))
  const change=keys.value.includes('category')&&rows.some(row=>row.cid!==source.cid)
  if(!window.confirm('用「'+source.name+'」一次性覆盖 '+rows.length+' 套方案的「'+keys.value.map(k=>sections[k]).join('、')+'」？'+
   (change?'类目变更会清除旧样板，需重新匹配规格。':'')+'仓库、品牌和已生成的发布稿保持不变。'))return
  for(const row of rows)copyFields(row,source,keys.value)
  dialog.value?.close()
  emit('apply',rows,false)
  return
 }
 const ids=chosen.value
 if(catalog.shops.length+ids.length>200){error.value='本款最多保存 200 套店铺方案';return}
 if(ids.length>100){error.value='单次最多读取 100 家店铺仓库，请分批选择';return}
 busy.value=true
 try{
  const response=await window.pod.miaoshouTkWarehouses({shop_ids:[...ids]})
  if(!response.ok)throw Error(response.detail||'读取发货仓库失败，请稍后重试')
  const snapshot=record(response.value)
  if(snapshot.source==='fallback')throw Error('仓库信息已过期，请刷新后重试')
  const rows=ids.map(shop=>{
   const row=copyScheme(source,shop,catalog.shops,source.name)
   const choices=warehouses(record(snapshot.data),shop).filter(w=>w.primary&&!w.disabled)
   if(choices.length===1)row.warehouse=choices[0].id
   return row
  })
  dialog.value?.close()
  emit('apply',rows,true)
 }catch(e){error.value=e instanceof Error?e.message:'读取店铺资料失败'}
 finally{busy.value=false}
}
</script>

<template>
 <dialog ref="dialog" aria-label="复制到店铺" @cancel="busy&&$event.preventDefault()">
  <h3>复制到店铺 · {{source.name}}</h3>
  <fieldset :disabled="busy">
   <div class="mode">
    <button :aria-pressed="!update" @click="reset()">新增方案</button>
    <button :aria-pressed="update" @click="reset(true)">更新已有方案</button>
   </div>
   <small>{{update?'只替换勾选的资料，保留每家店的仓库和品牌。':'每家店新增一套，原方案保留。自动选择本店唯一的默认仓库。'}}</small>
   <div v-if="update" class="fields">
    <label v-for="k in sectionsList" :key="k"><input type="checkbox" v-model="keys" :value="k"/>{{sections[k]}}</label>
   </div>
   <div class="tools">
    <input type="search" v-model="search" :placeholder="update?'搜索店铺或方案':'搜索店铺'"/>
    <button @click="selectVisible" :disabled="!visible.length">{{all?'清除当前':'全选当前'}}</button>
   </div>
   <div class="stores">
    <label v-for="item in visible" :key="item.key">
     <input type="checkbox" :value="item.key" v-model="chosen"/><b>{{item.name}}</b><small>{{item.info}}</small>
    </label>
    <small v-if="!visible.length">没有匹配的{{update?'方案':'店铺'}}</small>
   </div>
   <small v-if="error" role="alert">{{error}}</small>
   <div class="tools">
    <small>已选 {{chosen.length}} {{update?'套方案':'家店铺'}}<template v-if="search&&chosen.length">，含筛选隐藏项</template></small>
    <button @click="dialog?.close()">取消</button>
    <button class="accept" @click="apply" :disabled="!chosen.length||update&&!keys.length">{{busy?'读取仓库中…':update?'更新所选资料':'复制为新方案'}}</button>
   </div>
  </fieldset>
 </dialog>
</template>

<style scoped>
dialog{width:min(580px,94vw);max-height:88vh;overflow:auto;border:1px solid var(--line);border-radius:12px;padding:20px;background:var(--cockpit-bg);color:inherit}
dialog::backdrop{background:#0009}h3{font-size:16px;margin:0 0 16px;overflow-wrap:anywhere}
fieldset{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin:0;border:0;padding:0;min-width:0}
.mode,.fields,.tools,label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tools>small{margin-right:auto}small{color:var(--muted);line-height:1.6}
button,input[type=search]{font:inherit;color:inherit;background:var(--cockpit-input);border:1px solid var(--line);border-radius:6px;padding:8px 10px}
button{cursor:pointer}input[type=search]{min-width:0;flex:1}input[type=checkbox]{margin:0;accent-color:var(--accent)}
button[aria-pressed=true],button:enabled:hover{color:var(--accent);border-color:currentColor}
button.accept:enabled{color:#0c1b18;background:var(--accent)}
:disabled{opacity:.6;cursor:default}label{cursor:pointer}
.stores{max-height:35vh;overflow:auto}
.stores label{padding:10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.stores label:has(:checked){background:var(--soft)}.stores small{margin-left:auto}
[role=alert]{color:#e16452}
</style>
