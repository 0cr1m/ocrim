# 测量网页启动性能

`scripts/benchmark-startup.mts` 使用 Puppeteer 在移动视口（`375×812`）下对构建产物执行重复启动测量：启动本机回环静态服务，自动拦截外部底图请求，相邻样本交替执行顺序以降低温度与负载漂移。

## 测量当前版本

在干净工作区安装依赖后，可用合成数据构建根路径产物以验证测量流程（真实负载需使用已获许可的数据另行测量）：

```sh
npm run sw:fixture
APP_BASE_PATH=/ SW_REQUIRE_OFFLINE_DATA=1 npm run build:nomap
STARTUP_TARGET=current STARTUP_SAMPLES=5 \
  STARTUP_OUTPUT=/tmp/ocrim-startup-results.json \
  node --import=tsx scripts/benchmark-startup.mts
```

> 上述命令采用 POSIX shell 语法。Windows PowerShell 可先用 `$env:...` 设置对应环境变量。可省略 `STARTUP_OUTPUT` 以使用系统临时目录，或将它设为本机可写路径。

## 对照两个版本

将基线与当前版本分别以 `APP_BASE_PATH=/` 和**同一数据集**构建，传入基线目录并设 `STARTUP_TARGET=both`：

```sh
STARTUP_BASELINE=/path/to/baseline/build/web \
  STARTUP_CURRENT=build/web \
  STARTUP_TARGET=both STARTUP_SAMPLES=5 STARTUP_DRAG=1 \
  STARTUP_OUTPUT=/tmp/ocrim-startup-compare.json \
  node --import=tsx scripts/benchmark-startup.mts
```

记录对照结果时应一并注明浏览器版本、硬件配置与数据版本。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `STARTUP_TARGET` | `both` | 测量目标：`current`、`baseline` 或 `both`；为 `both` 且未设置 `STARTUP_BASELINE` 时仅测当前版本，为 `baseline` 时必须提供 `STARTUP_BASELINE` |
| `STARTUP_CURRENT` | `build/web` | 当前版本的网页构建目录 |
| `STARTUP_BASELINE` | 无 | 基线版本的网页构建目录（`baseline` 或 `both` 时用于对照） |
| `STARTUP_MODES` | `normal,cpu4,offline` | 逗号分隔的测量模式子集：`normal`（1× CPU）、`cpu4`（4× CPU 降速）、`offline`（4× CPU + Service Worker 离线冷启动） |
| `STARTUP_SAMPLES` | `5` | 每种模式的采样轮数（正整数） |
| `STARTUP_DRAG` | 关闭 | 设为 `1` 时在后台车次加载期间持续拖拽地图并记录帧延迟 |
| `STARTUP_OUTPUT` | 系统临时目录中的 `ocrim-startup-benchmark-results.json` | 逐轮写出的 JSON 结果文件路径 |
| `PUPPETEER_EXECUTABLE_PATH` | `puppeteer.executablePath()` | 显式指定本机 Chrome/Chromium 路径；该脚本不会自动探测系统浏览器，若安装依赖时设置了 `PUPPETEER_SKIP_DOWNLOAD=true` 须显式传入此变量 |

## 输出指标

输出 JSON 数组中的每条样本记录包含分组元信息与核心耗时指标（时间单位均为 ms）：

| 字段 | 含义 |
| --- | --- |
| `target` / `mode` / `sample` / `interactive` | 样本元信息：版本目标（`current`/`baseline`）、测量模式、样本序号及是否启用拖拽测量 |
| `mapMs` | `ocrim-map-ready` 标记时刻（地图交互开放） |
| `mapUsableMs` | 遮罩撤除后首帧 `requestAnimationFrame` 完成时刻 |
| `readyMs` | `ocrim-trains-ready` 标记时刻（后台车次加载与索引就绪） |
| `maxStartupTask` | 启动至车次就绪前的最长主线程 Long Task 时长 |
| `maxPostMapTask` | 地图开放后至车次就绪期间的最长主线程 Long Task 时长 |
| `dragLatency` / `dragSamples` | `STARTUP_DRAG=1` 时的最大指针到下一帧延迟与采样帧数 |
| `roundtripLatency` / `dragMoves` | `STARTUP_DRAG=1` 时的最大 CDP 拖拽往返耗时与移动次数 |
