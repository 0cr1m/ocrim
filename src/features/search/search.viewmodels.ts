import { getTrainDisplayName } from '../../../core/rules.ts';
import { diffIsoDays } from '../../../core/codecs.ts';
/**
 * Search 视图模型纯函数
 * 说明：
 * - 领域规则与计算分别通过 Core rules、analysis 入口调用；本文件组装表格、筛选项和格式化结果，不直接访问组件状态。
 */
import type {
  MWay, ShortestPathResult, StationRecord, TrainFilterMap, TrainRecord, TrainStop,
} from '../../../core/index.ts';

import { analyzeStationTrainMovements, calculateTrainScheduleStats } from '../../../core/analysis.ts';
import { getTrainServiceFilterKeys, matchesTrainServiceFilter } from '../../../core/rules.ts';

import type {
  InfoRoutePayload,
  InfoTablePayload,
  InfoTrainChoicesPayload,
  InfoTrainPayload,
  TrainAlternateScheduleItem,
  TrainChoiceItem,
  TrainQueryDateItem,
} from '../../presentation/infoTypes.ts';

import type { RouteDisplayModes } from '../../presentation/routeTypes.ts';

import type {
  StationDirectionFilterGroup, StationDirectionFilterKey, StationDirectionFilterOption, StationDirectionKey, StationFilterGroup, StationQueryGroupInfo,
  StationQueryStationInfo, StationTableRow, StationTableSortField,
} from '../../presentation/stationTypes.ts';
import { getSegmentDurationMinutes } from '../../shared/formatters.ts';

type SortDir = 'asc' | 'desc';
type TrainScheduleStopWithStats = Omit<TrainStop, 'arrive' | 'leave' | 'segtime' | 'segspeed'> & {
  arrive: number | string;
  leave: number | string;
  segdist?: string;
  segtime?: number | string;
  segspeed?: number | string;
};

interface StationTableQueryMeta {
  name?: string;
  stationInfoById?: Record<string, StationQueryStationInfo>;
  stationQueryGroups?: StationQueryGroupInfo[];
}

interface TrainInfoPayloadParams {
  train: TrainRecord;
  routeResult: ShortestPathResult;
  routeModes: RouteDisplayModes;
  trainTypeLabel: string;
  activeDate?: string;
  availableDates?: readonly string[];
  otherTimetables?: TrainAlternateScheduleItem[];
  formatDuration: (minutes: number) => string;
  formatDurationCompact: (minutes: number) => string;
}

function formatDateSpanLabel(start: string, end: string): string {
  if (start === end) return start;
  return start.slice(0, 4) === end.slice(0, 4)
    ? `${start} ~ ${end.slice(5)}`
    : `${start} ~ ${end}`;
}

/**
 * 功能：将升序开行日期数组合并为连续日期区间文案数组。
 * 副作用：无。
 */
export function compressOperatingDateRanges(dates: readonly string[]): string[] {
  if (!dates.length) return [];
  const ranges: string[] = [];
  let rangeStart = dates[0]!;
  let previous = dates[0]!;
  for (let index = 1; index < dates.length; index += 1) {
    const current = dates[index]!;
    if (diffIsoDays(current, previous) === 1) {
      previous = current;
      continue;
    }
    ranges.push(formatDateSpanLabel(rangeStart, previous));
    rangeStart = current;
    previous = current;
  }
  ranges.push(formatDateSpanLabel(rangeStart, previous));
  return ranges;
}

/**
 * 功能：生成车次全部开行日期的紧凑摘要文案（识别每日开行及多段区间）。
 * 副作用：无。
 */
export function formatOperatingDateSummary(
  operatingDates?: readonly string[],
  availableDates?: readonly string[],
): string {
  if (!operatingDates?.length) return '';
  const ranges = compressOperatingDateRanges(operatingDates);
  const total = operatingDates.length;
  const isDaily = Boolean(
    availableDates && availableDates.length > 1 && total === availableDates.length
      && operatingDates[0] === availableDates[0]
      && operatingDates[total - 1] === availableDates[availableDates.length - 1],
  );
  if (isDaily && ranges.length === 1) {
    return `${ranges[0]!}（共 ${total} 天，每日开行）`;
  }
  if (ranges.length <= 3) {
    return `${ranges.join('、')}（共 ${total} 天）`;
  }
  return `${ranges.slice(0, 3).join('、')} 等（共 ${total} 天）`;
}

/**
 * 功能：构建列车在当前查询日期对应的始发日期列表（按时间先后升序，可能包含多个日期）。
 * 副作用：无。
 */
export function buildTrainQueryDateItems(
  train: Pick<TrainRecord, 'serviceDayOffsets' | 'serviceOriginDates'>,
): TrainQueryDateItem[] {
  const offsets = train.serviceDayOffsets;
  const originDates = train.serviceOriginDates;
  if (!offsets?.length || !originDates?.length) return [];
  const items: TrainQueryDateItem[] = [];
  const count = Math.min(offsets.length, originDates.length);
  for (let index = 0; index < count; index += 1) {
    const dayOffset = offsets[index]!;
    const originDate = originDates[index]!;
    items.push({
      originDate,
      dayOffset,
      label: dayOffset === 0 ? '当日始发' : '跨日在途',
    });
  }
  items.sort((left, right) => left.originDate.localeCompare(right.originDate));
  return items;
}

/**
 * 功能：为跨日延续车次或同日多套不同时刻表车次生成始发日摘要文案。
 * 副作用：无。
 */
export function formatTrainServiceSummary(
  train: Pick<TrainRecord, 'id' | 'canonicalId' | 'serviceDayOffsets' | 'serviceOriginDates'>,
  activeDate?: string,
  alwaysIncludeOrigin = false,
): string {
  const originDates = train.serviceOriginDates;
  const offsets = train.serviceDayOffsets;
  if (!originDates?.length || !offsets?.length) return '';
  const chronological = [...originDates].sort();
  const departsToday = offsets.includes(0);
  const isDisambiguated = Boolean(train.canonicalId && train.id !== train.canonicalId);
  if (!departsToday) {
    const originText = chronological.join('、');
    return activeDate ? `${originText} 始发（${activeDate} 在途/终到）` : `${originText} 始发（当日在途/终到）`;
  }
  if (isDisambiguated || alwaysIncludeOrigin) {
    return `${chronological.join('、')} 始发`;
  }
  return '';
}

/**
 * 功能：构建同车次多套不同时刻表的选择卡片载荷。
 * 副作用：无。
 */
export function buildTrainChoicesInfoPayload(params: {
  query: string;
  activeDate?: string;
  choices: TrainChoiceItem[];
}): InfoTrainChoicesPayload {
  return {
    mode: 'train-choices',
    query: params.query,
    ...(params.activeDate ? { activeDate: params.activeDate } : {}),
    choices: params.choices,
  };
}

const STATION_DIRECTION_FILTER_ORDER: StationDirectionKey[] = [
  'north',
  'north-east',
  'east',
  'south-east',
  'south',
  'south-west',
  'west',
  'north-west',
  'reversing',
  'unknown',
];
const STATION_DIRECTION_LABELS: Record<StationDirectionKey, string> = {
  east: '→',
  'north-east': '↗',
  north: '↑',
  'north-west': '↖',
  west: '←',
  'south-west': '↙',
  south: '↓',
  'south-east': '↘',
  reversing: '换向',
  unknown: '?',
};

/**
 * 功能：扫描当前车站查询结果，按原筛选字典顺序提取出现的前缀与等级类型。
 * 副作用：无。
 * 边界：无查询结果时返回空字典；保留原筛选项引用，供按钮直接更新激活状态。
 * @param {Record<string, StationTableRow> | undefined} trainTable
 * @param {TrainFilterMap} filterMap
 * @returns {{ prefix: TrainFilterMap, level: TrainFilterMap }}
 */
export function buildStationTrainTypeFilters(
  trainTable: Record<string, StationTableRow> | undefined,
  filterMap: TrainFilterMap,
): { prefix: TrainFilterMap; level: TrainFilterMap } {
  if (!trainTable) return { prefix: {}, level: {} };
  const prefixKeys = new Set<string>();
  const levelKeys = new Set<string>();
  for (const { train } of Object.values(trainTable)) {
    if (train.prefix !== undefined && getTrainServiceFilterKeys({ ...train, filterKeys: [...(train.filterKeys || [])] }).includes(train.prefix)) {
      prefixKeys.add(train.prefix);
    }
    if (train.level !== undefined) levelKeys.add(train.level);
  }
  const filterEntries = Object.entries(filterMap);
  return {
    prefix: Object.fromEntries(filterEntries.filter(([key]) => prefixKeys.has(key))),
    level: Object.fromEntries(filterEntries.filter(([key]) => levelKeys.has(key))),
  };
}

/**
 * 功能：计算下一次表格排序状态（同列切换升降序，异列重置为升序）。
 * 副作用：无。
 * @param {StationTableSortField | undefined} currentSortBy
 * @param {'asc' | 'desc' | undefined} currentSortDir
 * @param {StationTableSortField} nextField
 * @returns {{ sortBy: StationTableSortField, sortDir: SortDir }}
 */
export function buildNextSortState(
  currentSortBy: StationTableSortField | undefined,
  currentSortDir: SortDir | undefined,
  nextField: StationTableSortField
): { sortBy: StationTableSortField; sortDir: SortDir } {
  if (currentSortBy === nextField) {
    return {
      sortBy: nextField,
      sortDir: currentSortDir === 'asc' ? 'desc' : 'asc',
    };
  }
  return {
    sortBy: nextField,
    sortDir: 'asc',
  };
}

/**
 * 功能：按筛选条件过滤并排序车站查询表格行。
 * 副作用：无。
 * @param {Record<string, StationTableRow> | undefined} trainTable
 * @param {TrainFilterMap} filterMap
 * @param {StationTableSortField} [sortBy='leave']
 * @param {SortDir} [sortDir='asc']
 * @returns {StationTableRow[]}
 */
export function sortTrainTableRows(
  trainTable: Record<string, StationTableRow> | undefined,
  filterMap: TrainFilterMap,
  sortBy: StationTableSortField = 'leave',
  sortDir: SortDir = 'asc'
): StationTableRow[] {
  const rows = Object.values(trainTable || {}).filter((item) =>
    matchesTrainServiceFilter({ ...item.train, filterKeys: [...(item.train.filterKeys || [])] }, filterMap)
  );

  const direction = sortDir === 'asc' ? 1 : -1;
  return rows.sort((a, b) => {
    if (sortBy === 'duration') {
      const aDuration = getSegmentDurationMinutes(a.leave, a.arrive);
      const bDuration = getSegmentDurationMinutes(b.leave, b.arrive);
      if (aDuration === null) return bDuration === null ? 0 : 1;
      if (bDuration === null) return -1;
      return direction * (aDuration - bDuration);
    }
    const aVal = a[sortBy] % (24 * 60);
    const bVal = b[sortBy] % (24 * 60);
    return direction * (aVal - bVal);
  });
}

/** 把领域方向结果附到表格行；不修改查询快照。 */
export function annotateStationTrainDirections(
  rows: readonly StationTableRow[],
  waysMap: ReadonlyMap<number, MWay>,
): StationTableRow[] {
  const movements = analyzeStationTrainMovements(rows, waysMap);
  return rows.map((row, index) => ({
    ...row,
    stationDirectionKey: movements[index]!.direction.key,
    stationDirectionAngle: movements[index]!.direction.angle,
    stationArrivalDirectionKey: movements[index]!.arrival?.key ?? null,
    stationDepartureDirectionKey: movements[index]!.departure?.key ?? null,
  }));
}

/**
 * 功能：将一次停站归入当前方向组；始发没有进站方向，终到没有出站方向。
 * 边界：综合模式使用实际运行方向；始发取出站方向，终到取进站方向。
 */
export function getStationDirectionFilterKey(
  row: StationTableRow,
  group: StationDirectionFilterGroup,
): StationDirectionFilterKey | undefined {
  if (group === 'arrival') return row.stationArrivalDirectionKey === null
    ? 'origin' : row.stationArrivalDirectionKey ?? 'unknown';
  if (group === 'departure') return row.stationDepartureDirectionKey === null
    ? 'terminal' : row.stationDepartureDirectionKey ?? 'unknown';
  return row.stationDirectionKey;
}

/**
 * 功能：按固定视觉顺序生成单站列车方向筛选按钮。
 * 输入：已经附带八方向键的站点查询行。
 * 输出：综合模式包含方向与换向；进站/出站组分别补充始发/终到，每行只计入一个分类。
 * 副作用：无。
 */
export function buildStationDirectionFilters(
  rows: readonly StationTableRow[],
  group: StationDirectionFilterGroup = 'combined',
): StationDirectionFilterOption[] {
  const counts = new Map<StationDirectionFilterKey, number>();
  const increment = (key: StationDirectionFilterKey): void => {
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  (rows || []).forEach((row) => {
    const key = getStationDirectionFilterKey(row, group);
    if (key) increment(key);
  });
  const order: StationDirectionFilterKey[] = [...STATION_DIRECTION_FILTER_ORDER];
  const specialKeys: StationDirectionFilterKey[] = group === 'combined'
    ? ['reversing'] : [group === 'arrival' ? 'origin' : 'terminal'];
  order.push(...specialKeys.filter((key) => !order.includes(key)));
  return order.flatMap((key) => {
    const count = counts.get(key) || 0;
    const label = key === 'origin' ? '始发' : key === 'terminal' ? '终到' : STATION_DIRECTION_LABELS[key];
    return count > 0 || specialKeys.includes(key) ? [{ key, label, active: true, count }] : [];
  });
}

/**
 * 功能：读取一条站点查询结果在每个查询分组中实际命中的站名集合。
 * 副作用：无。
 * @param {StationTableRow | null | undefined} row
 * @returns {string[][]}
 */
export function getMatchedStationGroups(row: StationTableRow | null | undefined): string[][] {
  if (Array.isArray(row?.matchedStationIdGroups) && row.matchedStationIdGroups.length > 0) {
    return row.matchedStationIdGroups.map((group) => Array.isArray(group) ? group.filter(Boolean) : []);
  }

  if (Array.isArray(row?.matchedStationIds) && row.matchedStationIds.length > 0) {
    return row.matchedStationIds.filter(Boolean).map((stationId) => [stationId]);
  }

  return [];
}

/**
 * 功能：统计当前查询结果中每个查询分组对应站点的命中列车数量。
 * 副作用：无。
 * @param {StationQueryGroupInfo[]} stationQueryGroups
 * @param {Record<string, StationTableRow>} trainTable
 * @returns {Array<Record<string, number>>}
 */
function buildStationCountMaps(
  stationQueryGroups: StationQueryGroupInfo[],
  trainTable: Record<string, StationTableRow>
): Array<Record<string, number>> {
  const countMaps = (stationQueryGroups || []).map((): Record<string, number> => ({}));
  Object.values(trainTable || {}).forEach((row) => {
    getMatchedStationGroups(row).forEach((stationNames, index) => {
      if (!countMaps[index] || !stationNames?.length) return;
      stationNames.forEach((stationName) => {
        const countMap = countMaps[index]!;
        countMap[stationName] = (countMap[stationName] || 0) + 1;
      });
    });
  });
  return countMaps;
}

/**
 * 功能：根据查询分组构建站点筛选按钮组，并按命中列车数量降序排列。
 * 副作用：无。
 * @param {StationQueryGroupInfo[]} stationQueryGroups
 * @param {Record<string, StationTableRow>} trainTable
 * @returns {StationFilterGroup[] | undefined}
 */
function buildStationFilterGroups(
  stationQueryGroups: StationQueryGroupInfo[],
  trainTable: Record<string, StationTableRow>,
  stationInfoById: Record<string, StationQueryStationInfo>,
): StationFilterGroup[] | undefined {
  const groups = stationQueryGroups || [];
  if (!groups.length) return undefined;

  const countMaps = buildStationCountMaps(groups, trainTable);
  const filterGroups = groups.map((group, index) => ({
    label: group.label,
    options: [...(group.matchedStationIds || [])]
      .filter((id) => (countMaps[index]?.[id] || 0) > 0)
      .sort((left, right) => {
        const countDiff = (countMaps[index]?.[right] || 0) - (countMaps[index]?.[left] || 0);
        if (countDiff !== 0) return countDiff;
        return (stationInfoById[left]?.name || left).localeCompare(
          stationInfoById[right]?.name || right,
          'zh-Hans-CN',
        );
      })
      .map((id) => ({
        id,
        name: stationInfoById[id]?.name || '',
        active: true,
        count: countMaps[index]?.[id] || 0,
      })),
  }));

  return filterGroups.some((group) => group.options.length > 0) ? filterGroups : undefined;
}

/**
 * 功能：为站点查询结果行生成稳定且唯一的键，避免同车次多次命中时被覆盖。
 * 副作用：无。
 * @param {StationTableRow} item
 * @param {number} index
 * @returns {string}
 */
function buildStationTrainRowKey(
  item: StationTableRow,
  index: number
): string {
  const matchedStationGroups = getMatchedStationGroups(item)
    .map((group) => group.filter(Boolean));
  const stationPart = matchedStationGroups.length
    ? matchedStationGroups.map((group) => group.join('|')).join('>')
    : null;
  const fallbackStations = Array.isArray(item?.matchedStations)
    ? item.matchedStations.filter(Boolean)
    : [];
  const normalizedStationPart = stationPart || (
    fallbackStations.length
      ? fallbackStations.join('>')
      : (item?.at || `${item?.from || ''}>${item?.to || ''}`)
  );

  return [
    item?.trainId || 'train',
    normalizedStationPart,
    item?.arrive ?? '',
    item?.leave ?? '',
    index,
  ].join('__');
}

/**
 * 功能：把站点查询结果数组转换为以唯一行键为键的字典。
 * 副作用：无。
 * @param {StationTableRow[]} rows
 * @returns {Record<string, StationTableRow>}
 */
export function buildStationTrainTableMap(rows: readonly StationTableRow[]): Record<string, StationTableRow> {
  return Object.fromEntries((rows || []).map((item, index) => {
    const rowKey = buildStationTrainRowKey(item, index);
    return [rowKey, { ...item, rowKey }];
  }));
}

/**
 * 功能：构建站点查询结果的 info 面板 payload。
 * 副作用：无。
 * @param {string[][]} stations
 * @param {Record<string, StationTableRow>} trainTable
 * @param {{
 *   name?: string,
   *   stationInfoById?: Record<string, StationQueryStationInfo>,
 *   stationQueryGroups?: StationQueryGroupInfo[],
 * }} [queryMeta]
 * @returns {InfoTablePayload}
 */
export function buildStationTableInfoPayload(
  stations: string[][],
  trainTable: Record<string, StationTableRow>,
  queryMeta: StationTableQueryMeta = {}
): InfoTablePayload {
  const stationQueryGroups = queryMeta.stationQueryGroups || [];
  const payload: InfoTablePayload = {
    name: queryMeta.name || stations
      .map((ids) => ids.map((id) => queryMeta.stationInfoById?.[id]?.name || id).join(' / '))
      .join(' - '),
    mode: 'table',
    trainTable,
    queryStations: stations.map((group) => [...group]),
    tableMode: stations.length === 1 ? 'station' : 'multistation',
    stationInfoById: queryMeta.stationInfoById || {},
    stationQueryGroups,
    sortBy: 'leave',
    sortDir: 'asc',
  };
  const stationFilterGroups = buildStationFilterGroups(
    stationQueryGroups,
    trainTable,
    queryMeta.stationInfoById || {},
  );
  if (stationFilterGroups !== undefined) payload.stationFilterGroups = stationFilterGroups;
  if (payload.tableMode === 'station') {
    const rows = Object.values(trainTable);
    payload.stationDirectionFilters = buildStationDirectionFilters(rows);
    payload.stationArrivalDirectionFilters = buildStationDirectionFilters(rows, 'arrival');
    payload.stationDepartureDirectionFilters = buildStationDirectionFilters(rows, 'departure');
    payload.separateStationDirections = false;
  }
  return payload;
}

/**
 * 功能：将列车停站序列解析为路径计算需要的节点组，并返回缺失站点列表。
 * 副作用：无。
 * @param {TrainStop[]} stops
 * @param {ReadonlyMap<string, StationRecord>} stationsById
 * @returns {{ nodeGroups: number[][], missingStations: string[] }}
 */
export function resolveTrainStopNodeGroups(
  stops: readonly TrainStop[],
  stationsById: ReadonlyMap<string, StationRecord>
): { nodeGroups: number[][]; missingStations: string[] } {
  const nodeGroups: number[][] = [];
  const missingStations: string[] = [];

  (stops || []).forEach((stop) => {
    const stationName = stop.station;
    const station = stationsById.get(stop.stationId);
    if (!station?.nodes?.length) {
      missingStations.push(stationName);
      return;
    }
    nodeGroups.push([...station.nodes]);
  });

  return {
    nodeGroups,
    missingStations: Array.from(new Set(missingStations)),
  };
}

/**
 * 功能：按路径分段距离为列车时刻表补充区间统计（距离、时间、速度、总计）。
 * 副作用：无。
 * @param {TrainStop[]} stops
 * @param {number[]} dists
 * @returns {{ schedule: Array<TrainStop & { segdist?: string, segtime?: number | string, segspeed?: number | string, arrive?: number | string, leave?: number | string }>, sumtime: number, sumdist: number }}
 */
function buildTrainScheduleWithStats(
  stops: readonly TrainStop[],
  dists: readonly number[]
): { schedule: TrainScheduleStopWithStats[]; sumtime: number; sumdist: number } {
  const schedule: TrainScheduleStopWithStats[] = (stops || []).map((stop) => ({ ...stop }));
  const stats = calculateTrainScheduleStats(stops, dists);
  stats.segments.forEach((segment, index) => {
    const stop = schedule[index + 1]!;
    stop.segdist = segment.distanceKm.toFixed(0);
    stop.segtime = segment.runningMinutes;
    stop.segspeed = segment.averageSpeedKmh === null ? '---' : segment.averageSpeedKmh.toFixed(0);
  });

  if (schedule.length > 0) {
    const firstStop = schedule[0]!;
    const lastStop = schedule[schedule.length - 1]!;
    firstStop.arrive = '---';
    firstStop.segdist = '---';
    firstStop.segtime = '---';
    firstStop.segspeed = '---';
    lastStop.leave = '---';
  }

  return { schedule, sumtime: stats.totalMinutes, sumdist: stats.totalDistanceKm };
}

/**
 * 功能：构建列车详情的 info 面板 payload。
 * 副作用：无。
 * @param {{
 *   train: TrainRecord,
 *   routeResult: ShortestPathResult,
 *   routeModes: RouteDisplayModes,
 *   trainTypeLabel: string,
 *   formatDuration: (minutes: number) => string,
 *   formatDurationCompact: (minutes: number) => string
 * }} params
 * @returns {InfoTrainPayload}
 */
export function buildTrainInfoPayload(params: TrainInfoPayloadParams): InfoTrainPayload {
  const {
    train,
    routeResult,
    routeModes,
    trainTypeLabel,
    formatDuration,
    formatDurationCompact,
  } = params;

  const { schedule, sumtime, sumdist } = buildTrainScheduleWithStats(train.stops || [], routeResult.dists || []);
  const stopsList = schedule.map((stop: TrainScheduleStopWithStats) => stop.stationId);

  const payload: InfoTrainPayload = {
    mode: 'train',
    trainId: train.id,
    canonicalId: train.canonicalId ?? train.id,
    trainName: getTrainDisplayName(train.name, train.numberFull),
    trainTypeLabel,
    schedule,
    sumdist: sumdist.toFixed(0),
    duration: formatDuration(sumtime),
    durationShort: formatDurationCompact(sumtime),
    route: routeModes,
    routeDetailLevel: 1,
    routePaths: routeResult.paths,
    stopsList,
    showDirectionArrow: true,
  };
  if (train.type !== undefined) payload.trainModelType = train.type;
  const serviceSummary = formatTrainServiceSummary(train, params.activeDate);
  if (serviceSummary) payload.serviceSummary = serviceSummary;
  if (params.activeDate) payload.activeDate = params.activeDate;
  if (params.availableDates?.length) payload.availableDates = params.availableDates;
  const queryDates = buildTrainQueryDateItems(train);
  if (queryDates.length > 0) payload.queryDates = queryDates;
  if (train.serviceOperatingDates?.length) {
    payload.operatingDates = train.serviceOperatingDates;
    payload.operatingDateSummary = formatOperatingDateSummary(
      train.serviceOperatingDates,
      params.availableDates,
    );
  }
  if (params.otherTimetables?.length) {
    payload.otherTimetables = params.otherTimetables;
  }
  return payload;
}

/**
 * 功能：构建路径查询结果的 info 面板 payload。
 * 副作用：无。
 * @param {RouteDisplayModes} routeModes
 * @param {ShortestPathResult} routeResult
 * @param {string[]} stopsList
 * @returns {import('../../presentation/infoTypes.ts').InfoRoutePayload}
 */
export function buildRouteInfoPayload(
  routeModes: RouteDisplayModes,
  routeResult: ShortestPathResult,
  stopsList: string[]
): InfoRoutePayload {
  return {
    mode: 'route',
    route: routeModes,
    stations: routeModes[2].filter((item) => item[0] !== 'w').map((item) => item[1]),
    dist: (routeResult.dists || []).reduce((sum, value) => sum + value, 0),
    routePaths: routeResult.paths,
    stopsList,
    showDirectionArrow: true,
  };
}
