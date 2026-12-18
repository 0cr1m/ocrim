import {
  findShortestPath, queryTrainsByStation, queryTrainsByWayPoint,
} from '../../../core/index.ts';

import { calculateNodeCentroid } from '../../presentation/geometry.ts';

import type {
  CoreRuntime, Coord2D, RoutePathItem, TrainFilterMap, TrainRecord, TrainStop,
} from '../../../core/index.ts';

import {
  buildRouteDisplayModes, buildExpandedNodesFromWayVisits, buildDisplayPathSelection,
  mapRouteCalcLevel, buildRouteQueryRequest,
} from '../../presentation/route.ts';

import {
  buildRailViewModel, buildWayDetailViewModel, getNodeConnectionsForDisplay,
} from './railwayViewModels.ts';

import {
  buildRouteInfoPayload, annotateStationTrainDirections, buildStationTrainTableMap,
  buildStationTableInfoPayload, buildTrainChoicesInfoPayload, buildTrainInfoPayload,
  formatOperatingDateSummary, formatTrainServiceSummary, resolveTrainStopNodeGroups,
} from './search.viewmodels.ts';
import { getTrainDisplayName } from '../../../core/rules.ts';
import type { TrainAlternateScheduleItem, TrainChoiceItem } from '../../presentation/infoTypes.ts';

import { resolveStationQueryGroups } from '../../presentation/stationQuery.ts';

import { getTrainServiceLabel } from '../../presentation/trainService.ts';

import { findRailWayIdsByName } from '../../../core/analysis.ts';
import { matchesTrainServiceFilter } from '../../../core/rules.ts';

/**
 * 功能：把路径数组转换为统一的 route 展示层级。
 * 副作用：无。
 * @param {import('../../../core/index.ts').CoreRuntime} core
 * @param {import('../../../core/index.ts').readonly (readonly RoutePathItem[])[]} paths
 * @returns {import('../../presentation/routeTypes.ts').RouteDisplayModes}
 */
export function buildRouteDisplayModesForPaths(core: CoreRuntime, paths: readonly (readonly RoutePathItem[])[]) {
  return buildRouteDisplayModes(paths, core.rail.waysMap, core.rail.stationNodes, core.rail.stationsById);
}

/**
 * 功能：计算线路详情展示所需的高亮 ID、链路信息和站点标注数据。
 * 副作用：命中线路时首次缓存用于展示的端点连接索引，不构建寻路图。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   railName: string,
 * }} params
 * @returns {{
 *   railWayIds: number[],
 *   railView: ReturnType<typeof buildRailViewModel>,
 *   expandedNodes: import('../../../core/index.ts').Coord2D[],
 * }}
 */
export function buildRailSearchResult(params: { core: CoreRuntime; railName: string }) {
  const { core, railName } = params;
  const railWayIds = findRailWayIdsByName(core.rail.waysMap, railName);
  const nodeConnections = getNodeConnectionsForDisplay(core.rail.waysMap, railWayIds.flatMap((id) => core.rail.waysMap.get(id)?.endpos.map(([node]) => node) ?? []));
  const railView = buildRailViewModel({
    railName,
    railWayIds,
    waysMap: core.rail.waysMap,
    stationNodes: core.rail.stationNodes,
    nodeConnections,
    nodesArray: core.rail.nodesArray,
    stationsById: core.rail.stationsById,
    calculateCentroid: (nodes: readonly number[]) => calculateNodeCentroid(core.rail.nodesArray, nodes),
  });
  const expandedNodes = buildExpandedNodesFromWayVisits(
    railWayIds.map((id) => ({ id, reverse: false })),
    core.rail.waysMap,
  );

  return {
    railWayIds,
    railView,
    expandedNodes,
  };
}

/**
 * 功能：计算路段详情展示所需的高亮 ID 和信息载荷。
 * 副作用：命中路段时首次缓存展示端点索引；查询列车会缓存路径几何，不构建寻路图。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   wayIds: number[],
 *   selectedCoordinate?: import('../../../core/index.ts').Coord2D | null,
 * }} params
 * @returns {{
 *   highlightWayIds: number[],
 *   infoPayload?: ReturnType<typeof buildWayDetailViewModel>,
 * }}
 */
export function buildWaySearchResult(params: {
  core: CoreRuntime;
  wayIds: number[];
  selectedCoordinate?: Coord2D | null;
}) {
  const {
    core,
    wayIds,
    selectedCoordinate = null,
  } = params;

  if (!Array.isArray(wayIds) || wayIds.length === 0) {
    return {
      highlightWayIds: [],
    };
  }

  if (wayIds.length !== 1) {
    return {
      highlightWayIds: wayIds,
    };
  }

  const featureId = wayIds[0];
  if (featureId === undefined) {
    return {
      highlightWayIds: wayIds,
    };
  }
  const wayBase = core.rail.waysMap.get(featureId);
  if (!wayBase || !wayBase.endpos) {
    return {
      highlightWayIds: wayIds,
    };
  }

  const wayTrainQuery = queryTrainsByWayPoint(core, featureId, selectedCoordinate, { includeNeighbours: true });
  return {
    highlightWayIds: wayIds,
    infoPayload: buildWayDetailViewModel({
      featureId,
      wayBase,
      nodeConnections: getNodeConnectionsForDisplay(core.rail.waysMap, wayBase.endpos.map(([node]) => node)),
      wayTrains: wayTrainQuery.trains,
      wayTrainsWithNeighbours: wayTrainQuery.trainsWithNeighbours,
      selectedCoordinate: wayTrainQuery.pointProjection ? selectedCoordinate : null,
    }),
  };
}

/**
 * 功能：计算站点查询结果的纯信息载荷。
 * 副作用：无。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   stations: string[][],
 * }} params
 * @returns {{
 *   errorText?: string,
 *   infoPayload?: ReturnType<typeof buildStationTableInfoPayload>,
 * }}
 */
export function buildStationSearchResult(params: { core: CoreRuntime; stations: string[][] }) {
  const { core, stations } = params;
  const resolvedQuery = resolveStationQueryGroups(stations, core.rail.stationsById);
  if (resolvedQuery.errorText) {
    return {
      errorText: resolvedQuery.errorText,
    };
  }

  const stationRows = queryTrainsByStation(core, resolvedQuery.stations);
  if (stationRows.length === 0) {
    const stationLabels = resolvedQuery.stationQueryGroups
      .map((group) => group.cityName || group.label.replace(/[+＋]/g, ''))
      .filter(Boolean);
    if (stationLabels.length === 0) {
      return { errorText: '请输入车站名称' };
    }
    const stationPath = stationLabels.join(' → ');
    return {
      errorText: stationLabels.length > 1
        ? `未找到按顺序经过「${stationPath}」的列车`
        : `未找到经过「${stationPath}」的列车`,
    };
  }
  const directionRows = resolvedQuery.stations.length === 1
    ? annotateStationTrainDirections(stationRows, core.rail.waysMap)
    : stationRows;
  const trains = buildStationTrainTableMap(directionRows);
  return {
    infoPayload: buildStationTableInfoPayload(resolvedQuery.stations, trains, resolvedQuery),
  };
}

/**
 * 功能：计算路径查询结果及其配套地图展示数据。
 * 副作用：输入有效时首次创建并缓存 route 邻接表。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   stopsText: string,
 *   routeCalcLevel: string,
 * }} params
 * @returns {{
 *   errorText?: string,
 *   infoPayload?: ReturnType<typeof buildRouteInfoPayload>,
 *   pathSelection?: ReturnType<typeof buildDisplayPathSelection>,
 * }}
 */
export function buildRouteSearchResult(params: {
  core: CoreRuntime;
  stopsText: string;
  routeCalcLevel: string;
}) {
  const { core, stopsText, routeCalcLevel } = params;
  const routeRequest = buildRouteQueryRequest(
    stopsText,
    core.rail.nodesArray.length,
    core.rail.stationsById,
  );
  if (routeRequest.errorText) {
    return {
      errorText: routeRequest.errorText,
    };
  }

  const shortestPaths = findShortestPath(
    core,
    routeRequest.resolvedStops.map((stop) => stop.nodes),
    mapRouteCalcLevel(routeCalcLevel),
  );
  if (!shortestPaths) {
    return {
      errorText: '没有找到路径',
    };
  }

  const routeModes = buildRouteDisplayModesForPaths(core, shortestPaths.paths);
  return {
    infoPayload: buildRouteInfoPayload(
      routeModes,
      shortestPaths,
      routeRequest.resolvedStops.map((stop) => stop.name),
    ),
    pathSelection: buildDisplayPathSelection({
      core,
      stops: routeRequest.resolvedStops.map((stop) => stop.id),
      paths: shortestPaths.paths,
      showDirectionArrow: true,
    }),
  };
}

/**
 * 功能：为单次车次查询解析可用路径，并返回结构化错误信息。
 * 副作用：车次未发布路径且停站节点有效时，首次创建并缓存 route 邻接表。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   train: import('../../../core/index.ts').TrainRecord,
 *   trainReference: string,
 * }} params
 * @returns {{
 *   errorText?: string,
 *   routeResult?: import('../../../core/index.ts').ShortestPathResult,
 * }}
 */
function resolveTrainRouteResult(params: {
  core: CoreRuntime;
  train: TrainRecord;
  trainReference: string;
}) {
  const { core, train, trainReference } = params;
  if (train.route) {
    return { routeResult: train.route };
  }

  const { nodeGroups, missingStations } = resolveTrainStopNodeGroups(
    train.stops,
    core.rail.stationsById,
  );
  if (missingStations.length > 0) {
    return {
      errorText: `车次停站缺少节点: ${missingStations.join(', ')}`,
    };
  }

  const routeResult = findShortestPath(core, nodeGroups, train.highSpeed ?? false);
  if (!routeResult) {
    return {
      errorText: `未找到车次路径 ${trainReference}`,
    };
  }

  return {
    routeResult,
  };
}

/**
 * 功能：解析车次引用对应的所有候选运行实例（精确 ID 优先，其次按别名和规范 ID 匹配）。
 * 副作用：无。
 */
export function resolveTrainReferenceCandidates(core: CoreRuntime, trainReference: string): TrainRecord[] {
  const trains = core.trains;
  if (!trains) return [];

  const exact = trains.trainsMap.get(trainReference);
  if (exact) return [exact];

  const idsByName = trains.trainIdsByName.get(trainReference);
  if (idsByName?.length) {
    return idsByName
      .map((id) => trains.trainsMap.get(id))
      .filter((item): item is TrainRecord => Boolean(item));
  }

  if (trainReference.includes('@')) {
    const atIndex = trainReference.indexOf('@');
    const canonicalId = trainReference.slice(0, atIndex);
    const variant = trains.trainVariantsByCanonicalId?.get(canonicalId)?.find((item) => item.id === trainReference);
    if (variant) return [variant];
  }

  if (trainReference.includes(':')) {
    const byCanonical: TrainRecord[] = [];
    for (const train of trains.trainsMap.values()) {
      if ((train.canonicalId ?? train.id) === trainReference) {
        byCanonical.push(train);
      }
    }
    return byCanonical;
  }

  return [];
}

function buildTrainAlternateScheduleItem(params: {
  variant: TrainRecord;
  activeDate?: string;
  availableDates?: readonly string[];
  trainTableFilter: Record<string, { label?: string }>;
  formatDurationCompact: (minutes: number) => string;
}): TrainAlternateScheduleItem {
  const { variant, activeDate, availableDates, trainTableFilter, formatDurationCompact } = params;
  const stops = variant.stops;
  const first = stops[0];
  const last = stops[stops.length - 1];
  const departTime = first?.leave ?? 0;
  const arriveTime = last?.arrive ?? departTime;
  const durationMinutes = Math.max(0, arriveTime - departTime);
  const trainTypeLabel = getTrainServiceLabel(
    { ...variant, filterKeys: [...(variant.filterKeys || [])] },
    trainTableFilter,
    activeDate,
  );
  const operatingDates = variant.serviceOperatingDates ?? [];
  const operatingDateSummary = formatOperatingDateSummary(operatingDates, availableDates) || '其他开行日期';
  const activeOnQueryDate = Boolean(variant.serviceOriginDates?.length);
  const queryDateSummary = activeOnQueryDate
    ? formatTrainServiceSummary(variant, activeDate, true)
    : undefined;
  return {
    trainId: variant.id,
    trainName: getTrainDisplayName(variant.name, variant.numberFull),
    trainTypeLabel,
    ...(variant.type !== undefined ? { trainModelType: variant.type } : {}),
    originStation: first?.station || '',
    destinationStation: last?.station || '',
    departTime,
    arriveTime,
    stopCount: stops.length,
    durationShort: formatDurationCompact(durationMinutes),
    operatingDates,
    operatingDateSummary,
    ...(activeOnQueryDate ? { activeOnQueryDate: true } : {}),
    ...(queryDateSummary ? { queryDateSummary } : {}),
  };
}

/**
 * 功能：构建车次详情页纯数据及其地图高亮数据；当同一车次在当前日期存在多套不同时刻表时返回候选列表。
 * 副作用：车次没有发布路径时可能首次创建并缓存 route 邻接表。
 */
export function buildTrainSearchResult(params: {
  core: CoreRuntime;
  trainReference: string;
  trainTableFilter: Record<string, { label?: string }>;
  formatDuration: (minutes: number) => string;
  formatDurationCompact: (minutes: number) => string;
}) {
  const {
    core,
    trainReference,
    trainTableFilter,
    formatDuration,
    formatDurationCompact,
  } = params;
  const activeDate = core.trains?.activeDate;
  const availableDates = core.trains?.availableDates;
  const candidates = resolveTrainReferenceCandidates(core, trainReference);
  if (candidates.length === 0) {
    return {
      errorText: '未找到车次 ' + trainReference,
    };
  }
  if (candidates.length > 1) {
    const choices: TrainChoiceItem[] = candidates.map((candidate) => {
      const stops = candidate.stops;
      const first = stops[0];
      const last = stops[stops.length - 1];
      const departTime = first?.leave ?? 0;
      const arriveTime = last?.arrive ?? departTime;
      const durationMinutes = Math.max(0, arriveTime - departTime);
      const trainTypeLabel = getTrainServiceLabel(
        { ...candidate, filterKeys: [...(candidate.filterKeys || [])] },
        trainTableFilter,
        activeDate,
      );
      const operatingDateSummary = formatOperatingDateSummary(candidate.serviceOperatingDates, availableDates);
      return {
        trainId: candidate.id,
        trainName: getTrainDisplayName(candidate.name, candidate.numberFull),
        trainTypeLabel,
        ...(candidate.type !== undefined ? { trainModelType: candidate.type } : {}),
        network: candidate.network,
        originStation: first?.station || '',
        destinationStation: last?.station || '',
        departTime,
        arriveTime,
        stopCount: stops.length,
        durationShort: formatDurationCompact(durationMinutes),
        serviceSummary: formatTrainServiceSummary(candidate, activeDate, true) || `${candidate.network} 时刻表`,
        ...(operatingDateSummary ? { operatingDateSummary } : {}),
      };
    });
    return {
      choicesPayload: buildTrainChoicesInfoPayload({
        query: trainReference,
        ...(activeDate ? { activeDate } : {}),
        choices,
      }),
    };
  }

  const train = candidates[0]!;
  const trainTypeLabel = getTrainServiceLabel(
    { ...train, filterKeys: [...(train.filterKeys || [])] },
    trainTableFilter,
    activeDate,
  );
  const routeResolution = resolveTrainRouteResult({ core, train, trainReference: train.id });
  if (!routeResolution.routeResult) {
    return {
      errorText: routeResolution.errorText || `未找到车次路径 ${trainReference}`,
    };
  }

  const canonicalId = train.canonicalId ?? train.id;
  const allVariants = core.trains?.trainVariantsByCanonicalId?.get(canonicalId);
  const otherTimetables = allVariants
    ? allVariants
      .filter((variant) => variant.id !== train.id)
      .map((variant) => buildTrainAlternateScheduleItem({
        variant,
        ...(activeDate ? { activeDate } : {}),
        ...(availableDates ? { availableDates } : {}),
        trainTableFilter,
        formatDurationCompact,
      }))
    : undefined;

  const routeModes = buildRouteDisplayModesForPaths(core, routeResolution.routeResult.paths);
  const infoPayload = buildTrainInfoPayload({
    train,
    routeResult: routeResolution.routeResult,
    routeModes,
    trainTypeLabel,
    ...(activeDate ? { activeDate } : {}),
    ...(availableDates ? { availableDates } : {}),
    ...(otherTimetables?.length ? { otherTimetables } : {}),
    formatDuration,
    formatDurationCompact,
  });
  const pathSelection = { ...buildDisplayPathSelection({
    core,
    stops: train.stops.map((stop: TrainStop) => stop.stationId),
    paths: routeResolution.routeResult.paths,
    showDirectionArrow: true,
  }), trainId: train.id };

  return {
    train,
    infoPayload,
    pathSelection,
    highlightedTrainId: core.trains?.trainsMap.has(train.id) ? train.id : '',
  };
}

/**
 * 功能：为鼠标悬停车次行生成高亮路径数据。
 * 副作用：车次没有发布路径时可能首次创建并缓存 route 邻接表。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   trainReference: string,
 * }} params
 * @returns {ReturnType<typeof buildDisplayPathSelection> | null}
 */
export function buildTrainPreviewSelection(params: { core: CoreRuntime; trainReference: string }) {
  const { core, trainReference } = params;
  const candidates = resolveTrainReferenceCandidates(core, trainReference);
  if (candidates.length !== 1) return null;
  const train = candidates[0]!;

  const routeResolution = resolveTrainRouteResult({ core, train, trainReference: train.id });
  if (!routeResolution.routeResult) return null;

  return { ...buildDisplayPathSelection({
    core,
    stops: train.stops.map((stop: TrainStop) => stop.stationId),
    paths: routeResolution.routeResult.paths,
    showDirectionArrow: true,
  }), trainId: train.id };
}

/**
 * 功能：按当前筛选条件选择一个随机车次号。
 * 副作用：读取随机数。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   filterMap: import('../../../core/index.ts').TrainFilterMap,
 * }} params
 * @returns {string}
 */
export function pickRandomTrainId(params: { core: CoreRuntime; filterMap: TrainFilterMap }): string | null {
  const { core, filterMap } = params;
  const ids = Array.from(core.trains?.trainsMap ?? []).filter(([, train]) => {
    const { filterKeys, ...service } = train;
    return matchesTrainServiceFilter({ ...service, ...(filterKeys ? { filterKeys: [...filterKeys] } : {}) }, filterMap);
  }).map(([id]) => id);
  return ids[Math.floor(Math.random() * ids.length)] ?? null;
}
