# 测试维护

Node 测试按职责组织在本目录的 `*.test.ts` 中，真实浏览器回归位于 `e2e/`。

- 核心：归一化（`normalize.test.ts`）、寻路（`route.test.ts`）、换乘（`transfercalc.test.ts`）、列车位置（`train-positions.test.ts`）、规则配置（`rail-system-profile.test.ts`）和独立公共 API（`core-public-api.test.ts`）。
- `transfer-time.test.ts`：FVT/LVT、全天最早到达区间、跨日与接驳边界；用独立的发车事件扫描逐一核对 1440 个出发分钟，并约束图表仅含斜率 -1 的下降段和向上竖线。
- 不可达预检：跨孤立路网不构建完整寻路图；换乘尊重停站方向、筛选与同城开关，并在无解时跳过详细路径处理。
- `core-analysis.test.ts` 覆盖线路拓扑、进出站方向、直达范围、跨日时刻、全量车次与车站排行，包括同站重复停靠的计数规则。
- 数据：OSM/列车编码（`osm-encoding.test.ts`、`train-route-encoding.test.ts`）、预处理空间匹配（`preprocess-spatial.test.ts`）、发布与压缩（`published-data.test.ts`、`preprocess-compression.test.ts`）、自检（`preprocess-validation.test.ts`）、下载任务（`download-tasks.test.ts`）和参考路径对照（`railgo-comparison.test.ts`）。`gtfs-download.test.ts` 覆盖日历例外、CSV/ZIP 校验、跨午夜日期、失败保留缓存及完整流水线，验证已有 RailGo 缓存时仍生成纯 GTFS 车次。`railgo-download.test.ts` 覆盖独立 RailGo 的开行日、跨午夜停站、缓存、ZIP 和参考几何。`lltskb-download.test.ts` 覆盖路路通开行规则、交路车型、缓存和流水线入口。
- 预处理结构（`preprocess-utils.test.ts`、`preprocess-worker.test.ts`）：共享参数的严格解析、发布专用选项、阶段与工具的依赖方向，以及三组自检共用一次 Core 加载、保持诊断顺序和错误传播。
- 应用：数据加载与取消（`data-loading.test.ts`、`train-data-worker.test.ts`、`runtime-recovery.test.ts`）、壳层生命周期（`app-runtime-shell.test.ts`）、协作调度（`cooperative-scheduler.test.ts`）、地图图层与样式（`layer-runtime.test.ts`、`map-runtime.test.ts`、`map-styles.test.ts`、`train-layer.test.ts`）、搜索与详情展示（`search-actions.test.ts`、`search-panel-model.test.ts`、`search-suggestions.test.ts`、`info-presentation.test.ts`、`usecases.test.ts`）。
- 工具链：模块边界（`module-boundaries.test.ts`）、工作区布局（`workspace-layout.test.ts`）、构建与离线产物（`build-contract.test.ts`）以及第三方声明完整性（`license-notices.test.ts`）。

`npm test` 执行全项目类型检查和 Node 测试；`npm run test:run` 只运行 Node 测试。
`npm run typecheck:core` 单独验证 Core 无 DOM/Node 全局类型；公共 API 测试还会实际打包并在无依赖外部项目中运行和检查类型。
Node 测试使用合成数据、隔离临时目录和注入传输；真实 HTTP 检查只监听本机。
`npm run test:e2e:sw` 需要可启动的 Chrome/Chromium 和本机回环监听权限。先按 [README 的验证命令](../README.md#验证命令)构建 `/ci-subpath/` 生产包。浏览器回归覆盖离线冷启动、更新失败保留旧版、解码失败恢复、后台车次重试、键盘搜索、车次高亮与历史恢复、全天到达图表和窄屏布局。合成样例没有 RailGo 几何，参考偏差指标的浏览器断言会按实际数据走无参考线分支。

新增回归优先放进同职责文件。完整格式异常矩阵集中在编码或契约测试中，各消费者保留代表性的接入失败和恢复用例。测试应验证结果、输入所有权或必要的性能行为，调节常量和源码语句结构不作为固定契约。

`brotli-decoder-recovery.test.ts` 单独运行在 Node 测试进程中，确保实际 WASM 解码器从未初始化的状态开始；合并到已使用解码器的文件会掩盖首次初始化失败。
