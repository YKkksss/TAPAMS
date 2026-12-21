# TASK-001 · ORC-01 · P07 混合素材离线评测

> **正式任务。** 先核对 [共用规范](../AGENTS.md)、[实时交接](./task.md)、[试跑索引](../tasks/TASK.md)。仅总览指定的执行人可接单，初次执行，不是整改。第 01～11 节发布后冻结。

## 01. 任务基本信息

- 提案：ORC-01；模块：P07 / POD-26；类型：开发及专项测试。GPT-1 派工及审查，OpenCode / DeepSeek-1 执行。派发：2026-12-21 00:28 UTC+8。Run：run_6ca2a2c655a3，任务：task_d389ccd4a658。非整改。
- 位置：`G:\code\projects\TAPAMS` 当前工作树，快照 `feature/remember-session@3fb390e`。HEAD 3fb390e20da672320ae7773370b3756b79ac8b3c。登记前 65 个修改项、744 个未跟踪文件、暂存区为空，含既有 desktop/workbench、tests/workbench、extraction 和协作资料；不得夹带或还原。第 08 节两个新路径派工前不存在。

## 02. 任务背景

工作台已能分印花和服装，历史有 4 张合成图和 5 张服装照的记录，缺可重复的混合评测。旧服装照不能证明真实印花的识别率。

## 03. 任务目标

提供可反复使用的离线评测命令，分别统计两种误判和复核数量。只验证测量方法，不调分类器，不以合成结果宣称客户验收。

## 04. 前置条件

无前序依赖。现有 `sharp` 及 `samples()` 生成器可定位。首轮只跑合成图片；未来实图需另行确认样本授权和人工标签。 已核对本机 Node 24.15.0 和现有源码；依赖可用性、分支和写入权在实际派发前再核。条件缺失交 GPT，不自行安装或变更环境。

## 05. 必读资料

[桌面规则](../desktop/AGENTS.md)、[开发计划](../docs/泰国服装POD系统-项目开发计划与进度追踪表.md)、[交接手册第 11～12 节](../docs/泰国服装POD系统-开发交接手册.md)、[分类器](../desktop/workbench/classify.cjs)、[用例](../desktop/tests/workbench/classify.test.mjs)、[合成样本](../desktop/tests/workbench/sourcing.mjs)、[测试计划 P07 专项](../docs/泰国服装POD系统-测试计划与验收追踪表.md)。

## 06. 详细任务内容

- R01：提供 `--synthetic` 和 `--manifest <本机清单>` 两种显式入口。后者读取 JSON 数组，每行含非重复匿名 id、相对文件名 file、人工标签 label（print 或 garment）；只读清单目录内 PNG/JPEG。测试用临时合成清单。
- R02：输出可解析 JSON，包含总数、有效/失败数、真实类别为行/预测为列的 2×2 计数、正确数、准确率、低分复核数及复核率。两项比率分母为有效数。逐项使用匿名 ID、标签、预测、置信分或失败码。
- R03：读取或解码失败单列；清单非法或有失败项时退出码非零。拒绝路径越界、无效标签和重复 ID。全失败时比率为 null，禁止输出路径、原始图片或凭据。

## 07. 技术实现要求

复用真实 `classify` 函数和现有 sharp 解码方式，传入原始宽高比，标明这是离线像素评测，非 Electron 全流程。不得按文件名、标签或序号猜预测。阈值严格小于 75，复核不是第三类。测试分别覆盖分类器和统计逻辑。

## 08. 修改范围

业务交付仅新增以下文件，不改其他文件；执行记录按正式交接规则另记。

- `desktop/tools/evaluate-sourcing.mjs`
- `desktop/tests/workbench/evaluate-sourcing.test.mjs`

## 09. 安全与授权边界

2026-12-21 用户明确确认三项试跑、当前工作树及分支、本项通过后由 GPT-1 单独本地提交。本项仅限本机离线合成样本，临时文件使用独占的系统临时目录。数据库结构和迁移、支付、登录权限、部署及其配置、合并主分支，遇到即停等用户确认。不联网、不使用客户素材、不发起真实操作。工人不暂存、不提交；审查通过后由协调者按索引限定路径提交。

## 10. 验收标准

| 编号 | 输入或操作 | 必须观测到的结果 |
| --- | --- | --- |
| AC01 | 运行合成入口两次 | 两类各 2 张、有效 4、失败 0，矩阵为 [[2,0],[0,2]]，准确率 1；两次统计相同。 |
| AC02 | 对统计函数输入两类各 2 条，预测各对一条，分数 74、75、80、60 | 矩阵四格均为 1，准确率 0.5，低分 2，复核率 0.5。 |
| AC03 | 一张正常、一张损坏，再测全部损坏 | 混合时有效 1、失败 1；全坏时有效 0、两率 null；均非零退出，不输出路径。 |
| AC04 | 临时清单分别含未知标签、重复 ID、越界路径；跑旧分类测试 | 三组拒绝，分类器原测试全部通过；无新依赖。 |

## 11. 测试要求

从 `desktop/` 用 PowerShell 7 执行，仅在正式派发后运行：

```powershell
node --test tests/workbench/classify.test.mjs tests/workbench/evaluate-sourcing.test.mjs
node tools/evaluate-sourcing.mjs --synthetic
```

附两次统计摘要、异常用例退出码和旧用例结果；缺少授权真实混合样本单独注明。 所有必测项均需断言，测试进程退出码 0，失败/跳过均为 0；预期失败的子场景由外层测试断言。成功、异常和取消均清理本次临时文件。报告命令、逐项实测、未测风险和文件清单。

## 12. 执行记录（仅 DeepSeek 追加）

在此节末尾按[模板](./template.md)追加执行记录。先在总览登记执行中；交回时更新总览当前派发、最新消息、索引、末尾日志，交 GPT-1 待审查，停止写入，并通过 Orca 回报。

```text
[2026-12-21 00:34 UTC+8][DeepSeek（执行）/ DeepSeek-1][TASK-001][执行完成，交回待审查]
分支、工作树、基线、前提核对：分支 feature/remember-session，工作树 G:\code\projects\TAPAMS，HEAD 3fb390e20da672320ae7773370b3756b79ac8b3c；暂存区为空；派工前既有 65 个修改项、744 个未跟踪文件保持未动；Node v24.15.0，desktop 既有 sharp 依赖可用，无新依赖。任务开始时第 08 节两个路径均不存在；仅新增这两个未跟踪文件，未暂存、未提交、未推送、未切换分支。登记及交回仅更新 task/task.md 与本文件第 12 节。
修改文件及每处行为变化（含新增、删除、生成文件）：
1. 新增 desktop/tools/evaluate-sourcing.mjs：
   - 提供显式入口 `--synthetic` 与 `--manifest <本机清单>`；参数缺失、冲突或未知时拒绝（退出码 2，stderr 输出无路径的 JSON 错误）。
   - 离线像素评测复用 workbench/classify.cjs 的真实 classify()；用 sharp 读取元数据并把图像解码为 96×96 RGBA 裸像素，传入原始 width/height 宽高比；sharp 限制 failOn:'warning'，校验 PNG/JPEG 格式、正尺寸及 ≤32000000 像素。输出 evaluation.kind='offline-pixel'、electronFlow=false 及说明，明确非 Electron 全流程。
   - 清单入口读取 JSON 数组，逐行校验非空匿名 id（非重复、无路径分隔符/控制字符）、label 仅 print/garment、file 为清单目录内相对 PNG/JPEG 路径；拒绝空清单、非数组、无效行、未知标签、重复 ID、越界/绝对路径、不支持扩展名，并用 realpath 再核对符号链接不越出清单目录。
   - 逐项读取失败记 read_failed、解码或分类失败记 decode_failed，与成功项分开统计；逐项仅输出匿名 id、label、status、prediction/confidence/review 或失败码，不输出 file、清单路径、图片字节或凭据。
   - 导出纯统计函数 summarizeEvaluations()：total、valid、failed、confusion{rows,columns,matrix}（真实类别 print/garment 为行、预测为列）、misclassifications（print_as_garment、garment_as_print）、correct、accuracy、reviewThreshold=75、reviewCount、reviewRate；准确率与复核率分母均为 valid，valid=0 时为 null；复核判定严格 confidence < 75，预测仍只有 print/garment 两类。
   - 存在失败项退出码 1，正常无失败退出码 0，清单或参数非法退出码 2；失败项存在时仍输出完整可解析 JSON。stdout 为纯 ASCII JSON，避免本机控制台编码影响解析。
2. 新增 desktop/tests/workbench/evaluate-sourcing.test.mjs：
   - 覆盖 AC01 合成入口两次运行及两次结果一致、AC02 统计函数与严格小于 75 边界、AC03 混合正常/损坏与全部损坏及读取失败、AC04 未知标签/重复 ID/越界路径/绝对路径拒绝，并补充清单正常退出 0、预测来自真实 classify 内容而非文件名/标签/序号的用例。
   - 测试临时目录使用系统临时目录下 mkdtemp 独占目录，成功、断言失败或异常均通过 finally 删除本轮目录；CLI 子进程返回码与 stderr 均被外层断言。
3. 未修改 classify.cjs、classify.test.mjs、sourcing.mjs 或其他业务、配置、迁移、文档文件；无删除、生成文件或新依赖。

逐项回应 Rxx / 问题编号：
R01：已提供 `--synthetic` 与 `--manifest <本机清单>` 两种显式入口；清单读取 JSON 数组，校验非重复匿名 id、相对 PNG/JPEG 文件名 file、label（print/garment），只读清单目录内文件，并拒绝未知标签、重复 ID、越界路径与绝对路径。
R02：stdout 输出可解析 JSON，含 total、valid、failed、confusion（真实类别为行、预测为列的 2×2 matrix）、correct、accuracy、reviewCount、reviewRate；两项比率分母为 valid；items 逐项给出匿名 ID、标签、预测、置信分或失败码，复核项另标记 review 布尔值且不产生第三类。
R03：读取失败（read_failed）与解码/分类失败（decode_failed）逐项单列并计入 failed；清单非法退出 2，有失败项退出 1；全失败时 accuracy 与 reviewRate 均为 null；输出不含路径、原始图片、base64、凭据；stderr 仅输出 error 与 reason 码，不含路径。
AC01：环境 Windows / PowerShell 7.7.0，工作目录 desktop；命令 `node tools/evaluate-sourcing.mjs --synthetic` 连续运行两次（另由新测试 spawn 两次比对）。预期：两类各 2、有效 4、失败 0、矩阵 [[2,0],[0,2]]、accuracy 1、两次统计相同。实测：两次退出码均为 0，两次完整 stdout 完全一致；每次 total=4、valid=4、failed=0、matrix=[[2,0],[0,2]]、correct=4、accuracy=1、reviewCount=0、reviewRate=0；items 为 synthetic-01 print→print@90、synthetic-02 print→print@82、synthetic-03 garment→garment@76、synthetic-04 garment→garment@76；无路径或图片泄漏。测试 AC01 通过。
AC02：环境同上；单元测试直接调用 summarizeEvaluations()，输入 4 条：label/prediction/confidence 为 print→print@74、print→garment@75、garment→print@80、garment→garment@60。预期矩阵四格均 1、accuracy 0.5、复核 2、复核率 0.5。实测：total=4、valid=4、failed=0、matrix=[[1,1],[1,1]]、print_as_garment=1、garment_as_print=1、correct=2、accuracy=0.5、reviewThreshold=75、reviewCount=2、reviewRate=0.5（75 未计复核，74/60 计入）。测试 AC02 通过。
AC03：环境同上；测试在独占临时目录写正常 PNG（samples()[0]）与损坏字节 broken.png，分别生成混合清单、全损坏清单及缺失文件清单并调用 CLI。预期：混合有效 1/失败 1；全坏有效 0/失败 1/两率 null；均非零退出且不输出路径。实测：混合场景退出码 1，stdout 解析 total=2、valid=1、failed=1、correct=1、accuracy=1、matrix=[[1,0],[0,0]]，正常项 status=ok 且 prediction=print，损坏项 status=failed、code=decode_failed；全坏场景退出码 1，valid=0、failed=1、correct=0、accuracy=null、reviewCount=0、reviewRate=null、matrix=[[0,0],[0,0]]，失败项 code=decode_failed；缺失文件场景退出码 1，failed=1、accuracy=null、reviewRate=null、code=read_failed。三组均断言 stdout/stderr 不含临时目录、清单名、图片文件名、盘符路径、data:image、base64 或原图 base64 片段。测试 AC03 两组通过。
AC04：环境同上；测试分别用含未知标签（label=shirt）、重复 ID（anon-dup 两次）、越界路径（../outside.png）与绝对路径的临时清单调用 CLI，并运行旧分类器测试。实测：四组均退出码 2、stdout 为空、stderr 为可解析 JSON，reason 依次为 invalid_label、duplicate_id、path_outside_manifest、path_outside_manifest，且不含临时路径/文件名；旧 classify.test.mjs 两条用例全部通过（透明/白底印花/上衣/裤子二分类，以及特征不足仍二选一、<75 复核、错误像素长度抛 integrity）；package.json 未改、无新依赖。测试 AC04 与补充用例全部通过。
测试命令与总结果：工作目录 desktop，执行 `node --test tests/workbench/classify.test.mjs tests/workbench/evaluate-sourcing.test.mjs`，进程退出码 0；tests 8、pass 8、fail 0、cancelled 0、skipped 0、todo 0（其中旧分类器 2 项、新评测测试 6 项，覆盖 AC01～AC04、读取失败、正常清单与内容驱动预测）。执行 `node tools/evaluate-sourcing.mjs --synthetic` 两次，退出码均为 0，统计摘要见 AC01。
未测试项及原因、风险、遗留问题、恢复条件：缺少授权的真实混合样本及人工标签，未运行真实图片评测，不能推断或宣称真实印花/服装识别率或客户验收；本次仅离线像素评测，未走 Electron 全流程/analyze() 及界面链路，也未改分类器或阈值；分类器仍是启发式规则，未来实图评测需另行确认样本授权、人工标注与独立验证集。仅在本机 Windows/Node 24.15.0 实测，未测其他平台。无功能阻塞遗留。
本次临时资源清理、提交情况：未联网、未使用客户素材、未启动服务或真实操作；测试临时目录均为系统临时目录下独占 `tapams-evaluate-*` 并由 finally 删除，收尾检查 `$env:TEMP` 下匹配目录数为 0；未执行 git add/stash/commit/push/分支切换，暂存区为空，任务新增文件仅 desktop/tools/evaluate-sourcing.mjs 与 desktop/tests/workbench/evaluate-sourcing.test.mjs 两个未跟踪文件。
交给哪位 GPT、需要其做什么：交 GPT-1 按第 13 节独立审查 TASK-001 的 AC01～AC04、实际差异与证据，结论写入第 13 节；DeepSeek-1 已停止写入，不自行标记完成、不提交、不启动下一项。
```

## 13. 审查记录（仅 GPT 追加）

尚未审查。按 AC 核对实际差异、测试断言和证据。

### 2026-12-21 00:38 UTC+8 · GPT-1 · 初审通过

- 复核 HEAD 3fb390e 及工作树状态，对照派发前清单，仅新增规定的两份业务文件与任务资料，暂存区为空；核对真实分类器调用、清单校验、统计逻辑与测试断言，未发现阻断项。
- 在系统临时副本复制本次文件与必要依赖，文件摘要与工作树一致。运行第 11 节 node --test 命令：8 通过、0 失败、0 跳过。另跑两次 --synthetic，退出 0，JSON 一致，临时副本已清理。
- AC01 通过：4 张有效、0 失败、矩阵 [[2,0],[0,2]]。AC02 通过：74/75 分界正确，复核率与正确率均为 0.5。AC03 通过：坏图、缺文件非零退出，全坏两率 null。AC04 通过：错标签、重复 ID、越界拒绝，旧测试通过。
- 结论：本地离线评测范围通过，无返工。仅合成样本，未验收真实识别率或 Electron 端到端表现。

## 14. 后续关联（仅 GPT 追加）

原始任务 TASK-001 / [ORC-01](../tasks/ORC-01.md)，初次执行，整改 0/2。

- 2026-12-21 12:03 UTC+8 GPT-1：初审通过，已本地提交 1ac949d2124ca160ea4244892cb25b46737c3c88，仅含第 08 节的两个新增文件。未推送、合并或部署。下一项 [TASK-002](./task002.md)。
