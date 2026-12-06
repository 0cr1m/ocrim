# CR 数据获取

运行 `npm run preprocess` 后，在 CR 下载菜单选择数据来源。三种方式均生成项目的 `train_schedule_CR.json` 与 `station_info.json`，已有 TR 时刻表时会更新合并产物 `trains-0.json`。

| 来源 | 流水线参数 | 独立命令 |
| --- | --- | --- |
| GTFS（默认） | `--download-cr=gtfs` | `npm run download-CR` 或 `npm run download-CR:gtfs` |
| RailGo | `--download-cr=railgo` | `npm run download-CR:railgo` |
| 路路通 | `--download-cr=lltskb` | `npm run download-CR:lltskb` |

## 获取与缓存

### GTFS

1. 请求 `https://api.github.com/repos/wensimehrp/chinese-railway-gtfs/releases/latest`，下载该发布的 `output_gtfs.zip`。若 GitHub 提供 SHA-256 digest，下载后必须一致。
2. 读取 ZIP 根目录的 `trips.txt`、`stop_times.txt`、`stops.txt`、开行日表和可选的拼音翻译。仅在内存中读取白名单成员，校验大小、CRC 和唯一性。
3. 转换成功后提交 GTFS 缓存、所选日期产物、车站资料和 CR 时刻表，再合并 CR/TR。下载、解压、校验或转换失败时保留原文件。

GTFS 发布包与来源记录的 SHA-256 匹配时直接复用。缺少文件或有效来源记录时重新获取。哈希不符时可用 `--refresh` 重新下载 GTFS 发布包。连接重置、超时及上游 5xx 最多尝试三次。

GTFS 发布包的日历决定日期覆盖范围，目标日期没有有效车次时会报错。项目名称与日期独立，省略 `--train-date` 使用本机当天。

### RailGo 与路路通

- **RailGo** 通过官方客户端的版本查询和临时地址接口获取离线 SQLite，缓存为 `railgo/railgo.sqlite`，来源元数据写入 `railgo/source.json`。下载器读取 `rundays`、停站表和车辆资料并按出发日筛选，保留完整斜杠车次号和绝对分钟时刻。转换结果和跳过记录写入 `railgo/YYYY-MM-DD.json`。[客户端接口](https://github.com/RailGoApps/RailGo/blob/main/pages/oobe/download.vue)
- **路路通** 从上游下载 `an.db`，缓存为 `lltskb/an.db`。按开行日筛选后，去掉车次号末尾紧跟数字的 `B` 至 `Y` 版本后缀，再展开缩写。同日多个后缀版本归到同一车次号时，输出警告并保留第一个读到的版本。日期时刻表写入 `lltskb/YYYYMMDD.json`，原始站名条目写入 `lltskb/station_name.json`。
  交互终端每秒在同一行刷新下载进度，重定向日志保留开始与转换状态。
- 两种方式均支持 `--train-date` 和 `--refresh`。已有缓存可用于重新筛选日期。显式刷新下载并成功转换后才替换缓存。缓存或新包无所选日期车次时会报错，项目保留上一份时刻表。

## 使用

```sh
npm run download-CR -- --projectname=my-map --train-date=2026-10-27
npm run download-CR:gtfs -- --projectname=my-map --train-date=2026-10-28 --refresh
npm run download-CR:railgo -- --projectname=my-map --train-date=2026-10-27
npm run download-CR:lltskb -- --projectname=my-map --train-date=2026-10-27
npm run preprocess -- --projectname=my-map --download-cr=gtfs --train-date=2026-10-27 --download-only
```

去掉 `--download-only` 后，已有 OSM/TR 输入的项目会继续执行完整处理和自检。

## GTFS 输出与转换

| 文件 | 内容 |
| --- | --- |
| `gtfs/feed.zip` | 完整 GTFS 发布包 |
| `gtfs/source.json` | 来源仓库、发布 tag、发布时间、稳定资源地址、下载时间、SHA-256 |
| `gtfs/YYYY-MM-DD.json` | 所选日期的时刻表、GTFS 来源版本、跨午夜修正和跳过记录 |
| `station_info.json` | GTFS 当日停站的电报码与已有拼音翻译 |
| `train_schedule_CR.json` | GTFS 时刻表 |
| `train-date.json`、`trains-0.json` | 最近选用日期，CR/TR 齐全时合并生成阶段 0 列车数据 |

- `trip_short_name` 作为主车次名及身份依据，`trip_id` 存为 `gtfsTripId`。停站与站点资料直接来自 GTFS，阶段 5 为缺少拼音的站名生成搜索索引。
- `calendar.txt` 的周规则与 `calendar_dates.txt` 的新增／移除例外共同决定开行日，转换结果在 `rundays` 保留完整日期列表。
- `stop_times.txt` 按 `stop_sequence` 排序，时刻转为绝对分钟，保留超过 24 小时的多日信息及秒数。重复车次身份、未知停站、非法日历和无法解释的时刻倒序会报错。少于两个停站的当日车次会跳过并记录。
- 上游偶尔把跨午夜停站的发车日同时用于到达。若到达与发车的日编号相同，且到达减一天后位于上一事件与当前发车之间，转换会修正到达日，并记录原始时间与修正值。终到站离开时刻统一为到达时刻。
- 正式挂轨、寻路和里程由 OSM 预处理计算。已有组合来源项目可重新运行 GTFS 下载和预处理来生成纯 GTFS 产物。

## 来源与许可

China Railway GTFS 数据采用项目声明的 CC BY 4.0。RailGo 离线库、路路通各有独立的数据来源和使用条款。详见[数据来源与许可](../data-sources.md)。

## 临时路径对照：TEMP_RAILGO_GEOMETRY

可用 `rg -ni 'TEMP_RAILGO_GEOMETRY|temporaryRailgo|compare:railgo' preprocess src scripts tests docs package.json` 定位参考几何的发布、Worker 传输、地图展示、批处理和相关回归。

项目有 RailGo 车次时，阶段 5 按 `railgoCode` 读取当前项目 `railgo/railgo.sqlite` 的完整车次号。参考轨迹默认关闭。执行 `npm run preprocess -- --projectname=my-map --railgo-comparison` 时，阶段 5 额外读取 `trains.route`。GCJ-02 经纬度先转 WGS84，再投影为 EPSG:3857，并以 0.1 米精度存入列车扩展字段 `__temporaryRailgoGeometry`。空、损坏或不足两点的几何直接忽略。项目没有数据库时跳过轨迹补充。

车次详情与车次行悬停预览会额外绘制粉红细实线，视口同时覆盖正式 OSM 路径与 RailGo 参考路径。参考线随选区柔化、重置或切换一起清理。此功能只用于完整车次路径对照，不在换乘方案的部分乘车区间或普通线路查询中绘制整趟车的路径，避免显示超出选中区间的线路。

此字段不进入正式 Core 类型或 `route` 协议，也不改变 OSM 寻路、里程、列车位置、箭头或换乘结果。已有寻路中间产物可以只重新运行发布阶段，无需下载或重算 OSM 路径：

```sh
node --import=tsx preprocess/pipeline/data-process-5.ts --projectname=my-map --brotli-quality=9 --railgo-comparison
npm run preprocess:validate
```

按默认参数重新运行阶段 5，即可生成省略参考轨迹的发布数据。

### 临时相似度与前 30 名报告

`TEMP_RAILGO_GEOMETRY` 的对照计算位于 `src/presentation/temporaryRailgoComparison.ts`，批处理入口为 `scripts/compare-railgo-routes.mts`。浏览器 Worker 回传前将有效参考坐标平铺，展示层在高亮整趟车次时还原坐标并计算偏差。红色片段、圆点及连线标出最大偏离处。指标只属于当前高亮，历史恢复或详情层级切换再次展示该车次时重新计算。

```sh
npm run compare:railgo
# 可选：--limit=30 --sample-step=100 --refine-step=20 --published-dir=local/published --output=local/reports/railgo-comparison
```

脚本比较当前发布数据中同时有正式 OSM route 与 RailGo 几何的 CR 车次。默认全量按 100 米弧长均匀采样，对 P95 排名边界附近的候选按 20 米细化，输出 `local/reports/railgo-comparison/top30.md`（P95 榜）、`top30-max.md`（局部最大偏差榜）和 `comparison.json`（来源清单、完整排名、双向统计、最大偏离坐标及跳过记录）。真实报告保持在忽略的本地目录中。

两条折线先从 EPSG:3857 还原为 WGS84 经纬度，再作为球面大圆线段计算最近距离，地球半径采用 6371008.8 米，不将地图投影米数直接当作地面距离。这是球面近似，未计算椭球距离。OSM 几何按真实片段提取，不在不相连的片段之间补直线。

均值取两向均值的平均；P95 取两向较大值；25/50/100 米覆盖率分别取两向较小值，同时保留各向原始统计。最大偏差另检查全部顶点，采样仍可能漏过窄峰，其上界为本行最大采样距离加采样间距的一半。方向反转不改变这些集合距离指标，它们不检验行进顺序。

不自动裁剪端点：端点不一致可能表示参考路径缺失、版本不符或真实绕行，因此报告另列端点差，不应直接把高分当作 OSM 错误。最大偏离来自 OSM 时使用实际停站区间；来自 RailGo 时按最近 OSM 片段归属，偏离很大时区间名仅供定位。
