<template>
  <div
    v-if="visible && entries.length"
    ref="panelRef"
    class="map-legend"
    data-map-occlusion
  >
    <div class="map-legend-title">{{ title }}</div>
    <div class="map-legend-list">
      <div v-for="item in entries" :key="item.lineType" class="map-legend-item">
        <span class="map-legend-swatch" :style="{ backgroundColor: item.color }"></span>
        <div class="map-legend-text">
          <div class="map-legend-description">{{ item.description }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';

interface MapLegendEntry {
  lineType: string;
  color: string;
  description: string;
}

interface MapLegendPanelProps {
  visible: boolean;
  title: string;
  entries: MapLegendEntry[];
}

const props = defineProps<MapLegendPanelProps>();

const panelRef = ref<HTMLElement | null>(null);

/**
 * 功能：返回当前可见图例的视口边界，供地图自动缩放避让。
 * 副作用：触发一次浏览器布局读取。
 * @returns {DOMRect | null}
 */
const getBounds = (): DOMRect | null => {
  if (!props.visible || props.entries.length === 0) return null;
  return panelRef.value?.getBoundingClientRect() || null;
};

defineExpose({
  getBounds,
});
</script>

<style scoped>
.map-legend {
  position: relative;
  z-index: 0;
  width: fit-content;
  max-width: calc(100vw - 24px);
  padding: 12px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(12px);
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.65);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
  pointer-events: none;
}

.map-legend-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #334155;
}

.map-legend-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}

.map-legend-item {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.map-legend-swatch {
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  margin-top: 2px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.16);
}

.map-legend-text {
  min-width: 0;
}

.map-legend-description {
  font-size: 12px;
  line-height: 1.3;
  color: #0f172a;
}
</style>
