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
      :class="{
        active: model.showLayerPicker || model.isSwitchingColorScheme,
        'is-refreshing': model.isRefreshingTrainColorScheme,
      }"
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

    <div
      v-if="model.isRefreshingTrainColorScheme && !model.showLayerPicker"
      class="layer-refreshing-pill"
      role="status"
      aria-live="polite"
    >
      图层统计更新中…
    </div>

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
            <div v-if="group.key === 'traincount' && showLayerDateRow" class="layer-style-header-actions">
              <span v-if="model.isRefreshingTrainColorScheme" class="layer-date-updating">更新中…</span>
              <QueryDatePill
                :active-date="model.activeTrainDate ?? null"
                :default-date="model.defaultTrainDate ?? null"
                anchor="layer"
                :is-open="Boolean(model.showDatePicker && model.datePickerAnchor === 'layer')"
                :disabled="model.isSwitchingColorScheme"
                :can-step-prev="Boolean(model.canStepTrainDatePrev)"
                :can-step-next="Boolean(model.canStepTrainDateNext)"
                @open="model.toggleDatePicker?.('layer')"
                @step="(delta) => model.stepTrainDate?.(delta)"
              />
            </div>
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
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';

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
  datePickerAnchor?: 'search' | 'layer' | 'train';
  isSwitchingColorScheme: boolean;
  isRefreshingTrainColorScheme?: boolean;
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  availableTrainDates?: readonly string[];
  canStepTrainDatePrev?: boolean;
  canStepTrainDateNext?: boolean;
  currentColorSchemeLabel: string;
  colorSchemeOptions: LayerControlOption[];
  colorScheme: string;
  showColorLegend: boolean;
  showBridgeAndTunnel: boolean;
  showNonPassengerRailwayPoints: boolean;
  toggleLocateVisibility: () => void;
  toggleLayerPicker: () => void;
  closeLayerPicker: () => void;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (_deltaDays: number) => void | Promise<void>;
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

const showLayerDateRow = computed(() => (
  props.model.trainsReady !== false
  && Boolean(props.model.activeTrainDate)
  && (props.model.availableTrainDates?.length ?? 0) > 0
));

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
};

const handleKeyDown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape') return;
  if (props.model.showLayerPicker) {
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
  position: relative;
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
  cursor: pointer;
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

.layer-toggle-btn.is-refreshing::after {
  content: '';
  position: absolute;
  top: 4px;
  right: 4px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #2563eb;
  animation: pulseDot 1.1s ease-in-out infinite;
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

.layer-refreshing-pill {
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(37, 99, 235, 0.22);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.12);
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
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
  border-radius: 16px;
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
  font-size: 11px;
  color: #64748b;
}

.layer-style-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.layer-date-updating {
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  white-space: nowrap;
}

.layer-picker-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}

.layer-style-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  background: #f8fafc;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.layer-style-card.active {
  background: #eff6ff;
  border-color: rgba(59, 130, 246, 0.42);
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.1);
}

.layer-style-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.layer-style-title {
  font-size: 12px;
  font-weight: 700;
  color: #1f2937;
}

.layer-scope-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.layer-scope-btn {
  padding: 6px 8px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: #ffffff;
  color: #475569;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease;
}

.layer-scope-btn:hover,
.layer-scope-btn:focus-visible {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
  outline: none;
}

.layer-scope-btn.active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  box-shadow: 0 4px 10px rgba(37, 99, 235, 0.24);
}

.layer-scope-btn:disabled {
  cursor: wait;
  opacity: 0.65;
}

.layer-picker-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
}

.layer-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 2px 0;
}

.layer-switch-copy {
  min-width: 0;
}

.layer-switch-label {
  font-size: 12px;
  font-weight: 700;
  color: #1f2937;
}

.layer-switch-control {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 40px;
  height: 22px;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: #cbd5e1;
  cursor: pointer;
  flex: 0 0 auto;
  transition: background-color 0.18s ease;
}

.layer-switch-control.active {
  background: #2563eb;
}

.layer-switch-control:focus-visible {
  outline: 2px solid #93c5fd;
  outline-offset: 2px;
}

.layer-switch-thumb {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.24);
  transform: translateX(0);
  transition: transform 0.18s ease;
}

.layer-switch-control.active .layer-switch-thumb {
  transform: translateX(18px);
}

@media (max-width: 767px) {
  .layer-picker-container {
    top: calc(74px + var(--safe-area-top));
    right: calc(12px + var(--safe-area-right));
  }

  .layer-toggle-btn {
    width: 36px;
    height: 36px;
  }

  .layer-picker-panel {
    width: min(320px, calc(100vw - 24px - var(--safe-area-left) - var(--safe-area-right)));
    max-height: calc(100vh - 208px);
    max-height: calc(100dvh - 208px - var(--safe-area-top) - var(--safe-area-bottom));
    padding: 10px;
  }
}

@keyframes fadeInScale {
  from { opacity: 0; transform: scale(0.95); }
  to { opacity: 1; transform: scale(1); }
}

@keyframes pulseDot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.75); }
}
</style>
