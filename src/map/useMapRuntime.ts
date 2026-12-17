import { createBrowserPlaybackEnvironment, type PlaybackEnvironment } from '../platform/playbackEnvironment.ts';
import { throwIfCancelled } from '../platform/cancellation.ts';
import type { DataSource, DataSourceFactory } from '../data/contracts.ts';
import { debugLog } from '../shared/logger.ts';
import { ref, shallowRef, type Ref } from 'vue';
import { createMapEventLifecycle } from './runtime/eventLifecycle.ts';
import { createColorSchemeRuntime } from './runtime/colorSchemeRuntime.ts';
import { createDataPipelineRuntime } from './runtime/dataPipelineRuntime.ts';
import { createMapCoreRuntime } from './runtime/mapCoreRuntime.ts';
import { createStyleLayerRuntime } from './runtime/styleLayerRuntime.ts';
import { createTrainLayerTicker } from './runtime/trainLayerTicker.ts';
import type { CoreRuntime } from '../../core/index.ts';
import type { MapStyleFactory } from './styles/styleFactory.ts';
import type { createLayerRuntime } from './layers/layerRuntime.ts';
import type { LocationController } from './controllers/locationController.ts';
import type { TrainLayerController } from './controllers/trainLayerController.ts';
import type { OLMap } from './OpenLayersMap.ts';
import type { RuntimeConfig } from './config/runtimeConfig.ts';
import type { Coord2D } from '../../core/index.ts';
import type { ColorLegendEntry, MapFeatureAction } from './ports.ts';
import type { DataManifest, TrainLoadingState, TrainScheduleCalendarInfo } from '../data/contracts.ts';

type RuntimeJsonConfig = RuntimeConfig & { colorScheme: string };

/** 地图装配只要求自己的服务存取能力，不依赖应用容器的字段定义。 */
interface RuntimeServiceSlot<T> {
  get: () => T | null;
  set: (value: T) => T;
  clear: () => void;
}

interface UseMapRuntimeParams {
  onMapReady?: () => void;
  onTrainLoadingState?: (state: TrainLoadingState) => void;
  onTrainScheduleChanged?: (calendar: TrainScheduleCalendarInfo) => void;
  playbackEnvironment?: PlaybackEnvironment;
  createDataLoader: DataSourceFactory;
  configService: RuntimeServiceSlot<MapStyleFactory>;
  dataLoaderService: RuntimeServiceSlot<DataSource>;
  mapService: RuntimeServiceSlot<OLMap>;
  coreService: RuntimeServiceSlot<CoreRuntime>;
  layerStateService: RuntimeServiceSlot<ReturnType<typeof createLayerRuntime>>;
  trainLayerService: RuntimeServiceSlot<TrainLayerController>;
  locationService: RuntimeServiceSlot<LocationController>;
  jsonConfig: Ref<RuntimeJsonConfig>;
  isMobile: Ref<boolean>;
  handleMapAction: (action: MapFeatureAction, coordinate?: Coord2D | null) => boolean;
  setLoadingStatusText?: (text: string) => void;
  setLoadingDataDate?: (key: string, date: string | null | undefined) => void;
  onDataManifestLoaded?: (manifestAssets: DataManifest | null) => void;
  onBackgroundColorSchemeError?: (error: unknown) => void;
}

interface RetryBootstrapParams {
  teardown: () => Promise<void>;
  bootstrap: () => Promise<void>;
  onCleanupError?: (error: unknown) => void;
}

interface RuntimeCleanupStep {
  label: string;
  action: () => void | Promise<void>;
  critical?: boolean;
}

/**
 * 功能：可见页面等待两帧绘制，后台页面直接继续，避免初始化被暂停的 rAF 卡住。
 * 输入：无；输出：绘制机会到达或页面隐藏时完成的 Promise。
 * 副作用：临时注册 rAF 与 visibilitychange，完成后全部清理。
 * 边界与异常：等待途中切换到后台也会完成；浏览器绘制 API 异常按 Promise 拒绝传播。
 */
export async function waitForNextPaint(signal?: AbortSignal): Promise<void> {
  throwIfCancelled(signal);
  if (document.hidden) return;
  return new Promise<void>((resolve, reject) => {
    let frameId: number | undefined;
    let settled = false;
    const cleanup = (): void => {
      if (frameId !== undefined) window.cancelAnimationFrame(frameId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      signal?.removeEventListener('abort', cancel);
    };
    const complete = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const cancel = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal?.reason);
    };
    const handleVisibilityChange = (): void => { if (document.hidden) complete(); };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      frameId = window.requestAnimationFrame(() => {
        if (settled) return;
        try { frameId = window.requestAnimationFrame(complete); }
        catch (error) { settled = true; cleanup(); reject(error); }
      });
    } catch (error) { settled = true; cleanup(); reject(error); }
  });
}

/**
 * 功能：区分可继续重建的清理告警与会导致双运行时的关键清理失败。
 */
class RuntimeCleanupError extends AggregateError {
  readonly hasCriticalFailure: boolean;

  constructor(errors: Error[], hasCriticalFailure: boolean) {
    super(errors, '释放地图运行时失败');
    this.name = 'RuntimeCleanupError';
    this.hasCriticalFailure = hasCriticalFailure;
  }
}

/**
 * 功能：顺序执行所有运行时清理步骤，不让单步失败跳过后续释放。
 * 副作用：执行传入的清理回调；最后聚合抛出全部错误。
 */
export async function runBestEffortRuntimeCleanup(steps: RuntimeCleanupStep[]): Promise<void> {
  const cleanupErrors: Error[] = [];
  let hasCriticalFailure = false;
  for (const step of steps) {
    try {
      await step.action();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      cleanupErrors.push(new Error(`${step.label}失败：${reason}`, { cause: error }));
      hasCriticalFailure = hasCriticalFailure
        || step.critical === true
        || (error instanceof RuntimeCleanupError && error.hasCriticalFailure);
    }
  }
  if (cleanupErrors.length > 0) {
    throw new RuntimeCleanupError(cleanupErrors, hasCriticalFailure);
  }
}

/**
 * 功能：在尽力清理旧运行时后执行重新启动。
 * 说明：非关键清理失败会报告后继续；地图解绑或 service 清空失败会阻止重建，避免双运行时。
 * 副作用：依次调用 teardown 与 bootstrap。
 */
export async function retryBootstrapAfterCleanup(params: RetryBootstrapParams): Promise<void> {
  try {
    await params.teardown();
  } catch (error) {
    params.onCleanupError?.(error);
    if (!(error instanceof RuntimeCleanupError) || error.hasCriticalFailure) {
      throw new Error('旧地图未能安全解绑，已停止重建以避免产生重复地图实例', {
        cause: error,
      });
    }
  }
  await params.bootstrap();
}

/**
 * 功能：封装地图运行时初始化、数据流水线和事件生命周期。
 * 副作用：
 * - 创建并持有 MapStyleFactory/OLMap/dataLoader/core/layerState services；
 * - 绑定地图事件和定时器；
 * - 执行数据加载与图层挂载。
 */
export function useMapRuntime(params: UseMapRuntimeParams) {
  const colorLegendEntries = shallowRef<ColorLegendEntry[]>([]);
  const isRefreshingTrainColorScheme = ref(false);
  let runtimeCancellation: AbortController | undefined;
  /** 取消本次运行时所有异步等待和分帧队列；重复调用无副作用。 */
  const cancelRuntimeWork = (): void => { runtimeCancellation?.abort(); };
  const getSignal = (): AbortSignal | undefined => runtimeCancellation?.signal;
  const {
    createDataLoader,
    configService,
    dataLoaderService,
    mapService,
    coreService,
    layerStateService,
    trainLayerService,
    locationService,
    jsonConfig,
    isMobile,
    handleMapAction,
    setLoadingStatusText,
    setLoadingDataDate,
    onDataManifestLoaded,
  } = params;

  const playbackEnvironment = params.playbackEnvironment ?? createBrowserPlaybackEnvironment();

  const { registerMapEvents, unregisterMapEvents } = createMapEventLifecycle({
    mapService,
    handleMapAction,
  });
  const {
    startTrainLayerTicker,
    resumeTrainLayerTicker,
    stopTrainLayerTicker,
    isTrainLayerTickerRunning,
    disposeTrainLayerTicker,
  } = createTrainLayerTicker({
    environment: playbackEnvironment,
    trainLayerService,
  });

  /**
   * 功能：输出带相对时间戳的加载日志。
   * 副作用：写入控制台。
   * @param {string} label
   * @returns {void}
   */
  const logElapsed = (label: string): void => {
    debugLog(label, (performance.now() / 1000).toFixed(2) + 's');
  };

  const updateLoadingStatusText = (text: string): void => {
    setLoadingStatusText?.(text);
  };

  const {
    disposeMountedStyleLayers,
    releaseLayerRuntimeState,
    resetMountedStyleLayerRefs,
    initializeLayerRuntimeState,
    mountStyleLayers,
    rebuildStyleLayers,
  } = createStyleLayerRuntime({
    getSignal,
    configService,
    mapService,
    coreService,
    layerStateService,
    updateLoadingStatusText,
    waitForNextPaint,
    logElapsed,
  });
  const {
    prepareInitialColorScheme,
    switchColorScheme,
    refreshTrainDependentColorSchemes,
    scheduleTrainDependentColorSchemeRefresh,
    disposeColorSchemeRuntime,
  } = createColorSchemeRuntime({
    getSignal,
    configService,
    mapService,
    coreService,
    dataLoaderService,
    jsonConfig,
    updateLoadingStatusText,
    waitForNextPaint,
    rebuildStyleLayers,
    stopTrainLayerTicker,
    resumeTrainLayerTicker,
    isTrainLayerTickerRunning,
    publishLegend: (entries) => { colorLegendEntries.value = entries; },
    onTrainColorSchemeRefreshing: (refreshing) => { isRefreshingTrainColorScheme.value = refreshing; },
    ...(params.onBackgroundColorSchemeError ? { onBackgroundRefreshError: params.onBackgroundColorSchemeError } : {}),
  });
  const { initializeMapCore } = createMapCoreRuntime({
    playbackEnvironment,
    configService,
    mapService,
    trainLayerService,
    locationService,
    jsonConfig,
    isMobile,
  });
  const { initializeDataPipeline, retryTrainsRuntime, switchTrainDate } = createDataPipelineRuntime({
    ...(params.onMapReady ? { onMapReady: params.onMapReady } : {}),
    ...(params.onTrainLoadingState ? { onTrainLoadingState: params.onTrainLoadingState } : {}),
    ...(params.onTrainScheduleChanged ? { onTrainScheduleChanged: params.onTrainScheduleChanged } : {}),
    getSignal,
    createDataLoader,
    dataLoaderService,
    coreService,
    mapService,
    layerStateService,
    trainLayerService,
    jsonConfig,
    updateLoadingStatusText,
    setLoadingDataDate: setLoadingDataDate ?? (() => undefined),
    onDataManifestLoaded: onDataManifestLoaded ?? (() => undefined),
    waitForNextPaint,
    logElapsed,
    registerMapEvents,
    initializeLayerRuntimeState,
    mountStyleLayers,
    prepareInitialColorScheme,
    refreshTrainDependentColorSchemes,
    scheduleTrainDependentColorSchemeRefresh,
    startTrainLayerTicker,
  });

  /**
   * 功能：执行地图运行时的启动装配流程。
   * 副作用：
   * - 初始化地图实例并启动数据加载流水线。
   * @returns {Promise<void>}
   */
  const bootstrapRuntime = async () => {
    runtimeCancellation = new AbortController();
    initializeMapCore();
    logElapsed('开始加载数据');
    updateLoadingStatusText('正在读取基础地图数据...');
    await initializeDataPipeline();
  };

  /**
   * 功能：释放地图运行时持有的图层、缓存与浏览器资源。
   * 副作用：会清空图层 source、销毁地图实例并重置运行时引用。
   * @returns {Promise<void>}
   */
  const disposeRuntime = async () => {
    cancelRuntimeWork();
    const trainLayer = trainLayerService.get();
    const locationController = locationService.get();
    const mapRuntime = mapService.get();
    let mapTargetDetached = mapRuntime === null;
    await runBestEffortRuntimeCleanup([
      { label: '释放列车图层刷新', action: () => disposeTrainLayerTicker() },
      { label: '注销地图事件', action: () => unregisterMapEvents() },
      { label: '卸载样式图层', action: () => disposeMountedStyleLayers() },
      { label: '释放图层缓存', action: () => releaseLayerRuntimeState(layerStateService.get()) },
      { label: '重置图层引用', action: () => resetMountedStyleLayerRefs() },
      { label: '释放配色缓存', action: () => disposeColorSchemeRuntime() },
      { label: '销毁列车图层', action: () => trainLayer?.destroy?.() },
      { label: '销毁定位控制器', action: () => locationController?.destroy?.() },
      { label: '销毁地图', action: () => mapRuntime?.destroy?.() },
      {
        label: '解绑地图目标节点',
        critical: true,
        action: () => {
          if (!mapRuntime) return;
          if (typeof mapRuntime.olmap?.setTarget !== 'function') {
            throw new Error('地图实例缺少 setTarget，无法确认目标节点已解绑');
          }
          mapRuntime.olmap.setTarget(undefined);
          mapTargetDetached = true;
        },
      },
      { label: '清空配置服务', critical: true, action: () => configService.clear() },
      { label: '清空数据服务', critical: true, action: () => dataLoaderService.clear() },
      { label: '清空图层服务', critical: true, action: () => layerStateService.clear() },
      { label: '清空核心服务', critical: true, action: () => coreService.clear() },
      { label: '清空列车服务', critical: true, action: () => trainLayerService.clear() },
      { label: '清空定位服务', critical: true, action: () => locationService.clear() },
      {
        label: '清空地图服务',
        critical: true,
        action: () => {
          if (!mapTargetDetached) {
            throw new Error('旧地图目标节点仍处于绑定状态');
          }
          mapService.clear();
        },
      },
    ]);
  };

  /**
   * 功能：执行地图运行时的卸载流程。
   * 副作用：释放地图运行时持有的所有资源。
   * @returns {Promise<void>}
   */
  const teardownRuntime = async () => {
    await disposeRuntime();
  };

  /**
   * 功能：在启动失败后先完整释放旧运行时，再从头执行启动。
   * 副作用：注销并重建地图、图层、数据与定时器。
   * @returns {Promise<void>}
   */
  const retryBootstrapRuntime = async (): Promise<void> => {
    await retryBootstrapAfterCleanup({
      teardown: teardownRuntime,
      bootstrap: bootstrapRuntime,
      onCleanupError: (error) => {
        console.warn('重试前清理地图运行时时出现异常', error);
      },
    });
  };

  return {
    colorLegendEntries,
    isRefreshingTrainColorScheme,
    cancelRuntimeWork,
    bootstrapRuntime,
    retryTrainsRuntime,
    switchTrainDate,
    retryBootstrapRuntime,
    teardownRuntime,
    switchColorScheme,
  };
}
