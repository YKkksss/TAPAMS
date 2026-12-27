import {listPackage,extractFile} from '@electron/asar'
import {readFileSync,statSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {normalize} from 'node:path'
import config from '../../workbench/builder.cjs'

const root = config.directories.output
const archive = root + '/win-unpacked/resources/app.asar'
const files = listPackage(archive).map(f=>f.replaceAll('\\','/').replace(/^\//,''))
const meta = JSON.parse(extractFile(archive,'package.json'))
assert.equal(meta.main,'workbench/main.cjs')
assert.equal(meta.version,JSON.parse(readFileSync('package.json')).version)
// 逐项检查发布边界。允许生产入口依赖，不放行整个 src、浏览器目录或工作区。
const required=[
  'package.json','desktop/window-options.cjs','workbench/composition-layout.mjs',
  ...'account-preference ai-extraction cache-location classify compose-recovery composition events executor files image-cache main miaoshou-browser preload print-download print-workbook runtime session-store session sourcing'.split(' ').map(name=>'workbench/'+name+'.cjs'),
  ...'adapter-root geekbi sadcaptcha-client task-browser-connection temu-captcha-diagnostics temu-captcha temu-front-browser temu-grid-captcha temu-plugin-automation temu-source-facts'.split(' ').map(name=>'src/'+name+'.mjs'),
  ...'bit-cdp chrome-cdp chrome-existing chrome-owner'.split(' ').map(name=>'workspace-support/auto-listing/scripts/lib/'+name+'.mjs'),
  'renderer/dist/index.html',...readdirSync('renderer/dist/assets').map(name=>'renderer/dist/assets/'+name)
]
const allowed=new Set(required)
for(const f of required)assert.ok(files.includes(f),'安装包缺少 '+f)
for (const f of files) {
  if (!statSync(f).isFile()) continue
  if (f.startsWith('node_modules/')) {
    assert.match(f,/^node_modules\/(?:eventsource-parser|sharp|detect-libc|semver|xlsx|@img\/(?:colour|sharp-win32-x64))\//)
    assert.doesNotMatch(f,/\/(?:\.env[^/]*|[^/]+\.(?:pem|key|pfx|p12|sqlite|db|log))$/i)
  } else {
    assert.ok(allowed.has(f),'非发布文件：'+f)
    if(f.startsWith('renderer/dist/assets/'))assert.match(f,/\/[\w-]+\.(?:css|js)$/)
  }
  if (!f.startsWith('node_modules/') || f.endsWith('/package.json')) {
    const packed = extractFile(archive,normalize(f))
    const local = readFileSync(f)
    if (f.endsWith('package.json')) assert.equal(JSON.parse(packed).version,JSON.parse(local).version)
    else assert.ok(packed.equals(local),'包内文件与本地构建不一致：'+f)
  }
}
for (const f of ['eventsource-parser/dist/index.cjs','sharp/dist/index.cjs','xlsx/xlsx.js','xlsx/dist/cpexcel.js','@img/colour/index.cjs','detect-libc/package.json','semver/package.json']) {
  assert.ok(files.includes('node_modules/'+f),f)
}
const native='node_modules/@img/sharp-win32-x64/lib/'
const binaries=readdirSync(native).filter(name=>/\.(node|dll)$/.test(name))
assert.ok(binaries.some(name=>name.endsWith('.node')) && binaries.some(name=>name.endsWith('.dll')))
for (const name of binaries)assert.ok(readFileSync(archive+'.unpacked/'+native+name).equals(readFileSync(native+name)),name)
const target=process.argv[2]==='portable'?'portable':'nsis'
const exe=root+'/'+config[target].artifactName.replace('${version}',meta.version)
const data=readFileSync(exe)
assert.equal(data.toString('ascii',0,2),'MZ')
assert.ok(data.length>statSync(archive).size,'安装文件大小异常')
console.log('工作台发布包核验通过',exe,createHash('sha256').update(data).digest('hex'))
