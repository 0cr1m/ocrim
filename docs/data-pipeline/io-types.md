# preprocess 输入/输出数据类型整理

各阶段的具体清洗、拓扑处理、车站挂接、路径计算和压缩行为见
[data-process-stages.md](./data-process-stages.md)。

## 通用数据形状

以下为阶段数据形状摘要；共享的节点、线路、站点和来源时刻表结构位于 `preprocess/contracts.ts`，各阶段独有的工作状态留在阶段脚本内，Worker 消息类型位于 `preprocess/workers/protocol.ts`。Core 对外类型从 `core/index.ts`、`core/routing.ts`、`core/rules.ts`、`core/codecs.ts`、`core/analysis.ts` 导入，内部模型不供调用方直接使用。

- `Coord2D = [number, number]`：Web Mercator 坐标（米）。
- `NodeId = string | number`：节点 ID（前期常见 `n123`，后期会重标为数字）。
- `WayId = string | number`：线路段 ID。
- `WayTagMap = Record<string, string | number | boolean | undefined>`：线路标签集合。
- `NodeTuple = [string, Coord2D]`：阶段 0～2 传递的节点元组。
- `WayNodeIdRecord = { id: WayId; nodes: string[]; tags?: WayTagMap; len?: number }`：阶段 0～2 的未合并线路段。
- `WayMergedRecord`：阶段 3 合并后的线路图边，包含 `id`、`tags`、`endpos`、`len`，以及可选的 `ways`、`segmentMaxspeeds`、`segmentLengths`、`osmWayIds`、`neighbour`、`oneway`、`del`。
- `StationRecord`（字典类型为 `StationMap`）：包含 `id`、`name`、`networkId`、`pos`，可选 `buildingOutline`、`relationOutlines` 两类站区几何，以及 `trainStationBuildingOutlines`、`trainStationBuildingRelationOutlines` 两类站房几何；另含 `cityName`、`nodes` 和显示等级。`platformOutlines` 为只按车站半径关联的站台折线列表，不要求名称；默认半径为 250 米，九个 CR 特殊站使用 600 米（名单与边界见[阶段说明](./data-process-stages.md#data-process-2车站识别和挂轨)），其他网络的同名站仍使用默认值。前段使用绝对坐标，发布时使用 0.1 米扁平差分坐标。阶段 2 起只为时刻表中有客运停靠的选中车站候选保留上述几何，`nonPassengerRailwayPoints` 不含这些字段。
- `PlatformOutline = { id: string; outlines: Coord2D[][] }`：阶段 0～1 传递的独立站台候选。
- 原始 OSM 区域文件（由 `lib/osm-json.ts` 的 `AreaJsonData` 守卫校验）：单区包含 `{ elements: unknown[]; platformDataVersion?: number }`，合并后的 `data-process-0.json` 根结构为 `{ areas: Array<{ name: string; elements: unknown[] }> }`。
- 预处理停站形状为 `TrainStop = { stationId: string; station: string; arrive: string | number; leave: string | number; cityName?: string }`；关联使用 `stationId`，展示使用 `station`。
- 合并后的车次 `TrainRecord` 包含 `id`、`name`、`network` 和 `stops`。阶段 4 给成功寻路的车次写入 `route: ShortestPathResult`。唯一 `id` 用于关联，`name` 为可重复的主名，存在 `numberFull` 时用完整号码展示和搜索。合并前，GTFS 按主号索引并保留 `gtfsTripId`，RailGo 按完整斜杠号索引并保留 `railgoCode`，两者输出 `CrSourceTrain`。路路通按展开的车次号索引，输出钟面时刻和站名。TR/THSR 下载文件已按网络生成车次与站点 ID。
- `TrainScheduleMap = Record<trainId, TrainRecord>`；车次字典 key 必须与 `TrainRecord.id` 相同；发布根对象另有 `metadata`、可选 `stationPinyinByName` 和 `routeSegments`，这些不是车次记录。
- `ShortestPathResult`（从 `core/index.ts` 导出的公开路径结果）：包含只读 `paths`（`[id, kind]` 元组二维数组）、`dists`（公里数数组）与可选 `score`。
- `trains-1.json` 和运行时保留上述路径元组。发布时先按 `id * 4 + kind` 编码安全整数，再把完整 `[packedPath, exactDistance]` 组合收入根 `routeSegments` 字典；车次 `route.paths` 为字典索引 `number[]`，不再含 `dists`。`metadata.routePathEncoding = 'id-kind-v1'` 与 `metadata.routeSegmentEncoding = 'path-distance-dictionary-v1'` 同步进入清单。Core 的 codecs 入口提供不展开元组的方向集合读取和独立运行时路径/距离装配。未知标记、无效字典或越界引用直接报错。
- 地图发布为 `OSM.<hash>.bin.br`：一次 Brotli 压缩的 `OSMCOL01` 容器，16 字节头记录 JSON 元数据和几何字节长度。元数据按线路键形状保存字段列、标签字典和 OSM ID 差分，几何保存带符号 varint；各线路首坐标以相邻线路首坐标差编码。解码先准确恢复全部原始整数，再交给 Core 按约定次序除以 10 和累加，保持现有坐标精度。JSON 字段、键缺省、顺序及非几何数值不变；浏览器与本地自检共用格式入口，按当前有效清单读取资源。
- `PublishedOSMData` 的线路和轮廓保存差分坐标；运行时 `OSMData`、`MWay` 的几何仅为绝对 `Coord2D[]`。`RawTrainScheduleMap` 保留来源时刻，运行时 `TrainStop` 的时刻为分钟数。规范化保持来源对象不变，允许同一份发布输入重复创建独立运行时。
- 聚合边的 `tags.maxspeed` 为最高已知限速。`segmentMaxspeeds?` 和 `segmentLengths?` 与 `ways[]` 按索引一一对应，分别保存片段限速与简化前的公里数。`null` 表示未标注速度。地图使用片段限速着色，寻路初始化使用片段限速和距离累计基础代价。旧数据沿用边级标签。
- `data-process-4.json` 的线路显式保留 `neighbour: number[]`、`oneway: number` 和 `tags.name: string`。OSM 发布对象及清单条目的 `metadata.wayDefaultsEncoding = 'omit-empty-v1'` 声明省略空 `neighbour`、零 `oneway` 和空 `tags.name`；Core 恢复为 `[]`、`0` 和 `''`，并移除运行时传输标记。其余字段和几何不变。只有来源具备完整字段与根 metadata 时才启用省略编码。未知标记或显式名称、邻边 ID、方向形状无效时报错。

## 文件级输入/输出

下表的 `lib/`、`download/`、`pipeline/`、`workers/` 和 `validation/` 路径均相对于 `preprocess/`；`scripts/` 路径相对于仓库根目录。

| 文件 | 主要输入（来源 + 类型） | 主要输出（目标 + 类型） |
| --- | --- | --- |
| `lib/json-io.ts` | `filePath: string`、`data: unknown`、`baseDir: string` | JSON/Brotli 读取、本地 Brotli 加载器、一次序列化后原子替换的 JSON 文件 |
| `lib/download-cache.ts` | 显式文件路径列表或待写 JSON 数据 | 删除指定下载文件；原子写入下载产物与来源缓存 JSON |
| `lib/osm-json.ts` | 原始 JSON 文本或区域 JSON 文件路径 | 校验含 `elements` 数组的 `AreaJsonData` |
| `lib/osm-station-tags.ts` | OSM 标签字典 `OsmStationTagMap` | 站台包含判定、排除的地铁/单轨站区标签判定及 `OSM_PLATFORM_DATA_VERSION` |
| `lib/cr-sources.ts` | 项目目录、刷新开关、可注入 HTTP 传输 | 可校验的 GTFS / RailGo 下载快照及 SHA-256 元数据 |
| `lib/gtfs.ts` | GTFS ZIP 路径与开行日 `YYYY-MM-DD` | 白名单读取与 CRC 校验后的 `GtfsResult`（当日 `CrSourceTrain`、站点、跨午夜修正与跳过记录） |
| `lib/lltskb.ts` | `an.db` 路径与开行日 `YYYY-MM-DD` | 当日时刻表（车次号去除版本后缀、展开缩写）、交路车型、原始站名条目和按站名索引的车站资料 |
| `lib/railgo-archive.ts` | RailGo 官方下载 ZIP 与目标数据库路径 | 安全校验并流式提取 `railgo.sqlite`（不信任归档内路径） |
| `lib/railgo-train-numbers.ts` | RailGo SQLite 数据库路径与时刻表对象 | 按 `railgoCode` 补齐并校验后的完整车次号 `numberFull` |
| `lib/temporary-railgo-geometry.ts` | RailGo SQLite `trains.route`（GCJ-02）与车次表 | 转为 WGS84 并投影至 EPSG:3857 的临时扩展字段 `__temporaryRailgoGeometry`（`TEMP_RAILGO_GEOMETRY`） |
| `pipeline/data-process-5.ts` 的发布函数 | 已校验数据、压缩级别、完整资源清单 | 待发布压缩资源；两份资源写齐后原子切换清单，随后清理旧版本 |
| `lib/schedule.ts` | 明确项目目录、车次日期、CR/TR 时刻表、`station_info.json` 及来源元数据 | 带唯一身份、城市名及元数据的 `trains-0.json` |
| `pipeline/data-process-5.ts` 的拼音处理 | 车站资料及发布站点 | 合并并补齐的全拼、首字母搜索索引 |
| `pipeline/data-process-0～3.ts` 的局部空间与图函数 | `Coord2D`、点索引、图边和节点集合 | 距离、投影、简化几何、连通分量和二度节点合并结果 |
| `pipeline/data-process-2.ts` 的车站处理函数 | 阶段 2 输入、按次构建的 `StationPassengerContext` | 候选筛选、显示信息、按默认 250 米及九个 CR 特殊站 600 米规则筛选的站台，以及正式挂轨结果 |
| `pipeline/data-process-2.ts` 的空间上下文 | 原始 way 节点和坐标 | `StationSpatialContext`：只读度数与 5km 邻近查询，供同次 probe/formal 共用 |
| `pipeline/data-process-1～3.ts` 的局部输入守卫 | 读取的未知 JSON 值 | 各阶段使用的节点、线路、车站记录类型谓词 |
| `pipeline/data-process-2～3.ts` 的轮廓函数 | 车站字典、选中 OSM 候选映射、客运停靠次数 | 仅保留办客车站几何的字典，以及清除全部轮廓字段的站点副本 |
| `pipeline/data-process-4.ts` 的 core 初始化函数 | `local/projects/<projectname>` JSON、`core/index.ts` 与 `core/routing.ts` 公共能力 | 路径计算 core runtime 与 worker 初始化 payload |
| `lib/core-loader.ts` | `local/published` Brotli 数据、`core/index.ts` 公共能力 | 发布数据自检使用的 core runtime |
| `lib/netutils.ts` | URL、重试/超时配置及可注入的请求/等待/日志 | `fetchUrl` 返回 `Promise<HttpResponse>`（`status/data`） |
| `download/download-OSM-osmium.ts` | 明确目录、数据日期、osmium 命令和缓存选项、Geofabrik PBF、`osmium` 命令输出 | `local/projects/<projectname>/osmium/*`、`local/projects/<projectname>/data-process-0.json`（含各地区 `elements` 数组，覆盖 station/building way、multipolygon/stop_area relation、platform 成员及引用节点） |
| `download/download-TR.ts` | 明确目录、车次日期、刷新/传输选项、TDX API 响应、`TRA/THSR*.tmp.json` 缓存 | `local/projects/<projectname>/train_schedule_TR.json`（`TrainScheduleMap`），并触发合并到带城市名的 `trains-0.json` |
| `download/download-CR-gtfs.ts` | 明确目录、车次日期、GTFS 发布接口、刷新选项 | `gtfs/feed.zip`、GTFS 来源元数据、日期时刻表、`station_info.json`、`train_schedule_CR.json`，并触发合并 |
| `download/download-CR-railgo.ts` | 明确目录、车次日期、RailGo 官方离线库、刷新选项 | `railgo/railgo.sqlite`、`railgo/source.json`、日期时刻表、`station_info.json`、`train_schedule_CR.json`，并触发合并 |
| `download/download-CR-lltskb.ts` | 明确目录、车次日期、路路通 `an.db`、刷新选项 | `lltskb/an.db`、`lltskb/YYYYMMDD.json`、`lltskb/station_name.json`、`station_info.json`、`train_schedule_CR.json`，并触发合并 |
| `lib/pipeline-options.ts`、`lib/interactive-options.ts` | 命令行参数、项目交互和缓存清单 | 下载、流水线、单阶段及发布专用参数；共用项目盘点、日期校验与确认菜单 |
| `pipeline/run.ts` | 已解析的流水线选项 | 依次执行下载、阶段 0～5 与发布后路线自检 |
| `validation/run.ts` | 发布数据 | 只读取和初始化一次 Core，按顺序执行三组自检；各自检文件仍可独立运行 |
| `pipeline/data-process-0.ts` | `local/projects/<projectname>/data-process-0.json`（按地区合并的原始 OSM `areas`） | `local/projects/<projectname>/data-process-1.json`：`{ stations: StationMap, ways: WayNodeIdRecord[], nodes: NodeTuple[], platformOutlines: PlatformOutline[] }`；写入站区和站房轮廓，独立收集有名或无名站台 |
| `pipeline/data-process-1.ts` | `local/projects/<projectname>/data-process-1.json`：`{ stations: StationMap, ways: WayNodeIdRecord[], nodes: NodeTuple[] }` | `local/projects/<projectname>/data-process-2.json`：保留原始节点 ID，并完成边拆分/连通筛选；另输出 `data-process-2-near-points-different-ways.json`，记录小于 `0.1m`、分别属于铁路 way 且没有共同 way 的节点对 |
| `pipeline/data-process-2.ts` | `trains-0.json: TrainScheduleMap`、`data-process-2.json` | `local/projects/<projectname>/data-process-3.json`：先解析同名 station，再正式挂轨；按轮廓线到车站标记点的距离筛选站台并写入 `stations[*].platformOutlines`，移除顶层候选；仅办客车站的选中候选保留站区、站房和站台几何；`ways` 增加 `len:number`，补全车站图节点、显示等级和城市名 |
| `pipeline/data-process-3.ts` | `local/projects/<projectname>/data-process-3.json` | `local/projects/<projectname>/data-process-4.json`：合并后的线路图结构（`WayMergedRecord[]`，含 `endpos/ways/osmWayIds/neighbour/oneway`，其中 `osmWayIds` 与几何片段一一对应；站区、站房和站台轮廓均为 0.1 米单位扁平差分坐标；另含 `stations`、不含轮廓或站台的 `nonPassengerRailwayPoints`） |
| `pipeline/data-process-4.ts` | `data-process-4.json`（OSM 图）、一次读取的 `trains-0.json`（合并后的时刻表） | `local/projects/<projectname>/trains-1.json`：成功车次补充 `route: ShortestPathResult`，保留来源时刻；缺失节点、单车寻路失败或超时的车次记录原因并跳过，协议/初始化等阶段级故障仍会停止构建 |
| `pipeline/data-process-5.ts` | `data-process-4.json`、`trains-1.json`、可选 `station_info.json`，含 `railgoCode` 车次时可读取 `railgo/railgo.sqlite` 补齐完整号码。参考几何须通过 `--railgo-comparison` 开启。缺失拼音由 `pinyin-pro` 与繁体字典补齐 | `local/projects/<projectname>/data-process-5.json`、`local/published/data-manifest.json`、`local/published/OSM.<hash>.bin.br`、`local/published/trains.<hash>.json.br`。列车资源包含路径距离字典，可附 `stationPinyinByName` 和匹配车次的 `__temporaryRailgoGeometry`。发布前校验编码往返、铁路与车次引用 |
| `workers/worker-entry.mjs` | `worker_threads` 启动上下文 | 注册 `tsx/esm/api` 钩子并动态导入 `workers/worker.ts` |
| `workers/worker.ts` | 路由初始化消息和 `RouteWorkerTaskPayload`（车次 ID、停站、每站的候选节点和车型等级） | 按需回复 `ready`，再按车次返回 `WorkerResultPayload`，含错误原因或寻路结果 |
| `workers/protocol.ts` | 未知主线程/worker 消息 | 共用初始化、ready、任务和结果类型，以及结构守卫 |
| `validation/self-check1.ts` | `local/published` Brotli 数据创建的顶层 `core` runtime | 控制台告警：非停站换向、停站不超过 10 分钟的换向、区间速度超限 |
| `validation/self-check2.ts` | `local/published` Brotli 数据创建的顶层 `core` runtime | 控制台告警：停站等级与经由等级不一致的车站 |
| `validation/self-check3.ts` | `local/published` Brotli 数据创建的顶层 `core` runtime | 控制台告警：停站至后续首个车站 pair 的车次号奇偶混合或全部含斜杠 |
| `scripts/assets/draw_arrows.py` | 箭头的固定尺寸与顶点 | `src/assets/img/arrow1.png` |

## Core 公共边界

- `core/index.ts`：创建实例、原子替换时刻表、车次/位置/路线/换乘查询及公共领域类型。
- `core/routing.ts`：`prepareRoute` 导出可结构化克隆的最小搜索数据；`findShortestPathOnRoute` 供 worker 搜索；`createRouteValidator` 供主线程批量预检。
- `core/rules.ts`：深度只读领域常量、显式配置的分类、身份、距离和名称匹配规则。
- `core/analysis.ts`：线路拓扑、单站方向、直达范围和数值统计。
- `core/codecs.ts`：默认字段恢复、路径/字典和 OSM 字节格式编解码、资源路径校验。`prepareTrainRoutes` 一次校验数据，解码与方向集合读取显式接收描述；描述借用只读字典，调用方在使用期间不修改字典，不额外复制整张表。
- 其余 core 模块属于内部实现。公开实例持有固定铁路和当前只读时刻表视图，缓存不可见；输入隔离和冻结不会引入平台依赖。

## 产物链路（预处理主线）

1. `download/download-OSM-osmium.ts` -> `data-process-0.json`
2. `pipeline/data-process-0.ts` -> `data-process-1.json`
3. `pipeline/data-process-1.ts` -> `data-process-2.json`
4. `pipeline/data-process-2.ts` -> `data-process-3.json`
5. `pipeline/data-process-3.ts` -> `data-process-4.json`
6. `pipeline/data-process-4.ts` -> `trains-1.json`
7. `pipeline/data-process-5.ts` -> `data-process-5.json` + `local/published/data-manifest.json` + `local/published/OSM.<hash>.bin.br` + `local/published/trains.<hash>.json.br`

## 时刻表链路（并行主线）

1. 所选 CR 下载器（`gtfs`、`railgo` 或 `lltskb`） -> `train_schedule_CR.json`
2. `download/download-TR.ts` -> `train_schedule_TR.json`
3. `mergeSchedule()`（`lib/schedule.ts`）-> 以唯一 `trainId` 为键、包含 `id/name/network` 及可选停站城市名的 `trains-0.json`
