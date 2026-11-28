# 项目结构与依赖边界

本仓库同时包含浏览器应用、框架无关的铁路领域核心，以及生成离线数据的预处理流水线。目录按“运行环境”与“业务职责”分层，避免把组件、算法与脚本混在同一层。

## 仓库目录树

```text
ocrim/
├── src/                  # Vue 3 + OpenLayers 前端应用
│   ├── app/              # 应用壳、全局状态、装配与运行时 service
│   ├── assets/           # 受版本控制的图标等静态资源源码
│   ├── data/             # 数据清单、下载、Brotli 解压与后台车次 Worker
│   ├── features/         # 用户功能：info、search、transfer、layer-controls
│   ├── map/              # OpenLayers 适配、图层、样式、控制器与地图运行时
│   ├── presentation/     # 多功能共享的纯展示契约与转换
│   ├── platform/         # 浏览器定位、Service Worker、取消等待、协作调度与播放环境
│   └── shared/           # 前端共用工具、样式与小型组件
├── core/                 # 纯 TypeScript 领域核心（无 Vue/OpenLayers/DOM/Node 依赖）
│   ├── rules/            # 身份、分类、距离和名称匹配规则
│   ├── codecs/           # 发布数据编解码和资源路径校验
│   └── analysis/         # 铁路拓扑、方向、直达范围和数值统计
├── preprocess/           # 数据获取、六阶段预处理与发布自检
│   ├── download/         # OSM、CR、TR 外部数据下载入口
│   ├── pipeline/         # data-process-0 至 5 算法与薄流水线入口
│   ├── validation/       # 三组发布自检与共用一次加载的总入口
│   ├── lib/              # 共用的 I/O、参数、交互菜单与来源适配工具
│   ├── workers/          # 寻路 Worker 入口、实现与消息协议
│   └── contracts.ts      # 阶段交接所用的共享数据结构
├── config/               # Vite、ESLint、TypeScript 配置与统一磁盘路径
├── scripts/              # 构建、Service Worker、文档生成、基准测试与运维脚本
├── tests/                # Node 单元测试与真实浏览器 E2E 回归
├── docs/                 # 架构、数据流水线、开发运维与合规文档
├── local/                # 忽略提交的本机数据（projects/、published/、env/、cache/、reports/、private/）
└── build/                # 忽略提交的可重建产物（web/、core/）
```

## 依赖规则

- **Core 纯净边界**：`core/` 不得依赖 `src/`、Vue、OpenLayers、浏览器或 Node API，也不执行文件或网络 I/O。
- **Core 受控入口**：`src/`、`preprocess/` 和脚本只允许导入 `core/index.ts`、`core/routing.ts`、`core/rules.ts`、`core/codecs.ts`、`core/analysis.ts` 五个公开入口；其他 `core/` 模块均为内部实现。公共契约与打包方式见 [OCRIM Core](../../core/README.md)。
- **跨端逻辑归属**：身份与分类规则放 `core/rules/`，发布编解码与路径校验放 `core/codecs/`，拓扑、方向与统计放 `core/analysis/`（通过各自同名 `.ts` 入口导出）；多功能共享纯展示规则归 `src/presentation/`，前端小工具归 `src/shared/`。
- **功能层隔离**：`src/features/` 按用户能力组织 UI、composable、view model 与 use case；与地图交互只依赖 `src/map/ports.ts` 类型契约，不导入 OpenLayers 或地图实现。
- **展示层纯洁性**：`src/presentation/` 仅包含多功能共享的纯展示数据与转换，不引用 Vue、OpenLayers、DOM 或功能私有状态。
- **地图与数据层边界**：`src/map/` 负责 OpenLayers 与地图生命周期；`src/data/` 负责资源清单与加载传输；两者不承载页面布局，也不反向导入 `app/` 或 `features/`。
- **应用装配层**：`src/app/` 作为组合根将 feature、map、data 与 platform 装配到一起。`src/app/services/` 显式持有 service slot 与统一展示适配器；被装配模块仅声明自己所需的最小能力。
- **预处理阶段隔离**：`preprocess/pipeline/` 保留六阶段算法与执行编排，通用能力复用 `preprocess/lib/`，交接数据结构从 `preprocess/contracts.ts` 导入。各阶段不互相导入实现，也不导入 `src/`。
- **产物隔离**：`local/published/` 与 `build/web/` 均为生成产物，不提交到源码仓库。

`npm test` 中的模块边界测试检查静态导入规则与运行时循环导入。产物隔离由 Git 忽略规则和工作区布局回归覆盖。Core 的独立类型检查可通过 `npm run typecheck:core` 运行。 [模块边界测试](../../tests/module-boundaries.test.ts) · [工作区布局测试](../../tests/workspace-layout.test.ts)

## 新文件放置指南

| 代码性质 | 放置位置 |
| --- | --- |
| 与框架/平台无关的铁路查询、寻路、换乘或运行时核心算法 | `core/`（通过 `core/index.ts` 或 `core/routing.ts` 暴露） |
| 跨端共用的规则、发布数据编解码、铁路拓扑或统计分析 | `core/rules/`、`core/codecs/` 或 `core/analysis/`（由同名 `.ts` 导出） |
| 单一用户功能专用的 UI、状态、use case 或视图模型 | `src/features/<feature>/` |
| 多个前端功能共同消费的纯展示类型与纯转换函数 | `src/presentation/` |
| 地图渲染、图层、样式、地图事件或视口运行时 | `src/map/` |
| 数据清单解析、下载、解压、Worker 传输或加载状态 | `src/data/` |
| 浏览器定位、Service Worker、取消等待、调度器或播放环境 | `src/platform/` |
| 前端共用格式化、日志、通用样式或基础组件 | `src/shared/` |
| 外部数据下载、阶段处理、自检或共用预处理工具 | `preprocess/download/`、`pipeline/`、`validation/` 或 `lib/` |

## 相关文档

- [前端依赖与运行时生命周期](frontend-dependencies.md)
- [状态所有权与边界验证](state-ownership-and-boundaries.md)
- [Node 模块边界](module-boundaries.md)
- [工作区布局与本地目录](../development/workspace-layout.md)
