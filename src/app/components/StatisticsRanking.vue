<template>
  <div class="statistics-rankings" :data-ranking="rankingId">
    <div class="statistics-ranking-columns" :class="{ 'statistics-ranking-single': singleRanking }">
      <div v-for="side in previews" :key="side.key" class="statistics-ranking-preview">
        <h5>{{ side.label }}前{{ singleRanking && expandedSide === side.key ? 50 : previewCount }}名</h5>
        <ol :id="singleRanking ? `${rankingId}-${side.key}-expanded` : undefined" class="statistics-ranking-list"
          :class="{ 'statistics-ranking-grid': singleRanking }"
          :style="singleRanking ? { gridTemplateRows: `repeat(${Math.max(1, Math.ceil(side.entries.length / 2))}, auto)` } : undefined">
          <li v-for="(entry, index) in side.entries" :key="entry.key">
            <button type="button" class="statistics-entry-button" :title="entry.title || entry.name" @click="emit('select', entry.reference)">
              <span class="statistics-position" aria-hidden="true">{{ index + 1 }}</span>
              <span class="statistics-entry">
                <span class="statistics-primary"><strong>{{ entry.name }}</strong><span class="statistics-value">{{ entry.value }}<small v-if="unit">{{ unit }}</small></span></span>
                <span v-if="entry.caption" class="statistics-caption">{{ entry.caption }}</span>
              </span>
            </button>
          </li>
        </ol>
        <p v-if="!side.entries.length" class="statistics-empty">暂无可统计记录。</p>
        <button v-if="side.total > previewCount" type="button" class="statistics-expand" :data-side="side.key"
          :aria-controls="`${rankingId}-${side.key}-expanded`" :aria-expanded="expandedSide === side.key"
          @click="expandedSide = expandedSide === side.key ? null : side.key">
          {{ expandedSide === side.key ? '收起' : '展开' }}{{ side.label }}前50名<span class="statistics-chevron" aria-hidden="true"></span>
        </button>
      </div>
    </div>
    <template v-for="side in singleRanking ? [] : columns" :key="side.key">
      <section v-if="expandedSide === side.key" :id="`${rankingId}-${side.key}-expanded`" class="statistics-ranking-expanded" :aria-label="`${side.label}前50名`">
        <h5>{{ side.label }}前50名</h5>
        <ol class="statistics-ranking-list statistics-ranking-grid" :style="{ gridTemplateRows: `repeat(${Math.ceil(side.entries.length / 2)}, auto)` }">
          <li v-for="(entry, index) in side.entries" :key="entry.key">
            <button type="button" class="statistics-entry-button" :title="entry.title || entry.name" @click="emit('select', entry.reference)">
              <span class="statistics-position" aria-hidden="true">{{ index + 1 }}</span>
              <span class="statistics-entry">
                <span class="statistics-primary"><strong>{{ entry.name }}</strong><span class="statistics-value">{{ entry.value }}<small v-if="unit">{{ unit }}</small></span></span>
                <span v-if="entry.caption" class="statistics-caption">{{ entry.caption }}</span>
              </span>
            </button>
          </li>
        </ol>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

interface RankingEntry { key: string; reference: string; name: string; title?: string; value: string; caption?: string }
const emit = defineEmits<{ select: [reference: string] }>();
const props = withDefaults(defineProps<{
  rankingId: string;
  columns: Array<{ key: string; label: string; entries: RankingEntry[] }>;
  unit: string;
  previewCount?: number;
}>(), { previewCount: 5 });
const expandedSide = ref<string | null>(null);
const singleRanking = computed(() => props.columns.length === 1);
const previews = computed(() => props.columns.map(side => ({
  ...side, total: side.entries.length,
  entries: singleRanking.value && expandedSide.value === side.key ? side.entries : side.entries.slice(0, props.previewCount),
})));
</script>

<style scoped>
.statistics-ranking-columns, .statistics-ranking-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 16px; }
.statistics-ranking-grid { grid-auto-flow: column; column-gap: 32px; }
.statistics-ranking-columns { margin-top: 10px; }
.statistics-ranking-columns.statistics-ranking-single { grid-template-columns: minmax(0, 1fr); }
.statistics-ranking-preview { display: flex; flex-direction: column; min-width: 0; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; }
h5 { margin: 0; padding: 8px 10px; color: #475569; background: #f8fafc; font-size: 12px; font-weight: 600; }
.statistics-ranking-list { margin: 0; padding: 0 10px; list-style: none; font-size: 12px; }
.statistics-ranking-list li { min-width: 0; border-bottom: 1px solid #f1f5f9; }
.statistics-ranking-list li:last-child { border-bottom: 0; }
.statistics-entry-button { display: flex; align-items: baseline; gap: 6px; width: 100%; min-width: 0; padding: 7px 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.statistics-entry-button:hover { background: #eff6ff; }
.statistics-entry-button:hover strong { color: #1d4ed8; }
.statistics-entry-button:focus-visible { outline: 2px solid #2563eb; outline-offset: -2px; }
.statistics-position { flex: 0 0 18px; color: #94a3b8; font-size: 11px; font-variant-numeric: tabular-nums; }
.statistics-entry { flex: 1; min-width: 0; }
.statistics-primary { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; white-space: nowrap; }
.statistics-primary strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: #0f172a; font-weight: 500; }
.statistics-value { flex-shrink: 0; font-variant-numeric: tabular-nums; }
small { margin-left: 3px; font-size: 10px; color: #64748b; }
.statistics-caption { display: block; margin: 2px 0 0; color: #64748b; font-size: 11px; overflow-wrap: anywhere; }
.statistics-empty { margin: 0; padding: 8px 10px; color: #64748b; font-size: 12px; }
.statistics-expand { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; margin-top: auto; padding: 8px 4px; border: 0; border-top: 1px solid #e2e8f0; background: #f8fafc; color: #475569; font: inherit; font-size: 12px; cursor: pointer; }
.statistics-expand:hover { color: #1d4ed8; background: #eff6ff; }
.statistics-expand:focus-visible { outline: 2px solid #2563eb; outline-offset: -2px; }
.statistics-chevron { width: 5px; height: 5px; border-right: 1px solid currentColor; border-bottom: 1px solid currentColor; transform: translateY(-2px) rotate(45deg); }
.statistics-expand[aria-expanded="true"] .statistics-chevron { transform: translateY(2px) rotate(225deg); }
.statistics-ranking-expanded { margin-top: 12px; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; }
@media (max-width: 540px) {
  .statistics-ranking-columns { column-gap: 8px; }
  .statistics-ranking-grid { column-gap: 20px; }
  h5 { padding: 7px 6px; }
  .statistics-ranking-list { padding: 0 6px; font-size: 11px; }
  .statistics-entry-button, .statistics-primary { gap: 3px; }
  .statistics-position { flex-basis: 12px; font-size: 10px; }
  small { margin-left: 2px; font-size: 9px; }
  .statistics-expand { gap: 6px; font-size: 11px; }
}
</style>
