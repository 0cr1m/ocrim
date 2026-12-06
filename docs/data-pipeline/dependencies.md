# preprocess 依赖分析与目录边界

## 1. 目录职责

```text
preprocess/
  download/      外部 OSM、CR、TR 数据下载入口
  pipeline/      data-process-0 至 data-process-5 的阶段算法与薄流水线入口
  validation/    三组独立检查与只加载一次数据的总入口
  lib/           下载、处理与自检共用的 I/O、参数、菜单及来源适配工具
  workers/       路径计算 worker 及其 tsx 注册入口
  contracts.ts   节点、线路、站点、来源时刻表等共享数据结构
```

箭头图片生成脚本不属于数据预处理链，已移动到 `scripts/assets/`。

## 2. 当前内部依赖图

- `download/* -> lib/*`：下载器复用日期、JSON、网络和 OSM 输入校验工具。
- GTFS 和 RailGo 共用 `lib/cr-sources.ts` 的快照缓存。GTFS 用 `lib/gtfs.ts` 读取时刻表，RailGo 从 SQLite 读取时刻表，路路通通过 `lib/lltskb.ts` 读取 `an.db`。GTFS 和路路通共用 ZIP 成员校验。阶段 5 按车次的 `railgoCode` 读取项目中的 RailGo 数据库，补全车次号和临时参考轨迹。
- `pipeline/data-process-0～5.ts -> lib/*|contracts.ts`：阶段保留算法与独有工作状态，共用文件读写、参数校验、元数据和相同的数据结构；阶段之间不互相导入实现。
- `pipeline/run.ts -> lib/interactive-options.ts`：入口只编排执行顺序和子进程参数。流水线与独立下载器共用项目盘点、日期输入及确认逻辑；参数统一由 `lib/pipeline-options.ts` 解析。
- `pipeline/data-process-5.ts` 的 CLI 只接受 `projectname` 与 `brotli-quality`，下载来源和刷新参数只属于对应下载/流水线入口。
- `pipeline/data-process-4.ts -> workers/worker-entry.mjs`：主线程创建路径计算 worker 池。
- `pipeline/data-process-4.ts|workers/worker.ts -> workers/protocol.ts`：任务、初始化与结果共用唯一消息契约和守卫。
- `validation/run.ts -> lib/core-loader.ts|self-check1～3.ts`：统一入口只创建一次 core runtime，按原顺序运行三组检查；各检查保留独立 CLI，可自行加载同一格式的数据。
- `lib/core-loader.ts -> core/index.ts`：预处理侧统一通过 core 公共入口创建铁路、车次与路径 runtime。
- `workers/worker.ts -> core/routing.ts`：worker 通过 `findShortestPathOnRoute` 读取准备好的搜索图。

阶段可依赖 Node、npm、Core 公共入口、共享工具与 Worker。`lib/` 不反向依赖阶段、下载器或检查入口；`contracts.ts` 只声明类型，不执行 I/O。下载器仅在 CLI 入口解析参数和环境变量；公开任务接收明确目录、日期与刷新选项，导入不建立当前任务。PBF 传输可按任务注入请求和等待，时刻表合并接受明确项目目录。测试与合成离线 fixture 直接导入阶段公开函数，覆盖实际实现。

## 3. 跨目录依赖

- `contracts.ts -> core/index.ts`（类型）
- `download/download-TR.ts -> core/rules.ts`
- `lib/core-loader.ts -> core/index.ts`
- `lib/schedule.ts -> core/rules.ts`
- `pipeline/data-process-0.ts`、`data-process-1.ts`、`data-process-2.ts`、`data-process-3.ts -> core/rules.ts`
- `pipeline/data-process-4.ts -> core/index.ts|routing.ts`
- `pipeline/data-process-5.ts -> core/index.ts|rules.ts|codecs.ts`：通过公共 Core 校验并编码发布数据。
- `validation/run.ts`、`self-check1.ts`、`self-check3.ts -> core/index.ts`（类型）
- `validation/self-check2.ts -> core/index.ts`（类型）与 `core/rules.ts`
- `workers/protocol.ts -> core/routing.ts|index.ts`（类型）
- `workers/worker.ts -> core/routing.ts`（计算）与 `core/index.ts`（类型）
- `workers/worker-entry.mjs -> tsx/esm/api -> workers/worker.ts`
- `pipeline/data-process-5.ts|lib/json-io.ts|scripts/build-contract.mts|src/data/browser/browserAssets.ts -> core/codecs.ts`：发布器、本地自检加载器、构建契约与浏览器共用规范版本资源路径守卫，无 Node 或浏览器依赖。

`preprocess/` 不依赖 `src/`。浏览器应用与预处理脚本只通过顶层 `core/` 和最终数据格式共享逻辑。

## 4. 状态与计算所有权

- 阶段脚本保留算法和阶段特有的状态、守卫；I/O、参数和菜单共用 `lib/`，相同的交接结构共用 `contracts.ts`，阶段 4 与 worker 共用 `workers/protocol.ts`。发布对象与运行时对象仍有不同的格式和所有权。
- 阶段 2 每次建立客运上下文与只读 `StationSpatialContext`；候选探测和正式挂轨共用 5km 网格与节点度数。正式挂轨使用独立工作坐标，不写回原始空间上下文。
- Core 取得输入数据的独立所有权，输出记录与数组递归冻结、索引只读，路线图及车次几何缓存属于实例。公开类型从 `core/index.ts` 导入，内部规范化模块不供流水线直接调用。
- 阶段 4 的来源时刻表只读一次；Core 使用规范化分钟值，输出文件使用原始时刻。`prepareRoute` 导出独立搜索数据，`createRouteValidator` 提供车型连通性预检，任务通过后仍须执行完整 A*。
- 图的重心表按唯一站点 ID 建立，连通性预检按本次图复用，不跨铁路实例共享。换乘静态上下文在每次查询建立。
- 跨午夜规范化使用直接计算整数日偏移和浮点边界修正，拒绝非有限时刻与不可精确表示的偏移。阶段 5 在建立运行时前校验原始路径形状，再检查引用、时间与运行几何。

`tests/module-boundaries.test.ts` 检查阶段只通过工具、共享数据类型和 Worker 协作，不导入其他阶段或下载器；共享工具不反向依赖入口，预处理不导入前端，Core 仍只有五个公共入口。

## 5. 车站半径规则

默认半径为 250 米，九个 CR 特殊站使用 600 米（完整名单与端点延伸边界见[数据处理阶段：data-process-2](data-process-stages.md#data-process-2车站识别和挂轨)）。规则按稳定站点 ID 匹配，其他网络的同名站仍用默认半径；候选探测、正式挂轨和站台筛选共用阶段 2 的同一规则，距离按 Web Mercator 坐标计算。

可复现的最小发布数据见[发布数据样本](data-process-stages.md#发布数据样本)。完整流水线最后运行 `self-check1`，另行执行 `npm run preprocess:validate` 可对同一发布数据运行全部三项自检。告警用于诊断，已成功寻路的车次仍保留。
