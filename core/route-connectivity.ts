/** 本次路线图的弱连通分量，仅用于排除一定不可达的相邻停站。 */
import type { RouteCore } from './route.ts';
import type { MWay, NodeId, WayId } from './types.ts';

export interface RouteConnectivity {
  byTrainMode: readonly [ReadonlyMap<NodeId, NodeId>, ReadonlyMap<NodeId, NodeId>];
}

/**
 * 功能：创建独立的弱连通分量构建器，按大小合并并压缩内部路径。
 * 副作用：仅修改本次构建器拥有的 Map，完成后返回独立的节点分量索引。
 */
function createComponentBuilder() {
  const parent = new Map<NodeId, NodeId>();
  const sizes = new Map<NodeId, number>();
  /** 功能：读取并压缩内部并查集路径；未知节点作为单点分量加入，输入图不变。 */
  const findRoot = (node: NodeId): NodeId => {
    if (!parent.has(node)) {
      parent.set(node, node);
      sizes.set(node, 1);
    }
    let root = node;
    while (parent.get(root)! !== root) root = parent.get(root)!;
    while (node !== root) {
      const next = parent.get(node)!;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  return {
    add: findRoot,
    connect(first: NodeId, second: NodeId): void {
      let firstRoot = findRoot(first);
      let secondRoot = findRoot(second);
      if (firstRoot === secondRoot) return;
      if (sizes.get(firstRoot)! < sizes.get(secondRoot)!) {
        [firstRoot, secondRoot] = [secondRoot, firstRoot];
      }
      parent.set(secondRoot, firstRoot);
      sizes.set(firstRoot, sizes.get(firstRoot)! + sizes.get(secondRoot)!);
    },
    finish: (): ReadonlyMap<NodeId, NodeId> => new Map([...parent.keys()].map((node) => [node, findRoot(node)])),
  };
}

/** 按实际车型排除 Infinity 禁行边，仍不把方向或转弯限制当作可达保证。 */
function buildModeComponents(route: RouteCore, mode: 0 | 1): ReadonlyMap<NodeId, NodeId> {
  const builder = createComponentBuilder();
  for (const [node, edges] of route.adjacencyList) {
    builder.add(node);
    for (const edge of edges) {
      if (edge.waylevel[mode] !== Infinity) builder.connect(node, edge.nxt_node);
    }
  }
  return builder.finish();
}

/**
 * 功能：从路段端点创建不含车型限制的物理连通性预检，避免为跨孤立路网构建完整寻路图。
 * 边界：包含货运、禁行等端点连接，仅用于必要条件；通过后仍须按实际规则执行 A*。
 * 副作用：不修改输入，两个车型共用本次创建的同一份只读分量索引。
 */
export function createPhysicalRouteConnectivity(waysMap: ReadonlyMap<WayId, MWay>): RouteConnectivity {
  const builder = createComponentBuilder();
  for (const way of waysMap.values()) {
    const start = way.endpos[0]?.[0];
    const end = way.endpos[1]?.[0];
    if (start !== undefined && end !== undefined) builder.connect(start, end);
  }
  const components = builder.finish();
  return { byTrainMode: [components, components] };
}

/**
 * 功能：为本次路线图分别创建普速和高速连通性索引。
 * 输入：已按线路规则生成的邻接表；输出：两个只读分量索引。
 * 副作用：无；不修改邻接表，不在模块内缓存，后续图必须重新创建索引。
 */
export function createRouteConnectivity(route: RouteCore): RouteConnectivity {
  return { byTrainMode: [buildModeComponents(route, 0), buildModeComponents(route, 1)] };
}

/**
 * 功能：查找首个无共同弱连通分量的相邻停站区间。
 * 输入：本次图索引、各停站的全部节点和高速属性；输出：区间起点序号或 null。
 * 边界：任一节点对共享分量就保留该区间；null 只代表通过必要条件，仍须执行 A*。
 * 副作用：无；未知节点视为独立单点，空组无法通过对应区间。
 */
export function findDisconnectedRouteLeg(
  connectivity: RouteConnectivity,
  stopNodes: readonly (readonly NodeId[])[],
  highSpeed: 0 | 1 | boolean,
): number | null {
  const components = connectivity.byTrainMode[highSpeed ? 1 : 0];
  for (let index = 1; index < stopNodes.length; index += 1) {
    const firstComponents = new Set(stopNodes[index - 1]!.map((node) => components.get(node) ?? node));
    if (!stopNodes[index]!.some((node) => firstComponents.has(components.get(node) ?? node))) {
      return index - 1;
    }
  }
  return null;
}
