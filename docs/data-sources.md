# 数据来源与许可

OCRIM 自有代码按 [MIT 许可证](../LICENSE)开放。MIT 不覆盖外部数据库、地图瓦片、第三方软件或商标；下载器可访问一个地址，也不代表该地址中的全部数据可以重新发布。第三方软件与图标的声明见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

本仓库提供处理代码和小型合成 fixture，真实下载缓存、SQLite 数据库及发布数据保存在被忽略的 `local/`。部署者应在公开数据或包含数据的网页产物前，核对所用版本的来源、适用许可与署名要求。

| 内容 | 获取来源 | 许可与发布边界 |
| --- | --- | --- |
| 铁路、车站及站台几何 | [Geofabrik](https://download.geofabrik.de/) 提供的 OpenStreetMap 中国、台湾及老挝 PBF，使用 osmium 过滤 | OpenStreetMap 数据按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)提供，保留 OSM 贡献者署名及许可证说明；公开衍生数据库须遵守 ODbL 的相同方式共享要求 |
| 台铁（TRA）及台湾高铁（THSR）时刻表、台铁车型 | [交通部 TDX 平台](https://tdx.transportdata.tw/)的 Rail v2 基础资料接口 | TDX 官方指南说明适用[政府資料開放授權條款－第 1 版](https://data.gov.tw/license)，需要显名声明，并按平台要求展示来源与标章；仍应保留具体数据集的提供单位、年份和版本 |
| CR 时刻表与开行日 | [China Railway GTFS](https://github.com/wensimehrp/chinese-railway-gtfs)，作者 wensimehrp（Jeremy Gao），GitHub Releases 发布包 | 项目声明采用 [CC BY 4.0](https://github.com/wensimehrp/chinese-railway-gtfs/blob/main/LICENSE)，保留作者、来源、许可证及本站筛选和跨日修正说明 |
| CR 时刻表、开行日、完整车次号、车型、配属、车站资料与临时参考轨迹 | RailGo 官方客户端使用的离线 SQLite 数据库下载接口 | **离线数据库的第三方转换、再分发及商业利用授权尚未确认。** 离线库适用独立的数据许可 |
| CR 时刻表、开行规则、交路车型和车站资料 | 路路通离线数据包 `an.db` | 数据包的再分发许可尚未确认 |
| 在线底图 | CARTO Basemaps，数据基于 OpenStreetMap | 按 [CARTO 底图条款](https://www.carto.com/legal/basemap-terms/)与[署名要求](https://carto.com/attribution/)使用自己的底图 API key，并保留 CARTO 与 OSM 署名；代码的 MIT 许可不授予瓦片再分发权 |
| 开发与 CI 演示数据 | `npm run sw:fixture` 生成的两站、一条线路和一趟车次 | 本项目合成数据，用于功能和离线流程验证，不代表真实车站或运营时刻 |

## OpenStreetMap

地图和数据说明应清楚保留 `© OpenStreetMap contributors`，链接到 [OSM 版权与许可页](https://www.openstreetmap.org/copyright)。分发数据时还应直接附上 ODbL 名称、链接和必要的许可声明。使用、修改或合并 OSM 数据后，对应数据库的许可义务不会因压缩、二进制编码或换了文件名而消失。

OSM 许可说明针对数据库；它不要求将独立编写的 OCRIM 程序改成 ODbL。对外发布者应按实际组合方式审查衍生数据库和其他来源资料的许可兼容性，并提供履行 ODbL 要求所需的数据获取方式。详见 [OSM 官方许可说明](https://www.openstreetmap.org/copyright)。

## TDX

本项目通过 TRA `GeneralTimetable`、TRA `TrainType` 与 THSR `GeneralTimetable` 接口取得基础资料，再规范站名和列车身份。对外提供 TR/THSR 数据或其衍生物时，应标示：数据介接「交通部TDX平臺」，保留平台标章，并按实际下载的数据集填写提供单位、年份、名称及版本；不能用程序的 MIT 声明替代数据显名声明。依据与标章下载见 [TDX 官方资料使用常见问题](https://motc-ptx.gitbook.io/tdx-xin-shou-zhi-yin/api-shi-yong-shuo-ming/zi-liao-shi-yong-chang-jian-wen-ti)。

在仓库根目录运行 `npm run download-TR -- --projectname=my-map --train-date=2026-11-12`，下载器会在项目目录分别缓存台铁时刻表（`TRA.tmp.json`）、台铁车型（`TRA-types.tmp.json`）与高铁时刻表（`THSR.tmp.json`）。有效缓存可复用。产物 `train_schedule_TR.json` 同时含 TR 和 THSR，CR 时刻表也就绪后才生成合并的 `trains-0.json`。

当前下载器直接请求基础接口，**没有接入 TDX 会员认证**。官方指南为未加入会员的访问设置每日 50 次取用限制，并说明程序介接应使用会员 API 认证。现有匿名请求可能返回认证或配额错误，不能保证新环境可用。缓存可减少重复请求；不要依赖重试或反复 `--refresh` 绕过限制。需要稳定程序介接时，应按 [TDX 官方示例](https://github.com/tdxmotc/SampleCode)接入认证，服务端凭据只在下载环境使用。平台规则和订阅额度以实际账户与官方最新说明为准。

## China Railway GTFS 与 RailGo

下载与校验流程见 [CR 数据获取](data-pipeline/cr-download.md)。China Railway GTFS 使用 RailGo-Parser 抓取数据后发布 GTFS；本项目读取其发布包，以 GTFS 日历决定车次与时刻。GTFS 数据采用项目声明的 CC BY 4.0，来源为 wensimehrp（Jeremy Gao）；本项目按日期筛选并修正可识别的跨午夜到达日期。

独立 RailGo 下载器使用官方客户端的版本查询和临时下载地址接口读取离线时刻表。

[RailGo 客户端的 MIT 许可证](https://github.com/RailGoApps/RailGo/blob/main/LICENSE)描述客户端代码；[在线 API 文档](https://api.railgo.dev/)中的声明也不能自动延伸到经其他接口取得的离线 SQLite 数据库。数据库需要适用于该资源和使用方式的明确许可，或由有权授权者单独确认。确认前保留本地缓存用于已获许可的用途，公开演示使用 fixture；也不要将包含未确认数据的 `build/web/`、离线缓存包或镜像作为发布附件。

## 数据质量和版本

来源日期见应用的数据版本提示及发布清单；数据库发布日期、抓取日期和车次开行日可能不同。TR 下载器读取的是通用时刻表，选择日期不会自动得到当日临时加开、停驶或票务状态。GTFS 的日期覆盖取决于所下载发布包的日历和开行日例外。路线由 OSM 预处理推算，动画位置和换乘结果不代表实时运营状态；出行请核对运营方公告。

公开部署应保留应用内“数据来源与许可”入口，以及底图显示的供应方署名。更换来源或修改数据时，同步更新来源说明、数据版本和第三方声明。
