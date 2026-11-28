# 工作区布局与本地目录

根目录保留 `src/`、`core/`、`preprocess/`、`scripts/`、`tests/`、`docs/`，受版本控制的图标等静态资源源码位于 `src/assets/`。工具配置集中在 `config/`；`index.html`、`package.json`、`package-lock.json`、`tsconfig.json`、`README.md` 及 Git/Node 配置文件保留在根目录约定位置。根 `tsconfig.json` 继承 `config/tsconfig.base.json`。

## 本地与构建目录

| 路径 | 内容 | 清理与提交原则 |
| --- | --- | --- |
| `local/projects/<项目>/` | 下载来源、缓存和各阶段中间数据 | 忽略提交；预处理默认退出时清理阶段中间文件，`--keep-intermediate` 可保留 |
| `local/published/` | 数据清单、OSM 与车次发布资源 | 忽略提交；由预处理阶段 5 或 `npm run sw:fixture` 生成 |
| `local/env/.env.local` | 本机开发环境变量（如 CARTO 底图 Key） | 忽略提交；保留本机配置 |
| `local/cache/` | Vite 等工具缓存（如 `local/cache/vite`） | 忽略提交；可随时删除并重建 |
| `local/reports/` | 本地对照分析报告（如 `compare:railgo` 输出） | 忽略提交；按需生成 |
| `local/private/` | 本机运维记录与私有工作文件 | 忽略提交；不公开、不作为静态资源或构建输入 |
| `build/web/` | 可部署的网页、Service Worker、静态资源及数据副本 | 忽略提交；由 `npm run build*` 重建 |
| `build/core/` | 独立 ESM Core 包、类型声明与文档 | 忽略提交；由 `npm run build:core` 重建 |

`npm run clean` 只删除 `build/`，不影响 `local/`。`local/`、`build/` 和 `node_modules/` 均在 `.gitignore` 中忽略；`package-lock.json` 与受版本控制的自动生成文档（`docs/architecture/frontend-io-types.md`）保留在源码树中。

## 统一路径配置

Node 工具统一从 `config/paths.mts` 读取相对目录常量（`LOCAL_DIRECTORY`、`PROJECTS_DIRECTORY`、`PUBLISHED_DIRECTORY`、`ENV_DIRECTORY`、`CACHE_DIRECTORY`、`STATIC_ASSETS_DIRECTORY`、`BUILD_DIRECTORY`、`WEB_BUILD_DIRECTORY`、`CORE_BUILD_DIRECTORY`）或调用 `resolveRepositoryPaths(root?)`。

- 预处理脚本默认相对于当前工作目录读写，隔离测试可切换工作目录或显式传入目录。
- 网页、核心包与 Service Worker 构建脚本默认定位仓库根目录。
- `core/` 和浏览器领域代码不导入 `config/paths.mts`。

## 发布数据与 URL

磁盘存储路径与浏览器访问 URL 严格解耦：数据清单中的资源路径使用 `data/...`，浏览器请求部署基址下的 `<APP_BASE_PATH>data/data-manifest.json`。

- **开发服务**：`config/published-data.mts` 通过 `<APP_BASE_PATH>data/` 提供 `local/published/` 中的清单及其引用的常规文件，排除符号链接。Vite 的文件访问规则禁止直接读取 `local/` 与旧版 `.local/`。使用 `serve:lan` 时，这套发布数据可供局域网内能够连接服务的设备读取。
- **静态资源与生产构建**：Vite 的 `publicDir` 指向 `src/assets/`，浏览器按 `img/...` 访问。生产构建时仅复制 `local/published/data-manifest.json` 及其引用的两份资源到 `build/web/data/`，随后由 Workbox 扫描整个 `build/web/`。公开演示使用合成数据。
- **预览与正式托管**：静态服务只读取 `build/web/`。`.br` 文件必须保留原始压缩字节，**禁止设置 `Content-Encoding: br`**，由应用在浏览器端自行解压。
- **本地自检**：`npm run preprocess:validate` 直接读取 `local/published/`，将清单中的 `data/` 前缀映射为该目录下的实际文件名。

## 命令与本地环境变量

日常直接使用根目录 npm 脚本（`serve`、`lint`、`test`、`build:nomap`、`build:core` 等），脚本已内建集中配置路径。如需直接调用底层工具：

- Vite：`--config config/vite.config.mts`
- ESLint：`--config config/eslint.config.mjs`
- TypeScript 专项检查：`config/tsconfig.core.json`、`config/tsconfig.vue.json`

本地开发需要 CARTO 在线底图 Key 时，创建 `local/env/.env.local` 并写入 `VUE_APP_CARTO_BASEMAP_API_KEY=<your-key>`。生产构建不读取 `.env*` 文件，需向构建进程显式传入同名环境变量（详见[前端构建与离线发布工具链](build-and-offline-toolchain.md#配置边界)）。

> 若旧工作区遗留 `.local/` 目录，可在仓库根目录执行 `mv .local local` 迁移已有数据。
