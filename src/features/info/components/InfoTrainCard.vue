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
      <div class="info-card-header train-heading-top">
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
    </InfoCardHeader>
    <button
      type="button"
      class="train-highlight-trigger train-heading-bottom"
      :aria-label="`恢复 ${trainOriginName} 至 ${trainDestinationName} 线路高亮`"
      @click="rehighlightCurrentRoute"
    >
      <span class="train-origin">{{ trainOriginName }}</span>
      — <span class="train-destination">{{ trainDestinationName }}</span>
    </button>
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
    <div
      v-if="trainModelType"
      class="train-metrics train-metrics-secondary"
    >
      <span class="metric-badge">{{ trainModelType }}</span>
    </div>
    <section v-if="hasOperatingScheduleSection" class="train-operating-section" aria-label="开行日期与时刻表">
      <button
        type="button"
        class="train-operating-toggle"
        :class="{ active: showOperatingSection }"
        :aria-expanded="showOperatingSection"
        :aria-label="showOperatingSection ? '隐藏开行日期' : '显示开行日期'"
        :title="showOperatingSection ? '收起开行日期与其他时刻表' : '展开开行日期与其他时刻表'"
        @click="showOperatingSection = !showOperatingSection"
      >
        <span class="train-operating-toggle-main">
          <svg viewBox="0 0 16 16" class="train-operating-toggle-icon" aria-hidden="true">
            <rect x="2" y="3.25" width="12" height="10.75" rx="2" fill="none" stroke="currentColor" stroke-width="1.35" />
            <path d="M5.25 1.75v2.5M10.75 1.75v2.5M2 6.5h12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
          </svg>
          <span class="train-operating-toggle-title">开行日期</span>
          <span v-if="miniCalendar?.summaryLabel" class="train-operating-toggle-summary">{{ miniCalendar.summaryLabel }}</span>
          <span v-if="otherTimetables.length > 0" class="train-operating-toggle-extra">+{{ otherTimetables.length }} 套</span>
        </span>
        <span class="train-operating-chevron" :class="{ 'is-expanded': showOperatingSection }" aria-hidden="true"></span>
      </button>
      <div v-if="miniCalendar && activeDate && queryDates.length === 0" class="train-mini-calendar-inactive">
        当前查询日期（{{ activeDate }}）不按此时刻表开行
      </div>
      <div v-if="showOperatingSection" class="train-operating-body">
        <div v-if="miniCalendar" class="train-mini-calendar">
          <div class="train-mini-calendar-header">
            <div class="train-mini-calendar-heading">
              <span class="train-mini-calendar-range">{{ miniCalendar.headerLabel }}</span>
              <span v-if="miniCalendar.hasHiddenCarryOverOrigin" class="train-mini-calendar-carryover">含前日在途</span>
            </div>
            <button
              v-if="miniCalendar.canExpand"
              type="button"
              class="train-mini-calendar-toggle"
              :aria-expanded="showFullCalendar"
              @click="showFullCalendar = !showFullCalendar"
            >
              {{ showFullCalendar ? '收起' : '展开' }}
              <span class="train-mini-calendar-chevron" :class="{ 'is-expanded': showFullCalendar }" aria-hidden="true"></span>
            </button>
          </div>
          <div class="train-mini-calendar-weekdays" aria-hidden="true">
            <span v-for="weekday in WEEKDAY_HEADERS" :key="weekday">{{ weekday }}</span>
          </div>
          <div class="train-mini-calendar-weeks" :class="{ 'is-expanded': showFullCalendar }">
            <div v-for="(week, weekIndex) in miniCalendar.weeks" :key="weekIndex" class="train-mini-calendar-week">
              <button
                v-for="cell in week"
                :key="cell.date"
                type="button"
                class="train-cal-cell"
                :class="{
                  'is-outside': !cell.inDatasetRange,
                  'is-operating': cell.isOperating,
                  'is-op-start': cell.isOperatingStart,
                  'is-op-end': cell.isOperatingEnd,
                  'is-in-transit': cell.isInTransitOrigin,
                  'is-query-date': cell.isQueryDate,
                  'is-interactive': cell.inDatasetRange && canSelectCalendarDate,
                }"
                :disabled="!cell.inDatasetRange || !canSelectCalendarDate"
                :aria-current="cell.isQueryDate ? 'date' : undefined"
                :title="cell.inDatasetRange && canSelectCalendarDate ? `${cell.tooltip}（点击切换到该日）` : cell.tooltip"
                :data-date="cell.date"
                @click="handleCalendarDateClick(cell.date, cell.inDatasetRange)"
              >
                <span class="train-cal-day" :class="{ 'is-month-prefix': cell.showMonthPrefix }">
                  {{ cell.showMonthPrefix ? `${cell.month}/${cell.day}` : cell.day }}
                </span>
                <span class="train-cal-dot" :class="{ 'is-visible': cell.isQueryDate }" aria-hidden="true"></span>
              </button>
            </div>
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
      </div>
    </section>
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
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  selectTrainDate?: (_date: string) => void | Promise<void>;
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
  defaultTrainDate: null,
  isDatePickerOpen: false,
});

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'] as const;
const showOperatingSection = ref(false);
const showFullCalendar = ref(false);
watch(() => props.operatingDates, () => {
  showFullCalendar.value = false;
});
const canSelectCalendarDate = computed(() => (
  Boolean(props.selectTrainDate) && props.availableDates.length > 1
));
const handleCalendarDateClick = (date: string, inDatasetRange: boolean): void => {
  if (!inDatasetRange || !props.selectTrainDate || props.availableDates.length <= 1) return;
  void props.selectTrainDate(date);
};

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

const hasOperatingScheduleSection = computed(() => (
  Boolean(miniCalendar.value) || props.otherTimetables.length > 0
));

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
.train-metrics-secondary {
  margin-bottom: 0;
}

.train-operating-section {
  margin: 8px 0 4px;
  border-top: 1px solid #eef2f6;
  border-bottom: 1px solid #eef2f6;
}

.train-operating-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #334155;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.train-operating-toggle:hover,
.train-operating-toggle:focus-visible {
  background: #f8fafc;
  outline: none;
}

.train-operating-toggle:focus-visible {
  box-shadow: inset 0 0 0 1.5px #93c5fd;
}

.train-operating-toggle-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.train-operating-toggle-icon {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: #64748b;
  transition: color 0.14s ease;
}

.train-operating-toggle.active .train-operating-toggle-icon,
.train-operating-toggle:hover .train-operating-toggle-icon {
  color: #2563eb;
}

.train-operating-toggle-title {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
  color: #1e293b;
}

.train-operating-toggle-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.train-operating-toggle-extra {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 999px;
  background: #eff6ff;
  color: #2563eb;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}

.train-operating-chevron {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  margin-right: 2px;
  border-right: 1.5px solid #94a3b8;
  border-bottom: 1.5px solid #94a3b8;
  transform: translateY(-1px) rotate(45deg);
  transition: transform 0.16s ease, border-color 0.14s ease;
}

.train-operating-toggle:hover .train-operating-chevron,
.train-operating-toggle.active .train-operating-chevron {
  border-color: #2563eb;
}

.train-operating-chevron.is-expanded {
  transform: translateY(2px) rotate(225deg);
}

.train-operating-body {
  padding: 2px 0 8px;
}

.train-mini-calendar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 0;
  padding: 2px 0 0;
  background: transparent;
}

.train-mini-calendar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
}

.train-mini-calendar-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px 6px;
  min-width: 0;
  line-height: 1.3;
}

.train-mini-calendar-range {
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.train-mini-calendar-carryover {
  padding: 0 5px;
  border-radius: 999px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}

.train-mini-calendar-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 5px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #3b82f6;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.train-mini-calendar-toggle:hover,
.train-mini-calendar-toggle:focus-visible {
  background: #eff6ff;
  color: #1d4ed8;
  outline: none;
}

.train-mini-calendar-chevron {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: translateY(-1px) rotate(45deg);
  transition: transform 0.16s ease;
}

.train-mini-calendar-chevron.is-expanded {
  transform: translateY(1.5px) rotate(225deg);
}

.train-mini-calendar-inactive {
  padding: 0 4px 6px;
  color: #b45309;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
}

.train-mini-calendar-weekdays {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  text-align: center;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1.2;
  color: #94a3b8;
}

.train-mini-calendar-weeks {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.train-mini-calendar-weeks.is-expanded {
  max-height: 212px;
  overflow-y: auto;
  padding: 3px 2px 4px 0;
  scrollbar-width: thin;
  mask-image: linear-gradient(to bottom, transparent 0, #000 6px, #000 calc(100% - 8px), transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 6px, #000 calc(100% - 8px), transparent 100%);
}

.train-mini-calendar-week {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 0;
}

.train-cal-cell {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  box-sizing: border-box;
  font: inherit;
  color: #94a3b8;
  user-select: none;
  cursor: default;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.train-cal-cell::before {
  content: '';
  position: absolute;
  inset: 1.5px;
  border-radius: 6px;
  border: 1.25px solid transparent;
  background: transparent;
  pointer-events: none;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.train-cal-cell.is-interactive {
  cursor: pointer;
}

.train-cal-cell.is-interactive:hover,
.train-cal-cell.is-interactive:focus-visible {
  outline: none;
}

.train-cal-cell.is-interactive:not(.is-in-transit):hover::before,
.train-cal-cell.is-interactive:not(.is-in-transit):focus-visible::before {
  border-color: #93c5fd;
}

.train-cal-cell.is-interactive:not(.is-operating):hover::before,
.train-cal-cell.is-interactive:not(.is-operating):focus-visible::before {
  background: #eff6ff;
}

.train-cal-cell.is-interactive:not(.is-operating):hover {
  color: #1d4ed8;
}

.train-cal-cell.is-outside {
  color: #cbd5e1;
  opacity: 0.65;
}

.train-cal-cell.is-query-date:not(.is-operating) {
  color: #0f172a;
  font-weight: 700;
}

.train-cal-cell.is-operating {
  background: #eaf3ff;
  color: #1e40af;
  font-weight: 600;
}

.train-cal-cell.is-operating.is-op-start {
  border-top-left-radius: 7px;
  border-bottom-left-radius: 7px;
}

.train-cal-cell.is-operating.is-op-end {
  border-top-right-radius: 7px;
  border-bottom-right-radius: 7px;
}

.train-cal-cell.is-in-transit {
  color: #1d4ed8;
  font-weight: 800;
}

.train-cal-cell.is-in-transit::before {
  border-color: #3b82f6;
  background: rgba(219, 234, 254, 0.72);
}

.train-cal-day {
  position: relative;
  z-index: 1;
  font-size: 11.5px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.train-cal-day.is-month-prefix {
  font-size: 10px;
  letter-spacing: -0.02em;
}

.train-cal-dot {
  position: absolute;
  bottom: 2.5px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1;
  width: 3.5px;
  height: 3.5px;
  border-radius: 999px;
  background: transparent;
  pointer-events: none;
}

.train-cal-dot.is-visible {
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
