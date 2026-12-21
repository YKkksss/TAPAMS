# TAPAMS 腾讯云 COS 对象存储配置文档

**适用范围：** 一期生产或测试环境使用腾讯云 COS，开发环境继续使用笔记本服务器上的 MinIO。本文只定义桶、权限、生命周期和环境变量，不包含真实 SecretId、SecretKey、临时密钥或客户账号信息。

**推荐策略：** 私有桶 + 前缀隔离 + 按对象选择存储类型。模板和已审核印花使用标准存储；大量最终服装效果图优先使用智能分层；临时对标图和中间文件使用短生命周期；只有确认长期不访问的对象才转归档。

## 1. 桶规划

一期建议只创建两个业务桶，并为开发、测试、生产分别使用不同桶。桶地域应与 API/Worker 及主要访问方尽量一致；地域确定后不要随意迁移。

| 桶 | 用途 | 访问 | 建议策略 |
| --- | --- | --- | --- |
| `tapams-assets-<env>-<appid>` | 生产或测试的长期业务素材 | 私有 | 允许 `templates/`、`prints/`、`renders/`、`exports/` 前缀；最终效果图使用智能分层 |
| `tapams-tmp-<env>-<appid>` | 对标主图、中间结果、临时导出和失败重试缓存 | 私有 | 默认标准存储，按前缀自动删除，禁止作为长期业务档案 |

不要为每种服装、颜色或店铺单独建桶。使用对象键前缀和数据库中的 `asset_kind`、组织 ID、摘要等字段进行隔离。

### 1.1 对象键规范

对象键不使用用户原始文件名，不写入 Cookie、签名地址或个人信息。建议格式：

```text
<org_id>/<asset_kind>/<yyyy>/<mm>/<asset_id>/<sha256>.<ext>
```

示例：

```text
org_01/prints/2026/12/8f.../a1b2...c9.png
org_01/renders/2026/12/1c.../d4e5...f6.webp
```

数据库继续保存 `bucket`、`object_key`、`size`、`content_type`、`sha256`、`storage_class` 和版本状态，不保存永久公开 URL 或签名 URL。

### 1.2 业务对象与存储类型

| 前缀 | 内容 | 初始存储类型 | 说明 |
| --- | --- | --- | --- |
| `templates/` | 服装模板、主图模板、SKU 图模板、详情页模板 | 标准 | 会被多个印花和商品重复读取 |
| `prints/` | 审核通过的透明印花、AI 裂变结果 | 标准 | 组合生产时可能集中读取；数量可控 |
| `renders/` | 最终服装效果图、颜色和尺码成图 | 智能分层 | 数量最大，生成后的访问时间不确定 |
| `exports/` | 上架导出文件、Excel 导出文件 | 标准 | 业务确认后按保留策略清理 |
| `source/tmp/` | 对标平台原图和处理临时文件 | 标准 | 只为处理和追溯短期保留，不能无限增长 |

V1.6 要求保留原始参考图。如果业务确认对标主图不需要长期保存，应先写入 `source/tmp/`，保留 7～30 天后删除；在正式验收前不能直接丢弃导致无法追溯抠图来源。

## 2. 权限设计

### 2.1 桶安全设置

- 桶 ACL 设置为私有，关闭公共读、公共写和匿名列举。
- 不把主账号密钥交给 API、Worker、桌面端或本地执行器。
- 后端使用腾讯云子账号或角色的专用密钥，权限仅限项目桶和指定前缀。
- 前端和本地执行器只使用服务端签发的短期预签名 URL，不接收长期 SecretId/SecretKey。
- CORS 只允许已登记的 Web 工作台域名和受控本地联调来源，生产不使用 `*`。
- 生产关闭运行时自动创建桶、删除桶、修改桶策略和修改公共 ACL 的权限。

### 2.2 后端服务账号的最小权限

按腾讯云 CAM 的实际资源格式配置以下能力。资源范围限制为目标桶和必要前缀，不授予全账号权限。

| 能力 | 是否需要 | 用途 |
| --- | --- | --- |
| 查询桶位置、检查桶和读取对象元数据 | 必须 | 启动探针、完成上传核验、读取尺寸和 MIME |
| 读取对象 | 必须 | 合图、审核、导出和上架取图 |
| 创建对象 | 必须 | 服务端写入结果、客户端预签名直传 |
| 删除对象 | 按需 | 清理临时文件和经过授权的业务删除 |
| 列举对象 | 尽量限制 | 仅迁移、运维或后台校验使用，业务请求不依赖全桶扫描 |
| 分片上传、列举分片、取消未完成分片 | 图片较大时需要 | 大文件或批量上传恢复 |
| 创建/删除桶、修改桶策略、修改 ACL | 禁止 | 由管理员在控制台或基础设施配置中完成 |

### 2.3 运行边界

- Go API/Worker 才能访问 COS 密钥。
- Web 工作台只能调用业务 API 和短期签名地址。
- 本地执行器可以上传或下载获授权的单个对象，但不能列举整个桶。
- 日志中不得记录 SecretId、SecretKey、完整签名 URL、原始图片和客户私有数据。

## 3. 生命周期规则

生命周期规则需要在 COS 控制台或基础设施配置中创建，以下天数是一期初始建议，正式上线前按实际保留要求确认。

| 规则 | 匹配范围 | 动作 | 建议时间 | 备注 |
| --- | --- | --- | --- | --- |
| 临时源图清理 | `source/tmp/` | 删除对象 | 7 天；如需验收追溯可设 30 天 | 不删除数据库审计记录，删除前必须确认未被业务引用 |
| 中间结果清理 | `work/`、`intermediate/` | 删除对象 | 3～7 天 | 失败任务需要保留证据时，先转入受控归档前缀 |
| 临时导出清理 | `exports/tmp/` | 删除对象 | 7～30 天 | 正式归档文件不能放此处 |
| 未完成分片清理 | 全桶 | 取消未完成分片 | 1 天 | 防止异常上传持续计费 |
| 长期冷数据 | `archive-candidate/` 或带批准标签的对象 | 转归档/深度归档 | 180 天后再评估 | 只用于确定长期不访问的对象，不能默认覆盖上架素材 |
| 非当前版本清理 | 开启版本控制时的非当前版本 | 删除非当前版本 | 30～90 天 | 需先确认回滚和审计要求；未启用版本控制时不配置 |

### 3.1 智能分层的使用边界

`renders/` 可以使用 COS 智能分层，但先用真实批次观察一个计费周期。需要关注：

- 对象监控费用会按对象数量产生；对象数量极大时不能只看 GB 单价。
- 小于服务商分层阈值的对象可能不会获得明显节省；缩略图和小文件应单独评估。
- 智能分层不是归档存储，具体分层周期、恢复行为和取回收费以目标地域的 COS 价格及产品文档为准。
- 不要在没有实测前承诺“任何读取都毫秒级”或“完全没有取回费用”。

## 4. 环境变量

当前 Go 存储适配读取以下变量。开发环境使用 MinIO；COS 环境只替换配置，不改变业务表和 HTTP 契约。

### 4.1 COS 测试或生产环境示例

下面是占位示例，不能直接使用。`OBJECT_STORAGE_PUBLIC_ENDPOINT` 必须是桌面端或 Web 工作台能够访问的 COS 签名地址域名。

```dotenv
# COS S3 兼容 endpoint，以腾讯云控制台实际地域和接入方式为准
OBJECT_STORAGE_ENDPOINT=https://cos.<region>.myqcloud.com
OBJECT_STORAGE_PUBLIC_ENDPOINT=https://<bucket>-<appid>.cos.<region>.myqcloud.com
OBJECT_STORAGE_REGION=<region>
OBJECT_STORAGE_BUCKET=tapams-assets-prod-<appid>
OBJECT_STORAGE_ACCESS_KEY=<cos-subuser-secret-id>
OBJECT_STORAGE_SECRET_KEY=<cos-subuser-secret-key>

# COS 通常使用虚拟主机风格；以联调结果为准
OBJECT_STORAGE_FORCE_PATH_STYLE=false
OBJECT_STORAGE_AUTO_CREATE_BUCKET=false
OBJECT_STORAGE_UPLOAD_TTL=15m
OBJECT_STORAGE_DOWNLOAD_TTL=10m
```

注意：桶名、地域、访问域名和签名方式必须以腾讯云 COS 控制台及目标地域的 S3 兼容配置为准，不要照抄示例中的占位值。

### 4.2 MinIO 本地开发环境

```dotenv
OBJECT_STORAGE_ENDPOINT=http://minio:9000
OBJECT_STORAGE_PUBLIC_ENDPOINT=http://192.168.110.86:19000
OBJECT_STORAGE_REGION=us-east-1
OBJECT_STORAGE_BUCKET=tapams-private
OBJECT_STORAGE_ACCESS_KEY=tapams-admin
OBJECT_STORAGE_SECRET_KEY=<minio-password>
OBJECT_STORAGE_FORCE_PATH_STYLE=true
OBJECT_STORAGE_AUTO_CREATE_BUCKET=true
OBJECT_STORAGE_UPLOAD_TTL=15m
OBJECT_STORAGE_DOWNLOAD_TTL=10m
```

## 5. 当前 Compose 的迁移前置项

当前 `docker/compose.yaml` 为 MinIO 本地联调设计，API 和 Worker 的 `OBJECT_STORAGE_SECRET_KEY` 仍从 `MINIO_ROOT_PASSWORD` 注入。切换 COS 前必须完成以下调整：

1. 将 API 和 Worker 的对象存储密钥改为独立的 `OBJECT_STORAGE_SECRET_KEY` 或 Docker secret，不得复用 MinIO 根密码。
2. 关闭 `OBJECT_STORAGE_AUTO_CREATE_BUCKET`，在 COS 控制台或受控基础设施脚本中预创建私有桶。
3. 移除生产 Compose 中的 MinIO 服务和 MinIO 数据卷引用，确认不会误删本地对象。
4. 保留 `OBJECT_STORAGE_ENDPOINT`、`OBJECT_STORAGE_PUBLIC_ENDPOINT`、区域、桶和凭据的独立生产配置，不用本机 `.env` 覆盖服务器配置。

本节是迁移清单，不代表本次已经修改 Compose 或切换生产存储。

## 6. 切换与验证顺序

1. 在 COS 创建测试桶、子账号权限、CORS、生命周期和费用告警。
2. 只用测试组织上传一张 PNG、一个模板和一份 Excel，验证预签名 PUT、完成核验、HEAD、预签名 GET 和删除。
3. 用当前 Go S3 适配执行 MinIO/COS 对照测试，核对 Content-Type、Content-Length、SHA-256、图片尺寸、中文路径和过期签名。
4. 迁移已有对象时停止写入或建立双写窗口，复制后按对象数量、字节数和 SHA-256 抽样校验。
5. 先切测试环境，再切生产；观察一个完整计费周期后决定是否扩大智能分层范围。
6. 切换失败时恢复旧 endpoint 和凭据，不删除旧 MinIO 数据，待业务核对完成后再清理。

## 7. 费用与运维告警

COS 不是固定月租桶。按量计费项目至少包括容量、请求、外网下行、CDN/图片处理、归档取回和智能分层监控等，具体金额取决于地域、存储类型和实际用量。账号需配置可用的付款方式或余额，并设置：

- 账户余额不足告警；
- COS 容量和对象数量告警；
- 外网下行流量告警；
- 请求量异常告警；
- 归档取回量和图片处理量告警。

不要把“可以自动扣款”当成服务持续可用的保证。账单结算和代扣规则以腾讯云账户设置为准，余额不足或账号风控都可能导致请求失败。

