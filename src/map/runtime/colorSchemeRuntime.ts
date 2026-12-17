import { awaitWithSignal, throwIfCancelled } from '../../platform/cancellation.ts';
import type { ColorLegendEntry } from '../ports.ts';
import { createColorScheme } from '../styles/colorScheme.ts';
import type { ColorScheme, ColorSchemeInitContext } from '../styles/base.ts';
import type { MapStyleFactory } from '../styles/styleFactory.ts';
import type { RuntimeConfig } from '../config/runtimeConfig.ts';
import type { CoreRuntime } from '../../../core/index.ts';
import type { RawTrainScheduleMap } from '../../../core/index.ts';

type RefLike<T> = { value: T };
type ReadServiceSlot<T> = { get: () => T | null };
type RuntimeJsonConfig = RuntimeConfig & { colorScheme: string };

interface ColorSchemeDataLoader {
  fetchTrainData: () => Promise<RawTrainScheduleMap | null>;
}

interface ColorSchemeLayerRuntime {
  compressed_Linelayers?: Array<{
    getVisible: () => boolean;
    setVisible: (visible: boolean) => void;
  }> | null;
  isRebuildingStyleLayers: boolean;
  refresh: () => void;
}

interface ColorSchemeRuntimeParams {
  getSignal?: () => AbortSignal | undefined;
  configService: ReadServiceSlot<MapStyleFactory>;
  mapService: ReadServiceSlot<ColorSchemeLayerRuntime>;
  coreService: ReadServiceSlot<CoreRuntime>;
  dataLoaderService: ReadServiceSlot<ColorSchemeDataLoader>;
  jsonConfig: RefLike<RuntimeJsonConfig>;
  updateLoadingStatusText: (text: string) => void;
  waitForNextPaint: (signal?: AbortSignal) => Promise<void>;
  rebuildStyleLayers: () => Promise<void>;
  stopTrainLayerTicker: () => void;
  resumeTrainLayerTicker: () => void;
  isTrainLayerTickerRunning: () => boolean;
  publishLegend?: (entries: ColorLegendEntry[]) => void;
  onTrainColorSchemeRefreshing?: (refreshing: boolean) => void;
  onBackgroundRefreshError?: (error: unknown) => void;
  trainRefreshDebounceMs?: number;
}

interface ColorSchemeRuntimeApi {
  prepareInitialColorScheme: (schemeName: string) => Promise<void>;
  switchColorScheme: (schemeName: string) => Promise<void>;
  refreshTrainDependentColorSchemes: () => Promise<void>;
  scheduleTrainDependentColorSchemeRefresh: () => void;
  disposeColorSchemeRuntime: () => void;
}

/**
 * 功能：判断配色方案是否依赖车次统计或车次服务范围过滤。
 * 副作用：无。
 */
export function isTrainDependentColorScheme(schemeName: string): boolean {
  const normalized = schemeName === 'traincount_slow' ? 'traincount_local' : schemeName;
  return normalized.startsWith('traincount')
    || normalized.endsWith('_highspeed')
    || normalized.endsWith('_local');
}

/**
 * 功能：创建 colorscheme 的预热、缓存和切换控制器。
 * 副作用：
 * - 维护 colorscheme 初始化缓存；
 * - 更新 `jsonConfig/configService.colorScheme`；
 * - 触发样式图层重建与列车图层定时器暂停/恢复。
 */
export function createColorSchemeRuntime(params: ColorSchemeRuntimeParams): ColorSchemeRuntimeApi {
  const {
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
    publishLegend,
    onTrainColorSchemeRefreshing,
    onBackgroundRefreshError,
    trainRefreshDebounceMs = 80,
  } = params;

  /** 功能：输出已初始化方案的图例快照；不向 UI 暴露颜色方案实例。 */
  const publishSchemeLegend = (scheme: ColorScheme): void => {
    publishLegend?.(Object.entries(scheme.legendMap).map(([lineType, description]) => ({
      lineType, description,
      color: scheme.colorMap[lineType] || scheme.colorMap.unnamed || '#aaa',
    })));
  };

  let isSwitchingColorScheme = false;
  let activeSwitchPromise: Promise<void> | null = null;
  let backgroundRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let backgroundRefreshRunning = false;
  let backgroundRefreshQueued = false;
  let isDisposed = false;
  const preparedColorSchemeCache = new Map<string, ColorScheme | null | undefined>();
  const initializedColorSchemeNames = new Set<string>();

  const clearBackgroundRefreshTimer = (): void => {
    if (backgroundRefreshTimer !== null) {
      clearTimeout(backgroundRefreshTimer);
      backgroundRefreshTimer = null;
    }
  };

  const invalidateTrainDependentCache = (): void => {
    for (const schemeName of [...preparedColorSchemeCache.keys()]) {
      if (isTrainDependentColorScheme(schemeName)) {
        preparedColorSchemeCache.delete(schemeName);
      }
    }
    for (const schemeName of [...initializedColorSchemeNames]) {
      if (isTrainDependentColorScheme(schemeName)) {
        initializedColorSchemeNames.delete(schemeName);
      }
    }
  };

  /**
   * 功能：在图层切换开始前先隐藏详细线路层，避免缩小时继续绘制高成本 detail 图层。
   * 副作用：会直接修改当前线路层的可见性。
   * @returns {void}
   */
  const prepareVisibleLayersForSchemeSwitch = (): void => {
    const mapRuntime = mapService.get();
    const detailedLayer = mapRuntime?.compressed_Linelayers?.[0];
    const simplifiedLayer = mapRuntime?.compressed_Linelayers?.[1];
    detailedLayer?.setVisible(false);
    simplifiedLayer?.setVisible(true);
  };

  /**
   * 功能：获取已准备好的 colorscheme，避免高频切换时重复统计。
   * 副作用：可能创建并初始化新的 colorscheme 实例。
   * @param {string} schemeName
   * @returns {Promise<ColorScheme>}
   */
  const getPreparedColorScheme = async (
    schemeName: string,
    signal?: AbortSignal,
    silent = false,
  ): Promise<ColorScheme> => {
    throwIfCancelled(signal);
    let scheme = preparedColorSchemeCache.get(schemeName);
    if (!scheme) {
      scheme = createColorScheme(schemeName);
      preparedColorSchemeCache.set(schemeName, scheme);
    }

    if (!initializedColorSchemeNames.has(schemeName)) {
      const config = configService.get();
      const core = coreService.get();
      const dataLoader = dataLoaderService.get();
      if (!config || !core || !dataLoader) {
        throw new Error('地图数据尚未准备好，无法准备配色');
      }
      if (!silent) {
        updateLoadingStatusText('正在统计新图层颜色...');
        await awaitWithSignal(waitForNextPaint(signal), signal);
        throwIfCancelled(signal);
      }
      const initContext: ColorSchemeInitContext = {
        config: config.config,
        data: core.rail.data,
        nodesArray: core.rail.nodesArray,
        waysMap: core.rail.waysMap,
        stationsById: core.rail.stationsById,
        loadTrainData: async () => {
          throwIfCancelled(signal);
          const currentCore = coreService.get();
          if (currentCore?.trains) {
            return currentCore.trains.trainsMap;
          }
          return awaitWithSignal(dataLoader.fetchTrainData(), signal);
        },
      };
      try {
        await awaitWithSignal(scheme.init(initContext), signal);
        throwIfCancelled(signal);
        initializedColorSchemeNames.add(schemeName);
      } catch (error) {
        // 初始化可能在实例内写入了部分缓存，失败后不应复用该实例。
        preparedColorSchemeCache.delete(schemeName);
        initializedColorSchemeNames.delete(schemeName);
        throw error;
      }
    }

    return scheme;
  };

  /**
   * 功能：把首次启动时使用的 colorscheme 纳入缓存并完成初始化。
   * 副作用：可能触发一次 colorscheme 的预热统计。
   * @param {string} schemeName
   * @returns {Promise<void>}
   */
  const prepareInitialColorScheme = async (schemeName: string): Promise<void> => {
    const signal = params.getSignal?.();
    throwIfCancelled(signal);
    preparedColorSchemeCache.set(schemeName, configService.get()?.colorScheme);
    const scheme = await getPreparedColorScheme(schemeName, signal);
    throwIfCancelled(signal);
    publishSchemeLegend(scheme);
  };

  const runColorSchemeSwitch = async (schemeName: string, silent: boolean): Promise<void> => {
    const signal = params.getSignal?.();
    throwIfCancelled(signal);
    const config = configService.get();
    const mapRuntime = mapService.get();
    if (isSwitchingColorScheme) return;
    if (!config || !coreService.get() || !dataLoaderService.get()) {
      throw new Error('地图数据尚未准备好，无法切换配色');
    }

    isSwitchingColorScheme = true;
    const previousSchemeName = jsonConfig.value.colorScheme;
    const previousConfigReference = config.config;
    const previousConfigSchemeName = previousConfigReference.colorScheme;
    const previousColorScheme = config.colorScheme;
    const hadTrainTicker = isTrainLayerTickerRunning();
    const previousLineLayerVisibility = mapRuntime?.compressed_Linelayers?.map(
      (layer) => layer.getVisible()
    ) || [];
    let mapMutationStarted = false;
    let rebuildStarted = false;

    const execute = (async () => {
      try {
        // 先完成新方案的异步准备，在此之前不改写当前配置或地图。
        const nextColorScheme = await getPreparedColorScheme(schemeName, signal, silent);
        throwIfCancelled(signal);

        if (mapRuntime) {
          mapRuntime.isRebuildingStyleLayers = true;
        }
        mapMutationStarted = true;
        prepareVisibleLayersForSchemeSwitch();
        stopTrainLayerTicker();
        if (!silent) {
          await awaitWithSignal(waitForNextPaint(signal), signal);
          throwIfCancelled(signal);
        }

        jsonConfig.value.colorScheme = schemeName;
        config.config = jsonConfig.value;
        config.colorScheme = nextColorScheme;

        if (!silent) {
          updateLoadingStatusText('正在刷新线路图层...');
          await awaitWithSignal(waitForNextPaint(signal), signal);
          throwIfCancelled(signal);
        }
        rebuildStarted = true;
        await awaitWithSignal(rebuildStyleLayers(), signal);
        throwIfCancelled(signal);
        publishSchemeLegend(nextColorScheme);
        if (!silent) {
          updateLoadingStatusText('正在完成图层切换...');
        }
      } catch (error) {
        // 卸载由生命周期统一释放；取消后不重建旧图层或恢复 ticker。
        throwIfCancelled(signal);
        const reason = error instanceof Error ? error.message : String(error);
        let rollbackError: unknown = null;

        if (mapMutationStarted) {
          jsonConfig.value.colorScheme = previousSchemeName;
          if (typeof previousConfigSchemeName === 'string') {
            previousConfigReference.colorScheme = previousConfigSchemeName;
          } else {
            delete previousConfigReference.colorScheme;
          }
          config.config = previousConfigReference;
          config.colorScheme = previousColorScheme;
          publishSchemeLegend(previousColorScheme);

          try {
            if (rebuildStarted) {
              if (!silent) updateLoadingStatusText('图层切换失败，正在恢复原图层...');
              await awaitWithSignal(rebuildStyleLayers(), signal);
              throwIfCancelled(signal);
            }
            mapRuntime?.compressed_Linelayers?.forEach((layer, index) => {
              const visible = previousLineLayerVisibility[index];
              if (typeof visible === 'boolean') layer.setVisible(visible);
            });
          } catch (caughtRollbackError) {
            throwIfCancelled(signal);
            rollbackError = caughtRollbackError;
          }
        }

        if (rollbackError) {
          const rollbackReason = rollbackError instanceof Error
            ? rollbackError.message
            : String(rollbackError);
          throw new Error(
            `图层切换失败，且原图层恢复失败：${reason}；恢复失败：${rollbackReason}`,
            { cause: error }
          );
        }
        throw new Error(`图层切换失败，已恢复原图层：${reason}`, { cause: error });
      } finally {
        if (mapRuntime) {
          mapRuntime.isRebuildingStyleLayers = false;
          if (!signal?.aborted) mapRuntime.refresh();
        }
        if (hadTrainTicker && !signal?.aborted) {
          resumeTrainLayerTicker();
        }
        isSwitchingColorScheme = false;
      }
    })();

    activeSwitchPromise = execute;
    try {
      await execute;
    } finally {
      if (activeSwitchPromise === execute) activeSwitchPromise = null;
    }
  };

  /**
   * 功能：切换线路 colorscheme 并重建相关图层。
   * 副作用：
   * - 更新 `jsonConfig` 与 `runtime.CF.colorScheme`；
   * - 重新初始化 colorscheme 所需缓存；
   * - 重建线路和站点图层。
   * @param {string} schemeName
   * @returns {Promise<void>}
   */
  const switchColorScheme = async (schemeName: string): Promise<void> => {
    clearBackgroundRefreshTimer();
    backgroundRefreshQueued = false;
    if (activeSwitchPromise && backgroundRefreshRunning) {
      try {
        await activeSwitchPromise;
      } catch {
        // 后台刷新失败不阻塞用户手动切换配色。
      }
    }
    await runColorSchemeSwitch(schemeName, false);
  };

  /**
   * 功能：车次时刻表切换后，清空所有依赖车次的配色缓存，并在当前方案受影响时重建样式图层。
   * 副作用：清理受影响配色方案的初始化缓存；若当前方案依赖车次，会触发重新统计与图层重建。
   */
  const refreshTrainDependentColorSchemes = async (): Promise<void> => {
    const signal = params.getSignal?.();
    throwIfCancelled(signal);
    clearBackgroundRefreshTimer();
    backgroundRefreshQueued = false;
    invalidateTrainDependentCache();

    const currentSchemeName = jsonConfig.value.colorScheme;
    if (!isTrainDependentColorScheme(currentSchemeName)) return;
    await runColorSchemeSwitch(currentSchemeName, true);
  };

  const runQueuedBackgroundRefresh = async (): Promise<void> => {
    if (isDisposed || backgroundRefreshRunning) return;
    backgroundRefreshRunning = true;
    onTrainColorSchemeRefreshing?.(true);
    try {
      while (!isDisposed && backgroundRefreshQueued) {
        backgroundRefreshQueued = false;
        const signal = params.getSignal?.();
        if (signal?.aborted) break;
        const currentSchemeName = jsonConfig.value.colorScheme;
        if (!isTrainDependentColorScheme(currentSchemeName)) break;
        if (activeSwitchPromise) {
          try {
            await activeSwitchPromise;
          } catch {
            // 等待前置切换结束再决定是否仍需刷新。
          }
          if (isDisposed || signal?.aborted) break;
          if (!isTrainDependentColorScheme(jsonConfig.value.colorScheme)) break;
        }
        invalidateTrainDependentCache();
        await runColorSchemeSwitch(jsonConfig.value.colorScheme, true);
      }
    } catch (error) {
      const signal = params.getSignal?.();
      if (!isDisposed && !signal?.aborted) {
        onBackgroundRefreshError?.(error);
      }
    } finally {
      backgroundRefreshRunning = false;
      if (!isDisposed) {
        onTrainColorSchemeRefreshing?.(false);
      }
    }
  };

  /**
   * 功能：在日期瞬切后非阻塞地使车次相关配色缓存失效；仅当当前图层依赖车次时防抖后台重建。
   * 副作用：立即清理过期配色缓存，必要时在后台静默重建当前车次图层。
   */
  const scheduleTrainDependentColorSchemeRefresh = (): void => {
    if (isDisposed) return;
    invalidateTrainDependentCache();
    const currentSchemeName = jsonConfig.value.colorScheme;
    if (!isTrainDependentColorScheme(currentSchemeName)) {
      clearBackgroundRefreshTimer();
      backgroundRefreshQueued = false;
      return;
    }
    backgroundRefreshQueued = true;
    if (backgroundRefreshRunning) return;
    clearBackgroundRefreshTimer();
    if (trainRefreshDebounceMs <= 0) {
      void runQueuedBackgroundRefresh();
      return;
    }
    backgroundRefreshTimer = setTimeout(() => {
      backgroundRefreshTimer = null;
      void runQueuedBackgroundRefresh();
    }, trainRefreshDebounceMs);
  };

  /**
   * 功能：释放 colorscheme 运行时缓存。
   * 副作用：清空已准备和已初始化的 colorscheme 记录。
   * @returns {void}
   */
  const disposeColorSchemeRuntime = (): void => {
    isDisposed = true;
    clearBackgroundRefreshTimer();
    backgroundRefreshQueued = false;
    preparedColorSchemeCache.clear();
    initializedColorSchemeNames.clear();
  };

  return {
    prepareInitialColorScheme,
    switchColorScheme,
    refreshTrainDependentColorSchemes,
    scheduleTrainDependentColorSchemeRefresh,
    disposeColorSchemeRuntime,
  };
}
