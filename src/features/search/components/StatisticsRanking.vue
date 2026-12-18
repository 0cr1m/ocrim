<template>
  <div class="statistics-rankings" :data-ranking="rankingId">
    <div v-if="columns.length > 1" class="statistics-side-tabs" role="tablist">
      <button
        v-for="side in columns"
        :key="side.key"
        type="button"
        role="tab"
        class="statistics-side-tab"
        :class="{ active: activeSide?.key === side.key }"
        :data-side="side.key"
        :aria-selected="activeSide?.key === side.key"
        @click="selectSide(side.key)"
      >{{ side.label }}</button>
    </div>

    <div v-if="activeSide" class="statistics-ranking-card">
      <h5>{{ activeSide.label }}前{{ isExpanded ? 50 : previewCount }}名</h5>
      <ol :id="listId" class="statistics-ranking-list">
        <li v-for="(entry, index) in visibleEntries" :key="entry.key">
          <button
            type="button"
            class="statistics-entry-button"
            :title="entry.title || entry.name"
            @mouseenter="handleEntryHoverEnter(entry.reference)"
            @mouseleave="handleEntryHoverLeave"
            @click="handleEntrySelect(entry.reference)"
          >
            <span class="statistics-position" :class="{ 'is-top': index < 3 }" aria-hidden="true">{{ index + 1 }}</span>
            <span class="statistics-entry">
              <span class="statistics-primary">
                <strong>{{ entry.name }}</strong>
                <span class="statistics-value">{{ entry.value }}<small v-if="unit">{{ unit }}</small></span>
              </span>
              <span v-if="entry.caption" class="statistics-caption">{{ entry.caption }}</span>
            </span>
          </button>
        </li>
      </ol>
      <p v-if="!visibleEntries.length" class="statistics-empty">暂无可统计记录。</p>
      <button
        v-if="activeSide.entries.length > previewCount"
        type="button"
        class="statistics-expand"
        :data-side="activeSide.key"
        :aria-controls="listId"
        :aria-expanded="isExpanded"
        @click="toggleExpand"
      >
        {{ isExpanded ? '收起' : '展开' }}{{ activeSide.label }}前50名<span class="statistics-chevron" aria-hidden="true"></span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';

interface RankingEntry {
  key: string;
  reference: string;
  name: string;
  title?: string;
  value: string;
  caption?: string;
}

const emit = defineEmits<{
  select: [reference: string];
  'hover-enter': [reference: string];
  'hover-leave': [];
}>();
const props = withDefaults(defineProps<{
  rankingId: string;
  columns: Array<{ key: string; label: string; entries: RankingEntry[] }>;
  unit: string;
  previewCount?: number;
}>(), { previewCount: 5 });

const selectedSideKey = ref<string | null>(null);
const isExpanded = ref(false);
let hoveredReference: string | null = null;

const activeSide = computed(() => (
  props.columns.find((side) => side.key === selectedSideKey.value)
  ?? props.columns.find((side) => side.entries.length > 0)
  ?? props.columns[0]
  ?? null
));

const listId = computed(() => (
  activeSide.value ? `${props.rankingId}-${activeSide.value.key}-expanded` : `${props.rankingId}-expanded`
));

const visibleEntries = computed(() => {
  if (!activeSide.value) return [];
  return isExpanded.value
    ? activeSide.value.entries
    : activeSide.value.entries.slice(0, props.previewCount);
});

function clearHoverState(): void {
  if (hoveredReference === null) return;
  hoveredReference = null;
  emit('hover-leave');
}

function handleEntryHoverEnter(reference: string): void {
  if (hoveredReference === reference) return;
  hoveredReference = reference;
  emit('hover-enter', reference);
}

function handleEntryHoverLeave(): void {
  clearHoverState();
}

function handleEntrySelect(reference: string): void {
  hoveredReference = null;
  emit('select', reference);
}

function selectSide(key: string): void {
  if (activeSide.value?.key === key) return;
  clearHoverState();
  selectedSideKey.value = key;
  isExpanded.value = false;
}

function toggleExpand(): void {
  isExpanded.value = !isExpanded.value;
}

onBeforeUnmount(() => {
  clearHoverState();
});
</script>

<style scoped>
.statistics-rankings {
  margin-top: 8px;
  min-width: 0;
}

.statistics-side-tabs {
  display: flex;
  gap: 3px;
  padding: 3px;
  margin-bottom: 8px;
  border-radius: 10px;
  background: #f1f5f9;
}

.statistics-side-tab {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.statistics-side-tab:hover {
  color: #1e293b;
}

.statistics-side-tab.active {
  background: #ffffff;
  color: #2563eb;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
}

.statistics-side-tab:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: -2px;
}

.statistics-ranking-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
  overflow: hidden;
}

h5 {
  margin: 0;
  padding: 6px 10px;
  color: #64748b;
  background: #f8fafc;
  border-bottom: 1px solid #f1f5f9;
  font-size: 11px;
  font-weight: 600;
}

.statistics-ranking-list {
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12px;
}

.statistics-ranking-list li {
  min-width: 0;
  border-bottom: 1px solid #f1f5f9;
}

.statistics-ranking-list li:last-child {
  border-bottom: 0;
}

.statistics-entry-button {
  display: flex;
  align-items: baseline;
  gap: 7px;
  width: 100%;
  min-width: 0;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.statistics-entry-button:hover {
  background: #eff6ff;
}

.statistics-entry-button:hover strong {
  color: #1d4ed8;
}

.statistics-entry-button:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: -2px;
}

.statistics-position {
  flex: 0 0 18px;
  color: #94a3b8;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.statistics-position.is-top {
  color: #2563eb;
}

.statistics-entry {
  flex: 1;
  min-width: 0;
}

.statistics-primary {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}

.statistics-primary strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #0f172a;
  font-weight: 600;
}

.statistics-value {
  flex-shrink: 0;
  color: #334155;
  font-variant-numeric: tabular-nums;
}

small {
  margin-left: 2px;
  font-size: 10px;
  color: #64748b;
}

.statistics-caption {
  display: block;
  margin: 2px 0 0;
  color: #64748b;
  font-size: 11px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.statistics-empty {
  margin: 0;
  padding: 10px;
  color: #64748b;
  font-size: 12px;
}

.statistics-expand {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 8px 6px;
  border: 0;
  border-top: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #475569;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.statistics-expand:hover {
  color: #1d4ed8;
  background: #eff6ff;
}

.statistics-expand:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: -2px;
}

.statistics-chevron {
  width: 5px;
  height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: translateY(-2px) rotate(45deg);
  transition: transform 0.15s ease;
}

.statistics-expand[aria-expanded="true"] .statistics-chevron {
  transform: translateY(1px) rotate(225deg);
}

@media (max-width: 767px) {
  h5 {
    padding: 6px 8px;
  }

  .statistics-ranking-list {
    font-size: 11.5px;
  }

  .statistics-entry-button {
    gap: 5px;
    padding: 6px 8px;
  }

  .statistics-position {
    flex-basis: 15px;
    font-size: 10.5px;
  }

  .statistics-primary {
    gap: 4px;
  }

  .statistics-expand {
    font-size: 11.5px;
  }
}
</style>
