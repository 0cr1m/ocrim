/** 搜索面板状态、输入法及候选确认导航。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ref } from 'vue';
import { createTrainServiceFilterPreset } from '../src/presentation/trainService.ts';
import { useSearchPanelModel } from '../src/features/search/useSearchPanelModel.ts';
import type { SearchExecutionResult } from '../src/features/search/types.ts';
import {
  getStationSuggestionForConfirmation,
  type UnifiedSearchSuggestion,
} from '../src/features/search/searchSuggestions.ts';
import {
  isSearchCompositionEvent,
} from '../src/features/search/useSearchOverlayViewModel.ts';

// 面板状态
interface SearchPanelHarnessOptions {
  input?: string;
  ready?: { value: boolean };
  trainResult?: SearchExecutionResult;
  stationResult?: SearchExecutionResult;
}

function createSearchPanelHarness(options: SearchPanelHarnessOptions = {}) {
  const calls: unknown[][] = [];
  const inputUnifiedSearch = ref(options.input || '');
  const unifiedSearchError = ref('');
  const showSearchModal = ref(true);
  const randomTrainFliter = ref(createTrainServiceFilterPreset(true));
  const transferCalcTrainLevel = ref(createTrainServiceFilterPreset(true));
  const model = useSearchPanelModel({
    isTrainsReady: () => options.ready?.value ?? true,
    searchSession: {
      showSearchModal,
      searchTab: ref('search'),
      inputUnifiedSearch,
      unifiedSearchError,
      inputRoute: ref(''),
      randomTrainFliter,
      routeCalcLevel: ref('DC'),
      inputTransferFromStation: ref(''),
      inputTransferToStation: ref(''),
      inputTransferStartTime: ref(0),
      inputTransferCalcWidth: ref(3),
      inputTransferTime: ref(15),
      inputTransferCrossStationSpeedKmh: ref(30),
      inputTransferCrossStationEnabled: ref(true),
      inputTransferRouteIdMode: ref<'none' | 'city' | 'station'>('city'),
      transferCalcTrainLevel,
      unifiedSearchInputRef: ref(null),
      openSearchModal: async () => { calls.push(['open']); },
      closeSearchModal: () => {
        showSearchModal.value = false;
        calls.push(['close']);
      },
    },
    disableSearchModalRestore: () => calls.push(['disableRestore']),
    rememberSearchPanelBeforeInfoTransition: () => calls.push(['remember']),
    closeSearchModalForInfoTransition: () => {
      showSearchModal.value = false;
      calls.push(['closeForInfo']);
    },
    searchTrainInline: async (code, focusInfoPanel) => {
      calls.push(['searchTrainInline', code, focusInfoPanel]);
      return options.trainResult || { status: 'success' };
    },
    searchStationInline: (stations) => {
      calls.push(['searchStationInline', stations]);
      return options.stationResult || { status: 'success' };
    },
    showRouteCalc: (input) => calls.push(['showRouteCalc', input]),
    showRandomTrain: () => { calls.push(['showRandomTrain']); },
    calcTransfer: () => calls.push(['calcTransfer']),
    showStatisticsTrain: (trainId) => { calls.push(['showStatisticsTrain', trainId]); },
    showStatisticsStation: (stationId) => { calls.push(['showStatisticsStation', stationId]); },
    hoverStatisticsTrain: (trainId) => { calls.push(['hoverStatisticsTrain', trainId]); },
    hoverStatisticsStation: (stationId) => { calls.push(['hoverStatisticsStation', stationId]); },
    clearStatisticsHover: () => { calls.push(['clearStatisticsHover']); },
  });

  return {
    calls,
    inputUnifiedSearch,
    unifiedSearchError,
    showSearchModal,
    randomTrainFliter,
    transferCalcTrainLevel,
    model,
  };
}

test('useSearchPanelModel submits a unified train search and clears successful input', async () => {
  const harness = createSearchPanelHarness({ input: 'G123' });

  await harness.model.handleUnifiedSearch();

  assert.deepEqual(harness.calls, [
    ['searchTrainInline', 'G123', true],
    ['closeForInfo'],
  ]);
  assert.equal(harness.inputUnifiedSearch.value, '');
});

test('fillUnifiedSearchInput only fills the draft without submitting', () => {
  const harness = createSearchPanelHarness();

  harness.model.fillUnifiedSearchInput('北京南，济南西');

  assert.equal(harness.inputUnifiedSearch.value, '北京南，济南西');
  assert.deepEqual(harness.calls, []);
});

test('primary search submits multiple stations in their input order', async () => {
  const harness = createSearchPanelHarness({ input: '北京南，济南西' });

  await harness.model.handleUnifiedSearch();

  assert.deepEqual(harness.calls, [
    ['searchStationInline', [['北京南'], ['济南西']]],
    ['closeForInfo'],
  ]);
  assert.equal(harness.inputUnifiedSearch.value, '');
});

test('primary search ignores a trailing station separator when submitted', async () => {
  const harness = createSearchPanelHarness({ input: '北京南，济南西，' });

  await harness.model.handleUnifiedSearch();

  assert.deepEqual(harness.calls, [
    ['searchStationInline', [['北京南'], ['济南西']]],
    ['closeForInfo'],
  ]);
});

test('failed station search keeps the draft and panel open with inline error', async () => {
  const harness = createSearchPanelHarness({
    input: '不存在站',
    stationResult: { status: 'error', errorText: '未找到车站或城市：不存在站' },
  });

  await harness.model.handleUnifiedSearch();

  assert.equal(harness.inputUnifiedSearch.value, '不存在站');
  assert.equal(harness.unifiedSearchError.value, '未找到车站或城市：不存在站');
  assert.equal(harness.showSearchModal.value, true);
  assert.deepEqual(harness.calls, [
    ['searchStationInline', [['不存在站']]],
  ]);
});

test('failed asynchronous train search keeps the draft and panel open', async () => {
  const harness = createSearchPanelHarness({
    input: 'G9999',
    trainResult: { status: 'error', errorText: '未找到车次 G9999' },
  });

  await harness.model.handleUnifiedSearch();

  assert.equal(harness.inputUnifiedSearch.value, 'G9999');
  assert.equal(harness.unifiedSearchError.value, '未找到车次 G9999');
  assert.equal(harness.showSearchModal.value, true);
  assert.deepEqual(harness.calls, [
    ['searchTrainInline', 'G9999', true],
  ]);
});

test('editing after an inline error clears the stale message', () => {
  const harness = createSearchPanelHarness();
  harness.unifiedSearchError.value = '旧错误';

  harness.model.setInputUnifiedSearch('北京南');

  assert.equal(harness.unifiedSearchError.value, '');
});

// 候选导航
const suggestions: UnifiedSearchSuggestion[] = [
  { type: 'train', typeLabel: '车次', value: 'G1', inputValue: 'G1', trainId: 'CR:G1' },
  { type: 'city', typeLabel: '城市', value: '甲市', inputValue: '甲市+' },
  { type: 'station', typeLabel: '车站', value: '甲站', inputValue: '甲站' },
];

test('IME keys and the keyCode 229 compatibility event remain owned by composition', () => {
  assert.equal(isSearchCompositionEvent({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isSearchCompositionEvent({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isSearchCompositionEvent({ isComposing: false, keyCode: 13 }), false);
});

test('Tab and comma confirmation fall back to the first station or city without an active candidate', () => {
  assert.strictEqual(getStationSuggestionForConfirmation(suggestions, -1, true), suggestions[1]);
  assert.strictEqual(getStationSuggestionForConfirmation(suggestions, 0, true), suggestions[1]);
  assert.strictEqual(getStationSuggestionForConfirmation(suggestions, 2, true), suggestions[2]);
  assert.equal(getStationSuggestionForConfirmation(suggestions.slice(0, 1), -1, true), null);
});


test('pending train data preserves drafts and panel visibility without executing train-dependent actions', async () => {
  const ready = ref(false);
  const harness = createSearchPanelHarness({ input: 'G1', ready });
  await harness.model.handleUnifiedSearch();
  harness.model.calcTransferAndClose();
  harness.model.showRandomTrain();
  harness.model.selectStatisticsTrain('CR:G1');
  harness.model.selectStatisticsStation('S1');
  harness.model.hoverStatisticsTrain('CR:G1');
  harness.model.hoverStatisticsStation('S1');
  assert.deepEqual(harness.calls, []);
  assert.equal(harness.inputUnifiedSearch.value, 'G1');
  assert.equal(harness.showSearchModal.value, true);
  harness.model.showRouteByInput();
  assert.ok(harness.calls.some(call => call[0] === 'showRouteCalc'));
  harness.calls.length = 0;
  harness.showSearchModal.value = true;
  ready.value = true;
  await harness.model.handleUnifiedSearch();
  assert.ok(harness.calls.some(call => call[0] === 'searchTrainInline'));

  harness.calls.length = 0;
  harness.showSearchModal.value = true;
  harness.model.selectStatisticsTrain('CR:G1');
  assert.deepEqual(harness.calls, [
    ['remember'],
    ['showStatisticsTrain', 'CR:G1'],
    ['closeForInfo'],
  ]);

  harness.calls.length = 0;
  harness.showSearchModal.value = true;
  harness.model.selectStatisticsStation('S1');
  assert.deepEqual(harness.calls, [
    ['remember'],
    ['showStatisticsStation', 'S1'],
    ['closeForInfo'],
  ]);

  harness.calls.length = 0;
  harness.model.hoverStatisticsTrain('CR:G1');
  harness.model.hoverStatisticsStation('S1');
  harness.model.clearStatisticsHover();
  assert.deepEqual(harness.calls, [
    ['hoverStatisticsTrain', 'CR:G1'],
    ['hoverStatisticsStation', 'S1'],
    ['clearStatisticsHover'],
  ]);
});

test('random train and transfer filter toggles synchronize CR tiers with their prefixes', () => {
  const harness = createSearchPanelHarness();
  harness.model.toggleRandomTrainFilterKey('DC');
  assert.equal(harness.randomTrainFliter.value.DC?.active, false);
  for (const key of ['X', 'G', 'T', 'K', 'C', 'S']) {
    assert.equal(harness.randomTrainFliter.value[key]?.active, false);
  }
  harness.model.toggleRandomTrainFilterKey('DC');
  for (const key of ['DC', 'X', 'G', 'T', 'K', 'C', 'S']) {
    assert.equal(harness.randomTrainFliter.value[key]?.active, true);
  }

  harness.model.toggleTransferCalcTrainFilterKey('PS');
  for (const key of ['PS', 'D', 'Z', 'N', 'V', 'Y', 'O']) {
    assert.equal(harness.transferCalcTrainLevel.value[key]?.active, false);
  }
  harness.model.toggleTransferCalcTrainFilterKey('D');
  assert.equal(harness.transferCalcTrainLevel.value.D?.active, true);
  assert.equal(harness.transferCalcTrainLevel.value.PS?.active, true);
  assert.equal(harness.transferCalcTrainLevel.value.Z?.active, false);
});
