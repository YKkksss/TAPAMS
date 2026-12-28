import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'

const vite = await createServer({
  root: 'renderer',
  configFile: false,
  plugins: [
    vue(),
    {
      name: 'vue-test',
      resolveId(id) {
        if (id === '/vue-lib.js') return id
      },
      load(id) {
        if (id === '/vue-lib.js') return `export * from 'vue'`
      },
    },
  ],
  server: {host: '127.0.0.1', port: 0, hmr: false},
  logLevel: 'error',
})

let browser
try {
  await vite.listen()
  const origin = vite.resolvedUrls.local[0]
  browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : {channel: 'chrome'})
  const page = await browser.newPage({viewport: {width: 1400, height: 900}})
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => {
    console.error(error.message)
    errors.push(error.message)
  })
  page.on('response', response => {
    if (response.status() >= 400) console.error(response.url(), response.status())
  })

  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === origin) {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html class="workspace-shell-enabled" data-cockpit-theme="dark"><style>'+readFileSync("public/local/workspace-shell.css","utf8")+'</style><body><div id="app"></div><script type="module" src="/test.js"></script>',
      })
    }
    if (url === origin + 'test.js') {
      return route.fulfill({
        contentType: 'text/javascript',
        body: `
          import {createApp} from '/vue-lib.js'
          import '/style.css'
          import Catalog from '/CatalogPage.vue'
          const styleId = '99574dd1-f27a-48a1-bfef-becd66ec9fcb'
          const whiteModelId = '11111111-1111-4111-8111-111111111101'
          const pinkModelId = '11111111-1111-4111-8111-111111111102'
          const blackModelId = '11111111-1111-4111-8111-111111111103'
          const otherPoseId = '11111111-1111-4111-8111-111111111104'
          window.stateMock = {
            failSaveMaterials: false,
            syncDoneCount: 0,
            savedMaterialsCalls: [],
            savedTemplateCalls: [],
            createdTemplateCalls: [],
            style: {
              id: styleId,
              style_version_id: '33333333-3333-4333-8333-333333333333',
              style_code: 'DS01',
              name: '短袖',
              platform: 'Tiktok shop',
              site: 'TH',
              category_id: 'children-clothing',
              schema_version: 'catalog-v1',
              price: '199.00',
              currency: 'THB',
              weight_g: 180,
              logistics: {},
              attributes: {
                fabric: '纯棉',
                product_materials: [
                  {asset_id: whiteModelId, file_name: '女童短袖模板-2高清版-白色.jpg', kind: 'model', color_code: 'white', side: 'unknown', processing: 'pending', sort_no: 0},
                  {asset_id: pinkModelId, file_name: '女童短袖模板-2高清版-粉色.jpg', kind: 'model', color_code: 'pink', side: 'unknown', processing: 'pending', sort_no: 1},
                  {asset_id: blackModelId, file_name: '女童短袖模板-2高清版-黑色.jpg', kind: 'model', color_code: 'black', side: 'unknown', processing: 'pending', sort_no: 2},
                  {asset_id: otherPoseId, file_name: '光板平铺-白色.v2.PNG', kind: 'blank', color_code: 'white', side: 'unknown', processing: 'pending', sort_no: 3},
                ],
              },
              variants: [
                {color_code: 'white', color_label: '白色', size_code: '100', size_label: '100 码'},
                {color_code: 'pink', color_label: '粉色', size_code: '100', size_label: '100 码'},
                {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100 码'},
              ],
            },
            templates: [
              {
                id: '44444444-4444-4444-8444-444444444401',
                style_id: styleId,
                set_key: 'set-open',
                name: '未冻结模板',
                template_version_id: '55555555-5555-4555-8555-555555555501',
                version_no: 1,
                row_version: 1,
                frozen: false,
                slots: [
                  {
                    slot_key: 'main-1',
                    kind: 'main',
                    base_asset_id: whiteModelId,
                    sort_no: 0,
                    regions: [{side: 'front', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}}],
                  },
                ],
              },
              {
                id: '44444444-4444-4444-8444-444444444402',
                style_id: styleId,
                set_key: 'set-frozen',
                name: '已冻结模板',
                template_version_id: '55555555-5555-4555-8555-555555555502',
                version_no: 1,
                row_version: 1,
                frozen: true,
                slots: [
                  {
                    slot_key: 'main-1',
                    kind: 'main',
                    base_asset_id: whiteModelId,
                    sort_no: 0,
                    regions: [{side: 'front', placement: {x: 0.1, y: 0.1, width: 0.8, height: 0.8, rotation_deg: 0}}],
                  },
                ],
              },
            ],
          }
          window.pod = {
            assetPreview: async () => ({ok: true, value: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='}),
            catalog: async (action, payload) => {
              if (action === 'listStyles') return {ok: true, value: [structuredClone(window.stateMock.style)]}
              if (action === 'listTemplates') {
                window.stateMock.syncDoneCount += 1
                return {ok: true, value: structuredClone(window.stateMock.templates)}
              }
              if (action === 'saveMaterials') {
                window.stateMock.savedMaterialsCalls.push(structuredClone(payload))
                if (window.stateMock.failSaveMaterials) {
                  return {ok: false, detail: 'mock saveMaterials failed'}
                }
                window.stateMock.style.attributes = {
                  ...window.stateMock.style.attributes,
                  product_materials: structuredClone(payload.product_materials),
                  ...(payload.print_region_schemes !== undefined
                    ? {print_region_schemes: structuredClone(payload.print_region_schemes)}
                    : {}),
                }
                window.stateMock.style.updated_at = new Date().toISOString()
                return {ok: true, value: structuredClone(window.stateMock.style)}
              }
              if (action === 'saveTemplate') {
                window.stateMock.savedTemplateCalls.push(structuredClone(payload))
                const target = window.stateMock.templates.find(t => t.id === payload.id)
                if (target) {
                  target.slots = structuredClone(payload.slots)
                  target.row_version += 1
                }
                return {ok: true, value: structuredClone(target || payload)}
              }
              if (action === 'createTemplate') {
                window.stateMock.createdTemplateCalls.push(structuredClone(payload))
                const created = {
                  id: crypto.randomUUID(),
                  style_id: payload.style_id,
                  set_key: payload.set_key,
                  name: payload.name,
                  template_version_id: crypto.randomUUID(),
                  version_no: 1,
                  row_version: 1,
                  frozen: false,
                  slots: structuredClone(payload.slots),
                }
                window.stateMock.templates.push(created)
                return {ok: true, value: structuredClone(created)}
              }
              return {ok: false}
            },
          }
          window.mountCatalog = (clearStorage = false) => {
            window.vueApp?.unmount()
            if (clearStorage) window.localStorage.clear()
            window.vueApp = createApp(Catalog, {
              profile: {username: 'tester', permissions: ['listCatalog', 'manageCatalog'], runtime: {}},
            })
            window.vueApp.mount('#app')
          }
          window.mountCatalog(true)
        `,
      })
    }
    return url.startsWith(origin) ? route.continue() : route.abort()
  })

  await page.goto(origin)
  await page.waitForFunction(() => window.stateMock.syncDoneCount >= 1)
  await page.getByRole('button', {name: '图片与模板'}).click()

  // 1. 失败边界：未填方案名点击保存应拦截提示
  const fileTitle = '光板平铺-白色.v2'
  assert.equal(await page.locator('.asset-library-card strong').last().innerText(), fileTitle)
  const editingSet = page.locator('.set-card', {hasText: 'set-open'})
  await editingSet.getByRole('button', {name: '编辑模板'}).click()
  await editingSet.getByLabel('模板名称').fill('同步时保留的本地改名')
  await page.getByRole('button', {name: '新建可印区域方案'}).click()
  const selected = page.locator('.bind-card[aria-pressed="true"]')
  await page.getByText('已选 0 张', {exact: true}).waitFor()
  assert.equal(await selected.count(), 0)
  assert.equal(await page.locator('.bind-card strong').last().innerText(), fileTitle)
  const sample = page.getByLabel('参照底图', {exact: true})
  await sample.selectOption({label: fileTitle})
  assert.equal(await selected.count(), 0)
  await page.locator('.bind-card').last().click()
  await sample.selectOption({label: '女童短袖模板-2高清版-白色'})
  assert.deepEqual(await selected.locator('strong').allTextContents(), [fileTitle])
  await selected.click()
  await page.getByRole('button', {name: '保存方案并应用'}).click()
  await page.getByText('请填写可印区域方案名称').waitFor()

  // 2. 正常流程：创建「正面+背面」多区域方案，手动选择同姿势图，并同步所有关联模板
  await page.getByLabel('方案名称').fill('女童模特2-正背同框')
  const canvas=page.getByTestId('region-scheme-canvas')
  const choosePart=name=>page.locator('.part-options button').filter({has:page.getByText(name,{exact:true})}).click()
  const drawBox=async(x,y,w,h)=>{
    await canvas.scrollIntoViewIfNeeded()
    const box=await canvas.boundingBox()
    await page.mouse.move(box.x+box.width*x,box.y+box.height*y)
    await page.mouse.down()
    await page.mouse.move(box.x+box.width*(x+w),box.y+box.height*(y+h),{steps:4})
    await page.mouse.up()
  }
  const draw=async(name,x,y,w,h)=>{
    await choosePart(name)
    await drawBox(x,y,w,h)
  }
  const boxes=canvas.locator('.region-box')
  const showAll=page.getByRole('button',{name:'显示全部',exact:true})
  const hideAll=page.getByRole('button',{name:'取消展示全部区域',exact:true})
  const boxColors=locator=>locator.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).borderTopColor))
  assert.equal(await page.locator('.region-row').count(),0)
  assert.equal(await showAll.isDisabled(),true)
  await draw('前胸大图',.1,.1,.3,.4)
  await page.getByLabel('区域 1 X', {exact: true}).fill('0.12')
  await page.getByLabel('区域 1 Y', {exact: true}).fill('0.24')
  await page.getByLabel('区域 1 宽', {exact: true}).fill('0.3')
  await page.getByLabel('区域 1 高', {exact: true}).fill('0.36')

  // 从上方拖到右侧，绕中心旋转 90°，不改变位置和尺寸。
  const center=async locator=>{
    const rect=await locator.boundingBox()
    assert.ok(rect)
    return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}
  }
  const rotate=canvas.locator('.rotation-handle')
  const pivot=await center(boxes)
  const start=await center(rotate)
  await page.mouse.move(start.x,start.y)
  await page.mouse.down()
  await page.mouse.move(pivot.x+90,pivot.y,{steps:8})
  await page.mouse.up()
  assert.equal(await page.getByLabel('区域 1 旋转', {exact: true}).inputValue(),'90')
  for(const [key,n] of Object.entries({X:.12,Y:.24,宽:.3,高:.36})){
    assert.equal(Number(await page.getByLabel('区域 1 '+key,{exact:true}).inputValue()),n)
  }
  // 旋转后向下拖右边柄，应增大局部宽度，并保持对边不动。
  const east=await center(canvas.locator('.h-e'))
  const west=await center(canvas.locator('.h-w'))
  await page.mouse.move(east.x,east.y)
  await page.mouse.down()
  await page.mouse.move(east.x,east.y+20,{steps:4})
  assert.ok(Number(await page.getByLabel('区域 1 宽', {exact: true}).inputValue())>.3)
  assert.ok(Math.abs((await center(canvas.locator('.h-w'))).y-west.y)<1)
  await page.mouse.move(east.x,east.y)
  await page.mouse.up()

  // 前胸大图中间的小标可以单独查看和拖动，不会选中下面的大框。
  await draw('左胸小标',.18,.36,.09,.08)
  assert.equal(await boxes.count(),1)
  const chestColor=await boxColors(boxes)
  await choosePart('前胸大图')
  assert.equal(await boxes.count(),1)
  assert.notDeepEqual(await boxColors(boxes),chestColor)
  await choosePart('左胸小标')
  assert.deepEqual(await boxColors(boxes),chestColor)
  await page.getByLabel('删除当前框').click()
  // 靠近上边缘时手柄仍在画布内。会超出底图的旋转不写入方案。
  await draw('左前下摆',.3,.01,.4,.1)
  const edgePivot=await center(boxes)
  const edgeHandle=await center(rotate)
  assert.ok(edgeHandle.y>edgePivot.y)
  await page.mouse.move(edgeHandle.x,edgeHandle.y)
  await page.mouse.down()
  await page.mouse.move(edgePivot.x+100,edgePivot.y)
  assert.equal(await page.locator('.edge-warning').isVisible(),true)
  await page.mouse.up()
  assert.equal(await page.getByLabel('区域 2 旋转', {exact: true}).inputValue(),'0')
  await page.getByLabel('删除当前框').click()

  await draw('前下摆',.4,.78,.17,.1)
  await draw('左前下摆',.65,.78,.16,.1)
  await draw('右前下摆',.18,.78,.16,.1)
  await page.getByRole('button',{name:'同部位再画一处'}).click()
  await drawBox(.1,.7,.12,.06)
  assert.equal(await boxes.count(),1)
  await showAll.click()
  assert.equal(await boxes.count(),5)
  const colors=await boxColors(boxes)
  assert.equal(new Set(colors).size,5)
  const thumb=page.locator('.bind-thumb').first().locator('.mini-region-box')
  assert.deepEqual(await boxColors(thumb),colors)
  assert.deepEqual(await page.locator('.region-dot').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).backgroundColor)),colors)
  if(process.env.TAPAMS_UI_DIR)await page.screenshot({path:process.env.TAPAMS_UI_DIR+'/all.png'})
  await choosePart('左前下摆')
  assert.deepEqual(await boxColors(boxes),[colors[2]])
  assert.deepEqual(await boxColors(thumb),[colors[2]])
  assert.equal(await canvas.locator('.region-tag').innerText(),'左前下摆')
  await showAll.click()
  await hideAll.click()
  assert.equal(await boxes.count(),0)
  assert.equal(await thumb.count(),0)
  assert.equal(await page.locator('.region-row').count(),5)
  await page.locator('.region-row').last().click()
  assert.deepEqual(await boxColors(boxes),[colors[4]])
  for(let i=5;i>1;i--)await page.getByLabel('删除区域 '+i).click()
  await page.getByRole('button',{name:'新增部位'}).click()
  await page.getByLabel('新部位名称').fill('口袋上方')
  await page.locator('.part-create button').click()
  assert.equal(await page.locator('.region-row').count(),1)
  await draw('口袋上方',.17,.29,.1,.1)
  assert.equal(await page.getByLabel('区域 2 部位', {exact: true}).inputValue(),'口袋上方')
  await page.getByLabel('删除区域 2').click()
  await draw('后背大图',.5,.25,.25,.3)
  await page.getByLabel('区域 2 X', {exact: true}).fill('0.56')
  await page.getByLabel('区域 2 Y', {exact: true}).fill('0.22')
  await page.getByLabel('区域 2 宽', {exact: true}).fill('0.3')
  await page.getByLabel('区域 2 高', {exact: true}).fill('0.38')

  assert.equal(await selected.count(), 0)
  assert.deepEqual(await page.locator('.bind-quick-actions button').allTextContents(), ['全选当前筛选', '仅保留参照图'])
  const search = page.getByLabel('搜索可绑定素材')
  const selectFiltered = page.getByRole('button', {name: '全选当前筛选', exact: true})
  const deselectFiltered = page.getByRole('button', {name: '取消当前筛选', exact: true})
  await search.fill('无匹配的素材')
  assert.equal(await selectFiltered.isDisabled(), true)

  // 取消筛选范围内的勾选时，保留搜索词和范围外已选的光板图。
  await search.fill('')
  await page.locator('.bind-card').last().click()
  await search.fill('女童短袖模板-2高清版')
  assert.equal(await selected.count(), 0)
  await selectFiltered.click()
  assert.equal(await selected.count(), 3)
  await deselectFiltered.click()
  assert.equal(await search.inputValue(), '女童短袖模板-2高清版')
  assert.equal(await selected.count(), 0)
  await search.fill('')
  assert.deepEqual(await selected.locator('strong').allTextContents(), [fileTitle])
  await selected.click()

  // 切换筛选或手动增减勾选时，按钮随当前结果的选中状态更新。
  await search.fill('女童短袖模板-2高清版')
  await selectFiltered.click()
  await selected.first().click()
  assert.equal(await selectFiltered.isVisible(), true)
  await page.locator('.bind-card').first().click()
  assert.equal(await deselectFiltered.isVisible(), true)
  await page.getByRole('button', {name: '仅保留参照图'}).click()
  assert.deepEqual(await selected.locator('strong').allTextContents(), ['女童短袖模板-2高清版-白色'])
  await selectFiltered.click()
  await search.fill('')
  assert.equal(await selectFiltered.isVisible(), true)
  assert.equal(await page.locator('.bind-card').last().getAttribute('aria-pressed'), 'false')
  await page.getByText('已选 3 张').waitFor()
  if(process.env.TAPAMS_UI_DIR)await page.screenshot({path:process.env.TAPAMS_UI_DIR+'/regions.png'})
  await showAll.click()
  await hideAll.click()
  await page.getByRole('button', {name: '保存方案并应用'}).click()
  await editingSet.getByText('已保存可印区域方案「女童模特2-正背同框」，绑定 3 张素材，已同步更新 2 套图片模板。').waitFor()

  const stateAfterSave = await page.evaluate(() => ({
    materialsCalls: window.stateMock.savedMaterialsCalls,
    savedTemplateCalls: window.stateMock.savedTemplateCalls,
    templates: window.stateMock.templates,
  }))
  assert.equal(stateAfterSave.materialsCalls.length, 1)
  assert.equal(stateAfterSave.materialsCalls[0].print_region_schemes.length, 1)
  assert.equal(stateAfterSave.materialsCalls[0].print_region_schemes[0].regions.length, 2)
  assert.equal(stateAfterSave.materialsCalls[0].print_region_schemes[0].regions[0].placement.rotation_deg,90)
  // 旧冻结标志不再阻止同一底图的区域同步。
  assert.equal(stateAfterSave.savedTemplateCalls.length, 2)
  assert.equal(stateAfterSave.savedTemplateCalls[0].row_version, 1)
  assert.deepEqual(stateAfterSave.savedTemplateCalls.map(t=>t.set_key).sort(), ['set-frozen','set-open'])
  assert.deepEqual(stateAfterSave.savedTemplateCalls[0].slots[0].regions.map(r=>r.part),['前胸大图','后背大图'])
  assert.equal(stateAfterSave.savedTemplateCalls[0].slots[0].regions[1].side, 'back')
  const frozenTpl = stateAfterSave.templates.find(t => t.set_key === 'set-frozen')
  assert.deepEqual(frozenTpl.slots[0].regions, stateAfterSave.savedTemplateCalls[0].slots[0].regions)
  assert.equal(await page.getByRole('button',{name:/冻结|另存新版本/}).count(), 0)
  assert.equal(await editingSet.getByLabel('模板名称').inputValue(), '同步时保留的本地改名')
  assert.equal(await editingSet.locator('.warning-summary').count(), 0)
  await page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem('tapams.p06.catalog.v1'))
    const draft = state.template_drafts[state.products[0].id + '::set-open']
    return draft?.base.row_version === 2 && draft.slots[0].regions.length === 2
  })
  await editingSet.getByRole('button', {name: '取消编辑'}).click()

  // 验证本商品素材卡片直接叠加了虚线预览框（3 张绑定素材 × 2 区域 = 6 个预览框）
  const materialCardOverlays = await page.locator('.asset-library-card .card-region-overlay').count()
  assert.equal(materialCardOverlays, 6)

  // 验证方案卡片的「编辑与批量绑定」按钮单行展示不换行，且分页「每页 [select] 张」横向排列
  const layoutCheck = await page.evaluate(() => {
    const btn = document.querySelector('.scheme-card .scheme-card-actions .material-card-action')
    const btnStyle = btn ? getComputedStyle(btn) : null
    const btnRect = btn ? btn.getBoundingClientRect() : null
    const pageSize = document.querySelector('.material-pagination .material-page-size')
    const pageSizeStyle = pageSize ? getComputedStyle(pageSize) : null
    const children = pageSize ? Array.from(pageSize.children).map(el => el.getBoundingClientRect()) : []
    return {
      btnWhiteSpace: btnStyle?.whiteSpace,
      btnHeight: btnRect?.height ?? 0,
      btnOverflow: btn ? btn.scrollWidth - btn.clientWidth : 999,
      pageSizeFlexDir: pageSizeStyle?.flexDirection,
      childCount: children.length,
      leftRightOrder: children.length === 3 && children[0].right <= children[1].left + 1 && children[1].right <= children[2].left + 1,
      sameRow: children.length === 3 &&
        Math.abs((children[0].top + children[0].bottom) / 2 - (children[1].top + children[1].bottom) / 2) <= 4 &&
        Math.abs((children[2].top + children[2].bottom) / 2 - (children[1].top + children[1].bottom) / 2) <= 4,
    }
  })
  assert.equal(layoutCheck.btnWhiteSpace, 'nowrap')
  assert.ok(layoutCheck.btnHeight > 0 && layoutCheck.btnHeight <= 38, `编辑与批量绑定按钮高度异常: ${layoutCheck.btnHeight}`)
  assert.ok(layoutCheck.btnOverflow <= 1, `编辑与批量绑定按钮发生水平溢出: ${layoutCheck.btnOverflow}`)
  assert.equal(layoutCheck.pageSizeFlexDir, 'row')
  assert.equal(layoutCheck.childCount, 3)
  assert.equal(layoutCheck.leftRightOrder, true)
  assert.equal(layoutCheck.sameRow, true)

  // 3. 切页重挂后验证方案和绑定关系完整保留
  await page.evaluate(() => {
    window.stateMock.style.attributes.product_materials.at(-1).file_name = '白色.png'
    window.mountCatalog(true)
  })
  await page.waitForFunction(() => window.stateMock.syncDoneCount >= 2)
  await page.getByRole('button', {name: '图片与模板'}).click()
  await page.getByText('女童模特2-正背同框').first().waitFor()
  await page.getByText('前胸大图 · 后背大图 · 已绑定 3 张').waitFor()

  // 4. 新建模板套系并从素材库加入粉色模特图 -> 自动继承正背双区域，且允许单槽位微调不污染共享方案
  await page.getByRole('button', {name: '新增模板套系'}).click()
  // 短文件名和长文件名的预览都应占满卡片内容宽度，选中状态不改变尺寸。
  await page.locator('.template-builder-section', {hasText: '详情图与尺码'}).getByRole('button', {name: '从素材库添加'}).click()
  await page.locator('.template-picker-grid').getByText('白色', {exact: true}).click()
  const previews = page.locator('.template-picker-card .template-picker-preview')
  const sizes = await previews.evaluateAll(nodes => nodes.map(node => {
    const card = node.parentElement
    const css = getComputedStyle(card)
    const available = card.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    return {width: node.clientWidth, height: node.clientHeight, available}
  }))
  assert.ok(sizes.length >= 2)
  for (const {width, height, available} of sizes) {
    assert.ok(width > 0 && Math.abs(width - available) <= 1, `预览宽 ${width}，卡片可用宽 ${available}`)
    assert.equal(height, width)
  }
  await page.getByRole('button', {name: '关闭素材选择'}).click()

  // 移除默认占位槽位，再从素材库选粉色模特图
  await page.getByRole('button', {name: '移除展示图 1'}).click()
  await page.locator('.template-builder-section').first().getByRole('button', {name: '从素材库添加'}).click()
  await page.locator('.template-picker-card', {hasText: '女童短袖模板-2高清版-粉色'}).click()
  await page.getByRole('button', {name: '添加到模板'}).click()
  await page.locator('.template-image-card .slot-region-badge', {hasText: '前胸大图 · 后背大图'}).waitFor()

  // 单槽位微调：仅改第 1 个区域的 X 为 0.15
  await page.locator('.template-image-card').getByRole('button', {name: '调整区域'}).click()
  const slotDialog = page.getByRole('dialog')
  assert.equal(await slotDialog.getByLabel('区域 1 旋转').inputValue(),'90')
  assert.equal(await boxes.count(),1)
  await slotDialog.getByLabel('区域 1 X', {exact: true}).fill('0.15')
  await slotDialog.getByRole('button', {name: '确认调整'}).click()
  await page.getByText('已更新该槽位的可印区域（仅影响当前模板图，不改动共享方案）。').first().waitFor()

  await page.getByRole('button', {name: '保存模板'}).click()
  await page.getByText('已保存模板套系').first().waitFor()

  const finalCheck = await page.evaluate(() => ({
    created: window.stateMock.createdTemplateCalls[0],
    scheme: window.stateMock.style.attributes.print_region_schemes[0],
  }))
  assert.equal(finalCheck.created.slots[0].regions.length, 2)
  assert.equal(finalCheck.created.slots[0].regions[0].placement.x, 0.15)
  assert.equal(finalCheck.created.slots[0].regions[1].side, 'back')
  // 共享方案原始坐标未被污染
  assert.equal(finalCheck.scheme.regions[0].placement.x, 0.12)

  // 5. 失败边界：服务端 saveMaterials 失败时弹窗内提示错误并保留原有方案
  await page.evaluate(() => { window.stateMock.failSaveMaterials = true })
  await page.locator('.scheme-card').getByRole('button', {name: '编辑与批量绑定'}).click()
  assert.equal(await selected.count(), 3)
  await page.getByLabel('方案名称').fill('修改失败测试')
  await page.getByRole('button', {name: '保存方案并应用'}).click()
  await page.getByText('mock saveMaterials failed').first().waitFor()
  await page.getByRole('button', {name: '取消', exact: true}).click()
  await page.getByText('女童模特2-正背同框').first().waitFor()

  // 6. 多部位和长文件名不能挤出调整按钮，主图和轮播图的操作栏始终对齐。
  await page.evaluate(() => {
    const {style, templates} = window.stateMock
    const materials = style.attributes.product_materials
    const parts = ['前胸大图','左胸小标','右胸小标','前下摆','左前下摆','右前下摆','左袖','右袖']
    const regions = parts.map(part => ({...templates[0].slots[0].regions[0], part}))
    templates[0].slots = materials.map((asset, index) => ({
      slot_key: 'image-' + index, sort_no: index, base_asset_id: asset.asset_id, regions,
      ...(index === 3 ? {kind: 'sku', color_code: 'white'} : {kind: 'main'}),
    }))
    window.stateMock.syncDoneCount = 0
    window.mountCatalog(true)
  })
  await page.waitForFunction(() => window.stateMock.syncDoneCount > 0)
  await page.getByRole('button', {name: '图片与模板'}).click()
  await page.locator('.set-card', {hasText: 'set-open'}).getByRole('button', {name: '编辑模板'}).click()
  const cards = page.locator('.template-image-card')
  const badge = cards.first().locator('.slot-region-badge')
  assert.equal(await badge.innerText(), '8 个区域')
  assert.match(await badge.getAttribute('title'), /右前下摆.*右袖/)
  for (const width of [2560, 1440, 1024]) {
    await page.setViewportSize({width, height: 900})
    const overflow = await page.locator('.template-image-card, .sku-image-card').evaluateAll(nodes => nodes.map(card => {
      const bounds = card.getBoundingClientRect()
      const controls = [...card.querySelectorAll('button,select')]
      const buttons = [...card.querySelectorAll('.template-image-card-actions button')]
      return controls.some(el => {
        const box = el.getBoundingClientRect()
        return box.left < bounds.left || box.right > bounds.right || box.height > 42 || el.scrollWidth > el.clientWidth + 1
      }) || new Set(buttons.map(el => el.getBoundingClientRect().top)).size > 1
    }))
    assert.deepEqual(overflow, [false, false, false, false], `宽度 ${width} 时卡片操作溢出或换行`)
  }
  assert.ok(await page.getByRole('button', {name: '上移展示图 1'}).isDisabled())
  assert.ok(await page.getByRole('button', {name: '下移展示图 3'}).isDisabled())
  const firstAsset = cards.first().locator('select')
  const third = await cards.last().locator('select').inputValue()
  await cards.last().getByRole('button', {name: '设主图'}).click()
  assert.equal(await firstAsset.inputValue(), third)
  await page.getByRole('button', {name: '下移展示图 1'}).click()
  assert.equal(await cards.nth(1).locator('select').inputValue(), third)
  await page.getByRole('button', {name: '上移展示图 2'}).click()
  assert.equal(await firstAsset.inputValue(), third)
  await cards.first().getByRole('button', {name: '更换'}).click()
  await page.locator('.template-picker-card').getByText('白色', {exact: true}).click()
  await page.getByRole('button', {name: '添加到模板'}).click()
  assert.equal(await firstAsset.inputValue(), await page.evaluate(() => window.stateMock.style.attributes.product_materials[3].asset_id))
  await page.getByRole('button', {name: '移除展示图 1'}).click()
  assert.equal(await cards.count(), 2)
  assert.equal(await cards.first().locator('.cover-badge').innerText(), '主图')

  // 7. 本地已缓存最新模板，但第 1、3 张图的旧草稿仍只有一个正面框。
  const savesBeforeRefresh = await page.evaluate(() => {
    const mock = window.stateMock
    const storageKey = 'tapams.p06.catalog.v1'
    const state = JSON.parse(localStorage.getItem(storageKey))
    const product = state.products[0]
    const latest = product.templates.find(t => t.set_key === 'set-open')
    latest.version_no = 20
    latest.template_version_id = crypto.randomUUID()
    for (const i of [0, 2]) {
      const slot = latest.slots[i]
      slot.regions = slot.regions.slice(0, 7)
      delete slot.regions[0].part
    }
    Object.assign(mock.templates[0], structuredClone(latest))
    const draft = state.template_drafts[product.id + '::set-open']
    draft.slots = structuredClone(latest.slots)
    draft.name = latest.name
    draft.required_sides = ['front']
    draft.base.version_no = 15
    for (const i of [0, 2]) draft.slots[i].regions.length = 1
    localStorage.setItem(storageKey, JSON.stringify(state))
    mock.syncDoneCount = 0
    window.mountCatalog()
    return mock.savedTemplateCalls.length
  })
  await page.waitForFunction(() => window.stateMock.syncDoneCount > 0)
  const openSet = page.locator('.set-card', {hasText: 'set-open'})
  await openSet.getByRole('button', {name: '编辑模板'}).click()
  const regionCounts = () => cards.evaluateAll(items => items.map(item => item.querySelectorAll('.card-region-overlay').length))
  assert.deepEqual(await regionCounts(), [7, 8, 7])
  assert.equal(await badge.innerText(), '7 个区域')
  assert.equal(await openSet.locator('.warning-summary').count(), 0)

  // 8. 真实修改保留并提示冲突，取消重载不丢修改，确认重载才更新。
  const templateName = openSet.getByLabel('模板名称')
  await templateName.fill('本机改名')
  await page.evaluate(() => {
    const mock = window.stateMock
    mock.templates[0].row_version++
    mock.syncDoneCount = 0
    window.mountCatalog()
  })
  await page.waitForFunction(() => window.stateMock.syncDoneCount > 0)
  await openSet.getByRole('button', {name: '编辑模板'}).click()
  const conflict = openSet.locator('.warning-summary')
  assert.match(await conflict.innerText(), /编辑期间模板已在其他地方更新/)
  const reload = conflict.getByRole('button', {name: '重新载入模板'})
  page.once('dialog', dialog => dialog.dismiss())
  await reload.click()
  assert.equal(await templateName.inputValue(), '本机改名')
  page.once('dialog', dialog => dialog.accept())
  await reload.click()
  assert.equal(await conflict.count(), 0)
  assert.equal(await templateName.inputValue(), await page.evaluate(() => window.stateMock.templates[0].name))
  assert.deepEqual(await regionCounts(), [7, 8, 7])
  assert.equal(await page.evaluate(() => window.stateMock.savedTemplateCalls.length), savesBeforeRefresh)

  assert.equal(errors.length, 0)
  console.log('region scheme browser test ok')
} finally {
  await browser?.close()
  await vite.close()
}
