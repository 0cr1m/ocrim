<template>
  <div :class="['info-card-header-row', rowClass]">
    <slot></slot>
    <div class="info-card-controls">
      <slot name="actions"></slot>
      <button class="info-nav-btn" :disabled="!canGoBack" title="后退" @click="emit('go-back')">
        <svg viewBox="0 0 24 24" class="nav-icon"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
      </button>
      <button class="info-nav-btn" :disabled="!canGoForward" title="前进" @click="emit('go-forward')">
        <svg viewBox="0 0 24 24" class="nav-icon"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
      </button>
      <button class="info-card-close" title="关闭" @click="emit('close')">
        <svg viewBox="0 0 24 24" class="close-icon"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
type HeaderRowClass = string | unknown[] | Record<string, unknown>;

interface InfoCardHeaderProps {
  canGoBack?: boolean;
  canGoForward?: boolean;
  rowClass?: HeaderRowClass;
}

withDefaults(defineProps<InfoCardHeaderProps>(), {
  canGoBack: false,
  canGoForward: false,
  rowClass: '',
});

const emit = defineEmits(['go-back', 'go-forward', 'close']);
</script>
