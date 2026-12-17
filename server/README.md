# TAPAMS 后端

Go 模块 `tapams/server`，按模块化单体组织，API、Worker 和数据库迁移各有独立入口。数据库迁移版本 11 已建立 49 张表。业务接口、对象存储接入和妙手授权尚未实现。浏览器自动化只在 [desktop](../desktop/) 执行。

## 数据库基线

第 1 版创建 `app` 模式，第 2 至 10 版依次建表，第 11 版增加索引、行级隔离、授权和冻结保护。除 `organizations` 和 `users` 外，访问组织表前必须在同一个 pgx 事务内执行 `SELECT set_config('app.org_id', $1, true)`，组织 ID 来自服务端已核验的身份。无上下文时不返回业务行。更新时按旧版本匹配并显式递增 `row_version`、更新 `updated_at`。

[数据库验证脚本](tests/schema.sql) 仅在已迁移的隔离库用可切换角色的管理员通过 psql 执行，测试事务末尾回滚。实际环境使用新增编号迁移，不改写已部署脚本。

## 日常开发

本机只编写代码。日常部署从项目根目录运行 `.\docker\deploy.ps1`，由笔记本服务器构建并运行服务。访问 [局域网就绪检查](http://192.168.110.86:18080/readyz)，详见[部署说明](../docker/README.md)。以下旧版开发编排仅供参考，不在本机启动，也不要用它操作服务器上正在运行的 `tapams-stack`。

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
| `cmd/worker` | Asynq 独立消费者，仅监听 `tapams` 队列的 `system:probe` 探测任务 |
| `cmd/migrate` | 独立 Goose 迁移，仅读取 `DATABASE_URL`，不随 API 实例并发执行 |
| `internal/httpapi` | 路由、错误响应、请求追踪、探针与单元测试 |
| `internal/platform` | pgx 连接池与 Redis 客户端生命周期、依赖健康检查 |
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

Go 程序直接读取进程环境，只有 Compose 自动解析 `.env`。后续模块参见[技术栈](../docs/泰国服装POD系统-技术栈与架构设计.md)和[数据库设计](../docs/泰国服装POD系统-数据库设计文档.md)。
