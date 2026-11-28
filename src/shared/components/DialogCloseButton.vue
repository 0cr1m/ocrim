<template>
  <button type="button" class="dialog-close-button" :aria-label="label" :title="label" @click="emit('close')">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
  </button>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ label?: string }>(), { label: '关闭' });
const emit = defineEmits<{ close: [] }>();
</script>

<style scoped>
.dialog-close-button { display: flex; align-items: center; justify-content: center; flex: 0 0 28px; width: 28px; height: 28px; padding: 0; border: 1px solid #e2e8f0; border-radius: 50%; background: #f5f7fb; color: #6b7280; cursor: pointer; }
.dialog-close-button svg { width: 16px; height: 16px; fill: currentColor; }
.dialog-close-button:hover { background: #fee2e2; border-color: #f87171; color: #ef4444; }
.dialog-close-button:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
</style>
