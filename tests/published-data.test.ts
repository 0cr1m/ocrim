/** 本地发布数据加载及供离线构建使用的合成数据。 */
import { decodeTrainRoute, encodeTrainRouteSegmentDictionary, prepareTrainRoutes, TRAIN_ROUTE_SEGMENT_ENCODING, TRAIN_ROUTE_PATH_ENCODING, OSM_WAY_DEFAULTS_ENCODING } from '../core/codecs.ts';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLocalBrotliFetch } from '../preprocess/lib/json-io.ts';

import { prepareVersionedBrotli, prepareVersionedBrotliBytes } from '../preprocess/pipeline/data-process-5.ts';

import { encodeOsmHybrid } from '../core/codecs.ts';

import { loadCoreFromPublished } from '../preprocess/lib/core-loader.ts';

import {
  getTrainByReference, getTrainPositions, createCoreFromOsmData, replaceTrainsAsync, findShortestPath,
} from '../core/index.ts';

import { spawnSync } from 'node:child_process';

import { brotliDecompressSync } from 'node:zlib';

import type { RawTrainScheduleMap } from '../core/normalize/trains.ts';

import { decodePublishedData } from '../core/codecs.ts';

// 本地发布数据
/** 构造可被正式 core 消费的双站线路与字典车次；无副作用，使用十公里整数差分几何。 */
function buildConsumableCoreFixture() {
  const osm = {
    ways: [{
      tags: { railway: 'rail', name: '测试线' }, neighbour: [], oneway: 0,
      endpos: [[0, 0], [1, 180]], len: 10,
      ways: [{ nodes: [129580000, 48520000, 100000, 0], tag: 'N' }],
    }],
    stations: {
      'CR:甲站': {
        id: 'CR:甲站', name: '甲站', networkId: 'CR', cityName: '甲市',
        pos: [12958000, 4852000], nodes: [0], display: 0,
      },
      'CR:乙站': {
        id: 'CR:乙站', name: '乙站', networkId: 'CR', cityName: '乙市',
        pos: [12968000, 4852000], nodes: [1], display: 0,
      },
    },
  };
  const trains = encodeTrainRouteSegmentDictionary({
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING },
    'CR:G1': {
      id: 'CR:G1', name: 'G1', network: 'CR', type: 'CR400AF',
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '08:10', leave: '08:10' },
      ],
      route: { paths: [[2, 0, 6]], dists: [10] },
    },
  });
  return { osm, trains };
}

/** 将测试对象写为混合 OSM 与 JSON 列车发布资源；只修改隔离目录，压缩失败直接抛错。 */
function writeLocalCoreFixture(directory: string, osm: unknown, trains: unknown): void {
  const dataDirectory = directory;
  fs.mkdirSync(dataDirectory, { recursive: true });
  const prepared = [
    prepareVersionedBrotliBytes('OSM.json', encodeOsmHybrid(osm), 'bin'),
    prepareVersionedBrotli('trains.json', trains),
  ];
  for (const { asset, compressedData } of prepared) {
    fs.writeFileSync(path.join(dataDirectory, asset.path), compressedData);
  }
  const assets = Object.fromEntries(prepared.map(({ assetName, asset }) => [assetName, {
    ...asset, path: `data/${asset.path}`,
  }]));
  fs.writeFileSync(path.join(dataDirectory, 'data-manifest.json'), JSON.stringify({ version: 1, assets }));
}

/** 构造混合发布数据；保留浮点字段与多个段落，用正式编码器恢复原始整数几何。 */
function buildHybridRailFixture() {
  return {
    metadata: { fixture: true, dataFetchDate: '2026-10-01' },
    ways: [{
      tags: { railway: 'rail', name: '测试线' },
      endpos: [[0, 0], [1, 180]], len: 10.123456789, osmWayIds: [42, 12],
      ways: [
        { nodes: [], tag: 'N' },
        { nodes: [129580000, 48520000, 100000, -10], tag: 'B' },
      ],
    }],
    stations: { 'CR:测试站': { name: '测试站', pos: [12958000.123, 4852000.456] } },
  };
}

/** 创建包含版本资源与旧文件的隔离发布目录；仅调用方负责删除临时目录。 */
function createLocalDataFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-local-data-'));
  const dataDirectory = directory;
  fs.mkdirSync(dataDirectory, { recursive: true });
  const { asset, compressedData } = prepareVersionedBrotli('OSM.json', { source: 'versioned' });
  fs.writeFileSync(path.join(dataDirectory, asset.path), compressedData);
  fs.writeFileSync(path.join(dataDirectory, 'OSM.json.br'), prepareVersionedBrotli('OSM.json', { source: 'legacy' }).compressedData);
  const entry = { ...asset, path: `data/${asset.path}` };
  return { directory, manifestPath: path.join(dataDirectory, 'data-manifest.json'), entry };
}

test('local data fetch uses canonical version resources and preserves missing-manifest fallback', async (t) => {
  const { directory, manifestPath, entry } = createLocalDataFixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.deepEqual(await buildLocalBrotliFetch(directory)('OSM.json'), { source: 'legacy' });
  for (const value of [entry, entry.path]) {
    fs.writeFileSync(manifestPath, JSON.stringify({ assets: { 'OSM.json': value } }));
    assert.deepEqual(await buildLocalBrotliFetch(directory)('OSM.json'), { source: 'versioned' });
  }
  fs.writeFileSync(manifestPath, JSON.stringify({ assets: { 'OSM.json': { metadata: {} } } }));
  assert.deepEqual(await buildLocalBrotliFetch(directory)('OSM.json'), { source: 'legacy' });
});

test('local data fetch restores mixed OSM publication while keeping JSON train and OSM compatibility', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-local-hybrid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dataDirectory = directory;
  fs.mkdirSync(dataDirectory, { recursive: true });
  const source = buildHybridRailFixture();
  const osm = prepareVersionedBrotliBytes('OSM.json', encodeOsmHybrid(source), 'bin');
  const trainSource = { metadata: { fixture: true }, 'CR:G1': { id: 'CR:G1' } };
  const trains = prepareVersionedBrotli('trains.json', trainSource);
  for (const { asset, compressedData } of [osm, trains]) {
    fs.writeFileSync(path.join(dataDirectory, asset.path), compressedData);
  }
  const assets = Object.fromEntries([osm, trains].map(({ assetName, asset }) => [assetName, {
    ...asset, path: `data/${asset.path}`,
  }]));
  const manifestPath = path.join(dataDirectory, 'data-manifest.json');
  t.mock.method(console, 'error', () => {});
  const binaryEntry = assets['OSM.json']!;
  for (const invalidPath of [
    '/' + binaryEntry.path, binaryEntry.path + '?v=1', binaryEntry.path + '#fragment',
  ]) {
    fs.writeFileSync(manifestPath, JSON.stringify({ assets: {
      'OSM.json': { ...binaryEntry, path: invalidPath },
    } }));
    await assert.rejects(buildLocalBrotliFetch(directory)('OSM.json'), /发布格式/);
  }
  fs.writeFileSync(manifestPath, JSON.stringify({ assets: {
    'trains.json': { ...binaryEntry, path: binaryEntry.path.replace('OSM.', 'trains.') },
  } }));
  await assert.rejects(buildLocalBrotliFetch(directory)('trains.json'), /发布格式/);
  fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, assets }));
  const fetchLocal = buildLocalBrotliFetch(directory);
  const restored = await fetchLocal('OSM.json');
  assert.deepEqual(restored, source);
  assert.equal(JSON.stringify(restored), JSON.stringify(source));
  assert.deepEqual(await fetchLocal('trains.json'), trainSource);

  const legacy = prepareVersionedBrotli('OSM.json', source);
  fs.writeFileSync(path.join(dataDirectory, legacy.asset.path), legacy.compressedData);
  fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, assets: {
    'OSM.json': { ...legacy.asset, path: `data/${legacy.asset.path}` },
  } }));
  assert.deepEqual(await buildLocalBrotliFetch(directory)('OSM.json'), source);
});

test('local binary OSM fetch rejects corrupt or mismatched payloads instead of guessing JSON', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-local-bad-hybrid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const dataDirectory = directory;
  fs.mkdirSync(dataDirectory, { recursive: true });
  const valid = encodeOsmHybrid(buildHybridRailFixture());
  const badMagic = valid.slice();
  badMagic[0] = 0;
  for (const bytes of [badMagic, valid.subarray(0, 12), new TextEncoder().encode('{"ways":[],"stations":{}}')]) {
    const { asset, compressedData } = prepareVersionedBrotliBytes('OSM.json', bytes, 'bin');
    fs.writeFileSync(path.join(dataDirectory, asset.path), compressedData);
    fs.writeFileSync(path.join(dataDirectory, 'data-manifest.json'), JSON.stringify({ assets: {
      'OSM.json': { ...asset, path: `data/${asset.path}` },
    } }));
    await assert.rejects(buildLocalBrotliFetch(directory)('OSM.json'));
  }
});

test('published core loader consumes mixed OSM and train dictionary through the full local boundary', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-local-dictionary-core-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { osm, trains } = buildConsumableCoreFixture();
  writeLocalCoreFixture(directory, osm, trains);
  const core = await loadCoreFromPublished({ baseDir: directory });
  assert.equal(core.rail.stationsById.size, 2);
  assert.equal(core.rail.waysMap.size, 1);
  assert.equal('route' in core, false);
  assert.equal(core.trains?.trainsMap.size, 1);
  const train = getTrainByReference(core, 'CR:G1');
  assert.ok(train);
  assert.deepEqual(train.route?.paths, [[[0, 2], [0, 0], [1, 2]]]);
  assert.deepEqual(train.route?.dists, [10]);
  assert.equal(train.stops[1]?.arrive, 490);
  const positions = getTrainPositions(core, 'CR:G1', 485);
  assert.equal(positions.length, 1);
  assert.equal(positions[0]?.x, 12963000);
  assert.equal(positions[0]?.y, 4852000);
});

test('published core loader rejects undeclared or malformed dictionary tables and other array records', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-local-bad-dictionary-core-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { osm, trains } = buildConsumableCoreFixture();
  const invalidCases = [
    {
      data: { ...trains, metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING } },
      message: /必须声明 routeSegmentEncoding/,
    },
    { data: { ...trains, routeSegments: [[]] }, message: /必须是 \[packed 路径, 距离\]/ },
    { data: { ...trains, routeSegments: [[[2, 0, 6], -1]] }, message: /非负有限数值/ },
    { data: { ...trains, routeSegments: {} }, message: /train schedule object/ },
    { data: { ...trains, unexpected: [] }, message: /train schedule object/ },
  ];
  for (const { data, message } of invalidCases) {
    writeLocalCoreFixture(directory, osm, data);
    await assert.rejects(loadCoreFromPublished({ baseDir: directory }), message);
  }
});

test('local data fetch rejects invalid manifest paths, logical names and hashes before reading data', async (t) => {
  const { directory, manifestPath, entry } = createLocalDataFixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const fetchLocal = buildLocalBrotliFetch(directory);
  // 路径格式在共享契约测试中穷举；本地加载器只检查代表性的接入失败与恢复。
  for (const invalidPath of [
    'data/../' + entry.path, entry.path.replace('data/', 'data%2f'), 'https://ocrim.invalid/' + entry.path,
  ]) {
    fs.writeFileSync(manifestPath, JSON.stringify({ assets: { 'OSM.json': { ...entry, path: invalidPath } } }));
    await assert.rejects(fetchLocal('OSM.json'), /OSM\.json.*发布格式|发布格式.*OSM\.json/);
  }
  fs.writeFileSync(manifestPath, JSON.stringify({ assets: { 'trains.json': entry } }));
  await assert.rejects(fetchLocal('trains.json'), /发布格式.*trains\.json/);
  fs.writeFileSync(manifestPath, JSON.stringify({ assets: { 'OSM.json': { ...entry, hash: '000000000000' } } }));
  await assert.rejects(fetchLocal('OSM.json'), /发布格式.*OSM\.json/);
  fs.writeFileSync(manifestPath, JSON.stringify({ assets: { 'OSM.json': entry } }));
  assert.deepEqual(await fetchLocal('OSM.json'), { source: 'versioned' });
});

test('local data fetch reports a malformed manifest instead of silently reading legacy data', async (t) => {
  const { directory, manifestPath } = createLocalDataFixture();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const fetchLocal = buildLocalBrotliFetch(directory);
  for (const value of [{ assets: [] }, {}, null]) {
    fs.writeFileSync(manifestPath, JSON.stringify(value));
    await assert.rejects(fetchLocal('OSM.json'), /data-manifest\.json.*assets/);
  }
  fs.writeFileSync(manifestPath, '{broken JSON');
  await assert.rejects(fetchLocal('OSM.json'), SyntaxError);
});

// 离线合成数据
/** 读取生成的合成发布资源；测试数据格式由其真实 core 消费者验证。 */
function readAsset(directory: string, logicalName: string): unknown {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'data-manifest.json'), 'utf8'));
  const name = path.basename(manifest.assets[logicalName].path);
  return decodePublishedData(brotliDecompressSync(fs.readFileSync(path.join(directory, name))), name);
}

/** 用对象 guard 收窄列车表，具体记录合法性由 replaceTrainsAsync 检查。 */
function isScheduleMap(value: unknown): value is RawTrainScheduleMap {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 验证发布数据根节点，具体铁路格式仍由 core 校验。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

test('offline fixture initializes rail, route and trains and refuses overwriting a dataset', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-sw-fixture-'));
  try {
    const args = ['--import=tsx', 'scripts/create-service-worker-data-fixture.ts', `--output-dir=${directory}`];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const rawRail = readAsset(directory, 'OSM.json');
    assert.ok(isRecord(rawRail));
    const railBefore = structuredClone(rawRail);
    assert.ok(isRecord(rawRail.metadata));
    assert.equal(rawRail.metadata.wayDefaultsEncoding, OSM_WAY_DEFAULTS_ENCODING);
    assert.ok(Array.isArray(rawRail.ways));
    assert.ok(isRecord(rawRail.ways[0]));
    assert.equal(Object.hasOwn(rawRail.ways[0], 'neighbour'), false);
    assert.equal(Object.hasOwn(rawRail.ways[0], 'oneway'), false);
    const core = createCoreFromOsmData(rawRail);
    assert.deepEqual(core.rail.data.ways[0]?.neighbour, []);
    assert.equal(core.rail.data.ways[0]?.oneway, 0);
    assert.equal(core.rail.data.ways[0]?.tags.name, '测试线');
    assert.deepEqual(rawRail, railBefore);
    const trains = readAsset(directory, 'trains.json');
    assert.ok(isScheduleMap(trains));
    assert.deepEqual(trains['CR:G1']?.route?.paths, [0]);
    const metadata = (trains as Record<string, unknown>).metadata;
    assert.ok(isRecord(metadata));
    assert.equal(metadata.routePathEncoding, TRAIN_ROUTE_PATH_ENCODING);
    assert.equal(metadata.routeSegmentEncoding, TRAIN_ROUTE_SEGMENT_ENCODING);
    assert.deepEqual(decodeTrainRoute(trains['CR:G1']?.route, prepareTrainRoutes(trains)).paths, [[[0, 2], [0, 0], [1, 2]]]);
    await replaceTrainsAsync(core, trains);
    assert.equal(core.rail.stationsById.size, 2);
    assert.deepEqual(findShortestPath(core, [[0], [1]], false)?.paths, [[[0, 2], [0, 0], [1, 2]]]);
    assert.equal(getTrainByReference(core, 'CR:G1')?.stops[1]?.arrive, 490);
    assert.equal(getTrainByReference(core, 'CR:G1')?.route?.dists[0], 10);
    assert.deepEqual(getTrainByReference(core, 'CR:G1')?.route?.paths, [[[0, 2], [0, 0], [1, 2]]]);
    assert.deepEqual(trains['CR:G1']?.route?.paths, [0], 'normalization must preserve the encoded publication');

    const original = fs.readFileSync(path.join(directory, 'data-manifest.json'), 'utf8');
    const manifest = JSON.parse(original);
    assert.equal(manifest.version, 1);
    assert.deepEqual(manifest.assets['OSM.json'].metadata, rawRail.metadata);
    assert.deepEqual(manifest.assets['trains.json'].metadata, metadata);
    const overwrite = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.notEqual(overwrite.status, 0);
    assert.match(overwrite.stderr, /拒绝覆盖/);
    assert.equal(fs.readFileSync(path.join(directory, 'data-manifest.json'), 'utf8'), original);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
