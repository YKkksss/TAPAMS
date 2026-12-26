# P08 本机印花提取器

版本 `p08-cpu-1`。入口为 [index.ts](./index.ts)，接收已授权的图片字节，不访问网络，不写业务库。一次调用对应一个来源，一次启动一个本机 Python 子进程，顺序处理多图并复用模型，结束后释放。不是常驻 Python 后端。正式接入时由桌面执行器限制为同时一个任务，不能从网页、任务数据或渲染进程接收可执行路径或输出路径。

## 从任意来源接入

上传、采集、资产下载由各自的适配器完成权限校验、限流和字节获取。执行器只需要统一传入以下数据（示例中的路径和字节由宿主提供）：

```ts
import {createPrintExtractor} from './extraction/index.ts';

const extract = createPrintExtractor({python: pythonPath, models: modelDir, threads: 2});
const report = await extract({
  face_mode: 'pair',
  items: [
    {asset_id: 'a', bytes: frontBytes, group_key: 'style1', side: 'front', kind: 'photo'},
    {asset_id: 'b', bytes: otherFrontBytes, group_key: 'style1', side: 'front', kind: 'photo'},
    {asset_id: 'c', bytes: backBytes, group_key: 'style1', side: 'back', kind: 'photo'},
  ],
}, newOutputPath, signal);
```

- 路径使用绝对路径，输出必须是尚不存在的独立目录。字节为编码后的 `Uint8Array`（含 Node Buffer），不是 URL、Base64 文本或裸像素。1～32 张，每张最多 32 MiB、2000 万像素，长边不超过 10000 像素。仅支持单帧 PNG、JPEG、WebP，超预算不得靠放大或缩图伪造生产精度。
- 未提供 `group_key` 时每个文件独立。只有已知同款同图案才归为一组；同组同面是备选视图，不是多款设计。没有可靠面别的视图独立保留，可能会逐张推理。已知为尺码表、无关细节图等请传 `kind: 'ignore'`，当前没有通用商品图分类器。
- `face_mode` 默认 `auto`。已知单面传 `front` 或 `back`，这也会为未标注的单图指定面别。成套传 `pair` 并明确每张的 `side`。左右拼图可传 `panels: ['back','front']` 或相反顺序，分界无法确认则拒绝，不能同时指定单面或手工区域。
- 现成透明原稿传 `kind: 'artwork'`，跳过照片提取；透明背景的服装照片须明确传 `photo`。自动模式遇到疑似透明原稿会保留并要求确认。手工标记遮挡或畸变用 `occluded`、`distorted`。
- `region`（印花）、`body`（衣身）为校正方向后的原图整数像素坐标，格式为左、上、右、下，左闭右开。`quad` 为原图左上起顺时针四点，必须落在裁片内；`anchors` 为裁片局部坐标的原 x、原 y、目标 x、目标 y，两种变换不能并用。
- `smooth_texture`、`sharpen` 默认关闭。`min_long_edge` 是可选长边预警参数，不是合同阈值。生产清晰度与工厂色彩、尺寸标准需另行确认。

## 十阶段

| 阶段 | 处理与边界 |
| --- | --- |
| 1 解码 | 核验格式、尺寸、摘要、帧数；校正 EXIF，按 ICC 转 sRGB，保留透明度。 |
| 2 筛图 | 统计清晰度、曝光及感知哈希；按有效区域等排序，同面精确重复跳过，近似图降序备用。 |
| 3 衣身 | 缩略图估计布色和衣身框；启用模型时复用编码细化衣身。没有可信框则不生成位置比例。 |
| 4 面别 | 检测左右分界，结合显式标记和领口提示。同组恰好两张提示互补时可预配对，仍需确认。 |
| 5 定位 | 通过局部色差、形态和衣身范围选区，映射到原图。可用手工框纠偏。 |
| 6 分割 | 规则模式估计局部布色、前景与透明度；可选 MobileSAM 辅助分离实心图案和细线镂空。 |
| 7 布纹 | 在周边布料检测周期纹理；启用平滑且有纹理证据时才处理。不能保证去除所有针织纹。 |
| 8 校正 | 自动校正可信的轻度倾斜矩形；有可靠四角或控制点时做透视或薄板样条校正。记录变换，拒绝不稳定映射。 |
| 9 边缘 | 局部去底色、透明边缘处理，按需对不透明内部做平滑或轻锐化。不会补画遮挡部分。 |
| 10 质检 | 检查透明度、清晰度、尺寸、碎点及遮挡风险。低质量时尝试同面备选，比较配准差异，不拼接臆造缺失像素。 |

## 结果与失败处理

先写临时结果，完成后整体改名。读取 `report.json` 的 `excluded`（从 0 起的输入索引及原因）和每组 `status`、`reasons`、`selected`（选中目录名）、`inputs`。不能只看进程退出码，全部输入损坏也可能得到空组列表。显式双面缺一面不算成套。

- `candidate` 仅表示得到候选，不代表审核通过或可印刷；`review` 需核对标记后修正或更换来源；`failed` 没有可用候选。元数据错误、模型校验失败、路径冲突或进程异常会使调用失败。重试使用新目录。
- 每个选中印面一个目录：透明 `print.png`、灰度 `mask.png`、深浅底 `dark.png` 和 `light.png`。照片另有 `location.png`（衣身与印花框）、`overlay.png`（裁片范围内的近似回贴预览，不是生产贴图）。
- `crop` 为原图裁框，`source_placement` 使用整张原图的归一化四点坐标，点顺序为左上、右上、右下、左下，缺少可靠印花区域时为空。旋转字段当前为 0，具体几何校正见 `geometry`。原稿直通保留正向画布与 Alpha，不保证编码字节相同。
- 宿主负责处理取消、超时及崩溃后的隔离目录清理，不把预览当原稿。当前未接入桌面页面、任务中心、存储、版本审核或工厂生产。

## 本机运行与复测

在仓库根目录用 PowerShell 7 执行。实测 Python 3.13.12、Node 24.15.0，依赖版本见 [requirements.txt](./requirements.txt)。以下使用本机已有隔离环境；其他开发机可用相同 Python 创建虚拟环境并用 `python -m pip install -r desktop/extraction/requirements.txt` 安装依赖，按实际目录调整路径。

```powershell
$env:P08_PYTHON = (Resolve-Path data/cpu-cutout-01/.venv/Scripts/python.exe).Path
$env:P08_MODELS = (Resolve-Path data/cpu-cutout-01/model).Path
$env:P08_IMAGE = (Get-ChildItem examples -Filter '*.jpg' | Select-Object -First 1).FullName
$files = Get-ChildItem examples -File | Sort-Object Extension -Descending | Select-Object -ExpandProperty FullName
node --test desktop/extraction/index.test.mjs
Push-Location desktop
try {
    & $env:P08_PYTHON -B -m unittest extraction.test_pipeline
    & $env:P08_PYTHON -B -m extraction --threads 2 --models $env:P08_MODELS --output ../data/p08-demo @files
} finally {
    Pop-Location
}
```

省略 `--models` 即仅用规则。显式提供时，处理照片需在模型目录中放置 `mobile_sam.encoder.onnx` 和 `sam_vit_h_4b8939.decoder.onnx`，逐文件 SHA-256 见 [segment.py](./segment.py)，不会自动下载。试验用[模型包](https://huggingface.co/vietanhdev/segment-anything-onnx-models/resolve/main/mobile_sam_20230629.zip)摘要为 `41aff2660b7531becfee21fb257c49933ddc892c554507bdb775bf504d443942`。开发机环境和权重不随仓库提交。B02、本地模型商用及再分发许可、桌面运行时打包均需确认，未确认前不默认随产品启用。

2026-12-18 本机 Windows CPU 试验，4 张截图与 1 张高清照片独立输入，使用上述模型。外部测试工具将单个进程提交内存限制为 1536 MiB，非正式程序默认限制。耗时为 Python 处理器内部计时，包含加载、推理和输出，不含网络、桌面进程和业务操作。

| 逻辑处理器上限 | 5 张总耗时 | 工作集峰值 | 提交内存峰值 |
| --- | --- | --- | --- |
| 1 | 9.397 秒 | 736.60 MiB | 878.03 MiB |
| 2 | 6.297 秒 | 741.67 MiB | 880.66 MiB |

两组分别输出 5 张透明候选，逐个摘要一致，均因面别未确认而需要复核；另有低分辨率、疑似遮挡、复杂背景标记。无真实标准遮罩对照，不能由输出数量推算准确率或承诺所有设备的耗时、内存。
