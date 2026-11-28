/** 线路和路段查询的展示转换；仅处理普通铁路数据，无地图实现依赖。 */
import type { Coord2D, MWay, NodeId, StationRecord, WayId } from '../../../core/index.ts';

import type { InfoWayPayload } from '../../presentation/infoTypes.ts';

import { getWayOnewayAngle } from '../../presentation/railway.ts';

import { analyzeRailwayTopology, buildRailNodeConnectionIndex } from '../../../core/analysis.ts';
import type { RailNodeConnection, RailwayTopologyNode } from '../../../core/analysis.ts';

type RailAdjacencyEdge = { name?: string };
type WayConnection = RailNodeConnection;
type RailStationProjectionItem = { id: NodeId, name: string, t: number };
type DisplayStopNode = { id: string, name: string, nodes: number[], centroid: Coord2D };
type RailViewModel = {
  adjacencyList: Record<string, string[]>;
  stationProjection: RailStationProjectionItem[];
  chains: string[][];
  railStops: DisplayStopNode[];
  degree3Stations: Array<{ name: string, neighbors: string[] }>;
};
type RailViewModelParams = {
  railName: string;
  railWayIds: WayId[];
  waysMap: ReadonlyMap<WayId, MWay>;
  stationNodes: ReadonlyMap<NodeId, string>;
  nodeConnections: ReadonlyMap<NodeId, readonly RailAdjacencyEdge[]>;
  nodesArray: readonly (readonly [number, number])[];
  stationsById: ReadonlyMap<string, StationRecord>;
  calculateCentroid: (nodes: readonly number[]) => Coord2D;
};
type WayTrainQueryResultItem = {
  trainId: string;
  name: string;
  type: string;
  from: string;
  to: string;
  directions: readonly (0 | 1)[];
  passTime: number | null;
  passDirection: 0 | 1 | null;
};
type WayDetailViewModelParams = {
  featureId: WayId;
  wayBase: MWay;
  nodeConnections: ReadonlyMap<NodeId, readonly WayConnection[]>;
  wayTrains: readonly WayTrainQueryResultItem[];
  selectedCoordinate?: Coord2D | null;
};

const displayConnectionIndexes = new WeakMap<ReadonlyMap<WayId, MWay>, ReadonlyMap<NodeId, readonly WayConnection[]>>();

/**
 * 功能：从路段端点读取详情页所需的物理连接，不使用寻路图的通行限制或权重。
 * 输入：实例固定的只读路段索引、请求节点；输出：独立 Map 与共享冻结的连接记录。
 * 边界：空请求不建索引，未知节点对应空数组；铁路更换后按新索引独立缓存。
 * 副作用：首次查询缓存端点索引，后续查询复用；不修改输入。
 */
export function getNodeConnectionsForDisplay(waysMap: ReadonlyMap<WayId, MWay>, nodes: readonly NodeId[]): ReadonlyMap<NodeId, readonly WayConnection[]> {
  if (nodes.length === 0) return new Map();
  let index = displayConnectionIndexes.get(waysMap);
  if (!index) {
    const connections = buildRailNodeConnectionIndex(waysMap);
    index = new Map(Array.from(connections, ([node, items]) => [
      node, Object.freeze(items.map((item) => Object.freeze(item))),
    ]));
    displayConnectionIndexes.set(waysMap, index);
  }
  return new Map(nodes.map((node) => [node, index.get(node) ?? []]));
}

/**
 * 功能：对点集执行线性拟合并返回基准点+方向向量（用于线路投影排序）。
 * 副作用：无。
 * @param {Coord2D[]} points
 * @returns {{ anchor: Coord2D, dir: Coord2D }}
 */
function fitLine(points: Coord2D[]): { anchor: Coord2D; dir: Coord2D } {
  if (points.length < 2) {
    return {
      anchor: points[0] || [0, 0],
      dir: [1, 0],
    };
  }

  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumX2 = 0;

  points.forEach(([x, y]) => {
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumX2 += x * x;
  });

  const n = points.length;
  const denom = n * sumX2 - sumX * sumX;
  if (Math.abs(denom) < 1e-9) {
    return {
      anchor: [sumX / n, sumY / n],
      dir: [0, 1],
    };
  }

  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return {
    anchor: [0, intercept],
    dir: [1, slope],
  };
}

/**
 * 功能：归一化并固定方向向量（避免链路排序方向抖动）。
 * 副作用：无。
 * @param {Coord2D} dir
 * @returns {Coord2D}
 */
function normalizeLineDirection(dir: Coord2D): Coord2D {
  const len = Math.hypot(dir[0], dir[1]);
  let normalized: Coord2D = len > 0 ? [dir[0] / len, dir[1] / len] : [1, 0];

  if (Math.abs(normalized[0]) >= Math.abs(normalized[1])) {
    if (normalized[0] < 0) normalized = [-normalized[0], -normalized[1]];
  } else if (normalized[1] < 0) {
    normalized = [-normalized[0], -normalized[1]];
  }
  return normalized;
}

/**
 * 功能：对线路中的站点节点做投影排序，并计算每个站名的平均投影值。
 * 副作用：无。
 * @param {readonly NodeId[]} railNodeIds
 * @param {ReadonlyMap<NodeId, string>} stationNodes
 * @param {Coord2D[]} nodesArray
 * @returns {{ stationProjection: RailStationProjectionItem[], stationProjectionByName: Map<string, number> }}
 */
function buildRailStationProjection(
  railNodeIds: readonly NodeId[],
  stationNodes: ReadonlyMap<NodeId, string>,
  nodesArray: readonly (readonly [number, number])[]
): { stationProjection: RailStationProjectionItem[]; stationProjectionByName: Map<string, number> } {
  const stationNodeIds = railNodeIds.filter((nodeId) => stationNodes.has(nodeId));
  const getNodeCoord = (nodeId: NodeId): Coord2D | undefined => {
    const coordinate = nodesArray[nodeId];
    return coordinate ? [...coordinate] : undefined;
  };

  const stationPoints = stationNodeIds.map(getNodeCoord).filter((coord): coord is Coord2D => Boolean(coord));
  const fitPoints = stationPoints.length >= 2
    ? stationPoints
    : railNodeIds.map(getNodeCoord).filter((coord): coord is Coord2D => Boolean(coord));

  const { anchor, dir } = fitLine(fitPoints);
  const lineDir = normalizeLineDirection(dir);
  const projectNode = (nodeId: NodeId): number | null => {
    const coord = getNodeCoord(nodeId);
    if (!coord) return null;
    const dx = coord[0] - anchor[0];
    const dy = coord[1] - anchor[1];
    return dx * lineDir[0] + dy * lineDir[1];
  };

  const stationProjection = stationNodeIds
    .map((id) => ({
      id,
      name: stationNodes.get(id),
      t: projectNode(id),
    }))
    .filter((item): item is RailStationProjectionItem => Boolean(item.name) && item.t !== null)
    .map((item) => ({
      id: item.id,
      name: item.name,
      t: item.t,
    }))
    .sort((a, b) => a.t - b.t);

  const sumByName = new Map<string, number>();
  const countByName = new Map<string, number>();
  stationProjection.forEach(({ name, t }) => {
    sumByName.set(name, (sumByName.get(name) || 0) + t);
    countByName.set(name, (countByName.get(name) || 0) + 1);
  });

  const stationProjectionByName = new Map<string, number>();
  sumByName.forEach((sum, name) => {
    const count = countByName.get(name) || 1;
    stationProjectionByName.set(name, sum / count);
  });

  return { stationProjection, stationProjectionByName };
}

/** 根据投影统一链的视觉方向与排列顺序，不改变 Core 的拓扑链。 */
function sortStationChainsForDisplay(
  chains: readonly (readonly string[])[],
  stationProjectionByName: Map<string, number>,
): string[][] {
  const orientedChains = chains.map((chain) => {
    if (chain.length <= 1) return [...chain];
    const startStationName = chain[0];
    const endStationName = chain[chain.length - 1];
    const startProj = startStationName === undefined ? undefined : stationProjectionByName.get(startStationName);
    const endProj = endStationName === undefined ? undefined : stationProjectionByName.get(endStationName);
    if (startProj != null && endProj != null && startProj > endProj) {
      return [...chain].reverse();
    }
    return [...chain];
  });

  const chainKey = (chain: string[]): number => {
    const keyStationName = chain[0];
    const keyProj = keyStationName === undefined ? undefined : stationProjectionByName.get(keyStationName);
    return keyProj == null ? Infinity : keyProj;
  };

  return orientedChains.slice().sort((a, b) => {
    const ka = chainKey(a);
    const kb = chainKey(b);
    if (ka === kb) return 0;
    return ka < kb ? -1 : 1;
  });
}

/**
 * 功能：将链路内站点映射成地图文字标注所需结构。
 * 副作用：无。
 * @param {readonly string[]} stationIds
 * @param {ReadonlyMap<string, StationRecord>} stationsById
 * @param {(nodes: number[]) => Coord2D} calculateCentroid
 * @returns {DisplayStopNode[]}
 */
function buildRailStopsForDisplay(
  stationIds: readonly string[],
  stationsById: ReadonlyMap<string, StationRecord>,
  calculateCentroid: (nodes: readonly number[]) => Coord2D
): DisplayStopNode[] {
  return stationIds
    .map((id) => {
      const station = stationsById.get(id);
      if (!station?.nodes?.length) return null;
      return {
        id,
        name: station.name,
        nodes: station.nodes,
        centroid: calculateCentroid(station.nodes),
      };
    })
    .filter((item): item is DisplayStopNode => Boolean(item));
}

/**
 * 功能：构建线路详情页所需的纯展示模型（邻接、链路、投影、标注点）。
 * 副作用：无。
 * @param {{
 *   railName: string,
 *   railWayIds: WayId[],
 *   waysMap: ReadonlyMap<WayId, MWay>,
 *   stationNodes: ReadonlyMap<NodeId, string>,
 *   nodeConnections: ReadonlyMap<NodeId, readonly RailAdjacencyEdge[]>,
 *   nodesArray: readonly (readonly [number, number])[],
 *   stationsById: ReadonlyMap<string, StationRecord>,
 *   calculateCentroid: (nodes: readonly number[]) => Coord2D
 * }} params
 * @returns {RailViewModel}
 */
export function buildRailViewModel(params: RailViewModelParams): RailViewModel {
  const {
    railName,
    railWayIds,
    waysMap,
    stationNodes,
    nodeConnections,
    nodesArray,
    stationsById,
    calculateCentroid,
  } = params;

  const topology = analyzeRailwayTopology({ railName, railWayIds, waysMap, stationNodes, nodeConnections });
  const topologyNodeId = (node: RailwayTopologyNode): string => node.type === 'station' ? node.stationId : node.name;
  const stationName = (id: string): string => stationsById.get(id)?.name || id;
  const adjacencyList: Record<string, string[]> = Object.fromEntries(
    topology.adjacency.map(({ node, neighbors }) => [topologyNodeId(node), neighbors.map(topologyNodeId)])
  );

  const { stationProjection, stationProjectionByName } =
    buildRailStationProjection(topology.nodeIds, stationNodes, nodesArray);
  const chains = sortStationChainsForDisplay(topology.chains, stationProjectionByName);
  const railStops = buildRailStopsForDisplay(topology.stationIds, stationsById, calculateCentroid);

  return {
    adjacencyList,
    stationProjection: stationProjection.map((item) => ({ ...item, name: stationName(item.name) })),
    chains: chains.map((chain) => chain.map(stationName)),
    railStops,
    degree3Stations: topology.branchStations.map((item) => ({
      name: stationName(item.stationId),
      neighbors: item.neighbors.map(stationName),
    })),
  };
}

/**
 * 功能：构建线路详情卡片的纯展示数据（端点邻接、单向角度、经由车次）。
 * 副作用：无。
 * @param {{
 *   featureId: WayId,
 *   wayBase: MWay,
 *   nodeConnections: ReadonlyMap<NodeId, readonly WayConnection[]>,
 *   wayTrains: Array<{
 *     code: string,
 *     type: string,
 *     from: string,
 *     to: string,
 *     directions: readonly (0 | 1)[],
 *     passTime: number | null,
 *     passDirection: 0 | 1 | null,
 *   }>,
 *   selectedCoordinate?: Coord2D | null,
 * }} params
 * @returns {import('../../presentation/infoTypes.ts').InfoWayPayload}
 */
export function buildWayDetailViewModel(params: WayDetailViewModelParams): InfoWayPayload {
  const {
    featureId,
    wayBase,
    nodeConnections,
    wayTrains,
    selectedCoordinate,
  } = params;

  const rawDirectionAngles = (wayBase?.endpos || []).map((row) => row?.[1] ?? null);
  let endposSwapped = false;
  let directionTrainCounts: [number, number] = [0, 0];

  const way: InfoWayPayload = {
    mode: 'way',
    id: featureId,
    osmWayIds: Array.from(new Set(wayBase.osmWayIds || [])),
    tags: { ...wayBase.tags },
    len: wayBase.len,
    neighbour: Array.isArray(wayBase.neighbour)
      ? wayBase.neighbour.filter((id) => String(id) !== String(featureId))
      : [],
    onewayAngle: getWayOnewayAngle(wayBase),
    endpos: (wayBase.endpos || []).map((row): InfoWayPayload['endpos'][number] => [row[0], row[1], []]),
    trains: [],
    trainDirectionCounts: [],
  };
  if (wayBase.oneway !== undefined) way.oneway = wayBase.oneway;

  if (
    way.endpos.length >= 2 &&
    Math.sin((way.endpos[0]![1] / 180) * Math.PI) < Math.sin((way.endpos[1]![1] / 180) * Math.PI)
  ) {
    way.endpos = [way.endpos[1]!, way.endpos[0]!];
    endposSwapped = true;
  }

  way.endpos.forEach((ep: InfoWayPayload['endpos'][number]) => {
    const adjacency = nodeConnections.get(ep[0]) || [];
    ep[2] = adjacency.filter((item: WayConnection) => item.wayId !== featureId)
      .map((item) => ({ nxt_wayId: item.wayId, name: item.name, angin: item.entryAngle }));
  });

  if (Array.isArray(selectedCoordinate) && selectedCoordinate.length >= 2) {
    way.selectedCoordinate = [selectedCoordinate[0], selectedCoordinate[1]];
  }

  way.trains = (wayTrains || []).map((train: WayTrainQueryResultItem) => {
    (train.directions || []).forEach((direction: 0 | 1) => {
      directionTrainCounts[direction] += 1;
    });

    return {
      trainId: train.trainId,
      name: train.name,
      type: train.type,
      from: train.from,
      to: train.to,
      passTime: train.passTime,
      passDirection: train.passDirection,
      directionAngle: train.passDirection === 0 || train.passDirection === 1
        ? rawDirectionAngles[train.passDirection ^ 1] ?? null
        : null,
    };
  });

  if (endposSwapped) {
    directionTrainCounts = [directionTrainCounts[1], directionTrainCounts[0]];
  }

  way.trainDirectionCounts = way.endpos.length >= 2
    ? [
      {
        fromNodeId: way.endpos[0]![0],
        toNodeId: way.endpos[1]![0],
        angle: way.endpos[0]![1] ?? null,
        count: directionTrainCounts[1],
      },
      {
        fromNodeId: way.endpos[1]![0],
        toNodeId: way.endpos[0]![0],
        angle: way.endpos[1]![1] ?? null,
        count: directionTrainCounts[0],
      },
    ]
    : [];

  return way;
}
