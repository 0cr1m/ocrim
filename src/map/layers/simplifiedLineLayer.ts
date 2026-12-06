/* 简化线路图：按线路与配色合并二度节点，并生成低缩放等级图层。 */
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import MultiLineString from 'ol/geom/MultiLineString.js';
import Feature from 'ol/Feature.js';
import { squaredSegmentDistance } from 'ol/math.js';
import { isUnnamedRailway } from '../../../core/rules.ts';

import { isCoord2D } from './layerGeometry.ts';

import type { Coord2D, MWay, NodeId, WayId } from '../../../core/index.ts';

import type { MapStyleFactory } from '../styles/styleFactory.ts';

import type { LayerCoreRuntime, LayerRuntimeState, SimplifiedRailwayLineMap, SimplifiedWayReference } from './layerTypes.ts';

type SimplifiedLineMapOptions = { includeDeletedWays?: boolean };
type LineTypeResolver = (way: MWay, segmentIndex?: number) => string | null | undefined;
// 变色点只作为绘制终点，不参与图节点合并。
type LineEndpoint = NodeId | null;
type SimplifiedEdge = [LineEndpoint, LineEndpoint, SimplifiedWayReference];
type MergedWay = SimplifiedWayReference[];
type MergedEdge = [LineEndpoint, LineEndpoint, MergedWay];

/**
 * 函数：isSimplifiableWay
 * 输入：
 * - way: MWay
 * - preserveDeletedWays: boolean
 * 输出：
 * - 返回值: boolean
 */
function isSimplifiableWay(way: MWay, preserveDeletedWays = false): boolean {
  if (preserveDeletedWays && way?.del) {
    return true;
  }
  const usage = way.tags?.usage;
  return !(
    isUnnamedRailway(way.tags)
    || typeof usage !== 'string'
    || !['main', 'branch'].includes(usage)
    || way.del
  );
}

function appendStyledEdge(
  groupedByLineType: Map<string, SimplifiedEdge[]>,
  lineType: string | null | undefined,
  edge: SimplifiedEdge,
): void {
  if (lineType == null) return;
  const edges = groupedByLineType.get(lineType);
  if (edges) edges.push(edge);
  else groupedByLineType.set(lineType, [edge]);
}

/** 按样式连续的片段范围生成绘制边，范围可在真实图端点连接相邻边。 */
function buildEdgesWithLineType(
  ways: readonly MWay[],
  resolveLineType: LineTypeResolver,
  preserveDeletedWays = false
): Map<string, Map<string, SimplifiedEdge[]>> {
  return ways.reduce<Map<string, Map<string, SimplifiedEdge[]>>>((groups, way, wayId) => {
    // 无名、非主支线和已删除线路不参与简化，无需先解析配色；保留删除线的方案沿用原规则。
    if (!isSimplifiableWay(way, preserveDeletedWays)) {
      return groups;
    }
    const lineType = resolveLineType(way);
    if (lineType == null) {
      return groups;
    }

    const startEndpos = way.endpos[0];
    const endEndpos = way.endpos[1];
    if (!startEndpos || !endEndpos) return groups;

    const lineName = String(way.tags.name);
    let groupedByLineType = groups.get(lineName);
    if (!groupedByLineType) {
      groupedByLineType = new Map();
      groups.set(lineName, groupedByLineType);
    }
    const startNode = startEndpos[0];
    const endNode = endEndpos[0];
    if (!way.segmentMaxspeeds?.length) {
      appendStyledEdge(groupedByLineType, lineType, [startNode, endNode, [wayId, 0]]);
      return groups;
    }

    let firstSegment = 0;
    let segmentLineType = resolveLineType(way, firstSegment);
    for (let endSegment = 1; endSegment <= way.ways.length; endSegment++) {
      const atEnd = endSegment === way.ways.length;
      const nextLineType = atEnd ? null : resolveLineType(way, endSegment);
      if (!atEnd && nextLineType === segmentLineType) continue;
      appendStyledEdge(groupedByLineType, segmentLineType, [
        firstSegment === 0 ? startNode : null,
        atEnd ? endNode : null,
        [wayId, 0, firstSegment, endSegment],
      ]);
      firstSegment = endSegment;
      segmentLineType = nextLineType;
    }
    return groups;
  }, new Map());
}

function reverseMergedEdgeInPlace(edge: MergedEdge): MergedEdge {
  const oldStart = edge[0];
  edge[0] = edge[1];
  edge[1] = oldStart;
  edge[2].reverse();
  for (let i = 0; i < edge[2].length; i++) {
    const segment = edge[2][i]!;
    segment[1] = 1 - segment[1];
  }
  return edge;
}

function mergeDeg2Nodes(edges: SimplifiedEdge[]): MergedWay[] {
  const nodeDict = new Map<NodeId, number[]>();
  const edgesDict = new Map<number, MergedEdge>();
  const addEndpoint = (node: LineEndpoint, edgeIndex: number) => {
    if (node === null) return;
    const touchingEdges = nodeDict.get(node);
    if (touchingEdges) touchingEdges.push(edgeIndex);
    else nodeDict.set(node, [edgeIndex]);
  };

  edges.forEach(([start, end, reference], edgeIndex) => {
    addEndpoint(start, edgeIndex);
    addEndpoint(end, edgeIndex);
    edgesDict.set(edgeIndex, [start, end, [reference]]);
  });

  for (const [node, nodeEdges] of nodeDict.entries()) {
    if (nodeEdges.length !== 2) {
      continue;
    }

    const [id0, id1] = nodeEdges;
    if (id0 === undefined || id1 === undefined) continue;
    if (id0 === id1) {
      edgesDict.delete(id0);
      continue;
    }

    const edge0 = edgesDict.get(id0);
    const edge1 = edgesDict.get(id1);
    if (!edge0 || !edge1) {
      continue;
    }

    if (edge0[1] !== node) {
      reverseMergedEdgeInPlace(edge0);
    }
    if (edge1[0] !== node) {
      reverseMergedEdgeInPlace(edge1);
    }

    edge0[1] = edge1[1];
    for (let i = 0; i < edge1[2].length; i++) {
      edge0[2].push(edge1[2][i]!);
    }

    const endNodeEdges = edge1[1] === null ? undefined : nodeDict.get(edge1[1]);
    if (endNodeEdges) {
      for (let i = 0; i < endNodeEdges.length; i++) {
        if (endNodeEdges[i] === id1) {
          endNodeEdges[i] = id0;
          break;
        }
      }
    }

    edgesDict.delete(id1);
  }

  return Array.from(edgesDict.values()).map(p => p[2]);
}

/**
 * 函数：buildSimplifiedLineMap
 * 输入：
 * - ways: readonly MWay[]
 * - resolveLineType: (way: MWay) => string
 * - options.includeDeletedWays: boolean
 * 输出：
 * - 返回值: { lines: simplifyEdgeCnt: number }
 */
function buildSimplifiedLineMap(
  ways: readonly MWay[],
  resolveLineType: LineTypeResolver,
  options: SimplifiedLineMapOptions = {}
): { lines: SimplifiedRailwayLineMap; simplifyEdgeCnt: number } {
  const { includeDeletedWays = false } = options;
  const lines: SimplifiedRailwayLineMap = {};
  let simplifyEdgeCnt = 0;
  const edgesWithLineType = buildEdgesWithLineType(ways, resolveLineType, includeDeletedWays);

  for (const [lineName, groupedByLineType] of edgesWithLineType.entries()) {
    lines[lineName] = { ways: [] };
    for (const [lineType, edges] of groupedByLineType.entries()) {
      const mergedWays = mergeDeg2Nodes(edges);
      lines[lineName].ways.push({
        lineType,
        ways: mergedWays,
      });
      simplifyEdgeCnt += mergedWays.length;
    }
  }

  return {
    lines,
    simplifyEdgeCnt,
  };
}

/** 将合并线路直接写入 OL 自有的 XY 数组；只读取 Core 坐标，不创建中间坐标副本。 */
function appendMergedWayCoordinates(
  mergedWays: MergedWay,
  waysMap: ReadonlyMap<WayId, MWay>,
  coordinates: number[]
): void {
  const lineStart = coordinates.length;
  for (const [wayid, reverseFlag, firstSegment = 0, endSegment] of mergedWays) {
    const mway = waysMap.get(wayid);
    if (!mway) continue;
    const reversed = reverseFlag === 1;
    const step = reversed ? -1 : 1;
    const segmentEnd = endSegment ?? mway.ways.length;
    let firstInWay = true;

    for (let j = reversed ? segmentEnd - 1 : firstSegment; j >= firstSegment && j < segmentEnd; j += step) {
      const nodes = mway.ways[j]!.nodes;
      if (!Array.isArray(nodes)) continue;
      let firstIndex = 0;
      // 沿用片段拼接规则：非首片段跳过第一个有效坐标，再按线路方向读取。
      if (j > firstSegment) {
        while (firstIndex < nodes.length && !isCoord2D(nodes[firstIndex])) firstIndex++;
        firstIndex++;
      }
      for (let k = reversed ? nodes.length - 1 : firstIndex; k >= firstIndex && k < nodes.length; k += step) {
        const coordinate = nodes[k];
        if (!isCoord2D(coordinate)) continue;
        if (firstInWay) {
          firstInWay = false;
          const length = coordinates.length;
          if (length > lineStart && coordinates[length - 2] === coordinate[0] && coordinates[length - 1] === coordinate[1]) {
            continue;
          }
        }
        coordinates.push(coordinate[0], coordinate[1]);
      }
    }
  }
}

/** 在命中的简化要素内查找离点击位置最近的原始路段，仅检查该样式实际绘制的片段范围。 */
export function findClosestSimplifiedWay(
  wayGroups: readonly (readonly SimplifiedWayReference[])[],
  waysMap: LayerCoreRuntime['rail']['waysMap'],
  [x, y]: Coord2D,
): WayId | undefined {
  let closestWayId: WayId | undefined;
  let bestDistance = Infinity;
  for (const wayGroup of wayGroups) {
    for (const [wayId, , firstSegment = 0, endSegment] of wayGroup) {
      const way = waysMap.get(wayId);
      if (!way) continue;
      const limit = endSegment ?? way.ways.length;
      for (let segmentIndex = firstSegment; segmentIndex < limit; segmentIndex++) {
        const nodes = way.ways[segmentIndex]?.nodes;
        if (!nodes) continue;
        let previous: Coord2D | undefined;
        for (const node of nodes) {
          if (!isCoord2D(node)) continue;
          if (previous) {
            const distance = squaredSegmentDistance(x, y, previous[0], previous[1], node[0], node[1]);
            if (distance < bestDistance) {
              closestWayId = wayId;
              bestDistance = distance;
            }
          }
          previous = node;
        }
      }
    }
  }
  return closestWayId;
}

/**
 * @param {CoreRuntime} core
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @returns {VectorLayer}
 */
export function getSimplifiedLineLayer(core: LayerCoreRuntime, state: LayerRuntimeState, CF: MapStyleFactory): VectorLayer {
  let featureList: Feature[] = [];

  if (!state.simplifiedRailwaysMap) {
    const { lines, simplifyEdgeCnt } = buildSimplifiedLineMap(
      core.rail.data.ways,
      (way, segmentIndex) => CF.colorScheme.getLineType(way, segmentIndex),
      {
        includeDeletedWays: CF.colorScheme.includeDeletedWaysInSimplifiedLayer,
      }
    );
    state.simplifiedRailwaysMap = lines;
    console.log(`Simplified graph has ${simplifyEdgeCnt} edges`);
  }

  Object.entries(state.simplifiedRailwaysMap).forEach(([name, line]) => {
    line.ways.forEach((lineGroup) => {
      const coordinates: number[] = [];
      const ends: number[] = [];
      for (const mergedWays of lineGroup.ways) {
        appendMergedWayCoordinates(mergedWays, core.rail.waysMap, coordinates);
        ends.push(coordinates.length);
      }
      const linestring = new MultiLineString(coordinates, 'XY', ends);
      let lineType = lineGroup.lineType;

      const feature = new Feature({
        id: name,
        type: 'SL',
        color: lineType + '/N',
        geometry: linestring,
        wayReferences: lineGroup.ways,
      });
      if (!state.featureMap.SL.has(name)) {
        state.featureMap.SL.set(name, []);
      }
      state.featureMap.SL.get(name)?.push(feature);
      featureList.push(feature);
    });
  });

  return new VectorLayer({
    source: new VectorSource({ features: featureList }),
  });
}
