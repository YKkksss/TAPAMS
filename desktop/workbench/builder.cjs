module.exports = {
  appId: 'cn.tapams.workbench',
  productName: 'TAPAMS',
  directories: {output:'dist/workbench'},
  electronDist: 'node_modules/electron/dist',
  extraMetadata: {main:'workbench/main.cjs',description:'TAPAMS 泰国服装 POD 工作台'},
  files: [
    'workbench/*.cjs', '!workbench/builder.cjs', '!workbench/device.cjs', '!workbench/local-extraction.cjs', 'desktop/window-options.cjs',
    'workbench/composition-layout.mjs', 'renderer/dist/**', 'package.json', '!node_modules/**/*',
    // 妙手窗口在执行时按相对路径加载浏览器适配器，只打包依赖的脚本。
    'workspace-support/auto-listing/scripts/lib/{bit-cdp,chrome-cdp,chrome-existing,chrome-owner}.mjs',
    'src/{adapter-root,task-browser-connection,temu-front-browser,temu-plugin-automation,temu-source-facts}.mjs',
    'src/{temu-captcha,temu-grid-captcha,temu-captcha-diagnostics,sadcaptcha-client,geekbi}.mjs',
    'node_modules/eventsource-parser/{package.json,LICENSE,dist/index.cjs}',
    'node_modules/{sharp,detect-libc,semver,xlsx}/**/*','node_modules/@img/{colour,sharp-win32-x64}/**/*'
  ],
  asar: true,
  asarUnpack:['node_modules/@img/sharp-win32-x64/**/*'],
  win: {
    target:[{target:'nsis',arch:['x64']}],
    icon:'dist/workbench-icon.png',
    signExecutable:Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK)
  },
  nsis: {
    artifactName:'TAPAMS-Setup-${version}-win-x64.exe',
    oneClick:false, perMachine:false, allowToChangeInstallationDirectory:true,
    installerLanguages:['zh_CN'], language:'2052',
    createDesktopShortcut:true, createStartMenuShortcut:true, shortcutName:'TAPAMS',
    runAfterFinish:true, deleteAppDataOnUninstall:false,
    differentialPackage:false
  },
  portable: {artifactName:'TAPAMS-${version}-win-x64.exe'},
  npmRebuild:false
}
