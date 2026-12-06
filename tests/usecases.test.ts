import type { PresentedTransferResult as TransferResultItem } from '../src/presentation/transferTypes.ts';
import { buildDisplayPathSelection, buildMergedTimelineItems } from '../src/presentation/route.ts';
import type { RouteDisplayModes } from '../src/presentation/routeTypes.ts';
import { withTemporaryRailgoSelection } from '../src/presentation/temporaryRailgoGeometry.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Coord2D, MWay, RoutePathItem } from '../core/types.ts';

import {
  buildRailSearchResult,
  buildRouteSearchResult,
  buildStationSearchResult,
  buildTrainPreviewSelection,
  buildTrainSearchResult,
  buildWaySearchResult,
} from '../src/features/search/searchUseCases.ts';
import { createFixtureCore } from './helpers/core.ts';
import { getNodeConnectionsForDisplay } from '../src/features/search/railwayViewModels.ts';
import { owned } from '../core/internal/runtime.ts';
import { ensureRouteCore } from '../core/runtime.ts';
import { buildTransferCalcOptions } from '../src/features/transfer/transfer.viewmodels.ts';
import { buildExpandedTransferPreview, buildTransferCalculationResult } from '../src/features/transfer/transferUseCases.ts';
import { queryTrainsByWayPoint, type CoreRuntime } from '../core/index.ts';
import type { TrainFilterMap, TrainRecord } from '../core/types.ts';

function createCoreFixture(params: {
  rail?: Partial<CoreRuntime['rail']>;
  trains?: CoreRuntime['trains'];
} = {}): CoreRuntime {
  return createFixtureCore({
    data: { ways: [], stations: {} },
    nodesArray: [], waysMap: new Map(), stationsById: new Map(), stationNodes: new Map(),
    ...params.rail,
    trains: params.trains ?? null,
  });
}

/**
 * 功能：创建含两条相邻线路和停站时刻的查询运行时，初始不构建 route。
 * 输入：是否提供已发布的列车路径；输出：每次独立的 core。
 * 副作用：无；甲乙间测试线连接乙丙间支线，用于验证图详情与寻路一致性。
 */
function createLazyRouteFixture(publishedRoute = true, extraTrainFields: Record<string, unknown> = {}): CoreRuntime {
  const nodes: Coord2D[] = [[0, 0], [1000, 0], [2000, 0]];
  const train: TrainRecord = {
    ...extraTrainFields,
    id: 'CR:K1', name: 'K1', network: 'CR', highSpeed: 0,
    stops: [
      { stationId: 'CR:甲站', station: '甲站', arrive: 0, leave: 0 },
      { stationId: 'CR:乙站', station: '乙站', arrive: 10, leave: 10 },
      { stationId: 'CR:丙站', station: '丙站', arrive: 20, leave: 20 },
    ],
  };
  if (publishedRoute) train.route = { paths: [[[10, 0]], [[11, 0]]], dists: [1, 1] };
  return createCoreFixture({
    rail: {
      nodesArray: nodes,
      waysMap: new Map([
        [10, { tags: { name: '测试线' }, endpos: [[0, 0], [1, 180]], len: 1,
          ways: [{ nodes: [nodes[0]!, nodes[1]!], tag: 'N' }] }],
        [11, { tags: { name: '支线' }, endpos: [[1, 0], [2, 180]], len: 1,
          ways: [{ nodes: [nodes[1]!, nodes[2]!], tag: 'N' }] }],
      ]),
      stationsById: new Map([
        ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: nodes[0]!, nodes: [0] }],
        ['CR:乙站', { id: 'CR:乙站', name: '乙站', pos: nodes[1]!, nodes: [1] }],
        ['CR:丙站', { id: 'CR:丙站', name: '丙站', pos: nodes[2]!, nodes: [2] }],
      ]),
      stationNodes: new Map([[0, 'CR:甲站'], [1, 'CR:乙站'], [2, 'CR:丙站']]),
    },
    trains: { trainsMap: new Map([['CR:K1', train]]), trainIdsByName: new Map([['K1', ['CR:K1']]]) },
  });
}

test('the timeline attaches the timetable to the scheduled reversal after passing the same station', () => {
  const modes: RouteDisplayModes = [[], [], [
    ['s', '甲', 'CR:甲'], ['p', '乙', 'CR:乙'], ['sr', '乙', 'CR:乙'], ['s', '丙', 'CR:丙'],
  ]];
  const items = buildMergedTimelineItems(modes, 2, [
    { station: '甲', stationId: 'CR:甲', arrive: 0, leave: 0 },
    { station: '乙', stationId: 'CR:乙', arrive: 10, leave: 28 },
    { station: '丙', stationId: 'CR:丙', arrive: 40, leave: 40 },
  ]);
  assert.deepEqual(items, [
    { type: 's', name: '甲', isStop: true, arrive: 0, leave: 0 },
    { type: 'p', name: '乙', isStop: false },
    { type: 'sr', name: '乙', isStop: true, arrive: 10, leave: 28 },
    { type: 's', name: '丙', isStop: true, arrive: 40, leave: 40 },
  ]);
});

test('buildDisplayPathSelection returns expanded nodes, arrow groups and deduped labels', () => {
  const core = createCoreFixture({
    rail: {
      nodesArray: [
        [0, 0],
        [1000, 0],
        [2000, 0],
      ],
      stationsById: new Map([
        ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: [0, 0], nodes: [0] }],
        ['CR:乙站', { id: 'CR:乙站', name: '乙站', pos: [2000, 0], nodes: [2] }],
      ]),
      waysMap: new Map([
        [10, {
          tags: {},
          endpos: [[0, 0], [2, 0]],
          len: 2,
          ways: [{ nodes: [[0, 0], [1000, 0], [2000, 0]], tag: 'N' }],
        }],
      ]),
    },
  });

  const selection = buildDisplayPathSelection({
    core,
    stops: ['CR:甲站', 'CR:乙站', 'CR:甲站'],
    paths: [[[10, 0]]],
    showDirectionArrow: true,
    stopColorMap: {
      'CR:甲站': '#f00',
      'CR:乙站': '#0f0',
    },
  });

  assert.deepEqual(selection.missingStops, []);
  assert.deepEqual(selection.expandedNodes, [
    [0, 0],
    [1000, 0],
    [2000, 0],
  ]);
  assert.deepEqual(selection.arrowGroups, [
    {
      nodes: [
        [0, 0],
        [1000, 0],
        [2000, 0],
      ],
    },
  ]);
  assert.strictEqual(selection.arrowGroups[0]?.nodes, selection.expandedNodes);
  assert.deepEqual(
    selection.labeledStops.map((stop: { name: string; pointStrokeColor?: string }) => ({
      name: stop.name,
      pointStrokeColor: stop.pointStrokeColor,
    })),
    [
      { name: '甲站', pointStrokeColor: '#f00' },
      { name: '乙站', pointStrokeColor: '#0f0' },
    ],
  );
});

test('path selection preserves independent arrow directions for custom highlight groups', () => {
  const core = createCoreFixture({ rail: { waysMap: new Map([[0, {
    tags: {}, endpos: [[0, 0], [1, 0]], len: 1,
    ways: [{ nodes: [[0, 0], [1, 0]], tag: 'N' }],
  }]]) } });
  const forward: RoutePathItem[][] = [[[0, 0]]];
  const backward: RoutePathItem[][] = [[[0, 1]]];
  const selection = buildDisplayPathSelection({
    core,
    stops: [],
    paths: forward,
    showDirectionArrow: true,
    highlightGroups: [
      { paths: forward, color: 'red' },
      { paths: backward, color: 'blue' },
    ],
  });

  assert.deepEqual(selection.arrowGroups, [
    { nodes: [[0, 0], [1, 0]] },
    { nodes: [[1, 0], [0, 0]] },
  ]);
  assert.strictEqual(selection.arrowGroups[0]?.nodes, selection.expandedNodes);
  assert.deepEqual(selection.highlightGroups.map((group) => group.color), ['red', 'blue']);
  assert.deepEqual(buildDisplayPathSelection({ core, stops: [], paths: forward }).arrowGroups, []);
});

test('buildWaySearchResult exposes all unique source OSM way IDs for clicked ways', () => {
  const core = createCoreFixture({
    rail: {
      waysMap: new Map([
        [7, {
          tags: { name: '测试线' },
          endpos: [[0, 90], [1, 270]],
          len: 1,
          ways: [{ nodes: [[0, 0], [1000, 0]], tag: 'N' }],
          osmWayIds: [123456, 789012, 123456],
        }],
      ]),
    },
    trains: {
      trainsMap: new Map([
        ['CR:G1', {
          id: 'CR:G1',
          name: 'G1',
          type: 'CR400AF',
          network: 'CR',
          stops: [
            { stationId: 'CR:甲站', station: '甲站', arrive: 0, leave: 0 },
            { stationId: 'CR:乙站', station: '乙站', arrive: 10, leave: 10 },
          ],
          route: {
            paths: [[[7, 0]]],
            dists: [1],
          },
        }],
      ]),
      trainIdsByName: new Map([['G1', ['CR:G1']]]),
    },
  });

  const result = buildWaySearchResult({ core, wayIds: [7] });

  assert.ok(result.infoPayload);
  assert.deepEqual(result.infoPayload.osmWayIds, [123456, 789012]);
  assert.equal(result.infoPayload.trains[0]?.type, 'CR400AF');
});

test('way detail merges parallel-track trains by ID and counts their directions relative to the selected track', () => {
  const track = (start: Coord2D, end: Coord2D, startId: number, endId: number): MWay => ({
    tags: { name: '测试线' }, len: 1,
    endpos: [[startId, 180], [endId, 0]], ways: [{ tag: 'N', nodes: [start, end] }],
  });
  const makeTrain = (name: string, departure: number, path: RoutePathItem[]): TrainRecord => ({
    id: `CR:${name}`, name, network: 'CR', type: 'CR400AF',
    stops: [
      { stationId: 'CR:甲', station: '甲', arrive: departure, leave: departure },
      { stationId: 'CR:乙', station: '乙', arrive: departure + 20, leave: departure + 20 },
    ],
    route: { paths: [path], dists: [path.length] },
  });
  const trains = [
    makeTrain('G1', 100, [[7, 0]]),
    makeTrain('G2', 40, [[8, 0], [9, 1]]),
    makeTrain('G3', 70, [[8, 0], [7, 0]]),
  ];
  const core = createCoreFixture({
    rail: { waysMap: new Map([
      [7, { ...track([0, 0], [1000, 0], 0, 1), neighbour: [8, 9, 8, 999, 7] }],
      [8, track([1000, 10], [0, 10], 3, 2)],
      [9, track([0, 20], [1000, 20], 4, 5)],
    ]) },
    trains: {
      trainsMap: new Map(trains.map((train) => [train.id, train])), trainIdsByName: new Map(),
    },
  });
  const point: Coord2D = [250, 0];
  assert.equal(queryTrainsByWayPoint(core, 7, point).trainsWithNeighbours, undefined);

  const detail = buildWaySearchResult({ core, wayIds: [7], selectedCoordinate: point }).infoPayload;
  assert.deepEqual(detail?.trains.map((train) => train.name), ['G3', 'G1']);
  assert.deepEqual(detail?.trainDirectionCounts.map(({ angle, count }) => [angle, count]), [[180, 0], [0, 2]]);
  const combined = detail?.trainsWithNeighbours;
  assert.deepEqual(combined?.trains.map(({ name, passTime, directionAngle }) => [name, passTime, directionAngle]), [
    ['G2', 48, 180], ['G3', 83, 0], ['G1', 105, 0],
  ]);
  assert.deepEqual(combined?.trainDirectionCounts.map(({ angle, count }) => [angle, count]), [[180, 2], [0, 2]]);
  assert.deepEqual(queryTrainsByWayPoint(core, 7, null, { includeNeighbours: true }).trainsWithNeighbours
    ?.map(({ name, passTime }) => [name, passTime]), [['G1', null], ['G2', null], ['G3', null]]);
});

test('rail and way details use endpoint data without building the route graph', () => {
  const core = createLazyRouteFixture();
  const eager = createLazyRouteFixture();
  ensureRouteCore(owned(eager).core);
  buildRailSearchResult({ core, railName: '不存在的线' });
  buildWaySearchResult({ core, wayIds: [999] });
  assert.equal(owned(core).core.route, null);

  const railResult = buildRailSearchResult({ core, railName: '测试线' });
  assert.deepEqual(railResult, buildRailSearchResult({ core: eager, railName: '测试线' }));
  assert.ok(railResult.railView.adjacencyList['CR:乙站']?.includes('CR:甲站'));
  assert.equal(owned(core).core.route, null);
  const wayResult = buildWaySearchResult({ core, wayIds: [10] });
  assert.deepEqual(wayResult, buildWaySearchResult({ core: eager, wayIds: [10] }));
  assert.ok(wayResult.infoPayload?.endpos.some((endpoint) => endpoint[2].some((edge) => edge.nxt_wayId === 11)));
  assert.equal(owned(core).core.route, null);
});

test('display connections include physical freight links and isolate cached endpoint indexes', () => {
  const nodes: Coord2D[] = [[0, 0], [1000, 0], [2000, 0]];
  const core = createCoreFixture({ rail: {
    nodesArray: nodes,
    waysMap: new Map([
      [10, { tags: { name: '测试线' }, endpos: [[0, 15], [1, 195]], len: 1,
        ways: [{ tag: 'N', nodes: [nodes[0]!, nodes[1]!] }] }],
      [11, { tags: { name: '大秦线' }, endpos: [[1, 180], [2, 0]], len: 1,
        ways: [{ tag: 'N', nodes: [nodes[1]!, nodes[2]!] }] }],
      [12, { tags: { name: '渡线名称', service: 'crossover' }, endpos: [[1, 90], [2, 270]], len: 1,
        ways: [{ tag: 'N', nodes: [nodes[1]!, nodes[2]!] }] }],
    ]),
  } });
  const detail = buildWaySearchResult({ core, wayIds: [10] });
  assert.deepEqual(detail.infoPayload?.endpos.find(([node]) => node === 1)?.[2], [
    { nxt_wayId: 11, name: '大秦线', angin: 180 },
    { nxt_wayId: 12, name: '', angin: 90 },
  ]);
  assert.equal(owned(core).core.route, null);
  const first = getNodeConnectionsForDisplay(core.rail.waysMap, [1, 99]);
  const second = getNodeConnectionsForDisplay(core.rail.waysMap, [1]);
  assert.strictEqual(first.get(1), second.get(1));
  assert.ok(Object.isFrozen(first.get(1)));
  assert.ok(Object.isFrozen(first.get(1)![0]));
  assert.deepEqual(first.get(99), []);
  (first as Map<number, unknown>).clear();
  assert.equal(getNodeConnectionsForDisplay(core.rail.waysMap, [1]).get(1)?.length, 3);
  const changed = new Map([[11, { ...core.rail.waysMap.get(11)!, tags: { name: '另一条线路' } }]]);
  assert.equal(getNodeConnectionsForDisplay(changed, [1]).get(1)?.[0]?.name, '另一条线路');
  assert.deepEqual([...getNodeConnectionsForDisplay(core.rail.waysMap, [])], []);
});

test('valid route searches lazily cache their graph and preserve eager search results', () => {
  const core = createLazyRouteFixture();
  const eager = createLazyRouteFixture();
  ensureRouteCore(owned(eager).core);
  assert.ok(buildRouteSearchResult({ core, stopsText: '未知站 丙站', routeCalcLevel: 'P' }).errorText);
  assert.equal(owned(core).core.route, null);
  const params = { stopsText: '甲站 丙站', routeCalcLevel: 'P' };
  const result = buildRouteSearchResult({ core, ...params });
  assert.ok(result.infoPayload);
  assert.deepEqual(result, buildRouteSearchResult({ core: eager, ...params }));
  const route = owned(core).core.route;
  assert.ok(route);
  assert.deepEqual(buildRouteSearchResult({ core, ...params }), result);
  assert.strictEqual(owned(core).core.route, route);
});

test('disconnected CR and TR searches return no route and zero transfer plans while local journeys still work', () => {
  const stationIds = ['CR:甲', 'CR:乙', 'TR:丙', 'TR:丁'];
  const nodes: Coord2D[] = [[0, 0], [1000, 0], [1000000, 1000000], [1001000, 1000000]];
  const ways = new Map<number, MWay>([0, 1].map((index) => [index, {
    tags: { name: `测试线${index}` }, len: 1,
    endpos: [[index * 2, 0], [index * 2 + 1, 180]],
    ways: [{ tag: 'N', nodes: nodes.slice(index * 2, index * 2 + 2) }],
  }]));
  const trains: TrainRecord[] = ['CR', 'TR'].map((network, index) => ({
    id: `${network}:1`, name: '1', network,
    level: index === 0 ? 'G' : 'ZQ',
    stops: stationIds.slice(index * 2, index * 2 + 2).map((stationId, stopIndex) => ({
      stationId, station: stationId.slice(3), arrive: 480 + stopIndex * 30, leave: 480 + stopIndex * 30,
    })),
    route: { paths: [[[index, 0]]], dists: [1] },
  }));
  const core = createCoreFixture({ rail: {
    nodesArray: nodes, waysMap: ways,
    stationsById: new Map(stationIds.map((id, index) => [id, {
      id, name: id.slice(3), pos: nodes[index]!, nodes: [index],
    }])),
    stationNodes: new Map(stationIds.map((id, index) => [index, id])),
  }, trains: {
    trainsMap: new Map(trains.map((train) => [train.id, train])),
    trainIdsByName: new Map([['1', trains.map((train) => train.id)]]),
  } });
  const transfer = (fromStationInput: string, toStationInput: string) => buildTransferCalculationResult({
    core, fromStationInput, toStationInput, startTimeInput: 480, calcWidthInput: 3,
    transferTimeInput: 15, crossStationSpeedKmhInput: 30, routeIdModeInput: 'city',
    trainFilter: {}, formatDurationCompact: String,
  });
  for (const [from, to] of [['CR:甲', 'TR:丁'], ['TR:丙', 'CR:乙']]) {
    for (const routeCalcLevel of ['P', 'DC']) {
      assert.deepEqual(buildRouteSearchResult({ core, stopsText: `${from} ${to}`, routeCalcLevel }), { errorText: '没有找到路径' });
    }
    const result = transfer(from!, to!);
    assert.equal(result.errorText, undefined);
    assert.deepEqual(result.infoPayload?.result, []);
  }
  assert.equal(owned(core).core.route, null, 'disconnected networks must be rejected before building the weighted route graph');
  for (const [from, to] of [['CR:甲', 'CR:乙'], ['TR:丙', 'TR:丁']]) {
    assert.ok(buildRouteSearchResult({ core, stopsText: `${from} ${to}`, routeCalcLevel: 'P' }).pathSelection);
    assert.ok(transfer(from!, to!).infoPayload?.result.length);
  }
});

test('published train paths avoid graph creation while missing paths compute lazily', () => {
  const query = {
    trainReference: 'K1', trainTableFilter: {},
    formatDuration: String, formatDurationCompact: String,
  };
  const published = createLazyRouteFixture();
  assert.ok(buildTrainSearchResult({ core: published, ...query }).infoPayload);
  assert.ok(buildTrainPreviewSelection({ core: published, trainReference: 'K1' }));
  assert.equal(owned(published).core.route, null);

  const input = createLazyRouteFixture(false);
  const missingNodes = createFixtureCore({ ...input.rail, stationsById: new Map([...input.rail.stationsById].filter(([id]) => id !== 'CR:乙站')), trains: input.trains });
  assert.match(buildTrainSearchResult({ core: missingNodes, ...query }).errorText || '', /停站缺少节点/);
  assert.equal(owned(missingNodes).core.route, null);

  const core = createLazyRouteFixture(false);
  const eager = createLazyRouteFixture(false);
  ensureRouteCore(owned(eager).core);
  const result = buildTrainSearchResult({ core, ...query });
  assert.ok(result.infoPayload);
  assert.deepEqual(result, buildTrainSearchResult({ core: eager, ...query }));
  const route = owned(core).core.route;
  assert.ok(route);
  assert.ok(buildTrainPreviewSelection({ core, trainReference: 'K1' }));
  assert.strictEqual(owned(core).core.route, route);
});

test('TEMP_RAILGO_GEOMETRY queries keep only the train identity and build comparisons when displayed', () => {
  const geometry = { projection: 'EPSG:3857', coordinates: [[100, 200], [300, 400]] };
  const core = createLazyRouteFixture(true, { __temporaryRailgoGeometry: geometry });
  const query = { core, trainReference: 'K1', trainTableFilter: {}, formatDuration: String, formatDurationCompact: String };
  const result = buildTrainSearchResult(query);
  const details = result.pathSelection!;
  const preview = buildTrainPreviewSelection(query)!;
  assert.equal(details.trainId, 'CR:K1');
  assert.equal(preview.trainId, details.trainId);
  assert.equal(result.infoPayload!.trainId, details.trainId);
  for (const payload of [details, preview, result.infoPayload!]) {
    assert.equal('temporaryRailgoLines' in payload, false);
    assert.equal('temporaryRailgoComparison' in payload, false);
    assert.equal('temporaryRailgoSelection' in payload, false);
  }
  const train = core.trains!.trainsMap.get(details.trainId)!;
  const displayed = withTemporaryRailgoSelection(details, train, core.rail.waysMap);
  assert.deepEqual(displayed.temporaryRailgoLines, [geometry.coordinates]);
  assert.ok(displayed.temporaryRailgoComparison!.maxMeters > 0);
  const compactCore = createLazyRouteFixture(true, { __temporaryRailgoGeometry: {
    projection: 'EPSG:3857', coordinateEncoding: 'flat-xy-v1', coordinates: geometry.coordinates.flat(),
  } });
  const compactSelection = buildTrainPreviewSelection({ core: compactCore, trainReference: 'K1' })!;
  const compactDisplayed = withTemporaryRailgoSelection(compactSelection,
    compactCore.trains!.trainsMap.get(compactSelection.trainId!)!, compactCore.rail.waysMap);
  assert.deepEqual(compactDisplayed.temporaryRailgoLines, displayed.temporaryRailgoLines);
  assert.deepEqual(compactDisplayed.temporaryRailgoComparison, displayed.temporaryRailgoComparison);
  assert.notStrictEqual(displayed.temporaryRailgoComparison,
    withTemporaryRailgoSelection(preview, train, core.rail.waysMap).temporaryRailgoComparison, '高亮时重新计算，不按车次缓存');
  const forbiddenWays = new Proxy(new Map<number, MWay>(), { get: () => { throw new Error('不应访问 OSM 路径'); } });
  const withoutReference = { ...train, __temporaryRailgoGeometry: undefined };
  assert.strictEqual(withTemporaryRailgoSelection(details, withoutReference, forbiddenWays), details);
  const baseline = buildTrainSearchResult({ ...query, core: createLazyRouteFixture() }).pathSelection!;
  assert.deepEqual(details.highlightGroups, baseline.highlightGroups);
  assert.deepEqual(details.arrowGroups, baseline.arrowGroups);
  assert.deepEqual(details.labeledStops, baseline.labeledStops);
  assert.equal(owned(core).core.route, null, '参考几何不应触发寻路');
  for (const invalid of [null, { projection: 'GCJ-02', coordinates: geometry.coordinates },
    { projection: 'EPSG:3857', coordinates: [[1, 2]] },
    { projection: 'EPSG:3857', coordinates: [[1, 2], [NaN, 3]] },
    { projection: 'EPSG:3857', coordinateEncoding: 'flat-xy-v1', coordinates: [1, 2] },
    { projection: 'EPSG:3857', coordinateEncoding: 'flat-xy-v1', coordinates: [1, 2, 3, 4, 5] },
    { projection: 'EPSG:3857', coordinateEncoding: 'flat-xy-v1', coordinates: [1, 2, 3, Infinity] },
    { projection: 'EPSG:3857', coordinateEncoding: 'unknown', coordinates: geometry.coordinates }]) {
    const input = createLazyRouteFixture(true, { __temporaryRailgoGeometry: invalid });
    const selection = buildTrainPreviewSelection({ core: input, trainReference: 'K1' })!;
    assert.equal(withTemporaryRailgoSelection(selection, input.trains!.trainsMap.get(selection.trainId!)!, input.rail.waysMap).temporaryRailgoLines, undefined);
  }
});

test('buildStationSearchResult returns a readable error when no train matches the ordered stations', () => {
  const core = createCoreFixture({
    rail: {
      stationsById: new Map([
        ['CR:北京南', { id: 'CR:北京南', name: '北京南', pos: [0, 0] }],
        ['CR:济南西', { id: 'CR:济南西', name: '济南西', pos: [1000, 0] }],
      ]),
    },
    trains: {
      trainsMap: new Map(),
      trainIdsByName: new Map(),
    },
  });

  assert.deepEqual(
    buildStationSearchResult({
      core,
      stations: [['北京南'], ['济南西']],
    }),
    { errorText: '未找到按顺序经过「北京南 → 济南西」的列车' },
  );
});

test('buildExpandedTransferPreview preserves other trains and the final cross-station leg', () => {
  const trainA: TrainRecord = {
    id: 'CR:T1',
    name: 'T1',
    network: 'CR',
    stops: [
      { stationId: 'CR:甲站', station: '甲站', arrive: 0, leave: 0 },
      { stationId: 'CR:乙站', station: '乙站', arrive: 10, leave: 10 },
      { stationId: 'CR:丙站', station: '丙站', arrive: 20, leave: 20 },
    ],
    route: {
      paths: [
        [[10, 0]],
        [[11, 0]],
      ],
      dists: [1, 1],
    },
  };
  const trainB: TrainRecord = {
    id: 'CR:T2',
    name: 'T2',
    network: 'CR',
    stops: [
      { stationId: 'CR:丙站', station: '丙站', arrive: 30, leave: 30 },
      { stationId: 'CR:丁站', station: '丁站', arrive: 40, leave: 40 },
    ],
    route: {
      paths: [
        [[12, 0]],
      ],
      dists: [1],
    },
  };
  const core = createCoreFixture({
    trains: {
      trainsMap: new Map([
        ['CR:T1', trainA],
        ['CR:T2', trainB],
      ]),
      trainIdsByName: new Map([
        ['T1', ['CR:T1']],
        ['T2', ['CR:T2']],
      ]),
    },
  });
  const transferInfo: TransferResultItem = {
    routeId: 'fixture',
    previewColors: ['#f00', '#00f'],
    crossStationTransfers: [{ fromStationId: 'CR:丁站', toStationId: 'CR:戊站', from: '丁站', to: '戊站',
      leave: 40, arrive: 50, distance: 1000, travelTime: 10, minimumTransferTime: 0 }],
    trains: [
      {
        trainId: 'CR:T1',
        trainName: 'T1',
        train: trainA,
        fromStationId: 'CR:乙站',
        toStationId: 'CR:丙站',
        from: '乙站',
        to: '丙站',
        fromId: 1,
        toId: 2,
        leave: 10,
        arrive: 20,
      },
      {
        trainId: 'CR:T2',
        trainName: 'T2',
        train: trainB,
        fromStationId: 'CR:丙站',
        toStationId: 'CR:丁站',
        from: '丙站',
        to: '丁站',
        fromId: 0,
        toId: 1,
        leave: 30,
        arrive: 40,
      },
    ],
  };

  const preview = buildExpandedTransferPreview({
    core,
    transferInfo,
    transferTrainItem: { trainId: 'CR:T1' },
  });

  assert.deepEqual(preview.stops, ['CR:甲站', 'CR:乙站', 'CR:丙站', 'CR:丁站', 'CR:戊站']);
  assert.deepEqual(preview.stationConnections, [['CR:丁站', 'CR:戊站']]);
  assert.deepEqual(preview.paths, [
    [[10, 0]],
    [[11, 0]],
    [[12, 0]],
  ]);
  assert.deepEqual(preview.pathGroups, [
    {
      paths: [
        [[10, 0]],
        [[11, 0]],
      ],
      color: '#f00',
      zIndex: 79,
    },
    {
      paths: [
        [[12, 0]],
      ],
      color: '#00f',
      zIndex: 51,
    },
  ]);
  assert.deepEqual(preview.stopColorMap, {
    'CR:甲站': '#f00',
    'CR:乙站': '#f00',
    'CR:丙站': '#f00',
    'CR:丁站': '#00f',
  });
});

test('buildTransferCalculationResult forwards transfer options without a legacy slack slot', () => {
  const captured: { current?: import('../core/index.ts').TransferRequest } = {};
  const core = createCoreFixture({
    rail: {
      stationNodes: new Map(),
      stationsById: new Map([
        ['CR:广州', { id: 'CR:广州', name: '广州', pos: [0, 0] }],
        ['CR:西安北', { id: 'CR:西安北', name: '西安北', pos: [1000, 0] }],
      ]),
    },
    trains: {
      trainsMap: new Map(),
      trainIdsByName: new Map(),
    },
  });
  const trainFilter: TrainFilterMap = {
    CR: { label: 'CR', active: true },
    TR: { label: 'TR', active: true },
    THSR: { label: 'THSR', active: true },
    G: { label: 'G', active: true },
    D: { label: 'D', active: true },
    C: { label: 'C', active: true },
    S: { label: 'S', active: true },
    Z: { label: 'Z', active: true },
    T: { label: 'T', active: true },
    K: { label: 'K', active: true },
    O: { label: '-', active: true },
    DC: { label: '动车', active: true },
    DJ: { label: '动集', active: true },
    PS: { label: '普速', active: true },
    ZQ: { label: '自強', active: true },
    LG: { label: '莒光', active: true },
    QJK: { label: '區間快', active: true },
    QJ: { label: '區間', active: true },
  };

  const result = buildTransferCalculationResult({
    core,
    fromStationInput: '广州',
    toStationInput: '西安北',
    startTimeInput: 8 * 60,
    calcWidthInput: 3,
    transferTimeInput: 15,
    crossStationSpeedKmhInput: 18,
    routeIdModeInput: 'station',
    trainFilter,
    formatDurationCompact: (minutes: number): string => `${minutes}m`,
    transferCalculateFn: (instance, request): [] => {
      assert.strictEqual(instance, core);
      captured.current = request;
      return [];
    },
  });

  assert.equal(result.errorText, undefined);
  assert.equal(result.infoPayload?.fromStation, '广州');
  assert.equal(result.infoPayload?.toStation, '西安北');
  assert.deepEqual(result.infoPayload?.fromStationIds, ['CR:广州']);
  assert.deepEqual(result.infoPayload?.toStationIds, ['CR:西安北']);
  const capturedArgs = captured.current;
  assert.ok(capturedArgs);
  assert.deepEqual(capturedArgs.fromStationIds, ['CR:广州']);
  assert.deepEqual(capturedArgs.toStationIds, ['CR:西安北']);
  assert.equal(capturedArgs.startTimeMinutes, 8 * 60);
  assert.equal(capturedArgs.minimumTransferMinutes, 15);
  assert.equal(capturedArgs.searchWidth, 3);
  assert.equal(capturedArgs.routeIdMode, 'station');
  assert.equal(capturedArgs.crossStationSpeedKmh, 18);
  assert.equal(capturedArgs.allowCrossStationTransfers, true);
});

test('disabled cross-station transfers ignore the retained speed draft and forward the switch to Core', () => {
  const core = createCoreFixture({ rail: { stationsById: new Map([
    ['A', { id: 'A', name: '甲', pos: [0, 0] }],
    ['B', { id: 'B', name: '乙', pos: [1000, 0] }],
  ]) } });
  let calls = 0;
  const calculate = (enabled: boolean, speed: number | string) => buildTransferCalculationResult({
    core, fromStationInput: '甲', toStationInput: '乙', startTimeInput: 480, calcWidthInput: 3,
    transferTimeInput: 15, crossStationSpeedKmhInput: speed, allowCrossStationTransfers: enabled,
    routeIdModeInput: 'city', trainFilter: {}, formatDurationCompact: String,
    transferCalculateFn: (_instance, request) => {
      calls++;
      assert.equal(request.allowCrossStationTransfers, enabled);
      assert.equal(request.crossStationSpeedKmh, enabled ? 18 : 30);
      return [];
    },
  });
  for (const draft of ['', 'bad speed', 0]) assert.equal(calculate(false, draft).errorText, undefined);
  assert.equal(calculate(true, '').errorText, '请填写完整的换乘参数');
  assert.equal(calculate(true, 0).errorText, '出站换乘速度需在 1-300 km/h 之间');
  assert.equal(calculate(true, 18).errorText, undefined);
  assert.equal(calls, 4);
});

test('buildTransferCalcOptions validates advanced transfer parameters', () => {
  assert.deepEqual(
    buildTransferCalcOptions('480', '15', '3', '24', 'station'),
    {
      errorText: null,
      options: {
        startTime: 480,
        transferTime: 15,
        calcWidth: 3,
        crossStationSpeedKmh: 24,
        routeIdMode: 'station',
      },
    },
  );
  assert.equal(
    buildTransferCalcOptions(480, 15, 3, 0, 'city').errorText,
    '出站换乘速度需在 1-300 km/h 之间',
  );
  assert.equal(buildTransferCalcOptions(480, 15, 3, 30, 'none').options?.routeIdMode, 'none');
  assert.equal(buildTransferCalcOptions(480, 15, 3, 30, 'invalid' as never).errorText, '路线标识粒度不合法');
});

test('transfer parameters reject cleared fields while preserving an explicit zero-minute connection', () => {
  for (const emptyValue of ['', '  ', '\t\n']) {
    for (let fieldIndex = 0; fieldIndex < 4; fieldIndex += 1) {
      const values: [number | string, number | string, number | string, number | string] = [480, 15, 3, 30];
      values[fieldIndex] = emptyValue;
      assert.deepEqual(buildTransferCalcOptions(...values, 'city'), {
        errorText: '请填写完整的换乘参数', options: null,
      });
    }
  }
  assert.equal(buildTransferCalcOptions(0, 0, 3, 30, 'city').options?.transferTime, 0);
  assert.equal(buildTransferCalcOptions('0', '0', '3', '30', 'city').options?.startTime, 0);
});

test('a cleared transfer time stops the use case before invoking the journey calculation', () => {
  const core = createCoreFixture({
    rail: {
      stationsById: new Map([
        ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
        ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
      ]),
    },
    trains: { trainsMap: new Map(), trainIdsByName: new Map() },
  });
  let calculations = 0;
  const result = buildTransferCalculationResult({
    core, fromStationInput: '甲', toStationInput: '乙',
    startTimeInput: 480, transferTimeInput: '', calcWidthInput: 3,
    crossStationSpeedKmhInput: 30, routeIdModeInput: 'city', trainFilter: {},
    formatDurationCompact: String,
    transferCalculateFn: () => { calculations += 1; return []; },
  });
  assert.deepEqual(result, { errorText: '请填写完整的换乘参数' });
  assert.equal(calculations, 0);
});
