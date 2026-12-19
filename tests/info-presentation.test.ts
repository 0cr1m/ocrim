/** 详情展示、长列表、时间线和搜索历史恢复。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, nextTick, ref } from 'vue';
import { useAppHistory } from '../src/app/composables/useAppHistory.ts';
import { useSearchSession } from '../src/features/search/useSearchSession.ts';
import type {
  AppInfoPayload,
  InfoRailPayload,
  InfoRoutePayload,
  InfoTrainPayload,
} from '../src/presentation/infoTypes.ts';
import { useSearchOverlayViewModel } from '../src/features/search/useSearchOverlayViewModel.ts';
import { useSearchPanelModel } from '../src/features/search/useSearchPanelModel.ts';
import { createCoreFromOsmData, replaceTrainsAsync } from '../core/index.ts';
import type { TrainRecord, TransferResultItem } from '../core/types.ts';
import {
  hasTimelineTime,
  isOriginOnlyStationRow,
  isTerminalOnlyStationRow,
  splitTrainCode,
} from '../src/features/info/components/infoCardViewHelpers.ts';
import {
  buildTimelineDisplayItems,
  toggleTimelineExpansion,
} from '../src/features/info/components/timelineExpansion.ts';
import { buildTransferHoverPreview, buildTransferTimeline } from '../src/features/transfer/transfer.viewmodels.ts';
import {
  createDragHandleScrollState,
  isPointerNearScrollTopButton,
  resolveDragHandleScrollState,
  shouldShowScrollTopButton,
} from '../src/features/info/dragHandleScroll.ts';
import { hasDisplayableInfoContent } from '../src/features/info/infoPayload.ts';
import { getNextVisibleRowCount } from '../src/features/info/components/progressiveRows.ts';
import { createSelectionPresentation } from '../src/app/services/selectionPresentation.ts';
import { createFixtureCore } from './helpers/core.ts';
import { createInfoPresentation } from '../src/app/services/infoPresentation.ts';
import type { MapPresentationPort } from '../src/map/ports.ts';

// 历史恢复
/** 装配历史导航及可计数地图端口，测试结束时由调用者停止 Vue effect scope。 */
function createHistoryHarness() {
  const scope = effectScope();
  const searchSession = useSearchSession();
  searchSession.showSearchModal.value = true;
  searchSession.inputUnifiedSearch.value = '甲站,乙站,';
  searchSession.inputRoute.value = '甲站,乙站';
  searchSession.routeCalcLevel.value = 'DC';
  searchSession.inputTransferFromStation.value = '甲站';
  searchSession.inputTransferToStation.value = '乙站';
  searchSession.inputTransferStartTime.value = 480;
  searchSession.inputTransferCalcWidth.value = 8;
  searchSession.inputTransferTime.value = 20;
  searchSession.inputTransferCrossStationSpeedKmh.value = 10;
  let refreshes = 0;
  let resets = 0;
  const mapRuntime = {
    resetHighlight: () => { resets += 1; },
    refresh: () => { refreshes += 1; },
  };
  const routeDetailLevel = ref(1);
  let present = (payload: AppInfoPayload): AppInfoPayload => {
    mapRuntime.resetHighlight();
    mapRuntime.refresh();
    return payload;
  };
  const history = scope.run(() => useAppHistory({
    search: {
      visible: searchSession.showSearchModal,
      close: searchSession.closeSearchModal,
      captureSnapshot: searchSession.captureSnapshot,
      restoreSnapshot: searchSession.restoreSnapshot,
      areSnapshotsEqual: searchSession.areSnapshotsEqual,
      focusInput: searchSession.focusInput,
    },
    routeDetailLevel,
    clearSelection: () => { mapRuntime.resetHighlight(); mapRuntime.refresh(); },
    restoreInfo: (payload) => present(payload),
  }))!;

  return {
    history, scope, searchSession, routeDetailLevel, mapRuntime,
    setPresenter: (next: typeof present) => { present = next; },
    getRefreshes: () => refreshes, getResets: () => resets,
  };
}

test('history restores unified search drafts and delegates successful path refreshes once', async () => {
  const harness = createHistoryHarness();
  try {
    const payload: InfoRoutePayload = {
      mode: 'route', route: [[], [], []], stations: ['甲站', '乙站'], dist: 1,
      routeDetailLevel: 1, routePaths: [[[10, 0]]], stopsList: ['A', 'B'], showDirectionArrow: true,
    };
    const pathCalls: unknown[][] = [];
    harness.setPresenter((payload) => {
      harness.mapRuntime.resetHighlight();
      if (payload.mode === 'route' || payload.mode === 'train') {
        pathCalls.push([payload.stopsList, payload.routePaths, false, payload.showDirectionArrow]);
      }
      harness.mapRuntime.refresh();
      return payload;
    });
    harness.history.rememberSearchPanelBeforeInfoTransition();
    harness.history.setInfo(payload);
    harness.searchSession.inputUnifiedSearch.value = '';
    harness.searchSession.unifiedSearchError.value = '后一次查询失败';
    assert.equal(harness.history.canGoInfoBack.value, true);
    harness.history.goInfoBack();
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, true);
    assert.equal(harness.searchSession.inputUnifiedSearch.value, '甲站,乙站,');
    assert.equal(harness.searchSession.unifiedSearchError.value, '', 'restored drafts must not display another query\'s error');
    assert.equal(harness.history.canGoInfoBack.value, false, 'equal search snapshots stay deduplicated');

    harness.history.goInfoForward();
    assert.equal(harness.searchSession.showSearchModal.value, false);
    assert.strictEqual(harness.history.info.value, payload);
    assert.deepEqual(pathCalls, [[['A', 'B'], [[[10, 0]]], false, true]]);
    assert.equal(harness.getRefreshes(), 1);

    harness.history.setRouteDetailLevel(2);
    assert.equal(harness.getRefreshes(), 2);
    assert.equal(harness.getResets(), 2);
    harness.setPresenter((payload) => {
      harness.mapRuntime.resetHighlight();
      harness.mapRuntime.refresh();
      return payload;
    });
    harness.history.rehighlightCurrentRoute();
    assert.equal(harness.getRefreshes(), 3, 'failed path presentation still clears old map highlights');
  } finally {
    harness.scope.stop();
  }
});

test('closing a restored search draft returns the cursor to its still-displayed result without refreshing', async () => {
  const harness = createHistoryHarness();
  try {
    const payload: InfoRoutePayload = {
      mode: 'route', route: [[], [], []], stations: ['甲站', '乙站'], dist: 1,
      routeDetailLevel: 1, routePaths: [[[10, 0]]], stopsList: ['A', 'B'], showDirectionArrow: true,
    };
    harness.history.setInfo(payload);
    harness.history.goInfoBack();
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, true);
    assert.equal(harness.history.canGoInfoBack.value, false);
    assert.equal(harness.history.canGoInfoForward.value, true);

    harness.searchSession.closeSearchModal();
    await nextTick();
    assert.strictEqual(harness.history.info.value, payload);
    assert.equal(harness.history.canGoInfoBack.value, true);
    assert.equal(harness.history.canGoInfoForward.value, false);
    assert.equal(harness.getRefreshes(), 0);
    assert.equal(harness.getResets(), 0);
    harness.history.goInfoBack();
    assert.equal(harness.searchSession.showSearchModal.value, true, 'the same draft remains reachable after dismissal');
  } finally {
    harness.scope.stop();
  }
});

test('closing a restored draft preserves the cursor for rebuilt rail results with a new payload identity', async () => {
  const harness = createHistoryHarness();
  try {
    const rail: InfoRailPayload = { mode: 'rail', name: '测试线', chains: [], stationProjection: [] };
    harness.history.setInfo(rail);
    harness.history.setInfo({ mode: 'text', text: '之后的详情' });
    let rebuiltRail: InfoRailPayload | null = null;
    harness.setPresenter((payload) => {
      if (payload.mode !== 'rail') return payload;
      rebuiltRail = { ...rail, name: payload.name };
      return rebuiltRail;
    });
    harness.history.goInfoBack();
    assert.notStrictEqual(harness.history.info.value, rail);
    harness.history.goInfoBack();
    await nextTick();
    harness.searchSession.closeSearchModal();
    await nextTick();
    assert.strictEqual(harness.history.info.value, rebuiltRail);
    assert.equal(harness.history.canGoInfoBack.value, true);
    assert.equal(harness.history.canGoInfoForward.value, true, 'the later result remains the forward target');
    harness.history.goInfoForward();
    assert.deepEqual(harness.history.info.value, { mode: 'text', text: '之后的详情' });
  } finally {
    harness.scope.stop();
  }
});

test('info history navigation crosses search drafts and keeps dismissal at the displayed result', async () => {
  const harness = createHistoryHarness();
  /** 为真实查询与历史恢复提供最小列车详情，避免引入地图路线计算。 */
  const trainPayload = (name: string): InfoTrainPayload => ({
    mode: 'train', trainId: `CR:${name}`, trainName: name, trainTypeLabel: '动车', schedule: [],
    sumdist: '0', duration: '', durationShort: '', route: [[], [], []], routeDetailLevel: 1,
    routePaths: [], stopsList: [], showDirectionArrow: true,
  });
  const searchSession = {
    ...harness.searchSession,
    inputTransferStartTime: ref(480),
    unifiedSearchInputRef: ref<HTMLInputElement | null>(null),
    randomTrainFliter: ref({}),
    transferCalcTrainLevel: ref({}),
    openSearchModal: async () => { harness.searchSession.showSearchModal.value = true; },
  };
  const actions = useSearchPanelModel({
    searchSession,
    disableSearchModalRestore: harness.history.disableSearchModalRestore,
    rememberSearchPanelBeforeInfoTransition: harness.history.rememberSearchPanelBeforeInfoTransition,
    closeSearchModalForInfoTransition: harness.history.closeSearchModalForInfoTransition,
    searchTrainInline: async (name) => {
      harness.history.setInfo(trainPayload(name));
      return { status: 'success' };
    },
    searchStationInline: () => ({ status: 'success' }),
    showRouteCalc: () => {}, showRandomTrain: () => {}, calcTransfer: () => {},
  });
  const model = useSearchOverlayViewModel({ searchSession, actions });
  try {
    assert.equal(harness.history.canGoInfoBack.value, false);
    assert.equal(harness.history.canGoInfoForward.value, false);
    actions.setInputUnifiedSearch('G1');
    await actions.handleUnifiedSearch();
    await actions.openSearchModal();
    actions.setInputUnifiedSearch('G2');
    await actions.handleUnifiedSearch();

    harness.history.goInfoBack();
    await nextTick();
    assert.equal(model.value.showSearchModal, true);
    assert.equal(model.value.inputUnifiedSearch, 'G2');
    assert.equal(harness.history.canGoInfoBack.value, true);
    assert.equal(harness.history.canGoInfoForward.value, true);

    harness.history.goInfoBack();
    await nextTick();
    assert.equal(model.value.showSearchModal, false);
    assert.deepEqual(harness.history.info.value, trainPayload('G1'));
    harness.history.goInfoForward();
    await nextTick();
    assert.equal(model.value.showSearchModal, true);
    assert.equal(model.value.inputUnifiedSearch, 'G2');

    model.value.closeSearchModal();
    await nextTick();
    assert.deepEqual(harness.history.info.value, trainPayload('G1'));
    harness.history.goInfoForward();
    await nextTick();
    assert.equal(model.value.showSearchModal, true, 'dismissed drafts remain reachable from the displayed G1 result');
    harness.history.goInfoForward();
    await nextTick();
    assert.equal(model.value.showSearchModal, false);
    assert.deepEqual(harness.history.info.value, trainPayload('G2'));
    assert.equal(harness.history.canGoInfoBack.value, true);
    assert.equal(harness.history.canGoInfoForward.value, false);

    harness.history.goInfoBack();
    harness.history.goInfoBack();
    harness.history.goInfoBack();
    await nextTick();
    assert.equal(model.value.inputUnifiedSearch, 'G1');
    assert.equal(harness.history.canGoInfoBack.value, false, 'the first draft exposes only a valid forward action');
    assert.equal(harness.history.canGoInfoForward.value, true);
  } finally {
    harness.scope.stop();
  }
});

// 统计历史
test('statistics tab history returns from ranking details and preserves the search draft', async () => {
  const harness = createHistoryHarness();
  try {
    harness.searchSession.searchTab.value = 'statistics';
    harness.history.rememberSearchPanelBeforeInfoTransition();
    const selected: AppInfoPayload = { mode: 'text', text: '排行中的车次详情' };
    harness.history.setInfo(selected);
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, false);

    harness.history.goInfoBack();
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, true);
    assert.equal(harness.searchSession.searchTab.value, 'statistics');
    assert.equal(harness.searchSession.inputUnifiedSearch.value, '甲站,乙站,');
    assert.strictEqual(harness.history.info.value, selected, 'restoring statistics tab overlays the current detail');
    assert.equal(harness.getRefreshes(), 0, 'opening statistics tab must not redraw the selected route');

    harness.history.goInfoForward();
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, false);
    assert.strictEqual(harness.history.info.value, selected);
  } finally {
    harness.scope.stop();
  }
});

test('statistics tab history truncates a previous ranking selection when another entry is selected', async () => {
  const harness = createHistoryHarness();
  try {
    harness.searchSession.searchTab.value = 'statistics';
    harness.history.rememberSearchPanelBeforeInfoTransition();
    harness.history.setInfo({ mode: 'text', text: '第一个车次' });
    await nextTick();
    harness.history.goInfoBack();
    await nextTick();
    harness.history.rememberSearchPanelBeforeInfoTransition();
    const station: AppInfoPayload = { mode: 'text', text: '另一个车站' };
    harness.history.setInfo(station);
    await nextTick();
    assert.equal(harness.history.canGoInfoForward.value, false);
    harness.history.goInfoBack();
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, true);
    assert.equal(harness.searchSession.searchTab.value, 'statistics');
    assert.equal(harness.history.canGoInfoBack.value, false, 'returning and selecting must not duplicate statistics entries');

    harness.searchSession.showSearchModal.value = false;
    await nextTick();
    assert.strictEqual(harness.history.info.value, station);
    assert.equal(harness.history.canGoInfoBack.value, true);
    assert.equal(harness.history.canGoInfoForward.value, false, 'closing restored statistics keeps the displayed detail cursor');
    harness.history.goInfoBack();
    await nextTick();
    assert.equal(harness.searchSession.showSearchModal.value, true);
    assert.equal(harness.searchSession.searchTab.value, 'statistics');
  } finally {
    harness.scope.stop();
  }
});

// 时间线
test('station endpoint labels follow the actual visit when a train returns to its origin', () => {
  const visit = { at: '甲站', from: '甲站', to: '甲站' };
  const origin = { ...visit, stationArrivalDirectionKey: null, stationDepartureDirectionKey: 'east' };
  const intermediate = { ...visit, stationArrivalDirectionKey: 'west', stationDepartureDirectionKey: 'east' };
  const terminal = { ...visit, stationArrivalDirectionKey: 'west', stationDepartureDirectionKey: null };
  assert.equal(isOriginOnlyStationRow(origin), true);
  assert.equal(isTerminalOnlyStationRow(origin), false);
  assert.equal(isOriginOnlyStationRow(intermediate), false);
  assert.equal(isTerminalOnlyStationRow(intermediate), false);
  assert.equal(isOriginOnlyStationRow(terminal), false);
  assert.equal(isTerminalOnlyStationRow(terminal), true);
});

test('hasTimelineTime keeps numeric midnight visible and rejects missing values', () => {
  assert.equal(hasTimelineTime(0), true);
  assert.equal(hasTimelineTime('0'), true);
  assert.equal(hasTimelineTime(24 * 60), true);
  assert.equal(hasTimelineTime(undefined), false);
  assert.equal(hasTimelineTime(null), false);
  assert.equal(hasTimelineTime(''), false);
  assert.equal(hasTimelineTime('---'), false);
  assert.equal(hasTimelineTime('not-a-time'), false);
});

test('transfer displays use embedded train data when lookup is unavailable and departure is midnight', () => {
  const train: TrainRecord = {
    id: 'CR:G1',
    name: 'G1',
    network: 'CR',
    stops: [
      { station: '甲站', stationId: 'CR:甲站', arrive: 0, leave: 0 },
      { station: '中站', stationId: 'CR:中站', arrive: 15, leave: 17 },
      { station: '乙站', stationId: 'CR:乙站', arrive: 35, leave: 35 },
    ],
    route: {
      paths: [[[1, 2], [2, 2]], [[2, 2], [3, 2]]],
      dists: [100, 100],
    },
  };
  const transferItem: TransferResultItem = {
    routeId: 'midnight-fixture',
    trains: [
      {
        trainId: 'CR:G1',
        trainName: 'G1',
        train,
        from: '甲站',
        to: '乙站',
        fromStationId: 'CR:甲站',
        toStationId: 'CR:乙站',
        fromId: 0,
        toId: 2,
        leave: 0,
        arrive: 35,
      },
    ],
  };

  const timeline = buildTransferTimeline(
    transferItem,
    () => null,
    (minutes) => `${minutes}分钟`,
  );
  const trainGroup = timeline.find((item) => item.type === 'train-group');

  assert.equal(timeline[0]?.type, 's');
  assert.equal(timeline[0]?.leave, 0);
  assert.equal(trainGroup?.duration, '35分钟');
  assert.equal(trainGroup?.desc, '甲站 → 乙站');
  assert.deepEqual(trainGroup?.stops, ['中站']);
  const preview = buildTransferHoverPreview(transferItem, () => null);
  assert.deepEqual(preview.stops, ['CR:甲站', 'CR:中站', 'CR:乙站']);
  assert.deepEqual(preview.paths, train.route?.paths);
});

test('timeline expansion uses local immutable state and inserts train stops', () => {
  const sourceItem = {
    type: 'train-group' as const,
    trainId: 'CR:G1',
    name: 'G1',
    desc: '甲站 → 丁站',
    duration: '45分钟',
    stops: ['乙站', '丙站'],
    expanded: false,
  };
  const collapsedItems = buildTimelineDisplayItems([sourceItem], new Set());
  const expansionKey = collapsedItems[0]?.expansionKey || '';

  assert.equal(collapsedItems.length, 1);
  assert.equal(
    collapsedItems[0] && 'expanded' in collapsedItems[0] ? collapsedItems[0].expanded : undefined,
    false,
  );

  const expandedKeys = toggleTimelineExpansion(new Set(), expansionKey);
  const expandedItems = buildTimelineDisplayItems([sourceItem], expandedKeys);

  assert.equal(expandedItems.length, 3);
  assert.equal(
    expandedItems[0] && 'expanded' in expandedItems[0] ? expandedItems[0].expanded : undefined,
    true,
  );
  assert.deepEqual(
    expandedItems.slice(1).map((item) => ('name' in item ? item.name : '')),
    ['乙站', '丙站'],
  );
  assert.equal(sourceItem.expanded, false);
  assert.equal(toggleTimelineExpansion(expandedKeys, expansionKey).has(expansionKey), false);
});

// 面板滚动
test('scroll-to-top button appears after one point two visible pages', () => {
  assert.equal(shouldShowScrollTopButton(719, 600), false);
  assert.equal(shouldShowScrollTopButton(720, 600), true);
  assert.equal(shouldShowScrollTopButton(1200, 600), true);
  assert.equal(shouldShowScrollTopButton(1200, 0), false);
});

test('scroll-to-top button pointer target follows the panel bottom area', () => {
  const panelBounds = { left: 20, right: 360, bottom: 800 };

  assert.equal(isPointerNearScrollTopButton(200, 762, panelBounds), true);
  assert.equal(isPointerNearScrollTopButton(420, 720, panelBounds), true);
  assert.equal(isPointerNearScrollTopButton(440, 762, panelBounds), false);
  assert.equal(isPointerNearScrollTopButton(200, 680, panelBounds), false);
});

test('drag handle hides after an upward swipe and reappears after a short pull down', () => {
  let state = createDragHandleScrollState();

  state = resolveDragHandleScrollState(state, 6);
  assert.equal(state.visible, true);

  state = resolveDragHandleScrollState(state, 13);
  assert.equal(state.visible, false);

  state = resolveDragHandleScrollState(state, 8);
  assert.equal(state.visible, false);

  state = resolveDragHandleScrollState(state, 4);
  assert.equal(state.visible, true);
});

test('drag handle reveal distance resets when scrolling changes back upward', () => {
  let state = createDragHandleScrollState();
  state = resolveDragHandleScrollState(state, 20);
  assert.equal(state.visible, false);

  state = resolveDragHandleScrollState(state, 15);
  assert.equal(state.visible, false);

  state = resolveDragHandleScrollState(state, 18);
  assert.equal(state.visible, false);

  state = resolveDragHandleScrollState(state, 12);
  assert.equal(state.visible, false);

  state = resolveDragHandleScrollState(state, 9);
  assert.equal(state.visible, true);

  state = resolveDragHandleScrollState(state, 0);
  assert.equal(state.visible, true);
});

test('drag handle ignores one-pixel jitter but still accumulates deliberate movement', () => {
  let state = createDragHandleScrollState();

  for (let scrollTop = 1; scrollTop <= 11; scrollTop += 1) {
    state = resolveDragHandleScrollState(state, scrollTop);
  }
  assert.equal(state.visible, true);

  state = resolveDragHandleScrollState(state, 13);
  assert.equal(state.visible, false);
});

// 消息可见性
test('text info cards show meaningful messages but hide empty and loading states', () => {
  assert.equal(hasDisplayableInfoContent({ mode: 'text', text: '未找到路径' }), true);
  assert.equal(hasDisplayableInfoContent({ mode: 'text', text: '定位失败：用户拒绝授权' }), true);
  assert.equal(hasDisplayableInfoContent({ mode: 'text', text: '' }), false);
  assert.equal(hasDisplayableInfoContent({ mode: 'text', text: '   ' }), false);
  assert.equal(hasDisplayableInfoContent({ mode: 'text', text: '正在加载数据...' }), false);
});

// 分批展示
test('progressive result rendering advances in bounded batches', () => {
  assert.equal(getNextVisibleRowCount(2476, 80, 100), 180);
  assert.equal(getNextVisibleRowCount(125, 80, 100), 125);
  assert.equal(getNextVisibleRowCount(0, 80), 0);
  assert.equal(getNextVisibleRowCount(3.9, -5, 0), 1);
});

// 草稿与详情隔离
test('search sessions restore their own complete draft without sharing state or stale errors', () => {
  const session = useSearchSession();
  const other = useSearchSession();
  const initial = session.captureSnapshot();
  assert.equal(initial.inputTransferCrossStationEnabled, true);
  const draft = {
    searchTab: 'transfer', inputUnifiedSearch: '甲', inputRoute: '甲 乙', routeCalcLevel: 'G',
    inputTransferFromStation: '甲', inputTransferToStation: '乙', inputTransferStartTime: 700,
    inputTransferCalcWidth: '4', inputTransferTime: 20, inputTransferCrossStationSpeedKmh: '35',
    inputTransferCrossStationEnabled: false,
    inputTransferRouteIdMode: 'station' as const,
  };
  session.unifiedSearchError.value = '上次错误';
  session.showSearchModal.value = true;
  session.restoreSnapshot(draft);
  assert.deepEqual(session.captureSnapshot(), draft);
  assert.deepEqual(other.captureSnapshot(), initial);
  assert.equal(session.unifiedSearchError.value, '');
  assert.equal(session.showSearchModal.value, true);
  for (const key of Object.keys(draft) as Array<keyof typeof draft>) {
    assert.equal(session.areSnapshotsEqual(draft, { ...draft, [key]: null } as unknown as typeof draft), false, key);
  }
  const captured = session.captureSnapshot();
  session.inputRoute.value = '已编辑';
  assert.equal(captured.inputRoute, draft.inputRoute);
});

test('history presentation rebuilds a way detail at its saved coordinate without mutating its payload', () => {
  const core = createFixtureCore({ data: { ways: [], stations: {} }, nodesArray: [[0, 0], [1000, 0]],
    waysMap: new Map([[10, { tags: { name: '测试线' }, endpos: [[0, 0], [1, 0]], len: 1,
      ways: [{ tag: 'N', nodes: [[0, 0], [1000, 0]] }] }]]), stationsById: new Map(),
  });
  const events: unknown[] = [];
  const map: MapPresentationPort = {
    presentSelection: () => undefined, highlightWay: (id) => { events.push(id); },
    highlightTrainArrivalRange: () => 0, softenHighlight: () => false,
    refresh: () => { events.push('refresh'); }, placeTexts: () => undefined,
    resetHighlight: () => { events.push('reset'); },
  };
  const selectionPresentation = createSelectionPresentation({ coreService: { get: () => core }, mapService: { get: () => map } });
  const presenter = createInfoPresentation({ coreService: { get: () => core }, selectionPresentation });
  const payload = { mode: 'way' as const, id: 10, tags: {}, len: 0, osmWayIds: [], onewayAngle: null,
    endpos: [], trains: [], trainDirectionCounts: [], selectedCoordinate: [500, 0] as [number, number] };
  const restored = presenter.restoreInfo(payload);
  assert.notEqual(restored, payload);
  assert.equal(restored.mode, 'way');
  if (restored.mode === 'way') {
    assert.equal(restored.tags.name, '测试线');
    assert.deepEqual(restored.selectedCoordinate, [500, 0]);
  }
  assert.deepEqual(payload.tags, {});
  assert.deepEqual(events, ['reset', 10, 'refresh']);
});

test('restoring a train detail re-hides other live trains while inactive or cleared views restore all live trains', async () => {
  const core = createCoreFromOsmData({
    ways: [{
      tags: { name: '测试线' }, len: 1, endpos: [[0, 0], [1, 180]],
      ways: [{ nodes: [0, 0, 10000, 0] }],
    }],
    stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [0] },
      'CR:乙': { id: 'CR:乙', name: '乙', pos: [1000, 0], nodes: [1] },
    },
  });
  await replaceTrainsAsync(core, {
    'CR:G1': {
      id: 'CR:G1', name: 'G1', network: 'CR',
      stops: [
        { stationId: 'CR:甲', station: '甲', arrive: 60, leave: 60 },
        { stationId: 'CR:乙', station: '乙', arrive: 120, leave: 120 },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [1] },
    },
  });
  let highlightedTrainId: string | null = null;
  let refreshCount = 0;
  const map: MapPresentationPort = {
    presentSelection: () => undefined,
    highlightWay: () => undefined,
    highlightTrainArrivalRange: () => 0,
    softenHighlight: () => {
      highlightedTrainId = null;
      return true;
    },
    refresh: () => undefined,
    placeTexts: () => undefined,
    resetHighlight: () => {
      highlightedTrainId = null;
    },
  };
  const trainLayer = {
    isVisible: () => true,
    setHighlightedTrain: (trainId: string) => { highlightedTrainId = trainId; },
    clearHighlightedTrain: () => { highlightedTrainId = null; },
    refreshCurrentFrame: () => { refreshCount += 1; },
  };
  const selectionPresentation = createSelectionPresentation({ coreService: { get: () => core }, mapService: { get: () => map } });
  const presenter = createInfoPresentation({
    coreService: { get: () => core },
    selectionPresentation,
    trainLayerService: { get: () => trainLayer },
  });

  // 模拟点击地图清空强高亮后，再点击车次号恢复高亮：应重新隐藏其他列车
  map.softenHighlight();
  assert.equal(highlightedTrainId, null);
  const activeTrainPayload: InfoTrainPayload = {
    mode: 'train',
    trainId: 'CR:G1',
    trainName: 'G1',
    trainTypeLabel: '高速',
    schedule: [],
    sumdist: '1',
    duration: '1小时',
    durationShort: '1小时',
    route: [[], [], []],
    routeDetailLevel: 1,
    routePaths: [[[0, 2], [0, 0], [1, 2]]],
    stopsList: ['CR:甲', 'CR:乙'],
    showDirectionArrow: true,
  };
  presenter.restoreInfo(activeTrainPayload);
  assert.equal(highlightedTrainId, 'CR:G1');
  assert.equal(refreshCount, 1);

  // 非当日开行的其他时刻表版本不应把全图列车清空
  presenter.restoreInfo({ ...activeTrainPayload, trainId: 'CR:G1@2026-10-16' });
  assert.equal(highlightedTrainId, null);
  assert.equal(refreshCount, 2);

  // 关闭详情清理选择时恢复显示全部列车
  presenter.restoreInfo(activeTrainPayload);
  assert.equal(highlightedTrainId, 'CR:G1');
  presenter.clearSelection();
  assert.equal(highlightedTrainId, null);
  assert.equal(refreshCount, 4);
});

test('splitTrainCode separates the primary train number before the first slash', () => {
  assert.deepEqual(splitTrainCode('G899'), { primary: 'G899', secondary: '' });
  assert.deepEqual(splitTrainCode('G3688/G3685'), { primary: 'G3688', secondary: '/G3685' });
  assert.deepEqual(splitTrainCode('D6361/D6364/D6365'), { primary: 'D6361', secondary: '/D6364/D6365' });
  assert.deepEqual(splitTrainCode(''), { primary: '', secondary: '' });
});
