<template>
  <div class="filter-row-letters">
    <div
      v-for="group in groups"
      :key="group.networkKey"
      class="filter-group"
    >
      <button
        type="button"
        class="filter-btn-pill group-label"
        :class="{ active: isTrainFilterActive(filterMap, group.networkKey) }"
        @click="toggleKey(group.networkKey)"
      >{{ getTrainFilterLabel(filterMap, group.networkKey, activeDate) }}</button>
      <div v-if="group.rows.length" class="filter-subgroup">
        <div
          v-for="(row, rowIndex) in group.rows"
          :key="row.groupKey || rowIndex"
          class="subgroup-row"
          :class="{ 'has-tier-label': Boolean(row.groupKey) }"
        >
          <button
            v-if="row.groupKey"
            type="button"
            class="filter-btn-pill subgroup-label"
            :class="{ active: isTrainFilterActive(filterMap, row.groupKey) }"
            @click="toggleKey(row.groupKey)"
          >{{ getTrainFilterLabel(filterMap, row.groupKey, activeDate) }}</button>
          <div v-if="row.groupKey" class="subgroup-children">
            <button
              v-for="key in row.keys"
              :key="key"
              type="button"
              :class="[
                row.variant === 'circle' ? 'filter-btn-circle' : 'filter-btn-pill',
                { active: isTrainFilterActive(filterMap, key) },
              ]"
              :title="getTrainFilterLabel(filterMap, key, activeDate)"
              @click="toggleKey(key)"
            >{{ getTrainFilterLabel(filterMap, key, activeDate) }}</button>
          </div>
          <template v-else>
            <button
              v-for="key in row.keys"
              :key="key"
              type="button"
              :class="[
                row.variant === 'circle' ? 'filter-btn-circle' : 'filter-btn-pill',
                { active: isTrainFilterActive(filterMap, key) },
              ]"
              :title="getTrainFilterLabel(filterMap, key, activeDate)"
              @click="toggleKey(key)"
            >{{ getTrainFilterLabel(filterMap, key, activeDate) }}</button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { TrainFilterMap } from '../../../../core/index.ts';
import type { TrainServiceFilterGroup } from '../../../presentation/trainService.ts';
import { getTrainFilterLabel, isTrainFilterActive } from './trainFilterViewHelpers.ts';

withDefaults(defineProps<{
  groups: readonly TrainServiceFilterGroup[];
  filterMap: TrainFilterMap;
  toggleKey: (_key: string) => void;
  activeDate?: string | null;
}>(), {
  activeDate: null,
});
</script>
