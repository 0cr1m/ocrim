<template>
  <Teleport to="body">
    <dialog id="transfer-arrival-dialog" ref="dialogRef" class="transfer-arrival-dialog" aria-labelledby="transfer-arrival-title"
      @close="emit('close')" @click="closeOnBackdrop">
      <header>
        <div class="arrival-heading"><h2 id="transfer-arrival-title">到达时间</h2><p v-if="result" :title="`${result.fromStation} → ${result.toStation}`">{{ result.fromStation }} → {{ result.toStation }}</p></div>
        <DialogCloseButton label="关闭到达时间图表" @close="dialogRef?.close()" />
      </header>
      <div v-if="result" class="transfer-arrival-content">
        <TransferArrivalChart :ranges="result.ranges" />
      </div>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { ArrivalTimeChartResult } from '../arrivalTimeChart.ts';
import TransferArrivalChart from './TransferArrivalChart.vue';
import DialogCloseButton from '../../../shared/components/DialogCloseButton.vue';
const props = defineProps<{ result: ArrivalTimeChartResult | null }>();
const emit = defineEmits<{ close: [] }>();
const dialogRef = ref<HTMLDialogElement | null>(null);
watch(() => props.result, async result => {
  if (!result) { dialogRef.value?.close(); return; }
  await nextTick();
  if (props.result === result && !dialogRef.value?.open) dialogRef.value?.showModal();
}, { immediate: true });
function closeOnBackdrop(event: MouseEvent): void {
  const dialog = dialogRef.value;
  if (!dialog || event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
}
</script>

<style scoped>
.transfer-arrival-dialog { width: min(960px, calc(100vw - 32px)); max-height: calc(100dvh - 48px - var(--safe-area-top) - var(--safe-area-bottom)); margin: auto; padding: 0; overflow-y: auto; overscroll-behavior: contain; border: 1px solid #e2e8f0; border-radius: 18px; background: #fff; color: #334155; font: 14px/1.6 system-ui, sans-serif; box-shadow: 0 20px 64px rgba(15, 23, 42, 0.25); }
.transfer-arrival-dialog::backdrop { background: rgba(15, 23, 42, 0.35); }
header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 22px; border-bottom: 1px solid #e2e8f0; background: #fff; }
.arrival-heading { display: flex; align-items: baseline; gap: 12px; min-width: 0; }
h2 { flex-shrink: 0; color: #0f172a; font-size: 18px; }
header p { margin: 0; min-width: 0; color: #64748b; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.transfer-arrival-content { padding: 16px 22px 22px; }
@media (max-width: 540px) { header { padding: 14px 16px; } .transfer-arrival-content { padding: 14px 12px 18px; } }
</style>
