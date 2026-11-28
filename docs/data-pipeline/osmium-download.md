# OSM 下载与 osmium 环境

`npm run download-OSM`（别名 `download-OSM:osmium`）下载 Geofabrik 的中国、台湾、老挝 PBF，再通过外部 `osmium` 命令过滤并生成 `data-process-0.json`。**`npm ci` 不会安装 osmium-tool，也不会下载真实 OSM 数据。** 只做界面开发或 CI 验证时使用 `npm run sw:fixture`，无需安装此工具。

## 安装与检查

macOS 使用 [Homebrew 的 osmium-tool 包](https://formulae.brew.sh/formula/osmium-tool)：

```sh
brew install osmium-tool
osmium --version
```

Debian / Ubuntu 使用系统包：

```sh
sudo apt-get install osmium-tool
osmium --version
```

其他平台可按 [osmium 官方安装说明](https://osmcode.org/osmium-tool/index.html)选择发行包、Conda-forge 或源码构建。需要的是提供 `osmium` 命令的 **osmium-tool**，不是名称相近的旧版库。上游工具有自己的 GPL 许可；本项目通过子进程调用，不随 npm 安装包提供其二进制。

下载器默认从 `PATH` 查找 `osmium`。需要指定安装位置时，在运行下载命令的终端设置 `OSMIUM_BIN`：

```sh
OSMIUM_BIN=/absolute/path/to/osmium npm run download-OSM -- --projectname=my-map
```

PowerShell 对应写法：

```powershell
$env:OSMIUM_BIN = 'C:\tools\osmium.exe'
npm run download-OSM -- --projectname=my-map
```

预处理工具不读取 Vite 的 `local/env/.env.local`；终端环境变量需要单独设置。下载参数及其组合见下文；参数错误时命令会给出完整用法。

默认下载请求仅使用项目名和版本作为 `User-Agent`。如需提供联系信息，可在下载环境中设置 `OSM_DOWNLOAD_CONTACT`；该邮箱会作为请求头的一部分发送给 Geofabrik。

## 下载、缓存与重建

```sh
npm run download-OSM -- --projectname=my-map
npm run download-OSM -- --projectname=my-map --skip-download
npm run download-OSM -- --projectname=my-map --skip-download --force
```

- 普通运行复用现有完整缓存，补齐缺少或损坏的文件。
- `--skip-download` 要求已有有效的本地 PBF；缺失或损坏即报错，不会联网下载。已有完整输出仍可直接复用。
- `--force` 重新生成过滤 PBF、OPL、区域 JSON 和 `data-process-0.json`，但不会主动更新原始 PBF。与 `--skip-download` 配合可从已有来源重建。
- `--refresh` 先删除该项目的 OSM 下载和中间结果，再重新下载；失败时没有本地备份。该选项不能与 `--skip-download` 同用。

默认原始 PBF 放在 `local/projects/<projectname>/osmium/pbf/`，同级的 `filtered/`、`opl/`、`areas/` 分别保存过滤结果、文本与区域 JSON。通过 `OSM_PBF_DIR` 可以指定已有 PBF 的目录，所需文件名为 `china-latest.osm.pbf`、`taiwan-latest.osm.pbf`、`laos-latest.osm.pbf`。外部目录不属于项目时，下载器会拒绝用 `--refresh` 删除它。

统一流水线使用 `--download-osm=osmium`，其 `--osmium-skip-download`、`--osmium-force` 对应独立入口的两个同名短参数；例如：

```sh
npm run preprocess -- --projectname=my-map --download-osm=osmium --osmium-skip-download --download-only
```

## 资源与运行范围

原始 PBF 包含整个区域的 OSM 要素，远大于最终铁路发布包。运行期间会同时保留原始 PBF、过滤 PBF、文本 OPL、区域 JSON 及六阶段中间文件；磁盘预算应按这些文件合计估算，不能按最终 `.br` 大小估算。下载前查看 [Geofabrik 区域文件大小](https://download.geofabrik.de/asia.html)，并预留数倍于原始下载总量的空间供转换和临时文件使用。

过滤、JSON 转换和车次寻路的内存与 CPU 开销随数据规模变化。本项目没有规定可保证完整全国流水线成功的最低内存或完成时间；需要按机器观察峰值、可用磁盘和日志。OSM 来源已备齐时可复用缓存，不必为前端修改重新下载。Brotli 默认 quality 11 较慢，本地迭代可用 `npm run preprocess:br9 -- --projectname=my-map`。

公开发布数据前阅读[数据来源与许可](../data-sources.md)，保留 OSM 署名和 ODbL 说明。
