# ORC-03 · 真实本机提取与候选结果校验

> **本次试跑已获用户确认，但本文件不是写入许可。** 你是 OpenCode 执行人 DeepSeek-3，只执行 ORC-03。先读 [共用规范](../AGENTS.md)、[实时交接](../task/task.md)、[试跑索引](./TASK.md) 及总览指向的正式编号文件。仅当当前派发、会话和任务一致时，先登记接单及执行中，再按正式文件实现并自测。不得切分支或提交。完成后只追加正式编号文件第 12 节，按总览规则交 GPT-1 待审查，停止写入并按 Orca 要求汇报 worker_done；阻塞如实上报。不要启动下一项。

## 01. 任务基本信息

- 提案：ORC-03；模块：P08 / POD-29、POD-31；类型：开发及专项测试。GPT-1 拟派工及审查，OpenCode / DeepSeek 拟执行，时间与会话待正式派发。非整改。
- 位置：`G:\code\projects\TAPAMS` 当前工作树，快照 `feature/remember-session@3fb390e`。已有未提交改动不归本任务。正式派工前复核最新 HEAD、暂存区、未跟踪文件和允许路径；若冲突先停。

## 02. 任务背景

独立算法已经存在，但退出码为 0 仍可能没有有效候选，或者一套缺面。需要核实从来源意图到透明结果的真实本机链路。

## 03. 任务目标

接收 ORC-02 的输出，调用现有提取器，生成可追溯的本机结果摘要。只做本地模块和测试，不登记正式处理能力、不上传、不创建业务版本、不自动审核。

## 04. 前置条件

[ORC-02](./ORC-02.md) 已通过并提交。当前工作树有 `data/cpu-cutout-01/.venv/Scripts/python.exe`，实际导入待验证。使用现有 Python CPU 规则模式、2 线程，无模型下载。缺依赖必须阻塞，不能改成跳过。 已核对本机 Node 24.15.0 和现有源码；依赖可用性、分支和写入权在实际派发前再核。条件缺失交 GPT，不自行安装或变更环境。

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

仅获准编写本提案。确认并正式派发后仅限本机离线合成样本，临时文件使用独占的系统临时目录。数据库结构和迁移、支付、登录权限、部署及其配置、合并主分支，遇到即停等用户确认。不联网、不使用客户素材、不发起真实操作。工人不暂存、不提交；审查通过后由协调者按索引限定路径提交。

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

尚未执行。正式派发后按[模板](../task/template.md)记录。

## 13. 审查记录（仅 GPT 追加）

尚未审查。按 AC 核对实际差异、测试断言和证据。

## 14. 后续关联（仅 GPT 追加）

尚无正式编号、整改或提交。

Placement: this machine (local), the user selected the current worktree.
