<template>
  <div class="timeline-schedule" :class="{ 'timeline-schedule-transfer': mode === 'transfer', 'timeline-readonly': readOnly }">
    <div 
      v-for="(item, index) in displayItems" 
      :key="item.expansionKey"
      class="timeline-row" 
      :class="{ 
        'type-way': item.type === 'w', 
        'type-pass': item.type === 'p', 
        'type-stats': item.type === 'stats',
        'type-stop': item.type === 'train-stop'
      }"
    >
      <!-- Time Column -->
      <div v-if="mode === 'route'" class="timeline-time" style="width: 20px;"></div>
      <div v-else class="timeline-time">
        <template v-if="item.isStop">
          <div v-if="hasTimelineTime(item.arrive)" class="time-item arrival">
            <span class="time-text">
              {{ formatTime(item.arrive) }}<span v-if="formatDay(item.arrive) > 0" class="day-sup">+{{ formatDay(item.arrive) }}</span>
            </span>
            <span class="time-label">到</span>
          </div>
          <div v-if="hasTimelineTime(item.leave)" class="time-item departure">
            <span class="time-text">
              {{ formatTime(item.leave) }}<span v-if="formatDay(item.leave) > 0" class="day-sup">+{{ formatDay(item.leave) }}</span>
            </span>
            <span class="time-label">开</span>
          </div>
        </template>
      </div>

      <!-- Node/Line -->
      <div class="timeline-node-container">
        <div class="line-top" :class="{ invisible: index === 0, 'has-dash': dashSegments.top[index] }"></div>
        
        <!-- Pass Node (Small Checkpoint) -->
        <div v-if="item.type === 'p'" class="station-node node-pass"></div>
        
        <!-- Train Stop Node (Reuse Pass Node Style) -->
        <div v-else-if="item.type === 'train-stop'" class="station-node node-pass"></div>
        
        <!-- Standard Node (Red Hollow) - Exclude non-station presentation rows -->
        <div v-else-if="isStandardNodeItem(item)" class="station-node"></div>
        
        <div class="line-bottom" :class="{ invisible: index === displayItems.length - 1, 'has-dash': dashSegments.bottom[index] }"></div>
      </div>

      <!-- Content -->
      <div class="timeline-station">
        <!-- Walking Way -->
        <div v-if="item.type === 'w'" class="way-info" @click="$emit('show-ways', item.ids)">
          {{ item.name }}<span v-if="item.serviceLabel" class="way-service-label">（{{ item.serviceLabel }}）</span>
          <span class="way-dist">（{{ toFixed(item.dist, 3) }} km）</span>
        </div>
        
        <!-- Pass Station -->
        <div v-else-if="item.type === 'p'" class="pass-info">
          {{ normalizeDisplayName(item.name) }}（越行）
        </div>
        
        <!-- Stats Info -->
        <div v-else-if="item.type === 'stats'" class="segment-info" style="padding-left: 0;">
          <template v-if="mode === 'train'">
            区间 {{ item.segdist }} km, {{ item.segtime }} min, 均速 {{ item.segspeed }} km/h
          </template>
        </div>
        
        <!-- Custom Info HTML -->
        <div v-else-if="item.type === 'info'" class="segment-info" style="padding-left: 0;">
          <div v-html="item.html"></div>
        </div>
        
        <!-- Train Group Header (Transfer Leg) -->
        <div v-else-if="item.type === 'train-group'" class="train-group-info" :style="getTransferItemStyle(item)">
          <div class="train-group-header">
            <span
              class="train-badge"
              @mouseenter="!readOnly && $emit('hover-transfer-train', item)"
              @mouseleave="!readOnly && $emit('leave-transfer-train', item)"
            ><TrainNameText :name="item.name" /></span>
            <span class="train-desc">{{ item.desc }}</span>
          </div>
          <button
            v-if="!readOnly"
            type="button"
            class="train-expand-trigger"
            :aria-expanded="item.expanded"
            :aria-label="`${item.name} 停站详情`"
            @click="toggleExpand(item.expansionKey)"
          >
            <svg class="expand-icon" :class="{ expanded: item.expanded }" viewBox="0 0 24 24" width="16" height="16">
              <path width="24" height="24" fill="currentColor" d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/>
            </svg>
            <span class="expand-label">{{ item.duration }}（{{ item.stops ? item.stops.length + 2 : 2 }} 站）</span>
          </button>
          <span v-else class="train-duration">{{ item.duration }}</span>
        </div>
        
        <!-- Expanded Train Stop Item (Reuse pass-info style, smaller font) -->
        <div v-else-if="item.type === 'train-stop'" class="transfer-stop-info" :style="getTransferItemStyle(item)">
          {{ item.name }}
        </div>
        
        <!-- Standard Station -->
        <div v-else style="display: flex; flex-direction: column;">
          <component :is="readOnly ? 'span' : 'a'" :href="readOnly ? undefined : '#'" @click.prevent="!readOnly && $emit('show-station', [[item.name]])">
            {{ normalizeDisplayName(item.name) }}
            <span v-if="item.transferDuration" class="transfer-duration">（中转{{ item.transferDuration }}）</span>
            <span v-if="item.type && item.type.includes('r')" style="font-size: 0.6em; color: #888;">（换向）</span>
          </component>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { formatTime, formatDay, toFixed } from '../../../shared/formatters.ts';
import { hasTimelineTime, normalizeDisplayName } from './infoCardViewHelpers.ts';
import TrainNameText from './TrainNameText.vue';
import {
  buildTimelineDisplayItems,
  toggleTimelineExpansion,
} from './timelineExpansion.ts';
import type { TimelineDisplayItem } from './timelineExpansion.ts';
import type { WayId } from '../../../../core/index.ts';
import type { RouteDisplayStationType } from '../../../presentation/routeTypes.ts';

type TimelineMode = 'route' | 'train' | 'transfer' | string;
type TimelineTime = number | string;
type TimelineCommon = {
  isStop?: boolean;
  arrive?: TimelineTime;
  leave?: TimelineTime;
  transferDuration?: string | null;
  color?: string;
  dashToNext?: boolean;
};
type TimelineStationItem = TimelineCommon & {
  type?: RouteDisplayStationType;
  name: string;
};
type TimelineWayItem = TimelineCommon & {
  type: 'w';
  name: string;
  ids: WayId[];
  dist: number;
  serviceLabel?: string;
};
type TimelineStatsItem = TimelineCommon & {
  type: 'stats';
  segdist?: string;
  segtime?: number | string;
  segspeed?: number | string;
};
type TimelineInfoItem = TimelineCommon & {
  type: 'info';
  html: string;
};
type TimelineTrainGroupItem = TimelineCommon & {
  type: 'train-group';
  trainId: string;
  name: string;
  desc: string;
  duration: string;
  stops: string[];
  expanded: boolean;
};
type TimelineTrainStopItem = TimelineCommon & {
  type: 'train-stop';
  name: string;
};
type TimelineItem =
  | TimelineStationItem
  | TimelineWayItem
  | TimelineStatsItem
  | TimelineInfoItem
  | TimelineTrainGroupItem
  | TimelineTrainStopItem;

interface TimelineViewProps {
  items: TimelineItem[];
  mode: TimelineMode;
  readOnly?: boolean;
}

const props = withDefaults(defineProps<TimelineViewProps>(), { readOnly: false });
type TimelineRenderedItem = TimelineDisplayItem<TimelineItem>;

defineEmits<{
  (_event: 'show-ways', _ids: number[]): void;
  (_event: 'show-station', _stations: string[][]): void;
  (_event: 'hover-transfer-train', _item: TimelineTrainGroupItem): void;
  (_event: 'leave-transfer-train', _item: TimelineItem): void;
}>();

const expandedKeys = ref<Set<string>>(new Set());
const displayItems = computed<TimelineRenderedItem[]>(() => (
  buildTimelineDisplayItems(props.items, expandedKeys.value)
));

watch(() => props.items, () => {
  expandedKeys.value = new Set();
});

const dashSegments = computed(() => {
  const items = displayItems.value;
  const top = new Array(items.length).fill(false);
  const bottom = new Array(items.length).fill(false);

  items.forEach((item, index) => {
    if (!item?.dashToNext || index >= items.length - 1) return;
    bottom[index] = true;
    top[index + 1] = true;
  });

  return { top, bottom };
});

const isStandardNodeItem = (item: TimelineRenderedItem): boolean => (
  !['w', 'stats', 'info', 'train-group', 'train-stop'].includes(item.type || '')
);

const toggleExpand = (expansionKey: string) => {
  expandedKeys.value = toggleTimelineExpansion(expandedKeys.value, expansionKey);
};

/**
 * 功能：为换乘列车段与其展开停站注入统一颜色变量。
 * 副作用：无。
 * @param {{ color?: string } | undefined} item
 * @returns {Record<string, string> | undefined}
 */
const getTransferItemStyle = (item: TimelineRenderedItem | undefined): Record<string, string> | undefined => {
  if (!item?.color) return undefined;
  return {
    '--transfer-train-color': item.color,
    '--transfer-train-color-soft': `${item.color}22`,
  };
};
</script>

<style scoped>
.timeline-schedule {
  display: flex;
  flex-direction: column;
  background: transparent;
  box-shadow: none;
  padding: 10px 0;
  margin-top: 6px;
  border-radius: 0;
  color: #333;
}

.timeline-row {
  display: flex;
  min-width: 0;
  align-items: stretch;
}

.timeline-time {
  width: 62px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-end;
  padding-right: 6px;
  font-family: Menlo, Monaco, Consolas, "Courier New", monospace;
  font-weight: bold;
}

.time-item {
  display: flex;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  line-height: 1.2;
  color: #1f3b64;
}

.time-label {
  font-size: 10px;
  transform: scale(0.9);
  color: #999;
}

.day-sup {
  vertical-align: super;
  font-size: 0.7em;
  margin-left: 1px;
}

.timeline-node-container {
  width: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.line-top,
.line-bottom {
  width: 3px;
  background-color: #1d4ed8;
  flex-grow: 1;
  opacity: 0.8;
  position: relative;
}

.line-top.has-dash,
.line-bottom.has-dash {
  background-color: transparent;
}

.line-top.has-dash::after,
.line-bottom.has-dash::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  border-left: 2px dashed #1d4ed8;
  opacity: 0.8;
  pointer-events: none;
}

.invisible {
  visibility: hidden;
}

.station-node {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 3px solid #1d4ed8;
  background-color: #ffffff;
  flex-shrink: 0;
  z-index: 1;
}

.timeline-station {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  padding-left: 10px;
  font-size: 20px;
  font-weight: bold;
  letter-spacing: 0.5px;
  border-bottom: 1px solid #f0f0f0;
}

.timeline-row:last-child .timeline-station {
  border-bottom: none;
}

.timeline-station a {
  color: #333;
  text-decoration: none;
}

.node-pass {
  border: 2px solid #ccc;
  width: 10px;
  height: 10px;
  background-color: #ffffff;
}

.way-info {
  font-size: 13px;
  color: #666;
  cursor: pointer;
  font-weight: normal;
}

.way-info:hover {
  text-decoration: underline;
  color: #000;
}

.way-dist {
  font-size: 0.8em;
  color: #999;
}

.way-service-label {
  font-size: 0.78em;
  color: #888;
}

.pass-info {
  font-size: 15px;
  color: #999;
  font-style: italic;
  font-weight: normal;
}

.type-way .timeline-station,
.type-pass .timeline-station {
  border-bottom: 1px solid #f8f8f8;
  min-height: 26px;
}

.type-way,
.type-pass,
.type-stats {
  min-height: 0;
}

.timeline-row:not(.type-way):not(.type-pass):not(.type-stats) .timeline-station,
.timeline-row:not(.type-way):not(.type-pass):not(.type-stats) .timeline-time {
  padding-top: 4px;
  padding-bottom: 4px;
}

.type-stats .timeline-station {
  border-bottom: 1px solid #f8f8f8;
  min-height: 26px;
}

.segment-info {
  font-size: 9.2px;
  color: #888;
  font-weight: normal;
}

.train-group-info {
  width: 100%;
  min-width: 0;
  padding-left: 10px;
  border-left: 3px solid var(--transfer-train-color, #0070c0);
}

.train-group-header {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 2px;
}

.train-badge {
  max-width: 100%;
  background-color: var(--transfer-train-color-soft, rgba(0, 112, 192, 0.1)); /* Transparent blue */
  color: var(--transfer-train-color, #0070c0); /* Solid blue text */
  padding: 2px 8px; /* Slightly more horizontal padding */
  font-weight: 600;
  font-size: 0.5em;
  border-radius: 99px; /* Pill shape */
  cursor: pointer;
  line-height: 1.2;
  overflow-wrap: break-word;
}

.train-desc {
  min-width: 0;
  font-size: 13px; /* Previously 0.6em (~12px), increased slightly */
  font-weight: 400;
  color: #555; /* Slightly darker */
  overflow-wrap: break-word;
}

.train-expand-trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: #333;
  font-size: 12px;
  user-select: none;
  margin-top: 4px; /* Increased separation */
  font-weight: 400;
  width: fit-content;
  padding: 0;
  border: 0;
  background: transparent;
  font-family: inherit;
}

.train-expand-trigger:focus-visible {
  border-radius: 4px;
  outline: 2px solid #2563eb;
  outline-offset: 2px;
}

.train-duration { display: block; margin-top: 3px; color: #666; font-size: 12px; font-weight: 400; }
.timeline-readonly .train-badge { cursor: default; }

.expand-icon {
  transition: transform 0.2s;
  color: #000; /* Black icon */
}

.expand-icon.expanded {
  transform: rotate(180deg);
}

/* Ensure type-stop rows don't have excessive border/padding if not desired */
.type-stop .timeline-station {
  min-height: 24px; /* Slightly compact */
  border-bottom: 1px solid #f8f8f8; /* Keep consistent separation */
}

.transfer-stop-info {
  font-size: 13px;
  color: var(--transfer-train-color, #888);
  opacity: 0.82;
  font-style: normal;
  font-weight: normal;
}

.transfer-duration {
  font-size: 0.6em;
  color: #666;
  font-weight: normal;
}

.timeline-schedule-transfer {
  padding: 4px 0 0;
  margin-top: 2px;
}

.timeline-schedule-transfer .timeline-time {
  width: 58px;
  padding-right: 4px;
}

.timeline-schedule-transfer .time-item {
  font-size: 10px;
}

.timeline-schedule-transfer .timeline-node-container {
  width: 18px;
}

.timeline-schedule-transfer .timeline-station {
  padding-left: 8px;
  font-size: 19px;
  letter-spacing: 0.2px;
}

.timeline-schedule-transfer .timeline-row:not(.type-way):not(.type-pass):not(.type-stats) .timeline-station,
.timeline-schedule-transfer .timeline-row:not(.type-way):not(.type-pass):not(.type-stats) .timeline-time {
  padding-top: 3px;
  padding-bottom: 3px;
}

.timeline-schedule-transfer .segment-info {
  font-size: 9.6px;
}

.timeline-schedule-transfer .train-group-info {
  padding-left: 0;
  border-left: none;
}

.timeline-schedule-transfer .train-group-header {
  gap: 6px;
  margin-bottom: 2px;
  flex-wrap: wrap;
}

.timeline-schedule-transfer .train-badge {
  padding: 1px 7px;
  font-size: 0.5em;
}

.timeline-schedule-transfer .train-desc {
  font-size: 13px;
  line-height: 1.15;
  color: #333;
}

.timeline-schedule-transfer .train-expand-trigger {
  gap: 3px;
  font-size: 12px;
  margin-top: 3px;
  color: #666;
}

.timeline-schedule-transfer .expand-icon {
  width: 14px;
  height: 14px;
  color: #666;
}

.timeline-schedule-transfer .type-stop .timeline-station {
  min-height: 22px;
}

.timeline-schedule-transfer .transfer-stop-info {
  font-size: 13px;
}

.timeline-schedule-transfer .transfer-duration {
  font-size: 0.56em;
}
</style>
