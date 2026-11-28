# OCRIM 文档索引

本文按角色和主题组织 OCRIM 的全部文档。新接触项目时，建议先阅读仓库根目录的 [README.md](../README.md)。

## 快速导航

| 如果你想…… | 推荐阅读 |
| --- | --- |
| 本地跑起地图或体验合成数据 | [README：快速开始](../README.md#快速开始) |
| 了解项目目录、模块分层与新文件放哪 | [项目结构与依赖边界](architecture/project-structure.md) |
| 单独复用铁路算法与数据编解码库 | [OCRIM Core 公共契约](../core/README.md) |
| 下载真实 OSM / CR / TR 数据并生成离线包 | [数据处理阶段与流水线](data-pipeline/data-process-stages.md) |
| 确认数据许可、署名义务与隐私边界 | [数据来源与许可](data-sources.md) · [隐私说明](privacy.md) |
| 构建生产包、配置子路径和托管静态文件 | [前端构建与离线发布工具链](development/build-and-offline-toolchain.md) |
| 参与开发或运行回归测试 | [TypeScript 规范与类型检查](development/typescript-guide.md) · [验证命令](../README.md#验证命令) · [测试维护](../tests/README.md) |

## 架构与领域核心

| 文档 | 内容摘要 |
| --- | --- |
| [OCRIM Core](../core/README.md) | 独立核心库 `@ocrim/core` 的五个公开入口、数据所有权、寻路/换乘/全天到达时间算法、分析接口与打包方式 |
| [项目结构与依赖边界](architecture/project-structure.md) | 仓库目录树、各层职责、依赖规则与新文件放置指南 |
| [前端依赖与运行时生命周期](architecture/frontend-dependencies.md) | 前端模块分层、启动/卸载与协作调度、渐进图层构建及后台车次加载机制 |
| [状态所有权与边界验证](architecture/state-ownership-and-boundaries.md) | 核心状态与能力所有者速查表、Core 公共边界及静态边界测试规则 |
| [Node 模块边界](architecture/module-boundaries.md) | 根目录与局部 ESM `package.json` 约定、`.ts`/`.mts`/`.mjs`/`.cjs` 使用边界 |
| [前端输入/输出类型整理](architecture/frontend-io-types.md) | 由 `npm run docs:io-types` 自动生成的模块级输入、输出与副作用清单 |

## 数据获取与预处理流水线

| 文档 | 内容摘要 |
| --- | --- |
| [数据处理阶段与流水线](data-pipeline/data-process-stages.md) | `npm run preprocess` 交互菜单、CLI 参数、`data-process-0` 至 `data-process-5` 算法、车站 600 m 例外名单与发布后自检 |
| [OSM 下载与 osmium 环境](data-pipeline/osmium-download.md) | `osmium-tool` 安装、环境变量、缓存复用/重建策略及磁盘资源说明 |
| [CR 数据获取（GTFS + RailGo）](data-pipeline/cr-download.md) | China Railway GTFS 与 RailGo 补充库抓取校验、跨午夜修正、临时参考轨迹对照与 `compare:railgo` 报告 |
| [预处理依赖与目录边界](data-pipeline/dependencies.md) | `preprocess/` 目录结构、内部与跨目录依赖图、状态隔离与边界测试 |
| [预处理输入/输出与发布格式](data-pipeline/io-types.md) | 阶段交接数据结构、发布编码协议（`OSMCOL01` / `omit-empty-v1` / `id-kind-v1` / `path-distance-dictionary-v1`）与文件级 I/O 表 |

## 开发、构建与测试

| 文档 | 内容摘要 |
| --- | --- |
| [工作区布局与本地目录](development/workspace-layout.md) | `local/` 与 `build/` 目录清理原则、统一路径配置、开发/生产 `data/` 映射与 `.env.local` 规则 |
| [前端构建与离线发布工具链](development/build-and-offline-toolchain.md) | Vite / ESLint / Workbox 命令、`APP_BASE_PATH` 校验、原始 Brotli 传输头、SW 缓存预算与 CI 矩阵 |
| [TypeScript 规范与类型检查](development/typescript-guide.md) | 严格配置与可擦除语法要求、三路类型检查分工及 Core 独立性验证 |
| [测量网页启动性能](development/startup-performance.md) | 使用 `scripts/benchmark-startup.mts` 测量冷启动、CPU 降速、离线启动、拖拽响应及双版本对照 |
| [测试维护指南](../tests/README.md) | Node 单元测试分类索引、真实浏览器 E2E 回归流程与新增测试约定 |

PR 中请说明行为变化、验证结果和使用的数据来源。更新前端输入或输出契约时，同步更新生成脚本并提交 `npm run docs:io-types` 的生成结果。 [前端 I/O 文档](architecture/frontend-io-types.md)

## 许可与数据合规

| 文档 | 内容摘要 |
| --- | --- |
| [数据来源与许可](data-sources.md) | OSM (ODbL 1.0)、TDX (政府資料開放授權條款)、China Railway GTFS (CC BY 4.0)、RailGo 授权边界与 CARTO 底图要求 |
| [隐私说明](privacy.md) | 本地计算原则、定位权限、第三方瓦片请求、浏览器存储键名及服务日志说明 |
| [第三方资源与声明](../THIRD_PARTY_NOTICES.md) | 静态图标归属及 Web/Core 构建自动收集 `THIRD_PARTY_NOTICES.txt` 的规则 |
