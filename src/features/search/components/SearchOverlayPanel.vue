<template>
  <!-- Collapsed State (shown when search is not expanded) -->
  <template v-if="!model.showSearchModal">
    <div class="search-collapsed-group" data-map-occlusion>
      <div class="search-input-stack">
        <button
          class="search-input-trigger"
          type="button"
          aria-label="打开搜索面板"
          @click="openUnifiedSearchPanel"
        >
          <svg viewBox="0 0 24 24" class="search-icon"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
          <span class="search-placeholder-text">
            搜索车次或车站...
          </span>
        </button>
        <slot name="loading-notice" />
      </div>
      <button
        class="random-btn-circle"
        type="button"
        aria-label="随机车次"
        title="随机车次"
        :disabled="!model.trainsReady"
        @click.stop="model.showRandomTrain()"
      >
        <svg viewBox="0 0 24 24" class="random-icon"><path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
      </button>
    </div>
  </template>

  <!-- Expanded State (search form) -->
  <div v-else class="search-expanded-panel">
    <!-- Sidebar -->
    <div class="search-sidebar">
      <button class="sidebar-btn" :class="{ active: isSearchPage }" @click="activateUnifiedSearchTab" title="搜索">
        <svg viewBox="0 0 24 24" class="sidebar-icon"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
      </button>
      <button class="sidebar-btn" :class="{ active: model.searchTab === 'train' }" @click="model.setSearchTab('train')" title="随机车次">
        <svg viewBox="0 0 24 24" class="sidebar-icon"><path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
      </button>
      <button class="sidebar-btn" :class="{ active: model.searchTab === 'route' }" @click="model.setSearchTab('route')" title="路径计算">
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-train-track-icon lucide-train-track"><path d="M2 17 17 2"/><path d="m2 14 8 8"/><path d="m5 11 8 8"/><path d="m8 8 8 8"/><path d="m11 5 8 8"/><path d="m14 2 8 8"/><path d="M7 22 22 7"/></svg>
      </button>
      <button class="sidebar-btn" :class="{ active: model.searchTab === 'transfer' }" @click="model.setSearchTab('transfer')" title="公铁中转">
         <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-route-icon lucide-route"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>
      </button>
      <button
        class="sidebar-btn"
        :class="{ active: model.searchTab === 'statistics' }"
        :disabled="!model.trainsReady"
        @click="model.setSearchTab('statistics')"
        title="列车统计"
        aria-label="列车统计"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chart-column-icon lucide-chart-column"><path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>
      </button>
    </div>

    <!-- Content Area -->
    <div ref="searchContentRef" class="search-content">
      <div v-if="isSearchPage" class="search-page">
        <div class="search-modal-header">
          <h2 class="panel-title">搜索</h2>
          <div class="search-modal-header-actions">
            <QueryDatePill
              v-if="showCollapsedDateTrigger"
              :active-date="model.activeTrainDate"
              :default-date="model.defaultTrainDate"
              anchor="search"
              :is-open="isSearchDatePickerOpen"
              :can-step-prev="model.canStepTrainDatePrev"
              :can-step-next="model.canStepTrainDateNext"
              @open="model.toggleDatePicker('search')"
              @step="model.stepTrainDate"
            />
            <button
              class="close-modal-btn"
              @click="model.closeSearchModal"
              aria-label="关闭搜索面板"
            >
              <svg viewBox="0 0 24 24" class="sidebar-icon"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
            </button>
          </div>
        </div>

        <div class="search-input-stack">
          <SearchInput
            id="unified-search"
            :value="model.inputUnifiedSearch"
            :suggestions="model.unifiedSearchSuggestions"
            :error="model.unifiedSearchError"
            label="输入车次号或车站名，可添加多个车站"
            placeholder="输入车次号或车站名"
            action-label="搜索"
            :submit-disabled="!model.trainsReady"
            @update:value="model.setInputUnifiedSearch"
            @bind-input="bindUnifiedSearchInput"
            @submit="model.handleUnifiedSearch"
            @close="model.closeSearchModal"
          />
          <p
            v-if="model.trainsReady && !model.inputUnifiedSearch.trim() && !model.unifiedSearchError"
            class="search-usage-hint"
          >
            输入车次查经停与线路，输入车站或城市查全部车次；添加多个站可查顺序直达。
          </p>
          <slot name="loading-notice" />
        </div>
      </div>
      <TrainSearchTab
        v-else-if="model.searchTab === 'train'"
        :close-search-modal="model.closeSearchModal"
        :show-random-train="model.showRandomTrain"
        :trains-ready="model.trainsReady"
        :train-service-filter-groups="model.trainServiceFilterGroups"
        :random-train-fliter="model.randomTrainFliter"
        :toggle-random-train-filter-key="model.toggleRandomTrainFilterKey"
        :filter-date="model.activeTrainDate"
        :active-train-date="showCollapsedDateTrigger ? model.activeTrainDate : null"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="isSearchDatePickerOpen"
        :can-step-train-date-prev="model.canStepTrainDatePrev"
        :can-step-train-date-next="model.canStepTrainDateNext"
        :toggle-date-picker="model.toggleDatePicker"
        :step-train-date="model.stepTrainDate"
      />
      <RouteSearchTab
        v-else-if="model.searchTab === 'route'"
        :close-search-modal="model.closeSearchModal"
        :input-route="model.inputRoute"
        :suggestions="model.routeSearchSuggestions"
        :set-input-route="model.setInputRoute"
        :show-route-by-input="model.showRouteByInput"
        :route-calc-level="model.routeCalcLevel"
        :set-route-calc-level="model.setRouteCalcLevel"
      />
      <TransferSearchTab
        v-else-if="model.searchTab === 'transfer'"
        :close-search-modal="model.closeSearchModal"
        :input-transfer-from-station="model.inputTransferFromStation"
        :from-suggestions="model.transferFromSuggestions"
        :to-suggestions="model.transferToSuggestions"
        :set-input-transfer-from-station="model.setInputTransferFromStation"
        :input-transfer-to-station="model.inputTransferToStation"
        :set-input-transfer-to-station="model.setInputTransferToStation"
        :input-transfer-start-time="model.inputTransferStartTime"
        :set-input-transfer-start-time="model.setInputTransferStartTime"
        :transfer-calc-train-level="model.transferCalcTrainLevel"
        :train-service-filter-groups="model.trainServiceFilterGroups"
        :toggle-transfer-calc-train-filter-key="model.toggleTransferCalcTrainFilterKey"
        :input-transfer-calc-width="model.inputTransferCalcWidth"
        :set-input-transfer-calc-width="model.setInputTransferCalcWidth"
        :input-transfer-time="model.inputTransferTime"
        :set-input-transfer-time="model.setInputTransferTime"
        :input-transfer-cross-station-speed-kmh="model.inputTransferCrossStationSpeedKmh"
        :input-transfer-cross-station-enabled="model.inputTransferCrossStationEnabled"
        :set-input-transfer-cross-station-enabled="model.setInputTransferCrossStationEnabled"
        :set-input-transfer-cross-station-speed-kmh="model.setInputTransferCrossStationSpeedKmh"
        :input-transfer-route-id-mode="model.inputTransferRouteIdMode"
        :set-input-transfer-route-id-mode="model.setInputTransferRouteIdMode"
        :calc-transfer-and-close="model.calcTransferAndClose"
        :calc-arrival-time="model.calcArrivalTime"
        :cancel-arrival-time="model.cancelArrivalTime"
        :arrival-time-busy="model.arrivalTimeBusy"
        :arrival-time-progress="model.arrivalTimeProgress"
        :arrival-time-error="model.arrivalTimeError"
        :trains-ready="model.trainsReady"
        :filter-date="model.activeTrainDate"
        :active-train-date="showCollapsedDateTrigger ? model.activeTrainDate : null"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="isSearchDatePickerOpen"
        :can-step-train-date-prev="model.canStepTrainDatePrev"
        :can-step-train-date-next="model.canStepTrainDateNext"
        :toggle-date-picker="model.toggleDatePicker"
        :step-train-date="model.stepTrainDate"
      />
      <TrainStatisticsTab
        v-else-if="model.searchTab === 'statistics'"
        :trains="model.statisticsTrains"
        :close-search-modal="model.closeSearchModal"
        :active-train-date="showCollapsedDateTrigger ? model.activeTrainDate : null"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="isSearchDatePickerOpen"
        :can-step-train-date-prev="model.canStepTrainDatePrev"
        :can-step-train-date-next="model.canStepTrainDateNext"
        :toggle-date-picker="model.toggleDatePicker"
        :step-train-date="model.stepTrainDate"
        @hover-train="model.hoverStatisticsTrain"
        @hover-station="model.hoverStatisticsStation"
        @hover-leave="model.clearStatisticsHover"
        @select-train="model.selectStatisticsTrain"
        @select-station="model.selectStatisticsStation"
      />
      <slot v-if="!isSearchPage" name="loading-notice" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import SearchInput from './SearchInput.vue';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import RouteSearchTab from './RouteSearchTab.vue';
import TrainSearchTab from './TrainSearchTab.vue';
import TrainStatisticsTab from './TrainStatisticsTab.vue';
import TransferSearchTab from './TransferSearchTab.vue';
import type { SearchOverlayViewModel } from '../useSearchOverlayViewModel.ts';

const props = defineProps<{ model: SearchOverlayViewModel }>();
const isSearchPage = computed(() => props.model.searchTab === 'search');
const unifiedSearchInputRef = ref<HTMLInputElement | null>(null);
const searchContentRef = ref<HTMLElement | null>(null);
const showCollapsedDateTrigger = computed(() => (
  props.model.trainsReady
  && Boolean(props.model.activeTrainDate)
  && props.model.availableTrainDates.length > 0
));
const isSearchDatePickerOpen = computed(() => (
  props.model.showDatePicker && props.model.datePickerAnchor === 'search'
));

watch(() => props.model.searchTab, () => {
  if (searchContentRef.value) searchContentRef.value.scrollTop = 0;
});

/** 功能：保存统一搜索输入框供页签切换聚焦。副作用：同步会话的 DOM 引用。 */
const bindUnifiedSearchInput = (input: HTMLInputElement | null) => {
  unifiedSearchInputRef.value = input;
  props.model.bindUnifiedSearchInputRef(input);
};

/** 功能：切回统一搜索页并聚焦。副作用：更新搜索页签和输入框焦点。 */
const activateUnifiedSearchTab = async () => {
  props.model.setSearchTab('search');
  await nextTick();
  unifiedSearchInputRef.value?.focus();
};

/** 功能：展开统一搜索并聚焦。副作用：打开搜索面板。 */
const openUnifiedSearchPanel = async () => {
  await props.model.openSearchModal('search');
};
</script>

<style scoped src="../styles/searchOverlay.css"></style>
