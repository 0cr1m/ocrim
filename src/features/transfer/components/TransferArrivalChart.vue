<template>
  <div ref="containerRef" class="arrival-chart">
    <svg :viewBox="`0 0 ${width} ${height}`" role="img" aria-labelledby="arrival-chart-title arrival-chart-description"
      @pointerdown="selectPointerTime" @pointermove="movePointer">
      <title id="arrival-chart-title">全天出发时间与最早到达耗时</title>
      <desc id="arrival-chart-description">横轴为 00:00 至 23:59，纵轴为包含等车的到达耗时。下降段斜率为负一，竖直上跳表示错过班次。</desc>
      <text :x="left" y="18" class="arrival-axis-title">到达耗时</text>
      <g v-for="tick in yTicks" :key="tick">
        <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" class="arrival-grid" />
        <text :x="left - 8" :y="y(tick) + 4" text-anchor="end" class="arrival-tick">{{ axisDuration(tick) }}</text>
      </g>
      <g v-for="tick in xTicks" :key="tick">
        <line :x1="x(tick)" :x2="x(tick)" :y1="top" :y2="height - bottom" class="arrival-grid" />
        <text :x="x(tick)" :y="height - bottom + 21" :text-anchor="tick === 0 ? 'start' : tick === 1439 ? 'end' : 'middle'" class="arrival-tick">{{ formatTime(tick) }}</text>
      </g>
      <path :d="path" class="arrival-time-line" fill="none" />
      <line :x1="x(selected)" :x2="x(selected)" :y1="top" :y2="height - bottom" class="arrival-crosshair" />
      <circle v-if="arrival !== null" :cx="x(selected)" :cy="y(arrival - selected)" r="4" class="arrival-selected" />
      <text :x="left + plotWidth / 2" :y="height - 5" text-anchor="middle" class="arrival-axis-title">出发时间</text>
    </svg>
    <label class="arrival-slider-label" for="arrival-departure-minute">查看出发时刻 <strong>{{ formatTime(selected) }}</strong></label>
    <input id="arrival-departure-minute" v-model.number="selected" type="range" min="0" max="1439" step="1" :aria-valuetext="formatTime(selected)" />
    <dl v-if="arrival !== null" class="arrival-readout" aria-live="polite">
      <div><dt>出发时间</dt><dd>{{ formatTime(selected) }}</dd></div>
      <div><dt>最早到达</dt><dd>{{ arrivalClock(arrival) }}</dd></div>
      <div><dt>到达耗时</dt><dd>{{ durationText(arrival - selected) }}</dd></div>
    </dl>
    <p v-else-if="props.ranges.length > 0" class="arrival-readout-empty" aria-live="polite">
      {{ formatTime(selected) }} 后在当前开行日历范围内无可用换乘方案
    </p>
    <section v-if="journeyTimelines.some(timeline => timeline.length)" class="arrival-journey" aria-label="中转方案">
      <h3>中转方案</h3>
      <div class="arrival-journey-layout" :style="{ height: journeyHeight ? `${journeyHeight}px` : undefined }">
        <TimelineView :items="journeyTimeline" class="arrival-current-journey" mode="transfer" read-only />
        <div v-if="measuringJourneys" ref="journeySizerRef" class="arrival-journey-sizer" aria-hidden="true" inert>
          <TimelineView v-for="(timeline, index) in journeyTimelines" :key="index" :items="timeline" mode="transfer" read-only />
        </div>
      </div>
    </section>
    <p class="arrival-chart-note">00:00–23:59 任意分钟出发的最早到达耗时，包含等车与中转。多日时刻表按各日实际开行计划计算（旧单日时刻表按每日重复计算），行程至少乘坐一趟列车。下降线段表示等待同一到达班次，竖线上跳表示错过班次；竖线下端对应最后可赶车的分钟。可点击图表或拖动滑块查看。</p>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { MinimalTransferTimeRange } from '../../../../core/index.ts';
import { buildArrivalTimeChartPoints, buildArrivalJourneyTimeline } from '../arrivalTimeChart.ts';
import { formatTime } from '../../../shared/formatters.ts';
import TimelineView from '../../info/components/TimelineView.vue';

const props = defineProps<{ ranges: readonly MinimalTransferTimeRange[] }>();
const containerRef = ref<HTMLElement | null>(null);
const width = ref(760);
const selected = ref(0);
const journeySizerRef = ref<HTMLElement | null>(null);
const measuringJourneys = ref(true);
const journeyHeight = ref(0);
const height = 330;
const right = 8, top = 32, bottom = 52;
const left = computed(() => Math.max(28, ...yTicks.value.map(tick => axisDuration(tick).length * 6 + 8)));
const plotWidth = computed(() => width.value - left.value - right);
const points = computed(() => buildArrivalTimeChartPoints(props.ranges));
const scale = computed(() => {
  const maximum = Math.max(1, ...points.value.map(point => point.duration));
  const step = [15, 30, 60, 120, 180, 240, 360, 720, 1440].find(value => value >= maximum / 4)
    ?? Math.ceil(maximum / (4 * 1440)) * 1440;
  return { step, maximum: Math.ceil(maximum / step) * step };
});
const xTicks = computed(() => width.value < 440 ? [0, 720, 1439] : [0, 360, 720, 1080, 1439]);
const yTicks = computed(() => Array.from({ length: scale.value.maximum / scale.value.step + 1 }, (_, index) => index * scale.value.step));
const x = (minute: number) => left.value + minute / 1439 * plotWidth.value;
const y = (duration: number) => height - bottom - duration / scale.value.maximum * (height - bottom - top);
const path = computed(() => points.value.map((point, index) => `${index ? 'L' : 'M'}${x(point.departure)},${y(point.duration)}`).join(' '));
const selectedRangeIndex = computed(() => props.ranges.findIndex(range => selected.value >= range.departL && selected.value <= range.departR));
const selectedRange = computed(() => props.ranges[selectedRangeIndex.value]);
const arrival = computed(() => selectedRange.value?.arrive ?? null);
const journeyTimelines = computed(() => props.ranges.map(range => buildArrivalJourneyTimeline(range.journey ?? [], durationText)));
const journeyTimeline = computed(() => journeyTimelines.value[selectedRangeIndex.value] ?? []);
let observer: ResizeObserver | null = null;
let observedWidth = 0, measureRevision = 0;

/** 打开或改变宽度时测量所有方案，随后移除测量节点；拖动出发时间不再改变窗口高度。 */
async function measureJourneyHeight(): Promise<void> {
  const revision = ++measureRevision;
  measuringJourneys.value = true;
  await nextTick();
  if (revision !== measureRevision) return;
  const measured = journeySizerRef.value?.getBoundingClientRect().height;
  if (measured) journeyHeight.value = Math.ceil(measured);
  measuringJourneys.value = false;
}
watch(() => props.ranges, measureJourneyHeight, { flush: 'post' });
onMounted(() => {
  observer = new ResizeObserver(entries => {
    const value = entries[0]?.contentRect.width;
    if (!value || value === observedWidth) return;
    observedWidth = value;
    width.value = Math.max(240, value);
    void measureJourneyHeight();
  });
  if (containerRef.value) observer.observe(containerRef.value);
});
onBeforeUnmount(() => { measureRevision++; observer?.disconnect(); });

function axisDuration(minutes: number): string {
  return minutes === 0 ? '0' : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}
function durationText(minutes: number): string {
  const hours = Math.floor(minutes / 60), remaining = Math.round(minutes % 60);
  return hours ? `${hours}h${remaining ? `${remaining}m` : ''}` : `${remaining}m`;
}
function arrivalClock(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  return `${days > 0 ? `+${days}天 ` : ''}${formatTime(minutes % 1440)}`;
}
function selectPointerTime(event: PointerEvent): void {
  const bounds = event.currentTarget instanceof SVGSVGElement ? event.currentTarget.getBoundingClientRect() : null;
  if (!bounds) return;
  const relative = (event.clientX - bounds.left) * width.value / bounds.width;
  selected.value = Math.max(0, Math.min(1439, Math.round((relative - left.value) / plotWidth.value * 1439)));
}
function movePointer(event: PointerEvent): void {
  if (event.pointerType === 'mouse' || event.buttons === 1) selectPointerTime(event);
}
</script>

<style scoped>
.arrival-chart { min-width: 0; }
svg { display: block; width: 100%; touch-action: pan-y; cursor: crosshair; }
.arrival-grid { stroke: #e2e8f0; stroke-width: 1; }
.arrival-tick { fill: #64748b; font-size: 11px; }
.arrival-axis-title { fill: #334155; font-size: 12px; }
.arrival-time-line { stroke: #2563eb; stroke-width: 2; stroke-linejoin: bevel; }
.arrival-crosshair { stroke: #94a3b8; stroke-width: 1; stroke-dasharray: 4 4; pointer-events: none; }
.arrival-selected { fill: #fff; stroke: #1d4ed8; stroke-width: 2; pointer-events: none; }
.arrival-slider-label { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; color: #64748b; }
.arrival-slider-label strong { color: #0f172a; font-variant-numeric: tabular-nums; }
input[type="range"] { width: 100%; margin: 12px 0; accent-color: #2563eb; }
.arrival-readout { display: flex; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; white-space: nowrap; }
.arrival-readout > div { display: flex; align-items: baseline; gap: 6px; }
.arrival-readout dt { font-size: 11px; color: #64748b; }
.arrival-readout dd { margin: 0; color: #0f172a; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.arrival-readout-empty { margin: 0; padding: 8px 0; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 12px; }
.arrival-journey { margin-top: 16px; }
.arrival-journey h3 { font-size: 14px; color: #0f172a; }
.arrival-journey-layout { position: relative; display: grid; }
.arrival-current-journey { align-self: start; }
.arrival-journey-sizer { position: absolute; top: 0; right: 0; left: 0; display: grid; visibility: hidden; pointer-events: none; }
.arrival-journey-sizer > * { grid-area: 1 / 1; }
.arrival-chart-note { margin-top: 14px; color: #64748b; font-size: 12px; }
@media (max-width: 440px) {
  .arrival-readout { gap: 5px; }
  .arrival-readout > div { gap: 3px; }
  .arrival-readout dt { font-size: 9px; }
  .arrival-readout dd { font-size: 10px; }
}
</style>
