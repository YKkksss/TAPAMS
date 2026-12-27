import {mkdir} from 'node:fs/promises'
import sharp from 'sharp'
import {h} from 'vue'
import {renderToString} from 'vue/server-renderer'
import {Orbit} from '@lucide/vue'

// 沿用侧栏标识。直接从当前依赖渲染，避免维护另一份图标资源。
const mark=await renderToString(h(Orbit,{size:384,color:'#63e6ad','stroke-width':1.8}))
const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
  <rect x="8" y="8" width="496" height="496" rx="112" fill="#101b21" stroke="#27443e" stroke-width="12"/>
  <g transform="translate(64 64)">${mark}</g>
</svg>`
await mkdir('dist',{recursive:true})
await sharp(Buffer.from(svg)).png().toFile('dist/workbench-icon.png')
