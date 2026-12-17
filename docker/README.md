# TAPAMS 局域网联调

本机只开发代码，Docker 构建和服务运行统一在 `yks@192.168.110.86`。服务器工作目录为 `/home/yks/workspace/projects/tapams`，其中 `docker/` 存放编排与独立密钥，`server/` 存放构建所需源码，`data/` 存放持久化数据。项目名为 `tapams-stack`。原 `server/compose.yaml` 开发环境已停用。

## 启动与验证

在本机项目根目录使用 PowerShell 7.4+、OpenSSH 和 tar.exe。首次部署已完成。以后修改后端或编排配置后执行：

```powershell
.\docker\deploy.ps1
Invoke-RestMethod http://192.168.110.86:18080/healthz -NoProxy
Invoke-RestMethod http://192.168.110.86:18080/readyz -NoProxy
```

[部署脚本](deploy.ps1) 只同步指定的构建和部署文件，然后远程构建、迁移并检查服务。不会上传本机 `.env`，也不会自动删除远端多余文件；本机删除或改名源码后需核对服务器中的旧文件。只在首次创建空环境时执行 `.\docker\init-env.ps1 -Remote`，前提是远端已存在仅本账户可访问的 `docker/` 目录。不要分享 `.env`、完整的 Compose 展开结果或容器环境变量。

正常结果：`migrate` 退出码为 0，其余五个服务保持运行；两个探针分别返回 `ok` 和 `ready`。后者经 Nginx 检查 API、数据库模式和 Redis，不代表 Worker、文件上传或业务流程已经就绪。根路径不是网页，返回 404 属正常情况。

## 服务分工

| 服务 | 用途 | 对宿主机开放 |
| --- | --- | --- |
| postgres | PostgreSQL 17，业务数据、文件索引与任务记录的持久化基础 | 无 |
| redis | Redis 7，Asynq 队列，开启 AOF，每秒同步，不淘汰队列键 | 无 |
| migrate | 数据库就绪后执行 Goose 迁移，成功后才启动 API 和 Worker | 无 |
| api | Go/Gin 接口与探针，容器内监听 8080 | 无 |
| worker | Asynq 消费者，当前仅支持探测任务；并发数默认 4，可设为 1 至 128 | 无 |
| nginx | HTTP 反向代理、限流、健康检查和 SSE 路由 | 192.168.110.86:18080 |
| minio | 可选，供后续图片和 Excel 文件的 S3 兼容存储联调使用 | 127.0.0.1:19000 |

三个 Go 进程共用 [后端镜像](../server/deploy/Dockerfile)，更新代码或迁移后重新执行带 `--build` 的启动命令。数据库和 Redis 仅加入内部数据网络。API 和 Worker 另加入应用网络，以便后续调用妙手等外部服务。Electron、浏览器和本地合图不进容器。

[数据库初始化脚本](postgres/01-roles.sql) 仅在空卷首次启动时创建独立的迁移、API 和 Worker 账号。现有迁移仅创建 `app` 模式；后续需按业务迁移分别授予表、序列权限。已有数据库卷的密码不会随 `.env` 自动变更，轮换时要同步修改数据库角色。

[Nginx 配置](nginx/nginx.conf) 保留 `/api/v1/` 前缀，联调默认每 IP 每秒 30 次请求、允许突发 60 次，请求体上限 8 MiB。该限制不是主图和 SKU 的文件验收标准。`/api/v1/events` 已关闭代理缓冲；目前后端尚未实现 SSE，接入时还要调整 [API 的 30 秒写超时](../server/cmd/api/main.go) 并验证心跳与重连。

## 可选对象存储

本机通过 SSH 按需启用，存储端口仅监听服务器回环地址。服务器上 `data/objects` 已预留给容器用户 65532。

```powershell
ssh yks@192.168.110.86 'docker compose -f /home/yks/workspace/projects/tapams/docker/compose.yaml --profile storage up -d minio'
ssh yks@192.168.110.86 'curl -fsSI http://127.0.0.1:19000/minio/health/ready'
```

预期 HTTP 200。仅启用本机 S3 接口，管理控制台关闭。此时还没有业务桶、上传策略或 Go 存储适配器。接入时应创建私有桶和最小权限服务账号，不把管理密钥交给桌面端。生成预签名地址时应使用客户端可访问的地址，不能直接使用容器名。

## 日常管理

```powershell
ssh yks@192.168.110.86 'docker compose -f /home/yks/workspace/projects/tapams/docker/compose.yaml ps -a'
ssh yks@192.168.110.86 'docker compose -f /home/yks/workspace/projects/tapams/docker/compose.yaml logs --tail 50 migrate api worker nginx'
```

远端 `.env` 中 `HTTP_BIND` 指定局域网 IP，`PGDATA_SOURCE`、`REDIS_SOURCE`、`OBJECTS_SOURCE` 指向 `../data/` 下的独立目录。不要删除或覆盖这些目录。服务器已有其他服务使用 5432 和 6379，不能把它们当作 TAPAMS 的数据库或队列。

**对外部署前：** 仅用于可信局域网 HTTP 联调，不开放公网。上线还需配置域名与 HTTPS、服务间加密、受控密钥、认证授权、数据库与对象存储异机备份及恢复演练、容量和队列告警。可淘汰缓存应与任务队列隔离。服务自动重启和数据卷不能替代高可用与备份。
