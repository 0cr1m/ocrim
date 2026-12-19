<template>
  <Teleport v-if="attributionTarget" :to="attributionTarget">
    <button
      type="button"
      class="data-sources-trigger"
      aria-haspopup="dialog"
      aria-controls="data-sources-dialog"
      @click="open"
    >
      关于OCRIM
    </button>
  </Teleport>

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
          <h2 id="data-sources-title">关于OCRIM</h2>
          <button type="button" aria-label="关闭关于OCRIM" @click="dialogRef?.close()">关闭</button>
        </header>

        <p class="about-intro">
          OCRIM（Open China Railway Interactive Map）是一个开源的交互式铁路地图，面向中国大陆与台湾地区路网，提供路径推测、线路分析、车次/车站查询、列车位置模拟与中转计算。核心数据仅基于 OpenStreetMap 与列车时刻表，所有计算均在浏览器本地完成，加载后可离线运行（在线底图除外）。
        </p>

        <p class="data-sources-advisory">
          <strong class="train-estimate-advisory">
            列车轨迹、列车位置和换乘结果均根据线路与时刻表推算，可能存在误差。<br />
            <template v-if="syntheticData.osm || syntheticData.trains">演示数据不代表实际运营。</template>仅供参考，出行请以铁路官方信息为准。
          </strong>
        </p>

        <p>
          如有错误或建议，欢迎发邮件至 <a href="mailto:projectOCRIM@gmail.com">projectOCRIM@gmail.com</a> 反馈。
        </p>

        <p>
          源码托管于 <a :href="sourceCodeUrl" target="_blank" rel="noopener noreferrer">GitHub（0cr1m/ocrim）</a>，采用 <a :href="licenseUrl" target="_blank" rel="noopener noreferrer">MIT 许可证</a>（不含第三方数据、底图与商标）。
        </p>

        <h3 class="data-sources-section-title">数据来源与许可</h3>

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
            <dd>可选自 <a href="https://github.com/wensimehrp/chinese-railway-gtfs" target="_blank" rel="noopener noreferrer">China Railway GTFS</a>（<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>）、<a href="https://railgo.dev/" target="_blank" rel="noopener noreferrer">RailGo</a> 或路路通离线时刻表（后两者再分发许可未确认）。</dd>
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

        <section aria-labelledby="data-sources-privacy-title">
          <h3 id="data-sources-privacy-title">定位与本机存储</h3>
          <p>启用定位后，坐标仅用于本地显示，不上传查询内容；在线浏览时加载 CARTO 底图瓦片会向其暴露视野区域与 IP（见 <a href="https://carto.com/privacy" target="_blank" rel="noopener noreferrer">CARTO 隐私政策</a>）<template v-if="cloudflareAnalyticsEnabled">，并通过无 Cookie 的 <a href="https://www.cloudflare.com/web-analytics/" target="_blank" rel="noopener noreferrer">Cloudflare Web Analytics</a> 统计基础访问量</template>。应用、铁路与车次数据缓存在本机并保存版本号用于更新提示，可在浏览器设置中清除网站数据或撤销定位权限。</p>
        </section>

        <p class="data-sources-notices"><a :href="noticesUrl" target="_blank" rel="noopener noreferrer">第三方软件与素材声明</a></p>
      </div>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';

defineProps<{ syntheticData: { osm: boolean; trains: boolean } }>();

const appBasePath = process.env.BASE_URL || '/';
const isDevelopment = process.env.NODE_ENV === 'development';
const cloudflareAnalyticsEnabled = process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED === 'true';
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
:global(#map-container .ol-attribution .data-sources-trigger) {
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

:global(#map-container .ol-attribution:not(.ol-collapsed) .data-sources-trigger) {
  display: block;
}

:global(#map-container .ol-attribution .data-sources-trigger:is(:hover, :focus-visible)) {
  color: #1d4ed8;
  outline: 2px solid #93c5fd;
  outline-offset: 2px;
}

@media (max-width: 359px) {
  :global(#map-container .ol-attribution:not(.ol-collapsed) .data-sources-trigger) {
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
.about-intro { color: #1e293b; }
.data-sources-section-title { margin-top: 18px; }
.data-sources-list { margin: 10px 0 18px; }
.data-sources-list > div + div { margin-top: 14px; }
.data-sources-list dt,
.data-sources-content h3 { color: #0f172a; font-size: 14px; font-weight: 650; }
.data-sources-list dd { margin: 3px 0 0; }
.data-sources-list .data-sources-tdx-mark { margin-top: 10px; }
.data-sources-tdx-mark img { display: block; width: 184px; height: auto; max-width: 100%; }
.data-sources-advisory { padding: 12px; margin: 14px 0; background: #f8fafc; border-radius: 10px; }
.data-sources-advisory .train-estimate-advisory { font-weight: 600; }
.data-sources-content h3 { margin-bottom: 7px; }
.data-sources-notices { margin-top: 18px; }
</style>
