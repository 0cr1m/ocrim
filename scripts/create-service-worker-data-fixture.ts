/** 为离线构建测试生成可被真实 core 和地图消费的最小数据集。 */
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const {
  prepareVersionedBrotli,
  prepareVersionedBrotliBytes,
  publishVersionedBrotliAssets,
  buildDataManifest,
  buildCompactPublishedOsmData,
  buildPackedPublishedTrainSchedule,
}: typeof import('../preprocess/pipeline/data-process-5.ts') = require('../preprocess/pipeline/data-process-5.ts');
const { createCoreFromOsmData, replaceTrainsAsync }: typeof import('../core/index.ts') = require('../core/index.ts');
const {
  encodeOsmHybrid,
  decodeOsmHybrid,
  encodeTrainRouteSegmentDictionary,
  encodeTrainServiceCalendar,
}: typeof import('../core/codecs.ts') = require('../core/codecs.ts');

const { resolveRepositoryPaths }: typeof import('../config/paths.mts') = require('../config/paths.mts');

/**
 * 功能：解析可选的隔离输出目录。
 * 输入：CLI 参数。输出：数据目录绝对路径，默认 local/published。
 * 副作用：无；未知、重复或空参数抛出错误。
 */
function readOutputDirectory(args: string[]): string {
  if (args.length === 0) return resolveRepositoryPaths().published;
  if (args.length !== 1 || !args[0]?.startsWith('--output-dir=') || !args[0].slice(13)) {
    throw new Error('用法: npm run sw:fixture -- --output-dir=<空数据目录>');
  }
  return path.resolve(args[0].slice(13));
}

/**
 * 功能：拒绝覆盖已有数据集。
 * 输入：数据目录。输出：无。
 * 副作用：读取目录；已有清单或压缩数据时抛出错误。
 */
function assertNoExistingData(directory: string): void {
  if (fs.existsSync(path.join(directory, 'data-manifest.json'))
    || fs.readdirSync(directory).some((file) => /\.(?:json|bin)\.br$/.test(file))) {
    throw new Error('拒绝覆盖已有的真实或合成离线数据');
  }
}

/**
 * 功能：构造一条十公里铁路、两个站点及一趟十分钟车次。
 * 输入：无。输出：正式发布格式的 OSM 与列车对象。
 * 副作用：无；线路使用正式的 0.1 米差分编码。
 */
function buildFixtureData() {
  const fixtureRundays = Array.from({ length: 16 }, (_, offset) => `202610${String(offset + 1).padStart(2, '0')}`);
  return {
    'OSM.json': {
      metadata: { fixture: true, dataFetchDate: '2026-10-01' },
      ways: [{
        tags: { name: '测试线', railway: 'rail', maxspeed: '160' },
        neighbour: [],
        oneway: 0,
        endpos: [[0, 0], [1, 180]],
        len: 10,
        ways: [{ nodes: [129580000, 48520000, 100000, 0], tag: 'N' }],
      }],
      stations: {
        'CR:甲站': {
          id: 'CR:甲站', name: '甲站', networkId: 'CR', cityName: '甲市',
          pos: [12958000, 4852000] as [number, number], nodes: [0], display: 0,
          display_all: 0, display_highspeed: 0, display_local: 0,
        },
        'CR:乙站': {
          id: 'CR:乙站', name: '乙站', networkId: 'CR', cityName: '乙市',
          pos: [12968000, 4852000] as [number, number], nodes: [1], display: 0,
          display_all: 0, display_highspeed: 0, display_local: 0,
        },
      },
    },
    'trains.json': {
      metadata: { fixture: true, dataFetchDate: '2026-10-01', trainScheduleDate: '2026-10-01' },
      'CR:G1': {
        id: 'CR:G1', name: 'G1', network: 'CR', type: 'CR400AF',
        rundays: fixtureRundays,
        stops: [
          { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00' },
          { station: '乙站', stationId: 'CR:乙站', arrive: '08:10', leave: '08:10' },
        ],
        route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
      },
      'CR:G2': {
        id: 'CR:G2', name: 'G2', network: 'CR', type: 'CR400BF',
        rundays: ['20261015'],
        stops: [
          { station: '乙站', stationId: 'CR:乙站', arrive: '09:00', leave: '09:00' },
          { station: '甲站', stationId: 'CR:甲站', arrive: '09:10', leave: '09:10' },
        ],
        route: { paths: [[[1, 2], [0, 1], [0, 2]]], dists: [10] },
      },
    },
  };
}

/**
 * 功能：生成完整且可初始化的合成离线数据集。
 * 输入：可选 --output-dir 参数。输出：无。
 * 副作用：通过正式编码和 core 校验后写齐资源并原子切换清单；拒绝覆盖已有数据。
 */
async function main(): Promise<void> {
  const directory = readOutputDirectory(process.argv.slice(2));
  fs.mkdirSync(directory, { recursive: true });
  assertNoExistingData(directory);
  const fixture = buildFixtureData();
  const osm = buildCompactPublishedOsmData(fixture['OSM.json']);
  const calendarTrains = encodeTrainServiceCalendar(fixture['trains.json'], { defaultDate: '2026-10-01' });
  const trains = encodeTrainRouteSegmentDictionary(buildPackedPublishedTrainSchedule(calendarTrains));
  const osmBytes = encodeOsmHybrid(osm);
  const core = createCoreFromOsmData(decodeOsmHybrid(osmBytes));
  await replaceTrainsAsync(core, trains as Parameters<typeof replaceTrainsAsync>[1]);
  await replaceTrainsAsync(core, trains as Parameters<typeof replaceTrainsAsync>[1], { date: '2026-10-02' });
  const osmAsset = prepareVersionedBrotliBytes('OSM.json', osmBytes, 'bin');
  const trainsAsset = prepareVersionedBrotli('trains.json', trains);
  publishVersionedBrotliAssets(directory, [osmAsset, trainsAsset], buildDataManifest(
    { ...osmAsset.asset, path: `data/${osmAsset.asset.path}` }, osm,
    { ...trainsAsset.asset, path: `data/${trainsAsset.asset.path}` }, trains,
  ));
  console.log(`Created usable Service Worker offline-data fixture in ${directory}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
