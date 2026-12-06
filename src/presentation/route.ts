/**
 * Route 视图模型纯函数
 * 说明：
 * - 本文件仅包含路径计算、路径展示和时间轴合成相关的纯函数。
 */

import type { Coord2D, MWay, NodeId, RoutePathItem, StationRecord, WayId, CoreRuntime } from '../../core/index.ts';

import type {
  RoutePathSelection, TrainScheduleDisplayStop, RouteDisplayModes, RouteDisplayStationType,
} from './routeTypes.ts';

import type { PathSelectionRequest } from './selectionTypes.ts';

import { calculateNodeCentroid } from './geometry.ts';

import { areStationReferencesEquivalent, resolveStationReference } from '../../core/rules.ts';

import { getRailwayBaseDisplayName, getRailwayServiceDisplayLabel } from './railway.ts';

type RouteQueryStopNode = { id: string; name: string; nodes: NodeId[] };
type DisplayStopNode = RouteQueryStopNode & { centroid: Coord2D };
type PathWayVisit = { id: WayId; reverse: boolean };
export type MergedTimelineItem =
  | {
    type: RouteDisplayStationType;
    name: string;
    isStop: boolean;
    arrive?: number | string;
    leave?: number | string;
  }
  | {
    type: 'w';
    name: string;
    isStop: boolean;
    dist: number;
    ids: WayId[];
    serviceLabel?: string;
    arrive?: number | string;
    leave?: number | string;
  }
  | {
    type: 'stats';
    segdist?: string;
    segtime?: number | string;
    segspeed?: number | string;
  };

function isCoord2D(value: unknown): value is Coord2D {
  return Array.isArray(value)
    && value.length >= 2
    && Number.isFinite(value[0])
    && Number.isFinite(value[1]);
}

/**
 * 功能：根据节点 ID 查询“站名标签”文本。
 * 副作用：无。
 * @param {number} nodeId
 * @param {ReadonlyMap<number, string>} stationNodes
 * @returns {string}
 */
export function getStationNameLabel(
  nodeId: NodeId,
  stationNodes: ReadonlyMap<NodeId, string>,
  stationsById: ReadonlyMap<string, StationRecord>,
): string {
  const stationId = stationNodes.get(nodeId);
  if (!stationId) return '';
  const name = stationsById.get(stationId)?.name;
  return name ? ` ${name}站` : '';
}

/**
 * 功能：把 route paths 转换为三层可展示结构（I/II/III）。
 * 副作用：无。
 * @param {readonly (readonly RoutePathItem[])[]} paths
 * @param {ReadonlyMap<WayId, MWay>} waysMap
 * @param {ReadonlyMap<number, string>} stationNodes
 * @returns {RouteDisplayModes}
 */
export function buildRouteDisplayModes(
  paths: readonly (readonly RoutePathItem[])[],
  waysMap: ReadonlyMap<WayId, MWay>,
  stationNodes: ReadonlyMap<number, string>,
  stationsById: ReadonlyMap<string, StationRecord>,
): RouteDisplayModes {
  const buildModeRoute = (mode: 0 | 1 | 2): RouteDisplayModes[number] => {
    const route: RouteDisplayModes[number] = [];

    paths.forEach((path, idx1) => {
      path.forEach((item, idx2) => {
        const [id, t] = item;

        if (t <= 1) {
          if (mode === 0) return;
          const way = waysMap.get(id);
          if (!way) return;

          const lineName = getRailwayBaseDisplayName(way.tags);
          const serviceLabel = getRailwayServiceDisplayLabel(way.tags);
          const last = route.length ? route[route.length - 1] : null;
          if (last && last[0] === 'w' && last[1] === lineName && last[4] === serviceLabel) {
            last[2] += way.len;
            last[3].push(id);
          } else {
            route.push(['w', lineName, way.len, [id], serviceLabel]);
          }
          return;
        }

        let stationType: RouteDisplayStationType;
        if ((idx1 === paths.length - 1 && idx2 === path.length - 1) || idx2 === 0) {
          stationType = 's';
        } else if (idx2 === path.length - 1) {
          return;
        } else {
          stationType = 'p';
        }
        if (t === 3) stationType = stationType === 's' ? 'sr' : 'pr';

        if (mode === 2 || stationType.startsWith('s') || (mode === 1 && stationType.startsWith('pr'))) {
          const stationId = stationNodes.get(id);
          const stationName = stationId ? stationsById.get(stationId)?.name : undefined;
          if (stationId && stationName) {
            route.push([stationType, stationName, stationId]);
          }
        }
      });
    });
    return route;
  };

  return [
    buildModeRoute(0),
    buildModeRoute(1),
    buildModeRoute(2),
  ];
}

/**
 * 功能：解析路线输入文本为站点 token 列表。
 * 副作用：无。
 * @param {string} input
 * @returns {string[]}
 */
function parseRouteStopsInput(input: string): string[] {
  return input
    .split(/[ ,，、]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 功能：将站点/节点输入解析为“用于路径计算”的节点集合。
 * 副作用：无。
 * @param {string[]} stopTokens
 * @param {number} nodesArrayLength
 * @param {ReadonlyMap<string, StationRecord>} stationsById
 * @returns {{ resolvedStops: RouteQueryStopNode[], missingStops: string[] }}
 */
function resolveRouteQueryStops(
  stopTokens: string[],
  nodesArrayLength: number,
  stationsById: ReadonlyMap<string, StationRecord>
): { resolvedStops: RouteQueryStopNode[]; missingStops: string[] } {
  const resolvedStops: RouteQueryStopNode[] = [];
  const missingStops: string[] = [];

  stopTokens.forEach((stopToken) => {
    if (/^\d+$/.test(stopToken)) {
      const nodeId = Number(stopToken);
      if (nodeId >= 0 && nodeId < nodesArrayLength) {
        resolvedStops.push({ id: `node:${nodeId}`, name: stopToken, nodes: [nodeId] });
      } else {
        missingStops.push(stopToken);
      }
      return;
    }

    const resolvedStation = resolveStationReference(stationsById, stopToken);
    const station = resolvedStation?.station;
    if (!station || !station.nodes || station.nodes.length === 0) {
      missingStops.push(stopToken);
      return;
    }
    resolvedStops.push({ id: resolvedStation.id, name: station.name, nodes: [...station.nodes] });
  });

  return { resolvedStops, missingStops };
}

/**
 * 功能：构建路径查询前的输入校验结果（含错误提示与已解析站点）。
 * 副作用：无。
 * @param {string} input
 * @param {number} nodesArrayLength
 * @param {ReadonlyMap<string, StationRecord>} stationsById
 * @returns {{ errorText: string | null, resolvedStops: RouteQueryStopNode[], missingStops: string[] }}
 */
export function buildRouteQueryRequest(
  input: string,
  nodesArrayLength: number,
  stationsById: ReadonlyMap<string, StationRecord>
): { errorText: string | null; resolvedStops: RouteQueryStopNode[]; missingStops: string[] } {
  const stopTokens = parseRouteStopsInput(input);
  if (stopTokens.length < 2) {
    return {
      errorText: '请输入至少两个车站',
      resolvedStops: [],
      missingStops: [],
    };
  }

  const { resolvedStops, missingStops } = resolveRouteQueryStops(
    stopTokens,
    nodesArrayLength,
    stationsById
  );
  if (missingStops.length > 0) {
    return {
      errorText: `未找到节点: ${missingStops.join(', ')}`,
      resolvedStops: [],
      missingStops,
    };
  }

  return {
    errorText: null,
    resolvedStops,
    missingStops: [],
  };
}

/**
 * 功能：将站点/节点输入解析为“用于地图高亮展示”的节点集合（包含质心）。
 * 副作用：无。
 * @param {string[]} stopTokens
 * @param {number} nodesArrayLength
 * @param {ReadonlyMap<string, StationRecord>} stationsById
 * @param {(nodes: number[]) => Coord2D} calculateCentroid
 * @returns {{ resolvedStops: DisplayStopNode[], missingStops: string[] }}
 */
export function resolveDisplayStops(
  stopTokens: string[],
  nodesArrayLength: number,
  stationsById: ReadonlyMap<string, StationRecord>,
  calculateCentroid: (nodes: NodeId[]) => Coord2D
): { resolvedStops: DisplayStopNode[]; missingStops: string[] } {
  const routeStops = resolveRouteQueryStops(stopTokens, nodesArrayLength, stationsById);
  return {
    resolvedStops: routeStops.resolvedStops.map((stop) => ({
      ...stop,
      centroid: calculateCentroid(stop.nodes),
    })),
    missingStops: routeStops.missingStops,
  };
}

/**
 * 功能：提取路径中所有经由线路（含方向标记）。
 * 副作用：无。
 * @param {readonly (readonly RoutePathItem[])[]} paths
 * @returns {PathWayVisit[]}
 */
export function extractPathWayVisits(paths: readonly (readonly RoutePathItem[])[]): PathWayVisit[] {
  const visits: PathWayVisit[] = [];
  paths.forEach((path) => {
    path.forEach(([id, t]) => {
      if (t >= 2) return;
      visits.push({
        id,
        reverse: Boolean(t),
      });
    });
  });
  return visits;
}

/**
 * 功能：把合并线路 `MWay` 的多段坐标拼接为一条连续折线节点序列。
 * 副作用：无。
 * @param {MWay | undefined} mway
 * @returns {Coord2D[]}
 */
function flattenWayNodes(mway: MWay | undefined): Coord2D[] {
  if (!mway?.ways) return [];

  const flatnodes: Coord2D[] = [];
  mway.ways.forEach((way, idx) => {
    const nodes = (way?.nodes || []).filter(isCoord2D);
    for (let i = idx === 0 ? 0 : 1; i < nodes.length; i++) {
      flatnodes.push(nodes[i]!);
    }
  });
  return flatnodes;
}

/**
 * 功能：对折线做定距加密（用于方向箭头/高亮渲染更平滑）。
 * 副作用：无。
 * @param {Coord2D[]} flatnodes
 * @param {number} [stepMeters=1000]
 * @returns {Coord2D[]}
 */
function densifyPolylineNodes(flatnodes: Coord2D[], stepMeters = 1000): Coord2D[] {
  if (!Array.isArray(flatnodes) || flatnodes.length < 2) return [];

  const expanded: Coord2D[] = [flatnodes[0]!];
  for (let i = 1; i < flatnodes.length; i++) {
    const lastNode = flatnodes[i - 1]!;
    const currNode = flatnodes[i]!;
    const d = Math.hypot(lastNode[0] - currNode[0], lastNode[1] - currNode[1]);

    if (stepMeters > 0 && d > stepMeters) {
      const m = Math.ceil(d / stepMeters);
      for (let j = 1; j < m; j++) {
        expanded.push([
          (lastNode[0] * (m - j) + currNode[0] * j) / m,
          (lastNode[1] * (m - j) + currNode[1] * j) / m,
        ]);
      }
    }
    expanded.push(currNode);
  }
  return expanded;
}

/**
 * 功能：把路径访问序列转换为可直接渲染的展开节点序列。
 * 副作用：无。
 * @param {PathWayVisit[]} wayVisits
 * @param {ReadonlyMap<WayId, MWay>} waysMap
 * @param {number} [stepMeters=1000]
 * @returns {Coord2D[]}
 */
export function buildExpandedNodesFromWayVisits(
  wayVisits: PathWayVisit[],
  waysMap: ReadonlyMap<WayId, MWay>,
  stepMeters = 1000
): Coord2D[] {
  const expandedNodes: Coord2D[] = [];

  wayVisits.forEach(({ id, reverse }) => {
    const mway = waysMap.get(id);
    let flatnodes = flattenWayNodes(mway);
    if (flatnodes.length < 2) return;
    if (reverse) flatnodes = [...flatnodes].reverse();

    const expanded = densifyPolylineNodes(flatnodes, stepMeters);
    if (expanded.length === 0) return;
    if (expandedNodes.length === 0) {
      expandedNodes.push(...expanded);
    } else {
      expandedNodes.push(...expanded.slice(1));
    }
  });

  return expandedNodes;
}

/**
 * 功能：提取路径中经由的唯一线路 ID（用于批量高亮）。
 * 副作用：无。
 * @param {readonly (readonly RoutePathItem[])[]} paths
 * @returns {WayId[]}
 */
export function collectUniqueWayIds(paths: readonly (readonly RoutePathItem[])[]): WayId[] {
  const ids = new Set<WayId>();
  paths.forEach((path) => {
    path.forEach(([id, t]) => {
      if (t < 2) ids.add(id);
    });
  });
  return Array.from(ids);
}

/**
 * 功能：按站名去重停靠点（保留首个）。
 * 副作用：无。
 * @param {DisplayStopNode[]} stops
 * @returns {DisplayStopNode[]}
 */
export function dedupeDisplayStopsByName(stops: DisplayStopNode[]): DisplayStopNode[] {
  const seen = new Set<string>();
  return stops.filter((stop) => {
    if (!stop.name || seen.has(stop.name)) return false;
    seen.add(stop.name);
    return true;
  });
}

/**
 * 功能：合并路径层级与时刻表，生成时间轴组件展示项。
 * 副作用：无。
 * @param {RouteDisplayModes | undefined} routeModes
 * @param {number} routeDetailLevel
 * @param {import('./routeTypes.ts').TrainScheduleDisplayStop[] | undefined} schedule
 * @returns {MergedTimelineItem[]}
 */
export function buildMergedTimelineItems(
  routeModes: RouteDisplayModes | undefined,
  routeDetailLevel: number,
  schedule: TrainScheduleDisplayStop[] | undefined
): MergedTimelineItem[] {
  if (!routeModes || !routeModes[routeDetailLevel]) return [];

  const routeItems = routeModes[routeDetailLevel];
  const trainSchedule = schedule || [];

  let schedIdx = 0;
  const result: MergedTimelineItem[] = [];

  routeItems.forEach((item) => {
    const type = item[0];
    const name = item[1];

    if (type === 'w' && routeDetailLevel === 0) return;

    if (type === 'w') {
      result.push({
        type,
        name,
        isStop: false,
        dist: item[2],
        ids: item[3],
        ...(item[4] ? { serviceLabel: item[4] } : {}),
      });
      return;
    }

    const res: Extract<MergedTimelineItem, { type: RouteDisplayStationType }> = {
      type,
      name,
      isStop: false,
    };

    if (schedIdx < trainSchedule.length && (type === 's' || type === 'sr')) {
      const stop = trainSchedule[schedIdx];
      if (!stop) {
        result.push(res);
        return;
      }
      const sameStation = areStationReferencesEquivalent(
        { id: stop.stationId, name: stop.station },
        { id: item[2], name: String(name) },
      );

      if (sameStation) {
        res.isStop = true;
        res.arrive = stop.arrive;
        res.leave = stop.leave;

        if (stop.segdist && stop.segdist !== '---' && routeDetailLevel >= 1) {
          const statsItem: Extract<MergedTimelineItem, { type: 'stats' }> = {
            type: 'stats',
            segdist: stop.segdist,
          };
          if (stop.segtime !== undefined) statsItem.segtime = stop.segtime;
          if (stop.segspeed !== undefined) statsItem.segspeed = stop.segspeed;
          result.push(statsItem);
        }
        schedIdx += 1;
      }
    } else if (trainSchedule.length === 0) {
      res.isStop = true;
    }

    result.push(res);
  });

  return result;
}

/**
 * 功能：将 UI 的路径等级编码映射为最短路使用的 `highSpeed=0/1` 参数。
 * 副作用：无。
 * @param {string} levelCode
 * @returns {0 | 1}
 */
export function mapRouteCalcLevel(levelCode: string): 0 | 1 {
  if (levelCode === 'DC') return 1;
  return 0;
}

/**
 * 功能：把路径展示所需的站点、箭头和高亮分组计算为纯数据。
 * 副作用：无。
 * @param {{
 *   core: import('../../core/index.ts').CoreRuntime,
 *   stops: string[],
 *   paths: import('../../core/index.ts').readonly (readonly RoutePathItem[])[],
 *   showDirectionArrow?: boolean,
 *   highlightGroups?: Array<{ paths: import('../../core/index.ts').readonly (readonly RoutePathItem[])[], color?: string, zIndex?: number }>,
 *   stopColorMap?: Record<string, string>,
 * }} params
 * @returns {{
 *   missingStops: string[],
 *   expandedNodes: import('../../core/index.ts').Coord2D[],
 *   highlightGroups: Array<{ paths: import('../../core/index.ts').readonly (readonly RoutePathItem[])[], color?: string, zIndex?: number }>,
 *   arrowGroups: Array<{ nodes: import('../../core/index.ts').Coord2D[] }>,
 *   labeledStops: Array<Record<string, unknown>>,
 * }}
 */
export function buildDisplayPathSelection(params: PathSelectionRequest & { core: CoreRuntime }): RoutePathSelection {
  const {
    core,
    stops,
    paths,
    showDirectionArrow = false,
    highlightGroups = [],
    stopColorMap = {},
    stationConnections = [],
  } = params;
  const { resolvedStops, missingStops } = resolveDisplayStops(
    stops,
    core.rail.nodesArray.length,
    core.rail.stationsById,
    (nodes: number[]) => calculateNodeCentroid(core.rail.nodesArray, nodes),
  );

  const wayVisits = extractPathWayVisits(paths);
  const expandedNodes = buildExpandedNodesFromWayVisits(wayVisits, core.rail.waysMap);
  const normalizedHighlightGroups = Array.isArray(highlightGroups) && highlightGroups.length > 0
    ? highlightGroups
    : [{ paths }];
  const arrowGroups = showDirectionArrow
    ? normalizedHighlightGroups
      .map((group) => ({
        nodes: group.paths === paths ? expandedNodes : buildExpandedNodesFromWayVisits(
          extractPathWayVisits(group.paths),
          core.rail.waysMap,
        ),
      }))
      .filter((group) => group.nodes.length > 1)
    : [];

  const labeledStops = dedupeDisplayStopsByName(resolvedStops).map((stop) => {
    const labeledStop: typeof stop & { pointStrokeColor?: string } = { ...stop };
    const pointStrokeColor = stopColorMap[stop.id];
    if (pointStrokeColor !== undefined) labeledStop.pointStrokeColor = pointStrokeColor;
    return labeledStop;
  });

  const connectingLines: Array<[Coord2D, Coord2D]> = [];
  stationConnections.forEach(([fromId, toId]) => {
    const from = core.rail.stationsById.get(fromId)?.pos;
    const to = core.rail.stationsById.get(toId)?.pos;
    if (!isCoord2D(from) || !isCoord2D(to) || (from[0] === to[0] && from[1] === to[1])) return;
    connectingLines.push([[from[0], from[1]], [to[0], to[1]]]);
  });

  return {
    missingStops,
    expandedNodes,
    highlightGroups: normalizedHighlightGroups,
    arrowGroups,
    labeledStops,
    ...(connectingLines.length ? { connectingLines } : {}),
  };
}
