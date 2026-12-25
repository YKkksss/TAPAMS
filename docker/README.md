# TAPAMS 局域网联调

本机只开发代码，Docker 构建和服务运行统一在 `root@191.40.41.139`。服务器部署目录为 `/opt/tapams`，其中 `docker/` 存放编排与独立密钥，`server/` 存放构建所需源码，`data/` 存放持久化数据。项目名为 `tapams-stack`。原 `server/compose.yaml` 开发环境已停用。

## 启动与验证

在本机项目根目录使用 PowerShell 7.4+、OpenSSH 和 tar.exe。首次部署已完成。以后修改后端或编排配置后执行：

```powershell
.\docker\deploy.ps1
Invoke-RestMethod http://191.40.41.139:18080/healthz -NoProxy
Invoke-RestMethod http://191.40.41.139:18080/readyz -NoProxy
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
| nginx | HTTP 反向代理、限流、健康检查和 SSE 路由 | 191.40.41.139:18080 |
| 雨云 S3 | 生产私有对象存储，长期素材桶承载图片和 Excel 文件 | `https://cn-nb2.rains3.com` |
| minio | 仅本地历史联调用 S3 兼容存储 | `--profile local-minio` |

三个 Go 进程共用 [后端镜像](../server/deploy/Dockerfile)，更新代码或迁移后重新执行带 `--build` 的启动命令。数据库和 Redis 仅加入内部数据网络。API 和 Worker 另加入应用网络，以便后续调用妙手等外部服务。Electron、浏览器和本地合图不进容器。

[数据库初始化脚本](postgres/01-roles.sql) 仅在空卷首次启动时创建独立的迁移、API 和 Worker 账号。现有迁移仅创建 `app` 模式；后续需按业务迁移分别授予表、序列权限。已有数据库卷的密码不会随 `.env` 自动变更，轮换时要同步修改数据库角色。

[Nginx 配置](nginx/nginx.conf) 保留 `/api/v1/` 前缀，联调默认每 IP 每秒 30 次请求、允许突发 60 次，请求体上限 8 MiB。该限制不是主图和 SKU 的文件验收标准。`/api/v1/events` 已关闭代理缓冲；目前后端尚未实现 SSE，接入时还要调整 [API 的 30 秒写超时](../server/cmd/api/main.go) 并验证心跳与重连。

## 妙手密钥首次填写

在本机 PowerShell 中执行以下命令，按提示依次输入 AppKey 和 AppSecret，每项按一次回车。输入时不显示字符，不要将密钥写入命令、聊天、代码或本机配置。

```powershell
ssh -t root@191.40.41.139 "bash /opt/tapams/docker/miaoshou-secrets.sh --fill"
```

[初始化脚本](miaoshou-secrets.sh) 在服务器上依赖 `flock` 和 `setfacl`。部署时执行 `--init`，仅补齐缺失文件并设置权限，不覆盖已有内容。`--fill` 仅在两份文件均为空时允许填写。若提示已有内容，先核实是否已填写或上次写入中断，不要删除文件重试。

服务器的 `docker/secrets/miaoshou_app_key` 和 `docker/secrets/miaoshou_app_secret` 是受权限保护的明文文件，部署账号可读写。Compose 仅向 Worker 只读挂载，`MIAOSHOU_APP_KEY_FILE` 和 `MIAOSHOU_APP_SECRET_FILE` 只保存容器内的文件路径。公共采集箱回收使用设置中按组织加密保存的妙手凭据，由 API 服务直接签名调用；写入密钥文件本身不代表业务组织已完成鉴权配置。

## 雨云对象存储

生产使用雨云第二代浙江宁波 S3 兼容对象存储。长期业务素材桶通过 `COS_ASSETS_*` 配置，签名下载 URL 直接返回桶访问域名；临时文件桶通过 `COS_TEMP_*` 保存，后续按任务类型路由。两个桶都保持私有，不把 AccessKey/SecretKey 下发桌面端。

服务端统一使用 `OBJECT_STORAGE_*` 内部变量映射到长期素材桶；`OBJECT_STORAGE_FORCE_PATH_STYLE=false`，以支持雨云桶访问域名。MinIO 仅保留在 `local-minio` profile 中供隔离联调，不再作为生产依赖。

```powershell
ssh root@191.40.41.139 'docker compose -f /opt/tapams/docker/compose.yaml --profile local-minio up -d minio'
ssh root@191.40.41.139 'curl -fsSI http://127.0.0.1:19000/minio/health/ready'
```

预期 HTTP 200。仅启用 S3 接口，管理控制台关闭。API 首次启动会按 `OBJECT_STORAGE_AUTO_CREATE_BUCKET` 创建私有桶；生产应预创建私有桶、使用最小权限服务账号并将该选项关闭，不把管理密钥交给桌面端。文件上传、完成核验、查询和下载签名接口见 [后端说明](../server/README.md) 及唯一 OpenAPI 契约。

迁移到其他 S3 兼容服务时，先执行对象迁移和摘要抽样校验，再替换 `COS_ASSETS_*` 配置。保留数据库中的 `object_key`，并同步更新 `assets.bucket` 为实际长期素材桶名；不要在业务代码中写入云厂商 SDK。

## 日常管理

```powershell
ssh root@191.40.41.139 'docker compose -f /opt/tapams/docker/compose.yaml ps -a'
ssh root@191.40.41.139 'docker compose -f /opt/tapams/docker/compose.yaml logs --tail 50 migrate api worker nginx'
```

远端 `.env` 中 `HTTP_BIND` 指定局域网 IP，`PGDATA_SOURCE`、`REDIS_SOURCE`、`OBJECTS_SOURCE` 指向 `../data/` 下的独立目录。不要删除或覆盖这些目录。服务器已有其他服务使用 5432 和 6379，不能把它们当作 TAPAMS 的数据库或队列。

**对外部署前：** 仅用于可信局域网 HTTP 联调，不开放公网。上线还需配置域名与 HTTPS、服务间加密、受控密钥、认证授权、数据库与对象存储异机备份及恢复演练、容量和队列告警。可淘汰缓存应与任务队列隔离。服务自动重启和数据卷不能替代高可用与备份。
