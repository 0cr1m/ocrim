<template>
  <div>
    <div class="search-modal-header">
      <h2 class="panel-title">中转计算</h2>
      <div class="search-modal-header-actions">
        <QueryDatePill
          v-if="activeTrainDate"
          :active-date="activeTrainDate"
          :default-date="defaultTrainDate"
          anchor="search"
          :is-open="isDatePickerOpen"
          :can-step-prev="canStepTrainDatePrev"
          :can-step-next="canStepTrainDateNext"
          @open="toggleDatePicker('search')"
          @step="stepTrainDate"
        />
        <button
          class="close-modal-btn"
          @click="closeSearchModal"
          aria-label="关闭搜索面板"
        >
          <svg viewBox="0 0 24 24" class="sidebar-icon"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
      </div>
    </div>

    <div class="transfer-form">
      <div class="transfer-input-group">
        <div class="station-input-wrapper">
          <SearchInput
            id="transfer-from-search"
            :value="inputTransferFromStation"
            :suggestions="fromSuggestions"
            :multiple="false"
            placeholder="起点"
            label="起点"
            @update:value="setInputTransferFromStation"
            @close="closeSearchModal"
          />
        </div>
        <button type="button" class="station-arrow" title="交换起点和终点" aria-label="交换起点和终点" @click="swapStations">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>
        </button>
        <div class="station-input-wrapper">
          <SearchInput
            id="transfer-to-search"
            :value="inputTransferToStation"
            :suggestions="toSuggestions"
            :multiple="false"
            placeholder="终点"
            label="终点"
            @update:value="setInputTransferToStation"
            @close="closeSearchModal"
          />
        </div>
      </div>

      <div class="form-item">
        <span class="form-label">列车类型</span>
        <div class="filter-row-letters">
          <div
            v-for="group in trainServiceFilterGroups"
            :key="group.networkKey"
            class="filter-group"
          >
            <button class="filter-btn-pill group-label"
              :class="{ active: isTrainFilterActive(transferCalcTrainLevel, group.networkKey) }"
              @click="toggleTransferCalcTrainFilterKey(group.networkKey)">{{ getTrainFilterLabel(transferCalcTrainLevel, group.networkKey) }}</button>
            <div v-if="group.rows.length" class="filter-subgroup">
              <div v-for="(row, rowIndex) in group.rows" :key="rowIndex" class="subgroup-row">
                <button
                  v-for="key in row.keys"
                  :key="key"
                  :class="[
                    row.variant === 'circle' ? 'filter-btn-circle' : 'filter-btn-pill',
                    { active: isTrainFilterActive(transferCalcTrainLevel, key) },
                  ]"
                  :title="getTrainFilterLabel(transferCalcTrainLevel, key)"
                  @click="toggleTransferCalcTrainFilterKey(key)"
                >{{ getTrainFilterLabel(transferCalcTrainLevel, key) }}</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="params-grid transfer-constraints-grid">
        <div class="form-item">
          <label for="transfer-time" class="form-label">中转时间（分钟）</label>
          <input
            id="transfer-time"
            :value="inputTransferTime"
            type="number"
            class="param-input"
            @input="handleInputTransferTime"
          />
        </div>
        <div class="form-item">
          <label id="transfer-cross-station-label" for="transfer-cross-station-enabled" class="form-label">出站中转</label>
          <label class="param-input transfer-cross-station-toggle">
            <span aria-hidden="true">{{ inputTransferCrossStationEnabled ? '开启' : '关闭' }}</span>
            <input
              id="transfer-cross-station-enabled"
              type="checkbox"
              role="switch"
              :checked="inputTransferCrossStationEnabled"
              aria-labelledby="transfer-cross-station-label"
              @change="handleInputTransferCrossStationEnabled"
            />
          </label>
        </div>
        <div class="form-item transfer-cross-station-speed" :class="{ 'is-disabled': !inputTransferCrossStationEnabled }">
          <label for="transfer-cross-station-speed" class="form-label">速度（km/h）</label>
          <input
            id="transfer-cross-station-speed"
            :value="inputTransferCrossStationSpeedKmh"
            :disabled="!inputTransferCrossStationEnabled"
            type="number"
            min="1"
            max="300"
            step="1"
            class="param-input"
            @input="handleInputTransferCrossStationSpeedKmh"
          />
        </div>
        <div class="form-item transfer-arrival-action">
          <button type="button" class="arrival-time-trigger" :disabled="!trainsReady || arrivalTimeBusy" @click="calcArrivalTime">计算到达时间</button>
        </div>
      </div>

      <div class="form-item">
        <div class="route-tabs-container transfer-route-id-tabs">
          <span id="transfer-route-id-label" class="route-tabs-label">路线去重</span>
          <div
            class="route-mode-tabs"
            role="group"
            aria-labelledby="transfer-route-id-label"
          >
            <button
              v-for="option in routeIdModeOptions"
              :key="option.value"
              type="button"
              class="route-tab-btn"
              :class="{ active: inputTransferRouteIdMode === option.value }"
              :aria-pressed="inputTransferRouteIdMode === option.value"
              @click="setInputTransferRouteIdMode(option.value)"
            >{{ option.label }}</button>
          </div>
        </div>
      </div>

      <div class="form-item">
        <div class="form-label-row">
          <label for="transfer-start-time" class="form-label">出发时间</label>
          <span id="transfer-start-time-value" class="form-value">{{ formatTime(Number(inputTransferStartTime)) }}</span>
        </div>
        <input id="transfer-start-time" :value="inputTransferStartTime" type="range" min="0" max="1439" step="1"
          class="modern-range" aria-describedby="transfer-start-time-value" @input="handleInputTransferStartTime" />
      </div>

      <div class="params-grid transfer-search-actions">
        <div class="form-item">
          <label for="transfer-calc-width" class="form-label">搜索方案数</label>
          <input id="transfer-calc-width" :value="inputTransferCalcWidth" type="number" min="1" max="100"
            class="param-input" @input="handleInputTransferCalcWidth" />
        </div>
        <div class="form-item transfer-arrival-action">
          <button type="button" class="modal-primary-btn transfer-calculate-trigger" :disabled="!trainsReady || arrivalTimeBusy" @click="calcTransferAndClose">中转计算</button>
        </div>
      </div>
    </div>

    <div v-if="arrivalTimeBusy" class="arrival-time-progress" role="status">
      <span>正在计算全天到达时间… {{ Math.floor(arrivalTimeProgress * 100) }}%</span>
      <button type="button" @click="cancelArrivalTime">取消</button>
    </div>
    <p v-if="arrivalTimeError" class="arrival-time-error" role="alert">{{ arrivalTimeError }}</p>
  </div>
</template>

<script setup lang="ts">
import { formatTime } from '../../../shared/formatters.ts';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import SearchInput from './SearchInput.vue';
import type { UnifiedSearchSuggestion } from '../searchSuggestions.ts';

import { getTrainFilterLabel, isTrainFilterActive } from './trainFilterViewHelpers.ts';

import type { TrainServiceFilterGroup } from '../../../presentation/trainService.ts';

import type { TrainFilterMap, TransferRouteIdMode } from '../../../../core/index.ts';

interface TransferSearchTabProps {
  trainsReady?: boolean;
  trainServiceFilterGroups: readonly TrainServiceFilterGroup[];
  closeSearchModal: () => void;
  fromSuggestions: UnifiedSearchSuggestion[];
  toSuggestions: UnifiedSearchSuggestion[];
  inputTransferFromStation: string;
  setInputTransferFromStation: (_value: string) => void;
  inputTransferToStation: string;
  setInputTransferToStation: (_value: string) => void;
  inputTransferStartTime: number | string;
  setInputTransferStartTime: (_value: number) => void;
  transferCalcTrainLevel: TrainFilterMap;
  toggleTransferCalcTrainFilterKey: (_key: string) => void;
  inputTransferCalcWidth: string | number;
  setInputTransferCalcWidth: (_value: string | number) => void;
  inputTransferTime: string | number;
  setInputTransferTime: (_value: string | number) => void;
  inputTransferCrossStationSpeedKmh: string | number;
  inputTransferCrossStationEnabled: boolean;
  setInputTransferCrossStationEnabled: (_value: boolean) => void;
  setInputTransferCrossStationSpeedKmh: (_value: string | number) => void;
  inputTransferRouteIdMode: TransferRouteIdMode;
  setInputTransferRouteIdMode: (_value: TransferRouteIdMode) => void;
  calcTransferAndClose: () => void;
  calcArrivalTime: () => void | Promise<void>;
  cancelArrivalTime: () => void;
  arrivalTimeBusy: boolean;
  arrivalTimeProgress: number;
  arrivalTimeError: string;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
}

const props = withDefaults(defineProps<TransferSearchTabProps>(), {
  trainsReady: true,
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  canStepTrainDatePrev: false,
  canStepTrainDateNext: false,
  toggleDatePicker: () => undefined,
  stepTrainDate: () => undefined,
});
const routeIdModeOptions: Array<{ value: TransferRouteIdMode, label: string }> = [
  { value: 'none', label: '不去重' },
  { value: 'station', label: '按车站' },
  { value: 'city', label: '按城市' },
];

function swapStations(): void {
  const from = props.inputTransferFromStation, to = props.inputTransferToStation;
  props.setInputTransferFromStation(to);
  props.setInputTransferToStation(from);
}

const getInputValue = (event: Event): string | null => {
  const target = event.target;
  return target instanceof HTMLInputElement ? target.value : null;
};

const handleInputTransferStartTime = (event: Event) => {
  const value = getInputValue(event);
  if (value !== null) props.setInputTransferStartTime(Number(value));
};

const handleInputTransferCalcWidth = (event: Event) => {
  const value = getInputValue(event);
  if (value !== null) props.setInputTransferCalcWidth(value);
};

const handleInputTransferTime = (event: Event) => {
  const value = getInputValue(event);
  if (value !== null) props.setInputTransferTime(value);
};

const handleInputTransferCrossStationSpeedKmh = (event: Event) => {
  const value = getInputValue(event);
  if (value !== null) props.setInputTransferCrossStationSpeedKmh(value);
};

const handleInputTransferCrossStationEnabled = (event: Event) => {
  if (event.target instanceof HTMLInputElement) {
    props.setInputTransferCrossStationEnabled(event.target.checked);
  }
};
</script>

<style scoped>
.station-arrow { justify-content: center; min-width: 32px; height: 32px; border: 0; border-radius: 8px; background: transparent; cursor: pointer; }
.station-arrow:hover { color: #2563eb; background: #eff6ff; }
.station-arrow:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
.transfer-arrival-action { justify-content: flex-end; }
.arrival-time-trigger, .transfer-search-actions .transfer-calculate-trigger { box-sizing: border-box; width: 100%; height: 40px; margin: 0; padding: 8px; border-radius: 10px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.arrival-time-trigger { border: 1px solid #bfdbfe; background: #eff6ff; color: #1d4ed8; }
.arrival-time-trigger:hover { background: #dbeafe; }
.arrival-time-trigger:disabled { opacity: 0.5; cursor: wait; }
.arrival-time-trigger:focus-visible, .arrival-time-progress button:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
.arrival-time-progress { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 10px; color: #64748b; font-size: 12px; }
.arrival-time-progress button { flex-shrink: 0; padding: 4px 8px; border: 1px solid #cbd5e1; border-radius: 6px; background: #fff; color: #475569; font: inherit; cursor: pointer; }
.arrival-time-error { margin-top: 10px; color: #b91c1c; font-size: 12px; }
</style>
