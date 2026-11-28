/** 路由状态的数值编号与搜索工作区；不改写图，也不缓存边成本或启发距离。 */
import type { NodeId, WayId } from '../types.ts';

export interface RouteSearchWorkspace {
  slotsByStop: Map<number, number>[];
  scores: Float64Array;
  parents: Int32Array;
  arrivals: Uint32Array;
  stopIndices: Uint32Array;
  flags: Uint8Array;
  used: number;
  inUse: boolean;
}

export interface RouteStateIndex {
  byNode: Map<NodeId, Map<WayId, number>>;
  nodes: NodeId[];
  ways: WayId[];
  byEdge: WeakMap<object, number>;
  workspace: RouteSearchWorkspace;
}

const indexes = new WeakMap<object, RouteStateIndex>();

function createWorkspace(): RouteSearchWorkspace {
  return {
    slotsByStop: [], scores: new Float64Array(0), parents: new Int32Array(0),
    arrivals: new Uint32Array(0), stopIndices: new Uint32Array(0), flags: new Uint8Array(0),
    used: 0, inUse: false,
  };
}

/** 索引按图隔离并懒分配；重入查询使用独立工作区，图释放后缓存可回收。 */
export function acquireRouteSearchState(graph: object, stopCount: number): {
  index: RouteStateIndex;
  workspace: RouteSearchWorkspace;
} {
  let index = indexes.get(graph);
  if (!index) {
    index = { byNode: new Map(), nodes: [], ways: [], byEdge: new WeakMap(), workspace: createWorkspace() };
    indexes.set(graph, index);
  }
  const workspace = index.workspace.inUse ? createWorkspace() : index.workspace;
  workspace.slotsByStop = Array.from({ length: stopCount }, () => new Map<number, number>());
  workspace.used = 0;
  workspace.inUse = true;
  return { index, workspace };
}

/** 查询结束只保留数值数组容量，不保留上一查询的分数索引或调用方数据。 */
export function releaseRouteSearchState(workspace: RouteSearchWorkspace): void {
  workspace.slotsByStop = [];
  workspace.inUse = false;
}

/** 按完整节点/线路 ID 编号，不做位打包；同节点同线路的自环仍合并为同一状态。 */
export function internRouteArrival(index: RouteStateIndex, node: NodeId, way: WayId, edge?: object): number {
  const cached = edge ? index.byEdge.get(edge) : undefined;
  if (cached !== undefined && index.nodes[cached] === node && index.ways[cached] === way) return cached;
  let byWay = index.byNode.get(node);
  if (!byWay) {
    byWay = new Map();
    index.byNode.set(node, byWay);
  }
  let arrival = byWay.get(way);
  if (arrival === undefined) {
    arrival = index.nodes.length;
    index.nodes.push(node);
    index.ways.push(way);
    byWay.set(way, arrival);
  }
  if (edge) index.byEdge.set(edge, arrival);
  return arrival;
}

/** 只为实际到达的状态分配槽位，避免按整张图乘停站数分配空间。 */
export function allocateRouteSearchSlot(workspace: RouteSearchWorkspace, stop: number, arrival: number): number {
  const slot = workspace.used;
  if (slot >= workspace.scores.length) {
    const capacity = Math.min(0x7fffffff, Math.max(4096, workspace.scores.length * 2));
    if (slot >= capacity) throw new RangeError('Route search has too many states.');
    const scores = new Float64Array(capacity); scores.set(workspace.scores); workspace.scores = scores;
    const parents = new Int32Array(capacity); parents.set(workspace.parents); workspace.parents = parents;
    const arrivals = new Uint32Array(capacity); arrivals.set(workspace.arrivals); workspace.arrivals = arrivals;
    const stops = new Uint32Array(capacity); stops.set(workspace.stopIndices); workspace.stopIndices = stops;
    const flags = new Uint8Array(capacity); flags.set(workspace.flags); workspace.flags = flags;
  }
  workspace.used += 1;
  workspace.slotsByStop[stop]!.set(arrival, slot);
  workspace.scores[slot] = Infinity;
  workspace.parents[slot] = -1;
  workspace.arrivals[slot] = arrival;
  workspace.stopIndices[slot] = stop;
  return slot;
}
