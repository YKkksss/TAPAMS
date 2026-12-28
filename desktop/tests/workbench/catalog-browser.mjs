import {chromium} from 'playwright'
import {createServer} from 'vite'
import vue from '@vitejs/plugin-vue'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'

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
  const page = await browser.newPage({viewport: {width: 1360, height: 860}})
  page.setDefaultTimeout(5000)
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
        body: '<style>*{box-sizing:border-box}</style><div id="app"></div><script type="module" src="/test.js"></script>',
      })
    }
    if (url === origin + 'test.js') {
      return route.fulfill({
        contentType: 'text/javascript',
        body: `
          import {createApp} from '/vue-lib.js'
          import Catalog from '/CatalogPage.vue'
          const styleId = '99574dd1-f27a-48a1-bfef-becd66ec9fcb'
          const sizeAssetId = '11111111-1111-4111-8111-111111111111'
          const mainAssetId = '22222222-2222-4222-8222-222222222222'
          window.stateMock = {
            failTemplates: false,
            failUpdate: false,
            delayTemplatesMs: 60,
            syncDoneCount: 0,
            lastUpdatePayload: null,
            style: {
              id: styleId,
              style_version_id: '33333333-3333-4333-8333-333333333333',
              style_code: 'DS01',
              name: '短袖',
              platform: 'Tiktok shop',
              site: 'TH',
              category_id: 'children-clothing',
              schema_version: 'catalog-v1',
              price: '0.0000',
              currency: 'THB',
              weight_g: 180,
              logistics: {originPrice: '17.28', originCurrency: 'CNY'},
              attributes: {
                fabric: '待补充',
                product_materials: [
                  {asset_id: sizeAssetId, file_name: '尺码表.jpeg', kind: 'size', side: 'unknown', processing: 'pending', sort_no: 0},
                  {asset_id: mainAssetId, file_name: '白主图.jpg', kind: 'model', color_code: 'white', side: 'front', processing: 'print', sort_no: 1},
                ],
              },
              variants: [
                {color_code: 'black', color_label: '黑色', size_code: '100', size_label: '100 码'},
                {color_code: 'white', color_label: '白色', size_code: '100', size_label: '100 码'},
              ],
            },
            templates: [
              {
                id: '44444444-4444-4444-8444-444444444444',
                style_id: styleId,
                set_key: 'set-1',
                name: '新模板 set-1',
                template_version_id: '55555555-5555-4555-8555-555555555555',
                version_no: 1,
                row_version: 1,
                frozen: false,
                slots: [
                  {
                    slot_key: 'main-1',
                    kind: 'main',
                    base_asset_id: mainAssetId,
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
                if (window.stateMock.delayTemplatesMs > 0) {
                  await new Promise(resolve => setTimeout(resolve, window.stateMock.delayTemplatesMs))
                }
                window.stateMock.syncDoneCount += 1
                if (window.stateMock.failTemplates) return {ok: false, detail: 'mock offline'}
                return {ok: true, value: structuredClone(window.stateMock.templates)}
              }
              if (action === 'updateStyle') {
                window.stateMock.lastUpdatePayload = structuredClone(payload)
                if (window.stateMock.failUpdate) return {ok: false, code: window.stateMock.updateError, detail: 'mock update fail'}
                window.stateMock.style = {
                  ...window.stateMock.style,
                  ...payload,
                  style_version_id: crypto.randomUUID(),
                  updated_at: new Date().toISOString(),
                }
                return {ok: true, value: structuredClone(window.stateMock.style)}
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
  const waitForSync = async expected => {
    await page.waitForFunction(count => window.stateMock.syncDoneCount >= count, expected)
  }

  // 1. Bug 2 正常流程：冷启动（清空本地缓存）加载服务器模板后，切换到“图片与模板”应立即展示 set-1
  await waitForSync(1)
  await page.getByRole('button', {name: '图片与模板'}).click()
  await page.getByText(/DS01 · 短袖 · (本地模板1 套|1 套模板)$/).waitFor()
  await page.getByText('set-1 · 新模板 set-1').waitFor()
  const chartCard = page.locator('.asset-library-card').filter({hasText: '尺码图'})
  await chartCard.getByText(/尺码图.*原样保留/).waitFor()
  await chartCard.getByRole('button',{name:'编辑',exact:true}).click()
  const materialDialog = page.getByRole('dialog',{name:'编辑商品素材'})
  await materialDialog.getByText('尺码图自动使用原图，无需贴图。').waitFor()
  assert.equal(await materialDialog.getByLabel('处理方式').count(),0)
  assert.equal(await materialDialog.getByLabel('素材绑定可印区域方案').count(),0)
  await materialDialog.getByLabel('素材类型').selectOption('model')
  await materialDialog.getByLabel('处理方式').waitFor()
  await materialDialog.getByRole('button',{name:'取消'}).click()

  // 2. Bug 2 切页后返回：卸载重挂并清空缓存模拟切换页面返回，异步拉回模板后 set-1 仍应可见，且新增模板生成 set-2 时保留 set-1
  await page.evaluate(() => window.mountCatalog(true))
  await waitForSync(2)
  await page.getByRole('button', {name: '图片与模板'}).click()
  await page.getByText(/DS01 · 短袖 · (本地模板1 套|1 套模板)$/).waitFor()
  await page.getByText('set-1 · 新模板 set-1').waitFor()
  await page.getByRole('button', {name: '新增模板套系'}).click()
  assert.equal(await page.getByLabel('模板套系键').inputValue(), 'set-2')
  await page.getByText('set-1 · 新模板 set-1').waitFor()

  // 3. Bug 2 失败边界：服务器模板拉取失败时保留本地已缓存的 set-1，并提示降级原因
  await page.evaluate(() => {
    window.stateMock.failTemplates = true
    window.mountCatalog(false)
  })
  await waitForSync(3)
  await page.getByText('服务器模板暂不可用，当前保留本地内容。').waitFor()
  await page.getByRole('button', {name: '图片与模板'}).click()
  await page.getByText(/DS01 · 短袖 · (本地模板1 套|1 套模板)$/).waitFor()
  await page.getByText('set-1 · 新模板 set-1').waitFor()

  // 商品资料统一维护尺码、详情，只有一个提交入口。
  await page.evaluate(() => {
    window.stateMock.failTemplates = false
  })
  await page.getByRole('button', {name: '商品资料', exact: true}).click()
  const chartSection = page.locator('.product-section > summary').filter({hasText:'尺码表'})
  const detailSection = page.locator('.product-section > summary').filter({hasText:'商品详情'})
  const saveProduct = page.getByRole('button', {name:'保存商品',exact:true})
  assert.equal(await page.getByRole('button',{name:/^(详情|尺码|保存商品详情|保存尺码表)$/}).count(),0)
  // 旧泰铢商品保留原币种，参考价不可代替人民币货源价。
  await page.getByLabel('货源价 CNY').fill('')
  await page.getByLabel('货源价 THB').fill('79')
  await saveProduct.click()
  await page.getByText('请填写人民币货源价，须为正数且最多四位小数').waitFor()
  await page.getByLabel('货源价 CNY').fill('17.28')
  await page.getByLabel('税前售价 CNY').fill('17.28')
  await page.getByLabel('税前售价 THB').fill('88')
  // 商品资料中的尺码表默认展开，同时验证仍可手动收起再展开。
  await page.getByLabel('尺码表.jpeg').waitFor()
  assert.equal(await page.getByLabel('尺码表.jpeg').isVisible(), true)
  await chartSection.click()
  assert.equal(await page.getByLabel('尺码表.jpeg').isVisible(), false)
  await chartSection.click()
  assert.equal(await page.getByLabel('尺码表.jpeg').isVisible(), true)
  assert.equal(await page.getByLabel('尺码表.jpeg').isChecked(), true)
  await saveProduct.click()
  const successNotice = page.locator('p.success', {hasText: '已保存到服务器：DS01 · 短袖'})
  await successNotice.waitFor()
  const prices = await page.evaluate(()=>window.stateMock.lastUpdatePayload)
  assert.deepEqual([prices.currency,Number(prices.price),prices.logistics.priceCNY,prices.logistics.originCurrency,prices.logistics.originPrice,prices.logistics.originPriceTHB],['THB',88,'17.28','CNY','17.28','79'])
  const savedChart = await page.evaluate(() => window.stateMock.lastUpdatePayload?.attributes?.size_chart)
  assert.equal(savedChart?.asset_id, '11111111-1111-4111-8111-111111111111')

  // 5. Bug 1 失败边界：重复尺码时展示错误反馈（error-summary），而非静默无反应
  await page.getByRole('button', {name: '新增尺码'}).click()
  await page.getByRole('button', {name: '新增尺码'}).click()
  const sizeInputs = page.locator('.product-section .measure label:first-child input')
  await sizeInputs.nth(0).fill('100')
  await saveProduct.click()
  await page.getByText('请填写尺码或移除空行').waitFor()
  await sizeInputs.nth(1).fill('100')
  await chartSection.click()
  await saveProduct.click()
  const dupError = page.locator('p.error-summary', {hasText: '尺码表存在重复尺码'})
  await dupError.waitFor()
  assert.ok(await sizeInputs.first().isVisible())

  // 6. Bug 1 失败边界：服务端更新失败时给出明确错误反馈
  await sizeInputs.nth(1).fill('110')
  await page.evaluate(() => {
    window.stateMock.failUpdate = true
  })
  await saveProduct.click()
  await page.getByText('服务器保存失败，当前商品仍保留在本地草稿中。').waitFor()

  // 尺码保存失败后继续编辑详情，统一提交两者。
  const editor = page.getByRole('textbox', {name: '商品详情正文'})
  await editor.waitFor()
  assert.equal(await editor.isVisible(), true)
  await detailSection.click()
  assert.equal(await editor.isVisible(), false)
  await detailSection.click()
  assert.equal(await editor.isVisible(), true)
  await editor.fill('เสื้อยืดเด็ก')
  await page.getByRole('button',{name:'尺码图',exact:true}).click()
  await page.getByRole('button',{name:'取消选择',exact:true}).click()
  await detailSection.click()
  await saveProduct.click()
  await page.locator('p.error-summary',{hasText:'请在尺码表中选择尺码图'}).waitFor()
  assert.ok(await editor.isVisible())
  await page.getByLabel('尺码表.jpeg').check()
  await page.evaluate(() => { window.stateMock.updateError = 'CATALOG_UNAVAILABLE' })
  await saveProduct.click()
  await page.getByText('商品库服务暂不可用，请稍后重试。本地草稿已保留。').waitFor()
  assert.match(await editor.innerText(), /เสื้อยืดเด็ก/)
  await page.evaluate(() => { window.stateMock.failUpdate = false })
  await saveProduct.click()
  await successNotice.waitFor()
  const saved = await page.evaluate(() => window.stateMock.style.attributes)
  assert.match(JSON.stringify(saved.product_detail), /เสื้อยืดเด็ก/)
  assert.deepEqual(saved.size_chart.rows.map(row => row.size), ['100', '110'])
  await page.evaluate(() => window.mountCatalog())
  await waitForSync(4)
  await editor.waitFor()
  assert.equal(await editor.isVisible(), true)
  assert.equal(await page.getByLabel('尺码表.jpeg').isVisible(), true)
  assert.match(await editor.innerText(), /เสื้อยืดเด็ก/)
  assert.equal(await sizeInputs.nth(1).inputValue(), '110')
  assert.ok(await page.getByLabel('尺码表.jpeg').isChecked())
  await saveProduct.click()
  await successNotice.waitFor()
  assert.deepEqual(await page.evaluate(() => window.stateMock.style.attributes), saved)

  // 基础资料校验不通过时展示字段错误。
  await page.evaluate(() => {
    window.stateMock.failUpdate = false
    window.stateMock.style.attributes.fabric = ''
    window.mountCatalog(true)
  })
  await waitForSync(5)
  await saveProduct.click()
  await page.locator('div.error-summary[role="alert"]', {hasText: '保存未完成，请修正以下问题'}).waitFor()
  await page.locator('div.error-summary[role="alert"]', {hasText: '面料'}).waitFor()

  // 生产色码含空格时可一键打开颜色编辑。
  await page.evaluate(() => {
    window.stateMock.style.attributes.fabric = '待补充'
    window.stateMock.style.variants = [
      {color_code: 'dark blue', color_label: '宝蓝', size_code: '100', size_label: '100 码'},
    ]
    window.mountCatalog(true)
  })
  await waitForSync(6)
  await page.getByText('生产色码包含空格：dark blue。').waitFor()
  await saveProduct.click()
  await page.locator('p.error-summary', {hasText: '生产色码不能包含空格，请将颜色名称与生产码分开'}).waitFor()
  await page.getByRole('button', {name: '修改颜色编码'}).click()
  await page.getByRole('heading', {name: '编辑商品 · DS01'}).waitFor()
  await page.getByRole('heading', {name: '编辑颜色'}).waitFor()
  assert.equal(await page.getByLabel('颜色编码', {exact: true}).inputValue(), 'dark blue')

  assert.deepEqual(errors, [])
  console.log('通过：尺码表保存反馈（成功/重复尺码/字段校验/色码含空格/服务端失败）与模板套系切页重入响应式展示（正常/离线保留）')
} finally {
  await browser?.close()
  await vite.close()
}
