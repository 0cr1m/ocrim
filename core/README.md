# OCRIM Core

铁路、车次位置、路径与换乘计算的 TypeScript 核心。开放五个受控入口：运行时 `core/index.ts`、Worker/预检 `core/routing.ts`、基础规则 `core/rules.ts`、数据编解码 `core/codecs.ts`、领域分析 `core/analysis.ts`，其他模块均为内部实现。

车次 `name` 继续作为主名和 ID 的依据，可选 `numberFull: string[]` 保存完整号码。`getTrainDisplayName(name, numberFull)`（`core/rules.ts`）生成展示名；别名索引同时包含主名、完整名称和各号码，多个车次共享别名时仍拒绝歧义查询。

Core 不读取文件、不发起网络请求，不依赖 DOM、Vue、OpenLayers 或 Node API。规则、数据编解码和分析分别位于 `core/rules/`、`core/codecs/`、`core/analysis/`。调用方提供数据，负责加载、Brotli 解压、Worker 调度、渲染、计时、取消和日志。优先队列在构建时合并进库，无运行时外部依赖。

OCRIM 自有代码使用 MIT 许可证；独立包附带 `LICENSE` 和 `THIRD_PARTY_NOTICES.txt`，复制或分发时一并保留。外部铁路数据库、时刻表和地图服务各有其许可，不因使用 Core 而获得 MIT 授权。

## 构建与使用

在 OCRIM 仓库执行 `npm run build:core` 生成可整体复制的 `build/core/`，包含 ESM 文件、共享内部块、类型声明和文档。在消费项目中运行 `npm install /path/to/ocrim/build/core`（替换为实际路径），即可导入 `@ocrim/core` 及其 `/routing`、`/rules`、`/codecs`、`/analysis` 子入口。也可以保留完整目录并直接加载相应 ESM 文件。

以下示例使用 `npm run sw:fixture` 的甲站、乙站和 G1。假设调用方已将地图和车次文件解压、解码为 `osmData` 与 `trainSchedule`。按站查询使用站点 ID，物理寻路使用这两个站对应的铁路节点组。

```ts
import {
  createCoreFromOsmData, replaceTrainsAsync, getTrainPositions,
  queryTrainsByStation, findShortestPath, transferCalculate,
} from '@ocrim/core';

const core = createCoreFromOsmData(osmData);
await replaceTrainsAsync(core, trainSchedule);
const from = 'CR:甲站';
const to = 'CR:乙站';
const trains = queryTrainsByStation(core, [[from], [to]]);
const positions = getTrainPositions(core, 'CR:G1', 8 * 60 + 5);
const route = findShortestPath(core, [
  core.rail.stationsById.get(from)?.nodes ?? [],
  core.rail.stationsById.get(to)?.nodes ?? [],
], true);
const transfers = transferCalculate(core, {
  filter: {},
  fromStationIds: from, toStationIds: to,
  startTimeMinutes: 8 * 60, minimumTransferMinutes: 15, searchWidth: 3,
  crossStationSpeedKmh: 30, routeIdMode: 'city',
});
await replaceTrainsAsync(core, null); // 清空时刻表
```

`osmData` 是调用方解压并解码发布容器后得到的 OSM 对象；铁路几何仍为发布格式的差分整数，列车输入可以是预处理的未编码时刻表或发布的路径距离字典。Brotli 解压由调用方负责，混合二进制通过 `@ocrim/core/codecs` 的解码函数还原，Core 在规范化时恢复绝对坐标、分钟值和独立路线。

已有解压字节时可用 `createCoreFromOsmBytes(bytes, assetPath)` 合并发布格式解码与实例构建：`.bin.br` 路径选择 OSM 混合编码，`.json.br` 选择历史 JSON。该入口内部独占解析结果，减少重复复制；不会修改或保留输入字节，多次调用仍返回独立的只读实例。传入的字节须已经完成 Brotli 解压。

## 数据所有权

工厂复制保留字段，并在几何转换时直接创建独立坐标，避免预先复制将被重建的整数数组；后续修改原始输入不会影响 core。铁路固定于实例；更换铁路数据应创建新实例。`await replaceTrainsAsync(core, schedule)` 原子替换时刻表，失败保留旧表，传 `null` 清空。旧时刻表视图是稳定快照，多实例各自拥有数据和缓存。

所有权与冻结优化均为内部标准 JavaScript 实现，不引入浏览器、Node 或调用方框架依赖。数值数组在冻结前调整内部元素表示、再还原数值，以减少 V8 的冻结开销；输出数值与只读契约不变，其他引擎的性能收益可能不同。

公开实例只包含 `rail` 和 `trains`。记录与数组递归冻结，索引为无写方法的 `ReadonlyMap`。路由图和缓存由核心内部管理，查询按需建图。详情页从公开的路段端点构建展示连接索引，调用方不依赖算法边权和邻接表。

Vue 可把实例保存在 `shallowRef`，并自行更新查询结果或时刻表 ref。Core 不发出响应式更新，其他框架采用各自的状态管理。数组复制或 `new Map(index)` 只复制外层容器，内部记录仍共享冻结值；需要可修改记录时，调用方须另行复制记录。公开索引是含方法的只读视图，不能把整个实例直接 `structuredClone/postMessage`；Worker 应使用下面的准备接口。

## 主入口：领域操作

| 接口 | 行为 |
| --- | --- |
| `createCoreFromOsmData(data)` | 创建实例；非法数据抛出错误 |
| `createCoreFromOsmBytes(bytes, assetPath)` | 从已解压的发布字节创建实例，避免中间对象重复复制 |
| `replaceTrainsAsync(core, scheduleOrNullOrUndefined, { date?, yieldControl?, checkCancelled?, warnLog? }?)` | 异步原子替换、清空或内存切日；多日时刻表首次加载时在核心内部保留全部规范化模板并按 `date`（默认 `serviceCalendar.defaultDate`）物化当日始发及前日跨夜在途车次实例，在 `TrainRecord` 附带 `canonicalId`、`serviceDayOffsets`、`serviceOriginDates` 与 `serviceOperatingDates`（同车次在当日存在多套不同时刻表时按 `network:name@YYYY-MM-DD` 拆分独立实例），在视图暴露 `activeDate`/`availableDates`/`trainVariantsByCanonicalId`；后续传入 `undefined` 并指定 `date` 时直接从已缓存模板在内存中瞬切日期，无需重新解压与规范化；返回只读时刻表或 `null` 的 Promise，成功前保留当前表 |
| `getTrainByReference(core, reference)` | 唯一 ID 优先；名称歧义或不存在返回 `null` |
| `queryTrainsByStation(core, groups)` | 查询按顺序经过各站点组的车次；无匹配返回空数组 |
| `queryTrainsByWayPoint(core, wayId, coordinate, { includeNeighbours? }?)` | 返回 `{ pointProjection, trains }`。坐标可为 `null`。启用合并且有并行轨道时，同时返回以当前路段为方向基准的 `trainsWithNeighbours`。 |
| `getTrainPositions(core, reference, timeMinutes)` | 计算列车运行位置；多日时刻表按当前日期实际生效的 `serviceDayOffsets` 计算，旧单日时刻表按 24 小时循环计算；不运行或非有限时间返回空数组 |
| `findShortestPath(core, stopNodeGroups, highSpeed)` | 先检查物理端点连通性，按需建图；返回路径、距离与评分，不可达返回 `null` |
| `transferCalculate(core, request)` | 使用当前实例的时刻表（含多日开行日历时按实际跨日开行及未来调图变体计算）返回只读换乘方案；非法数值参数抛出 `RangeError` |
| `getStationFirstVisitTime(core, request)` | FVT：返回至少乘坐一趟列车后的各站最早物理到达时间，以唯一站点 ID 索引 |
| `getStationLastVisitTime(core, request, firstVisitTimes)` | LVT：返回仍能实现 FVT 最早终点时刻的各站最晚出发时间 |
| `minimalTransferTime(core, request)` | 结合 FVT/LVT，返回全天 00:00–23:59 的最早到达分段 |
| `minimalTransferTimeAsync(core, request, { yieldControl?, checkCancelled?, onProgress?, includeJourneys? }?)` | 同一算法的协作入口，供网页分批计算、报告进度、取消及读取分段方案 |

坐标为 Web Mercator 米，距离为 km，速度为 km/h，角度为度。时间从当日 00:00 起算，跨日允许超过 1440。站点查询与换乘使用唯一站点 ID；列车引用允许唯一名称或 ID。

换乘 `searchWidth` 控制候选搜索宽度，默认 10；站内最小换乘默认 15 分钟，跨站速度默认 30 km/h，路径去重模式默认 `city`。`allowCrossStationTransfers` 默认 `true`，设为 `false` 时不构建同城跨站换乘边，仍保留直达与同站换乘。`filter` 只限制指定的服务维度，对应服务键均须激活，空字典表示不按服务维度限制。

路径查询首次按固定铁路端点创建物理连通性索引，后续查询复用；确定跨孤立路网时不构建完整寻路图。换乘查询按本次筛选后的列车停站顺序与可选同城边反向检查可达性，不可达直接返回空列表。两种预检只排除确定无解的查询，通过后仍执行原有通行限制、时刻与换乘规则，不按运营网络名称限制跨网方案。

## 全天中转到达时间

时间查询的 `TransferTimeRequest` 只接收 `filter`、`fromStationIds`、`toStationIds`、`minimumTransferMinutes`、`crossStationSpeedKmh` 和 `allowCrossStationTransfers`。FVT 另需 `startTimeMinutes`，返回的 `StationVisitTimes` 是没有写方法的独立站点时间表；不可达为 `Infinity`。LVT 以同一约束下 FVT 的最早终点时刻为截止时间，返回各站最晚出发分钟，不可达为 `-Infinity`。

这些时间查询只考虑至少乘坐一趟列车的行程；首段可以步行接驳，首次上车不收取中转缓冲，同车续乘不重复收取缓冲。下车后再乘车或出站接驳计入中转缓冲，终点直接下车不增加缓冲。多日时刻表按 `serviceCalendar` 中各日实际开行计划（含前日跨夜在途及后续日期调图变体）计算，旧单日时刻表仍按每日重复计算。筛选、跨站开关和速度与普通中转查询共用规则；计算不依赖搜索宽度或路线去重，也不构建铁路寻路图。

`minimalTransferTime` 返回独立冻结的 `{ departL, departR, arrive }[]`：出发区间为包含两端的整数分钟，连续覆盖当日所有可达出发时段（单日重复模式下覆盖 0–1439；有限多日日历若晚间后续已无可用班次则在最后可达时刻截断），`arrive` 为绝对到达分钟，可超过 1440。无可用乘车行程时返回空数组。先用 FVT 确定最早到达，再用 LVT 求仍可赶上的最晚出发分钟，从其后一整数分钟继续；相邻区间到达时间严格增加。耗时为 `arrive - departure`，图表在上一窗口的 `departR` 处画向上的竖直跳变，其下端表示该分钟仍能赶上前一班次；不把跳变连接成斜线。

`minimalTransferTimeAsync` 复用同一生成器算法，默认以微任务让出。网页须提供按帧/时间预算调度的 `yieldControl`，可注入取消检查及 0–1 进度回调；Core 不读取时钟或浏览器全局。请求和时刻表须在任务期间保持稳定，调用方在数据替换或组件销毁时取消；取消不修改实例、输入或已发布结果。

设置 `includeJourneys: true` 时，每段额外返回冻结的 `journey`，包含乘车及站外接驳段的站点身份/名称、绝对出发/到达时间和车次身份/名称：

- **方案优先级**：先保持 FVT 最早到达，再保持 LVT 最晚可出发的整数分钟，最后最小化换乘次数（乘车段数减一；步行接驳与同车续乘不另计）。中间站允许晚到但少换乘，只要仍能赶上后续班次。
- **跨午夜边界**：LVT 最晚出发可超过 `1439`，此时只将绘图窗口截到 `1439`，方案仍从真实最晚出发分钟计算，避免跨午夜时误选较早出发的少换乘方案。窗口内更早出发时可等待后执行同一方案，无需在滑块变化时重新搜索。
- **实现分离**：仅查询时间时仍使用原 FVT/LVT 时间算法；方案搜索在固定出发和到达边界内按乘车段数优先，并使用已处理状态与列车实例后缀剪枝。独立 FVT/LVT 接口仍返回全站时间表。

## 路由专用入口

`@ocrim/core/routing` 仅提供三个实际使用的操作：

- `prepareRoute(core)`：导出独立、可 `structuredClone/postMessage` 的最小搜索数据。包含坐标、边长、车站节点和图；修改副本不会影响实例。
- `findShortestPathOnRoute(prepared, groups, highSpeed)`：供 Worker 读取准备好的图执行完整寻路，返回只读结果，不修改输入。

命中下一中间站的候选节点时，寻路同时比较在该节点停靠和继续通过的路线。只有本次选定的停靠节点出发时，换向按停站换向计价。
- `createRouteValidator(core)`：创建复用内部连通性索引的预检函数。调用 `validate(groups, highSpeed)` 返回第一个确定不连通的区间下标；`null` 表示仍须运行完整寻路。

准备数据的具体图形状只用于路由传输契约，普通应用无需读取。列车标签、重心标注、随机车次选择、颜色、时间轴、地图要素和 UI 状态由调用方处理。

## 规则入口

`@ocrim/core/rules` 提供车站/车次身份、分类、距离和线路匹配规则。分类及车次格式校验显式接收 `RailSystemProfile`；`CURRENT_RAIL_SYSTEM_PROFILE` 的类型深度只读，运行时也递归冻结，只含分类、速度阈值与车次格式。自定义规则通过新的配置对象传入，不改写默认值。筛选选项、布局和展示文字由前端持有。

```ts
import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService } from '@ocrim/core/rules';
const service = classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE);
```

| 导出 | 行为 |
| --- | --- |
| `CURRENT_RAIL_SYSTEM_PROFILE` | 深度冻结的默认 CR / TR / THSR 服务分类、速度阈值与车次正则配置 |
| `classifyTrainService(name, train, profile, date?)` | 推断车次的 `network`、`highSpeed`、`level`、`prefix`、`filterKeys` 与速度阈值；可选 `date`（`YYYY-MM-DD` / `YYYYMMDD`）按对应开行日期规则分类，缺省使用最新规则 |
| `getTrainServiceFilterKeys(train)` | 读取或补全车次标准化筛选键列表 |
| `matchesTrainServiceFilter(train, filterMap)` | 判断车次是否通过当前筛选器（未声明维度不限制） |
| `isValidTrainServiceName(name, profile)` | 按 `profile.trainServices.codePattern` 校验车次展示名 |
| `isValidTrainReference(reference, profile)` | 校验车次展示名、`network:name` 唯一引用或 `network:name@YYYY-MM-DD` 多日实例引用 |
| `createStationId(networkId, name)` | 生成 `networkId:name` 唯一站点 ID；空参数抛错 |
| `normalizeStationIdentity(station)` | 校验并标准化站点记录的 `id` 与 `name` |
| `resolveStationReferences(stationsById, reference)` | 按唯一 ID 或展示名解析全部匹配站点（允许同名多站） |
| `resolveStationReference(stationsById, reference)` | 按唯一 ID 或唯一展示名解析单个站点；歧义返回 `undefined` |
| `areStationReferencesEquivalent(left, right)` | 比较两个站点引用（对象按唯一 ID，文本按名称） |
| `createTrainId(network, name)` | 生成 `network:name` 唯一车次 ID |
| `normalizeTrainIdentity(train)` | 校验并标准化车次记录的 `id`、`name`、`network` 与可选 `numberFull` |
| `getTrainDisplayName(name, numberFull?)` | 生成展示名（优先拼接 `numberFull`，缺省返回 `name`） |
| `getTrainSearchNames(name, numberFull?)` | 生成车次主名、完整名与各分号的去重搜索别名列表 |
| `calculateWebMercatorDistanceKm(x1, y1, x2, y2)` | 计算两个 Web Mercator 米坐标点间的球面距离（km） |
| `calculateCoordDistanceKm(coord1, coord2)` | 计算两个 `Coord2D` 坐标间的球面距离（km） |
| `isUnnamedRailway(tags)` | 判断线路标签是否为空名称或 `service=crossover` 无名线路 |
| `getNamedRailwayName(tags)` | 返回有效命名线路名称；无名线路返回 `undefined` |

## 编解码入口

`@ocrim/core/codecs` 提供 OSM 默认字段、路径整数、站间字典、混合二进制容器与资源路径校验协议。`prepareTrainRoutes(data)` 一次校验编码与字典，返回无方法的只读描述；`decodeTrainRoute(route, prepared)` 显式读取数据并创建独立路径/距离。描述借用字典，不复制或冻结调用方输入，调用方在使用期间保持字典稳定。Core 初始化时先取得输入所有权，然后使用这些转换。

字节编解码使用浏览器和 Node 均支持的标准 `TextEncoder/TextDecoder` 原生 UTF-8 运算；最小类型契约留在内部，不引入 DOM/Node 类型、依赖包或 I/O。Brotli 解压仍由调用方负责；公开入口没有回调扫描器。

| 导出 | 行为 |
| --- | --- |
| `OSM_WAY_DEFAULTS_ENCODING` | OSM 省略默认字段协议版本常量（`'omit-empty-v1'`） |
| `getOsmWayDefaultsEncoding(dataRoot)` | 读取 OSM 根对象的默认字段编码标记（`'legacy'` 或 `'omit-empty-v1'`） |
| `hasCanonicalOsmWayDefaults(way, contextLabel?)` | 判断线路对象是否显式包含规范的 `neighbour`、`oneway`、`tags.name` |
| `encodeOsmWayDefaults(way, contextLabel?)` | 省略空 `neighbour`、`oneway: 0` 与空 `tags.name`，返回新对象 |
| `decodeOsmWayDefaults(way, contextLabel?)` | 恢复省略的线路默认字段（`neighbour: []`、`oneway: 0`、`tags.name: ''`） |
| `TRAIN_ROUTE_PATH_ENCODING` | 列车路径整数打包协议常量（`'id-kind-v1'`） |
| `getTrainRouteEncoding(dataRoot)` | 读取列车根对象的路径编码标记（`'tuple'` 或 `'id-kind-v1'`） |
| `encodeTrainRoutePaths(paths)` | 将 `[id, kind]` 元组路径编码为安全整数 `id * 4 + kind` |
| `decodeTrainRoutePaths(paths, encoding, contextLabel?)` | 按声明编码还原独立的 `[id, kind]` 元组路径 |
| `collectTrainRoutePathDirections(paths, encoding, wayCount, contextLabel?)` | 直接从路径收集去重线路方向键（`wayId * 2 + kind`），忽略 kind 2/3 站点 |
| `TRAIN_ROUTE_SEGMENT_ENCODING` | 列车站间路径字典协议常量（`'path-distance-dictionary-v1'`） |
| `prepareTrainRoutes(dataRoot)` | 一次校验列车路径编码与站间字典，返回只读 `TrainRouteData` 描述 |
| `decodeTrainRoute(route, data, contextLabel?)` | 显式读取路线与字典描述，重建独立的 `paths` 与 `dists` |
| `collectTrainRouteDirections(route, data, wayCount, contextLabel?)` | 直接读取整数或字典路线，返回去重方向集合，不展开完整路径 |
| `encodeTrainRouteSegmentDictionary(packedRoot)` | 将 `id-kind-v1` 时刻表压缩为共享 `[packedPath, dist]` 的站间字典 |
| `TRAIN_SERVICE_CALENDAR_ENCODING` | 多日开行日期位图字典协议常量（`'date-bitmap-dictionary-v1'`） |
| `isValidIsoDate(value)` | 校验 `YYYY-MM-DD` 公历日期字符串 |
| `shiftIsoDate(isoDate, deltaDays)` | 按 UTC 口径对合法 ISO 日期增减整数天 |
| `isValidTrainScheduleEntryKey(entryKey, canonicalId)` | 校验时刻表字典键是否等于规范车次 ID 或合法变体键（`canonicalId#N`） |
| `encodeTrainServiceCalendar(trainSchedule, options?)` | 将车次 `rundays`/`serviceWeekdays` 编码为紧凑 `serviceCalendar` 与 `serviceDays` 索引，校验同车次多变体日期不重叠 |
| `prepareTrainServiceCalendar(dataRoot)` | 一次校验并解析 `serviceCalendar`，返回只读日历描述或 `null` |
| `isPatternActiveAtIndex(pattern, dateIndex)` | 按小端半字节十六进制位图判断指定日期下标是否开行 |
| `isTrainActiveOnDate(serviceDays, calendar, dateIndex, contextLabel?)` | 校验车次的 `serviceDays` 索引并判断该车次在指定日期下标是否开行 |
| `doPatternsOverlap(left, right)` | 检测两条开行日期位图是否存在同日重叠 |
| `decodeServiceBitmapDates(pattern, dates)` | 将位图模式还原为对应开行日期列表 |
| `OSM_HYBRID_MAGIC` | OSM 混合二进制容器魔数常量（`'OSMCOL01'`） |
| `isOsmHybrid(bytes)` | 判断字节前缀是否以 `OSMCOL01` 开头 |
| `encodeOsmHybrid(data)` | 将 OSM 发布对象编码为 `OSMCOL01` 混合二进制字节 |
| `decodeOsmHybrid(bytes)` | 从 `OSMCOL01` 混合二进制字节无损解码回发布对象 |
| `decodePublishedData(bytes, assetPath)` | 按资源后缀选择混合二进制或 JSON 解码（输入须已 Brotli 解压） |
| `isVersionedDataAssetPath(logicalName, assetPath, expectedHash?)` | 校验版本化发布资源相对路径（`data/<name>.<12位hash>.(json\|bin).br`） |

## 分析入口

线路拓扑与车次分析从 `@ocrim/core/analysis` 提供，显式接收只读数据，不读取实例私有状态，不构建寻路图：

| 接口 | 行为 |
| --- | --- |
| `findRailWayIdsByName(waysMap, railName)` | 按发布数据中的线路名称匹配路段 ID |
| `buildRailNodeConnectionIndex(waysMap)` | 创建独立的物理端点连接索引，包含货运路段；记录包含路段 ID、名称和入口角度 |
| `analyzeRailwayTopology(params)` | 接收线路名称、路段 ID、路段字典、站点节点和连接索引，收缩中间节点，返回站点连接、分支和连续链 |
| `analyzeStationTrainDirections(visits, waysMap)` | 按本次停站计算进出站方向，以 5° 圆周误差聚类并归入八方向；超过 5° 的进出站夹角归为 `reversing`，几何缺失为 `unknown` |
| `analyzeStationTrainMovements(visits, waysMap)` | 返回每次停站的 `direction`、`arrival`、`departure`，三组独立聚类；始发的 `arrival` 和终到的 `departure` 为 `null`，几何缺失仍为 `unknown` |
| `collectTrainArrivalRangeStationIds(visits)` | 收集匹配停站之后可直达的站点 ID，按输入顺序去重 |
| `collectTrainArrivalRangeWayIds(visits)` | 收集匹配停站之后经过的路段 ID，排除路径中的站点标记 |
| `calculateTrainScheduleStats(stops, distancesKm)` | 返回区间距离、运行分钟、平均速度，以及含中间停车的总耗时和总距离 |
| `analyzeTrainStatistics(trains, { rankingLimit?, stationLimit? }?)` | 接收规范化车次的可迭代集合，返回网络/前缀/类型数量、车站车次数量，以及按 `highSpeed` 分组的停站、换向、时间、里程、平均速度与区间速度排行 |

拓扑的站点使用唯一 ID，外部线路使用 `{ type: 'railway', name }`，避免与站点身份混用；链的方向和排列由调用方处理，不承诺地理顺序。`StationTrainVisit` 只包含列车停站/路径、本次到发分钟和匹配站点；同站重复经过时优先匹配到发时间，兼容无 ID 时按站名匹配。方向角以正东为 0°、逆时针递增；换向或缺失方向的角度为 `null`。

统计输入使用已展开跨日的分钟，距离为 km，速度为 km/h；缺失区间距离按 0，非正运行时间的平均速度为 `null`。这些分析结果均为本次调用独立创建的普通数据或 Map，不修改、冻结或持有调用方输入，也不提供跨调用缓存。需要复用端点索引时由调用方缓存。车站投影、视觉排序、重心标注、表格行、方向箭头、筛选按钮、数值取整与显示占位符仍由前端处理。

全量统计（`analyzeTrainStatistics`）的口径如下：

- **输入与计数**：要求每个唯一车次只提供一次，可直接传入 `core.trains.trainsMap.values()`。分类和车站数量包含无线路车次；同一车次重复停靠同一站只计一次，同名异站按唯一 ID 区分。
- **排行纳入条件**：数值排行仅包含有线路且至少两个停站的车次，`highSpeed === 1` 单独分组，其他车次归为 `0`；换向次数沿用路径每段非末项的 kind 3 标记。非有限数值不进入排行，非正运行时间不进入速度排行。
- **榜单结构与条数**：六类指标均提供降序 `highest` 和升序 `lowest`；全量车站提供最多排行 `stations` 与最少排行 `leastServedStations`（记录相互独立）；各分组的 `stations` 另提供该组全部车次（含无线路车次）的车站最多排行。默认数值排行保留 5 项、车站前后排行各保留 40 项（如前端可传入 `{ rankingLimit: 50, stationLimit: 50 }`）。条数须为非负安全整数，`0` 表示不保留对应排行。
- **同值排序与输出边界**：同值按车次 ID 与区间下标排序，车站同值按站点 ID 排序。输出仅含独立标识、名称与数值，展示标签和单位由调用方提供；已满排行先以末项排除不入榜候选，避免为全部区间积累排序数组。

## 独立函数的数据边界

rules、codecs、analysis 三个入口的函数显式接收全部业务输入，不修改或冻结调用方输入，不保留跨调用状态。局部数组、Set 和编解码游标只属于本次调用；部分转换与查询可借用未改变的输入记录，返回结果不承诺全部深复制。常量在类型和运行时均只读。

## 验证

`npm run typecheck:core` 使用 ES 类型检查，无 DOM/Node 全局。契约测试覆盖输入所有权、原子更新、快照、多实例、Worker 副本、固定规则的不可变性，以及独立包在无依赖外部项目中的五入口运行和 TypeScript 检查。边界测试禁止应用和预处理导入其他内部模块，包清单只开放五条路径，规则、编解码和分析入口不暴露实例状态操作或回调扫描器；各目录实现和旧 `/pure` 路径不开放。

## 协作式车次加载

浏览器可调用 `replaceTrainsAsync(core, schedule, { yieldControl, checkCancelled?, warnLog? })`，在克隆、字典校验、车次规范化和冻结期间分批让出控制权。`yieldControl` 返回 Promise；计时、任务调度与取消检查由调用方提供，Core 仍不读取平台全局。Core 只提供异步替换入口。未提供 `yieldControl` 时使用微任务继续计算，适用于 Node 预处理；微任务让出不保证浏览器绘制机会，网页应注入按帧或时间预算调度。清空使用 `await replaceTrainsAsync(core, null)`，同时使此前尚未完成的替换失效。

输入在 Promise 完成前须保持稳定，Core 不改写输入；成功后输出拥有独立数据和同样的只读快照。任务完成前不公开半成品，异常或取消保留当前表；新的替换会使旧的异步任务失效。应用加载器拥有私有输入，并在成功、失败或取消后释放原始时刻表。

站间字典在任务期间借用读取，最终路径和距离完整重建；保留字段中的字典引用仍独立克隆。扩展字段引用数据根对象时会恢复整张字典的克隆，保持共享引用、循环引用和输入所有权。

没有保留根引用时，私有克隆的车次条目在转换后逐批释放，降低原始克隆与规范化结果同时存活的内存峰值；调用方输入保持原样。存在根引用时保留完整私有快照。
