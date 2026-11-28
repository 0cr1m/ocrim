import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRailCoreInput, decodeSegmentNodesWithDelta, decodeStationBuildingOutlineWithDelta,
  decodeStationOutlineRingsWithDelta, decodeStationRelationOutlinesWithDelta,
} from '../core/normalize/rail.ts';

import { normalizeTrainScheduleData, resolveArrivalDay, timeToMinutes } from '../core/normalize/trains.ts';

import type { RawTrainScheduleMap } from '../core/normalize/trains.ts';

import { TRAIN_ROUTE_PATH_ENCODING, encodeTrainRoutePaths, encodeOsmWayDefaults, OSM_WAY_DEFAULTS_ENCODING } from '../core/codecs.ts';

import { getTrainByReference } from '../core/trains.ts';
import { createCoreFromOsmData as createQueryCore, replaceTrainsAsync } from '../core/index.ts';

import type { RoutePathItem, StationsByIdMap } from '../core/types.ts';

import { createCoreFromOsmData } from '../core/rail.ts';

import { ensureRouteCore } from '../core/runtime.ts';

test('decodeSegmentNodesWithDelta supports packed delta arrays', () => {
  const result = decodeSegmentNodesWithDelta([10, 20, -5, 5], [0, 0]);

  assert.deepEqual(result, {
    decodedNodes: [
      [1, 2],
      [0.5, 2.5],
    ],
    lastNode: [0.5, 2.5],
  });
});

test('decodeStationBuildingOutlineWithDelta restores a closed station outline', () => {
  assert.deepEqual(
    decodeStationBuildingOutlineWithDelta([1000, 2000, 100, 0, 0, 100, -100, -100]),
    [
      [100, 200],
      [110, 200],
      [110, 210],
      [100, 200],
    ],
  );
  assert.equal(decodeStationBuildingOutlineWithDelta([1000, 2000, 100, 0]), undefined);
  const largeCoordinateOutline = decodeStationBuildingOutlineWithDelta([
    129599639, 48516955,
    -1, 65,
    988, 22,
    -987, -87,
  ]);
  assert.ok(largeCoordinateOutline);
  assert.deepEqual(largeCoordinateOutline.at(-1), largeCoordinateOutline[0]);
  assert.equal(
    decodeStationBuildingOutlineWithDelta([1000, 2000, 100, 0, 0, 100, -99, -100]),
    undefined,
  );
  assert.equal(decodeStationOutlineRingsWithDelta([[1000, 2000, 100, 0]]), undefined);
  assert.deepEqual(
    decodeStationRelationOutlinesWithDelta([[[1000, 2000, 100, 0, 0, 100, -100, -100]]]),
    [[[
      [100, 200],
      [110, 200],
      [110, 210],
      [100, 200],
    ]]],
  );
  assert.equal(
    decodeStationRelationOutlinesWithDelta([[[1000, 2000], [1000, 2000, 100, 0, 0, 100, -100, -100]]]),
    undefined,
  );
});

test('createRailCoreInput restores decoded nodes and indexes stations by unique ID', () => {
  const rawData = {
    ways: [{
      endpos: [[0, 0], [1, 0]],
      osmWayIds: [100, 200],
      ways: [
        { nodes: [10, 0, 10, 0] },
        { nodes: [[1, 0], [0, 1]] },
      ],
      tags: { name: '测试线路' },
    }],
    stations: {
      'CR:甲站': {
        id: 'CR:甲站',
        name: '甲站',
        networkId: 'CR',
        pos: [1, 0],
        nodes: [0],
        buildingOutline: [1000, 2000, 100, 0, 0, 100, -100, -100],
        trainStationBuildingOutlines: [[2000, 3000, 100, 0, 0, 100, -100, -100]],
        platformOutlines: [[1000, 2000, 100, 0]],
        relationOutlines: [[
          [3000, 4000, 100, 0, 0, 100, -100, -100],
          [3020, 4020, 20, 0, 0, 20, -20, -20],
        ]],
        trainStationBuildingRelationOutlines: [[
          [4000, 5000, 100, 0, 0, 100, -100, -100],
        ]],
      },
      'CR:乙站': { id: 'CR:乙站', name: '乙站', networkId: 'CR', pos: [3, 1], nodes: [1] },
    },
    nonPassengerRailwayPoints: {
      'OSM:depot': {
        id: 'OSM:depot',
        name: '车辆段',
        networkId: 'CR',
        pos: [2, 3],
        buildingOutline: [2000, 3000, 100, 0, 0, 100, -100, -100],
      },
    },
  };

  const normalized = createRailCoreInput(rawData);

  assert.deepEqual(normalized.data.ways[0]!.ways[0]!.nodes, [
    [1, 0],
    [2, 0],
  ]);
  assert.deepEqual(normalized.data.ways[0]!.ways[1]!.nodes, [
    [3, 0],
    [3, 1],
  ]);
  assert.deepEqual(normalized.data.ways[0]!.osmWayIds, [100, 200]);
  assert.deepEqual(normalized.nodesArray[0], [1, 0]);
  assert.deepEqual(normalized.nodesArray[1], [3, 1]);
  assert.equal(normalized.stationsById.get('CR:甲站')?.name, '甲站');
  assert.deepEqual(normalized.stationsById.get('CR:甲站')?.platformOutlines, [[[100, 200], [110, 200]]]);
  assert.equal(normalized.nonPassengerRailwayPoints!['OSM:depot']?.name, '车辆段');
  assert.deepEqual(normalized.stationsById.get('CR:甲站')?.buildingOutline, [
    [100, 200],
    [110, 200],
    [110, 210],
    [100, 200],
  ]);
  assert.deepEqual(normalized.stationsById.get('CR:甲站')?.trainStationBuildingOutlines, [[
    [200, 300],
    [210, 300],
    [210, 310],
    [200, 300],
  ]]);
  assert.equal(normalized.stationsById.get('CR:甲站')?.relationOutlines?.[0]?.length, 2);
  assert.deepEqual(
    normalized.stationsById.get('CR:甲站')?.trainStationBuildingRelationOutlines?.[0]?.[0]?.[0],
    [400, 500],
  );
  assert.deepEqual(normalized.nonPassengerRailwayPoints!['OSM:depot']?.buildingOutline, [
    [200, 300],
    [210, 300],
    [210, 310],
    [200, 300],
  ]);
});

test('normalizeTrainScheduleData uses station IDs and rolls times across midnight', () => {
  const stationsById: StationsByIdMap = new Map([
    ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: [0, 0] }],
    ['CR:乙站', { id: 'CR:乙站', name: '乙站', pos: [1000, 0] }],
    ['CR:丙站', { id: 'CR:丙站', name: '丙站', pos: [2000, 0] }],
  ]);
  const scheduleMap = {
    metadata: {
      trainScheduleDate: '2026-07-08',
    },
    stationPinyinByName: {
      甲站: { full: 'jiazhan', initials: 'jz' },
      乙站: { initials: 'yz' },
      丙站: {},
    },
    'CR:K1/K1B': {
      id: 'CR:K1/K1B',
      name: 'K1/K1B',
      network: 'CR',
      type: 'normal',
      stops: [
        { station: '甲站', stationId: 'CR:甲站', leave: '23:50' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '00:10', leave: '00:15' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '00:30' },
      ],
    },
  };

  const normalized = normalizeTrainScheduleData(
    scheduleMap,
    stationsById,
    () => ({
      network: 'CR',
      highSpeed: 0,
      level: 'local',
      prefix: 'K',
      rolloverMaxSpeedKmh: 200,
    }),
  );

  const train = normalized.trainsMap.get('CR:K1/K1B');
  assert.equal(timeToMinutes('01:30'), 90);
  assert.equal(normalized.trainsMap.has('metadata'), false);
  assert.deepEqual(normalized.trainIdsByName.get('K1'), ['CR:K1/K1B']);
  assert.deepEqual(normalized.trainIdsByName.get('K1B'), ['CR:K1/K1B']);
  assert.deepEqual(normalized.stationPinyinByName.get('甲站'), {
    full: 'jiazhan',
    initials: 'jz',
  });
  assert.deepEqual(normalized.stationPinyinByName.get('乙站'), { initials: 'yz' });
  assert.equal(normalized.stationPinyinByName.has('丙站'), false);
  assert.equal(train!.id, 'CR:K1/K1B');
  assert.equal(train!.name, 'K1/K1B');
  assert.equal(Object.hasOwn(train!, 'labelPrefix'), false);
  assert.equal(train!.prefix, 'K');
  assert.equal(train!.stops[0]?.stationId, 'CR:甲站');
  assert.deepEqual(
    train!.stops.map((stop) => [stop.station, stop.arrive ?? null, stop.leave ?? null]),
    [
      ['甲站', 1430, 1430],
      ['乙站', 1450, 1455],
      ['丙站', 1470, 1470],
    ],
  );
});

test('normalizeTrainScheduleData supports schedules without a station pinyin index', () => {
  const normalized = normalizeTrainScheduleData(
    {},
    new Map(),
    () => ({
      network: 'CR',
      highSpeed: 0,
      level: 'local',
      rolloverMaxSpeedKmh: 200,
    }),
  );

  assert.equal(normalized.stationPinyinByName.size, 0);
});

test('normalizeTrainScheduleData uses injected warning logger for unknown stations', () => {
  const warnings: unknown[][] = [];
  const stationsById: StationsByIdMap = new Map([
    ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: [0, 0] }],
  ]);
  const scheduleMap = {
    'CR:K2': {
      id: 'CR:K2',
      name: 'K2',
      network: 'CR',
      type: 'normal',
      stops: [
        { station: '甲站', stationId: 'CR:甲站', leave: '08:00' },
        { station: '不存在站', stationId: 'CR:不存在站', arrive: '08:10' },
      ],
    },
  };

  const normalized = normalizeTrainScheduleData(
    scheduleMap,
    stationsById,
    () => ({
      network: 'CR',
      highSpeed: 0,
      level: 'local',
      rolloverMaxSpeedKmh: 200,
    }),
    {
      warnLog: (...args) => warnings.push(args),
    },
  );

  assert.equal(normalized.trainsMap.has('CR:K2'), true);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0]![0]), /K2/);
  assert.match(String(warnings[0]![0]), /不存在站/);
});

test('train names may repeat while IDs remain the only unambiguous lookup key', () => {
  const stationsById: StationsByIdMap = new Map([
    ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: [0, 0] }],
    ['TR:甲站', { id: 'TR:甲站', name: '甲站', pos: [0, 0] }],
  ]);
  const normalized = normalizeTrainScheduleData({
    'CR:1': {
      id: 'CR:1',
      name: '1',
      network: 'CR',
      stops: [{ station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00' }],
    },
    'TR:1': {
      id: 'TR:1',
      name: '1',
      network: 'TR',
      stops: [{ station: '甲站', stationId: 'TR:甲站', arrive: '09:00', leave: '09:00' }],
    },
  }, stationsById, (_name, train) => ({
    network: train.network,
    highSpeed: 0,
    level: 'local',
    rolloverMaxSpeedKmh: 200,
  }));
  const core = {
    rail: { stationNodes: new Map(), stationsById, waysMap: new Map() },
    trains: normalized,
  };

  assert.deepEqual(normalized.trainIdsByName.get('1'), ['CR:1', 'TR:1']);
  assert.equal(getTrainByReference(core, '1'), null);
  assert.equal(getTrainByReference(core, 'CR:1')?.name, '1');
  assert.equal(getTrainByReference(core, 'TR:1')?.name, '1');
});

test('normalizeTrainScheduleData reads the display name from the station referenced by ID', () => {
  const stationsById: StationsByIdMap = new Map([
    ['CR:正式站名', {
      id: 'CR:正式站名',
      name: '正式站名',
      pos: [0, 0],
    }],
  ]);
  const normalized = normalizeTrainScheduleData(
    {
      'NX:K3': {
        id: 'NX:K3',
        name: 'K3',
        network: 'NX',
        stops: [{ station: '来源站名', stationId: 'CR:正式站名', arrive: '08:00', leave: '08:00' }],
      },
    },
    stationsById,
    () => ({
      network: 'NX',
      highSpeed: 0,
      level: 'LOCAL',
      rolloverMaxSpeedKmh: 200,
    }),
  );

  assert.deepEqual(normalized.trainsMap.get('NX:K3')?.stops[0], {
    station: '正式站名',
    stationId: 'CR:正式站名',
    arrive: 480,
    leave: 480,
  });
});

test('normalizeTrainScheduleData rejects stops from the old name-only format', () => {
  assert.throws(() => normalizeTrainScheduleData(
    {
      'CR:K4': {
        id: 'CR:K4',
        name: 'K4',
        network: 'CR',
        stops: [{ station: '旧格式站', arrive: '08:00', leave: '08:00' } as never],
      },
    },
    new Map(),
    () => ({
      network: 'CR',
      highSpeed: 0,
      level: 'K',
      rolloverMaxSpeedKmh: 160,
    }),
  ), /必须包含 stationId 和 station/);
});

test('rail initialization preserves published input and produces stable independent runtimes', () => {
  const published = {
    ways: [{ len: 1, tags: { name: '测试线' }, endpos: [[1, 0], [2, 180]], ways: [{ tag: 'N', nodes: [100, 200, 10, 10] }] }],
    stations: { 'CR:甲': { id: 'CR:甲', name: '甲', pos: [10, 20], nodes: [1], platformOutlines: [[100, 200, 10, 10]] } },
  };
  const original = structuredClone(published);
  const first = createRailCoreInput(published);
  const second = createRailCoreInput(published);
  assert.deepEqual(published, original);
  assert.deepEqual(first.data, second.data);
  assert.deepEqual(first.data.ways[0]!.ways[0]!.nodes, [[10, 20], [11, 21]]);
  assert.notEqual(first.data.ways[0], second.data.ways[0]);
  first.data.ways[0]!.ways[0]!.nodes[1]![0] = 99;
  first.stationsById.get('CR:甲')!.pos[0] = 99;
  assert.deepEqual(second.data.ways[0]!.ways[0]!.nodes, [[10, 20], [11, 21]]);
  assert.deepEqual(published, original);
});

test('legacy OSM absent default fields remain absent in its runtime', () => {
  const published = {
    ways: [{ len: 1, tags: {}, endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 10, 0] }] }],
    stations: {},
  };
  const before = structuredClone(published);
  const normalized = createRailCoreInput(published);
  const way = normalized.data.ways[0]!;
  assert.equal(Object.hasOwn(way, 'neighbour'), false);
  assert.equal(Object.hasOwn(way, 'oneway'), false);
  assert.equal(Object.hasOwn(way.tags, 'name'), false);
  assert.equal(Object.hasOwn(normalized.data, 'metadata'), false);
  assert.deepEqual(published, before);
});

test('marked OSM restores defaults and all core state identically without changing either source', async () => {
  const legacy = {
    metadata: { dataFetchDate: '2026-10-01', source: 'test' },
    ways: [
      { tags: { name: '', electrified: 0 }, neighbour: [] as number[], oneway: 0,
        len: 1, osmWayIds: [123], endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 10, 0] }] },
      { tags: { name: '测试线', electrified: 1 }, neighbour: [0], oneway: 2,
        len: 1, osmWayIds: [456], endpos: [[1, 0], [2, 180]], ways: [{ tag: 'B', nodes: [10, 0, 10, 0] }] },
    ],
    stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [0], platformOutlines: [[0, 0, 10, 0]] },
      'CR:乙': { id: 'CR:乙', name: '乙', pos: [1, 0], nodes: [1] },
    },
    nonPassengerRailwayPoints: { 'OSM:1': { id: 'OSM:1', name: '车辆段', pos: [2, 0] } },
  };
  const compact = {
    ...legacy,
    metadata: { ...legacy.metadata, wayDefaultsEncoding: OSM_WAY_DEFAULTS_ENCODING },
    ways: legacy.ways.map((way) => encodeOsmWayDefaults(way)),
  };
  const beforeLegacy = structuredClone(legacy);
  const beforeCompact = structuredClone(compact);
  const original = createCoreFromOsmData(legacy);
  const restored = createCoreFromOsmData(compact);
  const schedule = { 'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲', leave: '08:00' },
    { station: '乙', stationId: 'CR:乙', arrive: '08:10' },
  ], route: { paths: [[[0, 0] as [number, number]]], dists: [1] } } };
  const originalTrains = await replaceTrainsAsync(createQueryCore(legacy), schedule);
  const restoredTrains = await replaceTrainsAsync(createQueryCore(compact), schedule);
  ensureRouteCore(original);
  ensureRouteCore(restored);
  assert.deepEqual(restored.rail, original.rail);
  assert.deepEqual(restored.route, original.route);
  assert.deepEqual([...restoredTrains.trainsMap], [...originalTrains.trainsMap]);
  assert.deepEqual([...restoredTrains.trainIdsByName], [...originalTrains.trainIdsByName]);
  assert.equal(Object.hasOwn((restored.rail.data as unknown as Record<string, unknown>).metadata as object, 'wayDefaultsEncoding'), false);
  assert.deepEqual(legacy, beforeLegacy);
  assert.deepEqual(compact, beforeCompact);
  const second = createCoreFromOsmData(compact);
  restored.rail.data.ways[0]!.tags.name = '修改后的名称';
  restored.rail.data.ways[0]!.neighbour!.push(1);
  restored.rail.data.ways[0]!.ways[0]!.nodes[0]![0] = 999;
  assert.deepEqual(second.rail, original.rail);
  assert.deepEqual(legacy, beforeLegacy);
  assert.deepEqual(compact, beforeCompact);
});

test('marked OSM rejects unknown encodings and malformed explicit default fields', () => {
  const way = { len: 1, tags: {}, endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 10, 0] }] };
  const input = { metadata: { wayDefaultsEncoding: OSM_WAY_DEFAULTS_ENCODING }, stations: {}, ways: [way] };
  assert.throws(() => createRailCoreInput({ ...input, metadata: { wayDefaultsEncoding: 'other-v1' } }), /未知 OSM 默认字段编码/);
  for (const malformed of [{ tags: null }, { tags: { name: null } }, { neighbour: '0' }, { neighbour: [-1] }, { oneway: '0' }]) {
    assert.throws(() => createRailCoreInput({ ...input, ways: [{ ...way, ...malformed }] }), /OSM 线路 0/);
  }
});

test('train normalization preserves cached raw schedules and is stable across repeated initialization', () => {
  const published = { 'CR:K1': { id: 'CR:K1', name: 'K1', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲', leave: '23:50' },
    { station: '乙', stationId: 'CR:乙', arrive: '00:10' },
  ], route: { paths: [[[0, 0] as [number, number]]], dists: [1000] } } };
  const original = structuredClone(published);
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
  ]);
  const classifier = () => ({ network: 'CR', highSpeed: 0 as const, level: 'PS', rolloverMaxSpeedKmh: 200 });
  const first = normalizeTrainScheduleData(published, stations, classifier);
  const second = normalizeTrainScheduleData(published, stations, classifier);
  assert.deepEqual(first, second);
  assert.deepEqual(published, original);
  assert.equal(first.trainsMap.get('CR:K1')!.stops[1]!.arrive, 1450);
  first.trainsMap.get('CR:K1')!.stops[0]!.leave = 0;
  first.trainsMap.get('CR:K1')!.route!.paths[0]![0]![0] = 99;
  assert.equal(second.trainsMap.get('CR:K1')!.stops[0]!.leave, 1430);
  assert.equal(second.trainsMap.get('CR:K1')!.route!.paths[0]![0]![0], 0);
  assert.deepEqual(published, original);
  assert.equal(timeToMinutes(480), 480);
});

test('packed train routes normalize identically to legacy tuples without mutating either source', () => {
  const paths: RoutePathItem[][] = [[[0, 2], [7, 0], [8, 1], [1, 3]]];
  const legacy: RawTrainScheduleMap = {
    metadata: { trainScheduleDate: '2026-10-01' },
    'CR:K1': {
      id: 'CR:K1', name: 'K1', network: 'CR', stops: [
        { station: '甲', stationId: 'CR:甲', leave: '23:50' },
        { station: '乙', stationId: 'CR:乙', arrive: '00:10' },
      ],
      route: { paths, dists: [1], score: 1.5 },
    },
  };
  const packed = structuredClone(legacy);
  packed.metadata!.routePathEncoding = TRAIN_ROUTE_PATH_ENCODING;
  packed['CR:K1']!.route!.paths = encodeTrainRoutePaths(paths);
  const legacyBefore = structuredClone(legacy);
  const packedBefore = structuredClone(packed);
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
  ]);
  const classifier = () => ({ network: 'CR', highSpeed: 0 as const, level: 'PS', rolloverMaxSpeedKmh: 200 });
  const original = normalizeTrainScheduleData(legacy, stations, classifier);
  const normalized = normalizeTrainScheduleData(packed, stations, classifier);
  assert.deepEqual(normalized, original);
  assert.deepEqual(legacy, legacyBefore);
  assert.deepEqual(packed, packedBefore);
  const first = normalized.trainsMap.get('CR:K1')!;
  assert.ok(first.route);
  assert.equal('routePathEncoding' in first, false);
  assert.equal('routePathEncoding' in first.route, false);
  assert.deepEqual(first.route.paths, paths);
  first.route.paths[0]![0]![0] = 99;
  first.route.dists[0] = 99;
  assert.deepEqual(normalizeTrainScheduleData(packed, stations, classifier), original);
  assert.deepEqual(packed, packedBefore);
  packed.metadata!.routePathEncoding = 'other-v1';
  assert.throws(() => normalizeTrainScheduleData(packed, stations, classifier), /未知列车路径编码/);
});

test('train normalization rejects invalid clocks before rolling over midnight', () => {
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
  ]);
  const classifier = () => ({ network: 'CR', highSpeed: 0 as const, level: 'PS', rolloverMaxSpeedKmh: 200 });
  for (const leave of [Infinity, -Infinity, NaN, '1e309:00', '1e12:00', '24:00', '00:60', '08:10:59', ' : ', '-1:00', 'invalid', '']) {
    const schedule = { 'CR:K1': { id: 'CR:K1', name: 'K1', network: 'CR', stops: [
      { station: '甲', stationId: 'CR:甲', leave },
      { station: '乙', stationId: 'CR:乙', arrive: '08:10' },
    ] } };
    const original = structuredClone(schedule);
    assert.throws(() => normalizeTrainScheduleData(schedule, stations, classifier), /CR:K1 第 1 个停靠点的到发时间无效/);
    assert.deepEqual(schedule, original);
  }
  const missingMiddleTime = { 'CR:K2': { id: 'CR:K2', name: 'K2', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲', leave: '08:00' },
    { station: '乙', stationId: 'CR:乙' },
    { station: '甲', stationId: 'CR:甲', arrive: '08:30' },
  ] } };
  assert.throws(() => normalizeTrainScheduleData(missingMiddleTime, stations, classifier), /CR:K2 第 2 个停靠点的到发时间无效/);
});

test('clock parsing accepts trimmed one/two-digit hours and keeps finite numeric minutes', () => {
  for (const [clock, minutes] of [['0:00', 0], ['01:30', 90], [' 8:05\n', 485], ['23:59', 1439]] as const) {
    assert.equal(timeToMinutes(clock), minutes);
  }
  for (const minutes of [-60, 0, 480, 1450, 2880, 0.5]) assert.equal(timeToMinutes(minutes), minutes);
  for (const clock of ['8:5', '8: 05', '008:05', '23:60', '24:00', '0x8:05', '1e12:00']) {
    assert.equal(Number.isNaN(timeToMinutes(clock)), true, clock);
  }
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
  ]);
  const classifier = () => ({ network: 'CR', highSpeed: 0 as const, level: 'PS', rolloverMaxSpeedKmh: 200 });
  const normalized = normalizeTrainScheduleData({ 'CR:K1': { id: 'CR:K1', name: 'K1', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲', leave: 1430 },
    { station: '乙', stationId: 'CR:乙', arrive: 1450 },
  ] } }, stations, classifier);
  assert.equal(normalized.trainsMap.get('CR:K1')!.stops[1]!.arrive, 1450);
});

test('train normalization rejects invalid station geometry and rollover speeds', () => {
  const schedule = { 'CR:K1': { id: 'CR:K1', name: 'K1', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲', leave: '08:00' },
    { station: '乙', stationId: 'CR:乙', arrive: '08:10' },
  ] } };
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [Infinity, 0] }],
  ]);
  const classifier = () => ({ network: 'CR', highSpeed: 0 as const, level: 'PS', rolloverMaxSpeedKmh: 200 });
  assert.throws(() => normalizeTrainScheduleData(schedule, stations, classifier), /CR:K1 的站点 CR:乙 坐标无效/);
  stations.get('CR:乙')!.pos = [Number.MAX_VALUE, 0];
  assert.throws(() => normalizeTrainScheduleData(schedule, stations, classifier), /CR:K1 的停站间距离无效/);
  stations.get('CR:乙')!.pos = [1000, 0];
  for (const rolloverMaxSpeedKmh of [Infinity, NaN, 0, -1]) {
    assert.throws(() => normalizeTrainScheduleData(schedule, stations, () => ({
      ...classifier(), rolloverMaxSpeedKmh,
    })), /CR:K1 缺少有效的跨午夜速度上限/);
  }
});

test('arrival day calculation keeps midnight, multiple-day carry and floating speed boundaries', () => {
  assert.equal(resolveArrivalDay({ currentDay: 0, previousLeave: 1430, arrivalClock: 10, distanceKm: 1, maximumSpeedKmh: 200 }), 1);
  assert.equal(resolveArrivalDay({ currentDay: 2, previousLeave: 2880, arrivalClock: 10, distanceKm: 1, maximumSpeedKmh: 200 }), 2);
  assert.equal(resolveArrivalDay({ currentDay: 0, previousLeave: 0, arrivalClock: 0, distanceKm: 5000, maximumSpeedKmh: 160 }), 2);
  // 直接 ceil 的实数下界分别偏小/偏大；原除乘次序必须确定最后一天。
  assert.equal(resolveArrivalDay({ currentDay: 8, previousLeave: 87178, arrivalClock: 53, distanceKm: 125.66177347279155, maximumSpeedKmh: 10.5156295793131 }), 62);
  assert.equal(resolveArrivalDay({ currentDay: 0, previousLeave: 900, arrivalClock: 846, distanceKm: 9667.944121363418, maximumSpeedKmh: 417.9226565430872 }), 1);
  // 原速度哨兵在当前日即通过时保留行为，即使注入的限速高于哨兵。
  assert.equal(resolveArrivalDay({ currentDay: 0, previousLeave: 500, arrivalClock: 0, distanceKm: 1, maximumSpeedKmh: 3e8 }), 0);
});

test('numeric minute schedules can cross a large gap without iterating once per day', () => {
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
    ['CR:丙', { id: 'CR:丙', name: '丙', pos: [2000, 0] }],
  ]);
  const classifier = () => ({ network: 'CR', highSpeed: 0 as const, level: 'PS', rolloverMaxSpeedKmh: 200 });
  const input = { 'CR:K1': { id: 'CR:K1', name: 'K1', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲', leave: 1e12 },
    { station: '乙', stationId: 'CR:乙', arrive: 490, leave: 495 },
    { station: '丙', stationId: 'CR:丙', arrive: 510 },
  ] } };
  const normalized = normalizeTrainScheduleData(input, stations, classifier);
  assert.equal(normalized.trainsMap.get('CR:K1')!.stops[1]!.arrive, 1e12 + 1290);
  assert.equal(normalized.trainsMap.get('CR:K1')!.stops[2]!.arrive, 1e12 + 1310);
  assert.equal(input['CR:K1'].stops[1]!.arrive, 490);
  input['CR:K1'].stops[0]!.leave = 1e20;
  assert.throws(() => normalizeTrainScheduleData(input, stations, classifier), (error) => {
    assert.match(String(error), /CR:K1 第 2 个停靠点的跨午夜时间计算无效/);
    assert.match(String((error as Error).cause), /天偏移无法精确表示/);
    return true;
  });
  assert.throws(() => resolveArrivalDay({ currentDay: 0, previousLeave: 1, arrivalClock: 0, distanceKm: 1, maximumSpeedKmh: Number.MIN_VALUE }), /天偏移无法精确表示/);
  input['CR:K1'].stops[0]!.leave = 1430;
  input['CR:K1'].stops[1]!.arrive = 10;
  input['CR:K1'].stops[1]!.leave = 5;
  input['CR:K1'].stops[2]!.arrive = 10;
  const twoMidnights = normalizeTrainScheduleData(input, stations, classifier).trainsMap.get('CR:K1')!;
  assert.deepEqual(twoMidnights.stops.map(({ arrive, leave }) => [arrive, leave]), [[1430, 1430], [1450, 2885], [2890, 2890]]);
});
