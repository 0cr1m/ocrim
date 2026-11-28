# 前端依赖与运行时生命周期

前端按应用装配、用户功能、地图基础设施、数据加载与平台能力分层。`src/App.vue` 仅作组合根，不承担具体卡片、搜索表单、图层实现或数据解压逻辑。

Core 公共契约见 [OCRIM Core](../../core/README.md)；跨层状态所有权与边界测试见[状态所有权与边界验证](state-ownership-and-boundaries.md)；自动生成的模块级 I/O 清单见[前端输入/输出类型整理](frontend-io-types.md)。

## 依赖方向与目录职责

```text
src/main.ts
  └─ src/App.vue
      ├─ src/app/            应用壳、状态、历史与 service slot 装配
      ├─ src/features/       info / search / transfer / layer-controls
      └─ src/map/            地图运行时与地图事件顶层分发

src/app/ ──────────> features/ + map/ + data/ + platform/
src/features/ ─────> core/ + presentation/ + map/ports（类型） + feature-local types
src/map/ ──────────> core/ + presentation/ + data/ + platform/
src/presentation/ ─> core/
src/data/ ─────────> core/ + data/browser/ + platform/cancellation + platform/cooperativeScheduler
preprocess/ ───────> core/   （不依赖 src/）
```

| 目录 | 职责 | 不应包含 |
| --- | --- | --- |
| `src/app/` | Vue 应用壳、全局 UI 状态、启动/销毁编排、显式 service slot、统一展示适配 | 铁路算法、OpenLayers 图层实现、外部数据解析 |
| `src/features/info/` | 信息卡片、时间轴与详情交互模型 | 地图实例创建、数据下载 |
| `src/features/search/` | 搜索表单、联想、筛选、搜索 use case 与展示模型 | Service Worker、底层图层生命周期 |
| `src/features/transfer/` | 换乘用例、时间轴、全天到达耗时图表与地图预览 | 通用最短路/换乘核心算法 |
| `src/features/layer-controls/` | 图层选择面板、快捷控制与图例 UI | 图层 Feature 构建 |
| `src/presentation/` | 多功能共享的路径、线路、站点解析和详情展示契约 | Vue、OpenLayers、DOM 或功能私有状态 |
| `src/map/` | OpenLayers 适配、图层、样式、控制器与地图运行时 | 页面布局、外部数据下载脚本 |
| `src/data/` | 数据清单解析、Brotli 下载/解压、车次 Worker 通道与加载状态 | 具体 UI 组件、预处理写盘逻辑 |
| `src/platform/` | 浏览器定位、Service Worker 注册、取消等待、协作调度器与播放环境 | 领域算法 |
| `src/shared/` | 格式化、日志、共用样式及通用关闭按钮 | feature 专用逻辑、可变全局状态 |

## 关键模块装配与类型边界

### 应用装配

- `src/main.ts` 只挂载 `App.vue`；生产环境 Service Worker 由 `useAppRuntimeShell.ts` 在启动结束后安排注册并管理更新提示。
- `src/App.vue` 装配应用状态、地图运行时、搜索与换乘动作，并连接搜索面板、详情卡片、图层控制、来源许可与列车统计；详情面板与全天到达时间对话框按需加载。
- `src/app/services/appServices.ts` 以显式 service slot 持有 `config`、`dataLoader`、`core`、`layerState`、`map`、`trainLayer` 与 `location`。
- `src/app/services/selectionPresentation.ts` 在应用层适配搜索、换乘预览和历史恢复的路径展示请求；高亮整趟车次时按需计算可用的 RailGo 参考轨迹对比指标，历史恢复时重建展示与指标。
- `src/features/search/useSearchSession.ts` 管理搜索草稿与快照；`src/app/composables/useAppHistory.ts` 协调历史栈；`src/app/services/infoPresentation.ts` 只恢复展示、不写历史。
- `src/map/useMapRuntime.ts` 统一装配地图实例、数据流水线、图层、颜色方案、地图事件与列车 ticker 的生命周期。

### 类型与契约边界

- **领域边界**：运行时操作与类型来自 `core/index.ts`，规则、编解码与分析分别来自 `core/rules.ts`、`core/codecs.ts`、`core/analysis.ts`。时刻表替换统一走 `replaceTrainsAsync(core, schedule)`，清空使用 `replaceTrainsAsync(core, null)`；前端自行维护响应式查询结果。
- **地图与展示边界**：地图能力与普通展示数据位于 `src/map/ports.ts`；普通配置在 `src/map/config/runtimeConfig.ts`，绘图工厂在 `src/map/styles/styleFactory.ts`；共享路径、选区、车站、换乘与详情载荷契约位于 `src/presentation/`；搜索执行结果留在 `src/features/search/types.ts`。
- **数据与平台边界**：数据清单、进度、车次加载状态和失败恢复元数据来自 `src/data/contracts.ts`（UI 按 `recovery` 选择原地重试或刷新，不依赖具体浏览器异常类）；定位协议与错误类位于 `src/platform/geolocationContracts.ts`。

## 计算与缓存分工

- **领域规则与展示选项**：`CURRENT_RAIL_SYSTEM_PROFILE` 仅含分类、速度阈值与车次格式且深度冻结；筛选选项、布局与展示标签归 `src/presentation/trainService.ts`（CR 历史前缀 `T/K/-` 仅在当前时刻表包含对应前缀时动态显示，表单状态由纯工厂按次创建）。
- **拓扑、方向与统计**：线路物理端点索引、站点拓扑与链分解调用 `core/analysis.ts`（前端按铁路数据身份弱缓存已冻结的端点连接索引，负责投影、视觉排序与标注重心，不触发核心寻路建图）；单站方向、直达范围与区间统计同样调用 `core/analysis.ts`；列车统计面板在打开时调用 `analyzeTrainStatistics`；全天到达耗时由 `useTransferActions.ts` 调用 `minimalTransferTimeAsync` 分批计算并管理进度与取消。
- **搜索与弱缓存**：搜索与换乘共用 `src/presentation/stationQuery.ts` 站点解析；输入分类与队列编辑在 `stationSearchInput.ts`，候选索引和车次密度统计均按数据集身份弱缓存，卸载后不因强引用滞留旧数据集。
- **延迟建图与惰性几何**：最短路邻接图不在启动阶段预建，首次路径查询或缺少发布路线的车次查询时按需建立并复用；列车位置初次计算只为当前仍可能运行的车次建立路线几何缓存，已结束车次按规范化首末时刻跳过。
- **图层绘制与刷新**：地图使用 Canvas VectorLayer，简化线路、详细线路与站点图层分职责维护；详细线路按需构建并维护查询空间网格；路径动作完成一次刷新，点击事件仅在同步动作未刷新时补充，`moveend` 与异步图层批次完成后独立刷新。

## 运行时生命周期与加载边界

### 1. 地图优先启动与后台车次加载

```text
loadDataManifest() ─> loadOSMData() (WASM 解压 + createCoreFromOsmBytes)
  ─> 预热初始配色 & 挂载基础图层 ─> 绑定地图事件 & 首次刷新
  ─> 等待首帧绘制 ─> 撤除全屏遮罩（onMapReady，标记 ocrim-map-ready）
  ─> 后台启动车次加载：
       fetchTrainData()（Module Worker 解压、解析、平铺临时参考坐标、有界分片回传）
       ─> replaceTrainsAsync()（主线程 8ms/6ms 协作式分批规范化与冻结）
       ─> 释放原始时刻表缓存 ─> 启动列车 ticker（标记 ocrim-trains-ready）
  ─> 启动任务结束（无论车次成功或失败）─> 安排 Service Worker 注册
```

- **并行预热**：线路解码器初始化与等待响应头并行；解压和解析前让加载提示获得绘制机会；隐藏标签页不等待暂停的 `requestAnimationFrame`，可继续完成初始化。
- **后台 Module Worker 通道**：`src/data/browser/trainDataWorker.ts` 调度模块 Worker（`trainData.worker.ts`）完成 Brotli 解压、JSON 解析与临时参考坐标平铺（`flat-xy-v1`），并按 `trainDataChunks.ts` 分批回传主线程，每批等待确认。车次分片最多 64 条，`routeSegments` 与 `stationPinyinByName` 独立分片。各类分片以估算的 128 KiB 为目标，单条超出目标时独立发送。环境不支持 Worker 或 Worker 构造失败时自动回退至主线程解码路径。
- **主线程协作式调度**：`src/platform/cooperativeScheduler.ts` 控制单次主线程计算预算——空闲时 **8 ms**，拖拽、缩放或视图动画期间缩至 **6 ms** 并优先让出 `requestAnimationFrame` 后经 `MessageChannel` 恢复任务；隐藏标签页与取消时不等待帧回调。Core 仅调用注入的 `yieldControl` 与 `checkCancelled`，不感知视图状态。
- **渐进发布与局部重试**：车次规范化在完整成功后才原子发布，成功、失败或取消后均释放加载器的原始时刻表缓存；车次就绪前禁用 `车次密度` 配色。后台车次失败仅提示局部重试，不重建已挂载的地图。

### 2. 渐进车站细节图层

- 车站主点在初始化时一次性建立完整搜索与高亮索引。
- 隐藏的站区轮廓、站区节点与非客运点，在对应图层首次可见后按帧分批构建：每批最多 **400 个要素**、单帧预算 **8 ms**。
- 图层隐藏、配色重建、生命周期取消或组件销毁会立即取消未执行帧；批次代号防止已排队回调提交过期要素。
- 相同铁路数据的配色切换复用点位要素与几何，仅刷新样式；范围变化重新分层并应用当前范围规则；切换失败自动回滚并复用缓存。

### 3. 列车播放与后台省电

- `src/platform/playbackEnvironment.ts` 统一提供时钟、页面显隐和周期调度，由 `trainLayerTicker.ts` 与 `trainLayerController.ts` 共用同一实例。
- 列车 ticker 仅在页面与列车图层**同时可见**时保留定时器；进入后台时清除定时器，返回前台按经过时间与当前倍率补算（暂停倍率为 0 时保持时刻）。
- 配色重建时的显式停止单独排除重建耗时；手动关闭再打开列车图层恢复系统时刻与 1 倍速；卸载清除页面监听与回调，重试不累积定时器。

### 4. 取消、卸载与错误恢复

- 每次启动和重试均创建独立 `AbortSignal`。启动失败重试时先清理旧地图再重建。
- 组件卸载先中止网络请求、绘制等待与异步图层批次，再等待进行中的启动与配色切换退出，最后统一释放运行时。迟到结果不得写入 Core、缓存、图例或重启 ticker。
- **恢复策略分类**：
  - WASM 解码器初始化失败会清除失败 Promise，通过 `recovery: 'retry'` 支持同页原地重试。
  - 动态解码 JS 模块或 Worker 加载失败时，由于浏览器会缓存同一模块 URL 的失败记录，通过 `recovery: 'reload'` 引导用户刷新页面。
  - 未知错误默认原地重试；两条恢复路径均有真实 Chrome E2E 回归验证。
- **Service Worker 延迟注册**：在首次启动（含后台车次任务）完成或失败后才注册，避免首次打开时预缓存与前台下载争抢带宽；启动重试不重复注册，已卸载应用不注册。安装完成后完整预缓存应用壳、清单与两份版本化数据。

### 5. 编码与内存优化衔接

- OSM 发布为 `OSMCOL01` 混合二进制 `.bin.br`，解压字节直接传入 `createCoreFromOsmBytes` 避免中间对象重复复制；列车发布使用 `routePathEncoding: 'id-kind-v1'` 与 `routeSegmentEncoding: 'path-distance-dictionary-v1'`，首屏密度统计直接读取整数路径，减少临时数组。
- 完整发布协议与合成样本见[预处理输入/输出与发布格式](../data-pipeline/io-types.md)及[数据处理阶段](../data-pipeline/data-process-stages.md#发布数据样本)；初始化性能验证范围见[状态所有权与边界验证](state-ownership-and-boundaries.md#初始化性能与验证)。
