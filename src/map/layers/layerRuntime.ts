import { throwIfCancelled } from '../../platform/cancellation.ts';
/* 详细线路运行时：维护视口索引、分帧构建队列和已构建要素。 */
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import LineString from 'ol/geom/LineString.js';
import Feature from 'ol/Feature.js';
import { getSegmentCoordNodes } from './layerGeometry.ts';
import type { Coord2D } from '../../../core/index.ts';
import type { MapStyleFactory } from '../styles/styleFactory.ts';
import type { DetailedSegmentRecord, LayerCoreRuntime, LayerExtent as Extent, LayerRuntimeState } from './layerTypes.ts';

const DETAILED_LINE_GRID_CELL_SIZE = 100000;
const DETAILED_LINE_EXTENT_BUFFER_RATIO = 0.75;
const DETAILED_LINE_BATCH_BUDGET_MS = 8;
const DETAILED_LINE_BATCH_MAX_FEATURES = 400;

type DetailedLineFeatureOptions = {
  allowStyleless?: boolean;
};

type DetailedLineExtentOptions = {
  onBatch?: () => void;
};

/**
 * @returns {{
 *   simplifiedRailwaysMap: SimplifiedRailwayLineMap | null,
 *   featureMap: { SL: Map<string, Feature[]>, DL: Map<number, Feature[]>, P: Map<string, Feature> },
 *   detailedLineSource: VectorSource | null,
 *   detailedSegmentGrid: Map<string, Array<{ key: string, wayId: number, segmentIndex: number, lineType: string, extent: [number, number, number, number] }>> | null,
 *   detailedBuiltSegmentKeys: Set<string>,
 *   detailedBuildQueue: Array<{ key: string, wayId: number, segmentIndex: number, lineType: string, extent: [number, number, number, number] }>,
 *   detailedBuildQueueKeys: Set<string>,
 *   detailedBuildFrameId: number | null,
 *   detailedBuildCallbacks: Set<() => void>,
 * }}
 */
export function createLayerRuntime(signal?: AbortSignal): LayerRuntimeState {
  throwIfCancelled(signal);
  const state: LayerRuntimeState = {
    ...(signal ? { signal } : {}),
    detailedBuildGeneration: 0,
    simplifiedRailwaysMap: null,
    featureMap: {
      SL: new Map(),
      DL: new Map(),
      P: new Map(),
    },
    detailedLineSource: null,
    detailedSegmentGrid: null,
    detailedBuiltSegmentKeys: new Set(),
    detailedBuildQueue: [],
    detailedBuildQueueKeys: new Set(),
    detailedBuildFrameId: null,
    detailedBuildCallbacks: new Set(),
  };
  const cancel = (): void => { cancelDetailedLineBuild(state); };
  signal?.addEventListener('abort', cancel, { once: true });
  state.releaseCancellation = () => { signal?.removeEventListener('abort', cancel); };
  return state;
}

/**
 * 函数：calculateNodeExtent
 * 输入：
 * - nodes: Coord2D[]
 * 输出：
 * - 返回值: [number, number, number, number] | null
 */
function calculateNodeExtent(nodes: Coord2D[]): Extent | null {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of nodes) {
    if (!Array.isArray(node) || node.length < 2) continue;
    const [x, y] = node;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

/**
 * 函数：bufferExtentByRatio
 * 输入：
 * - extent: [number, number, number, number]
 * - ratio: number
 * 输出：
 * - 返回值: [number, number, number, number]
 */
function bufferExtentByRatio(extent: Extent, ratio: number): Extent {
  const width = Math.max(0, extent[2] - extent[0]);
  const height = Math.max(0, extent[3] - extent[1]);
  const bufferX = width * ratio;
  const bufferY = height * ratio;
  return [
    extent[0] - bufferX,
    extent[1] - bufferY,
    extent[2] + bufferX,
    extent[3] + bufferY,
  ];
}

/**
 * 函数：intersectsExtent
 * 输入：
 * - a: [number, number, number, number]
 * - b: [number, number, number, number]
 * 输出：
 * - 返回值: boolean
 */
function intersectsExtent(a: Extent, b: Extent): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * 函数：isValidExtent
 * 输入：
 * - extent: unknown
 * 输出：
 * - 返回值: boolean
 */
function isValidExtent(extent: unknown): extent is Extent {
  return Array.isArray(extent)
    && extent.length >= 4
    && extent.every((value: unknown) => Number.isFinite(value))
    && extent[0] <= extent[2]
    && extent[1] <= extent[3];
}

/**
 * 函数：getGridCellRange
 * 输入：
 * - extent: [number, number, number, number]
 * - cellSize: number
 * 输出：
 * - 返回值: { minCellX: number, maxCellX: number, minCellY: number, maxCellY: number }
 */
function getGridCellRange(extent: Extent, cellSize: number): {
  minCellX: number;
  maxCellX: number;
  minCellY: number;
  maxCellY: number;
} {
  return {
    minCellX: Math.floor(extent[0] / cellSize),
    maxCellX: Math.floor(extent[2] / cellSize),
    minCellY: Math.floor(extent[1] / cellSize),
    maxCellY: Math.floor(extent[3] / cellSize),
  };
}

/**
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @param {Map<string | number, Feature[] | Feature>} featureMap
 * @returns {void}
 */
export function updateFeatureStyle(CF: MapStyleFactory, featureMap: Map<string | number, Feature[] | Feature>): void {
  for (const featureOrFeatures of featureMap.values()) {
    const featureList = Array.isArray(featureOrFeatures)
      ? featureOrFeatures
      : [featureOrFeatures];

    featureList.forEach((feature: Feature) => {
      const color = feature?.get?.('color');
      if (!color) return;
      const style = CF.lineStyle(color);
      feature.setStyle(style);
    });
  }
}

/**
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @returns {void}
 */
function cancelDetailedLineBuild(state: LayerRuntimeState): void {
  state.detailedBuildGeneration += 1;
  if (state.detailedBuildFrameId !== null) {
    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(Number(state.detailedBuildFrameId));
    } else {
      clearTimeout(state.detailedBuildFrameId);
    }
  }
  state.detailedBuildFrameId = null;
  state.detailedBuildQueue = [];
  state.detailedBuildQueueKeys.clear();
  state.detailedBuildCallbacks.clear();
}

/**
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @returns {void}
 */
export function resetDetailedLineLayerBuildState(state: LayerRuntimeState): void {
  cancelDetailedLineBuild(state);
  state.detailedLineSource?.clear?.(true);
  state.detailedLineSource = null;
  state.detailedSegmentGrid = null;
  state.detailedBuiltSegmentKeys = new Set();
}

/**
 * @param {CoreRuntime} core
 * @param {number} wayId
 * @param {number} segmentIndex
 * @param {string | null | undefined} lineType
 * @param {{ allowStyleless?: boolean }} [options]
 * @returns {Feature | null}
 */
function buildDetailedLineFeature(
  core: LayerCoreRuntime,
  wayId: number,
  segmentIndex: number,
  lineType: string | null | undefined,
  options: DetailedLineFeatureOptions = {}
): Feature | null {
  const { allowStyleless = false } = options;
  if ((lineType === null || lineType === undefined) && !allowStyleless) return null;
  const normalizedWayId = Number(wayId);
  if (!Number.isInteger(normalizedWayId)) return null;

  const mway = core.rail.waysMap.get(normalizedWayId);
  const line = mway?.ways?.[segmentIndex];
  if (!line) return null;

  const nodes = getSegmentCoordNodes(line.nodes);
  if (nodes.length <= 1) return null;

  const feature = new Feature({
    id: normalizedWayId,
    geometry: new LineString(nodes),
    type: 'DL',
  });
  if (lineType !== null && lineType !== undefined) {
    feature.set('color', lineType + '/' + line.tag);
  }
  return feature;
}

/**
 * @param {CoreRuntime} core
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @param {number} wayId
 * @returns {Feature[]}
 */
export function getDetailedLineHighlightFeatures(core: LayerCoreRuntime, CF: MapStyleFactory, wayId: number): Feature[] {
  const normalizedWayId = Number(wayId);
  if (!Number.isInteger(normalizedWayId)) return [];

  const mway = core.rail.waysMap.get(normalizedWayId);
  if (!mway) return [];

  const lineType = CF.colorScheme.getLineType(mway);
  return mway.ways
    .map((_line, segmentIndex: number) => {
      const segmentLineType = mway.segmentMaxspeeds ? CF.colorScheme.getLineType(mway, segmentIndex) : lineType;
      // 搜索和详情高亮保留被当前底图配色过滤掉的几何。
      return buildDetailedLineFeature(core, normalizedWayId, segmentIndex, segmentLineType, { allowStyleless: true });
    })
    .filter((feature): feature is Feature => Boolean(feature));
}

/**
 * @param {CoreRuntime} core
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @returns {void}
 */
function prepareDetailedLineSegmentIndex(core: LayerCoreRuntime, state: LayerRuntimeState, CF: MapStyleFactory): void {
  if (state.detailedSegmentGrid) return;

  const segmentGrid = new Map<string, DetailedSegmentRecord[]>();

  core.rail.data.ways.forEach((mway, wayId) => {
    const lineType = CF.colorScheme.getLineType(mway);
    if (lineType === null) return;

    mway.ways.forEach((line, lineSegmentIndex: number) => {
      const segmentLineType = mway.segmentMaxspeeds ? CF.colorScheme.getLineType(mway, lineSegmentIndex) : lineType;
      if (segmentLineType === null) return;
      const nodes = getSegmentCoordNodes(line.nodes);
      if (nodes.length <= 1) return;

      const extent = calculateNodeExtent(nodes);
      if (!extent) return;

      const record = {
        key: `${wayId}:${lineSegmentIndex}`,
        wayId,
        segmentIndex: lineSegmentIndex,
        lineType: segmentLineType,
        extent,
      };

      const { minCellX, maxCellX, minCellY, maxCellY } = getGridCellRange(extent, DETAILED_LINE_GRID_CELL_SIZE);
      for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
        for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
          const cellKey = `${cellX}:${cellY}`;
          if (!segmentGrid.has(cellKey)) {
            segmentGrid.set(cellKey, []);
          }
          segmentGrid.get(cellKey)?.push(record);
        }
      }
    });
  });

  state.detailedSegmentGrid = segmentGrid;
}

/**
 * @param {CoreRuntime} core
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @param {[number, number, number, number]} extent
 * @returns {Array<{ key: string, wayId: number, segmentIndex: number, lineType: string, extent: [number, number, number, number] }>}
 */
function queryDetailedLineSegments(
  core: LayerCoreRuntime,
  state: LayerRuntimeState,
  CF: MapStyleFactory,
  extent: Extent
): DetailedSegmentRecord[] {
  prepareDetailedLineSegmentIndex(core, state, CF);
  if (!state.detailedSegmentGrid) return [];

  const records: DetailedSegmentRecord[] = [];
  const visitedKeys = new Set<string>();
  const { minCellX, maxCellX, minCellY, maxCellY } = getGridCellRange(extent, DETAILED_LINE_GRID_CELL_SIZE);

  for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
    for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
      const cellRecords = state.detailedSegmentGrid.get(`${cellX}:${cellY}`);
      if (!cellRecords) continue;

      cellRecords.forEach((record: DetailedSegmentRecord) => {
        if (visitedKeys.has(record.key) || !intersectsExtent(record.extent, extent)) return;
        visitedKeys.add(record.key);
        records.push(record);
      });
    }
  }

  return records;
}

/**
 * @param {CoreRuntime} core
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @returns {void}
 */
function scheduleDetailedLineBuildQueue(core: LayerCoreRuntime, state: LayerRuntimeState, CF: MapStyleFactory): void {
  if (state.signal?.aborted || state.detailedBuildFrameId !== null) return;
  const generation = state.detailedBuildGeneration;
  const runBatch = () => {
    if (generation !== state.detailedBuildGeneration || state.signal?.aborted) return;
    state.detailedBuildFrameId = null;
    processDetailedLineBuildBatch(core, state, CF);
  };

  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    state.detailedBuildFrameId = window.requestAnimationFrame(runBatch);
    return;
  }
  state.detailedBuildFrameId = setTimeout(runBatch, 16);
}

/**
 * @param {CoreRuntime} core
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @returns {void}
 */
function processDetailedLineBuildBatch(core: LayerCoreRuntime, state: LayerRuntimeState, CF: MapStyleFactory): void {
  if (state.signal?.aborted || !state.detailedLineSource) {
    cancelDetailedLineBuild(state);
    return;
  }

  const startedAt = performance.now();
  const features: Feature[] = [];

  while (
    !state.signal?.aborted && state.detailedBuildQueue.length > 0
    && features.length < DETAILED_LINE_BATCH_MAX_FEATURES
    && performance.now() - startedAt < DETAILED_LINE_BATCH_BUDGET_MS
  ) {
    const record = state.detailedBuildQueue.shift();
    if (!record) continue;
    state.detailedBuildQueueKeys.delete(record.key);
    if (state.detailedBuiltSegmentKeys.has(record.key)) continue;

    const feature = buildDetailedLineFeature(core, record.wayId, record.segmentIndex, record.lineType);
    state.detailedBuiltSegmentKeys.add(record.key);
    if (!feature) continue;

    const color = feature.get('color');
    if (color) {
      feature.setStyle(CF.lineStyle(color));
    }
    if (!state.featureMap.DL.has(record.wayId)) {
      state.featureMap.DL.set(record.wayId, []);
    }
    state.featureMap.DL.get(record.wayId)?.push(feature);
    features.push(feature);
  }

  if (!state.signal?.aborted && features.length > 0) {
    state.detailedLineSource.addFeatures(features);
    state.detailedBuildCallbacks.forEach((callback: () => void) => callback());
  }

  if (state.detailedBuildQueue.length > 0) {
    scheduleDetailedLineBuildQueue(core, state, CF);
  }
}

/**
 * @param {CoreRuntime} core
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @param {import('../styles/styleFactory.ts').MapStyleFactory} CF
 * @param {[number, number, number, number]} extent
 * @param {{ onBatch?: () => void }} [options]
 * @returns {{ queuedCount: number, pendingCount: number }}
 */
export function ensureDetailedLineFeaturesForExtent(
  core: LayerCoreRuntime,
  state: LayerRuntimeState,
  CF: MapStyleFactory,
  extent: Extent,
  options: DetailedLineExtentOptions = {}
): { queuedCount: number; pendingCount: number } {
  if (state.signal?.aborted || !state.detailedLineSource || !isValidExtent(extent)) {
    return { queuedCount: 0, pendingCount: 0 };
  }
  if (typeof options.onBatch === 'function') {
    state.detailedBuildCallbacks.add(options.onBatch);
  }

  const queryExtent = bufferExtentByRatio(extent, DETAILED_LINE_EXTENT_BUFFER_RATIO);
  const records = queryDetailedLineSegments(core, state, CF, queryExtent);
  let queuedCount = 0;
  let pendingCount = 0;

  records.forEach((record) => {
    if (state.detailedBuiltSegmentKeys.has(record.key)) return;
    pendingCount += 1;
    if (state.detailedBuildQueueKeys.has(record.key)) return;

    state.detailedBuildQueue.push(record);
    state.detailedBuildQueueKeys.add(record.key);
    queuedCount += 1;
  });

  if (queuedCount > 0) {
    scheduleDetailedLineBuildQueue(core, state, CF);
  }

  return { queuedCount, pendingCount };
}

/**
 * @param {ReturnType<typeof createLayerRuntime>} state
 * @returns {VectorLayer}
 */
export function getDetailedLineLayer(state: LayerRuntimeState): VectorLayer {
  resetDetailedLineLayerBuildState(state);
  state.detailedLineSource = new VectorSource();

  return new VectorLayer({
    source: state.detailedLineSource,
  });
}
