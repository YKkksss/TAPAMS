# TASK-002 · ORC-02 · 把选品确认意图转换为 P08 输入

> **正式任务。** 先读[共用规范](../AGENTS.md)、[实时交接](./task.md)和[试跑索引](../tasks/TASK.md)，仅总览指定的 DeepSeek-2 可接单，先登记执行中再开发。第 01～11 节发布后冻结。

## 01. 任务基本信息

- 原始任务：TASK-002 / ORC-02；模块：P07 → P08 / POD-29；类型：开发及专项测试。GPT-1 派工及审查，OpenCode / DeepSeek-2 执行。派发：2026-12-21 12:03 UTC+8。Run：run_6ca2a2c655a3，任务：task_cfe89acaa968。非整改。
- 位置：`G:\code\projects\TAPAMS` 当前工作树，分支 `feature/remember-session`，HEAD 1ac949d2124ca160ea4244892cb25b46737c3c88。暂存区为空，第 08 节两文件不存在。既有修改及未跟踪文件（含 desktop/extraction 原实现）全部只读，不得清理或提交。

## 02. 任务背景

当前 P07 只存处理意图。来源可能有多条意图，正背关系存在每条意图的 side 和 partner_id 中；不能按列表顺序猜面别。P07 允许的文件可能超出 P08 限制。

## 03. 任务目标

交付无网络、无数据库、无子进程的 TypeScript 转换函数。用真实返回结构的合成夹具验证，不改确认按钮或线上协议。

## 04. 前置条件

不依赖评测工具的输出；本次串行安排在 [TASK-001](./task001.md) 之后，前项已通过并提交 1ac949d。固定资料为本机模拟来源、意图 ID 和按 asset_id 映射的已授权原图字节。无需登录或访问数据库。 已核对本机 Node 24.15.0 和现有源码；依赖可用性、分支和写入权在实际派发前再核。条件缺失交 GPT，不自行安装或变更环境。

## 05. 必读资料

[桌面规则](../desktop/AGENTS.md)、[开发计划](../docs/泰国服装POD系统-项目开发计划与进度追踪表.md)、[交接手册第 11～12 节](../docs/泰国服装POD系统-开发交接手册.md)、[来源 SQL 的 FindSources](../server/db/queries/sources.sql)、[Confirm](../server/internal/sourcing/service.go)、[P08 类型](../desktop/extraction/index.ts)、[输入限制](../desktop/extraction/README.md)。

## 06. 详细任务内容

- R01：显式选择 intent ID，以来源最终 category、id、asset_id、intents 中的 id/route/count/side/partner_id 为准。生成可追溯的来源与资产映射和一个 PrintJob。不能默认取第一条意图。
- R02：direct + print → artwork（已确认的透明原稿）；extract + garment → photo。两者 count 均为 0。generate 单独返回“非本环节”，不隐式直通、不调用 AI。分类与历史意图冲突返回需复核。
- R03：独立单面保留 front 或 back；成套必须两条不同来源、同意图同路线、伙伴互指且正背各一。按正背排序，共用意图 ID 作 group_key；拒绝缺面、同面、错伙伴和混类。
- R04：用原始字节核对长度与 SHA-256，预检声明宽高和大小，拒绝缺失、零值、超限和不匹配。真实解码仍由现有提取器负责。

## 07. 技术实现要求

白名单构造 PrintJob，保留原字节，不透传路径、命令或模型参数。错误应能按类别断言。转换不能代替鉴权、质量判定或原图透明性检测。

## 08. 修改范围

业务交付仅新增以下文件，不改其他文件；执行记录按正式交接规则另记。

- `desktop/extraction/source-job.ts`
- `desktop/extraction/source-job.test.mjs`

## 09. 安全与授权边界

2026-12-21 用户确认本轮三项试跑、当前分支与工作树、每项通过后由 GPT-1 单独提交。本项仅限本机离线合成样本，临时文件使用独占的系统临时目录。数据库结构和迁移、支付、登录权限、部署及其配置、合并主分支，遇到即停等用户确认。不联网、不使用客户素材、不发起真实操作。工人不暂存、不提交；审查通过后由协调者按索引限定路径提交。

## 10. 验收标准

| 编号 | 输入或操作 | 必须观测到的结果 |
| --- | --- | --- |
| AC01 | 印花同时有 generate 和 direct，明确选后者，自动分类曾为服装 | 仅一个 artwork，side=back 时 face_mode=back；资产 ID、原字节和来源映射正确。 |
| AC02 | 双面服装，按背、正乱序输入，再倒序重放 | 均得到同一 pair 及按 front、back 排列的两个 photo，正确关联各自资产，无串图。 |
| AC03 | 缺背、双正、伙伴非互指、当前类别冲突、指定意图不存在、二创分别测试 | 均不给出可执行任务，可区分错误或跳过原因；无副作用。 |
| AC04 | 有效元数据分别测试 32 MiB、10000×2000；再测多 1 字节、5000×4001、10001×100、摘要或长度不符 | 等于上限允许；超过任一上限或校验不符拒绝，拒绝时不得交付部分任务。 |

## 11. 测试要求

从 `desktop/` 用 PowerShell 7 执行，仅在正式派发后运行：

```powershell
node --test extraction/source-job.test.mjs
```

附各类断言结果，特别说明正背映射、错误分类和边界测试；不回传图片字节。 所有必测项均需断言，测试进程退出码 0，失败/跳过均为 0；预期失败的子场景由外层测试断言。成功、异常和取消均清理本次临时文件。报告命令、逐项实测、未测风险和文件清单。

## 12. 执行记录（仅 DeepSeek 追加）

```text
[2026-12-21 12:10 UTC+8][DeepSeek（执行）/ DeepSeek-2][TASK-002][执行完成，交回待审查]
分支、工作树、基线、前提核对：分支 feature/remember-session，工作树 G:\code\projects\TAPAMS，HEAD 1ac949d2124ca160ea4244892cb25b46737c3c88；派发及接单时暂存区为空；工作区既有修改及未跟踪文件（含 desktop/extraction 原实现）保持未动；Node v24.15.0；任务开始时第 08 节两个路径均不存在，现仅新增这两个未跟踪文件，未暂存、未提交、未推送、未切换分支。登记执行中及交回待审查仅更新 task/task.md 与本文件第 12 节。
修改文件及每处行为变化（含新增、删除、生成文件）：
1. 新增 desktop/extraction/source-job.ts：
   - 导出纯同步转换函数 `buildSourceJob({sources, intentId, bytesByAssetId})`、可分类断言错误类 `SourceJobError`（`code`/`detail`）、上限常量 `MAX_SOURCE_BYTES=32*1024*1024`、`MAX_SOURCE_LONG_EDGE=10000`、`MAX_SOURCE_PIXELS=20_000_000` 及输入/输出类型。模块仅依赖 `node:crypto` 的 SHA-256 与类型导入 `./index.ts`，无网络、无数据库、无子进程、不解码图片。
   - 显式选择意图：`intentId` 缺失或空字符串抛 `INTENT_REQUIRED`；按来源列表收集该 ID 的所有意图记录（单面一条、正常成套两条），零条抛 `INTENT_NOT_FOUND`，超过两条或同一来源重复抛 `INTENT_AMBIGUOUS`；不默认取第一条意图。只按来源最终 `category`、`id`、`asset_id`、`sha256`、`size_bytes`、`width`、`height` 与 `intents` 的 `id`/`route`/`count`/`side`/`partner_id` 决策，忽略 `auto_category` 等历史分类字段。
   - R02 映射：`direct` 仅允许最终 `category=print` 且 `count=0`，输出 `kind='artwork'`；`extract` 仅允许最终 `category=garment` 且 `count=0`，输出 `kind='photo'`；`count` 非零抛 `COUNT_NOT_ZERO`。最终类别与历史路线冲突（如 garment+direct、print+extract、garment+generate）抛 `NEEDS_REVIEW`。`generate` 在类别路线一致时不读取原图、不产生任务，返回 `{status:'skipped', reason:'generate_out_of_scope', intent_id, source_id, asset_id}`，不隐式直通、不调用 AI。
   - R03 成套：单面保留 `front` 或 `back`，`face_mode` 为该面别且不设 `group_key`。成套要求两条不同来源记录、同一意图 ID、同类别同路线、伙伴 `partner_id` 双向互指、面别为一正一背；按 `front` 在前、`back` 在后排序，两个 item 共用意图 ID 作 `group_key`，`face_mode='pair'`。分别以 `MIXED_CATEGORY`、`MIXED_ROUTE`、`PARTNER_NOT_FOUND`、`PARTNER_INTENT_MISSING`、`PARTNER_NOT_MUTUAL`、`SAME_SOURCE`、`SIDE_MISSING`、`SAME_SIDE` 拒绝混类、混路线、缺背/缺伙伴、错伙伴/非互指、同面及缺面。
   - R04 字节与元数据预检：声明 `width`/`height`/`size_bytes`/`sha256` 缺失抛 `METADATA_MISSING`；零值抛 `METADATA_ZERO`；负数、非整数、非数字等抛 `METADATA_INVALID`；摘要格式非 64 位十六进制抛 `HASH_INVALID`。按 `asset_id` 取原图字节，缺失或非 Uint8Array 抛 `ASSET_BYTES_MISSING`；声明或实际大小超过 32 MiB 抛 `SIZE_LIMIT_EXCEEDED`；长边超过 10000 抛 `LONG_EDGE_EXCEEDED`；总像素超过 2000 万抛 `PIXEL_LIMIT_EXCEEDED`；实际字节长度与 `size_bytes` 不符抛 `SIZE_MISMATCH`；以原始字节计算 SHA-256，与声明值（不区分大小写）不符抛 `HASH_MISMATCH`。先用全部通过校验的结果构造任务，任一资产失败直接抛错，不交付部分任务。
   - 白名单构造：`PrintJob` 仅含 `face_mode` 与 `items`，每个 item 仅含 `asset_id`、原始 `bytes`（保留同一 Uint8Array 引用且不改动内容）、成套时 `group_key`、`side`、`kind`；不透传来源/输入中的路径、命令、模型、线程或额外字节。返回值 `status:'ready'` 时另带按 job.items 同序的 `sources` 与 `assets` 追溯映射（来源 ID、资产 ID、类别、意图 ID、路线、count、面别、partner_id、kind，以及摘要、大小、宽高）。转换不代替鉴权、质量判定、透明性检测或真实解码。
2. 新增 desktop/extraction/source-job.test.mjs：
   - 以 OpenAPI `SourceItem`/`intents` 真实返回结构的合成夹具（含 revision/name/auto_category/confidence/batch_id/channel/captured_at/confirmed_by 等字段，以及按 asset_id 映射的合成原始字节）覆盖 AC01～AC04、R02/R03 路线映射、成套印花、混类/混路线、数量非零、未显式选意图、缺失/零值元数据、摘要格式错误、白名单和输入不变性，共 17 项测试。
   - 测试全部在内存中完成，不读写临时文件或临时目录、不联网、不使用客户素材、不启动子进程；失败子场景由外层 `expectError` 断言 `SourceJobError.code`，预期跳过由 `status:'skipped'` 断言，未回传图片字节。
3. 未修改 index.ts、README.md、确认按钮、接口契约、线上协议、迁移、配置或其他业务文件；无删除、生成文件；无新依赖。

逐项回应 Rxx / 问题编号：
R01：显式 `intentId` 必填且按全来源精确匹配；不默认取第一条意图；只读取来源最终类别、来源/资产标识与意图的 id/route/count/side/partner_id；输出一个 PrintJob 及来源/资产追溯映射。
R02：direct+print → artwork，extract+garment → photo，两者强制 count 为 0；generate 不进入本环节并返回可区分跳过原因，不直通、不读原图、不调用 AI；类别与历史路线冲突统一抛 `NEEDS_REVIEW` 需人工复核。
R03：独立单面保留 front/back；成套验证两条不同来源、同一意图 ID、同类别同路线、伙伴互指且一正一背；按 front、back 排序并以共用意图 ID 作 group_key；缺面、同面、错伙伴、混类、混路线均拒绝。
R04：按原始字节核对实际长度与 SHA-256，预检声明宽高、大小、格式与上限；拒绝缺失、零值、负数/无效值、超限和不匹配；不解码图片，真实解码留给现有 P08 提取器；任一失败不返回任务。
AC01：环境 Windows / PowerShell 7.7.0、Node v24.15.0，工作目录 desktop；执行 `node --test extraction/source-job.test.mjs`（测试用例「AC01 显式选择 direct 印花意图，忽略旧自动分类并输出单张 artwork」）。夹具为 category=print、auto_category=garment、同时含 generate(count=6) 与 direct(count=0, side=back) 的印花来源，显式选 direct。预期仅 1 个 artwork、face_mode=back、资产 ID/原字节/来源映射正确。实测 status=ready，face_mode=back，items 长度 1，item 键恰为 asset_id/bytes/kind/side，asset_id 与来源映射一致，kind=artwork、side=back，bytes 与输入为同一引用且 SHA-256 一致；sources/assets 追溯对象的类别、意图 ID、路线、count=0、伙伴 null、摘要、大小、宽高均与夹具一致。
AC02：环境同上，用例「AC02 双面服装按背/正乱序及倒序输入均得到相同 pair、front/back 顺序与各自资产」。夹具为两条不同来源、同意图 ID 且伙伴互指的 garment+extract 正背套，分别按 [back, front] 与 [front, back] 输入。预期两种顺序输出相同 pair、front 在前后 back、无误配资产。实测两种输入结果深度相等；face_mode=pair；items 顺序为 assetA/front/photo 与 assetB/back/photo，group_key 均为共用意图 ID；front item 持有 front 原始字节引用、back item 持有 back 原始字节引用且互不相等、摘要各自匹配；sources 顺序及正背映射正确且 partner_id 分别指向对方来源。
AC03：环境同上，分别断言：① 缺背/缺伙伴/缺面——仅正面来源抛 `PARTNER_NOT_FOUND` 且无返回任务；伙伴来源存在但无配对意图抛 `PARTNER_INTENT_MISSING`；伙伴 side='unknown' 抛 `SIDE_MISSING`。② 双正——两条来源意图均为 front 且互指，抛 `SAME_SIDE`。③ 伙伴非互指/错伙伴——一条指向第三来源抛 `PARTNER_NOT_MUTUAL`；单面意图 partner_id 指向自身抛 `SAME_SOURCE`。④ 当前类别冲突——garment+direct、print+extract、garment+generate 均抛 `NEEDS_REVIEW`。⑤ 指定意图不存在/未显式选择——不存在的 UUID 抛 `INTENT_NOT_FOUND`；空 `intentId` 或省略字段抛 `INTENT_REQUIRED`，不默认取第一条意图。⑥ 二创——显式选 generate 返回 `status:'skipped'`、`reason:'generate_out_of_scope'`、对应 intent/source/asset ID，无 job/sources/assets 字段，空字节映射也不读取原图。另测成套混类抛 `MIXED_CATEGORY`、混路线抛 `MIXED_ROUTE`、非二创 count=2 抛 `COUNT_NOT_ZERO`；冻结输入调用失败后来源快照、字节映射及引用均未变化，结果变量保持 undefined（无副作用、无部分任务）。
AC04：环境同上。边界通过：① 声明 size_bytes=33554432、实际字节长度恰为 33,554,432 字节（32 MiB）的印花来源返回 ready，保留原字节引用，sources.assets 的 size_bytes=33554432 且摘要一致。② 独立用例声明 width=10000、height=2000（长边 10000、像素 20,000,000）返回 ready，kind=photo。边界拒绝：③ 33,554,433 字节（32 MiB+1，声明与实际一致）抛 `SIZE_LIMIT_EXCEEDED`。④ 5000×4001（20,005,000 像素）抛 `PIXEL_LIMIT_EXCEEDED`。⑤ 10001×100（长边 10001）抛 `LONG_EDGE_EXCEEDED`。⑥ 摘要不符抛 `HASH_MISMATCH`，长度声明不符抛 `SIZE_MISMATCH`，非 64 位十六进制摘要抛 `HASH_INVALID`。⑦ 缺失原图字节抛 `ASSET_BYTES_MISSING`；width/height/size_bytes/sha256 分别缺失抛 `METADATA_MISSING`；width=0、height=0、size_bytes=0 抛 `METADATA_ZERO`；width=-1 抛 `METADATA_INVALID`。⑧ 成套前项合法、后项摘要错误时抛 `HASH_MISMATCH` 且不返回部分任务。白名单补充用例断言路径、命令、模型、线程、输出目录、环境变量及来源中诱饵字节均未进入 PrintJob/映射/返回值。
测试命令与总结果：工作目录 desktop，执行 `node --test extraction/source-job.test.mjs`，进程退出码 0；tests 17、pass 17、fail 0、cancelled 0、skipped 0、todo 0。另以本地 TypeScript 编译器执行 `node_modules/.bin/tsc.cmd --noEmit --allowImportingTsExtensions --module nodenext --moduleResolution nodenext --target es2022 --strict --skipLibCheck extraction/source-job.ts` 退出码 0（未修改配置、未安装依赖）。
未测试项及原因、风险、遗留问题、恢复条件：本任务按 R04 仅做元数据预检与原始字节摘要/长度核对，未做真实图片格式、编码、损坏、透明性或质量检测，真实解码与提取仍由现有 P08 Python 提取器负责；未在 Electron/P07 页面、Confirm 提交链路或真实数据库/接口上联调（不在本次授权范围）；未运行本机 Python 提取器或实际生成 PrintJob 执行；未测试真实混合或客户素材（仅合成夹具）；转换不提供取消/异步路径，纯同步调用无临时资源需要清理；仅在 Windows/PowerShell 7、Node v24.15.0 实测。后续接入正式执行器时仍需宿主完成鉴权、原图获取、质量判定与取消/超时回收。
本次临时资源清理、提交情况：测试全程仅内存操作，未创建临时文件或临时目录；未联网、未使用客户素材、未启动服务、无收费或真实店铺操作；未执行 git add/stash/commit/push 或分支切换，暂存区为空；仅新增 desktop/extraction/source-job.ts 与 desktop/extraction/source-job.test.mjs 两个未跟踪文件，原工作区既有修改与未跟踪文件未被改动。
交给哪位 GPT、需要其做什么：交 GPT-1 按第 13 节独立审查 TASK-002 的 AC01～AC04、实际差异、错误分类与边界断言并裁定是否通过；DeepSeek-2 已停止写入，不自行标记完成、不提交、不启动下一项。
```

## 13. 审查记录（仅 GPT 追加）

尚未审查。按 AC 核对实际差异、测试断言和证据。

### 2026-12-21 12:13 UTC+8 · GPT-1 · 初审不通过

- F01（阻断本项，R01/R03、AC03）：[source-job.ts:189](../desktop/extraction/source-job.ts#L189) 同时把 null、undefined 转成没有伙伴。按 [契约 required](../docs/tapams.openapi.json#L8667) 及 [类型](../desktop/renderer/model.ts#L26)，partner_id 必须存在，可为 null。缺字段时无法判定是否有另一面，不能建立单面任务。
- 实测：用合法 ID、原图字节及相符摘要和尺寸，单条 garment 来源，选中 extract、count=0、side=front。省略该意图的 partner_id 实得 ready/front，显式 null 也为 ready/front，填写不存在的伙伴 ID 则为 PARTNER_NOT_FOUND。期望仅显式 null 允许独立单面；缺键或 undefined 应明确报错，不产生任务。现有测试第 35 行辅助函数默认补 null，未覆盖本例。
- 复核范围：派工前后仅两份新增业务文件及协作记录，HEAD 1ac949d，原要求未变。独立运行 node --test extraction/source-job.test.mjs，17 项通过，无失败或跳过；AC01、AC02、AC04 通过，AC03 存在上述缺口。未改业务代码，未提交。
- 整改：仅修正该字段的校验及回归测试，复验全部原项。原始输入必须能区分缺字段与显式 null，配对残缺仍拒绝，不能仅在测试构造器中修正。

## 14. 后续关联（仅 GPT 追加）

原始任务 TASK-002 / [ORC-02](../tasks/ORC-02.md)，初次执行，整改 0/2。

- 2026-12-21 12:14 UTC+8 GPT-1：F01 转 [TASK-003](./task003.md) 第 1 轮整改。原任务待整改，保留初审结论。

- 2026-12-21 12:20 UTC+8 GPT-1：F01 经 [TASK-003 第 13 节](./task003.md) 复验关闭，原始验收项全部通过。合并本轮整改为一次本地提交 edafdd096ccbff7d893a0a94a9f8f92113449245，未推送、合并分支或部署。
