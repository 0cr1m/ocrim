/** 列车开行日历与位图字典协议；按日期高效筛选车次，同时支持同车次多日期版本。 */

export const TRAIN_SERVICE_CALENDAR_ENCODING = 'date-bitmap-dictionary-v1';

export interface PublishedServiceCalendar {
  readonly defaultDate: string;
  readonly dates: readonly string[];
  readonly patterns: readonly string[];
}

export interface TrainServiceCalendarData {
  readonly defaultDate: string;
  readonly dates: readonly string[];
  readonly dateIndexByDate: ReadonlyMap<string, number>;
  readonly patterns: readonly string[];
}

export interface EncodeTrainServiceCalendarOptions {
  defaultDate?: string;
}

const RESERVED_ROOT_KEYS = new Set(['metadata', 'routeSegments', 'stationPinyinByName', 'serviceCalendar']);
const HEX_NIBBLES = '0123456789abcdef';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 校验 YYYY-MM-DD 格式及真实公历日期，拒绝 2026-02-30 等非法日历日期。 */
export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

/** 按 UTC 口径对合法 ISO 日期增减整数天，返回新 YYYY-MM-DD 字符串。 */
export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  if (!isValidIsoDate(isoDate) || !Number.isSafeInteger(deltaDays)) {
    throw new Error(`无效日期偏移参数: ${isoDate}, ${String(deltaDays)}`);
  }
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  return new Date(Date.UTC(year, month - 1, day + deltaDays)).toISOString().slice(0, 10);
}

/** 按 UTC 口径计算两个合法 ISO 日期的天数差（`targetIsoDate - baseIsoDate`）。 */
export function diffIsoDays(targetIsoDate: string, baseIsoDate: string): number {
  if (!isValidIsoDate(targetIsoDate) || !isValidIsoDate(baseIsoDate)) {
    throw new Error(`无效日期差参数: ${targetIsoDate}, ${baseIsoDate}`);
  }
  const toUtcDays = (iso: string): number => Date.UTC(
    Number(iso.slice(0, 4)),
    Number(iso.slice(5, 7)) - 1,
    Number(iso.slice(8, 10)),
  ) / 86_400_000;
  return Math.round(toUtcDays(targetIsoDate) - toUtcDays(baseIsoDate));
}

/** 接受规范车次 ID 或带正整数变体后缀的字典键（如 CR:G13#2）。 */
export function isValidTrainScheduleEntryKey(entryKey: string, trainId: string): boolean {
  if (entryKey === trainId) return true;
  if (!entryKey.startsWith(`${trainId}#`)) return false;
  return /^[1-9]\d*$/.test(entryKey.slice(trainId.length + 1));
}

function normalizeDateToken(value: unknown, contextLabel: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${contextLabel} 包含无效日期: ${String(value)}`);
  }
  const trimmed = value.trim();
  const iso = /^\d{8}$/.test(trimmed)
    ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6)}`
    : trimmed;
  if (!isValidIsoDate(iso)) {
    throw new Error(`${contextLabel} 包含无效日期: ${value}`);
  }
  return iso;
}

function parseHexNibble(charCode: number): number {
  if (charCode >= 48 && charCode <= 57) return charCode - 48;
  if (charCode >= 97 && charCode <= 102) return charCode - 87;
  return -1;
}

function assertValidBitmapPattern(pattern: unknown, dateCount: number, contextLabel: string): asserts pattern is string {
  const expectedLength = Math.ceil(dateCount / 4);
  if (typeof pattern !== 'string' || pattern.length !== expectedLength) {
    throw new Error(`${contextLabel} 位图长度必须为 ${expectedLength}`);
  }
  for (let index = 0; index < pattern.length; index++) {
    const nibble = parseHexNibble(pattern.charCodeAt(index));
    if (nibble < 0) {
      throw new Error(`${contextLabel} 位图只能包含小写十六进制字符`);
    }
    if (index === pattern.length - 1) {
      const usedBits = dateCount % 4;
      if (usedBits !== 0 && (nibble & (~((1 << usedBits) - 1) & 0xf)) !== 0) {
        throw new Error(`${contextLabel} 位图尾部未用高位必须为 0`);
      }
    }
  }
}

/** 判断小端半字节十六进制位图在指定日期索引是否置位。 */
export function isPatternActiveAtIndex(pattern: string, dateIndex: number): boolean {
  const charIndex = dateIndex >> 2;
  if (charIndex < 0 || charIndex >= pattern.length) return false;
  const nibble = parseHexNibble(pattern.charCodeAt(charIndex));
  return nibble >= 0 && ((nibble >> (dateIndex & 3)) & 1) === 1;
}

/** 判断两个等长开行位图是否存在任意重叠日期。 */
export function doPatternsOverlap(leftPattern: string, rightPattern: string): boolean {
  const length = Math.min(leftPattern.length, rightPattern.length);
  for (let index = 0; index < length; index++) {
    const left = parseHexNibble(leftPattern.charCodeAt(index));
    const right = parseHexNibble(rightPattern.charCodeAt(index));
    if (left >= 0 && right >= 0 && (left & right) !== 0) return true;
  }
  return false;
}

/** 将激活日期下标集合编码为定长小端半字节十六进制位图。 */
export function encodeServiceBitmap(activeIndices: Iterable<number>, dateCount: number): string {
  if (!Number.isSafeInteger(dateCount) || dateCount <= 0) {
    throw new Error('开行日历日期数必须为正整数');
  }
  const nibbles = new Uint8Array(Math.ceil(dateCount / 4));
  for (const index of activeIndices) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= dateCount) {
      throw new Error(`开行日期下标越界: ${String(index)}`);
    }
    nibbles[index >> 2] = nibbles[index >> 2]! | (1 << (index & 3));
  }
  let encoded = '';
  for (let index = 0; index < nibbles.length; index++) {
    encoded += HEX_NIBBLES[nibbles[index]!]!;
  }
  return encoded;
}

/** 将位图还原为按日历顺序排列的 YYYY-MM-DD 日期列表。 */
export function decodeServiceBitmapDates(pattern: string, dates: readonly string[]): string[] {
  assertValidBitmapPattern(pattern, dates.length, '开行日历模式');
  const activeDates: string[] = [];
  for (let index = 0; index < dates.length; index++) {
    if (isPatternActiveAtIndex(pattern, index)) activeDates.push(dates[index]!);
  }
  return activeDates;
}

/**
 * 功能：校验时刻表根对象的开行日历声明与位图字典，返回只读描述；旧单日格式返回 null。
 * 副作用：无；不修改或复制调用方输入。
 */
export function prepareTrainServiceCalendar(dataRoot: unknown): TrainServiceCalendarData | null {
  if (!isRecord(dataRoot)) return null;
  const metadata = isRecord(dataRoot.metadata) ? dataRoot.metadata : undefined;
  const encoding = metadata?.serviceCalendarEncoding;
  if (encoding === undefined) {
    if (Object.hasOwn(dataRoot, 'serviceCalendar')) {
      throw new Error('列车开行日历必须声明 serviceCalendarEncoding');
    }
    return null;
  }
  if (encoding !== TRAIN_SERVICE_CALENDAR_ENCODING) {
    throw new Error(`未知列车开行日历编码: ${String(encoding)}`);
  }
  const calendar = dataRoot.serviceCalendar;
  if (!isRecord(calendar)) {
    throw new Error('列车开行日历 serviceCalendar 必须是对象');
  }
  const { defaultDate, dates, patterns } = calendar;
  if (!Array.isArray(dates) || dates.length === 0) {
    throw new Error('列车开行日历 dates 必须是非空日期数组');
  }
  const dateIndexByDate = new Map<string, number>();
  let previousDate = '';
  for (let index = 0; index < dates.length; index++) {
    const date = dates[index];
    if (!isValidIsoDate(date)) {
      throw new Error(`列车开行日历第 ${index + 1} 个日期无效: ${String(date)}`);
    }
    if (previousDate && date <= previousDate) {
      throw new Error(`列车开行日历 dates 必须严格升序且不重复: ${date}`);
    }
    previousDate = date;
    dateIndexByDate.set(date, index);
  }
  if (!isValidIsoDate(defaultDate) || !dateIndexByDate.has(defaultDate)) {
    throw new Error(`列车开行日历 defaultDate 必须在 dates 内: ${String(defaultDate)}`);
  }
  if (!Array.isArray(patterns)) {
    throw new Error('列车开行日历 patterns 必须是数组');
  }
  for (let index = 0; index < patterns.length; index++) {
    assertValidBitmapPattern(patterns[index], dates.length, `列车开行日历第 ${index + 1} 个模式`);
  }
  return Object.freeze({
    defaultDate,
    dates: dates as readonly string[],
    dateIndexByDate,
    patterns: patterns as readonly string[],
  });
}

/** 校验车次的 serviceDays 字典下标，并判断该车次在目标日期索引是否开行。 */
export function isTrainActiveOnDate(
  serviceDays: unknown,
  calendar: TrainServiceCalendarData,
  dateIndex: number,
  contextLabel = '车次',
): boolean {
  if (typeof serviceDays !== 'number' || !Number.isSafeInteger(serviceDays)
    || serviceDays < 0 || serviceDays >= calendar.patterns.length) {
    throw new Error(`${contextLabel} 的 serviceDays 必须是日历模式字典内的非负安全整数`);
  }
  return isPatternActiveAtIndex(calendar.patterns[serviceDays]!, dateIndex);
}

function readServiceWeekdays(value: unknown, contextLabel: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 0x7f) {
    throw new Error(`${contextLabel} 的 serviceWeekdays 必须是 0..127 之间的整数`);
  }
  return value;
}

/**
 * 功能：将车次上的 rundays / serviceWeekdays 编码为共享开行日历位图字典，并移除冗长的原始日期数组。
 * 输入：未编码开行日历的时刻表根对象与可选默认日期。
 * 输出：新根对象、metadata、serviceCalendar 与带整数 serviceDays 引用的车次记录；无日期来源字段时原样返回浅拷贝。
 * 边界与异常：同 canonical id 在同一天有重叠开行记录时抛错；不修改调用方输入。
 */
export function encodeTrainServiceCalendar(
  dataRoot: unknown,
  options: EncodeTrainServiceCalendarOptions = {},
): Record<string, unknown> {
  if (!isRecord(dataRoot)) {
    throw new Error('列车开行日历编码输入必须是对象');
  }
  const metadata = isRecord(dataRoot.metadata) ? dataRoot.metadata : {};
  if (metadata.serviceCalendarEncoding !== undefined || Object.hasOwn(dataRoot, 'serviceCalendar')) {
    throw new Error('列车开行日历编码输入不能已包含 serviceCalendar');
  }

  let hasExplicitScheduleInfo = false;
  const dateSet = new Set<string>();
  const normalizedRundaysByKey = new Map<string, string[]>();
  const weekdaysByKey = new Map<string, number>();

  for (const [entryKey, value] of Object.entries(dataRoot)) {
    if (RESERVED_ROOT_KEYS.has(entryKey)) continue;
    if (!isRecord(value) || !Array.isArray(value.stops)) continue;
    if (value.rundays !== undefined) {
      if (!Array.isArray(value.rundays)) {
        throw new Error(`车次 ${entryKey} 的 rundays 必须是日期数组`);
      }
      hasExplicitScheduleInfo = true;
      const uniqueDates = [...new Set(value.rundays.map((item) => normalizeDateToken(item, `车次 ${entryKey}`)))].sort();
      normalizedRundaysByKey.set(entryKey, uniqueDates);
      for (const date of uniqueDates) dateSet.add(date);
    }
    const weekdays = readServiceWeekdays(value.serviceWeekdays, `车次 ${entryKey}`);
    if (weekdays !== undefined) {
      hasExplicitScheduleInfo = true;
      weekdaysByKey.set(entryKey, weekdays);
    }
  }

  const candidateDefaultDate = options.defaultDate
    ?? (typeof metadata.trainScheduleDate === 'string' ? metadata.trainScheduleDate : undefined);
  if (!hasExplicitScheduleInfo) {
    return { ...dataRoot };
  }
  if (!isValidIsoDate(candidateDefaultDate)) {
    throw new Error('编码列车开行日历需要有效的默认日期（YYYY-MM-DD）');
  }
  dateSet.add(candidateDefaultDate);
  const dates = [...dateSet].sort();
  const dateIndexByDate = new Map(dates.map((date, index) => [date, index] as const));
  const weekdaysForDates = dates.map((date) => new Date(`${date}T00:00:00Z`).getUTCDay());
  const allIndices = dates.map((_, index) => index);

  const patterns: string[] = [];
  const patternIndexByHex = new Map<string, number>();
  const registerPattern = (indices: Iterable<number>): number => {
    const hex = encodeServiceBitmap(indices, dates.length);
    let index = patternIndexByHex.get(hex);
    if (index === undefined) {
      index = patterns.length;
      patternIndexByHex.set(hex, index);
      patterns.push(hex);
    }
    return index;
  };

  const seenBitmapsByTrainId = new Map<string, string[]>();
  const output: Record<string, unknown> = {
    ...dataRoot,
    metadata: {
      ...metadata,
      trainScheduleDate: candidateDefaultDate,
      serviceDateRange: [dates[0]!, dates[dates.length - 1]!],
      serviceCalendarEncoding: TRAIN_SERVICE_CALENDAR_ENCODING,
    },
    serviceCalendar: {
      defaultDate: candidateDefaultDate,
      dates,
      patterns,
    },
  };

  for (const [entryKey, value] of Object.entries(dataRoot)) {
    if (RESERVED_ROOT_KEYS.has(entryKey)) continue;
    if (!isRecord(value) || !Array.isArray(value.stops)) continue;
    const trainId = typeof value.id === 'string' ? value.id : entryKey;
    if (!isValidTrainScheduleEntryKey(entryKey, trainId)) {
      throw new Error(`车次字典 key 必须等于 id 或其变体键: ${entryKey} !== ${trainId}`);
    }

    let indices: number[];
    const rundays = normalizedRundaysByKey.get(entryKey);
    const weekdays = weekdaysByKey.get(entryKey);
    if (rundays !== undefined) {
      indices = rundays.map((date) => dateIndexByDate.get(date)!);
    } else if (weekdays !== undefined) {
      indices = [];
      for (let index = 0; index < weekdaysForDates.length; index++) {
        if (((weekdays >> weekdaysForDates[index]!) & 1) === 1) indices.push(index);
      }
    } else {
      indices = allIndices;
    }

    const patternIndex = registerPattern(indices);
    const patternHex = patterns[patternIndex]!;
    const existingBitmaps = seenBitmapsByTrainId.get(trainId) ?? [];
    for (const previousHex of existingBitmaps) {
      if (doPatternsOverlap(previousHex, patternHex)) {
        throw new Error(`车次 ${trainId} 存在重叠的开行日期`);
      }
    }
    existingBitmaps.push(patternHex);
    seenBitmapsByTrainId.set(trainId, existingBitmaps);

    const { rundays: _rundays, serviceWeekdays: _serviceWeekdays, ...restFields } = value;
    output[entryKey] = {
      ...restFields,
      serviceDays: patternIndex,
    };
  }

  return output;
}
