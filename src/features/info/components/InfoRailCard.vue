<template>
  <div class="info-card">
    <InfoCardHeader
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header">{{ railName }}</div>
    </InfoCardHeader>
    <div v-if="railTimelineItems.length === 0" class="info-card-item">暂无站点信息</div>
    <TimelineView
      v-else
      :items="railTimelineItems"
      mode="route"
      @show-station="showStation"
    />
  </div>
</template>

<script setup lang="ts">
import InfoCardHeader from './InfoCardHeader.vue';
import TimelineView from './TimelineView.vue';
import type { RailTimelineItem } from '../../../presentation/railway.ts';

interface InfoRailCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  railName: string;
  railTimelineItems: RailTimelineItem[];
  showStation: (_stations: string[][]) => void;
}

defineProps<InfoRailCardProps>();
</script>
