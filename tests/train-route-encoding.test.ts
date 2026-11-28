/** 列车路径打包、共享段字典与正式归一化。 */
import { decodeTrainRoute, collectTrainRouteDirections, collectTrainRoutePathDirections, TRAIN_ROUTE_PATH_ENCODING, getTrainRouteEncoding, encodeTrainRoutePaths, decodeTrainRoutePaths, type TrainRouteEncoding, TRAIN_ROUTE_SEGMENT_ENCODING, prepareTrainRoutes, encodeTrainRouteSegmentDictionary } from '../core/codecs.ts';

import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService } from '../core/rules.ts';

import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeTrainScheduleData, type RawTrainScheduleMap } from '../core/normalize/trains.ts';

import type { StationsByIdMap } from '../core/types.ts';

// 路径打包
test('route encoding defaults to legacy tuples and rejects unknown metadata markers', () => {
  assert.equal(getTrainRouteEncoding({}), 'tuple');
  assert.equal(getTrainRouteEncoding({ metadata: { trainScheduleDate: '2026-10-01' } }), 'tuple');
  assert.equal(getTrainRouteEncoding({ metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING } }), TRAIN_ROUTE_PATH_ENCODING);
  for (const marker of ['tuple', 'other-v1', null, 1, false]) {
    assert.throws(() => getTrainRouteEncoding({ metadata: { routePathEncoding: marker } }), /未知列车路径编码/);
  }
  for (const root of [null, [], 'trains']) assert.throws(() => getTrainRouteEncoding(root), /根节点必须是对象/);
  for (const metadata of [null, [], 'id-kind-v1']) {
    assert.throws(() => getTrainRouteEncoding({ metadata }), /metadata 必须是对象/);
  }
});

test('packed route paths round-trip all direction and node markers without sharing mutable arrays', () => {
  const largestId = Math.floor(Number.MAX_SAFE_INTEGER / 4);
  const original: Array<Array<[number, number]>> = [
    [[0, 0], [0, 1], [7, 2], [7, 3], [largestId, 3]],
    [],
  ];
  const before = structuredClone(original);
  const packed = encodeTrainRoutePaths(original);
  assert.deepEqual(packed, [[0, 1, 30, 31, Number.MAX_SAFE_INTEGER], []]);
  assert.deepEqual(original, before);
  const first = decodeTrainRoutePaths(packed, TRAIN_ROUTE_PATH_ENCODING);
  const second = decodeTrainRoutePaths(packed, TRAIN_ROUTE_PATH_ENCODING);
  const legacyCopy = decodeTrainRoutePaths(original, 'tuple');
  assert.deepEqual(first, original);
  assert.deepEqual(legacyCopy, original);
  first[0]![0]![0] = 99;
  legacyCopy[0]![1]![1] = 99;
  assert.deepEqual(second, before);
  assert.deepEqual(original, before);
  assert.equal(packed[0]![0], 0);
});

test('encoding rejects invalid tuples and values that overflow the packed safe-integer range', () => {
  for (const item of [
    [1], [1, 0, 0], [-1, 0], [1.5, 0], [NaN, 0], [Infinity, 0],
    [1, -1], [1, 4], [1, 0.5], [1, '0'], [Number.MAX_SAFE_INTEGER + 1, 0],
  ]) {
    const paths = [[item]] as unknown as Array<Array<[number, number]>>;
    assert.throws(() => encodeTrainRoutePaths(paths), /必须是非负安全 ID 和 0\.\.3 标记的元组/);
    assert.throws(() => decodeTrainRoutePaths(paths, 'tuple', '车次 CR:K1'), /车次 CR:K1 第 1 个路径第 1 项/);
  }
  assert.throws(() => encodeTrainRoutePaths([[ [Number.MAX_SAFE_INTEGER, 0] ]]), /编码超过安全整数范围/);
});

test('decoding requires the declared format and reports malformed packed items with train context', () => {
  for (const item of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '4', null, [1, 0]]) {
    assert.throws(() => decodeTrainRoutePaths([[item]], TRAIN_ROUTE_PATH_ENCODING, '车次 CR:K1'), /车次 CR:K1 第 1 个路径第 1 项必须是非负安全整数/);
  }
  assert.throws(() => decodeTrainRoutePaths([[4]], 'tuple'), /必须是非负安全 ID/);
  assert.throws(() => decodeTrainRoutePaths([], 'other' as TrainRouteEncoding), /未知列车路径编码/);
  for (const paths of [undefined, null, {}, 'paths']) {
    assert.throws(() => decodeTrainRoutePaths(paths, TRAIN_ROUTE_PATH_ENCODING), /路径必须是数组/);
    assert.throws(() => encodeTrainRoutePaths(paths as unknown as []), /路径必须是数组/);
  }
  assert.throws(() => decodeTrainRoutePaths([null], TRAIN_ROUTE_PATH_ENCODING), /第 1 个路径必须是数组/);
  assert.throws(() => encodeTrainRoutePaths([null] as unknown as []), /第 1 个路径必须是数组/);
  assert.throws(() => decodeTrainRoutePaths([new Array(1)], TRAIN_ROUTE_PATH_ENCODING), /必须是非负安全整数/);
  assert.throws(() => decodeTrainRoutePaths(new Array(1), 'tuple'), /第 1 个路径必须是数组/);
});

// 共享段字典
/** 构造最小 packed 根对象；无输入，输出独立测试数据，无副作用。 */
function createPackedRoot() {
  return {
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING, trainScheduleDate: '2026-10-01' },
    stationPinyinByName: { 甲: { full: 'jia', initials: 'j' } },
    'CR:K1': {
      id: 'CR:K1', name: 'K1', network: 'CR', stops: [
        { station: '甲', stationId: 'CR:甲', leave: '23:50' },
        { station: '乙', stationId: 'CR:乙', arrive: '00:10' },
      ],
      route: { paths: [[2, 28, 33, 7]], dists: [1.2345678901234567], score: 1.5 },
    },
    'CR:K2': {
      id: 'CR:K2', name: 'K2', network: 'CR', stops: [
        { station: '甲', stationId: 'CR:甲', leave: '23:50' },
        { station: '乙', stationId: 'CR:乙', arrive: '00:10' },
      ],
      route: { paths: [[2, 28, 33, 7]], dists: [1.2345678901234567], score: 2.5 },
    },
    noRoute: { route: null, custom: '保留' },
  };
}

test('prepared route data is explicit, validates once and keeps decoding outputs independent', () => {
  const metadata = { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING };
  const sourceA = { metadata, routeSegments: [[[4], 2]] };
  const sourceB = { metadata, routeSegments: [[[8], 3]] };
  const before = JSON.stringify([sourceA, sourceB]);
  const dataA = prepareTrainRoutes(sourceA);
  const dataB = prepareTrainRoutes(sourceB);
  assert.deepEqual(Object.keys(dataA), ['pathEncoding', 'segments']);
  assert.strictEqual(dataA.segments, sourceA.routeSegments);
  assert.equal(Object.isFrozen(dataA), true);
  assert.equal(Object.isFrozen(sourceA.routeSegments), false);
  assert.equal(Reflect.set(dataA, 'pathEncoding', 'tuple'), false);
  const route = { paths: [0] };
  const first = decodeTrainRoute(route, dataA);
  assert.deepEqual(first, { paths: [[[1, 0]]], dists: [2] });
  assert.deepEqual(decodeTrainRoute(route, dataB), { paths: [[[2, 0]]], dists: [3] });
  first.paths[0]![0]![0] = 99;
  first.dists[0] = 99;
  assert.deepEqual(decodeTrainRoute(route, dataA), { paths: [[[1, 0]]], dists: [2] });
  assert.equal(JSON.stringify([sourceA, sourceB]), before);
});

test('segment dictionary reuses exact path-distance pairs and preserves other published fields', () => {
  const packed = createPackedRoot();
  const before = structuredClone(packed);
  const dictionary = encodeTrainRouteSegmentDictionary(packed);
  assert.deepEqual(dictionary.routeSegments, [[[2, 28, 33, 7], 1.2345678901234567]]);
  assert.deepEqual(dictionary.metadata, { ...packed.metadata, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING });
  assert.deepEqual(dictionary.stationPinyinByName, packed.stationPinyinByName);
  assert.deepEqual(dictionary.noRoute, packed.noRoute);
  const first = dictionary['CR:K1'] as { route: { paths: number[]; dists?: number[]; score: number } };
  const second = dictionary['CR:K2'] as typeof first;
  assert.deepEqual(first.route, { paths: [0], score: 1.5 });
  assert.deepEqual(second.route, { paths: [0], score: 2.5 });
  assert.equal(Object.hasOwn(first.route, 'dists'), false);
  assert.deepEqual(packed, before);
  const reader = prepareTrainRoutes(JSON.parse(JSON.stringify(dictionary)));
  assert.equal((reader.segments !== null), true);
  assert.deepEqual(decodeTrainRoute(first.route, reader), { paths: [[[0, 2], [7, 0], [8, 1], [1, 3]]], dists: packed['CR:K1'].route.dists, score: 1.5 });
  assert.deepEqual([...collectTrainRouteDirections(second.route, reader, 9)], [14, 17]);
});

test('dictionary encoder preserves metadata and pinyin extensions named route', () => {
  const root = {
    ...createPackedRoot(),
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING, route: { arbitrary: '元信息扩展' } },
    stationPinyinByName: { route: { arbitrary: '拼音索引扩展' } },
  };
  const before = structuredClone(root);
  const dictionary = encodeTrainRouteSegmentDictionary(root);
  assert.deepEqual(dictionary.metadata, { ...root.metadata, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING });
  assert.deepEqual(dictionary.stationPinyinByName, root.stationPinyinByName);
  assert.deepEqual(root, before);
});

test('segment dictionary keeps empty paths, distinct distances and independent mutable runtime routes', () => {
  const root = {
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING },
    A: { route: { paths: [[], [Number.MAX_SAFE_INTEGER], [4], [4], [4], [4]], dists: [0, 1, 2, 3, 0, -0], extra: '原字段' } },
    B: { route: { paths: [[4]], dists: [2] } },
    C: { route: { paths: [], dists: [], score: 0 } },
  };
  const before = structuredClone(root);
  const dictionary = encodeTrainRouteSegmentDictionary(root);
  const table = dictionary.routeSegments as Array<[number[], number]>;
  assert.equal(table.length, 6);
  assert.equal(Object.is(table[4]![1], 0), true);
  assert.equal(Object.is(table[5]![1], -0), true);
  const reader = prepareTrainRoutes(dictionary);
  const first = decodeTrainRoute((dictionary.A as { route: object }).route, reader);
  const repeated = decodeTrainRoute((dictionary.A as { route: object }).route, reader);
  const otherTrain = decodeTrainRoute((dictionary.B as { route: object }).route, reader);
  assert.deepEqual(decodeTrainRoute((dictionary.C as { route: object }).route, reader), { paths: [], dists: [], score: 0 });
  assert.deepEqual(encodeTrainRoutePaths(first.paths), root.A.route.paths);
  assert.deepEqual(first.dists, root.A.route.dists);
  first.paths[2]![0]![0] = 99;
  first.dists[2] = 99;
  assert.deepEqual(repeated.paths[2], [[1, 0]]);
  assert.deepEqual(otherTrain, { paths: [[[1, 0]]], dists: [2] });
  assert.deepEqual(table[2], [[4], 2]);
  assert.deepEqual(root, before);
});

test('tuple and packed route functions copy mutable paths and collect identical directions', () => {
  const tupleRoute = { paths: [[[1, 0], [2, 1], [3, 2], [4, 3]]], dists: [0.25], score: 7 };
  const packedRoute = { ...tupleRoute, paths: [[4, 9, 14, 19]] };
  const before = structuredClone([tupleRoute, packedRoute]);
  for (const [root, route] of [[{}, tupleRoute], [{ metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING } }, packedRoute]] as const) {
    const reader = prepareTrainRoutes(root);
    assert.equal((reader.segments !== null), false);
    assert.deepEqual([...collectTrainRouteDirections(route, reader, 5)], [2, 5]);
    const decoded = decodeTrainRoute(route, reader);
    assert.deepEqual(decoded, tupleRoute);
    decoded.paths[0]![0]![0] = 99;
    decoded.dists[0] = 99;
  }
  assert.deepEqual([tupleRoute, packedRoute], before);
});

test('direction collection deduplicates both orientations and owns its output without changing frozen inputs', () => {
  const tuples = [[[0, 0], [0, 1], [0, 0], [1, 2], [1, 3], [2, 0], [3, 1]]] as const;
  const packed = encodeTrainRoutePaths(tuples);
  const root = encodeTrainRouteSegmentDictionary({
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING },
    A: { route: { paths: packed, dists: [1.25] } },
  });
  const route = (root.A as { route: { paths: number[] } }).route;
  const before = JSON.stringify(root);
  for (const [path] of root.routeSegments as Array<[number[], number]>) Object.freeze(path);
  Object.freeze(route.paths);
  const data = prepareTrainRoutes(root);
  for (const bound of [0, 1, 3, 4]) {
    const expected = [0, 1, 4, 7].filter(key => Math.floor(key / 2) < bound);
    assert.deepEqual([...collectTrainRoutePathDirections(tuples, 'tuple', bound)], expected);
    assert.deepEqual([...collectTrainRoutePathDirections(packed, TRAIN_ROUTE_PATH_ENCODING, bound)], expected);
    assert.deepEqual([...collectTrainRouteDirections(route, data, bound)], expected);
  }
  const first = collectTrainRouteDirections(route, data, 4);
  first.clear();
  first.add(999);
  assert.deepEqual([...collectTrainRouteDirections(route, data, 4)], [0, 1, 4, 7]);
  assert.deepEqual([...collectTrainRouteDirections({ paths: [] }, data, 4)], []);
  assert.equal(JSON.stringify(root), before);
});

test('segment reader rejects unknown markers, incompatible encoding and malformed entire dictionaries', () => {
  const base = { metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING }, routeSegments: [[[4], 1]] };
  for (const marker of ['', 'other-v1', null, false, 0]) {
    assert.throws(() => prepareTrainRoutes({ ...base, metadata: { ...base.metadata, routeSegmentEncoding: marker } }), /未知列车站间路径编码/);
  }
  assert.throws(() => prepareTrainRoutes({ metadata: { routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING }, routeSegments: [] }), /必须使用 id-kind-v1/);
  assert.throws(() => prepareTrainRoutes({ routeSegments: [] }), /必须声明 routeSegmentEncoding/);
  for (const routeSegments of [undefined, null, {}, 'table', [null], [new Array(2)], [[[4]]], [[[4], 1, 2]], [[null, 1]], [[[-1], 1]], [[[0.5], 1]], [[[Number.MAX_SAFE_INTEGER + 1], 1]], [[[4], -1]], [[[4], NaN]], [[[4], Infinity]], [[[4], '1']]]) {
    assert.throws(() => prepareTrainRoutes({ ...base, routeSegments }), /字典/);
  }
});

test('route functions reject invalid references and conflicting distances in decoding and direction collection', () => {
  const reader = prepareTrainRoutes({
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING },
    routeSegments: [[[4], 1]],
  });
  for (const route of [{ paths: [-1] }, { paths: [1] }, { paths: [0.5] }, { paths: ['0'] }, { paths: [null] }, { paths: new Array(1) }, { paths: [[0]] }, { paths: null }, { paths: {} }, {}, { paths: [0], dists: [] }]) {
    assert.throws(() => decodeTrainRoute(route, reader, '车次 CR:G1'), /车次 CR:G1/);
    assert.throws(() => collectTrainRouteDirections(route, reader, 1, '车次 CR:G1'), /车次 CR:G1/);
  }
  assert.throws(() => collectTrainRouteDirections(null, reader, 1), /route 必须是对象/);
  assert.deepEqual(decodeTrainRoute({ paths: [] }, reader), { paths: [], dists: [] });
});

test('dictionary encoder rejects malformed pairs without changing its packed source', () => {
  assert.throws(() => encodeTrainRouteSegmentDictionary({}), /输入必须使用 id-kind-v1/);
  const base = { metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING } };
  assert.throws(() => encodeTrainRouteSegmentDictionary({ ...base, routeSegments: [] }), /不能已包含/);
  assert.throws(() => encodeTrainRouteSegmentDictionary({ metadata: { ...base.metadata, routeSegmentEncoding: 'other' } }), /不能已包含/);
  for (const route of [{ paths: [], dists: [1] }, { paths: [[]], dists: [] }, { paths: [[-1]], dists: [1] }, { paths: [[0.1]], dists: [1] }, { paths: [[4]], dists: [Infinity] }, { paths: [[4]], dists: [-1] }, { paths: [null], dists: [0] }, {}]) {
    const input = { ...base, A: { route } };
    const before = structuredClone(input);
    assert.throws(() => encodeTrainRouteSegmentDictionary(input), /车次 A/);
    assert.deepEqual(input, before);
  }
});

test('dictionary normalization matches the packed formal core including cross-midnight times and indexes', () => {
  const packed = createPackedRoot();
  const dictionary = encodeTrainRouteSegmentDictionary(packed);
  const before = structuredClone(dictionary);
  const stations: StationsByIdMap = new Map([
    ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] }],
    ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] }],
  ]);
  const baseline = normalizeTrainScheduleData(packed, stations, (name, train) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE));
  const normalized = normalizeTrainScheduleData(dictionary as unknown as RawTrainScheduleMap, stations, (name, train) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE));
  assert.deepEqual(normalized, baseline);
  assert.equal(JSON.stringify([...normalized.trainsMap]), JSON.stringify([...baseline.trainsMap]));
  const first = normalized.trainsMap.get('CR:K1')!.route!;
  first.paths[0]![0]![0] = 99;
  first.dists[0] = 99;
  assert.deepEqual(normalized.trainsMap.get('CR:K2')!.route!.paths, baseline.trainsMap.get('CR:K2')!.route!.paths);
  assert.deepEqual(normalizeTrainScheduleData(dictionary as unknown as RawTrainScheduleMap, stations, (name, train) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE)), baseline);
  assert.deepEqual(dictionary, before);
});
