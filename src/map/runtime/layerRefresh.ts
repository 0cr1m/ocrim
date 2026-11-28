import { ensureDetailedLineFeaturesForExtent } from '../layers/layerRuntime.ts';
import { drawArrowOverlay } from './arrowOverlay.ts';
import type { ArrowOverlayRuntime } from './arrowOverlay.ts';
import type OLMap from 'ol/Map.js';
import type { Extent as OpenLayersExtent } from 'ol/extent.js';
import type { MapStyleFactory } from '../styles/styleFactory.ts';
import type { LayerCoreRuntime, LayerExtent, LayerRuntimeState } from '../layers/layerTypes.ts';

interface DetailedLineRefreshRuntime {
  core?: LayerCoreRuntime | null;
  layerState?: LayerRuntimeState | null;
  CF: MapStyleFactory;
  olmap: OLMap;
  handleDetailedLineBatch: () => void;
}

interface RefreshableLayer {
  setOpacity: (opacity: number) => void;
  setVisible: (visible: boolean) => void;
}

interface MapLayerRefreshRuntime extends DetailedLineRefreshRuntime, ArrowOverlayRuntime {
  isRebuildingStyleLayers: boolean;
  compressed_Linelayers: RefreshableLayer[] | null;
  Pointlayers: RefreshableLayer[] | null;
  nonPassengerRailwayPointLayer: RefreshableLayer | null;
  highlight: boolean;
}

function toLayerExtent(extent: OpenLayersExtent): LayerExtent | null {
  if (extent.length < 4) return null;
  const minX = extent[0];
  const minY = extent[1];
  const maxX = extent[2];
  const maxY = extent[3];
  if (minX === undefined || minY === undefined || maxX === undefined || maxY === undefined) return null;
  if (
    !Number.isFinite(minX)
    || !Number.isFinite(minY)
    || !Number.isFinite(maxX)
    || !Number.isFinite(maxY)
    || minX > maxX
    || minY > maxY
  ) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}

/**
 * 功能：请求构建当前视口附近的详细线路 feature。
 * 副作用：向详细线路构建队列追加任务。
 * @param {{
 *   core?: import('../layers/layerRuntime.ts').LayerCoreRuntime | null,
 *   layerState?: import('../layers/layerRuntime.ts').LayerRuntimeState | null,
 *   CF: import('../styles/styleFactory.ts').MapStyleFactory,
 *   olmap: import('ol/Map').default,
 *   handleDetailedLineBatch: () => void,
 * }} mapRuntime
 * @returns {{ queuedCount: number, pendingCount: number }}
 */
export function requestDetailedLineFeaturesForCurrentExtent(
  mapRuntime: DetailedLineRefreshRuntime
): { queuedCount: number; pendingCount: number } {
  if (!mapRuntime.core || !mapRuntime.layerState) {
    return { queuedCount: 0, pendingCount: 0 };
  }

  const size = mapRuntime.olmap.getSize();
  const width = size?.[0];
  const height = size?.[1];
  if (!Array.isArray(size) || width === undefined || height === undefined || width <= 0 || height <= 0) {
    return { queuedCount: 0, pendingCount: 0 };
  }

  const extent = toLayerExtent(mapRuntime.olmap.getView().calculateExtent(size));
  if (!extent) {
    return { queuedCount: 0, pendingCount: 0 };
  }
  return ensureDetailedLineFeaturesForExtent(
    mapRuntime.core,
    mapRuntime.layerState,
    mapRuntime.CF,
    extent,
    {
      onBatch: mapRuntime.handleDetailedLineBatch,
    },
  );
}

/**
 * 功能：按当前缩放与高亮状态刷新图层显隐、透明度和箭头覆盖。
 * 副作用：直接修改图层可见性与样式状态。
 * @param {{
 *   isRebuildingStyleLayers: boolean,
 *   compressed_Linelayers: import('ol/layer/Vector').default[] | null,
 *   Pointlayers: import('ol/layer/Vector').default[] | null,
 *   nonPassengerRailwayPointLayer: import('ol/layer/Vector').default | null,
 *   highlight: boolean,
 *   CF: import('../styles/styleFactory.ts').MapStyleFactory,
 *   olmap: import('ol/Map').default,
 * } & DetailedLineRefreshRuntime} mapRuntime
 * @returns {void}
 */
export function refreshMapLayers(mapRuntime: MapLayerRefreshRuntime): void {
  if (mapRuntime.isRebuildingStyleLayers) return;
  if (!Array.isArray(mapRuntime.compressed_Linelayers) || mapRuntime.compressed_Linelayers.length < 2) return;
  if (!Array.isArray(mapRuntime.Pointlayers) || mapRuntime.Pointlayers.length === 0) return;

  const detailedLayer = mapRuntime.compressed_Linelayers[0];
  const simplifiedLayer = mapRuntime.compressed_Linelayers[1];
  if (!simplifiedLayer) return;

  const zoomLevel = mapRuntime.olmap.getView().getZoom() ?? 0;

  if (mapRuntime.highlight) {
    detailedLayer?.setOpacity(0.35);
    simplifiedLayer.setOpacity(0.35);
    mapRuntime.Pointlayers?.forEach((vectorLayer) => vectorLayer.setVisible(false));
    mapRuntime.nonPassengerRailwayPointLayer?.setVisible(false);
  } else {
    detailedLayer?.setOpacity(1.0);
    simplifiedLayer.setOpacity(1.0);

    mapRuntime.CF.layerZoomLevels.forEach(({ layerIndex, minZoom }: { layerIndex: number; minZoom: number }) => {
      if (zoomLevel < minZoom) {
        mapRuntime.Pointlayers?.[layerIndex]?.setVisible(false);
      } else {
        mapRuntime.Pointlayers?.[layerIndex]?.setVisible(true);
      }
    });

    const detailPointLayerMinZoom = mapRuntime.CF.layerZoomLevels.find(
      ({ layerIndex }: { layerIndex: number }) => layerIndex === 0,
    )?.minZoom ?? Number.POSITIVE_INFINITY;
    mapRuntime.nonPassengerRailwayPointLayer?.setVisible(
      zoomLevel >= detailPointLayerMinZoom
      && mapRuntime.CF.config.showNonPassengerRailwayPoints !== false,
    );
  }

  if (zoomLevel < mapRuntime.CF.config.simplifiedLayerEnableZoomLevel) {
    detailedLayer?.setVisible(false);
    simplifiedLayer.setVisible(true);
  } else {
    const detailedBuildStatus = requestDetailedLineFeaturesForCurrentExtent(mapRuntime);
    detailedLayer?.setVisible(true);
    simplifiedLayer.setVisible(detailedBuildStatus.pendingCount > 0);
  }

  drawArrowOverlay(mapRuntime);
}
