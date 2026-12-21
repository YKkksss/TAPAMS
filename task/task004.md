# TASK-004 · ORC-03 · 真实本机提取与候选结果校验

> **正式任务。** 先核对[共用规范](../AGENTS.md)、[实时交接](./task.md)和[试跑索引](../tasks/TASK.md)。仅总览指定的 DeepSeek-3 可接单，先登记执行中再开发。第 01～11 节发布后冻结。

## 01. 任务基本信息

- 原始任务：TASK-004 / ORC-03；模块：P08 / POD-29、POD-31；类型：开发及专项测试。GPT-1 派工及审查，OpenCode / DeepSeek-3 执行。派发：2026-12-21 12:20 UTC+8。Run：run_6ca2a2c655a3，任务：task_fc5f2f5e87a5。非整改。
- 位置：`G:\code\projects\TAPAMS` 当前工作树，分支 `feature/remember-session`，HEAD edafdd096ccbff7d893a0a94a9f8f92113449245。暂存区为空，第 08 节两文件不存在。既有修改及未跟踪文件（含 desktop/extraction 原实现）全部只读，不得清理或提交。

## 02. 任务背景

独立算法已经存在，但退出码为 0 仍可能没有有效候选，或者一套缺面。需要核实从来源意图到透明结果的真实本机链路。

## 03. 任务目标

接收 ORC-02 的输出，调用现有提取器，生成可追溯的本机结果摘要。只做本地模块和测试，不登记正式处理能力、不上传、不创建业务版本、不自动审核。

## 04. 前置条件

[TASK-002](./task002.md) 及其整改 [TASK-003](./task003.md) 已通过并提交。当前工作树有 `data/cpu-cutout-01/.venv/Scripts/python.exe`，实际导入待验证。使用现有 Python CPU 规则模式、2 线程，无模型下载。缺依赖必须阻塞，不能改成跳过。 已核对本机 Node 24.15.0 和现有源码；依赖可用性、分支和写入权在实际派发前再核。条件缺失交 GPT，不自行安装或变更环境。

## 05. 必读资料

[桌面规则](../desktop/AGENTS.md)、[开发计划](../docs/泰国服装POD系统-项目开发计划与进度追踪表.md)、[交接手册第 11～12 节](../docs/泰国服装POD系统-开发交接手册.md)、[真实入口](../desktop/extraction/index.ts)、[报告说明](../desktop/extraction/README.md)、[合成图和断言参考](../desktop/extraction/test_pipeline.py)、[原入口测试](../desktop/extraction/index.test.mjs)。

## 06. 详细任务内容

- R01：连接 ORC-02 与 createPrintExtractor，使用受信任宿主提供的 Python 和新输出目录，传递取消信号。真实用例运行现有 Python，不修改算法。
- R02：读取实际 report 的 excluded、groups、inputs、selected、reasons；用选中目录匹配输入，返回意图、来源、资产、面别、状态、原因、位置和独立透明 print.png 引用。禁止选用预览图、越界路径或非本次文件。
- R03：只有面别与资产完整匹配才可报告完整候选；review 不升级，failed、空组、缺文件、缺面不可报告成功。保留可用诊断，不把结果当作审核或入库凭证。

## 07. 技术实现要求

复用已有输入、报告和 AbortSignal 机制。宿主管理独立输出目录，测试最终清理。允许用构造的异常报告验证错误路径，但正常流程必须跑真实 Python，并重新解码输出像素。

## 08. 修改范围

业务交付仅新增以下文件，不改其他文件；执行记录按正式交接规则另记。

- `desktop/extraction/source-result.ts`
- `desktop/extraction/source-result.test.mjs`

## 09. 安全与授权边界

2026-12-21 用户确认本轮三项试跑、当前分支与工作树、每项通过后由 GPT-1 单独提交。本项仅限本机离线合成样本，临时文件使用独占的系统临时目录。数据库结构和迁移、支付、登录权限、部署及其配置、合并主分支，遇到即停等用户确认。不联网、不使用客户素材、不发起真实操作。工人不暂存、不提交；审查通过后由协调者按索引限定路径提交。

## 10. 验收标准

| 编号 | 输入或操作 | 必须观测到的结果 |
| --- | --- | --- |
| AC01 | 合成透明圆环作为单张背面印花 direct，走 ORC-02 和真实提取器 | 背面与资产映射正确，透明 PNG 的尺寸和解码后 RGBA 与原稿一致，位置为空，不误记为审核通过。 |
| AC02 | 按 test_pipeline.py 的 sample() 合成衣身和圆环，正面 extract | 真实生成可解码透明 PNG，存在透明和非透明像素，保留 source_placement 及实际状态；不是整张衣身或回贴图。 |
| AC03 | 两张可区分的透明原稿按背、正传入，真实运行 pair | 两个独立 print.png，像素特征和前后资产逐一对应；去掉任一面或选中文件再校验，不得报告完整套。 |
| AC04 | 空组选中、review、failed、越界目录、预先取消、重复使用已有目录 | 无伪成功或覆盖，review 保留原因，取消可识别；临时目录清理后无遗留。 |

## 11. 测试要求

从 `desktop/` 用 PowerShell 7 执行，仅在正式派发后运行：

```powershell
$env:P08_PYTHON = (Resolve-Path -LiteralPath '../data/cpu-cutout-01/.venv/Scripts/python.exe').Path
node --test extraction/source-job.test.mjs extraction/source-result.test.mjs
& $env:P08_PYTHON -B -m unittest extraction.test_pipeline
```

仅在本轮测试进程设置变量。附真实进程、输出数量、面别、尺寸、像素、位置和失败路径证据。 所有必测项均需断言，测试进程退出码 0，失败/跳过均为 0；预期失败的子场景由外层测试断言。成功、异常和取消均清理本次临时文件。报告命令、逐项实测、未测风险和文件清单。

## 12. 执行记录（仅 DeepSeek 追加）

按[模板](./template.md)在此追加执行记录。结束写操作后更新总览交回 GPT-1 待审查，再按 Orca 要求回报 worker_done。

```text
[2026-12-21 12:28 UTC+8][DeepSeek（执行）/ DeepSeek-3][TASK-004][执行完成，待审查]
分支、工作树、基线、前提核对：工作树 G:\code\projects\TAPAMS，分支 feature/remember-session，基线 edafdd096ccbff7d893a0a94a9f8f92113449245，派工前暂存区为空、两目标文件不存在、既有修改及未跟踪文件均未纳入；核对写入权属 DeepSeek-3 与 TASK-004，先登记执行中再写入。本机 Node v24.15.0、Python 3.13.12（data/cpu-cutout-01/.venv/Scripts/python.exe），OpenCV 5.1.0、NumPy 2.5.5、Pillow 13.0.0 可导入；使用现有 CPU 规则模式、2 线程，未传 models、未联网、未安装依赖。
修改文件及每处行为变化（含新增、删除、生成文件）：业务交付仅新增 2 文件，未改其他业务文件，未暂存、未提交、未切分支。
- desktop/extraction/source-result.ts（新增）：export SourceResultError（INVALID_RUNTIME / INVALID_JOB / INVALID_OUTPUT / OUTPUT_EXISTS / INVALID_REPORT / REPORT_MISMATCH / UNSAFE_DIRECTORY）、runSourceResult、validateSourceResult 及结果类型。runSourceResult 接收 ORC-02 的 SourceJobResult、宿主提供的 python/models/threads 与输出目录及 AbortSignal；skipped 结果不启动提取器且不触碰输出；ready 结果先校验运行时和新输出目录（lstat 拒绝已存在路径与符号链接），默认 2 线程调用现有 createPrintExtractor（未修改 index.ts/pipeline.py 等算法），提取后调用同一校验入口。validateSourceResult 只读取 report 的 version/excluded/groups/inputs/selected/reasons，逐项核对 group_key、输入 index/asset_id/side 与 ORC-02 job/traces 映射；selected 仅接受输出根下安全单层目录名，任何分隔符、盘符、绝对路径、..、预览文件名（含 slash 的 01-back/dark.png）直接抛 UNSAFE_DIRECTORY；只读取并重新校验目标目录内独立 print.png（非符号链接、SHA-256 匹配 report.png_sha256、PNG 签名及 IHDR 8-bit RGBA），计算尺寸并返回 ResultFileRef{path,relative_path,directory,sha256,bytes,width,height}。返回意图/来源/资产/面别/状态/reasons/crop/source_placement/issues；只有报告 candidate、reasons 为空、每张预期资产与面别均映射到 verified print.png、无 excluded 且无校验问题时 status='candidate' 且 complete=true；报告 review/failed 保持原状态与 reasons、complete=false；候选矛盾/空选中/空 groups/缺文件/摘要不符降级为 invalid 并保留诊断，候选缺失报告面别时不升级；结果固定 audit_status='not_reviewed'、persisted=false，明确不表示审核通过或入库。验证过程中不修改输出目录，失败/取消由宿主清理本次目录。
- desktop/extraction/source-result.test.mjs（新增）：仅合成样本、系统独占临时目录 mkdtemp，全部用真实 Python 子进程运行正常路径并用 Node 自实现 PNG 编码/解码重新读取输出像素；每例 finally 删除临时根目录并断言不存在。
逐项回应 R01～R03：
- R01：runSourceResult 串联 buildSourceJob 的 ReadySourceJob 与 createPrintExtractor，使用宿主 Python、独立新输出目录和取消信号；正常用例均真实启动 Python（Node 结果单文件 9 例耗时约 4.25s，含 7 次真实提取），未改算法。
- R02：仅按 selected 读取 report.inputs[].directory 对应的 print.png，不读取 dark/light/location/overlay 作为结果；越界与预览路径拒绝，非本次文件/摘要不符拒绝；返回映射、状态、原因、crop/source_placement 与独立引用。
- R03：候选完整才 complete=true；review/failed/空选中/空组/缺面/缺文件/摘要不符/越界均不产生完整候选；review 原因原样保留；结果带 audit_status='not_reviewed' 与 persisted=false。
AC01：合成透明圆环（220×200，RGBA 外环 (220,75,110,255)、中心透明）作为单张背面 direct 印花，经 buildSourceJob（face_mode=back）与 runSourceResult 真实运行。结果 status=candidate、complete=true、audit_status=not_reviewed、persisted=false；1 个输出引用 01-back/print.png（220×200），解码 RGBA 与原稿逐字节一致，透明 25176 像素、不透明 18824 像素，中心 (110,100) RGBA=[0,0,0,0]，外环 (110,30)=[220,75,110,255]，source_placement=null，crop=[0,0,220,200]，意图 intent-direct、来源 source-back、资产 asset-back、面别 back 均对应；同目录 dark/light 预览未进入引用，report.json 中 excluded=[]、group selected=['01-back']、png_sha256 与实测 SHA-256 一致。
AC02：按 test_pipeline.py sample() 像素一致合成 360×480 衣身（背景 245、布色 (80,116,170)、白色圆环 R66/内孔 R22）并作为正面 extract，真实运行结果 status=candidate、complete=true、report_version=p08-cpu-1；输出 01-front/print.png 解码 137×137 RGBA，crop=[112,142,249,279]，source_placement={x:0.2350597609561753,y:0.24352331606217617,width:0.5298804780876494,height:0.344559585492228,rotation_deg:0}；像素总 18769、透明 6613、不透明 12156、半透明 0，中心圆孔 alpha=0，存在高亮白色不透明印花像素；尺寸与裁框严格小于整张衣身，且 print.png 与 overlay.png 摘要不同、location.png 存在但不作结果引用。
AC03：两张可区分透明原稿（正面 220×200 圆环 (220,75,110)，背面 180×160 圆环 (40,200,90)）经 ORC-02 双面 direct pair（job 自动排序 front,back）真实运行。结果 status=candidate、complete=true；输出 2 个独立引用 01-front/print.png（220×200，透明 25176/不透明 18824）与 01-back/print.png（180×160，透明 19472/不透明 9328），两路径与 SHA-256 不同；解码像素分别与原稿逐字节一致，front 对应 asset-front/source-front、back 对应 asset-back/source-back，source_placement 均为 null，report.selected=['01-front','01-back']。复验篡改：去掉背面 selected 后 status=invalid/complete=false、missing_sides=['back']、issues 含 candidate_missing_sides:back，背面条目 not_selected 且 print=null；去掉背面 input 行后 status=invalid、issues 含 selected_unmapped:01-back 与 input_missing:1、背面条目 missing；隔离副本删除背面 print.png 后 status=invalid、issues 含 selected_file_missing:01-back、仅正面 ref 保留；隔离副本用正面 print.png 覆盖背面后 status=invalid、issues 含 selected_hash_mismatch:01-back、背面 print=null；选中 01-back/dark.png 抛 UNSAFE_DIRECTORY；构造 review 报告保留 reasons=['manual_check']、status=review、complete=false（不升级）。
AC04：
- 空组选中/空组/越界/预览：基于真实输出篡改 report。selected=[] 时 status=invalid、complete=false、issues 含 candidate_missing_sides:back 与 candidate_incomplete、无 print 引用；groups=[] 时 status=invalid、complete=false、report_status=null、issues 含 group_missing 与 input_missing:0；9 个越界/可疑 selected（../escape、..\escape、01-back/../../escape、/tmp/outside、C:\outside、01-back/print.png、01-back/dark.png、..、.）全部抛 SourceResultError UNSAFE_DIRECTORY；selected='dark.png' 与 'print.png' 返回 invalid、selected_unmapped、零 print 引用。
- 真实 review：双面 garment extract 套装中背面字节为不可解码合成数据（362 字节占位），真实提取后 report excluded=[{index:1,reason:'decode_error'}]，group status=review、reasons=['missing_face']；结果 status=review、complete=false、audit_status=not_reviewed、persisted=false，保留 excluded.asset_id=asset-back/side=back 及 decode_error，已选正面 01-front/print.png 与 source_placement 仍保留作诊断，missing_sides=['back']、missing_asset_ids=['asset-back']。
- 真实 failed：200×200 纯色合成衣身正面 extract，结果 status=failed、complete=false、reasons=['no_candidate','missing_face']、selected=[]；条目 not_selected、reasons=['no_print']、print/crop/source_placement=null；输出目录仅 report.json。
- 预先取消：AbortController 先 abort 后调用，拒绝错误 name=AbortError，输出目录未创建，测试临时根目录条目 0，系统临时目录中 tapams-extract-* 暂存目录新增 0。
- 重复使用已有目录：对含哨兵 report.json/01-back/print.png 的既有目录运行，抛 SourceResultError OUTPUT_EXISTS，哨兵内容不变；真实成功生成 candidate 后再次对同一目录运行同样抛 OUTPUT_EXISTS，01-back/print.png SHA-256 不变，目录仅 01-back 与 report.json。
- ORC-02 skipped（generate）不启动提取器、不创建输出，返回 status=skipped/complete=false/audit_status=not_reviewed/persisted=false/output=null。
测试命令与环境（工作目录 desktop/，PowerShell 7，仅本轮进程设置 P08_PYTHON）：
  $env:P08_PYTHON = (Resolve-Path -LiteralPath '../data/cpu-cutout-01/.venv/Scripts/python.exe').Path
  node --test extraction/source-job.test.mjs extraction/source-result.test.mjs
  & $env:P08_PYTHON -B -m unittest extraction.test_pipeline
实测结果：Node 命令退出码 0，tests 28 / pass 28 / fail 0 / cancelled 0 / skipped 0 / todo 0（source-job 19 项原有全部通过，source-result 9 项含真实 Python 与像素解码全部通过），duration_ms 4188.8579；Python 命令退出码 0，Ran 18 tests in 1.908s，OK。另运行 npx tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --strict --skipLibCheck extraction/source-result.ts extraction/source-job.ts extraction/index.ts，退出码 0。结束后检查系统临时目录无 p08-source-result-*、tapams-extract-*、p08-probe-* 遗留（NO_LEFTOVER）。
未测试项及原因、风险、遗留问题、恢复条件：未使用客户素材、真实店铺、网络、模型权重或 --models（任务仅授权本机合成样本与规则模式）；未接入桌面页面、任务中心、存储、版本审核或正式生产，数据库/迁移、支付、权限、部署配置均未涉及未改动；未测进程中途强制取消后的系统级残留（仅验证预先取消路径，由现有 extractor finally 与宿主目录清理保证）；未测跨进程并发篡改输出文件竞态（读取后立即计算 SHA-256/PNG 校验，输出目录由宿主独占管理）。本模块是结果摘要校验，不替代后续独立审核、版本入库或真实授权样本评测。
本次临时资源清理、提交情况：所有测试临时根目录均在 finally 递归删除并断言不存在，Python 提取器输入暂存与输出 staging 无遗留；未安装依赖、未联网、未暂存、未提交、未切换分支、未合并/推送/部署。
交给哪位 GPT、需要其做什么：交 GPT-1 待审查。请独立核对工作树新增两文件与实际差异、上述 AC01～AC04 证据并复跑测试，审查结论追加第 13 节；通过后由 GPT-1 按索引仅提交本任务新增路径。
```

## 13. 审查记录（仅 GPT 追加）

尚未审查。按 AC 核对实际差异、测试断言和证据。

### 2026-12-21 12:34 UTC+8 · GPT-1 · 初审不通过

- F01（阻断 R02/R03、AC03）：[输入映射](../desktop/extraction/source-result.ts#L264) 未核对字节与资产摘要；[报告行](../desktop/extraction/source-result.ts#L332) 未保留 Python 实际输入 sha256，[结果匹配](../desktop/extraction/source-result.ts#L564) 只核对 ID、面别等。png_sha256 校验的是输出，不是原图。
- 复现 A：用两张 240×240 红、蓝透明圆环，经 buildSourceJob 建立合法正背套后，互换两项 bytes，保留原资产追溯信息。真实运行 runSourceResult 返回 candidate、complete=true，错误地把互换后的图当成本套正确资产。
- 复现 B：正常输出及报告不动；用同样标识和面别、互换原图后重新生成的另一份合法输入调用 validateSourceResult。报告两行 sha256 与目标两项 assets.sha256 比较均为 false，仍返回 candidate、complete=true。应明确拒绝或标为不完整，不能交付错面引用。
- 复测：在独立临时副本用现有 Python、CPU 规则模式，按第 11 节执行，Node 28 通过、Python 18 通过，另跑 TypeScript 严格无输出检查通过。AC01、02、04 通过，AC03 正常双面通过但存在上述阻断。独立复现仅用合成图，临时目录已清理。仅原指定两业务文件及交接资料有新增，未提交。

## 14. 后续关联（仅 GPT 追加）

原始任务 TASK-004 / [ORC-03](../tasks/ORC-03.md)，初次执行，整改 0/2。

- 2026-12-21 12:35 UTC+8 GPT-1：F01 转 [TASK-005](./task005.md) 第 1 轮整改。保留初审记录，原项待整改。

- 2026-12-21 12:41 UTC+8 GPT-1：原 F01 经 [TASK-005 第 13 节](./task005.md) 复验关闭，原验收项通过，含整改合为一次本地提交 7a617d599910d309c01a9eef419210284fb20038。未合并、推送或部署。
