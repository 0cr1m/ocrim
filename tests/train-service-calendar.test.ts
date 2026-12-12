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
} from '../core/codecs.ts';
import {
  createCoreFromOsmData,
  getTrainByReference,
  replaceTrainsAsync,
  type RawTrainScheduleMap,
} from '../core/index.ts';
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
});

test('data pipeline switchTrainDate reloads trains, resets trainLayer and rebuilds train-dependent color schemes', async () => {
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
  let trainCacheReleases = 0;
  let fetchTrainCalls = 0;
  let mapRefreshes = 0;
  const calendarUpdates: TrainScheduleCalendarInfo[] = [];
  const dataDates: Record<string, string> = {};

  const mapRuntimeStub = {
    isRebuildingStyleLayers: false,
    compressed_Linelayers: [],
    attachCore: () => undefined,
    refresh: () => { mapRefreshes += 1; },
  };
  const trainLayerStub = {
    setCore: () => undefined,
    clearHighlightedTrain: () => { trainLayerHighlightClears += 1; },
    clearFeatures: () => { trainLayerClears += 1; },
    refreshCurrentFrame: () => { trainLayerRefreshes += 1; },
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
    refreshTrainDependentColorSchemes: colorSchemeRuntime.refreshTrainDependentColorSchemes,
    startTrainLayerTicker: () => undefined,
  });

  await pipeline.initializeDataPipeline();
  assert.equal(coreValue!.trains?.activeDate, '2026-10-14');
  assert.equal(getTrainByReference(coreValue!, 'CR:K9'), null);
  assert.equal(calendarUpdates.length, 1);
  assert.equal(calendarUpdates[0]!.activeDate, '2026-10-14');
  assert.equal(calendarUpdates[0]!.defaultDate, '2026-10-14');
  assert.deepEqual(calendarUpdates[0]!.availableDates, ['2026-10-14', '2026-10-15', '2026-10-16']);

  const rebuildsBeforeSwitch = styleRebuilds;
  await pipeline.switchTrainDate('2026-10-16');
  assert.equal(coreValue!.trains?.activeDate, '2026-10-16');
  assert.equal(getTrainByReference(coreValue!, 'CR:G13')?.type, 'CR400BF-Z');
  assert.ok(getTrainByReference(coreValue!, 'CR:K9'));
  assert.equal(trainLayerHighlightClears, 1);
  assert.equal(trainLayerClears, 1);
  assert.equal(trainLayerRefreshes, 1);
  assert.equal(styleRebuilds, rebuildsBeforeSwitch + 1, 'traincount 配色在切换日期后应自动重建');
  assert.equal(dataDates.trains, '2026-10-16');
  assert.equal(calendarUpdates.at(-1)?.activeDate, '2026-10-16');
  assert.equal(calendarUpdates.at(-1)?.defaultDate, '2026-10-14');
  assert.ok(fetchTrainCalls >= 2);
  assert.ok(trainCacheReleases >= 2);
  assert.ok(mapRefreshes >= 2);

  // 切到不依赖车次的配色后，再次切日不应额外触发样式图层重建
  await colorSchemeRuntime.switchColorScheme('default');
  const rebuildsAfterDefault = styleRebuilds;
  await pipeline.switchTrainDate('2026-10-15');
  assert.equal(coreValue!.trains?.activeDate, '2026-10-15');
  assert.equal(styleRebuilds, rebuildsAfterDefault, 'default 配色不依赖车次，切换日期无需重建样式图层');

  // 非法日期应失败并保持 2026-10-15 不变
  await assert.rejects(pipeline.switchTrainDate('2026-10-30'), RangeError);
  assert.equal(coreValue!.trains?.activeDate, '2026-10-15');

  configValue = null;
  colorSchemeRuntime.disposeColorSchemeRuntime();
});
