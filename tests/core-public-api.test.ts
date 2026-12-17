/** 核心公共边界：所有权、生命周期和离开本仓库后的运行/类型契约。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import * as publicCore from '../core/index.ts';
import * as publicRouting from '../core/routing.ts';
import * as publicRules from '../core/rules.ts';
import * as publicCodecs from '../core/codecs.ts';
import * as publicAnalysis from '../core/analysis.ts';
import {
  createCoreFromOsmData, createCoreFromOsmBytes, replaceTrainsAsync, getTrainByReference, getTrainPositions,
  queryTrainsByStation, findShortestPath, transferCalculate,
} from '../core/index.ts';
import { prepareRoute, findShortestPathOnRoute, createRouteValidator } from '../core/routing.ts';
import { buildCore } from '../scripts/build-core.mts';

/** 直接用 Node 执行 npm CLI，避免 Windows 下 execFile 无法运行 npm.cmd。 */
function resolveNpmCli(): string {
  const executableDirectory = path.dirname(process.execPath);
  const candidates = [
    process.env.npm_execpath,
    path.join(executableDirectory, 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(executableDirectory, '../lib/node_modules/npm/bin/npm-cli.js'),
  ];
  const npmCli = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!npmCli) throw new Error('Cannot find npm CLI; run this test with npm run test:run.');
  return npmCli;
}

/** 两站一线输入，每次生成独立普通数据，路径包括站点锚点。 */
function fixture() {
  return {
    osm: {
      ways: [{ tags: { name: '测试线', railway: 'rail' }, len: 1, endpos: [[0, 0], [1, 180]],
        ways: [{ tag: 'N', nodes: [0, 0, 10000, 0] }] }],
      stations: {
        'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [0] },
        'CR:乙': { id: 'CR:乙', name: '乙', pos: [1000, 0], nodes: [1] },
      },
    },
    trains: { 'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR',
      stops: [{ stationId: 'CR:甲', station: '甲', arrive: 0, leave: 0 },
        { stationId: 'CR:乙', station: '乙', arrive: 10, leave: 10 }],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]] as Array<Array<[number, number]>>, dists: [1] },
    } },
  };
}

const filter = { CR: { active: true }, G: { active: true }, DC: { active: true } };

test('RailGo numbers preserve primary identity, readonly ownership and unique or ambiguous alias lookup', async () => {
  const { osm, trains } = fixture();
  const core = createCoreFromOsmData(osm);
  const input = { ...trains, 'CR:G1': { ...trains['CR:G1'], numberFull: ['G1', 'G4'] } };
  await replaceTrainsAsync(core, input);
  const train = getTrainByReference(core, 'G4')!;
  assert.equal(train.id, 'CR:G1');assert.equal(train.name, 'G1');
  assert.strictEqual(getTrainByReference(core, 'G1/G4'), train);
  assert.equal(publicRules.getTrainDisplayName(train.name, train.numberFull), 'G1/G4');
  assert.equal(queryTrainsByStation(core, [['CR:甲']])[0]!.trainName, 'G1/G4');
  assert.ok(Object.isFrozen(train.numberFull));
  input['CR:G1'].numberFull[1] = 'G9';assert.deepEqual(train.numberFull, ['G1', 'G4']);
  await replaceTrainsAsync(core, { ...input, 'CR:G1': { ...input['CR:G1'], numberFull: ['G1', 'G4'] },
    'CR:G2': { ...trains['CR:G1'], id: 'CR:G2', name: 'G2', numberFull: ['G2', 'G4'] } });
  assert.equal(getTrainByReference(core, 'G4'), null);
  assert.deepEqual(core.trains!.trainIdsByName.get('G4'), ['CR:G1', 'CR:G2']);
  await assert.rejects(replaceTrainsAsync(core, { 'CR:G1': { ...trains['CR:G1'], numberFull: [] } }), /numberFull/);
  assert.ok(getTrainByReference(core, 'CR:G2'), '无效替换不能清除已发布时刻表');
});

test('OSM byte factory owns decoded binary and legacy JSON without retaining input buffers', () => {
  const { osm } = fixture();
  const expected = createCoreFromOsmData(osm);
  for (const [bytes, assetPath] of [
    [new Uint8Array(Buffer.from(JSON.stringify(osm))), 'OSM.json.br'],
    [publicCodecs.encodeOsmHybrid(osm), 'OSM.bin.br'],
  ] as const) {
    const original = bytes.slice();
    const actual = createCoreFromOsmBytes(bytes, assetPath);
    const second = createCoreFromOsmBytes(bytes, assetPath);
    assert.deepEqual(bytes, original);
    assert.deepEqual(actual.rail.data, expected.rail.data);
    assert.deepEqual(actual.rail.nodesArray, expected.rail.nodesArray);
    assert.deepEqual([...actual.rail.stationsById], [...expected.rail.stationsById]);
    assert.deepEqual(findShortestPath(actual, [[0], [1]], false), findShortestPath(expected, [[0], [1]], false));
    assert.notStrictEqual(actual.rail.data, second.rail.data);
    bytes.fill(0);
    assert.deepEqual(actual.rail.data, expected.rail.data);
    assert.equal(Reflect.set(actual.rail.data.ways[0]!.ways[0]!.nodes[0]!, '0', 999), false);
    assert.equal('set' in actual.rail.waysMap, false);
  }
  assert.throws(() => createCoreFromOsmBytes(new Uint8Array([1, 2, 3]), 'OSM.bin.br'));
  assert.throws(() => createCoreFromOsmBytes(new Uint8Array(Buffer.from('null')), 'OSM.json.br'), /OSM/);
});

test('core owns inputs and exposes immutable records and indexes with no cache access', async () => {
  const { osm, trains } = fixture();
  const before = JSON.stringify({ osm, trains });
  const core = createCoreFromOsmData(osm);
  const view = await replaceTrainsAsync(core, trains);
  assert.equal(JSON.stringify({ osm, trains }), before);
  osm.stations['CR:甲'].name = '已修改';
  osm.ways[0]!.ways[0]!.nodes[0] = 123;
  trains['CR:G1'].stops[1]!.leave = 999;
  assert.equal(core.rail.stationsById.get('CR:甲')?.name, '甲');
  assert.equal(core.rail.waysMap.get(0)?.ways[0]?.nodes[0]?.[0], 0);
  assert.equal(getTrainByReference(core, 'G1')?.stops[1]?.leave, 10);
  assert.deepEqual(Object.keys(core), ['rail', 'trains']);
  assert.equal('route' in core, false);
  assert.equal('caches' in core, false);
  assert.equal('set' in view.trainsMap, false);
  assert.equal('clear' in core.rail.stationsById, false);
  assert.equal(Reflect.set(core, 'trains', null), false);
  assert.equal(Reflect.set(view.trainsMap.get('CR:G1')!, 'name', '改写'), false);
  assert.equal(Reflect.set(core.rail.nodesArray[0]!, '0', 456), false);
  assert.throws(() => (view.trainIdsByName.get('G1') as unknown as string[]).push('伪造'));
  view.trainsMap.forEach((train, id, source) => {
    assert.strictEqual(source, view.trainsMap);
    assert.strictEqual(source.get(id), train);
    assert.ok(Object.isFrozen(train.stops));
  });
});

test('ownership survives geometry conversion, shared extensions, cycles and floating arrays', () => {
  const { osm } = fixture();
  const shared = { values: [0.1, -0, NaN, Infinity] };
  const cycle: { self?: unknown } = {};
  cycle.self = cycle;
  const sparse = new Array<number>(3);
  sparse[0] = 0.25;
  sparse[2] = 0.75;
  const metadata = { first: shared, second: shared, cycle, sparse, originalNodes: osm.ways[0]!.ways[0]!.nodes };
  const extra = { nested: { value: 5 } };
  const input = { ...osm, metadata, ways: osm.ways.map((way) => ({
    ...way, extra, tags: { ...way.tags, extra },
    ways: way.ways.map((segment) => ({ ...segment, extra })),
  })) };
  const core = createCoreFromOsmData(input);
  const ownedMetadata = (core.rail.data as typeof core.rail.data & { metadata: typeof metadata }).metadata;
  const way = core.rail.waysMap.get(0)!;
  assert.strictEqual(ownedMetadata.first, ownedMetadata.second);
  assert.strictEqual(ownedMetadata.cycle.self, ownedMetadata.cycle);
  assert.equal(Object.hasOwn(ownedMetadata.sparse, 1), false);
  assert.ok(Object.is(ownedMetadata.first.values[1], -0));
  assert.ok(Number.isNaN(ownedMetadata.first.values[2]));
  assert.equal(ownedMetadata.first.values[3], Infinity);
  assert.equal(Object.isFrozen(metadata), false);
  assert.equal(Object.isFrozen(extra.nested), false);
  assert.equal(Object.isFrozen(metadata.originalNodes), false);
  shared.values[0] = 99;
  extra.nested.value = 99;
  metadata.originalNodes[0] = 99;
  assert.equal(ownedMetadata.first.values[0], 0.1);
  assert.equal(ownedMetadata.originalNodes[0], 0);
  assert.equal((way as typeof way & { extra: typeof extra }).extra.nested.value, 5);
  assert.equal((way.tags.extra as unknown as typeof extra).nested.value, 5);
  assert.equal((way.ways[0]! as typeof way.ways[number] & { extra: typeof extra }).extra.nested.value, 5);
  assert.equal(Reflect.set(ownedMetadata.first.values, '0', 42), false);
  assert.equal(Reflect.set(way.ways[0]!.nodes[0]!, '0', 42), false);
});

test('geometry ownership keeps legacy pairs and rejects functions or nonplain segment data', () => {
  const { osm } = fixture();
  const legacy = { ...osm, ways: osm.ways.map((way) => ({ ...way,
    ways: [{ tag: 'N', nodes: [[0, 0], [1000, 0]] }],
  })) };
  const core = createCoreFromOsmData(legacy);
  legacy.ways[0]!.ways[0]!.nodes[1]![0] = 9999;
  assert.equal(core.rail.nodesArray[1]?.[0], 1000);
  for (const nodes of [[() => 0, 0, 10000, 0], [0, 0, 10000, 0, () => 0], [[0, 0, () => 0], [1000, 0]], [new Date(), 0, 10000, 0]]) {
    assert.throws(() => createCoreFromOsmData({ ...osm, ways: osm.ways.map((way) => ({ ...way, ways: [{ tag: 'N', nodes }] })) }), TypeError);
  }
  class Segment { tag = 'N'; nodes = [0, 0, 10000, 0]; }
  assert.throws(() => createCoreFromOsmData({ ...osm, ways: osm.ways.map((way) => ({ ...way, ways: [new Segment()] })) }), TypeError);
});

test('a failing freeze during replacement keeps the previous timetable and caller data mutable', async () => {
  const { osm, trains } = fixture();
  const core = createCoreFromOsmData(osm);
  const previous = await replaceTrainsAsync(core, trains);
  const next = { 'CR:G1': { ...fixture().trains['CR:G1'], extra: new Map([['value', 1]]) } };
  await assert.rejects(replaceTrainsAsync(core, next), /read-only map view/);
  assert.strictEqual(core.trains, previous);
  assert.equal(Object.isFrozen(next['CR:G1']), false);
  assert.equal(Object.isFrozen(next['CR:G1'].stops), false);
  assert.equal(getTrainByReference(core, 'G1')?.stops[1]?.arrive, 10);
});

test('schedule replacement preserves old snapshots, refreshes cached positions and fails atomically', async () => {
  const { osm, trains } = fixture();
  const core = createCoreFromOsmData(osm);
  const old = await replaceTrainsAsync(core, trains);
  const clearReason = new Error('cancelled before clearing');
  await assert.rejects(replaceTrainsAsync(core, null, { checkCancelled: () => { throw clearReason; } }),
    error => error === clearReason);
  assert.strictEqual(core.trains, old);
  const before = getTrainPositions(core, 'CR:G1', 5);
  assert.equal(before.length, 1);
  const replacement = fixture().trains;
  replacement['CR:G1'].stops[1]!.arrive = 20;
  replacement['CR:G1'].stops[1]!.leave = 20;
  const next = await replaceTrainsAsync(core, replacement);
  assert.notStrictEqual(next, old);
  assert.equal(old.trainsMap.get('CR:G1')?.stops[1]?.arrive, 10);
  assert.equal(next.trainsMap.get('CR:G1')?.stops[1]?.arrive, 20);
  assert.notEqual(getTrainPositions(core, 'CR:G1', 5)[0]?.x, before[0]?.x);
  await assert.rejects(replaceTrainsAsync(core, { 'CR:G1': { ...trains['CR:G1'], stops: trains['CR:G1'].stops.map((stop) => ({ ...stop, arrive: 'invalid' })) } }));
  assert.strictEqual(core.trains, next);
  assert.equal(await replaceTrainsAsync(core, null), null);
  assert.equal(core.trains, null);
  assert.equal(getTrainByReference(core, 'G1'), null);
  assert.deepEqual(getTrainPositions(core, 'G1', 5), []);
  assert.equal(next.trainsMap.size, 1);
});

test('public entry keeps only used domain operations', () => {
  assert.deepEqual(Object.keys(publicCore).sort(), [
    'createCoreFromOsmData', 'createCoreFromOsmBytes', 'replaceTrainsAsync', 'getTrainByReference', 'getTrainPositions',
    'queryTrainsByStation', 'queryTrainsByWayPoint', 'findShortestPath', 'transferCalculate',
    'getStationFirstVisitTime', 'getStationLastVisitTime', 'minimalTransferTime', 'minimalTransferTimeAsync',
  ].sort());
});

test('worker snapshots preserve ownership and route results', async () => {
  const { osm, trains } = fixture();
  const first = createCoreFromOsmData(osm);
  const second = createCoreFromOsmData(osm);
  await replaceTrainsAsync(first, trains);
  assert.equal(second.trains, null);
  assert.deepEqual(queryTrainsByStation(first, [['CR:甲'], ['CR:乙']]).map((item) => item.trainId), ['CR:G1']);
  const result = findShortestPath(first, [[0], [1]], true);
  assert.ok(result);
  assert.deepEqual(result.paths, [[[0, 2], [0, 0], [1, 2]]]);
  const prepared = prepareRoute(first);
  assert.deepEqual(findShortestPathOnRoute(structuredClone(prepared), [[0], [1]], true), result);
  assert.deepEqual([...prepared.rail.waysMap], [[0, { len: 1 }]]);
  assert.equal(Reflect.set(prepared.rail.nodesArray[0]!, '0', 9000), true);
  (prepared.route.adjacencyList as Map<number, unknown>).clear();
  assert.equal(first.rail.nodesArray[0]?.[0], 0);
  assert.deepEqual(findShortestPath(first, [[0], [1]], true), result);
  const validate = createRouteValidator(first);
  assert.equal(validate([[0], [1]], true), null);
  assert.equal(validate([[0], [99]], true), 0);
  assert.deepEqual(findShortestPath(second, [[0], [1]], true), result);
});

test('transfer queries use the current instance timetable and validate named options', async () => {
  const { osm, trains } = fixture();
  const core = createCoreFromOsmData(osm);
  await replaceTrainsAsync(core, trains);
  const request = { filter, fromStationIds: 'CR:甲', toStationIds: 'CR:乙', startTimeMinutes: 0 };
  const results = transferCalculate(core, request);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.trains[0]?.trainId, 'CR:G1');
  assert.ok(Object.isFrozen(results));
  assert.equal('previewColors' in results[0]!, false);
  assert.equal(Object.isFrozen(request), false);
  const replacement = fixture().trains;
  replacement['CR:G1'].stops[1]!.arrive = 20;
  replacement['CR:G1'].stops[1]!.leave = 20;
  await replaceTrainsAsync(core, replacement);
  assert.equal(transferCalculate(core, request)[0]?.trains[0]?.arrive, 20);
  assert.equal(results[0]?.trains[0]?.arrive, 10);
  await replaceTrainsAsync(core, null);
  assert.deepEqual(transferCalculate(core, request), []);
  for (const invalid of [{ routeIdMode: 'invalid' as 'none' }, { startTimeMinutes: NaN }, { minimumTransferMinutes: -1 }, { searchWidth: 0 }, { crossStationSpeedKmh: 0 }]) {
    assert.throws(() => transferCalculate(core, { ...request, ...invalid }), RangeError);
  }
});

test('disabling cross-station transfers preserves direct and same-station journeys and does not affect later queries', async () => {
  const core = createCoreFromOsmData({ ways: [], stations: {
    A: { id: 'A', name: '始发', cityName: '甲市', pos: [0, 0], nodes: [] },
    B1: { id: 'B1', name: '乙北', cityName: '乙市', pos: [1000, 0], nodes: [] },
    B2: { id: 'B2', name: '乙南', cityName: '乙市', pos: [2000, 0], nodes: [] },
    C: { id: 'C', name: '终到', cityName: '丙市', pos: [3000, 0], nodes: [] },
  } });
  const train = (name: string, from: string, to: string, leave: number, arrive: number) => ({
    id: `CR:${name}`, name, network: 'CR',
    stops: [{ stationId: from, station: from, arrive: leave, leave },
      { stationId: to, station: to, arrive, leave: arrive }],
    route: { paths: [], dists: [1] },
  });
  await replaceTrainsAsync(core, {
    'CR:G1': train('G1', 'A', 'B1', 480, 540),
    'CR:G2': train('G2', 'B2', 'C', 570, 630),
    'CR:G3': train('G3', 'B1', 'C', 600, 660),
    'CR:G4': train('G4', 'A', 'C', 720, 780),
  });
  const request = { filter: {}, fromStationIds: 'A', toStationIds: 'C', startTimeMinutes: 470,
    searchWidth: 3, routeIdMode: 'none' as const };
  const enabled = transferCalculate(core, request);
  assert.deepEqual(enabled[0]?.trains.map(leg => leg.trainId), ['CR:G1', 'CR:G2']);
  assert.equal(enabled[0]?.crossStationTransfers?.length, 1);
  const disabled = transferCalculate(core, { ...request, allowCrossStationTransfers: false });
  assert.ok(disabled.length > 0);
  assert.ok(disabled.every(item => !item.crossStationTransfers?.length));
  assert.deepEqual(disabled[0]?.trains.map(leg => leg.trainId), ['CR:G1', 'CR:G3']);
  assert.ok(disabled.some(item => item.trains.length === 1 && item.trains[0]?.trainId === 'CR:G4'));
  assert.deepEqual(transferCalculate(core, { ...request, allowCrossStationTransfers: true }), enabled);
  const sameCity = { ...request, fromStationIds: 'B1', toStationIds: 'B2' };
  assert.ok(transferCalculate(core, sameCity).some(item => item.crossStationTransfers?.length));
  assert.deepEqual(transferCalculate(core, { ...sameCity, allowCrossStationTransfers: false }), []);
});

test('built core entries run and typecheck in an external project without framework, DOM or Node types', async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'ocrim-independent-core-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const output = path.join(temporary, 'build');
  await buildCore(output);
  const metadata = JSON.parse(await fs.readFile(path.join(output, 'package.json'), 'utf8')) as { exports: Record<string, unknown>; license: string };
  assert.deepEqual(Object.keys(metadata.exports).sort(), ['.', './analysis', './codecs', './routing', './rules']);
  assert.equal(metadata.license, 'MIT');
  const project = path.join(temporary, 'consumer');
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(project, 'package.json'), '{"type":"module"}');
  const cache = path.join(temporary, 'npm-cache');
  const npmCli = resolveNpmCli();
  const packed = JSON.parse(execFileSync(process.execPath, [npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', temporary, '--cache', cache],
    { cwd: output, stdio: 'pipe' }).toString()) as Array<{ filename: string }>;
  await fs.rm(output, { recursive: true });
  execFileSync(process.execPath, [npmCli, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', cache,
    path.join(temporary, packed[0]!.filename)], { cwd: project, stdio: 'pipe' });
  const installedCore = path.join(project, 'node_modules/@ocrim/core');
  assert.equal(await fs.readFile(path.join(installedCore, 'LICENSE'), 'utf8'),
    await fs.readFile(new URL('../LICENSE', import.meta.url), 'utf8'));
  assert.match(await fs.readFile(path.join(installedCore, 'THIRD_PARTY_NOTICES.txt'), 'utf8'), /fastpriorityqueue[\s\S]+Apache License/);
  await fs.writeFile(path.join(project, 'consumer.mjs'), `
    import { createCoreFromOsmData, createCoreFromOsmBytes, replaceTrainsAsync, getTrainPositions, findShortestPath, transferCalculate,
      getStationFirstVisitTime, getStationLastVisitTime, minimalTransferTime, minimalTransferTimeAsync } from '@ocrim/core';
    import { prepareRoute, findShortestPathOnRoute, createRouteValidator } from '@ocrim/core/routing';
    import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, createStationId } from '@ocrim/core/rules';
    import { analyzeRailwayTopology, buildRailNodeConnectionIndex, findRailWayIdsByName, analyzeStationTrainDirections, analyzeStationTrainMovements, collectTrainArrivalRangeStationIds, collectTrainArrivalRangeWayIds, calculateTrainScheduleStats, analyzeTrainStatistics } from '@ocrim/core/analysis';
    import { TRAIN_ROUTE_PATH_ENCODING, TRAIN_ROUTE_SEGMENT_ENCODING, prepareTrainRoutes, decodeTrainRoute, collectTrainRouteDirections, encodeOsmHybrid, decodeOsmHybrid, decodePublishedData, isVersionedDataAssetPath } from '@ocrim/core/codecs';
    if (createStationId('TR', '臺北') !== 'TR:臺北') throw Error('identity');
    if (classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE).level !== 'DC') throw Error('classification');
    if (classifyTrainService('T1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, '2026-11-24').level !== 'PS') throw Error('dated classification pre');
    if (classifyTrainService('T1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, '2026-12-28').level !== 'DC') throw Error('dated classification post');
    if (!Object.isFrozen(CURRENT_RAIL_SYSTEM_PROFILE.trainServices.defaultNetwork.prefixRules.G)) throw Error('mutable rules');
    if (!Object.isFrozen(CURRENT_RAIL_SYSTEM_PROFILE.trainServices.defaultNetwork.datedPrefixRules?.[0]?.prefixRules.T)) throw Error('mutable dated rules');
    const data = prepareTrainRoutes({ metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING }, routeSegments: [[[4], 2]] });
    if (decodeTrainRoute({ paths: [0] }, data).dists[0] !== 2) throw Error('data decoding');
    if ([...collectTrainRouteDirections({ paths: [0] }, data, 2)][0] !== 2) throw Error('directions');
    const rail = { ways: [], description: '中文🚆' };
    const bytes = encodeOsmHybrid(rail);
    if (JSON.stringify(decodeOsmHybrid(bytes)) !== JSON.stringify(rail)) throw Error('UTF-8 roundtrip');
    if (JSON.stringify(decodePublishedData(bytes, 'data/OSM.123.bin.br')) !== JSON.stringify(rail)) throw Error('published decode');
    if (!isVersionedDataAssetPath('OSM.json', 'data/OSM.123456789abc.bin.br', '123456789abc')) throw Error('asset path');
    const { osm, trains } = ${JSON.stringify(fixture())};
    const core = createCoreFromOsmData(osm);
    const byteCore = createCoreFromOsmBytes(encodeOsmHybrid(osm), 'OSM.bin.br');
    if (JSON.stringify(byteCore.rail.data) !== JSON.stringify(core.rail.data)) throw Error('byte core');
    await replaceTrainsAsync(core, trains);
    await replaceTrainsAsync(core, trains, { yieldControl: async () => undefined });
    const connections = buildRailNodeConnectionIndex(core.rail.waysMap);
    const topology = analyzeRailwayTopology({ railName: '测试线', railWayIds: findRailWayIdsByName(core.rail.waysMap, '测试线'), waysMap: core.rail.waysMap, stationNodes: core.rail.stationNodes, nodeConnections: connections });
    if (topology.chains[0].length !== 2) throw Error('topology');
    const visits = [{ train: core.trains.trainsMap.get('CR:G1'), matchedStationIds: ['CR:甲'], arrive: 0, leave: 0 }];
    if (analyzeStationTrainDirections(visits, core.rail.waysMap)[0].key !== 'east') throw Error('station direction');
    const movement = analyzeStationTrainMovements(visits, core.rail.waysMap)[0];
    if (movement.arrival !== null || movement.departure.key !== 'east') throw Error('station movement');
    if (collectTrainArrivalRangeStationIds(visits)[0] !== 'CR:乙' || collectTrainArrivalRangeWayIds(visits)[0] !== 0) throw Error('arrival range');
    if (calculateTrainScheduleStats(visits[0].train.stops, [1]).totalMinutes !== 10) throw Error('schedule stats');
    const datasetStats = analyzeTrainStatistics(core.trains.trainsMap.values());
    if (datasetStats.trainCount !== 1 || datasetStats.routedTrainCount !== 1 || datasetStats.stations[0].trainCount !== 1 || datasetStats.leastServedStations[0].trainCount !== 1) throw Error('dataset stats');
    if (getTrainPositions(core, 'G1', 5).length !== 1) throw Error('positions');
    if (findShortestPath(core, [[0], [1]], true).dists[0] !== 1) throw Error('route');
    if (transferCalculate(core, { filter: ${JSON.stringify(filter)}, fromStationIds: 'CR:甲', toStationIds: 'CR:乙', startTimeMinutes: 0 }).length !== 1) throw Error('transfer');
    const timeRequest = { filter: {}, fromStationIds: 'CR:甲', toStationIds: 'CR:乙' };
    const first = getStationFirstVisitTime(core, { ...timeRequest, startTimeMinutes: 0 });
    if (first.get('CR:乙') !== 10 || getStationLastVisitTime(core, timeRequest, first).get('CR:甲') !== 0) throw Error('visit times');
    const profile = minimalTransferTime(core, timeRequest);
    if (profile.length !== 2 || profile[0].departR !== 0 || profile[1].arrive !== 1450) throw Error('arrival profile');
    if (JSON.stringify(await minimalTransferTimeAsync(core, timeRequest)) !== JSON.stringify(profile)) throw Error('cooperative arrival profile');
    const prepared = prepareRoute(core);
    if (findShortestPathOnRoute(structuredClone(prepared), [[0], [1]], true).dists[0] !== 1) throw Error('worker route');
    if (createRouteValidator(core)([[0], [99]], true) !== 0) throw Error('connectivity');
    for (const entry of ['runtime', 'pure', 'rules/trainClassifier', 'codecs/osmHybridEncoding', 'analysis/railTopology', 'transfer/visitTimes']) {
      try { await import('@ocrim/core/' + entry); throw Error('private or removed module exposed'); }
      catch (error) { if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error; }
    }
  `);
  execFileSync(process.execPath, ['consumer.mjs'], { cwd: project, stdio: 'pipe' });
  await fs.writeFile(path.join(project, 'consumer.mts'), `
    import { createCoreFromOsmData, createCoreFromOsmBytes, replaceTrainsAsync, queryTrainsByStation, transferCalculate,
      getStationFirstVisitTime, getStationLastVisitTime, minimalTransferTime, minimalTransferTimeAsync,
      type CoreRuntime, type TrainRecord, type StationQueryResultItem, type TransferTimeRequest, type StationVisitTimes, type MinimalTransferTimeRange } from '@ocrim/core';
    import { prepareRoute, findShortestPathOnRoute, createRouteValidator, type PreparedRouteRuntime } from '@ocrim/core/routing';
    import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, type RailSystemProfile } from '@ocrim/core/rules';
    import { prepareTrainRoutes, decodeTrainRoute, type TrainRouteData } from '@ocrim/core/codecs';
    import { analyzeRailwayTopology, buildRailNodeConnectionIndex, findRailWayIdsByName, analyzeStationTrainDirections, analyzeStationTrainMovements, collectTrainArrivalRangeStationIds, collectTrainArrivalRangeWayIds, calculateTrainScheduleStats, analyzeTrainStatistics, type RailwayTopology, type StationTrainVisit, type StationTrainDirection, type StationTrainMovement, type TrainScheduleStats, type TrainStatistics } from '@ocrim/core/analysis';
    const profile: RailSystemProfile = CURRENT_RAIL_SYSTEM_PROFILE;
    classifyTrainService('G1', { network: 'CR' }, profile);
    classifyTrainService('T1', { network: 'CR' }, profile, '2026-12-28');
    const data: TrainRouteData = prepareTrainRoutes({});
    decodeTrainRoute({ paths: [], dists: [] }, data);
    // @ts-expect-error classification requires an explicit profile
    classifyTrainService('G1', { network: 'CR' });
    // @ts-expect-error default rules are deeply read-only
    profile.trainServices.defaultNetwork.prefixRules.G.level = 'PS';
    // @ts-expect-error rule arrays cannot be edited
    profile.trainServices.defaultNetwork.highSpeedLevels.push('PS');
    // @ts-expect-error UI layouts do not belong to core rules
    profile.trainServices.filterGroups;
    // @ts-expect-error validated route data is read-only
    data.pathEncoding = 'tuple';
    // @ts-expect-error dictionary values are read-only
    data.segments[0][0][0] = 99;
    // @ts-expect-error rule implementations are private
    import('@ocrim/core/rules/trainClassifier');
    // @ts-expect-error the old combined entry has been removed
    import('@ocrim/core/pure');
    // @ts-expect-error callback scanners are not codec APIs
    import('@ocrim/core/codecs').then(api => api.scanTrainRoute);
    // @ts-expect-error rules do not expose analysis
    import('@ocrim/core/rules').then(api => api.analyzeRailwayTopology);
    // @ts-expect-error analysis does not expose codecs
    import('@ocrim/core/analysis').then(api => api.decodePublishedData);
    const core: CoreRuntime = createCoreFromOsmData({ ways: [], stations: {} });
    const byteCore: CoreRuntime = createCoreFromOsmBytes(new Uint8Array(), 'OSM.bin.br');
    const task = replaceTrainsAsync(core, {});
    // @ts-expect-error loading returns a Promise and must be awaited
    task.trainsMap;
    const trains = await task;
    const record: TrainRecord | undefined = trains.trainsMap.get('G1');
    const rows: readonly StationQueryResultItem[] = queryTrainsByStation(core, [['CR:甲']]);
    const topology: RailwayTopology = analyzeRailwayTopology({ railName: '测试线', railWayIds: findRailWayIdsByName(core.rail.waysMap, '测试线'), waysMap: core.rail.waysMap, stationNodes: core.rail.stationNodes, nodeConnections: buildRailNodeConnectionIndex(core.rail.waysMap) });
    const visits: readonly StationTrainVisit[] = rows;
    const directions: readonly StationTrainDirection[] = analyzeStationTrainDirections(visits, core.rail.waysMap);
    const movements: readonly StationTrainMovement[] = analyzeStationTrainMovements(visits, core.rail.waysMap);
    const arrival: StationTrainDirection | null = movements[0]!.arrival;
    void arrival;
    const stats: TrainScheduleStats = calculateTrainScheduleStats(record?.stops || [], []);
    const datasetStats: TrainStatistics = analyzeTrainStatistics(trains.trainsMap.values(), { rankingLimit: 2 });
    // @ts-expect-error dataset statistics keep display labels in the caller
    datasetStats.groups[0]!.label;
    const stations: string[] = collectTrainArrivalRangeStationIds(visits);
    const ways: number[] = collectTrainArrivalRangeWayIds(visits);
    // @ts-expect-error analytical results do not contain presentation labels
    directions[0]!.label;
    // @ts-expect-error numerical stats do not contain formatted duration text
    stats.duration;
    // @ts-expect-error topology carries station IDs rather than display coordinates
    topology.chains[0]![0]!.centroid;
    void [topology, stations, ways];
    const cleared: null = await replaceTrainsAsync(core, null);
    transferCalculate(core, { filter: {}, fromStationIds: ['CR:甲'], toStationIds: 'CR:乙', startTimeMinutes: 0 });
    const timeRequest: TransferTimeRequest = { filter: {}, fromStationIds: ['CR:甲'], toStationIds: 'CR:乙', allowCrossStationTransfers: false };
    const first: StationVisitTimes = getStationFirstVisitTime(core, { ...timeRequest, startTimeMinutes: 0 });
    const last: StationVisitTimes = getStationLastVisitTime(core, timeRequest, first);
    const timeProfile: readonly MinimalTransferTimeRange[] = minimalTransferTime(core, timeRequest);
    const asyncProfile: readonly MinimalTransferTimeRange[] = await minimalTransferTimeAsync(core, timeRequest, { yieldControl: async () => {}, onProgress: value => { const fraction: number = value; void fraction; } });
    // @ts-expect-error visit tables expose no mutation methods
    first.set('CR:甲', 0);
    // @ts-expect-error arrival windows are immutable snapshots
    timeProfile[0]!.arrive = 0;
    void [last, asyncProfile];
    const prepared: PreparedRouteRuntime = prepareRoute(core);
    findShortestPathOnRoute(prepared, [[0], [1]], true);
    createRouteValidator(core)([[0], [1]], true);
    // @ts-expect-error physical connections use the explicit-data analysis entry, not a runtime graph API
    import('@ocrim/core').then(api => api.queryNodeConnections);
    // @ts-expect-error routing graph is private
    core.route;
    // @ts-expect-error source adapters are not public
    import('@ocrim/core').then(api => api.createTransferTrainSource);
    // @ts-expect-error private caches are not public
    core.caches;
    // @ts-expect-error the runtime has no state setter
    core.trains = null;
    // @ts-expect-error map mutators are unavailable
    trains.trainsMap.clear();
    // @ts-expect-error records are recursively read-only
    record!.stops[0]!.leave = 4;
    // @ts-expect-error labels are owned by presentation
    record!.labelPrefix;
    // @ts-expect-error import paths cannot access internals
    import('@ocrim/core/runtime');
    void rows;
  `);
  await fs.writeFile(path.join(project, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ESNext', lib: ['ESNext'], types: [], skipLibCheck: false },
    include: ['consumer.mts'],
  }));
  const compiler = path.resolve(import.meta.dirname, '../node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [compiler, '-p', 'tsconfig.json'], { cwd: project, stdio: 'pipe' });
});

test('core exposes separate rules, codecs and analysis entries without runtime state operations', () => {
  assert.deepEqual(Object.keys(publicRouting).sort(), ['createRouteValidator', 'findShortestPathOnRoute', 'prepareRoute']);
  for (const entry of [publicRules, publicCodecs, publicAnalysis]) {
    for (const excluded of ['scanTrainRoute', 'scanTrainRoutePaths', 'createTrainRouteReader', 'createCoreFromOsmData']) {
      assert.equal(excluded in entry, false);
    }
    for (const [name, value] of Object.entries(entry)) {
      assert.ok(typeof value === 'function' || typeof value === 'string' || Object.isFrozen(value), name);
    }
  }
  assert.equal('decodePublishedData' in publicRules, false);
  assert.equal('analyzeRailwayTopology' in publicCodecs, false);
  assert.equal('classifyTrainService' in publicAnalysis, false);
  const names = [publicRules, publicCodecs, publicAnalysis].flatMap((entry) => Object.keys(entry));
  assert.equal(new Set(names).size, names.length, 'separate entry responsibilities must not overlap');
});


test('default and cooperative scheduling preserve dictionary routes, rollover and immutable ownership', async () => {
  const { osm, trains } = fixture();
  const source = { metadata: { routePathEncoding: 'id-kind-v1', routeSegmentEncoding: 'path-distance-dictionary-v1' },
    routeSegments: [[[2, 0, 6], 1]], stationPinyinByName: { 甲: { full: 'jia', initials: 'j' } },
    'CR:G1': { ...trains['CR:G1'], stops: [
      { stationId: 'CR:甲', station: '甲', arrive: '23:55', leave: '23:55' },
      { stationId: 'CR:乙', station: '乙', arrive: '00:10', leave: '00:10' },
    ], route: { paths: [0] } },
  };
  const before = JSON.stringify(source);
  const defaultCore = createCoreFromOsmData(osm);
  const asyncCore = createCoreFromOsmData(osm);
  const input = source as unknown as NonNullable<Parameters<typeof replaceTrainsAsync>[1]>;
  const expected = await replaceTrainsAsync(defaultCore, input);
  let yields = 0;
  const actual = await replaceTrainsAsync(asyncCore, input, { yieldControl: async () => { yields += 1; assert.equal(asyncCore.trains, null); } });
  assert.ok(yields > 0);
  assert.deepEqual([...actual.trainsMap], [...expected.trainsMap]);
  assert.deepEqual([...actual.trainIdsByName], [...expected.trainIdsByName]);
  assert.deepEqual([...actual.stationPinyinByName!], [...expected.stationPinyinByName!]);
  assert.equal(JSON.stringify(source), before);
  source['CR:G1'].stops[1]!.leave = '20:00';
  assert.equal(actual.trainsMap.get('CR:G1')?.stops[1]?.leave, 1450);
  assert.ok(Object.isFrozen(actual.trainsMap.get('CR:G1')?.route?.paths[0]));
  assert.equal('set' in actual.trainsMap, false);
});

test('cooperative cancellation, invalid data and superseding replacements preserve the published snapshot', async () => {
  const { osm, trains } = fixture();
  const core = createCoreFromOsmData(osm);
  const old = await replaceTrainsAsync(core, trains);
  let cancelled = false;
  const reason = new Error('cancelled during preparation');
  await assert.rejects(replaceTrainsAsync(core, trains, {
    yieldControl: async () => { cancelled = true; }, checkCancelled: () => { if (cancelled) throw reason; },
  }), error => error === reason);
  assert.strictEqual(core.trains, old);
  await assert.rejects(replaceTrainsAsync(core, { ...trains, metadata: { routePathEncoding: 'unknown' } }, { yieldControl: async () => undefined }));
  assert.strictEqual(core.trains, old);
  let resume!: () => void;
  const pending = replaceTrainsAsync(core, trains, { yieldControl: () => new Promise<void>(resolve => { resume = resolve; }) });
  while (!resume) await Promise.resolve();
  await replaceTrainsAsync(core, null);
  const resumeTask = async () => { for (let i = 0; i < 100; i++) { resume(); await Promise.resolve(); } };
  await Promise.all([assert.rejects(pending, /superseded/), resumeTask()]);
  assert.equal(core.trains, null);
  assert.equal(old.trainsMap.size, 1);
});


test('a later async replacement supersedes a suspended task without publishing its stale result', async () => {
  const { osm, trains } = fixture();
  const core = createCoreFromOsmData(osm);
  const initial = await replaceTrainsAsync(core, trains);
  let resume!: () => void;
  const pending = replaceTrainsAsync(core, trains, { yieldControl: () => new Promise<void>(resolve => { resume = resolve; }) });
  const rejected = assert.rejects(pending, /superseded/);
  while (!resume) await Promise.resolve();
  assert.strictEqual(core.trains, initial);
  const replacement = fixture().trains;
  replacement['CR:G1'].stops[1]!.arrive = 20;
  replacement['CR:G1'].stops[1]!.leave = 20;
  const current = await replaceTrainsAsync(core, replacement);
  const resumeTask = async () => { for (let i = 0; i < 100; i++) { resume(); await Promise.resolve(); } };
  await Promise.all([rejected, resumeTask()]);
  assert.strictEqual(core.trains, current);
  assert.equal(getTrainByReference(core, 'G1')?.stops[1]?.arrive, 20);
  assert.equal(initial.trainsMap.get('CR:G1')?.stops[1]?.arrive, 10);
});

test('cooperative dictionary borrowing preserves retained aliases and root cycles without freezing input', async () => {
  for (const rootCycle of [false, true]) {
    const { osm, trains } = fixture();
    const dictionary: Array<[number[], number]> = [[[2, 0, 6], 1]];
    const source: Record<string, unknown> = {
      metadata: { routePathEncoding: 'id-kind-v1', routeSegmentEncoding: 'path-distance-dictionary-v1' },
      routeSegments: dictionary,
    };
    const extra = { dictionary, ...(rootCycle ? { root: source } : {}) };
    source['CR:G1'] = { ...trains['CR:G1'], route: { paths: [0] }, extra };
    const input = source as NonNullable<Parameters<typeof replaceTrainsAsync>[1]>;
    const expected = await replaceTrainsAsync(createCoreFromOsmData(osm), input);
    const actual = await replaceTrainsAsync(createCoreFromOsmData(osm), input, { yieldControl: async () => undefined });
    assert.deepEqual([...actual.trainsMap], [...expected.trainsMap]);
    const retained = (actual.trainsMap.get('CR:G1') as unknown as { extra: typeof extra }).extra;
    assert.notStrictEqual(retained.dictionary, dictionary);
    if (rootCycle) assert.strictEqual(retained.root!.routeSegments, retained.dictionary);
    assert.equal(Object.isFrozen(source), false);
    assert.equal(Object.isFrozen(dictionary[0]![0]), false);
    dictionary[0]![0][0] = 999;
    assert.equal(retained.dictionary[0]![0][0], 2);
    assert.equal(actual.trainsMap.get('CR:G1')?.route?.paths[0]?.[0]?.[0], 0);
  }
});

test('cooperative ownership preserves cycles, shared extensions, sparse and floating arrays', async () => {
  const { osm, trains } = fixture();
  const cycle: { self?: unknown } = {}; cycle.self = cycle;
  const sparse = new Array<number>(3); sparse[0] = 0.5; sparse[2] = -0;
  const shared = { values: [0.1, -0, NaN, Infinity], sparse, cycle };
  const input = { 'CR:G1': { ...trains['CR:G1'], extra: { first: shared, second: shared } } };
  const core = createCoreFromOsmData(osm);
  const view = await replaceTrainsAsync(core, input, { yieldControl: async () => undefined });
  const extra = (view.trainsMap.get('CR:G1') as unknown as { extra: typeof input['CR:G1']['extra'] }).extra;
  assert.strictEqual(extra.first, extra.second);
  assert.strictEqual(extra.first.cycle.self, extra.first.cycle);
  assert.equal(Object.hasOwn(extra.first.sparse, 1), false);
  assert.ok(Object.is(extra.first.sparse[2], -0));
  assert.ok(Object.is(extra.first.values[1], -0));
  assert.ok(Number.isNaN(extra.first.values[2]));
  assert.equal(extra.first.values[3], Infinity);
  shared.values[0] = 99;
  assert.equal(extra.first.values[0], 0.1);
  assert.equal(Object.isFrozen(shared), false);
  assert.equal(Object.isFrozen(extra.first.values), true);
});
