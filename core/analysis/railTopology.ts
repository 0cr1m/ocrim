/** 铁路物理连接与站点拓扑；不使用寻路权重、通行限制或展示排序。 */
import type { MWay, NodeId, WayId } from '../contracts.ts';
import { getNamedRailwayName } from '../rules/railwayTags.ts';

export interface RailNodeConnection {
  readonly wayId: WayId;
  readonly name: string;
  readonly entryAngle: number;
}

type RailAdjacencyEdge = Partial<Pick<RailNodeConnection, 'name'>>;

/** 外部线路与真实车站有不同身份，避免把线路名称当成站点 ID。 */
export type RailwayTopologyNode =
  | { type: 'station'; stationId: string }
  | { type: 'railway'; name: string };

export interface RailwayTopology {
  nodeIds: NodeId[];
  stationIds: string[];
  adjacency: Array<{ node: RailwayTopologyNode; neighbors: RailwayTopologyNode[] }>;
  chains: string[][];
  branchStations: Array<{ stationId: string; neighbors: string[] }>;
}

export interface RailwayTopologyInput {
  readonly railName: string;
  readonly railWayIds: readonly WayId[];
  readonly waysMap: ReadonlyMap<WayId, MWay>;
  readonly stationNodes: ReadonlyMap<NodeId, string>;
  readonly nodeConnections: ReadonlyMap<NodeId, readonly RailAdjacencyEdge[]>;
}

/** 创建独立端点连接索引，包含货运路段；不修改输入或保留跨调用缓存。 */
export function buildRailNodeConnectionIndex(waysMap: ReadonlyMap<WayId, MWay>): Map<NodeId, RailNodeConnection[]> {
  const connections = new Map<NodeId, RailNodeConnection[]>();
  for (const [wayId, way] of waysMap) {
    const name = getNamedRailwayName(way.tags) || '';
    for (const [node, entryAngle] of way.endpos.slice(0, 2)) {
      const items = connections.get(node) ?? [];
      if (!connections.has(node)) connections.set(node, items);
      items.push({ wayId, name, entryAngle });
    }
  }
  return connections;
}

/** 按发布数据中的线路名称匹配路段，不修改输入。 */
export function findRailWayIdsByName(waysMap: ReadonlyMap<WayId, MWay>, railName: string): WayId[] {
  return Array.from(waysMap.entries())
    .filter(([, way]) => way.tags?.name === railName)
    .map(([id]) => id);
}

/**
 * 功能：基于线路 way 列表构建无向节点图。
 * 副作用：无。
 * @param {WayId[]} railWayIds
 * @param {ReadonlyMap<WayId, MWay>} waysMap
 * @returns {Map<NodeId, Set<NodeId>>}
 */
function buildRailNodeGraph(railWayIds: readonly WayId[], waysMap: ReadonlyMap<WayId, MWay>): Map<NodeId, Set<NodeId>> {
  const railGraph = new Map<NodeId, Set<NodeId>>();

  const addEdge = (from: NodeId, to: NodeId): void => {
    if (!railGraph.has(from)) railGraph.set(from, new Set());
    railGraph.get(from)?.add(to);
  };

  railWayIds.forEach((id) => {
    const way = waysMap.get(id);
    const start = way?.endpos?.[0]?.[0];
    const end = way?.endpos?.[1]?.[0];
    if (start === undefined || end === undefined) return;
    addEdge(start, end);
    addEdge(end, start);
  });

  return railGraph;
}

/**
 * 功能：沿线路节点图收缩到“站点-站点”邻接关系（跨站中间节点被折叠）。
 * 副作用：无。
 * @param {Map<NodeId, Set<NodeId>>} railGraph
 * @param {ReadonlyMap<NodeId, string>} stationNodes
 * @param {ReadonlyMap<NodeId, readonly RailAdjacencyEdge[]>} nodeConnections
 * @param {string} railName
 * @returns {Map<string, Set<string>>}
 */
function buildRailStationAdjacency(
  railGraph: Map<NodeId, Set<NodeId>>,
  stationNodes: ReadonlyMap<NodeId, string>,
  nodeConnections: ReadonlyMap<NodeId, readonly RailAdjacencyEdge[]>,
  railName: string
): Map<string, Set<string>> {
  const stationAdjacency = new Map<string, Set<string>>();

  const ensureStation = (name: string): void => {
    if (!stationAdjacency.has(name)) stationAdjacency.set(name, new Set());
  };
  const addAdjacency = (from: string, to: string): void => {
    ensureStation(from);
    ensureStation(to);
    stationAdjacency.get(from)?.add(to);
    stationAdjacency.get(to)?.add(from);
  };
  const isLeafNode = (nodeId: NodeId): boolean => {
    const neighbors = railGraph.get(nodeId);
    return !neighbors || neighbors.size <= 1;
  };
  const addLeafWays = (startName: string, nodeId: NodeId): void => {
    const leafAdj = nodeConnections.get(nodeId);
    if (!leafAdj) return;
    leafAdj.forEach(({ name }: RailAdjacencyEdge) => {
      if (!name || name === railName) return;
      addAdjacency(startName, name);
    });
  };

  for (const nodeId of railGraph.keys()) {
    if (!stationNodes.has(nodeId)) continue;

    const startName = stationNodes.get(nodeId);
    if (!startName) continue;
    ensureStation(startName);

    const visited = new Set<NodeId>([nodeId]);
    const stack: NodeId[] = Array.from(railGraph.get(nodeId) || []);

    while (stack.length) {
      const cur = stack.pop();
      if (cur === undefined || visited.has(cur)) continue;
      visited.add(cur);

      const curStation = stationNodes.get(cur);
      if (curStation) {
        if (curStation !== startName) {
          addAdjacency(startName, curStation);
        }
        continue;
      }

      if (isLeafNode(cur)) {
        addLeafWays(startName, cur);
        continue;
      }

      const neighbors = railGraph.get(cur);
      if (!neighbors) continue;
      neighbors.forEach((next: NodeId) => {
        if (!visited.has(next)) stack.push(next);
      });
    }
  }

  return stationAdjacency;
}

/**
 * 功能：将站点邻接关系限制到“真实站点集合”，避免引入外部线名噪声。
 * 副作用：无。
 * @param {Map<string, Set<string>>} stationAdjacency
 * @param {Set<string>} stationNameSet
 * @returns {Map<string, Set<string>>}
 */
function buildStationGraphFromAdjacency(
  stationAdjacency: Map<string, Set<string>>,
  stationNameSet: Set<string>
): Map<string, Set<string>> {
  const stationGraph = new Map<string, Set<string>>();
  const ensureStationNode = (name: string): void => {
    if (!stationGraph.has(name)) stationGraph.set(name, new Set());
  };

  stationAdjacency.forEach((neighbors, name) => {
    if (!stationNameSet.has(name)) return;
    ensureStationNode(name);

    neighbors.forEach((neighbor) => {
      if (!stationNameSet.has(neighbor)) return;
      ensureStationNode(neighbor);
      stationGraph.get(name)?.add(neighbor);
    });
  });

  return stationGraph;
}

/**
 * 功能：收集度数不小于阈值的站点（用于分支线路诊断）。
 * 副作用：无。
 * @param {Map<string, Set<string>>} stationGraph
 * @param {number} [minDegree=3]
 * @returns {Array<{ name: string, neighbors: string[] }>}
 */
function collectHighDegreeStations(
  stationGraph: Map<string, Set<string>>,
  minDegree = 3
): Array<{ name: string, neighbors: string[] }> {
  const result: Array<{ name: string, neighbors: string[] }> = [];
  stationGraph.forEach((neighbors, name) => {
    if (neighbors.size >= minDegree) {
      result.push({ name, neighbors: Array.from(neighbors) });
    }
  });
  return result;
}

function buildStationChains(
  stationGraph: Map<string, Set<string>>
): string[][] {
  const degree = (name: string): number => stationGraph.get(name)?.size || 0;
  const edgeKey = (a: string, b: string): string => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const visitedEdges = new Set<string>();
  const isEdgeVisited = (a: string, b: string): boolean => visitedEdges.has(edgeKey(a, b));
  const markEdge = (a: string, b: string): void => {
    visitedEdges.add(edgeKey(a, b));
  };

  const buildChain = (start: string, next: string): string[] => {
    const chain: string[] = [start];
    let prev = start;
    let cur: string | undefined = next;

    while (cur !== undefined) {
      chain.push(cur);
      markEdge(prev, cur);

      const neighbors = stationGraph.get(cur);
      if (!neighbors || neighbors.size !== 2) break;

      let nextNode: string | undefined;
      for (const name of neighbors) {
        if (name !== prev) {
          nextNode = name;
          break;
        }
      }
      if (nextNode === undefined || isEdgeVisited(cur, nextNode)) break;
      prev = cur;
      cur = nextNode;
    }

    return chain;
  };

  const chains: string[][] = [];
  stationGraph.forEach((neighbors, name) => {
    if (degree(name) !== 2) {
      if (neighbors.size === 0) {
        chains.push([name]);
        return;
      }

      neighbors.forEach((neighbor) => {
        if (!isEdgeVisited(name, neighbor)) {
          chains.push(buildChain(name, neighbor));
        }
      });
    }
  });

  stationGraph.forEach((neighbors, name) => {
    neighbors.forEach((neighbor) => {
      if (!isEdgeVisited(name, neighbor)) {
        const chain = buildChain(name, neighbor);
        if (chain.length > 1 && chain[0] === chain[chain.length - 1]) chain.pop();
        chains.push(chain);
      }
    });
  });

  return chains;
}

/**
 * 收缩路段图，返回站点连接、分支和连续链；链的方向与展示顺序由调用方决定。
 * 节点和站点均使用唯一 ID；外部线名以独立类型返回。结果完全独立于输入。
 */
export function analyzeRailwayTopology(params: RailwayTopologyInput): RailwayTopology {
  const { railName, railWayIds, waysMap, stationNodes, nodeConnections } = params;
  const railGraph = buildRailNodeGraph(railWayIds, waysMap);
  const stationAdjacency = buildRailStationAdjacency(railGraph, stationNodes, nodeConnections, railName);
  const stationIdSet = new Set(stationNodes.values());
  const stationGraph = buildStationGraphFromAdjacency(stationAdjacency, stationIdSet);
  const toNode = (id: string): RailwayTopologyNode => stationIdSet.has(id)
    ? { type: 'station', stationId: id }
    : { type: 'railway', name: id };
  return {
    nodeIds: Array.from(railGraph.keys()),
    stationIds: Array.from(stationGraph.keys()),
    adjacency: Array.from(stationAdjacency, ([id, neighbors]) => ({
      node: toNode(id), neighbors: Array.from(neighbors, toNode),
    })),
    chains: buildStationChains(stationGraph),
    branchStations: collectHighDegreeStations(stationGraph, 3)
      .map(({ name, neighbors }) => ({ stationId: name, neighbors })),
  };
}
