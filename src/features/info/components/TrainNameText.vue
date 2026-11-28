<template>
  <template v-for="(part, index) in parts" :key="`${part}-${index}`">
    <span>{{ part }}</span><wbr v-if="index < parts.length - 1" />
  </template>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { normalizeDisplayName } from './infoCardViewHelpers.ts';

interface TrainNameTextProps {
  name: string;
}

const props = defineProps<TrainNameTextProps>();

/**
 * 功能：保留完整车次号，并把斜杠作为窄面板中的优先换行位置。
 * 输入：车次展示名。
 * 输出：除最后一段外均带尾随斜杠的文本片段。
 * 边界：空名称仍渲染为空文本；没有斜杠时只返回一个片段。
 * 副作用：无。
 */
const parts = computed(() => {
  const segments = normalizeDisplayName(props.name).split('/');
  return segments.map((segment, index) => (
    index < segments.length - 1 ? `${segment}/` : segment
  ));
});
</script>
