<template>
  <div class="info-card">
    <InfoCardHeader
      :can-go-back="canGoInfoBack"
      :can-go-forward="canGoInfoForward"
      @go-back="goInfoBack"
      @go-forward="goInfoForward"
      @close="clearInfo"
    >
      <div class="info-card-header">信息</div>
    </InfoCardHeader>
    <pre>{{ text }}</pre>
  </div>
</template>

<script setup lang="ts">
import InfoCardHeader from './InfoCardHeader.vue';

interface InfoTextCardProps {
  canGoInfoBack: boolean;
  canGoInfoForward: boolean;
  goInfoBack: () => void;
  goInfoForward: () => void;
  clearInfo: () => void;
  text: string;
}

defineProps<InfoTextCardProps>();
</script>
