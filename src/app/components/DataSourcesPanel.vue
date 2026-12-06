<template>
  <Teleport v-if="attributionTarget" :to="attributionTarget">
    <a
      class="attribution-github-link"
      :href="sourceCodeUrl"
      target="_blank"
      rel="noopener noreferrer"
    >源码</a>
    <button
      type="button"
      class="data-sources-trigger"
      aria-haspopup="dialog"
      aria-controls="data-sources-dialog"
      @click="open"
    >
      来源与许可
    </button>
  </Teleport>

  <TrainStatisticsPanel v-model:visible="statisticsVisible" :trains="trains" :attribution-target="attributionTarget"
    @select-train="emit('select-train', $event)" @select-station="emit('select-station', $event)" />

  <Teleport to="body">
    <dialog
      id="data-sources-dialog"
      ref="dialogRef"
      class="data-sources-dialog"
      aria-labelledby="data-sources-title"
      @click="closeOnBackdrop"
    >
      <div class="data-sources-content">
        <header class="data-sources-header">
          <h2 id="data-sources-title">数据来源与许可</h2>
          <button type="button" aria-label="关闭数据来源与许可" @click="dialogRef?.close()">关闭</button>
        </header>

        <p><a :href="sourceCodeUrl" target="_blank" rel="noopener noreferrer">OCRIM 源码</a>采用 <a :href="licenseUrl" target="_blank" rel="noopener noreferrer">MIT 许可证</a>。第三方数据、地图瓦片和商标遵循各自条款，不属于代码的 MIT 授权。</p>

        <dl class="data-sources-list">
          <div>
            <dt>铁路与车站</dt>
            <dd v-if="syntheticData.osm">合成演示数据，不代表真实铁路与车站。</dd>
            <dd v-else>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>，经本站筛选与转换，数据采用 <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">ODbL 1.0</a>。原始 PBF 由 <a href="https://download.geofabrik.de/" target="_blank" rel="noopener noreferrer">Geofabrik</a> 提供。</dd>
          </div>
          <div>
            <dt>底图</dt>
            <dd>© <a href="https://carto.com/attribution/" target="_blank" rel="noopener noreferrer">CARTO</a>，基于 OpenStreetMap 数据。底图瓦片遵循供应方条款。</dd>
          </div>
          <div v-if="syntheticData.trains">
            <dt>车次</dt>
            <dd>合成演示时刻表，不代表真实运营。</dd>
          </div>
          <div v-else>
            <dt>CR 车次</dt>
            <dd>CR 数据来源由项目选择。wensimehrp 的 <a href="https://github.com/wensimehrp/chinese-railway-gtfs" target="_blank" rel="noopener noreferrer">China Railway GTFS</a> 采用 <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>，本站按日期筛选并修正跨午夜时刻。项目也可使用 <a href="https://railgo.dev/" target="_blank" rel="noopener noreferrer">RailGo</a> 或路路通的离线时刻表，两份离线库的再分发许可尚未确认。</dd>
          </div>
          <div v-if="!syntheticData.trains">
            <dt>TRA / THSR 车次</dt>
            <dd>数据介接「<a href="https://tdx.transportdata.tw/" target="_blank" rel="noopener noreferrer">交通部TDX平臺</a>」，提供台铁（TRA）与台湾高铁（THSR）基础时刻资料，适用<a href="https://data.gov.tw/license" target="_blank" rel="noopener noreferrer">政府資料開放授權條款－第 1 版</a>。</dd>
            <dd class="data-sources-tdx-mark">
              <a href="https://tdx.transportdata.tw/" target="_blank" rel="noopener noreferrer">
                <img :src="`${appBasePath}img/tdxlogo.png`" width="184" height="34" alt="交通部TDX平臺" />
              </a>
            </dd>
          </div>
        </dl>

        <p class="data-sources-advisory">
          <strong class="train-estimate-advisory">
            列车轨迹、列车位置和换乘结果均根据线路与时刻表推算，可能存在误差。<br />
            演示数据不代表实际运营。仅供参考，出行请以铁路官方信息为准。
          </strong>
        </p>

        <section aria-labelledby="data-sources-privacy-title">
          <h3 id="data-sources-privacy-title">定位与本机存储</h3>
          <p>查询在浏览器内计算。主动启用定位后，浏览器会请求权限，坐标用于本地地图显示；随视野变化请求的 CARTO 瓦片会向供应方反映所浏览的区域及 IP 地址。<a href="https://carto.com/privacy" target="_blank" rel="noopener noreferrer">CARTO 隐私政策</a></p>
          <p>离线应用、铁路和车次数据缓存在本机，另保存数据版本以提示更新。可通过浏览器的“清除此网站数据”删除缓存，并在浏览器设置中撤销定位权限。</p>
        </section>

        <p class="data-sources-notices"><a :href="noticesUrl" target="_blank" rel="noopener noreferrer">第三方软件与素材声明</a></p>
      </div>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import type { TrainsCore } from '../../../core/index.ts';
import TrainStatisticsPanel from './TrainStatisticsPanel.vue';

defineProps<{ trains: TrainsCore | null; syntheticData: { osm: boolean; trains: boolean } }>();
const statisticsVisible = defineModel<boolean>('statisticsVisible', { default: false });
const emit = defineEmits<{ 'select-train': [trainId: string]; 'select-station': [stationId: string] }>();

const appBasePath = process.env.BASE_URL || '/';
const isDevelopment = process.env.NODE_ENV === 'development';
const licenseUrl = `${appBasePath}${isDevelopment ? 'LICENSE' : 'LICENSE.txt'}`;
const noticesUrl = `${appBasePath}${isDevelopment ? 'THIRD_PARTY_NOTICES.md' : 'THIRD_PARTY_NOTICES.txt'}`;
const sourceCodeUrl = 'https://github.com/0cr1m/ocrim';
const dialogRef = ref<HTMLDialogElement | null>(null);
const attributionTarget = shallowRef<HTMLElement | null>(null);
let attributionObserver: MutationObserver | null = null;

onMounted(() => {
  const root = document.querySelector('[data-map-attribution-slot]') || document.querySelector('[data-map-layout]');
  if (!root) return;
  const updateTarget = (): void => {
    attributionTarget.value = root.querySelector<HTMLElement>('.ol-attribution');
  };
  updateTarget();
  attributionObserver = new MutationObserver(updateTarget);
  attributionObserver.observe(root, { childList: true, subtree: true });
});
onBeforeUnmount(() => attributionObserver?.disconnect());

function open(): void {
  if (!dialogRef.value?.open) dialogRef.value?.showModal();
}

function closeOnBackdrop(event: MouseEvent): void {
  if (event.target === dialogRef.value) dialogRef.value?.close();
}

defineExpose({ open });
</script>

<style scoped>
:global(#map-container .ol-attribution :is(.data-sources-trigger, .train-statistics-trigger, .attribution-github-link)) {
  display: none;
  flex: 0 0 auto;
  order: 1;
  width: auto;
  height: auto;
  padding: 0 3px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #475569;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}

:global(#map-container .ol-attribution:not(.ol-collapsed) :is(.data-sources-trigger, .train-statistics-trigger, .attribution-github-link)) {
  display: block;
}

:global(#map-container .ol-attribution :is(.data-sources-trigger, .train-statistics-trigger, .attribution-github-link):is(:hover, :focus-visible)) {
  color: #1d4ed8;
  outline: 2px solid #93c5fd;
  outline-offset: 2px;
}

:global(#map-container .ol-attribution .train-statistics-trigger:disabled) {
  color: #94a3b8;
  cursor: wait;
}

@media (max-width: 359px) {
  :global(#map-container .ol-attribution:not(.ol-collapsed) :is(.data-sources-trigger, .train-statistics-trigger, .attribution-github-link)) {
    padding: 0 1px;
  }
}

.data-sources-dialog {
  width: min(560px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px - var(--safe-area-top) - var(--safe-area-bottom));
  margin: auto;
  padding: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
  border: 1px solid #e2e8f0;
  border-radius: 18px;
  background: #fff;
  color: #334155;
  font: 14px/1.7 system-ui, sans-serif;
  box-shadow: 0 20px 64px rgba(15, 23, 42, 0.25);
}

.data-sources-dialog::backdrop { background: rgba(15, 23, 42, 0.35); }
.data-sources-content { padding: 22px; }
.data-sources-header { display: flex; align-items: center; gap: 16px; justify-content: space-between; margin-bottom: 16px; }
.data-sources-header h2 { font-size: 18px; color: #0f172a; }
.data-sources-header button { padding: 5px 10px; flex-shrink: 0; border: 1px solid #cbd5e1; border-radius: 8px; background: #f8fafc; color: #334155; font: inherit; cursor: pointer; }
.data-sources-content a { color: #1d4ed8; text-decoration: underline; text-underline-offset: 2px; }
.data-sources-content a:focus-visible,
.data-sources-header button:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
.data-sources-content p + p { margin-top: 10px; }
.data-sources-list { margin: 18px 0; }
.data-sources-list > div + div { margin-top: 14px; }
.data-sources-list dt,
.data-sources-content h3 { color: #0f172a; font-size: 14px; font-weight: 650; }
.data-sources-list dd { margin: 3px 0 0; }
.data-sources-list .data-sources-tdx-mark { margin-top: 10px; }
.data-sources-tdx-mark img { display: block; width: 184px; height: auto; max-width: 100%; }
.data-sources-advisory { padding: 12px; margin-bottom: 18px; background: #f8fafc; border-radius: 10px; }
.data-sources-advisory .train-estimate-advisory { font-weight: 600; }
.data-sources-content h3 { margin-bottom: 7px; }
.data-sources-notices { margin-top: 18px; }
</style>
