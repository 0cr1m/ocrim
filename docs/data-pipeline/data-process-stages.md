# data-process 数据处理阶段

统一入口为 `preprocess/pipeline/run.ts`，任一阶段失败即停止。来源许可及公开发布边界见[数据来源与许可](../data-sources.md)，osmium 安装和资源要求见 [OSM 下载环境](osmium-download.md)，CR 下载与校验细节见 [CR 数据获取](cr-download.md)。

### 命令行模式

`npm run preprocess -- --projectname=my-map` 按顺序执行 `data-process-0` 至 `data-process-5`，最后执行 `self-check1`（传 `--help` 可查看完整参数说明）。默认读取项目目录中已有的 OSM 与时刻表，常用参数如下：

- **来源下载**：`--download-osm=osmium`、`--download-cr=gtfs|railgo|lltskb`、`--download-tr` 可在进入处理前执行指定下载器。
- **OSM 复用与重建**：与 `--download-osm=osmium` 配合时支持 `--osmium-skip-download`（仅使用本地 PBF）和 `--osmium-force`（重建过滤与区域 JSON）。
- **车次日期**：下载车次时可传 `--train-date=YYYY-MM-DD`；省略时按本机当天查询。该参数不用于命名项目目录。
- **缓存刷新**：`--refresh` 获取所选来源的新数据。CR 在下载、校验或转换失败时保留旧缓存和时刻表；OSM/TR 会先删除本来源的缓存与下载产物（无本地备份）。不指定时复用完整缓存、补齐缺失文件。`--refresh` 不能与 `--osmium-skip-download` 同时使用。
- **仅下载**：`--download-only` 只运行选中的下载器，不进入处理阶段；至少需要指定一个下载来源。
- **RailGo 轨迹对比**：默认关闭。仅在命令行添加 `--railgo-comparison` 时，阶段 5 才从项目的 RailGo 离线库读取并发布参考轨迹。
- **Brotli 压缩级别**：
  - `npm run preprocess:br9 -- --projectname=my-map`：quality 9，优先处理速度，适合本地迭代。
  - `npm run preprocess:br11 -- --projectname=my-map`：quality 11，优先缩小发布体积，也是默认值。
  - 也支持 `--brotli-quality=9|11`；目录名或压缩级别非法时会在执行阶段前报错，并显示完整用法。
- **中间文件清理**：完整预处理默认在退出时清理当前项目的所有阶段中间文件（含此前生成的同名文件、近邻点诊断及中断残留的 `.tmp`），项目输入与下载缓存保留。需要保留中间文件时可加 `--keep-intermediate`。

### 交互式菜单

不带参数运行 `npm run preprocess`（或仅传 `--brotli-quality=9|11`，即直接运行 `npm run preprocess:br9` / `preprocess:br11`）会启动交互式菜单：

- 先选择打开已有项目或新建项目，随后展示 `OSM → data-process-0.json`、`CR + TR → trains-0.json`、两者预处理产生 `.br` 的依赖关系（不列出内部 `data-process-1` 至 `5`），以及共享发布目录 `local/published/` 的现状（其中的 `.br` 不一定来自当前项目）。
- 菜单项 `0 / 1 / 2` 分别处理 CR、TR（TDX）与 OSM（osmium）。CR 菜单可选 GTFS、RailGo 或路路通。缺少对应产物时显示“下载”并复用完整缓存，已有产物时显示“重新下载”。CR 先转换新快照再替换，OSM/TR 先删除本来源已有文件。确认下载后回到当前项目菜单。
- 仅当 `data-process-0.json`、CR/TR 时刻表和 `trains-0.json` 均齐全时才显示菜单项 `3`（进行数据预处理），否则列出缺失文件。选中后直接显示待确认命令，Brotli 使用默认级别 11 或启动时显式指定的级别。菜单项 `4` 退出。

```text
原始 OSM
  -> OSM 清洗
  -> 拓扑整理
  -> 车站挂轨
  -> 紧凑铁路图
  -> 车次路径
  -> Brotli 发布文件
```

| 阶段 | 主要职责 | 输出 |
| --- | --- | --- |
| `data-process-0` | 解析和规范化 OSM | `data-process-1.json` |
| `data-process-1` | 清理铁路拓扑 | `data-process-2.json`、`data-process-2-near-points-different-ways.json` |
| `data-process-2` | 匹配客运站并挂接到轨道 | `data-process-3.json` |
| `data-process-3` | 合并、简化并差分编码铁路图 | `data-process-4.json` |
| `data-process-4` | 为每个车次计算实际路径 | `trains-1.json` |
| `data-process-5` | 生成发布数据并进行 Brotli 压缩 | `data-process-5.json`、`local/published/*` |

## data-process-0：OSM 清洗和坐标转换

输入为 `local/projects/<projectname>/data-process-0.json`，输出为 `data-process-1.json`。

- 合并按地区组织的 OSM 元素，并将经纬度转换为 Web Mercator 米制坐标。
- 规范铁路名称，例如将“铁路”改为“线”、“客运专线”改为“客专线”、
  “高速铁路”或“高铁”改为“高速线”，并清理部分桥隧及外文后缀。
- 线路名称缺失或清理后为空时保留空字符串；`service=crossover` 保留规范化后的原名称。
  前端、线路匹配和寻路根据空名称或 `service=crossover` 判断无名线路，不在数据中写入哨兵名称。
- 规范车站名称并删除末尾“站”；`name` 直接保存最终展示名，不添加 `TRA-` 或 `THSR-`
  前缀。另按运营网络生成唯一 `id`（如 `TR:臺北`、`THSR:台北`），关联逻辑使用 `id`，
  `name` 允许重复。
- 台湾车次同样不在展示名中添加 `TRA-` 或 `THSR-`：例如台铁 1 次保存为
  `{ id: "TR:1", name: "1", network: "TR" }`，高铁 0203 次保存为
  `{ id: "THSR:0203", name: "0203", network: "THSR" }`。`trains-0.json` 及后续发布的
  `trains.<hash>.json.br` 均以唯一 `id` 为车次键。查询、换乘和地图高亮使用 `id`。展示时优先使用 `numberFull` 中的完整号码，缺省时使用主名 `name`。
- 过滤 `industrial`、`military`、`tourism`、`scientific`、`test` 用途的线路。
- 只保留后续需要的 way 标签，并将电气化状态规范为 `0/1`。
- 为预处理中间对象的 OSM ID 增加类型前缀：node 为 `n*`、way 为 `w*`、station 为 `s*`；
  该临时字典键不进入最终发布格式。
- 对 way 和 node 去重。
- 对节点齐全、至少三个顶点且闭合的 `railway=station` way，将所有节点投影后保存为
  `buildingOutline: [[x, y], ...]`。node 车站、开放 way 或缺少引用节点坐标的 way
  不产生轮廓。
- 收集同名且距离车站不超过 `5km` 的 `building=train_station` 闭合 way，以及带
  `type=multipolygon` 的 `railway=station/halt` 或 `building=train_station` relation。
- `station=subway/monorail` 或 `subway/monorail/funicular/light_rail=yes` 的站区、站房和
  stop_area 均排除。relation member way 会先拼接成闭合环，再按包含关系把 inner 环归入对应
  outer 环。
- 下载层保留独立的 `railway=platform` / `public_transport=platform` way、relation，
  以及 stop_area 的 `role=platform` 成员。本阶段按 OSM 对象 ID 去重后将完整轮廓收集到
  顶层 `platformOutlines: [{ id, outlines }]`，不按名称关联车站；开放 way 也会保留。
- 两类语义来源分开保存：站区写入 `buildingOutline/relationOutlines`，站房写入
  `trainStationBuildingOutlines/trainStationBuildingRelationOutlines`。

## data-process-1：铁路拓扑清理

输入为 `data-process-1.json`，输出为 `data-process-2.json`。

1. 保留所有原始节点 ID，不按坐标距离合并节点。将直接距离小于 `0.1m`、分别属于铁路
   way 但没有共同 way 的节点对提取到 `data-process-2-near-points-different-ways.json`，记录
   节点坐标、距离和各自所属 way ID。
2. 在被其他线路接入的内部节点处拆分 way，使拓扑连接发生在边端点。
3. 计算端点连通分量，只保留最大的三个网络，当前对应 CR、TRA 和 THSR。
4. 删除不再被保留 way 使用的 node。

车站对象、站区和站房轮廓，以及独立站台候选在本阶段原样传递。

## data-process-2：车站识别和挂轨

本阶段同时读取 `data-process-2.json` 和 `trains-0.json`，输出 `data-process-3.json`。

客运上下文、候选筛选、几何投影、挂轨、站台和显示规则均在 `data-process-2.ts` 内按段组织。阶段局部类型、输入校验、文件读写和空间辅助函数也保留在本文件。客运统计及相邻站关系按次创建并显式传递，避免不同项目构建复用模块级状态。

本文件的 `createStationSpatialContext()` 一次构建本次原始图的 5km 点网格和节点度数，候选探测与正式挂轨显式共用只读上下文。正式挂轨使用独立工作坐标字典，新生成节点不写回原始网格或度数；每个项目各自构建上下文。

- 从时刻表按 `stationId` 提取有客运停靠的车站、相邻停站关系、城市名，以及全量/高速/普速三套
  经停车次数；另加入用于技停或换向的非客运站配置。
- 按名称收集全部同名 OSM 车站候选，先以正式挂轨相同的距离规则在 way 上做只读投影，
  记录每个候选接触的 way 名集合，但暂不插点或拆 way。
- 对每个站汇总其时刻表前后邻站接触的 way 名；重名候选优先选择共享 way 名最多者。
  同分时选择投影标记方向更集中、较不容易位于标记点之间的候选；不再维护指定 OSM ID
  删除列表。
- 按经停车次数排序，计算 `display_all`、`display_highspeed`、`display_local` 对应的
  车站显示间距。
- 搜索车站附近 `5km` 内的轨道，将车站投影到线段。默认接受半径为 `250m`；CR 网络的
  上海松江、义乌、桂林北、大兴机场、庐山、海安、衢州、贵定县、沟口使用 `600m`。
  规则按稳定车站 ID 匹配，其他网络的同名车站仍使用 `250m`；候选探测、正式挂轨与
  站台筛选共用本文件中的半径规则（半径边界不包含，且一度端点的纵向延伸容差仍固定为 `250m`，不随特殊半径扩大）。
- 用同一车站半径筛选站台：轮廓线上至少一个点与车站标记点的 Web Mercator 距离小于半径
  才保留。计算线段最近点，包含线段中间，不要求端点在半径内；仅面积包含车站不算匹配。
  不检查站台名称或 stop_area 名称，匹配轮廓写入 `station.platformOutlines`，顶层候选删除。
- 仅为时刻表中有客运停靠的选中车站候选保留站区、站房和站台几何；其他同名候选、
  非客运点和技术折返站均移除这些字段，接入线路图不视为办客。
- 投影位于线段内部时创建 `na*` 节点，靠近端点时复用已有节点，并在车站节点处拆分 way。
- 使用人工线路包含/排除规则处理大型枢纽和同名线路，把最终节点写入 `station.nodes`。
- 重新计算每段 way 的公里长度，并把 `cityName` 和显示字段写回车站。

## data-process-3：生成紧凑铁路图

输入为 `data-process-3.json`，输出为 `data-process-4.json`。

1. 从一度端点开始，根据端点度数和角度分布递归识别不处于有效车站通道内的支线，
   写入 `del=2/3` 标记；这里是标记而非立即从数组中物理删除。
2. 对小于 `500m` 的车站短接入边，在符合条件时继承相邻主线标签，避免短站线阻断合并。
3. 合并名称、service、usage 和电气化状态一致的度为 2 的连续边。车站和岔路保持为固定端点。
4. 每个原始几何片段使用 `0.5m` 容差的 Ramer-Douglas-Peucker 算法简化坐标。
5. 聚合边保存 `endpos`、`len`、几何片段 `ways[]`，并按片段标记普通、桥梁或隧道。
   `osmWayIds[]` 与 `ways[]` 按索引一一对应，保留每个片段的原始 OSM way ID。
   限速不一致时，`segmentMaxspeeds[]` 和 `segmentLengths[]` 按几何片段保存限速及简化前的公里数，
   `null` 表示未标注限速。`tags.maxspeed` 记录聚合边的最高已知限速。
6. 在同名且长度超过 `3km` 的线路间，以 `100m` 网格和 `70%` 重叠比例识别并行邻边，
   生成 `neighbour[]`，再根据左右位置推断 `oneway=-1/0/1`；缺少稳定并行参照时为 `2`。
7. 将线路片段、站区、站房与站台轮廓都编码为 `0.1m` 单位的扁平差分整数数组；
   开放站台折线也使用同样编码，每条轮廓分别从原点开始。
   relation 继续保留 polygon 的 outer/inner 分组。例如：

   ```text
   [[100, 200], [101.2, 200], [101.2, 201.5]]
   -> [1000, 2000, 12, 0, 0, 15]
   ```

8. 将图端点重编号为从 `1` 开始的紧凑整数，删除顶层 `nodes` 数组。有有效图节点的对象
   保留在 `stations`，其余移到 `nonPassengerRailwayPoints`；与同名客运站相距不足 `500m`
   的冗余非客运点会被过滤。最终两个字典都以对象的唯一 `id` 为键，`name` 只用于展示；
   站区、站房和站台轮廓仅随办客车站保留，移入 `nonPassengerRailwayPoints` 时清除，
   包括因失去有效图节点而移入的车站候选。

## data-process-4：计算车次路径

本阶段从 `data-process-4.json` 和 `trains-0.json` 创建铁路及车次 runtime：

- 发布铁路差分坐标和原始时刻表保持不变；解码坐标、分钟值及运行时索引属于新对象。时刻表只读一次，写出时使用原始时刻，无需重新读盘恢复字符串。

- 按车次运行时间从长到短排列任务。
- worker 任务、路径结果和最终字典均以唯一车次 `id` 关联，不使用可能重复的 `name` 作键。
- 使用 `worker_threads` 并发计算每个车次各停站之间的实际铁路路径。
- worker 初始化只传坐标、车站节点、边长及已构建的邻接表，不复制完整线路几何和标签；搜索规则仍由完整铁路图构建。
- 建邻接表时，按限速分类的异速边分别为普速和动车累加各片段的长度与权重乘积。搜索时按行驶方向处理逆向惩罚，换向惩罚使用进入片段的权重。缺少片段长度的旧数据沿用边级限速。
- 构建邻接表时按唯一站点 ID 汇总一次重心供特殊线路投影使用，同名不同网络分别计算；缺失参考点时保留原有规则回退，不跨运行时缓存重心。
- 主线程与 worker 统一使用 `workers/protocol.ts` 的消息类型及边界守卫。
- 主线程就地累积本次运行的结果表，避免每完成一个车次就复制全部已完成结果。
- 将 `route.paths` 和 `route.dists` 写回车次，输出 `trains-1.json`。
- 启动 worker 前逐车检查停站是否有铁路图节点；不满足条件的车次记录原因并跳过。
- 主线程按本次邻接表的实际车型禁行规则建立两套弱连通分量；相邻停站的全部节点均无共同分量时提前记录不可达，不派发 worker。共同分量只是必要条件，方向、转弯和顺序停站仍由 A* 判定，不跨路线图缓存。
- 单车寻路超过 30 秒、worker 返回寻路错误或在处理车次时异常退出，只跳过该车次；超时或异常退出的 worker 会被替换，其余车次继续处理。失败车次不会写入 `trains-1.json`，原始 `trains-0.json` 不变。
- worker 初始化失败、协议异常或输入文件损坏等阶段级故障仍会停止构建。

## data-process-5：发布和压缩

### 发布前校验

- 删除最终 `ways[].id`；此时数组下标就是图边 ID，`osmWayIds[]` 仍然保留。
- 严格校验站点字典的 key 与 `id` 一致且 ID 不重复，并校验每个时刻表停靠点同时含有用于关联的 `stationId` 和用于展示的 `station`；不接受旧字段格式。
- 先按车次 ID 检查原始路径数组、元组、距离和区间数量，再共同创建临时运行时；形状异常在规范化复制前给出车次定位，避免只有 `map` 或迭代器的 TypeError。随后验证线路长度、停站引用、有效时刻与线路/节点引用；全部校验完成后才进入写出与发布。
- 字符串时刻仅接受 1/2 位小时与 2 位分钟，小时为 `0..23`、分钟为 `0..59`，可带首尾空白；数值分钟也是有效输入。非法格式与非有限时刻在跨日计算前按车次及停站位置报错。
- 跨午夜到达使用纯函数求整数天偏移：先保留当前日的原速度谓词，必要时跳至计算下界，再按原除乘次序向前/后修正浮点临界的一天。有限数值分钟可跨很大间隔，避免逐日循环；无法精确表示的整数偏移或修正失败会按车次和停站定位报错，不设业务天数上限。
- 相邻不同站且坐标不同的区间必须包含有正声明长度和正几何长度的运行线路（路径项 kind 为 `0/1`）。几何按运行时展开规则逐 way 检查，只在本次验证中缓存，拒绝空路径、只有站点标记、零长度或重合坐标导致无法运动的路线；同站或同坐标的零距离区间允许退化路径。此检查不替代完整路径拓扑审计。

### 拼音与补充资料

- 读取 GTFS 与 RailGo 组合输出的 `station_info.json` 车站拼音；对于 TR/THSR 等数据源未提供拼音的实际停靠站，使用 `pinyin-pro` 及其官方繁体字典补齐无声调全拼和首字母。数据源已有字段优先，外部库只补缺失字段。
- 如果项目有 RailGo 车次和数据库，按 `railgoCode` 为匹配的 CR 车次补全号码。显式传入 `--railgo-comparison` 时，写入有效的 `__temporaryRailgoGeometry`。默认发布时省略该字段，包括旧中间产物中的参考轨迹。正式运行路径与里程取自上一步的 OSM 寻路结果，详见[字段格式与路径对照](cr-download.md#临时路径对照temp_railgo_geometry)。
- 补齐 OSM 和时刻表日期元数据，写出未压缩的 `data-process-5.json`。

### 发布编码与往返校验

- **OSM 默认字段省略（`omit-empty-v1`）**：只在全部线路显式含有 `neighbour` 数组、数值 `oneway` 和字符串 `tags.name` 时，在独立 OSM 发布对象中省略空邻边、`oneway: 0` 与空名称，并在根对象和清单写入 `metadata.wayDefaultsEncoding = 'omit-empty-v1'`（`data-process-4.json` 保留完整字段）。共享解码器逐线路恢复并深度比较后通过正式 Core 联合校验；运行时规范化准确补回默认值并移除传输标记。未知标记、重复编码或畸形显式字段均拒绝发布；合成离线 fixture 复用相同编码。
- **OSM 混合二进制容器（`OSMCOL01`）**：通过 `core/codecs.ts` 编码——字段列和标签字典保留 JSON，几何采用带符号 varint，各线路首坐标和 OSM ID 采用整数差分。先解码回完整发布对象并深度比较，再交正式 Core；坐标恢复的浮点计算顺序不变。任何长度、形状、安全整数或版本错误均阻止发布。
- **列车路径打包（`id-kind-v1`）与站间字典（`path-distance-dictionary-v1`）**：原始 `trains-1.json` 保留 `[id, kind]` 元组；独立发布对象先将路径项编码为安全整数 `id * 4 + kind`，再把完整 `[packedPath, exactDistance]` 写入根 `routeSegments`，车次路径替换为字典索引并省略 `dists`，同时在根对象与清单写入 `routePathEncoding` 和 `routeSegmentEncoding`。编码结果再经正式 `replaceTrainsAsync` 规范化、联合校验与逐车次路径/距离对照；往返或引用校验失败时不替换既有发布资源。合成离线 fixture 复用同一协议。

### 压缩与原子发布

- 使用所选 Brotli quality（默认 11，可选较快的 9）生成 `OSM.<hash>.bin.br` 和 `trains.<hash>.json.br`；hash 为压缩内容 SHA-256 的前 12 位。
- 在内存中准备两份压缩内容，通过同目录临时文件与 rename 原子写齐资源，再原子替换 `local/published/data-manifest.json`（格式版本 `1`，记录路径、hash、文件大小、日期及编码元数据）；清单切换成功后才清理不再被引用的旧资源。任一步失败均保留旧清单和旧资源。
- 清单逻辑键为 `OSM.json` 与 `trains.json`，资源路径为 `data/OSM.<12位小写hash>.bin.br` 和 `data/trains.<12位小写hash>.json.br`。发布器、本地自检、构建契约与浏览器共用纯路径守卫（`isVersionedDataAssetPath`），拒绝根绝对路径、外部 URL、查询、片段、点段、编码分隔符以及逻辑名/hash 不一致；对应的 Service Worker 预缓存与 `APP_BASE_PATH` 校验见[前端构建与离线发布工具链](../development/build-and-offline-toolchain.md#离线发布契约)。

已有 `data-process-4.json` 和 `trains-1.json` 时，可以单独重新发布：

```sh
node --import=tsx preprocess/pipeline/data-process-5.ts --projectname=my-map --brotli-quality=11
```

更换级别后会重新计算压缩资源的 hash 和大小并更新清单；解压后的发布字节不因压缩级别改变。OSM 解压后是混合容器，列车解压后是 JSON。静态服务应按原始压缩字节提供 `.br`，使用 `application/octet-stream`，不添加 `Content-Encoding: br`。网页完成一次 Brotli 解压后再按格式解码。

## 发布后自检

完整流水线最后执行 `self-check1`，从公开 Brotli 产物检查：

- `nonStopReversalWarningList` 记录列车在时刻表未安排停靠的车站换向。
- `shortDwellReversalWarningList` 记录列车在中间停站不超过 10 分钟时换向，时长以 `x min` 显示，最多保留两位小数。
- 区间平均旅速是否超过该车次允许的验证速度。

诊断使用纯函数收集，结束时分别对两类换向告警按站名排序。控制台输出各类告警项数、速度告警涉及的车次数及全部明细，超过 100 项也不会截断。告警保持非致命语义。

更完整的人工验证可运行 `npm run preprocess:validate`，共用一次 Core 加载并依次执行三组自检：

- `self-check1`：非停站换向、停站不超过 10 分钟的换向与区间旅速超限检查。
- `self-check2`：检查连接多条命名线路的车站是否存在停站列车等级（高铁/普速）与经由列车等级不一致的情况。
- `self-check3`：收集每个停站与该停站后首次经过车站组成的有向 pair，忽略含 `/` 的车次号后检查末位数字的奇偶性，并警告奇偶混合或全部车次号均含 `/` 的 pair。

## 项目目录与来源数据要求

流水线要求通过 `--projectname` 明确指定 `local/projects/<projectname>/`，不会自动搜索最新下载目录。示例目录名 `my-map` 不需要是真实日期。单独运行任一 `data-process-0` 至 `data-process-5` 阶段时同样必须传入该参数。车次日期只由下载器的 `--train-date` 控制，同一项目可反复选择不同日期；`train-date.json` 记录最近选用的日期。如果只更新 CR 或 TR，合并结果可能暂时混用不同日期的来源；需要同日数据时应分别更新两者。

车站轮廓依赖原始 `data-process-0.json` 同时包含 station/building way、multipolygon relation
及其 member way 和全部引用节点坐标。站台还包括独立 platform 和 stop_area 的站台成员。
下载区域缓存使用 `platformDataVersion` 校验所需几何字段；来源缺少必要元素时，应先补齐来源数据再执行流水线。

## 发布数据样本

在干净工作区运行 `npm run sw:fixture`，可生成两座车站、一条线路和一趟 G1 车次。样例清单 `local/published/data-manifest.json` 中的 `OSM.json` 指向地图混合二进制 `.bin.br` 文件，`trains.json` 指向列车 `.json.br` 文件。清单记录内容哈希、大小及合成数据标记。运行 `npm run preprocess:validate` 可验证该样例。
