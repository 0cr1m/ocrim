import { getTrainDisplayName } from '../rules/trainIdentity.ts';
/** 换乘查询的车次模板、站点反查与同城静态边构建；单次搜索状态由调用方管理。 */
import { matchesTrainServiceFilter } from '../rules/trainClassifier.ts';
import { findNextActiveDayOffset, findPrevActiveDayOffset } from './calendar.ts';

import type { TrainFilterMap, TrainRecord } from '../types.ts';

import type { CrossStationTransferEdge, TransferCalcOptions, TransferContext, TransferTrainSource } from './models.ts';

const noopDebugLog = () => {};

/**
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {number}
 */
export function calculateStationDistanceMeters(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
}

/**
 * @param {TransferContext} context
 * @param {string} stableStationId
 * @returns {number}
 */
function ensureStationId(context: TransferContext, stableStationId: string): number {
  const cachedStationId = context.stationIndexById.get(stableStationId);
  if (cachedStationId !== undefined) return cachedStationId;

  const stationId = context.stationIds.length;
  context.stationIndexById.set(stableStationId, stationId);
  context.stationIds.push(stableStationId);
  return stationId;
}

/**
 * @param {TransferContext} context
 * @param {string} fromStationId
 * @param {string} toStationId
 * @returns {number}
 */
function getStationStraightDistanceById(
  context: TransferContext,
  fromStationId: string,
  toStationId: string,
): number {
  const fromPos = context.stationsById?.get(fromStationId)?.pos;
  const toPos = context.stationsById?.get(toStationId)?.pos;
  if (!Array.isArray(fromPos) || !Array.isArray(toPos)) return 0;
  if (!Number.isFinite(fromPos[0]) || !Number.isFinite(fromPos[1])) return 0;
  if (!Number.isFinite(toPos[0]) || !Number.isFinite(toPos[1])) return 0;
  return calculateStationDistanceMeters(fromPos[0], fromPos[1], toPos[0], toPos[1]);
}

/**
 * 功能：为当前查询的车次模板构建累计乘车距离，每个模板只计算一次。
 * 输出：以米为单位的累计距离；缺失或无效区间距离回退到车站直线距离。
 * 副作用：无；结果由模板和停站索引共用，不另存重复缓存。
 * @param {TransferContext} context
 * @param {TrainRecord} train
 * @returns {Float64Array}
 */
function buildTrainDistancePrefix(context: TransferContext, train: TrainRecord): Float64Array {
  const stops = Array.isArray(train?.stops) ? train.stops : [];
  const routeDists = Array.isArray(train?.route?.dists) ? train.route.dists : [];
  const distancePrefix = new Float64Array(stops.length);

  for (let i = 1; i < stops.length; i++) {
    let segmentDistance = Number(routeDists[i - 1]);
    if (!Number.isFinite(segmentDistance) || segmentDistance < 0) {
      segmentDistance = getStationStraightDistanceById(context, stops[i - 1]!.stationId, stops[i]!.stationId);
    } else {
      segmentDistance *= 1000;
    }
    distancePrefix[i] = distancePrefix[i - 1]! + Math.max(0, segmentDistance);
  }

  return distancePrefix;
}

/**
 * @param {TransferContext} context
 * @returns {CrossStationTransferEdge[][]}
 */
function buildSameCityTransferEdges(context: TransferContext): CrossStationTransferEdge[][] {
  const edgesById = Array.from(
    { length: context.stationIds.length },
    (): CrossStationTransferEdge[] => [],
  );
  if (!context.stationsById) return edgesById;

  const stationsByCity = new Map<string, Array<{ stationId: number; pos: [number, number] }>>();

  for (let stationId = 0; stationId < context.stationIds.length; stationId++) {
    const stableStationId = context.stationIds[stationId];
    if (stableStationId === undefined) continue;
    const station = context.stationsById.get(stableStationId);
    const cityName = typeof station?.cityName === 'string' ? station.cityName.trim() : '';
    if (!cityName) continue;
    if (!Array.isArray(station?.pos) || station.pos.length < 2) continue;

    if (!stationsByCity.has(cityName)) {
      stationsByCity.set(cityName, []);
    }
    stationsByCity.get(cityName)!.push({
      stationId,
      pos: [station.pos[0], station.pos[1]],
    });
  }

  for (const stations of stationsByCity.values()) {
    for (let i = 0; i < stations.length; i++) {
      const left = stations[i]!;
      for (let j = i + 1; j < stations.length; j++) {
        const right = stations[j]!;
        const distance = calculateStationDistanceMeters(left.pos[0], left.pos[1], right.pos[0], right.pos[1]);
        if (!Number.isFinite(distance)) continue;
        edgesById[left.stationId]!.push({ stationId: right.stationId, distance });
        edgesById[right.stationId]!.push({ stationId: left.stationId, distance });
      }
    }
  }

  edgesById.forEach((edges) => {
    edges.sort((left, right) => left.distance - right.distance || left.stationId - right.stationId);
  });

  return edgesById;
}

/**
 * 功能：构建当前查询需要的全部索引。
 * 副作用：无。
 * @param {TransferTrainSource} trainSource
 * @param {TrainFilterMap} trainLevel
 * @param {{ debugLog?: (...args: unknown[]) => void }} [options]
 * @returns {TransferContext}
 */
export function createTransferContext(
  trainSource: TransferTrainSource,
  trainLevel: TrainFilterMap,
  options: TransferCalcOptions = {},
): TransferContext {
  const context: TransferContext = {
    trainsMap: trainSource.trainsMap,
    stationNodes: trainSource.stationNodes,
    debugLog: typeof options.debugLog === 'function' ? options.debugLog : noopDebugLog,
    stationIndexById: new Map(),
    stationIds: [],
    stationTrainsById: [],
    sameCityTransferEdgesById: [],
    routeLabelIdByName: new Map(),
    routeLabelNames: [],
    routeLabelIdByStationNodeId: new Map(),
    detailedRouteLabelIdByStationNodeId: new Map(),
    routeSegmentCache: new Map(),
    trainTemplates: [],
    stationCount: 0,
    maxTrainDuration: 0,
    maxTrainStopCount: 0,
  };
  if (trainSource.stationsById) {
    context.stationsById = trainSource.stationsById;
  }
  if (trainSource.transferCalendar) {
    context.transferCalendar = trainSource.transferCalendar;
  }

  context.stationsById?.forEach((_station, stationId: string) => {
    ensureStationId(context, stationId);
  });

  const sourceEntries: Iterable<{ trainId: string; train: TrainRecord; serviceDayPatternIndex?: number }> = trainSource.transferCalendar
    ? trainSource.transferCalendar.templates
    : Array.from(context.trainsMap, ([trainId, train]) => ({ trainId, train }));

  for (const { trainId, train, serviceDayPatternIndex } of sourceEntries) {
    if (!matchesTrainServiceFilter(train, trainLevel)) continue;

    const stops = Array.isArray(train?.stops) ? train.stops : [];
    if (stops.length === 0) continue;

    const stopStationIds = new Int32Array(stops.length);
    const distancePrefix = buildTrainDistancePrefix(context, train);

    for (let i = 0; i < stops.length; i++) {
      stopStationIds[i] = ensureStationId(context, stops[i]!.stationId);
    }

    const templateIndex = context.trainTemplates.length;
    const trainName = getTrainDisplayName(train.name, train.numberFull);
    const template = {
      train,
      trainId,
      trainName,
      stops,
      stopStationIds,
      distancePrefix,
      templateIndex,
      ...(serviceDayPatternIndex !== undefined ? { serviceDayPatternIndex } : {}),
    };
    context.trainTemplates.push(template);
    context.maxTrainDuration = Math.max(
      context.maxTrainDuration,
      Math.max(0, Number(stops[stops.length - 1]?.arrive) - Number(stops[0]?.leave)),
    );
    context.maxTrainStopCount = Math.max(context.maxTrainStopCount, stops.length);

    for (let i = 0; i < stops.length; i++) {
      const stationId = stopStationIds[i]!;
      if (!context.stationTrainsById[stationId]) {
        context.stationTrainsById[stationId] = [];
      }
      context.stationTrainsById[stationId].push({
        train,
        trainId,
        trainName,
        arrive: stops[i]!.arrive,
        leave: stops[i]!.leave,
        stationId: i,
        stops,
        stopStationIds,
        distancePrefix,
        templateIndex,
        ...(serviceDayPatternIndex !== undefined ? { serviceDayPatternIndex } : {}),
      });
    }
  }

  context.stationCount = context.stationIds.length;
  if (options.allowCrossStationTransfers !== false) {
    context.sameCityTransferEdgesById = buildSameCityTransferEdges(context);
  }
  return context;
}

/**
 * 功能：按筛选后的列车停站顺序和同城换乘边预检终点可达性。
 * 边界：忽略时刻与换乘耗时，只排除确定不可达的查询，完整方案仍由事件搜索计算。
 * 副作用：只创建本次查询的反向邻接表，不修改或缓存输入。
 */
export function hasTransferPath(context: TransferContext, fromStationIds: readonly number[], toStationIds: readonly number[]): boolean {
  const predecessors = Array.from({ length: context.stationCount }, (): number[] => []);
  for (const template of context.trainTemplates) {
    const stops = template.stopStationIds;
    for (let index = 1; index < stops.length; index++) {
      predecessors[stops[index]!]!.push(stops[index - 1]!);
    }
  }
  context.sameCityTransferEdgesById.forEach((edges, stationId) => {
    for (const edge of edges) predecessors[edge.stationId]!.push(stationId);
  });

  const canReachTarget = new Uint8Array(context.stationCount);
  const queue = [...toStationIds];
  for (const stationId of queue) canReachTarget[stationId] = 1;
  for (let index = 0; index < queue.length; index++) {
    for (const stationId of predecessors[queue[index]!]!) {
      if (canReachTarget[stationId]) continue;
      canReachTarget[stationId] = 1;
      queue.push(stationId);
    }
  }
  return fromStationIds.some((stationId) => Boolean(canReachTarget[stationId]));
}

/**
 * 功能：查找车次模板在 `>= minDayOffset` 条件下的最早实际开行始发日偏移；单日重复模式直接返回 `minDayOffset`。
 * 副作用：无。
 */
export function resolveNextActiveDayOffset(
  context: TransferContext,
  templateIndex: number,
  minDayOffset: number,
): number | null {
  const calendar = context.transferCalendar;
  if (!calendar) return minDayOffset;
  const patternIndex = context.trainTemplates[templateIndex]?.serviceDayPatternIndex;
  if (patternIndex === undefined || patternIndex < 0) return minDayOffset;
  return findNextActiveDayOffset(calendar, patternIndex, minDayOffset);
}

/**
 * 功能：查找车次模板在 `<= maxDayOffset` 条件下的最晚实际开行始发日偏移；单日重复模式直接返回 `maxDayOffset`。
 * 副作用：无。
 */
export function resolvePrevActiveDayOffset(
  context: TransferContext,
  templateIndex: number,
  maxDayOffset: number,
): number | null {
  const calendar = context.transferCalendar;
  if (!calendar) return maxDayOffset;
  const patternIndex = context.trainTemplates[templateIndex]?.serviceDayPatternIndex;
  if (patternIndex === undefined || patternIndex < 0) return maxDayOffset;
  return findPrevActiveDayOffset(calendar, patternIndex, maxDayOffset);
}
