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
    <div class="train-metrics" style="margin-bottom: 0;" v-if="trainModelType">
      <span class="metric-badge">{{ trainModelType }}</span>
    </div>
    <div v-if="miniCalendar" class="train-mini-calendar">
      <div class="train-mini-calendar-header">
        <div class="train-mini-calendar-heading">
          <span class="train-mini-calendar-title">开行日历</span>
          <span class="train-mini-calendar-range">{{ miniCalendar.headerLabel }}</span>
        </div>
        <div class="train-mini-calendar-actions">
          <span v-if="operatingDates.length > 0" class="train-mini-calendar-count">共 {{ operatingDates.length }} 天</span>
          <button
            v-if="miniCalendar.canExpand"
            type="button"
            class="train-mini-calendar-toggle"
            :aria-expanded="showFullCalendar"
            @click="showFullCalendar = !showFullCalendar"
          >
            {{ showFullCalendar ? '收起' : '展开全部' }}
          </button>
        </div>
      </div>
      <div v-if="activeDate && queryDates.length === 0" class="train-mini-calendar-inactive">
        当前查询日期（{{ activeDate }}）不按此时刻表开行
      </div>
      <div class="train-mini-calendar-weekdays" aria-hidden="true">
        <span v-for="weekday in WEEKDAY_HEADERS" :key="weekday">{{ weekday }}</span>
      </div>
      <div class="train-mini-calendar-weeks" :class="{ 'is-expanded': showFullCalendar }">
        <div v-for="(week, weekIndex) in miniCalendar.weeks" :key="weekIndex" class="train-mini-calendar-week">
          <div
            v-for="cell in week"
            :key="cell.date"
            class="train-cal-cell"
            :class="{
              'is-outside': !cell.inDatasetRange,
              'is-operating': cell.isOperating,
              'is-in-transit': cell.isInTransitOrigin,
              'is-query-date': cell.isQueryDate,
            }"
            :title="cell.tooltip"
            :data-date="cell.date"
          >
            <span class="train-cal-day" :class="{ 'is-month-prefix': cell.showMonthPrefix }">
              {{ cell.showMonthPrefix ? `${cell.month}/${cell.day}` : cell.day }}
            </span>
            <span class="train-cal-dot" :class="{ 'is-visible': cell.isQueryDate }" aria-hidden="true"></span>
          </div>
        </div>
      </div>
      <div class="train-mini-calendar-legend" aria-hidden="true">
        <span class="train-cal-legend-item">
          <span class="train-cal-legend-swatch is-operating"></span>开行
        </span>
        <span class="train-cal-legend-item">
          <span class="train-cal-legend-swatch is-in-transit"></span>当日在途/始发
        </span>
        <span class="train-cal-legend-item">
          <span class="train-cal-legend-dot"></span>查询日
        </span>
      </div>
    </div>
    <div v-if="otherTimetables.length > 0" class="train-other-timetables">
      <div class="train-other-timetables-title">
        其他开行日期的不同时刻表（{{ otherTimetables.length }} 套）
      </div>
      <div class="train-other-timetables-list">
        <button
          v-for="variant in otherTimetables"
          :key="variant.trainId"
          type="button"
          class="train-card train-other-timetable-card"
          :class="{ highlight: mouseAt === variant.trainId }"
          :data-train-id="variant.trainId"
          @mouseenter="trainTableMouseEnterHandler(variant.trainId)"
          @mouseleave="handleAlternateMouseLeave"
          @click="showTrain(variant.trainId, true)"
        >
          <div class="train-other-timetable-top">
            <span class="train-other-timetable-dates">{{ variant.operatingDateSummary }}</span>
            <span v-if="variant.activeOnQueryDate" class="train-other-timetable-active-pill">
              {{ variant.queryDateSummary || '当日开行' }}
            </span>
          </div>
          <div class="train-other-timetable-route">
            <span>{{ normalizeDisplayName(variant.originStation) }}</span>
            <span class="train-other-timetable-arrow">→</span>
            <span>{{ normalizeDisplayName(variant.destinationStation) }}</span>
          </div>
          <div class="train-other-timetable-meta">
            <span>
              {{ formatTime(variant.departTime) }} 开 — {{ formatTime(variant.arriveTime) }}<sup v-if="getRelativeDayOffset(variant.departTime, variant.arriveTime) > 0" class="train-other-timetable-day">+{{ getRelativeDayOffset(variant.departTime, variant.arriveTime) }}</sup> 到
            </span>
            <span>· {{ variant.stopCount }} 站</span>
            <span>· {{ variant.durationShort }}</span>
            <span v-if="variant.trainModelType">· {{ variant.trainModelType }}</span>
          </div>
        </button>
      </div>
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
import { computed, ref, watch } from 'vue';
import { formatTime } from '../../../shared/formatters.ts';
import { buildTrainMiniCalendarView } from '../trainScheduleCalendar.ts';
import { getRelativeDayOffset, normalizeDisplayName } from './infoCardViewHelpers.ts';
import InfoCardHeader from './InfoCardHeader.vue';
import TimelineView from './TimelineView.vue';
import TrainNameText from './TrainNameText.vue';
import type {
  TrainAlternateScheduleItem,
  TrainQueryDateItem,
} from '../../../presentation/infoTypes.ts';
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
  activeDate?: string;
  availableDates?: readonly string[];
  queryDates?: readonly TrainQueryDateItem[];
  operatingDates?: readonly string[];
  otherTimetables?: readonly TrainAlternateScheduleItem[];
  mouseAt?: string | null;
  trainTableMouseEnterHandler: (_trainId: string) => void;
  trainTableMouseLeaveHandler: () => void;
  showTrain: (_trainReference: string, _zoom: boolean) => void | Promise<void>;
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
  activeDate: '',
  availableDates: () => [],
  queryDates: () => [],
  operatingDates: () => [],
  otherTimetables: () => [],
  mouseAt: null,
  temporaryRailgoComparison: null,
});

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'] as const;
const showFullCalendar = ref(false);
watch(() => props.operatingDates, () => {
  showFullCalendar.value = false;
});

const miniCalendar = computed(() => {
  if (props.queryDates.length === 0 && props.operatingDates.length === 0) return null;
  return buildTrainMiniCalendarView({
    ...(props.activeDate ? { activeDate: props.activeDate } : {}),
    queryOriginDates: props.queryDates.map((item) => item.originDate),
    operatingDates: props.operatingDates,
    availableDates: props.availableDates,
    expanded: showFullCalendar.value,
  });
});

const handleAlternateMouseLeave = (): void => {
  props.trainTableMouseLeaveHandler();
  props.rehighlightCurrentRoute();
};

/** TEMP_RAILGO_GEOMETRY：对照距离的展示精度与实际采样精度相称。 */
const comparisonDistance = (meters: number): string => meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters.toFixed(0)} m`;

const trainNameLabel = computed(() => normalizeDisplayName(props.trainName));
const trainOriginName = computed(() => normalizeDisplayName(props.schedule[0]?.station));
const trainDestinationName = computed(() => normalizeDisplayName(props.schedule[props.schedule.length - 1]?.station));
</script>

<style scoped>
.train-mini-calendar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  padding: 9px 10px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
}

.train-mini-calendar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.train-mini-calendar-heading {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.train-mini-calendar-title {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
}

.train-mini-calendar-range {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.train-mini-calendar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.train-mini-calendar-count {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.train-mini-calendar-toggle {
  padding: 0;
  border: none;
  background: transparent;
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.train-mini-calendar-toggle:hover {
  text-decoration: underline;
}

.train-mini-calendar-inactive {
  color: #b45309;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
}

.train-mini-calendar-weekdays {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 3px;
  text-align: center;
  font-size: 10px;
  font-weight: 600;
  color: #94a3b8;
}

.train-mini-calendar-weeks {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.train-mini-calendar-weeks.is-expanded {
  max-height: 224px;
  overflow-y: auto;
  padding-right: 2px;
}

.train-mini-calendar-week {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 3px;
}

.train-cal-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 30px;
  border: 1.5px solid transparent;
  border-radius: 6px;
  box-sizing: border-box;
  color: #94a3b8;
  user-select: none;
}

.train-cal-cell.is-outside {
  color: #cbd5e1;
}

.train-cal-cell.is-query-date:not(.is-operating) {
  color: #0f172a;
  font-weight: 700;
}

.train-cal-cell.is-operating {
  background: #dbeafe;
  color: #1e40af;
  font-weight: 600;
}

.train-cal-cell.is-in-transit {
  background: #bfdbfe;
  border-color: #2563eb;
  color: #1d4ed8;
  font-weight: 800;
}

.train-cal-day {
  font-size: 11px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.train-cal-day.is-month-prefix {
  font-size: 10px;
  letter-spacing: -0.02em;
}

.train-cal-dot {
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: transparent;
}

.train-cal-dot.is-visible {
  background: #1d4ed8;
}

.train-mini-calendar-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 2px;
  font-size: 10px;
  color: #64748b;
}

.train-cal-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.train-cal-legend-swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  box-sizing: border-box;
}

.train-cal-legend-swatch.is-operating {
  background: #dbeafe;
}

.train-cal-legend-swatch.is-in-transit {
  background: #bfdbfe;
  border: 1.5px solid #2563eb;
}

.train-cal-legend-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #1d4ed8;
}

.train-other-timetables {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}

.train-other-timetables-title {
  font-size: 12px;
  font-weight: 700;
  color: #334155;
}

.train-other-timetables-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.train-other-timetable-card {
  width: 100%;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  cursor: pointer;
}

.train-other-timetable-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.train-other-timetable-dates {
  font-size: 11px;
  font-weight: 700;
  color: #0369a1;
  background: #f0f9ff;
  padding: 1px 6px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
}

.train-other-timetable-active-pill {
  font-size: 10px;
  font-weight: 700;
  color: #1d4ed8;
  background: #dbeafe;
  padding: 1px 6px;
  border-radius: 999px;
}

.train-other-timetable-route {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

.train-other-timetable-arrow {
  color: #94a3b8;
}

.train-other-timetable-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 11px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.train-other-timetable-day {
  margin-left: 1px;
  font-size: 10px;
  font-weight: 700;
  color: #2563eb;
}

/* TEMP_RAILGO_GEOMETRY：随临时对照功能整体移除。 */
.temporary-railgo-comparison { display: grid; gap: 3px; margin: 8px 0; padding: 8px 10px; border-left: 3px solid #e11d48; background: rgb(225 29 72 / 6%); font-size: 12px; line-height: 1.6; }
</style>
