<template>
  <div
    ref="overlayRef"
    class="global-loading-overlay"
    tabindex="0"
    role="dialog"
    aria-modal="true"
    aria-labelledby="global-loading-title"
    :aria-describedby="isError ? 'global-loading-error' : 'global-loading-status'"
    @click.stop
    @pointerdown.stop
    @pointerup.stop
    @mousedown.stop
    @mouseup.stop
    @touchstart.stop
    @touchmove.stop.prevent
    @wheel.stop.prevent
    @keydown.stop="handleKeydown"
  >
    <div
      class="global-loading-card"
      :class="{ 'is-error': isError, 'is-update': isUpdate }"
    >
      <div v-if="!isError && !isUpdate" class="global-loading-spinner" aria-hidden="true"></div>
      <div v-else-if="isError" class="global-loading-error-icon" aria-hidden="true">!</div>
      <div v-else class="global-loading-update-icon" aria-hidden="true">↻</div>
      <div id="global-loading-title" class="global-loading-title">{{ title }}</div>
      <div
        :id="isError ? 'global-loading-error' : 'global-loading-status'"
        class="global-loading-text"
        :role="isError ? 'alert' : 'status'"
      >
        {{ text }}
      </div>
      <div v-if="details.length" class="global-loading-details">
        <div
          v-for="detail in details"
          :key="detail"
          class="global-loading-detail"
        >
          {{ detail }}
        </div>
      </div>
      <div v-if="$slots.footer && !isUpdate" class="global-loading-footer">
        <slot name="footer" />
      </div>
      <button
        v-if="isError"
        ref="retryButtonRef"
        type="button"
        class="global-loading-retry"
        @click.stop="emit('retry')"
      >
        {{ retryLabel }}
      </button>
      <div v-else-if="isUpdate && (actionLabel || dismissLabel)" class="global-loading-actions">
        <button
          v-if="actionLabel"
          ref="actionButtonRef"
          type="button"
          class="global-loading-action"
          @click.stop="emit('action')"
        >
          {{ actionLabel }}
        </button>
        <button
          v-if="dismissLabel"
          ref="dismissButtonRef"
          type="button"
          class="global-loading-dismiss"
          @click.stop="emit('dismiss')"
        >
          {{ dismissLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

interface GlobalLoadingOverlayProps {
  title: string;
  text: string;
  details?: string[];
  isError?: boolean;
  isUpdate?: boolean;
  retryLabel?: string;
  actionLabel?: string;
  dismissLabel?: string;
}

const props = withDefaults(defineProps<GlobalLoadingOverlayProps>(), {
  details: () => [],
  isError: false,
  isUpdate: false,
  retryLabel: '重试',
  actionLabel: '',
  dismissLabel: '',
});

const emit = defineEmits<{
  (_event: 'retry'): void;
  (_event: 'action'): void;
  (_event: 'dismiss'): void;
}>();

const overlayRef = ref<HTMLElement | null>(null);
const retryButtonRef = ref<HTMLButtonElement | null>(null);
const actionButtonRef = ref<HTMLButtonElement | null>(null);
const dismissButtonRef = ref<HTMLButtonElement | null>(null);

const focus = () => {
  if (props.isError && retryButtonRef.value) {
    retryButtonRef.value.focus();
    return;
  }
  if (props.isUpdate && actionButtonRef.value) {
    actionButtonRef.value.focus();
    return;
  }
  overlayRef.value?.focus();
};

/** 功能：把 Tab 焦点约束在模态遮罩内，同时纳入 footer 中的来源入口。 */
const handleKeydown = (event: KeyboardEvent): void => {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  const focusableElements = [...(overlayRef.value?.querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], [tabindex="0"]'
  ) || [])];
  if (focusableElements.length === 0) {
    focus();
    return;
  }
  const currentIndex = focusableElements.indexOf(document.activeElement as HTMLElement);
  if (currentIndex < 0) {
    const targetIndex = event.shiftKey ? focusableElements.length - 1 : 0;
    focusableElements[targetIndex]?.focus();
    return;
  }
  const offset = event.shiftKey ? -1 : 1;
  const nextIndex = (currentIndex + offset + focusableElements.length) % focusableElements.length;
  focusableElements[nextIndex]?.focus();
};

watch(() => [props.isError, props.isUpdate], async () => {
  await nextTick();
  focus();
});

defineExpose({
  focus,
});
</script>

<style scoped>
.global-loading-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(6px);
}

.global-loading-card {
  width: min(var(--loading-card-max-width, 320px), calc(100vw - 40px));
  padding: 22px 20px;
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.98);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.28);
  border: 1px solid rgba(255, 255, 255, 0.72);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  animation: fadeInScale 0.16s ease-out;
}

.global-loading-card:has(> .global-loading-footer) {
  --loading-card-max-width: 432px;
}

.global-loading-spinner {
  width: 42px;
  height: 42px;
  border-radius: 999px;
  border: 4px solid rgba(37, 99, 235, 0.18);
  border-top-color: #2563eb;
  animation: overlaySpin 0.8s linear infinite;
}

.global-loading-error-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 999px;
  background: #fee2e2;
  color: #b91c1c;
  font-size: 24px;
  font-weight: 800;
}

.global-loading-update-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 999px;
  background: #dbeafe;
  color: #1d4ed8;
  font-size: 26px;
  font-weight: 800;
}

.global-loading-title {
  margin-top: 14px;
  font-size: 18px;
  font-weight: 800;
  color: #0f172a;
}

.global-loading-text {
  width: 100%;
  min-width: 0;
  margin-top: 8px;
  font-size: 13px;
  line-height: 1.5;
  color: #475569;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.global-loading-details {
  width: 100%;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.26);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.global-loading-detail {
  min-width: 0;
  font-size: 12px;
  line-height: 1.45;
  color: #64748b;
  overflow-wrap: anywhere;
  white-space: pre-line;
  text-wrap: wrap;
}

.global-loading-footer {
  width: 100%;
  min-width: 0;
  margin-top: 12px;
  color: #64748b;
  font-size: 11px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.global-loading-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 16px;
}

.global-loading-retry,
.global-loading-action,
.global-loading-dismiss {
  padding: 9px 22px;
  border: 0;
  border-radius: 999px;
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 0.16s ease, transform 0.16s ease;
}

.global-loading-retry {
  margin-top: 16px;
}

.global-loading-retry,
.global-loading-action {
  background: #2563eb;
  color: #fff;
}

.global-loading-dismiss {
  background: #e2e8f0;
  color: #334155;
}

.global-loading-retry:hover,
.global-loading-action:hover {
  background: #1d4ed8;
}

.global-loading-dismiss:hover {
  background: #cbd5e1;
}

.global-loading-retry:active,
.global-loading-action:active,
.global-loading-dismiss:active {
  transform: translateY(1px);
}

.global-loading-retry:focus-visible,
.global-loading-action:focus-visible,
.global-loading-dismiss:focus-visible {
  outline: 3px solid rgba(37, 99, 235, 0.3);
  outline-offset: 3px;
}

@keyframes fadeInScale {
  from { opacity: 0; transform: scale(0.95); }
  to { opacity: 1; transform: scale(1); }
}

@keyframes overlaySpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
