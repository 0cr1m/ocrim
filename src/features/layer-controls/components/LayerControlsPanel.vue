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
      :disabled="model.isSwitchingColorScheme"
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
      :disabled="model.trainsReady === false"
      aria-label="切换火车图层显示"
      @click="model.toggleTrainLayerVisibility"
    >
      <img :src="`${appBasePath}img/train-front.svg`" alt="火车" class="layer-toggle-icon" />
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
              :disabled="model.isSwitchingColorScheme || (model.trainsReady === false && group.key === 'traincount')"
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
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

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
  isSwitchingColorScheme: boolean;
  currentColorSchemeLabel: string;
  colorSchemeOptions: LayerControlOption[];
  colorScheme: string;
  showColorLegend: boolean;
  showBridgeAndTunnel: boolean;
  showNonPassengerRailwayPoints: boolean;
  toggleLocateVisibility: () => void;
  toggleLayerPicker: () => void;
  closeLayerPicker: () => void;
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

/** 返回快捷按钮的边界，供路线自动缩放预留右侧空间，不计展开的图层窗口。 */
const getBounds = (): DOMRect | null => layerPickerToggleRef.value?.getBoundingClientRect() || null;
defineExpose({ getBounds });

const handleOutsidePointerDown = (event: PointerEvent): void => {
  if (!props.model.showLayerPicker) return;
  const path = event.composedPath();
  if (path.includes(layerPickerPanelRef.value!) || path.includes(layerPickerToggleRef.value!)) return;
  props.model.closeLayerPicker();
};

const handleKeyDown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && props.model.showLayerPicker) {
    props.model.closeLayerPicker();
    layerPickerToggleRef.value?.focus();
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

.layer-picker-panel {
  position: relative;
  z-index: 901;
  box-sizing: border-box;
  width: min(360px, calc(100vw - 32px));
  max-height: calc(100vh - 168px);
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
    max-height: calc(100vh - 224px);
    max-height: calc(100dvh - 224px - var(--safe-area-bottom, 0px));
  }

}

@keyframes fadeInScale {
  from { opacity: 0; transform: scale(0.95); }
  to { opacity: 1; transform: scale(1); }
}
</style>
