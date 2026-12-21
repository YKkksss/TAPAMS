const {dialog} = require('electron')
const path = require('node:path')
const {setTimeout:delay} = require('node:timers/promises')
const session = require('../../workbench/session.cjs')
const createSession = session.createSession
const dir = process.env.P04_TEST_ROOT
if (!dir || process.env.TAPAMS_API_ORIGIN !== 'http://127.0.0.1:29140') throw Error('必须使用隔离联调环境')
dialog.showOpenDialog = async (_win,options) => ({filePaths:(options.properties.includes('multiSelections')
  ? ['a.png','b.png','c.png','d.png','a.png','bad.png']:['input.png']).map(file=>path.join(dir,file))})
dialog.showSaveDialog = async () => ({filePath:path.join(dir,'output.png')})

// 仅在测试进程注入：保持运算超过第一次续约间隔，不调用正式业务或发布流程。
session.createSession = options => createSession({...options,handlers:{
  async extract(input,ctx) {
    if (input.asset_ids?.length !== 1) throw Error('缺少测试素材')
    ctx.report(42)
    await delay(26000,undefined,{signal:ctx.signal})
    ctx.guard()
    return {outcome:'succeeded'}
  }
}})
require('../../workbench/main.cjs')
