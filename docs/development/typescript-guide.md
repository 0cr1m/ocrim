# TypeScript 规范与类型检查

## 语言与语法规范

全仓业务代码均使用 TypeScript，Vue 单文件组件统一声明 `<script setup lang="ts">` 或 `<script lang="ts">`。为保持源码与 Node 原生类型擦除兼容，仓库强制采用**可擦除语法（`erasableSyntaxOnly: true`）**：

- **禁止语法**：`enum`、构造函数参数属性（`constructor(public x: number)`）以及需要生成运行时代码的 `namespace`。
- **严格编译选项**（`config/tsconfig.base.json`）：

| 选项 | 设置 | 作用 |
| --- | --- | --- |
| `strict` | `true` | 开启全套严格类型检查 |
| `noUncheckedIndexedAccess` | `true` | 索引读取返回 `T \| undefined`，避免越界假定 |
| `exactOptionalPropertyTypes` | `true` | 区分缺失属性与显式 `undefined` |
| `erasableSyntaxOnly` | `true` | 禁止需要编译生成运行时代码的 TS 语法 |
| `verbatimModuleSyntax` | `true` | 要求纯类型导入显式使用 `import type` |
| `allowImportingTsExtensions` | `true` | 允许显式 `.ts` 扩展名导入 |

- **运行方式**：
  - Node 下载器、预处理流水线与测试通过 `node --import=tsx` 运行。
  - 前端开发与构建由 Vite 与 `@vitejs/plugin-vue` 处理，但**构建不代替独立类型检查**。
  - CommonJS 工具脚本与局部 ESM `package.json` 的边界见 [Node 模块边界](../architecture/module-boundaries.md)。
- **输入校验与断言边界**：外部 JSON、网络响应、静态数据与 Worker 消息须先经运行时守卫校验再进入领域逻辑，不得使用 `as any` 或双重断言绕过检查；确有必要的精确断言须具备明确的数据不变量。

## 类型检查分工

根目录 `tsconfig.json` 继承 `config/tsconfig.base.json`，作为编辑器与非前端代码的默认入口。各配置职责如下：

| 配置文件 | 覆盖范围 | 全局类型库 | 对应命令 |
| --- | --- | --- | --- |
| `tsconfig.json` → `config/tsconfig.base.json` | `core/`、`preprocess/`、`scripts/`、`tests/`、`config/*.mts` | `ESNext`、`DOM`、`DOM.Iterable` + `@types/node` | `npm run typecheck`（第 1 步） |
| `config/tsconfig.vue.json` | `src/**/*.ts`、`src/**/*.vue` 及实际导入的 Core 类型 | 继承基础配置（关闭 `rewriteRelativeImportExtensions`） | `npm run typecheck`（第 2 步） |
| `config/tsconfig.core.json` | 仅 `core/**/*.ts` | 仅 `ESNext`，`types: []`（无 DOM/Node 全局） | `npm run typecheck:core` |

`npm run typecheck` 顺序执行三项互补检查：

1. **`tsc --noEmit -p tsconfig.json`**：检查 `core/`、`preprocess/`、`scripts/`、`tests/` 和 `config/*.mts` 及其导入依赖。
2. **`vue-tsc --noEmit -p config/tsconfig.vue.json`**：以 `src/` 为根入口检查 Vue 脚本语义、模板类型与前端领域依赖。
3. **`node scripts/check-vue-sfc-ts.cjs`**：调用 Node 22.13+ 原生 `stripTypeScriptTypes` 验证每个 Vue SFC 均声明 `lang="ts"` 且满足纯类型擦除，不重复创建语义 Program。专项回归确保 `enum`、参数属性和未声明 TS 的脚本会被拦截。

**Core 独立性验证**：由于全项目基础配置包含平台全局类型，不能替代 Core 隔离检查；且当前 [CI 工作流](../../.github/workflows/ci.yml)通过 `tests/core-public-api.test.ts` 检查打包后的公共声明，未单独运行 `npm run typecheck:core`。修改 `core/` 内部实现时，须手动运行 `npm run typecheck:core` 验证无 DOM/Node 依赖，并通过 `npm run build:core` 与 `tests/core-public-api.test.ts` 验证独立五入口包在无依赖外部项目中的运行与类型检查。

## 领域数据建模原则

- **发布格式与运行时分离**：发布线路使用 0.1 米差分坐标，发布时刻表使用 `HH:mm`（或绝对分钟）与路径字典；运行时对象使用解码后的绝对坐标、展开分钟数和只读索引。规范化返回独立数据，不修改原始输入。
- **稳定身份键**：站点与车次的关联一律使用唯一 `id`（如 `CR:甲站`、`CR:G1`、`TR:臺北`），可重复的展示名 `name` 不作关联键。
- **协议共享**：Worker 初始化、任务与结果共享 `preprocess/workers/protocol.ts`（预处理）或 `src/data/browser/trainDataChunks.ts`（浏览器车次），在消息接收边界统一校验。

## 常用验证命令

```sh
npm run lint           # ESLint 检查
npm test               # 全项目三路类型检查 + Node 回归
npm run typecheck:core # Core 无 DOM/Node 独立类型检查
npm run docs:io-types  # 重新生成前端 I/O 文档
```

涉及构建、Service Worker 或离线加载时，补充执行：

```sh
npm run sw:fixture # 干净工作区首次准备合成数据（拒绝覆盖已有数据）
APP_BASE_PATH=/ci-subpath/ SW_REQUIRE_OFFLINE_DATA=1 npm run build:nomap
npm run test:e2e:sw
```

需要隔离数据目录时可使用 `npm run sw:fixture -- --output-dir=<空数据目录>`。修改数据处理规则时，对已有项目运行 `npm run preprocess -- --projectname=<项目>` 与 `npm run preprocess:validate`。

## 相关文档

- [前端构建与离线发布工具链](build-and-offline-toolchain.md)
- [Node 模块边界](../architecture/module-boundaries.md)
- [测试维护指南](../../tests/README.md)
