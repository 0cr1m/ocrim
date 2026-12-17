<template>
  <Teleport v-if="attributionTarget" :to="attributionTarget">
    <button
      type="button"
      class="train-statistics-trigger"
      aria-haspopup="dialog"
      aria-controls="train-statistics-dialog"
      :disabled="!trains"
      :title="trains ? '查看当前数据的列车统计' : '车次加载完成后可查看统计'"
      @click="open"
    >列车统计</button>
  </Teleport>

  <Teleport to="body">
    <dialog
      id="train-statistics-dialog"
      ref="dialogRef"
      class="train-statistics-dialog"
      aria-labelledby="train-statistics-title"
      @close="onClose"
      @scroll.passive="rememberScroll"
      @click="closeOnBackdrop"
    >
      <header class="statistics-header">
        <h2 id="train-statistics-title">列车统计</h2>
        <DialogCloseButton label="关闭列车统计" @close="dialogRef?.close()" />
      </header>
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
            <div v-for="network in classificationNetworks" :key="network.network" class="statistics-network" :data-network="network.network">
              <h4>{{ network.network }} <span>{{ formatNumber(network.trainCount) }} 趟</span></h4>
              <p v-if="network.prefixes.length" class="statistics-counts">
                <span v-for="item in network.prefixes" :key="item.code" :data-service-code="item.code">{{ serviceLabel(item.code) }} {{ formatNumber(item.count) }}</span>
              </p>
              <p v-if="network.levels.length" class="statistics-counts">
                <span v-for="item in network.levels" :key="item.code" :data-service-code="item.code">{{ serviceLabel(item.code) }} {{ formatNumber(item.count) }}</span>
              </p>
            </div>
          </div>
        </section>

        <details class="statistics-section statistics-stations">
          <summary>车次数量</summary>
          <div class="statistics-section-content">
            <p class="statistics-note">同一车次重复停靠同一站只计一趟，同名异站分别统计。</p>
            <StatisticsRanking ranking-id="statistics-stations" :columns="stationColumns" :preview-count="10" unit="趟" @select="emit('select-station', $event)" />
            <p v-if="!statistics.stations.length" class="statistics-empty">暂无停站记录。</p>
          </div>
        </details>

        <section aria-label="车次与区间排行" class="statistics-rankings-section">
          <details v-for="metric in METRICS" :key="metric.key" class="statistics-section statistics-metric">
            <summary>{{ metric.label }}</summary>
            <div v-if="metric.key === 'stopCount' || metric.key === 'reversalCount'" class="statistics-section-content">
              <StatisticsRanking :ranking-id="`statistics-${metric.key}`" :columns="groupRankingColumns(metric.key)" :unit="metric.unit" @select="emit('select-train', $event)" />
            </div>
            <template v-else>
              <div v-for="group in statistics.groups" :key="group.highSpeed" class="statistics-group">
                <h4>{{ group.highSpeed === 1 ? '高速' : '普速' }} <span>{{ formatNumber(group.trainCount) }} 趟</span></h4>
                <StatisticsRanking :ranking-id="`statistics-${metric.key}-${group.highSpeed}`"
                  :unit="metric.unit" :columns="[
                    { key: 'highest', label: metric.highest, entries: rankingRows(group.rankings[metric.key].highest) },
                    { key: 'lowest', label: metric.lowest, entries: rankingRows(group.rankings[metric.key].lowest) },
                  ]" @select="emit('select-train', $event)" />
              </div>
            </template>
          </details>
        </section>
      </div>
      <p v-else class="statistics-content" role="status">车次数据尚未就绪，加载完成后显示统计。</p>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { TrainsCore } from '../../../core/index.ts';
import { analyzeTrainStatistics } from '../../../core/analysis.ts';
import type { TrainStatisticEntry, TrainStatisticMetric } from '../../../core/analysis.ts';
import { TRAIN_SERVICE_FILTER_OPTIONS } from '../../presentation/trainService.ts';
import StatisticsRanking from './StatisticsRanking.vue';
import DialogCloseButton from '../../shared/components/DialogCloseButton.vue';

const props = defineProps<{ trains: TrainsCore | null; attributionTarget: HTMLElement | null }>();
const visible = defineModel<boolean>('visible', { default: false });
const emit = defineEmits<{ 'select-train': [trainId: string]; 'select-station': [stationId: string] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
const hasOpened = ref(false);
let scrollTop = 0;
const statistics = computed(() => hasOpened.value && props.trains
  ? analyzeTrainStatistics(props.trains.trainsMap.values(), { rankingLimit: 50, stationLimit: 50 }) : null);
watch(visible, (show) => {
  const dialog = dialogRef.value;
  if (!dialog) return;
  if (show) {
    hasOpened.value = true;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = scrollTop;
  } else if (dialog.open) {
    scrollTop = dialog.scrollTop;
    dialog.close();
  }
}, { flush: 'post' });
const serviceOrder = new Map<string, number>(TRAIN_SERVICE_FILTER_OPTIONS.map((option, index) => [option.key, index]));
const classificationNetworks = computed(() => (statistics.value?.networks ?? []).map(network => ({
  ...network,
  prefixes: [...network.prefixes].sort((left, right) => compareServiceOrder(left.code, right.code)),
  levels: [...network.levels].sort((left, right) => compareServiceOrder(left.code, right.code)),
})).sort((left, right) => compareServiceOrder(left.network, right.network)));
const stationColumns = computed(() => [{
  key: 'all', label: '',
  entries: (statistics.value?.stations ?? []).map(station => ({ key: station.stationId, reference: station.stationId, name: station.stationName,
    title: `${station.stationName} · ${station.stationId}`, value: formatNumber(station.trainCount) })),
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

function formatNumber(value: number): string { return numberFormat.format(value); }
function compareServiceOrder(left: string, right: string): number {
  return (serviceOrder.get(left) ?? serviceOrder.size) - (serviceOrder.get(right) ?? serviceOrder.size)
    || left.localeCompare(right);
}
function rankingRows(entries: TrainStatisticEntry[]) {
  return entries.map(entry => ({
    key: `${entry.trainId}:${entry.segmentIndex}`, reference: entry.trainId, name: entry.trainName, title: `${entry.trainName} · ${entry.trainId}`,
    value: formatNumber(entry.value), caption: `${entry.fromStation} → ${entry.toStation}`,
  }));
}
function groupRankingColumns(metric: TrainStatisticMetric) {
  return (statistics.value?.groups ?? []).map(group => ({
    key: String(group.highSpeed), label: group.highSpeed === 1 ? '高速' : '普速', entries: rankingRows(group.rankings[metric].highest),
  }));
}
function serviceLabel(code: string): string {
  if (code === 'O') return '其它';
  if (code === 'DJ') return '动集';
  return TRAIN_SERVICE_FILTER_OPTIONS.find(option => option.key === code)?.label || code;
}
function open(): void {
  if (!props.trains || dialogRef.value?.open) return;
  visible.value = true;
}
function onClose(): void {
  if (dialogRef.value?.open) return;
  if (visible.value) {
    hasOpened.value = false;
    scrollTop = 0;
  }
  visible.value = false;
}
function rememberScroll(): void {
  if (dialogRef.value?.open) scrollTop = dialogRef.value.scrollTop;
}
function closeOnBackdrop(event: MouseEvent): void {
  const dialog = dialogRef.value;
  if (!dialog || event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
}
</script>

<style scoped>
.train-statistics-dialog {
  width: min(800px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px - var(--safe-area-top) - var(--safe-area-bottom));
  margin: auto;
  padding: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
  border: 1px solid #e2e8f0;
  border-radius: 18px;
  background: #fff;
  color: #334155;
  font: 14px/1.6 system-ui, sans-serif;
  box-shadow: 0 20px 64px rgba(15, 23, 42, 0.25);
}
.train-statistics-dialog::backdrop { background: rgba(15, 23, 42, 0.35); }
.statistics-header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 22px; border-bottom: 1px solid #e2e8f0; background: #fff; }
.statistics-header h2 { color: #0f172a; font-size: 18px; }
summary:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
.statistics-content { padding: 18px 22px 24px; }
.statistics-intro, .statistics-note, .statistics-empty { color: #64748b; }
.statistics-note, .statistics-empty { font-size: 12px; }
.statistics-overview { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 16px 0 24px; }
.statistics-overview > div { padding: 12px; border-radius: 10px; background: #f1f5f9; }
.statistics-overview dt { font-size: 12px; color: #64748b; }
.statistics-overview dd { margin: 3px 0 0; color: #0f172a; font-size: 22px; font-weight: 650; font-variant-numeric: tabular-nums; }
section { margin-top: 24px; }
.statistics-rankings-section { margin-top: 10px; }
h4 span { margin-left: 6px; color: #64748b; font-size: 12px; font-weight: 400; }
h4 { font-size: 14px; color: #334155; }
.statistics-networks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: 10px; }
.statistics-network { padding: 12px; border: 1px solid #e2e8f0; border-radius: 10px; }
.statistics-counts { display: flex; flex-wrap: wrap; gap: 5px 14px; margin-top: 8px; font-size: 12px; font-variant-numeric: tabular-nums; }
.statistics-section { margin-top: 10px; border: 1px solid #e2e8f0; border-radius: 10px; }
.statistics-section summary { padding: 12px 14px; color: #0f172a; font-weight: 600; cursor: pointer; }
.statistics-section-content { padding: 0 14px 16px; }
.statistics-group { padding: 0 14px 16px; }
.statistics-group + .statistics-group { padding-top: 14px; border-top: 1px solid #f1f5f9; }
@media (min-width: 768px) {
  .train-statistics-dialog {
    width: min(1120px, calc(100vw - 64px));
    height: min(860px, calc(100vh - 48px));
    height: min(860px, calc(100dvh - 48px - var(--safe-area-top) - var(--safe-area-bottom)));
    scrollbar-gutter: stable;
  }
}
@media (max-width: 540px) {
  .statistics-header { padding: 14px 16px; }
  .statistics-content { padding: 14px 10px 20px; }
  .statistics-overview > div { padding: 10px 6px; }
  .statistics-overview dt { font-size: 11px; }
  .statistics-overview dd { font-size: 19px; }
  .statistics-section-content, .statistics-group { padding-right: 8px; padding-left: 8px; }
}
</style>
