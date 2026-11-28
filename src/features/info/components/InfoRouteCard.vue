<template>
  <div class="info-card">
    <InfoCardHeader
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header">
        {{ routeStartName }} — {{ routeEndName }}
      </div>
    </InfoCardHeader>
    <div class="train-metrics">
      <span class="metric-badge">约 {{ toFixed(dist, 0) }} km</span>
      <div class="three-toggle">
        <button type="button" :class="{ active: routeDetailLevel === 0 }" @click="setRouteDetailLevel(0)">Ⅰ</button>
        <button type="button" :class="{ active: routeDetailLevel === 1 }" @click="setRouteDetailLevel(1)">Ⅱ</button>
        <button type="button" :class="{ active: routeDetailLevel === 2 }" @click="setRouteDetailLevel(2)">Ⅲ</button>
      </div>
    </div>
    <TimelineView
      :items="getMergedTimeline()"
      mode="route"
      @show-ways="showWays"
      @show-station="showStation"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { toFixed } from '../../../shared/formatters.ts';
import { normalizeDisplayName } from './infoCardViewHelpers.ts';
import InfoCardHeader from './InfoCardHeader.vue';
import TimelineView from './TimelineView.vue';
import type { MergedTimelineItem } from '../../../presentation/route.ts';

interface InfoRouteCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  stopsList: string[];
  dist: number;
  routeDetailLevel: number;
  setRouteDetailLevel: (_level: 0 | 1 | 2) => void;
  getMergedTimeline: () => MergedTimelineItem[];
  showWays: (_wayIds: number[]) => void;
  showStation: (_stations: string[][]) => void;
}

const props = defineProps<InfoRouteCardProps>();

const routeStartName = computed(() => normalizeDisplayName(props.stopsList[0]));
const routeEndName = computed(() => normalizeDisplayName(props.stopsList[props.stopsList.length - 1]));
</script>
