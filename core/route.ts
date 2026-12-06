import FastPriorityQueue from 'fastpriorityqueue';
import { calculateCoordDistanceKm } from './rules/geo.ts';

import { getNamedRailwayName } from './rules/railwayTags.ts';

import { createStationId } from './rules/stationIdentity.ts';
import { acquireRouteSearchState, allocateRouteSearchSlot, internRouteArrival, releaseRouteSearchState } from './internal/routeSearchState.ts';
import type { RouteSearchWorkspace, RouteStateIndex } from './internal/routeSearchState.ts';

import type { Coord2D, MWay, NodeId, RoutePathItem, ShortestPathResult, WayId } from './types.ts';

type WayLevel = [number, number];

interface RouteRailCore {
  nodesArray: Coord2D[];
  waysMap: Map<WayId, MWay>;
  stationNodes: Map<NodeId, string>;
}

interface RouteEdge extends Record<string, unknown> {
  nxt_node: NodeId;
  nxt_wayId: WayId;
  len: number;
  name: string;
  angin: number;
  angout: number;
  waylevel: WayLevel;
  /** 分段计权后的基础代价，依次对应普速、动车。waylevel 用于进入这条边时的换向惩罚。 */
  travelCost?: [number, number];
  direction: 0 | 1;
  oneway: number;
}

export interface RouteCore {
  adjacencyList: Map<NodeId, RouteEdge[]>;
}

interface RouteCompatibleRuntime {
  rail: RouteRailCore;
  route?: RouteCore | null;
}

/** 已构建邻接表的搜索输入；回溯只需要边长，不需要线路标签和几何。 */
export interface PreparedRouteRuntime {
  rail: Omit<RouteRailCore, 'waysMap'> & {
    waysMap: ReadonlyMap<WayId, Pick<MWay, 'len'>>;
  };
  route: RouteCore;
}

type NodeCoordinates = Pick<RouteRailCore, 'nodesArray'>;
type CoordinatesCore = NodeCoordinates | { rail: NodeCoordinates };
type CoreOrRail = RouteCompatibleRuntime | RouteRailCore;
type PriorityEntry = [number, number, number, number]; // f、g、状态槽位、实际到达角度

const comparePriorityEntries = (a: PriorityEntry, b: PriorityEntry): boolean => a[0] < b[0];
const REVERSED = 2;
const AT_SCHEDULED_STOP = 4;

/**
 * 功能：从 core 或兼容对象中读取 rail 数据。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @returns {RailCore}
 */
function getRailCore<T extends NodeCoordinates>(core: T | { rail: T }): T {
  return 'rail' in core ? core.rail : core;
}

/**
 * 功能：按唯一站点 ID 一次汇总本次建图使用的几何中心。
 * 输入：铁路节点坐标及节点到站点 ID 的反查表。
 * 输出：只含存在坐标节点的站点重心；缺失站点不进入结果。
 * 边界与异常：同名不同网络的站点分别计算，缺失坐标的节点忽略。
 * 副作用：无；结果只在本次建图内使用，不跨运行时缓存。
 */
function buildStationCentroids(rail: RouteRailCore): Map<string, Coord2D> {
  const sums = new Map<string, [number, number, number]>();
  for (const [nodeId, stationId] of rail.stationNodes) {
    const coordinate = rail.nodesArray[nodeId];
    if (!coordinate) continue;
    const sum = sums.get(stationId) || [0, 0, 0];
    sum[0] += coordinate[0];
    sum[1] += coordinate[1];
    sum[2] += 1;
    sums.set(stationId, sum);
  }
  return new Map([...sums].map(([stationId, [x, y, count]]) => [stationId, [x / count, y / count]]));
}

/**
 * 功能：计算线路端点在给定方向上的投影区间。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @param {unknown} way
 * @param {Coord2D | null} origin
 * @param {number} projAngle
 * @returns {[number, number] | null}
 */
function calculateWayProjectionInterval(
  core: CoreOrRail,
  way: MWay,
  origin: Coord2D | null,
  projAngle: number
): [number, number] | null {
  const rail = getRailCore(core);
  if (!origin) return null;

  const rad = projAngle / 180 * Math.PI;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  let minProjection = Infinity;
  let maxProjection = -Infinity;

  for (const [nodeId] of way.endpos) {
    const coord = rail.nodesArray[nodeId];
    if (!coord) continue;
    const projection = (coord[0] - origin[0]) * ux + (coord[1] - origin[1]) * uy;
    minProjection = Math.min(minProjection, projection);
    maxProjection = Math.max(maxProjection, projection);
  }

  return minProjection === Infinity ? null : [minProjection, maxProjection];
}

/**
 * 功能：判断线路是否落在以指定站点为原点的投影区间内。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @param {unknown} way
 * @param {ReadonlyMap<string, Coord2D>} stationCentroids
 * @param {string} stationId
 * @param {number} projAngle
 * @param {number} deltaMin
 * @param {number} deltaMax
 * @returns {boolean}
 */
function isWayInProjectionRange(
  core: CoreOrRail,
  way: MWay,
  stationCentroids: ReadonlyMap<string, Coord2D>,
  stationId: string,
  projAngle: number,
  deltaMin: number,
  deltaMax: number
): boolean {
  const interval = calculateWayProjectionInterval(
    core,
    way,
    stationCentroids.get(stationId) || null,
    projAngle
  );
  if (!interval) return false;
  return interval[0] <= deltaMax && interval[1] >= deltaMin;
}

/**
 * 功能：计算两点间地表大圆距离，单位 km。
 * 副作用：无。
 * @param {Coord2D} coord1
 * @param {Coord2D} coord2
 * @returns {number}
 */
function calculateDistance(coord1: Coord2D, coord2: Coord2D): number {
  return calculateCoordDistanceKm(coord1, coord2);
}

/**
 * 功能：计算节点到目标节点组的最小直线距离，单位 km。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @param {NodeId} nodeId
 * @param {NodeId[]} targetNodes
 * @returns {number}
 */
function calculateMinDistanceToNodes(core: CoordinatesCore, nodeId: NodeId, targetNodes: NodeId[]): number {
  const rail = getRailCore(core);
  const sourceCoord = rail.nodesArray[nodeId];
  if (!sourceCoord || targetNodes.length === 0) return Infinity;

  let minDistance = Infinity;
  for (const targetNodeId of targetNodes) {
    const targetCoord = rail.nodesArray[targetNodeId];
    if (!targetCoord) continue;
    minDistance = Math.min(minDistance, calculateDistance(sourceCoord, targetCoord));
  }
  return minDistance;
}

/**
 * 功能：计算两个节点组之间的最小直线距离，单位 km。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @param {NodeId[]} sourceNodes
 * @param {NodeId[]} targetNodes
 * @returns {number}
 */
function calculateMinDistanceBetweenNodeGroups(
  core: CoordinatesCore,
  sourceNodes: NodeId[],
  targetNodes: NodeId[]
): number {
  if (sourceNodes.length === 0 || targetNodes.length === 0) return Infinity;

  let minDistance = Infinity;
  for (const sourceNodeId of sourceNodes) {
    minDistance = Math.min(
      minDistance,
      calculateMinDistanceToNodes(core, sourceNodeId, targetNodes)
    );
  }
  return minDistance;
}

/**
 * 功能：根据 rail core 构建寻路邻接表。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @returns {Map<number, Array<Record<string, unknown>>>}
 */

const WAYLEVEL_LOCAL: WayLevel = [1, 1.5];
const WAYLEVEL_SHARED1: WayLevel = [1, 1];
const WAYLEVEL_SHARED2: WayLevel = [1.2, 1];
const WAYLEVEL_HIGHSPEED_ONLY: WayLevel = [Infinity, 1];
const WAYLEVEL_JINGHA_FAST: WayLevel = [1, 1.1];

/** 线路和位置规则优先于限速分类。 */
function getFixedWayLevel(
  core: CoreOrRail, way: MWay, stationCentroids: ReadonlyMap<string, Coord2D>, name: string,
): WayLevel | undefined {
  if (
    name === '京雄城际线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '北京西'), 90, -8050, 50) || // 北京西以南8km
    name === '大西高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '太原'), 90, -50, 8050) || // 太原以北8km
    name === '京港高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '合肥西'), 90, -16050, 50) || // 合肥西以南16km
    name === '海南西环高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '三亚'), 0, -6050, 50) || // 三亚以西6km
    name === '南昆客专线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '昆明南'), 90, -50, 18050) || // 昆明南以北18km
    name === '南昆客专线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '南宁'), 0, -5050, 50) || // 南宁以西5km
    name === '南广线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '南宁东'), 0, -12050, 50) || // 南宁东以西12km
    name === '渝厦高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '张家界西'), 0, 50, 130050) || // 张家界西以东130km（到常德）
    name === '盘营高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '盘锦北'), 0, -50, 5050) || // 盘锦北以东5km
    name === '京哈高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '哈尔滨'), 90, -5050, 50) || // 哈尔滨以南5km
    name === '济青高速线' && isWayInProjectionRange(core, way, stationCentroids, createStationId('CR', '胶州北'), 90, -40050, 50) // 胶州北以南40km
    // 90: 南- 北+
    // 0: 东+ 西-
  ) return WAYLEVEL_SHARED2;

  if (['京广线', '京沪线', '陇海线', '沪昆线'].includes(name)) return [0.9, 1.5];
  if (name === '怀衡线') return [1.25, 1.5];
  if (name === '成贵客专线') return [Infinity, 0.95];

  if (['昌九城际线', '石太客专线', '石济客专线', '胶济客专线', '兰新客专线', '京包客专线', '安六客专线', '青荣城际线', '巴南高速线', '柳南客专线'].includes(name)) return WAYLEVEL_SHARED1; // 这些线路可走普速列车
  if (name === '南广线' || name.endsWith('高速线') || name.endsWith('客专线') || name.endsWith('城际线')) return WAYLEVEL_HIGHSPEED_ONLY;
  return undefined;
}

function getSpeedWayLevel(name: string, maxspeed: unknown): WayLevel {
  if (Number(maxspeed) >= 200) return name === '京哈线' ? WAYLEVEL_JINGHA_FAST : WAYLEVEL_SHARED1;
  return WAYLEVEL_LOCAL;
}

function normalizeWayLevel(level: WayLevel): WayLevel {
  return [level[0] / 0.9, level[1]];
}

/** 异速边在建图时按原始公里数累加。旧数据或各段权重一致时沿用边级规则。 */
function getSegmentTravelCost(way: MWay, name: string, baseWayLevel: WayLevel) {
  const { segmentMaxspeeds, segmentLengths } = way;
  if (!Array.isArray(segmentMaxspeeds) || !Array.isArray(segmentLengths)
    || segmentLengths.length !== way.ways.length || segmentLengths.length !== segmentMaxspeeds.length) return undefined;

  const travelCost: [number, number] = [0, 0];
  let lengthSum = 0;
  let differsFromBase = false;
  for (const [index, length] of segmentLengths.entries()) {
    if (!Number.isFinite(length) || length < 0) return undefined;
    const level = getSpeedWayLevel(name, segmentMaxspeeds[index]);
    differsFromBase ||= level !== baseWayLevel;
    travelCost[0] += length * (level[0] / 0.9);
    travelCost[1] += length * level[1];
    lengthSum += length;
  }
  if (!differsFromBase || Math.abs(lengthSum - way.len) > 1e-6) return undefined;

  return {
    travelCost,
    forwardLevel: normalizeWayLevel(getSpeedWayLevel(name, segmentMaxspeeds[0])),
    reverseLevel: normalizeWayLevel(getSpeedWayLevel(name, segmentMaxspeeds.at(-1))),
  };
}

function buildRouteGraph(core: CoreOrRail): Map<NodeId, RouteEdge[]> {
  const rail = getRailCore(core);
  const graph = new Map<NodeId, RouteEdge[]>();
  const stationCentroids = buildStationCentroids(rail);
  for (const [id, way] of rail.waysMap) {
    const name = getNamedRailwayName(way.tags) || '';
    if (['大秦线', '浩吉线', '朔黄线', '大莱龙线'].includes(name)) continue; // 货运铁路
    const fixedWayLevel = getFixedWayLevel(core, way, stationCentroids, name);
    const baseWayLevel = fixedWayLevel ?? getSpeedWayLevel(name, way.tags.maxspeed);
    const waylevel = normalizeWayLevel(baseWayLevel);
    const segmentCost = way.segmentLengths && !fixedWayLevel ? getSegmentTravelCost(way, name, baseWayLevel) : undefined;
    const oneway = way.oneway || 0;

    const startEndpos = way.endpos[0]!;
    const endEndpos = way.endpos[1]!;
    const start = startEndpos[0];
    const end = endEndpos[0];
    if (!graph.has(start)) graph.set(start, []);
    if (!graph.has(end)) graph.set(end, []);

    const forward: RouteEdge = {
      nxt_node: end, nxt_wayId: id, len: way.len, name, angin: startEndpos[1], angout: endEndpos[1],
      waylevel: segmentCost?.forwardLevel ?? waylevel, direction: 0, oneway,
    };
    const reverse: RouteEdge = {
      nxt_node: start, nxt_wayId: id, len: way.len, name, angin: endEndpos[1], angout: startEndpos[1],
      waylevel: segmentCost?.reverseLevel ?? waylevel, direction: 1, oneway,
    };
    if (segmentCost) {
      forward.travelCost = segmentCost.travelCost;
      reverse.travelCost = segmentCost.travelCost;
    }
    graph.get(start)!.push(forward);
    graph.get(end)!.push(reverse);
  }
  return graph;
}

/**
 * 功能：创建 route core。
 * 副作用：无。
 * @param {CoreRuntime | RailCore} core
 * @returns {RouteCore}
 */
export function createRouteRuntime(core: CoreOrRail): RouteCore {
  return {
    adjacencyList: buildRouteGraph(core),
  };
}

/**
 * 功能：查找连续停站节点组之间的最短路径。
 * 副作用：无。
 * @param {CoreRuntime} core
 * @param {NodeId[][]} stopCoors
 * @param {0 | 1 | boolean} highSpeed
 * @returns {unknown}
 */
export function findShortestPath(
  core: RouteCompatibleRuntime,
  stopCoors: NodeId[][],
  highSpeed: 0 | 1 | boolean,
): ShortestPathResult | null {
  return shortestPathOnPreparedGraph({ rail: core.rail, route: core.route || createRouteRuntime(core) }, stopCoors, highSpeed);
}

/**
 * 功能：在已构建的邻接表上运行完整路径搜索，供精简后的 worker 使用。
 * 输入：坐标、车站节点、边长及邻接表，顺序停站节点组和高速属性。
 * 输出：与 findShortestPath 相同的路径结果；停站不足或不可达时返回 null。
 * 边界与异常：要求邻接表引用的边长与节点存在；不负责从线路标签重建图。
 * 副作用：无，不修改共享输入数据。
 */
export function findShortestPathOnRoute(
  core: PreparedRouteRuntime,
  stopCoors: NodeId[][],
  highSpeed: 0 | 1 | boolean,
): ShortestPathResult | null {
  return shortestPathOnPreparedGraph(core, stopCoors, highSpeed);
}

/** 执行完整 A* 搜索；输入图只读，停站不足或不可达返回 null。 */
function shortestPathOnPreparedGraph(
  core: PreparedRouteRuntime,
  stopCoors: NodeId[][],
  highSpeed: 0 | 1 | boolean,
): ShortestPathResult | null {
  const rail = getRailCore(core);
  const route = core.route;
  const Reverse_Penalty = 15; // 停站换向惩罚（分钟）
  const Reverse_Unstop_Penalty = 50; // 越行站点换向惩罚（分钟）
  const speedIndex = highSpeed ? 1 : 0;
  if (stopCoors.length < 2 || stopCoors.some((nodes) => nodes.length === 0)) return null;

  const heuristicCache: Array<Map<NodeId, number>> = stopCoors.map(() => new Map<NodeId, number>());

  const getHeuristicDistanceToStop = (nodeId: NodeId, stopIndex: number): number => {
    const cache = heuristicCache[stopIndex]!;
    const cachedDistance = cache.get(nodeId);
    if (cachedDistance !== undefined) return cachedDistance;

    const distance = calculateMinDistanceToNodes(core, nodeId, stopCoors[stopIndex]!);
    cache.set(nodeId, distance);
    return distance;
  };

  const suffixSum = new Array(stopCoors.length).fill(0); // 预处理启发式函数
  for (let i = stopCoors.length - 2; i >= 0; i--) {
    suffixSum[i] = suffixSum[i + 1] + calculateMinDistanceBetweenNodeGroups(
      core,
      stopCoors[i]!,
      stopCoors[i + 1]!
    );
  }

  const { index, workspace } = acquireRouteSearchState(route.adjacencyList, stopCoors.length);
  try {
    const Q = new FastPriorityQueue<PriorityEntry>(comparePriorityEntries);
    const finalStop = stopCoors.length - 1;

    const offerArrival = (stopIndex: number, arrival: number, score: number, parent: number, flags: number, angle: number): void => {
      const slots = workspace.slotsByStop[stopIndex]!;
      // 同一来向的区间内通过和本次停靠有不同的换向代价，保留独立状态。
      const key = (flags & AT_SCHEDULED_STOP) !== 0 ? -arrival - 1 : arrival;
      const previous = slots.get(key);
      if (!(score < (previous === undefined ? Infinity : workspace.scores[previous]!))) return;
      const slot = previous ?? allocateRouteSearchSlot(workspace, stopIndex, arrival);
      if (previous === undefined) slots.set(key, slot);
      workspace.scores[slot] = score;
      workspace.parents[slot] = parent;
      workspace.flags[slot] = flags;

      const targetStop = parent === -1 ? 1 : workspace.stopIndices[parent]! + 1;
      const estimate = getHeuristicDistanceToStop(index.nodes[arrival]!, targetStop) + suffixSum[targetStop]!;
      Q.add([score + estimate, score, slot, angle]);
    };

    for (const start of stopCoors[0]!) { // 初始化起点
      offerArrival(0, internRouteArrival(index, start, -1), 0, -1, AT_SCHEDULED_STOP, 0);
    }

    while (!Q.isEmpty()) { // A* 主循环
      const nextEntry = Q.poll();
      if (!nextEntry) break;
      const [, cur_G, slot, cur_angout] = nextEntry;
      const cur_i = workspace.stopIndices[slot]!;
      const arrival = workspace.arrivals[slot]!;
      const cur_node = index.nodes[arrival]!;
      const cur_fromWay = index.ways[arrival]!;
      /*
          cur_G: 当前路径得分
          cur_i: 当前已到达几个车站
          cur_node: 当前所在节点
          cur_fromWay: 从哪一条路径到达当前节点
          cur_angout: 当前运行方向的角度
      */

      const opt_G = workspace.scores[slot]!;
      if (opt_G < cur_G) continue; // 已经有更优路径到达该状态

      if (cur_i === finalStop) { // 到达终点
        return reconstructPath(core, index, workspace, slot, cur_node, cur_G);
      }
      const atScheduledStop = (workspace.flags[slot]! & AT_SCHEDULED_STOP) !== 0;
      const nextStop = cur_i + 1;

      for (const edge of route.adjacencyList.get(cur_node) || []) { // 枚举下一条路径
        const { nxt_node, nxt_wayId, len, name, angin, angout, waylevel, direction, oneway } = edge;
        const distanceFactor = waylevel[speedIndex];
        if (distanceFactor === Infinity) continue;

        const d1 = Math.abs(cur_angout - angin); // 在当前点的偏转角度
        let reversalPenalty = 0;

        if (cur_fromWay != -1 && (d1 < 180 - 60 || 180 + 60 < d1)) { // 换向
          if (atScheduledStop) { // 停站换向
            reversalPenalty = Reverse_Penalty;
          } else if (rail.stationNodes.has(cur_node)) { // 技停换向
            reversalPenalty = Reverse_Unstop_Penalty;
          } else {
            continue;
            // 一般来说不会在非办客车站换向，例外写在了 NON_PASSENGER_REVERSAL_STATIONS 里
          }
        }
        const directionFactor = (oneway === 1 && direction === 1) || (oneway === -1 && direction === 0) ? 1.2 : 1;
        const nameFactor = name ? 1 : 3;
        const travelCost = edge.travelCost?.[speedIndex];
        const adjustedLength = travelCost === undefined
          ? (len * nameFactor + reversalPenalty) * directionFactor * distanceFactor
          : (travelCost * nameFactor + reversalPenalty * distanceFactor) * directionFactor;

        const nextArrival = internRouteArrival(index, nxt_node, nxt_wayId, edge);
        const score = cur_G + adjustedLength;
        const flags = direction | (reversalPenalty ? REVERSED : 0);
        const reachesStop = stopCoors[nextStop]!.includes(nxt_node);
        if (reachesStop) {
          offerArrival(nextStop, nextArrival, score, slot, flags | AT_SCHEDULED_STOP, angout);
          if (nextStop === finalStop) continue;
        }
        // 中间站可以先通过一个候选节点，再在同站另一节点停靠。
        offerArrival(cur_i, nextArrival, score, slot, flags, angout);
      }
    }

    return null; // 未找到路径
  } finally {
    releaseRouteSearchState(workspace);
  }
}

/*
    返回最短路信息

    返回 Object { path: Array<Array<[Number, 0/1/2/3]>>, score: Number }
    path 数组的每一项表示相邻两站间路径的信息，格式为
      0/1 表示 way 的方向，0=正向，1=反向
      2/3 表示站点，3=换向；区间首尾为实际停站边界

    举例

*/
/**
 * 功能：根据 A* 回溯表重建路径结果。
 * 副作用：无。
 * @param {CoreRuntime} core
 * @param {RouteStateIndex} index
 * @param {RouteSearchWorkspace} workspace
 * @param {number} slot
 * @param {NodeId} node
 * @param {number} score
 * @returns {{ paths: unknown[], dists: number[], score: number }}
 */
function reconstructPath(
  core: PreparedRouteRuntime,
  index: RouteStateIndex,
  workspace: RouteSearchWorkspace,
  slot: number,
  node: NodeId,
  score: number
): ShortestPathResult {
  const rail = getRailCore(core);
  const paths: RoutePathItem[][] = [];
  const dists: number[] = [];
  let laststation = '';
  let nodeID = node;

  while (workspace.parents[slot] !== -1) {
    const parent = workspace.parents[slot]!;
    const node = index.nodes[workspace.arrivals[parent]!]!;
    const waylevel = workspace.stopIndices[parent]!;
    const id = index.ways[workspace.arrivals[slot]!]!;
    const flags = workspace.flags[slot]!;
    const direction = (flags & 1) as 0 | 1;
    const reversed = (flags & REVERSED) !== 0;
    slot = parent;

    if (paths[waylevel] == null) {
      paths[waylevel] = [[nodeID, 2]];
      dists[waylevel] = 0;
      laststation = '';
    }
    const path = paths[waylevel]!;
    path.push([id, direction]);
    dists[waylevel] = dists[waylevel]! + rail.waysMap.get(id)!.len;

    const isStation = rail.stationNodes.get(node);

    if (isStation && isStation != laststation) {
      if (reversed) path.push([node, 3]);
      else path.push([node, 2]);
      nodeID = node;
    }
  }
  paths.forEach(x => x.reverse());
  return { paths: paths, dists: dists, score: score };
}
