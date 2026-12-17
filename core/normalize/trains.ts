import { finishSteps } from '../internal/cooperative.ts';
import { decodeTrainRoute, prepareTrainRoutesSteps } from '../codecs/trainRouteSegments.ts';
import {
  decodeServiceBitmapDates,
  isPatternActiveAtIndex,
  isTrainActiveOnDate,
  isValidIsoDate,
  isValidTrainScheduleEntryKey,
  prepareTrainServiceCalendar,
  shiftIsoDate,
  type TrainServiceCalendarData,
} from '../codecs/trainServiceCalendar.ts';
import {
  buildTransferScheduleCalendar,
  type TransferScheduleCalendar,
  type TransferScheduleTemplate,
} from '../transfer/calendar.ts';

import type {
  StationPinyinAliases, StationPinyinByNameMap, StationsByIdMap, RouteResult, TrainRecord, TrainStop,
} from '../types.ts';

import { getTrainSearchNames, normalizeTrainIdentity } from '../rules/trainIdentity.ts';

import type { PublishedTrainRoutePaths } from '../codecs/trainRouteEncoding.ts';

const MINUTES_PER_DAY = 24 * 60;
const MAX_CROSS_DAY_LOOKBACK = 7;

/** 发布时刻表的停站；运行时分钟值由规范化函数单独生成。 */
export type RawTrainStop = {
  station: string;
  stationId: string;
  arrive?: string | number;
  leave?: string | number;
  cityName?: string;
};

export type RawTrainRoute = Omit<RouteResult, 'paths' | 'dists'> & {
  paths: PublishedTrainRoutePaths | number[];
  dists?: number[];
};

export type RawTrainRecord = Partial<Omit<TrainRecord, 'stops' | 'highSpeed' | 'route'>> & {
  stops?: RawTrainStop[];
  highSpeed?: number | boolean;
  route?: RawTrainRoute | null;
  [key: string]: unknown;
};

export type RawTrainScheduleMap = Record<string, RawTrainRecord | null | undefined>;

type ClassifiedTrainService = {
  network: string;
  highSpeed: 0 | 1;
  level: string;
  prefix?: string;
  filterKeys?: string[];
  validationMaxSpeedKmh?: number;
  rolloverMaxSpeedKmh: number;
};

type TrainServiceClassifier = (
  name: string,
  train: { readonly network: string; readonly type?: string },
  serviceDate?: string,
) => ClassifiedTrainService;

function normalizeScheduleDateToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const isoDate = /^\d{8}$/.test(trimmed)
    ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`
    : trimmed;
  return isValidIsoDate(isoDate) ? isoDate : null;
}

function readEarliestRundayDate(train: RawTrainRecord): string | undefined {
  const rawRundays = train.rundays;
  if (!Array.isArray(rawRundays) || rawRundays.length === 0) return undefined;
  let earliest: string | undefined;
  for (const token of rawRundays) {
    const isoDate = normalizeScheduleDateToken(token);
    if (isoDate && (earliest === undefined || isoDate < earliest)) {
      earliest = isoDate;
    }
  }
  return earliest;
}

function isSameClassifiedTrainService(
  baseRecord: Omit<TrainRecord, 'id' | 'serviceDayOffsets' | 'serviceOriginDates'>,
  nextService: ClassifiedTrainService,
): boolean {
  if (
    baseRecord.network !== nextService.network
    || baseRecord.highSpeed !== nextService.highSpeed
    || baseRecord.level !== nextService.level
    || baseRecord.prefix !== nextService.prefix
    || baseRecord.validationMaxSpeedKmh !== nextService.validationMaxSpeedKmh
    || baseRecord.rolloverMaxSpeedKmh !== nextService.rolloverMaxSpeedKmh
  ) {
    return false;
  }
  const baseKeys = baseRecord.filterKeys ?? [];
  const nextKeys = nextService.filterKeys ?? [];
  if (baseKeys.length !== nextKeys.length) return false;
  for (let index = 0; index < baseKeys.length; index += 1) {
    if (baseKeys[index] !== nextKeys[index]) return false;
  }
  return true;
}

interface NormalizeTrainScheduleOptions {
  warnLog?: (message: string) => void;
  date?: string;
}

const RESERVED_SCHEDULE_KEYS = new Set(['metadata', 'routeSegments', 'stationPinyinByName', 'serviceCalendar']);

/**
 * 功能：读取发布车次数据中的可选车站拼音索引。
 * 副作用：无；缺失或非法条目会被忽略。
 * @param {RawTrainScheduleMap} data
 * @returns {StationPinyinByNameMap}
 */
function normalizeStationPinyinByName(data: RawTrainScheduleMap): StationPinyinByNameMap {
  const output: StationPinyinByNameMap = new Map();
  const rawValue = (data as Record<string, unknown>).stationPinyinByName;
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) return output;

  Object.entries(rawValue).forEach(([stationName, aliases]) => {
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return;
    const rawAliases = aliases as Record<string, unknown>;
    const full = typeof rawAliases.full === 'string' ? rawAliases.full.trim() : '';
    const initials = typeof rawAliases.initials === 'string' ? rawAliases.initials.trim() : '';
    if (!stationName.trim() || (!full && !initials)) return;
    const normalizedAliases: StationPinyinAliases = {};
    if (full) normalizedAliases.full = full;
    if (initials) normalizedAliases.initials = initials;
    output.set(stationName, normalizedAliases);
  });
  return output;
}

/**
 * 功能：将 1/2 位小时和 2 位分钟的时钟字符串转为当天分钟数，数值分钟保持原值。
 * 副作用：无；字符串首尾空白会被忽略。
 * 边界：字符串小时限 0..23、分钟限 0..59；非法格式或非有限数值返回 NaN。
 * @param {string | number} time
 * @returns {number}
 */
export function timeToMinutes(time: string | number): number {
  if (typeof time === 'number') return Number.isFinite(time) ? time : NaN;
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(time).trim());
  if (!match) return NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : NaN;
}

interface ArrivalDayInput {
  currentDay: number;
  previousLeave: number;
  arrivalClock: number;
  distanceKm: number;
  maximumSpeedKmh: number;
}

/**
 * 功能：求跨午夜到达的最小整数天偏移，保持原速度谓词的浮点边界。
 * 输入：当前天偏移、前站离开分钟、原始到达分钟、站间距离 km 和跨日限速 km/h。
 * 输出：不小于当前值的整数天偏移；没有跨日需求时原样返回。
 * 副作用：无；先计算实数下界，再以原谓词至多向前/后修正一天，不逐日循环。
 * 边界：非法参数、无法精确表示的整数天偏移或边界修正失败时抛错；不设业务天数上限。
 */
export function resolveArrivalDay({ currentDay, previousLeave, arrivalClock, distanceKm, maximumSpeedKmh }: ArrivalDayInput): number {
  if (!Number.isSafeInteger(currentDay) || currentDay < 0
    || !Number.isFinite(previousLeave) || !Number.isFinite(arrivalClock)
    || !Number.isFinite(distanceKm) || distanceKm < 0
    || !Number.isFinite(maximumSpeedKmh) || maximumSpeedKmh <= 0) {
    throw new Error('跨午夜时间计算参数无效');
  }
  /** 保留旧除法/乘法次序及尚未到达前站时刻的速度哨兵，避免改变临界判断。 */
  const needsAnotherDay = (day: number): boolean => {
    const right = arrivalClock + day * MINUTES_PER_DAY;
    if (!Number.isFinite(right)) throw new Error('跨午夜到达分钟无法表示');
    if (previousLeave > right) return 3e8 > maximumSpeedKmh;
    return distanceKm / (right - previousLeave + 2) * 60 > maximumSpeedKmh;
  };
  if (!needsAnotherDay(currentDay)) return currentDay;
  const minimumDuration = Math.max(0, distanceKm / maximumSpeedKmh * 60 - 2);
  let day = Math.max(currentDay + 1, Math.ceil((previousLeave - arrivalClock + minimumDuration) / MINUTES_PER_DAY));
  if (!Number.isSafeInteger(day)) throw new Error('跨午夜天偏移无法精确表示');
  if (needsAnotherDay(day)) day += 1;
  if (day > currentDay + 1 && !needsAnotherDay(day - 1)) day -= 1;
  if (!Number.isSafeInteger(day) || needsAnotherDay(day)
    || (day > currentDay && !needsAnotherDay(day - 1))) {
    throw new Error('跨午夜时间的浮点边界无法确定');
  }
  return day;
}

/**
 * 功能：复制停站并将时刻转换为分钟，首末站沿用单边时刻。
 * 输入：原始停站与用于错误定位的车次 ID。输出：独立的运行时停站数组。
 * 副作用：无；不修改下载或发布对象。
 * 边界与异常：缺失或非有限时刻立即抛错，避免进入跨午夜计算后无限循环。
 */
function createInitialTrainStops(stops: RawTrainStop[], trainId: string): TrainStop[] {
  return stops.map((stop, index): TrainStop => {
    const arriveInput = (index === 0 ? stop.leave : stop.arrive) ?? stop.arrive ?? stop.leave ?? '';
    const leaveInput = (index === stops.length - 1 ? stop.arrive : stop.leave) ?? stop.leave ?? stop.arrive ?? '';
    const arrive = timeToMinutes(arriveInput);
    const leave = timeToMinutes(leaveInput);
    if (!Number.isFinite(arrive) || !Number.isFinite(leave)) {
      throw new Error(`车次 ${trainId} 第 ${index + 1} 个停靠点的到发时间无效`);
    }
    return {
      ...stop,
      arrive,
      leave,
    };
  });
}

/**
 * 功能：标准化原始时刻表并建立车次索引。
 * 副作用：无；train、stops 及分钟值只写入新运行时对象。
 * @param {RawTrainScheduleMap} data
 * @param {import('../types.ts').StationsByIdMap} stationsById
 * @param {(name: string, train: { network: string, type?: string }) => {
 *   network: string,
 *   highSpeed: 0 | 1,
 *   level: string,
 *   prefix?: string,
 *   filterKeys?: string[],
 *   validationMaxSpeedKmh?: number,
 *   rolloverMaxSpeedKmh: number,
 * }} classifyTrainService
 * @param {{ warnLog?: (message: string) => void }} [options]
 * @returns {{ trainsMap: Map<string, import('../types.ts').TrainRecord>, trainIdsByName: Map<string, string[]>, stationPinyinByName: import('../types.ts').StationPinyinByNameMap }}
 */
export interface MultiDateTrainTemplate {
  readonly canonicalId: string;
  readonly entryKey: string;
  readonly serviceDayPatternIndex: number;
  readonly daySpan: number;
  readonly serviceOperatingDates: readonly string[];
  /** 生成 baseRecord 分类字段时所用的基准开行日期。 */
  readonly classificationDate?: string;
  /** 已规范化的车次共享字段（不含随激活日期变化的 id / serviceDayOffsets / serviceOriginDates）。 */
  readonly baseRecord: Omit<TrainRecord, 'id' | 'serviceDayOffsets' | 'serviceOriginDates'>;
}

export interface MultiDateScheduleStore {
  readonly serviceCalendar: TrainServiceCalendarData;
  readonly stationPinyinByName: StationPinyinByNameMap;
  readonly operatingDatesByPattern: readonly (readonly string[])[];
  readonly multiVariantCanonicalIds: ReadonlySet<string>;
  readonly templates: readonly MultiDateTrainTemplate[];
}

export type NormalizedTrainScheduleData = {
  trainsMap: Map<string, TrainRecord>;
  trainIdsByName: Map<string, string[]>;
  stationPinyinByName: StationPinyinByNameMap;
  activeDate?: string;
  availableDates?: string[];
  trainVariantsByCanonicalId?: Map<string, TrainRecord[]>;
  transferCalendar?: TransferScheduleCalendar;
  multiDateStore?: MultiDateScheduleStore;
};

/**
 * 功能：基于已规范化的多日时刻表模板仓库，在内存中按目标日期物化当日索引、变体列表与换乘日历。
 * 副作用：无；不修改 store 或共享的 baseRecord 嵌套字段。
 */
export function materializeMultiDateSchedule(
  store: MultiDateScheduleStore,
  requestedDate?: string,
  options: { freezeMaterialized?: boolean; classifyTrainService?: TrainServiceClassifier } = {},
): NormalizedTrainScheduleData {
  const { serviceCalendar, stationPinyinByName, multiVariantCanonicalIds, templates } = store;
  const freezeMaterialized = options.freezeMaterialized === true;
  const reclassifyTrainService = options.classifyTrainService;
  const activeDate = requestedDate ?? serviceCalendar.defaultDate;
  const resolvedIndex = serviceCalendar.dateIndexByDate.get(activeDate);
  if (resolvedIndex === undefined) {
    throw new RangeError(`时刻表不包含日期 ${activeDate}`);
  }
  const availableDates = [...serviceCalendar.dates];
  const lookbackEntries: Array<{ offset: number; originDate: string; dateIndex: number }> = [];
  for (let offset = 0; offset <= MAX_CROSS_DAY_LOOKBACK; offset += 1) {
    const originDate = offset === 0 ? activeDate : shiftIsoDate(activeDate, -offset);
    const dateIndex = serviceCalendar.dateIndexByDate.get(originDate);
    if (dateIndex !== undefined) {
      lookbackEntries.push({ offset, originDate, dateIndex });
    }
  }
  const firstFutureDateByPattern = new Array<string | null>(serviceCalendar.patterns.length).fill(null);
  for (let patternIndex = 0; patternIndex < serviceCalendar.patterns.length; patternIndex += 1) {
    const pattern = serviceCalendar.patterns[patternIndex]!;
    for (let dateIndex = resolvedIndex + 1; dateIndex < serviceCalendar.dates.length; dateIndex += 1) {
      if (isPatternActiveAtIndex(pattern, dateIndex)) {
        firstFutureDateByPattern[patternIndex] = serviceCalendar.dates[dateIndex]!;
        break;
      }
    }
  }

  type CalendarTrainCandidate = {
    template: MultiDateTrainTemplate;
    offsets: number[];
    originDates: string[];
  };
  type FutureTransferCandidate = {
    template: MultiDateTrainTemplate;
    firstFutureDate: string;
  };
  type PastVariantCandidate = {
    template: MultiDateTrainTemplate;
    firstOperatingDate: string;
  };
  const candidatesByCanonicalId = new Map<string, CalendarTrainCandidate[]>();
  const futureOnlyCandidatesByCanonicalId = new Map<string, FutureTransferCandidate[]>();
  const pastOnlyVariantsByCanonicalId = new Map<string, PastVariantCandidate[]>();
  const claimedOriginDatesByCanonicalId = new Map<string, Set<string>>();

  for (const template of templates) {
    const pattern = serviceCalendar.patterns[template.serviceDayPatternIndex]!;
    const matched: Array<{ offset: number; originDate: string }> = [];
    for (const entry of lookbackEntries) {
      if (entry.offset > template.daySpan) break;
      if (isPatternActiveAtIndex(pattern, entry.dateIndex)) {
        matched.push({ offset: entry.offset, originDate: entry.originDate });
      }
    }
    if (template.daySpan > MAX_CROSS_DAY_LOOKBACK) {
      for (let offset = MAX_CROSS_DAY_LOOKBACK + 1; offset <= template.daySpan; offset += 1) {
        const originDate = shiftIsoDate(activeDate, -offset);
        const dateIndex = serviceCalendar.dateIndexByDate.get(originDate);
        if (dateIndex !== undefined && isPatternActiveAtIndex(pattern, dateIndex)) {
          matched.push({ offset, originDate });
        }
      }
    }
    const firstFutureDate = firstFutureDateByPattern[template.serviceDayPatternIndex] ?? null;
    const isMultiVariant = multiVariantCanonicalIds.has(template.canonicalId);
    if (matched.length > 0) {
      let claimed = claimedOriginDatesByCanonicalId.get(template.canonicalId);
      if (!claimed) {
        claimed = new Set<string>();
        claimedOriginDatesByCanonicalId.set(template.canonicalId, claimed);
      }
      for (const item of matched) {
        if (claimed.has(item.originDate)) {
          throw new Error(`车次 ${template.canonicalId} 在 ${item.originDate} 存在重复开行记录`);
        }
        claimed.add(item.originDate);
      }
      const group = candidatesByCanonicalId.get(template.canonicalId) ?? [];
      group.push({
        template,
        offsets: matched.map((item) => item.offset),
        originDates: matched.map((item) => item.originDate),
      });
      candidatesByCanonicalId.set(template.canonicalId, group);
    } else if (firstFutureDate) {
      const futureGroup = futureOnlyCandidatesByCanonicalId.get(template.canonicalId) ?? [];
      futureGroup.push({ template, firstFutureDate });
      futureOnlyCandidatesByCanonicalId.set(template.canonicalId, futureGroup);
    } else if (isMultiVariant && template.serviceOperatingDates.length > 0) {
      const pastGroup = pastOnlyVariantsByCanonicalId.get(template.canonicalId) ?? [];
      pastGroup.push({ template, firstOperatingDate: template.serviceOperatingDates[0]! });
      pastOnlyVariantsByCanonicalId.set(template.canonicalId, pastGroup);
    }
  }

  const createMaterializedRecord = (
    template: MultiDateTrainTemplate,
    instanceId: string,
    classificationDate?: string,
    offsets?: number[],
    originDates?: string[],
  ): TrainRecord => {
    if (freezeMaterialized) {
      if (offsets) Object.freeze(offsets);
      if (originDates) Object.freeze(originDates);
    }
    let serviceOverride: ClassifiedTrainService | undefined;
    if (
      reclassifyTrainService
      && classificationDate !== undefined
      && classificationDate !== template.classificationDate
    ) {
      const nextService = reclassifyTrainService(
        template.baseRecord.name,
        typeof template.baseRecord.type === 'string'
          ? { network: template.baseRecord.network, type: template.baseRecord.type }
          : { network: template.baseRecord.network },
        classificationDate,
      );
      if (nextService.network !== template.baseRecord.network) {
        throw new Error(`车次 ${instanceId} 的分类网络与身份网络不一致`);
      }
      if (!isSameClassifiedTrainService(template.baseRecord, nextService)) {
        if (freezeMaterialized && nextService.filterKeys) {
          Object.freeze(nextService.filterKeys);
        }
        serviceOverride = nextService;
      }
    }
    const record: TrainRecord = {
      ...template.baseRecord,
      ...(serviceOverride ?? {}),
      id: instanceId,
      ...(offsets ? { serviceDayOffsets: offsets } : {}),
      ...(originDates ? { serviceOriginDates: originDates } : {}),
    };
    return freezeMaterialized ? Object.freeze(record) : record;
  };

  const trainsMap = new Map<string, TrainRecord>();
  const trainIdsByName = new Map<string, string[]>();
  const transferTemplates: TransferScheduleTemplate[] = [];
  const variantsAccumulator = new Map<string, TrainRecord[]>();
  const pushVariantIfMulti = (canonicalId: string, record: TrainRecord): void => {
    if (!multiVariantCanonicalIds.has(canonicalId)) return;
    const list = variantsAccumulator.get(canonicalId) ?? [];
    list.push(record);
    variantsAccumulator.set(canonicalId, list);
  };

  for (const [canonicalId, group] of candidatesByCanonicalId) {
    group.sort((left, right) => (left.offsets[0] ?? 0) - (right.offsets[0] ?? 0));
    const needsDisambiguation = group.length > 1;
    for (const candidate of group) {
      const instanceId = needsDisambiguation
        ? `${canonicalId}@${candidate.originDates[0]!}`
        : canonicalId;
      const record = createMaterializedRecord(
        candidate.template,
        instanceId,
        candidate.originDates[0],
        candidate.offsets,
        candidate.originDates,
      );
      trainsMap.set(instanceId, record);
      getTrainSearchNames(record.name, record.numberFull).forEach((name) => {
        const trainIds = trainIdsByName.get(name) || [];
        if (!trainIds.includes(instanceId)) trainIds.push(instanceId);
        trainIdsByName.set(name, trainIds);
      });
      transferTemplates.push({
        train: record,
        trainId: instanceId,
        serviceDayPatternIndex: candidate.template.serviceDayPatternIndex,
      });
      pushVariantIfMulti(canonicalId, record);
    }
  }
  for (const [canonicalId, futureGroup] of futureOnlyCandidatesByCanonicalId) {
    futureGroup.sort((left, right) => left.firstFutureDate.localeCompare(right.firstFutureDate));
    const hasConflict = candidatesByCanonicalId.has(canonicalId)
      || pastOnlyVariantsByCanonicalId.has(canonicalId)
      || futureGroup.length > 1;
    for (const candidate of futureGroup) {
      const futureTrainId = hasConflict
        ? `${canonicalId}@${candidate.firstFutureDate}`
        : canonicalId;
      const record = createMaterializedRecord(candidate.template, futureTrainId, candidate.firstFutureDate);
      transferTemplates.push({
        train: record,
        trainId: futureTrainId,
        serviceDayPatternIndex: candidate.template.serviceDayPatternIndex,
      });
      pushVariantIfMulti(canonicalId, record);
    }
  }
  for (const [canonicalId, pastGroup] of pastOnlyVariantsByCanonicalId) {
    pastGroup.sort((left, right) => left.firstOperatingDate.localeCompare(right.firstOperatingDate));
    for (const candidate of pastGroup) {
      const record = createMaterializedRecord(
        candidate.template,
        `${canonicalId}@${candidate.firstOperatingDate}`,
        candidate.firstOperatingDate,
      );
      pushVariantIfMulti(canonicalId, record);
    }
  }

  if (freezeMaterialized) {
    for (const trainIds of trainIdsByName.values()) {
      Object.freeze(trainIds);
    }
  }

  let trainVariantsByCanonicalId: Map<string, TrainRecord[]> | undefined;
  if (variantsAccumulator.size > 0) {
    trainVariantsByCanonicalId = new Map<string, TrainRecord[]>();
    for (const [canonicalId, list] of variantsAccumulator) {
      if (list.length < 2) continue;
      list.sort((left, right) => (
        (left.serviceOperatingDates?.[0] ?? '').localeCompare(right.serviceOperatingDates?.[0] ?? '')
        || left.id.localeCompare(right.id)
      ));
      trainVariantsByCanonicalId.set(canonicalId, freezeMaterialized ? (Object.freeze(list) as TrainRecord[]) : list);
    }
    if (trainVariantsByCanonicalId.size === 0) trainVariantsByCanonicalId = undefined;
  }

  const transferCalendar = buildTransferScheduleCalendar(serviceCalendar, activeDate, transferTemplates);
  return {
    trainsMap,
    trainIdsByName,
    stationPinyinByName,
    activeDate,
    availableDates,
    ...(trainVariantsByCanonicalId ? { trainVariantsByCanonicalId } : {}),
    transferCalendar,
    multiDateStore: store,
  };
}

export function normalizeTrainScheduleData(
  data: RawTrainScheduleMap,
  stationsById: StationsByIdMap,
  classifyTrainService: TrainServiceClassifier,
  options: NormalizeTrainScheduleOptions = {},
): NormalizedTrainScheduleData {
  return finishSteps(normalizeTrainScheduleSteps(data, stationsById, classifyTrainService, options));
}

export function* normalizeTrainScheduleSteps(
  data: RawTrainScheduleMap,
  stationsById: StationsByIdMap,
  classifyTrainService: TrainServiceClassifier,
  options: NormalizeTrainScheduleOptions = {},
  // 仅内部异步所有权边界使用，普通纯规范化不消费调用方输入。
  consumeOwnedInput = false,
): Generator<void, NormalizedTrainScheduleData> {
  const trainsMap = new Map<string, TrainRecord>();
  const trainIdsByName = new Map<string, string[]>();
  const routeReader = yield* prepareTrainRoutesSteps(data || {});
  const serviceCalendar = prepareTrainServiceCalendar(data || {});
  const stationPinyinByName = normalizeStationPinyinByName(data);

  let activeDate: string | undefined;
  let availableDates: string[] | undefined;
  let operatingDatesByPattern: Array<readonly string[]> | null = null;
  const multiVariantCanonicalIds = new Set<string>();
  const dataKeys = Object.keys(data || {});
  if (serviceCalendar) {
    activeDate = options.date ?? serviceCalendar.defaultDate;
    const resolvedIndex = serviceCalendar.dateIndexByDate.get(activeDate);
    if (resolvedIndex === undefined) {
      throw new RangeError(`时刻表不包含日期 ${activeDate}`);
    }
    availableDates = [...serviceCalendar.dates];
    operatingDatesByPattern = new Array<readonly string[]>(serviceCalendar.patterns.length);
    for (let patternIndex = 0; patternIndex < serviceCalendar.patterns.length; patternIndex += 1) {
      const pattern = serviceCalendar.patterns[patternIndex]!;
      operatingDatesByPattern[patternIndex] = Object.freeze(
        decodeServiceBitmapDates(pattern, serviceCalendar.dates),
      );
    }
    const canonicalEntryCounts = new Map<string, number>();
    for (const entryKey of dataKeys) {
      if (RESERVED_SCHEDULE_KEYS.has(entryKey)) continue;
      const entry = data[entryKey];
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.stops) || entry.stops.length === 0) continue;
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || typeof entry.network !== 'string') continue;
      const canonicalId = entry.id.trim();
      if (!canonicalId) continue;
      const nextCount = (canonicalEntryCounts.get(canonicalId) ?? 0) + 1;
      canonicalEntryCounts.set(canonicalId, nextCount);
      if (nextCount > 1) multiVariantCanonicalIds.add(canonicalId);
    }
  } else {
    const rawMetadata = (data as Record<string, unknown> | null | undefined)?.metadata;
    const metadataDate = rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
      && isValidIsoDate((rawMetadata as Record<string, unknown>).trainScheduleDate)
      ? String((rawMetadata as Record<string, unknown>).trainScheduleDate)
      : undefined;
    if (options.date !== undefined) {
      if (!isValidIsoDate(options.date) || (metadataDate !== undefined && options.date !== metadataDate)) {
        throw new RangeError(`时刻表不支持切换到日期 ${options.date}`);
      }
      activeDate = options.date;
    } else {
      activeDate = metadataDate;
    }
    if (activeDate) availableDates = [activeDate];
  }

  const multiDateTemplates: MultiDateTrainTemplate[] = [];

  for (const entryKey of dataKeys) {
    yield;
    if (RESERVED_SCHEDULE_KEYS.has(entryKey)) continue;
    const train = data[entryKey];
    if (!train || typeof train !== 'object') continue;
    const rawStops = train.stops;
    if (!Array.isArray(rawStops) || rawStops.length === 0) continue;
    if (
      typeof train.id !== 'string'
      || typeof train.name !== 'string'
      || typeof train.network !== 'string'
    ) {
      throw new Error(`车次 ${entryKey} 必须包含 id、name 和 network`);
    }
    const identity = normalizeTrainIdentity({
      id: train.id,
      name: train.name,
      network: train.network,
    });
    if (train.numberFull !== undefined && (!Array.isArray(train.numberFull)
      || train.numberFull.length === 0
      || !Array.from(train.numberFull).every((number) => typeof number === 'string' && Boolean(number.trim())))) {
      throw new Error(`车次 ${entryKey} 的 numberFull 必须为非空车次号数组`);
    }

    let serviceDayPatternIndex = -1;
    let serviceOperatingDates: readonly string[] = [];
    if (serviceCalendar) {
      if (!isValidTrainScheduleEntryKey(entryKey, identity.id)) {
        throw new Error(`车次字典 key 必须等于 id 或其变体键: ${entryKey} !== ${identity.id}`);
      }
      // 校验 serviceDays 位图字典下标并保留全部日期模板，供后续按任意日期内存瞬切。
      isTrainActiveOnDate(train.serviceDays, serviceCalendar, 0, `车次 ${entryKey}`);
      serviceDayPatternIndex = train.serviceDays as number;
      serviceOperatingDates = operatingDatesByPattern?.[serviceDayPatternIndex] ?? [];
    } else if (entryKey !== identity.id) {
      throw new Error(`车次字典 key 必须等于 id: ${entryKey} !== ${identity.id}`);
    }

    const trainId = identity.id;
    rawStops.forEach((stop, index) => {
      if (
        !stop
        || typeof stop !== 'object'
        || typeof stop.stationId !== 'string'
        || !stop.stationId.trim()
        || typeof stop.station !== 'string'
      ) {
        throw new Error(`车次 ${trainId} 第 ${index + 1} 个停靠点必须包含 stationId 和 station`);
      }
    });

    const classificationDate = serviceOperatingDates[0] ?? readEarliestRundayDate(train) ?? activeDate;
    const service = classifyTrainService(
      identity.name,
      typeof train.type === 'string'
        ? { network: identity.network, type: train.type }
        : { network: identity.network },
      classificationDate,
    );
    if (service.network !== identity.network) {
      throw new Error(`车次 ${trainId} 的分类网络与身份网络不一致`);
    }

    const stops = createInitialTrainStops(rawStops, trainId);
    let skipRollover = false;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i]!;
      const station = stationsById.get(stop.stationId);
      if (!station) {
        options.warnLog?.(`车次 ${trainId} 的站点 ${stop.stationId} 未在 stationsById 中找到`);
        skipRollover = true;
        continue;
      }
      if (!Array.isArray(station.pos) || station.pos.length < 2
        || !Number.isFinite(station.pos[0]) || !Number.isFinite(station.pos[1])) {
        throw new Error(`车次 ${trainId} 的站点 ${stop.stationId} 坐标无效`);
      }
      stop.station = station.name;
    }

    let daySpan = 0;
    if (!skipRollover) {
      const rolloverMaxSpeedKmh = service.rolloverMaxSpeedKmh;
      if (typeof rolloverMaxSpeedKmh !== 'number' || !Number.isFinite(rolloverMaxSpeedKmh) || rolloverMaxSpeedKmh <= 0) {
        throw new Error(`车次 ${trainId} 缺少有效的跨午夜速度上限`);
      }
      let dayId = 0;
      for (let i = 0; i < stops.length; i++) {
        const stop = stops[i]!;
        const arrive = stop.arrive;
        const leave = stop.leave;

        if (i > 0) {
          const previousStop = stops[i - 1]!;
          const p1 = stationsById.get(previousStop.stationId)!.pos;
          const p2 = stationsById.get(stop.stationId)!.pos;
          const dist = Math.sqrt(Math.pow(p1[0] - p2[0], 2) + Math.pow(p1[1] - p2[1], 2)) / 1000;
          if (!Number.isFinite(dist)) throw new Error(`车次 ${trainId} 的停站间距离无效`);
          try {
            dayId = resolveArrivalDay({ currentDay: dayId, previousLeave: previousStop.leave,
              arrivalClock: arrive, distanceKm: dist, maximumSpeedKmh: rolloverMaxSpeedKmh });
          } catch (cause) {
            throw new Error(`车次 ${trainId} 第 ${i + 1} 个停靠点的跨午夜时间计算无效`, { cause });
          }
        }
        stop.arrive = arrive + dayId * MINUTES_PER_DAY;
        if (arrive > leave) dayId += 1;
        stop.leave = leave + dayId * MINUTES_PER_DAY;
      }
      const lastLeave = stops[stops.length - 1]?.leave ?? 0;
      daySpan = Math.max(0, Math.floor(lastLeave / MINUTES_PER_DAY));
    }

    const {
      route: rawRoute,
      labelPrefix: _labelPrefix,
      serviceDays: _serviceDays,
      rundays: _rundays,
      serviceWeekdays: _serviceWeekdays,
      ...rawTrainFields
    } = train;
    const decodedRoute = rawRoute
      ? { route: decodeTrainRoute(rawRoute, routeReader, `车次 ${trainId}`) }
      : rawRoute === null
        ? { route: null }
        : {};
    const normalizedNumberFull = train.numberFull
      ? { numberFull: [...new Set(train.numberFull.map((number) => number.trim()))] }
      : {};
    // 路线与停站已完整重建，不同时保留整张原始克隆和规范化结果；扩展字段的引用不改变。
    if (consumeOwnedInput) data[entryKey] = undefined;

    if (serviceCalendar) {
      const { id: _identityId, ...restIdentity } = identity;
      const baseRecord: Omit<TrainRecord, 'id' | 'serviceDayOffsets' | 'serviceOriginDates'> = {
        ...rawTrainFields,
        ...service,
        ...restIdentity,
        canonicalId: trainId,
        ...normalizedNumberFull,
        stops,
        ...decodedRoute,
        ...(serviceOperatingDates.length ? { serviceOperatingDates } : {}),
      };
      multiDateTemplates.push({
        canonicalId: trainId,
        entryKey,
        serviceDayPatternIndex,
        daySpan,
        serviceOperatingDates,
        ...(classificationDate !== undefined ? { classificationDate } : {}),
        baseRecord,
      });
    } else {
      const normalizedTrain: TrainRecord = {
        ...rawTrainFields,
        ...service,
        ...identity,
        ...normalizedNumberFull,
        stops,
        ...decodedRoute,
      };
      trainsMap.set(trainId, normalizedTrain);
      getTrainSearchNames(normalizedTrain.name, normalizedTrain.numberFull).forEach((name) => {
        const trainIds = trainIdsByName.get(name) || [];
        if (!trainIds.includes(trainId)) trainIds.push(trainId);
        trainIdsByName.set(name, trainIds);
      });
    }
  }

  if (serviceCalendar && activeDate) {
    const store: MultiDateScheduleStore = Object.freeze({
      serviceCalendar,
      stationPinyinByName,
      operatingDatesByPattern: Object.freeze(operatingDatesByPattern ?? []),
      multiVariantCanonicalIds,
      templates: Object.freeze(multiDateTemplates),
    });
    return materializeMultiDateSchedule(store, activeDate, { classifyTrainService });
  }

  return {
    trainsMap,
    trainIdsByName,
    stationPinyinByName,
    ...(activeDate ? { activeDate } : {}),
    ...(availableDates ? { availableDates } : {}),
  };
}
