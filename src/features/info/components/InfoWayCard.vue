<template>
  <div class="info-card">
    <InfoCardHeader
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header">
        <span :style="wayName.trim() ? { cursor: 'pointer', color: '#3b82f6' } : undefined" @click="showRail(wayName)">
          {{ wayDisplayName }}<span v-if="wayServiceLabel" class="way-service-label">（{{ wayServiceLabel }}）</span>
        </span>
      </div>
    </InfoCardHeader>
    <div class="info-card-item"><b>ID:</b> {{ wayInfo.id }}</div>
    <div
      v-if="wayInfo.osmWayIds.length"
      class="info-card-item osm-ids-row"
      :class="{ 'is-expanded': osmIdsExpanded }"
    >
      <b class="osm-ids-label">OSM IDs:</b>
      <span
        ref="osmIdsTextRef"
        class="osm-ids-text"
        :class="{ 'is-expanded': osmIdsExpanded }"
      >{{ osmIdsText }}</span>
      <button
        v-if="osmIdsOverflowing"
        type="button"
        class="osm-ids-toggle"
        :aria-expanded="osmIdsExpanded"
        :aria-label="osmIdsExpanded ? '收起 OSM IDs' : '展开 OSM IDs'"
        :title="osmIdsExpanded ? '收起' : '展开'"
        @click="toggleOsmIds"
      >
        <svg
          class="osm-ids-toggle-icon"
          :class="{ 'is-expanded': osmIdsExpanded }"
          viewBox="0 0 20 20"
          aria-hidden="true"
        >
          <path d="M6 8l4 4 4-4" />
        </svg>
      </button>
    </div>
    <div class="info-card-item" v-if="wayInfo.tags.maxspeed"><b>Maxspeed:</b> {{ wayInfo.tags.maxspeed }} km/h</div>
    <div class="info-card-item" v-if="wayInfo.tags.usage"><b>Usage:</b> {{ wayInfo.tags.usage }}</div>
    <div class="info-card-item" v-if="wayInfo.tags.service"><b>Service:</b> {{ wayInfo.tags.service }}</div>
    <div class="info-card-item"><b>Length:</b> {{ toFixed(wayInfo.len, 3) }} km</div>

    <div class="info-card-item" v-if="wayInfo.neighbour && wayInfo.neighbour.length"><b>Neighbour:</b>
      <span v-for="id in wayInfo.neighbour" :key="id">
        <span>&nbsp;</span><span style="cursor: pointer; color: #3b82f6;" @click="showWays([id])">{{ id }}</span>
      </span>
    </div>
    <div class="info-card-item"><b>Oneway:</b>
      <span>&nbsp;</span>
      <span v-if="wayInfo.onewayAngle !== null" v-html="showAngle(wayInfo.onewayAngle)"></span>
      <span v-else>-</span>
    </div>

    <div class="info-card-item"><b>Endpos:</b>
      <div v-for="(endPosition, index) in endPositions" :key="index">
        [{{ endPosition[0] }}{{ getStationName(endPosition[0]) }}] <span v-html="showAngle(endPosition[1])"></span>
        <div v-for="(item, itemIndex) in endPosition[2]" :key="itemIndex">
          &nbsp;&nbsp;
          <span style="cursor: pointer; color: #3b82f6;" @click="showWays([item.nxt_wayId])">{{ item.nxt_wayId }}</span>
          {{ item.name }} <span v-if="item.angin !== undefined" v-html="showAngle(reverseAngle(item.angin))"></span>
        </div>
      </div>
    </div>
    <div class="info-card-item" v-if="wayInfo.trainDirectionCounts?.length || wayInfo.trains?.length">
      <template v-if="wayInfo.trainDirectionCounts?.length">
        <b>Trains</b>
        <span>
          (
          <span v-for="(item, index) in wayInfo.trainDirectionCounts" :key="index">
            <span v-if="index > 0">，</span>
            {{ item.count }}
            <span v-if="item.angle !== null" v-html="showArrow(item.angle)"></span>
            <span v-else>→</span>
          </span>
          )
        </span>
        <span>:</span>
      </template>
      <b v-else>Trains:</b>
      <div v-if="wayInfo.trains?.length" class="way-trains-list">
        <div v-for="(train, index) in wayInfo.trains" :key="index"
             class="way-train-item"
             :class="{ highlighted: mouseAt === train.trainId }"
             @mouseenter="trainTableMouseEnterHandler(train.trainId)"
             @mouseleave="trainTableMouseLeaveHandler()">
          <div class="way-train-main">
            <a href="#" @click.prevent="showTrain(train.trainId, true)"><TrainNameText :name="train.name" /></a>
            <span v-if="train.type" class="way-train-model" :title="train.type">{{ train.type }}</span>
            <span class="way-train-route">{{ normalizeDisplayName(train.from) }} - {{ normalizeDisplayName(train.to) }}</span>
          </div>
          <div v-if="train.passTime !== null && train.passTime !== undefined" class="way-train-meta">
            <span
              v-if="train.directionAngle !== null && train.directionAngle !== undefined"
              class="way-train-pass-arrow"
              v-html="showArrow(train.directionAngle)"
            ></span>
            <span class="way-train-time">{{ formatTime(train.passTime) }}</span>
          </div>
        </div>
      </div>
      <span v-else>&nbsp;-</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { formatTime, reverseAngle, showAngle, showArrow, toFixed } from '../../../shared/formatters.ts';

import { getRailwayBaseDisplayName, getRailwayServiceDisplayLabel } from '../../../presentation/railway.ts';

import { normalizeDisplayName } from './infoCardViewHelpers.ts';

import InfoCardHeader from './InfoCardHeader.vue';
import TrainNameText from './TrainNameText.vue';
import type { InfoWayPayload } from '../../../presentation/infoTypes.ts';

interface InfoWayCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  wayInfo: InfoWayPayload;
  showRail: (_railName: string) => void;
  showWays: (_wayIds: number[]) => void;
  getStationName: (_nodeId: number) => string;
  mouseAt?: string | null;
  trainTableMouseEnterHandler: (_trainId: string) => void;
  trainTableMouseLeaveHandler: () => void;
  showTrain: (_trainReference: string, _zoom: boolean) => void | Promise<void>;
}

const props = withDefaults(defineProps<InfoWayCardProps>(), {
  mouseAt: null,
});

const wayName = computed(() => String(props.wayInfo.tags.name || ''));
const wayDisplayName = computed(() => getRailwayBaseDisplayName(props.wayInfo.tags));
const wayServiceLabel = computed(() => getRailwayServiceDisplayLabel(props.wayInfo.tags));
const endPositions = computed(() => props.wayInfo.endpos.slice(0, 2));
const osmIdsText = computed(() => props.wayInfo.osmWayIds.join(', '));
const osmIdsTextRef = ref<HTMLElement | null>(null);
const osmIdsExpanded = ref(false);
const osmIdsOverflowing = ref(false);
let osmIdsResizeObserver: ResizeObserver | null = null;

/**
 * 功能：测量收起状态下的 OSM ID 文本是否超出单行可用宽度。
 * 输入：无，读取当前文本元素尺寸。
 * 输出：无。
 * 副作用：更新展开按钮是否显示；展开状态或元素未挂载时不改动。
 */
function measureOsmIdsOverflow(): void {
  const element = osmIdsTextRef.value;
  if (!element || osmIdsExpanded.value) return;
  osmIdsOverflowing.value = element.scrollWidth > element.clientWidth + 1;
}

/**
 * 功能：切换 OSM ID 列表的单行收起与完整展开状态。
 * 输入：无。
 * 输出：无。
 * 副作用：更新展开状态；收起后重新测量，宽度足够时移除按钮。
 */
function toggleOsmIds(): void {
  osmIdsExpanded.value = !osmIdsExpanded.value;
  if (!osmIdsExpanded.value) void nextTick(measureOsmIdsOverflow);
}

onMounted(() => {
  void nextTick(() => {
    measureOsmIdsOverflow();
    const element = osmIdsTextRef.value;
    if (!element || typeof ResizeObserver === 'undefined') return;
    osmIdsResizeObserver = new ResizeObserver(measureOsmIdsOverflow);
    osmIdsResizeObserver.observe(element);
  });
});

watch(osmIdsText, () => {
  osmIdsExpanded.value = false;
  void nextTick(measureOsmIdsOverflow);
});

onBeforeUnmount(() => {
  osmIdsResizeObserver?.disconnect();
  osmIdsResizeObserver = null;
});
</script>

<style scoped>
.way-service-label {
  font-size: 0.72em;
  color: #64748b;
}

.osm-ids-row {
  display: flex;
  align-items: center;
  gap: 0.4em;
  min-width: 0;
}

.osm-ids-row.is-expanded {
  align-items: flex-start;
}

.osm-ids-label,
.osm-ids-toggle {
  flex: 0 0 auto;
}

.osm-ids-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.osm-ids-text.is-expanded {
  overflow: visible;
  text-overflow: clip;
  white-space: normal;
}

.osm-ids-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  padding: 0;
  background: transparent;
  color: #94a3b8;
  cursor: pointer;
  opacity: 0.7;
  transition: color 0.15s ease, background-color 0.15s ease, opacity 0.15s ease;
}

.osm-ids-toggle:hover {
  background: #f1f5f9;
  color: #64748b;
  opacity: 1;
}

.osm-ids-toggle:focus-visible {
  outline: 2px solid #94a3b8;
  outline-offset: 2px;
}

.osm-ids-toggle-icon {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.75;
  transition: transform 0.15s ease;
}

.osm-ids-toggle-icon.is-expanded {
  transform: rotate(180deg);
}
</style>
