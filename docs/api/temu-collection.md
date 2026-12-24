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

## 浏览器只读回收

桌面端在已登录妙手页面上下文调用：

- `POST /open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_list`
- `POST /open/v1/product/common_collect_box/common_collect_box/get_common_collect_box_detail`

浏览器上下文自动携带 Cookie；TAPAMS 不读取、持久化或输出 Cookie。当前实现仅查询 `noClaimed` 列表和详情，不调用 `446814584` 删除接口，也不调用认领、编辑、发布接口。
