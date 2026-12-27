# TAPAMS Windows 工作台安装与打包

## 在员工电脑上安装

1. 将 `TAPAMS-Setup-版本号-win-x64.exe` 复制到 Windows x64 电脑。安装程序已包含桌面运行环境，无需安装开发工具。
2. 退出正在运行的 TAPAMS。双击安装程序，选择安装范围和专用安装目录。日常使用可选仅为当前用户安装。
3. 从开始菜单或桌面打开 TAPAMS，使用工作账号登录。访问服务和图片存储需要网络连接。第三方浏览器和插件仍需按店铺工作环境配置。
4. 升级时关闭软件，以相同安装范围运行新版安装程序。卸载可在 Windows 的“已安装的应用”中完成。用户配置与缓存和程序目录分开存放，默认卸载保留用户数据。共用电脑交接前请先退出账号。

## 在开发机上打包

在项目的 `desktop` 目录使用 PowerShell，首次构建先按锁文件安装依赖。发布前核对工作区和 `package.json` 的版本号。构建时会使用本地工作区中的业务代码。

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run pack:workbench
node tests/workbench/packaged-smoke.mjs
```

- 正式安装程序输出到 `dist/workbench/TAPAMS-Setup-版本号-win-x64.exe`。发放这个文件即可。打包脚本校验程序入口、页面、浏览器适配器、原生图片组件和 Excel 依赖，并打印 SHA-256。
- 使用 `npm.cmd run pack:workbench:portable` 单独构建便携版。文件名不含 `Setup`。两个目标共用打包目录，按顺序构建。
- 启动测试默认检查 `win-unpacked`。也可以把已安装的 `TAPAMS.exe` 完整路径作为参数传给 `packaged-smoke.mjs`。测试使用临时用户目录，不提交账号、真实店铺或付费请求。
- 保持 `workbench/builder.cjs` 中的应用标识稳定。构建机配置 `WIN_CSC_LINK` 或 `CSC_LINK` 时启用签名流程，证书与密码由构建环境管理。未配置证书时生成未签名程序。对外分发前用 `Get-AuthenticodeSignature` 核对签名状态。
- 构建命令只生成本地文件，未接入自动更新。每次发版都应在测试电脑验证安装、启动、覆盖安装和卸载。
