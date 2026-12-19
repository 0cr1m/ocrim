<template>
  <div
    v-if="visible"
    id="date-picker-panel"
    ref="panelRef"
    class="date-picker-panel"
    :class="`is-anchor-${anchor}`"
    role="dialog"
    aria-label="选择开行日期"
    data-map-occlusion
    @click.stop
  >
    <div class="date-picker-header">
      <div class="date-picker-title">选择开行日期</div>
      <button
        type="button"
        class="date-picker-close"
        aria-label="关闭日期选择"
        title="关闭"
        @click="closeDatePicker"
      >
        <svg viewBox="0 0 24 24" class="date-picker-close-icon" aria-hidden="true">
          <path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
        </svg>
      </button>
    </div>

    <div class="date-calendar-nav">
      <button
        type="button"
        class="date-nav-btn"
        :disabled="!canGoPrevMonth"
        aria-label="上一月"
        @click="stepDisplayedMonth(-1)"
      >
        ‹
      </button>
      <div class="date-month-label">{{ displayedMonthLabel }}</div>
      <button
        type="button"
        class="date-nav-btn"
        :disabled="!canGoNextMonth"
        aria-label="下一月"
        @click="stepDisplayedMonth(1)"
      >
        ›
      </button>
    </div>

    <div class="date-calendar-weekdays" aria-hidden="true">
      <span v-for="label in CALENDAR_WEEKDAY_LABELS" :key="label" class="date-weekday-cell">{{ label }}</span>
    </div>

    <div class="date-calendar-grid" role="grid" :aria-label="displayedMonthLabel">
      <template v-for="cell in calendarMonthCells" :key="cell.key">
        <span v-if="cell.date === null" class="date-cell-spacer" aria-hidden="true"></span>
        <button
          v-else
          type="button"
          class="date-cell-btn"
          :class="{
            'is-available': cell.available,
            'is-recommended': cell.recommended,
            'is-rec-start': cell.recStart,
            'is-rec-end': cell.recEnd,
            'is-active': cell.date === activeTrainDate,
            'is-today': cell.date === todayIsoDate,
          }"
          :data-date="cell.date"
          :disabled="!cell.available || isSwitchingColorScheme"
          :aria-pressed="cell.date === activeTrainDate"
          :aria-current="cell.date === activeTrainDate ? 'date' : undefined"
          @click="handleDateClick(cell.date)"
        >
          <span class="date-cell-label">{{ cell.day }}</span>
          <span v-if="cell.date === todayIsoDate" class="date-cell-today-dot" aria-hidden="true"></span>
        </button>
      </template>
    </div>

    <div v-if="recommendedRangeNote || availableRangeSummary" class="date-picker-footer">
      <div v-if="recommendedRangeNote" class="date-footer-row date-recommended-note">
        <span class="date-footer-swatch is-recommended" aria-hidden="true"></span>
        <span>{{ recommendedRangeNote }}</span>
      </div>
      <div v-if="availableRangeSummary" class="date-footer-row date-range-hint">
        <span class="date-footer-swatch is-available" aria-hidden="true"></span>
        <span>{{ availableRangeSummary }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  CALENDAR_WEEKDAY_LABELS,
  buildCalendarMonthCells,
  compareYearMonth,
  getLocalTodayIsoDate,
  parseIsoDate,
  resolveAvailableMonthBounds,
  resolveRecommendedDateRange,
  shiftYearMonth,
  type YearMonth,
} from '../dateCalendar.ts';

interface DatePickerDialogProps {
  visible: boolean;
  anchor?: 'search' | 'layer' | 'train';
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  dataFetchDate?: string | null;
  availableTrainDates?: readonly string[];
  isSwitchingColorScheme?: boolean;
  closeDatePicker: () => void;
  selectTrainDate: (_date: string) => void | Promise<void>;
}

const props = withDefaults(defineProps<DatePickerDialogProps>(), {
  anchor: 'search',
  activeTrainDate: null,
  defaultTrainDate: null,
  dataFetchDate: null,
  availableTrainDates: () => [],
  isSwitchingColorScheme: false,
});

const panelRef = ref<HTMLElement | null>(null);
const displayedMonth = ref<YearMonth>({ year: 2026, month: 1 });
const todayIsoDate = ref<string>(getLocalTodayIsoDate());

const availableDates = computed<readonly string[]>(() => props.availableTrainDates ?? []);
const availableDateSet = computed(() => new Set(availableDates.value));
const monthBounds = computed(() => resolveAvailableMonthBounds(availableDates.value));
const highlightStartDate = computed(() => (
  props.dataFetchDate?.trim()
  || props.defaultTrainDate?.trim()
  || props.activeTrainDate?.trim()
  || null
));
const recommendedDateRange = computed(() => resolveRecommendedDateRange(
  highlightStartDate.value,
  availableDates.value,
));
const displayedMonthLabel = computed(() => `${displayedMonth.value.year} 年 ${displayedMonth.value.month} 月`);

const isRecommendedDate = (date: string, available: boolean): boolean => {
  if (!available) return false;
  const range = recommendedDateRange.value;
  return Boolean(range && date >= range.start && date <= range.end);
};

const calendarMonthCells = computed(() => {
  const baseCells = buildCalendarMonthCells(
    displayedMonth.value.year,
    displayedMonth.value.month,
    availableDateSet.value,
  );
  const recommendedFlags = baseCells.map((cell) => (
    cell.date !== null && isRecommendedDate(cell.date, cell.available)
  ));
  return baseCells.map((cell, index) => {
    const recommended = recommendedFlags[index]!;
    const prevInRowRecommended = index % 7 !== 0 && recommendedFlags[index - 1] === true;
    const nextInRowRecommended = index % 7 !== 6 && recommendedFlags[index + 1] === true;
    return {
      ...cell,
      recommended,
      recStart: recommended && !prevInRowRecommended,
      recEnd: recommended && !nextInRowRecommended,
    };
  });
});

const canGoPrevMonth = computed(() => (
  Boolean(monthBounds.value && compareYearMonth(displayedMonth.value, monthBounds.value.min) > 0)
));
const canGoNextMonth = computed(() => (
  Boolean(monthBounds.value && compareYearMonth(displayedMonth.value, monthBounds.value.max) < 0)
));
const recommendedRangeNote = computed(() => {
  const range = recommendedDateRange.value;
  if (!range || availableDates.value.length <= 1) return '';
  if (range.start === range.end) {
    return `建议选择高亮日期（${range.start}）`;
  }
  return `建议选择高亮区间（${range.start} 至 ${range.end}）`;
});
const availableRangeSummary = computed(() => {
  if (availableDates.value.length === 0) return '';
  const first = availableDates.value[0]!;
  const last = availableDates.value[availableDates.value.length - 1]!;
  if (availableDates.value.length === 1 || first === last) {
    return `可选范围：${first}（单日）`;
  }
  return `可选范围：${first} 至 ${last}（共 ${availableDates.value.length} 天）`;
});

const syncDisplayedMonth = (): void => {
  todayIsoDate.value = getLocalTodayIsoDate();
  const initialDate = props.activeTrainDate
    ?? props.defaultTrainDate
    ?? availableDates.value[0]
    ?? '';
  const parsed = parseIsoDate(initialDate) ?? parseIsoDate(availableDates.value[0]);
  if (parsed) {
    displayedMonth.value = { year: parsed.year, month: parsed.month };
  }
};

const handleDateClick = (date: string): void => {
  if (!availableDateSet.value.has(date) || props.isSwitchingColorScheme) return;
  void props.selectTrainDate(date);
};

const stepDisplayedMonth = (deltaMonths: number): void => {
  if (!monthBounds.value) return;
  const candidate = shiftYearMonth(displayedMonth.value, deltaMonths);
  if (compareYearMonth(candidate, monthBounds.value.min) < 0) return;
  if (compareYearMonth(candidate, monthBounds.value.max) > 0) return;
  displayedMonth.value = candidate;
};

watch(() => props.visible, (visible) => {
  if (visible) syncDisplayedMonth();
}, { immediate: true });

const handleOutsidePointerDown = (event: PointerEvent): void => {
  if (!props.visible) return;
  const path = event.composedPath();
  if (panelRef.value && path.includes(panelRef.value)) return;
  const clickedTrigger = path.some((target) => (
    target instanceof Element && target.hasAttribute('data-date-picker-trigger')
  ));
  if (clickedTrigger) return;
  props.closeDatePicker();
};

const handleKeyDown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape' || !props.visible) return;
  props.closeDatePicker();
};

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointerDown, true);
  document.addEventListener('keydown', handleKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
  document.removeEventListener('keydown', handleKeyDown);
});
</script>

<style scoped>
.date-picker-panel {
  position: absolute;
  z-index: 2300;
  box-sizing: border-box;
  width: min(320px, calc(100vw - 32px));
  max-height: calc(100vh - 96px);
  max-height: calc(100dvh - 96px - var(--safe-area-top) - var(--safe-area-bottom));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px;
  background: rgba(255, 255, 255, 0.98);
  border-radius: 16px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.18);
  backdrop-filter: blur(14px);
  animation: fadeInScale 0.16s ease-out;
}

.date-picker-panel.is-anchor-search {
  top: calc(74px + var(--safe-area-top));
  left: calc(20px + var(--safe-area-left));
}

.date-picker-panel.is-anchor-layer {
  top: calc(64px + var(--safe-area-top));
  right: calc(16px + var(--safe-area-right));
}

.date-picker-panel.is-anchor-train {
  right: calc(12px + var(--safe-area-right));
  bottom: calc(64px + var(--safe-area-bottom));
}

.date-picker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.date-picker-title {
  font-size: 14px;
  font-weight: 800;
  color: #0f172a;
}

.date-picker-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid #e2e8f0;
  background: #f5f7fb;
  color: #6b7280;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.date-picker-close:hover,
.date-picker-close:focus-visible {
  background: #edf2f7;
  border-color: #cbd5e1;
  color: #374151;
  outline: none;
}

.date-picker-close-icon {
  width: 16px;
  height: 16px;
  fill: currentColor;
}

.date-calendar-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  padding: 2px 0;
}

.date-month-label {
  font-size: 13px;
  font-weight: 800;
  color: #0f172a;
}

.date-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 8px;
  background: #f8fafc;
  color: #334155;
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.date-nav-btn:hover:not(:disabled),
.date-nav-btn:focus-visible:not(:disabled) {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
  outline: none;
}

.date-nav-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.date-calendar-weekdays,
.date-calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  row-gap: 4px;
  column-gap: 0;
}

.date-calendar-weekdays {
  margin-top: 6px;
}

.date-weekday-cell {
  text-align: center;
  font-size: 11px;
  font-weight: 700;
  color: #64748b;
  padding: 4px 0;
}

.date-calendar-grid {
  margin-top: 2px;
}

.date-cell-spacer {
  height: 32px;
}

.date-cell-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.date-cell-label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 30px;
  border-radius: 8px;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.date-cell-btn.is-recommended {
  background: #e0f2fe;
  color: #0369a1;
  font-weight: 700;
}

.date-cell-btn.is-rec-start {
  border-top-left-radius: 9px;
  border-bottom-left-radius: 9px;
}

.date-cell-btn.is-rec-end {
  border-top-right-radius: 9px;
  border-bottom-right-radius: 9px;
}

.date-cell-btn.is-available:not(.is-active):hover:not(:disabled),
.date-cell-btn.is-available:not(.is-active):focus-visible:not(:disabled) {
  outline: none;
}

.date-cell-btn.is-available:not(.is-active):not(.is-recommended):hover:not(:disabled) .date-cell-label,
.date-cell-btn.is-available:not(.is-active):not(.is-recommended):focus-visible:not(:disabled) .date-cell-label {
  background: #eff6ff;
  color: #1d4ed8;
}

.date-cell-btn.is-available.is-recommended:not(.is-active):hover:not(:disabled) .date-cell-label,
.date-cell-btn.is-available.is-recommended:not(.is-active):focus-visible:not(:disabled) .date-cell-label {
  background: #bae6fd;
  color: #1d4ed8;
}

.date-cell-btn.is-active .date-cell-label {
  background: #2563eb;
  color: #ffffff;
  font-weight: 800;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.28);
}

.date-cell-btn:disabled {
  color: #94a3b8;
  opacity: 0.42;
  cursor: not-allowed;
}

.date-cell-today-dot {
  position: absolute;
  bottom: 4px;
  left: 50%;
  transform: translateX(-50%);
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: #2563eb;
  pointer-events: none;
}

.date-cell-btn.is-active .date-cell-today-dot {
  background: #ffffff;
}

.date-picker-footer {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
}

.date-footer-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  line-height: 1.4;
}

.date-recommended-note {
  font-weight: 650;
  color: #0369a1;
}

.date-range-hint {
  color: #64748b;
}

.date-footer-swatch {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  box-sizing: border-box;
}

.date-footer-swatch.is-recommended {
  background: #e0f2fe;
  border: 1px solid #7dd3fc;
}

.date-footer-swatch.is-available {
  background: #f8fafc;
  border: 1px solid #cbd5e1;
}

@media (max-width: 767px) {
  .date-picker-panel,
  .date-picker-panel.is-anchor-search,
  .date-picker-panel.is-anchor-layer,
  .date-picker-panel.is-anchor-train {
    position: fixed;
    top: max(72px, 14vh);
    left: calc(12px + var(--safe-area-left));
    right: calc(12px + var(--safe-area-right));
    bottom: auto;
    margin-inline: auto;
    transform: none;
    z-index: 2400;
    width: min(320px, calc(100vw - 24px - var(--safe-area-left) - var(--safe-area-right)));
  }
}

@keyframes fadeInScale {
  from { opacity: 0; transform: scale(0.96); }
  to { opacity: 1; transform: scale(1); }
}
</style>
