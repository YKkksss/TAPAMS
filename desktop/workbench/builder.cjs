module.exports = {
  appId: 'cn.tapams.workbench',
  productName: 'TAPAMS',
  directories: {output:'dist/workbench'},
  electronDist: 'node_modules/electron/dist',
  extraMetadata: {main:'workbench/main.cjs'},
  files: [
    'workbench/*.cjs', '!workbench/builder.cjs', '!workbench/device.cjs', 'desktop/window-options.cjs',
    'renderer/dist/**', 'package.json', '!node_modules/**/*',
    'node_modules/eventsource-parser/{package.json,LICENSE,dist/index.cjs}'
  ],
  asar: true,
  win: {target:[{target:'portable',arch:['x64']}],signAndEditExecutable:false},
  portable: {artifactName:'TAPAMS-${version}-win-x64.exe'},
  npmRebuild:false
}
