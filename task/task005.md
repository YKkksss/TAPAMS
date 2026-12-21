# TASK-005 · ORC-03 第 1 轮整改：验证候选对应的原图

## 01. 任务基本信息

- 原始任务与上一任务：[TASK-004](./task004.md)，P08 / POD-29、POD-31；原 ORC-03 整改 1/2。之前仅有一次交权更正，不属于开发返工。
- 2026-12-21 12:35 UTC+8 GPT-1 派工及审查，原 DeepSeek-3 执行。Orca Run run_6ca2a2c655a3。工作树 G:\code\projects\TAPAMS，feature/remember-session，HEAD edafdd0。两份未跟踪的原任务交付文件已存在，不动其他历史差异。

## 02. 任务背景

[原审查第 13 节](./task004.md) F01 阻断 R02、R03 和 AC03。源图身份没有和真实字节及 Python 输入摘要绑定，导致正背交换后仍可报告完整套。

## 03. 任务目标

避免错误原图通过运行及离线复核两条路径被认作本次资产。仅局部修复，保留正常单面与成套行为、失败诊断及取消处理。

## 04. 前置条件

沿用原任务的本机 CPU 规则模式、现有 Python 和合成样本。先读实时交接并登记执行中；不得换分支或安装依赖。原两文件和上轮报告可用，必要条件变化先阻塞。

## 05. 必读资料

[共用规范](../AGENTS.md)、[实时交接](./task.md)、[原始任务及初审](./task004.md)、[桌面规则](../desktop/AGENTS.md)、[输入追溯](../desktop/extraction/source-job.ts)、[Python 输入摘要](../desktop/extraction/source.py)、[输出报告](../desktop/extraction/pipeline.py)。

## 06. 详细任务内容

- F01-A：构造两种不同颜色的合成透明原稿，跑 buildSourceJob 后对调 items 的 bytes，保留来源和资产元数据。原 runSourceResult 仍返回 candidate/true，应明确拒绝，不能返回错配的有效候选。
- F01-B：两组分别通过 buildSourceJob，所有标识和面别相同，但第二组正背原图内容相反。用第一组的真实输出和原始报告，配第二组的 sourceJob 调用 validateSourceResult。原实现仍返回 candidate/true；应拒绝或明确标为不完整，无错面可用引用。

## 07. 技术实现要求

按资产映射核对原始字节长度、摘要和报告 inputs 对应行的 sha256。不可用输出 png_sha256 代替输入 sha256；保留现有输出校验。候选输入摘要缺失或无效时不得放行。真实排除项没有输入行时保留原原因，不将 review、failed 自动升级。

## 08. 修改范围

仅 desktop/extraction/source-result.ts 及 desktop/extraction/source-result.test.mjs；本文件第 12 节及总览按交接规范更新。禁止改 ORC-02、Python、依赖、原任务要求或其他文件。

## 09. 安全与授权边界

沿用用户 2026-12-21 本轮确认和 TASK-004 第 09 节，仅本机合成样本与独立临时目录。禁止数据库结构、迁移、支付、登录权限、部署及配置、合并、真实业务和外部传输。工人不暂存不提交，GPT 复验通过后才提交两文件一次。

## 10. 验收标准

- F01-A：运行入口实际传入字节被换、长度不符均拒绝；正常原图仍通过。
- F01-B：另一套报告与当前原图摘要不符、候选输入 sha256 缺失或错误均不得返回完整成功；不暴露错配的选中引用。
- F01-C：原 AC01～AC04 全部回归通过，含双面实际像素、位置、损坏/缺面、取消和禁止覆盖。

## 11. 测试要求

在 desktop 下按 TASK-004 第 11 节执行 Node 两套测试及 Python unittest，复跑 tsc --noEmit。保留原断言，补充以上两类真实复现回归，0 失败/跳过，列明实际结果及清理情况。

## 12. 执行记录（仅 DeepSeek 追加）

在此节追加证据。完成时同次更新 task/task.md 的状态为待审查、当前负责人 / 唯一写入人为 GPT-1、最新消息、索引和末尾日志；停写并回报 worker_done。

```text
[2026-12-21 12:38 UTC+8][DeepSeek（执行）/ DeepSeek-3][TASK-005][第 1/2 轮整改完成，待复验]
分支、工作树、基线、前提核对：工作树 G:\code\projects\TAPAMS，分支 feature/remember-session，基线 edafdd096ccbff7d893a0a94a9f8f92113449245，派工前暂存区为空；核对写入权属 TASK-005 / DeepSeek-3 后登记执行中再修复。本机 Node v24.15.0、Python 3.13.12（data/cpu-cutout-01/.venv/Scripts/python.exe），沿原 CPU 规则模式、2 线程，无 models、未联网、未安装依赖。
修改文件及每处行为变化：仅修改原两业务文件（均为未跟踪既有新增文件），未改 ORC-02、Python 算法、测试算法或依赖，未暂存、未提交、未切分支。
- desktop/extraction/source-result.ts（修改）：新增错误码 SOURCE_MISMATCH；从 source-job.ts 复用 MAX_SOURCE_BYTES。readReadyJob 现校验 assets[i].sha256 为 64 位十六进制、size_bytes 为 1..32 MiB 的有效整数，并按资产顺序核对本次实际传入 item.bytes 的 byteLength === asset.size_bytes 及 SHA-256 === asset.sha256；运行入口 runSourceResult 与复核入口 validateSourceResult 都先经过该检查，错配在启动 Python/创建输出前抛 SOURCE_MISMATCH。报告解析新增 inputs[].sha256（Python source.read 的实际输入摘要，独立于输出 png_sha256）；ExpectedItem 携带资产 sha256；每行核对报告 sha256 缺失（input_sha256_missing:<index>）、格式无效（input_sha256_invalid:<index>）或与当前资产摘要不符（input_sha256_mismatch:<index>），任一不匹配即加入行 mismatch，使该行不被视为有效选中输入、不产生 print 引用、不进入 group.selected，candidate 分支降级 invalid 且 complete=false，并保留已有 selected_invalid_input / candidate_incomplete 等诊断；原有 print.png 的 png_sha256 输出校验、PNG/透明 RGBA/路径/目录安全检查全部保留，png_sha256 不代替输入 sha256。真实 excluded 项无输入行时不新增输入要求，原 reason 保留；review/failed 不升级。
- desktop/extraction/source-result.test.mjs（修改）：原 9 项断言全部保留，新增 F01-A、F01-B 两项真实/复核回归（合计 11 项）。
F01-A 实测：用 220×200 红环与 180×160 绿环经 buildSourceJob 建立合法正背 pair（assets 摘要不同），仅构造改动 items：正背 bytes 互换、首项 bytes 截断 1 字节、首项 bytes 同长度翻转 1 字节而 assets/sources 元数据不变。三种输入经 runSourceResult 均在启动提取前抛 SourceResultError code=SOURCE_MISMATCH，未创建输出目录，临时根目录条目为 0；原 sourceJob 未被构造改动，正常原始同一 pair 真实运行仍 candidate/complete=true。用互换/截断副本配正常真实报告调用 validateSourceResult 同样抛 SOURCE_MISMATCH。
F01-B 实测：第一组（红环正面、绿环背面）真实运行得 candidate/complete=true，report 两行 sha256 分别等于第一组 assets 的对应摘要；第二组通过 buildSourceJob 使用完全相同 source/asset/intent ID、面别与意图，但正面内容改为绿环、背面改为红环（第二组 assets[0].sha256 === 第一组 assets[1].sha256，反之亦然）。用第一组真实输出与原始报告配第二组 sourceJob 调用 validateSourceResult：status=invalid、complete=false、group.selected=[]、missing_sides=['front','back']，issues 含 input_sha256_mismatch:0、input_sha256_mismatch:1、selected_invalid_input:01-front、selected_invalid_input:01-back、candidate_incomplete；两项 entries 均 status=invalid、directory=null、print=null，无错面引用。移除报告两行 sha256：status=invalid、complete=false、selected=[]，issues 含 input_sha256_missing:0 与 :1，两 entries 均 invalid 且 print=null。首行 sha256 改为 'not-a-sha256'：status=invalid、complete=false，issues 含 input_sha256_invalid:0，正面 entry invalid/print=null 且 group.selected 不含 01-front，仅保留仍匹配的背面独立引用作诊断；首行改为 64 位错误摘要 'f'×64：status=invalid、complete=false，issues 含 input_sha256_mismatch:0，同样不返回正面引用。把报告行 sha256 改为输出 png_sha256（虽然格式合法）：status=invalid、complete=false、selected=[]，证明未用输出摘要代替输入摘要。
F01-C 原项回归（真实 Python + 解码像素）：AC01 背面 direct 圆环仍 candidate/complete=true、01-back/print.png 220×200 RGBA 与原稿逐字节一致（透明 25176、不透明 18824）、source_placement=null、audit_status=not_reviewed/persisted=false；AC02 正面 extract 衣身仍 candidate/complete=true、01-front/print.png 137×137 RGBA、透明 6613/不透明 12156、crop=[112,142,249,279] 与 source_placement 保留；AC03 双面真实正常 pair 仍 candidate/complete=true，正背两独立 print.png 220×200 与 180×160 像素分别对应，缺面/去行/删文件/摘要替换/预览/构造 review 等原断言全部通过；AC04 构造空选中/空组/9 类越界/2 类预览名、真实 review（保留 reasons=['missing_face'] 与 excluded decode_error，不升级）、真实 failed（reasons=['no_candidate','missing_face']，仅 report.json）、预先取消（AbortError，输出与暂存均未创建）、复用已有目录（OUTPUT_EXISTS 不覆盖）及 skipped 不启动提取全部通过。
测试命令与环境（工作目录 desktop/，PowerShell 7，仅本轮进程设置 P08_PYTHON）：
  $env:P08_PYTHON = (Resolve-Path -LiteralPath '../data/cpu-cutout-01/.venv/Scripts/python.exe').Path
  node --test extraction/source-job.test.mjs extraction/source-result.test.mjs
  & $env:P08_PYTHON -B -m unittest extraction.test_pipeline
  npx tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --strict --skipLibCheck extraction/source-result.ts extraction/source-job.ts extraction/index.ts
实测结果：Node 退出码 0，tests 30 / pass 30 / fail 0 / cancelled 0 / skipped 0 / todo 0（source-job 19 项原有全部通过，source-result 11 项：原 9 项 + F01-A + F01-B 全部通过），duration_ms 5543.2905；Python unittest 退出码 0，Ran 18 tests in 1.751s，OK；tsc 退出码 0。测试后检查系统临时目录无 p08-source-result-*、tapams-extract-*、p08-probe-* 遗留（NO_LEFTOVER），暂存区为空。
未测试项及原因、风险、遗留问题：未使用客户素材、联网、模型权重或 --models（沿 TASK-004 第 09 节仅合成样本与规则模式）；未接入桌面页面/任务中心/存储/审核，不涉及数据库迁移、支付、登录权限、部署配置；未做并发外部篡改运行中字节的竞态覆盖（资产摘要与报告行摘要在各自读取时立即计算/核对，生产字节由受信任宿主持有）；本整改只关闭 F01 原图与结果错配，不替代后续独立审核、正式入库或真实授权样本评测。
本次临时资源清理、提交情况：各测试使用系统独占临时根目录并在 finally 递归删除且断言不存在，Python 输入暂存无遗留；未安装依赖、未联网、未暂存、未提交、未切换分支、未合并/推送/部署。
交给哪位 GPT、需要其做什么：当前负责人 / 唯一写入人设为 GPT-1，状态交回「待审查」。请 GPT-1 复验 F01-A、F01-B、F01-C 及原 TASK-004 AC01～AC04，独立核对两文件实际差异与上述证据，结论追加 task005.md 第 13 节及关联关闭；通过后由 GPT-1 按索引提交本任务两文件。
```

## 13. 审查记录（仅 GPT 追加）

待复验。

### 2026-12-21 12:41 UTC+8 · GPT-1 · 第 1 轮复验通过

- 比对初审快照及实际新增文件：本轮增加运行与复核前的原图长度和摘要核对、报告输入行与预期资产的摘要比对，以及两组对应回归。未放宽现有输出文件和面别校验。隔离副本的关键文件与工作树摘要相同。
- F01-A：独立复跑初审的 240×240 红蓝圆环。互换原图字节后入口返回 SOURCE_MISMATCH。原始双面正常为 candidate/true，报告两行与资产摘要一致。
- F01-B：第一份报告配面别相同、颜色互换的第二份输入，得到 invalid、complete=false、selected 数量 0、两个 print 引用均为 null；报告缺少输入摘要亦不放行。
- F01-C：在隔离目录按原任务第 11 节运行，Node 30 项通过，失败和跳过均为 0；Python unittest 18 项通过。另在 desktop 复跑第 12 节等价的本地 tsc --noEmit 严格检查，退出 0。
- AC01 背面透明稿 220×200，逐像素回归通过；AC02 服装样本得到独立透明图 137×137，含位置比例；AC03 正背各自一份文件，错配与缺面不再报完整；AC04 复核、失败、空组、预先取消、路径及目录复用均符合预期。
- F01 关闭，关联 TASK-004 通过。仅本机合成样本 CPU 规则模式，未验真实客户数据、生产打包或桌面完整业务流程。独立临时目录已清理。

## 14. 后续关联（仅 GPT 追加）

[原始及上次任务 TASK-004](./task004.md) 的 F01 待关闭。

- 2026-12-21 12:41 UTC+8 GPT-1：TASK-004 与 TASK-005 关联关闭。提交 7a617d599910d309c01a9eef419210284fb20038 仅含 source-result.ts 和 source-result.test.mjs。本轮无后续派工。
