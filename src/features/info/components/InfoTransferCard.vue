<template>
  <div class="info-card">
    <InfoCardHeader
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header">{{ fromStation }} → {{ toStation }}</div>
    </InfoCardHeader>
    <div class="info-card-item transfer-result-header-bar">
      <span>搜索到 {{ result.length }} 条中转方案</span>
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
    </div>
    <div v-for="(item, idx) in result" :key="idx" class="transfer-result-item"
         @mouseenter="transferTableMouseEnterHandler(item)"
         @mouseleave="transferTableMouseLeaveHandler()">
      <div class="info-card-item transfer-result-summary">
        <div class="transfer-result-summary-top">
          <b class="transfer-result-summary-path-label">方案 {{ idx + 1 }}</b>
          <div class="transfer-result-summary-main">
            <div class="transfer-result-summary-metric transfer-result-summary-metric-arrive">
              <span class="transfer-result-summary-metric-label">到达时间</span>
              <span
                class="transfer-result-summary-metric-value"
                v-html="formatTimeInHTML(getTransferArriveTime(item))"
              ></span>
            </div>
            <div class="transfer-result-summary-metric transfer-result-summary-metric-distance">
              <span class="transfer-result-summary-metric-label">总里程</span>
              <span class="transfer-result-summary-metric-value">
                {{ item.totalDistanceKmText || '0' }} <span class="transfer-result-summary-metric-unit">km</span>
              </span>
            </div>
          </div>
        </div>
        <div class="transfer-result-summary-stats">
          <span class="transfer-result-summary-train-count">
            <span class="transfer-result-summary-stat-dot transfer-result-summary-stat-dot-train"></span>
            {{ (item.trains || []).length }} 列车
          </span>
          <span class="transfer-result-summary-stat">
            <span class="transfer-result-summary-stat-dot transfer-result-summary-stat-dot-station"></span>
            {{ item.inStationTransferCount || 0 }} 站内中转
          </span>
          <span class="transfer-result-summary-stat">
            <span class="transfer-result-summary-stat-dot transfer-result-summary-stat-dot-cross"></span>
            {{ item.crossStationTransferCount || 0 }} 出站中转
          </span>
        </div>
      </div>
      <TimelineView
        :items="item.timeline || []"
        mode="transfer"
        @show-ways="showWays"
        @show-station="showStation"
        @hover-transfer-train="transferTrainMouseEnterHandler(item, $event)"
        @leave-transfer-train="transferTrainMouseLeaveHandler(item)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { formatTimeInHTML } from '../../../shared/formatters.ts';
import InfoCardHeader from './InfoCardHeader.vue';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import TimelineView from './TimelineView.vue';
import type {
  RoutePathItem,
} from '../../../../core/index.ts';
import type { PresentedTransferResult } from '../../../presentation/transferTypes.ts';

type TransferResultWithTimeline = PresentedTransferResult;

interface InfoTransferCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  fromStation: string;
  toStation: string;
  result: TransferResultWithTimeline[];
  transferTableMouseEnterHandler: (_transferInfo: TransferResultWithTimeline) => void;
  transferTableMouseLeaveHandler: () => void;
  showWays: (_wayIds: number[]) => void;
  showStation: (_stations: string[][]) => void;
  transferTrainMouseEnterHandler: (
    _transferInfo: TransferResultWithTimeline,
    _transferTrainItem: { trainId?: string; paths?: readonly (readonly RoutePathItem[])[] } | undefined
  ) => void;
  transferTrainMouseLeaveHandler: (_transferInfo: TransferResultWithTimeline) => void;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
}

withDefaults(defineProps<InfoTransferCardProps>(), {
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  canStepTrainDatePrev: false,
  canStepTrainDateNext: false,
  toggleDatePicker: () => undefined,
  stepTrainDate: () => undefined,
});

const getTransferArriveTime = (item: TransferResultWithTimeline): number => {
  if (item.arrive !== null && item.arrive !== undefined) return item.arrive;
  return item.trains[item.trains.length - 1]?.arrive ?? 0;
};
</script>
