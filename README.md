# TAPAMS

泰国服装 POD 自动化商品生产与多店铺上架系统（TAPAMS，Thai Apparel POD Automation & Multi-store Publishing System）。

项目面向服装类跨境电商运营，覆盖商品采集、图片与印花处理、AI 创作、商品模板、店铺资料、组合生产、发布任务和审计追踪。系统以桌面工作台为主要操作入口，Go 服务端负责身份、组织数据、业务记录、任务编排和第三方 API，浏览器自动化与本地图像处理运行在桌面端。

## 功能范围

- **选品与采集**：支持 EchoTik 趋势采集、Temu 妙手插件采集、同行商品链接采集；统一保存商品唯一标识、来源平台、采集渠道、商品详情和图片。
- **素材与印花**：本地上传、对象存储、商品图片平铺/卡片展示、AI 抠取印花、印花审核、编号和版本管理。
- **AI 工作台**：算舟 AI 生图、批量裂变、算舟通用 AI 文本/视觉调用。通用 AI 支持纯文本、图片分析以及图片和文字混合请求，可扩展标题、商品详情和服装位置比例识别。
- **商品库与模板**：服装基础资料、颜色尺码、模板套系、可印区、版本冻结和模板关联校验。
- **店铺库**：从妙手同步授权候选店铺，在 TAPAMS 内建立本地店铺记录。店铺库的增删改查只作用于 TAPAMS，不修改或删除妙手真实店铺。
- **组合与发布**：根据印花、服装、模板、尺码颜色和目标店铺生成组合稿；发布流程记录受理状态、回执、失败原因和重试信息。
- **任务中心**：统一展示云端任务、本地任务和人工步骤，支持进度、失败原因、重试、恢复、取消和审计。

## 技术架构

```text
Electron + Vue 3 工作台
        │ IPC / HTTPS
        ▼
Go + Gin API ─── PostgreSQL 17（业务数据、审计、任务）
        │
        ├── Redis 7 + Asynq（异步任务）
        ├── Worker（任务消费与外部服务编排）
        ├── 雨云第二代 S3（生产图片和文件）
        ├── EchoTik API（TikTok 选品）
        ├── 妙手 API（店铺、公共采集箱和查询能力）
        ├── 妙手浏览器插件（Temu 人工/浏览器采集）
        └── 算舟 API（图片生成、文本与视觉分析）
```

生产部署由 Docker Compose 管理。Nginx 对外提供 HTTP 入口并转发到 API，PostgreSQL 和 Redis 只加入内部数据网络。桌面端、浏览器登录状态、浏览器自动化和本地合图不进入服务器容器。

## 代码目录

| 目录 | 作用 |
| --- | --- |
| `desktop/` | Electron 工作台、Vue 页面、IPC、浏览器绑定和本地图像流程 |
| `desktop/renderer/` | Vue 3 页面、组件、类型声明和全局样式 |
| `desktop/workbench/` | Electron 主进程、preload、会话、采集和任务 IPC |
| `server/cmd/api/` | API 服务入口 |
| `server/cmd/worker/` | Asynq Worker 入口 |
| `server/cmd/migrate/` | Goose 数据库迁移入口 |
| `server/internal/httpapi/` | Gin 路由和 HTTP 业务处理 |
| `server/internal/creative/` | 生图和创作任务服务 |
| `server/internal/suanzhou/` | 算舟通用文本/视觉 AI 客户端 |
| `server/internal/db/` | sqlc 生成的查询与数据库访问 |
| `server/db/migrations/` | Goose 数据库迁移文件 |
| `docker/` | Compose、Nginx、部署脚本和环境示例 |
| `docs/` | 需求、架构、数据库、接口、交互和验收文档 |
| `test/` | 受控的接口验证脚本和测试样本；真实密钥不得放入此目录 |

## 本机开发环境

### 前置要求

- Windows 11 或兼容 Windows 环境
- PowerShell 7.4+
- Node.js 22+
- npm
- Git
- 如需部署后端：OpenSSH、`tar.exe`，以及可访问部署服务器的 SSH 权限
- 后端本机测试需要 Go 1.26；正式构建由服务器 Docker 完成

### 安装桌面端依赖

```powershell
Set-Location .\desktop
npm.cmd ci
```

### 构建工作台

```powershell
npm.cmd run build:workbench
```

该命令先运行 Vue/TypeScript 类型检查，再执行 Vite 生产构建，输出到 `desktop/dist/`。

### 启动桌面工作台

```powershell
npm.cmd run workbench
```

也可以使用：

```powershell
npm.cmd start
```

工作台启动脚本会准备本地桌面环境并打开 Electron。后端地址通过运行配置提供，不要把生产服务器地址、令牌或凭据写死到页面代码中。

## 后端与生产部署

后端生产目录为服务器 `/opt/tapams`，项目提供的部署脚本会同步必要的 Docker、Go 源码和迁移文件，然后在服务器上构建并重启 API、Worker 和迁移服务。

```powershell
Set-Location .
pwsh -NoProfile -File .\docker\deploy.ps1
Invoke-RestMethod http://191.40.41.139:18080/healthz -NoProxy
Invoke-RestMethod http://191.40.41.139:18080/readyz -NoProxy
```

正常结果是 `/healthz` 返回 `ok`、`/readyz` 返回 `ready`。部署脚本不会上传本机根目录 `.env`、桌面端客户资料或浏览器登录目录，也不会自动删除服务器旧文件。

首次初始化空环境时，先准备服务器端 `docker/.env`，再按 `docker/README.md` 的说明执行环境初始化。生产环境的密钥和密码只保存在服务器环境文件、受保护的 Docker secret 或组织级加密凭据表中。

## 配置与凭据

- 根目录 `.env` 和 `docker/.env` 只用于本机/部署环境，均不得提交到 Git。
- 妙手 AppKey/AppSecret 由服务端使用；组织级 API 凭据通过设置页保存，后端使用 AES-256-GCM 加密后写入数据库。
- 算舟 AI 生图和算舟通用 AI 使用不同的组织级配置。通用 AI 的默认基址和模型可通过 `server/.env.example` 中的 `SUANZHOU_GENERAL_BASE_URL`、`SUANZHOU_GENERAL_MODEL` 配置，API Key 不写入环境示例。
- 雨云对象存储使用私有 S3 兼容桶。桌面端只获得短时签名 URL，不下发 AccessKey 或 SecretKey。
- 日志、测试脚本、文档和 Git 提交中禁止出现密码、AccessKey、SecretKey、Cookie、刷新令牌、签名 URL 和真实浏览器目录。

## 核心接口约定

服务端 API 前缀为 `/api/v1`，完整契约见 [`docs/tapams.openapi.json`](docs/tapams.openapi.json)。常用接口包括：

- `/accounts`、`/sessions`：注册、登录、刷新和退出
- `/integrations/config`：查询和保存组织级第三方配置（仅返回脱敏值）
- `/ai/general/chat`：调用算舟通用文本/视觉 AI
- `/echotik/*`：EchoTik 策略、采集、详情和 AI 提取
- `/temu/*`：妙手/Temu 采集记录、回收和印花提取
- `/assets/*`：文件上传、完成核验和签名下载
- `/batches/*`、`/steps/*`、`/events`：异步任务、步骤控制和事件同步
- `/shops/*`：TAPAMS 本地店铺库

所有业务请求都通过会话令牌确定组织和成员，不信任客户端提交的组织 ID。写操作应使用幂等键和版本校验；第三方“已受理”不等同于最终成功，必须保留回执并进行状态核对。

## 测试与检查

桌面端核心测试：

```powershell
Set-Location .\desktop
npm.cmd run test:core
npm.cmd run test:workbench
npm.cmd run build:workbench
```

后端核心测试（在 Go 环境或服务器构建容器中执行）：

```powershell
Set-Location .\server
go test ./internal/...
```

隔离集成测试必须使用独立数据库和 Redis，不能指向共享生产环境。详细测试范围、验收标准和暂缓项见 `docs/泰国服装POD系统-测试计划与验收追踪表.md` 以及 `docs/泰国服装POD系统-暂缓与待确认事项.md`。

## Git 分支与提交

- `main`：远程可交付主分支
- `develop`：集成开发分支
- `feature/*`：按业务模块开发的功能分支
- `docs/*`：文档和接口说明分支

开发时从最新 `develop` 创建功能分支，提交前只暂存本次相关文件。提交信息使用 `type(scope): 中文动宾摘要` 格式。不要提交 `.env`、构建产物、浏览器资料、对象存储下载文件、测试截图和客户素材。

## 业务安全边界

- 妙手网页和妙手 API 在本项目中默认只读查询；店铺、公共采集箱和发布数据的真实修改必须经过明确授权和独立验收。
- TAPAMS 店铺库是本地业务维护层，删除、恢复和编辑只影响 TAPAMS 自己的数据，不代表删除妙手真实店铺。
- 遇到验证码、登录过期或插件重新授权时，不绕过验证；按限速、等待、刷新和人工确认流程处理。
- 服务器 SSH 或外部服务触发限流时固定退避，避免重复重连和高频请求。

## 进一步阅读

- [项目需求文档](docs/泰国服装POD自动化商品生产与多店铺上架系统-项目需求文档.md)
- [技术栈与架构设计](docs/泰国服装POD系统-技术栈与架构设计.md)
- [数据库设计文档](docs/泰国服装POD系统-数据库设计文档.md)
- [接口设计文档](docs/泰国服装POD系统-接口设计文档.md)
- [项目开发计划与进度追踪表](docs/泰国服装POD系统-项目开发计划与进度追踪表.md)
- [服务器部署说明](docker/README.md)
- [后端说明](server/README.md)
- [桌面端说明](desktop/README.md)
