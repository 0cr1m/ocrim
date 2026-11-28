/** 展示几何工具；只接收坐标数据，不依赖核心实例或地图实现。 */
import type { Coord2D, NodeId } from '../../core/index.ts';

/** 求指定节点的算术中心；节点必须存在，空节点组返回 NaN 坐标。 */
export function calculateNodeCentroid(coordinates: readonly (readonly [number, number])[], nodes: readonly NodeId[]): Coord2D {
  let sumX = 0, sumY = 0;
  for (const id of nodes) {
    const [x, y] = coordinates[id]!;
    sumX += x;
    sumY += y;
  }
  return [sumX / nodes.length, sumY / nodes.length];
}
