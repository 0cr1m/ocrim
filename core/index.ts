/** 核心公共入口：拥有输入数据、发布只读领域状态并执行查询，无 UI 或 I/O。 */
import { createCoreFromOsmData as createRail, createCoreFromOsmBytes as createRailFromBytes } from './rail.ts';
import { ensureRouteCore } from './runtime.ts';
import * as trainQueries from './trains.ts';
import { findShortestPath as calculateRoute } from './route.ts';
import { createPhysicalRouteConnectivity, findDisconnectedRouteLeg } from './route-connectivity.ts';
import { transferCalculate as calculateTransfer } from './transfercalc.ts';
import { getStationFirstVisitTime as firstVisitTime, getStationLastVisitTime as lastVisitTime,
  minimalTransferTimeSteps } from './transfer/visitTimes.ts';
import { expose, owned, trainsView } from './internal/runtime.ts';
import { freezeData, readonlyMap } from './internal/ownedData.ts';
import { cloneDataSteps, freezeDataSteps } from './internal/ownedDataSteps.ts';
import { finishSteps, finishStepsAsync, type CooperativeOptions } from './internal/cooperative.ts';
import { materializeMultiDateSchedule, normalizeTrainScheduleSteps } from './normalize/trains.ts';
import { classifyTrainService } from './rules/trainClassifier.ts';
import { CURRENT_RAIL_SYSTEM_PROFILE } from './rules/railSystemProfile.ts';
import type { CoreRuntime, TrainsCore, TrainScheduleInput, TrainRecord, TrainPosition,
  StationQueryResultItem, WayPointQueryResult, Coord2D, NodeId, WayId,
  TransferRequest, TransferResultItem, ShortestPathResult, TransferTimeRequest, StationFirstVisitRequest,
  StationVisitTimes, MinimalTransferTimeRange } from './contracts.ts';
export type { CoreRuntime, RailCore, TrainsCore, TrainScheduleInput, TrainRecord, TrainStop,
  TrainPosition, StationQueryResultItem, WayTrainQueryResultItem, WayPointQueryResult,
  Coord2D, NodeId, WayId, WayTagMap, TrainFilterMap, TrainFilterItem,
  TransferRequest, TransferRouteIdMode, TransferResultItem, TransferTrainLeg, CrossStationTransferItem,
  ShortestPathResult, RoutePathItem, MWay, StationRecord, StationInput, StationsByIdMap,
  StationPinyinAliases, StationPinyinByNameMap, WaysMap, OSMData, NonPassengerRailwayPointMap,
  NonPassengerRailwayPointRecord, WaySegment, TrainScheduleMap,
  RawTrainRecord, RawTrainScheduleMap, PublishedOSMData } from './contracts.ts';
export type { TransferTimeRequest, StationFirstVisitRequest, StationVisitTimes, MinimalTransferTimeRange, TransferTimeJourneyLeg } from './contracts.ts';

/** 发布数据归核心拥有；解析错误抛出，原始输入不改变。 */
export function createCoreFromOsmData(data: unknown): CoreRuntime {
  return expose(createRail(data));
}

/** 从已解压的 OSM 发布字节直接创建只读 Core；内部独占解析结果，输入字节不改变或保留。 */
export function createCoreFromOsmBytes(bytes: Uint8Array, assetPath: string): CoreRuntime {
  return expose(createRailFromBytes(bytes, assetPath));
}

export type ReplaceTrainsAsyncOptions = Partial<CooperativeOptions> & {
  warnLog?: (message: string) => void;
  /** 目标开行日期（YYYY-MM-DD）；含开行日历时按该日筛选，缺省使用 defaultDate。 */
  date?: string;
};

/**
 * 协作式原子替换、清空或按内存多日模板瞬切日期；输入须在 Promise 完成前保持稳定。
 * 传入 `undefined` 且指定 `options.date` 时，直接从已加载的多日模板仓库在内存中切换激活日期，无需重新解析。
 * 未传调度回调时使用微任务让出控制权；浏览器可注入按帧调度和取消检查。
 * 不修改输入；异常、取消或期间已有另一轮替换时，保留当前公开时刻表。
 */
/* eslint-disable no-redeclare -- TypeScript overloads distinguish clearing, full replacement, and in-memory date switch. */
export function replaceTrainsAsync(runtime: CoreRuntime, data: TrainScheduleInput, options?: ReplaceTrainsAsyncOptions): Promise<TrainsCore>;
export function replaceTrainsAsync(runtime: CoreRuntime, data: null, options?: ReplaceTrainsAsyncOptions): Promise<null>;
export function replaceTrainsAsync(runtime: CoreRuntime, data: undefined, options: ReplaceTrainsAsyncOptions & { date: string }): Promise<TrainsCore>;
export function replaceTrainsAsync(runtime: CoreRuntime, data: TrainScheduleInput | null | undefined, options?: ReplaceTrainsAsyncOptions): Promise<TrainsCore | null>;
export async function replaceTrainsAsync(runtime: CoreRuntime, data: TrainScheduleInput | null | undefined,
  options: ReplaceTrainsAsyncOptions = {}): Promise<TrainsCore | null> {
  const state = owned(runtime);
  const revision = ++state.trainRevision;
  options.checkCancelled?.();
  if (data === null) {
    state.core.trains = null;
    state.trains = null;
    state.multiDateStore = null;
    return null;
  }
  if (data === undefined) {
    if (!options.date) {
      throw new TypeError('内存中切换时刻表日期时必须提供 options.date。');
    }
    if (!state.multiDateStore) {
      if (state.trains && state.core.trains?.activeDate === options.date) {
        return state.trains;
      }
      throw new RangeError(`当前时刻表不支持切换到日期 ${options.date}`);
    }
    const materialized = materializeMultiDateSchedule(state.multiDateStore, options.date, {
      freezeMaterialized: true,
      classifyTrainService: (name, train, serviceDate) =>
        classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE, serviceDate),
    });
    options.checkCancelled?.();
    if (state.trainRevision !== revision) throw new Error('Train replacement was superseded.');
    const { multiDateStore: _store, ...trainsPayload } = materialized;
    const candidate = { ...state.core, trains: trainsPayload };
    const view = trainsView(candidate)!;
    options.checkCancelled?.();
    if (state.trainRevision !== revision) throw new Error('Train replacement was superseded.');
    state.core.trains = candidate.trains;
    state.trains = view;
    return view;
  }
  const cooperativeOptions: CooperativeOptions = {
    ...options, yieldControl: options.yieldControl ?? (async () => undefined),
  };
  // 字典只在稳定输入期间读取，规范化会重建所有路径；保留字段中的引用仍独立克隆。
  const copy = await finishStepsAsync(cloneDataSteps(data, 'routeSegments'), cooperativeOptions);
  const normalized = await finishStepsAsync(normalizeTrainScheduleSteps(copy.data as Parameters<typeof normalizeTrainScheduleSteps>[0], state.core.rail.stationsById,
    (name, train, serviceDate) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE, serviceDate), options, !copy.rootReferenced), cooperativeOptions);
  function* freezeIndexes(): Generator<void> {
    if (normalized.multiDateStore) {
      for (const template of normalized.multiDateStore.templates) {
        if (!Object.isFrozen(template.baseRecord)) {
          yield* freezeDataSteps(template.baseRecord);
          yield;
        }
      }
    }
    for (const index of [normalized.trainsMap, normalized.trainIdsByName, normalized.stationPinyinByName]) {
      for (const value of index.values()) { yield* freezeDataSteps(value); yield; }
    }
    if (normalized.transferCalendar) {
      for (const template of normalized.transferCalendar.templates) {
        if (!Object.isFrozen(template.train)) {
          yield* freezeDataSteps(template.train);
          yield;
        }
      }
    }
    if (normalized.trainVariantsByCanonicalId) {
      for (const variants of normalized.trainVariantsByCanonicalId.values()) {
        for (const variant of variants) {
          if (!Object.isFrozen(variant)) {
            yield* freezeDataSteps(variant);
            yield;
          }
        }
        Object.freeze(variants);
      }
    }
  }
  await finishStepsAsync(freezeIndexes(), cooperativeOptions);
  options.checkCancelled?.();
  if (state.trainRevision !== revision) throw new Error('Train replacement was superseded.');
  const { multiDateStore, ...trainsPayload } = normalized;
  const candidate = { ...state.core, trains: trainsPayload };
  const view = trainsView(candidate)!;
  options.checkCancelled?.();
  if (state.trainRevision !== revision) throw new Error('Train replacement was superseded.');
  state.core.trains = candidate.trains;
  state.trains = view;
  state.multiDateStore = multiDateStore ?? null;
  return view;
}
/* eslint-enable no-redeclare */

/** 唯一 ID 优先；展示名不唯一或尚未加载时返回 null。 */
export function getTrainByReference(runtime: CoreRuntime, reference: string): TrainRecord | null {
  return trainQueries.getTrainByReference(owned(runtime).core, reference);
}

/** 按有序站点组查询；未加载或无匹配返回空列表，记录仍为只读。 */
export function queryTrainsByStation(runtime: CoreRuntime, stations: readonly (readonly string[])[]): readonly StationQueryResultItem[] {
  return freezeData(trainQueries.queryTrainsByStation(owned(runtime).core, stations.map((group) => [...group])));
}

/** 以路段和 Web Mercator 米坐标查询经过车次，可同时返回并行轨道的合计。 */
export function queryTrainsByWayPoint(runtime: CoreRuntime, wayId: WayId, coordinate: Coord2D | null,
  options?: { includeNeighbours?: boolean }): WayPointQueryResult {
  return freezeData(trainQueries.queryTrainsByWayPoint(owned(runtime).core, wayId, coordinate, options?.includeNeighbours));
}

/** 按当日分钟数计算位置；不运行或非有限时间返回空列表，缓存属于该实例。 */
export function getTrainPositions(runtime: CoreRuntime, reference: string, timeMinutes: number): readonly TrainPosition[] {
  const positions = trainQueries.getTrainPositions(owned(runtime).core, reference, timeMinutes);
  if (positions.length === 0) return positions;
  // 位置记录只包含标量，冻结记录和数组即可保护公开结果。
  for (const position of positions) Object.freeze(position);
  return Object.freeze(positions);
}

/** 命名参数的换乘入口；直接使用实例拥有的时刻表，查询不写输入，无方案返回空列表。 */
export function transferCalculate(runtime: CoreRuntime, request: TransferRequest): readonly TransferResultItem[] {
  const core = owned(runtime).core;
  if (!Number.isFinite(request.startTimeMinutes)) throw new RangeError('startTimeMinutes must be finite.');
  const minimum = request.minimumTransferMinutes ?? 15;
  const width = request.searchWidth ?? 10;
  const speed = request.crossStationSpeedKmh ?? 30;
  const routeIdMode = request.routeIdMode ?? 'city';
  if (!['none', 'city', 'station'].includes(routeIdMode)) throw new RangeError('routeIdMode must be none, city or station.');
  if (!Number.isFinite(minimum) || minimum < 0) throw new RangeError('minimumTransferMinutes must be nonnegative.');
  if (!Number.isInteger(width) || width < 1) throw new RangeError('searchWidth must be a positive integer.');
  if (!Number.isFinite(speed) || speed <= 0) throw new RangeError('crossStationSpeedKmh must be positive.');
  return freezeData(calculateTransfer({ trainsMap: core.trains?.trainsMap ?? new Map(),
    stationNodes: core.rail.stationNodes, stationsById: core.rail.stationsById,
    ...(core.trains?.transferCalendar ? { transferCalendar: core.trains.transferCalendar } : {}) }, request.filter,
    typeof request.fromStationIds === 'string' ? request.fromStationIds : [...request.fromStationIds],
    typeof request.toStationIds === 'string' ? request.toStationIds : [...request.toStationIds],
    request.startTimeMinutes, minimum, width, routeIdMode, speed,
    { allowCrossStationTransfers: request.allowCrossStationTransfers ?? true,
      ...(request.debugLog ? { debugLog: request.debugLog } : {}) }));
}

/** 中转时间计算共享当前实例时刻表，不复制全量数据或构建铁路寻路图。 */
function transferTimeInputs(runtime: CoreRuntime, request: TransferTimeRequest) {
  const core = owned(runtime).core;
  return {
    source: {
      trainsMap: core.trains?.trainsMap ?? new Map(),
      stationNodes: core.rail.stationNodes,
      stationsById: core.rail.stationsById,
      ...(core.trains?.transferCalendar ? { transferCalendar: core.trains.transferCalendar } : {}),
    },
    from: typeof request.fromStationIds === 'string' ? request.fromStationIds : [...request.fromStationIds],
    to: typeof request.toStationIds === 'string' ? request.toStationIds : [...request.toStationIds],
    minimum: request.minimumTransferMinutes ?? 15, speed: request.crossStationSpeedKmh ?? 30,
    options: { allowCrossStationTransfers: request.allowCrossStationTransfers ?? true },
  };
}

/** FVT：至少乘坐一趟列车后的各站最早物理到达时间；首次上车不增加中转缓冲。 */
export function getStationFirstVisitTime(runtime: CoreRuntime, request: StationFirstVisitRequest): StationVisitTimes {
  const input = transferTimeInputs(runtime, request);
  return readonlyMap(firstVisitTime(input.source, request.filter, input.from, request.startTimeMinutes, input.minimum, input.speed, input.options));
}

/** LVT：仍能达到 FVT 最早终点时刻的各站最晚出发时间，包含接驳步行且至少乘车一次。 */
export function getStationLastVisitTime(runtime: CoreRuntime, request: TransferTimeRequest, firstVisitTimes: StationVisitTimes): StationVisitTimes {
  const input = transferTimeInputs(runtime, request);
  return readonlyMap(lastVisitTime(input.source, request.filter, input.to, firstVisitTimes, input.minimum, input.speed, input.options));
}

/** 全天整数分钟的最早到达分段；无乘车行程返回空数组，时刻表按每天重复计算。 */
export function minimalTransferTime(runtime: CoreRuntime, request: TransferTimeRequest): readonly MinimalTransferTimeRange[] {
  const input = transferTimeInputs(runtime, request);
  return freezeData(finishSteps(minimalTransferTimeSteps(input.source, request.filter, input.from, input.to, input.minimum, input.speed, input.options)));
}

export type MinimalTransferTimeAsyncOptions = Partial<CooperativeOptions> & { onProgress?: (fraction: number) => void; includeJourneys?: boolean };

/** 同一 FVT/LVT 算法的协作入口；绘制、取消和进度由调用方提供。 */
export async function minimalTransferTimeAsync(runtime: CoreRuntime, request: TransferTimeRequest,
  options: MinimalTransferTimeAsyncOptions = {}): Promise<readonly MinimalTransferTimeRange[]> {
  options.checkCancelled?.();
  const input = transferTimeInputs(runtime, request);
  const profileOptions = { ...input.options, includeJourneys: options.includeJourneys ?? false,
    ...(options.onProgress ? { onProgress: options.onProgress } : {}) };
  return freezeData(await finishStepsAsync(minimalTransferTimeSteps(input.source, request.filter, input.from, input.to,
    input.minimum, input.speed, profileOptions), { ...options, yieldControl: options.yieldControl ?? (async () => undefined) }));
}

/** 路线查询先预检物理连通性，再按需建图；停站不足或不可达返回 null。 */
export function findShortestPath(runtime: CoreRuntime, stops: readonly (readonly NodeId[])[], highSpeed: 0 | 1 | boolean): ShortestPathResult | null {
  const core = owned(runtime).core;
  if (stops.length < 2 || stops.some((nodes) => nodes.length === 0)) return null;
  core.caches.physicalRouteConnectivity ??= createPhysicalRouteConnectivity(core.rail.waysMap);
  if (findDisconnectedRouteLeg(core.caches.physicalRouteConnectivity, stops, highSpeed) !== null) return null;
  ensureRouteCore(core);
  return freezeData(calculateRoute(core, stops.map((group) => [...group]), highSpeed));
}
