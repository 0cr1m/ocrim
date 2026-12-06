/** 搜索呈现、列车表筛选、方向统计和排序缓存。 */
import type { PresentedTransferResult as TransferResultItem } from '../src/presentation/transferTypes.ts';
import { useTransferActions } from '../src/features/transfer/useTransferActions.ts';
import { createInfoPresentation } from '../src/app/services/infoPresentation.ts';
import { createSelectionPresentation } from '../src/app/services/selectionPresentation.ts';
import { buildTrainSearchResult } from '../src/features/search/searchUseCases.ts';
import type { RoutePathSelection } from '../src/presentation/routeTypes.ts';
import type { TemporaryRailgoComparison } from '../src/presentation/temporaryRailgoComparison.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ref, shallowRef } from 'vue';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import VectorSource from 'ol/source/Vector.js';
import { createFixtureCore } from './helpers/core.ts';
import { replaceTrainsAsync, transferCalculate, type CoreRuntime } from '../core/index.ts';
import { collectTrainArrivalRangeStationIds, collectTrainArrivalRangeWayIds } from '../core/analysis.ts';
import { createBaseTrainTypeFilterPreset } from '../src/features/search/filterPresets.ts';
import {
  buildStationTrainTypeFilters,
  annotateStationTrainDirections,
  buildStationDirectionFilters,
  buildStationTableInfoPayload,
  sortTrainTableRows,
} from '../src/features/search/search.viewmodels.ts';
import { useSearchActions } from '../src/features/search/useSearchActions.ts';
import { buildTransferPreview } from '../src/features/transfer/transferUseCases.ts';
import { MapStyleFactory } from '../src/map/styles/styleFactory.ts';
import { OLMap } from '../src/map/OpenLayersMap.ts';
import LineString from 'ol/geom/LineString.js';
import Style from 'ol/style/Style.js';
import {
  highlightPointOverlay,
  resetHighlightOverlay,
  type HighlightOverlayRuntime,
} from '../src/map/runtime/highlightOverlay.ts';
import type { AppInfoPayload, InfoTablePayload } from '../src/presentation/infoTypes.ts';
import type { StationTableRow } from '../src/presentation/stationTypes.ts';
import type { TrainFilterMap, TrainRecord, MWay } from '../core/types.ts';

// 搜索动作
/** 构造包含两站一路段的本地铁路核心，避免测试依赖网络或 DOM。 */
function createSearchCore(sameCity = false, referenceGeometry?: unknown): CoreRuntime {
  const input = {
    data: { ways: [], stations: {} },
    nodesArray: [[0, 0], [1000, 0]],
    waysMap: new Map([[10, {
      tags: { name: '测试线' },
      endpos: [[0, 0], [1, 0]],
      len: 1,
      ways: [{ tag: 'N', nodes: [[0, 0], [1000, 0]] }],
    }]]),
    stationsById: new Map([
      ['A', { id: 'A', name: '甲站', ...(sameCity ? { cityName: '甲市' } : {}), nodes: [0], pos: [0, 0] }],
      ['B', { id: 'B', name: '乙站', ...(sameCity ? { cityName: '甲市' } : {}), nodes: [1], pos: [1000, 0] }],
    ]),
  } satisfies import('./helpers/core.ts').FixtureInput;
  const train: TrainRecord = {
    id: 'CR:G1', name: 'G1', network: 'CR', level: 'G', prefix: 'G',
    ...(referenceGeometry ? { __temporaryRailgoGeometry: referenceGeometry } : {}),
    stops: [
      { stationId: 'A', station: '甲站', arrive: 10, leave: 10 },
      { stationId: 'B', station: '乙站', arrive: 20, leave: 20 },
    ],
    route: { paths: [[[10, 0]]], dists: [1] },
  };
  return createFixtureCore({ ...input, trains: { trainsMap: new Map([['CR:G1', train]]), trainIdsByName: new Map([['G1', ['CR:G1']]]) } });
}

/** 装配真实搜索动作和可计数地图端口，输出当前详情与地图刷新次数。 */
function createActionsHarness(core = createSearchCore(), initialInfo: AppInfoPayload = { mode: 'text', text: '' }, trainLayer: ReturnType<Parameters<typeof useSearchActions>[0]['trainLayerService']['get']> = null) {
  const info = shallowRef(initialInfo);
  const trainsReady = ref(true);
  const mouseAt = ref<string | null>(null);
  const trainTableFliter = ref(createBaseTrainTypeFilterPreset());
  let refreshCount = 0;
  let highlightedRange: string[] = [];
  const mapRuntime: NonNullable<ReturnType<Parameters<typeof useSearchActions>[0]['mapService']['get']>> = {
    presentSelection: (selection) => {
      mapRuntime.placeTexts(selection.labeledStops, selection.expandedNodes);
      mapRuntime.refresh();
    },
    highlightWay: () => undefined,
    highlightTrainArrivalRange: (stationIds: string[]) => {
      highlightedRange = stationIds;
      return stationIds.length;
    },
    softenHighlight: () => true,
    refresh: () => { refreshCount += 1; },
    placeTexts: () => undefined,
    resetHighlight: () => undefined,
  };
  const selectionPresentation = createSelectionPresentation({ mapService: { get: () => mapRuntime }, coreService: { get: () => core } });
  const actions = useSearchActions({
    isTrainsReady: () => trainsReady.value,
    selectionPresentation,
    mapService: { get: () => mapRuntime },
    coreService: { get: () => core },
    trainLayerService: { get: () => trainLayer },
    info,
    routeDetailLevel: ref(1),
    trainTableFliter,
    routeCalcLevel: ref('DC'),
    randomTrainFliter: ref({}),
    mouseAt,
    setInfo: (payload) => { info.value = payload; },
    setInfoText: (text) => { info.value = { mode: 'text', text }; },
  });
  return { actions, selectionPresentation, info, trainsReady, mouseAt, mapRuntime, trainTableFliter, getRefreshCount: () => refreshCount, getHighlightedRange: () => highlightedRange };
}

test('train comparison is generated only for visible highlights and rebuilt from identity on history restore', () => {
  let core = createSearchCore(false, { projection: 'EPSG:3857', coordinates: [[0, 100], [1000, 100]] });
  const harness = createActionsHarness(core);
  const selections: RoutePathSelection[] = [];
  const comparisons: Array<[string | null, TemporaryRailgoComparison | null]> = [];
  harness.mapRuntime.presentSelection = selection => { selections.push(selection); };
  let available = false;
  const presentation = createSelectionPresentation({
    coreService: { get: () => core }, mapService: { get: () => available ? harness.mapRuntime : null },
    onTrainComparison: (id, comparison) => { comparisons.push([id, comparison]); },
  });
  const result = buildTrainSearchResult({ core, trainReference: 'CR:G1', trainTableFilter: {}, formatDuration: String, formatDurationCompact: String });
  assert.ok(result.pathSelection && result.infoPayload);
  assert.equal(presentation.presentPathSelection(result.pathSelection), false);
  assert.equal(selections.length, 0);
  assert.equal(comparisons.length, 0);
  available = true;
  assert.equal(presentation.presentPathSelection(result.pathSelection), true);
  const comparison = selections[0]!.temporaryRailgoComparison!;
  assert.ok(comparison.maxMeters > 0);
  assert.deepEqual(comparisons.at(-1), ['CR:G1', comparison]);
  assert.equal('temporaryRailgoComparison' in result.pathSelection, false);
  assert.equal('temporaryRailgoSelection' in result.infoPayload, false);
  const history = createInfoPresentation({ coreService: { get: () => core }, selectionPresentation: presentation });
  assert.strictEqual(history.restoreInfo(result.infoPayload), result.infoPayload);
  assert.deepEqual(selections[1], selections[0]);
  assert.notStrictEqual(selections[1]!.temporaryRailgoComparison, comparison, '历史恢复时重算，不保留旧结果');
  core = createSearchCore();
  presentation.presentPathSelection(result.pathSelection);
  assert.strictEqual(selections.at(-1), result.pathSelection, '无参考轨迹时直接展示原选择');
  assert.deepEqual(comparisons.at(-1), ['CR:G1', null]);
  presentation.clearSelection();
  assert.deepEqual(comparisons.at(-1), [null, null]);
});

test('station clicks show names while trains load and readiness does not automatically submit the query', async () => {
  const harness = createActionsHarness();
  harness.trainsReady.value = false;
  harness.actions.showStation([['A', 'B']]);
  assert.equal(harness.info.value.mode, 'text');
  assert.match(harness.info.value.text || '', /甲站、乙站.*车次数据尚未就绪/);
  const pendingInfo = harness.info.value;
  await harness.actions.showRandomTrain();
  assert.strictEqual(harness.info.value, pendingInfo);
  harness.trainsReady.value = true;
  assert.strictEqual(harness.info.value, pendingInfo);
  harness.actions.showStation([['A']]);
  assert.equal(harness.info.value.mode, 'table');
});

test('unnamed rail clicks preserve the current selection instead of selecting every unnamed way', () => {
  const core = createFixtureCore({
    data: { ways: [], stations: {} },
    stationsById: new Map(),
    nodesArray: [[0, 0], [1000, 0]],
    waysMap: new Map(['', '', '测试线'].map((name, id) => [id, {
      tags: { name }, len: 1, endpos: [[0, 0], [1, 180]],
      ways: [{ tag: 'N', nodes: [[0, 0], [1000, 0]] }],
    }])),
  });
  const previousInfo: AppInfoPayload = { mode: 'text', text: '当前详情' };
  const harness = createActionsHarness(core, previousInfo);
  const highlightedWays: number[] = [];
  let resetCount = 0;
  harness.mapRuntime.highlightWay = (id) => { highlightedWays.push(id); };
  harness.mapRuntime.resetHighlight = () => { resetCount += 1; };

  for (const name of ['', '   ']) {
    assert.equal(harness.actions.showRail(name), false);
  }
  assert.strictEqual(harness.info.value, previousInfo);
  assert.deepEqual(highlightedWays, []);
  assert.equal(resetCount, 0);
  assert.equal(harness.getRefreshCount(), 0);

  assert.equal(harness.actions.showRail('测试线'), true);
  assert.deepEqual(highlightedWays, [2]);
  assert.equal(harness.info.value.mode, 'rail');
});

/** 装配真实点位高亮与 source，复核仅含车站的地图状态变更。 */
function createPointHighlightRuntime(core: CoreRuntime): HighlightOverlayRuntime {
  const source = new VectorSource();
  return {
    core,
    layerState: { featureMap: { P: new Map(Array.from(core.rail.stationsById, ([id, station]) => (
      [id, new Feature(new Point([...station.pos]))]
    ))) } },
    CF: new MapStyleFactory({
      showBridgeAndTunnel: true, simplifiedLayerEnableZoomLevel: 9, lineWidth: 2,
      highlightcolors: { line: 'blue', point: { fill: 'white', stroke: 'blue' }, text: { fill: 'black', stroke: 'white' } },
      pointcolors: { node: 'black', station: { fill: 'blue', stroke: 'white' }, text: { fill: 'black', stroke: 'white' } },
    }),
    clonedFeatures: [], highlight: false, highlightLayer: { getSource: () => source },
    setArrowSelection: () => undefined,
  };
}

test('walking-only transfers draw a dashed straight connection and clear it with the selection', async () => {
  const core = createSearchCore(true);
  await replaceTrainsAsync(core, null);
  const transfers = transferCalculate(core, { filter: {}, fromStationIds: 'A', toStationIds: 'B', startTimeMinutes: 0 });
  assert.ok(transfers[0]);
  const preview = buildTransferPreview({ core, transferInfo: transfers[0] });
  assert.deepEqual(preview.paths, []);
  const pointRuntime = createPointHighlightRuntime(core);
  const harness = createActionsHarness(core);
  const refreshStates: boolean[] = [];
  const map = Object.assign(pointRuntime, {
    highlightWay: () => undefined,
    placeTexts: (stops: Parameters<OLMap['placeTexts']>[0]) => {
      stops.forEach((stop) => highlightPointOverlay(pointRuntime, stop.id, [0, 1]));
    },
    refresh: () => { refreshStates.push(pointRuntime.highlight); },
  });
  harness.mapRuntime.presentSelection = (selection) => OLMap.prototype.presentSelection.call(map as unknown as OLMap, selection);
  harness.mapRuntime.resetHighlight = () => resetHighlightOverlay(pointRuntime);
  harness.selectionPresentation.presentPath({ ...preview, showDirectionArrow: true, highlightGroups: preview.pathGroups });
  const line = pointRuntime.clonedFeatures.find((feature) => feature.getGeometry() instanceof LineString);
  assert.ok(line);
  assert.deepEqual((line.getGeometry() as LineString).getCoordinates(), [[0, 0], [1000, 0]]);
  const style = line.getStyle();
  assert.ok(style instanceof Style);
  assert.ok(style.getStroke()?.getLineDash()?.length);
  assert.equal(pointRuntime.clonedFeatures.length, 3);
  assert.deepEqual(refreshStates, [true], 'refresh includes the connection and both endpoint labels');
  harness.selectionPresentation.clearSelection();
  assert.equal(pointRuntime.highlightLayer.getSource()?.getExtent()?.every((value) => !Number.isFinite(value)), true);
  assert.deepEqual(pointRuntime.clonedFeatures, []);
});

test('invalid route submissions refresh the cleared map highlight once', () => {
  const core = createSearchCore();
  const pointRuntime = createPointHighlightRuntime(core);
  highlightPointOverlay(pointRuntime, 'A', [0, 1]);
  assert.equal(pointRuntime.highlight, true);
  const harness = createActionsHarness(core);
  const refreshStates: boolean[] = [];
  harness.mapRuntime.resetHighlight = () => { resetHighlightOverlay(pointRuntime); };
  harness.mapRuntime.refresh = () => { refreshStates.push(pointRuntime.highlight); };

  harness.actions.showRouteCalc('甲站');
  assert.equal(harness.info.value.mode, 'text');
  assert.match(harness.info.value.text ?? '', /至少两个车站/);
  assert.equal(pointRuntime.highlight, false);
  assert.equal(pointRuntime.clonedFeatures.length, 0);
  assert.deepEqual(refreshStates, [false], 'clearing a previous selection must also restore base-layer opacity and point visibility');
});

test('failed station searches preserve the prior table filters while successful searches reset them', () => {
  const previousInfo: AppInfoPayload = { mode: 'text', text: '上一张详情' };
  const harness = createActionsHarness(createSearchCore(), previousInfo);
  const filter = Object.values(harness.trainTableFliter.value)[0]!;
  filter.active = false;

  const failed = harness.actions.searchStationInline([['不存在甲站']]);
  assert.equal(failed.status, 'error');
  assert.strictEqual(harness.info.value, previousInfo);
  assert.equal(filter.active, false, 'an inline error must preserve the current result and its filter settings');

  assert.deepEqual(harness.actions.searchStationInline([['A']]), { status: 'success' });
  assert.equal(filter.active, true);
  assert.equal(harness.info.value.mode, 'table');
});

test('station type filters preserve preset order, service-key membership and original option references', () => {
  const train = createSearchCore().trains!.trainsMap.get('CR:G1')!;
  const createRow = (rowTrain: StationTableRow['train']): StationTableRow => ({
    train: rowTrain, trainId: rowTrain.id, trainName: rowTrain.name,
    from: '甲站', to: '乙站', arrive: 10, leave: 10,
  });
  const filterMap: TrainFilterMap = {
    DJ: { label: '动集', active: true },
    DC: { label: '动车', active: true },
    D: { label: 'D', active: true },
    G: { label: 'G', active: true },
  };
  const filters = buildStationTrainTypeFilters({
    first: createRow({ ...train, level: 'DC' }),
    second: createRow({ ...train, id: 'CR:D1', prefix: 'D', level: 'DJ', filterKeys: ['CR', 'DJ'] }),
  }, filterMap);

  assert.deepEqual(Object.keys(filters.prefix), ['G'], 'a prefix absent from explicit service keys must stay hidden');
  assert.deepEqual(Object.keys(filters.level), ['DJ', 'DC'], 'button order follows the preset rather than table row order');
  assert.strictEqual(filters.prefix.G, filterMap.G);
  assert.strictEqual(filters.level.DC, filterMap.DC);
  assert.deepEqual(buildStationTrainTypeFilters(undefined, filterMap), { prefix: {}, level: {} });
});

test('station type filters scan once, reuse cached groups and reflect option updates without rescanning', () => {
  const core = createSearchCore();
  const train = { ...core.trains!.trainsMap.get('CR:G1')!, level: 'DC' };
  const row: StationTableRow = {
    train, trainId: train.id, trainName: train.name,
    from: '甲站', to: '乙站', arrive: 10, leave: 10,
  };
  let tableScans = 0;
  const payload: InfoTablePayload = {
    mode: 'table', name: '甲站', tableMode: 'station', sortBy: 'leave', sortDir: 'asc',
    trainTable: new Proxy({ first: row }, {
      ownKeys: (target) => { tableScans += 1; return Reflect.ownKeys(target); },
    }),
  };
  const harness = createActionsHarness(core, payload);
  const filters = harness.actions.stationTrainTypeFilters.value;
  assert.equal(tableScans, 1);
  assert.deepEqual(Object.keys(filters.prefix), ['G']);
  assert.deepEqual(Object.keys(filters.level), ['DC']);
  assert.strictEqual(filters.prefix.G, harness.trainTableFliter.value.G);
  assert.strictEqual(filters.level.DC, harness.trainTableFliter.value.DC);
  harness.mouseAt.value = 'unrelated hover';
  assert.strictEqual(harness.actions.stationTrainTypeFilters.value, filters);
  assert.equal(tableScans, 1, 'hovering must not rebuild the filter dictionaries');

  assert.deepEqual(harness.actions.sortedTrainRows.value, [row]);
  const scansAfterSort = tableScans;
  filters.prefix.G!.active = false;
  assert.equal(harness.trainTableFliter.value.G!.active, false);
  assert.strictEqual(harness.actions.stationTrainTypeFilters.value, filters);
  assert.equal(tableScans, scansAfterSort, 'toggling an option keeps the cached dictionaries and original option reference');
  assert.deepEqual(harness.actions.sortedTrainRows.value, [], 'the same option update must still filter the table rows');

  harness.info.value = { ...payload, trainTable: {} };
  assert.deepEqual(harness.actions.stationTrainTypeFilters.value, { prefix: {}, level: {} });
  assert.notStrictEqual(harness.actions.stationTrainTypeFilters.value, filters);
});

test('station table and arrival range share a cached sort that updates with direction and station filters', () => {
  const core = createSearchCore();
  const train = core.trains!.trainsMap.get('CR:G1')!;
  let tableScans = 0;
  const createRow = (trainId: string, leave: number, direction: 'east' | 'west'): StationTableRow => ({
    train, trainId, trainName: trainId, from: '甲站', to: '乙站', arrive: leave, leave,
    stationDirectionKey: direction,
    matchedStationIds: ['A'],
  });
  const payload: InfoTablePayload = {
    mode: 'table', name: '甲站', tableMode: 'station', sortBy: 'leave', sortDir: 'asc',
    trainTable: new Proxy({ early: createRow('early', 10, 'east'), late: createRow('late', 20, 'west') }, {
      ownKeys: (target) => { tableScans += 1; return Reflect.ownKeys(target); },
    }),
    stationDirectionFilters: [
      { key: 'east', label: '→', active: true, count: 1 },
      { key: 'west', label: '←', active: true, count: 1 },
    ],
    stationFilterGroups: [{ label: '甲站', options: [{ id: 'A', name: '甲站', active: true, count: 2 }] }],
  };
  const harness = createActionsHarness(core, payload);
  const rows = harness.actions.sortedTrainRows.value;
  const initialScans = tableScans;
  assert.deepEqual(rows.map((row) => row.trainId), ['early', 'late']);
  assert.ok(initialScans > 0);
  assert.deepEqual(harness.actions.trainArrivalRangeStationIds.value, ['B']);
  harness.actions.showTrainArrivalRange();
  harness.mouseAt.value = 'unrelated hover';
  assert.strictEqual(harness.actions.sortedTrainRows.value, rows);
  assert.equal(tableScans, initialScans, 'map consumers must reuse the same sorted rows');
  assert.deepEqual(harness.getHighlightedRange(), ['B']);

  harness.actions.toggleStationDirectionFilter('west');
  assert.deepEqual(harness.actions.sortedTrainRows.value.map((row) => row.trainId), ['early']);
  harness.actions.toggleStationFilter(0, 'A');
  assert.deepEqual(harness.actions.sortedTrainRows.value, []);
  assert.deepEqual(harness.actions.trainArrivalRangeStationIds.value, []);
});

test('multistation sorting toggles by elapsed time across midnight and keeps missing durations last', () => {
  const core = createSearchCore();
  const train = core.trains!.trainsMap.get('CR:G1')!;
  const row = (trainId: string, leave: number, arrive: number): StationTableRow => ({
    train, trainId, trainName: trainId, from: '甲站', to: '乙站', leave, arrive,
  });
  const harness = createActionsHarness(core, {
    mode: 'table', name: '甲站 - 乙站', tableMode: 'multistation', sortBy: 'leave', sortDir: 'asc',
    trainTable: {
      sameDay: row('sameDay', 480, 720),
      overnight: row('overnight', 1380, 30),
      multiDay: row('multiDay', 300, 1850),
      missing: row('missing', 420, NaN),
    },
  });
  const sortedIds = () => harness.actions.sortedTrainRows.value.map(({ trainId }) => trainId);

  assert.deepEqual(sortedIds(), ['multiDay', 'missing', 'sameDay', 'overnight']);
  harness.actions.toggleSort('duration');
  assert.deepEqual(sortedIds(), ['overnight', 'sameDay', 'multiDay', 'missing']);
  harness.actions.toggleSort('duration');
  assert.deepEqual(sortedIds(), ['multiDay', 'sameDay', 'overnight', 'missing']);
});

test('separate direction filters combine both sides, gate endpoints and retain each mode selection', () => {
  const core = createSearchCore();
  const train = core.trains!.trainsMap.get('CR:G1')!;
  const createRow = (
    trainId: string,
    arrival: Exclude<StationTableRow['stationArrivalDirectionKey'], undefined>,
    departure: Exclude<StationTableRow['stationDepartureDirectionKey'], undefined>,
    direction: NonNullable<StationTableRow['stationDirectionKey']>,
  ): StationTableRow => ({
    train, trainId, trainName: trainId, from: '甲站', to: '乙站', arrive: 10, leave: 10,
    matchedStationIds: ['A'], stationDirectionKey: direction,
    stationArrivalDirectionKey: arrival, stationDepartureDirectionKey: departure,
  });
  const rows = [
    createRow('through', 'east', 'east', 'east'),
    createRow('reversing', 'east', 'west', 'reversing'),
    createRow('origin', null, 'east', 'east'),
    createRow('terminal', 'east', null, 'east'),
    createRow('unknown', 'unknown', 'unknown', 'unknown'),
  ];
  const payload = buildStationTableInfoPayload([['A']], Object.fromEntries(rows.map((row) => [row.trainId, row])));
  const harness = createActionsHarness(core, payload);
  const ids = () => harness.actions.sortedTrainRows.value.map((row) => row.trainId);
  assert.deepEqual(payload.stationArrivalDirectionFilters?.map(({ key, count }) => [key, count]), [
    ['east', 3], ['unknown', 1], ['origin', 1],
  ]);
  assert.deepEqual(payload.stationDepartureDirectionFilters?.map(({ key, count }) => [key, count]), [
    ['east', 2], ['west', 1], ['unknown', 1], ['terminal', 1],
  ]);
  assert.deepEqual(payload.stationDirectionFilters?.map(({ key, count }) => [key, count]), [
    ['east', 3], ['reversing', 1], ['unknown', 1],
  ]);
  for (const options of [payload.stationDirectionFilters, payload.stationArrivalDirectionFilters, payload.stationDepartureDirectionFilters]) {
    assert.equal(options!.reduce((count, option) => count + option.count, 0), rows.length, 'each direction group counts a visit once');
  }
  harness.actions.toggleStationDirectionFilter('reversing');
  assert.deepEqual(ids(), ['through', 'origin', 'terminal', 'unknown']);
  harness.actions.toggleStationDirectionMode();
  assert.deepEqual(ids(), rows.map((row) => row.trainId), 'expanded directions ignore the hidden reversing selection');
  harness.actions.toggleStationDirectionFilter('reversing');
  assert.deepEqual(ids(), rows.map((row) => row.trainId));
  harness.actions.toggleStationDirectionFilter('west', 'departure');
  assert.deepEqual(ids(), ['through', 'origin', 'terminal', 'unknown']);
  harness.actions.toggleStationDirectionFilter('origin', 'arrival');
  harness.actions.toggleStationDirectionFilter('terminal', 'departure');
  assert.deepEqual(ids(), ['through', 'unknown']);
  harness.actions.toggleStationDirectionFilter('east', 'arrival');
  assert.deepEqual(ids(), ['unknown']);
  harness.actions.toggleStationDirectionFilter('unknown', 'arrival');
  assert.deepEqual(ids(), []);
  assert.deepEqual(harness.actions.trainArrivalRangeStationIds.value, []);
  harness.actions.toggleStationDirectionFilter('reversing');
  harness.actions.toggleStationDirectionMode();
  assert.deepEqual(ids(), ['through', 'origin', 'terminal', 'unknown'], 'collapsed directions include endpoints and ignore the hidden endpoint selections');
  harness.actions.toggleStationDirectionMode();
  assert.deepEqual(ids(), [], 'separate selections survive switching away and back');
});

test('train searches resolve one local record, cancel earlier requests, and refresh each presented path once', async () => {
  const core = createSearchCore();
  const harness = createActionsHarness(core);
  const earlier = harness.actions.searchTrainInline('CR:G1', true);
  const latest = harness.actions.searchTrainInline('CR:G1', true);
  assert.deepEqual(await earlier, { status: 'cancelled' });
  assert.deepEqual(await latest, { status: 'success' });
  assert.equal(harness.info.value.mode, 'train');
  assert.equal(harness.getRefreshCount(), 1);

  harness.selectionPresentation.presentPath({ stops: ['A', 'B'], paths: [[[10, 0]]], showDirectionArrow: true });
  assert.equal(harness.getRefreshCount(), 2);
  assert.equal(harness.actions.showWays([]), false);
  assert.equal(harness.getRefreshCount(), 2);
  assert.equal(harness.actions.showWays([10]), true, 'map clicks can skip their fallback refresh after a presented way');
  assert.equal(harness.getRefreshCount(), 3);
});

test('search, transfer previews and history restoration share one presenter without changing detail on hover', async () => {
  const core = createSearchCore();
  const harness = createActionsHarness(core);
  const selections: Parameters<typeof harness.mapRuntime.presentSelection>[0][] = [];
  let resets = 0;
  harness.mapRuntime.presentSelection = (selection) => { selections.push(selection); };
  harness.mapRuntime.resetHighlight = () => { resets += 1; };
  await harness.actions.showTrain('CR:G1', false);
  const detail = harness.info.value;
  const train = core.trains!.trainsMap.get('CR:G1')!;
  const transferInfo: TransferResultItem = {
    routeId: 'fixture', previewColors: ['#f00'],
    trains: [{ trainId: train.id, trainName: train.name, train,
      fromStationId: 'A', toStationId: 'B', from: '甲站', to: '乙站',
      fromId: 0, toId: 1, leave: 10, arrive: 20 }],
    crossStationTransfers: [{ fromStationId: 'B', toStationId: 'A', from: '乙站', to: '甲站',
      leave: 20, arrive: 30, distance: 1000, travelTime: 10, minimumTransferTime: 0 }],
  };
  const transfer = useTransferActions({
    coreService: { get: () => core }, selectionPresentation: harness.selectionPresentation,
    inputTransferFromStation: ref('甲站'), inputTransferToStation: ref('乙站'), inputTransferStartTime: ref(0),
    inputTransferCalcWidth: ref(3), inputTransferTime: ref(10), inputTransferCrossStationSpeedKmh: ref(0),
    inputTransferCrossStationEnabled: ref(true),
    inputTransferRouteIdMode: ref('station'), transferCalcTrainLevel: ref({}),
    setInfo: (payload) => { harness.info.value = payload; },
    setInfoText: (text) => { harness.info.value = { mode: 'text', text }; },
  });
  transfer.transferTableMouseEnterHandler(transferInfo);
  transfer.transferTrainMouseEnterHandler(transferInfo, { trainId: train.id });
  transfer.transferTrainMouseLeaveHandler(transferInfo);
  assert.strictEqual(harness.info.value, detail);
  assert.equal(selections.length, 4);
  assert.deepEqual(selections[1]!.highlightGroups[0]!.paths, selections[0]!.highlightGroups[0]!.paths);
  assert.equal(selections[1]!.highlightGroups[0]!.color, '#f00');
  for (const selection of selections.slice(1)) {
    assert.deepEqual(selection.connectingLines, [[[1000, 0], [0, 0]]], 'row and expanded train previews retain the transfer connection');
  }
  const history = createInfoPresentation({ coreService: { get: () => core }, selectionPresentation: harness.selectionPresentation });
  assert.strictEqual(history.restoreInfo(detail), detail);
  assert.deepEqual(selections.at(-1), selections[0]);
  assert.equal(resets, 5);
  transfer.transferTableMouseLeaveHandler();
  assert.strictEqual(harness.info.value, detail);
  assert.equal(resets, 6);
});

test('arrival-time actions preserve the menu and map, ignore unused search settings and support cancel/retry', async () => {
  const core = createSearchCore();
  const harness = createActionsHarness(core);
  const from = ref('甲站');
  const filter = ref<TrainFilterMap>({});
  const params: Parameters<typeof useTransferActions>[0] = {
    coreService: { get: () => core }, selectionPresentation: harness.selectionPresentation,
    inputTransferFromStation: from, inputTransferToStation: ref('乙站'), inputTransferStartTime: ref(''),
    inputTransferCalcWidth: ref(''), inputTransferTime: ref(15), inputTransferCrossStationSpeedKmh: ref(''),
    inputTransferCrossStationEnabled: ref(false), inputTransferRouteIdMode: ref('city'), transferCalcTrainLevel: filter,
    setInfo: () => { assert.fail('arrival charts must not replace the info panel'); },
    setInfoText: () => { assert.fail('arrival errors belong in the transfer form'); },
  };
  const actions = useTransferActions(params);
  const pending = actions.calcArrivalTime();
  assert.equal(actions.arrivalTimeState.value.busy, true);
  actions.cancelArrivalTime();
  await pending;
  assert.deepEqual({ ...actions.arrivalTimeState.value }, { busy: false, progress: 0, error: '', result: null });
  await actions.calcArrivalTime();
  assert.equal(actions.arrivalTimeState.value.busy, false);
  assert.equal(actions.arrivalTimeState.value.error, '');
  assert.deepEqual(actions.arrivalTimeState.value.result?.ranges.map(({ journey: _journey, ...range }) => range), [
    { departL: 0, departR: 10, arrive: 20 }, { departL: 11, departR: 1439, arrive: 1460 },
  ]);
  assert.equal(actions.arrivalTimeState.value.result?.ranges[0]?.journey?.[0]?.trainId, 'CR:G1');
  assert.equal(harness.getRefreshCount(), 0);
  actions.dismissArrivalTime();
  assert.equal(actions.arrivalTimeState.value.result, null);
  filter.value = { G: { active: false } };
  await actions.calcArrivalTime();
  assert.match(actions.arrivalTimeState.value.error, /未找到/);
  from.value = '';
  await actions.calcArrivalTime();
  assert.match(actions.arrivalTimeState.value.error, /请输入起点和终点/);
  assert.equal(actions.arrivalTimeState.value.busy, false);
});

test('arrival-time actions reject a stale core snapshot before publishing a chart', async () => {
  let current = createSearchCore();
  const harness = createActionsHarness(current);
  const actions = useTransferActions({
    coreService: { get: () => current }, selectionPresentation: harness.selectionPresentation,
    inputTransferFromStation: ref('甲站'), inputTransferToStation: ref('乙站'), inputTransferStartTime: ref(0),
    inputTransferCalcWidth: ref(3), inputTransferTime: ref(15), inputTransferCrossStationSpeedKmh: ref(30),
    inputTransferCrossStationEnabled: ref(false), inputTransferRouteIdMode: ref('none'), transferCalcTrainLevel: ref({}),
    setInfo: () => undefined, setInfoText: () => undefined,
  });
  const pending = actions.calcArrivalTime();
  current = createSearchCore();
  await pending;
  assert.equal(actions.arrivalTimeState.value.result, null);
  assert.equal(actions.arrivalTimeState.value.busy, false);
  assert.match(actions.arrivalTimeState.value.error, /数据已更新/);
});


test('presenting a searched train preserves its selected train and frame refresh order', async () => {
  const events: string[] = [];
  let selected = '';
  const harness = createActionsHarness(createSearchCore(), { mode: 'text', text: '' }, {
    isVisible: () => true,
    setHighlightedTrain: (id) => { selected = id; events.push('train'); },
    refreshCurrentFrame: () => { events.push('frame'); },
  });
  harness.mapRuntime.resetHighlight = () => { selected = ''; events.push('reset'); };
  harness.mapRuntime.presentSelection = () => { events.push('path'); };
  await harness.actions.showTrain('CR:G1', true);
  assert.equal(selected, 'CR:G1');
  assert.deepEqual(events, ['reset', 'train', 'path', 'frame']);
});

// 列车表筛选
/** 构造从原点沿指定角度延伸的最小合并线路。 */
function createAngledWay(angle: number): MWay {
  const radians = angle * Math.PI / 180;
  return {
    tags: {},
    endpos: [[0, 0], [1, 0]],
    len: 1,
    ways: [{
      tag: 'N',
      nodes: [[0, 0], [Math.cos(radians), Math.sin(radians)]],
    }],
  };
}

/** 构造从查询站开往下一站的最小方向测试行。 */
function createDirectionRow(
  trainId: string,
  wayId: number,
  direction: 0 | 1 = 0,
): StationTableRow {
  const train: TrainRecord = {
    id: trainId,
    name: trainId,
    network: 'CR',
    stops: [
      { station: '查询站', stationId: 'A', arrive: 10, leave: 11 },
      { station: '下一站', stationId: 'B', arrive: 20, leave: 20 },
    ],
    route: { paths: [[[wayId, direction]]], dists: [1] },
  };
  return {
    train,
    trainId,
    trainName: trainId,
    from: '查询站',
    to: '下一站',
    at: '查询站',
    matchedStationIds: ['A'],
    leave: 11,
    arrive: 10,
  };
}

test('base train table filter keeps THSR station search rows visible', () => {
  const trainTable: Record<string, StationTableRow> = {
    'THSR:0203': {
      trainId: 'THSR:0203',
      trainName: '0203',
      from: '南港',
      to: '台南',
      leave: 8 * 60,
      arrive: 8 * 60,
      train: {
        id: 'THSR:0203',
        name: '0203',
        network: 'THSR',
        level: 'THSR',
        stops: [
          { station: '南港', stationId: 'THSR:南港', arrive: 8 * 60, leave: 8 * 60 },
          { station: '台南', stationId: 'THSR:台南', arrive: 9 * 60, leave: 9 * 60 },
        ],
      },
    },
  };

  const rows = sortTrainTableRows(trainTable, createBaseTrainTypeFilterPreset());

  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.trainId, 'THSR:0203');
  assert.equal(rows[0]!.trainName, '0203');
});

test('collectTrainArrivalRangeStationIds only returns stops after the queried station', () => {
  const loopTrain = {
    id: 'CR:loop',
    name: 'L1',
    network: 'CR',
    stops: [
      { station: '甲', stationId: 'A', arrive: 0, leave: 0 },
      { station: '乙', stationId: 'B', arrive: 10, leave: 11 },
      { station: '甲', stationId: 'A', arrive: 20, leave: 21 },
      { station: '丙', stationId: 'C', arrive: 30, leave: 30 },
    ],
    route: {
      paths: [
        [[101, 0] as [number, number]],
        [[102, 0] as [number, number]],
        [[103, 0] as [number, number]],
      ],
      dists: [1, 1, 1],
    },
  };
  const rows: StationTableRow[] = [
    {
      train: loopTrain,
      trainId: loopTrain.id,
      trainName: loopTrain.name,
      from: '甲',
      to: '丙',
      at: '甲',
      matchedStationIds: ['A'],
      leave: 0,
      arrive: 0,
    },
    {
      train: {
        id: 'CR:second',
        name: 'S1',
        network: 'CR',
        stops: [
          { station: '甲', stationId: 'A', arrive: 5, leave: 6 },
          { station: '乙', stationId: 'B', arrive: 15, leave: 16 },
          { station: '丁', stationId: 'D', arrive: 25, leave: 25 },
        ],
        route: {
          paths: [
            [[101, 0]],
            [[104, 1]],
          ],
          dists: [1, 1],
        },
      },
      trainId: 'CR:second',
      trainName: 'S1',
      from: '甲',
      to: '丁',
      at: '甲',
      matchedStationIds: ['A'],
      leave: 6,
      arrive: 5,
    },
  ];

  assert.deepEqual(collectTrainArrivalRangeStationIds(rows), ['B', 'A', 'C', 'D']);
  assert.deepEqual(collectTrainArrivalRangeStationIds([{
    ...rows[0]!,
    leave: 21,
    arrive: 20,
  }]), ['C']);
  assert.deepEqual(collectTrainArrivalRangeWayIds(rows), [101, 102, 103, 104]);
  assert.deepEqual(collectTrainArrivalRangeWayIds([{
    ...rows[0]!,
    leave: 21,
    arrive: 20,
  }]), [103]);
});

test('annotateStationTrainDirections clusters five-degree deviations before eight-way quantization', () => {
  const rows = [
    createDirectionRow('angle-22', 201),
    createDirectionRow('angle-26', 202),
    createDirectionRow('reverse-east', 203, 1),
  ];
  const terminalTrain: TrainRecord = {
    id: 'terminal',
    name: 'terminal',
    network: 'CR',
    stops: [
      { station: '上一站', stationId: 'B', arrive: 0, leave: 1 },
      { station: '查询站', stationId: 'A', arrive: 10, leave: 10 },
    ],
    route: { paths: [[[204, 0]]], dists: [1] },
  };
  rows.push({
    train: terminalTrain,
    trainId: terminalTrain.id,
    trainName: terminalTrain.name,
    from: '上一站',
    to: '查询站',
    at: '查询站',
    matchedStationIds: ['A'],
    leave: 10,
    arrive: 10,
  });
  const reversingTrain: TrainRecord = {
    id: 'reversing',
    name: 'reversing',
    network: 'CR',
    stops: [
      { station: '上一站', stationId: 'B', arrive: 0, leave: 1 },
      { station: '查询站', stationId: 'A', arrive: 10, leave: 11 },
      { station: '下一站', stationId: 'C', arrive: 20, leave: 20 },
    ],
    route: {
      paths: [
        [[205, 0]],
        [[206, 0]],
      ],
      dists: [1, 1],
    },
  };
  rows.push({
    train: reversingTrain,
    trainId: reversingTrain.id,
    trainName: reversingTrain.name,
    from: '上一站',
    to: '下一站',
    at: '查询站',
    matchedStationIds: ['A'],
    leave: 11,
    arrive: 10,
  });

  const annotatedRows = annotateStationTrainDirections(rows, new Map([
    [201, createAngledWay(22)],
    [202, createAngledWay(26)],
    [203, createAngledWay(0)],
    [204, createAngledWay(90)],
    [205, createAngledWay(0)],
    [206, createAngledWay(180)],
  ]));

  assert.equal(annotatedRows[0]!.stationDirectionKey, 'north-east');
  assert.equal(annotatedRows[1]!.stationDirectionKey, 'north-east');
  assert.equal(Math.round(annotatedRows[0]!.stationDirectionAngle || 0), 24);
  assert.equal(annotatedRows[2]!.stationDirectionKey, 'west');
  assert.equal(annotatedRows[3]!.stationDirectionKey, 'north');
  assert.equal(annotatedRows[4]!.stationDirectionKey, 'reversing');
  assert.equal(rows[0]!.stationDirectionKey, undefined);
  assert.deepEqual(
    buildStationDirectionFilters(annotatedRows).map(({ key, label, count }) => ({ key, label, count })),
    [
      { key: 'north', label: '↑', count: 1 },
      { key: 'north-east', label: '↗', count: 2 },
      { key: 'west', label: '←', count: 1 },
      { key: 'reversing', label: '换向', count: 1 },
    ],
  );
});
