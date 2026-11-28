# 状态所有权与边界验证

本文汇总当前源码的 Core 公共边界、跨模块状态所有者、预处理边界与自动静态校验规则。目录结构见[项目结构与依赖边界](project-structure.md)，前端依赖与运行时生命周期见[前端依赖与运行时生命周期](frontend-dependencies.md)，数据发布格式见[数据处理阶段与流水线](../data-pipeline/data-process-stages.md)。

## Core 公共边界

- **五个受控入口**：应用与预处理通过 `core/index.ts` 执行实例创建、时刻表替换与各类查询（含 FVT/LVT 及全天到达时间分段）；Worker 和批量路线预检使用 `core/routing.ts`；规则、发布编解码与领域分析分别使用 `core/rules.ts`、`core/codecs.ts`、`core/analysis.ts`。完整 API 与数据契约见 [OCRIM Core](../../core/README.md)。
- **平台无关性**：Core 不执行文件或网络 I/O，不依赖 DOM、Vue、OpenLayers 或 Node API。数据加载、Brotli 解压、Worker 调度、渲染、计时、取消与日志由调用方提供；优先队列在独立构建时打包合并，无运行时外部依赖。
- **输入所有权与不可变性**：`createCoreFromOsmData` 复制保留字段并重建数值几何；`createCoreFromOsmBytes` 直接独占解码对象。两种入口均输出独立实例，记录与数组递归冻结，索引为无写方法的只读视图，寻路图与缓存私有归属实例。
- **铁路固定与原子时刻表替换**：铁路数据固定于实例（更换铁路须创建新实例）；时刻表通过 `replaceTrainsAsync(core, scheduleOrNull)` 异步原子替换或清空，失败保留旧表，旧快照持续有效。公开实例不暴露内部寻路图，`prepareRoute` 导出独立可结构化克隆的最小搜索数据。
- **无状态独立函数**：`core/rules`、`core/codecs` 与 `core/analysis` 显式接收业务输入，不修改或冻结调用方输入，不持有跨调用状态或外部回调扫描器；常量类型与运行时均深度只读。
- **独立打包验证**：`npm run build:core` 在 `build/core/` 生成五入口 ESM 包与类型声明；`npm run typecheck:core` 与外部消费者测试验证无 DOM/Node 全局类型且无运行时外部依赖。

## 状态与能力所有者

| 能力或状态 | 所有者与边界 |
| --- | --- |
| 应用服务与启动/销毁 | `src/app/services/appServices.ts` 持有显式 service slot；`useAppRuntimeShell.ts` 编排生命周期 |
| 地图选择、高亮、箭头与标注 | `src/map/ports.ts` 声明普通数据与能力，`OpenLayersMap.ts` 管理要素及刷新顺序 |
| 地图点击事件 | `src/map/runtime/eventLifecycle.ts` 转换为线路、路段、车站、车次动作与独立坐标 |
| 搜索草稿与快照 | `src/features/search/useSearchSession.ts` 拥有表单并提供捕获、比较、恢复端口 |
| 详情历史与恢复 | `src/app/composables/useAppHistory.ts` 拥有历史位置，`infoPresentation.ts` 仅恢复展示并返回载荷 |
| 共用地图展示 | `src/app/services/selectionPresentation.ts` 适配搜索、换乘预览与历史请求，不写详情或历史 |
| 共用展示契约 | `src/presentation/` 持有路径、线路、站点与详情契约；功能独有模型归 `src/features/` |
| 地图配置与绘图 | `runtimeConfig.ts` 创建独立配置，`styleFactory.ts` 提供绘图能力，视口归地图实例 |
| 图例与配色 | `colorSchemeRuntime.ts` 输出已初始化图例，切换失败自动回滚当前方案与图例 |
| 数据清单、加载进度与恢复动作 | `src/data/contracts.ts` 声明能力，`DataLoader.ts` 私有管理传输与原始数据缓存 |
| 播放时钟、显隐与周期调度 | `src/platform/playbackEnvironment.ts` 的同一实例供 ticker 与列车控制器共用 |
| 定位能力 | `src/platform/geolocationContracts.ts` 声明协议，浏览器适配器实现，地图控制器消费 |
| 下载任务配置与传输 | 下载器接收明确目录、日期、刷新及请求能力；仅 CLI 入口解析参数与环境变量 |
| 预处理阶段与诊断 | 阶段脚本持有本次转换与诊断；阶段 4 与 Worker 共用 `preprocess/workers/protocol.ts` |

### 跨层协作要点

- **功能层不接触 OpenLayers**：功能模块只提交普通路径/线路请求，不持有图层索引或 OpenLayers Feature。
- **领域分析与展示解耦**：线路物理连接、站点拓扑、进出站方向、直达范围和全量统计均由 `core/analysis.ts` 输出纯数据；投影排序、标注重心、方向图标、表格行、数字格式化、筛选状态与时间轴属于前端展示层。
- **历史与草稿互不污染**：搜索历史通过泛型快照端口恢复；恢复展示走 `infoPresentation.ts`，不触发写历史的搜索入口；关闭详情恢复草稿、前进分支截断、路线层级与悬停预览由各自所有者协调。
- **前端启动与后台加载**：地图优先开放、后台 Module Worker 分片解析、8ms/6ms 主线程协作调度、渐进图层构建与 Service Worker 延迟注册的完整流程见[前端依赖与运行时生命周期](frontend-dependencies.md#运行时生命周期与加载边界)。

## 预处理与下载边界

- **阶段自治与无跨阶段导入**：阶段实现、局部类型、守卫与辅助函数保留在各自脚本中；阶段 2 与阶段 3 的整体转换返回数据与调用内诊断，由 CLI 输出。阶段 2 的候选探测与正式挂轨共用只读空间上下文，正式挂轨维护独立工作坐标。
- **纯任务与 CLI 分离**：下载器只在 CLI 入口解析参数与环境变量；OSM、TR、GTFS 与 RailGo 的传输与缓存策略均按任务显式传入，下载重试、缓存校验与临时文件清理归属对应任务，时刻表按项目目录合并。Puppeteer 仅用于浏览器回归与性能基准工具。
- **Worker 与原子发布**：阶段 4 通过 `core/routing.ts` 准备最小搜索图与连通性预检闭包，主线程与 Worker 共用 `protocol.ts` 消息契约与守卫。阶段 5 校验输入、编码往返和正式 Core 输出后写齐两份压缩资源，再原子切换清单并清理未引用旧资源。

## 初始化性能与验证

- **关键性能路径**：原生 UTF-8 解码、站间字典一次校验、按整数直接读取去重方向、最短路图延迟建图、后台 Worker 分片解析、8ms/6ms 协作式规范化与车站细节渐进图层构建。
- **验证入口**：
  - 发布目录结构与最小数据集样本见[发布数据样本](../data-pipeline/data-process-stages.md#发布数据样本)。
  - 地图优先启动、离线冷启动与更新回滚由全量类型检查、Node 回归、Core 独立包测试、Lint、SW 产物校验与子路径浏览器 E2E 覆盖。
  - 启动耗时与主线程长任务测量见[测量网页启动性能](../development/startup-performance.md)。

## 持续验证边界

`tests/module-boundaries.test.ts` 同时静态检查类型导入与运行时导入：

- **禁止违规依赖**：
  - `core/` 不依赖 Node、Vue、OpenLayers 或应用/预处理层；
  - `preprocess/` 不导入 `src/`；预处理阶段不互相导入实现或下载器；`preprocess/lib/` 不反向依赖阶段、下载器或自检入口；
  - `src/platform/` 不导入 `map/`、`features/`、`app/`；
  - `src/features/` 只依赖 `src/map/ports.ts` 类型端口，不导入地图实现或 OpenLayers；
  - `src/map/` 不反向导入 `app/` 或 `features/`；
  - `src/presentation/` 不依赖 UI 框架或地图库；
  - `core/` 仅暴露五个公共入口。
- **运行环与隐式全局检查**：拒绝运行时导入环（类型导入参与边界检查但不计入运行时环）；检查纯展示与契约模块不隐式访问平台全局；检查下载器不在顶层捕获 CLI 参数、环境变量或当前日期。计算得到的动态导入路径仍需人工审查。

行为回归覆盖输入所有权、只读视图、原子时刻表替换、多实例与 Worker 副本、取消后的迟到结果、草稿/历史恢复、地图选择刷新、图例回滚、独立播放时钟与预处理诊断隔离。完整测试组织见[测试维护指南](../../tests/README.md)。
