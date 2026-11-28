import { throwIfCancelled } from '../../platform/cancellation.ts';
/* 点位图层：保留完整车站索引，按需生成细节，并在配色切换时复用静态几何。 */
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Point from 'ol/geom/Point.js';
import LineString from 'ol/geom/LineString.js';
import MultiPoint from 'ol/geom/MultiPoint.js';
import Feature from 'ol/Feature.js';
import { createStationOutlineGeometry, createStationRelationGeometry, isCoord2D } from './layerGeometry.ts';
import type { NodeId, NonPassengerRailwayPointRecord, StationRecord } from '../../../core/index.ts';
import type { MapStyleFactory } from '../styles/styleFactory.ts';
import type { LayerCoreRuntime, LayerRuntimeState } from './layerTypes.ts';

const STATION_POINT_LAYER_Z_INDEX = 22;
const NON_PASSENGER_RAILWAY_POINT_LAYER_Z_INDEX = 21;
const DETAIL_BATCH_LIMIT = 400;
const DETAIL_BATCH_BUDGET_MS = 8;

interface StationDetailState {
  features: Feature[];
  iterator: Generator<Feature> | null;
}

export interface StationPointLayerRuntime {
  core: LayerCoreRuntime;
  pointLayers: VectorLayer[];
  nonPassengerLayer: VectorLayer;
  refresh: (state: LayerRuntimeState, config: MapStyleFactory) => void;
  pauseDetails: () => void;
  dispose: () => void;
}

/** 功能：读取当前范围的站点分层值；字段缺失时沿用全网/旧版字段，无副作用。 */
function resolveStationDisplayValue(station: StationRecord, config: MapStyleFactory): number {
  const field = config.colorScheme.stationDisplayField;
  const displayValue = station[field];
  if (typeof displayValue === 'number' && Number.isFinite(displayValue)) return displayValue;
  if (field !== 'display_all' && typeof station.display_all === 'number' && Number.isFinite(station.display_all)) return station.display_all;
  if (typeof station.display === 'number' && Number.isFinite(station.display)) return station.display;
  return 0;
}

/** 功能：创建非客运点和名称样式；名称保留供换配色复用，不创建关联轮廓，无坐标时返回 null。 */
function createNonPassengerPoint(station: NonPassengerRailwayPointRecord, config: MapStyleFactory): Feature | null {
  if (!station.pos) return null;
  const feature = new Feature({ geometry: new Point([...station.pos]), name: station.name });
  feature.setStyle(config.nodeStyle3(station.name));
  return feature;
}

/**
 * 功能：逐个生成车站轮廓和站区节点，不生成主点，也不写入图层。
 * 边界：保留轮廓原有校验规则；暂停迭代不会创建后续 Feature/Geometry。
 */
function* iterateStationDetails(core: LayerCoreRuntime, station: StationRecord, stationId: string): Generator<Feature> {
  for (const outline of station.platformOutlines || []) {
    if (outline.length < 2 || !outline.every(isCoord2D)) continue;
    yield new Feature({
      type: 'P', id: stationId,
      geometry: createStationOutlineGeometry(outline) || new LineString(outline.map((coordinate) => [...coordinate])),
      outlineSource: 'railway=platform',
    });
  }
  const outlineGeometry = createStationOutlineGeometry(station.buildingOutline);
  if (outlineGeometry) {
    yield new Feature({
      type: 'P', id: stationId, geometry: outlineGeometry,
      name: station.name, pos: station.pos, outlineSource: 'railway=station/way',
    });
  }
  for (const outline of station.trainStationBuildingOutlines || []) {
    const geometry = createStationOutlineGeometry(outline);
    if (geometry) yield new Feature({
      type: 'P', id: stationId, geometry, name: station.name, pos: station.pos,
      outlineSource: 'building=train_station',
    });
  }
  for (const rings of station.relationOutlines || []) {
    const geometry = createStationRelationGeometry(rings);
    if (geometry) yield new Feature({
      type: 'P', id: stationId, geometry, name: station.name, pos: station.pos,
      outlineSource: 'railway=station/relation',
    });
  }
  for (const rings of station.trainStationBuildingRelationOutlines || []) {
    const geometry = createStationRelationGeometry(rings);
    if (geometry) yield new Feature({
      type: 'P', id: stationId, geometry, name: station.name, pos: station.pos,
      outlineSource: 'building=train_station/relation',
    });
  }
  yield new Feature({
    type: 'P', name: station.name,
    geometry: new MultiPoint((station.nodes || []).map((nodeId: NodeId) => core.rail.nodesArray[nodeId])
      .filter((coord): coord is readonly [number, number] => Boolean(coord)).map((coordinate) => [...coordinate])),
  });
}

/**
 * 功能：创建同一份铁路数据可复用的站点图层；refresh 重设样式并按当前范围重新分层。
 * 输入：完整铁路数据、要素索引和配置；默认立即构建，以兼容独立工厂调用。
 * 副作用：写入全部车站的 P 索引；deferDetails 时仅在细节层可见后分帧创建轮廓/非客运点。
 * 边界：隐藏和 pauseDetails 取消待执行帧但保留进度；dispose 解绑监听并释放缓存，之后 refresh 无效。
 */
export function createStationPointLayerRuntime(
  core: LayerCoreRuntime,
  state: LayerRuntimeState,
  config: MapStyleFactory,
  { deferDetails = false, includeNonPassengerPoints = true, signal }: { deferDetails?: boolean; includeNonPassengerPoints?: boolean; signal?: AbortSignal } = {},
): StationPointLayerRuntime {
  throwIfCancelled(signal);
  const pointLayers = Array.from({ length: config.layerZoomLevels.length }, () => new VectorLayer({
    source: new VectorSource(), zIndex: STATION_POINT_LAYER_Z_INDEX,
  }));
  const nonPassengerLayer = new VectorLayer({
    source: new VectorSource(), zIndex: NON_PASSENGER_RAILWAY_POINT_LAYER_Z_INDEX,
  });
  const stationFeatures = new Map<string, Feature>();
  const stationIds = [...core.rail.stationsById.keys()];
  const details = new Map<string, StationDetailState>();
  const nonPassengerFeatures: Feature[] = [];
  let currentConfig = config;
  let partitionKey: string | null = null;
  let stationCursor = 0;
  let nonPassengerIterator: Iterator<NonNullable<LayerCoreRuntime['rail']['nonPassengerRailwayPoints']>[string]> | null = null;
  let nonPassengerDone = !includeNonPassengerPoints;
  let disposed = false;
  let paused = false;
  let frameId: ReturnType<typeof setTimeout> | number | null = null;
  let frameGeneration = 0;
  let detailStyles: {
    platform: ReturnType<MapStyleFactory['platformStyle']>;
    node: ReturnType<MapStyleFactory['nodeStyle2']>;
    station: ReturnType<MapStyleFactory['stationOutlineStyle']>;
    building: ReturnType<MapStyleFactory['trainStationBuildingOutlineStyle']>;
  } | null = null;

  core.rail.stationsById.forEach((station, stationId) => {
    stationFeatures.set(stationId, new Feature({
      type: 'P', id: stationId, geometry: new Point([...station.pos]), name: station.name, pos: station.pos,
    }));
  });

  /** 功能：给已生成细节应用本次配置；无文字的静态样式在本次刷新内共享。 */
  const applyDetailStyle = (feature: Feature): void => {
    detailStyles ??= {
      platform: currentConfig.platformStyle(), node: currentConfig.nodeStyle2(),
      station: currentConfig.stationOutlineStyle(), building: currentConfig.trainStationBuildingOutlineStyle(),
    };
    const outlineSource = feature.get('outlineSource') as string | undefined;
    feature.setStyle(outlineSource === 'railway=platform' ? detailStyles.platform
      : outlineSource?.startsWith('building=') ? detailStyles.building
        : outlineSource ? detailStyles.station : detailStyles.node);
  };

  /** 功能：取下一项当前范围内的站区细节；缓存迭代进度，以免显隐/范围切换重建几何。 */
  const nextStationDetail = (): Feature | null => {
    while (stationCursor < stationIds.length) {
      const stationId = stationIds[stationCursor]!;
      const station = core.rail.stationsById.get(stationId)!;
      if (resolveStationDisplayValue(station, currentConfig) < 0) { stationCursor += 1; continue; }
      let entry = details.get(stationId);
      if (!entry) {
        entry = { features: [], iterator: iterateStationDetails(core, station, stationId) };
        details.set(stationId, entry);
      }
      const next = entry.iterator?.next();
      if (!next || next.done) {
        entry.iterator = null;
        stationCursor += 1;
        continue;
      }
      applyDetailStyle(next.value);
      entry.features.push(next.value);
      return next.value;
    }
    return null;
  };

  /** 功能：按需取下一非客运点；记录名称仅用于后续样式刷新，不生成关联轮廓。 */
  const nextNonPassengerPoint = (): Feature | null => {
    nonPassengerIterator ??= Object.values(core.rail.nonPassengerRailwayPoints || {})[Symbol.iterator]();
    for (let next = nonPassengerIterator.next(); !next.done; next = nonPassengerIterator.next()) {
      const feature = createNonPassengerPoint(next.value, currentConfig);
      if (!feature) continue;
      nonPassengerFeatures.push(feature);
      return feature;
    }
    nonPassengerDone = true;
    nonPassengerIterator = null;
    return null;
  };

  /** 功能：判断是否还有可见层的待建细节；eager 工厂忽略可见性。 */
  const hasVisibleWork = (): boolean => !signal?.aborted && !disposed && !paused && (
    (stationCursor < stationIds.length && (!deferDetails || pointLayers[0]?.getVisible() === true))
    || (!nonPassengerDone && (!deferDetails || nonPassengerLayer.getVisible()))
  );

  /** 功能：取消待执行批次；代号校验同时防止已取出的旧回调在释放后继续写入。 */
  const cancelFrame = (): void => {
    frameGeneration += 1;
    if (frameId === null) return;
    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(frameId as number);
    } else clearTimeout(frameId);
    frameId = null;
  };

  /** 功能：按要素数/时间限制构建一批，并一次性写入 source；两类可见细节交替推进。 */
  const buildBatch = (limit: number, budgetMs: number): void => {
    const start = performance.now();
    const stationBatch: Feature[] = [];
    const nonPassengerBatch: Feature[] = [];
    let takeStation = true;
    while (stationBatch.length + nonPassengerBatch.length < limit && hasVisibleWork()) {
      if (stationBatch.length + nonPassengerBatch.length > 0 && performance.now() - start >= budgetMs) break;
      const stationReady = stationCursor < stationIds.length && (!deferDetails || pointLayers[0]?.getVisible() === true);
      const nonPassengerReady = !nonPassengerDone && (!deferDetails || nonPassengerLayer.getVisible());
      if (stationReady && (takeStation || !nonPassengerReady)) {
        const feature = nextStationDetail();
        if (feature) stationBatch.push(feature);
      } else if (nonPassengerReady) {
        const feature = nextNonPassengerPoint();
        if (feature) nonPassengerBatch.push(feature);
      }
      takeStation = !takeStation;
    }
    if (!signal?.aborted && stationBatch.length) pointLayers[0]?.getSource()?.addFeatures(stationBatch);
    if (!signal?.aborted && nonPassengerBatch.length) nonPassengerLayer.getSource()?.addFeatures(nonPassengerBatch);
  };

  /** 功能：只安排一个可取消的后续批次；隐藏层不会启动自身的 Feature 创建。 */
  const schedule = (): void => {
    if (frameId !== null || !hasVisibleWork()) return;
    const generation = frameGeneration;
    const runBatch = (): void => {
      if (generation !== frameGeneration || disposed || signal?.aborted) return;
      frameId = null;
      buildBatch(DETAIL_BATCH_LIMIT, DETAIL_BATCH_BUDGET_MS);
      schedule();
    };
    frameId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(runBatch) : setTimeout(runBatch, 16);
  };

  /** 功能：图层显隐时取消旧帧并按剩余可见层重新安排，保留已经创建的细节。 */
  const handleVisibilityChange = (): void => { cancelFrame(); schedule(); };
  if (deferDetails) {
    pointLayers[0]?.setVisible(false);
    nonPassengerLayer.setVisible(false);
    pointLayers[0]?.on('change:visible', handleVisibilityChange);
    nonPassengerLayer.on('change:visible', handleVisibilityChange);
  }

  /** 功能：重设样式并恢复完整 P 索引；只有范围/分层规则变更才重新写入站点 source。 */
  const refresh = (nextState: LayerRuntimeState, nextConfig: MapStyleFactory): void => {
    if (disposed || signal?.aborted) return;
    cancelFrame();
    currentConfig = nextConfig;
    paused = false;
    detailStyles = null;
    const nextPartitionKey = JSON.stringify([
      currentConfig.colorScheme.stationDisplayField,
      currentConfig.layerZoomLevels.map(({ layerIndex, distance }) => [layerIndex, distance]),
    ]);
    const repartition = partitionKey !== nextPartitionKey;
    const pointArrays: Feature[][] | null = repartition ? pointLayers.map(() => []) : null;
    nextState.featureMap.P.clear();
    core.rail.stationsById.forEach((station, stationId) => {
      const feature = stationFeatures.get(stationId)!;
      feature.setStyle(currentConfig.nodeStyle1(station.name));
      nextState.featureMap.P.set(stationId, feature);
      const displayValue = resolveStationDisplayValue(station, currentConfig);
      if (pointArrays && displayValue >= 0) {
        const level = currentConfig.layerZoomLevels.find((zoomLevel) => displayValue > zoomLevel.distance)?.layerIndex ?? 0;
        pointArrays[level]?.push(feature);
        pointArrays[0]?.push(...(details.get(stationId)?.features || []));
      }
    });
    details.forEach((entry) => entry.features.forEach(applyDetailStyle));
    nonPassengerFeatures.forEach((feature) => feature.setStyle(currentConfig.nodeStyle3(feature.get('name') as string)));
    if (pointArrays) {
      pointLayers.forEach((layer, index) => {
        layer.getSource()?.clear(true);
        layer.getSource()?.addFeatures(pointArrays[index]!);
      });
      stationCursor = 0;
      partitionKey = nextPartitionKey;
    }
    if (deferDetails) schedule();
    else buildBatch(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  };

  /** 功能：暂停分帧构建供配色重建使用；refresh 恢复后续进度。 */
  const pauseDetails = (): void => { paused = true; cancelFrame(); };

  /** 功能：释放显隐监听、待执行帧和缓存样式；图层/source 的销毁由挂载者负责。 */
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    signal?.removeEventListener('abort', pauseDetails);
    cancelFrame();
    pointLayers[0]?.un('change:visible', handleVisibilityChange);
    nonPassengerLayer.un('change:visible', handleVisibilityChange);
    stationFeatures.forEach((feature) => feature.setStyle(undefined));
    details.forEach((entry) => {
      entry.features.forEach((feature) => feature.setStyle(undefined));
      entry.iterator?.return(undefined);
    });
    nonPassengerFeatures.forEach((feature) => feature.setStyle(undefined));
    stationFeatures.clear();
    details.clear();
    nonPassengerFeatures.length = 0;
    nonPassengerIterator = null;
    detailStyles = null;
  };

  signal?.addEventListener('abort', pauseDetails, { once: true });
  refresh(state, config);
  return { core, pointLayers, nonPassengerLayer, refresh, pauseDetails, dispose };
}
