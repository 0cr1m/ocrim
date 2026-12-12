/** 纯函数日历视图工具：按 ISO 日期（UTC 口径）构建周一至周日网格与月份边界。 */

export interface YearMonth {
  year: number;
  month: number; // 1..12
}

export interface ParsedIsoDate extends YearMonth {
  day: number; // 1..31
}

export interface CalendarMonthCell {
  key: string;
  date: string | null;
  day: number | null;
  available: boolean;
}

export const CALENDAR_WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;
export const RECOMMENDED_DATE_WINDOW_DAYS = 14;

const CHINESE_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 功能：校验并拆分 `YYYY-MM-DD` 日期字符串，拒绝越界日期（如 2026-02-30）。
 * 副作用：无。
 */
export function parseIsoDate(isoDate: string | null | undefined): ParsedIsoDate | null {
  if (typeof isoDate !== 'string') return null;
  const match = ISO_DATE_PATTERN.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year
    || probe.getUTCMonth() + 1 !== month
    || probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * 功能：将年月日格式化为 `YYYY-MM-DD`。
 * 副作用：无。
 */
export function formatIsoDate(year: number, month: number, day: number): string {
  const yyyy = String(year).padStart(4, '0');
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 功能：返回 ISO 日期对应的中文星期简称（如“周五”）。
 * 副作用：无。
 */
export function formatChineseWeekday(isoDate: string | null | undefined): string {
  const parsed = parseIsoDate(isoDate);
  if (!parsed) return '';
  const weekday = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay();
  return CHINESE_WEEKDAYS[weekday] ?? '';
}

/**
 * 功能：将 ISO 日期格式化为带中文星期的展示文案（如“2026-12-11（周五）”）。
 * 副作用：无。
 */
export function formatChineseDateLabel(isoDate: string | null | undefined): string {
  const parsed = parseIsoDate(isoDate);
  if (!parsed) return '';
  const normalized = formatIsoDate(parsed.year, parsed.month, parsed.day);
  const weekday = formatChineseWeekday(normalized);
  return weekday ? `${normalized}（${weekday}）` : normalized;
}

/**
 * 功能：比较两个年月的先后顺序（-1 / 0 / 1）。
 * 副作用：无。
 */
export function compareYearMonth(left: YearMonth, right: YearMonth): number {
  if (left.year !== right.year) return left.year < right.year ? -1 : 1;
  if (left.month !== right.month) return left.month < right.month ? -1 : 1;
  return 0;
}

/**
 * 功能：将年月向后或向前平移指定月数。
 * 副作用：无。
 */
export function shiftYearMonth(current: YearMonth, deltaMonths: number): YearMonth {
  const totalMonths = current.year * 12 + (current.month - 1) + deltaMonths;
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12 + 1;
  return { year, month };
}

/**
 * 功能：按 UTC 口径对 ISO 日期增减指定天数。
 * 副作用：无。
 */
export function addDaysToIsoDate(isoDate: string | null | undefined, deltaDays: number): string | null {
  const parsed = parseIsoDate(isoDate);
  if (!parsed || !Number.isSafeInteger(deltaDays)) return null;
  const shifted = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + deltaDays));
  return formatIsoDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * 功能：计算“发布日期 + 0 至 14 日”内实际可用的高亮日期范围。
 * 副作用：无。
 */
export function resolveRecommendedDateRange(
  publishDate: string | null | undefined,
  availableDates: readonly string[],
  extraDays: number = RECOMMENDED_DATE_WINDOW_DAYS,
): { start: string; end: string } | null {
  const parsed = parseIsoDate(publishDate);
  if (!parsed) return null;
  const start = formatIsoDate(parsed.year, parsed.month, parsed.day);
  const upperBound = addDaysToIsoDate(start, extraDays);
  if (!upperBound) return null;
  let first: string | null = null;
  let last: string | null = null;
  for (const date of availableDates) {
    if (date < start || date > upperBound) continue;
    if (first === null || date < first) first = date;
    if (last === null || date > last) last = date;
  }
  return first && last ? { start: first, end: last } : null;
}

/**
 * 功能：计算可选日期集合的最小与最大年月边界。
 * 副作用：无。
 */
export function resolveAvailableMonthBounds(
  availableDates: readonly string[],
): { min: YearMonth; max: YearMonth } | null {
  let min: YearMonth | null = null;
  let max: YearMonth | null = null;
  for (const date of availableDates) {
    const parsed = parseIsoDate(date);
    if (!parsed) continue;
    const ym: YearMonth = { year: parsed.year, month: parsed.month };
    if (!min || compareYearMonth(ym, min) < 0) min = ym;
    if (!max || compareYearMonth(ym, max) > 0) max = ym;
  }
  return min && max ? { min, max } : null;
}

/**
 * 功能：生成指定年月的周一优先日历网格（每行 7 列，月初前与月末后补空格）。
 * 副作用：无。
 */
export function buildCalendarMonthCells(
  year: number,
  month: number,
  availableDateSet: ReadonlySet<string>,
): CalendarMonthCell[] {
  const firstDayUtc = new Date(Date.UTC(year, month - 1, 1));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const leadingEmptyCount = (firstDayUtc.getUTCDay() + 6) % 7;
  const cells: CalendarMonthCell[] = [];

  for (let index = 0; index < leadingEmptyCount; index++) {
    cells.push({
      key: `empty-start-${year}-${month}-${index}`,
      date: null,
      day: null,
      available: false,
    });
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const isoDate = formatIsoDate(year, month, day);
    cells.push({
      key: isoDate,
      date: isoDate,
      day,
      available: availableDateSet.has(isoDate),
    });
  }

  const trailingRemainder = cells.length % 7;
  if (trailingRemainder !== 0) {
    const trailingEmptyCount = 7 - trailingRemainder;
    for (let index = 0; index < trailingEmptyCount; index++) {
      cells.push({
        key: `empty-end-${year}-${month}-${index}`,
        date: null,
        day: null,
        available: false,
      });
    }
  }

  return cells;
}
