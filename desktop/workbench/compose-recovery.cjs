const fs=require('node:fs')
const path=require('node:path')
const {createHash}=require('node:crypto')

// 恢复记录只属于当前服务、组织和成员。系统加密不可用时不落明文。
function recovery(cache,user){
 const safe=cache?.safeStorage
 if(!cache?.directory||!safe?.isEncryptionAvailable()||safe.getSelectedStorageBackend?.()==='basic_text')return
 const scope=createHash('sha256').update(JSON.stringify([cache.origin,user.organization_id,user.member_id])).digest('hex')
 const dir=path.join(cache.directory,'pending-compositions',scope)
 function filename(key){
  if(!/^[a-f0-9-]{36}$/i.test(key))throw Error('invalid')
  return path.join(dir,key+'.job')
 }
 return {
  save(task){
   const {key,name,items,draft,progress}=task
   const file=filename(key)
   if(task.state==='saved'){fs.rmSync(file,{force:true});return}
   fs.mkdirSync(dir,{recursive:true,mode:0o700})
   const bytes=safe.encryptString(JSON.stringify({scope,key,name,items,draft,progress,state:task.state,titleSpec:task.titleSpec,titleRequest:task.titleRequest,
    createdAt:task.createdAt,children:task.children,style:task.style,templateName:task.templateName,pairKey:task.pairKey}))
   fs.writeFileSync(file+'.tmp',bytes,{mode:0o600})
   fs.renameSync(file+'.tmp',file)
  },
  restore(){
   const tasks=[]
   if(!fs.existsSync(dir))return tasks
   for(const name of fs.readdirSync(dir)){
    if(!name.endsWith('.job'))continue
    try{
     const file=filename(name.slice(0,-4))
     const item=JSON.parse(safe.decryptString(fs.readFileSync(file)))
     if(item.scope!==scope||item.draft.id!==item.key||item.key+'.job'!==name||!Array.isArray(item.items)||item.items.length<item.draft.images.length)continue
     item.imageDone=item.draft.images.length
     item.imageTotal=item.items.length
     if(item.state==='needsTitle'&&item.items.length===item.draft.images.length&&!item.draft.title_th){
       tasks.push({...item,kind:'compose',error:'图片已就绪，请在组合贴图补充泰语标题'})
       continue
     }
     tasks.push({...item,kind:'compose',state:'failed',error:item.items.length===item.draft.images.length?'保存结果待核对，重试将沿用原稿号':'本机任务中断，可从已上传的图片继续'})
    }catch{continue}
   }
   return tasks
  }
 }
}
module.exports={recovery}
