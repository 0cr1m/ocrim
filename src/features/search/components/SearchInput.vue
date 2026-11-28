<template>
  <div class="search-modal-input-wrapper inline-search-wrapper">
    <div class="unified-search-input-row">
      <div
        ref="stationListRef"
        class="multi-station-input-content"
        :class="{ 'single-station-input-content': !multiple }"
        @pointermove="moveStationDrag"
        @pointerup="finishStationDrag"
        @pointercancel="cancelStationDrag"
        @lostpointercapture="cancelStationDrag"
      >
        <span
          v-for="(station, index) in queuedStations"
          :key="station + ':' + index"
          class="multi-station-token"
          :data-station-index="index"
          :class="{
            'is-dragging': dragState?.from === index,
            'is-drop-target': dragState?.to === index && dragState?.from !== index,
          }"
        >
          <span class="multi-station-chip">
            <span
              class="multi-station-name"
              role="button"
              tabindex="0"
              :aria-label="`${displayStationName(station)}，第 ${index + 1} 站，可拖动排序或按左右方向键移动`"
              title="拖动排序，也可按左右方向键移动"
              @pointerdown="startStationDrag($event, index)"
              @keydown="handleStationReorderKeydown($event, index)"
              @keydown.esc.stop.prevent="cancelStationDrag"
            >{{ displayStationName(station) }}</span>
            <button
              type="button"
              :aria-label="`移除 ${displayStationName(station)}`"
              @click="removeStation(index)"
            >×</button>
          </span>
        </span>
        <input
          :ref="bindInput"
          :value="activeDraft"
          type="search"
          enterkeyhint="search"
          :aria-label="label"
          aria-autocomplete="list"
          :aria-controls="`${id}-suggestions`"
          :aria-expanded="showSuggestions"
          :aria-activedescendant="activeSuggestionId"
          :aria-invalid="error ? 'true' : 'false'"
          :aria-errormessage="error ? `${id}-error` : ''"
          :aria-describedby="error || !hasInput ? `${id}-feedback` : undefined"
          autocomplete="off"
          :placeholder="queuedStations.length ? nextPlaceholder : placeholder"
          @input="handleInput"
          @compositionend="handleInput"
          @focus="inputFocused = true"
          @blur="inputFocused = false"
          @keydown="handleKeydown"
        />
      </div>
      <button
        v-if="actionLabel"
        class="input-inline-btn"
        type="button"
        :aria-label="actionLabel"
        :title="actionLabel"
        :disabled="!hasInput || submitDisabled"
        @click="submitInput"
      >
        <svg viewBox="0 0 24 24" class="search-icon"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
      </button>
    </div>
    <ul
      v-if="showSuggestions"
      :id="`${id}-suggestions`"
      ref="suggestionListRef"
      class="search-suggestion-list"
      role="listbox"
      aria-label="搜索提示"
    >
      <li
        v-for="(suggestion, index) in suggestions"
        :key="suggestion.type + ':' + (suggestion.trainId || suggestion.inputValue)"
        class="search-suggestion-item"
        role="presentation"
      >
        <button
          class="search-suggestion-btn single-search-suggestion"
          :class="[
            'type-' + suggestion.type,
            { active: activeSuggestionIndex === index },
          ]"
          :id="getSuggestionId(index)"
          :data-suggestion-index="index"
          :aria-selected="activeSuggestionIndex === index"
          role="option"
          tabindex="-1"
          type="button"
          @mousedown.prevent
          @click="applySuggestion(suggestion)"
        >
          <span class="search-suggestion-value">{{ suggestion.value }}</span>
          <span
            v-if="suggestion.description"
            class="search-suggestion-description"
          >
            {{ suggestion.description }}
          </span>
        </button>
      </li>
    </ul>
    <div
      v-if="error || !hasInput"
      :id="`${id}-feedback`"
      class="unified-search-feedback"
      aria-live="polite"
    >
      <div
        v-if="error"
        :id="`${id}-error`"
        class="unified-search-error"
        role="alert"
      >
        {{ error }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { isSearchCompositionEvent } from '../useSearchOverlayViewModel.ts';
import {
  buildQueuedStationInput,
  moveQueuedStation,
  removeQueuedStation,
} from '../stationSearchInput.ts';
import {
  getStationSuggestionForConfirmation,
  type UnifiedSearchSuggestion,
} from '../searchSuggestions.ts';

const props = withDefaults(defineProps<{
  id: string;
  value: string;
  suggestions: UnifiedSearchSuggestion[];
  label: string;
  placeholder: string;
  nextPlaceholder?: string;
  multiple?: boolean;
  actionLabel?: string;
  error?: string;
  submitDisabled?: boolean;
}>(), { multiple: true, nextPlaceholder: '输入下一站', actionLabel: '', error: '', submitDisabled: false });
const emit = defineEmits<{
  'update:value': [value: string];
  submit: [selectedTrainId?: string];
  close: [];
  'bind-input': [input: HTMLInputElement | null];
}>();
const setInput = (value: string) => emit('update:value', value);
const inputFocused = ref(false);

const inputRef = ref<HTMLInputElement | null>(null);
const suggestionListRef = ref<HTMLUListElement | null>(null);
const activeSuggestionIndex = ref(-1);
const suggestionsDismissed = ref(false);
const resetSuggestionNavigation = (dismissed = false) => {
  activeSuggestionIndex.value = -1;
  suggestionsDismissed.value = dismissed;
};
watch(() => props.value, () => resetSuggestionNavigation());
watch(() => props.suggestions, () => { activeSuggestionIndex.value = -1; });
const stationListRef = ref<HTMLElement | null>(null);
const dragState = ref<{
  pointerId: number;
  from: number;
  to: number;
  input: string;
  x: number;
  y: number;
  moved: boolean;
} | null>(null);
const getSuggestionId = (index: number) => `${props.id}-suggestion-${index}`;
const hasInput = computed(() => Boolean(String(props.value || '').trim()));
const queuedStations = computed(() => {
  if (!props.multiple) return [];
  const input = String(props.value || '');
  const tokens = input
    .split(/[,，]/)
    .map((token) => token.trim())
    .filter(Boolean);
  return /[,，]\s*$/.test(input) ? tokens : tokens.slice(0, -1);
});
const activeDraft = computed(() => {
  if (!props.multiple) return props.value;
  const input = String(props.value || '');
  if (/[,，]\s*$/.test(input)) return '';
  return input.split(/[,，]/).at(-1)?.trim() || '';
});
const committedPrefix = computed(() => {
  if (!props.multiple) return '';
  const input = String(props.value || '');
  const separatorIndex = Math.max(input.lastIndexOf(','), input.lastIndexOf('，'));
  return separatorIndex >= 0 ? input.slice(0, separatorIndex + 1) : '';
});
const showSuggestions = computed(() => (
  !suggestionsDismissed.value && (props.multiple || inputFocused.value) && props.suggestions.length > 0
));
const activeSuggestionId = computed(() => (
  activeSuggestionIndex.value >= 0
    ? getSuggestionId(activeSuggestionIndex.value)
    : ''
));

/** 功能：隐藏城市查询标记，仅展示用户可读的站点或城市名称。副作用：无。 */
const displayStationName = (station: string) => station.replace(/[+＋]$/, '');

/** 功能：开始拖动车站标签并记录初始位置。副作用：捕获当前指针。 */
const startStationDrag = (event: PointerEvent, index: number) => {
  if (!event.isPrimary || event.button !== 0 || queuedStations.value.length < 2) return;
  const list = stationListRef.value;
  if (!list) return;
  dragState.value = {
    pointerId: event.pointerId,
    from: index,
    to: index,
    input: props.value,
    x: event.clientX,
    y: event.clientY,
    moved: false,
  };
  list.setPointerCapture(event.pointerId);
};

/** 功能：拖动超过阈值后更新目标标签。副作用：修改拖动状态。 */
const moveStationDrag = (event: PointerEvent) => {
  const drag = dragState.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5 && !drag.moved) return;
  drag.moved = true;
  const target = document.elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>('[data-station-index]');
  if (target && stationListRef.value?.contains(target)) {
    drag.to = Number(target.dataset.stationIndex);
  }
};

/** 功能：取消当前拖动并释放指针。副作用：清空拖动状态。 */
const cancelStationDrag = () => {
  const drag = dragState.value;
  dragState.value = null;
  if (drag && stationListRef.value?.hasPointerCapture(drag.pointerId)) {
    stationListRef.value.releasePointerCapture(drag.pointerId);
  }
};

/** 功能：调整车站标签顺序并恢复标签焦点。副作用：更新当前输入。 */
const reorderStation = (from: number, to: number) => {
  setInput(moveQueuedStation(props.value, from, to));
  resetSuggestionNavigation();
  nextTick(() => stationListRef.value
    ?.querySelector<HTMLElement>(`[data-station-index="${to}"] .multi-station-name`)
    ?.focus());
};

/** 功能：在输入区域内结束拖动时提交重排。副作用：可能更新车站顺序。 */
const finishStationDrag = (event: PointerEvent) => {
  const drag = dragState.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  moveStationDrag(event);
  const target = document.elementFromPoint(event.clientX, event.clientY);
  const shouldMove = drag.moved && drag.from !== drag.to
    && target && stationListRef.value?.contains(target)
    && drag.input === props.value;
  cancelStationDrag();
  if (shouldMove) reorderStation(drag.from, drag.to);
};

/** 功能：使用左右方向键移动当前车站标签。副作用：可能更新车站顺序。 */
const handleStationReorderKeydown = (event: KeyboardEvent, index: number) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
  if (target < 0 || target >= queuedStations.value.length) return;
  cancelStationDrag();
  reorderStation(index, target);
};

const revealActiveSuggestion = async () => {
  await nextTick();
  const activeElement = suggestionListRef.value?.querySelector<HTMLElement>(
    `[data-suggestion-index="${activeSuggestionIndex.value}"]`,
  );
  activeElement?.scrollIntoView({ block: 'nearest' });
};

/**
 * 功能：同步搜索输入框 ref 给本组件与外层模型。
 * 副作用：更新本地 ref 与外层模型中的 DOM 引用。
 * @param {Element | import('vue').ComponentPublicInstance | null} el
 */
const bindInput = (el: Element | ComponentPublicInstance | null) => {
  const input = el instanceof HTMLInputElement ? el : null;
  inputRef.value = input;
  emit('bind-input', input);
};

/**
 * 功能：同步标签后的当前输入草稿，同时保留已确认的车站标签。
 * 副作用：更新当前输入并重置候选高亮。
 */
const handleInput = (event: Event) => {
  if (event instanceof InputEvent && event.isComposing) return;
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    resetSuggestionNavigation();
    setInput(`${committedPrefix.value}${target.value}`);
  }
};

/** 功能：移除指定车站标签并保留当前草稿。副作用：更新输入并恢复焦点。 */
const removeStation = (index: number) => {
  cancelStationDrag();
  setInput(removeQueuedStation(props.value, index));
  resetSuggestionNavigation();
  nextTick(() => inputRef.value?.focus());
};

/**
 * 功能：提交搜索输入。
 * 副作用：输入为空时保持焦点；否则委托外层模型触发查询。
 */
const submitInput = () => {
  if (props.submitDisabled) return;
  if (!String(props.value || '').trim()) {
    inputRef.value?.focus();
    return;
  }
  resetSuggestionNavigation(true);
  emit('submit');
};

/**
 * 功能：点击车次提示时立即查询；点击车站或城市提示时加入有序站点输入。
 * 副作用：更新当前输入值，车次提示还会关闭候选列表并触发查询。
 * @param {{ inputValue?: string, value?: string }} suggestion
 */
const applySuggestion = (suggestion: UnifiedSearchSuggestion | null | undefined) => {
  const value = suggestion?.inputValue || suggestion?.value || '';
  if (!value) return;
  if (suggestion?.type !== 'train') {
    setInput(props.multiple ? buildQueuedStationInput(value) : value);
    nextTick(() => {
      resetSuggestionNavigation(!props.multiple);
      inputRef.value?.focus();
    });
    return;
  }
  setInput(value);
  resetSuggestionNavigation(true);
  nextTick(() => resetSuggestionNavigation(true));
  emit('submit', suggestion?.trainId);
};

/**
 * 功能：确认当前高亮的车站/城市候选；未高亮时选择首个非车次候选。
 * 副作用：可能把一个车站加入标签队列。
 */
const confirmActiveStationSuggestion = (): boolean => {
  const suggestion = getStationSuggestionForConfirmation(
    props.suggestions,
    activeSuggestionIndex.value,
    showSuggestions.value,
  );
  if (!suggestion) return false;
  applySuggestion(suggestion);
  return true;
};

/**
 * 功能：在输入框保持焦点时处理候选导航、选择、提交和逐级退出。
 * 副作用：可能更新候选高亮、输入值或搜索面板状态。
 * @param {KeyboardEvent} event
 */
const handleKeydown = (event: KeyboardEvent) => {
  if (isSearchCompositionEvent(event)) return;
  const suggestionCount = props.suggestions.length;

  if (event.key === 'Backspace'
    && event.target instanceof HTMLInputElement
    && event.target.value === ''
    && queuedStations.value.length > 0) {
    event.preventDefault();
    if (!event.repeat) removeStation(queuedStations.value.length - 1);
    return;
  }

  if (props.multiple && (event.key === ',' || event.key === '，')) {
    if (event.repeat || !confirmActiveStationSuggestion()) return;
    event.preventDefault();
    return;
  }

  if (event.key === 'Tab' && !event.shiftKey && suggestionCount > 0) {
    if (!confirmActiveStationSuggestion()) return;
    event.preventDefault();
    return;
  }

  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!showSuggestions.value || suggestionCount === 0) return;
    event.preventDefault();
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const initialIndex = direction > 0 ? -1 : 0;
    activeSuggestionIndex.value = (
      (activeSuggestionIndex.value < 0 ? initialIndex : activeSuggestionIndex.value)
      + direction
      + suggestionCount
    ) % suggestionCount;
    void revealActiveSuggestion();
    return;
  }

  if (event.key === 'Enter') {
    event.preventDefault();
    if (showSuggestions.value && suggestionCount > 0) {
      const suggestionIndex = activeSuggestionIndex.value >= 0
        ? activeSuggestionIndex.value
        : 0;
      applySuggestion(props.suggestions[suggestionIndex]);
      return;
    }
    submitInput();
    return;
  }

  if (event.key !== 'Escape') return;
  event.preventDefault();
  if (showSuggestions.value) {
    resetSuggestionNavigation(true);
    return;
  }
  emit('close');
};
</script>

<style scoped src="../styles/searchInput.css"></style>
