/** 多日开行日期位图编解码、Core 按日加载与切换、预处理变体分层、日历网格及运行时日期重载回归。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRAIN_SERVICE_CALENDAR_ENCODING,
  decodeServiceBitmapDates,
  doPatternsOverlap,
  encodeTrainServiceCalendar,
  isPatternActiveAtIndex,
  isTrainActiveOnDate,
  isValidIsoDate,
  isValidTrainScheduleEntryKey,
  prepareTrainServiceCalendar,
  shiftIsoDate,
} from '../core/codecs.ts';
import { analyzeTrainStatistics } from '../core/analysis.ts';
import {
  createCoreFromOsmData,
  getStationFirstVisitTime,
  getStationLastVisitTime,
  getTrainByReference,
  getTrainPositions,
  minimalTransferTime,
  minimalTransferTimeAsync,
  queryTrainsByStation,
  queryTrainsByWayPoint,
  replaceTrainsAsync,
  transferCalculate,
  type RawTrainScheduleMap,
} from '../core/index.ts';
import { CURRENT_RAIL_SYSTEM_PROFILE, isValidTrainReference } from '../core/rules.ts';
import { buildUnifiedSearchSuggestions } from '../src/features/search/searchSuggestions.ts';
import {
  buildStationSearchResult,
  buildTrainPreviewSelection,
  buildTrainSearchResult,
  buildWaySearchResult,
} from '../src/features/search/searchUseCases.ts';
import { refreshInfoPayloadForDate } from '../src/features/info/refreshInfoForDate.ts';
import { buildTransferCalculationResult } from '../src/features/transfer/transferUseCases.ts';
import { TrainLayerController } from '../src/map/controllers/trainLayerController.ts';
import {
  compressOperatingDateRanges,
  formatOperatingDateSummary,
} from '../src/features/search/search.viewmodels.ts';
import {
  buildTrainMiniCalendarView,
  summarizeTrainOperatingPattern,
} from '../src/features/info/trainScheduleCalendar.ts';
import { buildTransferHoverPreview, buildTransferTimeline } from '../src/features/transfer/transfer.viewmodels.ts';
import { createColorScheme } from '../src/map/styles/colorScheme.ts';
import { getStationsWithPassenger } from '../preprocess/pipeline/data-process-2.ts';
import { splitScheduleIntoRoutingLayers } from '../preprocess/pipeline/data-process-4.ts';
import {
  buildCompactPublishedOsmData,
  buildValidatedPackedTrainSchedule,
  validatePublishedDataBundle,
} from '../preprocess/pipeline/data-process-5.ts';
import {
  addDaysToIsoDate,
  buildCalendarMonthCells,
  compareYearMonth,
  formatChineseDateLabel,
  formatChineseWeekday,
  parseIsoDate,
  resolveAvailableMonthBounds,
  resolveDefaultTrainDate,
  resolveRecommendedDateRange,
  shiftYearMonth,
} from '../src/features/layer-controls/dateCalendar.ts';
import {
  createColorSchemeRuntime,
  isTrainDependentColorScheme,
} from '../src/map/runtime/colorSchemeRuntime.ts';
import { createDataPipelineRuntime } from '../src/map/runtime/dataPipelineRuntime.ts';
import { MapStyleFactory } from '../src/map/styles/styleFactory.ts';
import type { RuntimeConfig } from '../src/map/config/runtimeConfig.ts';
import type { DataSource, TrainScheduleCalendarInfo } from '../src/data/contracts.ts';
import type { CoreRuntime } from '../core/index.ts';

function buildMinimalOsm() {
  return {
    metadata: { dataFetchDate: '2026-10-14' },
    ways: [{
      tags: { name: '测试线', railway: 'rail', maxspeed: '300' },
      neighbour: [],
      oneway: 0,
      endpos: [[0, 0], [1, 180]],
      len: 10,
      ways: [{ nodes: [129580000, 48520000, 100000, 0], tag: 'N' }],
    }],
    stations: {
      'CR:甲站': {
        id: 'CR:甲站', name: '甲站', networkId: 'CR', cityName: '甲市',
        pos: [12958000, 4852000] as [number, number], nodes: [0], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
      'CR:乙站': {
        id: 'CR:乙站', name: '乙站', networkId: 'CR', cityName: '乙市',
        pos: [12968000, 4852000] as [number, number], nodes: [1], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
      'TR:台北': {
        id: 'TR:台北', name: '台北', networkId: 'TR', cityName: '台北市',
        pos: [12958000, 4852000] as [number, number], nodes: [0], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
      'TR:板桥': {
        id: 'TR:板桥', name: '板桥', networkId: 'TR', cityName: '新北市',
        pos: [12968000, 4852000] as [number, number], nodes: [1], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
    },
  };
}

function buildMultiDateRawSchedule(): Record<string, unknown> {
  return {
    metadata: { trainScheduleDate: '2026-10-14' },
    'CR:G13': {
      id: 'CR:G13',
      name: 'G13',
      network: 'CR',
      type: 'CR400AF',
      rundays: ['20261014', '20261015'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '08:10', leave: '08:10', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    'CR:G13#2': {
      id: 'CR:G13',
      name: 'G13',
      network: 'CR',
      type: 'CR400BF-Z',
      rundays: ['20261016'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '09:30', leave: '09:30', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '09:42', leave: '09:42', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    'CR:K9': {
      id: 'CR:K9',
      name: 'K9',
      network: 'CR',
      type: '25G',
      rundays: ['20261015', '20261016'],
      stops: [
        { station: '乙站', stationId: 'CR:乙站', arrive: '11:00', leave: '11:00', cityName: '乙市' },
        { station: '甲站', stationId: 'CR:甲站', arrive: '11:20', leave: '11:20', cityName: '甲市' },
      ],
      route: { paths: [[[1, 2], [0, 1], [0, 2]]], dists: [10] },
    },
    // 2026-10-14 = 周三(bit 3), 2026-10-15 = 周四(bit 4), 2026-10-16 = 周五(bit 5)
    'TR:101': {
      id: 'TR:101',
      name: '101',
      network: 'TR',
      type: '自強',
      serviceWeekdays: (1 << 3) | (1 << 5),
      stops: [
        { station: '台北', stationId: 'TR:台北', arrive: '07:00', leave: '07:00' },
        { station: '板桥', stationId: 'TR:板桥', arrive: '07:08', leave: '07:08' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    // 未声明 serviceWeekdays 的 TR 车次默认每日开行
    'TR:102': {
      id: 'TR:102',
      name: '102',
      network: 'TR',
      type: '區間',
      stops: [
        { station: '板桥', stationId: 'TR:板桥', arrive: '07:30', leave: '07:30' },
        { station: '台北', stationId: 'TR:台北', arrive: '07:38', leave: '07:38' },
      ],
      route: { paths: [[[1, 2], [0, 1], [0, 2]]], dists: [10] },
    },
  };
}

test('service calendar codec encodes, decodes, checks overlap and validates keys/dates', () => {
  assert.equal(isValidIsoDate('2026-10-14'), true);
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('20261014'), false);

  assert.equal(isValidTrainScheduleEntryKey('CR:G13', 'CR:G13'), true);
  assert.equal(isValidTrainScheduleEntryKey('CR:G13#2', 'CR:G13'), true);
  assert.equal(isValidTrainScheduleEntryKey('CR:G13#0', 'CR:G13'), false);
  assert.equal(isValidTrainScheduleEntryKey('CR:G13#02', 'CR:G13'), false);
  assert.equal(isValidTrainScheduleEntryKey('CR:G13#abc', 'CR:G13'), false);
  assert.equal(isValidTrainScheduleEntryKey('CR:G14#2', 'CR:G13'), false);

  const raw = buildMultiDateRawSchedule();
  const encoded = encodeTrainServiceCalendar(raw);
  const metadata = encoded.metadata as Record<string, unknown>;
  assert.equal(metadata.serviceCalendarEncoding, TRAIN_SERVICE_CALENDAR_ENCODING);
  assert.deepEqual(metadata.serviceDateRange, ['2026-10-14', '2026-10-16']);

  const calendar = prepareTrainServiceCalendar(encoded);
  assert.ok(calendar);
  assert.equal(calendar.defaultDate, '2026-10-14');
  assert.deepEqual(calendar.dates, ['2026-10-14', '2026-10-15', '2026-10-16']);

  const g13a = encoded['CR:G13'] as Record<string, unknown>;
  const g13b = encoded['CR:G13#2'] as Record<string, unknown>;
  const tr101 = encoded['TR:101'] as Record<string, unknown>;
  const tr102 = encoded['TR:102'] as Record<string, unknown>;
  assert.equal('rundays' in g13a, false);
  assert.equal('serviceWeekdays' in tr101, false);
  assert.equal(typeof g13a.serviceDays, 'number');
  assert.equal(typeof g13b.serviceDays, 'number');
  assert.equal(doPatternsOverlap(calendar.patterns[g13a.serviceDays as number]!, calendar.patterns[g13b.serviceDays as number]!), false);
  assert.deepEqual(decodeServiceBitmapDates(calendar.patterns[g13a.serviceDays as number]!, calendar.dates), ['2026-10-14', '2026-10-15']);
  assert.deepEqual(decodeServiceBitmapDates(calendar.patterns[g13b.serviceDays as number]!, calendar.dates), ['2026-10-16']);
  assert.deepEqual(decodeServiceBitmapDates(calendar.patterns[tr101.serviceDays as number]!, calendar.dates), ['2026-10-14', '2026-10-16']);
  assert.deepEqual(decodeServiceBitmapDates(calendar.patterns[tr102.serviceDays as number]!, calendar.dates), ['2026-10-14', '2026-10-15', '2026-10-16']);

  assert.equal(isTrainActiveOnDate(g13a.serviceDays, calendar, 0), true);
  assert.equal(isTrainActiveOnDate(g13a.serviceDays, calendar, 2), false);
  assert.equal(isPatternActiveAtIndex(calendar.patterns[g13b.serviceDays as number]!, 2), true);

  // 同车次不同变体若同日重叠必须拒绝
  const overlapping = {
    ...raw,
    'CR:G13#2': { ...(raw['CR:G13#2'] as Record<string, unknown>), rundays: ['20261015', '20261016'] },
  };
  assert.throws(() => encodeTrainServiceCalendar(overlapping), /存在重叠的开行日期/);

  // 无开行日期字段的旧格式原样透传
  const legacy = {
    metadata: { trainScheduleDate: '2026-10-14' },
    'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', stops: [] },
  };
  const legacyEncoded = encodeTrainServiceCalendar(legacy);
  assert.equal(prepareTrainServiceCalendar(legacyEncoded), null);
});

test('core replaceTrainsAsync filters by date, swaps multi-variant schedules and preserves previous state on invalid date', async () => {
  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const raw = buildMultiDateRawSchedule();
  const packed = await buildValidatedPackedTrainSchedule(osm, raw);

  const core = createCoreFromOsmData(osm);
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap);
  assert.equal(core.trains?.activeDate, '2026-10-14');
  assert.deepEqual(core.trains?.availableDates, ['2026-10-14', '2026-10-15', '2026-10-16']);
  assert.equal(Object.isFrozen(core.trains?.availableDates), true);
  assert.deepEqual([...core.trains!.trainsMap.keys()].sort(), ['CR:G13', 'TR:101', 'TR:102']);
  assert.equal(getTrainByReference(core, 'CR:G13')?.type, 'CR400AF');
  assert.equal(getTrainByReference(core, 'CR:G13')?.stops[0]?.arrive, 480);
  assert.equal(getTrainByReference(core, 'CR:K9'), null);
  assert.equal('serviceDays' in (getTrainByReference(core, 'CR:G13') as unknown as Record<string, unknown>), false);

  // 切换到 2026-10-15：K9 开行，TR:101（仅周三/周五）停运，G13 仍为方案 1
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-15' });
  assert.equal(core.trains?.activeDate, '2026-10-15');
  assert.deepEqual([...core.trains!.trainsMap.keys()].sort(), ['CR:G13', 'CR:K9', 'TR:102']);
  assert.equal(getTrainByReference(core, 'CR:G13')?.type, 'CR400AF');

  // 切换到 2026-10-16：G13 切换至调图后的变体 #2（CR400BF-Z, 09:30），K9 与 TR:101 同时开行
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-16' });
  assert.equal(core.trains?.activeDate, '2026-10-16');
  assert.deepEqual([...core.trains!.trainsMap.keys()].sort(), ['CR:G13', 'CR:K9', 'TR:101', 'TR:102']);
  assert.equal(getTrainByReference(core, 'CR:G13')?.type, 'CR400BF-Z');
  assert.equal(getTrainByReference(core, 'CR:G13')?.stops[0]?.arrive, 570);

  // 无效或不在日历中的日期抛出 RangeError 且保留原 2026-10-16 时刻表
  await assert.rejects(
    replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-20' }),
    RangeError,
  );
  assert.equal(core.trains?.activeDate, '2026-10-16');
  assert.equal(getTrainByReference(core, 'CR:G13')?.type, 'CR400BF-Z');

  // 发布包全量校验应覆盖全部日期与全部变体
  await validatePublishedDataBundle(osm, packed);
});

test('preprocess stage 2 deduplicates variant station counts and stage 4 splits variants into routing layers', () => {
  const raw = buildMultiDateRawSchedule();
  const trainEntries = Object.fromEntries(
    Object.entries(raw).filter(([key]) => key !== 'metadata'),
  ) as Parameters<typeof getStationsWithPassenger>[0];

  const passenger = getStationsWithPassenger(trainEntries);
  // G13 与 G13#2 共享 CR:G13，不应重复计入甲站/乙站经停次数：G13(1) + K9(1) = 2
  assert.equal(passenger.stationTrainCountsByMode.display_all['CR:甲站'], 2);
  assert.equal(passenger.stationTrainCountsByMode.display_highspeed['CR:甲站'], 1);
  assert.equal(passenger.stationTrainCountsByMode.display_local['CR:甲站'], 1);

  const layers = splitScheduleIntoRoutingLayers(trainEntries as unknown as Parameters<typeof splitScheduleIntoRoutingLayers>[0]);
  assert.equal(layers.length, 2);
  assert.equal(layers[0]!.entryKeyByCanonicalId.get('CR:G13'), 'CR:G13');
  assert.equal(layers[1]!.entryKeyByCanonicalId.get('CR:G13'), 'CR:G13#2');
  assert.deepEqual(Object.keys(layers[1]!.trainsData), ['CR:G13']);
});

test('dateCalendar helpers build Monday-first grids, weekday labels and month bounds in UTC', () => {
  assert.deepEqual(parseIsoDate('2026-12-11'), { year: 2026, month: 12, day: 11 });
  assert.equal(parseIsoDate('2026-02-30'), null);
  assert.equal(formatChineseWeekday('2026-12-11'), '周五');
  assert.equal(formatChineseDateLabel('2026-12-11'), '2026-12-11（周五）');

  const bounds = resolveAvailableMonthBounds(['2026-11-26', '2026-12-11', '2027-02-09']);
  assert.deepEqual(bounds, {
    min: { year: 2026, month: 11 },
    max: { year: 2027, month: 2 },
  });
  assert.equal(compareYearMonth({ year: 2026, month: 12 }, { year: 2027, month: 1 }), -1);
  assert.deepEqual(shiftYearMonth({ year: 2026, month: 12 }, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftYearMonth({ year: 2027, month: 1 }, -1), { year: 2026, month: 12 });

  // 2026-10-01 是周四 -> 前面有 3 个空格（周一、周二、周三）
  const cells = buildCalendarMonthCells(2026, 10, new Set(['2026-10-01', '2026-10-02']));
  assert.equal(cells.length % 7, 0);
  assert.equal(cells[0]!.date, null);
  assert.equal(cells[2]!.date, null);
  assert.equal(cells[3]!.date, '2026-10-01');
  assert.equal(cells[3]!.available, true);
  assert.equal(cells[4]!.date, '2026-10-02');
  assert.equal(cells[4]!.available, true);
  assert.equal(cells[5]!.date, '2026-10-03');
  assert.equal(cells[5]!.available, false);

  // 发布日期 + 0..14 日高亮窗口（跨月/跨年及可用日期边界裁剪）
  assert.equal(addDaysToIsoDate('2026-12-11', 14), '2026-12-25');
  assert.equal(addDaysToIsoDate('2026-12-25', 14), '2027-01-08');
  assert.deepEqual(
    resolveRecommendedDateRange('2026-12-11', ['2026-12-01', '2026-12-11', '2026-12-25', '2026-12-26']),
    { start: '2026-12-11', end: '2026-12-25' },
  );
  assert.deepEqual(
    resolveRecommendedDateRange('2026-10-01', ['2026-10-01', '2026-10-02']),
    { start: '2026-10-01', end: '2026-10-02' },
  );

  // 默认日期：今天在建议范围内取今天，超出建议范围回落到建议范围最后一天
  const sampleAvailable = ['2026-12-01', '2026-12-11', '2026-12-16', '2026-12-25', '2026-12-26'];
  assert.equal(
    resolveDefaultTrainDate({
      today: '2026-12-16',
      publishDate: '2026-12-11',
      availableDates: sampleAvailable,
      fallbackDate: '2026-12-11',
    }),
    '2026-12-16',
  );
  assert.equal(
    resolveDefaultTrainDate({
      today: '2026-12-26',
      publishDate: '2026-12-11',
      availableDates: sampleAvailable,
      fallbackDate: '2026-12-11',
    }),
    '2026-12-25',
  );
  assert.equal(
    resolveDefaultTrainDate({
      today: '2026-12-05',
      publishDate: '2026-12-11',
      availableDates: sampleAvailable,
      fallbackDate: '2026-12-11',
    }),
    '2026-12-25',
  );
  assert.equal(
    resolveDefaultTrainDate({
      today: '2026-12-16',
      publishDate: '2026-10-01',
      availableDates: ['2026-10-01', '2026-10-02'],
      fallbackDate: '2026-10-01',
    }),
    '2026-10-02',
  );
});

test('data pipeline switchTrainDate switches dates in memory without refetching or flashing trainLayer and refreshes train-dependent color schemes in background', async () => {
  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const packed = await buildValidatedPackedTrainSchedule(osm, buildMultiDateRawSchedule()) as RawTrainScheduleMap;
  const runtimeConfig: RuntimeConfig & { colorScheme: string } = {
    colorScheme: 'traincount',
    showBridgeAndTunnel: true,
    showNonPassengerRailwayPoints: true,
    simplifiedLayerEnableZoomLevel: 9,
    lineWidth: 2,
    highlightcolors: { line: 'blue', point: { fill: 'white', stroke: 'blue' }, text: { fill: 'black', stroke: 'white' } },
    pointcolors: { node: 'black', station: { fill: 'blue', stroke: 'white' }, text: { fill: 'black', stroke: 'white' } },
  };
  const jsonConfig = { value: runtimeConfig };

  assert.equal(isTrainDependentColorScheme('traincount'), true);
  assert.equal(isTrainDependentColorScheme('default_highspeed'), true);
  assert.equal(isTrainDependentColorScheme('line_local'), true);
  assert.equal(isTrainDependentColorScheme('default'), false);
  assert.equal(isTrainDependentColorScheme('maxspeed'), false);

  let coreValue: CoreRuntime | null = null;
  let dataLoaderValue: DataSource | null = null;
  let configValue: MapStyleFactory | null = new MapStyleFactory(runtimeConfig);
  let styleRebuilds = 0;
  let trainLayerClears = 0;
  let trainLayerHighlightClears = 0;
  let trainLayerRefreshes = 0;
  let trainLayerVisible = false;
  let highlightedTrainId: string | null = 'CR:G13';
  let trainCacheReleases = 0;
  let fetchTrainCalls = 0;
  const refreshingStates: boolean[] = [];
  const trainLayerDateUpdates: Array<{ activeDate: string | null; isCustomDate?: boolean }> = [];
  const calendarUpdates: TrainScheduleCalendarInfo[] = [];
  const dataDates: Record<string, string> = {};

  const mapRuntimeStub = {
    isRebuildingStyleLayers: false,
    compressed_Linelayers: [],
    attachCore: () => undefined,
    refresh: () => undefined,
  };
  const trainLayerStub = {
    setCore: () => undefined,
    isVisible: () => trainLayerVisible,
    getHighlightedTrain: () => highlightedTrainId,
    clearHighlightedTrain: () => {
      trainLayerHighlightClears += 1;
      highlightedTrainId = null;
    },
    clearFeatures: () => { trainLayerClears += 1; },
    refreshCurrentFrame: () => { trainLayerRefreshes += 1; },
    setDateInfo: (info: { activeDate: string | null; isCustomDate?: boolean }) => {
      trainLayerDateUpdates.push(info);
    },
  };

  const colorSchemeRuntime = createColorSchemeRuntime({
    configService: { get: () => configValue },
    mapService: { get: () => mapRuntimeStub },
    coreService: { get: () => coreValue },
    dataLoaderService: { get: () => dataLoaderValue },
    jsonConfig,
    updateLoadingStatusText: () => undefined,
    waitForNextPaint: async () => undefined,
    rebuildStyleLayers: async () => { styleRebuilds += 1; },
    stopTrainLayerTicker: () => undefined,
    resumeTrainLayerTicker: () => undefined,
    isTrainLayerTickerRunning: () => false,
    onTrainColorSchemeRefreshing: (refreshing) => { refreshingStates.push(refreshing); },
    trainRefreshDebounceMs: 0,
  });

  const pipeline = createDataPipelineRuntime({
    onTrainScheduleChanged: (calendar) => { calendarUpdates.push(calendar); },
    createDataLoader: () => ({
      loadDataManifest: async () => null,
      loadOSMData: async () => createCoreFromOsmData(osm),
      fetchTrainData: async () => {
        fetchTrainCalls += 1;
        return structuredClone(packed);
      },
      releaseTrainDataCache: () => { trainCacheReleases += 1; },
    }),
    dataLoaderService: {
      get: () => dataLoaderValue,
      set: (value) => { dataLoaderValue = value; return value; },
    },
    coreService: {
      get: () => coreValue,
      set: (value) => { coreValue = value; return value; },
    },
    mapService: { get: () => mapRuntimeStub },
    layerStateService: { get: () => ({}) },
    trainLayerService: { get: () => trainLayerStub },
    jsonConfig,
    updateLoadingStatusText: () => undefined,
    setLoadingDataDate: (key, date) => { if (date) dataDates[key] = date; },
    waitForNextPaint: async () => undefined,
    logElapsed: () => undefined,
    registerMapEvents: () => undefined,
    initializeLayerRuntimeState: () => undefined,
    mountStyleLayers: async () => undefined,
    prepareInitialColorScheme: colorSchemeRuntime.prepareInitialColorScheme,
    scheduleTrainDependentColorSchemeRefresh: colorSchemeRuntime.scheduleTrainDependentColorSchemeRefresh,
    startTrainLayerTicker: () => undefined,
    getTodayIsoDate: () => '2026-10-14',
  });

  await pipeline.initializeDataPipeline();
  assert.equal(coreValue!.trains?.activeDate, '2026-10-14');
  assert.equal(getTrainByReference(coreValue!, 'CR:K9'), null);
  assert.equal(calendarUpdates.length, 1);
  assert.equal(calendarUpdates[0]!.activeDate, '2026-10-14');
  assert.equal(calendarUpdates[0]!.defaultDate, '2026-10-14');
  assert.deepEqual(calendarUpdates[0]!.availableDates, ['2026-10-14', '2026-10-15', '2026-10-16']);
  const fetchCallsBeforeSwitch = fetchTrainCalls;
  const cacheReleasesBeforeSwitch = trainCacheReleases;

  // 列车图层隐藏时切日：零网络重读、零 clearFeatures、零列车图层重绘，后台触发一次 traincount 配色刷新
  const rebuildsBeforeSwitch = styleRebuilds;
  await pipeline.switchTrainDate('2026-10-16');
  assert.equal(coreValue!.trains?.activeDate, '2026-10-16');
  assert.equal(getTrainByReference(coreValue!, 'CR:G13')?.type, 'CR400BF-Z');
  assert.ok(getTrainByReference(coreValue!, 'CR:K9'));
  assert.equal(fetchTrainCalls, fetchCallsBeforeSwitch, '内存中瞬切日期不应重新读取 trains.json');
  assert.equal(trainCacheReleases, cacheReleasesBeforeSwitch);
  assert.equal(trainLayerClears, 0, '切日不应调用 clearFeatures 造成列车闪白');
  assert.equal(trainLayerHighlightClears, 0, '新日期仍存在 CR:G13 时应保留高亮');
  assert.equal(trainLayerRefreshes, 0, '列车图层未开启时切日不应触发重绘');
  assert.equal(dataDates.trains, '2026-10-16');
  assert.equal(calendarUpdates.at(-1)?.activeDate, '2026-10-16');
  assert.equal(calendarUpdates.at(-1)?.defaultDate, '2026-10-14');
  assert.deepEqual(trainLayerDateUpdates.at(-1), { activeDate: '2026-10-16', isCustomDate: true, interactive: true });

  // 等待后台非阻塞配色刷新完成（含 finally 释放刷新态）
  for (let i = 0; i < 20 && (styleRebuilds === rebuildsBeforeSwitch || refreshingStates.at(-1) !== false); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.equal(styleRebuilds, rebuildsBeforeSwitch + 1, 'traincount 配色在切换日期后应在后台自动重建');
  assert.deepEqual(refreshingStates, [true, false]);

  // 开启列车图层并高亮仅在 10-14/10-16 开行的 TR:101，再切到默认配色 + 10-15：
  // 应平滑重绘一次列车图层并清理在 10-15 停运的 TR:101 高亮，同时 default 配色不触发样式重建
  await colorSchemeRuntime.switchColorScheme('default');
  trainLayerVisible = true;
  highlightedTrainId = 'TR:101';
  const rebuildsAfterDefault = styleRebuilds;
  await pipeline.switchTrainDate('2026-10-15');
  assert.equal(coreValue!.trains?.activeDate, '2026-10-15');
  assert.equal(trainLayerHighlightClears, 1, '新日期不再开行 TR:101 时应清除过期高亮');
  assert.equal(trainLayerClears, 0);
  assert.equal(trainLayerRefreshes, 1, '列车图层可见时切日应平滑重绘当前帧');
  assert.equal(fetchTrainCalls, fetchCallsBeforeSwitch);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(styleRebuilds, rebuildsAfterDefault, 'default 配色不依赖车次，切换日期无需重建样式图层');

  // 非法日期应失败并保持 2026-10-15 不变
  await assert.rejects(pipeline.switchTrainDate('2026-10-30'), RangeError);
  assert.equal(coreValue!.trains?.activeDate, '2026-10-15');

  configValue = null;
  colorSchemeRuntime.disposeColorSchemeRuntime();
});

function buildThreeStationLinearOsm() {
  return {
    metadata: { dataFetchDate: '2026-10-14' },
    ways: [
      {
        tags: { name: '测试一线', railway: 'rail', maxspeed: '200' },
        neighbour: [],
        oneway: 0,
        endpos: [[0, 0], [1, 180]],
        len: 10,
        ways: [{ nodes: [129580000, 48520000, 100000, 0], tag: 'N' }],
      },
      {
        tags: { name: '测试二线', railway: 'rail', maxspeed: '200' },
        neighbour: [],
        oneway: 0,
        endpos: [[1, 0], [2, 180]],
        len: 10,
        ways: [{ nodes: [129680000, 48520000, 100000, 0], tag: 'N' }],
      },
    ],
    stations: {
      'CR:甲站': {
        id: 'CR:甲站', name: '甲站', networkId: 'CR', cityName: '甲市',
        pos: [12958000, 4852000] as [number, number], nodes: [0], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
      'CR:乙站': {
        id: 'CR:乙站', name: '乙站', networkId: 'CR', cityName: '乙市',
        pos: [12968000, 4852000] as [number, number], nodes: [1], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
      'CR:丙站': {
        id: 'CR:丙站', name: '丙站', networkId: 'CR', cityName: '丙市',
        pos: [12978000, 4852000] as [number, number], nodes: [2], display: 0,
        display_all: 0, display_highspeed: 0, display_local: 0,
      },
    },
  };
}

test('Plan B cross-day lookback filters station, way, statistics and traincount queries by active date', async () => {
  assert.equal(shiftIsoDate('2026-10-14', -1), '2026-10-13');
  assert.equal(shiftIsoDate('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftIsoDate('2024-03-01', -1), '2024-02-29');
  assert.equal(shiftIsoDate('2026-01-01', -1), '2025-12-31');

  const osm = buildCompactPublishedOsmData(buildThreeStationLinearOsm());
  const raw: Record<string, unknown> = {
    metadata: { trainScheduleDate: '2026-10-14' },
    // 1-night overnight train departing 10-14 only: 甲 22:00 -> 乙 02:00(+1) -> 丙 06:00(+1)
    'CR:Z10': {
      id: 'CR:Z10',
      name: 'Z10',
      network: 'CR',
      type: '25T',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '22:00', leave: '22:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '02:00', leave: '02:10', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '06:00', leave: '06:00', cityName: '丙市' },
      ],
      route: {
        paths: [
          [[0, 2], [0, 0], [1, 2]],
          [[1, 2], [1, 0], [2, 2]],
        ],
        dists: [10, 10],
      },
    },
    // 2-night overnight train departing 10-14 only: 甲 21:00 -> 乙 12:00(+1) -> 丙 05:00(+2)
    'CR:Y20': {
      id: 'CR:Y20',
      name: 'Y20',
      network: 'CR',
      type: '25G',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '21:00', leave: '21:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '12:00', leave: '12:10', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '05:00', leave: '05:00', cityName: '丙市' },
      ],
      route: {
        paths: [
          [[0, 2], [0, 0], [1, 2]],
          [[1, 2], [1, 0], [2, 2]],
        ],
        dists: [10, 10],
      },
    },
    // Same-day train departing 10-14 only: must NOT carry over to 10-15
    'CR:D30': {
      id: 'CR:D30',
      name: 'D30',
      network: 'CR',
      type: 'CRH2A',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '09:00', leave: '09:00', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    // Daily identical overnight train across 10-14..10-16: stays single canonical record
    'CR:Z99': {
      id: 'CR:Z99',
      name: 'Z99',
      network: 'CR',
      type: '25T',
      rundays: ['20261014', '20261015', '20261016'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '23:00', leave: '23:00', cityName: '甲市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '05:30', leave: '05:30', cityName: '丙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 0], [2, 2]]], dists: [20] },
    },
  };

  const packed = await buildValidatedPackedTrainSchedule(osm, raw);
  const core = createCoreFromOsmData(osm);

  // --- 2026-10-14 (始发日，无前一日开行数据) ---
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-14' });
  assert.deepEqual([...core.trains!.trainsMap.keys()].sort(), ['CR:D30', 'CR:Y20', 'CR:Z10', 'CR:Z99']);
  assert.deepEqual(getTrainByReference(core, 'CR:Z10')?.serviceDayOffsets, [0]);
  assert.deepEqual(getTrainByReference(core, 'CR:Z10')?.serviceOriginDates, ['2026-10-14']);
  // 10-14 仅 Day 0 生效：Z10 在甲站 22:00 始发命中，在乙/丙次日停站不命中
  assert.deepEqual(queryTrainsByStation(core, [['CR:甲站']]).map((row) => row.trainId).sort(), ['CR:D30', 'CR:Y20', 'CR:Z10', 'CR:Z99']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站']]).map((row) => row.trainId), ['CR:D30']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:丙站']]).map((row) => row.trainId), []);
  // 直达查询按上车站出发日过滤
  assert.deepEqual(queryTrainsByStation(core, [['CR:甲站'], ['CR:丙站']]).map((row) => row.trainId).sort(), ['CR:Y20', 'CR:Z10', 'CR:Z99']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站'], ['CR:丙站']]).map((row) => row.trainId), []);
  // 路段查询：way 0 上靠近甲站（~22:15 Day 0）命中 Z10，靠近乙站（~01:45 Day 1）不命中 Z10；way 1 全段为 Day 1 不命中
  const way0NearA14 = queryTrainsByWayPoint(core, 0, [12959000, 4852000]);
  assert.ok(way0NearA14.trains.some((item) => item.trainId === 'CR:Z10'));
  const way0NearB14 = queryTrainsByWayPoint(core, 0, [12967000, 4852000]);
  assert.ok(!way0NearB14.trains.some((item) => item.trainId === 'CR:Z10'));
  const way1Mid14 = queryTrainsByWayPoint(core, 1, [12973000, 4852000]);
  assert.ok(!way1Mid14.trains.some((item) => item.trainId === 'CR:Z10'));

  // --- 2026-10-15 (次日：D30 停运，Z10/Y20 从 10-14 跨日带入，Z99 保持单一规范条目) ---
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-15' });
  assert.deepEqual([...core.trains!.trainsMap.keys()].sort(), ['CR:Y20', 'CR:Z10', 'CR:Z99']);
  assert.deepEqual(getTrainByReference(core, 'CR:Z10')?.serviceDayOffsets, [1]);
  assert.deepEqual(getTrainByReference(core, 'CR:Z10')?.serviceOriginDates, ['2026-10-14']);
  assert.deepEqual(getTrainByReference(core, 'CR:Y20')?.serviceDayOffsets, [1]);
  assert.deepEqual(getTrainByReference(core, 'CR:Z99')?.serviceDayOffsets, [0, 1]);
  assert.deepEqual(getTrainByReference(core, 'CR:Z99')?.serviceOriginDates, ['2026-10-15', '2026-10-14']);
  // 10-15 单站查询：甲站只有当日始发的 Z99；乙站有 Z10 & Y20；丙站有 Z10 & Z99（Y20 要到 10-16 才到丙站）
  assert.deepEqual(queryTrainsByStation(core, [['CR:甲站']]).map((row) => row.trainId), ['CR:Z99']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站']]).map((row) => row.trainId).sort(), ['CR:Y20', 'CR:Z10']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:丙站']]).map((row) => row.trainId).sort(), ['CR:Z10', 'CR:Z99']);
  // 10-15 直达查询：甲->丙仅 Z99；乙->丙有 Z10 & Y20（乙站均在 Day 1 离开）
  assert.deepEqual(queryTrainsByStation(core, [['CR:甲站'], ['CR:丙站']]).map((row) => row.trainId), ['CR:Z99']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站'], ['CR:丙站']]).map((row) => row.trainId).sort(), ['CR:Y20', 'CR:Z10']);
  // 10-15 路段查询：way 0 近甲站（Day 0）不含 Z10，近乙站（Day 1 ~01:45）含 Z10；way 1 中点含 Z10
  const way0NearA15 = queryTrainsByWayPoint(core, 0, [12959000, 4852000]);
  assert.ok(!way0NearA15.trains.some((item) => item.trainId === 'CR:Z10'));
  const way0NearB15 = queryTrainsByWayPoint(core, 0, [12967000, 4852000]);
  assert.ok(way0NearB15.trains.some((item) => item.trainId === 'CR:Z10'));
  const way1Mid15 = queryTrainsByWayPoint(core, 1, [12973000, 4852000]);
  assert.ok(way1Mid15.trains.some((item) => item.trainId === 'CR:Z10'));
  // 10-15 统计：甲站仅 1 趟（Z99），乙站 2 趟（Z10/Y20），丙站 2 趟（Z10/Z99）
  const stats15 = analyzeTrainStatistics(core.trains!.trainsMap.values());
  assert.equal(stats15.stations.find((item) => item.stationId === 'CR:甲站')?.trainCount, 1);
  assert.equal(stats15.stations.find((item) => item.stationId === 'CR:乙站')?.trainCount, 2);
  assert.equal(stats15.stations.find((item) => item.stationId === 'CR:丙站')?.trainCount, 2);
  // 10-15 搜索建议与车次详情：跨日承接车次携带始发日期提示，每日同图车次不冗余显示
  const z10Suggestions = buildUnifiedSearchSuggestions({ core, query: 'Z10', types: ['train'] });
  assert.equal(z10Suggestions.length, 1);
  assert.match(z10Suggestions[0]!.description || '', /2026-10-14 始发/);
  const stationSuggestions = buildUnifiedSearchSuggestions({ core, query: '甲站', types: ['station'] });
  assert.match(stationSuggestions[0]!.description || '', /1 趟列车/);
  const z10Detail = buildTrainSearchResult({
    core,
    trainReference: 'Z10',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(z10Detail.choicesPayload, undefined);
  assert.match(z10Detail.infoPayload?.serviceSummary || '', /2026-10-14 始发/);
  const z99Detail = buildTrainSearchResult({
    core,
    trainReference: 'Z99',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(z99Detail.choicesPayload, undefined);
  assert.equal(z99Detail.infoPayload?.serviceSummary, undefined);
  assert.deepEqual(z99Detail.infoPayload?.queryDates, [
    { originDate: '2026-10-14', dayOffset: 1, label: '跨日在途' },
    { originDate: '2026-10-15', dayOffset: 0, label: '当日始发' },
  ]);
  assert.deepEqual(z99Detail.infoPayload?.operatingDates, ['2026-10-14', '2026-10-15', '2026-10-16']);
  assert.match(z99Detail.infoPayload?.operatingDateSummary || '', /每日开行/);
  assert.equal(z99Detail.infoPayload?.otherTimetables, undefined);

  // --- 2026-10-16 (第三日：Z10 结束，2 晚车 Y20 仍以 offset [2] 带入丙站) ---
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-16' });
  assert.deepEqual([...core.trains!.trainsMap.keys()].sort(), ['CR:Y20', 'CR:Z99']);
  assert.deepEqual(getTrainByReference(core, 'CR:Y20')?.serviceDayOffsets, [2]);
  assert.deepEqual(getTrainByReference(core, 'CR:Y20')?.serviceOriginDates, ['2026-10-14']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站']]).map((row) => row.trainId), []);
  assert.deepEqual(queryTrainsByStation(core, [['CR:丙站']]).map((row) => row.trainId).sort(), ['CR:Y20', 'CR:Z99']);
});

test('Plan B disambiguates split timetable-change instances and filters traincount legs by active date', async () => {
  assert.equal(isValidTrainReference('CR:Z204@2026-10-14', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainReference('CR:Z204@2026-02-30', CURRENT_RAIL_SYSTEM_PROFILE), false);
  assert.equal(isValidTrainReference('CR:Z204@invalid', CURRENT_RAIL_SYSTEM_PROFILE), false);

  const osm = buildCompactPublishedOsmData(buildThreeStationLinearOsm());
  const raw: Record<string, unknown> = {
    metadata: { trainScheduleDate: '2026-10-14' },
    // 调图前（10-14 始发）：甲 20:00 -> 乙 22:00（纯 Day 0 跑 way 0）-> 丙 06:04(+1)（跨夜跑 way 1）
    'CR:Z204': {
      id: 'CR:Z204',
      name: 'Z204',
      network: 'CR',
      type: '25T',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '20:00', leave: '20:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '21:50', leave: '22:00', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '06:04', leave: '06:04', cityName: '丙市' },
      ],
      route: {
        paths: [
          [[0, 2], [0, 0], [1, 2]],
          [[1, 2], [1, 0], [2, 2]],
        ],
        dists: [10, 10],
      },
    },
    // 调图后（10-15 起始发）：仅乙 22:30 -> 丙 06:36(+1)（跑 way 1）
    'CR:Z204#2': {
      id: 'CR:Z204',
      name: 'Z204',
      network: 'CR',
      type: '25T',
      rundays: ['20261015', '20261016'],
      stops: [
        { station: '乙站', stationId: 'CR:乙站', arrive: '22:30', leave: '22:30', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '06:36', leave: '06:36', cityName: '丙市' },
      ],
      route: {
        paths: [[[1, 2], [1, 0], [2, 2]]],
        dists: [10],
      },
    },
  };

  const packed = await buildValidatedPackedTrainSchedule(osm, raw);
  const core = createCoreFromOsmData(osm);
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-15' });

  // 10-15 同时存在两套不同时刻表，按始发日期拆分独立实例
  assert.deepEqual(
    core.trains!.trainIdsByName.get('Z204'),
    ['CR:Z204@2026-10-15', 'CR:Z204@2026-10-14'],
  );
  assert.equal(getTrainByReference(core, 'Z204'), null);
  const oct15 = getTrainByReference(core, 'CR:Z204@2026-10-15');
  const oct14 = getTrainByReference(core, 'CR:Z204@2026-10-14');
  assert.ok(oct15 && oct14);
  assert.equal(oct15.canonicalId, 'CR:Z204');
  assert.deepEqual(oct15.serviceDayOffsets, [0]);
  assert.equal(oct14.canonicalId, 'CR:Z204');
  assert.deepEqual(oct14.serviceDayOffsets, [1]);

  // 站点查询精确落到各自生效的实例
  assert.deepEqual(queryTrainsByStation(core, [['CR:甲站']]).map((row) => row.trainId), []);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站']]).map((row) => row.trainId), ['CR:Z204@2026-10-15']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:丙站']]).map((row) => row.trainId), ['CR:Z204@2026-10-14']);
  assert.deepEqual(queryTrainsByStation(core, [['CR:乙站'], ['CR:丙站']]).map((row) => row.trainId), ['CR:Z204@2026-10-15']);

  // 搜索建议列出两套并附带始发日期提示
  const suggestions = buildUnifiedSearchSuggestions({ core, query: 'Z204', types: ['train'] });
  assert.equal(suggestions.length, 2);
  assert.deepEqual(suggestions.map((item) => item.trainId), ['CR:Z204@2026-10-15', 'CR:Z204@2026-10-14']);
  assert.match(suggestions[0]!.description || '', /2026-10-15 始发/);
  assert.match(suggestions[1]!.description || '', /2026-10-14 始发/);

  // 直接搜索 Z204 / CR:Z204 返回候选选择卡片；点击具体实例 ID 返回对应时刻表详情
  for (const ambiguousRef of ['Z204', 'CR:Z204']) {
    const choiceResult = buildTrainSearchResult({
      core,
      trainReference: ambiguousRef,
      trainTableFilter: {},
      formatDuration: (m) => `${m}m`,
      formatDurationCompact: (m) => `${m}m`,
    });
    assert.equal(choiceResult.errorText, undefined);
    assert.equal(choiceResult.choicesPayload?.mode, 'train-choices');
    assert.equal(choiceResult.choicesPayload?.activeDate, '2026-10-15');
    assert.deepEqual(
      choiceResult.choicesPayload?.choices.map((item) => ({
        trainId: item.trainId,
        originStation: item.originStation,
        destinationStation: item.destinationStation,
        stopCount: item.stopCount,
      })),
      [
        { trainId: 'CR:Z204@2026-10-15', originStation: '乙站', destinationStation: '丙站', stopCount: 2 },
        { trainId: 'CR:Z204@2026-10-14', originStation: '甲站', destinationStation: '丙站', stopCount: 3 },
      ],
    );
  }

  const exactResult = buildTrainSearchResult({
    core,
    trainReference: 'CR:Z204@2026-10-14',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(exactResult.choicesPayload, undefined);
  assert.equal(exactResult.infoPayload?.trainId, 'CR:Z204@2026-10-14');
  assert.equal(exactResult.infoPayload?.schedule.length, 3);
  assert.match(exactResult.infoPayload?.serviceSummary || '', /2026-10-14 始发/);
  assert.deepEqual(exactResult.infoPayload?.queryDates, [
    { originDate: '2026-10-14', dayOffset: 1, label: '跨日在途' },
  ]);
  assert.deepEqual(exactResult.infoPayload?.operatingDates, ['2026-10-14']);
  assert.equal(exactResult.infoPayload?.otherTimetables?.length, 1);
  assert.equal(exactResult.infoPayload?.otherTimetables?.[0]?.trainId, 'CR:Z204@2026-10-15');
  assert.equal(exactResult.infoPayload?.otherTimetables?.[0]?.activeOnQueryDate, true);

  // traincount 配色只计当日生效区间：10-15 上 way 0 无车（#1 的甲->乙在 10-14 完成），way 1 有车
  const trainCountScheme = createColorScheme('traincount');
  await trainCountScheme.init({
    waysMap: core.rail.waysMap,
    loadTrainData: async () => core.trains!.trainsMap,
  });
  assert.equal(trainCountScheme.getLineType(core.rail.waysMap.get(0)!), 'train_count_level_0');
  assert.equal(trainCountScheme.getLineType(core.rail.waysMap.get(1)!), 'train_count_level_1');

  // 调图日 10-15 的列车位置：03:00 仅 10-14 始发旧图在途，23:00 仅 10-15 始发新图在途
  assert.equal(getTrainPositions(core, 'CR:Z204@2026-10-14', 3 * 60).length, 1);
  assert.equal(getTrainPositions(core, 'CR:Z204@2026-10-14', 3 * 60)[0]?.date, 1);
  assert.equal(getTrainPositions(core, 'CR:Z204@2026-10-15', 3 * 60).length, 0);
  assert.equal(getTrainPositions(core, 'CR:Z204@2026-10-14', 23 * 60).length, 0);
  assert.equal(getTrainPositions(core, 'CR:Z204@2026-10-15', 23 * 60).length, 1);
  assert.equal(getTrainPositions(core, 'CR:Z204@2026-10-15', 23 * 60)[0]?.date, 0);

  // 调图日 10-15 的中转查询：21:00 从乙->丙只能乘新图 22:30，不能乘已过期的 10-14 旧图 22:00；从甲->丙无车
  const oct15FromB = transferCalculate(core, {
    filter: {},
    fromStationIds: 'CR:乙站',
    toStationIds: 'CR:丙站',
    startTimeMinutes: 21 * 60,
  });
  assert.equal(oct15FromB.length, 1);
  assert.equal(oct15FromB[0]!.trains[0]!.trainId, 'CR:Z204@2026-10-15');
  assert.equal(oct15FromB[0]!.trains[0]!.leave, 22 * 60 + 30);
  assert.equal(oct15FromB[0]!.trains[0]!.arrive, 1440 + 6 * 60 + 36);
  const oct15FromA = transferCalculate(core, {
    filter: {},
    fromStationIds: 'CR:甲站',
    toStationIds: 'CR:丙站',
    startTimeMinutes: 19 * 60,
  });
  assert.deepEqual(oct15FromA, []);
});

test('multi-date getTrainPositions respects active serviceDayOffsets across 1-night and 2-night schedules', async () => {
  const osm = buildCompactPublishedOsmData(buildThreeStationLinearOsm());
  const raw: Record<string, unknown> = {
    metadata: { trainScheduleDate: '2026-10-14' },
    // 仅 10-14 始发的 1 晚跨夜车：22:00 -> 02:00(+1) -> 06:00(+1)
    'CR:Z10': {
      id: 'CR:Z10',
      name: 'Z10',
      network: 'CR',
      type: '25T',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '22:00', leave: '22:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '02:00', leave: '02:10', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '06:00', leave: '06:00', cityName: '丙市' },
      ],
      route: {
        paths: [
          [[0, 2], [0, 0], [1, 2]],
          [[1, 2], [1, 0], [2, 2]],
        ],
        dists: [10, 10],
      },
    },
    // 10-14 与 10-15 始发的 2 晚跨夜车：21:00 -> 12:00(+1) -> 05:00(+2)
    'CR:Y20': {
      id: 'CR:Y20',
      name: 'Y20',
      network: 'CR',
      type: '25G',
      rundays: ['20261014', '20261015'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '21:00', leave: '21:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '12:00', leave: '12:10', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '05:00', leave: '05:00', cityName: '丙市' },
      ],
      route: {
        paths: [
          [[0, 2], [0, 0], [1, 2]],
          [[1, 2], [1, 0], [2, 2]],
        ],
        dists: [10, 10],
      },
    },
    // 10-16 开行的日间短途车，用于将 2026-10-16 纳入日历范围
    'CR:D1': {
      id: 'CR:D1',
      name: 'D1',
      network: 'CR',
      type: 'CRH2A',
      rundays: ['20261016'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '08:30', leave: '08:30', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
  };

  const packed = await buildValidatedPackedTrainSchedule(osm, raw);
  const core = createCoreFromOsmData(osm);

  // 10-14：Z10 仅 23:00 在途（offset 0），03:00 不应幻影出现 10-13 班次
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-14' });
  assert.equal(getTrainPositions(core, 'CR:Z10', 3 * 60).length, 0);
  const z10Night14 = getTrainPositions(core, 'CR:Z10', 23 * 60);
  assert.equal(z10Night14.length, 1);
  assert.equal(z10Night14[0]!.date, 0);

  // 10-15：Z10 仅 03:00 在途（offset 1），23:00 不应幻影出现 10-15 始发；Y20 在 03:00 仅 10-14 班次（date=1），无 date=2 幻影
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-15' });
  const z10Morning15 = getTrainPositions(core, 'CR:Z10', 3 * 60);
  assert.equal(z10Morning15.length, 1);
  assert.equal(z10Morning15[0]!.date, 1);
  assert.equal(getTrainPositions(core, 'CR:Z10', 23 * 60).length, 0);
  assert.deepEqual(getTrainPositions(core, 'CR:Y20', 3 * 60).map((pos) => pos.date), [1]);

  // 10-16：Y20 同时存在 10-15（date=1）与 10-14（date=2）两趟在途，03:00 应同时返回两个位置，23:00 无 10-16 始发
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-16' });
  assert.deepEqual(getTrainPositions(core, 'CR:Y20', 3 * 60).map((pos) => pos.date), [1, 2]);
  assert.deepEqual(getTrainPositions(core, 'CR:Y20', 23 * 60).map((pos) => pos.date), [1]);
});

test('multi-date transferCalculate, FVT/LVT and minimalTransferTime handle carry-over, future-only trains and timetable changes', async () => {
  const osm = buildCompactPublishedOsmData(buildThreeStationLinearOsm());
  const raw: Record<string, unknown> = {
    metadata: { trainScheduleDate: '2026-10-14' },
    // 仅 10-14 开行：甲 10:00 -> 乙 11:00
    'CR:G1': {
      id: 'CR:G1',
      name: 'G1',
      network: 'CR',
      type: 'CR400AF',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '10:00', leave: '10:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '11:00', leave: '11:00', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    // 仅 10-16 开行（10-14 当日未开行，隔 2 天）：乙 09:00 -> 丙 10:00
    'CR:G2': {
      id: 'CR:G2',
      name: 'G2',
      network: 'CR',
      type: 'CR400BF',
      rundays: ['20261016'],
      stops: [
        { station: '乙站', stationId: 'CR:乙站', arrive: '09:00', leave: '09:00', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '10:00', leave: '10:00', cityName: '丙市' },
      ],
      route: { paths: [[[1, 2], [1, 0], [2, 2]]], dists: [10] },
    },
    // 仅 10-14 开行的跨夜车：甲 22:00 -> 乙 02:00(+1) -> 丙 06:00(+1)
    'CR:Z10': {
      id: 'CR:Z10',
      name: 'Z10',
      network: 'CR',
      type: '25T',
      rundays: ['20261014'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '22:00', leave: '22:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '02:00', leave: '02:00', cityName: '乙市' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '06:00', leave: '06:00', cityName: '丙市' },
      ],
      route: {
        paths: [
          [[0, 2], [0, 0], [1, 2]],
          [[1, 2], [1, 0], [2, 2]],
        ],
        dists: [10, 10],
      },
    },
    // 10-14..10-15 旧图，10-16 切换新图 #2
    'CR:G13': {
      id: 'CR:G13',
      name: 'G13',
      network: 'CR',
      type: 'CR400AF',
      rundays: ['20261014', '20261015'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '08:10', leave: '08:10', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    'CR:G13#2': {
      id: 'CR:G13',
      name: 'G13',
      network: 'CR',
      type: 'CR400BF-Z',
      rundays: ['20261016'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '09:30', leave: '09:30', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '09:42', leave: '09:42', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
  };

  const packed = await buildValidatedPackedTrainSchedule(osm, raw);
  const core = createCoreFromOsmData(osm);

  // --- 1. 2026-10-14：仅筛选高铁（G）时，必须能接驳 2 天后（10-16）才开行的未来车次 G2 ---
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-14' });
  assert.equal(core.trains!.trainsMap.has('CR:G2'), false, 'G2 在 10-14 当日停运，不应出现在当日 trainsMap');
  const gOnly = { G: { active: true }, Z: { active: false } };
  const futureTransfer = transferCalculate(core, {
    filter: gOnly,
    fromStationIds: 'CR:甲站',
    toStationIds: 'CR:丙站',
    startTimeMinutes: 8 * 60 + 30,
  });
  assert.equal(futureTransfer.length, 1);
  assert.deepEqual(futureTransfer[0]!.trains.map((leg) => leg.trainId), ['CR:G1', 'CR:G2']);
  assert.equal(futureTransfer[0]!.trains[0]!.leave, 10 * 60);
  assert.equal(futureTransfer[0]!.trains[1]!.leave, 2 * 1440 + 9 * 60);
  assert.equal(futureTransfer[0]!.arrive, 2 * 1440 + 10 * 60);
  assert.equal(Object.isFrozen(futureTransfer[0]!.trains[1]!.train), true);
  // 未来车次不在 trainsMap 中，但前端时间轴与悬停预览仍能读取 leg.train 正常渲染
  const futureTimeline = buildTransferTimeline(futureTransfer[0]!, (id) => getTrainByReference(core, id), (m) => `${m}m`);
  assert.ok(futureTimeline.some((item) => item.type === 'train-group' && item.trainId === 'CR:G2' && item.desc === '乙站 → 丙站'));
  const futurePreview = buildTransferHoverPreview(futureTransfer[0]!, (id) => getTrainByReference(core, id));
  assert.deepEqual(futurePreview.stops, ['CR:甲站', 'CR:乙站', 'CR:丙站']);
  assert.equal(futurePreview.paths.length, 2);

  // 10-14 仅高铁的 FVT/LVT/minimalTransferTime：10-15 08:00 的 G13#1 仍可赶上 10-16 09:00 的 G2，但 10-16 改图后的 G13#2(09:30)赶不上，因此 LVT 精确落在 10-15 08:00 (1920)
  const fvt14 = getStationFirstVisitTime(core, { filter: gOnly, fromStationIds: 'CR:甲站', toStationIds: 'CR:丙站', startTimeMinutes: 8 * 60 + 30 });
  assert.equal(fvt14.get('CR:丙站'), 2 * 1440 + 10 * 60);
  const lvt14 = getStationLastVisitTime(core, { filter: gOnly, fromStationIds: 'CR:甲站', toStationIds: 'CR:丙站' }, fvt14);
  assert.equal(lvt14.get('CR:甲站'), 1440 + 8 * 60);
  const mtt14 = await minimalTransferTimeAsync(core, { filter: gOnly, fromStationIds: 'CR:甲站', toStationIds: 'CR:丙站' }, { includeJourneys: true });
  assert.deepEqual(mtt14.map(({ journey: _j, ...range }) => range), [{ departL: 0, departR: 1439, arrive: 2 * 1440 + 10 * 60 }]);
  assert.deepEqual(mtt14[0]!.journey!.map((leg) => leg.trainId), ['CR:G13', 'CR:G2']);
  assert.equal(mtt14[0]!.journey![0]!.leave, 1440 + 8 * 60);

  // 10-14 01:00 从乙->丙（仅 Z）：不能误乘不存在的 10-13 始发 Z10，只能乘 10-14 始发的 +1 天 02:00
  const zOnly = { Z: { active: true }, G: { active: false } };
  const oct14EarlyZ = transferCalculate(core, {
    filter: zOnly,
    fromStationIds: 'CR:乙站',
    toStationIds: 'CR:丙站',
    startTimeMinutes: 60,
  });
  assert.equal(oct14EarlyZ.length, 1);
  assert.equal(oct14EarlyZ[0]!.trains[0]!.leave, 1440 + 2 * 60);
  assert.equal(oct14EarlyZ[0]!.arrive, 1440 + 6 * 60);

  // --- 2. 2026-10-15：前日跨夜 Z10 可在 02:00 登乘（dayOffset=-1），03:00 后停运无方案；G13 跨过午夜切换到 10-16 新图 #2 ---
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-15' });
  const oct15CarryZ = transferCalculate(core, {
    filter: zOnly,
    fromStationIds: 'CR:乙站',
    toStationIds: 'CR:丙站',
    startTimeMinutes: 60,
  });
  assert.equal(oct15CarryZ.length, 1);
  assert.equal(oct15CarryZ[0]!.trains[0]!.trainId, 'CR:Z10');
  assert.equal(oct15CarryZ[0]!.trains[0]!.leave, 2 * 60);
  assert.equal(oct15CarryZ[0]!.arrive, 6 * 60);
  assert.deepEqual(
    transferCalculate(core, { filter: zOnly, fromStationIds: 'CR:乙站', toStationIds: 'CR:丙站', startTimeMinutes: 3 * 60 }),
    [],
  );
  // 有限日历下 minimalTransferTime 保留 00:00..02:00 可达窗口，后续无车不再整段清空
  assert.deepEqual(
    minimalTransferTime(core, { filter: zOnly, fromStationIds: 'CR:乙站', toStationIds: 'CR:丙站' }),
    [{ departL: 0, departR: 2 * 60, arrive: 6 * 60 }],
  );

  // 10-15 09:00 甲->乙：错过当日 08:00 旧图 G13 后，次日（10-16）应自动匹配新图 G13#2（09:30 -> 09:42）
  const oct15LateG13 = transferCalculate(core, {
    filter: gOnly,
    fromStationIds: 'CR:甲站',
    toStationIds: 'CR:乙站',
    startTimeMinutes: 9 * 60,
  });
  assert.equal(oct15LateG13.length, 1);
  assert.equal(oct15LateG13[0]!.trains[0]!.trainId, 'CR:G13@2026-10-16');
  assert.equal(oct15LateG13[0]!.trains[0]!.train.type, 'CR400BF-Z');
  assert.equal(oct15LateG13[0]!.trains[0]!.leave, 1440 + 9 * 60 + 30);
  assert.equal(oct15LateG13[0]!.arrive, 1440 + 9 * 60 + 42);

  // 10-15 甲->乙 全天最早到达窗口：00:00..08:00 走旧图 G13，08:01..23:59 走 10-16 新图 G13#2
  const oct15MttG13 = await minimalTransferTimeAsync(core, {
    filter: gOnly,
    fromStationIds: 'CR:甲站',
    toStationIds: 'CR:乙站',
  }, { includeJourneys: true });
  assert.deepEqual(
    oct15MttG13.map(({ journey: _j, ...range }) => range),
    [
      { departL: 0, departR: 8 * 60, arrive: 8 * 60 + 10 },
      { departL: 8 * 60 + 1, departR: 1439, arrive: 1440 + 9 * 60 + 42 },
    ],
  );
  assert.equal(oct15MttG13[0]!.journey![0]!.trainId, 'CR:G13');
  assert.equal(oct15MttG13[1]!.journey![0]!.trainId, 'CR:G13@2026-10-16');
  assert.equal(oct15MttG13[1]!.journey![0]!.leave, 1440 + 9 * 60 + 30);
});

test('train detail shows operating dates, multiple query dates and clickable past/future alternate timetables', async () => {
  assert.deepEqual(
    compressOperatingDateRanges(['2026-11-26', '2026-11-27', '2026-11-28', '2026-12-01', '2026-12-31', '2027-01-01']),
    ['2026-11-26 ~ 11-28', '2026-12-01', '2026-12-31 ~ 2027-01-01'],
  );
  assert.equal(
    formatOperatingDateSummary(
      ['2026-10-14', '2026-10-15', '2026-10-16'],
      ['2026-10-14', '2026-10-15', '2026-10-16'],
    ),
    '2026-10-14 ~ 10-16（每日开行）',
  );
  assert.equal(
    formatOperatingDateSummary(['2026-10-01', '2026-10-03', '2026-10-05', '2026-10-07']),
    '2026-10-01、2026-10-03、2026-10-05 等',
  );

  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const packed = await buildValidatedPackedTrainSchedule(osm, buildMultiDateRawSchedule());
  const core = createCoreFromOsmData(osm);

  // 2026-10-14：G13 当日按 #1 开行，详情页直接打开 #1 并展示未来 10-16 的不同时刻表 #2
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-14' });
  const oct14G13 = buildTrainSearchResult({
    core,
    trainReference: 'G13',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(oct14G13.choicesPayload, undefined);
  assert.equal(oct14G13.highlightedTrainId, 'CR:G13');
  assert.deepEqual(oct14G13.infoPayload?.queryDates, [
    { originDate: '2026-10-14', dayOffset: 0, label: '当日始发' },
  ]);
  assert.deepEqual(oct14G13.infoPayload?.operatingDates, ['2026-10-14', '2026-10-15']);
  assert.equal(oct14G13.infoPayload?.operatingDateSummary, '2026-10-14 ~ 10-15');
  assert.equal(oct14G13.infoPayload?.otherTimetables?.length, 1);
  assert.equal(oct14G13.infoPayload?.otherTimetables?.[0]?.trainId, 'CR:G13@2026-10-16');
  assert.equal(oct14G13.infoPayload?.otherTimetables?.[0]?.departTime, 9 * 60 + 30);

  // 在 2026-10-14 下点击/悬停其他日期时刻表 CR:G13@2026-10-16，可直接预览路线并打开该版本详情
  const previewFuture = buildTrainPreviewSelection({ core, trainReference: 'CR:G13@2026-10-16' });
  assert.ok(previewFuture);
  assert.equal(previewFuture.trainId, 'CR:G13@2026-10-16');
  const openFuture = buildTrainSearchResult({
    core,
    trainReference: 'CR:G13@2026-10-16',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(openFuture.highlightedTrainId, '', '非当日开行时刻表不应在当日火车图层上高亮');
  assert.equal(openFuture.infoPayload?.activeDate, '2026-10-14');
  assert.equal(openFuture.infoPayload?.queryDates, undefined);
  assert.deepEqual(openFuture.infoPayload?.operatingDates, ['2026-10-16']);
  assert.equal(openFuture.infoPayload?.otherTimetables?.[0]?.trainId, 'CR:G13');
  assert.equal(openFuture.infoPayload?.otherTimetables?.[0]?.activeOnQueryDate, true);

  // 2026-10-16：G13 当日按 #2 开行，详情页仍应展示已过去的 10-14..10-15 不同时刻表 #1
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-10-16' });
  const oct16G13 = buildTrainSearchResult({
    core,
    trainReference: 'G13',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(oct16G13.infoPayload?.trainModelType, 'CR400BF-Z');
  assert.deepEqual(oct16G13.infoPayload?.operatingDates, ['2026-10-16']);
  assert.equal(oct16G13.infoPayload?.otherTimetables?.length, 1);
  assert.equal(oct16G13.infoPayload?.otherTimetables?.[0]?.trainId, 'CR:G13@2026-10-14');
  assert.deepEqual(oct16G13.infoPayload?.otherTimetables?.[0]?.operatingDates, ['2026-10-14', '2026-10-15']);
  const openPast = buildTrainSearchResult({
    core,
    trainReference: 'CR:G13@2026-10-14',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  });
  assert.equal(openPast.infoPayload?.trainModelType, 'CR400AF');
  assert.equal(openPast.highlightedTrainId, '');
});

test('buildTrainMiniCalendarView renders 1-week default window with pattern summary, continuous operating bands, unique query dot, boxed in-transit origins and expanded range', () => {
  // 1. 前日跨夜承接车次（12-11 周五查询，12-10 周四始发在途，12-11 未始发，12-12 周六再次开行）
  const carryOver = buildTrainMiniCalendarView({
    activeDate: '2026-12-11',
    queryOriginDates: ['2026-12-10'],
    operatingDates: ['2026-11-26', '2026-12-08', '2026-12-10', '2026-12-12', '2027-01-05'],
    availableDates: ['2026-11-26', '2026-12-10', '2026-12-11', '2026-12-12', '2027-01-05'],
    expanded: false,
  });
  assert.ok(carryOver);
  assert.equal(carryOver.headerLabel, '12月');
  assert.equal(carryOver.weeks.length, 1);
  assert.equal(carryOver.canExpand, true);
  assert.equal(carryOver.hasHiddenCarryOverOrigin, false);
  const flatCarry = carryOver.weeks.flat();
  assert.equal(flatCarry.length, 7);
  assert.equal(flatCarry[0]!.date, '2026-12-07');
  assert.equal(flatCarry.at(-1)!.date, '2026-12-13');
  // 查询日圆点唯一
  assert.deepEqual(flatCarry.filter((c) => c.isQueryDate).map((c) => c.date), ['2026-12-11']);
  // 12-10 加框并高亮，12-11 仅圆点不高亮不加框，12-12 仅高亮不加框
  const c10 = flatCarry.find((c) => c.date === '2026-12-10')!;
  const c11 = flatCarry.find((c) => c.date === '2026-12-11')!;
  const c12 = flatCarry.find((c) => c.date === '2026-12-12')!;
  assert.deepEqual({ q: c10.isQueryDate, box: c10.isInTransitOrigin, op: c10.isOperating }, { q: false, box: true, op: true });
  assert.deepEqual({ q: c11.isQueryDate, box: c11.isInTransitOrigin, op: c11.isOperating }, { q: true, box: false, op: false });
  assert.deepEqual({ q: c12.isQueryDate, box: c12.isInTransitOrigin, op: c12.isOperating }, { q: false, box: false, op: true });

  // 2. 每日跨夜车（12-10 和 12-11 两日开行的车都在路上 -> 两日均加框，圆点仅在 12-11，连续开行条首尾圆角正确）
  const dailyOvernight = buildTrainMiniCalendarView({
    activeDate: '2026-12-11',
    queryOriginDates: ['2026-12-10', '2026-12-11'],
    operatingDates: ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'],
    expanded: false,
  })!;
  assert.equal(dailyOvernight.summaryLabel, '12/9–12/12 每日');
  const flatOvernight = dailyOvernight.weeks.flat();
  assert.deepEqual(flatOvernight.filter((c) => c.isQueryDate).map((c) => c.date), ['2026-12-11']);
  assert.deepEqual(flatOvernight.filter((c) => c.isInTransitOrigin).map((c) => c.date), ['2026-12-10', '2026-12-11']);
  assert.equal(flatOvernight.find((c) => c.date === '2026-12-09')?.isOperatingStart, true);
  assert.equal(flatOvernight.find((c) => c.date === '2026-12-09')?.isOperatingEnd, false);
  assert.equal(flatOvernight.find((c) => c.date === '2026-12-10')?.isOperatingStart, false);
  assert.equal(flatOvernight.find((c) => c.date === '2026-12-12')?.isOperatingEnd, true);

  // 3. 周一跨夜承接（12-14 周一查询，12-13 周日始发仍在途，单周视图标记 hasHiddenCarryOverOrigin）
  const mondayCarryOver = buildTrainMiniCalendarView({
    activeDate: '2026-12-14',
    queryOriginDates: ['2026-12-13', '2026-12-14'],
    operatingDates: ['2026-12-13', '2026-12-14', '2026-12-15'],
    expanded: false,
  })!;
  assert.equal(mondayCarryOver.hasHiddenCarryOverOrigin, true);

  // 4. 查看远期调图版本（12-11 查询，但该版本 12-28 起才开行）：默认锚定到 12-28 所在单周，展开后覆盖 12-11 圆点
  const futureVariantCompact = buildTrainMiniCalendarView({
    activeDate: '2026-12-11',
    queryOriginDates: [],
    operatingDates: ['2026-12-28', '2026-12-29', '2027-01-05'],
    availableDates: ['2026-11-26', '2026-12-11', '2026-12-28', '2027-01-05'],
    expanded: false,
  })!;
  assert.equal(futureVariantCompact.anchorDate, '2026-12-28');
  assert.equal(futureVariantCompact.weeks.length, 1);
  assert.equal(futureVariantCompact.headerLabel, '2026/12–2027/1');
  assert.deepEqual(futureVariantCompact.weeks.flat().filter((c) => c.isInTransitOrigin), []);
  assert.ok(futureVariantCompact.weeks.flat().some((c) => c.date === '2026-12-28' && c.isOperating));

  const futureVariantExpanded = buildTrainMiniCalendarView({
    activeDate: '2026-12-11',
    queryOriginDates: [],
    operatingDates: ['2026-12-28', '2026-12-29', '2027-01-05'],
    availableDates: ['2026-11-26', '2026-12-11', '2026-12-28', '2027-01-05'],
    expanded: true,
  })!;
  assert.ok(futureVariantExpanded.weeks.length > 3);
  assert.deepEqual(futureVariantExpanded.weeks.flat().filter((c) => c.isQueryDate).map((c) => c.date), ['2026-12-11']);

  // 5. 开行规律摘要覆盖每日、周末、单日与非规律部分开行（不统计天数）
  const twoWeeks = Array.from({ length: 14 }, (_, i) => `2026-12-${String(i + 7).padStart(2, '0')}`);
  assert.equal(summarizeTrainOperatingPattern(twoWeeks, twoWeeks), '每日开行');
  assert.equal(
    summarizeTrainOperatingPattern(['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-18', '2026-12-19', '2026-12-20'], twoWeeks),
    '逢周五至周日',
  );
  assert.equal(summarizeTrainOperatingPattern(['2026-12-17'], twoWeeks), '仅 12/17 开行');
  assert.equal(summarizeTrainOperatingPattern(['2026-12-10', '2026-12-12'], twoWeeks), '12/10、12/12 开行');
  assert.equal(summarizeTrainOperatingPattern(['2026-12-07', '2026-12-10', '2026-12-16'], twoWeeks), '12/7–12/16 部分开行');
});

test('core replaceTrainsAsync(core, undefined, { date }) switches dates purely in memory with frozen snapshots and atomic error recovery', async () => {
  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const packed = await buildValidatedPackedTrainSchedule(osm, buildMultiDateRawSchedule()) as RawTrainScheduleMap;
  const core = createCoreFromOsmData(osm);

  const day14 = await replaceTrainsAsync(core, packed);
  assert.equal(day14.activeDate, '2026-10-14');
  assert.equal(day14.trainsMap.get('CR:G13')?.type, 'CR400AF');
  assert.equal(day14.trainsMap.has('CR:K9'), false);

  const day16 = await replaceTrainsAsync(core, undefined, { date: '2026-10-16' });
  assert.equal(day16.activeDate, '2026-10-16');
  assert.equal(day16.trainsMap.get('CR:G13')?.type, 'CR400BF-Z');
  assert.equal(day16.trainsMap.has('CR:K9'), true);
  // 旧快照与新快照都深度冻结且互不影响
  assert.equal(day14.trainsMap.get('CR:G13')?.type, 'CR400AF');
  assert.ok(Object.isFrozen(day16.trainsMap.get('CR:G13')));
  assert.ok(Object.isFrozen(day16.trainsMap.get('CR:G13')?.stops));
  assert.ok(Object.isFrozen(day16.trainsMap.get('CR:G13')?.serviceDayOffsets));
  assert.ok(Object.isFrozen(day16.trainIdsByName.get('G13')));

  // 无效日期保持原状
  await assert.rejects(replaceTrainsAsync(core, undefined, { date: '2026-11-01' }), RangeError);
  assert.equal(core.trains?.activeDate, '2026-10-16');

  // 缺 date 参数抛 TypeError
  await assert.rejects(
    replaceTrainsAsync(core, undefined, {} as { date: string }),
    TypeError,
  );

  // 清空时刻表后不再支持内存切日
  await replaceTrainsAsync(core, null);
  await assert.rejects(replaceTrainsAsync(core, undefined, { date: '2026-10-14' }), RangeError);
});

test('refreshInfoPayloadForDate updates train, station table, way and transfer cards in place across date switches', async () => {
  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const packed = await buildValidatedPackedTrainSchedule(osm, buildMultiDateRawSchedule()) as RawTrainScheduleMap;
  const core = createCoreFromOsmData(osm);
  await replaceTrainsAsync(core, packed, { date: '2026-10-14' });

  const fallbackTransfer = {
    startTimeMinutes: 0,
    minimumTransferMinutes: 15,
    searchWidth: 5,
    crossStationSpeedKmh: 30,
    allowCrossStationTransfers: true,
    routeIdMode: 'city' as const,
    trainFilter: {},
  };

  // 1. 列车卡：CR:G13 在 10-14 为 CR400AF，切到 10-16 就地切换为 CR400BF-Z
  const initialTrain = buildTrainSearchResult({
    core,
    trainReference: 'CR:G13',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  }).infoPayload!;
  await replaceTrainsAsync(core, undefined, { date: '2026-10-16' });
  const refreshedG13 = refreshInfoPayloadForDate({
    core,
    current: { ...initialTrain, routeDetailLevel: 2 },
    trainTableFilter: {},
    transferFallbackParams: fallbackTransfer,
  });
  assert.equal(refreshedG13.nextPayload?.mode, 'train');
  if (refreshedG13.nextPayload?.mode === 'train') {
    assert.equal(refreshedG13.nextPayload.trainModelType, 'CR400BF-Z');
    assert.equal(refreshedG13.nextPayload.routeDetailLevel, 2, '就地刷新应保留线路展开层级');
    assert.equal(refreshedG13.nextPayload.activeDate, '2026-10-16');
  }

  // 2. 单版本车次 CR:K9 在 10-16 开行，切回 10-14 停运日时仍保留车次卡片并清空 queryDates
  const initialK9 = buildTrainSearchResult({
    core,
    trainReference: 'CR:K9',
    trainTableFilter: {},
    formatDuration: (m) => `${m}m`,
    formatDurationCompact: (m) => `${m}m`,
  }).infoPayload!;
  await replaceTrainsAsync(core, undefined, { date: '2026-10-14' });
  const refreshedK9OffDay = refreshInfoPayloadForDate({
    core,
    current: initialK9,
    trainTableFilter: {},
    transferFallbackParams: fallbackTransfer,
  });
  assert.equal(refreshedK9OffDay.nextPayload?.mode, 'train');
  if (refreshedK9OffDay.nextPayload?.mode === 'train') {
    assert.equal(refreshedK9OffDay.nextPayload.activeDate, '2026-10-14');
    assert.deepEqual(refreshedK9OffDay.nextPayload.queryDates, []);
    assert.equal(refreshedK9OffDay.highlightedTrainId, '');
  }

  // 3. 车站表格：保持排序方式，跨日就地更新列车集合
  const stationTable14 = buildStationSearchResult({ core, stations: [['CR:甲站']] }).infoPayload!;
  stationTable14.sortBy = 'arrive';
  stationTable14.sortDir = 'desc';
  assert.equal(Object.values(stationTable14.trainTable).some((row) => row.trainId === 'CR:K9'), false);
  await replaceTrainsAsync(core, undefined, { date: '2026-10-16' });
  const refreshedTable16 = refreshInfoPayloadForDate({
    core,
    current: stationTable14,
    trainTableFilter: {},
    transferFallbackParams: fallbackTransfer,
  });
  assert.equal(refreshedTable16.nextPayload?.mode, 'table');
  if (refreshedTable16.nextPayload?.mode === 'table') {
    assert.equal(refreshedTable16.nextPayload.sortBy, 'arrive');
    assert.equal(refreshedTable16.nextPayload.sortDir, 'desc');
    assert.equal(Object.values(refreshedTable16.nextPayload.trainTable).some((row) => row.trainId === 'CR:K9'), true);
  }

  // 4. 路段详情与换乘结果就地刷新
  const way16 = buildWaySearchResult({ core, wayIds: [0] }).infoPayload!;
  assert.equal(way16.trains.some((item) => item.trainId === 'CR:K9'), true);
  const transfer16 = buildTransferCalculationResult({
    core,
    fromStationInput: 'CR:甲站',
    toStationInput: 'CR:乙站',
    startTimeInput: 0,
    calcWidthInput: 5,
    transferTimeInput: 15,
    crossStationSpeedKmhInput: 30,
    allowCrossStationTransfers: true,
    routeIdModeInput: 'city',
    trainFilter: {},
    formatDurationCompact: (m) => `${m}m`,
  }).infoPayload!;
  assert.ok(transfer16.transferQueryParams);

  await replaceTrainsAsync(core, undefined, { date: '2026-10-14' });
  const refreshedWay14 = refreshInfoPayloadForDate({
    core,
    current: way16,
    trainTableFilter: {},
    transferFallbackParams: fallbackTransfer,
  });
  assert.equal(refreshedWay14.nextPayload?.mode, 'way');
  if (refreshedWay14.nextPayload?.mode === 'way') {
    assert.equal(refreshedWay14.nextPayload.trains.some((item) => item.trainId === 'CR:K9'), false);
  }
  const refreshedTransfer14 = refreshInfoPayloadForDate({
    core,
    current: transfer16,
    trainTableFilter: {},
    transferFallbackParams: fallbackTransfer,
  });
  assert.equal(refreshedTransfer14.nextPayload?.mode, 'transfer');
  assert.ok(refreshedTransfer14.nextPayload?.mode === 'transfer' && refreshedTransfer14.nextPayload.result.length > 0);

  // 5. 铁路拓扑 / 文本等非车次卡片不受切日影响
  const railUnchanged = refreshInfoPayloadForDate({
    core,
    current: { mode: 'rail', name: '测试线', chains: [], stationProjection: [] },
    trainTableFilter: {},
    transferFallbackParams: fallbackTransfer,
  });
  assert.equal(railUnchanged.nextPayload, null);
});

test('TrainLayerController tick reports midnight crossings cleanly when midnightCrossHandler is attached', () => {
  const crossed: Array<1 | -1> = [];
  let now = 0;
  const controller = Object.assign(Object.create(TrainLayerController.prototype) as TrainLayerController, {
    clock: { now: () => now, localTimeMinutes: () => 1439 },
    isPageHidden: () => true,
    trainLayerVisible: true,
    trainLayerTime: 1439,
    trainLayerTimeFactorLevel: 1,
    trainLayerTimeFactorMap: [0, 1, 2, 5, 10, 20, 50, 100, 200, 500],
    lastUpdateTime: 0,
    lastRenderedTrainLayerTime: null,
    lastRenderedTrainHighLight: null,
    trainHighLight: null,
    midnightCrossHandler: null,
    timeLabel: { innerText: '' },
    timeSlider: { value: '1439', setAttribute: () => undefined },
  });
  controller.setMidnightCrossHandler((delta) => crossed.push(delta));

  // 正向推进 2 分钟：1439 -> 00:01（跨午夜 +1 天）
  now = 120_000;
  controller.tick(false, null, true);
  assert.deepEqual(crossed, [1]);
  assert.equal(Math.round(controller.getCurrentTime()), 1);

  // 反向倒退 2 分钟：00:01 -> 23:59（跨午夜 -1 天）
  controller.trainLayerTimeFactorLevel = -1;
  now = 240_000;
  controller.tick(false, null, true);
  assert.deepEqual(crossed, [1, -1]);
  assert.equal(Math.round(controller.getCurrentTime()), 1439);
});

test('data pipeline defaults to today when inside recommended range and falls back to recommended end when outside', async () => {
  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const packed = await buildValidatedPackedTrainSchedule(osm, buildMultiDateRawSchedule()) as RawTrainScheduleMap;
  const baseConfig: RuntimeConfig & { colorScheme: string } = {
    colorScheme: 'default',
    showBridgeAndTunnel: true,
    showNonPassengerRailwayPoints: true,
    simplifiedLayerEnableZoomLevel: 9,
    lineWidth: 2,
    highlightcolors: { line: 'blue', point: { fill: 'white', stroke: 'blue' }, text: { fill: 'black', stroke: 'white' } },
    pointcolors: { node: 'black', station: { fill: 'blue', stroke: 'white' }, text: { fill: 'black', stroke: 'white' } },
  };

  const runWithToday = async (today: string) => {
    let coreValue: CoreRuntime | null = null;
    let dataLoaderValue: DataSource | null = null;
    const calendars: TrainScheduleCalendarInfo[] = [];
    const pipeline = createDataPipelineRuntime({
      onTrainScheduleChanged: (calendar) => { calendars.push(calendar); },
      createDataLoader: () => ({
        loadDataManifest: async () => null,
        loadOSMData: async () => createCoreFromOsmData(osm),
        fetchTrainData: async () => structuredClone(packed),
        releaseTrainDataCache: () => undefined,
      }),
      dataLoaderService: {
        get: () => dataLoaderValue,
        set: (value) => { dataLoaderValue = value; return value; },
      },
      coreService: {
        get: () => coreValue,
        set: (value) => { coreValue = value; return value; },
      },
      mapService: { get: () => ({ attachCore: () => undefined, refresh: () => undefined }) },
      layerStateService: { get: () => ({}) },
      trainLayerService: { get: () => ({ setCore: () => undefined }) },
      jsonConfig: { value: baseConfig },
      updateLoadingStatusText: () => undefined,
      waitForNextPaint: async () => undefined,
      logElapsed: () => undefined,
      registerMapEvents: () => undefined,
      initializeLayerRuntimeState: () => undefined,
      mountStyleLayers: async () => undefined,
      prepareInitialColorScheme: async () => undefined,
      startTrainLayerTicker: () => undefined,
      getTodayIsoDate: () => today,
    });
    await pipeline.initializeDataPipeline();
    return { core: coreValue!, calendar: calendars.at(-1)! };
  };

  const inside = await runWithToday('2026-10-15');
  assert.equal(inside.core.trains?.activeDate, '2026-10-15');
  assert.equal(inside.calendar.activeDate, '2026-10-15');
  assert.equal(inside.calendar.defaultDate, '2026-10-15');
  assert.equal(inside.calendar.dataFetchDate, '2026-10-14');

  const outside = await runWithToday('2026-12-16');
  assert.equal(outside.core.trains?.activeDate, '2026-10-16');
  assert.equal(outside.calendar.activeDate, '2026-10-16');
  assert.equal(outside.calendar.defaultDate, '2026-10-16');
  assert.equal(outside.calendar.dataFetchDate, '2026-10-14');
});

test('multi-date schedules reclassify CR prefixes across 2026-11-25 and 2026-12-28 in core, preprocess and train density', async () => {
  const osm = buildCompactPublishedOsmData(buildMinimalOsm());
  const raw: Record<string, unknown> = {
    metadata: { trainScheduleDate: '2026-12-17' },
    // 跨三阶段运行：11-24/12-27 属于高速 DC，12-28 起属于普速 PS
    'CR:D500': {
      id: 'CR:D500',
      name: 'D500',
      network: 'CR',
      type: 'CRH2A',
      rundays: ['20261124', '20261227', '20261228'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '08:10', leave: '08:10', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    // 11-24 普速 K，12-28 高速 K 变体
    'CR:K9': {
      id: 'CR:K9',
      name: 'K9',
      network: 'CR',
      type: '25G',
      rundays: ['20261124'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '09:00', leave: '09:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '09:15', leave: '09:15', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    'CR:K9#2': {
      id: 'CR:K9',
      name: 'K9',
      network: 'CR',
      type: 'CRH3A',
      rundays: ['20261228'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '09:05', leave: '09:05', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '09:15', leave: '09:15', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    // 12-27 动集 C(<1000)，12-28 起高速 C 变体
    'CR:C109': {
      id: 'CR:C109',
      name: 'C109',
      network: 'CR',
      type: 'CR200J',
      rundays: ['20261227'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '10:00', leave: '10:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '10:15', leave: '10:15', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    'CR:C109#2': {
      id: 'CR:C109',
      name: 'C109',
      network: 'CR',
      type: 'CRH6A',
      rundays: ['20261228'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '10:05', leave: '10:05', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '10:13', leave: '10:13', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    // 12-28 起高速 X、T
    'CR:X1': {
      id: 'CR:X1',
      name: 'X1',
      network: 'CR',
      type: 'CR450',
      rundays: ['20261228'],
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '11:00', leave: '11:00', cityName: '甲市' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '11:05', leave: '11:05', cityName: '乙市' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [10] },
    },
    'CR:T103': {
      id: 'CR:T103',
      name: 'T103',
      network: 'CR',
      type: 'CRH380CL',
      rundays: ['20261228'],
      stops: [
        { station: '乙站', stationId: 'CR:乙站', arrive: '12:00', leave: '12:00', cityName: '乙市' },
        { station: '甲站', stationId: 'CR:甲站', arrive: '12:08', leave: '12:08', cityName: '甲市' },
      ],
      route: { paths: [[[1, 2], [0, 1], [0, 2]]], dists: [10] },
    },
  };

  // 预处理阶段 2 按各车次首日开行日期统计高速/普速停靠次数
  const passengerContext = getStationsWithPassenger(raw as Parameters<typeof getStationsWithPassenger>[0]);
  assert.equal(passengerContext.stationTrainCountsByMode.display_highspeed['CR:甲站'], 3, 'D500 + X1 + T103 count as highspeed');
  assert.equal(passengerContext.stationTrainCountsByMode.display_local['CR:甲站'], 2, 'K9 (11-24) + C109 (12-27) first variants count as local');

  // 预处理阶段 4 分层加载原始 rundays（无 serviceCalendar）时也按各自开行日期分类
  const routingLayers = splitScheduleIntoRoutingLayers(
    Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'metadata')) as Parameters<typeof splitScheduleIntoRoutingLayers>[0],
  );
  const routingCore = createCoreFromOsmData(osm);
  await replaceTrainsAsync(routingCore, routingLayers[0]!.trainsData as RawTrainScheduleMap);
  assert.equal(getTrainByReference(routingCore, 'CR:K9')?.highSpeed, 0);
  assert.equal(getTrainByReference(routingCore, 'CR:C109')?.highSpeed, 0);
  assert.equal(getTrainByReference(routingCore, 'CR:T103')?.highSpeed, 1);
  assert.equal(getTrainByReference(routingCore, 'CR:X1')?.highSpeed, 1);
  await replaceTrainsAsync(routingCore, routingLayers[1]!.trainsData as RawTrainScheduleMap);
  assert.equal(getTrainByReference(routingCore, 'CR:K9')?.highSpeed, 1);
  assert.equal(getTrainByReference(routingCore, 'CR:C109')?.highSpeed, 1);

  // 发布多日时刻表并在内存中跨阶段瞬切日期
  const packed = await buildValidatedPackedTrainSchedule(osm, raw);
  const core = createCoreFromOsmData(osm);
  await replaceTrainsAsync(core, packed as RawTrainScheduleMap, { date: '2026-11-24' });
  assert.deepEqual(getTrainByReference(core, 'CR:D500')?.filterKeys, ['CR', 'D', 'DC']);
  assert.equal(getTrainByReference(core, 'CR:D500')?.highSpeed, 1);
  assert.deepEqual(getTrainByReference(core, 'CR:K9')?.filterKeys, ['CR', 'K', 'PS']);
  assert.equal(getTrainByReference(core, 'CR:K9')?.highSpeed, 0);

  await replaceTrainsAsync(core, undefined, { date: '2026-12-27' });
  assert.deepEqual(getTrainByReference(core, 'CR:D500')?.filterKeys, ['CR', 'D', 'DC']);
  assert.equal(getTrainByReference(core, 'CR:D500')?.highSpeed, 1);
  assert.deepEqual(getTrainByReference(core, 'CR:C109')?.filterKeys, ['CR', 'C', 'DJ']);
  assert.equal(getTrainByReference(core, 'CR:C109')?.highSpeed, 0);

  await replaceTrainsAsync(core, undefined, { date: '2026-12-28' });
  const d500Post = getTrainByReference(core, 'CR:D500');
  assert.deepEqual(d500Post?.filterKeys, ['CR', 'D', 'PS']);
  assert.equal(Object.isFrozen(d500Post?.filterKeys), true);
  assert.equal(d500Post?.highSpeed, 0);
  assert.equal(d500Post?.level, 'PS');
  assert.equal(getTrainByReference(core, 'CR:K9')?.highSpeed, 1);
  assert.equal(getTrainByReference(core, 'CR:C109')?.highSpeed, 1);
  assert.equal(getTrainByReference(core, 'CR:X1')?.highSpeed, 1);
  assert.equal(getTrainByReference(core, 'CR:T103')?.highSpeed, 1);

  // 车次密度图层使用规范化后的按日 highSpeed（12-28 当日 D500 归入普速，其余 4 趟归入高速）
  const way = core.rail.waysMap.get(0)!;
  const highSpeedScheme = createColorScheme('traincount_highspeed');
  const localScheme = createColorScheme('traincount_local');
  await highSpeedScheme.init({ waysMap: core.rail.waysMap, loadTrainData: async () => core.trains!.trainsMap });
  await localScheme.init({ waysMap: core.rail.waysMap, loadTrainData: async () => core.trains!.trainsMap });
  assert.notEqual(highSpeedScheme.getLineType(way), null);
  assert.notEqual(localScheme.getLineType(way), null);
  const stats = (highSpeedScheme as unknown as {
    sharedTrainCountStats: {
      highspeed: { forward: Uint16Array; backward: Uint16Array };
      local: { forward: Uint16Array; backward: Uint16Array };
    };
  }).sharedTrainCountStats;
  assert.equal(stats.highspeed.forward[0], 3, 'K9 + C109 + X1 forward highspeed on 2026-12-28');
  assert.equal(stats.highspeed.backward[0], 1, 'T103 backward highspeed on 2026-12-28');
  assert.equal(stats.local.forward[0], 1, 'D500 reclassified to local on 2026-12-28');
});
