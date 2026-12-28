# 泰国服装 POD 系统：数据库设计文档

## 印花部位（00038）

`app.print_regions` 以 `(org_id, face_id)` 为主键和外键，印面归属的版本由 `app.design_faces.design_version_id` 确定。存储十种标准部位 `part`、可空关联组 `link_group`、参考图千分位印花框及衣服框等 `position`、并发版本 `row_version` 与更新时间。组索引和行级隔离按组织生效。旧正背面分别补为前胸大图、后背大图，保留已有有效部位。旧裂变仅在来源组、批次、组次齐全时还原关联。解除关联后以空组为准。印花版本、编号、审核、生产组合和发布稿快照均不回写。

**采集箱可选上架（复用迁移 00030、00031）**

`app.collect_box_items` 继续按组织、发布稿和店铺防重。请求快照仅在用户开启上架时记录 `publish=true`。先提交已核实入箱的详情号与响应快照，再发起上架。入箱状态仍为 `created`，快照中的 `publish_shop_id` 限定外部店号，`publish_status` 单独记录上架进度。提交中、已受理和待核实允许按原状态条件合并更新，保留图片回执并递增行版本。上架结果查询只认本店和该详情的发布记录。历史数据不回填，不新增字段或授权。

**P09/P12 实施补充（迁移 00023，无新增表）：** 创作任务用 batches.selection.model 分流，steps 记录排队、结果或待核对状态。组合稿用同一 UUID 关联 compose 批次与 products，批次 selection 存提交快照，draft 步骤 input/result 存基础资料与 SKU 快照。product_images 关联私有资产、模板图位、变换与校验结果。production_skus 按组织、规格和印花编号复用，product_skus 关联各稿。独立稿不是已发布商品；发布回执属于 P13。

**印花编号规则（迁移 00024）：** 生产印花编码为六位纯数字，首号为 `100001`，每个组织按发号顺序递增 1。历史 `print_codes` 已按 `issued_at、created_at、id` 的稳定顺序重排，审核重试和重新导出沿用原编号。

**设计基线：** 一期采用 PostgreSQL 作为业务主库，Go API 和 Go Worker 通过 pgx、sqlc 访问，Goose 管理迁移。TypeScript Web 工作台只通过业务接口读取和提交记录；需要本机浏览器或目录能力时由受控本地执行器领取任务，不持有数据库凭据。浏览器自动化完全留在用户电脑。

**账号模式（迁移 00020）：** `app.account_credentials` 以小写用户名为主键，保存 bcrypt 密码摘要和唯一的组织、成员组合，不存明文。强制行级安全，按事务内完整账号查询，仅 API 可插入和查询，Worker 不可读。迁移 00022 将唯一的 company_workspace 作为自助注册目标。无旧密码账号时建立公司，有且仅有一个旧账号组织时沿用，多个组织则中止待人工核实。成员、凭据、会话独立，业务记录以组织共享，组织间仍强制隔离。审计 actor_id 取自有效会话；操作记录通过成员关联显示名。

**适用范围：** 这是供研发建模、编写迁移和测试用的设计稿，实际表结构以[已部署迁移](../server/db/migrations/)为准。依据[项目需求文档](./泰国服装POD自动化商品生产与多店铺上架系统-项目需求文档.md)及其 S01～S05、[技术栈与架构设计](./泰国服装POD系统-技术栈与架构设计.md)和[一期详细需求拆解与开发评估](./泰国服装POD系统-一期详细需求拆解与开发评估.md)。字段、状态和技术约束属于实现建议，不增加合同验收项。

| 查阅目的 | 位置 |
| --- | --- |
| 先看业务对象怎样关联、如何隔离数据 | 第 1～3 节 |
| 查字段、类型、外键、唯一性与状态 | 第 4～11 节数据字典 |
| 编写 Go 业务事务、设备领取、回执核对 | 第 12～13 节 |
| 编写 sqlc 查询、配置索引和权限 | 第 14～15 节 |
| 迁移旧项目、备份恢复、验收和扩容 | 第 16～18 节 |

## 1. 设计目标与存储边界

系统必须能回答三类问题：工厂拿到 SKU 应使用哪套图、运营审核过的印花写到了哪一版 Excel、某份发布稿在某家店究竟提交了几次。V1.6 要求明确区分商品、发布稿和上架任务，以下标识互不替代：

| 标识 | 示例 | 一条记录的含义 |
| --- | --- | --- |
| 印花编码 | `12588` | 对应组织内的专属图案及可追溯的生产版本，不等于全球商品 ID |
| 生产 SKU | `DS01+black+100+@12588` | 指定款式、颜色、尺码和印花的生产规格，不含店铺或展示模板 |
| 发布稿 | `D01`（模板 T1 + 印花 12588） | 一个商品基础资料、一个已审核印花和一套模板的固定组合；同一生产 SKU 可对应多个发布稿 |
| 上架任务与发布记录 | 发布稿 D01 → 甲店、乙店 | 一条任务只表示一个发布稿投往一家店。不同店的发布各有结果，失败重试属于原发布记录的新尝试 |

**[系统模块架构图 V1.6](./系统模块架构图.png) 的计数示例：** 固定商品 T01、已审核印花 P01，勾选模特、平铺、场景三套模板，分别生成 D01、D02、D03。此时 3 份稿、0 条逐店记录。假定只有黑色 100 码，三稿可共用 1 个生产 SKU，分别建立 3 条商品版本与 SKU 关联。再选择 D01→A/B、D02→B/C、D03→A，仅创建 5 条逐店记录。若每格均提交过一次，仅 D02/C 明确失败并重试一次，仍为 5 条记录，共 6 次提交尝试；未勾选的 4 格从未提交。T01、P01、D01 等为演示代号，实际业务使用主键，生产印花编码仍为纯数字文本。

| 存储位置 | 应保存 | 不作为其职责 |
| --- | --- | --- |
| PostgreSQL | 组织、业务规则、素材索引、冻结版本、任务与尝试、外部操作及回执、审计 | 不保存大图二进制、完整 Excel、明文第三方密钥或浏览器会话 |
| Redis / Asynq | 可重投的队列消息、短期缓存、限流计数与进度通知 | 不作为发号、任务完成、调用次数或发布成功的唯一凭证 |
| S3 兼容私有对象存储 | 原图、透明印花、模板、上架图、Excel 模板及每次归档产物 | 不把临时签名 URL 当成持久文件标识 |
| 桌面本地 | 浏览器配置和登录状态、授权目录、处理中间文件、可重建缓存 | 不直连主库和 Redis，不用桌面 JSON 覆盖服务端业务事实 |

## 2. 核心关系图

图中省略公共组织外键、部分配置及审计关系。`一对多` 包含子表暂时为空的情形；实际约束以数据字典为准。

### 2.1 从来源、印花到生产和归档

```mermaid
erDiagram
    source_items ||--o{ source_images : contains
    source_items ||--o{ source_intents : confirms
    source_items ||--o{ designs : originates
    designs ||--|{ design_versions : versions
    design_versions ||--o{ design_faces : faces
    design_versions ||--o{ generation_jobs : input
    generation_jobs ||--o{ generation_results : candidates
    design_versions ||--o| generation_results : output
    design_versions ||--o{ inspections : checked
    design_versions ||--o{ reviews : reviewed
    reviews ||--o| print_codes : approves
    design_versions ||--o| print_codes : identifies
    print_codes ||--o{ archive_entries : assigned
    archive_books ||--o{ archive_entries : reserves
    archive_books ||--o{ archive_exports : exports
    styles ||--o{ style_versions : versions
    styles ||--o{ variants : sizes_colors
    styles ||--o{ template_sets : owns
    template_sets ||--o{ template_versions : versions
    template_versions ||--o{ template_slots : layout
    variants ||--o{ production_skus : combines
    print_codes ||--o{ production_skus : identifies
    style_versions ||--o{ release_drafts : based_on
    template_versions ||--o{ release_drafts : uses
    print_codes ||--o{ release_drafts : printed_on
    release_drafts ||--o{ products : renders
    template_versions ||--o{ products : renders
    print_codes ||--o{ products : printed_on
    products ||--o{ product_images : images
    products ||--o{ product_skus : includes
    production_skus ||--o{ product_skus : reused
```

### 2.2 从任务、店铺到逐次提交

```mermaid
erDiagram
    integrations ||--o{ shops : provides
    devices ||--o{ device_shops : can_run
    shops ||--o{ device_shops : allows
    batches ||--o{ steps : splits
    steps ||--o{ step_attempts : executes
    devices o|--o{ step_attempts : leases
    batches ||--o{ publications : targets
    release_drafts ||--o{ publications : targets_shops
    products ||--o{ publications : published_as
    shops ||--o{ publications : receives
    publications ||--o{ publication_attempts : submits
    step_attempts ||--o{ external_calls : records
    external_calls ||--o| publication_attempts : tracks
    publication_attempts ||--o{ publication_receipts : receives
    steps ||--o{ outbox_events : dispatches
```

一个批次可以只做采集、生成或归档，未必有发布记录。一条发布记录指定一个发布稿（及其生成的商品版本）和目标店；一次发布尝试保留当次提交快照及独立回执。后台查询回执不计作又一次发布。

## 3. 全库规范与字典读法

### 3.1 字段和约束

- 采用单库共享表，业务表放在 `app` 模式中，表和列均用小写下划线。除下述两个全局表外，每张表默认含 `org_id uuid NOT NULL REFERENCES app.organizations(id)`。
- **公共列不在后文重复：** 每张表都有 `id uuid PRIMARY KEY`，由 Go 生成；`created_at timestamptz NOT NULL DEFAULT now()`。可变表再加 `updated_at timestamptz NOT NULL DEFAULT now()` 和 `row_version bigint NOT NULL DEFAULT 1`。修改时显式更新时间并递增版本，交互式修改按旧版本条件更新，零行则重新读取。
- `organizations`、`users` 是全局表。其他表额外声明 `UNIQUE (org_id, id)`。字典的 `x_id→表名` 表示 UUID 外键，实际使用 `(org_id, x_id) REFERENCES app.目标表(org_id, id)`；指向全局表只引用其 `id`。外键删除默认 `RESTRICT`。
- 字典内未加 `?` 的字段均非空。`?` 表示可空，如 `asset_id→assets?`。`U(a,b)` 简写为组织内唯一 `UNIQUE (org_id,a,b)`；全局唯一会单独注明。`只追加` 表不覆盖业务记录，纠错通过新记录或新版本完成。
- `state text`、`kind text` 等有限取值执行 `CHECK` 约束；状态迁移由 Go 在事务中按原状态更新。跨表条件通过组合外键、锁定写入或约束触发器保证，不在普通 `CHECK` 中查询另一张表。
- 代码、SKU、全球商品 ID、外部店铺号、平台任务号都使用 `text`，对外也按字符串序列化，不依赖 JavaScript 大整数精度。业务编码不自动改写大小写，不把前导零转成数值。
- 时间戳统一用 `timestamptz`，连接采用 UTC，定时采集保存业务时区名称；泰国当地日界可用 `Asia/Bangkok` 换算。金额用 `numeric(18,4)` 和三字母币种，重量按克、长度按毫米、体积按字节，禁止以浮点数结算。
- `jsonb` 只承载因平台变化的扩展属性、不可变操作快照或结构化证据，必须有结构版本和服务端校验。关联键、状态、金额、编码、时间和常用查询条件使用普通列。不得靠解析一大块 JSON 维持核心关系。

### 3.2 跨域一致性

拥有相同组织还不足以保证同款、同店、同批次。字典中需要同父对象的行优先用带父键的组合外键，例如设备门店绑定不能指向另一组织；发布步骤必须与发布记录属于同一批次。涉及多跳关系时，在冻结或提交前一次性读取并验证受约束的版本，冻结后禁止修改其内容或增删子项。

**删除规则：** 店铺、款式、设备及模板以停用或归档代替物理删除。已使用的编号、审核记录、发布尝试及回执不得级联丢失。过期临时文件只能在确认无引用、无未完成写入且满足保留政策后清理。

## 4. 组织、身份、设备与店铺库

一期为一个实际客户初始化一个组织和必要操作账号，不需要开放公众注册。所有交互都从已认证的成员和设备得到组织上下文。

| 表名 | 业务字段（公共列见第 3 节） | 约束和含义 |
| --- | --- | --- |
| `organizations` | `code text`、`name text`、`timezone text`、`state text` | 全局 `UNIQUE(code)`；状态 `active / suspended`。全局组织根 |
| `users` | `auth_subject text`、`display_name text`、`state text` | 全局 `UNIQUE(auth_subject)`，由认证来源命名空间和稳定主体构成；不以昵称识别用户 |
| `members` | `user_id→users`、`role text`、`state text` | `U(user_id)`；一期角色建议为管理员、运营、只读。禁用成员时撤销会话，保留历史操作人 |
| `devices` | `device_key text`、`label text`、`registered_by→members`、`client_version text`、`capabilities text[]`、`last_seen_at timestamptz?`、`state text` | `U(registered_by,device_key)`；设备标识由注册流程分配，不是访问密钥。可用能力如本机浏览器、图片合成；在线由最后心跳推导 |
| `sessions` | `member_id→members`、`device_id→devices`、`refresh_digest bytea`、`expires_at timestamptz`、`revoked_at timestamptz?` | `U(refresh_digest)`；仅保存高熵刷新凭证的验证摘要，校验组织、成员、设备和有效期；服务进程不借用用户会话 |
| `integrations` | `provider text`、`account_key text`、`credential_ref text`、`credential_ciphertext bytea?`、`credential_fingerprint text?`、`state text`、`expires_at timestamptz?`、`last_checked_at timestamptz?` | `U(provider,account_key)`。妙手、趋势、生图、专业检测等授权连接；组织共享配置使用 `account_key='shared'`，凭据以服务端 AES-256-GCM 密文保存，前端只读脱敏状态；迁移 `00023` 新增密文列 |
| `shops` | `integration_id→integrations`、`platform text`、`site text`、`external_shop_id text`、`name text`、`auth_state text`、`auth_expires_at timestamptz?`、`last_synced_at timestamptz?`、`removed_at timestamptz?`、`removed_by→members?` | `U(integration_id,platform,site,external_shop_id)`。授权状态 `active / expired / revoked / unknown` 与本系统选用状态分离，名称不是唯一键 |
| `device_shops` | `device_id→devices`、`shop_id→shops`、`binding_key text`、`enabled boolean`、`verified_at timestamptz?` | `U(device_id,shop_id)`；限本地操作授权范围。绑定标识映射到本机配置，不存浏览器路径、Cookie、CDP 地址或密码 |

**S01 店铺增删：** 增加或恢复店铺时按稳定标识取回旧行。普通同步只更新名称、授权状态和时间，不清空 `removed_at`。移除后不再出现在新任务选择列表，不删除历史发布或在妙手端销店。对已经提交的外部操作继续核对；尚未提交的步骤执行前再验证范围，不自动改投另一家店。

## 5. 文件、采集、印花版本与 AI 裂变

### 5.1 私有资产及三渠道入池

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `assets` | `kind text`、`bucket text`、`object_key text`、`sha256 bytea?`、`mime_type text?`、`size_bytes bigint?`、`width_px int?`、`height_px int?`、`dpi_x numeric(8,2)?`、`dpi_y numeric(8,2)?`、`has_alpha boolean?`、`state text`、`verified_at timestamptz?` | 对象键含不可猜测的组织命名空间，全局唯一 `(bucket,object_key)`。状态 `pending / ready / rejected / retired`。就绪时要求真实大小大于 0、摘要 32 字节、格式及核验时间齐全；图片必须有正整数尺寸。内容变化创建新对象 |
| `collection_rules` | `platform text`、`market text`、`integration_id→integrations`、`schedule text`、`timezone text`、`filters jsonb`、`next_run_at timestamptz?`、`enabled boolean` | 趋势选品配置。过滤条件含趋势类型、短袖或卫衣等品类；调度以规则 ID 加计划时刻防止重复触发 |
| `source_items` | `channel text`、`source_key text`、`platform text?`、`external_item_id text?`、`source_url text?`、`rule_id→collection_rules?`、`batch_id→batches`、`route text`、`captured_at timestamptz`、`metadata jsonb` | `U(source_key)`。来源 `trend / link / upload`；处理分支 `extract / direct / generate`。外链去除令牌等敏感参数，原始来源与目标销售平台分开 |
| `source_images` | `source_id→source_items`、`asset_id→assets`、`role text`、`sort_no int`、`group_key text?` | `U(source_id,sort_no)`；角色为服装参考、正面、背面、现成印花或其他。组标识辅助同一商品中的多款配对 |
| `source_intents`（v21） | primary_id、secondary_id? → source_items，face_mode、route、copies、created_by、created_at | 单面只有主来源；成套依次为正背。组织、有序来源、面模式、处理分支、数量联合唯一，空背面按相同值处理。只记录意图，不代表生成任务或审核结果 |

迁移 00021 后共 56 表，53 表强制行级隔离。本地每图一条 source_items，来源键为 upload:SHA256，组织内唯一；同批共用上传批次。metadata 保存文件名、初判、参考分；新增 category（print/garment）、revision（从 1 开始，人工改类时递增）。source_items.route 是当前默认分流，已确认分支按 source_intents 快照读取。新表强制组织隔离，API 只读及追加，Worker 只读。

**去重粒度：** 趋势采集可按来源、站点、来源商品号和素材摘要生成 `source_key`；本地直传按组织和文件字节摘要去重，P02 传输重试另用请求防重键。同一请求重放不重复入池，源图变化可作为新记录保留。不同来源的同一张图片可以共用组织内的文件，但不能借内容摘要合并两个业务来源。历史采集批次通过步骤结果记录实际命中的来源 ID。

### 5.2 图案、印面及成套候选

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `designs` | `source_id→source_items`、`origin text`、`label text?`、`archived_at timestamptz?` | 一个逻辑图案或成套图案对象，来源 `extracted / uploaded / generated`。每个差异化候选是独立对象，不把不同款当成同一图的修订 |
| `design_versions` | `design_id→designs`、`version_no int`、`face_mode text`、`state text`、`frozen_at timestamptz?`、`created_by→members?` | `U(design_id,version_no)`。`face_mode` 取 `front / back / pair`；状态 `draft / ready / in_review / approved / rejected / retired`。就绪后图像内容不可变，修图另建版本 |
| `design_faces` | `design_version_id→design_versions`、`side text`、`art_asset_id→assets`、`reference_image_id→source_images?`、`placement jsonb?`、`quality jsonb` | `U(design_version_id,side)`；印面为 `front / back`。每一面保存透明印花以及参考区域、比例和画质证据；直传可无参考图 |
| `generation_jobs` | `input_version_id→design_versions`、`step_id→steps`、`integration_id→integrations`、`requested_count smallint`、`face_mode text`、`settings jsonb`、`state text` | `U(step_id)`；数量 5～10，输入输出印面模式一致。设置记录模型标识与参数版本，不含密钥。对外调用由第 10 节记录 |
| `generation_results` | `job_id→generation_jobs`、`slot_no smallint`、`output_version_id→design_versions`、`state text`、`reason text?` | `U(job_id,slot_no)`、`U(output_version_id)`。序号从 1 开始且不超过目标数。`partial / complete / invalid`；一个槽位对应一款，不是一张图 |

**印面约束：** 草稿允许缺面；转为就绪前锁住父版本，核对 `front` 只有正面、`back` 只有背面、`pair` 正反各一。印面文件须可读取，提取结果核验透明 PNG。10 张图片中若仅 4 对完整，则完成 4 套。人工采纳数从审核记录计算，不能覆盖生成完成数。

**坐标与宽度：** `placement` 带结构版本、参考画布或衣身区域、归一化位置与宽高、旋转角。实物印刷宽度使用毫米单独记录，不能直接当成像素。截图里的 10 cm、20 cm 只描述对应记录，不是固定默认值。

## 6. 合规、审核、发号与 Excel

### 6.1 检查与人工决定

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `inspection_policies` | `version_no int`、`check_enabled boolean`、`ip_enabled boolean`、`ip_integration_id→integrations?`、`rule_set_version int`、`scope jsonb`、`created_by→members` | `U(version_no)`；只追加。S02「是否检查印花」与第三方 IP 配置是两个独立字段。记录规则版本和适用范围，任务保存执行时采用的策略 |
| `risk_terms` | `rule_set_version int`、`language text`、`normalized_term text`、`action text` | `U(rule_set_version,language,normalized_term)`；词表按版保存，区分提醒与拦截，保留当时的判断依据 |
| `inspections` | `design_version_id→design_versions`、`policy_id→inspection_policies`、`step_id→steps`、`target text`、`kind text`、`state text`、`evidence jsonb`、`finished_at timestamptz?` | `U(step_id,target,kind)`。目标 `front / back / whole`；类型 `quality / text / professional_ip`；状态 `pending / running / skipped / clear / flagged / error`。证据仅留必要片段、命中面与原因 |
| `reviews` | `design_version_id→design_versions`、`reviewer_id→members`、`decision text`、`reason text?`、`evidence_snapshot jsonb`、`request_key text` | 只追加，`U(request_key)`、`U(design_version_id)`。`approve / reject`。记录当时可见的检查结果及策略版本，不随词库更新重算过去的决定 |
| `print_sequences` | `series_key text`、`next_value numeric(38,0)`、`min_width smallint`、`enabled boolean` | `U(series_key)`；生产默认从 `100001` 开始，最小宽度为 6，按组织顺序递增。 |
| `print_codes` | `code text`、`design_version_id→design_versions`、`review_id→reviews`、`sequence_id→print_sequences?`、`issued_at timestamptz`、`retired_at timestamptz?` | `U(code)`、`U(design_version_id)`、`U(review_id)`；`CHECK (code ~ '^[0-9]+$')`。编号一经使用不可转指另一张图，停用也不回收 |

**写入边界：** 关闭检查或服务不可用时记录跳过、未配置或失败的原因，不产生虚假的通过记录。检查结果不代替审核。将 `reviews(org_id,id,design_version_id)` 设为唯一目标，要求 `print_codes` 的审核 ID 与印花版本成对匹配。发号事务还须核对批准结论。对同一版本只接受一份最终审核，修正图案后建立新版本重新审核。

**双面编号建模：** 生产 SKU 只携带一段印花编码，当前设计将它解析到经批准的单面或整套版本，进而取回对应印面。该结构不推断正背文件在工厂是否还各有内部编号。若有独立文件号，可在印面层增加映射，不改变已发布 SKU 的含义。

### 6.2 顺时针归档

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `archive_books` | `book_key text`、`template_asset_id→assets`、`layout_version int`、`layout jsonb`、`next_position bigint`、`published_revision bigint`、`state text` | `U(book_key)`。定义模板、每页有序格位及图片区域。位置从 1 开始，已发布版本初始为 0。已有条目后不得原地更换布局 |
| `archive_entries` | `book_id→archive_books`、`print_code_id→print_codes`、`position_no bigint`、`sheet_name text`、`slot_key text`、`global_item_id text?`、`placement_note text?`、`image_map jsonb`、`state text`、`written_revision bigint?` | `U(book_id,print_code_id)`、`U(book_id,position_no)`、`U(book_id,sheet_name,slot_key)`。一个逻辑格可含配套的多幅图，模板编译时禁止格位相互重叠；状态 `reserved / written / failed` |
| `archive_exports` | `book_id→archive_books`、`revision bigint`、`through_position bigint`、`step_id→steps`、`asset_id→assets?`、`state text`、`finished_at timestamptz?`、`error_code text?` | `U(book_id,revision)`、`U(step_id)`。`building / ready / failed`。就绪必须引用通过校验的 Excel 文件；同一工作簿同一时间仅允许一条构建中记录 |

按Excel 截图（本地留存），A、B 两列均叫「图片」，C 是全球商品ID，D 是印花编码，E 是位置及宽度。`image_map` 按列或槽位区分图片用途，不把同名表头当唯一键。第 8 行脱敏示例 `90000000001` 属于 C 列，`10001` 属于 D 列。写入时 D 列使用文本格式，不能写 `@10001`。截图按行展示，不据此取消顺时针顺序。

**工作簿版本：** `written_revision` 记录条目首次成功写入的版本，非空时以 `(org_id,book_id,written_revision)` 引用 `archive_exports(org_id,book_id,revision)`。第 12 节说明失败重写和发布顺序。模板和格位布局保留原版本，不在数据库中直接拼接未受信任的 Excel 公式。

## 7. 商品库、模板、贴图产物与生产 SKU

### 7.1 款式与模板

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `styles` | `style_code text`、`name text`、`archived_at timestamptz?` | `U(style_code)`。示例 `DS01`。用于生产后不可原地改款号；停用保留历史 |
| `style_versions` | `style_id→styles`、`version_no int`、`platform text`、`site text`、`category_id text`、`price numeric(18,4)`、`currency text`、`weight_g int`、`logistics jsonb`、`attributes jsonb`、`schema_version text`、`frozen_at timestamptz?` | `U(style_id,version_no)`。价格非负、重量正数。冻结时按平台、站点、类目和规则版本逐项核对妙手必填字段；新规则不回写旧版本 |
| `variants` | `style_id→styles`、`color_code text`、`color_label text`、`size_code text`、`size_label text`、`garment_code text`、`archived_at timestamptz?` | `U(style_id,color_code,size_code)`、`U(garment_code)`。只记录实际组合。保存时按款式、颜色和尺码编码复用规格 ID；移除时停用，重新加入时恢复原记录。未变化的规格不重写。服装编码例如 `DS01+black+100` |
| `template_sets` | `style_id→styles`、`set_key text`、`name text`、`archived_at timestamptz?` | `U(style_id,set_key)`。一款多套视觉模板；区别于妙手上架字段模板 |
| `template_versions` | `set_id→template_sets`、`version_no int`、`layout_schema int`、`frozen_at timestamptz?` | `U(set_id,version_no)`。每套仅使用一条当前配置并原位覆盖，套系行号防止并发写入。旧编号按同组织同款同套图解析。旧冻结行受触发器保护，首次编辑时接入可写记录，保留原稿外键 |
| `template_slots` | `template_version_id→template_versions`、`slot_key text`、`kind text`、`color_code text?`、`sort_no int`、`base_asset_id→assets`、`regions jsonb` | `U(template_version_id,slot_key)`。用途 `main / sku / detail`。区域数组支持多部位。负序号停用，已有发布稿引用的图位更换底图时使用内部 `@底图编号` 后缀，读取时还原图位键 |
| `title_rules` | `rule_key text`、`version_no int`、`locale text`、`phrases jsonb`、`patterns jsonb`、`restrictions jsonb` | `U(rule_key,version_no)`，只追加。记录泰语词库、组合句式、禁词和长度规则，用程序生成，不调用外部 AI |

### 7.2 商品、发布稿与生产规格

**设计与部署差异：** 本节与第 9 节为 P12～P14 目标模型。至迁移 00020，[商品表](../server/db/migrations/00008_products.sql)已关联款式版本、模板版本和印花编码；[逐店表](../server/db/migrations/00009_publications.sql)的唯一键仍为 `(org_id,batch_id,product_id,shop_id)`。尚无独立 `release_drafts` 表及两处 `release_draft_id` 外键。正式实现前须通过新增迁移补齐、核对存量映射及组织隔离，不能用生产 SKU 合并不同稿件，不能修改已应用的迁移。

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `release_drafts` | `draft_no text`、`style_version_id→style_versions`、`template_version_id→template_versions`、`print_code_id→print_codes`、`title_rule_id→title_rules`、`state text`、`created_by→members?`、`created_at timestamptz` | `U(draft_no)`。V1.6 的“发布稿”是一个商品基础资料、一个已审核印花和一套模板的固定组合；每个“印花 × 模板”组合独立生成一份发布稿，状态 `draft / rendering / ready / frozen / retired`。保存模板版本和生成时的业务快照，不能只用生产 SKU 识别 |
| `creative_prompts` | `org_id uuid`、`cutout_prompt text`、`variation_prompt text`、`title_prompt text?`、`updated_at timestamptz` | 组织共享，标题提示词为空时使用服务默认值，非空时限 1～6000 字符 |
| `products` | `product_key uuid`、`version_no int`、`batch_id→batches`、`release_draft_id→release_drafts`、`style_version_id→style_versions`、`template_version_id→template_versions`、`print_code_id→print_codes`、`title_rule_id→title_rules`、`title_th text`、`state text`、`frozen_at timestamptz?` | `U(product_key,version_no)`。title_th 保留非空约束，允许空字符串暂存，投店校验当前修订标题。一行是发布稿生成的实际商品版本；`release_draft_id` 固定其商品、印花和模板组合。`draft / rendering / ready / frozen / retired`。同款不同套系分别保存，修订沿用逻辑键、新增版本号 |
| `product_images` | `product_id→products`、`slot_id→template_slots`、`output_key text`、`kind text`、`color_code text?`、`sort_no int`、`transform jsonb`、`asset_id→assets`、`validation jsonb` | `U(product_id,output_key)`。每张最终图保存实际位置、微调参数和校验依据；同一模板槽可对不同颜色生成独立产物 |
| `production_skus` | `variant_id→variants`、`print_code_id→print_codes`、`sku text`、`retired_at timestamptz?` | `U(variant_id,print_code_id)`、`U(sku)`。工厂生产身份，不能按店铺或模板重复发码 |
| `product_skus` | `product_id→products`、`production_sku_id→production_skus`、`price numeric(18,4)`、`currency text`、`sort_no int` | `U(product_id,production_sku_id)`。一件展示商品可含多条生产规格；同一生产 SKU 可出现在多个商品。价格为该版本快照，不代表实时店铺报价 |

**发布稿与商品的边界：** 商品库中的 `styles/style_versions` 是甲方长期维护的基础资料；`template_sets/template_versions` 是挂在商品下、可持续更新的视觉模板；`release_drafts` 是一次“印花 × 模板”组合；`products` 是该发布稿生成后的图片、标题和规格冻结快照。发布任务必须引用发布稿/商品版本和店铺，不能只保存 SKU。 生成时由 `print_code_id` 回溯已审核的 `design_version_id`，核对模板所属商品和规格；后续改模板不改变已有稿。逐店写入时核对 `products.release_draft_id = publications.release_draft_id`，禁止把其他稿的成图或商品版本混入当前格。

**冻结前的四项检查：**

1. 款式版本与模板套系属于同一款；每个 SKU 的款式、印花编号与商品一致。所有图片引用同一模板版本的有效槽位，颜色与选中规格匹配。
2. 印花编号关联的版本已批准、未停用；需要的正背面有效，所有依赖文件已核验。冻结商品时一并封存其图片及规格关联，任何修改操作先锁商品行并拒绝改写冻结版本。
3. S03 主图与各颜色 SKU 图必须同时满足 `1000 × 1000`、水平和垂直 `72～150 DPI`、`size_bytes < max_bytes`。2M 对应的字节阈值随接收规则写入 `validation`，等于上限不合格。对最终压缩文件重新读取元数据；此规则不用于生产透明图和详情图。
4. S04 按 `款式+颜色+尺码+@印花编码` 在 Go 服务端统一生成。各组成段非空且不混入保留分隔符；保持大小写和前导零。示例 `DS01+black+100+@12588`。以两条唯一约束防止同一组合生成不同码或两种组合共用一码。反查通过关联键完成，不依赖切割字符串。

## 8. 任务、依赖与设备租约

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `batches` | `kind text`、`request_key text`、`request_hash bytea`、`created_by→members?`、`selection jsonb`、`state text`、`finished_at timestamptz?` | `U(request_key)`。一次人工提交或一次调度；保存选择快照和规范化请求摘要。系统定时批次可无人工发起人 |
| `steps` | `batch_id→batches`、`step_key text`、`kind text`、`executor text`、`required_capability text?`、`bound_device_id→devices?`、`shop_id→shops?`、`state text`、`priority int`、`run_after timestamptz`、`generation bigint`、`input jsonb`、`result jsonb?`、`last_error text?` | `U(batch_id,step_key)`。`executor` 为 `cloud / local / human`。本地步骤必须指定所需能力，浏览器动作限定本地执行。步骤为稳定业务单元，`generation` 初始 0，每次重新领取递增；数字越大的优先级越高 |
| `step_dependencies` | `batch_id→batches`、`step_id→steps`、`requires_step_id→steps` | `U(step_id,requires_step_id)`。两个步骤必须在同批，禁止依赖自己。保存依赖图时锁批次并验证无环，运行中不随意改图 |
| `step_attempts` | `step_id→steps`、`attempt_no bigint`、`device_id→devices?`、`worker_key text?`、`operator_id→members?`、`lease_digest bytea?`、`lease_until timestamptz?`、`heartbeat_at timestamptz?`、`state text`、`started_at timestamptz`、`ended_at timestamptz?`、`result_hash bytea?`、`error_code text?` | `U(step_id,attempt_no)`。执行序号等于领取时的 `generation`；按执行类型恰有一个实际执行者。自动执行须有租约，仅存凭证摘要，同一步最多一条运行中尝试 |
| `outbox_events` | `step_id→steps`、`event_key text`、`kind text`、`payload jsonb`、`available_at timestamptz`、`locked_until timestamptz?`、`claim_key uuid?`、`send_count int`、`sent_at timestamptz?`、`last_error text?` | `U(event_key)`。与业务状态同事务落库；消息只带必要标识、事件类型及版本。发送到 Asynq 或通知通道后再回写，不把已发送当成任务已完成 |

本地浏览器步骤必须明确所需能力、设备授权和适用店铺；不会交给 Go Worker 执行。云端调用第三方 API 时无需等待设备，但文件未上传或依赖未完成时不得提前调度。待人工步骤由有权成员完成，不需要把人工审核模拟成在线设备租约。

**同批约束：** 在 `steps` 上补充 `U(batch_id,id)`，依赖表的两组步骤外键以及下节发布步骤均携带 `batch_id`。批次保存进度汇总用于快速列表；准确计数以步骤和逐店状态为准，重试次数不累加到商品总数。

## 9. 逐店发布、失败重试与回执

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `publications` | `batch_id→batches`、`product_id→products`、`release_draft_id→release_drafts`、`shop_id→shops`、`step_id→steps`、`state text`、`platform_item_id text?`、`shop_snapshot jsonb`、`last_observed_at timestamptz?` | `U(batch_id,release_draft_id,shop_id)`、`U(step_id)`。每条记录只处理一个发布稿（及其冻结商品版本）投往一家店；外部商品号和生产 SKU 都不能作为全局主键 |
| `publication_attempts` | `publication_id→publications`、`attempt_no int`、`call_id→external_calls`、`request_snapshot jsonb`、`payload_hash bytea`、`state text`、`requested_by→members?`、`finished_at timestamptz?` | `U(publication_id,attempt_no)`、`U(call_id)`。一行一次实际提交意图。记录当次类目、价格、物流、映射和商品版本摘要；API 或浏览器通道在调用记录中确定 |
| `publication_receipts` | `attempt_id→publication_attempts`、`event_key text`、`source text`、`provider_state text`、`mapped_state text`、`platform_item_id text?`、`reason_code text?`、`reason_text text?`、`observed_at timestamptz`、`evidence jsonb` | `U(attempt_id,event_key)`，只追加。区分接口返回、状态查询、浏览器结果和人工核对；保留脱敏原始状态、观测时间及入库时间 |

**发布键的作用范围：** 批次可以复用以前生成的冻结发布稿和商品，不要求 `products.batch_id` 等于当前发布批次。发布矩阵按“发布稿 × 店铺”展开，按行、按列或逐格选择最终都归一为同一对 `(release_draft_id, shop_id)`，重复勾选只保留一条任务；没有选中格时不得创建发布任务。要求 `publications.step_id` 属于本次批次、目标店铺匹配且为发布步骤。首次创建逐店记录时核验店铺尚可选；实际执行前再次检查授权。成功状态必须对应可核实的外部证据，只有本系统生成的商品资料不能算发布成功。 任务中心从已核实回执的 `evidence` 读取商品链接（接口 `platform_item_url`），从对应尝试的回执或步骤错误读取失败原因；无证据时不拼接链接。跨批次重复投递不能只靠批内唯一键，应先核查同稿同店历史和未决尝试。

**修改与重试：** 同发布稿同店改正店铺侧字段后，将新的提交快照追加到原发布记录。若需要换印花、款式、模板或改动冻结的生产资料，另建发布稿/商品版本后发布，历史记录不可替换。不同模板可以共用同一生产 SKU；妙手或目标平台是否允许同店同 SKU 的不同模板版本必须在联调中确认，受限时提示冲突，不自动改写 SKU。不同尝试各自接收回执；延迟到达的旧回执不得直接覆盖当前尝试。发现两个真实平台商品号时转人工核对并保留双方证据。

## 10. 外部调用与用量记录

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `external_calls` | `step_attempt_id→step_attempts`、`integration_id→integrations?`、`channel text`、`operation text`、`operation_key text`、`request_hash bytea`、`provider_task_id text?`、`state text`、`prepared_at timestamptz`、`sent_at timestamptz?`、`ended_at timestamptz?`、`response_summary jsonb?` | `U(operation_key)`。`api / browser` 二选一。覆盖生图、付费检查、发布等有外部影响的动作；官方接口调用绑定授权连接。发起前先登记意图 |
| `usage_events` | `call_id→external_calls`、`event_key text`、`metric text`、`quantity numeric(18,4)`、`unit text`、`amount numeric(18,4)?`、`currency text?`、`occurred_at timestamptz` | `U(call_id,event_key)`，只追加。用于核对实际调用、返回量和可获知的消耗；金额与币种同时为空或同时有值，未知不记作免费。不是二期账单系统 |

`operation_key` 是一次逻辑外部动作的稳定标识，不以 HTTP 请求次数或设备重连次数生成。收到重复请求先返回旧记录；明确失败后经允许的新动作使用新标识。若供应商不支持幂等键，数据库只能避免本系统主动重复发起，不能保证跨系统严格一次执行。

## 11. 审计与旧数据映射

| 表名 | 业务字段 | 约束和含义 |
| --- | --- | --- |
| `audit_events` | `actor_id→members?`、`device_id→devices?`、`request_id text`、`action text`、`entity_type text`、`entity_id uuid`、`changes jsonb`、`occurred_at timestamptz` | 只追加。记录店铺增删、策略切换、审核、发号、发布、重试、权限变更及人工纠错；系统动作注明来源。禁止记录密码、Cookie、令牌和签名 URL |
| `legacy_mappings` | `source_system text`、`entity_type text`、`legacy_key text`、`target_id uuid`、`source_hash bytea`、`import_run uuid` | `U(source_system,entity_type,legacy_key)`。迁移辅助表，记录旧数据到新主键的去重映射。相同键内容改变时保留差异并走受控修订，不能无条件覆盖 |

审计与导入映射中的多态目标不能用一条普通外键覆盖全部实体。限制允许的实体类型，在写入事务内核实目标组织和真实对象。它们只用于追踪，不作为授权或业务关联依据。

## 12. 关键事务与并发控制

**事务原则：** Go 使用 pgx 事务，将同一事务交给 sqlc 生成的查询对象；一个业务决定及由它产生的待投递记录一起提交。默认使用短事务配合行锁、约束和条件更新。大图计算、Excel 生成、浏览器动作及网络调用永远放在数据库事务外。死锁或序列化冲突只允许有限重试纯数据库事务，不能把外部提交一起重放。

### 12.1 审核、发号与格位预留

1. 按 `org_id + request_key` 检索已处理请求，命中后核对版本、操作人和决定；内容不一致报冲突，相同则返回旧结果。锁定目标 `design_versions`，锁后重查并验证状态。
2. 保存审批决定、检查证据和操作人。驳回只更新审核状态、审计和后续通知，不创建印花编号。
3. 通过时先检查该版本已有的 `print_codes`。新编号由目标号段的计数器在事务内分配；导入历史编号走独立校验路径。编码冲突应回滚并排查号段，不使用 `MAX(code)+1`，不删旧号重发。
4. 锁定目标 `archive_books`，读取并推进 `next_position`，按固定布局解析为页和逻辑槽位。写入 `archive_entries`、归档步骤和 `outbox_events`；写审计并提交。批量操作按固定顺序锁资源，减少并发死锁。
5. 对应的归档任务失败只补写同一条预留记录。若布局规则只允许已配置的页，则应报告无法分配位置，不能猜测格位。

**顺序号分配片段：** 只在上述事务内使用；返回 0 行表示当前组织没有可用的此号段，应终止本次分配。业务最大值应能容纳计数器的下一次递增。

```sql
UPDATE app.print_sequences
SET next_value = next_value + 1,
    updated_at = now(),
    row_version = row_version + 1
WHERE org_id = $1 AND series_key = $2 AND enabled
RETURNING next_value - 1 AS allocated_number, min_width;
```

### 12.2 写表与文件发布

同一工作簿的导出分为两次数据库提交和一次文件生成。第一次锁定工作簿，建立唯一的构建中版本，固定本次包含的连续位置上限；先前版本保持可下载。随后 Worker 从模板及已冻结记录重建文件，上传至独立对象键并核验。

第二次提交前核对本次尝试仍有效、文件完整、工作簿基准版本未变化。一次性标记本版就绪，更新条目的首次写入版本、工作簿 `published_revision` 和任务结果。构建失败不移动当前版本指针；失败版本号不复用，后续新版本可包含此前预留条目。超时后只有回收旧尝试并结束构建中记录才能开始下一版。未引用文件延迟清理。

### 12.3 组合提交与发布

| 操作 | 单个事务内 | 事务外 |
| --- | --- | --- |
| 店铺商品与刊登模板 | 复用 `app.batches` 的 shop_sync 已完成记录，组织内按 `store-catalog:<款式 UUID>:<版本>` 唯一，selection 保存完整配置，版本从 1 递增 | 追加写入并校验前版，保留旧快照。店铺子稿在 compose 批次的 selection.shop_product 关联店铺、配置版本和组号，步骤 input 保存生成时资料，不更新历史稿 |
| 生成发布稿 | 固定 `style_version_id`，在 `batches.selection` 保存选中的印花版本与模板版本配对、规格和规则版本；每对独立建稿 | 分片重放沿用相同步骤键，不能把两个独立列表相乘；`compose_only` 不产生逐店记录 |
| 选择店铺 | 按稿固化有效商品版本和勾选店铺，创建发布步骤与逐店记录；每个非空行的请求单独防重 | 见[接口设计第 4.3 节](./泰国服装POD系统-接口设计文档.md)，只展开显式格，空行不派发，不能因其中一行失败而重发其他行 |
| 生成商品 | 按稳定 `product_key` 建版本，写入 SKU 映射和本地合图步骤 | 客户端领取合图，上传成图后由服务端核验 |
| 建立逐店记录 | 冻结商品，核对店铺，按批次、商品、店铺唯一键建发布记录和关联步骤，写待投递事件 | 队列只送步骤引用。Worker 或本地执行器核对后领取 |
| 发起外部动作 | 锁发布记录，校验当前状态、尝试、通道与输入摘要，新增 `external_calls` 和 `publication_attempts`，登记提交意图 | 授权接口调用或本机浏览器提交，不并发走第二条通道 |
| 接收结果 | 去重并追加回执；确认当前尝试，再更新逐店状态、步骤和待通知事件 | 延时查证受理中的任务；只对已经明确失败的目标提供单条重试 |

**关键故障窗口：** 外部请求可能已成功，但在保存回执前程序退出。此时数据库中存在已登记的提交意图，恢复流程应先查证，不能因 `sent_at` 为空就断定从没提交。能用原幂等标识查询则关联原任务；无法确认时保留待核实状态。人工核实也要保存证据，不能把“没有回执”自动转换为“失败”。

### 12.4 可靠投递与恢复

业务写入和 `outbox_events` 同事务提交。投递程序领取未发送事件并写短期占用标识，提交后再向 Asynq 投递；成功后仅凭当前 `claim_key` 回写 `sent_at`。若在投递后回写前崩溃，消息可能重复，消费者按步骤、代次和状态处理。若 Redis 丢失已投递的消息，则扫描数据库中仍满足运行条件、无有效尝试的到期步骤，使用新投递序号补送相同业务步骤，不重新执行有未决外部影响的动作。SSE 只负责通知，重连后按批次查主库快照。

## 13. 状态机与租约

### 13.1 状态约定

| 实体 | 正常路径 | 异常与恢复 |
| --- | --- | --- |
| `batches` | `created → running → succeeded` | 部分失败为 `partial_failed`；未完成的外部核实不能作为最终成功。另支持 `failed / cancelled` |
| `steps` | `blocked → queued → running → succeeded` | `waiting_device / waiting_human / waiting_external / uncertain / failed / cancelled`。前置成功后才可排队；可控失败创建新尝试，历史不抹除 |
| `step_attempts` | `running → succeeded` | `failed / expired / cancelled / uncertain`。结束后不可再续租，不复用序号 |
| `external_calls` | `prepared → submitted → accepted → succeeded` | 明确失败 `failed`；响应丢失 `uncertain`。按证据允许直接返回终态，不强制补造中间状态 |
| `publications`、`publication_attempts` | `queued → submitting → accepted → reviewing → published` | `failed / uncertain / cancelled`。外部已受理时不重发；尚未开始才允许直接取消。已上架后非本次提交的后续经营变化不覆盖原回执 |
| `generation_jobs` | `queued → running → completed` | `partial / failed / uncertain / cancelled`。完成依据完整候选数量，不是原始文件个数 |

批次只对最终结果汇总；部分失败时保留逐条结果。手动重试在锁定发布记录并核对旧尝试后，将原步骤重新置为可领取，保留旧提交快照并新增执行序号。文中的状态为内部归一化值，不假定外部平台使用相同枚举。

### 13.2 设备任务领取、续约与迟到回报

- **领取：** 校验组织、设备状态、成员权限、所需能力及店铺绑定。在短事务中选择一个已就绪步骤并锁行，再次确认前置、授权和租约状态。增加 `generation`，新增 `step_attempts`，提交后才下发任务及一次性生成的高熵租约凭证。
- **续约：** 使用服务器时间，按组织、设备、步骤、尝试号、摘要、运行状态及有效期进行条件更新。不能根据客户端本地时钟延长已过期的租约。
- **完成：** 按步骤、尝试顺序锁行。已成功提交过同一结果摘要时返回原结果；相同尝试的不同结果报冲突。新结果必须由当前有效持有者提交，验证产物后同事务结束尝试并推进下一步。
- **掉线：** 无外部影响的图像合成等任务可回收后重派；浏览器发布、付费生图等如果存在未核实的提交意图，应进入 `uncertain`，不立即改派。旧设备迟到的结果不能推进任务，但可另行登记为人工对账线索。

**候选选择示例：** `$1` 为认证组织、`$2` 为设备、`$3` 为服务端核定的能力数组。此片段只负责锁定候选，不代表领取完成。设备和成员有效性在同一事务内另行校验。`SKIP LOCKED` 只用于队列竞争，不用于统计待办总数。

```sql
SELECT s.id, s.generation
FROM app.steps AS s
WHERE s.org_id = $1 AND s.executor = 'local'
  AND s.state = 'queued' AND s.run_after <= now()
  AND (s.bound_device_id IS NULL OR s.bound_device_id = $2)
  AND s.required_capability = ANY($3::text[])
  AND NOT EXISTS (
      SELECT 1
      FROM app.step_dependencies AS d
      JOIN app.steps AS p
        ON p.org_id = d.org_id AND p.id = d.requires_step_id
      WHERE d.org_id = s.org_id AND d.step_id = s.id
        AND p.state <> 'succeeded'
  )
  AND (s.shop_id IS NULL OR EXISTS (
      SELECT 1
      FROM app.device_shops AS ds
      JOIN app.shops AS sh ON sh.org_id = ds.org_id AND sh.id = ds.shop_id
      WHERE ds.org_id = s.org_id AND ds.device_id = $2
        AND ds.shop_id = s.shop_id AND ds.enabled
        AND sh.removed_at IS NULL AND sh.auth_state = 'active'
        AND (sh.auth_expires_at IS NULL OR sh.auth_expires_at > now())
  ))
ORDER BY s.priority DESC, s.run_after, s.id
LIMIT 1 FOR UPDATE OF s SKIP LOCKED;
```

自动化浏览器步骤只能由本地执行器领取。设备启动外部提交前必须在线取得当次提交许可；若已失去租约，不得执行。数据库代次能拦截失效写回，不能撤销已在第三方发生的点击。

## 14. 索引与典型查询

唯一键本身已承担对应的唯一检索，避免为相同前缀重复建立无收益的索引。除唯一约束外，下面以高频访问为起点。实施时根据真实数据量和执行计划调整。

### 14.1 关键唯一约束与访问索引示例

以下 SQL 是供 Goose 迁移实现时采用的设计片段，依赖前文表结构，不是独立的建库脚本。

```sql
CREATE UNIQUE INDEX uq_attempt_running
    ON app.step_attempts (org_id, step_id) WHERE state = 'running';
CREATE UNIQUE INDEX uq_export_building
    ON app.archive_exports (org_id, book_id) WHERE state = 'building';
CREATE UNIQUE INDEX uq_publication_inflight
    ON app.publication_attempts (org_id, publication_id)
    WHERE state IN ('queued', 'submitting', 'accepted', 'reviewing', 'uncertain');
CREATE INDEX ix_local_ready
    ON app.steps (org_id, priority DESC, run_after, id)
    WHERE executor = 'local' AND state = 'queued';
CREATE INDEX ix_attempt_lease
    ON app.step_attempts (org_id, lease_until, id)
    WHERE state = 'running' AND lease_until IS NOT NULL;
CREATE INDEX ix_outbox_pending
    ON app.outbox_events (org_id, available_at, id) WHERE sent_at IS NULL;
CREATE INDEX ix_publication_shop
    ON app.publications (org_id, shop_id, created_at DESC, id DESC);
CREATE INDEX ix_publication_batch_state
    ON app.publications (org_id, batch_id, state, id);
```

到期时间与当前时间在查询中比较，不把 `now()` 写进部分索引条件。先结束超时尝试再开启新尝试，不能依靠时间经过自动解除唯一性。

| 查询场景 | 建议索引列，均以 `org_id` 开头 | 目的 |
| --- | --- | --- |
| 选品池滚动 | `source_items(channel,captured_at DESC,id DESC)` | 按入口和时间游标分页 |
| 审核工作台 | `design_versions(state,created_at,id)` | 按受审状态获取队列 |
| 素材复用 | `assets(sha256,size_bytes)` | 查找已验证的相同内容；不跨组织复用授权 |
| 编号查归档 | `archive_entries(print_code_id,book_id)` | 反查工作簿、页和格位 |
| SKU 查链接 | `product_skus(production_sku_id,product_id)`，`publications(product_id,shop_id)` | 查看一个生产规格用于哪些商品和店铺 |
| 任务解锁 | `step_dependencies(requires_step_id,step_id)` | 前置步骤完成时查找依赖项 |
| 外部核对 | `external_calls(integration_id,provider_task_id)` | 找回供应商任务，不默认第三方任务号全局唯一 |
| 审计追踪 | `audit_events(entity_type,entity_id,occurred_at DESC)` | 反查对象的历史操作 |

### 14.2 工厂按生产 SKU 找图

```sql
SELECT sku.sku, v.garment_code, c.code AS print_code,
       f.side, f.art_asset_id, f.placement, c.issued_at
FROM app.production_skus AS sku
JOIN app.variants AS v
  ON v.org_id = sku.org_id AND v.id = sku.variant_id
JOIN app.print_codes AS c
  ON c.org_id = sku.org_id AND c.id = sku.print_code_id
JOIN app.design_faces AS f
  ON f.org_id = c.org_id AND f.design_version_id = c.design_version_id
WHERE sku.org_id = $1 AND sku.sku = $2
ORDER BY CASE f.side WHEN 'front' THEN 1 ELSE 2 END;
```

使用 `DS01+black+100+@12588` 查询时，单面返回一行，双面返回同一冻结版本的两行。历史反查不能改用“最新图案版本”。服务端核验权限及文件状态后才生成短期下载地址，不能把对象存储凭据交给调用方。

### 14.3 按批次汇总发布结果

```sql
SELECT state, count(*) AS publication_count
FROM app.publications
WHERE org_id = $1 AND batch_id = $2
GROUP BY state ORDER BY state;
```

该查询仅统计逐店业务记录。若直接联结提交尝试及回执，可能把“4 条发布、5 次提交、多个状态回执”误报为多条商品。查询历史时间线时再按发布 ID、尝试序号和回执时间展开。

## 15. 组织隔离、权限与敏感数据

### 15.1 两层隔离

1. **应用层：** 从认证会话解析成员与组织，检查动作权限。所有业务查询显式包含 `org_id`；按 ID 取对象时也不能省略。客户端传入的组织参数不能直接作为授权依据。`users` 和 `organizations` 两张全局表由受限的身份服务查询。
2. **数据库层：** 业务表使用带组织字段的复合外键，禁止跨组织挂接文件、店铺、商品或设备。建议在共享部署中同时启用 PostgreSQL 行级安全策略（RLS），覆盖读取与写入。
3. **文件与队列：** 对象键、缓存键、待投递事件及日志关联使用组织标识。下载前检查文件实际所属组织和用途；Worker 消费消息时重新核对数据库内任务归属，不直接信任队列内容。

示意：为 `shops` 配置策略。每次请求或任务在同一个 pgx 事务内调用 `SELECT set_config('app.org_id', $1, true)` 设置经校验的组织，事务结束即释放上下文。连接池不得使用跨请求持久化的组织设置。没有组织上下文时，以下策略不允许访问业务行。

```sql
ALTER TABLE app.shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.shops FORCE ROW LEVEL SECURITY;

CREATE POLICY shops_org_scope ON app.shops
USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
```

运行身份不使用超级用户、表所有者或 `BYPASSRLS`。RLS 不是身份验证；只有服务端能设置事务上下文。数据库完整性检查与 RLS 分工不同，仍须保留复合外键、组织内唯一约束和统一错误响应。调度器按授权组织分批运行，不给普通任务进程全库绕过权限。

### 15.2 建议角色

| 身份 | 最小权限 |
| --- | --- |
| 迁移身份 | 执行受控的结构变更，与常驻 API、Worker 账号分开 |
| API 身份 | 按组织查询、写入业务意图、发起审核和任务、追加审计，不允许任意修改已冻结结果 |
| Worker 身份 | 读取已授权的输入，处理任务、归档、外部请求和回执；不修改用户权限及组织归属 |
| 只读排障身份 | 只读脱敏视图，不读取会话摘要、凭据引用、原始签名链接或保密内容 |
| 备份恢复身份 | 仅在受控环境中完成全量备份、恢复及一致性检查，确保未因行级策略遗漏组织 |

审计记录只追加；对请求快照、异常消息和接口回执实行字段白名单和大小限制。数据库与对象存储均采用传输加密和受控备份，外部密钥由服务端安全配置服务提供，恢复测试使用隔离凭证。

## 16. 建表顺序、迁移与旧项目衔接

### 16.1 Goose 迁移分组

初始设计共 **49 张逻辑表**，其中包含旧版导入映射表。迁移文件位于 `server/db/migrations/`，sqlc 查询放在 `server/db/queries/`。首个迁移创建 app 模式；下表 01～10 组依次对应 Goose 版本 2～11，均已应用到局域网联调库。建表不代表业务事务、接口或旧数据导入已完成。

**运行时扩展（隔离库 v19）：** 第 12～19 版在基线上新增 5 张表，`app` 共 54 张表，52 张启用行级安全策略（RLS），其中 51 张强制执行。全局身份表 `organizations`、`users` 不按组织过滤；`outbox_events` 保留受控投递函数所需的例外，常驻运行账号仍受组织策略限制。此处版本不代表共享环境已升级。

| 版本 | 新增表 | 职责 |
| --- | --- | --- |
| 12 | `asset_requests` | 文件请求防重 |
| 13～16 | `task_claim_requests` | 领取回执、尝试租约约束、运行权限及 Outbox 投递 |
| 17 | `submission_permits` | 绑定设备、尝试、店铺和载荷的提交意图 |
| 18 | `task_events` | SSE 事件序号、变更摘要与历史补发 |
| 19 | `task_commands` | 批次取消及步骤恢复、重试的请求摘要与幂等回执 |

[第 19 版迁移](../server/db/migrations/00019_task_control.sql) 同时限制每次尝试只有一张提交许可，增加消费确认时间和目标步骤，建立设备资格视图。组织内写事件按事务串行，避免较小序号晚提交而被重连游标漏过；业务状态、事件与入队记录在同一事务中提交。

| 顺序 | 迁移内容 | 表名（同组按从左到右的依赖顺序） |
| --- | --- | --- |
| 01 | 组织、账号和设备 | `organizations`、`users`、`members`、`devices`、`sessions` |
| 02 | 第三方连接、店铺与文件 | `integrations`、`shops`、`device_shops`、`assets` |
| 03 | 调度和可靠投递 | `batches`、`steps`、`step_dependencies`、`step_attempts`、`outbox_events` |
| 04 | 来源及印花 | `collection_rules`、`source_items`、`source_images`、`designs`、`design_versions`、`design_faces`、`generation_jobs`、`generation_results` |
| 05 | 合规、审核与发号 | `inspection_policies`、`risk_terms`、`inspections`、`reviews`、`print_sequences`、`print_codes` |
| 06 | Excel 归档 | `archive_books`、`archive_exports`、`archive_entries` |
| 07 | 商品与规格 | `styles`、`style_versions`、`variants`、`template_sets`、`template_versions`、`template_slots`、`title_rules`、`products`、`product_images`、`production_skus`、`product_skus` |
| 08 | 外部操作与发布 | `external_calls`、`usage_events`、`publications`、`publication_attempts`、`publication_receipts` |
| 09 | 审计与历史导入 | `audit_events`、`legacy_mappings` |
| 10 | 权限与检查 | 补齐跨表组合约束、关键索引、RLS 策略及授权；开放服务流量前完成 |

关联目标的唯一键须先于引用它的外键建立。每次迁移在空库和上一版样本库分别演练，重跑 sqlc 生成及集成测试。已上线变更优先使用“新增兼容列 → 分批回填 → 校验 → 收紧约束 → 旧版退出后清理”的顺序；涉及正式印花号、回执与归档的回滚不能直接删表。

### 16.2 从现有桌面数据导入

现有 [store.mjs](../desktop/src/store.mjs) 管理本地 `workbench.json`，[workspace.mjs](../desktop/src/workspace.mjs) 聚合商品、草稿和任务。以下是导入策略，不假设已有生产数据或可以从旧店小秘记录推出妙手发布成功。

| 旧数据 | 目标位置 | 转换要求 |
| --- | --- | --- |
| 商品、颜色尺码、草稿 | `styles`、`style_versions`、`variants` 及未冻结商品 | 先按原始来源和旧 ID 建映射，不凭相同名称合并。资料不足时放在隔离导入区，不能伪造必填资料 |
| 图片文件及原始关联 | `assets`、`source_items`、`source_images` | 查验文件实际存在、字节摘要和类型，再上传并记录对象；不导入本地临时 URL 作为永久地址 |
| 已有印花号及归档 | `print_codes`、`archive_books`、`archive_entries` | 只有具备对应版本和有效审核依据时才并入正式链路。保留原编码文本，发现一号多图时隔离，不能自动重编号 |
| 旧任务与上架结果 | 导入报告、`legacy_mappings` 和可验证的业务记录 | 只迁移能核对来源及外部回执的结果；旧任务不直接重新入队，旧浏览器状态和账号秘密不导入 |

按一次导入一个 `import_run` 记录来源摘要、成功数、跳过数及冲突数。先对脱敏副本试跑，再冻结旧写入、做最终备份及增量核对。正式切换后只保留一个写入方。切换失败时先停止发布、核对已经发生的外部动作，再决定回退，不能通过重放旧任务恢复。

## 17. 数据保留、恢复与二期演进

- **保留：** 历史生产编码、审批证据、发布回执和仍有业务引用的对象不按临时缓存清理。按用途配置保留策略；会话过期、失败上传和过期投递事件独立清理，先检查活动任务和引用，再记录删除结果。保留期限按业务与合规要求设置。
- **备份：** 对 PostgreSQL 做定期备份，按实际恢复目标配置日志归档与时间点恢复。对象存储启用版本管理或独立备份，记录可核对的文件版本和摘要。备份与故障节点分离，只备数据库不能还原印花。
- **恢复：** 在隔离环境停止外部提交和调度，先恢复数据库、对象文件与必要配置，核对最近发号、工作簿版本、文件摘要和外部未决操作，再重建未完成的安全任务。核实没有缺图、错号或重复发布风险后恢复投递。
- **观测：** 监控连接等待、长事务、锁冲突、慢查询、到期未执行步骤、租约超时、未发事件、未知发布结果、归档失败和文件缺失。按实际增长对回执及审计等大表评估时间分区，重新核对唯一约束后再迁移。
- **二期：** 沿用组织、成员、设备及用量事件，另行扩展套餐、订阅、配额、支付和账单。先验证组织隔离、单租户资源上限和恢复能力，一期不预建完整商业计费体系。用量事件不是财务账本。

## 18. 验证清单与依据

以下为建库后的集成测试建议，不是已经执行的结果。涉及外部动作先使用模拟回执，正式联调遵循授权范围。

| 场景 | 输入或故障 | 数据库预期 |
| --- | --- | --- |
| 隔离 | 甲组织尝试引用乙组织店铺、文件或印花，连接复用后未设置组织 | 跨组织关联被拒；缺少上下文时不能读取另一组织记录 |
| 重复入池 | 同一任务消息消费两次 | 同一请求不增加第二份正式来源或重复生成请求 |
| 双面配对 | 10 张中仅 4 组完整，另 2 张为正面 | 只计 4 套；不完整版本不能冻结为双面成品 |
| 检查开关 S02 | 关闭印花检查、关闭专业服务、模拟请求超时 | 分别记录实际执行情况，不把未检测或失败写成检测通过 |
| 审核并发 | 两个请求同时通过同一版本；不同图案并行发号 | 同一版本只有一个最终决定与一个印花号，不同图案不撞号 |
| Excel 与编码 S05 | 工作簿被占用、写完上传但提交事务前中断 | 重试沿用原编号、原格位和旧的可下载版本，不重复写入，C、D 列不混淆 |
| 商品图 S03 | DPI 为 72、150 或越界；文件大小刚低于、等于 2M | 边界 DPI 可用，体积等于阈值不合格；透明生产图不沿用展示图限制 |
| SKU S04 | `DS01+black+100+@12588`、含前导零的编码以及跨模板复用 | 文本完整保留，查到对应印花版本；模板增加不重复发生产码 |
| 店铺库 S01 | 移除店铺后重新同步、重新添加 | 普通同步不恢复选用状态，显式重加复用原店铺标识，历史记录仍可查询 |
| 本地设备离线 | 执行权超时、新设备领取后旧设备迟交结果 | 旧代次不能覆盖新结果；存在外部提交意图的步骤先对账 |
| 两步选择与逐店重试 | 第 1 节图示 3 份稿选 5 格，只有 D02/C 明确失败再重试 | 5 条发布记录、6 次提交尝试；其余 4 条成功记录不变；未勾选的格没有任务 |
| 回执不明 | 请求已发但网络中断，随后收到延迟或重复回执 | 不切换浏览器重复提交；相同事件只记一次，不倒退到早期状态 |
| 队列恢复 | 业务提交后 Redis 不可用，投递成功但进程未回写 | 可补发，重复到达不重复执行业务副作用 |
| 迁移与恢复 | 同一份历史数据导入两次，再从备份恢复 | 业务记录数和关键映射稳定，能从生产 SKU 查到正确的图片和发布证明 |

**技术依据：** PostgreSQL 官方文档：[多列外键与约束](https://www.postgresql.org/docs/current/ddl-constraints.html)、[行级安全策略](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)、[部分索引](https://www.postgresql.org/docs/current/indexes-partial.html)、[SELECT 锁定子句](https://www.postgresql.org/docs/current/sql-select.html)。实施时以部署的 PostgreSQL 主版本和实际迁移测试结果为准。
