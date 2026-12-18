<template>
  <div class="statistics-tab" @keydown.esc="closeSearchModal">
    <div class="search-modal-header">
      <h2 class="panel-title">列车统计</h2>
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

    <div v-if="statistics" class="statistics-content">
      <p class="statistics-intro">基于当前已加载的{{ trains?.activeDate ? ` ${trains.activeDate} ` : '' }}时刻表与线路数据。</p>

      <dl class="statistics-overview">
        <div><dt>车次总数</dt><dd>{{ formatNumber(statistics.trainCount) }}</dd></div>
        <div><dt>参与线路排行</dt><dd>{{ formatNumber(statistics.routedTrainCount) }}</dd></div>
        <div><dt>停靠车站</dt><dd>{{ formatNumber(statistics.stationCount) }}</dd></div>
      </dl>
      <p v-if="statistics.trainCount === 0" class="statistics-empty">当前数据中没有车次。</p>

      <section aria-label="车次分类" class="statistics-types">
        <div class="statistics-networks">
          <div
            v-for="network in classificationNetworks"
            :key="network.network"
            class="statistics-network"
            :data-network="network.network"
          >
            <h4 v-if="network.prefixes.length">{{ network.network }} <span>{{ formatNumber(network.trainCount) }} 趟</span></h4>
            <button
              v-else
              type="button"
              class="statistics-network-toggle"
              :class="{ active: isNetworkMatrixActive(network.network) }"
              :aria-expanded="isNetworkMatrixActive(network.network)"
              :title="`查看 ${network.network} 编号点阵`"
              @click="toggleNetworkMatrix(network.network)"
            >
              <strong>{{ network.network }}</strong>
              <span class="statistics-network-meta">
                <span>{{ formatNumber(network.trainCount) }} 趟</span>
                <span class="statistics-network-chevron" aria-hidden="true"></span>
              </span>
            </button>

            <p v-if="network.prefixes.length" class="statistics-counts">
              <button
                v-for="item in network.prefixes"
                :key="item.code"
                type="button"
                class="statistics-chip-btn"
                :class="{ active: isPrefixMatrixActive(network.network, item.code) }"
                :data-service-code="item.code"
                :aria-pressed="isPrefixMatrixActive(network.network, item.code)"
                :title="`查看 ${serviceLabel(item.code)} 编号点阵`"
                @click="togglePrefixMatrix(network.network, item.code)"
              >
                <em>{{ serviceLabel(item.code) }}</em>{{ formatNumber(item.count) }}
              </button>
            </p>
            <p v-if="network.levels.length" class="statistics-counts statistics-levels">
              <template v-if="network.prefixes.length">
                <span v-for="item in network.levels" :key="item.code" :data-service-code="item.code">
                  <em>{{ serviceLabel(item.code) }}</em>{{ formatNumber(item.count) }}
                </span>
              </template>
              <template v-else>
                <button
                  v-for="item in network.levels"
                  :key="item.code"
                  type="button"
                  class="statistics-chip-btn statistics-level-btn"
                  :class="{ active: isLevelMatrixActive(network.network, item.code) }"
                  :data-service-code="item.code"
                  :aria-pressed="isLevelMatrixActive(network.network, item.code)"
                  :title="`查看 ${network.network} · ${serviceLabel(item.code)} 编号点阵`"
                  @click="toggleLevelMatrix(network.network, item.code)"
                >
                  <em>{{ serviceLabel(item.code) }}</em>{{ formatNumber(item.count) }}
                </button>
              </template>
            </p>

            <TrainNumberMatrix
              v-if="activeMatrix && activeMatrix.target.network === network.network"
              :matrix="activeMatrix"
              @hover-train="emit('hover-train', $event)"
              @hover-leave="emit('hover-leave')"
              @select-train="emit('select-train', $event)"
              @close="activeMatrixTarget = null"
            />
          </div>
        </div>
      </section>

      <details class="statistics-section statistics-stations">
        <summary>车次数量</summary>
        <div class="statistics-section-content">
          <p class="statistics-note">同一车次重复停靠同一站只计一趟，同名异站分别统计。</p>
          <StatisticsRanking
            ranking-id="statistics-stations"
            :columns="stationColumns"
            :preview-count="10"
            unit="趟"
            @hover-enter="emit('hover-station', $event)"
            @hover-leave="emit('hover-leave')"
            @select="emit('select-station', $event)"
          />
          <p v-if="!statistics.stations.length" class="statistics-empty">暂无停站记录。</p>
        </div>
      </details>

      <section aria-label="车次与区间排行" class="statistics-rankings-section">
        <details v-for="metric in METRICS" :key="metric.key" class="statistics-section statistics-metric">
          <summary>{{ metric.label }}</summary>
          <div v-if="metric.key === 'stopCount' || metric.key === 'reversalCount'" class="statistics-section-content">
            <StatisticsRanking
              :ranking-id="`statistics-${metric.key}`"
              :columns="groupRankingColumns(metric.key)"
              :unit="metric.unit"
              @hover-enter="emit('hover-train', $event)"
              @hover-leave="emit('hover-leave')"
              @select="emit('select-train', $event)"
            />
          </div>
          <template v-else>
            <div v-for="group in statistics.groups" :key="group.highSpeed" class="statistics-group">
              <h4>{{ group.highSpeed === 1 ? '高速' : '普速' }} <span>{{ formatNumber(group.trainCount) }} 趟</span></h4>
              <StatisticsRanking
                :ranking-id="`statistics-${metric.key}-${group.highSpeed}`"
                :unit="metric.unit"
                :columns="[
                  { key: 'highest', label: metric.highest, entries: rankingRows(group.rankings[metric.key].highest) },
                  { key: 'lowest', label: metric.lowest, entries: rankingRows(group.rankings[metric.key].lowest) },
                ]"
                @hover-enter="emit('hover-train', $event)"
                @hover-leave="emit('hover-leave')"
                @select="emit('select-train', $event)"
              />
            </div>
          </template>
        </details>
      </section>
    </div>
    <p v-else class="statistics-status" role="status">车次数据尚未就绪，加载完成后显示统计。</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TrainsCore } from '../../../../core/index.ts';
import { analyzeTrainStatistics } from '../../../../core/analysis.ts';
import type { TrainStatisticEntry, TrainStatisticMetric } from '../../../../core/analysis.ts';
import {
  getTrainServiceOptionLabel,
  TRAIN_SERVICE_FILTER_OPTIONS,
} from '../../../presentation/trainService.ts';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
import StatisticsRanking from './StatisticsRanking.vue';
import TrainNumberMatrix from './TrainNumberMatrix.vue';
import {
  buildTrainNumberMatrix,
  type TrainNumberMatrixTarget,
} from '../trainNumberMatrix.ts';

interface TrainStatisticsTabProps {
  trains: TrainsCore | null;
  closeSearchModal: () => void;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
}

const props = withDefaults(defineProps<TrainStatisticsTabProps>(), {
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  canStepTrainDatePrev: false,
  canStepTrainDateNext: false,
  toggleDatePicker: () => undefined,
  stepTrainDate: () => undefined,
});

const emit = defineEmits<{
  'select-train': [trainId: string];
  'select-station': [stationId: string];
  'hover-train': [trainId: string];
  'hover-station': [stationId: string];
  'hover-leave': [];
}>();

const activeMatrixTarget = ref<TrainNumberMatrixTarget | null>(null);

const statistics = computed(() => (
  props.trains
    ? analyzeTrainStatistics(props.trains.trainsMap.values(), { rankingLimit: 50, stationLimit: 50 })
    : null
));

const activeMatrix = computed(() => (
  props.trains && activeMatrixTarget.value
    ? buildTrainNumberMatrix(props.trains.trainsMap.values(), activeMatrixTarget.value)
    : null
));

function isPrefixMatrixActive(network: string, code: string): boolean {
  const current = activeMatrixTarget.value;
  return Boolean(current && current.network === network && current.prefix === code && !current.level);
}

function isLevelMatrixActive(network: string, code: string): boolean {
  const current = activeMatrixTarget.value;
  return Boolean(current && current.network === network && current.level === code && !current.prefix);
}

function isNetworkMatrixActive(network: string): boolean {
  const current = activeMatrixTarget.value;
  return Boolean(current && current.network === network && !current.prefix && !current.level);
}

function togglePrefixMatrix(network: string, code: string): void {
  if (isPrefixMatrixActive(network, code)) {
    activeMatrixTarget.value = null;
    return;
  }
  activeMatrixTarget.value = {
    network,
    prefix: code,
    label: serviceLabel(code),
  };
}

function toggleLevelMatrix(network: string, code: string): void {
  if (isLevelMatrixActive(network, code)) {
    activeMatrixTarget.value = null;
    return;
  }
  activeMatrixTarget.value = {
    network,
    level: code,
    label: `${network} · ${serviceLabel(code)}`,
  };
}

function toggleNetworkMatrix(network: string): void {
  if (isNetworkMatrixActive(network)) {
    activeMatrixTarget.value = null;
    return;
  }
  activeMatrixTarget.value = {
    network,
    label: network,
  };
}

const serviceOrder = new Map<string, number>(
  TRAIN_SERVICE_FILTER_OPTIONS.map((option, index) => [option.key, index])
);

const classificationNetworks = computed(() => (statistics.value?.networks ?? []).map((network) => ({
  ...network,
  prefixes: [...network.prefixes].sort((left, right) => compareServiceOrder(left.code, right.code)),
  levels: [...network.levels].sort((left, right) => compareServiceOrder(left.code, right.code)),
})).sort((left, right) => compareServiceOrder(left.network, right.network)));

const stationColumns = computed(() => [{
  key: 'all',
  label: '',
  entries: (statistics.value?.stations ?? []).map((station) => ({
    key: station.stationId,
    reference: station.stationId,
    name: station.stationName,
    title: `${station.stationName} · ${station.stationId}`,
    value: formatNumber(station.trainCount),
  })),
}]);

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

const METRICS: Array<{ key: TrainStatisticMetric; label: string; highest: string; lowest: string; unit: string }> = [
  { key: 'stopCount', label: '停站数量', highest: '最多', lowest: '最少', unit: '站' },
  { key: 'reversalCount', label: '换向次数', highest: '最多', lowest: '最少', unit: '次' },
  { key: 'durationMinutes', label: '运行时间', highest: '最长', lowest: '最短', unit: '分钟' },
  { key: 'distanceKm', label: '运行里程', highest: '最长', lowest: '最短', unit: 'km' },
  { key: 'averageSpeedKmh', label: '平均速度', highest: '最快', lowest: '最慢', unit: 'km/h' },
  { key: 'segmentSpeedKmh', label: '区间速度', highest: '最快', lowest: '最慢', unit: 'km/h' },
];

function formatNumber(value: number): string {
  return numberFormat.format(value);
}

function compareServiceOrder(left: string, right: string): number {
  return (serviceOrder.get(left) ?? serviceOrder.size) - (serviceOrder.get(right) ?? serviceOrder.size)
    || left.localeCompare(right);
}

function rankingRows(entries: TrainStatisticEntry[]) {
  return entries.map((entry) => ({
    key: `${entry.trainId}:${entry.segmentIndex}`,
    reference: entry.trainId,
    name: entry.trainName,
    title: `${entry.trainName} · ${entry.trainId}`,
    value: formatNumber(entry.value),
    caption: `${entry.fromStation} → ${entry.toStation}`,
  }));
}

function groupRankingColumns(metric: TrainStatisticMetric) {
  return (statistics.value?.groups ?? []).map((group) => ({
    key: String(group.highSpeed),
    label: group.highSpeed === 1 ? '高速' : '普速',
    entries: rankingRows(group.rankings[metric].highest),
  }));
}

function serviceLabel(code: string): string {
  if (code === 'O') return '其它';
  return getTrainServiceOptionLabel(code, props.trains?.activeDate);
}
</script>

<style scoped>
.statistics-tab {
  min-width: 0;
  color: #334155;
}

.statistics-content {
  min-width: 0;
  padding-bottom: 4px;
}

.statistics-intro,
.statistics-note,
.statistics-empty,
.statistics-status {
  margin: 0;
  color: #64748b;
  font-size: 12px;
  line-height: 1.5;
}

.statistics-intro {
  margin-bottom: 10px;
}

.statistics-note {
  margin-top: 2px;
}

.statistics-empty,
.statistics-status {
  margin-top: 8px;
}

.statistics-overview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 0 0 12px;
}

.statistics-overview > div {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-width: 0;
  padding: 9px 8px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
}

.statistics-overview dt {
  font-size: 11px;
  line-height: 1.3;
  color: #64748b;
}

.statistics-overview dd {
  margin: 4px 0 0;
  color: #0f172a;
  font-size: 17px;
  line-height: 1.2;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.statistics-types {
  margin-bottom: 10px;
}

.statistics-networks {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.statistics-network {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
}

h4 {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

h4 span {
  color: #64748b;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.statistics-network-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 2px 0;
  margin: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #0f172a;
  font: inherit;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.statistics-network-toggle strong {
  font-size: 13px;
  font-weight: 700;
}

.statistics-network-toggle:hover {
  background: #f8fafc;
}

.statistics-network-toggle.active {
  color: #1d4ed8;
}

.statistics-network-toggle:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.statistics-network-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #64748b;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.statistics-network-toggle.active .statistics-network-meta {
  color: #2563eb;
}

.statistics-network-chevron {
  width: 5px;
  height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: translateY(-1px) rotate(45deg);
  transition: transform 0.15s ease;
}

.statistics-network-toggle.active .statistics-network-chevron {
  transform: translateY(1px) rotate(225deg);
}

.statistics-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 6px;
  margin: 8px 0 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.statistics-counts > span,
.statistics-chip-btn {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: #f8fafc;
  color: #1e293b;
  font: inherit;
}

.statistics-chip-btn {
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.statistics-chip-btn:hover {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.statistics-chip-btn:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.statistics-counts > span em,
.statistics-chip-btn em {
  font-style: normal;
  color: #64748b;
  font-weight: 600;
}

.statistics-chip-btn:hover em {
  color: #2563eb;
}

.statistics-chip-btn.active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.statistics-chip-btn.active em {
  color: #dbeafe;
}

.statistics-levels {
  padding-top: 7px;
  border-top: 1px solid #f1f5f9;
}

.statistics-levels > span,
.statistics-level-btn {
  background: #eff6ff;
  color: #1e3a8a;
}

.statistics-levels > span em,
.statistics-level-btn em {
  color: #2563eb;
}

.statistics-level-btn.active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.statistics-level-btn.active em {
  color: #dbeafe;
}

.statistics-rankings-section {
  margin-top: 8px;
}

.statistics-section {
  margin-top: 8px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
  overflow: hidden;
}

.statistics-section summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  color: #0f172a;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  list-style: none;
  user-select: none;
}

.statistics-section summary::-webkit-details-marker {
  display: none;
}

.statistics-section summary::after {
  content: '';
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  margin-right: 2px;
  border-right: 1.5px solid #64748b;
  border-bottom: 1.5px solid #64748b;
  transform: translateY(-1px) rotate(45deg);
  transition: transform 0.16s ease;
}

.statistics-section[open] > summary::after {
  transform: translateY(2px) rotate(225deg);
}

.statistics-section summary:hover {
  background: #f8fafc;
}

.statistics-section summary:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: -2px;
}

.statistics-section-content {
  padding: 0 10px 10px;
}

.statistics-group {
  padding: 0 10px 10px;
}

.statistics-group + .statistics-group {
  padding-top: 10px;
  border-top: 1px solid #f1f5f9;
}

@media (max-width: 767px) {
  .statistics-overview {
    gap: 5px;
  }

  .statistics-overview > div {
    padding: 8px 6px;
  }

  .statistics-overview dt {
    font-size: 10.5px;
  }

  .statistics-overview dd {
    font-size: 15px;
  }

  .statistics-network {
    padding: 9px 10px;
  }

  .statistics-counts > span,
  .statistics-chip-btn {
    padding: 2px 6px;
    font-size: 11.5px;
  }

  .statistics-section summary {
    padding: 9px 10px;
  }

  .statistics-section-content,
  .statistics-group {
    padding-right: 8px;
    padding-left: 8px;
  }
}
</style>
