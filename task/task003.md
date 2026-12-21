# TASK-003 · ORC-02 第 1 轮整改：明确区分缺失配对字段和单面

## 01. 任务基本信息

- 本任务是整改，不是 ORC-03。原始及上一任务：[TASK-002](./task002.md)，问题 F01，P08 / POD-29。原 ORC-02 累计第 1/2 轮。
- 2026-12-21 12:14 UTC+8 GPT-1 派工及审查，仍由 DeepSeek-2 执行。Orca Run run_6ca2a2c655a3，原派发 ctx_a18b11cd9db6。
- 同一工作树 G:\code\projects\TAPAMS，feature/remember-session，HEAD 1ac949d。仅改原来两个未跟踪业务文件，先看[通信总览](./task.md)并登记执行中，勿切分支。

## 02. 任务背景

[原任务第 13 节](./task002.md) F01：source-job.ts:189 把缺键和 undefined 当成 null。真实契约要求 partner_id 必填但可为 null，配对信息不完整时不应生成单面任务。

## 03. 任务目标

纠正该输入校验，增加回归测试，保留所有已通过行为。不得扩展到正式任务调度或下游执行。

## 04. 前置条件

原实现和测试在本地，原 17 项已通过。Node 24.15.0，现有依赖即可。确认本任务持权、工作树、文件与上次交回的一致；有冲突先阻塞。

## 05. 必读资料

[共用规范](../AGENTS.md)、[原任务全部要求及初审](./task002.md)、[试跑索引](../tasks/TASK.md)、[桌面规则](../desktop/AGENTS.md)、[来源字段契约](../docs/tapams.openapi.json#L8667)、[实际返回结构](../server/db/queries/sources.sql#L28)。

## 06. 详细任务内容

F01，阻断原 R01/R03、AC03。用一条具备合法资产、摘要、尺寸和原图字节的 garment 来源，指定 extract、count=0、side=front，完全省略意图的 partner_id，目前会返回 ready/front。只有明确传 null 才允许当独立单面。对缺字段及显式 undefined 拒绝并给可断言的校验错误。正常配对和指定伙伴但缺背面的处理必须保留。

## 07. 技术实现要求

修正实际转换入口，不能仅靠测试数据默认值。测试须让缺键与值为 undefined 的两类输入真正进入转换器，避免 makeIntent 默认补 null。保留原全部测试和原有类型契约。

## 08. 修改范围

仅可修改 desktop/extraction/source-job.ts 和 desktop/extraction/source-job.test.mjs；协作记录仅允许此文件第 12 节及总览交接，原编号不得再执行。

## 09. 安全与授权边界

沿用用户 2026-12-21 确认的试跑范围及 TASK-002 第 09 节，仅用本机合成输入。不得改数据库结构、支付、登录权限、部署配置，不部署或合并，不接触真实业务和外部服务。工人不暂存、不提交。复验通过后由 GPT-1 仅提交本项两文件一次。

## 10. 验收标准

- F01-A：缺键、显式 undefined 各自拒绝，不返回 PrintJob；显式 null 时合法单面成功。
- F01-B：非空伙伴缺面仍拒绝；正常正背两张保持原顺序、分组和追溯映射。
- F01-C：原 AC01～AC04 全部通过，二创跳过、错误分类、内容完整性和大小边界不退化。

## 11. 测试要求

在 desktop 下执行 `node --test extraction/source-job.test.mjs`，含原 17 项与新增回归，0 失败、0 跳过。沿用原任务执行记录里的 tsc --noEmit 检查。逐一说明改前改后、错误码、命令、退出码和残余风险。

## 12. 执行记录（仅 DeepSeek 追加）

```text
[2026-12-21 12:17 UTC+8][DeepSeek（执行）/ DeepSeek-2][TASK-003][整改完成，交回待复验]
分支、工作树、基线、前提核对：分支 feature/remember-session，工作树 G:\code\projects\TAPAMS，HEAD 1ac949d2124ca160ea4244892cb25b46737c3c88；登记前暂存区为空；原 TASK-002 两文件保持上次交回状态，无其他会话冲突改动；Node v24.15.0 与现有依赖可用。仅修改 desktop/extraction/source-job.ts 与 desktop/extraction/source-job.test.mjs；协作记录仅追加本文件第 12 节及更新 task/task.md 交接。未暂存、未提交、未推送、未切换分支、未启动 ORC-03。
修改文件及每处行为变化（含新增、删除、生成文件）：
1. 修改 desktop/extraction/source-job.ts：
   - `SourceJobErrorCode` 新增可断言错误码 `PARTNER_ID_MISSING`（未删除或改动既有错误码及类型，保持 `SourceIntent.partner_id: string | null` 必填可空契约）。
   - `readIntent`（现第 190～198 行）不再把 `null` 与 `undefined`/缺键合并：改用 `Object.hasOwn(intent, 'partner_id')` 检查；缺键或显式 `undefined` 抛 `PARTNER_ID_MISSING`（消息明确独立单面必须显式传 `null`）；仅显式 `null` 解析为无伙伴单面；非空字符串按伙伴来源 ID 处理；空字符串或其他类型仍抛 `INVALID_INTENT`。
   - 其余路线/类别/数量/面别校验、generate 跳过、成套互指与正背排序、`group_key`、追溯映射、字节摘要与长度/元数据上限、白名单构造和既有错误码均未改变。
2. 修改 desktop/extraction/source-job.test.mjs：
   - 调整 `makeIntent` 测试构造器，移除 `partner_id = null` 默认补值，改为按输入原样保留属性：不传即缺键、传 `undefined` 即显式 undefined、传 `null` 才为 null；既有所有合法单面/二创等夹具改为显式传 `partner_id: null`，使原 17 项继续按真实契约输入。
   - 新增 F01-A 回归测试：用合法资产、摘要、尺寸与原图字节的 garment 来源，route=extract、count=0、side=front；断言缺键夹具确无 `partner_id` 属性和显式 undefined 夹具确有该属性且值为 undefined；两者分别抛 `PARTNER_ID_MISSING` 且结果变量保持 undefined；显式 `null` 夹具成功返回 ready、`face_mode='front'`、单张 `photo`、原字节同引用与来源/资产映射，伙伴字段为 null；空字符串 partner_id 仍抛 `INVALID_INTENT`。
   - 新增 F01-B 回归测试：非空 `partner_id` 指向缺失伙伴来源时仍抛 `PARTNER_NOT_FOUND` 且不返回任务；正常正背成套按乱序 [back, front] 输入仍输出 `face_mode='pair'` 与 front、back 两张 photo，共用意图 ID 作 `group_key`，原字节引用、来源正背及伙伴互指、资产摘要/来源映射均正确。
   - 保留原 17 项测试及断言，新增 2 项，共 19 项；测试不创建临时文件或目录。

逐项回应 F01 / 验收标准：
F01-A：改前 `intent.partner_id === null || === undefined` 把缺键和显式 undefined 都转成 null，会输出 ready/front 单面任务；改后缺键与显式 undefined 均抛 `PARTNER_ID_MISSING`、不返回 PrintJob，仅显式 null 正常生成 front 单面 photo（测试「F01-A partner_id 缺键与显式 undefined 均拒绝，仅显式 null 可作独立单面」）。
F01-B：非空伙伴缺背/伙伴来源缺失仍抛 `PARTNER_NOT_FOUND` 且不返回部分任务；正常成套仍按 front、back 排序并保持共用意图 ID 分组与来源/资产追溯（测试「F01-B 非空伙伴缺面仍拒绝，正常正背保留排序、分组与追溯映射」及原 AC02/AC03 用例）。
F01-C：原 AC01～AC04、R02/R03 路线映射、成套印花、generate 跳过、需复核与错误分类、拒绝无副作用、32 MiB/10000×2000 等边界及白名单测试全部保留并通过，未发现退化。
测试要求与实测结果：工作目录 desktop，执行 `node --test extraction/source-job.test.mjs`，进程退出码 0；tests 19、pass 19、fail 0、cancelled 0、skipped 0、todo 0（原 17 项全部通过 + F01-A/F01-B 两项通过）。按原任务执行记录执行 `node_modules/.bin/tsc.cmd --noEmit --allowImportingTsExtensions --module nodenext --moduleResolution nodenext --target es2022 --strict --skipLibCheck extraction/source-job.ts`，退出码 0。改前改后关键行为：缺键由 ready/front 变为 `PARTNER_ID_MISSING`；显式 undefined 由 ready/front 变为 `PARTNER_ID_MISSING`；显式 null 仍为 ready/front photo；正常正背仍为 ready/pair；非空伙伴缺背仍为 `PARTNER_NOT_FOUND`。
本次临时资源清理、提交情况：测试全程仅内存操作，无临时文件/临时目录，无网络、无数据库、无子进程、无新依赖、未使用客户素材；未执行 git add/stash/commit/push 或分支切换，暂存区为空；仅修改原两文件并更新 task/task.md 与本文件第 12 节。
未测试项及原因、风险、遗留问题、恢复条件：沿用原任务范围，仅验证本机离线合成夹具与元数据/原始字节预检，未运行真实图片解码、未做 Electron/P07 确认链路联调、未使用真实样本或外部服务；JSON 响应不会携带 undefined，但显式 undefined 作为运行时输入已按要求拒绝；若上游构造意图对象遗漏 `partner_id`，当前设计会明确拒绝，需要上游按契约传 `null` 表示独立单面（契约本就要求该字段必填可空）。
交给哪位 GPT、需要其做什么：交 GPT-1 按 TASK-003 第 13 节复验 F01-A/F01-B/F01-C 及原 TASK-002 全部验收项，并裁定是否通过；DeepSeek-2 已停止写入，不自行提交或启动 ORC-03。
```

## 13. 审查记录（仅 GPT 追加）

待复验。

### 2026-12-21 12:19 UTC+8 · GPT-1 · 第 1 轮整改复验通过

- 对照初审快照：仅新增配对字段存在性判断、对应错误码及回归用例。既有 17 项测试保留，去掉测试构造器自动补 null 的行为。代码与测试范围符合原第 08 节。
- F01-A：独立使用原复现输入，缺键与显式 undefined 均抛 PARTNER_ID_MISSING，显式 null 返回 ready/front；非空伙伴不存在时为 PARTNER_NOT_FOUND。
- F01-B/C：复跑 node --test extraction/source-job.test.mjs，19 通过、0 失败/跳过；复跑第 12 节 tsc --noEmit 检查退出 0。原 AC01 直通及追溯、AC02 正背映射、AC03 错误分类和二创跳过、AC04 尺寸及字节完整性均通过。
- F01 关闭，关联原 TASK-002 通过。仅离线输入转换，未声称已运行真实提取或已接入桌面。

## 14. 后续关联（仅 GPT 追加）

原始任务与上次任务均为 [TASK-002](./task002.md)，原审查 F01 待复验。

- 2026-12-21 12:20 UTC+8 GPT-1：已关联关闭 TASK-002、TASK-003，提交 edafdd0，仅含原任务两文件。下一项 [TASK-004](./task004.md)。
