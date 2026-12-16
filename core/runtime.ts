import { createRouteRuntime } from './route.ts';
import type { RouteCore } from './route.ts';
import type { RouteConnectivity } from './route-connectivity.ts';
import type { TrainRoutePositionCache, WayGeometryCacheEntry } from './trains.ts';
import type { TransferScheduleCalendar } from './transfer/calendar.ts';
import type {
  Coord2D,
  MWay,
  NonPassengerRailwayPointMap,
  OSMData,
  StationNodesMap,
  StationPinyinByNameMap,
  StationsByIdMap,
  TrainRecord,
  WaysMap,
} from './types.ts';

export interface RailCore {
  data: OSMData;
  nodesArray: Coord2D[];
  waysMap: WaysMap;
  stationsById: StationsByIdMap;
  stationNodes: StationNodesMap;
  nonPassengerRailwayPoints: NonPassengerRailwayPointMap;
}

export interface TrainsCore {
  trainsMap: Map<string, TrainRecord>;
  trainIdsByName: Map<string, string[]>;
  stationPinyinByName?: StationPinyinByNameMap;
  activeDate?: string;
  availableDates?: string[];
  /** 多日时刻表中，存在多套不同时刻表的规范车次映射（`canonicalId -> 各时刻表版本`，按首个开行日升序）。 */
  trainVariantsByCanonicalId?: Map<string, TrainRecord[]>;
  transferCalendar?: TransferScheduleCalendar;
}

interface CoreCaches {
  physicalRouteConnectivity: RouteConnectivity | null;
  wayGeometryCache: WeakMap<MWay, WayGeometryCacheEntry>;
  trainRouteCache: WeakMap<TrainRecord, TrainRoutePositionCache>;
}

export interface CoreRuntime {
  rail: RailCore;
  route: RouteCore | null;
  trains: TrainsCore | null;
  caches: CoreCaches;
}

interface CreateCoreRuntimeParams {
  data: OSMData;
  nodesArray: Coord2D[];
  waysMap: WaysMap;
  stationsById: StationsByIdMap;
  stationNodes?: StationNodesMap | null;
  nonPassengerRailwayPoints?: NonPassengerRailwayPointMap | null;
}

/**
 * 功能：创建核心运行时缓存容器。
 * 副作用：创建 WeakMap 和待首次查询构建的连通性缓存槽。
 * @returns {CoreCaches}
 */
function createCoreCaches(): CoreCaches {
  return {
    physicalRouteConnectivity: null,
    wayGeometryCache: new WeakMap(),
    trainRouteCache: new WeakMap(),
  };
}

/**
 * 功能：根据站点索引构建 nodeId 到站名的反向索引。
 * 副作用：无。
 * @param {StationsByIdMap} stationsById
 * @returns {StationNodesMap}
 */
function buildStationNodes(stationsById: StationsByIdMap): StationNodesMap {
  const stationNodes: StationNodesMap = new Map();
  for (const [stationId, station] of stationsById.entries()) {
    if (!station?.nodes) continue;
    station.nodes.forEach(node => {
      stationNodes.set(node, stationId);
    });
  }
  return stationNodes;
}

/**
 * 功能：从已解析的铁路数据创建 core。
 * 副作用：创建缓存容器。
 * @param {{
 *   data: Record<string, unknown> | null,
 *   nodesArray: Coord2D[],
 *   waysMap: WaysMap,
 *   stationsById: StationsByIdMap,
 *   stationNodes?: StationNodesMap | null,
 *   nonPassengerRailwayPoints?: import('./types.ts').NonPassengerRailwayPointMap | null,
 * }} params
 * @returns {CoreRuntime}
 */
export function createCoreRuntime(params: CreateCoreRuntimeParams): CoreRuntime {
  const stationNodes = params.stationNodes || buildStationNodes(params.stationsById);
  return {
    rail: {
      data: params.data,
      nodesArray: params.nodesArray,
      waysMap: params.waysMap,
      stationsById: params.stationsById,
      stationNodes,
      nonPassengerRailwayPoints: params.nonPassengerRailwayPoints || {},
    },
    route: null,
    trains: null,
    caches: createCoreCaches(),
  };
}

/**
 * 功能：确保 core 上存在 route 索引。
 * 副作用：首次调用时写入 `core.route`。
 * @param {CoreRuntime} core
 * @returns {RouteCore}
 */
export function ensureRouteCore(core: CoreRuntime): RouteCore {
  if (!core.route) {
    core.route = createRouteRuntime(core);
  }
  return core.route;
}
