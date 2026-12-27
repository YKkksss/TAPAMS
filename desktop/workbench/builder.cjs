module.exports = {
  appId: 'cn.tapams.workbench',
  productName: 'TAPAMS',
  directories: {output:'dist/workbench'},
  electronDist: 'node_modules/electron/dist',
  extraMetadata: {main:'workbench/main.cjs'},
  files: [
    'workbench/*.cjs', '!workbench/builder.cjs', '!workbench/device.cjs', 'desktop/window-options.cjs',
    'workbench/composition-layout.mjs', 'renderer/dist/**', 'package.json', '!node_modules/**/*',
    'node_modules/eventsource-parser/{package.json,LICENSE,dist/index.cjs}',
    'node_modules/{sharp,detect-libc,semver,xlsx}/**/*','node_modules/@img/{colour,sharp-win32-x64}/**/*'
  ],
  asar: true,
  asarUnpack:['node_modules/@img/sharp-win32-x64/**/*'],
  win: {target:[{target:'portable',arch:['x64']}],signAndEditExecutable:false},
  portable: {artifactName:'TAPAMS-${version}-win-x64.exe'},
  npmRebuild:false
}
