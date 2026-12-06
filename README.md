# OCRIM

OCRIM 是一个交互式铁路地图 Web 应用，面向中国大陆（CR）、台湾铁路（TR）与台湾高铁（THSR）的铁路基础设施、列车时刻、路径规划与换乘分析。

[打开在线地图](https://0cr1m.github.io/)

- **前端应用 (`src/`)**：基于 Vue 3 与 OpenLayers，支持离线缓存（Service Worker）与移动端自适应布局。
- **铁路计算库 (`core/`)** 可作为 `@ocrim/core` 直接在 Node.js 中运行，提供车次查询、列车位置推算、铁路寻路和换乘计算。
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

本地运行需要 **Node `>=22.13 <23`**（固定版本见 [.nvmrc](.nvmrc)）和 **npm `>=10.9 <11`**。

首次运行可用 `npm run sw:fixture` 生成两座车站、一条线路和一趟列车的样例。如果 `local/published/` 中已有数据，跳过这一步。

```sh
git clone https://github.com/0cr1m/ocrim.git
cd ocrim
npm ci
npm run sw:fixture
npm run serve
```

打开 <http://localhost:8080>。使用样例数据时，搜索 `G1` 可以查看从甲站 08:00 发车、到乙站 08:10 的车次。

## 下载和更新数据

真实铁路和时刻表数据需自行获取。下载和处理 OSM 数据需要安装 `osmium-tool`。 [OSM 下载环境](docs/data-pipeline/osmium-download.md) · [数据来源与许可](docs/data-sources.md)

运行 `npm run preprocess` 打开菜单，可以分步下载 OSM、CR 、TR、THSR数据，再运行预处理。
也可以用下面的命令一次完成下载和处理。

```s
npm run preprocess -- --projectname=my-map --download-osm=osmium --download-cr=gtfs --download-tr
```

`--download-cr` 可选 `gtfs`、`railgo` 或 `lltskb`。车次默认使用本机当天，可加 `--train-date=YYYY-MM-DD` 选择开行日。预处理结果写到 `local/published/`，供本地网页和构建命令读取。 [预处理参数与数据自检](docs/data-pipeline/data-process-stages.md)

## 构建并部署网页

准备好 `local/published/` 里的样例或实际数据后，在项目根目录构建网页。

```sh
npm run build
```

网页和它使用的数据都在 `build/web/`。要把网页放到网上，将该目录的内容发布到 GitHub Pages 等支持 HTTPS 的网站托管服务。首次在线打开并完成缓存后，铁路图层、车次查询和换乘可离线使用。

部署到网站子路径时需设置 `APP_BASE_PATH`，服务器也需要原样提供 `.br` 数据文件。发布真实数据前请核对再分发许可。 [构建与部署配置](docs/development/build-and-offline-toolchain.md) · [数据来源与许可](docs/data-sources.md)

### 可选的 CARTO 底图

本地开发可在 `local/env/.env.local` 设置 `VUE_APP_CARTO_BASEMAP_API_KEY`。构建网页时，在运行构建命令前把同名变量设到环境中。这个 Key 会随网页发给浏览器，应使用适合公开站点的底图 Key。 [底图配置](docs/development/build-and-offline-toolchain.md#配置边界) · [隐私说明](docs/privacy.md)

## 独立核心库（`@ocrim/core`）

在 Node.js 脚本或服务端代码里可以直接导入 `@ocrim/core`。传入铁路图和时刻表，就能调用这些查询和计算。

- **查车次和列车位置**。按车次号、按经过的车站顺序或按路段查车次，并根据时刻表计算列车在指定时刻的位置。
- **算铁路路径和换乘**。计算经过指定站点的最短铁路路径、按时刻表可行的换乘方案，以及全天各出发时刻对应的最早到达时间。
- **做铁路和车次分析**。分析线路分支、进出站方向和直达范围，统计车次数、运行里程、耗时和速度。
- **识别和转换数据**。识别站点和车次、划分车次类型，并对铁路图和列车路径数据进行编解码。

运行 `npm run build:core` 会在 `build/core/` 生成可整体复制或本地安装的 ESM 包，附 TypeScript 类型声明，无运行时外部依赖。 [安装方法、调用示例与接口说明](core/README.md)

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
