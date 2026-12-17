<template>
  <div
    v-if="activeDate"
    class="query-date-pill"
    :class="{
      'has-custom-date': isCustomDate,
      'is-compact': compact,
      'is-open': isOpen,
      'is-header-control': variant === 'header-control',
    }"
  >
    <button
      v-if="showSteppers"
      type="button"
      class="query-date-step-btn"
      :disabled="disabled || !canStepPrev"
      aria-label="前一天"
      title="前一天"
      @click.stop="emit('step', -1)"
    >
      ‹
    </button>
    <button
      type="button"
      class="query-date-trigger"
      :class="{
        'has-custom-date': isCustomDate,
        'is-open': isOpen,
      }"
      :data-date-picker-trigger="anchor"
      :data-active-date="activeDate"
      :disabled="disabled"
      aria-controls="date-picker-panel"
      :aria-expanded="isOpen"
      :aria-label="triggerLabel"
      :title="triggerLabel"
      @click.stop="emit('open')"
    >
      <svg viewBox="0 0 24 24" class="query-date-icon" aria-hidden="true">
        <path d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Zm0 16H5V10h14v10Zm0-12H5V6h14v2Z"/>
      </svg>
      <span v-if="compact && weekdayLabel" class="query-date-swap">
        <span class="query-date-text query-date-swap-primary">{{ shortDateLabel }}</span>
        <span class="query-date-swap-weekday" aria-hidden="true">{{ weekdayLabel }}</span>
      </span>
      <template v-else>
        <span class="query-date-text">{{ shortDateLabel }}</span>
        <span v-if="weekdayLabel" class="query-date-weekday">{{ weekdayLabel }}</span>
      </template>
    </button>
    <button
      v-if="showSteppers"
      type="button"
      class="query-date-step-btn"
      :disabled="disabled || !canStepNext"
      aria-label="后一天"
      title="后一天"
      @click.stop="emit('step', 1)"
    >
      ›
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatChineseWeekday, formatIsoDateShort } from '../formatters.ts';

interface QueryDatePillProps {
  activeDate?: string | null;
  defaultDate?: string | null;
  anchor?: 'search' | 'layer' | 'train';
  variant?: 'default' | 'header-control';
  isOpen?: boolean;
  disabled?: boolean;
  compact?: boolean;
  showSteppers?: boolean;
  canStepPrev?: boolean;
  canStepNext?: boolean;
}

const props = withDefaults(defineProps<QueryDatePillProps>(), {
  activeDate: null,
  defaultDate: null,
  anchor: 'search',
  variant: 'default',
  isOpen: false,
  disabled: false,
  compact: false,
  showSteppers: true,
  canStepPrev: false,
  canStepNext: false,
});

const emit = defineEmits<{
  (_event: 'open'): void;
  (_event: 'step', _deltaDays: number): void;
}>();

const isCustomDate = computed(() => (
  Boolean(props.activeDate && props.defaultDate && props.activeDate !== props.defaultDate)
));

const shortDateLabel = computed(() => formatIsoDateShort(props.activeDate));

const weekdayLabel = computed(() => formatChineseWeekday(props.activeDate));

const triggerLabel = computed(() => (
  props.activeDate
    ? `切换查询日期（当前：${props.activeDate}${weekdayLabel.value ? ` ${weekdayLabel.value}` : ''}）`
    : '切换查询日期'
));
</script>

<style scoped>
.query-date-pill {
  display: inline-flex;
  align-items: center;
  height: 26px;
  border-radius: 999px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #334155;
  overflow: hidden;
  flex-shrink: 0;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.query-date-pill.is-header-control {
  height: 26px;
  background: #f5f7fb;
  border-color: #e2e8f0;
  color: #6b7280;
}

.query-date-pill.is-header-control .query-date-trigger {
  gap: 3px;
  padding: 0 8px 0 6px;
  font-size: 11px;
  font-weight: 600;
}

.query-date-pill.is-header-control .query-date-icon {
  width: 11px;
  height: 11px;
}

.query-date-pill.is-header-control:hover,
.query-date-pill.is-header-control:focus-within {
  background: #e2e8f0;
  color: #1a1a1a;
}

.query-date-pill.is-header-control .query-date-trigger:hover,
.query-date-pill.is-header-control .query-date-trigger:focus-visible {
  background: transparent;
}

.query-date-pill.is-open,
.query-date-pill.is-header-control.is-open {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
}

.query-date-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  padding: 0 7px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  white-space: nowrap;
}

.query-date-trigger:hover:not(:disabled),
.query-date-trigger:focus-visible:not(:disabled) {
  background: rgba(37, 99, 235, 0.08);
  outline: none;
}

.query-date-trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.query-date-icon {
  width: 12px;
  height: 12px;
  fill: currentColor;
  flex-shrink: 0;
  opacity: 0.85;
}

.query-date-weekday {
  font-weight: 600;
  opacity: 0.78;
}

.query-date-swap {
  display: inline-grid;
  place-items: center;
  overflow: hidden;
  line-height: 1.25;
}

.query-date-swap-primary,
.query-date-swap-weekday {
  grid-area: 1 / 1;
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease;
}

.query-date-swap-primary {
  opacity: 1;
  transform: translateY(0);
}

.query-date-swap-weekday {
  opacity: 0;
  transform: translateY(55%);
  pointer-events: none;
}

@media (hover: hover) and (pointer: fine) {
  .query-date-trigger:hover .query-date-swap-primary {
    opacity: 0;
    transform: translateY(-55%);
  }

  .query-date-trigger:hover .query-date-swap-weekday {
    opacity: 1;
    transform: translateY(0);
  }
}

.query-date-trigger:focus-visible .query-date-swap-primary {
  opacity: 0;
  transform: translateY(-55%);
}

.query-date-trigger:focus-visible .query-date-swap-weekday {
  opacity: 1;
  transform: translateY(0);
}

@media (prefers-reduced-motion: reduce) {
  .query-date-swap-primary,
  .query-date-swap-weekday {
    transition: opacity 0.15s ease;
  }

  .query-date-swap-weekday,
  .query-date-trigger:hover .query-date-swap-primary,
  .query-date-trigger:focus-visible .query-date-swap-primary {
    transform: none;
  }
}

.query-date-step-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  opacity: 0.72;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.query-date-step-btn:hover:not(:disabled),
.query-date-step-btn:focus-visible:not(:disabled) {
  background: rgba(37, 99, 235, 0.1);
  opacity: 1;
  outline: none;
}

.query-date-step-btn:disabled {
  opacity: 0.25;
  cursor: not-allowed;
}

@media (max-width: 359px) {
  .query-date-weekday {
    display: none;
  }
}
</style>
