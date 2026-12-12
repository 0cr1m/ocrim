import FastPriorityQueue from 'fastpriorityqueue';
export { getStationFirstVisitTime, getStationLastVisitTime, minimalTransferTime } from './transfer/visitTimes.ts';
import {
  calculateStationDistanceMeters,
  createTransferContext,
  hasTransferPath,
  resolveNextActiveDayOffset,
} from './transfer/indexes.ts';
import type {
  CrossStationTransferItem,
  TrainFilterMap,
  TransferResultItem,
  TransferTrainLeg,
} from './types.ts';
import {
  hasReachedStation,
  isContinuationBoundDominated,
  mergeContinuationBounds,
  mergeSingleContinuationBound,
} from './transfer/continuationBounds.ts';
import type { StationTimeEntry } from './transfer/continuationBounds.ts';
import type {
  ActivateStationBoardEventsParams,
  AddStationPlanParams,
  EventQueueEntry,
  EventScheduler,
  IndexedTrainTemplate,
  IndexedTransferStationTrain,
  PriorityAndSerialEntry,
  RouteSegmentMeta,
  StationBucketEntry,
  StationInput,
  StationPlanState,
  TargetSummaryState,
  TrainBucketEntry,
  TrainRidePlan,
  TransferCalcOptions,
  TransferContext,
  TransferEvent,
  TransferLegState,
  TransferRouteIdMode,
  TransferTrainSource,
} from './transfer/models.ts';
import {
  compareEventEntries,
  comparePriorityAndSerialEntries,
} from './transfer/priorityQueues.ts';
import {
  ensureBucket,
  upsertBucketEntry,
} from './transfer/topKBucket.ts';
import type { TopKBucket } from './transfer/topKBucket.ts';

const MINUTES_PER_DAY = 24 * 60;
const HEURISTIC_SPEED_KMH = 350;
const EMPTY_ROUTE_KEY_IDS = new Int32Array(0);

/**
 * @param {number} crossStationSpeedKmh
 * @returns {number}
 */
function normalizeCrossStationSpeedKmh(crossStationSpeedKmh: number): number {
  if (Number.isFinite(crossStationSpeedKmh) && crossStationSpeedKmh > 0) return crossStationSpeedKmh;
  return 30;
}

/**
 * 功能：按新的事件驱动搜索语义比较两个方案的“成本”。
 * 排序关键字：乘车段数、站外换乘距离、列车行驶距离、时间。
 * @param {number} trainCountA
 * @param {number} transferDistanceSumA
 * @param {number} trainDistanceSumA
 * @param {number} timeA
 * @param {number} trainCountB
 * @param {number} transferDistanceSumB
 * @param {number} trainDistanceSumB
 * @param {number} timeB
 * @returns {number}
 */
function comparePlanPriority(
  trainCountA: number,
  transferDistanceSumA: number,
  trainDistanceSumA: number,
  timeA: number,
  trainCountB: number,
  transferDistanceSumB: number,
  trainDistanceSumB: number,
  timeB: number,
): number {
  if (trainCountA !== trainCountB) return trainCountA - trainCountB;
  if (transferDistanceSumA !== transferDistanceSumB) return transferDistanceSumA - transferDistanceSumB;
  if (trainDistanceSumA !== trainDistanceSumB) return trainDistanceSumA - trainDistanceSumB;
  if (timeA !== timeB) return timeA - timeB;
  return 0;
}

/**
 * @param {number} distance
 * @param {number} [crossStationSpeedKmh=30]
 * @returns {number}
 */
function getCrossStationTravelTime(distance: number, crossStationSpeedKmh = 30): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0;
  const speedKmh = normalizeCrossStationSpeedKmh(crossStationSpeedKmh);
  return Math.ceil(distance * 60 / (speedKmh * 1000));
}

/**
 * @param {number} distance
 * @param {number} transferTime
 * @param {number} [crossStationSpeedKmh=30]
 * @param {0 | 1} [transferMultiplier=1]
 * @returns {number}
 */
function getCrossStationTransferTime(
  distance: number,
  transferTime: number,
  crossStationSpeedKmh = 30,
  transferMultiplier: 0 | 1 = 1,
): number {
  return transferTime * transferMultiplier + getCrossStationTravelTime(distance, crossStationSpeedKmh);
}

/**
 * @param {number} distance
 * @returns {number}
 */
function getHeuristicTravelTime(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0;
  return distance * 60 / (HEURISTIC_SPEED_KMH * 1000);
}

/**
 * @param {TransferContext} context
 * @param {number[]} targetStationIds
 * @returns {{ targetHeuristicByStation: Float64Array, maxHeuristicTime: number }}
 */
function buildTargetHeuristicByStation(
  context: TransferContext,
  targetStationIds: number[],
): { targetHeuristicByStation: Float64Array; maxHeuristicTime: number } {
  const targetHeuristicByStation = new Float64Array(context.stationCount);
  if (targetStationIds.length === 0) {
    return {
      targetHeuristicByStation,
      maxHeuristicTime: 0,
    };
  }

  const targetPositions: Array<[number, number]> = [];
  for (const stationId of targetStationIds) {
    const stableStationId = context.stationIds[stationId];
    if (stableStationId === undefined) continue;
    const targetPos = context.stationsById?.get(stableStationId)?.pos;
    if (!Array.isArray(targetPos) || targetPos.length < 2) continue;
    if (!Number.isFinite(targetPos[0]) || !Number.isFinite(targetPos[1])) continue;
    targetPositions.push([targetPos[0], targetPos[1]]);
  }

  let maxHeuristicTime = 0;
  if (targetPositions.length === 0) {
    return {
      targetHeuristicByStation,
      maxHeuristicTime,
    };
  }

  for (let stationId = 0; stationId < context.stationCount; stationId++) {
    const stableStationId = context.stationIds[stationId];
    if (stableStationId === undefined) continue;
    const stationPos = context.stationsById?.get(stableStationId)?.pos;
    if (!Array.isArray(stationPos) || stationPos.length < 2) continue;
    if (!Number.isFinite(stationPos[0]) || !Number.isFinite(stationPos[1])) continue;

    let minDistance = Infinity;
    for (const targetPos of targetPositions) {
      const distance = calculateStationDistanceMeters(
        stationPos[0],
        stationPos[1],
        targetPos[0],
        targetPos[1],
      );
      if (distance < minDistance) minDistance = distance;
    }
    const heuristicTime = getHeuristicTravelTime(minDistance);
    targetHeuristicByStation[stationId] = heuristicTime;
    if (heuristicTime > maxHeuristicTime) maxHeuristicTime = heuristicTime;
  }

  return {
    targetHeuristicByStation,
    maxHeuristicTime,
  };
}

/**
 * @param {string | string[]} stationInput
 * @returns {string[]}
 */
function normalizeStationInput(stationInput: StationInput): string[] {
  const stations = Array.isArray(stationInput) ? stationInput : [stationInput];
  return Array.from(new Set(
    stations
      .map((item: string) => String(item || '').trim())
      .filter(Boolean),
  ));
}

/**
 * @param {TransferContext} context
 * @param {string | string[]} stationInput
 * @returns {number[]}
 */
function normalizeStationIds(context: TransferContext, stationInput: StationInput): number[] {
  return normalizeStationInput(stationInput)
    .map((stationId) => context.stationIndexById.get(stationId))
    .filter((stationId): stationId is number => Number.isInteger(stationId));
}

/**
 * @param {TransferContext} context
 * @param {string} labelName
 * @returns {number}
 */
function getRouteLabelId(context: TransferContext, labelName: string): number {
  const cachedLabelId = context.routeLabelIdByName.get(labelName);
  if (cachedLabelId !== undefined) return cachedLabelId;

  const labelId = context.routeLabelNames.length;
  context.routeLabelIdByName.set(labelName, labelId);
  context.routeLabelNames.push(labelName);
  return labelId;
}

/**
 * @param {TransferContext} context
 * @param {string} stationName
 * @param {boolean} useDetailedRouteId
 * @returns {string}
 */
function normalizeRouteIdStation(
  context: TransferContext,
  stationName: string,
  useDetailedRouteId: boolean,
): string {
  if (!stationName || useDetailedRouteId) return stationName;

  const cityName = context.stationsById?.get(stationName)?.cityName;
  if (typeof cityName !== 'string') return stationName;

  const normalizedCityName = cityName.trim();
  return normalizedCityName || stationName;
}

/**
 * @param {TransferContext} context
 * @param {number} stationNodeId
 * @param {boolean} useDetailedRouteId
 * @returns {number}
 */
function getRouteLabelIdByStationNodeId(
  context: TransferContext,
  stationNodeId: number,
  useDetailedRouteId: boolean,
): number {
  const cache = useDetailedRouteId
    ? context.detailedRouteLabelIdByStationNodeId
    : context.routeLabelIdByStationNodeId;
  const cached = cache.get(stationNodeId);
  if (cached !== undefined) return cached;

  const stationName = context.stationNodes.get(stationNodeId);
  if (!stationName) {
    cache.set(stationNodeId, -1);
    return -1;
  }

  const labelName = normalizeRouteIdStation(
    context,
    stationName,
    useDetailedRouteId,
  );
  const labelId = labelName ? getRouteLabelId(context, labelName) : -1;
  cache.set(stationNodeId, labelId);
  return labelId;
}

/**
 * @param {TransferContext} context
 * @param {IndexedTransferStationTrain | IndexedTrainTemplate} transferTrain
 * @param {number} fromId
 * @param {number} toId
 * @param {boolean} useDetailedRouteId
 * @returns {RouteSegmentMeta}
 */
function getRouteSegmentMeta(
  context: TransferContext,
  transferTrain: IndexedTransferStationTrain | IndexedTrainTemplate,
  fromId: number,
  toId: number,
  useDetailedRouteId: boolean,
): RouteSegmentMeta {
  const cacheKey = (
    (
      (transferTrain.templateIndex * 2) +
      (useDetailedRouteId ? 1 : 0)
    ) * context.maxTrainStopCount + fromId
  ) * context.maxTrainStopCount + toId;
  const cached = context.routeSegmentCache.get(cacheKey);
  if (cached) return cached;

  const orderedLabelIds: number[] = [];
  const shortestPaths = transferTrain.train.route;

  if (shortestPaths?.paths) {
    for (let i = fromId; i < toId; i++) {
      const segmentPath = shortestPaths.paths[i];
      if (!Array.isArray(segmentPath)) continue;

      if (useDetailedRouteId) {
        for (const item of segmentPath) {
          const [id, t] = item;
          if (t < 2) continue;
          const labelId = getRouteLabelIdByStationNodeId(context, id, true);
          if (labelId < 0) continue;
          orderedLabelIds.push(labelId);
        }
        if (orderedLabelIds.length > 0) orderedLabelIds.pop();
        continue;
      }

      const segmentLabelIds: number[] = [];
      for (const item of segmentPath) {
        const [id, t] = item;
        if (t < 2) continue;
        const labelId = getRouteLabelIdByStationNodeId(context, id, false);
        if (labelId < 0) continue;
        if (segmentLabelIds[segmentLabelIds.length - 1] === labelId) continue;
        segmentLabelIds.push(labelId);
      }
      if (segmentLabelIds.length > 0) segmentLabelIds.pop();
      segmentLabelIds.forEach((labelId) => {
        if (orderedLabelIds[orderedLabelIds.length - 1] === labelId) return;
        orderedLabelIds.push(labelId);
      });
    }
  }

  const uniqueLabelIds = Array.from(new Set(orderedLabelIds)).sort((a, b) => a - b);
  const meta: RouteSegmentMeta = {
    orderedLabelIds: Int32Array.from(orderedLabelIds),
    uniqueLabelIds: Int32Array.from(uniqueLabelIds),
    uniqueKey: uniqueLabelIds.join('.'),
  };
  context.routeSegmentCache.set(cacheKey, meta);
  return meta;
}

/**
 * @param {string} parentKey
 * @param {Int32Array} parentIds
 * @param {string} segmentUniqueKey
 * @param {Int32Array} segmentUniqueLabelIds
 * @returns {{ routeKey: string, routeKeyIds: Int32Array }}
 */
function mergeRouteKey(
  parentKey: string,
  parentIds: Int32Array,
  segmentUniqueKey: string,
  segmentUniqueLabelIds: Int32Array,
): { routeKey: string; routeKeyIds: Int32Array } {
  if (segmentUniqueLabelIds.length === 0) {
    return {
      routeKey: parentKey,
      routeKeyIds: parentIds,
    };
  }
  if (parentIds.length === 0) {
    return {
      routeKey: segmentUniqueKey,
      routeKeyIds: segmentUniqueLabelIds,
    };
  }

  const merged = new Int32Array(parentIds.length + segmentUniqueLabelIds.length);
  let mergedLength = 0;
  let parentChanged = false;
  let i = 0;
  let j = 0;

  while (i < parentIds.length && j < segmentUniqueLabelIds.length) {
    const left = parentIds[i]!;
    const right = segmentUniqueLabelIds[j]!;
    if (left === right) {
      merged[mergedLength] = left;
      mergedLength += 1;
      i += 1;
      j += 1;
      continue;
    }
    if (left < right) {
      merged[mergedLength] = left;
      mergedLength += 1;
      i += 1;
      continue;
    }
    parentChanged = true;
    merged[mergedLength] = right;
    mergedLength += 1;
    j += 1;
  }

  while (i < parentIds.length) {
    merged[mergedLength] = parentIds[i]!;
    mergedLength += 1;
    i += 1;
  }
  while (j < segmentUniqueLabelIds.length) {
    parentChanged = true;
    merged[mergedLength] = segmentUniqueLabelIds[j]!;
    mergedLength += 1;
    j += 1;
  }

  if (!parentChanged) {
    return {
      routeKey: parentKey,
      routeKeyIds: parentIds,
    };
  }

  const routeKeyIds = merged.slice(0, mergedLength);
  return {
    routeKey: routeKeyIds.join('.'),
    routeKeyIds,
  };
}

/**
 * @param {Record<string, unknown>} left
 * @param {Record<string, unknown>} right
 * @returns {number}
 */
function compareStationBucketEntries(left: StationBucketEntry, right: StationBucketEntry): number {
  return comparePlanPriority(
    (left.trainCount),
    (left.transferDistanceSum),
    (left.trainDistanceSum),
    (left.availableTime),
    (right.trainCount),
    (right.transferDistanceSum),
    (right.trainDistanceSum),
    (right.availableTime),
  ) || (
    (left.physicalArriveTime) -
    (right.physicalArriveTime)
  );
}

/**
 * @param {Record<string, unknown>} left
 * @param {Record<string, unknown>} right
 * @returns {number}
 */
function compareTargetStationBucketEntries(left: StationBucketEntry, right: StationBucketEntry): number {
  return (
    (left.physicalArriveTime) -
    (right.physicalArriveTime)
  ) || (
    (left.availableTime) -
    (right.availableTime)
  ) || comparePlanPriority(
    (left.trainCount),
    (left.transferDistanceSum),
    (left.trainDistanceSum),
    (left.availableTime),
    (right.trainCount),
    (right.transferDistanceSum),
    (right.trainDistanceSum),
    (right.availableTime),
  );
}

/**
 * @param {number} trainCount
 * @param {number} transferDistanceSum
 * @param {number} trainDistanceSum
 * @param {number} availableTime
 * @param {number} physicalArriveTime
 * @param {StationBucketEntry} entry
 * @param {boolean} compareAsTarget
 * @returns {number}
 */
function compareStationCandidateToEntry(
  trainCount: number,
  transferDistanceSum: number,
  trainDistanceSum: number,
  availableTime: number,
  physicalArriveTime: number,
  entry: StationBucketEntry,
  compareAsTarget: boolean,
): number {
  if (compareAsTarget) {
    return (
      physicalArriveTime - entry.physicalArriveTime
    ) || (
      availableTime - entry.availableTime
    ) || comparePlanPriority(
      trainCount,
      transferDistanceSum,
      trainDistanceSum,
      availableTime,
      entry.trainCount,
      entry.transferDistanceSum,
      entry.trainDistanceSum,
      entry.availableTime,
    );
  }

  return comparePlanPriority(
    trainCount,
    transferDistanceSum,
    trainDistanceSum,
    availableTime,
    entry.trainCount,
    entry.transferDistanceSum,
    entry.trainDistanceSum,
    entry.availableTime,
  ) || (physicalArriveTime - entry.physicalArriveTime);
}

/**
 * @param {TopKBucket[]} stationBuckets
 * @param {number} stationId
 * @param {number} width
 * @param {Uint8Array} targetMask
 * @param {number} trainCount
 * @param {number} transferDistanceSum
 * @param {number} trainDistanceSum
 * @param {number} availableTime
 * @param {number} physicalArriveTime
 * @returns {boolean}
 */
function isStationCandidatePastBucketLimit(
  stationBuckets: TopKBucket<StationBucketEntry>[],
  stationId: number,
  width: number,
  targetMask: Uint8Array,
  trainCount: number,
  transferDistanceSum: number,
  trainDistanceSum: number,
  availableTime: number,
  physicalArriveTime: number,
): boolean {
  const bucket = stationBuckets[stationId];
  if (!bucket || bucket.entries.length < width) return false;
  const worstEntry = bucket.entries[bucket.entries.length - 1];
  if (!worstEntry) return false;
  return compareStationCandidateToEntry(
    trainCount,
    transferDistanceSum,
    trainDistanceSum,
    availableTime,
    physicalArriveTime,
    worstEntry,
    Boolean(targetMask[stationId]),
  ) >= 0;
}


/**
 * @param {Record<string, unknown>} left
 * @param {Record<string, unknown>} right
 * @returns {number}
 */
function compareTrainBucketEntries(left: TrainBucketEntry, right: TrainBucketEntry): number {
  return comparePlanPriority(
    (left.trainCount),
    (left.transferDistanceSum),
    (left.trainDistanceSum),
    (left.leaveTime),
    (right.trainCount),
    (right.transferDistanceSum),
    (right.trainDistanceSum),
    (right.leaveTime),
  );
}

/**
 * @param {TransferEvent} event
 * @returns {number}
 */
function getEventStationId(event: TransferEvent): number {
  if (event.kind === 'cross') return event.toStationId;
  return event.stationId;
}

/**
 * @param {EventScheduler} scheduler
 * @param {TransferEvent} event
 * @returns {number}
 */
function getEventPriorityTime(scheduler: EventScheduler, event: TransferEvent): number {
  return event.time + scheduler.targetHeuristicByStation[getEventStationId(event)]!;
}

/**
 * @param {TransferEvent} event
 * @returns {number}
 */
function getEventPhysicalLowerBoundTime(event: TransferEvent): number {
  if (event.kind === 'alight') return event.physicalArriveTime;
  return event.time;
}

/**
 * @param {EventScheduler} scheduler
 * @returns {number}
 */
function getPendingPhysicalLowerBoundTime(scheduler: EventScheduler): number {
  while (!scheduler.pendingPhysicalQueue.isEmpty()) {
    const pendingEntry = scheduler.pendingPhysicalQueue.peek();
    if (!pendingEntry) break;
    const [physicalLowerBoundTime, serial] = pendingEntry;
    if (scheduler.activeEventSerials[serial] === 1) return physicalLowerBoundTime;
    scheduler.pendingPhysicalQueue.poll();
  }
  return Infinity;
}

/**
 * @param {FastPriorityQueue<[number, number, number, TransferEvent]>} eventQueue
 * @param {EventScheduler} scheduler
 * @returns {void}
 */
function ensurePendingPhysicalQueueInitialized(
  eventQueue: FastPriorityQueue<EventQueueEntry>,
  scheduler: EventScheduler,
): void {
  if (scheduler.pendingPhysicalQueueInitialized) return;
  scheduler.pendingPhysicalQueueInitialized = true;

  if (eventQueue.size === 0) return;

  const pendingEntries = new Array<PriorityAndSerialEntry>(eventQueue.size);
  let pendingEntryIndex = 0;
  eventQueue.forEach(([, , serial, event]) => {
    pendingEntries[pendingEntryIndex] = [getEventPhysicalLowerBoundTime(event), serial];
    pendingEntryIndex += 1;
  });
  scheduler.pendingPhysicalQueue.heapify(pendingEntries);
}

/**
 * @param {FastPriorityQueue<[number, number, number, TransferEvent]>} queue
 * @param {EventScheduler} scheduler
 * @param {TransferEvent} event
 * @returns {void}
 */
function enqueueEvent(
  queue: FastPriorityQueue<EventQueueEntry>,
  scheduler: EventScheduler,
  event: TransferEvent,
): void {
  const priorityTime = getEventPriorityTime(scheduler, event);
  if (scheduler.targetArrivalLimit !== null && priorityTime > scheduler.targetArrivalLimit) return;
  const serial = scheduler.serial++;
  scheduler.activeEventSerials[serial] = 1;
  if (scheduler.pendingPhysicalQueueInitialized) {
    scheduler.pendingPhysicalQueue.add([getEventPhysicalLowerBoundTime(event), serial]);
  }
  queue.add([priorityTime, event.order, serial, event]);
}

/**
 * @param {number} templateIndex
 * @param {number} dayOffset
 * @param {number} templateCount
 * @returns {number}
 */
function getTrainInstanceKey(templateIndex: number, dayOffset: number, templateCount: number): number {
  return dayOffset * templateCount + templateIndex;
}

/**
 * @param {number} trainInstanceKey
 * @param {number} stopIndex
 * @param {number} maxTrainStopCount
 * @returns {number}
 */
function getTrainBucketSnapshotKey(trainInstanceKey: number, stopIndex: number, maxTrainStopCount: number): number {
  return trainInstanceKey * maxTrainStopCount + stopIndex;
}

/**
 * @param {number} startTime
 * @param {number} baseTime
 * @returns {number}
 */
function getFirstEventDayOffset(startTime: number, baseTime: number): number {
  return Math.ceil((startTime - baseTime) / MINUTES_PER_DAY);
}

/** 功能：将换乘算法内部的数值索引还原为发布数据中的展示名称。 */
function getStationNameByIndex(context: TransferContext, stationIndex: number): string {
  const stationId = context.stationIds[stationIndex];
  if (!stationId) return '';
  return context.stationsById?.get(stationId)?.name || '';
}

/**
 * @param {TransferContext} context
 * @param {StationPlanState[]} stationStates
 * @param {number} stateIndex
 * @param {boolean} useDetailedRouteId
 * @returns {TransferResultItem}
 */
function buildTransferResult(
  context: TransferContext,
  stationStates: StationPlanState[],
  stateIndex: number,
  useDetailedRouteId: boolean,
): TransferResultItem {
  const legStates: TransferLegState[] = [];
  let cursor = stateIndex;
  while (cursor !== -1) {
    const state = stationStates[cursor];
    if (!state) break;
    const leg = state.leg;
    if (leg) legStates.push(leg);
    cursor = state.parent;
  }
  legStates.reverse();

  const trains: TransferTrainLeg[] = [];
  const crossStationTransfers: CrossStationTransferItem[] = [];
  const routeLabels: string[] = [];
  let lastRouteLabelId = -1;

  for (const leg of legStates) {
    if (leg.kind === 'cross') {
      crossStationTransfers.push({
        from: getStationNameByIndex(context, leg.fromStationId),
        to: getStationNameByIndex(context, leg.toStationId),
        fromStationId: context.stationIds[leg.fromStationId] || '',
        toStationId: context.stationIds[leg.toStationId] || '',
        leave: leg.leave,
        arrive: leg.arrive,
        distance: leg.distance,
        travelTime: leg.travelTime,
        minimumTransferTime: leg.minimumTransferTime,
      });
      continue;
    }

    trains.push({
      trainId: leg.transferTrain.trainId,
      trainName: leg.transferTrain.trainName,
      train: leg.transferTrain.train,
      from: getStationNameByIndex(context, leg.fromStationId),
      to: getStationNameByIndex(context, leg.toStationId),
      fromStationId: context.stationIds[leg.fromStationId] || '',
      toStationId: context.stationIds[leg.toStationId] || '',
      leave: leg.leave,
      arrive: leg.arrive,
      fromId: leg.fromId,
      toId: leg.toId,
    });

    for (const labelId of leg.routeMeta.orderedLabelIds) {
      if (!useDetailedRouteId && lastRouteLabelId === labelId) continue;
      const routeLabel = context.routeLabelNames[labelId];
      if (routeLabel) routeLabels.push(routeLabel);
      lastRouteLabelId = labelId;
    }
  }

  const firstLeg = legStates[0];
  const terminalState = stationStates[stateIndex];
  const result: TransferResultItem = {
    trains,
    routeId: routeLabels.join(','),
    crossStationTransfers,
    transferDistanceSum: terminalState?.transferDistanceSum || 0,
    trainDistanceSum: terminalState?.trainDistanceSum || 0,
  };
  if (firstLeg?.leave !== undefined) result.leave = firstLeg.leave;
  if (terminalState?.physicalArriveTime !== undefined) result.arrive = terminalState.physicalArriveTime;
  return result;
}

/**
 * 功能：根据当前目标摘要返回可用于 A* 剪枝的目标到达上界。
 * 说明：启发式估计的是“最终到达目标”的最早时间，因此这里使用 `physicalArriveTime`。
 * @param {TargetSummaryState} targetSummary
 * @param {number} width
 * @returns {number | null}
 */
function getTargetSummaryArrivalLimit(targetSummary: TargetSummaryState, width: number): number | null {
  if (targetSummary.entries.length < width) return null;
  return targetSummary.entries[width - 1]?.physicalArriveTime ?? null;
}

/**
 * @param {TargetSummaryState} targetSummary
 * @param {StationBucketEntry} entry
 * @returns {void}
 */
function upsertTargetSummaryEntry(targetSummary: TargetSummaryState, entry: StationBucketEntry): void {
  const existing = targetSummary.entryByKey.get(entry.key);
  if (existing) {
    const index = targetSummary.entries.indexOf(existing);
    if (index >= 0) targetSummary.entries.splice(index, 1);
  }
  targetSummary.entryByKey.set(entry.key, entry);
  let insertIndex = targetSummary.entries.length;
  while (insertIndex > 0 && compareTargetStationBucketEntries(entry, targetSummary.entries[insertIndex - 1]!) < 0) {
    insertIndex -= 1;
  }
  targetSummary.entries.splice(insertIndex, 0, entry);
}

/**
 * @param {TargetSummaryState} targetSummary
 * @param {string} key
 * @returns {void}
 */
function removeTargetSummaryEntry(targetSummary: TargetSummaryState, key: string): void {
  const existing = targetSummary.entryByKey.get(key);
  if (!existing) return;
  const index = targetSummary.entries.indexOf(existing);
  if (index >= 0) targetSummary.entries.splice(index, 1);
  targetSummary.entryByKey.delete(key);
}

/**
 * 功能：在站点首次可达时，按需激活该站所有后续可上车事件。
 * 副作用：会向事件队列写入 board 事件。
 */
function activateStationBoardEvents(params: ActivateStationBoardEventsParams): void {
  const {
    context,
    stationId,
    firstAvailableTime,
    stationBoardActivated,
    eventQueue,
    scheduler,
  } = params;
  if (stationBoardActivated[stationId]) return;
  stationBoardActivated[stationId] = 1;

  const stationTrains = context.stationTrainsById[stationId] || [];
  for (const transferTrain of stationTrains) {
    if (transferTrain.stationId >= transferTrain.stops.length - 1) continue;
    const leaveTime = transferTrain.leave;
    if (!Number.isFinite(leaveTime)) continue;
    const minDayOffset = getFirstEventDayOffset(firstAvailableTime, leaveTime);
    const dayOffset = resolveNextActiveDayOffset(context, transferTrain.templateIndex, minDayOffset);
    if (dayOffset === null) continue;
    enqueueEvent(eventQueue, scheduler, {
      kind: 'board',
      time: leaveTime + dayOffset * MINUTES_PER_DAY,
      order: 3,
      templateIndex: transferTrain.templateIndex,
      stopIndex: transferTrain.stationId,
      stationId,
      dayOffset,
    });
  }
}

/**
 * 功能：在事件驱动版本里创建并落桶一个车站方案。
 * 副作用：会向 `stationStates` 写入状态，并在成功后安排跨站事件。
 * @param {{
 *   context: TransferContext,
 *   stationBuckets: TopKBucket[],
 *   stationStates: StationPlanState[],
 *   targetSummary: TargetSummaryState,
 *   eventQueue: FastPriorityQueue<[number, number, number, number, TransferEvent]>,
 *   scheduler: EventScheduler,
 *   width: number,
 *   state: StationPlanState,
 *   stationBoardActivated: Uint8Array,
 *   targetMask: Uint8Array,
 *   transferTime: number,
 *   crossStationSpeedKmh: number,
 *   finalizeState?: (state: StationPlanState) => void,
 * }} params
 * @returns {{ accepted: boolean, stateIndex: number, improvedAt: number | null, targetArrivalLimit: number | null }}
 */
function addStationPlan(params: AddStationPlanParams): {
  accepted: boolean;
  stateIndex: number;
  improvedAt: number | null;
  targetArrivalLimit: number | null;
} {
  const {
    context,
    stationBuckets,
    stationStates,
    targetSummary,
    eventQueue,
    scheduler,
    width,
    state,
    stationBoardActivated,
    targetMask,
    transferTime,
    crossStationSpeedKmh,
    finalizeState,
  } = params;
  const bucket = ensureBucket(stationBuckets, state.stationId, width);
  const stateIndex = stationStates.length;
  const entry: StationBucketEntry = {
    key: state.routeKey,
    stateIndex,
    trainCount: state.trainCount,
    transferDistanceSum: state.transferDistanceSum,
    trainDistanceSum: state.trainDistanceSum,
    availableTime: state.availableTime,
    physicalArriveTime: state.physicalArriveTime,
  };
  const compareStationEntry = targetMask[state.stationId]
    ? compareTargetStationBucketEntries
    : compareStationBucketEntries;
  const bucketOutcome = upsertBucketEntry(bucket, entry, compareStationEntry);
  if (!bucketOutcome.accepted) {
    return { accepted: false, stateIndex, improvedAt: null, targetArrivalLimit: null };
  }

  if (finalizeState) finalizeState(state);
  stationStates.push(state);
  state.continuationBounds = mergeSingleContinuationBound(
    state.continuationBounds,
    state.stationId,
    state.physicalArriveTime,
  );
  state.reachedStationBounds = mergeSingleContinuationBound(
    state.reachedStationBounds,
    state.stationId,
    state.physicalArriveTime,
  );

  const isTargetState = Boolean(targetMask[state.stationId]);
  let targetArrivalLimit: number | null = null;
  if (isTargetState) {
    const targetEntryKey = `${state.stationId}:${state.routeKey}`;
    upsertTargetSummaryEntry(targetSummary, {
      ...entry,
      key: targetEntryKey,
    });
    if (bucketOutcome.evictedEntry) {
      const evictedEntry = bucketOutcome.evictedEntry;
      removeTargetSummaryEntry(targetSummary, `${state.stationId}:${evictedEntry.key}`);
    }
    targetArrivalLimit = getTargetSummaryArrivalLimit(targetSummary, width);
    return { accepted: true, stateIndex, improvedAt: state.availableTime, targetArrivalLimit };
  }

  activateStationBoardEvents({
    context,
    stationId: state.stationId,
    firstAvailableTime: state.availableTime,
    stationBoardActivated,
    eventQueue,
    scheduler,
  });

  const sameCityTransfers = context.sameCityTransferEdgesById[state.stationId] || [];
  for (const edge of sameCityTransfers) {
    const transferMultiplier = state.parent === -1 || targetMask[edge.stationId] ? 0 : 1;
    const travelTime = getCrossStationTravelTime(edge.distance, crossStationSpeedKmh);
    enqueueEvent(eventQueue, scheduler, {
      kind: 'cross',
      time: state.availableTime + travelTime,
      order: 2,
      fromStateIndex: stateIndex,
      fromStationId: state.stationId,
      toStationId: edge.stationId,
      distance: edge.distance,
      travelTime,
      transferMultiplier,
      minimumTransferTime: getCrossStationTransferTime(
        edge.distance,
        transferTime,
        crossStationSpeedKmh,
        transferMultiplier,
      ),
    });
  }

  return { accepted: true, stateIndex, improvedAt: state.availableTime, targetArrivalLimit };
}

/**
 * 功能：从目标站桶中收敛最终输出。
 * 副作用：无。
 * @param {TransferContext} context
 * @param {TargetSummaryState} targetSummary
 * @param {number} width
 * @param {StationPlanState[]} stationStates
 * @param {boolean} useDetailedRouteId
 * @returns {TransferResultItem[]}
 */
function collectTransferResults(
  context: TransferContext,
  targetSummary: TargetSummaryState,
  width: number,
  stationStates: StationPlanState[],
  useDetailedRouteId: boolean,
): TransferResultItem[] {
  return targetSummary.entries
    .slice(0, width)
    .map((rawEntry: StationBucketEntry) => buildTransferResult(
      context,
      stationStates,
      (rawEntry).stateIndex,
      useDetailedRouteId,
    ));
}

/**
 * 功能：使用新的事件驱动模型枚举换乘方案。
 * 副作用：会输出调试日志。
 * @param {TransferContext} context
 * @param {string | string[]} fromStation
 * @param {string | string[]} toStation
 * @param {number} startTime
 * @param {number} [transferTime=15]
 * @param {number} [width=10]
 * @param {TransferRouteIdMode} [routeIdMode='city']
 * @param {number} [crossStationSpeedKmh=30]
 * @returns {TransferResultItem[]}
 */
function transferCalculateWithContext(
  context: TransferContext,
  fromStation: StationInput,
  toStation: StationInput,
  startTime: number,
  transferTime = 15,
  width = 10,
  routeIdMode: TransferRouteIdMode = 'city',
  crossStationSpeedKmh = 30,
): TransferResultItem[] {
  const useDetailedRouteId = routeIdMode === 'station';
  const deduplicateRoutes = routeIdMode !== 'none';
  const fromStationIds = normalizeStationIds(context, fromStation);
  const toStationIds = normalizeStationIds(context, toStation);
  const fromStations = fromStationIds.map((stationId) => getStationNameByIndex(context, stationId));
  const toStations = toStationIds.map((stationId) => getStationNameByIndex(context, stationId));
  const normalizedCrossStationSpeedKmh = normalizeCrossStationSpeedKmh(crossStationSpeedKmh);

  context.debugLog(
    'transferCalculate',
    fromStations,
    toStations,
    startTime,
    transferTime,
    routeIdMode,
    normalizedCrossStationSpeedKmh,
  );
  if (fromStationIds.length === 0 || toStationIds.length === 0 || width <= 0) return [];
  if (!hasTransferPath(context, fromStationIds, toStationIds)) {
    context.debugLog('transferCalculate: disconnected stations');
    return [];
  }

  const targetMask = new Uint8Array(context.stationCount);
  toStationIds.forEach((stationId: number) => {
    targetMask[stationId] = 1;
  });
  const {
    targetHeuristicByStation,
    maxHeuristicTime,
  } = buildTargetHeuristicByStation(context, toStationIds);

  const stationBuckets = new Array<TopKBucket<StationBucketEntry>>(context.stationCount);
  const stationStates: StationPlanState[] = [];
  const stationBoardActivated = new Uint8Array(context.stationCount);
  const targetSummary: TargetSummaryState = {
    entries: [],
    entryByKey: new Map(),
  };
  const trainBuckets = new Map<number, TopKBucket<TrainBucketEntry>>();
  const trainBucketSnapshots = new Map<number, TrainBucketEntry[]>();
  const eventQueue = new FastPriorityQueue<EventQueueEntry>(compareEventEntries);
  const scheduler: EventScheduler = {
    serial: 0,
    targetArrivalLimit: null,
    targetHeuristicByStation,
    maxHeuristicTime,
    activeEventSerials: [],
    pendingPhysicalQueueInitialized: false,
    pendingPhysicalQueue: new FastPriorityQueue<PriorityAndSerialEntry>(comparePriorityAndSerialEntries),
  };
  const baseIdleWindow = MINUTES_PER_DAY + context.maxTrainDuration;
  const discoveryIdleDays = context.transferCalendar
    ? Math.min(8, Math.max(1, context.transferCalendar.maxDayOffset + 1))
    : 1;
  const discoveryIdleWindow = discoveryIdleDays * MINUTES_PER_DAY + context.maxTrainDuration;
  let lastImprovementTime = startTime;
  let bestArrivalTime = Infinity;
  const templateCount = context.trainTemplates.length;
  const activeTrainInstances = new Set<number>();
  const crossContinuationEntriesByStation = new Array<StationTimeEntry[] | undefined>(context.stationCount);
  const trainContinuationEntriesByStop = new Array<Array<StationTimeEntry[] | undefined> | undefined>(templateCount);
  const trainPassedStationEntriesByRange =
    new Array<Array<Array<StationTimeEntry[] | undefined> | undefined> | undefined>(templateCount);

  /**
   * 功能：返回“从某站出发，经同城一跳可到站”的稀疏时间表。
   * 说明：当前站已在状态创建时写入 `continuationBounds`，这里不再重复返回本站。
   * @param {number} stationId
   * @returns {Array<{ stationId: number, time: number }>}
   */
  const getCrossContinuationEntries = (stationId: number): StationTimeEntry[] => {
    const cachedEntries = crossContinuationEntriesByStation[stationId];
    if (cachedEntries) return cachedEntries;

    const entries: StationTimeEntry[] = [];
    const sameCityTransfers = context.sameCityTransferEdgesById[stationId] || [];
    for (const edge of sameCityTransfers) {
      entries.push({
        stationId: edge.stationId,
        time: getCrossStationTravelTime(edge.distance, normalizedCrossStationSpeedKmh),
      });
    }
    crossContinuationEntriesByStation[stationId] = entries;
    return entries;
  };

  /**
   * 功能：返回“若在当前停站不下车，后续列车/同城一跳最早到站时间”的稀疏时间表。
   * 说明：时间值按模板日内绝对分钟存储，调用方再叠加 `dayOffset * 1440`。
   * @param {number} templateIndex
   * @param {IndexedTrainTemplate} trainTemplate
   * @param {number} stopIndex
   * @returns {Array<{ stationId: number, time: number }>}
   */
  const getTrainContinuationEntries = (
    templateIndex: number,
    trainTemplate: IndexedTrainTemplate,
    stopIndex: number,
  ): StationTimeEntry[] => {
    let templateCache = trainContinuationEntriesByStop[templateIndex];
    if (!templateCache) {
      templateCache = [];
      trainContinuationEntriesByStop[templateIndex] = templateCache;
    }
    const cachedEntries = templateCache[stopIndex];
    if (cachedEntries) return cachedEntries;

    const minTimeByStation = new Map<number, number>();
    for (let index = stopIndex + 1; index < trainTemplate.stops.length; index++) {
      const throughStationId = trainTemplate.stopStationIds[index]!;
      const throughArrivalTime = trainTemplate.stops[index]!.arrive;
      const currentTime = minTimeByStation.get(throughStationId);
      if (currentTime === undefined || throughArrivalTime < currentTime) {
        minTimeByStation.set(throughStationId, throughArrivalTime);
      }

      const sameCityTransfers = context.sameCityTransferEdgesById[throughStationId] || [];
      for (const edge of sameCityTransfers) {
        const crossArrivalTime = throughArrivalTime + getCrossStationTravelTime(
          edge.distance,
          normalizedCrossStationSpeedKmh,
        ) + transferTime;
        const edgeCurrentTime = minTimeByStation.get(edge.stationId);
        if (edgeCurrentTime === undefined || crossArrivalTime < edgeCurrentTime) {
          minTimeByStation.set(edge.stationId, crossArrivalTime);
        }
      }
    }

    const entries = Array.from(
      minTimeByStation,
      ([stationId, time]) => ({ stationId, time }),
    );
    templateCache[stopIndex] = entries;
    return entries;
  };

  /**
   * 功能：返回本段乘车过程中实际经过的停站到达时刻。
   * 说明：包含当前下车站，用于把“车上中间已经到过的站”并入历史到达集合。
   * @param {IndexedTrainTemplate} trainTemplate
   * @param {number} fromStopIndex
   * @param {number} toStopIndex
   * @returns {Array<{ stationId: number, time: number }>}
   */
  const getTrainPassedStationEntries = (
    templateIndex: number,
    trainTemplate: IndexedTrainTemplate,
    fromStopIndex: number,
    toStopIndex: number,
  ): StationTimeEntry[] => {
    let templateCache = trainPassedStationEntriesByRange[templateIndex];
    if (!templateCache) {
      templateCache = [];
      trainPassedStationEntriesByRange[templateIndex] = templateCache;
    }
    let fromCache = templateCache[fromStopIndex];
    if (!fromCache) {
      fromCache = [];
      templateCache[fromStopIndex] = fromCache;
    }
    const cachedEntries = fromCache[toStopIndex];
    if (cachedEntries) return cachedEntries;

    const minTimeByStation = new Map<number, number>();
    for (let index = fromStopIndex + 1; index <= toStopIndex; index++) {
      const stationId = trainTemplate.stopStationIds[index]!;
      const arrivalTime = trainTemplate.stops[index]!.arrive;
      const currentTime = minTimeByStation.get(stationId);
      if (currentTime === undefined || arrivalTime < currentTime) {
        minTimeByStation.set(stationId, arrivalTime);
      }
    }
    const entries = Array.from(
      minTimeByStation,
      ([stationId, time]) => ({ stationId, time }),
    );
    fromCache[toStopIndex] = entries;
    return entries;
  };

  fromStationIds.forEach((stationId: number) => {
    const initialState: StationPlanState = {
      stationId,
      availableTime: startTime,
      physicalArriveTime: startTime,
      parent: -1,
      trainCount: 0,
      routeKey: deduplicateRoutes ? '' : `start:${stationId}`,
      routeKeyIds: EMPTY_ROUTE_KEY_IDS,
      transferDistanceSum: 0,
      trainDistanceSum: 0,
      continuationBounds: null,
      reachedStationBounds: null,
      leg: null,
    };
    const outcome = addStationPlan({
      context,
      stationBuckets,
      stationStates,
      targetSummary,
      eventQueue,
      scheduler,
      width,
      state: initialState,
      stationBoardActivated,
      targetMask,
      transferTime,
      crossStationSpeedKmh: normalizedCrossStationSpeedKmh,
    });
    if (outcome.improvedAt !== null) lastImprovementTime = Math.max(lastImprovementTime, outcome.improvedAt);
    if (outcome.targetArrivalLimit !== null) {
      scheduler.targetArrivalLimit = outcome.targetArrivalLimit;
    }
    if (targetMask[stationId]) {
      bestArrivalTime = Math.min(bestArrivalTime, startTime);
    }
  });

  while (!eventQueue.isEmpty()) {
    if (scheduler.targetArrivalLimit !== null) {
      ensurePendingPhysicalQueueInitialized(eventQueue, scheduler);
      if (getPendingPhysicalLowerBoundTime(scheduler) > scheduler.targetArrivalLimit) {
        break;
      }
    }

    const nextEntry = eventQueue.poll();
    if (!nextEntry) break;
    const [priorityTime, , serial, event] = nextEntry;
    scheduler.activeEventSerials[serial] = 0;

    if (scheduler.targetArrivalLimit !== null && priorityTime > scheduler.targetArrivalLimit) break;
    const activeIdleWindow = Number.isFinite(bestArrivalTime) ? baseIdleWindow : discoveryIdleWindow;
    if (
      scheduler.targetArrivalLimit === null &&
      priorityTime > lastImprovementTime + activeIdleWindow + scheduler.maxHeuristicTime
    ) {
      break;
    }

    if (event.kind === 'board') {
      const template = context.trainTemplates[event.templateIndex];
      const eventStop = template?.stops[event.stopIndex];
      if (!template || !eventStop) continue;
      const nextDayOffset = resolveNextActiveDayOffset(context, event.templateIndex, event.dayOffset + 1);
      if (nextDayOffset !== null) {
        const nextTime = eventStop.leave + nextDayOffset * MINUTES_PER_DAY;
        enqueueEvent(eventQueue, scheduler, {
          ...event,
          time: nextTime,
          dayOffset: nextDayOffset,
        });
      }

      const stationBucket = stationBuckets[event.stationId];
      if (!stationBucket || stationBucket.entries.length === 0) continue;
      const trainInstanceKey = getTrainInstanceKey(event.templateIndex, event.dayOffset, templateCount);
      const trainBucket = ensureBucket(trainBuckets, trainInstanceKey, width);
      let activatedInstance = false;

      for (const rawEntry of stationBucket.entries) {
        const stationEntry = (rawEntry);
        const stationState = stationStates[stationEntry.stateIndex];
        if (!stationState || stationState.availableTime > event.time) continue;
        if (
          stationState.leg?.kind === 'train' &&
          stationState.leg.transferTrain.trainId === template.trainId &&
          stationState.leg.dayOffset === event.dayOffset &&
          stationState.leg.toId === event.stopIndex
        ) {
          continue;
        }

        let maxReachableStopIndex = template.stops.length - 1;
        for (let stopIndex = event.stopIndex + 1; stopIndex < template.stops.length; stopIndex++) {
          if (hasReachedStation(stationState.reachedStationBounds, template.stopStationIds[stopIndex]!)) {
            maxReachableStopIndex = stopIndex - 1;
            break;
          }
        }
        if (maxReachableStopIndex < event.stopIndex + 1) continue;

        const ridePlan: TrainRidePlan = {
          key: `${stationState.routeKey}@${event.stopIndex}`,
          routeKey: stationState.routeKey,
          routeKeyIds: stationState.routeKeyIds,
          templateIndex: event.templateIndex,
          trainTemplate: template,
          dayOffset: event.dayOffset,
          fromStationId: event.stationId,
          fromStopIndex: event.stopIndex,
          boardStateIndex: stationEntry.stateIndex,
          leaveTime: event.time,
          trainCount: stationState.trainCount + 1,
          transferDistanceSum: stationState.transferDistanceSum,
          trainDistanceSum: stationState.trainDistanceSum,
          maxReachableStopIndex,
        };
        const bucketOutcome = upsertBucketEntry(trainBucket, {
          key: ridePlan.key,
          ridePlan,
          trainCount: ridePlan.trainCount,
          transferDistanceSum: ridePlan.transferDistanceSum,
          trainDistanceSum: ridePlan.trainDistanceSum,
          leaveTime: ridePlan.leaveTime,
        }, compareTrainBucketEntries);
        if (!bucketOutcome.accepted) continue;

        if (!activeTrainInstances.has(trainInstanceKey)) {
          activeTrainInstances.add(trainInstanceKey);
          activatedInstance = true;
        }
      }

      if (activatedInstance) {
        for (let stopIndex = event.stopIndex + 1; stopIndex < template.stops.length; stopIndex++) {
          const physicalArriveTime = template.stops[stopIndex]!.arrive + event.dayOffset * MINUTES_PER_DAY;
          enqueueEvent(eventQueue, scheduler, {
            kind: 'arrive',
            time: physicalArriveTime,
            order: 0,
            templateIndex: event.templateIndex,
            stopIndex,
            stationId: template.stopStationIds[stopIndex]!,
            dayOffset: event.dayOffset,
          });
          enqueueEvent(eventQueue, scheduler, {
            kind: 'alight',
            time: physicalArriveTime + transferTime,
            order: 1,
            templateIndex: event.templateIndex,
            stopIndex,
            stationId: template.stopStationIds[stopIndex]!,
            dayOffset: event.dayOffset,
            physicalArriveTime,
          });
        }
      }
      continue;
    }

    if (event.kind === 'arrive') {
      const template = context.trainTemplates[event.templateIndex];
      if (!template) continue;
      const trainInstanceKey = getTrainInstanceKey(event.templateIndex, event.dayOffset, templateCount);
      const trainBucket = trainBuckets.get(trainInstanceKey);
      const snapshotKey = getTrainBucketSnapshotKey(
        trainInstanceKey,
        event.stopIndex,
        context.maxTrainStopCount,
      );

      if (trainBucket && trainBucket.entries.length > 0) {
        trainBucketSnapshots.set(snapshotKey, trainBucket.entries.slice());
      } else {
        trainBucketSnapshots.delete(snapshotKey);
      }

      if (event.stopIndex === template.stops.length - 1) {
        trainBuckets.delete(trainInstanceKey);
        activeTrainInstances.delete(trainInstanceKey);
      }
      continue;
    }

    if (event.kind === 'alight') {
      const trainInstanceKey = getTrainInstanceKey(event.templateIndex, event.dayOffset, templateCount);
      const snapshotKey = getTrainBucketSnapshotKey(
        trainInstanceKey,
        event.stopIndex,
        context.maxTrainStopCount,
      );
      const trainBucketSnapshot = trainBucketSnapshots.get(snapshotKey);
      trainBucketSnapshots.delete(snapshotKey);
      if (!trainBucketSnapshot || trainBucketSnapshot.length === 0) continue;

      for (const rawEntry of trainBucketSnapshot) {
        const rideEntry = (rawEntry);
        const ridePlan = rideEntry.ridePlan;
        if (ridePlan.fromStopIndex >= event.stopIndex) continue;
        if (event.stopIndex > ridePlan.maxReachableStopIndex) continue;

      const trainDistance =
          ridePlan.trainTemplate.distancePrefix[event.stopIndex]! -
          ridePlan.trainTemplate.distancePrefix[ridePlan.fromStopIndex]!;
        const physicalArriveTime = ridePlan.trainTemplate.stops[event.stopIndex]!.arrive + event.dayOffset * MINUTES_PER_DAY;
        if (isStationCandidatePastBucketLimit(
          stationBuckets,
          event.stationId,
          width,
          targetMask,
          ridePlan.trainCount,
          ridePlan.transferDistanceSum,
          ridePlan.trainDistanceSum + trainDistance,
          event.time,
          physicalArriveTime,
        )) {
          continue;
        }

        const routeMeta = getRouteSegmentMeta(
          context,
          ridePlan.trainTemplate,
          ridePlan.fromStopIndex,
          event.stopIndex,
          useDetailedRouteId,
        );
        // 不去重时按实际车次、运行日期和乘车区间保留方案，不合并经由路线相同的车次。
        const mergedRouteKey = deduplicateRoutes
          ? mergeRouteKey(
            ridePlan.routeKey,
            ridePlan.routeKeyIds,
            routeMeta.uniqueKey,
            routeMeta.uniqueLabelIds,
          )
          : {
            routeKey: `${ridePlan.routeKey}/train:${event.templateIndex}:${event.dayOffset}:${ridePlan.fromStopIndex}:${event.stopIndex}`,
            routeKeyIds: EMPTY_ROUTE_KEY_IDS,
          };
        const boardState = stationStates[ridePlan.boardStateIndex];
        if (boardState && isContinuationBoundDominated(
          boardState.continuationBounds,
          event.stationId,
          physicalArriveTime,
        )) {
          continue;
        }
        const nextState: StationPlanState = {
          stationId: event.stationId,
          availableTime: event.time,
          physicalArriveTime,
          parent: ridePlan.boardStateIndex,
          trainCount: ridePlan.trainCount,
          routeKey: mergedRouteKey.routeKey,
          routeKeyIds: mergedRouteKey.routeKeyIds,
          transferDistanceSum: ridePlan.transferDistanceSum,
          trainDistanceSum: ridePlan.trainDistanceSum + trainDistance,
          continuationBounds: null,
          reachedStationBounds: null,
          leg: null,
        };
        const outcome = addStationPlan({
          context,
          stationBuckets,
          stationStates,
          targetSummary,
          eventQueue,
          scheduler,
          width,
          state: nextState,
          stationBoardActivated,
          targetMask,
          transferTime,
          crossStationSpeedKmh: normalizedCrossStationSpeedKmh,
          finalizeState: (acceptedState: StationPlanState) => {
            const passedStationEntries = getTrainPassedStationEntries(
              ridePlan.templateIndex,
              ridePlan.trainTemplate,
              ridePlan.fromStopIndex,
              event.stopIndex,
            );
            acceptedState.continuationBounds = mergeContinuationBounds(
              mergeContinuationBounds(
                boardState?.continuationBounds || null,
                passedStationEntries,
                event.dayOffset * MINUTES_PER_DAY,
              ),
              getTrainContinuationEntries(
                ridePlan.templateIndex,
                ridePlan.trainTemplate,
                event.stopIndex,
              ),
              event.dayOffset * MINUTES_PER_DAY,
            );
            acceptedState.reachedStationBounds = mergeContinuationBounds(
              boardState?.reachedStationBounds || null,
              passedStationEntries,
              event.dayOffset * MINUTES_PER_DAY,
            );
            acceptedState.leg = {
              kind: 'train',
              transferTrain: ridePlan.trainTemplate,
              fromStationId: ridePlan.fromStationId,
              toStationId: event.stationId,
              leave: ridePlan.leaveTime,
              arrive: physicalArriveTime,
              fromId: ridePlan.fromStopIndex,
              toId: event.stopIndex,
              dayOffset: event.dayOffset,
              routeMeta,
              distance: trainDistance,
            };
          },
        });
        if (outcome.improvedAt !== null) {
          lastImprovementTime = Math.max(lastImprovementTime, outcome.improvedAt);
          if (outcome.targetArrivalLimit !== null) {
            scheduler.targetArrivalLimit = outcome.targetArrivalLimit;
          }
          if (targetMask[event.stationId]) {
            bestArrivalTime = Math.min(bestArrivalTime, physicalArriveTime);
          }
        }
      }
      continue;
    }

    const fromState = stationStates[event.fromStateIndex];
    if (!fromState) continue;
    if (isContinuationBoundDominated(
      fromState.continuationBounds,
      event.toStationId,
      event.time,
    )) {
      continue;
    }
    if (isStationCandidatePastBucketLimit(
      stationBuckets,
      event.toStationId,
      width,
      targetMask,
      fromState.trainCount,
      fromState.transferDistanceSum + event.distance,
      fromState.trainDistanceSum,
      event.time,
      event.time,
    )) {
      continue;
    }
    const nextState: StationPlanState = {
      stationId: event.toStationId,
      availableTime: event.time,
      physicalArriveTime: event.time,
      parent: event.fromStateIndex,
      trainCount: fromState.trainCount,
      routeKey: deduplicateRoutes
        ? fromState.routeKey
        : `${fromState.routeKey}/cross:${event.fromStationId}:${event.toStationId}`,
      routeKeyIds: fromState.routeKeyIds,
      transferDistanceSum: fromState.transferDistanceSum + event.distance,
      trainDistanceSum: fromState.trainDistanceSum,
      continuationBounds: null,
      reachedStationBounds: null,
      leg: null,
    };
    const outcome = addStationPlan({
      context,
      stationBuckets,
      stationStates,
      targetSummary,
      eventQueue,
      scheduler,
      width,
      state: nextState,
      stationBoardActivated,
      targetMask,
      transferTime,
      crossStationSpeedKmh: normalizedCrossStationSpeedKmh,
      finalizeState: (acceptedState: StationPlanState) => {
        acceptedState.continuationBounds = mergeContinuationBounds(
          fromState.continuationBounds,
          getCrossContinuationEntries(event.fromStationId),
          fromState.availableTime,
        );
        acceptedState.reachedStationBounds = fromState.reachedStationBounds;
        acceptedState.leg = {
          kind: 'cross',
          fromStationId: event.fromStationId,
          toStationId: event.toStationId,
          leave: fromState.availableTime,
          arrive: event.time,
          distance: event.distance,
          travelTime: event.travelTime,
          transferMultiplier: event.transferMultiplier,
          minimumTransferTime: event.minimumTransferTime,
        };
      },
    });
    if (outcome.improvedAt !== null) {
      lastImprovementTime = Math.max(lastImprovementTime, outcome.improvedAt);
      if (outcome.targetArrivalLimit !== null) {
        scheduler.targetArrivalLimit = outcome.targetArrivalLimit;
      }
      if (targetMask[event.toStationId]) {
        bestArrivalTime = Math.min(bestArrivalTime, nextState.physicalArriveTime);
      }
    }
  }

  context.debugLog('transferCalculate summary', {
    stationBucketCount: stationBuckets.filter(Boolean).length,
    targetReachable: Number.isFinite(bestArrivalTime),
  });

  return collectTransferResults(
    context,
    targetSummary,
    width,
    stationStates,
    useDetailedRouteId,
  );
}

/**
 * 功能：面向外部的纯函数入口。
 * 副作用：无。
 * @param {TransferTrainSource} trainSource
 * @param {TrainFilterMap} trainLevel
 * @param {string | string[]} fromStation
 * @param {string | string[]} toStation
 * @param {number} startTime
 * @param {number} [transferTime=15]
 * @param {number} [width=10]
 * @param {TransferRouteIdMode} [routeIdMode='city']
 * @param {number} [crossStationSpeedKmh=30]
 * @param {{ debugLog?: (...args: unknown[]) => void }} [options]
 * @returns {TransferResultItem[]}
 */
export function transferCalculate(
  trainSource: TransferTrainSource,
  trainLevel: TrainFilterMap,
  fromStation: StationInput,
  toStation: StationInput,
  startTime: number,
  transferTime = 15,
  width = 10,
  routeIdMode: TransferRouteIdMode = 'city',
  crossStationSpeedKmh = 30,
  options: TransferCalcOptions = {},
): TransferResultItem[] {
  const context = createTransferContext(trainSource, trainLevel, options);
  return transferCalculateWithContext(
    context,
    fromStation,
    toStation,
    startTime,
    transferTime,
    width,
    routeIdMode,
    crossStationSpeedKmh,
  );
}
