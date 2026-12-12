/** 多日换乘日历索引：以 O(1) 查表（超长稀疏跨度回退二分）定位车次模板的下一/上一实际开行始发日偏移。 */
import {
  diffIsoDays,
  isPatternActiveAtIndex,
  type TrainServiceCalendarData,
} from '../codecs/trainServiceCalendar.ts';
import type { TrainRecord } from '../types.ts';

const NO_ACTIVE_DAY = -2147483648;
const MAX_DENSE_OFFSET_SPAN = 4096;

/** 多日换乘计算使用的单条车次模板及其开行模式引用。 */
export interface TransferScheduleTemplate {
  train: TrainRecord;
  trainId: string;
  serviceDayPatternIndex: number;
}

/** 绑定到当前 `activeDate` 的多日换乘日历索引；所有偏移均为相对 `activeDate` 的整数天（`originDate - activeDate`）。 */
export interface TransferScheduleCalendar {
  readonly activeDate: string;
  readonly minDayOffset: number;
  readonly maxDayOffset: number;
  /** 本次换乘模板集合中相邻开行日的最大间隔天数（下限为 1，上限受日历跨度约束）。 */
  readonly maxPatternGapDays: number;
  readonly templates: readonly TransferScheduleTemplate[];
  readonly denseLookup: boolean;
  readonly nextActiveDayByPattern: readonly (Int32Array | readonly number[])[];
  readonly prevActiveDayByPattern: readonly (Int32Array | readonly number[])[];
}

/**
 * 功能：为 `activeDate` 构建多日换乘日历查表，支持连续与非连续日历日期。
 * 输入：已校验的 `serviceCalendar`、当前 `activeDate` 与换乘车次模板列表。
 * 输出：不可变结构的多日换乘日历索引。
 * 副作用：无；仅读取输入日历与模板数组。
 */
export function buildTransferScheduleCalendar(
  serviceCalendar: TrainServiceCalendarData,
  activeDate: string,
  templates: readonly TransferScheduleTemplate[],
): TransferScheduleCalendar {
  const { dates, patterns } = serviceCalendar;
  const dateOffsets = new Int32Array(dates.length);
  for (let index = 0; index < dates.length; index += 1) {
    dateOffsets[index] = diffIsoDays(dates[index]!, activeDate);
  }
  const minDayOffset = dateOffsets[0] ?? 0;
  const maxDayOffset = dateOffsets[dates.length - 1] ?? 0;
  const span = maxDayOffset - minDayOffset + 1;
  const denseLookup = span > 0 && span <= MAX_DENSE_OFFSET_SPAN;

  const usedPatterns = new Uint8Array(patterns.length);
  for (const template of templates) {
    if (template.serviceDayPatternIndex >= 0 && template.serviceDayPatternIndex < patterns.length) {
      usedPatterns[template.serviceDayPatternIndex] = 1;
    }
  }

  let maxPatternGapDays = 1;
  const nextActiveDayByPattern: Array<Int32Array | readonly number[]> = new Array(patterns.length);
  const prevActiveDayByPattern: Array<Int32Array | readonly number[]> = new Array(patterns.length);

  if (denseLookup) {
    const dateIndexBySlot = new Int32Array(span).fill(-1);
    for (let dateIndex = 0; dateIndex < dates.length; dateIndex += 1) {
      const slot = dateOffsets[dateIndex]! - minDayOffset;
      if (slot >= 0 && slot < span) {
        dateIndexBySlot[slot] = dateIndex;
      }
    }

    const emptyDense = new Int32Array(0);
    for (let patternIndex = 0; patternIndex < patterns.length; patternIndex += 1) {
      if (!usedPatterns[patternIndex]) {
        nextActiveDayByPattern[patternIndex] = emptyDense;
        prevActiveDayByPattern[patternIndex] = emptyDense;
        continue;
      }
      const pattern = patterns[patternIndex]!;
      const nextTable = new Int32Array(span);
      const prevTable = new Int32Array(span);

      let prevActive = NO_ACTIVE_DAY;
      for (let slot = 0; slot < span; slot += 1) {
        const dateIndex = dateIndexBySlot[slot]!;
        if (dateIndex >= 0 && isPatternActiveAtIndex(pattern, dateIndex)) {
          const offset = minDayOffset + slot;
          if (prevActive !== NO_ACTIVE_DAY && offset - prevActive > maxPatternGapDays) {
            maxPatternGapDays = offset - prevActive;
          }
          prevActive = offset;
        }
        prevTable[slot] = prevActive;
      }

      let nextActive = NO_ACTIVE_DAY;
      for (let slot = span - 1; slot >= 0; slot -= 1) {
        const dateIndex = dateIndexBySlot[slot]!;
        if (dateIndex >= 0 && isPatternActiveAtIndex(pattern, dateIndex)) {
          nextActive = minDayOffset + slot;
        }
        nextTable[slot] = nextActive;
      }

      nextActiveDayByPattern[patternIndex] = nextTable;
      prevActiveDayByPattern[patternIndex] = prevTable;
    }
  } else {
    const emptySparse: readonly number[] = [];
    for (let patternIndex = 0; patternIndex < patterns.length; patternIndex += 1) {
      if (!usedPatterns[patternIndex]) {
        nextActiveDayByPattern[patternIndex] = emptySparse;
        prevActiveDayByPattern[patternIndex] = emptySparse;
        continue;
      }
      const pattern = patterns[patternIndex]!;
      const activeOffsets: number[] = [];
      let prevActive = NO_ACTIVE_DAY;
      for (let dateIndex = 0; dateIndex < dates.length; dateIndex += 1) {
        if (!isPatternActiveAtIndex(pattern, dateIndex)) continue;
        const offset = dateOffsets[dateIndex]!;
        if (prevActive !== NO_ACTIVE_DAY && offset - prevActive > maxPatternGapDays) {
          maxPatternGapDays = offset - prevActive;
        }
        prevActive = offset;
        activeOffsets.push(offset);
      }
      nextActiveDayByPattern[patternIndex] = activeOffsets;
      prevActiveDayByPattern[patternIndex] = activeOffsets;
    }
  }

  return {
    activeDate,
    minDayOffset,
    maxDayOffset,
    maxPatternGapDays,
    templates,
    denseLookup,
    nextActiveDayByPattern,
    prevActiveDayByPattern,
  };
}

/**
 * 功能：查找给定开行模式在 `>= minDayOffset` 条件下的最早实际开行始发日偏移。
 * 副作用：无。
 */
export function findNextActiveDayOffset(
  calendar: TransferScheduleCalendar,
  patternIndex: number,
  minDayOffset: number,
): number | null {
  if (minDayOffset > calendar.maxDayOffset) return null;
  const entry = calendar.nextActiveDayByPattern[patternIndex];
  if (!entry || entry.length === 0) return null;
  if (calendar.denseLookup) {
    const slot = minDayOffset <= calendar.minDayOffset ? 0 : minDayOffset - calendar.minDayOffset;
    const value = (entry as Int32Array)[slot]!;
    return value === NO_ACTIVE_DAY ? null : value;
  }
  const offsets = entry as readonly number[];
  let left = 0;
  let right = offsets.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (offsets[mid]! < minDayOffset) left = mid + 1;
    else right = mid;
  }
  return left < offsets.length ? offsets[left]! : null;
}

/**
 * 功能：查找给定开行模式在 `<= maxDayOffset` 条件下的最晚实际开行始发日偏移（用于 LVT 反向搜索）。
 * 副作用：无。
 */
export function findPrevActiveDayOffset(
  calendar: TransferScheduleCalendar,
  patternIndex: number,
  maxDayOffset: number,
): number | null {
  if (maxDayOffset < calendar.minDayOffset) return null;
  const entry = calendar.prevActiveDayByPattern[patternIndex];
  if (!entry || entry.length === 0) return null;
  if (calendar.denseLookup) {
    const span = entry.length;
    const slot = maxDayOffset >= calendar.maxDayOffset ? span - 1 : maxDayOffset - calendar.minDayOffset;
    const value = (entry as Int32Array)[slot]!;
    return value === NO_ACTIVE_DAY ? null : value;
  }
  const offsets = entry as readonly number[];
  let left = 0;
  let right = offsets.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (offsets[mid]! <= maxDayOffset) left = mid + 1;
    else right = mid;
  }
  return left > 0 ? offsets[left - 1]! : null;
}
