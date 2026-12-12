import { awaitWithSignal, throwIfCancelled } from '../../platform/cancellation.ts';
import { debugLog } from '../../shared/logger.ts';
import {
  formatAssetLoadingStatus,
  shouldYieldAfterAssetStatus,
} from '../../data/loadingStatus.ts';
import {
  pickManifestAssetDate,
  pickMetadataDate,
} from '../../data/loadingDates.ts';
import type { DataSource, DataSourceFactory } from '../../data/contracts.ts';
import { replaceTrainsAsync } from '../../../core/index.ts';
import { createCooperativeScheduler } from '../../platform/cooperativeScheduler.ts';
import { getDataLoadRecovery, type TrainLoadingState, type TrainScheduleCalendarInfo } from '../../data/contracts.ts';
import type { CoreRuntime } from '../../../core/index.ts';
import type { RuntimeConfig } from '../config/runtimeConfig.ts';
import type { AssetLoadingStatusEvent, DataManifest } from '../../data/contracts.ts';

type ServiceSlot<T> = {
  get: () => T | null;
  set: (value: T) => T;
  clear?: () => void;
};
type RuntimeJsonConfig = RuntimeConfig & { colorScheme: string };

interface MapCoreAttachment {
  hasActiveInteraction?: () => boolean;
  attachCore: (core: CoreRuntime) => void;
  refresh: () => void;
}
interface TrainCoreAttachment {
  setCore: (core: CoreRuntime) => void;
  clearHighlightedTrain?: () => void;
  clearFeatures?: () => void;
  refreshCurrentFrame?: () => void;
}

interface PipelineRuntime {
  dataLoader: DataSource;
  core: CoreRuntime;
  mapRuntime: MapCoreAttachment;
  trainLayer: TrainCoreAttachment;
}

interface DataPipelineRuntimeParams {
  onMapReady?: () => void;
  onTrainLoadingState?: (state: TrainLoadingState) => void;
  onTrainScheduleChanged?: (calendar: TrainScheduleCalendarInfo) => void;
  getSignal?: () => AbortSignal | undefined;
  createDataLoader: DataSourceFactory;
  dataLoaderService: ServiceSlot<DataSource>;
  coreService: ServiceSlot<CoreRuntime>;
  mapService: { get: () => MapCoreAttachment | null };
  layerStateService: { get: () => object | null };
  trainLayerService: { get: () => TrainCoreAttachment | null };
  jsonConfig: { value: RuntimeJsonConfig };
  updateLoadingStatusText: (text: string) => void;
  setLoadingDataDate?: (key: string, date: string | null | undefined) => void;
  onDataManifestLoaded?: (manifestAssets: DataManifest | null) => void;
  waitForNextPaint: (signal?: AbortSignal) => Promise<void>;
  logElapsed: (label: string) => void;
  registerMapEvents: () => void;
  initializeLayerRuntimeState: () => void;
  mountStyleLayers: () => Promise<void>;
  prepareInitialColorScheme: (schemeName: string) => Promise<void>;
  refreshTrainDependentColorSchemes?: () => Promise<void>;
  startTrainLayerTicker: () => void;
}

function readServiceCalendarDefaultDate(trainData: unknown): string | null {
  if (!trainData || typeof trainData !== 'object' || Array.isArray(trainData)) return null;
  const serviceCalendar = Reflect.get(trainData, 'serviceCalendar');
  if (!serviceCalendar || typeof serviceCalendar !== 'object' || Array.isArray(serviceCalendar)) return null;
  const defaultDate = Reflect.get(serviceCalendar, 'defaultDate');
  return typeof defaultDate === 'string' && defaultDate.trim() ? defaultDate.trim() : null;
}

/**
 * 功能：创建地图数据流水线启动控制器。
 * 副作用：
 * - 创建并写入 dataLoader/core/layerState services；
 * - 初始化线路与车次服务；
 * - 触发地图图层挂载和列车图层 ticker 启动。
 */
export function createDataPipelineRuntime(params: DataPipelineRuntimeParams) {
  let activeRuntime: PipelineRuntime | null = null;
  let trainJob: Promise<void> | null = null;
  let isSwitchingTrainDate = false;
  let rememberedDefaultTrainDate: string | null = null;
  const {
    createDataLoader,
    dataLoaderService,
    coreService,
    mapService,
    layerStateService,
    trainLayerService,
    jsonConfig,
    updateLoadingStatusText,
    setLoadingDataDate,
    onDataManifestLoaded,
    waitForNextPaint,
    logElapsed,
    registerMapEvents,
    initializeLayerRuntimeState,
    mountStyleLayers,
    prepareInitialColorScheme,
    refreshTrainDependentColorSchemes,
    startTrainLayerTicker,
  } = params;

  const publishTrainScheduleCalendar = (
    core: CoreRuntime,
    fallbackDefaultDate: string | null,
  ): void => {
    const activeDate = core.trains?.activeDate ?? fallbackDefaultDate ?? null;
    const defaultDate = fallbackDefaultDate ?? rememberedDefaultTrainDate ?? activeDate;
    if (defaultDate) rememberedDefaultTrainDate = defaultDate;
    const availableDates = core.trains?.availableDates?.length
      ? [...core.trains.availableDates]
      : (activeDate ? [activeDate] : []);
    params.onTrainScheduleChanged?.({
      activeDate,
      defaultDate,
      availableDates,
    });
  };

  /**
   * 功能：将数据加载器的结构化进度事件转换为 UI 文案，并在关键阶段让出一次绘制。
   * 副作用：更新 loading 文案，必要时等待浏览器完成一次 paint。
   * @param {import('../../data/contracts.ts').AssetLoadingStatusEvent} status
   * @returns {Promise<void>}
   */
  const handleAssetLoadingStatus = async (status: AssetLoadingStatusEvent, signal?: AbortSignal): Promise<void> => {
    throwIfCancelled(signal);
    const text = formatAssetLoadingStatus(status);
    if (text) {
      if (status.url === 'trains.json' && activeRuntime && !isSwitchingTrainDate) {
        params.onTrainLoadingState?.({ status: 'loading', message: text });
      } else {
        updateLoadingStatusText(text);
      }
    }
    if (shouldYieldAfterAssetStatus(status) && !activeRuntime) {
      await awaitWithSignal(waitForNextPaint(signal), signal);
      throwIfCancelled(signal);
    }
  };

  /**
   * 功能：优先从资源清单中读取数据日期，避免等大体积 `.br` 解压后才显示。
   * 副作用：更新 loading 日期行。
   * @param {import('../../data/contracts.ts').DataManifest | null} manifestAssets
   * @returns {void}
   */
  const publishManifestDataDates = (manifestAssets: DataManifest | null): void => {
    setLoadingDataDate?.('osm', pickManifestAssetDate(
      manifestAssets,
      'OSM.json',
      ['dataFetchDate']
    ));
    setLoadingDataDate?.('trains', pickManifestAssetDate(
      manifestAssets,
      'trains.json',
      ['trainScheduleDate', 'dataFetchDate']
    ));
  };

  /**
   * 功能：读取当前地图、图层与列车 controller，确保运行时装配上下文齐备。
   * 副作用：无。
   */
  const requireRuntimeControllers = (): {
    mapRuntime: MapCoreAttachment;
    trainLayer: TrainCoreAttachment;
  } => {
    const mapRuntime = mapService.get();
    const layerState = layerStateService.get();
    const trainLayer = trainLayerService.get();
    if (!mapRuntime) {
      throw new Error('map 服务未初始化');
    }
    if (!layerState) {
      throw new Error('layerState 服务未初始化');
    }
    if (!trainLayer) {
      throw new Error('trainLayer 服务未初始化');
    }
    return {
      mapRuntime,
      trainLayer,
    };
  };

  /**
   * 功能：加载线路数据、初始化基础图层，并返回后续步骤需要的运行时对象。
   * 副作用：
   * - 创建 dataLoader/core/layerState；
   * - 完成 colorscheme 预热与基础图层挂载。
   * @returns {Promise<PipelineRuntime>}
   */
  const initializeRailRuntime = async (signal?: AbortSignal): Promise<PipelineRuntime> => {
    throwIfCancelled(signal);
    updateLoadingStatusText('正在读取线路数据...');

    const dataLoader = dataLoaderService.set(createDataLoader({
      ...(signal ? { signal } : {}),
      onAssetStatus: (status) => handleAssetLoadingStatus(status, signal),
    }));
    const manifestAssets = await awaitWithSignal(dataLoader.loadDataManifest(), signal);
    throwIfCancelled(signal);
    onDataManifestLoaded?.(manifestAssets);
    publishManifestDataDates(manifestAssets);
    const loadedCore = await awaitWithSignal(dataLoader.loadOSMData(), signal);
    throwIfCancelled(signal);
    const core = coreService.set(loadedCore);
    setLoadingDataDate?.('osm', pickMetadataDate(core.rail.data, ['dataFetchDate']));
    initializeLayerRuntimeState();
    const { mapRuntime, trainLayer } = requireRuntimeControllers();
    await awaitWithSignal(prepareInitialColorScheme(jsonConfig.value.colorScheme), signal);
    throwIfCancelled(signal);
    logElapsed('下载和解压完成');

    await awaitWithSignal(mountStyleLayers(), signal);
    throwIfCancelled(signal);
    return {
      dataLoader,
      core,
      mapRuntime,
      trainLayer,
    };
  };

  /**
   * 功能：启用地图交互，路网邻接表在首次需要寻路或线路详情时再建立。
   * 副作用：
   * - 绑定地图运行时引用并注册地图事件。
   * @param {PipelineRuntime} runtime
   * @returns {void}
   */
  const initializeMapInteraction = (runtime: PipelineRuntime): void => {
    updateLoadingStatusText('正在启用地图交互...');
    runtime.mapRuntime.attachCore(runtime.core);
    runtime.trainLayer.setCore(runtime.core);
    registerMapEvents();
    runtime.mapRuntime.refresh();
    logElapsed('所有线路数据加载完成');
  };

  /**
   * 功能：加载列车数据与索引。
   * 副作用：
   * - 初始化 `core.trains`；
   * - 更新已绑定 core 的 trains 字段，地图与列车控制器读取同一对象。
   * @param {PipelineRuntime} runtime
   * @returns {Promise<void>}
   */
  const initializeTrainsRuntime = async (runtime: PipelineRuntime, signal?: AbortSignal): Promise<void> => {
    throwIfCancelled(signal);
    updateLoadingStatusText('正在加载列车数据...');
    const trainData = await awaitWithSignal(runtime.dataLoader.fetchTrainData(), signal);
    throwIfCancelled(signal);
    if (!trainData) {
      throw new Error('列车数据加载失败');
    }
    const metadataDate = pickMetadataDate(trainData, ['trainScheduleDate', 'dataFetchDate']);
    const calendarDefaultDate = readServiceCalendarDefaultDate(trainData) ?? metadataDate;
    setLoadingDataDate?.('trains', calendarDefaultDate);
    params.onTrainLoadingState?.({ status: 'loading', message: '正在准备车次索引...' });
    try {
      await replaceTrainsAsync(runtime.core, trainData, {
        yieldControl: createCooperativeScheduler(signal, () => runtime.mapRuntime.hasActiveInteraction?.() ?? false),
        checkCancelled: () => throwIfCancelled(signal),
      });
      throwIfCancelled(signal);
    } finally {
      // 成功、规范化失败和取消均释放原始表；重试不会重复使用失败候选。
      runtime.dataLoader.releaseTrainDataCache();
    }
    publishTrainScheduleCalendar(runtime.core, calendarDefaultDate);
    logElapsed('所有车次数据加载完成');
    debugLog('-'.repeat(50));
  };

  /**
   * 功能：按指定开行日期重新加载列车时刻表并刷新依赖车次的图层状态。
   * 副作用：从数据加载器重新读取原始时刻表、原子替换 `core.trains`、清理并重绘列车图层、刷新受影响配色方案。
   */
  const switchTrainDate = async (date: string): Promise<void> => {
    const runtime = activeRuntime;
    if (!runtime || !runtime.core.trains) {
      throw new Error('车次数据尚未准备好，无法切换日期');
    }
    if (trainJob || isSwitchingTrainDate) {
      throw new Error('车次数据正在加载中，请稍后再试');
    }
    const signal = params.getSignal?.();
    throwIfCancelled(signal);

    isSwitchingTrainDate = true;
    const task = (async () => {
      updateLoadingStatusText(`正在读取 ${date} 时刻表...`);
      await awaitWithSignal(waitForNextPaint(signal), signal);
      throwIfCancelled(signal);

      const trainData = await awaitWithSignal(runtime.dataLoader.fetchTrainData(), signal);
      throwIfCancelled(signal);
      if (!trainData) {
        throw new Error('列车数据加载失败');
      }
      const metadataDate = pickMetadataDate(trainData, ['trainScheduleDate', 'dataFetchDate']);
      const calendarDefaultDate = readServiceCalendarDefaultDate(trainData) ?? metadataDate;

      updateLoadingStatusText(`正在切换到 ${date} 时刻表...`);
      await awaitWithSignal(waitForNextPaint(signal), signal);
      throwIfCancelled(signal);

      try {
        await replaceTrainsAsync(runtime.core, trainData, {
          date,
          yieldControl: createCooperativeScheduler(signal, () => runtime.mapRuntime.hasActiveInteraction?.() ?? false),
          checkCancelled: () => throwIfCancelled(signal),
        });
        throwIfCancelled(signal);
      } finally {
        runtime.dataLoader.releaseTrainDataCache();
      }

      runtime.trainLayer.clearHighlightedTrain?.();
      runtime.trainLayer.clearFeatures?.();
      runtime.trainLayer.refreshCurrentFrame?.();

      if (refreshTrainDependentColorSchemes) {
        await awaitWithSignal(refreshTrainDependentColorSchemes(), signal);
        throwIfCancelled(signal);
      }

      const activeDate = runtime.core.trains?.activeDate ?? date;
      setLoadingDataDate?.('trains', activeDate);
      publishTrainScheduleCalendar(runtime.core, calendarDefaultDate);
      runtime.mapRuntime.refresh();
      updateLoadingStatusText(`已切换到 ${activeDate} 时刻表`);
    })().finally(() => {
      isSwitchingTrainDate = false;
      if (trainJob === task) trainJob = null;
    });

    trainJob = task;
    await task;
  };

  /** 只重试车次；进行中的调用共用 Promise，失败不重建已挂载的地图。 */
  const retryTrainsRuntime = (): Promise<void> => {
    if (trainJob) return trainJob;
    const runtime = activeRuntime;
    if (!runtime) return Promise.reject(new Error('地图尚未准备好'));
    const signal = params.getSignal?.();
    if (signal?.aborted) return Promise.reject(signal.reason);
    params.onTrainLoadingState?.({ status: 'loading', message: '正在加载车次数据...' });
    const task = initializeTrainsRuntime(runtime, signal).then(() => {
      throwIfCancelled(signal);
      startTrainLayerTicker();
      params.onTrainLoadingState?.({ status: 'ready', message: '' });
    }).catch((error: unknown) => {
      throwIfCancelled(signal);
      if (!params.onTrainLoadingState) throw error;
      params.onTrainLoadingState({ status: 'error', message: error instanceof Error ? error.message : String(error), recovery: getDataLoadRecovery(error) });
    }).finally(() => { if (trainJob === task) trainJob = null; });
    trainJob = task;
    return task;
  };

  /**
   * 功能：加载线路与车次数据并完成地图交互初始化。
   * 副作用：
   * - 网络/本地数据读取；
   * - 地图图层挂载与定时器启动；
   * - 更新多个运行时对象（`dataLoader/core/layerState/M`）。
   * @returns {Promise<void>}
   */
  const initializeDataPipeline = async (): Promise<void> => {
    activeRuntime = null;
    trainJob = null;
    isSwitchingTrainDate = false;
    rememberedDefaultTrainDate = null;
    const signal = params.getSignal?.();
    const runtime = await initializeRailRuntime(signal);
    throwIfCancelled(signal);
    initializeMapInteraction(runtime);
    await awaitWithSignal(waitForNextPaint(signal), signal);
    throwIfCancelled(signal);
    activeRuntime = runtime;
    params.onMapReady?.();
    await retryTrainsRuntime();
    throwIfCancelled(signal);
    if (runtime.core.trains) updateLoadingStatusText('所有数据加载完成');
  };

  return {
    initializeDataPipeline,
    retryTrainsRuntime,
    switchTrainDate,
  };
}
