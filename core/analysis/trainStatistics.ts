import { getTrainDisplayName } from '../rules/trainIdentity.ts';
/** 全部车次的分类、停站车次数量和数值排行；不加载数据或格式化展示文字。 */
import type { TrainRecord } from '../contracts.ts';
import { calculateTrainScheduleStats } from './trainScheduleStats.ts';

export type TrainStatisticMetric = 'stopCount' | 'reversalCount' | 'durationMinutes'
  | 'distanceKm' | 'averageSpeedKmh' | 'segmentSpeedKmh';

export interface TrainStatisticEntry {
  trainId: string;
  trainName: string;
  fromStationId: string;
  fromStation: string;
  toStationId: string;
  toStation: string;
  /** 区间速度使用从 0 开始的区间下标；整趟车次为 null。 */
  segmentIndex: number | null;
  value: number;
}

export interface TrainStatisticRanking {
  highest: TrainStatisticEntry[];
  lowest: TrainStatisticEntry[];
}

export interface TrainStatisticsGroup {
  highSpeed: 0 | 1;
  /** 有线路且至少两个停站的车次数。 */
  trainCount: number;
  /** 本组全部车次停靠的车站，按车次数降序；包含无线路车次。 */
  stations: StationTrainCount[];
  rankings: Record<TrainStatisticMetric, TrainStatisticRanking>;
}

export interface TrainNetworkStatistics {
  network: string;
  trainCount: number;
  prefixes: Array<{ code: string; count: number }>;
  levels: Array<{ code: string; count: number }>;
}

export interface StationTrainCount {
  stationId: string;
  stationName: string;
  /** 同一车次重复停靠同一站只计一次；同名异站使用唯一 ID 区分。 */
  trainCount: number;
}

export interface TrainStatistics {
  trainCount: number;
  routedTrainCount: number;
  stationCount: number;
  networks: TrainNetworkStatistics[];
  stations: StationTrainCount[];
  /** 停靠车次最少的车站，升序排列，与 stations 使用相同条数上限。 */
  leastServedStations: StationTrainCount[];
  groups: TrainStatisticsGroup[];
}

export interface TrainStatisticsOptions {
  /** 每个车次/区间排行的条数，默认 5。 */
  rankingLimit?: number;
  /** 车站排行条数，默认 40。 */
  stationLimit?: number;
}

function createGroup(highSpeed: 0 | 1): TrainStatisticsGroup {
  return { highSpeed, trainCount: 0, stations: [], rankings: {
    stopCount: { highest: [], lowest: [] },
    reversalCount: { highest: [], lowest: [] },
    durationMinutes: { highest: [], lowest: [] },
    distanceKm: { highest: [], lowest: [] },
    averageSpeedKmh: { highest: [], lowest: [] },
    segmentSpeedKmh: { highest: [], lowest: [] },
  } };
}

function compareCode(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareRank(left: TrainStatisticEntry, right: TrainStatisticEntry, descending: boolean): number {
  return (descending ? right.value - left.value : left.value - right.value)
    || compareCode(left.trainId, right.trainId) || (left.segmentIndex ?? -1) - (right.segmentIndex ?? -1);
}

/** 只保留所需的前 N 项；列表已满时先比较末项，避免为每个区间扫描整张排行。 */
function insertRank(list: TrainStatisticEntry[], entry: TrainStatisticEntry, limit: number, descending: boolean): void {
  if (limit === 0 || (list.length >= limit && compareRank(entry, list[list.length - 1]!, descending) >= 0)) return;
  const index = list.findIndex(item => compareRank(entry, item, descending) < 0);
  if (index < 0 && list.length >= limit) return;
  list.splice(index < 0 ? list.length : index, 0, { ...entry });
  if (list.length > limit) list.pop();
}

function addRanking(group: TrainStatisticsGroup, metric: TrainStatisticMetric, entry: TrainStatisticEntry, limit: number): void {
  if (!Number.isFinite(entry.value)) return;
  const ranking = group.rankings[metric];
  insertRank(ranking.highest, entry, limit, true);
  insertRank(ranking.lowest, entry, limit, false);
}

function increase(counts: Map<string, number>, code: string | undefined): void {
  if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
}

function countStation(counts: Map<string, StationTrainCount>, stationId: string, stationName: string): void {
  const station = counts.get(stationId);
  if (station) station.trainCount++;
  else counts.set(stationId, { stationId, stationName, trainCount: 1 });
}

function mostServedStations(counts: Map<string, StationTrainCount>, limit: number): StationTrainCount[] {
  return [...counts.values()].sort((left, right) => right.trainCount - left.trainCount
    || compareCode(left.stationId, right.stationId)).slice(0, limit);
}

function countEntries(counts: Map<string, number>): Array<{ code: string; count: number }> {
  return [...counts].sort(([left], [right]) => compareCode(left, right)).map(([code, count]) => ({ code, count }));
}

/**
 * 输入为规范化车次，每个唯一车次提供一次。分类与车站统计包含全部输入车次；
 * 数值排行仅包含有线路且至少两个停站的车次，非正时长不进入速度排行。
 * highSpeed 为 1 的车次单独分组，其他车次归为 0；换向沿用路径中非末项的 kind 3 标记。
 * 时间为已展开跨日的分钟，距离为 km；不修改、冻结或持有输入，不构建寻路图。
 */
export function analyzeTrainStatistics(trains: Iterable<TrainRecord>, options: TrainStatisticsOptions = {}): TrainStatistics {
  const rankingLimit = options.rankingLimit ?? 5;
  const stationLimit = options.stationLimit ?? 40;
  if (![rankingLimit, stationLimit].every(limit => Number.isSafeInteger(limit) && limit >= 0)) {
    throw new RangeError('Statistics limits must be non-negative safe integers');
  }
  const groups = [createGroup(0), createGroup(1)];
  const networks = new Map<string, { trainCount: number; prefixes: Map<string, number>; levels: Map<string, number> }>();
  const stations = new Map<string, StationTrainCount>();
  const groupStations = [new Map<string, StationTrainCount>(), new Map<string, StationTrainCount>()];
  let trainCount = 0;
  let routedTrainCount = 0;

  for (const train of trains) {
    trainCount++;
    let network = networks.get(train.network);
    if (!network) {
      network = { trainCount: 0, prefixes: new Map(), levels: new Map() };
      networks.set(train.network, network);
    }
    network.trainCount++;
    increase(network.prefixes, train.prefix);
    increase(network.levels, train.level);
    const groupIndex = train.highSpeed === 1 ? 1 : 0;
    const visited = new Set<string>();
    const activeOffsets = train.serviceDayOffsets;
    for (const stop of train.stops) {
      if (activeOffsets) {
        const arriveDay = Math.floor(stop.arrive / 1440);
        const leaveDay = Math.floor(stop.leave / 1440);
        if (!activeOffsets.includes(arriveDay) && !activeOffsets.includes(leaveDay)) continue;
      }
      if (visited.has(stop.stationId)) continue;
      visited.add(stop.stationId);
      countStation(stations, stop.stationId, stop.station);
      countStation(groupStations[groupIndex]!, stop.stationId, stop.station);
    }

    const { stops, route } = train;
    if (!route || stops.length < 2) continue;
    routedTrainCount++;
    const group = groups[groupIndex]!;
    group.trainCount++;
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;
    const entry: TrainStatisticEntry = {
      trainId: train.id, trainName: getTrainDisplayName(train.name, train.numberFull),
      fromStationId: first.stationId, fromStation: first.station,
      toStationId: last.stationId, toStation: last.station,
      segmentIndex: null, value: 0,
    };
    const schedule = calculateTrainScheduleStats(stops, route.dists);
    let reversals = 0;
    for (const path of route.paths) {
      for (let index = 0; index < path.length - 1; index++) {
        if (path[index]![1] === 3) reversals++;
      }
    }
    addRanking(group, 'stopCount', { ...entry, value: stops.length }, rankingLimit);
    addRanking(group, 'reversalCount', { ...entry, value: reversals }, rankingLimit);
    addRanking(group, 'durationMinutes', { ...entry, value: schedule.totalMinutes }, rankingLimit);
    addRanking(group, 'distanceKm', { ...entry, value: schedule.totalDistanceKm }, rankingLimit);
    if (schedule.totalMinutes > 0) {
      addRanking(group, 'averageSpeedKmh', { ...entry, value: schedule.totalDistanceKm / (schedule.totalMinutes / 60) }, rankingLimit);
    }
    schedule.segments.forEach((segment, index) => {
      if (segment.averageSpeedKmh === null) return;
      addRanking(group, 'segmentSpeedKmh', {
        ...entry, fromStationId: stops[index]!.stationId, fromStation: stops[index]!.station,
        toStationId: stops[index + 1]!.stationId, toStation: stops[index + 1]!.station,
        segmentIndex: index, value: segment.averageSpeedKmh,
      }, rankingLimit);
    });
  }

  const stationCounts = [...stations.values()];
  groups.forEach((group, index) => { group.stations = mostServedStations(groupStations[index]!, stationLimit); });
  return {
    trainCount, routedTrainCount, stationCount: stations.size,
    networks: [...networks].sort(([left], [right]) => compareCode(left, right)).map(([network, counts]) => ({
      network, trainCount: counts.trainCount, prefixes: countEntries(counts.prefixes), levels: countEntries(counts.levels),
    })),
    stations: mostServedStations(stations, stationLimit),
    leastServedStations: stationCounts.sort((left, right) => left.trainCount - right.trainCount
      || compareCode(left.stationId, right.stationId)).slice(0, stationLimit).map(station => ({ ...station })),
    groups,
  };
}
