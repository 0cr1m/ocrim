/** 列车详情页轻量开行日历视图模型：默认显示查询日（或最近开行日）所在单周（7 天）并附开行摘要，支持展开全部日历范围。 */
import { diffIsoDays, isValidIsoDate, shiftIsoDate } from '../../../core/codecs.ts';

export interface TrainMiniCalendarCell {
  date: string;
  day: number;
  month: number;
  showMonthPrefix: boolean;
  isQueryDate: boolean;
  isInTransitOrigin: boolean;
  isOperating: boolean;
  isOperatingStart: boolean;
  isOperatingEnd: boolean;
  inDatasetRange: boolean;
  tooltip: string;
}

export interface TrainMiniCalendarView {
  headerLabel: string;
  summaryLabel: string;
  hasHiddenCarryOverOrigin: boolean;
  weeks: TrainMiniCalendarCell[][];
  canExpand: boolean;
  anchorDate: string;
}

export interface BuildTrainMiniCalendarParams {
  activeDate?: string;
  queryOriginDates?: readonly string[];
  operatingDates?: readonly string[];
  availableDates?: readonly string[];
  expanded?: boolean;
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const MONDAY_FIRST_SHORT_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;

/** 计算 ISO 日期对应的周一到周日偏移（周一=0 .. 周日=6）。 */
function getMondayOffset(isoDate: string): number {
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return (weekday + 6) % 7;
}

function getChineseWeekday(isoDate: string): string {
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  return WEEKDAY_LABELS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? '';
}

function formatMonthDay(isoDate: string): string {
  return `${Number(isoDate.slice(5, 7))}/${Number(isoDate.slice(8, 10))}`;
}

function formatCalendarHeaderLabel(firstDate: string, lastDate: string): string {
  const y1 = Number(firstDate.slice(0, 4));
  const m1 = Number(firstDate.slice(5, 7));
  const y2 = Number(lastDate.slice(0, 4));
  const m2 = Number(lastDate.slice(5, 7));
  if (y1 === y2 && m1 === m2) return `${m1}月`;
  if (y1 === y2) return `${m1}–${m2}月`;
  return `${y1}/${m1}–${y2}/${m2}`;
}

function formatWeekdayPatternLabel(mondayOffsets: number[]): string | null {
  const key = mondayOffsets.join(',');
  if (key === '0,1,2,3,4') return '工作日开行';
  if (key === '4,5,6') return '逢周五至周日';
  if (key === '5,6') return '逢周末开行';
  if (mondayOffsets.length >= 1 && mondayOffsets.length <= 3) {
    const isContiguous = mondayOffsets.length === 3
      && mondayOffsets[1] === mondayOffsets[0]! + 1
      && mondayOffsets[2] === mondayOffsets[1]! + 1;
    if (isContiguous) {
      return `逢周${MONDAY_FIRST_SHORT_LABELS[mondayOffsets[0]!]}至周${MONDAY_FIRST_SHORT_LABELS[mondayOffsets[2]!]}`;
    }
    return `逢周${mondayOffsets.map((idx) => MONDAY_FIRST_SHORT_LABELS[idx]!).join('/')}`;
  }
  return null;
}

/**
 * 功能：根据开行日期集合与数据集日期集合生成简短的开行规律摘要。
 * 副作用：无。
 */
export function summarizeTrainOperatingPattern(
  operatingDates: readonly string[],
  availableDates: readonly string[],
): string {
  const uniqueOperating = Array.from(new Set(operatingDates)).sort();
  const total = uniqueOperating.length;
  if (total === 0) return '暂无开行日期';

  const uniqueAvailable = Array.from(new Set(availableDates)).sort();
  const availableTotal = uniqueAvailable.length;
  if (availableTotal > 0 && total >= availableTotal) {
    return '每日开行';
  }
  if (total === 1) {
    return `仅 ${formatMonthDay(uniqueOperating[0]!)} 开行`;
  }

  const first = uniqueOperating[0]!;
  const last = uniqueOperating[total - 1]!;
  const spanDays = diffIsoDays(last, first) + 1;

  if (spanDays === total) {
    return `${formatMonthDay(first)}–${formatMonthDay(last)} 每日`;
  }

  if (spanDays >= 10 && total >= 4) {
    const operatingSet = new Set(uniqueOperating);
    const activeWeekdays = Array.from(new Set(uniqueOperating.map((date) => getMondayOffset(date)))).sort((a, b) => a - b);
    const referenceDates = availableTotal > 0
      ? uniqueAvailable.filter((date) => date >= first && date <= last)
      : Array.from({ length: spanDays }, (_, offset) => (offset === 0 ? first : shiftIsoDate(first, offset)));
    const activeWeekdaySet = new Set(activeWeekdays);
    const exactWeeklyMatch = referenceDates.length > 0 && referenceDates.every((date) => (
      operatingSet.has(date) === activeWeekdaySet.has(getMondayOffset(date))
    ));
    if (exactWeeklyMatch) {
      if (activeWeekdays.length === 7) {
        return `${formatMonthDay(first)}–${formatMonthDay(last)} 每日`;
      }
      const weekdayLabel = formatWeekdayPatternLabel(activeWeekdays);
      if (weekdayLabel) {
        return weekdayLabel;
      }
    }
  }

  if (total === 2) {
    return `${formatMonthDay(first)}、${formatMonthDay(last)} 开行`;
  }
  return `${formatMonthDay(first)}–${formatMonthDay(last)} 部分开行`;
}

function findNearestDate(target: string, candidates: readonly string[]): string {
  let best = candidates[0]!;
  let bestDistance = Math.abs(diffIsoDays(best, target));
  for (let index = 1; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const distance = Math.abs(diffIsoDays(candidate, target));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function buildCellTooltip(params: {
  date: string;
  activeDate?: string;
  isQueryDate: boolean;
  isInTransitOrigin: boolean;
  isOperating: boolean;
  inDatasetRange: boolean;
}): string {
  const { date, activeDate, isQueryDate, isInTransitOrigin, isOperating, inDatasetRange } = params;
  const parts = [`${date}（${getChineseWeekday(date)}）`];
  if (isQueryDate) parts.push('查询日');
  if (isInTransitOrigin) {
    if (isQueryDate) {
      parts.push('当日始发');
    } else {
      parts.push(activeDate ? `始发（${activeDate} 在途/终到）` : '始发（查询日在途/终到）');
    }
  } else if (isOperating) {
    parts.push('开行');
  } else if (inDatasetRange) {
    parts.push('未开行');
  } else {
    parts.push('超出数据日期范围');
  }
  return parts.join(' · ');
}

/**
 * 功能：构建列车详情轻量开行日历的周网格数据。
 * 规则：
 * - 默认（`expanded=false`）展示锚点所在单周（7 天）；
 * - 若默认以 `activeDate` 为锚点的单周内完全不包含本时刻表的开行日期（例如查看远期调图版本），则自动以距 `activeDate` 最近的开行日为锚点；
 * - 仅 `activeDate` 标记 `isQueryDate=true`（唯一圆点）；
 * - `queryOriginDates` 标记 `isInTransitOrigin=true`（查询日仍在途或当日始发的班次，显示外框）；
 * - `operatingDates` 标记 `isOperating=true`（开行日期高亮，周内连续开行日期合为连贯条）。
 * 副作用：无。
 */
export function buildTrainMiniCalendarView(params: BuildTrainMiniCalendarParams): TrainMiniCalendarView | null {
  const activeDate = params.activeDate && isValidIsoDate(params.activeDate) ? params.activeDate : undefined;
  const operatingDates = (params.operatingDates ?? []).filter((date) => isValidIsoDate(date));
  const queryOriginDates = (params.queryOriginDates ?? []).filter((date) => isValidIsoDate(date));
  const availableDates = (params.availableDates ?? []).filter((date) => isValidIsoDate(date));

  const baseAnchor = activeDate ?? operatingDates[0] ?? availableDates[0];
  if (!baseAnchor) return null;

  const operatingSet = new Set(operatingDates);
  const queryOriginSet = new Set(queryOriginDates);
  const availableSet = availableDates.length > 0 ? new Set(availableDates) : null;
  const minDatasetDate = availableDates[0];
  const maxDatasetDate = availableDates[availableDates.length - 1];

  const baseMonday = shiftIsoDate(baseAnchor, -getMondayOffset(baseAnchor));
  const baseSunday = shiftIsoDate(baseMonday, 6);

  let anchorDate = baseAnchor;
  if (operatingDates.length > 0 && queryOriginDates.length === 0) {
    const hasOperatingInBaseWindow = operatingDates.some(
      (date) => date >= baseMonday && date <= baseSunday,
    );
    if (!hasOperatingInBaseWindow) {
      anchorDate = findNearestDate(baseAnchor, operatingDates);
    }
  }

  const anchorMonday = shiftIsoDate(anchorDate, -getMondayOffset(anchorDate));
  const compactStart = anchorMonday;
  const compactEnd = shiftIsoDate(anchorMonday, 6);

  const boundDates = [
    ...(minDatasetDate ? [minDatasetDate] : []),
    ...(maxDatasetDate ? [maxDatasetDate] : []),
    ...(operatingDates.length > 0 ? [operatingDates[0]!, operatingDates[operatingDates.length - 1]!] : []),
    ...(activeDate ? [activeDate] : []),
  ].sort();
  const fullMinDate = boundDates[0] ?? compactStart;
  const fullMaxDate = boundDates[boundDates.length - 1] ?? compactEnd;
  const fullStart = shiftIsoDate(fullMinDate, -getMondayOffset(fullMinDate));
  const fullEnd = shiftIsoDate(fullMaxDate, 6 - getMondayOffset(fullMaxDate));

  const canExpand = fullStart < compactStart || fullEnd > compactEnd;
  const rangeStart = params.expanded && canExpand ? fullStart : compactStart;
  const rangeEnd = params.expanded && canExpand ? fullEnd : compactEnd;

  const totalDays = diffIsoDays(rangeEnd, rangeStart) + 1;
  const spansMultipleMonths = rangeStart.slice(0, 7) !== rangeEnd.slice(0, 7);
  const weeks: TrainMiniCalendarCell[][] = [];
  let currentWeek: TrainMiniCalendarCell[] = [];

  for (let offset = 0; offset < totalDays; offset += 1) {
    const date = offset === 0 ? rangeStart : shiftIsoDate(rangeStart, offset);
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    const isQueryDate = date === activeDate;
    const isInTransitOrigin = queryOriginSet.has(date);
    const isOperating = operatingSet.has(date) || isInTransitOrigin;
    const inDatasetRange = availableSet
      ? availableSet.has(date)
      : (isOperating || isQueryDate);
    const showMonthPrefix = day === 1 || (offset === 0 && spansMultipleMonths);

    currentWeek.push({
      date,
      day,
      month,
      showMonthPrefix,
      isQueryDate,
      isInTransitOrigin,
      isOperating,
      isOperatingStart: false,
      isOperatingEnd: false,
      inDatasetRange,
      tooltip: buildCellTooltip({
        date,
        ...(activeDate ? { activeDate } : {}),
        isQueryDate,
        isInTransitOrigin,
        isOperating,
        inDatasetRange,
      }),
    });

    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
  }
  if (currentWeek.length > 0) weeks.push(currentWeek);

  for (const week of weeks) {
    for (let index = 0; index < week.length; index += 1) {
      const cell = week[index]!;
      if (!cell.isOperating) continue;
      cell.isOperatingStart = index === 0 || !week[index - 1]!.isOperating;
      cell.isOperatingEnd = index === week.length - 1 || !week[index + 1]!.isOperating;
    }
  }

  const hasHiddenCarryOverOrigin = queryOriginDates.some((date) => date < rangeStart);

  return {
    headerLabel: formatCalendarHeaderLabel(rangeStart, rangeEnd),
    summaryLabel: summarizeTrainOperatingPattern(operatingDates, availableDates),
    hasHiddenCarryOverOrigin,
    weeks,
    canExpand,
    anchorDate,
  };
}
