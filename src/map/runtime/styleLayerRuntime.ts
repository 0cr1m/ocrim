import { awaitWithSignal, throwIfCancelled } from '../../platform/cancellation.ts';
import {
  createLayerRuntime,
  getDetailedLineLayer,
  resetDetailedLineLayerBuildState,
  updateFeatureStyle,
} from '../layers/layerRuntime.ts';
import { getSimplifiedLineLayer } from '../layers/simplifiedLineLayer.ts';
import { createStationPointLayerRuntime } from '../layers/stationPointLayers.ts';
import type { StationPointLayerRuntime } from '../layers/stationPointLayers.ts';
import type { MapStyleFactory } from '../styles/styleFactory.ts';
import type { LayerCoreRuntime, LayerRuntimeState } from '../layers/layerTypes.ts';
import type Feature from 'ol/Feature.js';
import type OLMap from 'ol/Map.js';

type ServiceSlot<T> = {
  get: () => T | null;
};
type StyleVectorLayer = ReturnType<typeof getDetailedLineLayer>;
type LayerFeatureKey = string | number;
type LayerFeatureValue = Feature | Feature[];

interface LayerStateServiceSlot extends ServiceSlot<LayerRuntimeState> {
  set: (value: LayerRuntimeState) => LayerRuntimeState;
}

interface StyleLayerMapRuntime {
  olmap: OLMap;
  compressed_Linelayers?: StyleVectorLayer[] | null;
  Pointlayers?: StyleVectorLayer[] | null;
  nonPassengerRailwayPointLayer?: StyleVectorLayer | null;
  resetHighlight: () => void;
  clearStyleLayerRefs: () => void;
  setLineLayers: (layers: StyleVectorLayer[] | null) => void;
  setPointLayers: (layers: StyleVectorLayer[] | null) => void;
  setNonPassengerRailwayPointLayer: (layer: StyleVectorLayer | null) => void;
  attachLayerState: (layerState: LayerRuntimeState) => void;
}

interface StyleLayerRuntimeParams {
  getSignal?: () => AbortSignal | undefined;
  configService: ServiceSlot<MapStyleFactory>;
  mapService: ServiceSlot<StyleLayerMapRuntime>;
  coreService: ServiceSlot<LayerCoreRuntime>;
  layerStateService: LayerStateServiceSlot;
  updateLoadingStatusText: (text: string) => void;
  waitForNextPaint: (signal?: AbortSignal) => Promise<void>;
  logElapsed: (label: string) => void;
}

/**
 * 功能：创建样式图层的装配、重建与释放控制器。
 * 副作用：
 * - 直接修改 layerState/map service 上的图层引用；
 * - 向 OpenLayers 地图添加、移除并销毁样式图层；
 * - 释放 featureMap 与详细线路构建缓存。
 */
export function createStyleLayerRuntime(params: StyleLayerRuntimeParams) {
  const {
    configService,
    mapService,
    coreService,
    layerStateService,
    updateLoadingStatusText,
    waitForNextPaint,
    logElapsed,
  } = params;
  const mountedStyleLayers = new Set<StyleVectorLayer>();
  let stationPointRuntime: StationPointLayerRuntime | null = null;
  let stationPointLayersMounted = false;

  /**
   * 功能：在调用 OpenLayers 前登记待挂载图层，确保中途失败时仍可回收。
   * 副作用：更新本运行时的挂载集合，并向地图添加图层。
   * @param {StyleLayerMapRuntime} mapRuntime
   * @param {StyleVectorLayer} layer
   * @returns {void}
   */
  const mountVectorLayer = (
    mapRuntime: StyleLayerMapRuntime,
    layer: StyleVectorLayer
  ): void => {
    if (mountedStyleLayers.has(layer)) return;
    mountedStyleLayers.add(layer);
    mapRuntime.olmap.addLayer(layer);
  };

  /**
   * 功能：主动释放旧 feature 的样式引用，帮助移动端更快回收内存。
   * 副作用：会修改 featureMap 中 feature 的 style，并清空 Map。
   * @param {Map<string | number, LayerFeatureValue> | undefined | null} featureMap
   * @returns {void}
   */
  const releaseFeatureMap = (featureMap: Map<LayerFeatureKey, LayerFeatureValue> | undefined | null): void => {
    if (!(featureMap instanceof Map)) return;
    featureMap.forEach((featureOrFeatures) => {
      const featureList = Array.isArray(featureOrFeatures)
        ? featureOrFeatures
        : [featureOrFeatures];
      featureList.forEach((feature) => {
        feature.setStyle(undefined);
      });
    });
    featureMap.clear();
  };

  /**
   * 功能：从地图中移除并销毁旧矢量图层及其 source。
   * 副作用：会清空 source、移除 layer，并释放其内部资源。
   * @param {StyleVectorLayer | null | undefined} layer
   * @returns {void}
   */
  const disposeVectorLayer = (layer: StyleVectorLayer | null | undefined): void => {
    const mapRuntime = mapService.get();
    if (!layer) return;
    const source = layer.getSource();
    const disposalErrors: Error[] = [];
    const runDisposalStep = (action: () => void): void => {
      try {
        action();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        disposalErrors.push(new Error(reason, { cause: error }));
      }
    };

    runDisposalStep(() => mapRuntime?.olmap.removeLayer(layer));
    runDisposalStep(() => source?.clear(true));
    runDisposalStep(() => layer.setSource(null));
    runDisposalStep(() => layer.dispose());
    mountedStyleLayers.delete(layer);

    if (disposalErrors.length > 0) {
      throw new AggregateError(disposalErrors, '样式图层释放失败');
    }
  };

  /**
   * 功能：卸载样式图层并清理高亮；同数据配色重建时可保留站点几何与构建进度。
   * 副作用：会修改地图图层集合与高亮覆盖层内容。
   * 边界：默认完整释放；preservePointLayers 仅供内部重建使用。
   * @returns {void}
   */
  const disposeMountedStyleLayers = (preservePointLayers = false) => {
    const mapRuntime = mapService.get();
    if (!mapRuntime?.olmap && mountedStyleLayers.size === 0) return;
    const disposalErrors: Error[] = [];
    const preservedLayers = new Set<StyleVectorLayer>();
    if (preservePointLayers && stationPointRuntime) {
      stationPointRuntime.pauseDetails();
      stationPointRuntime.pointLayers.forEach((layer) => preservedLayers.add(layer));
      preservedLayers.add(stationPointRuntime.nonPassengerLayer);
    } else {
      try {
        stationPointRuntime?.dispose();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        disposalErrors.push(new Error(`释放站点缓存失败：${reason}`, { cause: error }));
      }
      stationPointRuntime = null;
      stationPointLayersMounted = false;
    }
    try {
      mapRuntime?.resetHighlight();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      disposalErrors.push(new Error(`重置图层高亮失败：${reason}`, { cause: error }));
    }
    const layersToDispose = new Set<StyleVectorLayer>(mountedStyleLayers);
    mapRuntime?.compressed_Linelayers?.forEach((layer) => layersToDispose.add(layer));
    mapRuntime?.Pointlayers?.forEach((layer) => layersToDispose.add(layer));
    if (mapRuntime?.nonPassengerRailwayPointLayer) {
      layersToDispose.add(mapRuntime.nonPassengerRailwayPointLayer);
    }

    layersToDispose.forEach((layer) => {
      if (preservedLayers.has(layer)) return;
      try {
        disposeVectorLayer(layer);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        disposalErrors.push(new Error(`销毁样式图层失败：${reason}`, { cause: error }));
      }
    });
    if (disposalErrors.length > 0) {
      throw new AggregateError(disposalErrors, '部分样式图层释放失败');
    }
  };

  /**
   * 功能：释放当前图层运行时缓存，并重置详细线路分批构建状态。
   * 副作用：会清空 featureMap 并修改 `layerState` 的构建状态。
   * 边界：内部同数据重建保留 P 要素样式；独立调用仍完整释放。
   * @param {LayerRuntimeState | null | undefined} layerState
   * @returns {void}
   */
  const releaseLayerRuntimeState = (layerState: LayerRuntimeState | null | undefined, preserveStationFeatures = false): void => {
    if (layerState) {
      layerState.releaseCancellation?.();
      resetDetailedLineLayerBuildState(layerState);
    }
    releaseFeatureMap(layerState?.featureMap?.SL);
    releaseFeatureMap(layerState?.featureMap?.DL);
    if (preserveStationFeatures) layerState?.featureMap?.P.clear();
    else releaseFeatureMap(layerState?.featureMap?.P);
  };

  /**
   * 功能：重置地图适配器上缓存的样式图层引用，避免后续继续访问已销毁图层。
   * 副作用：直接修改 `runtime.M` 上的图层引用字段。
   * @returns {void}
   */
  const resetMountedStyleLayerRefs = () => {
    const mapRuntime = mapService.get();
    if (!mapRuntime) return;
    mapRuntime.clearStyleLayerRefs();
  };

  /**
   * 功能：加载并挂载线路图层（简化层 + 详细层）。
   * 副作用：
   * - 修改 OpenLayers 图层集合；
   * - 更新 `M.compressed_Linelayers`；
   * - 输出加载日志。
   * @returns {Promise<void>}
   */
  const loadRailLineLayers = async (signal = params.getSignal?.()) => {
    throwIfCancelled(signal);
    const core = coreService.get();
    const layerState = layerStateService.get();
    const config = configService.get();
    const mapRuntime = mapService.get();
    if (!core || !layerState || !config || !mapRuntime?.olmap) return;

    updateLoadingStatusText('正在生成简化线路图层...');
    const simplifiedLineLayer = getSimplifiedLineLayer(core, layerState, config);
    updateFeatureStyle(config, layerState.featureMap.SL);
    mountVectorLayer(mapRuntime, simplifiedLineLayer);
    logElapsed('简化线路加载完成');

    await awaitWithSignal(waitForNextPaint(signal), signal);
    throwIfCancelled(signal);

    updateLoadingStatusText('正在准备详细线路图层...');
    const detailedLineLayer = getDetailedLineLayer(layerState);
    detailedLineLayer.setVisible(false);
    mountVectorLayer(mapRuntime, detailedLineLayer);

    mapRuntime.setLineLayers([detailedLineLayer, simplifiedLineLayer]);
    logElapsed('详细线路延迟加载准备完成');
    // 详细层此时为空且隐藏，直接进入站点生成；可见简化线已在上方让出一次绘制。
  };

  /**
   * 功能：加载并挂载站点图层。
   * 副作用：修改 OpenLayers 图层集合并更新 `M.Pointlayers/nonPassengerRailwayPointLayer`。
   * @returns {Promise<void>}
   */
  const loadPointLayers = async (signal = params.getSignal?.()) => {
    throwIfCancelled(signal);
    const core = coreService.get();
    const layerState = layerStateService.get();
    const config = configService.get();
    const mapRuntime = mapService.get();
    if (!core || !layerState || !config || !mapRuntime?.olmap) return;

    updateLoadingStatusText('正在生成车站图层...');
    if (stationPointRuntime?.core === core) stationPointRuntime.refresh(layerState, config);
    else {
      stationPointRuntime = createStationPointLayerRuntime(core, layerState, config, { deferDetails: true, ...(signal ? { signal } : {}) });
      stationPointLayersMounted = false;
    }
    const pointLayers = stationPointRuntime.pointLayers;
    const nonPassengerRailwayPointLayer = stationPointRuntime.nonPassengerLayer;
    mapRuntime.setPointLayers(pointLayers);
    mapRuntime.setNonPassengerRailwayPointLayer(nonPassengerRailwayPointLayer);
    const zoomLevel = mapRuntime.olmap.getView().getZoom() || 0;
    const minZoomByLayerIndex = new Map(
      config.layerZoomLevels.map(({ layerIndex, minZoom }: { layerIndex: number; minZoom: number }) => [layerIndex, minZoom])
    );

    pointLayers.forEach((vectorLayer, layerIndex) => {
      const minZoom = minZoomByLayerIndex.get(layerIndex);
      vectorLayer.setVisible(zoomLevel >= (minZoom ?? Number.POSITIVE_INFINITY));
      mountVectorLayer(mapRuntime, vectorLayer);
    });
    nonPassengerRailwayPointLayer.setVisible(
      zoomLevel >= (minZoomByLayerIndex.get(0) ?? Number.POSITIVE_INFINITY)
      && config.config.showNonPassengerRailwayPoints !== false
    );
    mountVectorLayer(mapRuntime, nonPassengerRailwayPointLayer);
    stationPointLayersMounted = true;
    logElapsed('站点加载完成');
    await awaitWithSignal(waitForNextPaint(signal), signal);
    throwIfCancelled(signal);
  };

  /**
   * 功能：创建新的图层运行时，并同步到地图适配器。
   * 副作用：会替换 `runtime.layerState` 与 `runtime.M.layerState` 引用。
   * @returns {void}
   */
  const initializeLayerRuntimeState = (signal = params.getSignal?.()) => {
    throwIfCancelled(signal);
    const nextLayerState = layerStateService.set(createLayerRuntime(signal));
    const mapRuntime = mapService.get();
    mapRuntime?.attachLayerState(nextLayerState);
  };

  /**
   * 功能：按当前 `core/layerState/config` 挂载线路与站点样式图层。
   * 副作用：向地图写入线路、车站与非客运点图层。
   * @returns {Promise<void>}
   */
  const mountStyleLayers = async (signal = params.getSignal?.()) => {
    throwIfCancelled(signal);
    await loadRailLineLayers(signal);
    throwIfCancelled(signal);
    await loadPointLayers(signal);
    throwIfCancelled(signal);
  };

  /**
   * 功能：重建配色相关线路；同数据的站点图层复用几何并重设样式/范围分层。
   * 副作用：
   * - 替换 `featureMap/compressed_Linelayers/Pointlayers/nonPassengerRailwayPointLayer`；
   * - 重新挂载线路与站点图层。
   * @returns {Promise<void>}
   */
  const rebuildStyleLayers = async (signal = params.getSignal?.()) => {
    throwIfCancelled(signal);
    if (!coreService.get() || !mapService.get()) return;

    updateLoadingStatusText('正在释放旧图层...');
    // 首次 addLayer 部分失败的 bundle 不复用，避免把仅登记但未挂载的图层当作已挂载。
    const preservePointLayers = stationPointLayersMounted && stationPointRuntime?.core === coreService.get();
    disposeMountedStyleLayers(preservePointLayers);
    releaseLayerRuntimeState(layerStateService.get(), preservePointLayers);
    resetMountedStyleLayerRefs();
    await awaitWithSignal(waitForNextPaint(signal), signal);
    throwIfCancelled(signal);

    initializeLayerRuntimeState(signal);
    await mountStyleLayers(signal);
    throwIfCancelled(signal);
    await awaitWithSignal(waitForNextPaint(signal), signal);
    throwIfCancelled(signal);
  };

  return {
    disposeMountedStyleLayers,
    releaseLayerRuntimeState,
    resetMountedStyleLayerRefs,
    initializeLayerRuntimeState,
    mountStyleLayers,
    rebuildStyleLayers,
  };
}
