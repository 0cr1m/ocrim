# CR 数据获取：GTFS 时刻表与 RailGo 补充资料

`npm run download-CR`（别名 `download-CR:gtfs`）及交互菜单使用同一下载器。时刻表来自 [China Railway GTFS](https://github.com/wensimehrp/chinese-railway-gtfs)，RailGo 官方离线 SQLite 补充完整车次号、车辆和车站资料。旧 `download-CR:railgo` 和 `--download-cr=railgo` 兼容入口也执行这一组合流程。

## 获取与缓存

1. 请求 `https://api.github.com/repos/wensimehrp/chinese-railway-gtfs/releases/latest`，下载该发布的 `output_gtfs.zip`。若 GitHub 提供 SHA-256 digest，下载后必须一致。
2. 读取 ZIP 根目录的 `trips.txt`、`stop_times.txt`、`stops.txt`、开行日表和可选的拼音翻译。白名单成员校验大小、CRC 和唯一性；不展开大型 `shapes.txt`，不向归档指定路径写文件。
3. 按 [RailGo 官方客户端](https://github.com/RailGoApps/RailGo/blob/main/pages/oobe/download.vue)的接口获取补充库：`https://gateway.zenglingkun.cn/api/v2/info` 查询版本，再由 `https://gateway.zenglingkun.cn/api/v2/url/db` 获取临时 HTTPS 地址，下载 ZIP 并校验 SQLite。
4. GTFS 转换及 RailGo 补充均成功后，依次提交两份缓存、所选日期产物、车站资料和 CR 时刻表，再合并 CR/TR。下载、解压、校验或转换失败时保留原文件。每个文件独立写入，提交期间发生磁盘故障可能只更新部分文件。

两份缓存分别以 SHA-256 校验。文件与有效来源记录匹配时直接复用，省去联网检查。文件缺失或来源记录无效时重新获取对应来源。若已有文件与记录的哈希不符，命令会报错，可用 `--refresh` 重新下载两份来源。RailGo 临时签名 URL 不进入日志或来源记录。

连接重置、超时及上游 5xx 最多尝试三次，重试前移除本次半截下载文件；认证、限流、格式和校验错误直接失败。

下载的是最新 GTFS 发布包，再按所选日期筛选；不会自动查找历史归档，也不会在目标日期无有效车次时回退到其他日期。日期覆盖由包内开行日决定。项目名称与日期独立，省略 `--train-date` 使用本机当天。

## 使用

```sh
npm run download-CR -- --projectname=my-map --train-date=2026-10-27
npm run download-CR:gtfs -- --projectname=my-map --train-date=2026-10-28 --refresh
npm run preprocess -- --projectname=my-map --download-cr=gtfs --train-date=2026-10-27 --download-only
```

去掉 `--download-only` 后，已有 OSM/TR 输入的项目会继续执行完整处理和自检。Node 22 内置模块和项目已有 axios 完成 ZIP、SQLite 和 HTTP 处理，无需 Python、MongoDB 或运行上游 Parser。

## 输出与转换

| 文件 | 内容 |
| --- | --- |
| `gtfs/feed.zip` | 完整 GTFS 发布包 |
| `gtfs/source.json` | 来源仓库、发布 tag、发布时间、稳定资源地址、下载时间、SHA-256 |
| `gtfs/YYYY-MM-DD.json` | 所选日期的组合时刻表、两份来源版本、跨午夜修正、跳过及未匹配记录 |
| `railgo/railgo.sqlite`、`railgo/source.json` | RailGo 补充库及官方来源元数据 |
| `station_info.json` | GTFS 当日停站的电报码、拼音及 RailGo 补充的城市／简拼 |
| `train_schedule_CR.json` | GTFS 时刻表及补充车型 |
| `train-date.json`、`trains-0.json` | 最近选用日期；CR/TR 齐全时合并生成阶段 0 列车数据 |

- 2026-11-25 调整后的 CR 普速车次使用 `Z`、`N`、`V`、`Y` 前缀，均按普速处理。旧时刻表中的 `T`、`K` 和纯数字车次仍可查询和筛选。
- GTFS 的 `trip_short_name` 保持为主车次名及身份依据；`trip_id` 保存在 `railgoCode` 中，按 `trip_id = RailGo code` 精确补充 `numberFull`。该字段从 JSON 数组还原、去重并保留主号，用于完整名称展示与各号码搜索。例如 `K7105` 仍使用 ID `CR:K7105`，显示 `K7105/K7108`，两号均可搜索。同名但 code 不同的记录不匹配，缺失或格式无效时保留主号。
- `calendar.txt` 的周规则与 `calendar_dates.txt` 的新增／移除例外共同决定开行日，转换结果在 `rundays` 保留完整日期列表。不会使用 RailGo 的 `rundays` 或停站表再次筛选车次。
- `stop_times.txt` 按 `stop_sequence` 排序，时刻转为绝对分钟，保留超过 24 小时的多日信息及秒数。重复车次身份、未知停站、非法日历和无法解释的时刻倒序直接报错。少于两个停站的有效日车次会跳过并记录。
- 上游偶尔把跨午夜停站的发车日同时用于到达：例如 `47:59` 到达、`24:05` 发车。仅当两者日编号相同、到达减一天后位于上一事件与当前发车之间，才修正到达日；原始时间和修正值写入日期文件。终到站离开时刻统一为到达时刻。
- RailGo 的完整号码与车辆资料只按 `trip_id = code` 精确关联，不按同名车次猜测。其 `car` 同时写入 `type` 与 `car`，并补充非空 `carOwner`、`runner`、`bureauName`、`serviceType`。匹配不到或缺少车型的 GTFS 车次仍完整保留，不从 RailGo 添加额外车次。
- 停站名称与电报码来自 GTFS；拼音优先使用其翻译表，城市和缺失拼音按电报码由 RailGo 补齐。缺少站点资料时保留停站并记录，不影响寻路输入。
- GTFS 坐标和 shapes 不替代正式 OSM 挂轨与寻路。当前临时 RailGo 参考几何功能仍使用补充 SQLite 的 `route`。

- 阶段 5 会为已有 `trains-1.json` 按 `railgoCode` 补齐完整号码，无需重新计算 OSM 寻路。

## 来源与许可

China Railway GTFS 项目将其数据声明为 [CC BY 4.0](https://github.com/wensimehrp/chinese-railway-gtfs/blob/main/LICENSE)，应用来源面板保留项目与作者署名。RailGo 离线补充库的第三方转换、再分发及商业利用授权尚未确认；GTFS 项目的许可不自动覆盖另行补充的 RailGo 数据，详见[数据来源与许可](../data-sources.md)。

## 临时路径对照：TEMP_RAILGO_GEOMETRY

可用 `rg -ni 'TEMP_RAILGO_GEOMETRY|temporaryRailgo|compare:railgo' preprocess src scripts tests docs package.json` 定位参考几何的发布、Worker 传输、地图展示、批处理和相关回归。

阶段 5 读取当前项目 `railgo/railgo.sqlite` 的 `trains.route`，按稳定的 `railgoCode` 关联车次。GCJ-02 经纬度先转 WGS84，再投影为 EPSG:3857，并以 0.1 米精度存入列车扩展字段 `__temporaryRailgoGeometry`。空、损坏或不足两点的几何直接忽略；项目没有数据库时维持既有发布行为。

车次详情与车次行悬停预览会额外绘制粉红细实线，视口同时覆盖正式 OSM 路径与 RailGo 参考路径。参考线随选区柔化、重置或切换一起清理。此功能只用于完整车次路径对照，不在换乘方案的部分乘车区间或普通线路查询中绘制整趟车的路径，避免显示超出选中区间的线路。

此字段不进入正式 Core 类型或 `route` 协议，也不改变 OSM 寻路、里程、列车位置、箭头或换乘结果。已有寻路中间产物可以只重新运行发布阶段，无需下载或重算 OSM 路径：

```sh
node --import=tsx preprocess/pipeline/data-process-5.ts --projectname=my-map --brotli-quality=9
npm run preprocess:validate
```

移除时删除 `preprocess/lib/temporary-railgo-geometry.ts`、`src/presentation/temporaryRailgoGeometry.ts` 和同名标记的发布、查询、地图接入及回归，然后重新运行阶段 5；旧参考字段将随新发布数据消失。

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
