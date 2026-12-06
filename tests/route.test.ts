/** 寻路图规则、连通性预检与实例隔离。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouteRuntime, findShortestPathOnRoute, type PreparedRouteRuntime, type RouteCore } from '../core/route.ts';
import type { Coord2D, MWay } from '../core/types.ts';
import { createPhysicalRouteConnectivity, createRouteConnectivity, findDisconnectedRouteLeg } from '../core/route-connectivity.ts';

// 铁路通行规则
/** 将测试段放到大西高速线，用端点位置检验太原站重心投影规则。 */
function specialProjectionFixture() {
  const nodesArray: Coord2D[] = [[0, 0], [0, 2000], [0, 1e6], [0, 950], [0, 9050], [0, 9050.1], [0, 15000]];
  const waysMap = new Map<number, MWay>([
    [10, { tags: { name: '大西高速线' }, endpos: [[3, 0], [4, 180]], len: 8.1, ways: [{ tag: 'N', nodes: [nodesArray[3]!, nodesArray[4]!] }] }],
    [11, { tags: { name: '大西高速线' }, endpos: [[5, 0], [6, 180]], len: 5.9499, ways: [{ tag: 'N', nodes: [nodesArray[5]!, nodesArray[6]!] }] }],
  ]);
  return { nodesArray, waysMap, stationNodes: new Map([[0, 'CR:太原'], [1, 'CR:太原'], [2, 'TR:太原'], [99, 'CR:太原']]) };
}

test('special railway projections use the unique station centroid and preserve inclusive boundaries', () => {
  const rail = specialProjectionFixture();
  const route = createRouteRuntime(rail);
  assert.deepEqual(route.adjacencyList.get(3)?.[0]?.waylevel, [1.2 / 0.9, 1]);
  assert.deepEqual(route.adjacencyList.get(4)?.[0]?.waylevel, [1.2 / 0.9, 1]);
  assert.deepEqual(route.adjacencyList.get(5)?.[0]?.waylevel, [Infinity, 1]);
  assert.deepEqual(route.adjacencyList.get(6)?.[0]?.waylevel, [Infinity, 1]);
});

test('special railway rules fall back when the reference station has no coordinate', () => {
  const rail = specialProjectionFixture();
  rail.stationNodes = new Map([[99, 'CR:太原'], [2, 'TR:太原']]);
  const route = createRouteRuntime(rail);
  assert.deepEqual(route.adjacencyList.get(3)?.[0]?.waylevel, [Infinity, 1]);
});

test('route construction recalculates station centroids independently for each runtime', () => {
  const first = specialProjectionFixture();
  const second = specialProjectionFixture();
  second.nodesArray[0] = [0, 1e6];
  second.nodesArray[1] = [0, 1e6 + 2000];
  assert.deepEqual(createRouteRuntime(first).adjacencyList.get(3)?.[0]?.waylevel, [1.2 / 0.9, 1]);
  assert.deepEqual(createRouteRuntime(second).adjacencyList.get(3)?.[0]?.waylevel, [Infinity, 1]);
  assert.deepEqual(createRouteRuntime(first).adjacencyList.get(3)?.[0]?.waylevel, [1.2 / 0.9, 1]);
});

test('route runtime keeps crossover tags unchanged but treats their names as unnamed', () => {
  const route = createRouteRuntime({
    nodesArray: [[0, 0], [1000, 0]],
    stationNodes: new Map(),
    waysMap: new Map([
      [10, {
        tags: { name: '场内联络线', service: 'crossover' },
        endpos: [[0, 0], [1, 180]],
        len: 1,
        ways: [{ tag: 'N', nodes: [[0, 0], [1000, 0]] }],
      }],
    ]),
  });

  assert.equal(route.adjacencyList.get(0)?.[0]?.name, '');
});

test('mixed speed edges sum segment costs and weight a reversal by the segment entered', () => {
  const way: MWay = {
    tags: { name: '渝贵线', maxspeed: '250' },
    endpos: [[0, 0], [1, 180]],
    len: 4,
    ways: [
      { tag: 'N', nodes: [[0, 0], [1000, 0]] },
      { tag: 'N', nodes: [[1000, 0], [4000, 0]] },
    ],
    segmentMaxspeeds: ['160', '250'],
    segmentLengths: [1, 3],
    oneway: 1,
  };
  const rail = {
    nodesArray: [[0, 0], [4000, 0]] as Coord2D[],
    stationNodes: new Map([[0, 'CR:甲站'], [1, 'CR:乙站']]),
    waysMap: new Map([[10, way]]),
  };
  const route = createRouteRuntime(rail);
  const core = { rail, route };
  assert.equal(findShortestPathOnRoute(core, [[0], [1]], true)?.score, 4.5);
  assert.equal(findShortestPathOnRoute(core, [[0], [1]], false)?.score, 4 / 0.9);
  assert.equal(findShortestPathOnRoute(core, [[0], [1], [0]], true)?.score, 4.5 + (4.5 + 15) * 1.2);
  assert.equal(findShortestPathOnRoute(core, [[1], [0], [1]], true)?.score, 4.5 * 1.2 + 4.5 + 15 * 1.5);

  const legacyWay = { ...way };
  delete legacyWay.segmentLengths;
  const legacyRail = { ...rail, waysMap: new Map([[10, legacyWay]]) };
  const legacy = { rail: legacyRail, route: createRouteRuntime(legacyRail) };
  assert.equal(findShortestPathOnRoute(legacy, [[0], [1]], true)?.score, 4);
});

// 连通性预检
test('physical connectivity handles sparse IDs and alternative station nodes without changing ways or applying train restrictions', () => {
  const ways = new Map<number, MWay>([
    [10, { tags: { name: '南广线' }, len: 1, endpos: [[0, 0], [1, 180]], ways: [] }],
    [11, { tags: { name: '测试线' }, len: 1, endpos: [[2, 0], [1e9, 180]], ways: [] }],
  ]);
  const before = structuredClone(ways);
  const connectivity = createPhysicalRouteConnectivity(ways);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [1]], false), null);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [2]], true), 0);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [2, 1]], false), null);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[2], [1e9]], false), null);
  assert.deepEqual(ways, before);
  ways.get(10)!.endpos[1]![0] = 2;
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [2]], false), 0);
  assert.equal(findDisconnectedRouteLeg(createPhysicalRouteConnectivity(ways), [[0], [2]], false), null);
});

/** 创建有禁行边与隔离节点的小图，方向字段仍交由 A* 处理。 */
function connectivityFixture(): RouteCore {
  return {
    adjacencyList: new Map([
      [0, [{ nxt_node: 1, nxt_wayId: 10, len: 1, name: '普速线', angin: 0, angout: 180, waylevel: [1, 1], direction: 0, oneway: 0 }]],
      [1, [{ nxt_node: 2, nxt_wayId: 11, len: 1, name: '高速线', angin: 0, angout: 180, waylevel: [Infinity, 1], direction: 0, oneway: 0 }]],
      [2, []],
      [3, []],
    ]),
  };
}

test('route connectivity excludes Infinity edges for the correct mode without changing the graph', () => {
  const route = connectivityFixture();
  const before = structuredClone(route);
  const connectivity = createRouteConnectivity(route);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [1], [2]], false), 1);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [1], [2]], true), null);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [3]], true), 0);
  assert.equal(findDisconnectedRouteLeg(connectivity, [[0], [3, 1]], false), null);
  assert.deepEqual(route, before);
});

test('route connectivity remains independent between graph builds and handles sparse node IDs', () => {
  const first = connectivityFixture();
  const initial = createRouteConnectivity(first);
  first.adjacencyList.get(1)![0]!.waylevel = [1, 1];
  first.adjacencyList.set(1e9, []);
  const changed = createRouteConnectivity(first);
  assert.equal(findDisconnectedRouteLeg(initial, [[0], [2]], false), 0);
  assert.equal(findDisconnectedRouteLeg(changed, [[0], [2]], false), null);
  assert.equal(findDisconnectedRouteLeg(changed, [[0], [1e9]], false), 0);
  assert.equal(findDisconnectedRouteLeg(changed, [[0], []], false), 0);
});

test('sharing a weak component remains only a necessary condition for A*', () => {
  const rail = {
    nodesArray: [[0, 0], [1000, 0], [2000, 0]] as Array<[number, number]>,
    stationNodes: new Map([[0, 'CR:甲'], [2, 'CR:乙']]),
    waysMap: new Map([
      [10, { len: 1, tags: { name: '测试线' }, endpos: [[0, 0], [1, 0]] as Array<[number, number]>, ways: [{ tag: 'N' as const, nodes: [[0, 0], [1000, 0]] as Array<[number, number]> }] }],
      [11, { len: 1, tags: { name: '测试线' }, endpos: [[1, 0], [2, 180]] as Array<[number, number]>, ways: [{ tag: 'N' as const, nodes: [[1000, 0], [2000, 0]] as Array<[number, number]> }] }],
    ]),
  };
  const route = createRouteRuntime(rail);
  assert.equal(findDisconnectedRouteLeg(createRouteConnectivity(route), [[0], [2]], false), null);
  assert.equal(findShortestPathOnRoute({ rail, route }, [[0], [2]], false), null);
});

type SearchEdge = RouteCore['adjacencyList'] extends Map<number, (infer Edge)[]> ? Edge : never;

test('a train can pass the first node of its next stop and stop and reverse at a later node of that station', () => {
  const edge = (to: number, way: number, direction: 0 | 1 = 0): SearchEdge => ({
    nxt_node: to, nxt_wayId: way, len: 1, name: '测试线',
    angin: direction === 0 ? 0 : 180, angout: direction === 0 ? 180 : 0,
    waylevel: [1, 1], direction, oneway: 0,
  });
  const core: PreparedRouteRuntime = {
    rail: {
      nodesArray: Array.from({ length: 5 }, (): Coord2D => [0, 0]),
      stationNodes: new Map([[0, 'CR:甲'], [1, 'CR:乙'], [3, 'CR:乙'], [4, 'CR:丙']]),
      waysMap: new Map([10, 11, 12, 13].map((id) => [id, { len: 1 }])),
    },
    route: { adjacencyList: new Map([
      [0, [edge(1, 10)]],
      [1, [edge(2, 11)]],
      [2, [edge(3, 12), edge(4, 13, 1)]],
      [3, [edge(2, 12, 1)]],
    ]) },
  };
  const deferred = findShortestPathOnRoute(core, [[0], [1, 3], [4]], true);
  assert.deepEqual(deferred, {
    paths: [[[0, 2], [10, 0], [1, 2], [11, 0], [12, 0], [3, 2]], [[3, 3], [12, 1], [13, 1], [4, 2]]],
    dists: [3, 2], score: 20,
  });
  const forced = findShortestPathOnRoute(core, [[0], [1], [4]], true);
  assert.deepEqual(forced, {
    paths: [[[0, 2], [10, 0], [1, 2]], [[1, 2], [11, 0], [12, 0], [3, 3], [12, 1], [13, 1], [4, 2]]],
    dists: [1, 4], score: 55,
  });
});

/** 两条来向到达同一非车站节点，便宜来向无法继续，必须保留大编号来向。 */
function numericStateFixture(): PreparedRouteRuntime {
  const edge = (to: number, way: number, len: number, angle = 180): SearchEdge => ({
    nxt_node: to, nxt_wayId: way, len, name: '测试线', angin: 0, angout: angle,
    waylevel: [1, 1], direction: 0, oneway: 0,
  });
  const nodesArray: Coord2D[] = [[0, 0], [0, 0], [0, 0], [0, 0]];
  nodesArray[65537] = [0, 0];
  return {
    rail: { nodesArray, stationNodes: new Map([[0, 'CR:甲'], [2, 'CR:乙']]),
      waysMap: new Map([[1, { len: 1 }], [65537, { len: 2 }], [2, { len: 1 }]]) },
    route: { adjacencyList: new Map([
      [0, [edge(65537, 1, 1, 0), { ...edge(65537, 65537, 2), waylevel: [Infinity, 1] }]],
      [65537, [edge(2, 2, 1)]], [2, []],
    ]) },
  };
}

test('numeric route states preserve large IDs and clear scores between train modes and queries', () => {
  const core = numericStateFixture();
  const stops = [[0], [2]];
  const expected = { paths: [[[0, 2], [65537, 0], [2, 0], [2, 2]]], dists: [3], score: 3 };
  const before = structuredClone(core.route);
  assert.deepEqual(findShortestPathOnRoute(core, stops, true), expected);
  assert.equal(findShortestPathOnRoute(core, stops, false), null);
  assert.equal(findShortestPathOnRoute(core, [[0], []], true), null);
  assert.deepEqual(findShortestPathOnRoute(core, stops, true), expected);
  assert.deepEqual(core.route, before);
  const second = numericStateFixture();
  second.route.adjacencyList.get(0)![1]!.len = 4;
  assert.equal(findShortestPathOnRoute(second, stops, true)?.score, 5);
  assert.deepEqual(findShortestPathOnRoute(core, stops, true), expected);
});

test('numeric arrival identities follow changed destinations and way IDs without caching edge costs', () => {
  const core = numericStateFixture();
  assert.equal(findShortestPathOnRoute(core, [[0], [2]], true)?.score, 3);
  const edge = core.route.adjacencyList.get(0)![1]!;
  edge.nxt_node = 3;
  edge.nxt_wayId = 131073;
  edge.len = 4;
  core.route.adjacencyList.set(3, [{ ...core.route.adjacencyList.get(65537)![0]!, nxt_wayId: 3, len: 7 }]);
  const changed = { ...core, rail: { ...core.rail,
    waysMap: new Map([...core.rail.waysMap, [131073, { len: 4 }], [3, { len: 7 }]]) } };
  assert.deepEqual(findShortestPathOnRoute(changed, [[0], [2]], true), {
    paths: [[[0, 2], [131073, 0], [3, 0], [2, 2]]], dists: [11], score: 11,
  });
});

test('parallel arrival angles on one node and way retain the original shared state identity', () => {
  const core = numericStateFixture();
  const edges = core.route.adjacencyList.get(0)!;
  edges[1]!.nxt_wayId = edges[0]!.nxt_wayId;
  edges[1]!.len = edges[0]!.len;
  assert.equal(findShortestPathOnRoute(core, [[0], [2]], true), null);
  edges.reverse();
  assert.deepEqual(findShortestPathOnRoute(core, [[0], [2]], true), {
    paths: [[[0, 2], [1, 0], [2, 0], [2, 2]]], dists: [2], score: 2,
  });
});

test('route workspaces recover after exceptions and remain isolated during reentrant queries', () => {
  const core = numericStateFixture();
  const ways = core.rail.waysMap as Map<number, { len: number }>;
  ways.delete(65537);
  assert.throws(() => findShortestPathOnRoute(core, [[0], [2]], true));
  ways.set(65537, { len: 2 });
  const expected = findShortestPathOnRoute(core, [[0], [2]], true);
  assert.equal(expected?.score, 3);
  let nested = false;
  let inner: ReturnType<typeof findShortestPathOnRoute> = null;
  const edge = core.route.adjacencyList.get(0)![1]!;
  Object.defineProperty(edge, 'len', { get() {
    if (!nested) {
      nested = true;
      inner = findShortestPathOnRoute(core, [[0], [2]], true);
    }
    return 2;
  } });
  assert.deepEqual(findShortestPathOnRoute(core, [[0], [2]], true), expected);
  assert.ok(nested);
  assert.deepEqual(inner, expected);
});

test('route workspaces grow by visited states and retain stop stages across a return journey', () => {
  const core = numericStateFixture();
  const count = 5000;
  const adjacencyList: RouteCore['adjacencyList'] = new Map();
  const waysMap = new Map<number, { len: number }>();
  const nodesArray: Coord2D[] = [];
  for (let node = 0; node <= count; node++) {
    nodesArray.push([0, 0]);
    const edges: SearchEdge[] = [];
    if (node < count) edges.push({ ...core.route.adjacencyList.get(65537)![0]!, nxt_node: node + 1, nxt_wayId: node });
    if (node > 0) edges.push({ ...core.route.adjacencyList.get(65537)![0]!, nxt_node: node - 1,
      nxt_wayId: node - 1, angin: 180, angout: 0, direction: 1 });
    adjacencyList.set(node, edges);
    waysMap.set(node, { len: 1 });
  }
  const rail = { nodesArray, waysMap, stationNodes: new Map([[0, 'CR:甲'], [count, 'CR:乙']]) };
  const prepared = { rail, route: { adjacencyList } };
  const first = findShortestPathOnRoute(prepared, [[0], [count]], true)!;
  assert.equal(first.score, count);
  assert.deepEqual(first.dists, [count]);
  assert.equal(first.paths[0]!.length, count + 2);
  const returned = findShortestPathOnRoute(prepared, [[0], [count], [0]], true)!;
  assert.equal(returned.score, count * 2 + 15);
  assert.deepEqual(returned.dists, [count, count]);
  assert.deepEqual(returned.paths[1]![0], [count, 3]);
  assert.deepEqual(findShortestPathOnRoute(prepared, [[0], [count]], true), first);
});
