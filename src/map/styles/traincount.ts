import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService } from '../../../core/rules.ts';

import { collectTrainRouteDirections, prepareTrainRoutes } from '../../../core/codecs.ts';

import { ColorScheme } from './base.ts';

import type { ColorSchemeInitContext, StationDisplayField } from './base.ts';

import { SEGMENTED_COLOR_SCHEME_COLORS } from './palette.ts';

import type { MWay, TrainRecord, WaysMap, RawTrainRecord, RawTrainScheduleMap } from '../../../core/index.ts';

type TrainDataSource = RawTrainScheduleMap | ReadonlyMap<string, TrainRecord>;
type TrainDataRecord = RawTrainRecord | TrainRecord;
/** 功能：按读取能力识别原生 Map 与 core 的只读 Map，无副作用。 */
function isTrainDataMap(value: TrainDataSource): value is ReadonlyMap<string, TrainRecord> {
  return typeof (value as Partial<ReadonlyMap<string, TrainRecord>>).entries === 'function';
}
export type TrainServiceScope = 'all' | 'highspeed' | 'local';
type TrainCountBucket = TrainServiceScope;

interface DirectionalTrainCountStore {
  forward: Uint16Array;
  backward: Uint16Array;
}

interface SharedTrainCountStats {
  wayIdByObject: WeakMap<object, number>;
  all: DirectionalTrainCountStore;
  highspeed: DirectionalTrainCountStore;
  local: DirectionalTrainCountStore;
}

interface FilteredTrainCountColorSchemeOptions {
  legendLabel?: string;
  zeroColor?: string;
  stationDisplayField?: StationDisplayField;
  hideZeroCount?: boolean;
  countBucket?: TrainCountBucket;
}

type TrainCountColorScheme = ColorScheme & {
  sharedTrainCountStats: SharedTrainCountStats | null;
};

const TRAIN_COUNT_SCHEME_MAX = 150;
const TRAIN_COUNT_SCHEME_PREFIX = 'train_count_level_';
const TRAIN_COUNT_SCHEME_DEFAULT_ZERO_COLOR = '#878787';
const TRAIN_COUNT_SCHEME_SUBSET_ZERO_COLOR = '#d2d2d2';
const TRAIN_COUNT_BUCKET_ALL = 'all';
const TRAIN_COUNT_BUCKET_HIGHSPEED = 'highspeed';
const TRAIN_COUNT_BUCKET_LOCAL = 'local';
const TRAIN_COUNT_SCHEME_COLORS = SEGMENTED_COLOR_SCHEME_COLORS;
const TRAIN_COUNT_SCHEME_LEVELS = TRAIN_COUNT_SCHEME_COLORS.length + 1;

/**
 * 功能：兼容对象字典和 `Map` 两种列车数据容器，返回统一可遍历的 entries。
 * 副作用：无。
 * @param {import('../../../core/index.ts').TrainScheduleMap | Map<string, import('../../../core/index.ts').TrainRecord> | null | undefined} trainData
 * @returns {Iterable<[string, import('../../../core/index.ts').TrainRecord]>}
 */
function* getTrainDataEntries(
  trainData: TrainDataSource | null | undefined
): Iterable<[string, TrainDataRecord]> {
  if (!trainData) return;
  if (isTrainDataMap(trainData)) {
    yield* trainData.entries();
    return;
  }
  for (const [trainId, train] of Object.entries(trainData)) {
    if (train && typeof train === 'object') {
      yield [trainId, train];
    }
  }
}

/**
 * 功能：为列车数量配色方案拼出完整色板。
 * 副作用：无。
 * @param {string} zeroColor
 * @returns {string[]}
 */
function createTrainCountColors(zeroColor: string): string[] {
  return [zeroColor, ...TRAIN_COUNT_SCHEME_COLORS];
}

/**
 * 功能：将列车数量限制到配色方案支持的范围内。
 * 副作用：无。
 * @param {number} count
 * @returns {number}
 */
function clampTrainCount(count: number): number {
  if (!Number.isFinite(count)) return 0;
  return Math.max(0, Math.min(TRAIN_COUNT_SCHEME_MAX, Math.round(count)));
}

/**
 * 功能：将列车数量映射到有限的等级桶。
 * 说明：
 * - `0` 单独映射到灰色等级 0；
 * - 其余按每 10 列车一个等级；
 * - `150` 及以上单独映射到最高等级。
 * 副作用：无。
 * @param {number} count
 * @returns {number}
 */
function buildTrainCountLevel(count: number): number {
  const clampedCount = clampTrainCount(count);
  if (clampedCount === 0) return 0;
  if (clampedCount >= TRAIN_COUNT_SCHEME_MAX) return TRAIN_COUNT_SCHEME_LEVELS - 1;
  return Math.ceil(clampedCount / 10);
}

/**
 * 功能：为列车数量配色方案生成稳定的线型 key。
 * 副作用：无。
 * @param {number} count
 * @returns {string}
 */
function buildTrainCountLineType(count: number): string {
  return TRAIN_COUNT_SCHEME_PREFIX + buildTrainCountLevel(count);
}

/**
 * 功能：将列车数量等级映射为颜色。
 * 说明：
 * - 使用固定十六进制色表，避免运行时动态生成颜色。
 * 副作用：无。
 * @param {number} level
 * @param {string[]} colors
 * @returns {string}
 */
function buildTrainCountColor(level: number, colors: string[]): string {
  const clampedLevel = Math.max(0, Math.min(TRAIN_COUNT_SCHEME_LEVELS - 1, Math.round(level)));
  return colors[clampedLevel] || colors[0] || '#aaa';
}

/**
 * 功能：构建列车数量配色表。
 * 副作用：无。
 * @param {string[]} colors
 * @returns {Record<string, string>}
 */
function createTrainCountColorMap(colors: string[]): Record<string, string> {
  const colorMap: Record<string, string> = {
    unnamed: buildTrainCountColor(0, colors),
  };
  for (let level = 0; level < TRAIN_COUNT_SCHEME_LEVELS; level += 1) {
    colorMap[TRAIN_COUNT_SCHEME_PREFIX + level] = buildTrainCountColor(level, colors);
  }
  return colorMap;
}

const sharedTrainCountStatsCache = new WeakMap<WaysMap, WeakMap<TrainDataSource, SharedTrainCountStats>>();

/**
 * 功能：创建按方向分别计数的定长存储。
 * 副作用：无。
 * @param {number} wayCount
 * @returns {DirectionalTrainCountStore}
 */
function createDirectionalTrainCountStore(wayCount: number): DirectionalTrainCountStore {
  return {
    forward: new Uint16Array(wayCount),
    backward: new Uint16Array(wayCount),
  };
}

/**
 * 功能：把单个方向的列车数写入对应的定长计数表。
 * 副作用：会原地修改 `store`。
 * @param {DirectionalTrainCountStore} store
 * @param {number} wayId
 * @param {0 | 1} directionFlag
 * @returns {void}
 */
function incrementDirectionalTrainCount(store: DirectionalTrainCountStore, wayId: number, directionFlag: 0 | 1): void {
  if (directionFlag === 0) {
    store.forward[wayId] = (store.forward[wayId] ?? 0) + 1;
    return;
  }
  store.backward[wayId] = (store.backward[wayId] ?? 0) + 1;
}

/**
 * 功能：读取某条 way 在双向中的最大列车数量。
 * 副作用：无。
 * @param {DirectionalTrainCountStore} store
 * @param {number} wayId
 * @returns {number}
 */
function getDirectionalTrainCountMax(store: DirectionalTrainCountStore, wayId: number): number {
  return Math.max(store.forward[wayId] || 0, store.backward[wayId] || 0);
}

function collectActiveDateRouteDirections(
  train: TrainDataRecord,
  routeReader: ReturnType<typeof prepareTrainRoutes>,
  wayCount: number,
  contextLabel: string,
): Set<number> {
  const route = train.route;
  if (!route) return new Set<number>();
  const offsets = 'serviceDayOffsets' in train ? train.serviceDayOffsets : undefined;
  const stops = train.stops;
  if (offsets && Array.isArray(stops) && stops.length >= 2 && Array.isArray(route.paths)) {
    const lastLeave = Number(stops[stops.length - 1]?.leave);
    const daySpan = Number.isFinite(lastLeave) ? Math.max(0, Math.floor(lastLeave / 1440)) : 0;
    const coversAllDays = offsets.length > daySpan
      && Array.from({ length: daySpan + 1 }, (_, day) => day).every((day) => offsets.includes(day));
    if (!coversAllDays) {
      const directions = new Set<number>();
      for (let runIndex = 0; runIndex < route.paths.length; runIndex += 1) {
        const start = Number(stops[runIndex]?.leave);
        const end = Number(stops[runIndex + 1]?.arrive);
        if (Number.isFinite(start) && Number.isFinite(end)) {
          const startDay = Math.floor(start / 1440);
          const endDay = Math.floor(end / 1440);
          if (!offsets.some((day) => day >= startDay && day <= endDay)) continue;
        }
        const legPath = route.paths[runIndex];
        if (!Array.isArray(legPath)) continue;
        for (const item of legPath) {
          if (!Array.isArray(item) || item.length < 2) continue;
          const wayId = Number(item[0]);
          const kind = Number(item[1]);
          if ((kind === 0 || kind === 1) && wayId >= 0 && wayId < wayCount) {
            directions.add(wayId * 2 + kind);
          }
        }
      }
      return directions;
    }
  }
  return collectTrainRouteDirections(route, routeReader, wayCount, contextLabel);
}

/**
 * 功能：根据 `waysMap` 与列车数据构建共享的按方向计数缓存，供多个车次密度配色方案复用。
 * 副作用：无。
 * @param {import('../../../core/index.ts').WaysMap} waysMap
 * @param {import('../../../core/index.ts').TrainScheduleMap | Map<string, import('../../../core/index.ts').TrainRecord>} trainData
 * @returns {SharedTrainCountStats}
 */
function buildSharedTrainCountStats(waysMap: WaysMap, trainData: TrainDataSource): SharedTrainCountStats {
  const routeReader = prepareTrainRoutes(isTrainDataMap(trainData) ? {} : trainData);
  const wayCount = waysMap?.size || 0;
  const sharedStats = {
    wayIdByObject: new WeakMap(),
    all: createDirectionalTrainCountStore(wayCount),
    highspeed: createDirectionalTrainCountStore(wayCount),
    local: createDirectionalTrainCountStore(wayCount),
  };

  waysMap.forEach((way, wayId) => {
    if (way && typeof way === 'object') {
      sharedStats.wayIdByObject.set(way, wayId);
    }
  });

  const rawMetadata = !isTrainDataMap(trainData)
    ? (trainData as Record<string, unknown>).metadata
    : undefined;
  const fallbackServiceDate = rawMetadata
    && typeof rawMetadata === 'object'
    && !Array.isArray(rawMetadata)
    && typeof (rawMetadata as Record<string, unknown>).trainScheduleDate === 'string'
    ? String((rawMetadata as Record<string, unknown>).trainScheduleDate)
    : undefined;

  for (const [_trainId, train] of getTrainDataEntries(trainData)) {
    if (typeof train.name !== 'string' || typeof train.network !== 'string') continue;
    const isHighSpeed = typeof train.highSpeed === 'number'
      ? train.highSpeed === 1
      : typeof train.highSpeed === 'boolean'
        ? train.highSpeed
        : classifyTrainService(
          train.name,
          typeof train.type === 'string'
            ? { network: train.network, type: train.type }
            : { network: train.network },
          CURRENT_RAIL_SYSTEM_PROFILE,
          train.serviceOriginDates?.[0] ?? train.serviceOperatingDates?.[0] ?? fallbackServiceDate,
        ).highSpeed === 1;
    // 多日跨夜拆分车次仅统计当前日期实际运行区段，其余沿用字典/packed 路径快路径。
    const visitedDirections = collectActiveDateRouteDirections(train, routeReader, wayCount, `车次 ${_trainId}`);

    visitedDirections.forEach((directionKey) => {
      const wayId = Math.floor(directionKey / 2);
      const directionFlag = directionKey % 2 === 0 ? 0 : 1;
      incrementDirectionalTrainCount(sharedStats.all, wayId, directionFlag);
      if (isHighSpeed) {
        incrementDirectionalTrainCount(sharedStats.highspeed, wayId, directionFlag);
      } else {
        incrementDirectionalTrainCount(sharedStats.local, wayId, directionFlag);
      }
    });
  }

  return sharedStats;
}

/**
 * 功能：获取当前数据集对应的共享车次数量统计缓存，避免多个配色方案重复扫描全部列车。
 * 副作用：按线路与列车容器身份写入弱引用缓存；旧数据集可随运行时回收。
 * @param {import('../../../core/index.ts').WaysMap} waysMap
 * @param {import('../../../core/index.ts').TrainScheduleMap | Map<string, import('../../../core/index.ts').TrainRecord>} trainData
 * @returns {SharedTrainCountStats}
 */
function getSharedTrainCountStats(waysMap: WaysMap, trainData: TrainDataSource): SharedTrainCountStats {
  let datasetCache = sharedTrainCountStatsCache.get(waysMap);
  if (!datasetCache) {
    datasetCache = new WeakMap<TrainDataSource, SharedTrainCountStats>();
    sharedTrainCountStatsCache.set(waysMap, datasetCache);
  }
  const cached = datasetCache.get(trainData);
  if (cached) return cached;
  const stats = buildSharedTrainCountStats(waysMap, trainData);
  datasetCache.set(trainData, stats);
  return stats;
}

/**
 * 功能：判断某条线路是否有目标类型的列车经过。
 * 副作用：无。
 */
function hasTrainInScope(
  sharedStats: SharedTrainCountStats | null,
  countBucket: Exclude<TrainServiceScope, 'all'>,
  way: MWay | undefined,
): boolean {
  if (!sharedStats || !way || typeof way !== 'object') return false;
  const wayId = sharedStats.wayIdByObject.get(way);
  if (typeof wayId !== 'number' || !Number.isInteger(wayId)) return false;
  return getDirectionalTrainCountMax(sharedStats[countBucket], wayId) > 0;
}

/**
 * 功能：为任意基础配色方案增加高速或普速列车范围过滤。
 * 说明：全部模式保留原方案；子集模式只显示有对应列车经过的线路，并切换对应站点显示等级。
 * 副作用：会覆写并复用传入方案实例的 `init/getLineType` 方法。
 */
export function applyTrainServiceScope(
  scheme: ColorScheme,
  scope: TrainServiceScope,
): ColorScheme {
  if (scope === TRAIN_COUNT_BUCKET_ALL) {
    scheme.stationDisplayField = 'display_all';
    return scheme;
  }

  const baseInit = scheme.init;
  const baseGetLineType = scheme.getLineType;
  let sharedStats: SharedTrainCountStats | null = null;
  scheme.stationDisplayField = scope === TRAIN_COUNT_BUCKET_HIGHSPEED
    ? 'display_highspeed'
    : 'display_local';
  scheme.init = async function (
    this: ColorScheme,
    context: ColorSchemeInitContext = {},
  ): Promise<void> {
    await baseInit.call(this, context);
    const waysMap = context.waysMap;
    const trainData = await context.loadTrainData?.();
    sharedStats = waysMap && trainData
      ? getSharedTrainCountStats(waysMap, trainData)
      : null;
  };
  scheme.getLineType = function (
    this: ColorScheme,
    way: MWay | undefined,
    segmentIndex?: number,
  ): string | null {
    if (!hasTrainInScope(sharedStats, scope, way)) return null;
    return baseGetLineType.call(this, way, segmentIndex);
  };
  return scheme;
}

/**
 * 功能：根据共享缓存与目标方案桶位，返回某条 way 的列车数量颜色类型。
 * 副作用：无。
 * @param {SharedTrainCountStats | null | undefined} sharedStats
 * @param {'all' | 'highspeed' | 'local'} countBucket
 * @param {import('../../../core/index.ts').MWay | undefined} way
 * @param {boolean} hideZeroCount
 * @returns {string | null}
 */
function resolveTrainCountLineType(
  sharedStats: SharedTrainCountStats | null | undefined,
  countBucket: TrainCountBucket,
  way: MWay | undefined,
  hideZeroCount: boolean
): string | null {
  if (!sharedStats || !way || typeof way !== 'object') {
    return hideZeroCount ? null : buildTrainCountLineType(0);
  }

  const wayId = sharedStats.wayIdByObject.get(way);
  if (typeof wayId !== 'number' || !Number.isInteger(wayId)) {
    return hideZeroCount ? null : buildTrainCountLineType(0);
  }

  const countStore = sharedStats[countBucket];
  const trainCount = countStore ? getDirectionalTrainCountMax(countStore, wayId) : 0;
  return hideZeroCount && trainCount === 0 ? null : buildTrainCountLineType(trainCount);
}

/**
 * 功能：构建列车数量层级表，便于高密度线段拥有更高绘制层级。
 * 副作用：无。
 * @returns {Record<string, number>}
 */
function createTrainCountZIndexMap(): Record<string, number> {
  const zIndexMap: Record<string, number> = {
    unnamed: 1,
  };
  for (let level = 0; level < TRAIN_COUNT_SCHEME_LEVELS; level += 1) {
    zIndexMap[TRAIN_COUNT_SCHEME_PREFIX + level] = level + 1;
  }
  return zIndexMap;
}

/**
 * 功能：构建列车数量配色方案的图例描述表。
 * 说明：
 * - key 为 `lineType`；
 * - value 为该档位的人类可读描述。
 * 副作用：无。
 * @returns {Record<string, string>}
 */
function createTrainCountLegendMap(trainLabel = '列车'): Record<string, string> {
  const legendMap = {
    [TRAIN_COUNT_SCHEME_PREFIX + '0']: `0 对${trainLabel}`,
  };
  const topLevel = TRAIN_COUNT_SCHEME_LEVELS - 1;
  for (let level = 1; level < TRAIN_COUNT_SCHEME_LEVELS; level += 1) {
    if (level === topLevel) {
      legendMap[TRAIN_COUNT_SCHEME_PREFIX + level] = `${TRAIN_COUNT_SCHEME_MAX}+ 对${trainLabel}`;
      continue;
    }
    const min = (level - 1) * 10 + 1;
    const max = level === topLevel - 1 ? TRAIN_COUNT_SCHEME_MAX - 1 : level * 10;
    legendMap[TRAIN_COUNT_SCHEME_PREFIX + level] = `${min}-${max} 对${trainLabel}`;
  }
  return legendMap;
}

/**
 * 功能：创建基于途经列车数量的分段配色方案。
 * 说明：
 * - 按 `route.paths` 中的 way 段统计每个方向的列车数；
 * - 对同一条 way 取两个方向中的较大值；
 * - 数值范围限制为 0-150，并按每 10 列车一级映射到固定色板，最高一档为 `150+`。
 * 副作用：初始化时会通过 `init` 触发列车数据加载与预计算。
 * @param {{
 *   legendLabel?: string,
 *   zeroColor?: string,
 *   stationDisplayField?: 'display_all' | 'display_highspeed' | 'display_local' | 'display',
 *   hideZeroCount?: boolean,
 *   countBucket?: 'all' | 'highspeed' | 'local',
 * }} [options]
 * @returns {ColorScheme}
 */
function createFilteredTrainCountColorScheme(options: FilteredTrainCountColorSchemeOptions = {}): ColorScheme {
  const {
    legendLabel = '列车',
    zeroColor = TRAIN_COUNT_SCHEME_DEFAULT_ZERO_COLOR,
    stationDisplayField = 'display_all',
    hideZeroCount = false,
    countBucket = TRAIN_COUNT_BUCKET_ALL,
  } = options;
  const colors = createTrainCountColors(zeroColor);
  const scheme: TrainCountColorScheme = Object.assign(new ColorScheme({
    colorMap: createTrainCountColorMap(colors),
    zIndexMap: createTrainCountZIndexMap(),
    legendMap: createTrainCountLegendMap(legendLabel),
    stationDisplayField,
    /**
     * 功能：加载列车路径数据并预计算每条 way 的显示颜色类型。
     * 副作用：会写入方案实例上的 `lineTypeByWay` 缓存。
     * @param {{
     *   waysMap?: import('../../../core/index.ts').WaysMap,
     *   loadTrainData?: () => Promise<import('../../../core/index.ts').TrainScheduleMap | Map<string, import('../../../core/index.ts').TrainRecord> | null>,
     * }} [context]
     * @returns {Promise<void>}
     */
    init: async function (this: TrainCountColorScheme, context?: ColorSchemeInitContext): Promise<void> {
      const waysMap = context?.waysMap;
      const trainData = await context?.loadTrainData?.();
      if (!waysMap || !trainData) {
        this.sharedTrainCountStats = null;
        return;
      }
      this.sharedTrainCountStats = getSharedTrainCountStats(waysMap, trainData);
    },
    /**
     * 功能：返回 way 对应的列车数量颜色类型。
     * 副作用：无。
     * @param {import('../../../core/index.ts').MWay | undefined} way
     * @returns {string}
     */
    getLineType: function (this: TrainCountColorScheme, way: MWay | undefined): string | null {
      return resolveTrainCountLineType(
        this.sharedTrainCountStats,
        countBucket,
        way,
        hideZeroCount
      );
    },
  }), {
    sharedTrainCountStats: null,
  });
  return scheme;
}

/**
 * 功能：创建全量列车统计配色方案。
 * 副作用：无。
 * @returns {ColorScheme}
 */
export function createTrainCountColorScheme(): ColorScheme {
  return createFilteredTrainCountColorScheme({
    legendLabel: '列车',
    countBucket: TRAIN_COUNT_BUCKET_ALL,
    zeroColor: TRAIN_COUNT_SCHEME_DEFAULT_ZERO_COLOR,
    stationDisplayField: 'display_all',
  });
}

/**
 * 功能：创建仅统计普速车的本地列车数量配色方案。
 * 副作用：无。
 * @returns {ColorScheme}
 */
export function createLocalTrainCountColorScheme(): ColorScheme {
  return createFilteredTrainCountColorScheme({
    legendLabel: '列车',
    countBucket: TRAIN_COUNT_BUCKET_LOCAL,
    zeroColor: TRAIN_COUNT_SCHEME_SUBSET_ZERO_COLOR,
    stationDisplayField: 'display_local',
    hideZeroCount: true,
  });
}

/**
 * 功能：创建仅统计高速车的列车数量配色方案。
 * 副作用：无。
 * @returns {ColorScheme}
 */
export function createHighSpeedTrainCountColorScheme(): ColorScheme {
  return createFilteredTrainCountColorScheme({
    legendLabel: '列车',
    countBucket: TRAIN_COUNT_BUCKET_HIGHSPEED,
    zeroColor: TRAIN_COUNT_SCHEME_SUBSET_ZERO_COLOR,
    stationDisplayField: 'display_highspeed',
    hideZeroCount: true,
  });
}
