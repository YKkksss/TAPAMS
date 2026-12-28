# 泰国服装 POD 系统：接口设计文档

## 十部位印花与分组裂变（2026-12-28）

- 印花列表的每个印面增加 `region`。部位枚举以 OpenAPI 的 `PrintPart` 为准。仅在同一组织内按非空 `link_group` 提示关联，即使未审核、未发号也能定位同套成员。
- `PATCH /designs/{version_id}` 可随名称及原面别提交 `regions`。每项传入 `face_id、part、revision`，按需附上 `unlink` 或已有定位的 `box`。坐标按原图千分位保存，不重绘素材。版本冲突后重新读取。
- 每个独立印花对应一个版本。裂变在排队时按批次、源组和组次分组。步骤的 `input.pair_group_id` 与 `variant_no` 用于识别同套候选。`POST /generations/{id}/retry` 可指定 `step_id` 仅补一个失败项，不传请求体沿用批量重试。待核对项只走回查。

**版本：1.0.0-design.2 · 一期设计稿（已同步 V1.6）。** 本文说明 Web 工作台、受控本地执行器与 Go 服务端如何协作。图示为 Web 工作台；现阶段由 Electron 承载页面与本地执行器，浏览器独立运行能力不由本契约推定。配套 [OpenAPI 3.0.3 契约](./tapams.openapi.json) 收录 13 个模块、76 个路径、93 个 HTTP 操作（含注册、登录与发布稿查询）。示例使用虚拟 ID 与保留域名，不代表服务器已经部署或妙手账号已经联调。

**设计依据：** [系统模块架构图 V1.6](./系统模块架构图.png) · [项目需求与补充 S01～S05](./泰国服装POD自动化商品生产与多店铺上架系统-项目需求文档.md) · [技术栈与架构设计](./泰国服装POD系统-技术栈与架构设计.md) · [数据库设计](./泰国服装POD系统-数据库设计文档.md) · [一期开发评估](./泰国服装POD系统-一期详细需求拆解与开发评估.md)。

| 谁在用 | 推荐阅读 |
| --- | --- |
| 产品、运营与测试 | 第 1 节业务路径、第 4 节完整示例、第 8 节验收场景 |
| Web 工作台、本地执行器、Go 与联调人员 | 第 2 节接口规范、第 3 节逐项接口、第 5～7 节跨端约束 |
| 生成客户端、建立模拟服务 | 导入同目录的 `tapams.openapi.json`；路径拼接一次 `/api/v1`，在测试环境替换占位域名 |

## 1. 主流程与边界

**一期目标是从选品一直追溯到每家店的发布结果。** 原始来源、印花版本、生产 SKU、展示商品版本、店铺发布记录和执行尝试是不同对象，不能共用一个“商品 ID”。

```mermaid
sequenceDiagram
    participant UI as Web 工作台
    participant GO as Go 服务端
    participant PC as 本地执行器
    participant ERP as 妙手 API
    UI->>GO: 上传后登记印花，选择直通或裂变
    GO-->>UI: 返回批次，后台处理并通知
    UI->>GO: 审核具体版本
    GO-->>UI: 印花编码、预留格位
    UI->>GO: 固定商品，预检并创建已选印花与模板组合（不选店）
    GO-->>UI: 202 和 batch_id
    PC->>GO: 领取合图步骤并续约
    PC->>GO: 上传成图，回传文件标识
    GO-->>UI: 展示独立发布稿、可选店铺和既有发布状态
    UI->>GO: 按稿提交已勾选店铺，跳过空行
    GO->>ERP: 仅提交已核验的发布稿与店铺组合
    ERP-->>GO: 受理回执或可查证的结果
    GO-->>UI: SSE 通知状态变化
    UI->>GO: 查询批次、逐店结果和失败详情
```

| 链路 | 做什么 | 禁止混淆的边界 |
| --- | --- | --- |
| Web 工作台 → 本地执行器 | 通过受限桥接选择文件、发起本地步骤、展示结果 | 页面不能直接操作 Node、读访问令牌、传入任意脚本 |
| 本地执行器 → Go | HTTPS 提交业务请求、领取任务、读取 SSE | 组织由服务端身份决定，本地执行器不连接 PostgreSQL 或 Redis |
| 本地执行器 → 用户授权浏览器 | Playwright、CDP 在本机读取支持的页面，必要时执行被授权的页面动作 | Go 不启动或远程调试浏览器；不上传 Cookie、调试地址、浏览器配置文件 |
| Go → 外部服务 | 选品数据接口、印花二创、妙手店铺与上架、经授权的专业检测 | 外部 AI 生图只进入印花二创；泰语标题使用词库和模板。第三方接口不是 Web 工作台或本地执行器直调接口 |
| Web 工作台 / 本地执行器 → 对象存储 | 依服务端签发的短期授权上传、下载指定文件 | 不公开整个文件桶。依赖本机的步骤在关机后等待，已上传资料的云端步骤可继续 |

### 1.1 研发先打通的路径

1. 账号注册或登录后，从 `GET /me` 取得当前会话身份。归档、妙手授权及店铺选择在各自业务环节核验，不阻断自有印花入池。
2. 先接自有印花直通。上传、核验、入池、检查和终审后，确认编号与归档位置可查。再接趋势采集、链接采集及二创分支。
3. 固定一个基础商品版本，只为选中的“已审核印花版本 × 该商品模板版本”组合创建发布稿。本地合成主图、SKU 图与详情图，Go 生成差异化泰语标题和生产 SKU，核验图片后才允许选店。
4. 按发布稿选择目标店铺，仅为勾选格建立逐店记录。服务端通过妙手 ERP API 提交并核对结果；若某项操作必须由浏览器执行，先经过设备授权、领取和提交许可。两条通道不能对同一笔未决发布并行提交。

## 2. 通用协议

### 2.1 请求与响应

基础地址 `https://api.example.invalid/api/v1`。下文除完整 HTTP 示例外省略版本前缀。JSON 使用 UTF-8 和 `snake_case`，成功直接返回指定对象，不再嵌套另一个 `data`。除非契约明确允许扩展字段，未知字段拒绝写入。可选字段没有值时省略，不传 `null`。

| 请求头 | 使用规则 |
| --- | --- |
| `Authorization: Bearer <access_token>` | 除设备连接、旧版凭据交换及刷新外均需要，包括 SSE。令牌只用于本系统，不能发给签名 URL 或妙手 |
| `Content-Type: application/json` | 有 JSON 请求体时使用；对象存储直传按签发的请求头上传原始字节 |
| `Idempotency-Key: <UUID>` | 第 3 节标记 K 的操作必传。首次操作生成，网络重试沿用，用户发起新业务动作才更换 |
| `If-Match: "3"` | 标记 V 的操作必传。使用目标记录 `row_version` 的带双引号十进制值。印花终审用印花版本行，单店重试用逐店记录行，不使用批次版本 |
| `Last-Event-ID` | SSE 重连可选。事件丢失或不能重放时重新查询快照 |
| `X-Request-ID` | 服务端每次响应返回的追踪标识，包括 204 和错误；它不是防重键 |

| 数据 | 约定 |
| --- | --- |
| ID、编码 | 内部 ID 是 UUID；外部平台 ID、印花编码、生产 SKU 一律为文本。`{id}` 指路径所属资源，不能替换为外部 ID |
| 时间、金额、重量 | UTC 时间串如 `2026-12-17T08:00:00Z`；定时规则独立保存业务时区。金额用十进制字符串，如 `"199.00"`，同时传 `"THB"`；重量克，印刷宽度毫米，文件大小字节 |
| 分页 | `limit` 默认 20，范围 1～100；首次不带 `cursor`。返回 `items` 与可选 `next_cursor`。末页省略游标。按稳定排序字段和 ID 翻页，游标绑定组织与筛选条件，不接受跨筛选复用 |
| 修改 | PUT 提交完整新状态。款式、词库、模板、检查策略的版本是业务历史；`row_version` 是并发控制值，两者不同。DELETE 店铺只移出店铺库 |
| 成功状态 | `200` 同步成功；`201` 创建成功；`202` 已受理异步任务；`204` 成功无正文或本次未领到工作。202 不等于已经完成或发布成功 |

### 2.2 身份、授权与防重

**一期账号会话：** 注册和登录均提交 `username`（3～32 位，不区分大小写，首位字母或数字，其余还可含 `_.-`）、`password`（至少 8 字符，最多 72 UTF-8 字节）、`device_key`（安装 UUID）、`client_version`。账号已存在返回 409，凭据错误返回 401，频率超限返回 429。除注册、登录和刷新外，每个业务接口均要求 `Authorization: Bearer <access_token>`，包括事件流；刷新只接受刷新令牌。访问令牌仅存主进程内存；默认使用本机系统加密保存刷新凭据，重启后在线轮换并校验组织、成员与设备。退出清除并撤销，7 天有效期不随重启延长。新注册账号功能一致，不提供角色和权限管理；同公司共享业务数据，跨组织仍隔离。素材返回 uploaded_by、corrected_by 和各意图的 confirmed_by；审计事件包含 actor_id 与可选 actor_name，操作人以实际会话为准。

| 身份标记 | 允许范围 |
| --- | --- |
| 登录成员 | 组织内有权读取的资源。只读账号无权通过下载入口绕过文件权限 |
| 运营 | 提交选品、生成、组品及已授权店铺的发布操作，不能任意改密钥或越权绑定设备 |
| 审核人员 | 具有印花审核权限的成员，并非额外数据库角色。仅服务端检查权限后可通过或驳回 |
| 管理员 | 管理店铺、策略、词库、设备权限、审计等；仍受组织边界约束 |
| 执行器 | 当前会话绑定的已注册设备，必须同时具有能力、绑定和任务执行权，不是任意后台客户端 |

**请求防重：** 服务端按组织、调用者、操作、资源与请求键识别一次意图，对规范化载荷和原始版本做摘要。权限通过后先核对重放，再判断新请求的当前版本；同键同内容返回原业务结果，不能因前一次操作已改变版本而重复执行。相同键换内容返回 `409 IDEMPOTENCY_CONFLICT`。防重信息与业务记录同事务写入，不能只存在 Redis。设备领取重放只可能恢复同一有效尝试，过期返回 410；不持久化原始租约秘密。

数据库设计中的批次、审核、外部调用可使用各自请求键。**实现补充建议：** 对没有独立请求键的写操作，迁移实现时增加持久化请求登记或等价唯一约束，保存业务键、摘要、状态、资源引用和时间，不保存令牌、临时链接或完整敏感响应。该建议不是已有数据库表。

### 2.3 失败与恢复

```json
{
  "request_id": "req-example-01",
  "code": "PUBLICATION_UNCERTAIN",
  "message": "尚无法确认乙店是否已接收商品，请先核对原提交。",
  "action": "reconcile",
  "resource_id": "10000000-0000-4000-8000-000000000017"
}
```

| HTTP | 示例业务码 | 客户端处理 |
| --- | --- | --- |
| 400 | `INVALID_ARGUMENT`、`INVALID_CURSOR` | 修正字段或从第一页重新查询；`fields` 列出错误字段路径 |
| 401 / 403 | `SESSION_EXPIRED`、`SHOP_FORBIDDEN` | 仅对会话过期刷新一次；无权限不自动重试 |
| 404 | `NOT_FOUND` | 不存在或组织范围外，不泄露其他客户的数据 |
| 409 | `IDEMPOTENCY_CONFLICT`、`ALREADY_REVIEWED`、`PUBLICATION_UNCERTAIN` | 刷新业务状态；外部结果未知时先核实，不重新上架 |
| 410 | `LEASE_EXPIRED`、`UPLOAD_EXPIRED` | 停止过期尝试，按服务端状态恢复或重新申请短期授权 |
| 412 / 428 | `STALE_VERSION`、`VERSION_REQUIRED` | 重新读取并展示冲突，不能强行覆盖他人修改 |
| 422 | `FACE_SET_INCOMPLETE`、`IMAGE_SPEC_INVALID`、`TEMPLATE_MISMATCH`、`FIELD_REQUIRED` | 根据字段定位修正；不能用重新发送代替修正 |
| 429 / 503 | `RATE_LIMITED`、`UPSTREAM_UNAVAILABLE` | 遵守 `Retry-After`。有外部影响的动作先查询记录，禁止盲目更换请求键 |

错误体统一为 `ApiError`。`action` 可取 `correct / refresh / wait / reconcile / reauthenticate / contact_admin / none`；客户端依据机器码决定是否允许操作，不能用中文报错文案猜测是否已提交。

## 3. 接口目录

以下路径均相对于 `/api/v1`。**K** 表示必须提供防重键，**V** 表示必须提供版本头，**分页** 表示支持 `cursor` 与 `limit`。请求列中的 `?` 表示可选查询参数，其余为必填；`Body` 后为 JSON 模型名。其余字段类型、范围、必填和返回结构见 [OpenAPI 文件](./tapams.openapi.json) 对应 `operationId` 和 `components.schemas`。

### 3.1 身份与设备

一期使用预配置组织身份，组织归属和设备由会话解析。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 注册并登录<br>`register` | `POST /accounts` | 凭证交换 | Body `Login` | 201 `Session` | 加入公司工作空间，成员和会话独立，注册请求不能指定组织。 |
| 登录并登记设备<br>`login` | `POST /sessions` | 凭证交换 | Body `Login` | 201 `Session` | 校验账号密码并复用安装标识。 |
| 轮换登录令牌<br>`refreshSession` | `POST /sessions/refresh` | 凭证交换 | Body `Refresh` | 200 `Session` | 核对设备、成员与撤销状态。刷新凭据轮换；失效后重新登录。 |
| 读取当前身份和能力<br>`getMe` | `GET /me` | 登录成员 | 无 | 200 `Account` | 供客户端决定显示哪些操作，服务端仍逐次鉴权。 |
| 退出当前会话<br>`logout` | `DELETE /sessions/current` | 登录成员 | 无 | 204 | 撤销当前会话，不删除设备或外部平台授权。 |
| 列出已登记设备<br>`listDevices` | `GET /devices` | 管理员 · 分页 | 无 | 200 `DevicePage` | 按组织筛选设备，不返回本机路径和调试地址。 |
| 报告设备在线状态<br>`devicePresence` | `POST /devices/current/heartbeat` | 执行器 | Body `Presence` | 200 `Device` | 更新本机能力和在线时间；不能替代任务租约续约。 |
| 读取设备允许操作的店铺<br>`listBindings` | `GET /devices/{id}/shop-bindings` | 管理员 | 无 | 200 `DeviceBindings` | 只返回脱敏绑定，版本用于整体替换。 |
| 更新设备与店铺绑定<br>`saveBindings` | `PUT /devices/{id}/shop-bindings` | 管理员 · K · V | Body `BindingsWrite` | 200 `DeviceBindings` | 全量替换，不允许同一店铺出现两次；设备离线不解除绑定。 |

### 3.2 妙手与店铺库

仅管理系统内可选店铺，第三方凭据由服务端独立配置。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查询连接状态<br>`listIntegrations` | `GET /integrations` | 管理员 · 分页 | `provider?` | 200 `IntegrationPage` | 查询已配置的服务与授权状态；不能读取账号密钥。 |
| 查询组织共享 API 配置<br>`getIntegrationSettings` | `GET /integrations/config` | 登录成员 | 无 | 200 `IntegrationConfig[]` | 返回 EchoTik、生图、IP 检测、妙手的配置状态和脱敏字段，不返回明文。 |
| 保存组织共享 API 凭据<br>`saveIntegrationSettings` | `PUT /integrations/config/{provider}` | 管理员或操作员 | `{ fields: { ... } }` | 200 `IntegrationConfig` | 只提交需要更新的字段；服务端 AES-256-GCM 加密，前端只填写用户名、密码或密钥。 |
| 清除组织共享 API 凭据<br>`deleteIntegrationSettings` | `DELETE /integrations/config/{provider}` | 管理员或操作员 | 无 | 200 状态 | 只清除本系统共享凭据，不删除第三方账号。 |
| 查询妙手授权候选店铺<br>`listShopOptions` | `GET /shop-options` | 管理员 · 分页 | `integration_id`、`platform`、`site` | 200 `ShopOptionPage` | 从已验证的授权范围读取，候选不等于已加入本系统。 |
| 同步店铺授权与名称<br>`syncShops` | `POST /shops/sync` | 管理员 · K | Body `ShopSource` | 202 `Queued` | 只刷新授权资料，不恢复已移除店铺，也不自动把候选加入店铺库。 |
| 查询店铺库<br>`listShops` | `GET /shops` | 登录成员 · 分页 | `integration_id?`、`platform?`、`site?`、`include_removed?` | 200 `ShopPage` | 默认只列可见且未移除的店铺。 |
| 加入或恢复店铺<br>`addShop` | `POST /shops` | 管理员 · K | Body `AddShop` | 200 `Shop` | 核对妙手候选；同一组织下相同连接、平台、站点与外部店铺 ID 复用原记录。 |
| 获取单店详情<br>`getShop` | `GET /shops/{id}` | 登录成员 | 无 | 200 `Shop` | 返回当前授权状态及移除时间，不承诺远端商品管理权限。 |
| 从店铺库移除<br>`removeShop` | `DELETE /shops/{id}` | 管理员 · K · V | 无 | 204 | 只影响系统内选择；不在妙手删除店铺或撤销授权，历史回执保留。 |

### 3.3 素材与文件

服务端授权、对象存储直传、服务端核验，所有后续操作传资产 UUID。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 申请单文件上传<br>`startUpload` | `POST /assets/uploads` | 运营 · K | Body `FileMeta` | 201 `UploadTicket` | 只签发一个限定对象与方法的短期地址。原始字节直接 PUT 到该地址，不附加系统令牌。 |
| 确认上传并核验<br>`completeUpload` | `POST /assets/{id}/complete` | 运营 · K | 无 | 200 `Asset` | 服务器核验内容、摘要、权限和图片规格，返回实际元数据；不符合规范返回 422。 |
| 查询资产状态和规格<br>`getAsset` | `GET /assets/{id}` | 登录成员 | 无 | 200 `Asset` | 不返回内部对象键。 |
| 申请临时下载<br>`requestDownload` | `POST /assets/{id}/download` | 登录成员 | 无 | 200 `DownloadTicket` | 按广告图、生产印花或归档文件分别授权；仅允许 ready 文件。 |

### 3.4 选品与来源

趋势接口定时采集、同行链接、厂家或自有印花直传，统一形成可追溯的来源记录。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查看趋势采集规则<br>`listCollectionRules` | `GET /collection-rules` | 登录成员 · 分页 | 无 | 200 `CollectionRulePage` | 按组织列出规则及下次运行时间。 |
| 新增采集计划<br>`createCollectionRule` | `POST /collection-rules` | 管理员 · K | Body `RuleWrite` | 201 `CollectionRule` | 校验连接、市场及计划表达式；按业务时区计算下次触发时间。 |
| 修改或停用采集计划<br>`replaceCollectionRule` | `PUT /collection-rules/{id}` | 管理员 · K · V | Body `RuleWrite` | 200 `CollectionRule` | 停用用 enabled=false。历史批次不变。 |
| 立即运行趋势采集<br>`runCollection` | `POST /collection-rules/{id}/runs` | 运营 · K | 无 | 202 `Queued` | 按当前规则快照采集，不以单链接采集替代趋势接口。 |
| 按同行商品链接取图<br>`collectLink` | `POST /sources/link` | 运营 · K | Body `LinkIn` | 202 `Queued` | 限定支持的 HTTPS 商品来源；先走可用官方接口。需要本地浏览器时只下发已授权站点任务。 |
| 本地素材入池 `createSource` | `POST /sources/upload` | 运营 | UploadSource | 200 SourceReceipt | 每张独立登记，按组织与摘要去重，重复返回已有记录。 |
| 查询选品池 `listSources` | `GET /sources` | 登录成员 · 分页 | category、sha256、batch_id、day 可选 | 200 SourceItemPage | 当前限本地来源，日期为北京时间。 |
| 来源详情 `getSource` | `GET /sources/{id}` | 登录成员 | 无 | 200 SourceItem | 通过资产 ID 访问原图。 |
| 手动改类 `correctSources` | `POST /sources/classify` | 运营 | SourceCorrection | 200 SourceChange | 一次 1～100 张，版本冲突整批回滚。 |
| 确认处理 `confirmSources` | `POST /sources/confirm` | 运营 | SourceConfirmation | 200 SourceChange | 返回新增组数 changed，重复为 0。不发起付费调用。 |
| 创建单面或双面提取任务<br>`extractDesign` | `POST /sources/{id}/extract` | 运营 · K | Body `Extraction` | 202 `Queued` | 历史接口保留；当前桌面确认流程使用下方 AI 抠图入口。 |
| 创建 AI 抠图任务<br>`extractAI` | `POST /sources/extract-ai` | 运营 | `{id, revision}` | 200 `{id}` | 仅接受 garment 来源；服务端固定使用专业抠图提示词，复用创作队列和算舟图片编辑请求，完成后通过生成任务 adopt 自动登记到印花库。相同来源幂等，不自动重发未知结果。 |

| 自主上传列表 | `GET /sources/manual` | 已登录 | page、limit | 200 items、total | 每页 1～100 张。按加入时间倒序，返回最近一次处理阶段 stage、批次 batch_id、成功步骤数 done、生成步骤总数 total 和每款裂变组数 variations。 |
| 加入自主上传 | `POST /sources/manual` | 运营 | ManualSelection | 200 ManualChange | 复用上传及去重后的原图，传入 1～100 个来源编号及版本，加入时不触发提取。 |
| 移除自主上传 | `POST /sources/manual/remove` | 运营 | ManualSelection | 200 ManualChange | 仅移出列表，保留印花关联。重复上传可恢复。 |
| 提取自主上传 | `POST /sources/manual/extract` | 运营 | ManualExtraction | 200 ManualChange | 每次 1～20 张。variations 默认 0，仅检测和抠图。设为 5～10 时，按图在抠图全部成功入库后自动登记对应组数的裂变。重复成功需要确认，处理中禁止重复提交。 |

桌面端仅上传时只加入列表。选择 AI 处理时逐图登记，跳过已提取或处理中的图片。自动裂变以抠图批次为唯一键，等待登记时为 pending，登记后为 variation。参考印花不可用时为 blocked。失败批次可通过 `POST /generations/{id}/retry` 重试失败步骤，回执不明时应先核对。

自主上传按组织和来源记录最近一次加入或移除事件，复用已有审计表、原图和抠图队列，不按采集渠道清理。印花来源保留 `extracted`，额外返回 `manual_upload=true`。移除图片不删除印花或影响原图导出。

### 3.5 印花与二创

按印花版本审核和归档。接口中的 design_version_id 与逻辑图案 design_id 不同。

#### 本期 P07/P08 本地闭环已实现接口

一期桌面端先使用来源确认与 AI 抠图任务完成“服装素材 -> 印花库 -> 人工终审”。历史本地 CPU 提取接口仍保留兼容，但当前默认路径由服务端创作队列调用算舟图片编辑服务；它们与后续完整的 `/design-versions` 契约并存。

| 操作 | 方法和路径 | 请求/响应 | 说明 |
| --- | --- | --- | --- |
| 查询本机提取印花库 | `GET /designs?state=candidate\|approved\|rejected` | 返回 `LocalDesign[]` | `draft` 在接口外映射为 `candidate`；每个正/背面返回私有下载签名地址。 |
| 保存提取候选 | `POST /designs` | `LocalDesignCreate` -> `LocalDesign` | 仅接受已核验的 `print_art` 资产；AI 抠图完成后自动登记，人工上传仍可复用；同一版本最多正、背两面；初始为候选，不代表合规或最终通过。 |
| 双面配对 | `POST /designs/pair` | `{front_version_id,back_version_id,confirm:true}` → `{version_id,print_code}` | confirmSources。仅确认双面并生成时调用。同组织、有效已审核编号的上传或 AI 单面印花按面别配对，复用资产，各面 quality 记录来源版本、编号和来源类型。新组合执行合规检查后发号，原配对复用编号；面别错误、未通过或已停用返回 409。双面稿实贴图须包含正背两面，每色至少一个选色图，可只展示一面。 |
| 指定部位组合 | `POST /designs/pair` | `{parts:[{part,side,version_id,source_side}],confirm:true}` → `{version_id,print_code}` | 与旧双面参数互斥。部位名唯一，1～32 个。side 是目标面，source_side 是来源印花面。同一部位的多个框共用一张图。仅可用本组织已审核发号的原印花，不能嵌套生产组合。服务端冻结各部位的来源版本、面、原编号和资产，选择顺序不影响组合编号。 |
| 人工审核 | `POST /designs/{version_id}/review` | `{ "decision": "approve"\|"reject" }` | 通过写入 `approved` 并冻结版本；驳回写入 `rejected`，AI 抠图结果可从印花中心重新发起处理。 |

商品素材方案和模板图位中的 `regions[]` 可附带 `part`（去除首尾空白后 1～24 个字符）。未命名的正背框分别对应前胸大图和后背大图。命名模板按部位选择，原样图跳过贴图。发布稿的 `transform.placements[]` 记录实际部位与来源印花。沿用原面默认大图时复用原编号或旧双面配对，其他位置在生成时确认组合。

桌面端上传的透明 `print.png` 仍复用 `POST /assets/uploads`、对象存储直传和 `POST /assets/{id}/complete` 的完整性核验链路，服务端不会把 data URL 或未经核验的文件直接写入印花库。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查印花与审核队列<br>`listDesigns` | `GET /design-versions` | 登录成员 · 分页 | `state?`、`source_id?`、`face_mode?`、`print_code?` | 200 `DesignVersionPage` | 按版本状态、来源、印面及编码筛选。 |
| 查印花版本及正反面<br>`getDesign` | `GET /design-versions/{id}` | 登录成员 | 无 | 200 `DesignVersion` | 已冻结版本不随新编辑变化。 |
| 从旧版本创建修订<br>`reviseDesign` | `POST /design-versions/{id}/revisions` | 运营 · K | Body `Revision` | 201 `DesignVersion` | 替换素材需新版本重新检查、审核，不把已有编号指向新文件。 |
| 创建创作批次 `createGeneration` | `POST /generations` | confirmSources | StudioSettings | 200 {id} | 请求体 request_key 为 UUID，相同请求复用批次。simulation 仅演练；free 1～10 需提示词，trial 1 组，variation 每个版本 5～10 组；最多 20 个版本，或 1～2 张参考资产（正、背），不能混传。 |
| 成套结果 `getGeneration` | `GET /generations/{id}` | listSources | 无 | 200 StudioJob | succeeded 按完整组计数；result.version_id 表示已入库。 |
| 生成历史 `listGenerations` | `GET /generations` | listSources | before 可选，上页末条 created_at | 200 StudioJob[] | 组织共享，按批次倒序，每页最多 12 批。 |
| 选择入库 `adoptGeneration` | `POST /generations/{id}/adopt` | confirmSources | steps：候选步骤 UUID 数组 | 200 {id} | 同一候选重复入库不新建版本；模拟图不得正式发号。 |
| 重试 `retryGeneration` | `POST /generations/{id}/retry` | confirmSources | 无 | 200 {id} | 仅 failed 步骤，结果未知不重发。 |
| 回查 `recheckGeneration` | `POST /generations/{id}/recheck` | confirmSources | 无 | 200 {id} | 仅将本批次有完整加密回执、未在回查的 uncertain 候选排队只读查询一次。无符合项返回 409，不触发生成。 |

### 3.7 店铺库

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查询店铺 | `GET /shops?keyword=&include_removed=false` | 登录成员、复用 `listCatalog` | 无 | 200 `Shop[]` | 默认只返回未移除店铺；按名称、平台和外部店铺 ID 搜索。 |
| 添加本地店铺 | `POST /shops` | 运营/管理员、复用 `manageCatalog` | `platform`、`site`、`external_shop_id`、`name` | 200 `Shop` | 组织内唯一；使用本地维护集成占位，不调用平台接口。 |
| 只读同步妙手店铺 | `POST /shops/sync` | 运营/管理员、复用 `manageCatalog` | `{ platform?: "pddkj", site?: "PDDKJ" }` | 200 `{ count, platform, site }` | 服务端读取组织共享妙手 AppKey/AppSecret，调用官方店铺列表接口并按外部 ID 幂等入库；不恢复已移除店铺，不执行任何远端写操作。 |
| 编辑店铺 | `PUT /shops/{id}` | 运营/管理员、复用 `manageCatalog` | `name`、`enabled`、`row_version` | 200 `Shop` | 乐观锁更新；平台、站点和外部 ID 创建后冻结。 |
| 移除店铺 | `DELETE /shops/{id}` | 运营/管理员、复用 `manageCatalog` | 无 | 200 `{id, removed:true}` | 软删除，已有发布记录不删除；后续发布选择器不再展示。 |
| 取消 `cancelGeneration` | `POST /generations/{id}/cancel` | confirmSources | 无 | 200 {id} | 仅取消排队项，已执行的结果保留。 |

### 3.6 合规与终审

检查选择、第三方能力与人工决定分开记录。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查看检查策略<br>`getPolicy` | `GET /inspection-policy` | 登录成员 | 无 | 200 `Policy` | 显示当前开关与专业检测配置，不返回服务密钥。 |
| 保存新检查策略版本<br>`savePolicy` | `PUT /inspection-policy` | 管理员 · K · V | Body `PolicyIn` | 200 `Policy` | check_enabled 与 ip_enabled 独立。开启专业检测时校验授权。历史任务保留策略快照。 |
| 查当前敏感词版本<br>`getRiskTerms` | `GET /risk-terms` | 管理员 | `version_no?` | 200 `Terms` | 按指定版本读取，未指定则取最新。 |
| 发布新词库版本<br>`saveRiskTerms` | `PUT /risk-terms` | 管理员 · K · V | Body `TermsIn` | 200 `Terms` | 全量新建词库版本；由检查策略选用，不改历史记录。 |
| 执行或重新检查印花<br>`runInspection` | `POST /design-versions/{id}/inspections` | 运营 · K | Body `CheckIn` | 202 `Queued` | 后端按授权策略决定可执行的检查；已完成的付费检查不得因页面刷新再次调用。 |
| 读取各印面检查证据<br>`listInspections` | `GET /design-versions/{id}/inspections` | 登录成员 · 分页 | 无 | 200 `InspectionPage` | 未检测、无风险命中和人工通过是不同状态。 |
| 终审与发号<br>`reviewDesign` | `POST /design-versions/{id}/reviews` | 审核人员 · K · V | Body `ReviewIn` | 201 `Decision` | 同版只能有一个最终决定。通过时同事务发放六位纯数字印花编码，从 `100001` 起按组织递增并预留格位；驳回不发号。reserved 不是 Excel 已写完。 |
| 查询人工结论<br>`getReview` | `GET /design-versions/{id}/review` | 登录成员 | 无 | 200 `Review` | 没有最终决定时返回 404，最新归档进度查条目。 |

### 3.7 编码与归档

工作簿、预留格位、导出版本与生产追溯。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 登记工作簿和格位布局<br>`createBook` | `POST /archive-books` | 管理员 · K | Body `BookIn` | 201 `Book` | 有序槽位来自已配置的模板，禁止重叠；使用后不可原位改变布局。 |
| 列出归档工作簿<br>`listBooks` | `GET /archive-books` | 登录成员 · 分页 | 无 | 200 `BookPage` | published_revision=0 表示尚无可下载版本。 |
| 按工作簿查归档位置<br>`listEntries` | `GET /archive-books/{id}/entries` | 登录成员 · 分页 | `print_code?`、`state?` | 200 `EntryPage` | 按位置顺序分页。 |
| 读取单条归档状态<br>`getEntry` | `GET /archive-entries/{id}` | 登录成员 | 无 | 200 `Entry` | 不将写表失败解释为审核失败。 |
| 触发归档导出或失败补写<br>`exportBook` | `POST /archive-books/{id}/exports` | 运营 · K | 无 | 202 `Queued` | 正常流程自动触发，此入口补写或重导。沿用原编号与位置；resource_id 是导出版本 ID。 |
| 查询导出历史<br>`listExports` | `GET /archive-books/{id}/exports` | 登录成员 · 分页 | 无 | 200 `ExportPage` | 仅 ready 版本可以申请下载。 |
| 查询导出进度和文件<br>`getExport` | `GET /archive-exports/{id}` | 登录成员 | 无 | 200 `Export` | 取得 asset_id 后申请短期下载。 |

### 3.8 商品库、视觉模板与发布稿

固定资料、颜色尺码、模板及泰语标题规则使用不可变版本。

**私有图片缓存约定**：模板读取响应在 `slots[]` 的 `base_asset_id` 旁附带只读 `base_asset`；印花列表在 `faces[]` 的 `art_asset_id` 旁附带 `art_asset`。两者复用 Asset 元数据，包含资产 ID、种类、状态、SHA-256、字节数、MIME 和宽高，不包含存储密钥。模板写入仍只提交底图 ID；替换图片使用新资产 ID，保留历史版本。旧服务缺少内嵌字段时回退到 `GET /assets/{id}`。本地素材直接复用素材列表中的资产 ID、摘要与大小。

桌面端仅凭已鉴权的响应按服务器、组织、资产 ID、指纹、字节数及原图/缩略图类别复用缓存。仅在需要下载时使用短期下载凭证，签名地址不作为缓存键。模板缓存原图与预览；印花预览保留缩略图；本地素材按需缓存，7 天未使用的素材在访问或清理时过期。每个本机公司工作空间默认上限 5 GB，超限优先淘汰非模板，再按最近使用时间淘汰模板。设置中的清理操作仅删除当前工作空间缓存。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 获取妙手上架字段规范<br>`getFields` | `GET /catalog/fields` | 登录成员 | `shop_id`、`category_id` | 200 `FieldSpec` | 结合可访问店铺与服装类目，返回规范化必填、选项、单位及条件。 |
| 列出可选款式<br>`listStyles` | `GET /styles` | 登录成员 · 分页 | `keyword?`、`include_archived?` | 200 `StylePage` | 默认不含归档款式。 |
| 新增商品库款式<br>`createStyle` | `POST /styles` | 运营 · K | Body `StyleWrite`，最多 5 MiB | 201 `Style` | 保存首个资料版本，校验编码和有效规格对。 |
| 查款式和有效规格<br>`getStyle` | `GET /styles/{id}` | 登录成员 | `style_version_id?` | 200 `Style` | 默认当前资料；指定版本时返回该版快照。 |
| 修订款式与规格<br>`updateStyle` | `PUT /styles/{id}` | 运营 · K · V | Body `StyleWrite`，最多 5 MiB | 200 `Style` | 全量新版本，不改已投产款号。移除的规格只停用，不丢历史。 |
| 归档款式<br>`archiveStyle` | `DELETE /styles/{id}` | 运营 · K · V | 无 | 204 | 停用新选择，不改已发布商品和工厂编码。 |
| 查款式所属模板套系<br>`listTemplates` | `GET /styles/{id}/templates` | 登录成员 | 无 | 200 `Template[]` | 每套图片模板只列出当前配置。 |
| 新增模板套系<br>`createTemplate` | `POST /styles/{id}/templates` | 运营 · K | Body `TemplateWrite` | 201 `Template` | 需要另一种布局时另建一套模板，slot_key 在本套内唯一。 |
| 读取图片模板<br>`getTemplate` | `GET /templates/{id}` | 登录成员 | 无 | 200 `Template` | 按套系 ID 读取当前内容。 |
| 保存图片模板<br>`saveTemplate` | `PUT /templates/{id}` | 运营 · K · V | Body `TemplateWrite` | 200 `Template` | 带回 `row_version` 防止并发覆盖，原位更新名称和全部图位。店铺方案、公共模板、套系价和新贴图跟随同套图。查询发布稿时 `current_template_id` 标明同套图当前编号，原有稿件的编号与成图保持不变。旧冻结和解冻接口已停用。 |
| 归档模板<br>`archiveTemplate` | `DELETE /templates/{id}` | 运营 · K · V | 无 | 204 | 不影响历史成图及发布记录。 |
| 查询发布稿<br>`listReleaseDrafts` | `GET /release-drafts` | 登录成员 · 分页 | `style_id?`、`state?`、`draft_no?` | 200 `ReleaseDraftPage` | V1.6 的发布稿由商品、已审核印花和一套模板组成；每个“印花 × 模板”组合独立列出。契约已登记，服务端路由仍待实现。 |
| 读取发布稿<br>`getReleaseDraft` | `GET /release-drafts/{id}` | 登录成员 | 无 | 200 `ReleaseDraft` | 返回内部稿号、商品/印花/模板版本、图片、泰语标题、生产 SKU 和可选店铺矩阵状态；不能用 SKU 代替稿号。契约已登记，服务端路由仍待实现。 |
| 读取泰语标题规则<br>`listTitleRules` | `GET /title-rules` | 登录成员 · 分页 | 无 | 200 `TitleRulePage` | 选择固定规则版本，不调用外部 AI。 |
| 发布泰语词库与模板版本<br>`saveTitleRule` | `POST /title-rules` | 管理员 · K | Body `TitleRuleIn` | 201 `TitleRule` | 同名规则新增版本，保留已生成商品标题。 |

### 3.9 组合与商品生产

以第 4.3 节的两步选择为默认流程。当前工作台实际接口如下，后面的云端批次、发布和独立规则管理接口仍为设计契约，不表示已接入妙手。

- `GET /publication-drafts/shop-catalog?style={款式 UUID}` 需要 listCatalog，返回本组织最新的 ShopCatalog，未配置时 revision 为 0。相同地址的 POST 需要 manageCatalog，接收最多 4 MiB 的完整 ShopCatalog，校验店铺、模板与当前版本后追加新版本，冲突返回 409。刊登模板可共享商品描述和图文排版、类目及属性、规格、图片和尺码图、人民币价格和库存、包装和货到付款。仓库、品牌和样板来源始终按店维护。模板和店铺方案无需填写标题。旧的 title 仅兼容读取，继承项 text 只跟随描述，title 不再生效。新稿独立生成或手填泰语标题，已有稿件不回写。
- 整款配置保存时，过期或停用店铺已有方案可原样保留，不能新增、修改或删除。服务端在解析旧关联与套图编号后逐店核对，不影响保存公共模板或其他店铺方案。不可用店铺仍不能投递。
- 商品资料的 `product_detail` 和刊登模板、店铺方案的描述组支持 `omit_template_images`。默认随稿插入详情图，按 `layout` 中唯一的 `template` 位置展开，无图位的旧富文本在末尾追加。明确关闭时保存 true 和不含模板图位的排版，仍保留公共图片、独立尺码表与本稿图库。开启时仅有尺码表无法通过入箱检查。描述总图数上限 30 张。
- `ShopProduct.scheme` 是同店附加方案 UUID，旧方案不传。组合贴图每次每店选择一个方案，并在子稿 `shop_product.scheme` 中原样传回。服务端按版本、店铺、方案取快照。`inherit` 支持独立的 `title`、`description`，兼容旧 `text`。描述 `layout` 保存有序段落、格式和素材图位，禁止直接存储 HTML。复制仅修改当前编辑状态。
- 店铺类目快照在指定款号时返回 `shopSalesLibraryCategories` 类目提示与 `shopSalesOptions` 同类目候选，按组织、账号、站点、店铺、款号、类目隔离。店铺方案可用 `sales_ref` 指定样板指纹。子稿在 `pending_tk` 和 `miaoshou_metadata` 中按店铺保留 `sales_refs`，预检以完整 `shop_sales` 与当前有效样板比对。多套兼容且无优先项时由操作人选择，禁止跨店借用或凭名称拼接 ID。
- 新增发布稿的可选字段 `shop_product` 保存外部店铺编号、名称、生成组 UUID 和配置版本。服务端按该版本取本店类目、价格、库存、仓库、颜色和尺码。子稿保存为待核对状态，逐店核对后沿用修订接口。预检仅允许绑定店铺，未绑定的历史稿保留原流程。
- `POST /publication-drafts`：confirmSources，正文 PublicationDraftInput（最多 256 KiB）。桌面端合成、上传后提交稿号、款式/模板/印花版本、编号、标题、描述、详情描述及详情素材、尺码表、颜色与图片变换。每稿 1～100 色、最多 300 张；校验审批、面别、资产及规格。成功 200 返回 id；同稿同内容复用，冲突或图片不合格 409。不能用 SKU 代替稿号。
- `publish_copies`（可选）仅在公共详情素材、尺码图达到 2,000,000 字节时提供。键为本款原素材 UUID，值为同组织的已就绪 detail JPEG 副本 UUID（小于 2,000,000 字节、72～150 DPI）。保留原图引用和图文顺序，转存时使用副本，不修改商品库。未传时沿用原图及原有大小校验。
- `GET /publication-drafts`：listCatalog，返回组织内的 PublicationDraft 数组，含商品与模板快照、详情描述、详情素材、尺码表、颜色尺码 SKU 和创建时间。桌面端按完整 SKU 过滤、微调另存和导出；导出资料包包含详情素材和“详情尺码”工作表。 支持 id 单稿、id+revision 历史修订、limit（1～100）和 offset 分页；未指定 limit 兼容旧列表。可选 settings 为本稿类目、属性、包装覆盖，原始 base 不变。
- `POST /publication-drafts/revisions`：confirmSources，提交稿号 id、previous、request_id、title_th、description_th、weight_g、cover 和按生产码索引的 overrides（price 为十进制字符串，stock 为整数，0 不是未填）。初稿版本 1；基线过期、主图或 SKU 不属于该稿、锁定及存在非失败采集记录时 409。相同内容和请求号重试复用，修订以独立 compose 批次追加。列表按原稿号返回最新修订；原始商品资料和生产关联不改。
- 工作台使用 `POST /publication-drafts/collect-jobs`，需 authorizeSubmission 权限。请求为 `{groups: [[CollectDraftTarget]], confirm: true, publish: false}`。按稿件分组，每稿一个版本、每店一条预检目标。最多 100 组、每组最多 100 店、总计最多 1000 个目标。整批占位与审计在同一事务中完成。HTTP 202 返回 `state=queued` 和按组排序的 `job_ids`，收到回执后可以关闭工作台。遇到冲突整批回滚。
- API 进程从已提交的采集箱记录领取整组任务，重新核实提交人权限、预检摘要、图片和店铺设置。每组创建一条商品。只有整组回读核验通过并保存回执，且本次显式选择上架，才会提交一次上架申请。后续按店铺和详情号自动查询发布记录，最多 10 轮，仍不明确时允许手动查询。历史同步记录不进入后台队列。
- 任务中心读取 `GET /collect-box-items`，按 `job_id` 汇总，逐店显示 `shop_name`、`print_code`、`phase`、`image_done`、`image_total`、`reused`、`error_code`、`last_error`、`message` 和上架结果。只在 `published=true` 且 `publish_status=published` 时确认上架。失败后重新预检提交时，可复用相同妙手账号、稿件修订和传输资产在 24 小时内的有效转存回执。领取后中断超过 15 分钟，创建前标记失败，可能已创建则标记待核实，不重发。
- 兼容入口 `POST /publication-drafts/collect-one` 需要 authorizeSubmission 权限。每次请求只处理一份泰国 TK 发布稿。传 `confirm:true`，单店使用 `target`，多店使用 `targets` 数组（二选一）。数组包含 2～100 个同稿同版本、店铺各不相同的预检目标，必填 `draft_id`、`shop_id`、`revision` 和 `expected_digest`。店铺使用工作台 UUID，价格、库存及方案须与预检一致。禁止直接传入商品体或外部图片。
- 服务端逐店核对授权、修订、类目属性、规格、价格、库存、仓库和成品，按组织、稿件和店铺防重。同稿同次勾选的店铺共用一次图片转存和一次创建。多店请求的 `shop_ids` 返回所选店铺 UUID，`id` 为首店工作台回执编号。每家店独立记录回执并共用一个妙手 `detail_id`。另一次提交剩余店铺会新建商品，不改动此前的商品。
- 多店创建按妙手 535697715 的站点资料组装，`itemDetail.editModel=site`，省略单店 `shopId`，通过 `shopIds` 和 `collectBoxDetailShopList` 指明本次勾选范围。单店创建及逐店保存仍使用 `shop` 模式。多店按生产货号对应各店仓库和库存。逐店回读核对本次详情编号、店铺集合、标题和类目，在同一条新商品上按需保存各店差异并再次核验。省略 `publish` 或传 false 时只入箱。开启上架时，工作台须确认全部目标支持 `publish_supported=true`，经用户明确确认后传 `publish:true`。全部店铺核验通过且保存回执后复查授权，以本次详情编号和全部所选店号调用一次妙手 446814595。
- `POST /collect-box-items/confirm-absent` 仅用于操作人已在妙手确认整组没有创建商品的情形。原提交人或管理员须有 `authorizeSubmission` 权限。提交 `draft_id`、`print_code`、`confirmed_absent:true` 及 `versions`（整组回执 UUID 对应各自 `row_version`）。任务中心仅对整组 `can_confirm_absent=true` 的待核实记录提供入口。服务端按任务号或旧请求的事务时间和店铺集合校验，拒绝部分店铺、版本变化、已有详情号或矛盾的详情线索。再调用妙手 446814591 跨状态复查，最多 5 页，每页 500 条。标题或商品编号命中印花编号且店铺重合或不明、查询失败、未查完时均保持锁定。列表未命中不能代替人工核实。
- 复查通过后在同一事务中记录审计并将整组标记为 `failed`，列表显示 `phase=confirmed_absent`。只恢复重新预检资格，不触发创建或上架。再次提交仍需重新选店、预检和确认。旧同步回执仅有图片编号时无法复用，后台任务沿用原有的有效期和资产检查。HTTP 异常也保留经脱敏的业务码和原因，超时或响应矛盾时不自动重发。
- `state=created` 和 `verified=true` 表示已核实入箱。上架单独返回 `publish_status`。仅入箱以核验成功且有详情编号为准，开启上架还需要 `accepted` 或 `published` 才能继续下一条。失败、断线、未知结果或未发起上架时停止，先查回执，不自动重发。已入箱商品不会因上架失败而重复创建。
- `POST /collect-box-items/publish-result` 需要 authorizeSubmission 权限，传系统回执 UUID `id` 和稿件 UUID `draft_id`，从已保存的回执定位店铺与详情。查询妙手 482189163 前五页，每页 20 条，匹配店铺、详情编号和站点。明确成功才设置 `published=true`，处理中保留已受理，失败或取消记录失败。无匹配、同页多条匹配或查询中断时保留原状态，可到妙手核对。查询仅更新回执，不触发创建或发布。
- `POST /publication-drafts/preflight`：confirmSources，targets 为 1～400 个 {draft_id, revision, shop_id}，店号为工作台 UUID。按序返回每个目标、reasons 数组和 `collect_only=true`。客户端确认全部目标通过并支持仅入箱后，按稿件分组调用创建接口，按店铺保留预检结果。检查组织、TH 授权、版本、印花审批、成品与重复记录。不生成任务，不改写原稿。核验通过不代表妙手已创建商品。
- 稿内已核对方案和店铺刊登方案共用服务端规则核验。类目、仓库和品牌资料缓存有效期为 15 分钟，缺失或过期时自动读取妙手，刷新失败时返回 `RULES_UNAVAILABLE`，不接受过期的回退数据。当前店铺的规格样板按原有范围匹配，不跨店借用。
- `findings` 按字段说明拦截原因，包括商品属性及选项（`ATTRIBUTE_INVALID`）、销售规格（`SALES_INVALID`）、发货仓库（`WAREHOUSE_INVALID`）、品牌（`BRAND_INVALID`）和尺码图（`CHART_REQUIRED`）。创建前和图片转存后再次复核。仅排除 `miaoshou_metadata.fetched_at` 和 `dictionary_times` 对摘要的影响，保留稿件版本、店铺版本、价格、库存、映射及其他业务配置的校验。刷新后实际条件不满足时停止，不自动重发创建请求。
- `POST /publications/collect-box`：旧的直传商品体入口固定 403 `PREVIEW_ONLY`，不调用第三方。工作台创建采集箱商品使用 `/publication-drafts/collect-jobs`，以保证逐店预检、资产转存、回读核验和幂等保护。预览中的 `asset:` 标记不是可发送的 URL。
- `PUT /styles/{id}`：带 expected_version_id 时校验当前商品版本，沿用最新登记的 product_materials；素材仍从专用接口更新。
- P09 的 `POST /generations` 还支持算舟 gpt-image-2、gpt-image-2.5-sunburst（1024×1024、1024×1536、1536×1024）。从组织 image_generation 读取 api_key，缺少密钥时拒绝受理。真实请求走 API 进程后台队列，已提交但结果未知的步骤标为 uncertain，不自动重试；只重试 failed。模拟仍由 Worker 消费。
- 生图兼容内联图片及 HTTPS 下载地址。仅按响应给出的同源 /v1/ 查询地址（202 Location 或 status_url）或图片地址发 GET，下载不携带密钥。可恢复的暂时错误按 5、10、20、40、60、60 秒间隔排队，最多自动回查 6 次；双面必须有完整的两面回执才可整组回查。没有地址时不能凭请求号推测接口。
- 详情与历史按步骤区分 checking（回查中）、can_recheck（可手动查）及可选 provider_request_id（对账参考）。仅 succeeded 返回 result。待核对步骤不代表已受理或已扣费；若无活动步骤但仍有 uncertain，页面显示待核对并停止轮询。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 预检组合与数量<br>`previewBatch` | `POST /batches/preview` | 运营 | Body `BatchInput` | 200 `Preview` | 只读计算，不发号、不生成、无费用。按显式 `items` 计算发布稿数和“发布稿 × 店铺”任务数，检验已批准版本、同款模板、规格及店铺权限。 |
| 创建组合生产批次<br>`createBatch` | `POST /batches` | 运营 · K | Body `BatchInput` | 202 `Queued` | 每个 item 生成一份发布稿；按业务键去重。`compose_only` 只生成稿，不创建逐店任务；兼容模式 `compose_and_publish` 全批至少选中一格，前置完成后仅向各行选中店铺提交。 |
| 查询本系统生成商品<br>`listProducts` | `GET /products` | 登录成员 · 分页 | `batch_id?`、`state?`、`sku?` | 200 `ProductPage` | 不是第三方全店在线商品。 |
| 读取商品版本<br>`getProduct` | `GET /products/{id}` | 登录成员 | 无 | 200 `Product` | id 是不可变商品版本主键，而非平台商品 ID。 |
| 微调并重新合成<br>`adjustProduct` | `POST /products/{id}/adjustments` | 运营 · K · V | Body `AdjustIn` | 202 `Queued` | 只在尚未提交时操作。生成新商品版本，保留原图，resource_id 为新版本。不能把已发布商品自动替换重发。 |
| 将完成的发布稿发往指定店铺<br>`publishProduct` | `POST /products/{id}/publish` | 运营 · K · V | Body `ShopTargets` | 202 `Queued` | 面向先合成后发布流程。仅接受 ready 或已冻结的完整发布稿/商品版本，重新验证店铺及历史发布冲突；重复的“发布稿 × 店铺”只保留一条任务。 |
| 按完整 SKU 追溯印花<br>`lookupSku` | `GET /production-skus/lookup` | 登录成员 | `sku` | 200 `SkuTrace` | 精确匹配。URL 查询参数中的加号必须编码为 %2B；按冻结版本找回印花。 |

### 3.10 任务与进度

云端、本地与人工步骤共用任务批次；SSE 只提示变化。

**P03 任务控制：** 批次、步骤按创建时间和 ID 倒序分页，筛选条件变化后从第一页重新查询。取消使用批次的 `row_version`；恢复、重试使用步骤的版本。写请求带 UUID 格式的 `Idempotency-Key` 和带双引号的 `If-Match`，如 `"3"`。同键同意图返回原回执，换内容报 409；缺少版本报 428，过期版本报 412，应刷新快照后重新判断允许操作。

取消仅涉及未开始且无待核对外部动作的工作，不中断在途操作。通用恢复和重试重新检查依赖、运行中的尝试和外部意图，不用于人工审批、提交或对账。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查询任务中心<br>`listBatches` | `GET /batches` | 登录成员 · 分页 | `kind?`、`state?` | 200 `BatchPage` | 默认创建时间倒序。 |
| 读取批次快照<br>`getBatch` | `GET /batches/{id}` | 登录成员 | 无 | 200 `Batch` | 返回步骤和逐店分组计数，明细见子资源和 publications?batch_id。 |
| 查阶段、进度与异常<br>`listSteps` | `GET /batches/{id}/steps` | 登录成员 · 分页 | `state?`、`executor?` | 200 `StepPage` | 一个业务步骤多次尝试仍计一条。 |
| 取消尚未执行的工作<br>`cancelBatch` | `POST /batches/{id}/cancel` | 运营 · K · V | Body `Reason` | 202 `Queued` | 只停止未提交步骤；在途结果继续核对，不撤销外部操作。 |
| 恢复已解除阻塞的步骤<br>`resumeStep` | `POST /steps/{id}/resume` | 运营 · K · V | 无 | 202 `Queued` | 仅在允许动作包含 resume 时使用。不可借此越过人工终审、重复提交或重试发布。 |
| 重试可安全重放的非发布步骤<br>`retryStep` | `POST /steps/{id}/retry` | 运营 · K · V | Body `Reason` | 202 `Queued` | 只接受允许重试的失败步骤；有未决付费或提交动作先核对。 |
| 订阅任务事件<br>`subscribeEvents` | `GET /events` | 登录成员 | 无 | 200 SSE | 按会话权限推送资源变更及待领取通知。支持 Last-Event-ID，断流后仍要查快照。 |

### 3.11 本地执行器

通过已认证设备主动拉取，浏览器、图片与识别能力在本机内置。服务端不执行浏览器操作。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 领取一个本地步骤<br>`claimTask` | `POST /device-tasks/claim` | 执行器 · K | Body `Claim` | 200 `Assignment` 或 204 | 原子核对授权与能力；无可领取任务返回 204。重试相同领取请求不得领取第二条。 |
| 续约及进度回报<br>`renewTask` | `POST /device-tasks/{id}/heartbeat` | 执行器 | Body `Heartbeat` | 200 `LeaseRenewal` | 路径为 step_id，服务端核对设备、代次和租约；过期后停止发起外部动作。 |
| 登记浏览器提交意图<br>`authorizeSubmission` | `POST /device-tasks/{id}/submission-permit` | 执行器 · K | Body `PermitIn` | 201 `Permit` | 只适用于 browser_submit，在点击前取得在线许可。许可只对应一次提交意图，重放许可响应不允许再次点击。 |
| 回传本地执行结果<br>`returnTask` | `POST /device-tasks/{id}/result` | 执行器 | Body `WorkResult` | 200 `Step` | 同次同摘要返回原结果；旧代次不得覆盖新状态。提交结果未知转对账，不签发第二次发布许可。 |

### 3.12 逐店发布

业务记录与尝试分开，一次调用的受理状态与实际可售状态分开。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查逐店发布记录<br>`listPublications` | `GET /publications` | 登录成员 · 分页 | `batch_id?`、`shop_id?`、`product_id?`、`release_draft_id?`、`state?` | 200 `PublicationPage` | 按发布稿/商品版本和店铺查业务结果，不联结重试次数计数。 |
| 取逐店发布详情<br>`getPublication` | `GET /publications/{id}` | 登录成员 | 无 | 200 `Publication` | 只返回已经取得证据的最新阶段。 |
| 查提交历史<br>`listPublicationAttempts` | `GET /publications/{id}/attempts` | 登录成员 · 分页 | 无 | 200 `PublishAttemptPage` | 每条记录对应一次真实发布意图，查询回执不新增提交。 |
| 查具体尝试的回执<br>`listReceipts` | `GET /publication-attempts/{id}/receipts` | 登录成员 · 分页 | 无 | 200 `ReceiptPage` | 按观测时间返回，脱敏敏感信息。 |
| 重新核实状态<br>`reconcilePublication` | `POST /publications/{id}/reconcile` | 运营 · K · V | 无 | 202 `Queued` | 只查原请求及外部商品记录，不执行发布。 |
| 修正单店字段后重试<br>`retryPublication` | `POST /publications/{id}/retry` | 运营 · K · V | Body `RetryIn` | 202 `Queued` | 仅明确失败且允许 retry 时，新建提交尝试。不得替换店铺、印花或冻结版本。 |
| 登记人工兜底的证明<br>`manualEvidence` | `POST /publications/{id}/manual-evidence` | 管理员 · K · V | Body `EvidenceIn` | 202 `Queued` | 只登记证据并发起核对，不替用户再次上架，不直接标记成功。 |

### 3.13 审计与用量

面向管理员的只读排障和调用统计，不是二期计费接口。

| 操作 | 方法和路径 | 权限与约束 | 请求 | 成功 | 业务规则 |
| --- | --- | --- | --- | --- | --- |
| 查脱敏审计事件<br>`listAudit` | `GET /audit-events` | 管理员 · 分页 | `entity_id?`、`request_id?`、`from?`、`to?` | 200 `AuditEventPage` | 拒绝跨组织查询，不返回原始请求、Cookie 或密钥。 |
| 查第三方实际用量<br>`listUsage` | `GET /usage-events` | 管理员 · 分页 | `metric?`、`from?`、`to?` | 200 `UsagePage` | 费用未知时省略金额与币种，不把未知处理成免费。 |

## 4. 完整联调示例：一件服装发往两家店

以下示例共享一套虚拟标识。每次新的写入使用独立防重键。商品库中已有儿童短袖 `DS01`，可选颜色 `black`、尺码 `100`，两家测试店铺已授权并已添加。示例只展示消息内容，不调用第三方服务。

### 4.1 上传一张厂家透明印花

`POST /assets/uploads` 请求：

```json
{
  "kind": "print_art",
  "mime_type": "image/png",
  "size_bytes": 891024,
  "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

服务端返回 `201 UploadTicket`：

```json
{
  "asset_id": "10000000-0000-4000-8000-000000000001",
  "method": "PUT",
  "upload_url": "https://files.example.invalid/put/art-1",
  "headers": {
    "Content-Type": "image/png"
  },
  "expires_at": "2026-12-17T08:05:00Z"
}
```

Web 工作台通过受控上传流程向 `upload_url` 按指定请求头上传原始字节，再对 `POST /assets/{id}/complete` 发起无正文请求；需要读取本机文件时由本地执行器代为完成。核验结果必须为 `ready`。摘要、真实 MIME、文件大小和组织必须一致；仅上架主图及 SKU 图额外校验 S03。后续引用 `asset_id`，不是临时地址或用户本机路径。

完成核验后，桌面端本机识别，再逐张 `POST /sources/upload`。同次选择共用 group_id，返回 item 和 duplicate。自动分类为 print 或 garment，confidence 是规则参考分，不是概率。

```json
{"name":"sample.png","asset_id":"10000000-0000-4000-8000-000000000001","group_id":"10000000-0000-4000-8000-000000000002","auto_category":"print","confidence":82}
```

用户可先向 `POST /sources/classify` 提交 items（id、revision 数组）与 category。人工修改不覆盖原预测，重复上传不撤销修正。冲突返回 409，须重新获取当前版本。确认时另发 `POST /sources/confirm`：

```json
{"items":[{"id":"10000000-0000-4000-8000-000000000003","revision":1}],"face_mode":"front","generate":false}
```

front/back 按张独立处理，pair 仅接受同类两张，按正背顺序配对。服装登记 extract，印花默认 direct，纯印花可选 generate=true 并指定 count 5～10。确认按有序来源、模式、分支和数量去重，只保留意图，后续仍需检查及人工终审。

### 4.2 检查、人工终审和 Excel

读取当前检查策略及该版本的实际检查记录。检查、付费服务、人工决定独立记录，终审按工作台实际权限操作。假设印花版本当前 `row_version=3`：

```http
POST /api/v1/design-versions/10000000-0000-4000-8000-000000000004/reviews HTTP/1.1
Host: api.example.invalid
Authorization: Bearer <access_token>
Content-Type: application/json
Idempotency-Key: 30000000-0000-4000-8000-000000000001
If-Match: "3"

{
  "decision": "approve",
  "book_id": "10000000-0000-4000-8000-000000000005"
}
```

`201` 响应：

```json
{
  "id": "10000000-0000-4000-8000-000000000006",
  "design_version_id": "10000000-0000-4000-8000-000000000004",
  "decision": "approve",
  "print_code": "12588",
  "archive_entry_id": "10000000-0000-4000-8000-000000000007",
  "archive_state": "reserved"
}
```

- **通过：** 审核、专属纯数字印花发号、模板格位预留及归档任务登记在同一个数据库事务完成。`reserved` 说明已预留，实际写表状态从 `GET /archive-entries/{id}` 读取。
- **驳回：** 请求只提交 `decision: "reject"` 和 `reason`，不返回印花编号或档案位置。人工驳回后的修订使用新版本，旧决定不覆盖。
- **失败补写：** 调用工作簿导出接口，复用编号和位置；文件版本处于 `ready` 时才能通过资产下载接口取回。Excel 的 C 列全球商品 ID、D 列纯数字印花编码不能互换。顺时针布局来自工作簿模板。

### 4.3 预检与实际提交

**第一步：选组合、生成独立稿。** 固定一个 `style_version_id`，全选有效组合或只保留指定格。每个选中的 `(design_version_id, template_version_id)` 在 `items` 中明确列一行，引用同一款式的有效规格，禁止补全未选组合。双面成套印花按一个版本计。默认 `mode: "compose_only"`、各行 `shop_ids: []`，先用 `POST /batches/preview` 预检，再用 `POST /batches` 生成稿。未选店时 `publication_count` 与 `shop_variant_count` 均为 0。

**第二步：按稿选店。** 取得每份稿的 `ReleaseDraft.id`、`draft_no`、`product_id` 和 `shop_matrix`。全选、行选、列选和逐格勾选都只作用于可选格；最终按 `(release_draft_id, shop_id)` 去重。对有选择的每一行，用 `getProduct` 核对该稿的当前商品版本与 `row_version`，以独立防重键、`If-Match` 和该行非空 `shop_ids` 调用 `POST /products/{id}/publish`。路径 ID 为商品版本 ID，不是基础商品、稿号或 SKU。空行跳过，整表为空时不得发起发布。

| 架构图示例：固定 T01、已审核 P01 | 发布稿 | 该行店铺 | 逐店任务 |
| --- | --- | --- | ---: |
| 模特展示 | D01 | A、B | 2 |
| 平铺展示 | D02 | B、C | 2 |
| 场景展示 | D03 | A | 1 |

图中代号用于展示，实际传 UUID。第一步 3 份稿，第二步 3 个非空行请求、5 条逐店任务，不是 9 条。按行保存各自的批次回执，不能把多行视为一次原子提交。按 `release_draft_id`、`shop_id` 查询进度、已核实的 `platform_item_url` 和失败原因 `reason`。例如仅 D02/C 明确失败且允许重试时，按该格的发布记录 ID 调用 `retryPublication`，其余四格不重发；未明结果先 `reconcilePublication`。

**兼容示例：先选好目标的联动提交。** 下例仅一份稿选两家店，与上面的 3 稿示例分开。先调用 `POST /batches/preview`，请求与实际提交一致，但首次不带 `preview_hash`。

```json
{
  "preview_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "draft_count": 1,
  "product_count": 1,
  "publication_count": 2,
  "unique_sku_count": 1,
  "shop_variant_count": 2,
  "issues": []
}
```

预检通过后，`POST /batches` 提交冻结的选择和预检摘要：

```json
{
  "mode": "compose_and_publish",
  "items": [
    {
      "design_version_id": "10000000-0000-4000-8000-000000000004",
      "style_version_id": "10000000-0000-4000-8000-000000000008",
      "template_version_id": "10000000-0000-4000-8000-000000000009",
      "title_rule_id": "10000000-0000-4000-8000-000000000010",
      "variant_ids": [
        "10000000-0000-4000-8000-000000000011"
      ],
      "shop_ids": [
        "10000000-0000-4000-8000-000000000012",
        "10000000-0000-4000-8000-000000000013"
      ]
    }
  ],
  "preview_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

`202` 响应：

```json
{
  "batch_id": "10000000-0000-4000-8000-000000000014",
  "state": "created"
}
```

生产步骤完成后返回或可查询每份发布稿的 `ReleaseDraft.id`（关联字段 `release_draft_id`）、内部 `draft_no` 和 `template_version_id`。运营可以在没有店铺选择的 `compose_only` 结果上继续打开发布稿矩阵；`compose_and_publish` 中未选店的行只成稿；全批若没有任何选中的店铺格，服务端返回校验错误而不创建外部发布任务。

预检出现 `issues` 时按 `item_index`（从 0 起）和可选 `shop_id` 定位问题。正式提交重新验证权限、版本和文件，不能直接信任客户端计数。摘要过期或存在不兼容变更返回 409，重新预检。`compose_only` 可在本地成图后微调，再选择发布稿/商品版本发到指定店铺；`compose_and_publish` 仅兼容已明确逐稿店铺的输入，不能默认全投，也不再对已提交的格重复调用 `publishProduct`。

生成服装编码 `DS01+black+100`，与纯数字印花编码 `12588` 组合得到 `DS01+black+100+@12588`。SKU 由 Go 按规范生成，不由客户端手拼提交。查询字符串中的 `+` 应编码为 `%2B`：

```http
GET /api/v1/production-skus/lookup?sku=DS01%2Bblack%2B100%2B%4012588 HTTP/1.1
Host: api.example.invalid
Authorization: Bearer <access_token>
```

```json
{
  "sku": "DS01+black+100+@12588",
  "garment_code": "DS01+black+100",
  "print_code": "12588",
  "design_version_id": "10000000-0000-4000-8000-000000000004",
  "faces": [
    {
      "side": "front",
      "asset_id": "10000000-0000-4000-8000-000000000001"
    }
  ],
  "product_ids": [
    "10000000-0000-4000-8000-000000000015"
  ],
  "source_id": "10000000-0000-4000-8000-000000000003"
}
```

### 4.4 本地合成及进度

本地执行器调用 `POST /device-tasks/claim`，本次仅声明可执行合成：

```json
{
  "available_capabilities": [
    "compose"
  ]
}
```

领取成功示例（只展示一个主图区域的最小任务）：

```json
{
  "step_id": "10000000-0000-4000-8000-000000000019",
  "batch_id": "10000000-0000-4000-8000-000000000014",
  "attempt_id": "10000000-0000-4000-8000-000000000020",
  "generation": 1,
  "lease_token": "EXAMPLE_LEASE_NOT_A_REAL_SECRET",
  "lease_until": "2026-12-17T08:01:30Z",
  "capability": "compose",
  "input": {
    "product_id": "10000000-0000-4000-8000-000000000015",
    "asset_ids": [
      "10000000-0000-4000-8000-000000000001",
      "10000000-0000-4000-8000-000000000021"
    ],
    "template_version_id": "10000000-0000-4000-8000-000000000009",
    "render_slots": [
      {
        "slot_key": "main-1",
        "kind": "main",
        "base_asset_id": "10000000-0000-4000-8000-000000000021",
        "regions": [
          {
            "side": "front",
            "placement": {
              "x": 0.2,
              "y": 0.1,
              "width": 0.5,
              "height": 0.5,
              "rotation_deg": 0
            }
          }
        ]
      }
    ]
  }
}
```

路径 `/device-tasks/{id}` 中的 `id` 始终使用 `step_id`，不是 `attempt_id`。执行期间向 `POST /device-tasks/{id}/heartbeat` 续约：

```json
{
  "attempt_id": "10000000-0000-4000-8000-000000000020",
  "generation": 1,
  "lease_token": "EXAMPLE_LEASE_NOT_A_REAL_SECRET",
  "progress": 50
}
```

使用原始模板文件合成，按 `/assets/uploads` 和 `/assets/{id}/complete` 上传核验。最后向 `POST /device-tasks/{id}/result` 回报：

```json
{
  "attempt_id": "10000000-0000-4000-8000-000000000020",
  "generation": 1,
  "lease_token": "EXAMPLE_LEASE_NOT_A_REAL_SECRET",
  "outcome": "succeeded",
  "output_assets": [
    {
      "asset_id": "10000000-0000-4000-8000-000000000022",
      "output_key": "main-1"
    }
  ]
}
```

实际商品可包含多张主图、各色 SKU 图及详情图。每个输出按任务分配的 `output_key` 回报；位置调整应用于模板可印区域，预览与最终合成使用同一组比例。未取得全部必需成图时，服务端不得进入正式发布。

### 4.5 逐店状态、核实及修正

`GET /publications?batch_id=10000000-0000-4000-8000-000000000014` 返回：

```json
{
  "items": [
    {
      "id": "10000000-0000-4000-8000-000000000016",
      "release_draft_id": "10000000-0000-4000-8000-000000000025",
      "batch_id": "10000000-0000-4000-8000-000000000014",
      "product_id": "10000000-0000-4000-8000-000000000015",
      "shop_id": "10000000-0000-4000-8000-000000000012",
      "step_id": "10000000-0000-4000-8000-000000000023",
      "state": "published",
      "attempt_count": 1,
      "platform_item_id": "TH-EXAMPLE-001",
      "platform_item_url": "https://shop.example.invalid/item/TH-EXAMPLE-001",
      "allowed_actions": [],
      "row_version": 5
    },
    {
      "id": "10000000-0000-4000-8000-000000000017",
      "release_draft_id": "10000000-0000-4000-8000-000000000025",
      "batch_id": "10000000-0000-4000-8000-000000000014",
      "product_id": "10000000-0000-4000-8000-000000000015",
      "shop_id": "10000000-0000-4000-8000-000000000013",
      "step_id": "10000000-0000-4000-8000-000000000024",
      "state": "uncertain",
      "attempt_count": 1,
      "allowed_actions": [
        "reconcile"
      ],
      "row_version": 4
    }
  ]
}
```

甲店 `published`；乙店 `uncertain`。只能调用乙店记录的 `POST /publications/{id}/reconcile`，原样保留甲店成功记录。若查询结果为已受理，继续跟踪原任务；若明确失败、`allowed_actions` 包含 `retry`，读取最新版本再调用 `POST /publications/{id}/retry`：

```json
{
  "reason": "纠正店铺侧类目",
  "corrections": {
    "category_id": "TH-EXAMPLE-002"
  }
}
```

新尝试沿用乙店原发布 ID，使用新防重键和乙店最新版本。此时仍是 2 条发布记录，提交尝试可达 3 次。若需换款、换图或修改生产 SKU，先创建新商品版本，不允许通过单店重试篡改冻结资料。

## 5. 业务规则和状态迁移

### 5.1 可观察的状态

| 对象 | 正常路径或完整枚举 | 异常处理 |
| --- | --- | --- |
| 素材 | `pending → ready` | `rejected` 不能投入生产，`retired` 不再用于新业务 |
| 印花版本 | `draft → ready → in_review → approved` | `rejected` 后修订，`retired` 保留历史。审核仅决定当前版本 |
| 生成任务 | `queued → running → completed` | `partial / failed / uncertain / cancelled`。以成套数量判断，另外返回 `approved_count` |
| 检查 | `pending / running / skipped / clear / flagged / error` | 跳过、未命中、命中风险和执行失败不能合并成布尔值 |
| 归档条目与文件 | 条目 `reserved / written / failed`；文件 `building / ready / failed` | 归档失败保留编号与预留格位，原可下载版本不变 |
| 展示商品 | `draft → rendering → ready → frozen` | `retired` 不再用于新发布，原版本仍可追溯 |
| 批次 | `created → running → succeeded` | `partial_failed / failed / cancelled`。存在未决步骤时不能当成整批成功 |
| 任务步骤 | `blocked → queued → running → succeeded` | `waiting_device / waiting_human / waiting_external / uncertain / failed / cancelled` |
| 发布及尝试 | `queued → submitting → accepted → reviewing → published` | `failed / uncertain / cancelled`。外部可直接返回最终状态，不伪造中间事件 |

`Counts` 中 `total = succeeded + failed + pending + uncertain + cancelled`。`pending` 包括等待设备、人工、外部结果、执行中及平台审核中的记录。步骤数、发布记录数和提交次数分别统计；当前角色和状态共同决定 `allowed_actions`，服务端在执行前再次验证。

### 5.2 一期补充规则

| 补充 | 契约处理 |
| --- | --- |
| S01 店铺库 | `shop-options` 是妙手候选，`shops` 是系统内已选店铺。跨平台和站点按真实授权区分，店名不是键。移除后普通同步不自动恢复，显式重加复用身份。历史记录保留 |
| S02 检查 | `check_enabled` 是印花检查选择，`ip_enabled` 是第三方配置。两字段分开，返回真实检查结果；开关默认值、具体豁免范围不在契约里擅自推定。关闭检查不自动生成通过记录 |
| S03 上架图 | 主图及 SKU 图必须 1000 × 1000 像素，双轴 72～150 DPI（含端点），单张严格小于 2M。实际字节阈值取 `max_image_bytes`，等于上限不通过。详情图和生产透明印花不套用此规则 |
| S04 SKU | 每个图案对应专属数字文本，保留前导零。完整编码保留三个半角 `+`、一个 `@` 和颜色大小写，不加平台、店铺或模板后缀 |
| S05 工作簿 | `ordered_slots` 按实际模板的配置次序写入。A、B 同为图片列，按格位区分，C 是外部 ID，D 是印花号，E 为位置宽度。截图不能推导格位顺序、固定长度或通用印刷尺寸 |

## 6. 设备执行与 SSE

### 6.1 本地执行协议

| 能力 | 本地输入与回报 | 限制 |
| --- | --- | --- |
| `browser_read` | 已授权来源地址及任务标识；上传采集图并回报资产 ID | 只读受支持页面。登录失效、验证或权限不足时请求人工处理 |
| `extract` | 来源文件及目标印面；回报透明图、side 和参考位置 | 不跨候选补齐缺面，文件核验后才可进入下一步 |
| `recognize_text` | 印花、印面与策略；按面回传必要文字证据 | 服务端按策略匹配词库。未识别成功不能写成无风险 |
| `compose` | 底图、模板、颜色、正背区域和变换；回传每个输出资产 | 客户端不上传本地路径，不采用压缩后的界面截图作为生产原图 |
| `browser_submit` | 店铺绑定、已核实商品、指定业务表单值及载荷摘要 | 必须先在线取得本次许可。只允许本机内置流程；没有许可不得进行外部写操作 |

**租约规则：**

1. `POST /devices/current/heartbeat` 表示设备在线，不代表任务执行权。`claim` 原子选择一项已就绪任务，返回 204 时等待设备通知或退避后再拉取。
2. 服务端核对设备、成员、组织、店铺、能力、任务代次和租约摘要。到期时间由服务器决定；建议在剩余有效期过半前续约，不把示例中的秒数当成固定服务保证。
3. 会产生外部副作用的浏览器任务先调用 `submission-permit`，传入当前租约、`publication_id`、`shop_id` 和 `payload_hash`。服务端登记提交意图并返回 `call_id`；许可超时不点击。许可响应重放不等于授权再次点击。
4. 断线或退出时，未产生外部影响的步骤可由服务端回收。已发生或可能发生提交的步骤先对账。人工登录后通过允许的恢复动作继续，不重新无条件发布。
5. `result` 回报由服务端计算业务摘要。已接受的相同尝试和相同结果可返回原结果；冲突摘要报 409，过期新结果报 410。迟到证据单独核实，不能覆盖新代次。

同一尝试更换幂等键不得再申请提交许可。服务端核验设备店铺绑定、店铺授权、冻结商品和载荷摘要，并在同一事务登记调用与发布尝试。浏览器报提交成功只记录发布受理（`accepted`），步骤进入 `waiting_external`。租约到期时，普通本地步骤可回到 `waiting_device`；已取得许可且未回报的步骤进入 `uncertain`，不得自动重新提交。

### 6.2 SSE 事件

桌面主进程携带访问令牌建立 `GET /events`，请求 `Accept: text/event-stream`。事件流按组织、成员和设备授权过滤。示例：

```text
id: evt-15
event: batch.changed
data: {"batch_id":"10000000-0000-4000-8000-000000000014","row_version":5}

```

| 事件 | data 字段 | 收到后 |
| --- | --- | --- |
| `batch.changed` | `batch_id, row_version` | 取批次快照，必要时刷新步骤列表 |
| `step.changed` | `batch_id, step_id, state, row_version` | 刷新对应步骤与可用操作 |
| `device-task.available` | `capability` | 仅通知可领取，不包含租约或浏览器命令 |
| `publication.changed` | `batch_id, publication_id, row_version` | 获取逐店详情与回执 |
| `archive.ready` | `book_id, export_id, revision` | 刷新归档信息，需要时单独申请短期下载 |
| `snapshot.required` | `reason` | 事件历史不足，重新读取当前查看的批次、店铺与设备任务 |

按事件 ID 去重；同一资源只接纳更新的 `row_version`。断线重连时传最近处理的 `Last-Event-ID`，重新获取关注资源的快照，不从事件次数推算进度。SSE 失败不重做业务任务，允许低频查询降级。

P03 按页重新验证会话并过滤待领取通知。历史无法重放时流内发送空 `id:` 和 `snapshot.required`，客户端须清除旧游标并补查快照。格式非法的事件 ID 在建流前拒绝。归档事件由后续归档模块产生。

## 7. 内部边界与外部适配

### 7.1 本地执行器 IPC 建议

这部分是桌面内部调用，不作为额外 HTTP 路径暴露。主进程校验调用窗口和输入类型，Preload 只暴露具名能力。

| 桥接操作示意 | 输入与返回 | 约束 |
| --- | --- | --- |
| `desktop.selectAssets` | 文件用途 → 本地临时句柄、预览标识 | 主进程保管真实磁盘路径，界面不具备任意读写能力 |
| `desktop.importAssets` | 已选句柄 → 核验后的资产标识 | 主进程申请上传、执行器读文件，不向界面暴露密钥 |
| `desktop.previewPlacement` | 模板槽、印面、比例与微调 → 预览结果 | 和正式合成使用同一套坐标定义 |
| `desktop.openAuthorizedBrowser` | 本机已绑定的店铺标识 → 状态 | 仅打开授权会话，不能接受任意脚本、CDP 地址或可执行路径 |
| `desktop.downloadArchive` | 文件版本 → 本地保存结果 | 使用系统保存对话框，临时地址不记录到日志 |
| `desktop.onProgress` | 订阅授权任务 → 脱敏事件 | 主进程转发，页面销毁时解除订阅，不终止后台任务 |

### 7.2 妙手、选品和二创适配器

以下编号用于在此前核对的[妙手开放平台文档](https://s.apifox.cn/fd54e57e-9b98-4c34-bada-306221c39e68)中定位，不是本项目的路由。第三方密钥、签名、分页限制、状态映射及重试由 Go 适配器处理。按实际账号授权选择平台，不能把选品平台当成销售平台。

| 自有业务入口 | 上游参考 | 数据边界 |
| --- | --- | --- |
| 授权候选与店铺同步 | 获取店铺数据列表 446814596 | 保留外部店铺 ID、平台、站点、授权状态；不推导远端店铺增删权限 |
| 同行链接 | 采集、列表、详情 446814581～446814583 | 采集箱是输入渠道，不是线上店铺商品列表 |
| 趋势采集 | 独立第三方趋势数据源 | 保留来源、规则、时间与原图。不能用普通链接取图冒充热门或新品发现 |
| 上架图片空间 | URL 上传 519663381 | 仅签发对应上架成图的短期读取地址，不对外提供透明生产图 |
| TikTok 创建、发布、记录 | 535697715、446814595、482189163 | 分别保留采集箱标识、逐店提交标识和实际回执 |
| Shopee 创建、发布、记录 | 516157440、480434555、511672303 | 全球商品与站点发布结果区分保存，不由全球 ID 推断某店已可售 |
| 印花二创与专业检查 | 以实际选择和授权的服务为准 | 生成、检查分别登记外部操作标识，付费超时先核对；专业服务未启用时不调用 |

上游返回的字段没有明确对应时保留脱敏证据和待核实状态。不能把妙手受理标记为平台已上架。全店存量商品管理、独立改价改库存、订单履约、二期注册支付不在本期接口集合内。

#### 泰国 TikTok 商品发布字典

工作台通过 `GET /api/v1/miaoshou/` 下的只读接口访问妙手，需 `listCatalog`。仅支持 TH，店铺参数使用当前组织已启用、已授权的妙手外部编号，不能传本地 UUID。多店铺按数字去重、排序。字典查询不执行采集箱创建、认领或上架。

| 路径 | 参数 | 妙手文档编号 / 数据 |
| --- | --- | --- |
| category-tree | site | 446814588 / cateTree |
| category-metadata | site、cid，选填 shop_ids | 446814589 / categoryMetadata。商品库省略店铺，读取站点的通用销售属性、商品属性及类目规则；发布稿按目标店铺另行查询和校验。显式传空列表无效，站点快照不能替代店铺核验。 |
| tk/warehouses | shop_ids | 446814590 / shopWarehouseList |
| tk/brands | shop_id、可选 brand_name 和 next_page_token | 497001483 / brandList，仅授权通过的品牌供选择 |
| tk/manufacturers | shop_id | 449869292 / manufacturerList |
| tk/responsible-persons | shop_id | 449869293 / responsiblePersonList |
| tk/price-templates | 可选 name、site、site_type、page_no、page_size（上限 20） | 482189164 / priceTemplateList |
| tk/site-defaults | 无业务参数 | 482189165 / 站点费用映射 |

默认返回妙手 data，来源及时间见 X-Miaoshou-Dictionary-Source 和 X-Miaoshou-Dictionary-Fetched-At。桌面端传 snapshot=1，返回 {data, source, fetched_at}。live 表示本次拉取已写入 Redis，cache 表示复用 15 分钟内快照，fallback 表示远端暂不可用、仅供查看，禁止当作已刷新资料保存。refresh=1 强制刷新。妙手明确拒绝和业务失败不使用历史结果。无可用快照时返回错误。

快照按组织、集成、接口及规范化查询分开，沿用 Redis AOF；普通快照保存 30 天，搜索及后续页保存 24 小时。用户选择另存于 PostgreSQL 商品版本 attributes.miaoshou、attributes.miaoshou_metadata、logistics.tk_warehouses，不随快照过期清除。定价模板为参考，配送只使用创建接口支持的 default，不推定支持其他物流渠道。

发布稿取实际颜色、尺码和生产 SKU，按官方属性值编号升序组装分号包围的 skuMap 键；逐店限定品牌、制造商、责任人和仓库库存。字典核对时间超过一天需重新核对。缺少可用标准规格 ID 时不伪造或猜测，需核对妙手自定义值规则。

### 7.3 写入和数据归属

| 操作 | 应在一次数据库事务中保证 | 事务外动作 |
| --- | --- | --- |
| 终审通过 | `reviews`、`print_codes`、`archive_entries`、后续步骤及 `outbox_events` | 写工作簿、上传、核验并发布新版本 |
| 组合提交 | `batches`、请求摘要、选择快照与初始步骤 | 批量合成、存储文件、按业务键分片展开 |
| 领取任务 | `steps` 代次、`step_attempts` 执行主体及租约 | 浏览器、图片处理、用户操作 |
| 逐店提交 | `publications`、`publication_attempts`、`external_calls` 记录意图 | 在一个通道执行外部提交，随后追加 `publication_receipts` |
| 结果回报 | 核验尝试、结束步骤、保存产物引用、登记下游事件 | Asynq 投递和 SSE 通知。通知丢失可从主库重建 |

## 8. 联调与契约验收

| 测试场景 | 应观察的结果 |
| --- | --- |
| 不同组织访问同一文件、印花或店铺标识 | 拒绝访问，不泄露目标组织及其文件链接 |
| 同一写入键相同内容重发、相同键变更内容 | 前者复用原业务结果；后者 409。不会多发号、多生成或多发布 |
| 双面只返回 4 对完整候选及 2 张孤立正面 | 只计 4 套，显示 partial；不跨款拼图，不把采纳数量当生成总数 |
| 两名运营同时终审同一版、写表失败后补写 | 只有一次最终决定、一个编号和一个位置；导出失败不导致重新审批发号 |
| 主图尺寸不符、DPI 上下边界、字节数等于限制 | 1000 × 1000 且 72 或 150 DPI 可接受；等于体积上限仍拒绝。生产图单独验证 |
| 旧版资料并发更新 | 缺少 If-Match 为 428，旧版本为 412；已冻结商品仍可追溯 |
| 按 SKU 反查、不同模板发往两店 | 编码完整保留，同一生产 SKU 可关联多条展示和发布记录 |
| 本地失联、旧代次回传、SSE 断流 | 旧代次不能推进；重连补查。云端可独立处理已满足前置条件的步骤 |
| 两店一成一败，或已提交但响应超时 | 只对明确失败店铺开放 retry，未知状态只做核实；不得自动切换通道重发 |
| 店铺移除后重新同步、重加 | 普通同步不自动恢复，显式重加复用原标识，既有回执仍可查 |

**交付和版本规则：** 配套 JSON 以 [OpenAPI 3.0.3](https://spec.openapis.org/oas/v3.0.3.html) 描述路径、参数、模型、响应和示例。导入时先使用模拟环境；不把真实生产凭据填入共享示例。破坏性变更需要新的主版本或兼容窗口，同步检查 TypeScript 客户端和 Go 请求校验。以上是建议验证用例，不代表已实施或联调，也不增列合同交付物。

### 泰国 TK 提交前检查增量

#### 一份发布稿投递多家店铺

- 刊登配置中的 `template` 为本款可选默认套图，未设置时在组合贴图里选择。按店铺生成时可临时统一换套图，不写回店铺或公共模板。发布稿使用本次实际套图和图位，投递按同款、类目、颜色尺码和尺码图核验。
- 相同印花、商品版本、类目、本次实际套图、颜色尺码集合与尺码图合并生成一稿。首选方案提供描述与图文布局，标题和图片只生成一次。创建稿件时 `shop_product.targets` 保留默认方案键，第一项对应来源方案，不能重复选同一家店。旧稿和旧队列不批量改写。
- 商品库复制和组合贴图使用同款类目资料、店铺规格样板和仓库字典筛选。未匹配样板表示当前不能自动投递，不等同于平台永久禁止经营。发布稿选店按行选择店铺、按列选择发布稿。同店多方案无默认值时需指定方案。
- `POST /publication-drafts/preflight` 的每个目标及 `POST /publication-drafts/collect-one` 的 `target` 或 `targets` 中各项可携带相同的 `delivery`。其中 `catalog_revision` 为当前款式刊登配置版本，`scheme` 为目标方案编号，`dictionary_shops` 为字典快照外部店号范围，`sales_ref` 可指定该店样板。外层 shop_id 仍使用内部店铺 UUID。无 delivery 的历史请求使用稿内保存的选项与当前有效资料核验。
- 发布稿编辑框按 `shop_product.targets` 的顺序展示关联店铺，使用外部店号和方案号精确匹配本款方案。切换查看不更改投递选择。关联店铺以外的店仍可在投递时按原有规则选用兼容方案。
- `POST /publication-drafts/revisions` 可提交 `shop_edits`，只保存本稿在原关联方案上的调整。键沿用 `targets` 中的完整字符串，值可包含本店的属性选项、仓库、品牌、样板、货到付款、默认库存、重量、长宽高和按生产码索引的 `overrides`。独立文案同时提交 `title_th` 和 `description_th`。图片、类目与颜色尺码范围全稿共用，店铺方案和公共模板均不回写。
- 同店另选其他方案时不沿用上述改动。投递时优先采用本次选店填入的价格库存，其次采用本稿对应店铺的 SKU 调整，再采用本店默认值。多店共用一个采集箱详情编号，若需独立文案，仅在确认本次详情、勾选范围与初始标题后保存差异，逐店回读通过才允许上架。
- 服务端从本组织稿件与当前配置重建每店的属性、SKU 键、品牌、仓库、包裹、货源价、售价与库存。矩阵例外只影响所在格。店铺无泰铢售价时，新稿继承商品快照的泰铢价。版本或映射失效返回 DELIVERY_INVALID 或 RULES_STALE，需重新检测。预检摘要绑定单店配置。每个目标独立保存回执，已成功、处理中或待核实的格子不能重复提交。默认只创建采集箱商品。

- 店铺同步候选保留 parent_shop_id 字符串及 is_cb/is_cnsc 可空标记。店铺主键和外部店号不得混用。
- GET /creative-prompts 返回组织共享的 cutout_prompt、variation_prompt、title_prompt 和只读 default_title_prompt。PUT 保存前三项，每项 1～6000 字符，旧客户端省略 title_prompt 时保留原设置。
- POST /ai/general/chat 的 listing 包含 style_version_id、version_id，可选 category_name、attributes（name 和 values）、colors、sizes、description 和 reference。服务端核实组织、款式和审核信息后，使用组织提示词和可选的 image_data_url 生成三条泰语候选。客户端校验每条正文 25～245 字符，加空格及编号后不超过 255 字符。同批按印花和刊登资料复用结果。未生成标题时允许 title_th 为空字符串保存和修订，投店前必须补齐。
- POST /publication-drafts/revisions 支持 settings、images、picture_layout、sku_covers、chart_cover。images 保留初稿图位顺序、颜色和来源，单图重贴使用绑定稿号及图位的上传请求。服务端核对本稿原图、历史修订或重贴记录，不接收稿外图片。版本冲突返回 409，重新读取后处理。
- 初稿与修订可带 picture_order。sku 是本稿 colors 的零基排列，移动整个颜色选项及同色图片。inserts 按描述中 asset 图位排序，旧稿按 product_detail.asset_ids 排序。detail 仅用于初稿非尺码详情图，编辑后由 picture_layout.detail 接管。每组非空时须完整无重复，空对象恢复默认顺序。每稿独立保存，主图与轮播图仅手动排序，文字、尺码表与 SKU 组合键不随打乱变化。
- 泰国站商品资料在 logistics 中保留人民币货源价 originPrice、参考货源价 originPriceTHB。人民币款用 priceTHB 指定泰铢税前售价，原 price 仍为人民币参考。历史泰铢款沿用原 price，priceCNY 仅供参考。刊登方案 pricing 组中的 priceTHB、costTHB 留空时，生成新稿沿用商品资料，不改历史稿。
- 人民币稿预检与入箱按本店目标 price_thb、SKU 修订 price_thb、稿件快照 priceTHB 的顺序取值，均为正数且最多两位小数。最终泰铢金额写入 price 和 priceIncludeVat，货源价 originPrice 始终用人民币。本店 price_thb 与旧 price、cny_thb_rate 互斥。只有未设置直接泰铢价的历史人民币稿兼容旧客户端汇率。改价后重新预检。
- picture_layout.main、detail 按展示顺序引用本稿成品资产，允许跨用途复用，区域内去重。首张主图等于 cover，主图 1～9 张，详情图最多 30 张。尺码表独立。主图和同色选色图必须为 1000×1000，GET /publication-drafts 返回 square_details 标明符合尺寸的详情图。带布局的修订以 sku_covers 为准，允许暂存缺图，预检会阻止缺少选色图或详情图的稿件提交。旧稿不带布局时仍按原图位读取。
- 组合贴图确认的双面款沿用生产组合编号 `print_code`。桌面端按两面的 `quality.paired_from_version_id` 和 `paired_from_print_code` 识别生产配对，不将它作为独立素材列入印花中心、AI 裂变或新建组合。原稿微调可单独读取所引用的生产版本。新稿的实贴图在 `images[].transform.paired_print_codes` 中保存正面 `front`、背面 `back` 两个原编号字符串，供检索、预览与资料包追溯。原生双面、单面和没有快照的历史稿沿用原有格式。
- POST /publication-drafts/preflight 每格可带 price（十进制文本）、stock（含零）、expected_digest。服务端按组织店铺、配置快照、稿件版本与例外重算 digest；不一致返回 STALE_DIGEST。摘要不替代授权。未调用妙手写入接口。
