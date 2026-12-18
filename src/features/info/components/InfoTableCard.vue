<template>
  <div class="info-card">
    <InfoCardHeader
      row-class="station-card-header"
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header station-query-heading">
        <span>{{ formatStationQueryTitle(tableInfo.name) }}</span>
        <span
          v-if="tableInfo.tableMode === 'station' && stationQueryCityLines.length"
          class="station-query-city"
        >{{ stationQueryCityLines.map((item) => normalizeDisplayName(item.cityText)).join(' / ') }}</span>
      </div>
      <template #actions>
        <QueryDatePill
          v-if="activeTrainDate"
          :active-date="activeTrainDate"
          :default-date="defaultTrainDate"
          anchor="search"
          variant="header-control"
          compact
          :show-steppers="false"
          :is-open="isDatePickerOpen"
          @open="toggleDatePicker('search')"
        />
      </template>
    </InfoCardHeader>
    <div
      v-if="visibleStationFilterGroups.length"
      class="station-query-summary"
      style="margin-top: 10px;"
    >
      <div
        v-for="groupEntry in visibleStationFilterGroups"
        :key="`${groupEntry.group.label}-${groupEntry.originalIndex}`"
        class="station-query-summary-chip-row"
      >
        <span
          v-if="tableInfo.tableMode === 'multistation' && groupEntry.cityText"
          class="station-query-filter-city"
        >
          {{ normalizeDisplayName(groupEntry.cityText) }} :
        </span>
        <button
          v-for="option in groupEntry.group.options"
          :key="`${groupEntry.group.label}-${option.id}`"
          class="filter-btn-pill station-query-filter-btn"
          :class="{ active: isStationFilterActive(groupEntry.group, option.id) }"
          @click="toggleStationFilter(groupEntry.originalIndex, option.id)"
        >
          {{ normalizeDisplayName(option.name) }}
        </button>
      </div>
    </div>
    <section class="station-filters" aria-label="筛选列车">
      <div v-if="hasStationTrainTypeFilters" class="station-train-type-filters">
        <div v-if="stationTrainFilterLayout.tierRows.length" class="station-tier-inline-clip">
          <div class="station-tier-inline">
            <div
              v-for="row in stationTrainFilterLayout.tierRows"
              :key="`tier-${row.key}`"
              class="station-tier-group"
              role="group"
              :aria-label="`按${getStationTierLabel(row)}车次筛选列车`"
            >
              <button
                type="button"
                class="filter-btn-pill station-tier-label"
                :class="{ active: isStationTierActive(row) }"
                :aria-pressed="isStationTierActive(row)"
                @click="handleToggleStationTier(row)"
              >{{ getStationTierLabel(row) }}</button>
              <button
                v-for="prefixKey in row.prefixKeys"
                :key="`prefix-${prefixKey}`"
                type="button"
                class="filter-btn-circle"
                :class="{ active: trainTypeFilters.prefix[prefixKey]?.active }"
                :aria-pressed="trainTypeFilters.prefix[prefixKey]?.active"
                :title="trainTypeFilters.prefix[prefixKey]?.label || ''"
                @click="handleToggleStationPrefix(row, prefixKey)"
              >{{ trainTypeFilters.prefix[prefixKey]?.label }}</button>
            </div>
          </div>
        </div>
        <div v-if="stationTrainFilterLayout.extraPrefixKeys.length" class="station-filter-options" role="group" aria-label="按车次前缀筛选列车">
          <button
            v-for="key in stationTrainFilterLayout.extraPrefixKeys"
            :key="`prefix-${key}`"
            type="button"
            class="filter-btn-circle"
            :class="{ active: trainTypeFilters.prefix[key]?.active }"
            :aria-pressed="trainTypeFilters.prefix[key]?.active"
            :title="trainTypeFilters.prefix[key]?.label || ''"
            @click="trainTypeFilters.prefix[key]!.active = !trainTypeFilters.prefix[key]!.active"
          >{{ trainTypeFilters.prefix[key]?.label }}</button>
        </div>
        <div v-if="stationTrainFilterLayout.otherLevelKeys.length" class="station-filter-options" role="group" aria-label="按列车类型筛选列车">
          <button
            v-for="key in stationTrainFilterLayout.otherLevelKeys"
            :key="`level-${key}`"
            type="button"
            class="filter-btn-pill"
            :class="{ active: trainTypeFilters.level[key]?.active }"
            :aria-pressed="trainTypeFilters.level[key]?.active"
            @click="trainTypeFilters.level[key]!.active = !trainTypeFilters.level[key]!.active"
          >{{ getStationLevelLabel(key) }}</button>
        </div>
      </div>
      <template v-if="tableInfo.tableMode === 'station' && tableInfo.stationDirectionFilters?.length">
        <div
          v-for="group in getDirectionFilterGroups()"
          :key="group.key"
          class="station-filter-row"
        >
          <span v-if="group.key !== 'combined'" class="station-direction-label">{{ group.label }}</span>
          <div class="station-filter-options" role="group" :aria-label="`按${group.label}筛选列车`">
            <button
              v-for="option in group.options"
              :key="option.key"
              type="button"
              class="filter-btn-pill station-direction-option"
              :class="{ active: option.active && option.count > 0 }"
              :disabled="option.count === 0"
              :aria-pressed="option.active && option.count > 0"
              :aria-label="`${group.label}${getDirectionLabel(option.key)}，${option.count} 趟`"
              :title="`${group.label}${getDirectionLabel(option.key)}：${option.count} 趟`"
              @click="emit('toggle-station-direction-filter', option.key, group.key)"
            >
              <span>{{ option.key === 'reversing' ? '↻' : option.label }}</span><span class="station-direction-count">{{ option.count }}</span>
            </button>
          </div>
          <button
            v-if="group.key !== 'departure'"
            type="button"
            class="station-direction-mode-button"
            :class="{ active: tableInfo.separateStationDirections }"
            :aria-pressed="Boolean(tableInfo.separateStationDirections)"
            aria-label="区分进出站方向"
            :title="tableInfo.separateStationDirections ? '合并运行方向；当前第一行进站，第二行出站' : '区分进出站方向'"
            @click="emit('toggle-station-direction-mode')"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6h13m-3-3 3 3-3 3M17 14H4m3-3-3 3 3 3" /></svg>
          </button>
        </div>
      </template>
    </section>
    <div class="station-results-toolbar">
      <div class="station-results-summary">
        <span class="station-train-count" role="status" aria-live="polite">{{ sortedTrainRows.length }} 趟列车</span>
        <button
          v-if="tableInfo.tableMode === 'station'"
          type="button"
          class="station-arrival-range-button"
          :disabled="trainArrivalRangeCount === 0"
          :title="trainArrivalRangeCount > 0 ? `柔化显示可达线路，并高亮 ${trainArrivalRangeCount} 个可直达车站` : '当前筛选下没有后续停站'"
          @click="showTrainArrivalRange"
        >到达范围</button>
      </div>
      <div class="sort-options" role="group" aria-label="列车排序">
        <button type="button" class="sort-chip" :class="{ active: tableInfo.sortBy === 'arrive' }" :aria-pressed="tableInfo.sortBy === 'arrive'" @click="toggleSort('arrive')">
          到达 <span v-if="tableInfo.sortBy === 'arrive'">{{ tableInfo.sortDir === 'asc' ? '↓' : '↑' }}</span>
        </button>
        <button type="button" class="sort-chip" :class="{ active: tableInfo.sortBy === 'leave' }" :aria-pressed="tableInfo.sortBy === 'leave'" @click="toggleSort('leave')">
          出发 <span v-if="tableInfo.sortBy === 'leave'">{{ tableInfo.sortDir === 'asc' ? '↓' : '↑' }}</span>
        </button>
        <button
          v-if="tableInfo.tableMode === 'multistation'"
          type="button"
          class="sort-chip"
          :class="{ active: tableInfo.sortBy === 'duration' }"
          :aria-pressed="tableInfo.sortBy === 'duration'"
          :aria-label="tableInfo.sortBy === 'duration' ? `按耗时排序，${tableInfo.sortDir === 'asc' ? '从短到长' : '从长到短'}` : '按耗时排序'"
          @click="toggleSort('duration')"
        >
          耗时 <span v-if="tableInfo.sortBy === 'duration'" aria-hidden="true">{{ tableInfo.sortDir === 'asc' ? '↓' : '↑' }}</span>
        </button>
      </div>
    </div>
    <div class="card-list" style="margin-top: 10px;">
      <div
        v-if="sortedTrainRows.length === 0 && Object.keys(tableInfo.trainTable || {}).length === 0"
        class="station-empty-for-date"
      >
        {{ activeTrainDate ? `当日（${activeTrainDate}）暂无符合条件的经停列车` : '当前暂无经停列车' }}
      </div>
      <div v-for="train in visibleTrainRows" :key="train.rowKey || train.trainId" class="train-card"
        :class="{ highlight: mouseAt === train.trainId }"
        :data-train-id="train.trainId"
        @mouseenter="trainTableMouseEnterHandler(train.trainId)"
        @mouseleave="trainTableMouseLeaveHandler()">
        <div
          v-if="tableInfo.tableMode === 'station'"
          class="showstation-card showstation-card-single"
        >
          <div class="showstation-card-main">
            <div class="showstation-card-copy">
              <div class="showstation-card-code">
                <a href="#" @click.prevent="showTrain(train.trainId, true)"><TrainNameText :name="train.trainName" /></a>
                <div
                  v-if="getStationTrainModelLabel(train)"
                  class="showstation-card-code-meta"
                >
                  <span
                    class="showstation-card-model-inline"
                    :title="getStationTrainModelLabel(train)"
                  >
                    {{ getStationTrainModelLabel(train) }}
                  </span>
                </div>
              </div>
              <div class="showstation-card-route">
                <span class="showstation-card-place">{{ normalizeDisplayName(train.from) }}</span>
                <span class="showstation-card-arrow">→</span>
                <span class="showstation-card-place">{{ normalizeDisplayName(train.to) }}</span>
                <span
                  v-if="shouldShowStationMeta(tableInfo, train)"
                  class="showstation-card-station-inline"
                >
                  · {{ normalizeDisplayName(train.at) }}
                </span>
              </div>
            </div>
            <div class="showstation-card-times">
              <template v-if="isOriginOnlyStationRow(train)">
                <div class="showstation-card-time-line is-secondary is-status-only">
                  <span class="showstation-card-status-text">始发</span>
                </div>
                <div
                  class="showstation-card-time-line"
                  :class="{ 'is-primary': tableInfo.sortBy === 'leave', 'is-secondary': tableInfo.sortBy !== 'leave' }"
                >
                  <span class="showstation-card-time-value">{{ formatTime(train.leave) }}</span>
                  <span class="showstation-card-time-suffix">开</span>
                </div>
              </template>
              <template v-else-if="isTerminalOnlyStationRow(train)">
                <div
                  class="showstation-card-time-line"
                  :class="{ 'is-primary': tableInfo.sortBy === 'arrive', 'is-secondary': tableInfo.sortBy !== 'arrive' }"
                >
                  <span class="showstation-card-time-value">{{ formatTime(train.arrive) }}</span>
                  <span class="showstation-card-time-suffix">到</span>
                </div>
                <div class="showstation-card-time-line is-secondary is-status-only">
                  <span class="showstation-card-status-text">终到</span>
                </div>
              </template>
              <template v-else>
                <div
                  class="showstation-card-time-line"
                  :class="{ 'is-primary': tableInfo.sortBy === 'arrive', 'is-secondary': tableInfo.sortBy !== 'arrive' }"
                >
                  <span class="showstation-card-time-value">{{ formatTime(train.arrive) }}</span>
                  <span class="showstation-card-time-suffix">到</span>
                </div>
                <div
                  class="showstation-card-time-line"
                  :class="{ 'is-primary': tableInfo.sortBy === 'leave', 'is-secondary': tableInfo.sortBy !== 'leave' }"
                >
                  <span class="showstation-card-time-value">{{ formatTime(train.leave) }}</span>
                  <span class="showstation-card-time-suffix">开</span>
                </div>
              </template>
            </div>
          </div>
        </div>
        <div
          v-else
          class="showstation-card showstation-card-multi"
          :title="`全程：${getTrainOrigin(train)} → ${getTrainDestination(train)}`"
        >
          <div class="showstation-side showstation-side-depart">
            <div class="showstation-side-time">
              <span class="showstation-side-time-main">{{ formatTime(train.leave) }}</span>
            </div>
            <div class="showstation-side-summary">
              <span class="showstation-side-station" :title="normalizeDisplayName(train.from)">{{ normalizeDisplayName(train.from) }}</span>
            </div>
          </div>
          <div class="showstation-center">
            <div class="showstation-center-badge">
              <a href="#" :title="train.trainName" @click.prevent="showTrain(train.trainId, true)"><TrainNameText :name="train.trainName" /></a>
            </div>
            <div class="showstation-center-duration-row">
              <span class="showstation-center-duration">{{ formatSegmentDuration(train.leave, train.arrive) }}</span>
            </div>
          </div>
          <div class="showstation-side showstation-side-arrive">
            <div class="showstation-side-time">
              <span class="showstation-side-time-main">{{ formatTime(train.arrive) }}</span>
              <sup
                v-if="getRelativeDayOffset(train.leave, train.arrive) > 0"
                class="showstation-side-day"
              >+{{ getRelativeDayOffset(train.leave, train.arrive) }}</sup>
            </div>
            <div class="showstation-side-summary">
              <span class="showstation-side-station" :title="normalizeDisplayName(train.to)">{{ normalizeDisplayName(train.to) }}</span>
            </div>
          </div>
          <div class="showstation-service-summary">
            <span class="showstation-side-terminal showstation-service-origin" :title="`始发站：${getTrainOrigin(train)}`">
              <span class="showstation-terminal-badge">始</span>
              <span class="showstation-side-terminal-text">{{ getTrainOrigin(train) }}</span>
            </span>
            <span v-if="getStationTrainModelLabel(train)" class="showstation-center-model" :title="getStationTrainModelLabel(train)">
              {{ getStationTrainModelLabel(train) }}
            </span>
            <span class="showstation-side-terminal showstation-service-destination" :title="`终到站：${getTrainDestination(train)}`">
              <span class="showstation-terminal-badge">终</span>
              <span class="showstation-side-terminal-text">{{ getTrainDestination(train) }}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
    <div
      v-if="sortedTrainRows.length > INITIAL_VISIBLE_ROW_COUNT"
      ref="loadMoreTriggerRef"
      class="result-window-footer"
    >
      <span class="result-window-status" role="status" aria-live="polite">
        已显示 {{ visibleTrainRows.length }} / {{ sortedTrainRows.length }} 条
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { formatTime } from '../../../shared/formatters.ts';
import {
  formatSegmentDuration,
  formatStationQueryTitle,
  getRelativeDayOffset,
  getStationQueryCityLines,
  getStationTrainModelLabel,
  getTrainDestination,
  getTrainOrigin,
  getVisibleStationFilterGroups,
  isOriginOnlyStationRow,
  isStationFilterActive,
  isTerminalOnlyStationRow,
  normalizeDisplayName,
  shouldShowStationMeta,
} from './infoCardViewHelpers.ts';
import InfoCardHeader from './InfoCardHeader.vue';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import TrainNameText from './TrainNameText.vue';
import {
  getNextVisibleRowCount,
  INITIAL_VISIBLE_ROW_COUNT,
} from './progressiveRows.ts';
import type {
  InfoTablePayload,
} from '../../../presentation/infoTypes.ts';
import {
  buildStationTrainFilterLayout,
  getTrainServiceOptionLabel,
  isStationTrainFilterTierActive,
  toggleStationTrainFilterPrefix,
  toggleStationTrainFilterTier,
  type StationTrainFilterTierRow,
} from '../../../presentation/trainService.ts';
import type { TrainFilterMap } from '../../../../core/index.ts';
import type {
  StationDirectionFilterGroup, StationDirectionFilterKey, StationDirectionFilterOption, StationTableRow, StationTableSortField,
} from '../../../presentation/stationTypes.ts';

interface InfoTableCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  tableInfo: InfoTablePayload;
  toggleStationFilter: (_groupIndex: number, _stationName: string) => void;
  trainTypeFilters: { prefix: TrainFilterMap; level: TrainFilterMap };
  toggleSort: (_field: StationTableSortField) => void;
  sortedTrainRows: StationTableRow[];
  mouseAt?: string | null;
  trainTableMouseEnterHandler: (_trainId: string) => void;
  trainTableMouseLeaveHandler: () => void;
  showTrain: (_trainReference: string, _zoom: boolean) => void | Promise<void>;
  trainArrivalRangeCount: number;
  showTrainArrivalRange: () => void;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
}

const props = withDefaults(defineProps<InfoTableCardProps>(), {
  mouseAt: null,
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  canStepTrainDatePrev: false,
  canStepTrainDateNext: false,
  toggleDatePicker: () => undefined,
  stepTrainDate: () => undefined,
});
const emit = defineEmits<{
  (_event: 'toggle-station-direction-filter', _directionKey: StationDirectionFilterKey, _group: StationDirectionFilterGroup): void;
  (_event: 'toggle-station-direction-mode'): void;
}>();

// 详情载荷由 shallowRef + triggerRef 更新，每次渲染读取当前模式与筛选项。
const getDirectionFilterGroups = (): Array<{
  key: StationDirectionFilterGroup;
  label: string;
  options: StationDirectionFilterOption[];
}> => props.tableInfo.separateStationDirections ? [
  { key: 'arrival', label: '进站方向', options: props.tableInfo.stationArrivalDirectionFilters || [] },
  { key: 'departure', label: '出站方向', options: props.tableInfo.stationDepartureDirectionFilters || [] },
] : [
  { key: 'combined', label: '运行方向', options: props.tableInfo.stationDirectionFilters || [] },
];

const directionLabels: Record<StationDirectionFilterKey, string> = {
  north: '向北', 'north-east': '向东北', east: '向东', 'south-east': '向东南',
  south: '向南', 'south-west': '向西南', west: '向西', 'north-west': '向西北',
  reversing: '换向', unknown: '未知', origin: '始发', terminal: '终到',
};
const getDirectionLabel = (key: StationDirectionFilterKey): string => directionLabels[key];

const stationQueryCityLines = computed(() => getStationQueryCityLines(props.tableInfo));
const stationTrainFilterLayout = computed(() => (
  buildStationTrainFilterLayout(props.trainTypeFilters, props.activeTrainDate)
));
const hasStationTrainTypeFilters = computed(() => (
  stationTrainFilterLayout.value.tierRows.length > 0
  || stationTrainFilterLayout.value.extraPrefixKeys.length > 0
  || stationTrainFilterLayout.value.otherLevelKeys.length > 0
));
const getStationTierLabel = (row: StationTrainFilterTierRow): string => (
  getTrainServiceOptionLabel(row.levelKey ?? row.key, props.activeTrainDate, props.trainTypeFilters.level)
);
const getStationLevelLabel = (key: string): string => (
  getTrainServiceOptionLabel(key, props.activeTrainDate, props.trainTypeFilters.level)
);
const isStationTierActive = (row: StationTrainFilterTierRow): boolean => (
  isStationTrainFilterTierActive(props.trainTypeFilters, row)
);
const handleToggleStationTier = (row: StationTrainFilterTierRow): void => {
  toggleStationTrainFilterTier(props.trainTypeFilters, row);
};
const handleToggleStationPrefix = (row: StationTrainFilterTierRow, prefixKey: string): void => {
  toggleStationTrainFilterPrefix(props.trainTypeFilters, row, prefixKey);
};
const visibleStationFilterGroups = computed(() => (
  getVisibleStationFilterGroups(props.tableInfo, stationQueryCityLines.value)
));
const visibleRowCount = ref(INITIAL_VISIBLE_ROW_COUNT);
const loadMoreTriggerRef = ref<HTMLElement | null>(null);
const visibleTrainRows = computed(() => props.sortedTrainRows.slice(0, visibleRowCount.value));
const hasMoreRows = computed(() => visibleTrainRows.value.length < props.sortedTrainRows.length);
let loadMoreObserver: IntersectionObserver | null = null;

watch(() => props.sortedTrainRows, () => {
  visibleRowCount.value = INITIAL_VISIBLE_ROW_COUNT;
});

/**
 * 功能：将结果列表的可见窗口推进一个批次。
 * 副作用：更新当前组件内的可见条数。
 * @returns {void}
 */
const showMoreRows = (): void => {
  if (!hasMoreRows.value) return;
  visibleRowCount.value = getNextVisibleRowCount(
    props.sortedTrainRows.length,
    visibleRowCount.value,
  );
};

/**
 * 功能：当结果列表底部进入可视区域时自动推进一个渲染批次。
 * 副作用：可能更新当前组件内的可见条数。
 * @param {IntersectionObserverEntry[]} entries
 * @returns {void}
 */
const handleLoadMoreIntersection = (entries: IntersectionObserverEntry[]): void => {
  if (!entries.some((entry) => entry.isIntersecting)) return;
  showMoreRows();
};

/**
 * 功能：切换自动加载观察目标，确保结果变化后继续监听新的底部节点。
 * 副作用：更新 IntersectionObserver 的观察对象。
 * @param {HTMLElement | null} currentElement
 * @param {HTMLElement | null} previousElement
 * @returns {void}
 */
const updateLoadMoreObservation = (
  currentElement: HTMLElement | null,
  previousElement: HTMLElement | null,
): void => {
  if (!loadMoreObserver) return;
  if (previousElement) loadMoreObserver.unobserve(previousElement);
  if (currentElement) loadMoreObserver.observe(currentElement);
};

watch(loadMoreTriggerRef, updateLoadMoreObservation);

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return;
  loadMoreObserver = new IntersectionObserver(handleLoadMoreIntersection, {
    threshold: 0.01,
  });
  if (loadMoreTriggerRef.value) loadMoreObserver.observe(loadMoreTriggerRef.value);
});

onBeforeUnmount(() => {
  loadMoreObserver?.disconnect();
  loadMoreObserver = null;
});

</script>
