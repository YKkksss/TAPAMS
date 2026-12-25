# Temu 妙手采集接口

本接口只记录 TAPAMS 自己的采集状态和商品数据。它不认领、删除、编辑或发布妙手数据。

## 批次

- `POST /api/v1/temu/runs`：登记批次。请求字段：`browser_key`、`keyword`、`region`、`target_count`，默认目标数量由桌面端设为 5。
- `GET /api/v1/temu/runs/:id`：查询批次状态。
- `PATCH /api/v1/temu/runs/:id`：更新状态和计数。状态包括 `queued`、`page_ready`、`submitted_to_plugin`、`plugin_acknowledged`、`waiting_collection_box`、`collection_box_matched`、`fetching_detail`、`downloading_images`、`succeeded`、`partial_failed`、`failed`、`paused`、`collection_box_timeout`、`detail_failed`、`image_failed`、`cancelled`。

## 商品

- `POST /api/v1/temu/items`：写入规范化商品记录。按组织和 `source_item_id` 幂等，重复商品更新可变字段但不会重复创建记录。
- `GET /api/v1/temu/items?limit=40&offset=0`：按最近采集时间分页读取。
- `GET /api/v1/temu/items/:id`：读取单条商品详情。

## 官方 API 只读回收

`POST /api/v1/temu/recover` 由服务端使用组织内加密保存的妙手 AppKey/AppSecret 签名调用官方接口，桌面端无需打开妙手 ERP 页面。请求示例：

```json
{"keyword":"短袖","region":"全球","target_count":5}
```

服务端只查询 `noClaimed` 列表，再逐条调用详情接口，按 `source_item_id` 跳过已成功记录，失败记录允许重试，达到 `target_count` 个新增成功记录或没有更多数据时结束；图片下载到 TAPAMS 对象存储后才计入新增成功。响应包含 `total_scanned`、`new_count`、`skipped_count` 和 `failed_count`。

妙手官方接口：

- `POST /open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_list`
- `POST /open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_detail`

此流程不调用删除、认领、编辑或发布接口。独立 Chrome 仅用于登录 Temu 和运行妙手采集插件。
