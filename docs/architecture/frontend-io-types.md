# 前端输入/输出类型整理（自动生成）

> 本文件由 `scripts/generate-io-types-doc.ts` 生成。
> 生成命令：`npm run docs:io-types`。
> 收录范围：核心领域边界、应用装配、地图/数据/平台运行时、业务用例与主要面板组件（不含细粒度子卡片组件、纯样式与内部几何/配色表）。

## 类型文件

- `core/index.ts`：应用使用的公共领域类型；`core/contracts.ts` 定义公开契约，`core/types.ts` 属于内部模型。
- `core/routing.ts`：Worker 准备数据与路线预检契约。
- `core/rules.ts`：冻结常量与显式配置的分类、身份、距离和名称匹配规则。
- `core/codecs.ts`：发布格式编解码、路径数据、字典与资源路径校验。
- `core/analysis.ts`：铁路拓扑、车次方向、直达范围和数值统计。
- `src/presentation/routeTypes.ts`：共享的路径展示类型。
- `src/presentation/selectionTypes.ts`：查询、预览与历史共用的展示能力。
- `src/map/ports.ts`：地图展示、点击、定位状态和图例的普通数据契约。
- `src/data/contracts.ts`：数据加载能力、资源清单、进度、独立车次加载状态和失败恢复契约。
- `src/features/search/types.ts`：搜索执行结果。
- `src/presentation/stationTypes.ts`：车站查询、筛选与表格展示类型。
- `src/presentation/transferTypes.ts`：换乘时间轴类型。
- `src/presentation/infoTypes.ts`：查询结果与详情展示载荷。
- `preprocess/contracts.ts`：阶段交接共用的节点、线路、站点和来源时刻表结构；阶段内部工作类型留在对应文件，Worker 消息类型从 `preprocess/workers/protocol.ts` 导入。

## 文件级输入/输出

| 文件 | 主要输入 | 主要输出 | 主要副作用 |
| --- | --- | --- | --- |
| `config/paths.mts` | 可选工作目录 | 源码、本地项目/发布数据/环境配置和网页/Core 构建路径 | 无文件读写；只供 Node 工具使用 |
| `config/published-data.mts` | Vite 根目录、部署基址与本地发布数据 | 开发 data/ URL 映射与构建后的 data/ 副本 | 开发服务读取发布数据，构建复制数据到 build/web/data；不发布本地来源与环境配置 |
| `src/data/contracts.ts` | 领域 runtime 和原始车次类型 | 数据源能力、工厂、清单、进度、车次加载状态、多日开行日历与失败恢复策略 | 无 |
| `src/map/styles/styleContracts.ts` | OpenLayers 样式类型 | 列车和定位控制器需要的最小样式能力 | 无 |
| `src/map/styles/styleFactory.ts` | 普通配置与颜色方案 | OpenLayers 样式和底图工厂 | 创建绘图对象 |
| `src/map/ports.ts` | core 和 presentation 类型 | 功能使用的地图能力及普通数据契约 | 无 |
| `src/presentation/railway.ts` | 线路和站点投影结果 | 方向角与线路时间轴 | 无（纯函数） |
| `src/features/info/infoPayload.ts` | 详情载荷 | 可见性、空载荷与路径恢复请求 | 无（纯函数） |
| `src/features/search/railwayViewModels.ts` | 线路路段、站点和列车查询结果 | 调用 Core analysis 拓扑后生成线路详情，以及路段原轨道和并行轨道合并后的车次列表与方向统计 | 按铁路数据身份弱缓存并冻结端点连接索引，不构建寻路图 |
| `src/features/search/useSearchSession.ts` | 搜索页签与表单草稿 | 独立表单 ref、捕获/恢复/比较快照 | 修改本会话状态，按需聚焦输入 |
| `src/main.ts` | `App.vue` | Vue 应用实例挂载到 `#app` | DOM 挂载 |
| `src/App.vue` | 用户输入、地图点击事件、显式 `service slot` | `info` 面板状态、子组件显式 props 与地图查询动作分发 | 绑定/解绑生命周期事件，驱动初始化流水线 |
| `src/app/composables/useAppRuntimeShell.ts` | 颜色方案配置、日期切换回调与运行时 service slot | 根组件运行时壳层状态（loading、图层/日期选择器、颜色方案与开行日期切换、合成数据来源标记） | 启动/销毁地图 runtime，驱动按日重载车次并管理 loading 焦点 |
| `src/app/composables/useAppUiState.ts` | 窗口尺寸、触摸事件与查询表单状态 | UI 运行态（面板、弹层、输入与筛选状态） | 注册/注销 `window.resize` 与触摸拖拽事件 |
| `src/app/composables/useAppHistory.ts` | 搜索快照端口、详情恢复适配器和路线层级 ref | 详情历史栈、搜索面板快照、详情清空/回退/前进行为 | 更新详情状态、搜索面板状态，并在恢复历史时刷新地图高亮 |
| `src/app/services/selectionPresentation.ts` | core/map 只读服务、车次 ID、布局选项与当前对比指标回调 | 搜索、预览与历史共用的展示能力 | 更新选择、标注、箭头和刷新；仅高亮时按需计算参考轨迹对比，不缓存车次结果或写入历史 |
| `src/app/services/infoPresentation.ts` | core 只读服务、详情载荷与统一展示能力 | 恢复后的详情载荷 | 恢复地图展示，不记录历史 |
| `src/features/layer-controls/useLayerControlsModel.ts` | 图层控制 UI 状态、颜色方案配置、地图/定位 service slot | 图例展示模型与图层控制显式动作集合 | 切换定位、列车图层、图例和非客运点位显示，并可能刷新地图 |
| `src/features/layer-controls/dateCalendar.ts` | ISO 开行日期列表与年月参数 | 周一优先的日历网格、月份范围边界与中文星期文案 | 无（纯函数） |
| `src/map/useMapRuntime.ts` | `jsonConfig`、显式 `service slot`、车次日历回调与地图事件回调 | 地图运行时装配、按日切换时刻表与取消函数（初始化、加载、销毁） | 加载数据、按日重载车次与受影响配色、创建图层、注册地图事件与定时器 |
| `src/features/search/useSearchActions.ts` | `map/core/train` service slot、统一展示能力、筛选/查询 ref、`setInfo` 回调 | 搜索域动作（`showTrain/showStation/showRouteCalc/showRail`） | 更新地图高亮、触发车次请求、更新 `info` |
| `src/features/search/useSearchPanelModel.ts` | 搜索/换乘表单 ref、弹层状态、领域查询动作 | 搜索面板显式动作集合（打开、关闭、统一搜索、随机车次、换乘提交） | 更新搜索弹层、详情面板切换状态与表单内容 |
| `src/features/transfer/useTransferActions.ts` | `core` service slot、换乘输入 ref、统一展示能力 | 中转计算、悬停预览、全天到达时间的进度与分段方案 | 更新地图和详情，调用 minimalTransferTimeAsync 分批计算，管理取消与过期结果 |
| `src/features/transfer/arrivalTimeChart.ts` | Core 返回的全天最早到达时间分段与行程 | 含等待的耗时曲线、选中分钟的到达时间与换乘时间轴 | 无 |
| `src/features/search/components/TrainStatisticsTab.vue` | 当前只读时刻表、车次服务筛选分组及悬停/选中回调 | 网络车次分类、1–10000 车次号点阵、车站与区间排行及悬停/选中事件 | 打开页签时调用 analyzeTrainStatistics，悬停行或点阵时触发地图高亮预览 |
| `src/features/search/trainNumberMatrix.ts` | 时刻表车次集合与服务分组/前缀筛选条件 | 1–10000 车次编号点阵索引、命中统计与悬停编号解析结果 | 无（纯函数） |
| `src/map/styles/trainMarkerStyles.ts` | 车种高速标识、运行/停站状态、缩放级别与单车高亮状态 | 预渲染 PNG 列车图标规格与缩放系数 | 无（纯函数） |
| `src/features/search/filterPresets.ts` | 无 | 筛选预设对象工厂（基础类型/网络类型） | 无（纯函数） |
| `src/map/config/runtimeConfig.ts` | 终端形态 | 纯配置类型和独立的默认值 | 无（对象创建） |
| `src/data/DataLoader.ts` | OSM/Train 压缩资源、可替换传输与 AbortSignal | 直接返回的 `core` 运行时与资源加载入口（加载器不持有 core） | 网络请求、解压与发布格式解析 |
| `src/data/browser/browserAssets.ts` | 数据清单、压缩响应、传输能力与 AbortSignal | 资源解析、下载进度与 Brotli 发布格式加载函数（JSON / OSM 混合编码） | 网络请求、动态加载 Brotli 解码器 |
| `core/contracts.ts` | TypeScript 类型声明 | 由公共入口导出的输入、只读运行时、查询结果与换乘请求契约 | 无 |
| `core/index.ts` | OSM 对象或已解压字节、时刻表、公开 Core 实例与查询参数 | 实例创建、时刻表替换、车次/位置/路线/换乘查询及 FVT/LVT、全天最早到达时间分段 | 取得数据所有权、递归冻结输出、原子替换时刻表并按需建立私有缓存；无平台 I/O |
| `core/routing.ts` | 公开 core 实例，或独立准备的图与停站节点组 | 可结构化克隆的搜索数据、只读最短路径及闭包连通性预检函数 | 准备/预检时按需建立实例私有图；已准备图的搜索不修改输入；无 Worker 调度或 I/O |
| `core/rules.ts` | 身份、坐标、标签、车次及只读规则配置 | 冻结常量、分类、身份、距离和名称匹配规则 | 无输入修改、跨调用状态或平台 I/O |
| `core/codecs.ts` | 发布对象/字节、开行日期表、路径及字典描述、资源路径 | 默认字段恢复、多日开行位图编解码、格式编解码、独立路径/方向集合与资源路径校验 | 无输入修改、跨调用状态或平台 I/O；Brotli 解压由调用方负责 |
| `core/analysis.ts` | 铁路路段和端点连接、车次及匹配停站、区间距离 | 线路拓扑、进出站方向、直达范围、单车区间指标与全量车次及车站排行 | 无输入修改、跨调用状态、寻路建图或平台 I/O；结果独立创建 |
| `src/presentation/trainService.ts` | 是否包含网络筛选、车次服务键及可选展示文字 | 深度只读筛选选项/布局、独立可编辑筛选状态与展示标签 | 无输入修改；固定布局直接复用 |
| `src/app/services/appServices.ts` | 各运行时服务的类型参数 | 显式运行时 service slot 集合（config/dataLoader/core/layerState/map/trainLayer/location） | 无（创建可读写 slot 容器） |
| `src/map/layers/layerRuntime.ts` | `core`、图层 state、样式配置 | OpenLayers 图层、feature 与惰性详细线构建队列 | 写入图层 state，并可能调度分帧构建任务 |
| `src/map/OpenLayersMap.ts` | `MapStyleFactory`、视口、控制器和普通路径选择 | 地图图层状态与高亮/标注渲染 | 操作 OpenLayers，委托控制器适配定位 |
| `src/features/info/components/TimelineView.vue` | `items` + `mode` | 时间轴渲染结果与 `show-ways/show-station` 事件 | 无 |
| `src/app/components/GlobalLoadingOverlay.vue` | `title` + `text` | 全局加载遮罩渲染结果，并向父组件暴露 `focus()` | 拦截加载期间的鼠标、触摸、滚轮和键盘事件 |
| `src/features/layer-controls/components/LayerControlsPanel.vue` | 图层与日期控制显式 props（面板状态、图层开关、颜色方案、可用开行日期与动作回调） | 图层、定位、列车与日期快捷按钮及图层/日历选择面板渲染结果 | 注册/注销文档 pointerdown 与 Escape 监听，通过回调关闭面板或触发按日重载 |
| `src/features/layer-controls/components/MapLegendPanel.vue` | `visible`、`title` 与 `entries` | 地图图例渲染结果 | 无 |
| `src/features/search/components/SearchOverlayPanel.vue` | 搜索/换乘显式表单 props 与动作回调 | 搜索入口与展开查询面板渲染结果 | 无（展示层，动作通过回调上抛） |
| `src/features/info/components/InfoCardsPanel.vue` | `info` 数据、导航状态与显式交互回调（高亮、排序、层级切换） | 信息卡片渲染结果（rail/way/route/train/train-choices/table/transfer） | 无（展示层，动作通过回调上抛） |
| `src/shared/formatters.ts` | 时间/时长/角度数值 | 格式化字符串、支持跨天的区间耗时分钟数 | 无（纯函数） |
| `src/features/search/search.viewmodels.ts` | 站点查询表、车次记录、筛选条件与排序选项（到达、出发、区间耗时） | 搜索域展示模型（table/train） | 无（纯函数） |
| `src/features/search/stationSearchInput.ts` | 车次/站点输入与有序队列 | 查询意图、确认队列与末尾草稿 | 无（纯函数） |
| `src/features/search/searchSuggestions.ts` | core 数据集与当前输入 token | 车次、车站和城市候选 | 按 core 和集合身份缓存索引；普通输入变化只匹配与排序 |
| `src/map/layers/simplifiedLineLayer.ts` | 铁路图、图层状态与配色方案；路段命中查询接收简化要素引用与点击坐标 | 简化线路、带原始路段引用的 Canvas 矢量图层及最近路段 ID | 写入简化线路与 feature 索引 |
| `src/map/layers/stationPointLayers.ts` | 站点、站房、站台和非客运点 | 点位与轮廓图层 | 创建 OpenLayers feature 并写入点位索引 |
| `src/platform/geolocationContracts.ts` | 平台定位协议与错误码声明 | 定位 adapter 类型及稳定错误类 | 无；不依赖地图实现 |
| `src/presentation/route.ts` | 路径结果、站点映射、线路几何 | 路径域展示模型（route/timeline/path），时间轴在区间停站边界匹配时刻表 | 无（纯函数） |
| `src/features/transfer/transfer.viewmodels.ts` | 换乘结果、车次详情访问函数 | 换乘展示模型（timeline/payload/hover） | 无（纯函数） |
| `src/map/viewModels.ts` | 视口尺寸、要素类别与 ID | 地图视口与普通点击动作 | 无（纯函数） |
| `src/platform/cancellation.ts` | Promise 或值、可选 AbortSignal | 可取消的等待与阶段检查 | 临时注册取消监听，完成或取消后解绑；保留原始原因 |
| `src/presentation/selectionTypes.ts` | 普通路径与选择数据类型 | 共享展示请求与能力契约 | 无 |
| `src/presentation/routeTypes.ts` | core 坐标、路径和车次领域类型 | 多功能共享的纯路径展示类型 | 无 |
| `src/features/search/types.ts` | 搜索动作状态 | 搜索执行结果 | 无 |
| `src/presentation/stationTypes.ts` | core 列车类型 | 车站分组、筛选、方向与表格展示和排序契约 | 无 |
| `src/presentation/stationQuery.ts` | 站点分组与站点索引 | 规范化站点 ID、同城分组与输入诊断 | 无 |
| `src/platform/playbackEnvironment.ts` | 浏览器时钟、页面显隐与 interval | 可按运行时替换的播放时钟、显隐和调度能力 | 调用时读取平台、调度周期回调或监听显隐；取消函数释放监听和 timer |
| `src/presentation/transferTypes.ts` | TypeScript 类型声明 | 换乘时间轴展示类型 | 无 |
| `src/presentation/infoTypes.ts` | core 与共用展示类型 | 信息面板载荷及其子视图类型 | 无 |
| `src/app/components/DataSourcesPanel.vue` | 合成数据标记与地图署名容器 | 关于OCRIM 弹窗、项目简介、数据来源与许可及第三方声明链接 | 监听地图署名容器并挂载入口按钮，管理模态 dialog 打开与关闭 |
| `src/app/components/TrainLoadingNotice.vue` | 后台车次加载状态与重试回调 | 搜索区下方的非阻塞车次加载与错误重试提示条 | 无（通过回调触发局部重试或刷新） |
| `src/data/browser/trainDataWorker.ts` | 压缩车次字节、资源路径、解析阶段回调与 AbortSignal | 经确认握手还原的原始车次对象（不支持 Worker 或构造失败时返回 undefined 回退主线程） | 启动并回收模块 Worker，使用协作调度分批合并回传数据 |
| `src/data/browser/trainData.worker.ts` | 主线程传输的压缩车次缓冲与资源路径 | Brotli 解压、发布解码、坐标平铺后的有界数据分片消息 | 在 Worker 线程动态加载 `brotli-dec-wasm/web` 并通过 `postMessage` 与主线程握手 |
| `src/data/browser/trainDataChunks.ts` | 原始列车根对象或单个 `TrainDataChunk` 分片 | 平铺后的临时参考坐标、有界分片生成器与主线程增量写入结果 | `compactTemporaryRailgoGeometry` / `applyTrainDataChunk` 就地更新目标对象 |
| `src/data/loadingDates.ts` | 数据清单或元数据对象与候选日期键列表 | 线路/车次数据日期文本及加载面板展示行 | 无（纯函数） |
| `src/data/loadingStatus.ts` | 结构化资源加载状态事件与字节数 | 本地化加载进度文案及是否让出一次绘制的判断 | 无（纯函数） |
| `src/features/info/useInfoCardsViewModel.ts` | 详情状态、历史导航能力与展示回调 | `InfoCardsPanel` 所需的聚合只读视图模型与事件处理器 | 无（纯装配） |
| `src/features/search/searchUseCases.ts` | core 运行时、搜索参数与筛选预设 | 线路/路段/车站/路径/车次查询结果、预览选择与随机车次 ID | 调用 Core 查询（首次路径查询可能触发按需建图），不修改 UI 状态 |
| `src/features/search/useSearchOverlayViewModel.ts` | 搜索会话 ref、联想候选、筛选分组与面板动作 | `SearchOverlayPanel` 所需的聚合视图模型与输入法合成事件判定 | 无（纯装配） |
| `src/features/transfer/transferUseCases.ts` | core 运行时、换乘请求参数与车次预览参数 | 换乘方案载荷、时间轴条目、悬停预览及全天到达时间请求对象 | 调用 Core 换乘计算，不修改 UI 状态 |
| `src/features/transfer/components/TransferArrivalChart.vue` | 全天最早到达耗时曲线、选中分钟与换乘时间轴模型 | SVG 耗时曲线图与指针交互选中分钟事件 | 处理指针拖动与键盘焦点交互，通过事件上抛选中分钟 |
| `src/features/transfer/components/TransferArrivalDialog.vue` | 全天到达时间计算结果与关闭回调 | 全天到达时间模态对话框（含曲线图与对应换乘方案时间轴） | 管理模态 dialog 显隐与关闭事件 |
| `src/map/controllers/locationController.ts` | 地图实例、定位样式能力与 `GeolocationAdapter` | 定位状态切换（关闭/跟随/自由）与位置/航向/速度图层更新 | 启动或停止浏览器定位监听，更新地图中心与定位要素 |
| `src/map/controllers/trainLayerController.ts` | 地图实例、core 时刻表、列车样式能力与播放环境 | 列车实时/倍速运行位置图层与时间控制面板状态 | 操作 OpenLayers 列车图层与时间控件 DOM |
| `src/map/runtime/colorSchemeRuntime.ts` | 样式工厂、图层状态与目标配色方案名 | 颜色方案预热、切换、依赖车次配色失效重建及已初始化图例条目 | 重建样式图层并在切换失败时回滚先前配色与图例 |
| `src/map/runtime/dataPipelineRuntime.ts` | 数据源工厂、运行时 service slot、状态/日历/绘制回调与 AbortSignal | 地图优先启动流水线、后台车次局部重试与按开行日期重载控制器 | 驱动 OSM/车次加载、协作式 `replaceTrainsAsync` 规范化、按日重载刷新列车与受影响配色、释放原始缓存并启动列车 ticker |
| `src/map/runtime/eventLifecycle.ts` | 地图实例、铁路路段索引与顶层动作回调 | 点击事件到 `MapFeatureAction` 与独立坐标的转换及事件解绑函数；简化线路点击解析为最近的组成路段 | 注册/注销地图点击与视口移动事件监听 |
| `src/map/runtime/trainLayerTicker.ts` | 列车控制器与共享 `PlaybackEnvironment` | 受页面与图层双重可见性控制的周期播放调度器 | 按显隐状态启停定时器并在返回前台时按经过时间与倍率补算时刻 |
| `src/platform/browser/geolocation.ts` | 浏览器 `navigator.geolocation` 能力 | 实现 `GeolocationAdapter` 协议的定位适配器 | 请求浏览器定位权限并注册/清除位置监听 |
| `src/platform/cooperativeScheduler.ts` | 可选 `AbortSignal` 与交互态判定函数 | 空闲 8ms / 交互 6ms 预算的异步 `yieldControl` 调度函数 | 通过 `requestAnimationFrame` 与 `MessageChannel` 让出主线程并监听页面显隐/取消 |
| `src/platform/service-worker/registerServiceWorker.ts` | 构建基址、当前页面 URL 与新版本可用回调 | 绝对 SW scope URL 解析与生产环境注册取消函数 | 在生产环境注册同源 `service-worker.js`、监听更新并主动触发 `registration.update()` |
| `src/platform/service-worker/updateDetection.ts` | 当前数据清单、`localStorage`/`sessionStorage` 接口与部署基址 | 数据版本变更判定与一次性代码更新刷新标记存取 | 读写 `ocrim:data-manifest-version:v1` 与 `ocrim:application-update-reload:v1:<basePath>` |
| `src/presentation/geometry.ts` | 节点坐标数组 | 节点组算术重心坐标 | 无（纯函数） |
| `src/presentation/temporaryRailgoComparison.ts` | 正式 OSM 路径片段与 RailGo 参考折线坐标及采样步长 | 球面大圆距离均值、P95、25/50/100m 覆盖率、端点差及最大偏离区间（`TEMP_RAILGO_GEOMETRY`） | 无（纯函数） |
| `src/presentation/temporaryRailgoGeometry.ts` | 路径选择对象与含 `__temporaryRailgoGeometry` 的车次记录 | 附带还原后参考折线坐标的展示选择（`TEMP_RAILGO_GEOMETRY`） | 无（纯函数） |
| `src/shared/components/DialogCloseButton.vue` | 可选无障碍关闭标签 `label` | 通用圆形关闭按钮及 `close` 事件 | 无 |
| `src/shared/logger.ts` | 可变参数日志内容 | 无 | 开发/测试环境输出控制台调试日志，生产环境默认静默 |

## 关键数据流

1. `App.vue` 只保留组合根职责：装配 `useAppUiState/useAppHistory/useSearchActions/useTransferActions/useSearchPanelModel/useAppRuntimeShell/useLayerControlsModel`，并把搜索、信息和图层控制渲染委托给显式 props 组件。
2. `useAppRuntimeShell` 负责 loading、图层选择器和颜色方案切换壳层，内部调用 `useMapRuntime` 完成 `MapStyleFactory -> OpenLayersMap -> data source/core/layerState` 的渐进装配。
3. `map/runtime/dataPipelineRuntime.ts` 通过注入的数据源工厂调用 `createCoreFromOsmBytes/replaceTrainsAsync` 建立运行时；线路解压字节在 Core 内解码并取得所有权，路线图按需初始化，车次索引成功建立后释放加载器的原始时刻表缓存。
4. `useSearchSession` 拥有搜索草稿和快照；`useAppHistory` 协调历史，通过不写历史的 `infoPresentation` 恢复地图；`useSearchActions`/`useTransferActions` 通过显式 core/map service 调用领域函数，再驱动地图高亮与面板更新。
5. `useSearchPanelModel` 与 `useLayerControlsModel` 管理搜索面板装配、图例与图层控制派生状态，根组件传入显式能力。
6. Core 开放 index、routing、rules、codecs、analysis 五个受控入口，其他模块是内部实现；规则、编解码和分析放在各自同名目录，显式接收数据并返回结果。浏览器资源加载与 Brotli 由数据适配器处理，发布容器编解码与路径校验使用 codecs 入口。
7. `features/search/railwayViewModels.ts` 与 `features/search/search.viewmodels.ts` 调用 Core analysis 拓扑和车次分析后处理视觉排序、标注、表格与格式化；`presentation/route.ts`、`features/transfer/transfer.viewmodels.ts` 与 `map/viewModels.ts` 把 core 结果转换为所属职责的展示模型。

## 共享领域类型

1. `ShortestPathResult`（公共只读 `paths/dists` 嵌套结构；内部模型为 `RouteResult`）。
2. `TrainRecord/TrainStop`（`search/transfer` 共享）。
3. `MWay/StationRecord`（`DataLoader/OpenLayersMap/route` 共享）。
