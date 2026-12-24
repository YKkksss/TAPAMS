# TAPAMS 后端

Go 模块 `tapams/server`，按模块化单体组织，API、Worker 和数据库迁移各有独立入口。数据库迁移至版本 19 后，`app` 模式共 54 张表。P01 服务公共基础已经实现；P02 已接入 S3 兼容私有存储、预签名上传/下载和服务端文件完整性核验。P03 已实现异步任务、设备协议和事件流。妙手业务调用尚未实现，浏览器自动化只在 [desktop](../desktop/) 执行。

## 数据库基线

第 1 版创建 `app` 模式，第 2 至 10 版依次建表，第 11 版增加索引、行级隔离、授权和冻结保护。除 `organizations` 和 `users` 外，访问组织表前必须在同一个 pgx 事务内执行 `SELECT set_config('app.org_id', $1, true)`，组织 ID 来自服务端已核验的身份。无上下文时不返回业务行。更新时按旧版本匹配并显式递增 `row_version`、更新 `updated_at`。

[数据库验证脚本](tests/schema.sql) 仅在已迁移的隔离库用可切换角色的管理员通过 psql 执行，测试事务末尾回滚。实际环境使用新增编号迁移，不改写已部署脚本。

## 日常开发

本机只编写代码。日常部署从项目根目录运行 `./docker/deploy.ps1`，由数据服务器构建并运行服务。访问 [服务器就绪检查](http://191.40.41.139:18080/readyz)，详见[部署说明](../docker/README.md)。以下旧版开发编排仅供参考，不在本机启动，也不要用它操作服务器上正在运行的 `tapams-stack`。

## 旧版独立开发环境（停用）

在本目录打开 PowerShell，使用 Docker Desktop 的 Linux 容器模式和 Docker Compose v2。无需在宿主机安装 Go。首次拉取镜像及下载 Go 模块需要网络。

本工作区已生成被忽略的 `.env`。全新环境请按 [.env.example](.env.example) 配置，`POSTGRES_PASSWORD` 使用随机十六进制值。不要把实际凭据提交到 Git。已有数据库卷的密码不会随环境文件自动改变。

```powershell
docker compose up -d
docker compose ps -a
Invoke-RestMethod http://127.0.0.1:8080/healthz
Invoke-RestMethod http://127.0.0.1:8080/readyz
```

- `build` 编译完成、`migrate` 成功执行后均应以 0 退出。`postgres`、`redis`、`api` 和 `worker` 持续运行。
- `GET /healthz` 是进程存活检查；`GET /readyz` 校验 PostgreSQL 的 app 模式和 Redis，成功返回 200，依赖异常返回 503。不代表 Worker 一定在线，队列另有集成测试。
- 默认只发布本机 `127.0.0.1:8080`，端口冲突可调整 `API_PORT`。数据库和 Redis 不映射宿主机端口。Compose 只用于本地开发，不用于生产。

查看日志、停止和重新编译（保留数据卷）：

```powershell
docker compose logs --tail 50 api worker migrate
docker compose down
docker compose up -d
```

## 目录与职责

| 路径 | 职责 |
| --- | --- |
| `cmd/api` | Gin HTTP 服务、信号处理与优雅关闭 |
| `cmd/worker` | 消费 `tapams` 队列的 `system:probe` 和 `tapams:outbox`，定期扫描漏投和过期租约 |
| `cmd/migrate` | 独立 Goose 迁移，仅读取 `DATABASE_URL`，不随 API 实例并发执行 |
| `internal/httpapi` | 路由、错误响应、请求追踪、探针与单元测试 |
| `internal/identity` | 账号密码、访问和刷新令牌、设备心跳、分页查询及组织事务上下文 |
| `internal/platform` | pgx 连接池与 Redis 客户端生命周期、依赖健康检查 |
| `internal/storage` | S3 兼容对象存储；雨云第二代对象存储、MinIO、腾讯云 COS、阿里云 OSS 均通过端点、凭据、桶和签名有效期配置切换 |
| `internal/assets` | 文件元数据、幂等上传、对象核验、图片尺寸读取和按权限签发下载地址 |
| `db/migrations` | 嵌入迁移程序的 SQL，首版仅创建 app 模式 |
| `db/queries`、`internal/db` | sqlc 查询源及其生成代码；不要手改生成文件 |
| `api` | [接口契约入口](api/README.md)，保留 docs 下的唯一 OpenAPI 文件 |
| `tests` | 需显式开启的真实 Worker 消费测试 |
| `deploy` | 独立发布镜像构建文件；本地 Compose 直接复用 Go 工具链缓存 |

## 开发验证

```powershell
docker compose run --rm --no-deps sqlc generate
docker compose run --rm --no-deps go test ./...
docker compose run --rm --no-deps go vet ./...
docker compose run --rm --no-deps -e TAPAMS_TEST_WORKER=1 go test -count=1 ./tests
```

最后一项要求本地服务正在运行。它只投递一条无业务副作用的探测任务，核对 Redis 和数据库连接，不触发第三方调用。修改表结构时新增编号迁移、更新查询、运行 sqlc 并重新构建，不能改写已应用的迁移。

## 独立镜像与环境变量

```powershell
docker build -f deploy/Dockerfile -t tapams-server:dev .
```

镜像默认执行 `/bin/api`。在受控网络中先运行一次 `/bin/migrate`，再分别运行 `/bin/api`、`/bin/worker`。镜像以非特权用户运行，不包含本地环境文件。生产使用独立的迁移和运行账号、受保护的凭据、TLS 及受限网络。

| 程序环境变量 | 用途 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接串，三个程序必需 |
| `REDIS_URL` | API 和 Worker 使用的 Redis 连接串，开发 Compose 已注入 |
| `HTTP_ADDR` | API 监听地址，独立运行默认 `127.0.0.1:8080`，容器内配置为 `:8080` |
| `WORKER_CONCURRENCY` | Worker 并发数，默认 4，允许 1～128 |
| `TAPAMS_AUTH_KEY` | 32 字节随机身份签名密钥，仅用于本地 Compose 或受保护的部署环境 |
| `TAPAMS_AUTH_KEY_FILE` | 身份签名密钥文件路径，设置后优先于 `TAPAMS_AUTH_KEY` |
| `OBJECT_STORAGE_ENDPOINT` | API 访问对象存储的 S3 API 端点，例如雨云 `https://cn-nb2.rains3.com` |
| `OBJECT_STORAGE_PUBLIC_ENDPOINT` | S3 SDK 用于签名的 BaseEndpoint；雨云应填 API 端点，关闭 path-style 后会自动生成桶访问域名 |
| `OBJECT_STORAGE_REGION` | S3 区域；雨云浙江宁波第二代使用 `cn-nb2` |
| `OBJECT_STORAGE_BUCKET` | 私有业务桶名称 |
| `OBJECT_STORAGE_ACCESS_KEY` / `OBJECT_STORAGE_SECRET_KEY` | 服务端对象存储凭据，不下发桌面端 |
| `OBJECT_STORAGE_FORCE_PATH_STYLE` | 雨云桶访问域名使用虚拟主机风格，设为 `false`；本地 MinIO 才通常设为 `true` |
| `OBJECT_STORAGE_AUTO_CREATE_BUCKET` | 雨云桶已预创建，生产设为 `false`；本地联调才可设为 `true` |
| `OBJECT_STORAGE_UPLOAD_TTL` / `OBJECT_STORAGE_DOWNLOAD_TTL` | 上传和下载签名地址有效期，例如 `15m`、`10m` |

P02 的上传流程是：API 创建 `pending` 文件元数据并签发一次性 PUT 地址，桌面端直传对象，随后调用完成接口；服务端从对象存储读取并核对大小、SHA-256、真实 MIME 和图片尺寸，成功后才变为 `ready`。只有 `ready` 文件可以申请下载地址。数据库只保存桶名、对象键和元数据，切换 COS/OSS 时保持数据库字段和 HTTP 契约不变，先迁移对象再切换配置。

### P02 隔离端到端测试

`internal/httpapi/assets_e2e_test.go` 覆盖真实 PostgreSQL、S3 兼容对象存储和 API 路由的完整文件链路，并验证：

- 申请上传、对象直传、完成核验、查询和下载；
- 下载签名过期后被对象存储拒绝，重新申请后恢复；
- 其他组织不能查询或申请下载当前组织的资产；
- 上传中断后使用同一 `Idempotency-Key` 复用资产并重新获取 PUT 地址。

该测试默认跳过，必须在独立测试库和独立对象桶中显式设置 `P02_E2E=1`。`P02_E2E_DATABASE_URL` 使用 API 运行账号，`P02_E2E_SEED_DATABASE_URL` 仅用于创建和清理脱敏测试组织，不能指向生产库或共享业务库。还需要设置 `TAPAMS_AUTH_KEY` 及 `OBJECT_STORAGE_*` 配置，并确保 `OBJECT_STORAGE_PUBLIC_ENDPOINT` 可从运行测试的环境访问。准备好隔离环境后，在 `server` 目录执行：

```powershell
$env:P02_E2E = "1"
$env:P02_E2E_DATABASE_URL = "<隔离 API 数据库连接串>"
$env:P02_E2E_SEED_DATABASE_URL = "<隔离迁移数据库连接串>"
go test -count=1 ./internal/httpapi -run TestAssetsPostgresAPIEndToEnd
```

测试会将签名有效期临时缩短为上传 30 秒、下载 1 秒，仅清理自身创建的组织、资产和对象。未准备独立环境前，不要用共享 `tapams-stack` 执行该测试。

## 一期工作台账号模式

部署前应用迁移 00020，并同步更新桌面端。生产入口不再接受工作站签名和旧登录码，不需登记公钥。登录前仅开放注册、密码登录、刷新和健康探针。正式使用必须通过 HTTPS；局域网明文网关仅用于合成测试账号。自助注册不证明甲方身份，不应直接向公网开放内部测试环境。

P07 本地选品另需迁移 00021 与同版桌面。新增 /api/v1/sources 下的入池、列表、详情、改类与确认接口。确认只登记意图，不派发下游任务。已使用独立库验证全新安装和 v20 升级；已有人工修正或确认记录时禁止回退。

## P03 异步任务与设备协议

**本地执行器：** `POST /api/v1/device-tasks/claim` 原子领取可执行步骤，`POST /api/v1/device-tasks/{id}/heartbeat` 校验设备、代次和租约摘要后续期，`POST /api/v1/device-tasks/{id}/result` 在同一组织事务内核对结果并完成步骤。领取请求使用 `Idempotency-Key`，租约只保存 SHA-256 摘要，不在数据库保存明文令牌。

**任务中心：** 在 `/api/v1` 下，`GET /batches`、`GET /batches/{id}` 和 `GET /batches/{id}/steps` 返回当前组织的批次、分组计数与步骤。运营通过 `POST /batches/{id}/cancel`、`POST /steps/{id}/resume`、`POST /steps/{id}/retry` 操作，必须带幂等键与版本。仅取消未执行项，不能通过通用重试重新发布。

**提交与事件：** `POST /api/v1/device-tasks/{id}/submission-permit` 仅适用于已绑定店铺的 `browser_submit`。同一次尝试换键也不再发放许可；提交受理不等于已发布，发证后失联必须先核对。`GET /api/v1/events` 支持按授权补发事件和心跳，断线按 `Last-Event-ID` 重连并重新查快照。

**Worker：** 迁移 00013～00019 提供设备租约、许可、任务事件、控制命令回执和 Outbox。消费者在同一事务中核对消息和步骤版本、更新状态并确认消费。已投递但超过 5 分钟仍未确认的消息可补投。本地步骤发送可领取通知，云端步骤只执行已注册的事务处理器；缺少处理器时显式失败。后续业务模块须单独实现外部调用和核对，不在消费事务内请求第三方。

**隔离回归：** 仅在服务器独立测试环境设置以下变量后，在 Go 测试容器内执行 `go test -count=2 -p 1 ./...`。不得指向共享数据库或队列。未显式开启的集成测试会跳过。

| 变量 | 用途 |
| --- | --- |
| `P03_E2E=1`、`P03_E2E_DATABASE_URL`、`P03_E2E_SEED_DATABASE_URL` | 启用任务、许可和事件测试，分别使用 API 运行身份与隔离造数身份 |
| `QUEUE_E2E=1`、`QUEUE_E2E_DATABASE_URL`、`QUEUE_E2E_SEED_DATABASE_URL`、`REDIS_URL` | 启用投递、消费及租约恢复测试，使用同一隔离库的 Worker 身份、造数身份与专用 Redis |
| `P03_E2E_GATEWAY` | 可选，指向隔离 Nginx 入口，验证超过普通 HTTP 写超时后的 SSE 推送 |

腾讯云 COS 的桶规划、权限、生命周期、环境变量和迁移前置项见[腾讯云 COS 对象存储配置文档](../docs/泰国服装POD系统-腾讯云COS对象存储配置文档.md)。文档中的 COS 凭据均为占位符，生产密钥不得写入仓库、镜像或桌面端。

## P01 登录流程

注册 `POST /api/v1/accounts`、登录 `POST /api/v1/sessions` 接收账号、密码、安装 UUID 与版本，成功即签发会话。自迁移 00022 起，新账号自动加入本部署的公司工作空间，不能自行指定组织。同公司账号共享业务数据，各自保留凭据、设备与会话；注册入口只应对可信公司成员开放。多套旧账号空间须先核实归属，迁移不会自动合并。访问令牌有效期最长 15 分钟，刷新期限 7 天。使用 `Authorization: Bearer <access_token>` 请求业务接口。工作台默认在本机加密保存刷新凭据，重启时在线刷新，不延长原有 7 天期限。主动退出清除凭据并执行 `DELETE /api/v1/sessions/current`。

身份签名密钥必须是 64 位十六进制字符串，使用随机数生成。访问令牌只返回给桌面主进程，不写入日志。刷新会轮换刷新令牌，退出会撤销当前会话。组织上下文在事务内设置，接口不会信任请求体中的组织 ID。

设备心跳支持 Idempotency-Key。相同键和相同内容返回相同结果，相同键提交不同内容返回冲突。设备、授权、审计和用量列表只返回当前组织的数据，密钥、Cookie、本机路径和调试地址不会返回。

Go 程序直接读取进程环境，只有 Compose 自动解析 `.env`。后续模块参见[技术栈](../docs/泰国服装POD系统-技术栈与架构设计.md)和[数据库设计](../docs/泰国服装POD系统-数据库设计文档.md)。
