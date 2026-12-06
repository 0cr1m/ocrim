# 前端构建与离线发布工具链

## 当前入口

前端使用 Vite 8 与 `@vitejs/plugin-vue`，代码检查使用 ESLint 10 flat config、TypeScript ESLint 8 和 Vue essential 规则。Workbox 的内部编译依赖由 `workbox-build` 管理，与应用的 Vite 编译配置分开。

| 命令 | 行为 |
| --- | --- |
| `npm run serve` | 仅监听 `localhost` 的开发服务器，固定端口 `8080`；端口占用时直接失败 |
| `npm run serve:lan` | 显式监听所有网卡（`0.0.0.0`），固定端口 `8080` |
| `npm run build` | 默认生成不带 sourcemap 的生产包；`GENERATE_SOURCEMAP=true` 可开启；随后生成 SW 并校验产物 |
| `npm run build:nomap` | 强制关闭应用与 SW 的 sourcemap（覆盖外部环境）；生成 SW 并校验产物 |
| `npm run build:map` | 强制生成带 sourcemap 的生产包（覆盖外部环境）；`.map` 文件不进入预缓存 |
| `npm run sw:generate` | 单独为已有 `build/web/` 重新生成 `service-worker.js`（一般由 `build*` 自动调用） |
| `npm run sw:verify` | 单独校验 `build/web/` 的离线清单、预缓存 URL 与非安装边界（一般由 `build*` 自动调用） |
| `npm run clean` | 清理 `build/` 下的网页与 Core 构建产物，不影响 `local/` |
| `npm run lint` | 检查 JS、CJS、MJS、TS、MTS 和 Vue 文件 |
| `npm run typecheck` | 运行 `tsc`、`vue-tsc` 与 Node 原生 SFC 类型擦除检查 |
| `npm run typecheck:core` | 单独使用 ES 类型检查 Core，不引入 DOM/Node 全局类型 |
| `npm run build:core` | 生成可独立安装的 ESM 核心包（`build/core/`）、类型声明和文档 |

## 配置边界

### 跨平台构建链

三个网页构建命令（`build` / `build:map` / `build:nomap`）均通过 `scripts/build-web.mts` 顺序执行：

1. `vite build --config config/vite.config.mts`
2. `scripts/generate-service-worker.mts`
3. `scripts/check-service-worker-build.mts`

三步共享同一组环境变量，任一步失败即中止。由于通过 Node 启动子进程，这三个命令在 Linux、macOS 和 Windows 上均可运行；`build:map` 与 `build:nomap` 的显式开关优先于 `GENERATE_SOURCEMAP`。

- Linux CI 同时检查 Lint、类型检查、Node 回归、生成文档无差异与子路径浏览器离线回归。
- macOS 与 Windows 的 smoke 任务执行类型检查、Node 回归与合成数据构建。详见 [CI 工作流](../../.github/workflows/ci.yml)。
- 另设有每周定时及手动触发的[依赖安全审计工作流](../../.github/workflows/dependency-audit.yml)（`npm audit --package-lock-only --audit-level=high`）。

### 环境变量与注入边界

| 环境变量 | 生效阶段 | 默认值与约束 |
| --- | --- | --- |
| `APP_BASE_PATH` | 开发 / 构建 / SW / 校验 | 默认 `/`；子路径须以 `/` 开头和结尾。由 `scripts/build-contract.mts` 统一校验，拒绝外部 URL、查询、片段、反斜杠、目录穿越、编码分隔符以及原始或百分号编码的 ASCII 控制字符 |
| `SW_REQUIRE_OFFLINE_DATA` | 构建产物校验 | 设为 `1` 时要求 `build/web/data/` 必须包含有效清单及两份资源；未设置时允许无数据验证应用壳 |
| `GENERATE_SOURCEMAP` | `npm run build` | 设为 `true` 时为应用和 SW 生成 `.map`；`build:map` 与 `build:nomap` 覆盖此项 |
| `VUE_APP_CARTO_BASEMAP_API_KEY` | 开发 / 构建 | 可选 CARTO 在线底图 Key，会编译进浏览器产物并随瓦片请求发出，**不得存放服务端秘密** |
| `PUPPETEER_EXECUTABLE_PATH` | 浏览器测试 / 基准 | 显式指定 Chrome/Chromium 可执行文件路径 |
| `PUPPETEER_SKIP_DOWNLOAD` | `npm ci` | 设为 `true` 可复用本机浏览器、跳过 Puppeteer 浏览器下载 |

Vite 仅通过 `define` 内联三个前端常量：`process.env.NODE_ENV`、`process.env.BASE_URL` 和 `process.env.VUE_APP_CARTO_BASEMAP_API_KEY`，不会把整个 `process.env` 注入浏览器。

**CARTO Key 的读取差异（`config/vite.config.mts`）**：

- **开发模式（`serve`）**：通过 `loadEnv` 从 `local/env/` 读取 `.env*` 文件（推荐 `local/env/.env.local`）及进程环境变量，操作系统环境变量优先。
- **生产构建（`build`）**：设置 `envDir: false`，**不读取**任何 `.env*` 文件，仅读取构建进程显式传入的 `VUE_APP_CARTO_BASEMAP_API_KEY`。

仓库文档中的 `APP_BASE_PATH=/... SW_REQUIRE_OFFLINE_DATA=1 ...` 示例采用 POSIX shell 语法。Windows PowerShell 需先设置环境再运行同一个构建命令：

```powershell
$env:APP_BASE_PATH = '/ci-subpath/'
$env:SW_REQUIRE_OFFLINE_DATA = '1'
npm run build:nomap
```

构建无需底图 Key 的公开演示时，使用站点的实际路径，并先执行 `Remove-Item Env:VUE_APP_CARTO_BASEMAP_API_KEY -ErrorAction SilentlyContinue`，清除当前 PowerShell 会话中的 Key。

### 原始 Brotli 传输与开发中间件

应用在浏览器端通过 WASM 自行解压 `.json.br` 和 `.bin.br` 数据，因此静态服务**必须提供原始压缩字节，禁止添加 `Content-Encoding: br`**。

- **开发与预览**：Vite 静态服务器默认按 `.br` 后缀添加 `Content-Encoding: br`，会导致浏览器提前解压进而使应用解压失败。`config/vite.config.mts` 的 `raw-brotli-data` 中间件与 `config/published-data.mts` 的 `publishedDataPlugin` 显式设置 `Content-Encoding: identity` 和 `Content-Type: application/octet-stream`，保留原始压缩字节。
- **开发数据访问**：`/data/` 只提供发布清单及其引用的常规文件，排除符号链接。`serve:lan` 会让局域网内可访问开发服务的设备读取这套发布数据。
- **许可原文与第三方声明**：开发模式下 `serveDevelopmentNotices` 中间件直接按纯文本提供 `<APP_BASE_PATH>LICENSE` 和 `<APP_BASE_PATH>THIRD_PARTY_NOTICES.md`，避免 Vite 将无后缀 `LICENSE` 当作模块处理；生产构建时由 `scripts/third-party-notices.mts` 根据实际打包模块（含主包、Worker、Workbox 运行时与静态图标/WASM 声明）自动产出 `LICENSE.txt` 与 `THIRD_PARTY_NOTICES.txt`。
- **数据目录独占**：构建阶段 `publishedDataPlugin` 仅复制 `local/published/data-manifest.json` 及其引用的两份常规文件到 `build/web/data/`，并拒绝向已有 `data/` 目录混入多余文件。
- **正式部署**：托管 `build/web/` 的静态服务器同样需按原始字节提供 `.br`，不要设置 `Content-Encoding: br`。回归测试会直接启动开发与预览服务器，在根路径和子路径下逐字节比对 `fetch` 响应与磁盘 `.br` 文件。

## 离线发布契约

`scripts/generate-service-worker.mts` 在 Vite 完成后调用 Workbox `generateSW`。应用壳、WASM、数据清单和版本化 `.br` 数据（OSM `.bin.br`、列车 `.json.br`）统一使用带部署基址的绝对预缓存 URL。Worker 内联 Workbox runtime，不生成 Web App Manifest 或 PWA 安装入口。

- **更新等待策略**：新 Worker 预缓存完成后进入等待态，等待用户点击确认再激活，不自动 `skipWaiting` 或 `clientsClaim`。
- **回滚与清理**：启用 `cleanupOutdatedCaches` 清理过期缓存；新版本预缓存失败时，旧完整缓存保持可用。
- **缓存预算**：单个预缓存文件上限 **20 MiB**，离线压缩数据合计上限 **24 MiB**（定义于 `scripts/build-contract.mts`）。
- **清单与资源校验**：`SW_REQUIRE_OFFLINE_DATA=1` 要求产物必须包含有效清单和两份数据；只要 `data-manifest.json` 存在，校验器就会检查两项逻辑资源（`OSM.json` 与 `trains.json`）、文件大小及 SHA-256 哈希，并拒绝清单外的多余数据文件。
- **静态产物断言**：`scripts/check-service-worker-build.mts` 解析生成的 `service-worker.js` AST，精确比对每条预缓存条目的完整 URL（含部署基址）与应用壳、离线数据及非安装边界（禁止 `manifest.webmanifest`、`rel="manifest"`、`mobile-web-app-capable`、`apple-touch-icon`）。任何生成器 warning 或校验失败都会中止构建。

## 回归验证

```sh
npm run lint
npm test
APP_BASE_PATH=/ci-subpath/ SW_REQUIRE_OFFLINE_DATA=1 npm run build:nomap
npm run test:e2e:sw
```

- 无真实数据的干净环境先运行 `npm run sw:fixture`。fixture 含两站、一条铁路和一趟有效车次，复用正式 Brotli 发布器并拒绝覆盖已有数据；独立输出目录可通过 `--output-dir=<空目录>` 指定。
- 浏览器测试依次检查 `PUPPETEER_EXECUTABLE_PATH`、Puppeteer 浏览器缓存与系统常见 Chrome/Chromium 路径。已有本机浏览器时，可用 `PUPPETEER_SKIP_DOWNLOAD=true npm ci` 跳过浏览器下载。
- 完整测试分类与 E2E 覆盖矩阵见[测试维护指南](../../tests/README.md)。
