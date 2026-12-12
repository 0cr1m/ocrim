<template>
  <div class="layer-picker-container" data-map-occlusion @click.stop>
    <button
      type="button"
      class="layer-toggle-btn"
      :class="{
        active: model.quickActionStates.locate,
        'is-location-tracking': model.locationMode === 'tracking',
        'is-location-free': model.locationMode === 'free',
      }"
      :aria-pressed="model.quickActionStates.locate"
      :aria-label="model.locationActionLabel"
      :title="model.locationActionLabel"
      @click="model.toggleLocateVisibility"
    >
      <img :src="`${appBasePath}img/locate.svg`" alt="定位" class="layer-toggle-icon" />
    </button>
    <button
      ref="layerPickerToggleRef"
      type="button"
      class="layer-toggle-btn"
      :class="{ active: model.showLayerPicker || model.isSwitchingColorScheme }"
      :disabled="model.isSwitchingColorScheme || model.isSwitchingTrainDate"
      :aria-label="model.showLayerPicker ? '关闭图层面板' : '打开图层面板'"
      :aria-expanded="model.showLayerPicker"
      aria-controls="layer-picker-panel"
      @click="model.toggleLayerPicker"
    >
      <img :src="`${appBasePath}img/layers.svg`" alt="图层" class="layer-toggle-icon" />
    </button>
    <button
      type="button"
      class="layer-toggle-btn"
      :class="{ active: model.quickActionStates.train }"
      :aria-pressed="model.quickActionStates.train"
      :disabled="model.trainsReady === false || model.isSwitchingTrainDate"
      aria-label="切换火车图层显示"
      @click="model.toggleTrainLayerVisibility"
    >
      <img :src="`${appBasePath}img/train-front.svg`" alt="火车" class="layer-toggle-icon" />
    </button>
    <button
      ref="datePickerToggleRef"
      type="button"
      class="layer-toggle-btn date-toggle-btn"
      :class="{
        active: model.showDatePicker || model.isSwitchingTrainDate,
        'has-custom-date': isNonDefaultDateActive,
      }"
      :disabled="isDateButtonDisabled"
      :aria-label="model.showDatePicker ? '关闭日期选择面板' : '打开日期选择面板'"
      :aria-expanded="Boolean(model.showDatePicker)"
      aria-controls="date-picker-panel"
      :title="dateToggleTooltip"
      @click="model.toggleDatePicker?.()"
    >
      <img :src="`${appBasePath}img/calendar.svg`" alt="日期" class="layer-toggle-icon" />
    </button>

    <div v-if="model.showLayerPicker" id="layer-picker-panel" ref="layerPickerPanelRef" class="layer-picker-panel">
      <div class="layer-picker-title">选择图层</div>
      <div class="layer-picker-subtitle">{{ model.currentColorSchemeLabel }}</div>
      <div class="layer-picker-options">
        <section
          v-for="group in colorSchemeGroups"
          :key="group.key"
          class="layer-style-card"
          :class="{ active: group.options.some((option) => option.value === model.colorScheme) }"
        >
          <div class="layer-style-header">
            <div class="layer-style-title">{{ group.label }}</div>
          </div>
          <div class="layer-scope-options" role="group" :aria-label="`${group.label}线路范围`">
            <button
              v-for="option in group.options"
              :key="option.value"
              type="button"
              class="layer-scope-btn"
              :class="{ active: option.value === model.colorScheme }"
              :aria-pressed="option.value === model.colorScheme"
              :disabled="model.isSwitchingColorScheme || model.isSwitchingTrainDate || (model.trainsReady === false && group.key === 'traincount')"
              @click="model.selectColorScheme(option.value)"
            >
              {{ option.scopeLabel }}
            </button>
          </div>
        </section>
      </div>
      <div class="layer-picker-footer">
        <div class="layer-switch-row">
          <div class="layer-switch-copy">
            <div class="layer-switch-label">显示图例</div>
          </div>
          <button
            type="button"
            class="layer-switch-control"
            :class="{ active: model.showColorLegend }"
            role="switch"
            :aria-checked="model.showColorLegend"
            aria-label="切换图例显示"
            @click="model.toggleColorLegend"
          >
            <span class="layer-switch-thumb"></span>
          </button>
        </div>
        <div class="layer-switch-row">
          <div class="layer-switch-copy">
            <div class="layer-switch-label">显示桥梁/隧道</div>
          </div>
          <button
            type="button"
            class="layer-switch-control"
            :class="{ active: model.showBridgeAndTunnel }"
            role="switch"
            :aria-checked="model.showBridgeAndTunnel"
            aria-label="切换桥梁与隧道显示"
            @click="model.toggleBridgeAndTunnel"
          >
            <span class="layer-switch-thumb"></span>
          </button>
        </div>
        <div class="layer-switch-row">
          <div class="layer-switch-copy">
            <div class="layer-switch-label">显示非客运车站/线路所</div>
          </div>
          <button
            type="button"
            class="layer-switch-control"
            :class="{ active: model.showNonPassengerRailwayPoints }"
            role="switch"
            :aria-checked="model.showNonPassengerRailwayPoints"
            aria-label="切换非客运车站与线路所显示"
            @click="model.toggleNonPassengerRailwayPoints"
          >
            <span class="layer-switch-thumb"></span>
          </button>
        </div>
      </div>
    </div>

    <div
      v-if="model.showDatePicker"
      id="date-picker-panel"
      ref="datePickerPanelRef"
      class="layer-picker-panel date-picker-panel"
      role="dialog"
      aria-label="选择开行日期"
    >
      <div class="date-picker-header">
        <div>
          <div class="layer-picker-title">选择开行日期</div>
          <div class="layer-picker-subtitle">
            {{ activeDateSummary ? `当前：${activeDateSummary}` : '请选择时刻表日期' }}
          </div>
        </div>
        <button
          v-if="canJumpToDefaultDate"
          type="button"
          class="date-picker-reset-btn"
          :disabled="model.isSwitchingTrainDate || model.isSwitchingColorScheme"
          @click="jumpToDefaultDate"
        >
          回到默认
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
              'is-active': cell.date === model.activeTrainDate,
              'is-default': cell.date === model.defaultTrainDate,
            }"
            :data-date="cell.date"
            :disabled="!cell.available || model.isSwitchingTrainDate || model.isSwitchingColorScheme"
            :aria-pressed="cell.date === model.activeTrainDate"
            :aria-current="cell.date === model.activeTrainDate ? 'date' : undefined"
            @click="handleDateClick(cell.date)"
          >
            <span class="date-cell-label">{{ cell.day }}</span>
            <span v-if="cell.date === model.defaultTrainDate" class="date-cell-default-dot" aria-hidden="true"></span>
          </button>
        </template>
      </div>

      <div class="date-picker-footer">
        <div v-if="recommendedRangeNote" class="date-recommended-note">
          <span class="date-recommended-swatch" aria-hidden="true"></span>
          <span>{{ recommendedRangeNote }}</span>
        </div>
        <div v-if="availableRangeSummary" class="date-range-hint">{{ availableRangeSummary }}</div>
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
  formatChineseDateLabel,
  parseIsoDate,
  resolveAvailableMonthBounds,
  resolveRecommendedDateRange,
  shiftYearMonth,
  type YearMonth,
} from '../dateCalendar.ts';

interface LayerControlOption {
  value: string;
  label: string;
  styleKey?: string;
  styleLabel?: string;
  scopeLabel?: string;
}

interface LayerControlGroup {
  key: string;
  label: string;
  options: LayerControlOption[];
}

interface LayerControlsPanelModel {
  trainsReady?: boolean;
  locationMode: 'off' | 'tracking' | 'free';
  locationActionLabel: string;
  quickActionStates: {
    locate: boolean;
    train: boolean;
  };
  showLayerPicker: boolean;
  showDatePicker?: boolean;
  isSwitchingColorScheme: boolean;
  isSwitchingTrainDate?: boolean;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  availableTrainDates?: readonly string[];
  currentColorSchemeLabel: string;
  colorSchemeOptions: LayerControlOption[];
  colorScheme: string;
  showColorLegend: boolean;
  showBridgeAndTunnel: boolean;
  showNonPassengerRailwayPoints: boolean;
  toggleLocateVisibility: () => void;
  toggleLayerPicker: () => void;
  closeLayerPicker: () => void;
  toggleDatePicker?: () => void;
  closeDatePicker?: () => void;
  selectTrainDate?: (_date: string) => void | Promise<void>;
  toggleTrainLayerVisibility: () => void;
  selectColorScheme: (_schemeName: string) => void | Promise<void>;
  toggleColorLegend: () => void;
  toggleBridgeAndTunnel: () => void;
  toggleNonPassengerRailwayPoints: () => void;
}

const props = defineProps<{ model: LayerControlsPanelModel }>();
const appBasePath = process.env.BASE_URL || '/';
const layerPickerToggleRef = ref<HTMLElement | null>(null);
const layerPickerPanelRef = ref<HTMLElement | null>(null);
const datePickerToggleRef = ref<HTMLElement | null>(null);
const datePickerPanelRef = ref<HTMLElement | null>(null);

const availableDates = computed<readonly string[]>(() => props.model.availableTrainDates ?? []);
const availableDateSet = computed(() => new Set(availableDates.value));
const monthBounds = computed(() => resolveAvailableMonthBounds(availableDates.value));
const recommendedDateRange = computed(() => resolveRecommendedDateRange(
  props.model.defaultTrainDate ?? props.model.activeTrainDate,
  availableDates.value,
));
const displayedMonth = ref<YearMonth>({ year: 2026, month: 1 });

const isDateButtonDisabled = computed(() => (
  props.model.trainsReady === false
  || Boolean(props.model.isSwitchingTrainDate)
  || props.model.isSwitchingColorScheme
  || availableDates.value.length === 0
));
const isNonDefaultDateActive = computed(() => (
  Boolean(
    props.model.activeTrainDate
    && props.model.defaultTrainDate
    && props.model.activeTrainDate !== props.model.defaultTrainDate,
  )
));
const activeDateSummary = computed(() => formatChineseDateLabel(props.model.activeTrainDate));
const dateToggleTooltip = computed(() => (
  props.model.activeTrainDate
    ? `切换开行日期（当前：${props.model.activeTrainDate}）`
    : '切换开行日期'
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
const canJumpToDefaultDate = computed(() => (
  Boolean(
    props.model.defaultTrainDate
    && availableDateSet.value.has(props.model.defaultTrainDate)
    && props.model.activeTrainDate !== props.model.defaultTrainDate,
  )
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
    return `当前数据仅包含 ${first} 单日时刻表`;
  }
  return `可选范围：${first} 至 ${last}（共 ${availableDates.value.length} 天），点击日期直接切换`;
});

const syncDisplayedMonth = (): void => {
  const initialDate = props.model.activeTrainDate
    ?? props.model.defaultTrainDate
    ?? availableDates.value[0]
    ?? '';
  const parsed = parseIsoDate(initialDate) ?? parseIsoDate(availableDates.value[0]);
  if (parsed) {
    displayedMonth.value = { year: parsed.year, month: parsed.month };
  }
};

const handleDateClick = (date: string): void => {
  if (!availableDateSet.value.has(date) || props.model.isSwitchingTrainDate || props.model.isSwitchingColorScheme) return;
  void props.model.selectTrainDate?.(date);
};

const stepDisplayedMonth = (deltaMonths: number): void => {
  if (!monthBounds.value) return;
  const candidate = shiftYearMonth(displayedMonth.value, deltaMonths);
  if (compareYearMonth(candidate, monthBounds.value.min) < 0) return;
  if (compareYearMonth(candidate, monthBounds.value.max) > 0) return;
  displayedMonth.value = candidate;
};

const jumpToDefaultDate = (): void => {
  const fallback = props.model.defaultTrainDate;
  if (!fallback || !availableDateSet.value.has(fallback)) return;
  void props.model.selectTrainDate?.(fallback);
};

watch(() => props.model.showDatePicker, (visible) => {
  if (visible) syncDisplayedMonth();
}, { immediate: true });

/** 返回快捷按钮的边界，供路线自动缩放预留右侧空间，不计展开的图层窗口。 */
const getBounds = (): DOMRect | null => layerPickerToggleRef.value?.getBoundingClientRect() || null;
defineExpose({ getBounds });

const handleOutsidePointerDown = (event: PointerEvent): void => {
  const path = event.composedPath();
  if (props.model.showLayerPicker) {
    if (!path.includes(layerPickerPanelRef.value!) && !path.includes(layerPickerToggleRef.value!)) {
      props.model.closeLayerPicker();
    }
  }
  if (props.model.showDatePicker) {
    if (!path.includes(datePickerPanelRef.value!) && !path.includes(datePickerToggleRef.value!)) {
      props.model.closeDatePicker?.();
    }
  }
};

const handleKeyDown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape') return;
  if (props.model.showLayerPicker) {
    props.model.closeLayerPicker();
    layerPickerToggleRef.value?.focus();
    return;
  }
  if (props.model.showDatePicker) {
    props.model.closeDatePicker?.();
    datePickerToggleRef.value?.focus();
  }
};

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointerDown, true);
  document.addEventListener('keydown', handleKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
  document.removeEventListener('keydown', handleKeyDown);
});

/** 功能：把扁平 colorscheme 选项整理成带预览图的风格卡片。 */
const colorSchemeGroups = computed<LayerControlGroup[]>(() => {
  const groups = new Map<string, LayerControlGroup>();
  props.model.colorSchemeOptions.forEach((option) => {
    const key = option.styleKey || option.value;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label: option.styleLabel || option.label,
        options: [],
      });
    }
    groups.get(key)?.options.push({
      ...option,
      scopeLabel: option.scopeLabel || option.label,
    });
  });
  return [...groups.values()];
});
</script>

<style scoped>
.layer-picker-container {
  position: absolute;
  top: 18px;
  right: 16px;
  z-index: 1001;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.layer-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.96);
  color: #1f2937;
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(12px);
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
}

.layer-toggle-btn:hover,
.layer-toggle-btn:focus-visible {
  background: #eff6ff;
  border-color: #bfdbfe;
  outline: none;
}

.layer-toggle-btn.active {
  background: #dbeafe;
  border-color: #93c5fd;
  color: #1d4ed8;
}

.layer-toggle-btn.is-location-tracking {
  background: #2563eb;
  border-color: #1d4ed8;
  color: #ffffff;
}

.layer-toggle-btn.is-location-free {
  background: #fef3c7;
  border-color: #f59e0b;
  color: #92400e;
}

.layer-toggle-btn.is-location-tracking .layer-toggle-icon {
  filter: brightness(0) invert(1);
}

.layer-toggle-btn.is-location-free .layer-toggle-icon {
  filter: sepia(1) saturate(5) hue-rotate(350deg) brightness(0.62);
}

.layer-toggle-btn:disabled {
  cursor: wait;
  opacity: 0.8;
}

.layer-toggle-icon {
  width: 17px;
  height: 17px;
  flex: 0 0 auto;
}

.date-toggle-btn.has-custom-date:not(.active) {
  border-color: #93c5fd;
  background: #eff6ff;
}

.layer-picker-panel {
  position: relative;
  z-index: 901;
  box-sizing: border-box;
  width: min(360px, calc(100vw - 32px));
  max-height: calc(100vh - 216px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px;
  background: rgba(255, 255, 255, 0.98);
  border-radius: 18px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.18);
  backdrop-filter: blur(14px);
  animation: fadeInScale 0.18s ease-out;
}

.date-picker-panel {
  width: min(320px, calc(100vw - 32px));
}

.date-picker-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.date-picker-reset-btn {
  flex: 0 0 auto;
  padding: 4px 8px;
  border: 1px solid rgba(37, 99, 235, 0.25);
  border-radius: 8px;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 700;
  transition: background-color 0.16s ease, border-color 0.16s ease;
}

.date-picker-reset-btn:hover,
.date-picker-reset-btn:focus-visible {
  background: #dbeafe;
  border-color: #93c5fd;
  outline: none;
}

.date-calendar-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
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

.date-cell-default-dot {
  position: absolute;
  bottom: 4px;
  left: 50%;
  transform: translateX(-50%);
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: #0284c7;
  pointer-events: none;
}

.date-cell-btn.is-active .date-cell-default-dot {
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

.date-recommended-note {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 650;
  color: #0369a1;
  line-height: 1.4;
}

.date-recommended-swatch {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  background: #e0f2fe;
  border: 1px solid #7dd3fc;
}

.date-range-hint {
  font-size: 11px;
  color: #64748b;
  line-height: 1.4;
}

.layer-picker-title {
  font-size: 14px;
  font-weight: 800;
  color: #0f172a;
}

.layer-picker-subtitle {
  margin-top: 2px;
  font-size: 12px;
  color: #64748b;
}

.layer-picker-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 9px;
}

.layer-style-card {
  padding: 7px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 13px;
  background: rgba(248, 250, 252, 0.88);
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease,
    transform 0.18s ease;
}

.layer-style-card:hover {
  border-color: rgba(96, 165, 250, 0.55);
  transform: translateY(-1px);
}

.layer-style-card.active {
  border-color: #60a5fa;
  box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.13);
}

.layer-style-header {
  display: flex;
  align-items: center;
  min-height: 20px;
  padding: 0 2px;
}

.layer-style-title {
  color: #0f172a;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.01em;
}

.layer-scope-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  margin-top: 4px;
  padding: 2px;
  border-radius: 9px;
  background: #e8eef6;
}

.layer-scope-btn {
  min-width: 0;
  padding: 5px 4px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  font-size: 12px;
  font-weight: 750;
  transition:
    background-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease;
}

.layer-scope-btn:hover,
.layer-scope-btn:focus-visible {
  background: rgba(255, 255, 255, 0.72);
  color: #1d4ed8;
  outline: none;
}

.layer-scope-btn.active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.12);
}

.layer-scope-btn:disabled {
  cursor: wait;
  opacity: 0.65;
}

.layer-picker-footer {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
}

.layer-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.layer-switch-copy {
  min-width: 0;
}

.layer-switch-label {
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

.layer-switch-control {
  position: relative;
  flex: 0 0 auto;
  width: 42px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: #cbd5e1;
  transition: background-color 0.18s ease, box-shadow 0.18s ease;
}

.layer-switch-control:hover {
  box-shadow: 0 0 0 4px rgba(148, 163, 184, 0.18);
}

.layer-switch-control.active {
  background: linear-gradient(135deg, #2563eb, #0ea5e9);
}

.layer-switch-thumb {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.24);
  transition: transform 0.18s ease;
}

.layer-switch-control.active .layer-switch-thumb {
  transform: translateX(18px);
}

@media (max-width: 767px) {
  .layer-picker-container {
    top: 80px;
    right: 12px;
    z-index: 2300;
  }

  .layer-toggle-btn {
    width: 36px;
    height: 36px;
    padding: 0;
  }

  .layer-picker-panel {
    width: min(348px, calc(100vw - 24px));
    max-height: calc(100vh - 270px);
    max-height: calc(100dvh - 270px - var(--safe-area-bottom, 0px));
  }

  .date-picker-panel {
    width: min(320px, calc(100vw - 24px));
  }

}

@keyframes fadeInScale {
  from { opacity: 0; transform: scale(0.95); }
  to { opacity: 1; transform: scale(1); }
}
</style>
