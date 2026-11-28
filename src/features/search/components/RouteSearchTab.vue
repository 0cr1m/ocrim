<template>
  <div>
    <div class="search-modal-header">
      <h2 class="panel-title">路径计算</h2>
      <button
        class="close-modal-btn"
        @click="closeSearchModal"
        aria-label="关闭搜索面板"
      >
        <svg viewBox="0 0 24 24" class="sidebar-icon"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
      </button>
    </div>

    <SearchInput
      id="route-search"
      :value="inputRoute"
      :suggestions="suggestions"
      label="路径车站，可添加多个车站并拖动排序"
      placeholder="输入路径经过的车站"
      @update:value="setInputRoute"
      @submit="showRouteByInput"
      @close="closeSearchModal"
    />

    <div class="route-tabs-container">
      <span class="route-tabs-label">列车等级：</span>
      <div class="route-mode-tabs">
        <button
          class="route-tab-btn"
          :class="{ active: routeCalcLevel === 'DC' }"
          @click="setRouteCalcLevel('DC')"
          type="button"
        >
          高铁/动车
        </button>
        <button
          class="route-tab-btn"
          :class="{ active: routeCalcLevel === 'DJ' }"
          @click="setRouteCalcLevel('DJ')"
          type="button"
        >
          动集/普速
        </button>
      </div>
    </div>

    <button class="modal-primary-btn" @click="showRouteByInput">生成路径</button>
  </div>
</template>

<script setup lang="ts">
import SearchInput from './SearchInput.vue';
import type { UnifiedSearchSuggestion } from '../searchSuggestions.ts';

interface RouteSearchTabProps {
  closeSearchModal: () => void;
  inputRoute: string;
  suggestions: UnifiedSearchSuggestion[];
  setInputRoute: (_value: string) => void;
  showRouteByInput: () => void;
  routeCalcLevel: string;
  setRouteCalcLevel: (_value: string) => void;
}

defineProps<RouteSearchTabProps>();
</script>
