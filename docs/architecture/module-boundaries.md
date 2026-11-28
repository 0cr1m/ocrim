# Node 模块边界

仓库根目录 `package.json` **不声明** `"type": "module"`，以便同时兼容 CommonJS 检查脚本、带类型注解 `require` 的仓库工具以及 ESM 业务源码。

## 局部 ESM 作用域

下列四个源码目录各自保留一个最小 `package.json`，声明 `"type": "module"`（其中 `core/package.json` 另附 `"license": "MIT"`）：

- `src/package.json`
- `core/package.json`
- `preprocess/package.json`
- `tests/package.json`

这些文件仅用于为 Node 和 TypeScript 声明局部 ESM 模块作用域，**不是**独立 npm 包，也**不是** workspace 成员；不得向其中添加版本号、依赖或脚本，全部依赖与命令统一由根目录 `package.json` 管理。

## 文件扩展名约定

| 扩展名 | 适用范围 | 执行 / 解析方式 |
| --- | --- | --- |
| `.ts` | `src/`、`core/`、`preprocess/`、`tests/` 及部分 `scripts/` | 仓库内使用显式 `.ts` 导入扩展名，由 `tsc --noEmit`、Vite 或 `node --import=tsx` 处理 |
| `.mts` | `config/` 与根目录下的纯 ESM 构建/校验脚本（如 `config/vite.config.mts`、`scripts/build-web.mts`） | 无论根目录 `"type"` 如何均按 ESM 解释 |
| `.mjs` | ESLint 配置文件（`config/eslint.config.mjs`）及 Worker 纯 ESM 启动桥（`preprocess/workers/worker-entry.mjs`） | Node 原生 ESM |
| `.cjs` | CommonJS 工具脚本（如 `scripts/check-vue-sfc-ts.cjs`） | Node 原生 CommonJS |

## 独立 Core 包出口

- 仓库内领域调用统一通过 `core/index.ts`、Worker 与路线预检通过 `core/routing.ts`，规则/编解码/分析分别通过 `core/rules.ts`、`core/codecs.ts`、`core/analysis.ts`。
- `npm run build:core` 在生成目录 `build/core/` 中创建独立的 ESM `package.json`（包名 `@ocrim/core`），内联打包运行时依赖并输出类型声明，不改变上述源码目录的局部 ESM 标记。
- 独立包通过 `exports` 仅开放五个入口：`.`、`./routing`、`./rules`、`./codecs`、`./analysis`。`.` 与 `./routing` 共享私有实例状态，其余三个入口为无状态纯能力；内部实现路径与旧 `/pure` 路径不对外开放。
