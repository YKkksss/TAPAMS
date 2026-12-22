# 第三方 API 配置与凭据管理

## 1. 使用方式

工作台「设置 → 第三方 API 配置」提供组织共享配置入口。用户只填写供应商要求的用户名、密码、API Key 或 AppKey/AppSecret；请求地址、认证拼接、请求头和具体接口路径由服务端适配器负责，前端不暴露底层实现。

当前预置服务：

| 服务 | 前端填写项 | 服务端认证/地址 | 当前状态 |
| --- | --- | --- | --- |
| EchoTik 选品数据 | 用户名、密码 | Basic Authentication；基址 `https://open.echotik.live/api/v3` | 已按官方文档登记配置方式 |
| 第三方 AI 生图 | API Key | 由实际供应商适配器提供 | 等供应商资料 |
| 第三方 IP 侵权检测 | API Key | 由实际供应商适配器提供 | 等供应商资料 |
| 妙手 ERP | AppKey、AppSecret | 由妙手适配器负责签名和请求地址 | 沿用妙手授权资料 |

EchoTik 官方认证文档说明：API 使用 Basic Authentication，平台领取 username/password 后，将 `username:password` 做 Base64 编码，放入 `Authorization: Basic <encoded>` 请求头。具体业务接口在基址后拼接官方路径，例如商品趋势接口为 `/echotik/product/trend`；正式调用前仍需以甲方账户权限、额度和官方返回样例联调。

## 2. 凭据安全

- 凭据按公司工作空间共享，同一组织的成员使用同一份服务配置。
- 数据库只保存服务端 AES-256-GCM 密文和不可逆指纹，不保存明文密码或 API Key。
- `TAPAMS_CREDENTIAL_KEY` 只放服务器环境变量或受保护的部署密钥文件，不能提交 Git、写入前端或写日志。
- 前端读取接口只返回服务名称、配置状态、认证方式和脱敏值，例如 `sku-1......asd`；永远不返回明文。
- 更新配置时只提交用户新填写的字段；留空字段保持原值，避免前端因脱敏展示而覆盖旧密钥。
- 只有具备 `saveIntegrationSettings` 权限的账号可以新增、更新或清除配置；普通成员只读取脱敏状态并使用已配置服务。
- 服务器更换或数据库恢复时必须同时恢复 `TAPAMS_CREDENTIAL_KEY`，否则历史密文无法解密。

## 3. 接口约定

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/v1/integrations/config` | 返回所有预置服务的脱敏配置状态 |
| PUT | `/api/v1/integrations/config/{provider}` | 增量保存指定服务凭据 |
| DELETE | `/api/v1/integrations/config/{provider}` | 清除指定服务的组织共享凭据 |

所有接口都要求登录 Bearer Token。密钥只在 HTTPS/TLS 连接中传输；日志、审计事件和任务结果中只记录 provider，不记录字段值。

## 4. 供应商接入边界

配置入口完成后，不代表第三方业务已经联通。每个供应商还需要独立适配器，负责请求地址、认证、超时、限流、错误分类、额度记录和重试策略。供应商未提供官方地址、字段或测试额度前，不在代码中猜测真实接口，也不使用收费调用做连通性测试。

