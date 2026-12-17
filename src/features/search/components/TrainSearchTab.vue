<template>
  <div>
    <div class="search-modal-header">
      <h2 class="panel-title">随机车次</h2>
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

    <div class="search-modal-filters">
      <div class="filter-row-letters">
        <div
          v-for="group in trainServiceFilterGroups"
          :key="group.networkKey"
          class="filter-group"
        >
          <button class="filter-btn-pill group-label"
            :class="{ active: isTrainFilterActive(randomTrainFliter, group.networkKey) }"
            @click="toggleRandomTrainFilterKey(group.networkKey)">{{ getTrainFilterLabel(randomTrainFliter, group.networkKey) }}</button>
          <div v-if="group.rows.length" class="filter-subgroup">
            <div v-for="(row, rowIndex) in group.rows" :key="rowIndex" class="subgroup-row">
              <button
                v-for="key in row.keys"
                :key="key"
                :class="[
                  row.variant === 'circle' ? 'filter-btn-circle' : 'filter-btn-pill',
                  { active: isTrainFilterActive(randomTrainFliter, key) },
                ]"
                :title="getTrainFilterLabel(randomTrainFliter, key)"
                @click="toggleRandomTrainFilterKey(key)"
              >{{ getTrainFilterLabel(randomTrainFliter, key) }}</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div style="display: flex; justify-content: flex-end;">
      <button class="modal-random-action-btn" :disabled="!trainsReady" @click="showRandomTrain()">
        <svg viewBox="0 0 24 24" class="btn-icon"><path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
        随机车次
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import { getTrainFilterLabel, isTrainFilterActive } from './trainFilterViewHelpers.ts';

import type { TrainServiceFilterGroup } from '../../../presentation/trainService.ts';

import type { TrainFilterMap } from '../../../../core/index.ts';

interface TrainSearchTabProps {
  trainsReady?: boolean;
  trainServiceFilterGroups: readonly TrainServiceFilterGroup[];
  closeSearchModal: () => void;
  showRandomTrain: () => void;
  randomTrainFliter: TrainFilterMap;
  toggleRandomTrainFilterKey: (_key: string) => void;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
}

withDefaults(defineProps<TrainSearchTabProps>(), {
  trainsReady: true,
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  canStepTrainDatePrev: false,
  canStepTrainDateNext: false,
  toggleDatePicker: () => undefined,
  stepTrainDate: () => undefined,
});
</script>
