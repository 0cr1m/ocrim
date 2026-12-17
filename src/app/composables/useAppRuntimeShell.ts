import { DataLoader } from '../../data/DataLoader.ts';
import type { DataSourceFactory } from '../../data/contracts.ts';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { Ref } from 'vue';
import { useMapRuntime } from '../../map/useMapRuntime.ts';
import { buildLoadingDataDateLines } from '../../data/loadingDates.ts';
import { getDataLoadRecovery } from '../../data/contracts.ts';
import type { DataManifest, TrainLoadingState, TrainScheduleCalendarInfo } from '../../data/contracts.ts';
import {
  scheduleServiceWorkerRegistration,
  type ServiceWorkerUpdate,
} from '../../platform/service-worker/registerServiceWorker.ts';
import { consumeApplicationUpdateReload, detectAndRememberDataManifestUpdate, markApplicationUpdateReload } from '../../platform/service-worker/updateDetection.ts';
import type { AppServices } from '../services/appServices.ts';
import type { RuntimeConfig } from '../../map/config/runtimeConfig.ts';
import type { Coord2D } from '../../../core/index.ts';
import type { MapFeatureAction } from '../../map/ports.ts';

type RefLike<T> = Ref<T>;
type RuntimeJsonConfig = RuntimeConfig & { colorScheme: string };

const DATA_UPDATE_LABELS: Record<string, string> = {
  'OSM.json': '线路数据',
  'trains.json': '车次数据',
};

/** 浏览器可能禁止访问 sessionStorage，更新流程不依赖其可用性。 */
function getUpdateSessionStorage(): Storage | null {
  try { return window.sessionStorage ?? null; }
  catch { return null; }
}

export type DatePickerAnchor = 'search' | 'layer' | 'train';

interface AppRuntimeShellParams {
  createDataLoader?: DataSourceFactory;
  colorSchemeOptionMap: Map<string, { label: string }>;
  jsonConfig: RefLike<RuntimeJsonConfig>;
  configService: AppServices['config'];
  dataLoaderService: AppServices['dataLoader'];
  mapService: AppServices['map'];
  coreService: AppServices['core'];
  layerStateService: AppServices['layerState'];
  trainLayerService: AppServices['trainLayer'];
  locationService: AppServices['location'];
  isMobile: RefLike<boolean>;
  handleMapAction: (action: MapFeatureAction, coordinate?: Coord2D | null) => boolean;
  setInfoText: (text: string) => void;
  onBeforeTrainDateSwitch?: () => void;
  onTrainDateSwitched?: (date: string) => void;
}

/**
 * 功能：封装 App 根组件的运行时壳层编排。
 * 副作用：
 * - 驱动地图运行时启动/销毁；
 * - 管理全局 loading 遮罩、图层选择器与文档点击关闭逻辑；
 * - 在颜色方案切换期间更新全局加载文案。
 */
export function useAppRuntimeShell(params: AppRuntimeShellParams) {
  const {
    createDataLoader = (options) => new DataLoader(options),
    colorSchemeOptionMap,
    jsonConfig,
    onBeforeTrainDateSwitch,
    onTrainDateSwitched,
    ...mapRuntimeParams
  } = params;

  const showLayerPicker = ref(false);
  const showDatePicker = ref(false);
  const datePickerAnchor = ref<DatePickerAnchor>('search');
  const isInitialLoading = ref(true);
  const trainLoadingState = ref<TrainLoadingState>({ status: 'idle', message: '' });
  const trainsReady = computed(() => trainLoadingState.value.status === 'ready');
  const trainsRevision = ref(0);
  const activeTrainDate = ref<string | null>(null);
  const defaultTrainDate = ref<string | null>(null);
  const trainDataFetchDate = ref<string | null>(null);
  const availableTrainDates = ref<string[]>([]);
  const initializationError = ref<string | null>(null);
  const startupRequiresPageReload = ref(false);
  const isSwitchingColorScheme = ref(false);
  const isSwitchingTrainDate = ref(false);
  const loadingOverlayRef = ref<HTMLElement | null>(null);
  const loadingStatusText = ref('正在初始化地图资源...');
  const loadingDataDates = ref<Record<string, string>>({});
  const syntheticData = ref({ osm: false, trains: false });
  const codeUpdateAvailable = ref(false);
  const updatedDataAssets = ref<string[]>([]);
  const updatePromptDismissed = ref(false);
  const isApplyingServiceWorkerUpdate = ref(false);
  const appBasePath = process.env.BASE_URL || '/';
  const isApplicationUpdateReload = consumeApplicationUpdateReload(getUpdateSessionStorage(), appBasePath);
  const showInitialLoadingSources = computed(() => (
    isInitialLoading.value
    && !isApplicationUpdateReload
    && !codeUpdateAvailable.value
    && updatedDataAssets.value.length === 0
    && !isApplyingServiceWorkerUpdate.value
  ));
  let pendingServiceWorkerRegistration: ServiceWorkerRegistration | null = null;
  let stopServiceWorkerRegistration: (() => void) | null = null;
  let updateReloadTimer: number | null = null;
  let colorSchemeSwitchPromise: Promise<void> | null = null;
  let trainDateSwitchPromise: Promise<void> | null = null;
  let stopUpdateControllerChangeListener: (() => void) | null = null;

  const updateNoticeLines = computed(() => {
    const notices: string[] = [];
    if (codeUpdateAvailable.value) {
      notices.push('检测到应用代码或离线资源更新，\n刷新后即可使用新版本。');
    }
    if (updatedDataAssets.value.length > 0) {
      const labels = updatedDataAssets.value.map(
        (assetName) => DATA_UPDATE_LABELS[assetName] || assetName
      );
      notices.push(`${labels.join('、')}已更新。`);
    }
    return notices;
  });
  const showUpdatePrompt = computed(() => (
    !isInitialLoading.value
    && trainsReady.value
    && !isSwitchingColorScheme.value
    && !isSwitchingTrainDate.value
    && initializationError.value === null
    && !updatePromptDismissed.value
    && updateNoticeLines.value.length > 0
  ));

  const showGlobalLoadingOverlay = computed(() => (
    isInitialLoading.value
    || isSwitchingColorScheme.value
    || initializationError.value !== null
    || showUpdatePrompt.value
    || isApplyingServiceWorkerUpdate.value
  ));
  const globalLoadingTitle = computed(() => {
    if (initializationError.value && !isInitialLoading.value) return '数据加载失败';
    if (isInitialLoading.value) return '正在加载数据';
    if (isApplyingServiceWorkerUpdate.value) return '正在更新应用';
    if (showUpdatePrompt.value) return '发现版本更新';
    return '正在加载图层';
  });
  const globalLoadingText = computed(() => {
    if (initializationError.value) return initializationError.value;
    if (isApplyingServiceWorkerUpdate.value) return '正在启用新版本，即将刷新页面...';
    if (showUpdatePrompt.value) {
      return codeUpdateAvailable.value
        ? '新版本已就绪，可立即更新。'
        : '已载入最新数据，可继续使用。';
    }
    return loadingStatusText.value;
  });
  const globalLoadingIsError = computed(() => (
    initializationError.value !== null && !isInitialLoading.value
  ));
  const globalLoadingRetryLabel = computed(() => startupRequiresPageReload.value ? '刷新重试' : '重试');
  const globalLoadingIsUpdate = computed(() => (
    showUpdatePrompt.value || isApplyingServiceWorkerUpdate.value
  ));
  const globalLoadingDetails = computed(() => {
    if (isInitialLoading.value) {
      return [
        ...updateNoticeLines.value,
        ...buildLoadingDataDateLines(loadingDataDates.value),
      ];
    }
    return showUpdatePrompt.value ? updateNoticeLines.value : [];
  });
  const globalLoadingActionLabel = computed(() => {
    if (isApplyingServiceWorkerUpdate.value || !showUpdatePrompt.value) return '';
    return codeUpdateAvailable.value ? '立即更新' : '继续使用';
  });
  const globalLoadingDismissLabel = computed(() => (
    !isApplyingServiceWorkerUpdate.value && showUpdatePrompt.value && codeUpdateAvailable.value ? '稍后' : ''
  ));

  const {
    colorLegendEntries,
    isRefreshingTrainColorScheme,
    cancelRuntimeWork,
    bootstrapRuntime,
    retryBootstrapRuntime,
    retryTrainsRuntime,
    switchTrainDate,
    teardownRuntime,
    switchColorScheme,
  } = useMapRuntime({
    createDataLoader,
    jsonConfig,
    ...mapRuntimeParams,
    onBackgroundColorSchemeError: (error) => {
      if (!isUnmounted) console.error('后台更新车次图层失败', error);
    },
    onMapReady: () => {
      if (isUnmounted) return;
      performance.mark('ocrim-map-ready');
      isInitialLoading.value = false;
      syncTrainLayerDateControls();
    },
    onTrainLoadingState: (state) => {
      if (isUnmounted) return;
      trainLoadingState.value = state;
      if (state.status === 'ready') performance.mark('ocrim-trains-ready');
    },
    onTrainScheduleChanged: (calendar: TrainScheduleCalendarInfo) => {
      if (isUnmounted) return;
      activeTrainDate.value = calendar.activeDate;
      defaultTrainDate.value = calendar.defaultDate;
      trainDataFetchDate.value = calendar.dataFetchDate ?? calendar.defaultDate;
      availableTrainDates.value = [...calendar.availableDates];
      trainsRevision.value += 1;
      syncTrainLayerDateControls();
    },
    setLoadingStatusText: (text: string) => { loadingStatusText.value = text; },
    setLoadingDataDate: (key: string, date: string | null | undefined) => {
      if (!key || !date) return;
      loadingDataDates.value = {
        ...loadingDataDates.value,
        [key]: date,
      };
    },
    onDataManifestLoaded: (manifestAssets: DataManifest | null) => {
      const osm = manifestAssets?.['OSM.json'];
      const trains = manifestAssets?.['trains.json'];
      syntheticData.value = {
        osm: typeof osm === 'object' && osm.metadata?.fixture === true,
        trains: typeof trains === 'object' && trains.metadata?.fixture === true,
      };
      let storage: Storage | null;
      try {
        storage = window.localStorage;
      } catch {
        storage = null;
      }
      const result = detectAndRememberDataManifestUpdate(manifestAssets, storage);
      if (!result.isUpdate) return;
      updatedDataAssets.value = Array.from(new Set([
        ...updatedDataAssets.value,
        ...result.changedAssets,
      ]));
      updatePromptDismissed.value = false;
    },
  });

  const activeTrainDateIndex = computed(() => (
    activeTrainDate.value ? availableTrainDates.value.indexOf(activeTrainDate.value) : -1
  ));
  const canStepTrainDatePrev = computed(() => (
    trainsReady.value
    && !isSwitchingColorScheme.value
    && activeTrainDateIndex.value > 0
  ));
  const canStepTrainDateNext = computed(() => (
    trainsReady.value
    && !isSwitchingColorScheme.value
    && activeTrainDateIndex.value >= 0
    && activeTrainDateIndex.value < availableTrainDates.value.length - 1
  ));

  const syncTrainLayerDateControls = (): void => {
    const trainLayer = mapRuntimeParams.trainLayerService.get();
    if (!trainLayer) return;
    trainLayer.setDateClickHandler?.(() => {
      toggleDatePicker('train');
    });
    trainLayer.setMidnightCrossHandler?.((deltaDays) => {
      void stepTrainDate(deltaDays);
    });
    trainLayer.setDateInfo?.({
      activeDate: activeTrainDate.value,
      isCustomDate: Boolean(
        activeTrainDate.value
        && defaultTrainDate.value
        && activeTrainDate.value !== defaultTrainDate.value,
      ),
      interactive: availableTrainDates.value.length > 0,
    });
    trainLayer.setDatePickerOpen?.(showDatePicker.value && datePickerAnchor.value === 'train');
  };

  watch([showDatePicker, datePickerAnchor], () => {
    const trainLayer = mapRuntimeParams.trainLayerService.get();
    trainLayer?.setDatePickerOpen?.(showDatePicker.value && datePickerAnchor.value === 'train');
  });

  /**
   * 功能：关闭图层选择浮层。
   * 副作用：修改 `showLayerPicker`。
   * @returns {void}
   */
  const closeLayerPicker = () => {
    showLayerPicker.value = false;
  };

  /**
   * 功能：切换图层选择浮层显隐，并与日期浮层互斥。
   * 副作用：修改 `showLayerPicker` 与 `showDatePicker`。
   * @returns {void}
   */
  const toggleLayerPicker = () => {
    if (isSwitchingColorScheme.value) return;
    showDatePicker.value = false;
    showLayerPicker.value = !showLayerPicker.value;
  };

  /**
   * 功能：关闭日期选择浮层。
   * 副作用：修改 `showDatePicker`。
   * @returns {void}
   */
  const closeDatePicker = () => {
    showDatePicker.value = false;
  };

  /**
   * 功能：在指定上下文入口处打开或收起共享日期选择浮层，并与图层浮层互斥。
   * 副作用：修改 `showDatePicker`、`datePickerAnchor` 与 `showLayerPicker`。
   */
  const toggleDatePicker = (anchor?: DatePickerAnchor) => {
    if (!trainsReady.value || isSwitchingColorScheme.value) return;
    if (availableTrainDates.value.length === 0) return;
    showLayerPicker.value = false;
    if (showDatePicker.value && (!anchor || anchor === datePickerAnchor.value)) {
      showDatePicker.value = false;
      return;
    }
    if (anchor) {
      datePickerAnchor.value = anchor;
    }
    showDatePicker.value = true;
  };

  /**
   * 功能：按当前打开位置弹出共享日期选择浮层。
   * 副作用：关闭图层浮层并展示日期选择浮层。
   */
  const openDatePicker = (anchor: DatePickerAnchor = 'search') => {
    if (!trainsReady.value || isSwitchingColorScheme.value) return;
    if (availableTrainDates.value.length === 0) return;
    showLayerPicker.value = false;
    datePickerAnchor.value = anchor;
    showDatePicker.value = true;
  };

  /**
   * 功能：切换颜色方案并在期间展示全局 loading。
   * 副作用：
   * - 更新全局 loading 文案；
   * - 重建地图样式图层。
   * @param {string} schemeName
   * @returns {Promise<void>}
   */
  const selectColorScheme = async (schemeName: string) => {
    if (isUnmounted || isSwitchingColorScheme.value || isSwitchingTrainDate.value) return;
    if (schemeName.startsWith('traincount') && !trainsReady.value) return;
    if (schemeName === jsonConfig.value.colorScheme) {
      closeLayerPicker();
      return;
    }

    const targetOption = colorSchemeOptionMap.get(schemeName);
    closeLayerPicker();
    loadingStatusText.value = `正在切换到${targetOption?.label || schemeName}...`;
    isSwitchingColorScheme.value = true;
    const switching = switchColorScheme(schemeName);
    colorSchemeSwitchPromise = switching;
    try {
      await switching;
    } catch (error) {
      if (!isUnmounted) console.error('切换 colorscheme 失败', error);
      const message = error instanceof Error ? error.message : String(error);
      if (!isUnmounted) mapRuntimeParams.setInfoText(message);
    } finally {
      if (!isUnmounted) isSwitchingColorScheme.value = false;
      if (colorSchemeSwitchPromise === switching) colorSchemeSwitchPromise = null;
    }
  };

  /**
   * 功能：瞬时切换车次开行日期并就地刷新结果，不触发全局 loading 遮罩。
   * 副作用：
   * - 关闭日期浮层并取消在途耗时计算；
   * - 在内存中切换目标日期时刻表并通知上层就地刷新当前详情；
   * - 失败时保留原日期时刻表并通过详情栏反馈错误。
   * @param {string} date
   * @returns {Promise<void>}
   */
  const selectTrainDate = async (date: string) => {
    if (isUnmounted || !trainsReady.value || isSwitchingColorScheme.value || isSwitchingTrainDate.value) return;
    if (date === activeTrainDate.value) {
      closeDatePicker();
      return;
    }

    closeDatePicker();
    onBeforeTrainDateSwitch?.();
    isSwitchingTrainDate.value = true;
    const switching = switchTrainDate(date);
    trainDateSwitchPromise = switching;
    try {
      await switching;
      if (!isUnmounted) {
        onTrainDateSwitched?.(activeTrainDate.value ?? date);
      }
    } catch (error) {
      if (!isUnmounted) console.error('切换开行日期失败', error);
      const message = error instanceof Error ? error.message : String(error);
      if (!isUnmounted) mapRuntimeParams.setInfoText(`切换开行日期失败：${message}`);
    } finally {
      if (!isUnmounted) isSwitchingTrainDate.value = false;
      if (trainDateSwitchPromise === switching) trainDateSwitchPromise = null;
    }
  };

  /**
   * 功能：按相对天数（±1 等）快速切换前后相邻的可用开行日期。
   * 副作用：目标日期存在时触发一次非阻塞日期切换。
   */
  const stepTrainDate = async (deltaDays: number): Promise<void> => {
    if (!Number.isSafeInteger(deltaDays) || deltaDays === 0) return;
    const index = activeTrainDateIndex.value;
    if (index < 0) return;
    const targetDate = availableTrainDates.value[index + deltaDays];
    if (!targetDate) return;
    await selectTrainDate(targetDate);
  };

  let runtimeStartupPromise: Promise<void> | null = null;
  let isUnmounted = false;

  /**
   * 功能：执行首次启动或完整清理后的重试，并把失败原因保留在可见 UI 状态中。
   * 副作用：重置 loading 状态并启动或重建整个地图运行时；首次启动结束后安排离线缓存和更新监听。
   * @param {boolean} retry
   * @returns {Promise<void>}
   */
  const runRuntimeStartup = (retry: boolean): Promise<void> => {
    if (isUnmounted) return Promise.resolve();
    if (runtimeStartupPromise) return runtimeStartupPromise;

    isInitialLoading.value = true;
    showLayerPicker.value = false;
    showDatePicker.value = false;
    trainLoadingState.value = { status: 'idle', message: '' };
    activeTrainDate.value = null;
    defaultTrainDate.value = null;
    trainDataFetchDate.value = null;
    availableTrainDates.value = [];
    performance.mark('ocrim-start');
    initializationError.value = null;
    startupRequiresPageReload.value = false;
    loadingStatusText.value = retry ? '正在重置地图运行时...' : '正在初始化地图资源...';
    if (retry) {
      loadingDataDates.value = {};
      mapRuntimeParams.setInfoText('正在加载数据...');
    }

    const startup = (retry ? retryBootstrapRuntime() : bootstrapRuntime())
      .catch((error) => {
        if (!isUnmounted) console.error(retry ? '数据重新初始化失败' : '数据初始化失败', error);
        const message = error instanceof Error ? error.message : String(error);
        if (!isUnmounted) {
          initializationError.value = message;
          startupRequiresPageReload.value = getDataLoadRecovery(error) === 'reload';
          mapRuntimeParams.setInfoText(`数据初始化失败：${message}`);
        }
      })
      .finally(() => {
        if (!isUnmounted) {
          isInitialLoading.value = false;
          // 预缓存包含大体积线路和车次资源，等启动结束后再注册，避免首开时争用下载带宽。
          if (stopServiceWorkerRegistration === null) {
            stopServiceWorkerRegistration = scheduleServiceWorkerRegistration({
              onUpdateAvailable: handleServiceWorkerUpdateAvailable,
            });
          }
        }
        if (runtimeStartupPromise === startup) runtimeStartupPromise = null;
      });
    runtimeStartupPromise = startup;
    return startup;
  };

  /**
   * 功能：响应失败卡片的“重试”操作。
   * 副作用：触发运行时完整清理与重新初始化。
   * @returns {Promise<void>}
   */
  const retryRuntime = (): Promise<void> => {
    if (isUnmounted) return Promise.resolve();
    if (startupRequiresPageReload.value) {
      window.location.reload();
      return Promise.resolve();
    }
    return runRuntimeStartup(true);
  };

  /** 车次失败只恢复后台任务；模块下载错误沿用明确的刷新恢复协议。 */
  const retryTrains = async (): Promise<void> => {
    if (isUnmounted) return;
    if (trainLoadingState.value.recovery === 'reload') { window.location.reload(); return; }
    try { await retryTrainsRuntime(); }
    catch (error) { if (!isUnmounted) console.error('车次加载取消或失败', error); }
  };

  /**
   * 功能：记录 Service Worker 已准备好的新版本，并让加载遮罩在启动完成后保留提示。
   * 副作用：更新 Service Worker 提示状态并保留待激活的 registration。
   */
  const handleServiceWorkerUpdateAvailable = (update: ServiceWorkerUpdate): void => {
    pendingServiceWorkerRegistration = update.registration;
    codeUpdateAvailable.value = true;
    updatePromptDismissed.value = false;
  };

  /**
   * 功能：关闭本次更新提示，继续使用当前已加载版本。
   * 副作用：隐藏更新提示，但不丢弃待激活的 Service Worker。
   */
  const dismissUpdatePrompt = (): void => {
    updatePromptDismissed.value = true;
  };

  /**
   * 功能：确认数据更新提示，或激活等待中的 Service Worker 并刷新到新代码。
   * 副作用：可能向 waiting worker 发送 SKIP_WAITING，监听 controllerchange 并刷新页面。
   */
  const handleLoadingUpdateAction = (): void => {
    if (isUnmounted || isApplyingServiceWorkerUpdate.value) return;
    if (!codeUpdateAvailable.value) {
      dismissUpdatePrompt();
      return;
    }

    isApplyingServiceWorkerUpdate.value = true;
    const reloadPage = (): void => {
      stopUpdateControllerChangeListener?.();
      stopUpdateControllerChangeListener = null;
      if (updateReloadTimer !== null) {
        window.clearTimeout(updateReloadTimer);
        updateReloadTimer = null;
      }
      if (!isUnmounted) {
        markApplicationUpdateReload(getUpdateSessionStorage(), appBasePath);
        window.location.reload();
      }
    };
    const waitingWorker = pendingServiceWorkerRegistration?.waiting;
    if (!waitingWorker || !('serviceWorker' in navigator)) {
      reloadPage();
      return;
    }

    const serviceWorker = navigator.serviceWorker;
    serviceWorker.addEventListener('controllerchange', reloadPage, { once: true });
    stopUpdateControllerChangeListener = () => serviceWorker.removeEventListener('controllerchange', reloadPage);
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    updateReloadTimer = window.setTimeout(reloadPage, 5000);
  };

  watch(showGlobalLoadingOverlay, async (loading) => {
    if (!loading) return;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    await nextTick();
    loadingOverlayRef.value?.focus?.();
  }, { immediate: true });

  onMounted(() => {
    void runRuntimeStartup(false);
  });

  onUnmounted(() => {
    isUnmounted = true;
    cancelRuntimeWork();
    stopServiceWorkerRegistration?.();
    stopUpdateControllerChangeListener?.();
    stopUpdateControllerChangeListener = null;
    if (updateReloadTimer !== null) {
      window.clearTimeout(updateReloadTimer);
      updateReloadTimer = null;
    }
    const activeStartup = runtimeStartupPromise;
    const activeSwitch = colorSchemeSwitchPromise;
    const activeDateSwitch = trainDateSwitchPromise;
    void (async () => {
      // 先取消网络/绘制等待和批次，再等协作任务退出并统一释放。
      await Promise.allSettled([activeStartup, activeSwitch, activeDateSwitch]);
      await teardownRuntime();
    })().catch((error) => {
      console.warn('释放地图运行时失败', error);
    });
  });

  return {
    colorLegendEntries,
    isRefreshingTrainColorScheme,
    showLayerPicker,
    showDatePicker,
    datePickerAnchor,
    isInitialLoading,
    showInitialLoadingSources,
    syntheticData,
    trainLoadingState,
    trainsReady,
    trainsRevision,
    activeTrainDate,
    defaultTrainDate,
    trainDataFetchDate,
    availableTrainDates,
    canStepTrainDatePrev,
    canStepTrainDateNext,
    retryTrains,
    initializationError,
    isSwitchingColorScheme,
    isSwitchingTrainDate,
    loadingOverlayRef,
    showGlobalLoadingOverlay,
    globalLoadingTitle,
    globalLoadingText,
    globalLoadingIsError,
    globalLoadingRetryLabel,
    globalLoadingIsUpdate,
    globalLoadingDetails,
    globalLoadingActionLabel,
    globalLoadingDismissLabel,
    closeLayerPicker,
    toggleLayerPicker,
    closeDatePicker,
    openDatePicker,
    toggleDatePicker,
    selectColorScheme,
    selectTrainDate,
    stepTrainDate,
    retryRuntime,
    dismissUpdatePrompt,
    handleLoadingUpdateAction,
  };
}
