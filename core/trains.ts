import { getTrainDisplayName } from './rules/trainIdentity.ts';
import type { WayPointQueryResult, WayTrainQueryResultItem } from './contracts.ts';
import type {
  Coord2D, MWay, RoutePathItem, StationPinyinByNameMap, StationsByIdMap, TrainPosition, TrainRecord,
  WayId,
} from './types.ts';

const MINUTES_PER_DAY = 24 * 60;
const RUN_INTERVAL_EPSILON = 1e-6;
const EMPTY_TRAIN_POSITIONS: readonly TrainPosition[] = Object.freeze([]);

interface WayPointProjection {
  x: number;
  y: number;
  alpha: number;
  distance: number;
}

export interface WayGeometryCacheEntry {
  flatNodes: Coord2D[];
  cumulativeLengths: number[];
  totalLength: number;
}

interface TrainRunSegmentEntry {
  way: MWay;
  rev: 0 | 1;
  startLength: number;
  endLength: number;
}

interface TrainRunSegmentCache {
  totalLength: number;
  segments: TrainRunSegmentEntry[];
}

interface TrainTimelineInterval {
  start: number;
  end: number;
  status: 's' | 'r';
  nextStation: number;
  travelStart?: number;
  travelEnd?: number;
}

export interface TrainRoutePositionCache {
  stationAnchors: Array<{ way: MWay | null; alpha: number; rev: 0 | 1 }>;
  runSegments: Array<TrainRunSegmentCache | undefined>;
  timeline: TrainTimelineInterval[];
  tripStart: number;
  tripEnd: number;
}

interface TrainsCore {
  trainsMap: Map<string, TrainRecord>;
  trainIdsByName: Map<string, string[]>;
  stationPinyinByName?: StationPinyinByNameMap;
}

interface TrainCoreRuntime {
  rail: {
    stationNodes: Map<number, string>;
    stationsById: StationsByIdMap;
    waysMap: Map<number, MWay>;
  };
  caches?: {
    wayGeometryCache?: WeakMap<MWay, WayGeometryCacheEntry>;
    trainRouteCache?: WeakMap<TrainRecord, TrainRoutePositionCache>;
  };
  trains: TrainsCore | null;
}

interface StationQueryResultItem {
  train: TrainRecord;
  trainId: string;
  trainName: string;
  from: string;
  to: string;
  at?: string;
  matchedStations?: string[];
  matchedStationGroups?: string[][];
  matchedStationIds?: string[];
  matchedStationIdGroups?: string[][];
  leave: number;
  arrive: number;
}

interface WayTrainPasses {
  directions: Set<0 | 1>;
  passTime: number | null;
  passDirection: 0 | 1 | null;
}

function isRunDirection(direction: number): direction is 0 | 1 {
  return direction === 0 || direction === 1;
}

function reverseRunDirection(direction: 0 | 1): 0 | 1 {
  return direction === 0 ? 1 : 0;
}

function isTrainDayOffsetActive(train: Pick<TrainRecord, 'serviceDayOffsets'>, dayOffset: number): boolean {
  const offsets = train.serviceDayOffsets;
  if (!offsets) return true;
  return offsets.includes(dayOffset);
}

function isTrainStopActiveOnDate(
  train: Pick<TrainRecord, 'serviceDayOffsets'>,
  stop: Pick<TrainRecord['stops'][number], 'arrive' | 'leave'>,
): boolean {
  const offsets = train.serviceDayOffsets;
  if (!offsets) return true;
  return offsets.includes(Math.floor(stop.arrive / MINUTES_PER_DAY))
    || offsets.includes(Math.floor(stop.leave / MINUTES_PER_DAY));
}

function isTrainLegActiveOnDate(
  train: Pick<TrainRecord, 'serviceDayOffsets'>,
  startMinutes: number,
  endMinutes: number,
): boolean {
  const offsets = train.serviceDayOffsets;
  if (!offsets) return true;
  if (!Number.isFinite(startMinutes) || !Number.isFinite(endMinutes)) return true;
  const startDay = Math.floor(startMinutes / MINUTES_PER_DAY);
  const endDay = Math.floor(endMinutes / MINUTES_PER_DAY);
  return offsets.some((day) => day >= startDay && day <= endDay);
}

/**
 * 功能：按唯一车次 ID 查询；展示名仅在只命中一条记录时允许解析。
 * 副作用：无。
 * @param {CoreRuntime} core
 * @param {string} reference
 * @returns {TrainRecord | null}
 */
export function getTrainByReference(core: TrainCoreRuntime, reference: string): TrainRecord | null {
  const trains = core.trains;
  if (!trains) return null;

  const exactTrain = trains.trainsMap.get(reference);
  if (exactTrain) return exactTrain;

  const trainIds = trains.trainIdsByName.get(reference) || [];
  if (trainIds.length !== 1) return null;
  return trains.trainsMap.get(trainIds[0]!) || null;
}

/**
 * 功能：按站点组查询经过列车。
 * 副作用：无。
 * @param {CoreRuntime} core
 * @param {string[][]} stations
 * @returns {StationQueryResultItem[]}
 */
export function queryTrainsByStation(core: TrainCoreRuntime, stations: string[][]): StationQueryResultItem[] {
  let result: StationQueryResultItem[] = [];
  if (stations.length === 0) return result;

  for (const [trainId, train] of core.trains?.trainsMap || []) {
    let stops = train.stops;
    if (stops.length === 0) continue;
    const lastGroupIndex = stations.length - 1;

    /**
     * 统一写入一条站点查询结果。
     * @param {number} fromStopIndex
     * @param {number} toStopIndex
     * @param {string[][]} matchedStationIdGroups
     */
    const pushStationQueryResult = (
      fromStopIndex: number,
      toStopIndex: number,
      matchedStationIdGroups: string[][]
    ): void => {
      const fromStop = stops[fromStopIndex];
      const toStop = stops[toStopIndex];
      const matchedStationIds = matchedStationIdGroups.map((group) => group[0]).filter(Boolean) as string[];
      if (!fromStop || !toStop || matchedStationIds.length === 0) return;
      const matchedStationGroups = matchedStationIdGroups.map((group) => group.map(
        (stationId) => core.rail.stationsById.get(stationId)?.name || '',
      ).filter(Boolean));
      const matchedStations = matchedStationGroups.map((group) => group[0]).filter(Boolean) as string[];
      result.push({
        train: train,
        trainId,
        trainName: getTrainDisplayName(train.name, train.numberFull),
        from: matchedStations[0]!,
        to: matchedStations[matchedStations.length - 1]!,
        matchedStations: [...matchedStations],
        matchedStationGroups: matchedStationGroups.map((group: string[]) => [...group]),
        matchedStationIds,
        matchedStationIdGroups: matchedStationIdGroups.map((group) => [...group]),
        leave: fromStop.leave,
        arrive: toStop.arrive,
      });
    };

    if (stations.length == 1) {
      const stationGroup = stations[0]!;
      for (let i = 0; i < stops.length; i++) {
        const stop = stops[i]!;
        if (!stationGroup.includes(stop.stationId)) continue;
        if (!isTrainStopActiveOnDate(train, stop)) continue;
        const firstStop = stops[0]!;
        const lastStop = stops[stops.length - 1]!;
        result.push({
          train: train,
          trainId,
          trainName: getTrainDisplayName(train.name, train.numberFull),
          from: firstStop.station,
          to: lastStop.station,
          at: stop.station,
          matchedStations: [stop.station],
          matchedStationGroups: [[stop.station]],
          matchedStationIds: [stop.stationId],
          matchedStationIdGroups: [[stop.stationId]],
          leave: stop.leave,
          arrive: stop.arrive
        });
      }
      continue;
    }

    if (stations.length == 2) {
      const fromStationGroup = stations[0]!;
      const toStationGroup = stations[1]!;
      for (let fromStopIndex = 0; fromStopIndex < stops.length; fromStopIndex++) {
        const fromStop = stops[fromStopIndex]!;
        if (!fromStationGroup.includes(fromStop.stationId)) continue;
        if (!isTrainDayOffsetActive(train, Math.floor(fromStop.leave / MINUTES_PER_DAY))) continue;
        for (let toStopIndex = fromStopIndex + 1; toStopIndex < stops.length; toStopIndex++) {
          const toStop = stops[toStopIndex]!;
          if (!toStationGroup.includes(toStop.stationId)) continue;
          pushStationQueryResult(
            fromStopIndex,
            toStopIndex,
            [[fromStop.stationId], [toStop.stationId]],
          );
        }
      }
      continue;
    }

    /**
     * 在固定首尾停站后，收集中间查询分组中参与任意有效路径的全部站名。
     * 返回 `true` 表示当前分组存在至少一种走法可以通向终点分组。
     * @param {number} groupIndex
     * @param {number} startStopIndex
     * @param {number} endStopIndex
     * @param {Array<Set<string>>} middleStationSets
     * @returns {boolean}
     */
    const collectMiddleGroupStations = (
      groupIndex: number,
      startStopIndex: number,
      endStopIndex: number,
      middleStationSets: Array<Set<string>>
    ): boolean => {
      let hasValidPath = false;
      const stationGroup = stations[groupIndex];
      const middleStationSet = middleStationSets[groupIndex];
      if (!stationGroup || !middleStationSet) return false;

      for (let stopIndex = startStopIndex; stopIndex < endStopIndex; stopIndex++) {
        const stop = stops[stopIndex]!;
        if (!stationGroup.includes(stop.stationId)) continue;

        const canReachEnd = groupIndex === lastGroupIndex - 1
          ? true
          : collectMiddleGroupStations(groupIndex + 1, stopIndex + 1, endStopIndex, middleStationSets);

        if (!canReachEnd) continue;

        middleStationSet.add(stop.stationId);
        hasValidPath = true;
      }

      return hasValidPath;
    };

    for (let fromStopIndex = 0; fromStopIndex < stops.length; fromStopIndex++) {
      const fromStop = stops[fromStopIndex]!;
      if (!stations[0]!.includes(fromStop.stationId)) continue;
      if (!isTrainDayOffsetActive(train, Math.floor(fromStop.leave / MINUTES_PER_DAY))) continue;

      for (let toStopIndex = fromStopIndex + 1; toStopIndex < stops.length; toStopIndex++) {
        const toStop = stops[toStopIndex]!;
        if (!stations[lastGroupIndex]!.includes(toStop.stationId)) continue;

        const middleStationSets = Array.from({ length: stations.length }, () => new Set<string>());
        const hasValidMiddlePath = collectMiddleGroupStations(
          1,
          fromStopIndex + 1,
          toStopIndex,
          middleStationSets,
        );
        if (!hasValidMiddlePath) continue;

        const matchedStationIdGroups = Array.from({ length: stations.length }, (_item, groupIndex) => {
          if (groupIndex === 0) return [fromStop.stationId];
          if (groupIndex === lastGroupIndex) return [toStop.stationId];
          return [...middleStationSets[groupIndex]!];
        });
        if (matchedStationIdGroups.some((group) => group.length === 0)) continue;

        pushStationQueryResult(fromStopIndex, toStopIndex, matchedStationIdGroups);
      }
    }
  }

  return result;
}

/**
 * 功能：展开合并线路的节点序列并缓存累计长度。
 * 副作用：首次访问时写入 `core.caches.wayGeometryCache`。
 * @param {CoreRuntime} core
 * @param {MWay} mway
 * @returns {WayGeometryCacheEntry}
 */
function getWayGeometryCache(core: TrainCoreRuntime, mway: MWay): WayGeometryCacheEntry {
  const cache = core.caches?.wayGeometryCache;
  const cached = cache?.get(mway);
  if (cached) return cached;

  const flatNodes: Coord2D[] = [];
  const cumulativeLengths: number[] = [0];
  let totalLength = 0;

  for (let j = 0; j < mway.ways.length; j++) {
    const way = mway.ways[j]!;
    const nodes = way.nodes;
    for (let k = (j === 0 ? 0 : 1); k < nodes.length; k++) {
      const node = nodes[k];
      if (!Array.isArray(node) || node.length < 2) continue;
      const coord = (node);
      flatNodes.push(coord);

      if (flatNodes.length < 2) continue;
      const [x1, y1] = flatNodes[flatNodes.length - 2]!;
      const [x2, y2] = flatNodes[flatNodes.length - 1]!;
      totalLength += Math.hypot(x2 - x1, y2 - y1);
      cumulativeLengths.push(totalLength);
    }
  }

  const entry: WayGeometryCacheEntry = {
    flatNodes,
    cumulativeLengths,
    totalLength,
  };
  cache?.set(mway, entry);
  return entry;
}

/**
 * 功能：为列车路径生成停站锚点和时间轴。区间长度按需计算。
 * 副作用：首次访问时写入 `core.caches.trainRouteCache`。
 * @param {CoreRuntime} core
 * @param {TrainRecord} train
 * @returns {TrainRoutePositionCache | null}
 */
function getTrainRouteCache(core: TrainCoreRuntime, train: TrainRecord): TrainRoutePositionCache | null {
  const cache = core.caches?.trainRouteCache;
  const cached = cache?.get(train);
  if (cached) return cached;

  const route = train.route;
  if (!route?.paths) return null;

  /**
   * 功能：提取路径中的首个可运行线路项。
   * 副作用：无。
   * @param {Array<[number, number]> | undefined} path
   * @returns {[number, 0 | 1] | null}
   */
  const getFirstWayItem = (path: RoutePathItem[] | undefined): [WayId, 0 | 1] | null => {
    if (!Array.isArray(path)) return null;
    for (const item of path) {
      const [wayId, direction] = item;
      if (isRunDirection(direction)) return [wayId, direction];
    }
    return null;
  };

  /**
   * 功能：提取路径中的最后一个可运行线路项。
   * 副作用：无。
   * @param {Array<[number, number]> | undefined} path
   * @returns {[number, 0 | 1] | null}
   */
  const getLastWayItem = (path: RoutePathItem[] | undefined): [WayId, 0 | 1] | null => {
    if (!Array.isArray(path)) return null;
    for (let index = path.length - 1; index >= 0; index--) {
      const [wayId, direction] = path[index]!;
      if (isRunDirection(direction)) return [wayId, direction];
    }
    return null;
  };

  const lastStopIndex = train.stops.length - 1;
  const stationAnchors: TrainRoutePositionCache['stationAnchors'] = train.stops.map(
    (_stop, stopIndex): TrainRoutePositionCache['stationAnchors'][number] => {
      if (stopIndex === lastStopIndex) {
        const item = getLastWayItem(route.paths[stopIndex - 1]);
        if (!item) {
          return { way: null, alpha: 0, rev: 0 };
        }
        const [wayId, direction] = item;
        const rev = reverseRunDirection(direction);
        return {
          way: core.rail.waysMap.get(wayId) || null,
          alpha: rev,
          rev,
        };
      }

      const item = getFirstWayItem(route.paths[stopIndex]);
      if (!item) {
        return { way: null, alpha: 0, rev: 0 };
      }
      const [wayId, direction] = item;
      return {
        way: core.rail.waysMap.get(wayId) || null,
        alpha: direction,
        rev: direction,
      };
    }
  );

  const timeline: TrainTimelineInterval[] = [];
  for (let stopIndex = 0; stopIndex <= lastStopIndex; stopIndex++) {
    const stop = train.stops[stopIndex]!;
    const arrive = stop.arrive;
    const leave = stop.leave;
    timeline.push({
      start: arrive - (stopIndex === 0 ? 5 : 0),
      end: leave + (stopIndex === lastStopIndex ? 5 : 0),
      status: 's',
      nextStation: stopIndex,
    });

    if (stopIndex === lastStopIndex) continue;

    const travelStart = leave;
    const travelEnd = train.stops[stopIndex + 1]!.arrive;
    if (travelStart >= travelEnd) continue;

    timeline.push({
      start: travelStart + RUN_INTERVAL_EPSILON,
      end: travelEnd - RUN_INTERVAL_EPSILON,
      status: 'r',
      nextStation: stopIndex + 1,
      travelStart,
      travelEnd,
    });
  }

  const entry: TrainRoutePositionCache = {
    stationAnchors,
    runSegments: [],
    timeline,
    tripStart: timeline[0]?.start ?? train.stops[0]!.arrive - 5,
    tripEnd: timeline[timeline.length - 1]?.end ?? train.stops[lastStopIndex]!.leave + 5,
  };
  cache?.set(train, entry);
  return entry;
}

/** 首次访问一个站间区间时才构建其线路和累计长度。 */
function getTrainRunSegment(
  core: TrainCoreRuntime,
  routeCache: TrainRoutePositionCache,
  runIndex: number,
  path: RoutePathItem[],
): TrainRunSegmentCache {
  const cached = routeCache.runSegments[runIndex];
  if (cached) return cached;

  const segments: TrainRunSegmentEntry[] = [];
  let totalLength = 0;

  path.forEach(([wayId, direction]) => {
    if (!isRunDirection(direction)) return;
    const way = core.rail.waysMap.get(wayId);
    if (!way) return;

    const startLength = totalLength;
    totalLength += way.len;
    segments.push({ way, rev: direction, startLength, endLength: totalLength });
  });

  const entry = { totalLength, segments };
  routeCache.runSegments[runIndex] = entry;
  return entry;
}

/**
 * 功能：在累计长度数组中用二分查找定位目标距离所在的线段。
 * 副作用：无。
 * @param {number[]} cumulativeLengths
 * @param {number} targetDistance
 * @returns {number}
 */
function findSegmentIndexByDistance(cumulativeLengths: number[], targetDistance: number): number {
  if (cumulativeLengths.length < 2) return 0;

  let left = 0;
  let right = cumulativeLengths.length - 2;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (cumulativeLengths[middle + 1]! < targetDistance) {
      left = middle + 1;
    } else {
      right = middle;
    }
  }

  return left;
}

/**
 * 按线路比例插值坐标和朝向，并构造完整的位置记录。
 * 首次投影到线路时可能构建几何缓存。
 */
function projectPositionOnWay(
  core: TrainCoreRuntime,
  mway: MWay,
  alpha: number,
  rev: 0 | 1,
  date: number,
  { status, nextStation }: TrainTimelineInterval,
): TrainPosition | null {
  const geometry = getWayGeometryCache(core, mway);
  if (geometry.flatNodes.length < 2) return null;

  const totalLength = geometry.totalLength;
  if (totalLength <= 0) {
    const [x1, y1] = geometry.flatNodes[0]!;
    const [x2, y2] = geometry.flatNodes[geometry.flatNodes.length - 1]!;
    return {
      x: x1,
      y: y1,
      arg: Math.atan2(y2 - y1, x2 - x1) + (rev ? Math.PI : 0),
      date,
      status,
      nextStation,
    };
  }

  const clampedAlpha = Math.min(Math.max(alpha, 0), 1);
  const targetDistance = clampedAlpha * totalLength;
  const segmentIndex = findSegmentIndexByDistance(geometry.cumulativeLengths, targetDistance);
  const [x1, y1] = geometry.flatNodes[segmentIndex]!;
  const [x2, y2] = geometry.flatNodes[segmentIndex + 1]!;
  const segmentStart = geometry.cumulativeLengths[segmentIndex]!;
  const segmentEnd = geometry.cumulativeLengths[segmentIndex + 1]!;
  const segmentLength = segmentEnd - segmentStart;
  const ratio = segmentLength <= 0 ? 0 : (targetDistance - segmentStart) / segmentLength;

  return {
    x: x1 + (x2 - x1) * ratio,
    y: y1 + (y2 - y1) * ratio,
    arg: Math.atan2(y2 - y1, x2 - x1) + (rev ? Math.PI : 0),
    date,
    status,
    nextStation,
  };
}

/**
 * 功能：把任意点击坐标投影到指定线路几何上，返回最邻近点与相对进度。
 * 副作用：首次访问时可能写入 `core.caches` 中的几何缓存。
 * @param {CoreRuntime} core
 * @param {MWay} mway
 * @param {Coord2D} coordinate
 * @returns {WayPointProjection | null}
 */
function projectCoordinateToWay(
  core: TrainCoreRuntime,
  mway: MWay,
  coordinate: Coord2D
): WayPointProjection | null {
  const geometry = getWayGeometryCache(core, mway);
  if (geometry.flatNodes.length < 2 || !Array.isArray(coordinate) || coordinate.length < 2) {
    return null;
  }

  const [targetX, targetY] = coordinate;
  let bestProjection: WayPointProjection | null = null;

  for (let index = 0; index < geometry.flatNodes.length - 1; index++) {
    const [x1, y1] = geometry.flatNodes[index]!;
    const [x2, y2] = geometry.flatNodes[index + 1]!;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const segmentLengthSquared = dx * dx + dy * dy;
    const ratio = segmentLengthSquared <= 0
      ? 0
      : Math.min(
        Math.max(((targetX - x1) * dx + (targetY - y1) * dy) / segmentLengthSquared, 0),
        1,
      );
    const projectedX = x1 + dx * ratio;
    const projectedY = y1 + dy * ratio;
    const distance = Math.hypot(targetX - projectedX, targetY - projectedY);
    const distanceAlong = geometry.cumulativeLengths[index]! + Math.sqrt(segmentLengthSquared) * ratio;
    const alpha = geometry.totalLength <= 0 ? 0 : distanceAlong / geometry.totalLength;

    if (bestProjection && bestProjection.distance <= distance) continue;
    bestProjection = {
      x: projectedX,
      y: projectedY,
      alpha: Math.min(Math.max(alpha, 0), 1),
      distance,
    };
  }

  return bestProjection;
}

/** 以折线端点的朝向匹配并行轨道，反向存储的轨道需要翻转换算后的车次方向。 */
function isNeighbourReversed(reference: readonly Coord2D[], neighbour: readonly Coord2D[]): boolean {
  const start = reference[0];
  const end = reference.at(-1);
  const otherStart = neighbour[0];
  const otherEnd = neighbour.at(-1);
  if (!start || !end || !otherStart || !otherEnd) return false;
  return (end[0] - start[0]) * (otherEnd[0] - otherStart[0])
    + (end[1] - start[1]) * (otherEnd[1] - otherStart[1]) < 0;
}

/** 查询所选路段的车次，可在同一轮遍历中统计并行轨道；按点击点在各轨道上的投影推算时刻。 */
export function queryTrainsByWayPoint(
  core: TrainCoreRuntime,
  wayId: WayId,
  coordinate: Coord2D | null | undefined,
  includeNeighbours = false,
): WayPointQueryResult {
  const targetWay = core.rail?.waysMap?.get(wayId);
  if (!targetWay) {
    return {
      pointProjection: null,
      trains: [],
    };
  }

  const pointProjection = Array.isArray(coordinate) && coordinate.length >= 2
    ? projectCoordinateToWay(core, targetWay, coordinate)
    : null;
  const neighbours = new Map<MWay, { projection: WayPointProjection | null; reversed: boolean }>();
  if (includeNeighbours && targetWay.neighbour?.length) {
    const referenceNodes = getWayGeometryCache(core, targetWay).flatNodes;
    for (const id of targetWay.neighbour) {
      const neighbour = core.rail.waysMap.get(id);
      if (!neighbour || neighbour === targetWay || neighbours.has(neighbour)) continue;
      neighbours.set(neighbour, {
        projection: pointProjection ? projectCoordinateToWay(core, neighbour, [pointProjection.x, pointProjection.y]) : null,
        reversed: isNeighbourReversed(referenceNodes, getWayGeometryCache(core, neighbour).flatNodes),
      });
    }
  }
  const trains: WayTrainQueryResultItem[] = [];
  const trainsWithNeighbours: WayTrainQueryResultItem[] | undefined = neighbours.size ? [] : undefined;

  for (const [trainId, train] of core.trains?.trainsMap || []) {
    const stops = train.stops || [];
    if (stops.length === 0) continue;

    const paths = train.route?.paths || [];
    const routeCache = train.route ? getTrainRouteCache(core, train) : null;
    if (!routeCache) continue;
    let selectedPasses: WayTrainPasses | undefined;
    let neighbourPasses: WayTrainPasses | undefined;

    for (const [runIndex, path] of paths.entries()) {
      const travelStart = Number(stops[runIndex]?.leave);
      const travelEnd = Number(stops[runIndex + 1]?.arrive);
      if (!isTrainLegActiveOnDate(train, travelStart, travelEnd)) continue;
      const runSegment = getTrainRunSegment(core, routeCache, runIndex, path);

      for (const segment of runSegment.segments) {
        const isSelected = segment.way === targetWay;
        const neighbour = isSelected || neighbours.size === 0 ? undefined : neighbours.get(segment.way);
        if (!isSelected && !neighbour) continue;

        const direction = neighbour?.reversed ? reverseRunDirection(segment.rev) : segment.rev;
        const projection = isSelected ? pointProjection : neighbour?.projection;
        let computedPassTime: number | null = null;
        if (projection && runSegment.totalLength > 0
          && Number.isFinite(travelStart) && Number.isFinite(travelEnd) && travelStart < travelEnd) {
          const segmentLength = segment.endLength - segment.startLength;
          const alphaAlongDirection = segment.rev ? 1 - projection.alpha : projection.alpha;
          const targetLength = segment.startLength + segmentLength * Math.min(Math.max(alphaAlongDirection, 0), 1);
          const ratio = Math.min(Math.max(targetLength / runSegment.totalLength, 0), 1);
          computedPassTime = Math.round(travelStart + (travelEnd - travelStart) * ratio);
          if (!isTrainDayOffsetActive(train, Math.floor(computedPassTime / MINUTES_PER_DAY))) {
            continue;
          }
        }

        const passes = isSelected
          ? (selectedPasses ??= { directions: new Set(), passTime: null, passDirection: null })
          : (neighbourPasses ??= { directions: new Set(), passTime: null, passDirection: null });
        passes.directions.add(direction);

        if (computedPassTime === null) continue;
        if (passes.passTime !== null && passes.passTime <= computedPassTime) continue;
        passes.passTime = computedPassTime;
        passes.passDirection = direction;
      }
    }

    if (!selectedPasses && !neighbourPasses) continue;
    const trainInfo = {
      trainId,
      name: getTrainDisplayName(train.name, train.numberFull),
      type: String(train.type || ''),
      from: stops[0]?.station || '',
      to: stops[stops.length - 1]?.station || '',
    };
    const selectedTrain = selectedPasses && {
      ...trainInfo,
      directions: [...selectedPasses.directions].sort((left, right) => left - right),
      passTime: selectedPasses.passTime,
      passDirection: selectedPasses.passDirection,
    };
    if (selectedTrain) trains.push(selectedTrain);
    if (neighbourPasses) {
      const directions = new Set([...(selectedPasses?.directions ?? []), ...neighbourPasses.directions]);
      const preferred = selectedPasses?.passTime != null ? selectedPasses : neighbourPasses;
      trainsWithNeighbours?.push({
        ...trainInfo,
        directions: [...directions].sort((left, right) => left - right),
        passTime: preferred.passTime,
        passDirection: preferred.passDirection,
      });
    } else if (selectedTrain) {
      trainsWithNeighbours?.push(selectedTrain);
    }
  }

  const compareTrains = (left: WayTrainQueryResultItem, right: WayTrainQueryResultItem): number => {
    const leftHasPassTime = Number.isFinite(left.passTime);
    const rightHasPassTime = Number.isFinite(right.passTime);

    if (leftHasPassTime && rightHasPassTime) {
      const leftTimeOfDay = Number(left.passTime) % MINUTES_PER_DAY;
      const rightTimeOfDay = Number(right.passTime) % MINUTES_PER_DAY;
      if (leftTimeOfDay !== rightTimeOfDay) {
        return leftTimeOfDay - rightTimeOfDay;
      }
    }
    if (leftHasPassTime !== rightHasPassTime) {
      return leftHasPassTime ? -1 : 1;
    }
    return left.name.localeCompare(right.name, 'zh-Hans-CN', { numeric: true });
  };
  trains.sort(compareTrains);
  trainsWithNeighbours?.sort(compareTrains);

  return {
    pointProjection,
    trains,
    ...(trainsWithNeighbours ? { trainsWithNeighbours } : {}),
  };
}

/**
 * 功能：在列车时间轴中二分定位当前所处区间。
 * 副作用：无。
 * @param {TrainTimelineInterval[]} timeline
 * @param {number} currentTime
 * @returns {TrainTimelineInterval | null}
 */
function findActiveTimelineInterval(
  timeline: TrainTimelineInterval[],
  currentTime: number
): TrainTimelineInterval | null {
  if (!Array.isArray(timeline) || timeline.length === 0) return null;

  let left = 0;
  let right = timeline.length - 1;
  let candidateIndex = -1;

  while (left <= right) {
    const middle = Math.floor((left + right) / 2);
    if (timeline[middle]!.start <= currentTime) {
      candidateIndex = middle;
      left = middle + 1;
    } else {
      right = middle - 1;
    }
  }

  if (candidateIndex < 0) return null;
  const interval = timeline[candidateIndex];
  if (!interval) return null;
  return currentTime <= interval.end ? interval : null;
}

/**
 * 功能：按给定时刻计算列车位置。
 * 副作用：当前时刻处于行程内时，首次访问可能写入路径和几何缓存。
 * 边界：非有限时刻或无效行程时间返回空列表；多日时刻表按 `serviceDayOffsets` 仅计算当日实际生效班次，旧单日时刻表按 24 小时循环归一化。
 * @param {CoreRuntime} core
 * @param {string} trainReference
 * @param {number} currentTime
 * @returns {readonly TrainPosition[]}
 */
export function getTrainPositions(
  core: TrainCoreRuntime,
  trainReference: string,
  currentTime: number
): readonly TrainPosition[] {
  if (!Number.isFinite(currentTime)) return EMPTY_TRAIN_POSITIONS;
  const train = getTrainByReference(core, trainReference);
  if (!train?.route || !Array.isArray(train.stops) || train.stops.length === 0) return EMPTY_TRAIN_POSITIONS;

  const cachedRoute = core.caches?.trainRouteCache?.get(train);
  const tripStart = cachedRoute?.tripStart ?? train.stops[0]!.arrive - 5;
  const tripEnd = cachedRoute?.tripEnd ?? train.stops[train.stops.length - 1]!.leave + 5;
  if (!Number.isFinite(tripStart) || !Number.isFinite(tripEnd)) return EMPTY_TRAIN_POSITIONS;

  const activeOffsets = train.serviceDayOffsets;
  let candidateTimes: number[] | null = null;
  if (activeOffsets) {
    if (activeOffsets.length === 0) return EMPTY_TRAIN_POSITIONS;
    const timeOfDay = (currentTime % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    for (const dayOffset of activeOffsets) {
      const absoluteTime = timeOfDay + dayOffset * MINUTES_PER_DAY;
      if (absoluteTime < tripStart || absoluteTime > tripEnd) continue;
      if (!candidateTimes) candidateTimes = [];
      candidateTimes.push(absoluteTime);
    }
    if (!candidateTimes) return EMPTY_TRAIN_POSITIONS;
  } else {
    if (currentTime < tripStart || currentTime >= tripStart + MINUTES_PER_DAY) {
      // 先缩小极大时刻再减去行程起点，避免浮点数精度吞掉起点偏移。
      const timeOfDay = (currentTime % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
      const offset = (timeOfDay - tripStart % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
      currentTime = tripStart + offset;
    }
    // 先用时刻表筛掉当前不运行的车次，避免首帧为全部路径创建缓存。
    if (currentTime > tripEnd) return EMPTY_TRAIN_POSITIONS;
  }

  const routeCache = cachedRoute || getTrainRouteCache(core, train);
  if (!routeCache) return EMPTY_TRAIN_POSITIONS;
  const positions: TrainPosition[] = [];
  if (!candidateTimes) {
    candidateTimes = [];
    for (let absoluteTime = currentTime; absoluteTime <= routeCache.tripEnd; absoluteTime += MINUTES_PER_DAY) {
      candidateTimes.push(absoluteTime);
    }
  }

  for (const absoluteTime of candidateTimes) {
    const interval = findActiveTimelineInterval(routeCache.timeline, absoluteTime);
    if (!interval) continue;

    const date = Math.floor(absoluteTime / MINUTES_PER_DAY);
    let position: TrainPosition | null;
    if (interval.status === 's') {
      const anchor = routeCache.stationAnchors[interval.nextStation];
      if (!anchor?.way) continue;
      position = projectPositionOnWay(core, anchor.way, anchor.alpha, anchor.rev, date, interval);
    } else {
      const runIndex = interval.nextStation - 1;
      const path = train.route.paths[runIndex];
      if (!path) continue;
      const runSegment = getTrainRunSegment(core, routeCache, runIndex, path);
      if (runSegment.totalLength <= 0 || runSegment.segments.length === 0) continue;
      if (typeof interval.travelStart !== 'number' || typeof interval.travelEnd !== 'number') continue;

      let s = (absoluteTime - interval.travelStart)
        / (interval.travelEnd - interval.travelStart)
        * runSegment.totalLength;
      let currentSegment: TrainRunSegmentEntry | null = null;

      for (const segment of runSegment.segments) {
        if (s > segment.endLength) continue;
        currentSegment = segment;
        break;
      }

      if (!currentSegment) {
        const lastSegment = runSegment.segments[runSegment.segments.length - 1];
        if (!lastSegment) continue;
        currentSegment = lastSegment;
        s = currentSegment.rev ? currentSegment.startLength : currentSegment.endLength;
      }

      const segmentLength = currentSegment.endLength - currentSegment.startLength;
      const distanceOnSegment = Math.min(
        Math.max(s - currentSegment.startLength, 0),
        segmentLength,
      );
      let alpha = segmentLength <= 0 ? 0 : distanceOnSegment / segmentLength;
      if (currentSegment.rev) alpha = 1 - alpha;
      position = projectPositionOnWay(core, currentSegment.way, alpha, currentSegment.rev, date, interval);
    }
    if (position) positions.push(position);
  }

  return positions.length > 0 ? positions : EMPTY_TRAIN_POSITIONS;
}
