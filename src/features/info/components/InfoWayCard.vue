<template>
  <div class="info-card way-card">
    <InfoCardHeader
      row-class="way-card-header"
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
      <template #actions>
        <QueryDatePill
          v-if="activeTrainDate"
          :active-date="activeTrainDate"
          :default-date="defaultTrainDate"
          anchor="search"
          variant="header-control"
          compact
          :show-steppers="false"
          :is-open="isDatePickerOpen"
          @open="toggleDatePicker('search')"
        />
      </template>
    </InfoCardHeader>
    <div class="way-properties">
      <div class="way-properties-row">
        <span><b>ID:</b> {{ wayInfo.id }}</span>
        <div v-if="wayInfo.osmWayIds.length" class="osm-ids-row">
          <b class="osm-ids-label">OSM IDs:</b>
          <template v-if="wayInfo.osmWayIds.length > 1">
            <button
              ref="osmIdsTrigger"
              type="button"
              class="osm-ids-preview"
              :aria-label="`${wayInfo.osmWayIds[0]}，查看全部 OSM IDs`"
              :popovertarget="osmIdsPopoverId"
            >{{ wayInfo.osmWayIds[0] }}…</button>
            <div
              :id="osmIdsPopoverId"
              ref="osmIdsPopover"
              class="osm-ids-popover"
              popover="auto"
              role="region"
              aria-label="OSM IDs"
              tabindex="0"
              @toggle="handleOsmIdsPopoverToggle"
            >
              <b>OSM IDs</b>
              <ul class="osm-ids-list">
                <li v-for="id in wayInfo.osmWayIds" :key="id">{{ id }}</li>
              </ul>
            </div>
          </template>
          <span v-else class="osm-ids-preview">{{ wayInfo.osmWayIds[0] }}</span>
        </div>
      </div>
      <div class="way-properties-row">
        <span><b>Maxspeed:</b> {{ wayInfo.tags.maxspeed || '-' }}&nbsp;km/h</span>
        <span v-if="wayInfo.tags.usage" class="way-property-right"><b>Usage:</b> {{ wayInfo.tags.usage }}</span>
      </div>
      <div class="way-properties-row">
        <span><b>Length:</b> {{ toFixed(wayInfo.len, 3) }}&nbsp;km</span>
        <div v-if="wayInfo.neighbour?.length" class="way-neighbours">
          <b>Neighbour:</b>
          <button v-for="id in wayInfo.neighbour" :key="id" type="button" @click="showWays([id])">{{ id }}</button>
        </div>
        <div class="way-property-right">
          <b>Oneway:</b>
          <span>&nbsp;</span>
          <span v-if="wayInfo.onewayAngle !== null" v-html="showAngle(wayInfo.onewayAngle)"></span>
          <span v-else>-</span>
        </div>
        <span v-if="wayInfo.tags.service" :class="{ 'way-service-next-to-length': wayInfo.neighbour?.length }">
          <b>Service:</b> {{ wayInfo.tags.service }}
        </span>
      </div>
    </div>

    <div class="info-card-item"><b>Endpoints:</b>
      <div v-for="(endPosition, index) in endPositions" :key="index">
        [{{ endPosition[0] }}{{ getStationName(endPosition[0]) }}] <span v-html="showAngle(endPosition[1])"></span>
        <div v-for="(item, itemIndex) in endPosition[2]" :key="itemIndex">
          &nbsp;&nbsp;
          <span style="cursor: pointer; color: #3b82f6;" @click="showWays([item.nxt_wayId])">{{ item.nxt_wayId }}</span>
          {{ item.name }} <span v-if="item.angin !== undefined" v-html="showAngle(reverseAngle(item.angin))"></span>
        </div>
      </div>
    </div>
    <div class="info-card-item way-trains-section" v-if="trainDisplay.trainDirectionCounts.length || trainDisplay.trains.length">
      <div class="way-trains-header">
        <div class="way-trains-summary">
          <b>Trains</b>
          <span v-if="trainDisplay.trainDirectionCounts.length" aria-live="polite">
            (
            <span v-for="(item, index) in trainDisplay.trainDirectionCounts" :key="index">
              <span v-if="index > 0">，</span>
              {{ item.count }}
              <span v-if="item.angle !== null" v-html="showArrow(item.angle)"></span>
              <span v-else>→</span>
            </span>
            )
          </span>
          <span>:</span>
        </div>
        <div class="way-trains-controls" role="group" aria-label="列车列表显示选项">
          <button type="button" :aria-pressed="showModel" @click="showModel = !showModel">车型</button>
          <button type="button" :aria-pressed="showInterval" @click="showInterval = !showInterval">区间</button>
          <button type="button" :aria-pressed="showBothDirections" @click="showBothDirections = !showBothDirections">双向</button>
        </div>
      </div>
      <div v-if="trainDisplay.trains.length" class="way-trains-list">
        <div v-for="train in trainDisplay.trains" :key="train.trainId"
             class="way-train-item"
             :class="{ highlighted: mouseAt === train.trainId }"
             @mouseenter="trainTableMouseEnterHandler(train.trainId)"
             @mouseleave="trainTableMouseLeaveHandler()">
          <div class="way-train-main">
            <a
              href="#"
              class="way-train-code"
              :title="normalizeDisplayName(train.name)"
              @click.prevent="showTrain(train.trainId, true)"
            >
              <span class="way-train-code-primary">{{ splitTrainCode(train.name).primary }}</span>
              <span
                v-if="splitTrainCode(train.name).secondary"
                class="way-train-code-secondary"
              >{{ splitTrainCode(train.name).secondary }}</span>
            </a>
            <span v-if="showModel && train.type" class="way-train-model" :title="train.type">{{ train.type }}</span>
            <span v-if="showInterval" class="way-train-route">{{ normalizeDisplayName(train.from) }} - {{ normalizeDisplayName(train.to) }}</span>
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
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';

import { formatTime, reverseAngle, showAngle, showArrow, toFixed } from '../../../shared/formatters.ts';

import { getRailwayBaseDisplayName, getRailwayServiceDisplayLabel } from '../../../presentation/railway.ts';

import { normalizeDisplayName, splitTrainCode } from './infoCardViewHelpers.ts';

import InfoCardHeader from './InfoCardHeader.vue';
import QueryDatePill from '../../../shared/components/QueryDatePill.vue';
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
  activeTrainDate?: string | null;
  defaultTrainDate?: string | null;
  isDatePickerOpen?: boolean;
  toggleDatePicker?: (_anchor?: 'search' | 'layer' | 'train') => void;
}

const props = withDefaults(defineProps<InfoWayCardProps>(), {
  mouseAt: null,
  activeTrainDate: null,
  defaultTrainDate: null,
  isDatePickerOpen: false,
  toggleDatePicker: () => undefined,
});

const wayName = computed(() => String(props.wayInfo.tags.name || ''));
const wayDisplayName = computed(() => getRailwayBaseDisplayName(props.wayInfo.tags));
const wayServiceLabel = computed(() => getRailwayServiceDisplayLabel(props.wayInfo.tags));
const endPositions = computed(() => props.wayInfo.endpos.slice(0, 2));
const showModel = ref(true);
const showInterval = ref(true);
const showBothDirections = ref(false);
const trainDisplay = computed(() => (
  showBothDirections.value ? props.wayInfo.trainsWithNeighbours ?? props.wayInfo : props.wayInfo
));
const osmIdsPopoverId = useId();
const osmIdsTrigger = ref<HTMLButtonElement | null>(null);
const osmIdsPopover = ref<HTMLElement | null>(null);

/** 优先贴在编号右侧，窄屏沿编号右边缘对齐，并限制在视口内。 */
function positionOsmIdsPopover(): void {
  const popover = osmIdsPopover.value;
  const trigger = osmIdsTrigger.value;
  if (!trigger || !popover?.matches(':popover-open')) return;

  const gap = 8;
  const anchor = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = popover;
  const { clientWidth, clientHeight } = document.documentElement;
  const fitsRight = anchor.right + width + gap * 2 <= clientWidth;
  const fitsBelow = anchor.bottom + height + gap * 2 <= clientHeight;
  const left = fitsRight ? anchor.right + gap : anchor.right - width;
  const top = fitsRight ? anchor.top : (fitsBelow ? anchor.bottom + gap : anchor.top - height - gap);
  popover.style.left = `${Math.max(gap, Math.min(left, clientWidth - width - gap))}px`;
  popover.style.top = `${Math.max(gap, Math.min(top, clientHeight - height - gap))}px`;
  popover.style.visibility = 'visible';
}

function stopOsmIdsPopoverPositioning(): void {
  window.removeEventListener('resize', positionOsmIdsPopover);
  window.removeEventListener('scroll', positionOsmIdsPopover, true);
}

function handleOsmIdsPopoverToggle(): void {
  const popover = osmIdsPopover.value;
  if (popover?.matches(':popover-open')) {
    positionOsmIdsPopover();
    window.addEventListener('resize', positionOsmIdsPopover);
    window.addEventListener('scroll', positionOsmIdsPopover, { capture: true, passive: true });
  } else {
    if (popover) popover.style.visibility = '';
    stopOsmIdsPopoverPositioning();
  }
}

watch(() => props.wayInfo.id, () => {
  const popover = osmIdsPopover.value;
  if (popover?.matches(':popover-open')) popover.hidePopover();
});

onBeforeUnmount(stopOsmIdsPopoverPositioning);
</script>

<style scoped>
.way-service-label {
  font-size: 0.72em;
  color: #64748b;
}

.way-trains-header,
.way-trains-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}

.way-trains-header {
  flex-wrap: wrap;
}

.way-trains-summary {
  white-space: nowrap;
}

.way-trains-controls {
  margin-inline-start: auto;
}

.way-trains-controls button {
  min-height: 24px;
  padding: 2px 5px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #64748b;
  font: inherit;
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
}

.way-trains-controls button[aria-pressed="true"] {
  color: #475569;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.way-trains-controls button:hover {
  background: #f1f5f9;
}

.way-trains-controls button:focus-visible {
  outline: 2px solid #64748b;
  outline-offset: 1px;
}

.way-properties {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 5px;
  color: #1e293b;
  font-size: 0.8em;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}

.way-properties b {
  font-weight: 600;
}

.way-properties-row {
  display: grid;
  grid-template-columns: minmax(0, 9fr) minmax(0, 11fr);
  align-items: baseline;
  gap: 5px 8px;
  overflow-wrap: anywhere;
}

.way-property-right {
  grid-column: 2;
}

.way-service-next-to-length {
  grid-row: 1;
  grid-column: 2;
}

.way-neighbours {
  display: flex;
  grid-column: 1;
  flex-wrap: wrap;
  gap: 0 0.35em;
  min-width: 0;
}

.way-neighbours button {
  padding: 0;
  border: 0;
  background: transparent;
  color: #2563eb;
  font: inherit;
  cursor: pointer;
}

.way-neighbours button:hover {
  text-decoration: underline;
}

.osm-ids-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 0.4em;
  min-width: 0;
}

.osm-ids-label {
  flex: 0 0 auto;
}

.osm-ids-preview {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

button.osm-ids-preview {
  padding: 0;
  border: 0;
  background: transparent;
  color: #2563eb;
  font: inherit;
  cursor: pointer;
}

button.osm-ids-preview:hover {
  text-decoration: underline;
}

.osm-ids-popover {
  position: fixed;
  inset: auto;
  box-sizing: border-box;
  min-width: 8em;
  max-width: calc(100vw - 16px);
  max-height: min(210px, calc(100dvh - 16px));
  margin: 0;
  padding: 8px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #fff;
  color: inherit;
  box-shadow: 0 4px 14px rgb(15 23 42 / 12%);
  overflow: auto;
  overscroll-behavior: contain;
  visibility: hidden;
}

.osm-ids-list {
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}
</style>
