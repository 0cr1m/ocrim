<template>
  <div v-if="state.status === 'loading' || state.status === 'error'" class="train-loading-notice"
    :class="{ 'is-error': state.status === 'error' }" role="status" aria-live="polite">
    <span>{{ state.status === 'error' ? '车次加载失败：' : '' }}{{ state.message }}</span>
    <button v-if="state.status === 'error'" type="button" @click="retry">
      {{ state.recovery === 'reload' ? '刷新页面' : '重试车次' }}
    </button>
  </div>
</template>

<script setup lang="ts">
import type { TrainLoadingState } from '../../data/contracts.ts';
defineProps<{ state: TrainLoadingState; retry: () => void | Promise<void> }>();
</script>

<style scoped>
.train-loading-notice {
  width: 100%;
  min-width: 0;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.96);
  color: #64748b;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
  font-size: 12px;
  line-height: 1.4;
  pointer-events: auto;
}
.train-loading-notice span { min-width: 0; overflow-wrap: anywhere; }
.train-loading-notice.is-error { color: #b91c1c; }
.train-loading-notice button {
  flex-shrink: 0;
  border: 0;
  border-radius: 8px;
  padding: 6px 8px;
  background: #eff6ff;
  color: #2563eb;
  cursor: pointer;
}
</style>
