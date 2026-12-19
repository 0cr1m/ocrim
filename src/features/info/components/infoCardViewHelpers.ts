import { getStationDisplayName } from '../../../presentation/stationQuery.ts';
import { getSegmentDurationMinutes } from '../../../shared/formatters.ts';

type DisplayValue = string | number | null | undefined;

interface StationQueryGroupLike {
  label?: string;
  matchedStationIds?: string[];
  cityName?: string;
}

interface StationFilterOptionLike {
  id: string;
  name?: string;
  active?: boolean;
}

interface StationFilterGroupLike {
  label?: string;
  options?: StationFilterOptionLike[];
}

interface StationInfoLike {
  tableMode?: string;
  stationFilterGroups?: StationFilterGroupLike[];
  stationQueryGroups?: StationQueryGroupLike[];
  stationInfoById?: Record<string, { cityName?: string }>;
}

interface StationRowLike {
  at?: string | null;
  from?: string | null;
  to?: string | null;
  stationArrivalDirectionKey?: string | null;
  stationDepartureDirectionKey?: string | null;
  train?: {
    type?: string | null;
    stops?: ReadonlyArray<{ station?: string }>;
  };
}

/**
 * 功能：将数据中的 name 转为 UI 展示文本，不派生或改写名称。
 * 副作用：无。
 * @param {string | number | null | undefined} value
 * @returns {string}
 */
export const normalizeDisplayName = (value: DisplayValue): string => getStationDisplayName(value);

/**
 * 功能：将车次号拆分为“首个斜杠前的主车次”与“斜杠及后续复车次”，以便窄行优先保全主车次完整显示。
 * 副作用：无。
 */
export const splitTrainCode = (value: DisplayValue): { primary: string; secondary: string } => {
  const normalized = normalizeDisplayName(value);
  const slashIndex = normalized.indexOf('/');
  if (slashIndex <= 0) {
    return { primary: normalized, secondary: '' };
  }
  return {
    primary: normalized.slice(0, slashIndex),
    secondary: normalized.slice(slashIndex),
  };
};

/**
 * 功能：判断时间轴时间值是否可以格式化展示，同时保留代表午夜的数值 `0`。
 * 副作用：无。
 * @param {string | number | null | undefined} value
 * @returns {boolean}
 */
export const hasTimelineTime = (value: DisplayValue): value is string | number => {
  if (value === null || value === undefined) return false;
  const normalizedValue = typeof value === 'string' ? value.trim() : value;
  if (normalizedValue === '' || normalizedValue === '---') return false;
  return Number.isFinite(Number(normalizedValue));
};

/**
 * 功能：格式化站点查询标题中的查询语法符号，把 `+` 显示为上标 `⁺`。
 * 副作用：无。
 * @param {string | number | null | undefined} value
 * @returns {string}
 */
export const formatStationQueryTitle = (value: DisplayValue): string => String(value ?? '').replace(/[+＋]/g, '⁺');

/**
 * 功能：读取当前站点查询对应的城市摘要，供标题后方展示。
 * 副作用：无。
 * @param {{ stationQueryGroups?: Array<{ label?: string, matchedStationIds?: string[], cityName?: string }>, stationInfoById?: Record<string, { cityName?: string }> } | null | undefined} currentInfo
 * @returns {Array<{ label: string, cityText: string }>}
 */
export const getStationQueryCityLines = (currentInfo: StationInfoLike | null | undefined): Array<{ label: string; cityText: string }> => {
  const groups = currentInfo?.stationQueryGroups || [];
  const stationInfoById = currentInfo?.stationInfoById || {};

  return groups.map((group: StationQueryGroupLike) => {
    const cityNames = [...new Set(
      (group?.matchedStationIds || [])
        .map((stationId: string) => String(stationInfoById?.[stationId]?.cityName || '').trim())
        .filter(Boolean)
    )];
    const cityText = String(group?.cityName || '').trim() || cityNames.join(' / ');
    if (!cityText) return null;

    return {
      label: String(group?.label || ''),
      cityText,
    };
  }).filter((line): line is { label: string; cityText: string } => line !== null);
};

/**
 * 功能：读取当前查询需要展示的站点筛选按钮组。
 * 副作用：无。
 * @param {{ tableMode?: string, stationFilterGroups?: Array<{ label?: string, options?: Array<{ id: string, name?: string }> }>, stationQueryGroups?: Array<{ label?: string, matchedStationIds?: string[], cityName?: string }>, stationInfoById?: Record<string, { cityName?: string }> } | null | undefined} currentInfo
 * @param {Array<{ label: string, cityText: string }>} cityLines 当前查询已生成的城市摘要。
 * @returns {Array<{ group: { label?: string, options?: Array<{ name?: string, active?: boolean }> }, originalIndex: number, cityText: string }>}
 */
export const getVisibleStationFilterGroups = (
  currentInfo: StationInfoLike | null | undefined,
  cityLines: ReturnType<typeof getStationQueryCityLines>,
): Array<{ group: StationFilterGroupLike; originalIndex: number; cityText: string }> => {
  const groups = (currentInfo?.stationFilterGroups || []).map((group: StationFilterGroupLike, index: number) => ({
    group,
    originalIndex: index,
    cityText: cityLines[index]?.cityText || '',
  })).filter((entry: { group: StationFilterGroupLike }) => (entry.group?.options?.length || 0) > 0);
  if (currentInfo?.tableMode === 'multistation') return groups;
  return groups.filter((entry: { group: StationFilterGroupLike }) => (entry.group?.options?.length || 0) > 1);
};

/**
 * 功能：读取某个站点筛选按钮是否处于激活状态。
 * 副作用：无。
 * @param {{ options?: Array<{ id: string, name?: string, active?: boolean }> } | null | undefined} group
 * @param {string} stationId
 * @returns {boolean}
 */
export const isStationFilterActive = (group: StationFilterGroupLike | null | undefined, stationId: string): boolean =>
  group?.options?.find((option: StationFilterOptionLike) => option.id === stationId)?.active !== false;

/**
 * 功能：判断当前查询是否存在“展开到多个候选站”的筛选组。
 * 副作用：无。
 * @param {{ stationFilterGroups?: Array<{ options?: Array<{ id: string, name?: string }> }> } | null | undefined} currentInfo
 * @returns {boolean}
 */
const hasExpandedStationFilter = (currentInfo: StationInfoLike | null | undefined): boolean => Array.isArray(currentInfo?.stationFilterGroups) &&
  currentInfo.stationFilterGroups.some((group: StationFilterGroupLike) => (group?.options?.length || 0) > 1);

/**
 * 功能：读取单站查询卡片需要展示的车型文案，并做轻量规范化。
 * 副作用：无。
 * @param {{ train?: { type?: string | null } } | null | undefined} row
 * @returns {string}
 */
export const getStationTrainModelLabel = (row: StationRowLike | null | undefined): string => String(row?.train?.type || '')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * 功能：判断单站查询卡片是否需要展示命中车站信息。
 * 副作用：无。
 * @param {{ stationFilterGroups?: Array<{ options?: Array<{ name?: string }> }> } | null | undefined} currentInfo
 * @param {{ at?: string | null }} row
 * @returns {boolean}
 */
export const shouldShowStationMeta = (currentInfo: StationInfoLike | null | undefined, row: StationRowLike): boolean => Boolean(row?.at) && hasExpandedStationFilter(currentInfo);

/**
 * 功能：比较两个站名在去除内部前缀后的展示值是否一致。
 * 副作用：无。
 * @param {string | null | undefined} left
 * @param {string | null | undefined} right
 * @returns {boolean}
 */
const isSameDisplayStation = (left: DisplayValue, right: DisplayValue): boolean => normalizeDisplayName(left) === normalizeDisplayName(right);

/**
 * 功能：判断单站查询结果是否是“始发但非终到”的车次。
 * 副作用：无。
 * @param {{ at?: string, from?: string, to?: string }} row
 * @returns {boolean}
 */
export const isOriginOnlyStationRow = (row: StationRowLike): boolean => {
  if (row.stationArrivalDirectionKey !== undefined && row.stationDepartureDirectionKey !== undefined) {
    return row.stationArrivalDirectionKey === null && row.stationDepartureDirectionKey !== null;
  }
  return isSameDisplayStation(row?.at, row?.from) && !isSameDisplayStation(row?.at, row?.to);
};

/**
 * 功能：判断单站查询结果是否是“终到但非始发”的车次。
 * 副作用：无。
 * @param {{ at?: string, from?: string, to?: string }} row
 * @returns {boolean}
 */
export const isTerminalOnlyStationRow = (row: StationRowLike): boolean => {
  if (row.stationArrivalDirectionKey !== undefined && row.stationDepartureDirectionKey !== undefined) {
    return row.stationDepartureDirectionKey === null && row.stationArrivalDirectionKey !== null;
  }
  return isSameDisplayStation(row?.at, row?.to) && !isSameDisplayStation(row?.at, row?.from);
};

/**
 * 功能：计算多站区间中“到达时间相对出发时间”的跨天偏移，供右侧时间显示 `+n`。
 * 副作用：无。
 * @param {number} leaveMinutes
 * @param {number} arriveMinutes
 * @returns {number}
 */
export const getRelativeDayOffset = (leaveMinutes: number, arriveMinutes: number): number => {
  const leaveDay = Math.floor(Number(leaveMinutes) / (24 * 60));
  const arriveDay = Math.floor(Number(arriveMinutes) / (24 * 60));
  const value = arriveDay - leaveDay;
  return Number.isFinite(value) && value > 0 ? value : 0;
};

/**
 * 功能：读取多站卡片左侧需要展示的列车实际始发站。
 * 副作用：无。
 * @param {{ train?: { stops?: ReadonlyArray<{ station?: string }> }, from?: string }} row
 * @returns {string}
 */
export const getTrainOrigin = (row: StationRowLike): string => normalizeDisplayName(row?.train?.stops?.[0]?.station || row?.from || '');

/**
 * 功能：读取多站卡片右侧需要展示的列车实际终到站。
 * 副作用：无。
 * @param {{ train?: { stops?: ReadonlyArray<{ station?: string }> }, to?: string }} row
 * @returns {string}
 */
export const getTrainDestination = (row: StationRowLike): string => {
  const stops = row?.train?.stops || [];
  return normalizeDisplayName(stops[stops.length - 1]?.station || row?.to || '');
};

/**
 * 功能：把区间分钟数格式化为紧凑中文时长，供多站查询卡片展示。
 * 副作用：无。
 * @param {number} leave
 * @param {number} arrive
 * @returns {string}
 */
export const formatSegmentDuration = (leave: number, arrive: number): string => {
  const totalMinutes = getSegmentDurationMinutes(leave, arrive);
  if (totalMinutes === null) return '--';

  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const dayText = days > 0 ? `${days}天` : '';

  return `${dayText}${hours}时${minutes}分`;
};
