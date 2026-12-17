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
      <div class="info-card-header">
        <div class="train-choices-heading">
          <div class="train-choices-title">选择时刻表 · {{ choicesInfo.query }}</div>
          <div class="train-choices-subtitle">
            <template v-if="choicesInfo.choices.length > 0">
              {{ choicesInfo.activeDate ? `${choicesInfo.activeDate} ` : '' }}共有 {{ choicesInfo.choices.length }} 套不同时刻表，请选择查看：
            </template>
            <template v-else>
              {{ choicesInfo.activeDate ? `${choicesInfo.activeDate} ` : '' }}暂无匹配开行时刻表
            </template>
          </div>
        </div>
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

    <div class="card-list train-choices-list">
      <button
        v-for="choice in choicesInfo.choices"
        :key="choice.trainId"
        type="button"
        class="train-card train-choice-card"
        :class="{ highlight: mouseAt === choice.trainId }"
        :data-train-id="choice.trainId"
        @mouseenter="trainTableMouseEnterHandler(choice.trainId)"
        @mouseleave="trainTableMouseLeaveHandler()"
        @click="showTrain(choice.trainId, true)"
      >
        <div class="train-choice-top">
          <span class="train-choice-code"><TrainNameText :name="choice.trainName" /></span>
          <span v-if="choice.trainTypeLabel" class="train-type-chip">{{ choice.trainTypeLabel }}</span>
          <span class="train-choice-service-pill">{{ choice.serviceSummary }}</span>
        </div>
        <div class="train-choice-route">
          <span>{{ normalizeDisplayName(choice.originStation) }}</span>
          <span class="train-choice-arrow">→</span>
          <span>{{ normalizeDisplayName(choice.destinationStation) }}</span>
        </div>
        <div class="train-choice-meta">
          <span>
            {{ formatTime(choice.departTime) }} 开 — {{ formatTime(choice.arriveTime) }}<sup v-if="getRelativeDayOffset(choice.departTime, choice.arriveTime) > 0" class="train-choice-day">+{{ getRelativeDayOffset(choice.departTime, choice.arriveTime) }}</sup> 到
          </span>
          <span>· {{ choice.stopCount }} 站</span>
          <span>· {{ choice.durationShort }}</span>
          <span v-if="choice.trainModelType">· {{ choice.trainModelType }}</span>
        </div>
        <div v-if="choice.operatingDateSummary" class="train-choice-operating-dates">
          开行日期：{{ choice.operatingDateSummary }}
        </div>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { formatTime } from '../../../shared/formatters.ts';
import { getRelativeDayOffset, normalizeDisplayName } from './infoCardViewHelpers.ts';
import InfoCardHeader from './InfoCardHeader.vue';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import TrainNameText from './TrainNameText.vue';
import type { InfoTrainChoicesPayload } from '../../../presentation/infoTypes.ts';

interface InfoTrainChoicesCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  choicesInfo: InfoTrainChoicesPayload;
  mouseAt?: string | null;
  trainTableMouseEnterHandler: (_trainId: string) => void;
  trainTableMouseLeaveHandler: () => void;
  showTrain: (_trainReference: string, _zoom: boolean) => void | Promise<void>;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
}

withDefaults(defineProps<InfoTrainChoicesCardProps>(), {
  mouseAt: null,
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  canStepTrainDatePrev: false,
  canStepTrainDateNext: false,
  toggleDatePicker: () => undefined,
  stepTrainDate: () => undefined,
});
</script>

<style scoped>
.train-choices-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.train-choices-title {
  font-size: 16px;
  font-weight: 800;
  color: #0f172a;
}

.train-choices-subtitle {
  font-size: 12px;
  color: #64748b;
}

.train-choices-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.train-choice-card {
  width: 100%;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  cursor: pointer;
}

.train-choice-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.train-choice-code {
  font-size: 15px;
  font-weight: 800;
  color: #1d4ed8;
}

.train-choice-service-pill {
  padding: 2px 7px;
  border-radius: 999px;
  background: #e0f2fe;
  color: #0369a1;
  font-size: 11px;
  font-weight: 700;
}

.train-choice-route {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

.train-choice-arrow {
  color: #94a3b8;
}

.train-choice-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 12px;
  color: #475569;
}

.train-choice-day {
  margin-left: 1px;
  font-size: 10px;
  font-weight: 700;
  color: #2563eb;
}

.train-choice-operating-dates {
  font-size: 11px;
  color: #64748b;
  line-height: 1.4;
}
</style>
