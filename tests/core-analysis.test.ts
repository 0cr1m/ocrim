/** 纯领域分析：物理拓扑、运行方向、直达范围和时刻表数值；不依赖 Vue 或地图。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { MWay, TrainRecord } from '../core/index.ts';
import { analyzeRailwayTopology, buildRailNodeConnectionIndex, findRailWayIdsByName, analyzeStationTrainDirections, analyzeStationTrainMovements, collectTrainArrivalRangeStationIds, collectTrainArrivalRangeWayIds, calculateTrainScheduleStats, analyzeTrainStatistics } from '../core/analysis.ts';
import type { StationTrainVisit } from '../core/analysis.ts';

function way(from: number, to: number, name = '测试线'): MWay {
  return { tags: { name }, endpos: [[from, 0], [to, 180]], len: 1, ways: [] };
}

test('railway topology contracts intermediate nodes, retains station identities and splits branches', () => {
  const ways = new Map([
    [10, way(0, 1)], [11, way(1, 2)], [12, way(2, 3)], [13, way(2, 4)],
    [14, way(3, 5)], [15, { ...way(5, 6, '货运线'), tags: { name: '货运线', usage: 'freight' } }],
    [16, { ...way(5, 7, '渡线'), tags: { name: '渡线', service: 'crossover' } }],
  ]);
  const stations = new Map([[0, 'CR:同名'], [2, 'CR:枢纽'], [4, 'TR:同名'], [3, 'CR:终点']]);
  const index = buildRailNodeConnectionIndex(ways);
  const input = { railName: '测试线', railWayIds: findRailWayIdsByName(ways, '测试线'), waysMap: ways,
    stationNodes: stations, nodeConnections: index };
  const before = structuredClone(input);
  const topology = analyzeRailwayTopology(input);
  assert.deepEqual(topology.stationIds, ['CR:同名', 'CR:枢纽', 'TR:同名', 'CR:终点']);
  assert.deepEqual(topology.chains, [['CR:同名', 'CR:枢纽'], ['CR:枢纽', 'TR:同名'], ['CR:枢纽', 'CR:终点']]);
  assert.deepEqual(topology.branchStations, [{ stationId: 'CR:枢纽', neighbors: ['CR:同名', 'TR:同名', 'CR:终点'] }]);
  assert.deepEqual(topology.adjacency.find(({ node }) => node.type === 'station' && node.stationId === 'CR:终点')?.neighbors,
    [{ type: 'station', stationId: 'CR:枢纽' }, { type: 'railway', name: '货运线' }]);
  assert.deepEqual(index.get(5)?.map(({ name }) => name), ['测试线', '货运线', '']);
  assert.deepEqual(findRailWayIdsByName(ways, '不存在'), []);
  assert.deepEqual(input, before);
  assert.equal(Object.isFrozen(ways.get(10)!.tags), false);
});

test('railway topology covers closed loops and disconnected components with independent outputs', () => {
  const ways = new Map([[0, way(0, 1)], [1, way(1, 2)], [2, way(2, 0)], [3, way(3, 4)]]);
  const stations = new Map([[0, 'A'], [1, 'B'], [2, 'C'], [3, 'D'], [4, 'E']]);
  const input = { railName: '测试线', railWayIds: [0, 1, 2, 3, 999], waysMap: ways,
    stationNodes: stations, nodeConnections: buildRailNodeConnectionIndex(ways) };
  const expected = analyzeRailwayTopology(input);
  assert.deepEqual(expected.chains.map((chain) => [...chain].sort().join(',')).sort(), ['A,B,C', 'D,E']);
  assert.deepEqual(expected.branchStations, []);
  const result = analyzeRailwayTopology(input);
  result.nodeIds[0] = 99;
  result.chains[0]!.push('伪造');
  result.adjacency[0]!.neighbors.length = 0;
  input.nodeConnections.clear();
  assert.deepEqual(analyzeRailwayTopology(input), expected);
  assert.equal(buildRailNodeConnectionIndex(ways).get(0)?.length, 2);
  assert.deepEqual(analyzeRailwayTopology({ ...input, railWayIds: [] }), {
    nodeIds: [], stationIds: [], adjacency: [], chains: [], branchStations: [],
  });
});

function angledWay(angle: number): MWay {
  const radians = angle * Math.PI / 180;
  return { ...way(0, 1), ways: [{ tag: 'N', nodes: [[0, 0], [0, 0], [Math.cos(radians) * 1000, Math.sin(radians) * 1000]] }] };
}

function departure(wayId: number, direction = 0): StationTrainVisit {
  return {
    train: {
      stops: [{ stationId: 'A', station: '甲', arrive: 0, leave: 0 }, { stationId: 'B', station: '乙', arrive: 10, leave: 10 }],
      route: { paths: [[[0, 2], [wayId, direction], [1, 3]]], dists: [1] },
    },
    matchedStationIds: ['A'], arrive: 0, leave: 0,
  };
}

test('station directions cluster across zero and quantization boundaries and respect reverse geometry', () => {
  const visits = [departure(1), departure(2), departure(3), departure(4), departure(5, 1), departure(999)];
  const inputBefore = structuredClone(visits);
  const ways = new Map([[1, angledWay(358)], [2, angledWay(2)], [3, angledWay(22)], [4, angledWay(26)], [5, angledWay(0)]]);
  const result = analyzeStationTrainDirections(visits, ways);
  assert.deepEqual(result.map(({ key }) => key), ['east', 'east', 'north-east', 'north-east', 'west', 'unknown']);
  assert.ok(result[0]!.angle! < 0.001 || result[0]!.angle! > 359.999);
  assert.ok(Math.abs(result[2]!.angle! - 24) < 0.001);
  assert.deepEqual(result[5], { key: 'unknown', angle: null });
  assert.deepEqual(visits, inputBefore);
  assert.equal(Object.isFrozen(visits[0]!.train.stops), false);
  assert.equal(Object.isFrozen(ways.get(1)!.ways[0]!.nodes), false);
  result[0]!.angle = 123;
  assert.notEqual(analyzeStationTrainDirections(visits, ways)[0]!.angle, 123);
});

test('station directions handle arrival, reversing, station groups and repeated station visits', () => {
  const train: TrainRecord = {
    id: 'CR:loop', name: 'L1', network: 'CR',
    stops: [
      { stationId: 'A', station: '甲', arrive: 0, leave: 0 },
      { stationId: 'B', station: '乙', arrive: 10, leave: 11 },
      { stationId: 'A', station: '甲', arrive: 20, leave: 21 },
      { stationId: 'C', station: '丙', arrive: 30, leave: 30 },
    ],
    route: { paths: [[[1, 0]], [[2, 0]], [[3, 0]]], dists: [1, 1, 1] },
  };
  const ways = new Map([[1, angledWay(0)], [2, angledWay(90)], [3, angledWay(90)]]);
  const visits: StationTrainVisit[] = [
    { train, matchedStationIds: ['A'], arrive: 0, leave: 0 },
    { train, matchedStationIds: ['A'], arrive: 20, leave: 21 },
    { train, matchedStationIdGroups: [['B']], arrive: 10, leave: 11 },
    { train, at: '丙', arrive: 30, leave: 30 },
    { train, at: '不存在', arrive: 0, leave: 0 },
  ];
  assert.deepEqual(analyzeStationTrainDirections(visits, ways).map(({ key }) => key),
    ['east', 'north', 'reversing', 'north', 'unknown']);
});

test('station movements separate each side, distinguish endpoints from missing geometry and preserve repeated visits', () => {
  const train: TrainRecord = {
    id: 'CR:loop', name: 'L1', network: 'CR',
    stops: [
      { stationId: 'A', station: '甲', arrive: 0, leave: 0 },
      { stationId: 'B', station: '乙', arrive: 10, leave: 11 },
      { stationId: 'A', station: '甲', arrive: 20, leave: 21 },
      { stationId: 'C', station: '丙', arrive: 30, leave: 30 },
    ],
    route: { paths: [[[1, 0]], [[2, 1]], [[999, 0]]], dists: [1, 1, 1] },
  };
  const visits: StationTrainVisit[] = train.stops.map((stop) => ({
    train, matchedStationIds: [stop.stationId], arrive: stop.arrive, leave: stop.leave,
  }));
  visits.push({ train, at: '不存在', arrive: 0, leave: 0 });
  const before = structuredClone(visits);
  const ways = new Map([[1, angledWay(0)], [2, angledWay(0)]]);
  const result = analyzeStationTrainMovements(visits, ways);
  assert.deepEqual(result.map(({ arrival, departure }) => [arrival?.key ?? null, departure?.key ?? null]), [
    [null, 'east'], ['east', 'west'], ['west', 'unknown'], ['unknown', null], ['unknown', 'unknown'],
  ]);
  assert.equal(result[1]!.direction.key, 'reversing');
  assert.deepEqual(result.map(({ direction }) => direction), analyzeStationTrainDirections(visits, ways));
  assert.deepEqual(visits, before);
  assert.equal(Object.isFrozen(train.stops), false);
  result[1]!.arrival!.key = 'south';
  assert.equal(analyzeStationTrainMovements(visits, ways)[1]!.arrival!.key, 'east');
  assert.deepEqual(analyzeStationTrainMovements([], ways), []);
});

test('arrival ranges distinguish repeated stops, retain order and ignore station markers and missing paths', () => {
  const train = {
    stops: [
      { stationId: 'A', station: '甲', arrive: 0, leave: 0 },
      { stationId: 'B', station: '乙', arrive: 10, leave: 11 },
      { stationId: 'A', station: '甲', arrive: 20, leave: 21 },
      { stationId: 'C', station: '丙', arrive: 30, leave: 30 },
    ],
    route: { paths: [[[10, 0]], [[11, 1]], [[0, 2], [12, 0], [12, 1], [1, 3]]] as Array<Array<[number, number]>>, dists: [1, 1, 1] },
  };
  const visit: StationTrainVisit = { train, matchedStationIdGroups: [['A']], arrive: 20, leave: 21 };
  const before = structuredClone(visit);
  assert.deepEqual(collectTrainArrivalRangeStationIds([visit, visit]), ['C']);
  assert.deepEqual(collectTrainArrivalRangeWayIds([visit, visit]), [12]);
  assert.deepEqual(collectTrainArrivalRangeStationIds([{ ...visit, at: '丙', matchedStationIdGroups: [], arrive: 30, leave: 30 }]), []);
  assert.deepEqual(collectTrainArrivalRangeWayIds([{ ...visit, train: { stops: train.stops } }]), []);
  assert.deepEqual(collectTrainArrivalRangeStationIds([{ ...visit, matchedStationIdGroups: [['unknown']] }]), []);
  assert.deepEqual(visit, before);
});

test('schedule statistics preserve cross-midnight minutes, dwell time and unrounded numerical values', () => {
  const stops = [{ arrive: 1430, leave: 1435 }, { arrive: 1450, leave: 1455 }, { arrive: 1485, leave: 1490 }];
  const distances = [10.25, 30.75];
  const before = structuredClone({ stops, distances });
  const stats = calculateTrainScheduleStats(stops, distances);
  assert.deepEqual(stats, {
    segments: [
      { distanceKm: 10.25, runningMinutes: 15, averageSpeedKmh: 41 },
      { distanceKm: 30.75, runningMinutes: 30, averageSpeedKmh: 61.5 },
    ],
    totalDistanceKm: 41, totalMinutes: 50,
  });
  assert.deepEqual({ stops, distances }, before);
  assert.equal(Object.isFrozen(stops[0]), false);
  stats.segments[0]!.distanceKm = 999;
  assert.equal(calculateTrainScheduleStats(stops, distances).segments[0]!.distanceKm, 10.25);
});

test('schedule statistics cover empty and single-stop trains, missing distance and zero running time', () => {
  const empty = { segments: [], totalDistanceKm: 0, totalMinutes: 0 };
  assert.deepEqual(calculateTrainScheduleStats([], [99]), empty);
  assert.deepEqual(calculateTrainScheduleStats([{ arrive: 0, leave: 10 }], [99]), empty);
  assert.deepEqual(calculateTrainScheduleStats([{ arrive: 0, leave: 0 }, { arrive: 0, leave: 0 }], []), {
    segments: [{ distanceKm: 0, runningMinutes: 0, averageSpeedKmh: null }], totalDistanceKm: 0, totalMinutes: 0,
  });
});

function statisticsFixture(): TrainRecord[] {
  return [
    { id: 'CR:G1', name: 'G1', network: 'CR', level: 'DC', prefix: 'G', highSpeed: 1,
      stops: [
        { stationId: 'CR:A', station: '同名站', arrive: 1430, leave: 1435 },
        { stationId: 'CR:B', station: '乙', arrive: 1450, leave: 1455 },
        { stationId: 'CR:A', station: '同名站', arrive: 1485, leave: 1490 },
      ],
      route: { paths: [[[0, 3], [1, 0], [2, 3]], [[2, 3], [3, 0], [4, 2]]], dists: [10.25, 30.75] },
    },
    { id: 'CR:K1', name: 'K1', network: 'CR', level: 'PS', prefix: 'K', highSpeed: 0,
      stops: [
        { stationId: 'CR:A', station: '同名站', arrive: 0, leave: 0 },
        { stationId: 'CR:C', station: '丙', arrive: 120, leave: 120 },
      ], route: { paths: [[[0, 2], [1, 0], [2, 2]]], dists: [100] },
    },
    { id: 'TR:1', name: '1', network: 'TR', level: 'QJ', route: null,
      stops: [{ stationId: 'TR:A', station: '同名站', arrive: 0, leave: 0 }] },
    { id: 'THSR:1', name: '1', network: 'THSR', level: 'THSR', stops: [] },
  ];
}

test('dataset statistics include unrouted types and stations, distinguish station identities and own their results', () => {
  const trains = statisticsFixture();
  const before = structuredClone(trains);
  const report = analyzeTrainStatistics(new Map(trains.map(train => [train.id, train])).values());
  assert.equal(report.trainCount, 4);
  assert.equal(report.routedTrainCount, 2);
  assert.equal(report.stationCount, 4);
  assert.deepEqual(report.networks, [
    { network: 'CR', trainCount: 2, prefixes: [{ code: 'G', count: 1 }, { code: 'K', count: 1 }], levels: [{ code: 'DC', count: 1 }, { code: 'PS', count: 1 }] },
    { network: 'THSR', trainCount: 1, prefixes: [], levels: [{ code: 'THSR', count: 1 }] },
    { network: 'TR', trainCount: 1, prefixes: [], levels: [{ code: 'QJ', count: 1 }] },
  ]);
  assert.deepEqual(report.stations, [
    { stationId: 'CR:A', stationName: '同名站', trainCount: 2 },
    { stationId: 'CR:B', stationName: '乙', trainCount: 1 },
    { stationId: 'CR:C', stationName: '丙', trainCount: 1 },
    { stationId: 'TR:A', stationName: '同名站', trainCount: 1 },
  ]);
  assert.deepEqual(report.leastServedStations, [
    { stationId: 'CR:B', stationName: '乙', trainCount: 1 },
    { stationId: 'CR:C', stationName: '丙', trainCount: 1 },
    { stationId: 'TR:A', stationName: '同名站', trainCount: 1 },
    { stationId: 'CR:A', stationName: '同名站', trainCount: 2 },
  ]);
  const highSpeed = report.groups[1]!;
  assert.deepEqual(highSpeed.stations, [
    { stationId: 'CR:A', stationName: '同名站', trainCount: 1 },
    { stationId: 'CR:B', stationName: '乙', trainCount: 1 },
  ]);
  assert.deepEqual(report.groups[0]!.stations, [
    { stationId: 'CR:A', stationName: '同名站', trainCount: 1 },
    { stationId: 'CR:C', stationName: '丙', trainCount: 1 },
    { stationId: 'TR:A', stationName: '同名站', trainCount: 1 },
  ], '分组车次数量包含无线路车次，同一车次重复停靠只计一次');
  assert.equal(highSpeed.trainCount, 1);
  assert.equal(report.groups[0]!.trainCount, 1);
  assert.equal(highSpeed.rankings.durationMinutes.highest[0]!.value, 50);
  assert.equal(highSpeed.rankings.distanceKm.highest[0]!.value, 41);
  assert.ok(Math.abs(highSpeed.rankings.averageSpeedKmh.highest[0]!.value - 49.2) < 1e-10);
  assert.equal(highSpeed.rankings.reversalCount.highest[0]!.value, 2);
  assert.equal(highSpeed.rankings.reversalCount.lowest[0]!.value, 2);
  assert.deepEqual(highSpeed.rankings.segmentSpeedKmh.highest.map(entry => [entry.segmentIndex, entry.value]), [[1, 61.5], [0, 41]]);
  assert.equal(highSpeed.rankings.segmentSpeedKmh.highest[0]!.fromStationId, 'CR:B');
  assert.equal(highSpeed.rankings.segmentSpeedKmh.highest[0]!.toStationId, 'CR:A');
  assert.deepEqual(trains, before);
  assert.equal(Object.isFrozen(trains[0]!.stops), false);
  report.networks[0]!.levels[0]!.count = 999;
  report.stations[0]!.trainCount = 999;
  assert.equal(highSpeed.stations[0]!.trainCount, 1, '分组车站排行与全量排行互不影响');
  assert.equal(report.leastServedStations.find(station => station.stationId === 'CR:A')!.trainCount, 2);
  highSpeed.rankings.stopCount.highest[0]!.trainName = '改写';
  assert.equal(highSpeed.rankings.stopCount.lowest[0]!.trainName, 'G1');
  assert.deepEqual(analyzeTrainStatistics(trains), analyzeTrainStatistics(before));
});

test('dataset rankings bound both ends, order ties by identity and exclude non-positive or non-finite speeds', () => {
  const base = statisticsFixture()[1]!;
  const trains: TrainRecord[] = [3, 2, 1, 0].map(index => ({ ...base, id: `CR:${index}`,
    stops: [base.stops[0]!, { ...base.stops[1]!, arrive: index * 30, leave: index * 30 }],
    route: { paths: [], dists: [index === 3 ? Infinity : 60] },
  }));
  const report = analyzeTrainStatistics(trains, { rankingLimit: 2, stationLimit: 1 });
  const rankings = report.groups[0]!.rankings;
  assert.deepEqual(rankings.stopCount.highest.map(entry => entry.trainId), ['CR:0', 'CR:1']);
  assert.deepEqual(rankings.stopCount.lowest.map(entry => entry.trainId), ['CR:0', 'CR:1']);
  assert.deepEqual(rankings.averageSpeedKmh.highest.map(entry => [entry.trainId, entry.value]), [['CR:1', 120], ['CR:2', 60]]);
  assert.deepEqual(rankings.averageSpeedKmh.lowest.map(entry => [entry.trainId, entry.value]), [['CR:2', 60], ['CR:1', 120]]);
  assert.deepEqual(rankings.segmentSpeedKmh.highest.map(entry => entry.trainId), ['CR:1', 'CR:2']);
  assert.equal(report.stations.length, 1);
  assert.equal(report.stations[0]!.trainCount, 4);
  assert.equal(report.stationCount, 2);
  assert.equal(report.leastServedStations.length, 1);
  assert.deepEqual(analyzeTrainStatistics([...trains].reverse(), { rankingLimit: 2, stationLimit: 1 }), report);
});

test('dataset statistics handle empty input and zero limits and reject invalid limits', () => {
  const empty = analyzeTrainStatistics([]);
  assert.equal(empty.trainCount, 0);
  assert.deepEqual(empty.stations, []);
  assert.deepEqual(empty.leastServedStations, []);
  assert.deepEqual(empty.networks, []);
  for (const group of empty.groups) {
    assert.equal(group.trainCount, 0);
    for (const ranking of Object.values(group.rankings)) assert.deepEqual(ranking, { highest: [], lowest: [] });
  }
  const report = analyzeTrainStatistics(statisticsFixture(), { rankingLimit: 0, stationLimit: 0 });
  assert.equal(report.trainCount, 4);
  assert.deepEqual(report.stations, []);
  assert.deepEqual(report.leastServedStations, []);
  assert.deepEqual(report.groups[1]!.rankings.stopCount.highest, []);
  for (const value of [-1, 0.5, NaN, Infinity]) {
    assert.throws(() => analyzeTrainStatistics([], { rankingLimit: value }), RangeError);
    assert.throws(() => analyzeTrainStatistics([], { stationLimit: value }), RangeError);
  }
});

test('dataset statistics provide independent highest and lowest fifty entries for expansion, including reversals and stations', () => {
  const base = statisticsFixture()[1]!;
  const trains: TrainRecord[] = Array.from({ length: 60 }, (_, index) => {
    const code = String(index + 1).padStart(2, '0');
    return { ...base, id: `CR:T${code}`, name: `T${code}`,
      stops: [base.stops[0]!, { ...base.stops[1]!, stationId: `CR:S${code}`, station: `车站${code}`, arrive: index + 1, leave: index + 1 }],
      route: { paths: [[[0, index % 2 === 0 ? 2 : 3], [0, 0], [1, 2]]], dists: [index + 1] },
    };
  });
  const report = analyzeTrainStatistics(trains, { rankingLimit: 50, stationLimit: 50 });
  const group = report.groups[0]!;
  for (const ranking of Object.values(group.rankings)) {
    assert.equal(ranking.highest.length, 50);
    assert.equal(ranking.lowest.length, 50);
  }
  assert.deepEqual(group.rankings.durationMinutes.highest.map(entry => entry.value), Array.from({ length: 50 }, (_, index) => 60 - index));
  assert.deepEqual(group.rankings.durationMinutes.lowest.map(entry => entry.value), Array.from({ length: 50 }, (_, index) => index + 1));
  assert.equal(group.rankings.reversalCount.highest[0]!.value, 1);
  assert.equal(group.rankings.reversalCount.lowest[0]!.value, 0);
  assert.equal(report.stations.length, 50);
  assert.equal(report.leastServedStations.length, 50);
  assert.equal(report.stations[0]!.trainCount, 60);
  assert.ok(report.leastServedStations.every(station => station.trainCount === 1));
  assert.equal(report.leastServedStations[49]!.stationId, 'CR:S50');
  assert.equal(report.stationCount, 61);
});
