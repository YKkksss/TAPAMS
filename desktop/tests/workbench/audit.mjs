import {listPackage,extractFile} from '@electron/asar'
import {readFileSync,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {normalize} from 'node:path'

const root = 'dist/workbench'
const archive = root + '/win-unpacked/resources/app.asar'
const files = listPackage(archive).map(f=>f.replaceAll('\\','/').replace(/^\//,''))
const meta = JSON.parse(extractFile(archive,'package.json'))
assert.equal(meta.main,'workbench/main.cjs')
for (const f of files) {
  if (f.startsWith('renderer')) {
    assert.match(f,/^renderer(?:\/dist(?:\/(?:index\.html|assets(?:\/index-[\w-]+\.(?:css|js))?))?)?$/)
  } else if (f.startsWith('node_modules')) {
    assert.match(f,/^node_modules(?:\/eventsource-parser(?:\/(?:package\.json|LICENSE|dist(?:\/index\.cjs)?))?)?$/)
  } else {
    assert.match(f,/^(?:package\.json|workbench(?:\/(?:classify|device|events|executor|files|main|preload|runtime|session|session-store|sourcing)\.cjs)?|desktop(?:\/window-options\.cjs)?)$/)
  }
  if (statSync(f).isFile()) {
    const packed = extractFile(archive,normalize(f))
    const local = readFileSync(f)
    if (f.endsWith('package.json')) assert.equal(JSON.parse(packed).version,JSON.parse(local).version)
    else assert.ok(packed.equals(local),'包内文件与本地构建不一致：'+f)
  }
}
for (const f of [meta.main,'workbench/preload.cjs','renderer/dist/index.html','node_modules/eventsource-parser/package.json','node_modules/eventsource-parser/dist/index.cjs']) assert.ok(files.includes(f),f)
const exe = root + '/TAPAMS-' + meta.version + '-win-x64.exe'
assert.ok(statSync(exe).size>0)
console.log('工作台独立包核验通过',exe,createHash('sha256').update(readFileSync(exe)).digest('hex'))
