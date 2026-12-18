<template>
  <div class="train-number-matrix" :data-matrix-label="matrix.target.label">
    <div class="matrix-header">
      <span class="matrix-title">{{ matrix.target.label }} 编号点阵</span>
      <div class="matrix-header-meta">
        <span class="matrix-count">{{ formatNumber(matrix.occupiedCount) }} / 10,000</span>
        <button
          type="button"
          class="matrix-close-btn"
          aria-label="收起编号点阵"
          title="收起编号点阵"
          @click="emit('close')"
        >×</button>
      </div>
    </div>

    <div class="matrix-x-axis" aria-hidden="true">
      <span>1</span>
      <span>25</span>
      <span>50</span>
      <span>75</span>
      <span>100</span>
    </div>

    <div class="matrix-grid-wrap">
      <div class="matrix-y-axis" aria-hidden="true">
        <span
          v-for="block in BLOCK_LABELS"
          :key="block.index"
          class="matrix-y-label"
          :style="{ top: `${block.topPercent}%`, height: `${block.heightPercent}%` }"
        >{{ block.label }}</span>
      </div>
      <div class="matrix-canvas-box">
        <canvas
          ref="canvasRef"
          class="matrix-canvas"
          :class="{ 'is-clickable': Boolean(hoveredSlot) }"
          :style="{ aspectRatio: `${MATRIX_LOGICAL_WIDTH} / ${MATRIX_LOGICAL_HEIGHT}` }"
          role="img"
          :aria-label="`${matrix.target.label} 1 至 10000 车次编号点阵，共点亮 ${matrix.occupiedCount} 个编号`"
          @pointermove="handlePointerMove"
          @pointerleave="handlePointerLeave"
          @click="handleCanvasClick"
        />
      </div>
    </div>

    <div class="matrix-readout" aria-live="polite">
      <template v-if="hoveredSlot">
        <strong class="matrix-readout-code">{{ hoveredSlot.trainName }}</strong>
        <span v-if="hoveredSlot.fromStation && hoveredSlot.toStation" class="matrix-readout-route">
          {{ hoveredSlot.fromStation }} → {{ hoveredSlot.toStation }}
        </span>
        <span v-else-if="!hoveredSlot.routed" class="matrix-readout-muted">无线路数据</span>
        <span v-if="hoveredSlot.extraCount > 0" class="matrix-readout-extra">+{{ hoveredSlot.extraCount }}</span>
      </template>
      <template v-else-if="hoveredNumber !== null">
        <span class="matrix-readout-empty-code">{{ formatMatrixNumberLabel(matrix.target, hoveredNumber) }}</span>
        <span class="matrix-readout-muted">无开行车次</span>
      </template>
      <span v-else class="matrix-readout-muted">悬停亮起编号预览线路，点击查看详情</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  formatMatrixNumberLabel,
  getMatrixCellRect,
  MATRIX_BLOCK_GAP,
  MATRIX_BLOCK_HEIGHT,
  MATRIX_BLOCK_STRIDE,
  MATRIX_CELL_SIZE,
  MATRIX_LOGICAL_HEIGHT,
  MATRIX_LOGICAL_WIDTH,
  numberToMatrixPosition,
  resolveMatrixNumberFromCanvasPoint,
  TRAIN_MATRIX_BLOCKS,
  TRAIN_MATRIX_MAX_NUMBER,
  type TrainNumberMatrixData,
} from '../trainNumberMatrix.ts';

const props = defineProps<{
  matrix: TrainNumberMatrixData;
}>();

const emit = defineEmits<{
  'hover-train': [trainId: string];
  'hover-leave': [];
  'select-train': [trainId: string];
  close: [];
}>();

const BLOCK_LABELS = Array.from({ length: TRAIN_MATRIX_BLOCKS }, (_, index) => ({
  index,
  label: index === 0 ? '0' : `${index}k`,
  topPercent: (index * MATRIX_BLOCK_STRIDE / MATRIX_LOGICAL_HEIGHT) * 100,
  heightPercent: (MATRIX_BLOCK_HEIGHT / MATRIX_LOGICAL_HEIGHT) * 100,
}));

const numberFormat = new Intl.NumberFormat('zh-CN');
const canvasRef = ref<HTMLCanvasElement | null>(null);
const hoveredNumber = ref<number | null>(null);

const hoveredSlot = computed(() => (
  hoveredNumber.value !== null ? (props.matrix.slots[hoveredNumber.value - 1] ?? null) : null
));

let baseCanvas: HTMLCanvasElement | null = null;
let renderScale = 2;
let lastEmittedTrainId: string | null = null;
let pendingHoverTrainId: string | null = null;
let hasPendingHoverUpdate = false;
let hoverRafId: number | null = null;

function formatNumber(value: number): string {
  return numberFormat.format(value);
}

function getRenderScale(): number {
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  return Math.max(2, Math.min(3, Math.ceil(dpr)));
}

function cancelScheduledHover(): void {
  if (hoverRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(hoverRafId);
  }
  hoverRafId = null;
  hasPendingHoverUpdate = false;
  pendingHoverTrainId = null;
}

function flushHoverHighlight(): void {
  hoverRafId = null;
  if (!hasPendingHoverUpdate) return;
  const nextTrainId = pendingHoverTrainId;
  hasPendingHoverUpdate = false;
  if (nextTrainId === lastEmittedTrainId) return;
  if (nextTrainId) {
    lastEmittedTrainId = nextTrainId;
    emit('hover-train', nextTrainId);
  } else if (lastEmittedTrainId !== null) {
    lastEmittedTrainId = null;
    emit('hover-leave');
  }
}

function scheduleHoverHighlight(nextTrainId: string | null): void {
  if (nextTrainId === lastEmittedTrainId && !hasPendingHoverUpdate) return;
  pendingHoverTrainId = nextTrainId;
  hasPendingHoverUpdate = true;
  if (hoverRafId !== null) return;
  if (typeof requestAnimationFrame === 'function') {
    hoverRafId = requestAnimationFrame(flushHoverHighlight);
  } else {
    flushHoverHighlight();
  }
}

function clearActiveHoverHighlight(): void {
  cancelScheduledHover();
  if (lastEmittedTrainId !== null) {
    lastEmittedTrainId = null;
    emit('hover-leave');
  }
}

function rebuildBaseCanvas(): void {
  if (typeof document === 'undefined') return;
  renderScale = getRenderScale();
  const width = MATRIX_LOGICAL_WIDTH * renderScale;
  const height = MATRIX_LOGICAL_HEIGHT * renderScale;
  if (!baseCanvas) {
    baseCanvas = document.createElement('canvas');
  }
  baseCanvas.width = width;
  baseCanvas.height = height;
  const ctx = baseCanvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, MATRIX_LOGICAL_WIDTH, MATRIX_LOGICAL_HEIGHT);

  ctx.fillStyle = '#e8eef5';
  for (let number = 1; number <= TRAIN_MATRIX_MAX_NUMBER; number++) {
    const rect = getMatrixCellRect(number);
    ctx.fillRect(rect.x, rect.y, rect.size, rect.size);
  }

  ctx.fillStyle = '#e2e8f0';
  for (let block = 0; block < TRAIN_MATRIX_BLOCKS - 1; block++) {
    const dividerY = block * MATRIX_BLOCK_STRIDE + MATRIX_BLOCK_HEIGHT + Math.floor(MATRIX_BLOCK_GAP / 2);
    ctx.fillRect(0, dividerY, MATRIX_LOGICAL_WIDTH, 0.5);
  }

  const { slots } = props.matrix;
  for (let number = 1; number <= TRAIN_MATRIX_MAX_NUMBER; number++) {
    const slot = slots[number - 1];
    if (!slot) continue;
    const rect = getMatrixCellRect(number);
    ctx.fillStyle = slot.routed ? '#2563eb' : '#93c5fd';
    ctx.fillRect(rect.x, rect.y, rect.size, rect.size);
  }
}

function drawCanvas(): void {
  const canvas = canvasRef.value;
  if (!canvas || !baseCanvas) return;
  const width = MATRIX_LOGICAL_WIDTH * renderScale;
  const height = MATRIX_LOGICAL_HEIGHT * renderScale;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
  ctx.drawImage(baseCanvas, 0, 0, MATRIX_LOGICAL_WIDTH, MATRIX_LOGICAL_HEIGHT);

  if (hoveredNumber.value === null) return;
  const slot = props.matrix.slots[hoveredNumber.value - 1] ?? null;
  const { block } = numberToMatrixPosition(hoveredNumber.value);
  const rect = getMatrixCellRect(hoveredNumber.value);

  // 柔和十字辅助线，方便在 100×100 点阵中定位当前点
  ctx.fillStyle = slot ? 'rgba(249, 115, 22, 0.14)' : 'rgba(100, 116, 139, 0.12)';
  ctx.fillRect(0, rect.y, MATRIX_LOGICAL_WIDTH, MATRIX_CELL_SIZE);
  ctx.fillRect(rect.x, block * MATRIX_BLOCK_STRIDE, MATRIX_CELL_SIZE, MATRIX_BLOCK_HEIGHT);

  // 放大高亮当前指向点
  ctx.fillStyle = slot ? '#f97316' : '#64748b';
  ctx.fillRect(rect.x - 0.75, rect.y - 0.75, rect.size + 1.5, rect.size + 1.5);
}

function resolveNumberFromPointerEvent(event: MouseEvent): number | null {
  const canvas = canvasRef.value;
  if (!canvas) return null;
  const bounds = canvas.getBoundingClientRect();
  return resolveMatrixNumberFromCanvasPoint(
    event.clientX - bounds.left,
    event.clientY - bounds.top,
    bounds.width,
    bounds.height,
  );
}

function handlePointerMove(event: PointerEvent): void {
  const nextNumber = resolveNumberFromPointerEvent(event);
  if (nextNumber === hoveredNumber.value) return;
  hoveredNumber.value = nextNumber;
  drawCanvas();
  const slot = nextNumber !== null ? (props.matrix.slots[nextNumber - 1] ?? null) : null;
  scheduleHoverHighlight(slot?.routed ? slot.trainId : null);
}

function handlePointerLeave(): void {
  if (hoveredNumber.value !== null) {
    hoveredNumber.value = null;
    drawCanvas();
  }
  clearActiveHoverHighlight();
}

function handleCanvasClick(event: MouseEvent): void {
  const number = resolveNumberFromPointerEvent(event) ?? hoveredNumber.value;
  if (number === null) return;
  const slot = props.matrix.slots[number - 1] ?? null;
  if (!slot) return;
  cancelScheduledHover();
  lastEmittedTrainId = null;
  emit('select-train', slot.trainId);
}

onMounted(() => {
  rebuildBaseCanvas();
  drawCanvas();
});

watch(() => props.matrix, () => {
  hoveredNumber.value = null;
  clearActiveHoverHighlight();
  rebuildBaseCanvas();
  drawCanvas();
});

onBeforeUnmount(() => {
  clearActiveHoverHighlight();
});
</script>

<style scoped>
.train-number-matrix {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid #e2e8f0;
  min-width: 0;
}

.matrix-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.matrix-title {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
}

.matrix-header-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.matrix-count {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.matrix-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid #e2e8f0;
  border-radius: 50%;
  background: #f8fafc;
  color: #64748b;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.matrix-close-btn:hover {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.matrix-close-btn:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.matrix-x-axis {
  display: flex;
  justify-content: space-between;
  padding-left: 22px;
  margin-bottom: 3px;
  font-size: 9px;
  line-height: 1;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
  user-select: none;
}

.matrix-grid-wrap {
  display: flex;
  align-items: stretch;
  gap: 4px;
  min-width: 0;
}

.matrix-y-axis {
  position: relative;
  flex: 0 0 18px;
  user-select: none;
}

.matrix-y-label {
  position: absolute;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  font-size: 9px;
  line-height: 1;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

.matrix-canvas-box {
  flex: 1;
  min-width: 0;
}

.matrix-canvas {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 4px;
  cursor: crosshair;
  touch-action: pan-y;
}

.matrix-canvas.is-clickable {
  cursor: pointer;
}

.matrix-readout {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-height: 20px;
  margin-top: 6px;
  padding: 3px 7px;
  border-radius: 6px;
  background: #f8fafc;
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
}

.matrix-readout-code {
  flex-shrink: 0;
  color: #1d4ed8;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.matrix-readout-empty-code {
  flex-shrink: 0;
  color: #475569;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.matrix-readout-route {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #334155;
}

.matrix-readout-extra {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 4px;
  background: #e2e8f0;
  color: #475569;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.matrix-readout-muted {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #64748b;
}

@media (max-width: 767px) {
  .matrix-y-axis {
    flex-basis: 15px;
  }

  .matrix-x-axis {
    padding-left: 19px;
  }
}
</style>
