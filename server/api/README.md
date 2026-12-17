# HTTP 契约

业务路由统一使用 `/api/v1`。以 [OpenAPI 设计稿](../../docs/tapams.openapi.json) 为唯一契约来源，详见[接口设计](../../docs/泰国服装POD系统-接口设计文档.md)。不要手工维护第二份副本。

服务运行探针不属于业务契约。当前仅注册 `GET /healthz` 与 `GET /readyz`，未实现的业务路径明确返回 404。
