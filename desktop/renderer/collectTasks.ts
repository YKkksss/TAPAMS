import type {CollectBoxItem} from './model'

const phases:Record<string,[string,number]>={
 queued:['排队中',0],checking:['核对店铺与商品',5],uploading:['转存图片',10],
 rechecking:['复核店铺配置',76],creating:['创建采集箱商品',81],verifying:['回读核验',88]
}
export function collectStage(row:CollectBoxItem){
 const phase=phases[row.phase||'']
 if(row.state==='failed'&&row.phase==='confirmed_absent')return '未创建，可重新预检'
 if(row.state==='submitting')return phase?.[0]||'创建中'
 if(row.state==='failed')return (phase?.[0]||'创建')+'失败'
 if(row.state==='uncertain')return '创建结果待核实'
 if(!row.verified)return '已入箱，核验未通过'
 if(row.published&&row.publish_status==='published')return '已上架'
 switch(row.publish_status){
  case 'submitting':return '提交上架中'
  case 'accepted':return '上架已受理'
  case 'failed':return '上架失败'
  case 'skipped':return '未提交上架'
  case 'unknown':return '上架结果待核实'
  default:return row.publish_requested?'上架待核实':'已入箱并核验'
 }
}
export function recoveryInput(rows:CollectBoxItem[]){
 const first=rows[0]
 if(!first?.print_code||!first.draft_id||rows.length>100)return
 const scope=new Set(first.shop_ids?.length?first.shop_ids:[first.shop_id])
 if(scope.size!==rows.length)return
 const versions:Record<string,number>={}
 for(const r of rows){
  if(!r.can_confirm_absent||r.state!=='uncertain'||r.detail_id||r.verified||r.published||
    r.draft_id!==first.draft_id||r.print_code!==first.print_code||r.job_id!==first.job_id||
    !r.id||Object.hasOwn(versions,r.id)||!r.row_version||!Number.isSafeInteger(r.row_version)||r.row_version<1||!scope.delete(r.shop_id))return
  versions[r.id]=r.row_version
 }
 return {draft_id:first.draft_id,print_code:first.print_code,versions}
}
export function collectState(row:CollectBoxItem){
 if(row.state==='submitting'||row.state==='created'&&row.verified&&['submitting','accepted'].includes(row.publish_status||''))return 'active'
 if(row.state==='created'&&row.verified&&(row.published&&row.publish_status==='published'||!row.publish_requested&&!row.publish_status))return 'done'
 return 'attention'
}
export function collectReason(row:CollectBoxItem){
 if(collectState(row)!=='attention')return ''
 const msg=row.last_error||row.publish_error||row.message||collectStage(row)
 return row.error_code&&!msg.includes(row.error_code)?row.error_code+' · '+msg:msg
}
function percent(row:CollectBoxItem){
 if(collectState(row)==='done')return 100
 if(row.state==='created')return row.verified?95:88
 if(row.phase==='uploading'&&row.image_total)return 10+Math.round(65*Math.min(1,(row.image_done||0)/row.image_total))
 return phases[row.phase||'']?.[1]||0
}
export function collectTasks(items:CollectBoxItem[]){
 const groups=new Map<string,CollectBoxItem[]>()
 for(const row of items){
  const legacy=row.shop_ids?.length&&row.created_at?[row.draft_id,row.created_at,...[...row.shop_ids].sort()].join('/'):row.id
  const key='collect-'+(row.job_id||legacy)
  const rows=groups.get(key)||[]
  rows.push(row)
  groups.set(key,rows)
 }
 return [...groups].map(([id,rows])=>{
  const first=rows[0]
  const live=rows.find(r=>collectState(r)==='active')
  const issues=rows.filter(r=>collectState(r)==='attention')
  const status=live?'active' as const:issues.length?'attention' as const:'done' as const
  const stage=collectStage(live||issues[0]||first)
  const publishing=rows.some(r=>r.publish_requested||r.publish_status)
  const images=first.image_total?'图片 '+(first.image_done||0)+' / '+first.image_total+(first.reused?' · 复用 '+first.reused:''):''
  const shops=rows.map(r=>r.shop_name||r.shop_id.slice(0,8)).join('、')
  const confirmed=rows.filter(r=>collectState(r)==='done').length
  const partial=rows.some(r=>collectStage(r)!==stage)
  return {id,source:'collect' as const,type:'publish' as const,label:publishing?'入箱并上架':'创建采集箱商品',
   title:(first.print_code||first.draft_id.slice(0,8))+' · '+shops,status,statusLabel:partial?'部分店铺 · '+stage:stage,
   progress:Math.round(rows.reduce((sum,r)=>sum+percent(r),0)/rows.length),
   progressLabel:[images,(publishing?'已上架 ':'已核验 ')+confirmed+' / '+rows.length+' 家'].filter(Boolean).join(' · '),
   error:issues.length?[...new Set(issues.map(collectReason))].join(' / '):'',
   createdAt:first.updated_at||first.created_at||'',raw:rows}
 })
}
