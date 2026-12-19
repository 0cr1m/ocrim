<template>
  <div id="container">
    <div
      id="map-container"
      data-map-layout
      :class="{ 'has-info-panel': infoCardsViewModel.hasInfoContent && !infoCardsViewModel.showSearchModal }"
    >
      <div id="map" ref="mapElementRef"></div>
      <!-- Expandable Search Panel -->
      <div
        class="floating-search-container"
        :class="{
          'has-info': infoCardsViewModel.hasInfoContent,
          'is-search-expanded': searchOverlayViewModel.showSearchModal,
        }"
      >
        <SearchOverlayPanel :model="searchOverlayViewModel">
          <template #loading-notice>
            <TrainLoadingNotice :state="trainLoadingState" :retry="retryTrains" />
          </template>
        </SearchOverlayPanel>

        <!-- Info Cards (shown when there is info content) -->
        <div
          v-if="infoCardsViewModel.hasInfoContent && !infoCardsViewModel.showSearchModal"
          class="info-cards-container"
          data-map-occlusion
          ref="panelRef"
          :style="infoCardsViewModel.isMobile ? { height: infoCardsViewModel.panelHeight + 'px' } : {}"
        >
          <InfoCardsPanel :model="infoCardsViewModel" />
        </div>
      </div>

      <LayerControlsPanel ref="layerControlsPanelRef" :model="layerControlsViewModel" />

      <DatePickerDialog
        :visible="showDatePicker"
        :anchor="datePickerAnchor"
        :active-train-date="activeTrainDate"
        :default-train-date="defaultTrainDate"
        :data-fetch-date="trainDataFetchDate"
        :available-train-dates="availableTrainDates"
        :is-switching-color-scheme="isSwitchingColorScheme"
        :close-date-picker="closeDatePicker"
        :select-train-date="selectTrainDate"
      />

      <DataSourcesPanel ref="dataSourcesPanelRef" :synthetic-data="syntheticData" />

      <div class="map-scale-slot" data-map-scale-slot></div>

      <div class="map-bottom-controls-container">
        <MapLegendPanel
          ref="colorLegendPanelRef"
          :visible="showColorLegend"
          :title="colorLegendTitle"
          :entries="colorLegendEntries"
        />
        <div class="map-attribution-slot" data-map-attribution-slot data-map-occlusion></div>
        <div class="train-time-control-slot" data-train-time-control-slot></div>
      </div>
    </div>

    <GlobalLoadingOverlay
      v-if="showGlobalLoadingOverlay"
      ref="loadingOverlayRef"
      :title="globalLoadingTitle"
      :text="globalLoadingText"
      :details="globalLoadingDetails"
      :is-error="globalLoadingIsError"
      :retry-label="globalLoadingRetryLabel"
      :is-update="globalLoadingIsUpdate"
      :action-label="globalLoadingActionLabel"
      :dismiss-label="globalLoadingDismissLabel"
      @retry="retryRuntime"
      @action="handleLoadingUpdateAction"
      @dismiss="dismissUpdatePrompt"
    >
      <template v-if="showInitialLoadingSources" #footer>
        <div>线路数据：OpenStreetMap；底图：CARTO。</div>
        <div>车次数据：China Railway GTFS、RailGo、路路通、交通部TDX平臺（TRA / THSR）。</div>
        <p class="loading-train-estimate">
          <strong class="train-estimate-advisory">列车轨迹和位置按线路与时刻表推算。<br />可能有误，仅供参考，以铁路官方为准。</strong>
        </p>
        <button type="button" class="loading-sources-button" @click="dataSourcesPanelRef?.open()">关于OCRIM</button>
      </template>
    </GlobalLoadingOverlay>
    <TransferArrivalDialog v-if="arrivalTimeState.result" :result="arrivalTimeState.result" @close="dismissArrivalTime" />
  </div>
</template>

<script setup lang="ts">
import { createDefaultRuntimeConfig } from './map/config/runtimeConfig.ts';

import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue';
import GlobalLoadingOverlay from './app/components/GlobalLoadingOverlay.vue';
import TrainLoadingNotice from './app/components/TrainLoadingNotice.vue';
import DataSourcesPanel from './app/components/DataSourcesPanel.vue';
import DatePickerDialog from './features/layer-controls/components/DatePickerDialog.vue';
import LayerControlsPanel from './features/layer-controls/components/LayerControlsPanel.vue';
import MapLegendPanel from './features/layer-controls/components/MapLegendPanel.vue';
import SearchOverlayPanel from './features/search/components/SearchOverlayPanel.vue';
import {
  buildUnifiedSearchSuggestions,
} from './features/search/searchSuggestions.ts';
import { useLayerControlsModel } from './features/layer-controls/useLayerControlsModel.ts';
import { useSearchActions } from './features/search/useSearchActions.ts';
import { useSearchPanelModel } from './features/search/useSearchPanelModel.ts';
import { useTransferActions } from './features/transfer/useTransferActions.ts';
import { useAppRuntimeShell } from './app/composables/useAppRuntimeShell.ts';
import { useAppUiState } from './app/composables/useAppUiState.ts';
import { useAppHistory } from './app/composables/useAppHistory.ts';
import { createSelectionPresentation } from './app/services/selectionPresentation.ts';
import { createInfoPresentation } from './app/services/infoPresentation.ts';
import { refreshInfoPayloadForDate } from './features/info/refreshInfoForDate.ts';
import { useInfoCardsViewModel } from './features/info/useInfoCardsViewModel.ts';
import { useSearchOverlayViewModel } from './features/search/useSearchOverlayViewModel.ts';
import { createAppServices } from './app/services/appServices.ts';
import {
  getTrainServiceFilterGroups,
  isLegacyCrFilterDate,
  reconcileTrainServiceFilterForEra,
} from './presentation/trainService.ts';
import type { FocusHighlightInsets, MapFeatureAction } from './map/ports.ts';
import type { TemporaryRailgoComparison } from './presentation/temporaryRailgoComparison.ts';
import 'ol/ol.css';

// 详情和到达时间图表在用户查询后才展示，首屏只加载地图与搜索所需组件。
const InfoCardsPanel = defineAsyncComponent(() => import('./features/info/components/InfoCardsPanel.vue'));
const TransferArrivalDialog = defineAsyncComponent(() => import('./features/transfer/components/TransferArrivalDialog.vue'));

/**
 * @typedef {import('../core/index.ts').Coord2D} Coord2D
 * @typedef {import('../core/index.ts').WayId} WayId
 * @typedef {import('../core/index.ts').RoutePathItem} RoutePathItem
 * @typedef {import('./presentation/stationTypes.ts').StationTableRow} StationTableRow
 */

const appServices = createAppServices();

interface MapOverlayBoundsExpose {
  getBounds: () => DOMRect | null;
}

const mapElementRef = ref<HTMLElement | null>(null);
const dataSourcesPanelRef = ref<{ open: () => void } | null>(null);
const colorLegendPanelRef = ref<MapOverlayBoundsExpose | null>(null);
const layerControlsPanelRef = ref<MapOverlayBoundsExpose | null>(null);
const {
  config: configService,
  dataLoader: dataLoaderService,
  core: coreService,
  layerState: layerStateService,
  map: mapService,
  trainLayer: trainLayerService,
  location: locationService,
} = appServices;

const COLOR_SCHEME_SCOPES = [
  { suffix: '', label: '全部' },
  { suffix: '_highspeed', label: '高速' },
  { suffix: '_local', label: '普速' },
];
const COLOR_SCHEME_STYLES = [
  { value: 'traincount', label: '车次密度' },
  { value: 'maxspeed', label: '最高速度' },
  { value: 'line', label: '线路名称' },
  { value: 'default', label: '基本信息' },
  { value: 'direct', label: '调试：线路方向' },
];
const COLOR_SCHEME_OPTIONS = COLOR_SCHEME_STYLES.flatMap((style) => (
  COLOR_SCHEME_SCOPES.map((scope) => ({
    value: `${style.value}${scope.suffix}`,
    label: `${style.label}（${scope.label}）`,
    styleKey: style.value,
    styleLabel: style.label,
    scopeLabel: scope.label,
  }))
));
const COLOR_SCHEME_OPTION_MAP = new Map(
  COLOR_SCHEME_OPTIONS.map((option) => [option.value, option])
);

const {
  appShellState,
  searchSession,
  infoSession,
  mapSelection,
} = useAppUiState();
const {
  isMobile,
  quickActionStates,
} = appShellState;
const {
  randomTrainFliter,
  routeCalcLevel,
  inputTransferFromStation,
  inputTransferToStation,
  inputTransferStartTime,
  inputTransferCalcWidth,
  inputTransferTime,
  inputTransferCrossStationSpeedKmh,
  inputTransferCrossStationEnabled,
  inputTransferRouteIdMode,
  transferCalcTrainLevel,
} = searchSession;
const {
  routeDetailLevel,
  trainTableFliter,
} = infoSession;
const {
  mouseAt,
  panelRef,
  panelHeight,
} = mapSelection;

const jsonConfig = ref(createDefaultRuntimeConfig(isMobile.value));
watch(isMobile, (mobile) => {
  jsonConfig.value.lineWidth = createDefaultRuntimeConfig(mobile).lineWidth;
  mapService.get()?.refreshLineStyles();
});

/**
 * 功能：测量右侧快捷按钮与横屏图例的实际占位，供高亮路线自动缩放避让。
 * 副作用：触发浏览器布局读取。
 * @returns {FocusHighlightInsets}
 */
function getHighlightViewportInsets(): FocusHighlightInsets {
  const mapBounds = mapElementRef.value?.getBoundingClientRect();
  if (!mapBounds) return {};

  const overlays = [
    layerControlsPanelRef.value?.getBounds(),
    ...(!isMobile.value ? [colorLegendPanelRef.value?.getBounds()] : []),
  ];
  let right = 0;
  for (const bounds of overlays) {
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;
    const overlapTop = Math.max(mapBounds.top, bounds.top);
    const overlapBottom = Math.min(mapBounds.bottom, bounds.bottom);
    const overlapLeft = Math.max(mapBounds.left, bounds.left);
    const overlapRight = Math.min(mapBounds.right, bounds.right);
    if (overlapBottom > overlapTop && overlapRight > overlapLeft) {
      right = Math.max(right, mapBounds.right - overlapLeft);
    }
  }
  return right > 0 ? { right } : {};
}

const highlightedTrainComparison = shallowRef<{ trainId: string; comparison: TemporaryRailgoComparison } | null>(null);
const selectionPresentation = createSelectionPresentation({
  coreService, mapService,
  onTrainComparison: (trainId, comparison) => {
    highlightedTrainComparison.value = trainId && comparison ? { trainId, comparison } : null;
  },
  getFocusOptions: () => ({
    isMobile: isMobile.value,
    insets: {
      ...getHighlightViewportInsets(),
      ...(isMobile.value ? { bottom: panelHeight.value } : {}),
    },
  }),
});

const {
  info,
  hasInfoContent,
  canGoInfoBack,
  canGoInfoForward,
  rememberSearchPanelBeforeInfoTransition,
  disableSearchModalRestore,
  closeSearchModalForInfoTransition,
  setInfo,
  replaceCurrentInfo,
  setInfoText,
  clearInfo,
  goInfoBack,
  goInfoForward,
  setRouteDetailLevel,
  rehighlightCurrentRoute,
} = useAppHistory({
  search: {
    visible: searchSession.showSearchModal,
    close: searchSession.closeSearchModal,
    captureSnapshot: searchSession.captureSnapshot,
    restoreSnapshot: searchSession.restoreSnapshot,
    areSnapshotsEqual: searchSession.areSnapshotsEqual,
    focusInput: searchSession.focusInput,
  },
  routeDetailLevel,
  ...createInfoPresentation({ coreService, selectionPresentation, trainLayerService }),
});

const searchActions = useSearchActions({
  isTrainsReady: () => trainsReady.value,
  mapService,
  coreService,
  trainLayerService,
  info,
  routeDetailLevel,
  trainTableFliter,
  routeCalcLevel,
  randomTrainFliter,
  selectionPresentation,
  mouseAt,
  setInfo,
  setInfoText,
});
const {
  showWays,
  showStation,
  searchStationInline,
  showRouteCalc,
  showTrain,
  searchTrainInline,
  showRandomTrain,
  trainTableMouseEnterHandler,
  stationHoverMouseEnterHandler,
  trainTableMouseLeaveHandler,
} = searchActions;

const transferActions = useTransferActions({
  coreService,
  selectionPresentation,
  inputTransferFromStation,
  inputTransferToStation,
  inputTransferStartTime,
  inputTransferCalcWidth,
  inputTransferTime,
  inputTransferCrossStationSpeedKmh,
  inputTransferCrossStationEnabled,
  inputTransferRouteIdMode,
  transferCalcTrainLevel,
  setInfo,
  setInfoText,
});
const {
  calcTransfer,
  calcArrivalTime,
  cancelArrivalTime,
  dismissArrivalTime,
  arrivalTimeState,
} = transferActions;

const searchPanelActions = useSearchPanelModel({
  isTrainsReady: () => trainsReady.value,
  getTrainServiceFilterGroups: () => trainServiceFilterGroups.value,
  searchSession,
  disableSearchModalRestore,
  rememberSearchPanelBeforeInfoTransition,
  closeSearchModalForInfoTransition,
  searchTrainInline,
  searchStationInline,
  showRouteCalc,
  showRandomTrain,
  calcTransfer,
  showStatisticsTrain: (trainId) => showTrain(trainId, true),
  showStatisticsStation: (stationId) => showStation([[stationId]]),
  hoverStatisticsTrain: trainTableMouseEnterHandler,
  hoverStatisticsStation: stationHoverMouseEnterHandler,
  clearStatisticsHover: () => {
    trainTableMouseLeaveHandler();
    rehighlightCurrentRoute();
  },
  calcArrivalTime,
  cancelArrivalTime,
});

/** 车次原子替换不会改变 Core 身份；显式订阅就绪状态与版本号以刷新站点摘要、搜索建议与统计。 */
const getSuggestionCore = () => {
  void trainsRevision.value;
  if (!trainsReady.value) {
    const core = coreService.get();
    return core ? { rail: core.rail, trains: null } : null;
  }
  return coreService.get();
};

const unifiedSearchSuggestions = computed(() => buildUnifiedSearchSuggestions({
  core: getSuggestionCore(),
  query: searchSession.inputUnifiedSearch.value,
  limit: 10,
  types: trainsReady.value ? ['train', 'station', 'city'] : ['station', 'city'],
}));
const routeSearchSuggestions = computed(() => buildUnifiedSearchSuggestions({
  core: getSuggestionCore(),
  query: searchSession.inputRoute.value,
  types: ['station'],
  limit: 10,
}));
const transferFromSuggestions = computed(() => buildUnifiedSearchSuggestions({
  core: getSuggestionCore(),
  query: inputTransferFromStation.value,
  types: ['station', 'city'],
  limit: 10,
}));
const transferToSuggestions = computed(() => buildUnifiedSearchSuggestions({
  core: getSuggestionCore(),
  query: inputTransferToStation.value,
  types: ['station', 'city'],
  limit: 10,
}));

/**
 * 功能：按地图适配层提供的普通动作分发点击行为。
 * 副作用：触发查询/高亮等 UI 与地图更新。
 * @param {MapFeatureAction} action
 * @param {import('../core/index.ts').Coord2D | null} [coordinate=null]
 * @returns {boolean} 当前动作是否已经同步刷新地图。
 */
function handleMapAction(
  action: MapFeatureAction,
  coordinate: import('../core/index.ts').Coord2D | null = null
): boolean {
  if (action.kind === 'way') {
    return showWays([action.id], coordinate);
  } else if (action.kind === 'station') {
    showStation([[action.id]]);
  } else if (action.kind === 'train') {
    void showTrain(action.trainId, false);
  }
  return false;
}
const {
  colorLegendEntries: activeColorLegendEntries,
  isRefreshingTrainColorScheme,
  showLayerPicker,
  showDatePicker,
  datePickerAnchor,
  isSwitchingColorScheme,
  activeTrainDate,
  defaultTrainDate,
  trainDataFetchDate,
  availableTrainDates,
  canStepTrainDatePrev,
  canStepTrainDateNext,
  trainsRevision,
  loadingOverlayRef,
  showInitialLoadingSources,
  syntheticData,
  showGlobalLoadingOverlay,
  globalLoadingTitle,
  globalLoadingText,
  globalLoadingIsError,
  globalLoadingRetryLabel,
  globalLoadingIsUpdate,
  globalLoadingDetails,
  globalLoadingActionLabel,
  globalLoadingDismissLabel,
  toggleLayerPicker,
  closeLayerPicker,
  toggleDatePicker,
  closeDatePicker,
  selectColorScheme,
  selectTrainDate,
  stepTrainDate,
  retryRuntime,
  dismissUpdatePrompt,
  handleLoadingUpdateAction,
  trainLoadingState,
  trainsReady,
  retryTrains,
} = useAppRuntimeShell({
  colorSchemeOptionMap: COLOR_SCHEME_OPTION_MAP,
  configService,
  dataLoaderService,
  mapService,
  coreService,
  layerStateService,
  trainLayerService,
  locationService,
  jsonConfig,
  isMobile,
  handleMapAction,
  setInfoText,
  onBeforeTrainDateSwitch: () => {
    cancelArrivalTime();
    dismissArrivalTime();
  },
  onTrainDateSwitched: () => {
    const core = coreService.get();
    if (!core?.trains) return;
    const refreshed = refreshInfoPayloadForDate({
      core,
      current: info.value,
      trainTableFilter: trainTableFliter.value,
      transferFallbackParams: {
        startTimeMinutes: Number(inputTransferStartTime.value) || 0,
        minimumTransferMinutes: Number(inputTransferTime.value) || 15,
        searchWidth: Number(inputTransferCalcWidth.value) || 10,
        crossStationSpeedKmh: Number(inputTransferCrossStationSpeedKmh.value) || 30,
        allowCrossStationTransfers: inputTransferCrossStationEnabled.value,
        routeIdMode: inputTransferRouteIdMode.value,
        trainFilter: transferCalcTrainLevel.value,
      },
    });
    if (refreshed.nextPayload) {
      replaceCurrentInfo(refreshed.nextPayload);
      if (refreshed.pathSelection && !searchSession.showSearchModal.value) {
        selectionPresentation.presentPathSelection(refreshed.pathSelection, { zoom: false });
      }
    }
    const trainLayer = trainLayerService.get();
    if (trainLayer?.isVisible?.() && refreshed.highlightedTrainId !== undefined) {
      if (refreshed.highlightedTrainId) {
        trainLayer.setHighlightedTrain(refreshed.highlightedTrainId);
      } else {
        trainLayer.clearHighlightedTrain();
      }
      trainLayer.refreshCurrentFrame();
    }
  },
});

const statisticsTrains = computed(() => {
  void trainsRevision.value;
  return trainsReady.value ? coreService.get()?.trains ?? null : null;
});
const trainServiceFilterGroups = computed(() => (
  getTrainServiceFilterGroups(statisticsTrains.value?.trainsMap.values(), activeTrainDate.value)
));

watch(activeTrainDate, (nextDate, prevDate) => {
  if (isLegacyCrFilterDate(nextDate) === isLegacyCrFilterDate(prevDate)) return;
  const nextGroups = trainServiceFilterGroups.value;
  reconcileTrainServiceFilterForEra(randomTrainFliter.value, nextDate, nextGroups);
  reconcileTrainServiceFilterForEra(transferCalcTrainLevel.value, nextDate, nextGroups);
  reconcileTrainServiceFilterForEra(trainTableFliter.value, nextDate, nextGroups);
});

const {
  colorLegendEntries,
  currentColorSchemeOption,
  colorLegendTitle,
  isColorLegendEnabled,
  showColorLegend,
  showBridgeAndTunnel,
  showNonPassengerRailwayPoints,
  locationMode,
  locationActionLabel,
  toggleLocateVisibility,
  toggleTrainLayerVisibility,
  toggleColorLegend,
  toggleBridgeAndTunnel,
  toggleNonPassengerRailwayPoints,
} = useLayerControlsModel({
  trainsReady,
  appShellState,
  runtimeShellState: {
    showLayerPicker,
    isSwitchingColorScheme,
  },
  searchSession,
  jsonConfig,
  hasInfoContent,
  locationService,
  trainLayerService,
  mapService,
  setInfoText,
  legendEntries: activeColorLegendEntries,
  colorSchemeOptions: COLOR_SCHEME_OPTIONS,
  colorSchemeOptionMap: COLOR_SCHEME_OPTION_MAP,
});

const searchOverlayViewModel = useSearchOverlayViewModel({
  trainsReady,
  statisticsTrains,
  trainServiceFilterGroups,
  dateState: {
    activeTrainDate,
    defaultTrainDate,
    availableTrainDates,
    showDatePicker,
    datePickerAnchor,
    canStepTrainDatePrev,
    canStepTrainDateNext,
    toggleDatePicker,
    stepTrainDate,
  },
  searchSession,
  unifiedSearchSuggestions,
  routeSearchSuggestions,
  transferFromSuggestions,
  transferToSuggestions,
  actions: searchPanelActions,
  arrivalTimeState,
});

const infoCardsViewModel = useInfoCardsViewModel({
  highlightedTrainComparison,
  dateState: {
    activeTrainDate,
    defaultTrainDate,
    showDatePicker,
    datePickerAnchor,
    canStepTrainDatePrev,
    canStepTrainDateNext,
    toggleDatePicker,
    selectTrainDate,
    stepTrainDate,
  },
  appShellState,
  searchSession,
  infoSession,
  mapSelection,
  historyState: {
    info,
    hasInfoContent,
    canGoInfoBack,
    canGoInfoForward,
    clearInfo,
    goInfoBack,
    goInfoForward,
    setRouteDetailLevel,
    rehighlightCurrentRoute,
  },
  searchActions,
  transferActions,
});

const layerControlsViewModel = computed(() => ({
  trainsReady: trainsReady.value,
  quickActionStates: quickActionStates.value,
  locationMode: locationMode.value,
  locationActionLabel: locationActionLabel.value,
  showLayerPicker: showLayerPicker.value,
  showDatePicker: showDatePicker.value,
  datePickerAnchor: datePickerAnchor.value,
  isSwitchingColorScheme: isSwitchingColorScheme.value,
  isRefreshingTrainColorScheme: isRefreshingTrainColorScheme.value,
  activeTrainDate: activeTrainDate.value,
  defaultTrainDate: defaultTrainDate.value,
  availableTrainDates: availableTrainDates.value,
  canStepTrainDatePrev: canStepTrainDatePrev.value,
  canStepTrainDateNext: canStepTrainDateNext.value,
  currentColorSchemeLabel: currentColorSchemeOption.value.label,
  colorSchemeOptions: COLOR_SCHEME_OPTIONS,
  colorScheme: jsonConfig.value.colorScheme,
  showColorLegend: isColorLegendEnabled.value,
  showBridgeAndTunnel: showBridgeAndTunnel.value,
  showNonPassengerRailwayPoints: showNonPassengerRailwayPoints.value,
  toggleLocateVisibility,
  toggleLayerPicker,
  closeLayerPicker,
  toggleDatePicker,
  stepTrainDate,
  selectColorScheme,
  toggleTrainLayerVisibility,
  toggleColorLegend,
  toggleBridgeAndTunnel,
  toggleNonPassengerRailwayPoints,
}));

// 查询会先缩放地图再更新 Vue 界面；等控件恢复可见后，重新避让其实际边界。
watch([
  info, searchSession.showSearchModal, isMobile, panelHeight, showLayerPicker, showDatePicker, showColorLegend,
  () => quickActionStates.value.train,
], () => mapService.get()?.refreshTextLabels(), { flush: 'post' });

</script>

<style src="./shared/styles/filterButtons.css"></style>
<style src="./app/styles/app.css"></style>
