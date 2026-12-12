<template>
  <div class="info-card">
    <InfoCardHeader
      row-class="train-card-header"
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header">
        <div class="train-heading">
          <div class="train-heading-top">
            <button
              type="button"
              class="train-highlight-trigger train-code"
              :aria-label="`恢复 ${trainNameLabel} 线路高亮`"
              @click="rehighlightCurrentRoute"
            >
              <TrainNameText :name="trainNameLabel" />
            </button>
            <span v-if="trainTypeLabel" class="train-type-chip">{{ trainTypeLabel }}</span>
          </div>
          <button
            type="button"
            class="train-highlight-trigger train-heading-bottom"
            :aria-label="`恢复 ${trainOriginName} 至 ${trainDestinationName} 线路高亮`"
            @click="rehighlightCurrentRoute"
          >
            <span class="train-origin">{{ trainOriginName }}</span>
            — <span class="train-destination">{{ trainDestinationName }}</span>
          </button>
        </div>
      </div>
    </InfoCardHeader>
    <div class="train-metrics">
      <span class="metric-badge">{{ schedule.length }} 站</span>
      <span class="metric-badge">约 {{ sumdist }} km</span>
      <span class="metric-badge">{{ durationShort || duration }}</span>
      <div class="three-toggle">
        <button type="button" :class="{ active: routeDetailLevel === 0 }" @click="setRouteDetailLevel(0)">Ⅰ</button>
        <button type="button" :class="{ active: routeDetailLevel === 1 }" @click="setRouteDetailLevel(1)">Ⅱ</button>
        <button type="button" :class="{ active: routeDetailLevel === 2 }" @click="setRouteDetailLevel(2)">Ⅲ</button>
      </div>
    </div>
    <div class="train-metrics" style="margin-bottom: 0;" v-if="trainModelType || serviceSummary">
      <span v-if="serviceSummary" class="metric-badge train-service-date-badge">{{ serviceSummary }}</span>
      <span v-if="trainModelType" class="metric-badge">{{ trainModelType }}</span>
    </div>
    <!-- TEMP_RAILGO_GEOMETRY：临时对照指标；距离采用地面球面距离。 -->
    <div v-if="temporaryRailgoComparison" class="temporary-railgo-comparison" title="100 米等距采样；P95 取双向较大值，覆盖率取双向较小值。红色标出最大偏离处。">
      <strong>RailGo 路径对照（临时）</strong>
      <span>平均偏差 {{ comparisonDistance(temporaryRailgoComparison.meanMeters) }} · P95 {{ comparisonDistance(temporaryRailgoComparison.p95Meters) }}</span>
      <span>最大偏差 {{ comparisonDistance(temporaryRailgoComparison.maxMeters) }} · 50m 内 {{ temporaryRailgoComparison.coverage50Percent.toFixed(1) }}%</span>
      <span v-if="temporaryRailgoComparison.endpointGapMeters > 5000">端点相差 {{ comparisonDistance(temporaryRailgoComparison.endpointGapMeters) }}，请核对参考路径完整性。</span>
    </div>
    <TimelineView
      :items="getMergedTimeline()"
      mode="train"
      @show-ways="showWays"
      @show-station="showStation"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { normalizeDisplayName } from './infoCardViewHelpers.ts';
import InfoCardHeader from './InfoCardHeader.vue';
import TimelineView from './TimelineView.vue';
import TrainNameText from './TrainNameText.vue';
import type { MergedTimelineItem } from '../../../presentation/route.ts';
import type { TrainScheduleDisplayStop } from '../../../presentation/routeTypes.ts';
import type { TemporaryRailgoComparison } from '../../../presentation/temporaryRailgoComparison.ts';

interface InfoTrainCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  trainName: string;
  trainTypeLabel?: string;
  schedule: TrainScheduleDisplayStop[];
  sumdist: string | number;
  durationShort?: string;
  duration?: string;
  routeDetailLevel: number;
  setRouteDetailLevel: (_level: 0 | 1 | 2) => void;
  trainModelType?: string;
  serviceSummary?: string;
  temporaryRailgoComparison?: TemporaryRailgoComparison | null;
  rehighlightCurrentRoute: () => void;
  getMergedTimeline: () => MergedTimelineItem[];
  showWays: (_wayIds: number[]) => void;
  showStation: (_stations: string[][]) => void;
}

const props = withDefaults(defineProps<InfoTrainCardProps>(), {
  trainTypeLabel: '',
  durationShort: '',
  duration: '',
  trainModelType: '',
  serviceSummary: '',
  temporaryRailgoComparison: null,
});

/** TEMP_RAILGO_GEOMETRY：对照距离的展示精度与实际采样精度相称。 */
const comparisonDistance = (meters: number): string => meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters.toFixed(0)} m`;

const trainNameLabel = computed(() => normalizeDisplayName(props.trainName));
const trainOriginName = computed(() => normalizeDisplayName(props.schedule[0]?.station));
const trainDestinationName = computed(() => normalizeDisplayName(props.schedule[props.schedule.length - 1]?.station));
</script>

<style scoped>
.train-service-date-badge {
  background: #e0f2fe;
  color: #0369a1;
  font-weight: 700;
}

/* TEMP_RAILGO_GEOMETRY：随临时对照功能整体移除。 */
.temporary-railgo-comparison { display: grid; gap: 3px; margin: 8px 0; padding: 8px 10px; border-left: 3px solid #e11d48; background: rgb(225 29 72 / 6%); font-size: 12px; line-height: 1.6; }
</style>
