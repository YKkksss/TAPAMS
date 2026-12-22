import assert from 'node:assert/strict'
import path from 'node:path'
import sharp from 'sharp'

export async function samples(){
  const shapes=[
    '<circle cx="100" cy="100" r="64" fill="#e34d8e"/>',
    '<rect width="200" height="200" fill="white"/><path d="M100 12L190 180H10Z" fill="#094654"/>',
    '<path d="M65 18Q100 48 135 18L192 48L170 95H145V190H55V95H30L8 48Z" fill="#118c8f"/>',
    '<rect width="200" height="200" fill="white"/><path d="M45 10H155L175 190H118L100 80L82 190H25Z" fill="#334762"/>'
  ]
  return Promise.all(shapes.map(shape=>sharp(Buffer.from('<svg width="200" height="200">'+shape+'</svg>')).png().toBuffer()))
}

export async function checkSources(page,dir){
  const files=await samples()
  for (const [i,bytes] of files.entries()) await sharp(bytes).toFile(path.join(dir,'abcd'[i]+'.png'))
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const pick=name=>page.getByLabel('选择 '+name,{exact:true}).check()
  await page.getByRole('link',{name:'选品中心',exact:true}).click()
  await click('上传本地素材')
  await page.locator('article img').nth(3).waitFor()
  await page.getByText(/重复，已跳过/).waitFor()
  await page.getByTitle('重试').waitFor()
  await sharp(files[0]).toFile(path.join(dir,'bad.png'))
  await page.getByTitle('重试').click()
  await page.getByText(/重复，已跳过/).nth(1).waitFor()
  for (const key of 'abcd') {
    const text=await page.locator('article').filter({hasText:key+'.png'}).innerText()
    assert.match(text,'ab'.includes(key)?/印花素材/:/服装素材/)
  }
  if (process.env.TAPAMS_CAPTURE) await page.screenshot({path:process.env.TAPAMS_CAPTURE})
  await click('预览 a.png')
  await page.locator('dialog img').waitFor()
  await page.locator('dialog').getByText('改为服装').click()
  await page.getByText('人工调整').waitFor()
  await pick('a.png')
  await pick('c.png')
  await click('改为印花')
  await page.getByText('已调整 2 张素材').waitFor()
  await click('印花素材')
  await pick('a.png')
  await pick('b.png')
  await click('确认处理')
  await click('正背配对')
  await page.getByLabel('模拟 AI 裂变').check()
  await click('提交模拟裂变')
  await page.locator('article').filter({hasText:'待裂变'}).nth(1).waitFor()
  await page.getByRole('link',{name:'任务中心'}).click()
  await page.getByRole('link',{name:'选品中心',exact:true}).click()
  await page.locator('article').filter({hasText:'人工调整'}).nth(1).waitFor()
  console.log('混传二分类、重复、单项重试、预览、单张和批量改类、正背登记与重新读取通过')
}
export async function checkSourcesAPI(request,self,other) {
  await request('/sources',401)
  assert.equal((await request('/sources',200,other)).items.length,4)
  const {items}=await request('/sources',200,self)
  assert.equal(items.length,4)
  assert.equal(new Set(items.map(i=>i.batch_id)).size,1)
  const first=await request('/sources?limit=2',200,self)
  const next=await request('/sources?cursor='+encodeURIComponent(first.next_cursor),200,self)
  assert.equal(new Set([...first.items,...next.items].map(i=>i.id)).size,4)
  const [a,b,c,d]=['a','b','c','d'].map(n=>items.find(i=>i.name===n+'.png'))
  const ref=({id,revision})=>({id,revision})
  assert.equal(a.revision,3)
  assert.equal((await request('/sources?batch_id='+a.batch_id,200,self)).items.length,4)
  assert.equal((await request('/sources?day=2000-01-01',200,self)).items.length,0)
  await request('/sources?day=invalid',400,self)
  await request('/sources?category=print&cursor='+encodeURIComponent(first.next_cursor),400,self)
  assert.equal(a.intents[0].partner_id,b.id)
  assert.equal(b.intents[0].side,'back')
  const shared=await request('/sources/'+a.id,200,other)
  assert.equal(shared.uploaded_by,'p04test')
  assert.equal(shared.intents[0].confirmed_by,'p04test')
  await request('/sources/classify',400,other,{items:[ref(a)],category:'garment',actor_id:a.id})
  await request('/sources/classify',409,self,{items:[ref(c),{id:a.id,revision:1}],category:'garment'})
  assert.equal((await request('/sources/'+c.id,200,self)).category,'print')
  const confirm={items:[ref(a),ref(b)],face_mode:'pair',generate:true,count:5}
  assert.equal((await request('/sources/confirm',200,self,confirm)).changed,0)
  await request('/sources/confirm',400,self,{...confirm,count:11})
  await request('/sources/confirm',400,self,{...confirm,items:[ref(a),ref(d)]})
  assert.equal((await request('/sources/confirm',200,other,{items:[ref(a),ref(d)],face_mode:'front'})).changed,2)
  assert.equal((await request('/sources/'+d.id,200,self)).intents[0].route,'extract')
  assert.equal((await request('/sources/'+a.id,200,self)).intents[0].route,'direct')
  await request('/sources/classify',200,other,{items:[ref(c)],category:'garment'})
  await request('/sources/classify',409,self,{items:[ref(c)],category:'print'})
  const edited=await request('/sources/'+c.id,200,self)
  assert.equal(edited.uploaded_by,'p04test')
  assert.equal(edited.corrected_by,'p07other')
  assert.equal(edited.category,'garment')
  assert.equal((await request('/sources/'+a.id,200,self)).intents[0].confirmed_by,'p07other')
  const log=await request('/audit-events?entity_id='+c.id,200,self)
  const actor=(await request('/me',200,other)).member_id
  assert.ok(log.items.some(e=>e.action==='source.correct' && e.actor_id===actor && e.actor_name==='p07other'))
  assert.ok(log.items.some(e=>e.action==='source.upload' && e.actor_name==='p04test'))
  await request('/sessions/current',204,other,undefined,'DELETE')
  await request('/sources',401,other)
  await request('/sources',200,self)
  console.log('同公司共享、账号追溯、防冒名、会话独立、分页、版本冲突及确认幂等通过')
}
