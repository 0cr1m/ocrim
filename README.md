# OCRIM

OCRIM 是一个交互式铁路地图 Web 应用，面向中国大陆（CR）、台湾铁路（TR）与台湾高铁（THSR）的铁路基础设施、列车时刻、路径规划与换乘分析。

- **前端应用 (`src/`)**：基于 Vue 3 与 OpenLayers，支持离线缓存（Service Worker）与移动端自适应布局。
- **纯领域核心 (`core/`)**：无框架、无 DOM/Node 依赖的 TypeScript 核心库，可独立构建为 `@ocrim/core`。
- **数据流水线 (`preprocess/`)**：从 OpenStreetMap、China Railway GTFS、RailGo、路路通与 TDX 构建并压缩版本化离线数据。

## 核心功能

- **多维铁路图层与配色**：提供 `车次密度`、`最高速度`、`线路名称`、`基本信息` 与 `调试：线路方向` 五种配色，每种均可按 `全部`、`高速`、`普速` 范围切换；支持桥梁/隧道标注与非客运车站/线路所开关。
- **按时刻表模拟与倍速播放**：在地图上模拟列车运行，支持时间滑块、暂停、快进与后台自动省电休眠。
- **搜索、路径与换乘**：
  - **统一搜索**：输入车次号、单站、城市或逗号分隔的有序多站，支持拼音与简拼联想。
  - **随机车次**：按运营网络、车种与等级（CR `G/D/C/S/Z/N/V/Y` 及历史 `T/K/-` 与 `动车/动集/普速`，TR `自強/莒光/區間快/區間`，THSR）筛选抽取。
  - **物理路径计算**：按 `高铁/动车` 或 `动集/普速` 规则计算多站顺序最短铁路路径。
  - **中转计算与全天到达时间**：支持最小换乘时间、同城出站中转开关与接驳速度、路线去重模式（`按城市`/`按车站`/`不去重`）及搜索方案数；内置 **00:00–23:59 全天最早到达耗时曲线**与对应换乘时间轴。
- **交互详情与统计**：点击地图上的线路、路段、车站或列车查看详情卡片（含进出站方向聚类、直达范围高亮与前进/后退历史栈），并通过「列车统计」面板查看网络分类、车站车次频次及六项运行排行。

## 快速开始

环境要求：**Node `>=22.13 <23`**（固定版本见 [.nvmrc](.nvmrc)）与 **npm `>=10.9 <11`**（见 [package.json](package.json)）。

```sh
npm ci
npm run sw:fixture
npm run serve
```

1. 启动后访问 <http://localhost:8080>（开发模式不注册 Service Worker）。
2. 待车次加载完成后，点击顶部搜索框输入 `G1`：车次详情应显示 **08:00 从甲站发车、08:10 到达乙站**，全程 10 公里。
3. 合成样例包含 2 座车站、1 条线路和 1 趟车次，可用于体验车次查询、物理路径计算与直达查询；演示多车次换乘需要包含可衔接车次的数据集。
4. `npm run sw:fixture` 拒绝覆盖已有的 `local/published/` 数据；已有发布数据时直接运行 `npm run serve` 即可。

### 可选：配置 CARTO 在线底图 Key

- **默认行为**：未配置 key 时，应用仍会尝试请求 CARTO 无标注底图，显示效果取决于网络和供应商的访问限制。公开部署可按供应商条款配置自己的底图 key。 [数据来源与许可](docs/data-sources.md)
- **本地开发**：创建 `local/env/.env.local` 并写入 `VUE_APP_CARTO_BASEMAP_API_KEY=<your-key>`。
- **生产构建**：构建阶段不读取 `.env*` 文件，需向构建进程显式传入环境变量 `VUE_APP_CARTO_BASEMAP_API_KEY`。
- 配置的 Key 会编译进浏览器产物并随瓦片请求发送，请勿用于保存私密服务端凭据；详见[隐私说明](docs/privacy.md)与[工作区布局](docs/development/workspace-layout.md)。

## 构建与离线部署

### 公开合成数据演示

在新目录克隆公开源码并使用独立的构建目录。将示例中的 `OWNER/REPO` 换成实际源码仓库。发布指定版本时，在安装依赖前切换到对应提交或标签。这组命令生成合成数据，并为本次构建清空底图 key。

```sh
git clone https://github.com/OWNER/REPO.git ocrim-demo
cd ocrim-demo
npm ci
npm run sw:fixture
APP_BASE_PATH=/ VUE_APP_CARTO_BASEMAP_API_KEY= SW_REQUIRE_OFFLINE_DATA=1 npm run build:nomap
```

站点部署在子路径时，将 `APP_BASE_PATH` 换成实际路径，例如 `/ocrim-pages/`，首尾都保留 `/`。Windows PowerShell 可用 `$env:` 设置这些变量。 [PowerShell 写法](docs/development/build-and-offline-toolchain.md#配置边界)

### 使用真实数据部署

在独立工作区准备 `local/published/` 中的有效发布数据。对外分发前，确认对应数据版本的使用范围、再分发授权和署名要求。构建校验验证文件完整性，不区分合成数据与真实数据。 [数据来源与许可](docs/data-sources.md)

```sh
APP_BASE_PATH=/ SW_REQUIRE_OFFLINE_DATA=1 npm run build:nomap
```

### 静态托管

- 通过 **HTTPS** 托管 `build/web/`；其中的 `data/` 目录仅包含 `data-manifest.json` 及其引用的两份内容寻址资源（`OSM.<hash>.bin.br` 与 `trains.<hash>.json.br`）。
- 静态服务需原样提供 `.br` 文件，应用在浏览器端通过 WASM 解压。响应应省略 `Content-Encoding: br`。 [正式部署的传输设置](docs/development/build-and-offline-toolchain.md#原始-brotli-传输与开发中间件)
- 首次在线打开并完成 Service Worker 预缓存后，应用壳、铁路图层、车次查询与换乘均可离线冷启动使用（第三方 CARTO 底图瓦片不进入预缓存；新版预缓存失败时自动保留上一版完整缓存）。

## 处理真实数据

真实数据不随源码分发。获取或公开真实数据前，请先阅读[数据来源与许可](docs/data-sources.md)并安装 OSM 过滤所需的 `osmium-tool`（见 [OSM 下载环境](docs/data-pipeline/osmium-download.md)）。

- **交互式菜单**：运行 `npm run preprocess`，新建或打开项目。下载 CR 时可选 GTFS、RailGo 或路路通，再按需下载 TR（TDX）和 OSM（Geofabrik + osmium）并执行处理。
- **命令行一键运行**：

```sh
npm run preprocess -- --projectname=my-map --download-osm=osmium --download-cr=gtfs --download-tr
```

- `--download-cr` 接受 `gtfs`（GTFS）、`railgo` 和 `lltskb`。车次日期默认使用本机当天，可用 `--train-date=YYYY-MM-DD` 指定开行日。发布结果写入共享目录 `local/published/`，可使用 `npm run preprocess:validate` 执行三项完整自检。
- 完整参数、六阶段算法与缓存机制见[数据处理阶段](docs/data-pipeline/data-process-stages.md)及 [CR 数据获取](docs/data-pipeline/cr-download.md#获取与缓存)。

## 独立核心库（`@ocrim/core`）

运行 `npm run build:core` 会在 `build/core/` 生成可整体复制或本地安装的独立 ESM 核心包（含 TypeScript 类型声明，无运行时外部依赖），开放主入口及 `/routing`、`/rules`、`/codecs`、`/analysis` 五个受控入口。详细用法与契约见 [core/README.md](core/README.md)。

## 验证命令

```sh
npm run lint           # ESLint 检查（TS / Vue / 仓库脚本）
npm test               # 全项目类型检查（tsc + vue-tsc + SFC 语法擦除）与 Node 回归
npm run typecheck:core # 验证 Core 不依赖 DOM / Node 全局类型
```

浏览器离线 E2E 回归（需要本机 Chrome/Chromium；干净工作区请先运行 `npm run sw:fixture`）：

```sh
APP_BASE_PATH=/ci-subpath/ SW_REQUIRE_OFFLINE_DATA=1 npm run build:nomap
npm run test:e2e:sw
```

测试矩阵涵盖离线冷启动、更新失败回滚、WASM/模块加载恢复、后台车次重试、键盘搜索、全天到达图表与移动端布局。更多说明见[测试维护指南](tests/README.md)与 [CI 工作流](.github/workflows/ci.yml)。

## 文档导航

完整文档地图请见 [docs/README.md](docs/README.md)，常用入口如下：

- **架构与核心**：[项目结构](docs/architecture/project-structure.md) · [前端依赖](docs/architecture/frontend-dependencies.md) · [状态所有权](docs/architecture/state-ownership-and-boundaries.md) · [Node 模块边界](docs/architecture/module-boundaries.md) · [前端 I/O 清单](docs/architecture/frontend-io-types.md) · [Core 契约](core/README.md)
- **数据流水线**：[处理阶段](docs/data-pipeline/data-process-stages.md) · [OSM 下载](docs/data-pipeline/osmium-download.md) · [CR 下载](docs/data-pipeline/cr-download.md) · [预处理依赖](docs/data-pipeline/dependencies.md) · [数据格式与 I/O](docs/data-pipeline/io-types.md)
- **开发与构建** · [工作区布局](docs/development/workspace-layout.md) · [构建工具链](docs/development/build-and-offline-toolchain.md) · [TypeScript 规范](docs/development/typescript-guide.md) · [启动性能基准](docs/development/startup-performance.md)
- **测试与数据合规** · [测试维护](tests/README.md) · [数据来源与许可](docs/data-sources.md) · [隐私说明](docs/privacy.md)

## 许可证

OCRIM 自有代码与文档采用 [MIT 许可证](LICENSE)。外部铁路数据、在线底图与第三方软件/图标保留各自条款，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与[数据来源与许可](docs/data-sources.md)。
