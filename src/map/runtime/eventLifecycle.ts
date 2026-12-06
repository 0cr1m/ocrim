import { classifyMapFeatureAction } from '../viewModels.ts';
import { findClosestSimplifiedWay } from '../layers/simplifiedLineLayer.ts';
import type { LayerCoreRuntime, SimplifiedWayReference } from '../layers/layerTypes.ts';
import type { MapFeatureAction } from '../ports.ts';
import { unByKey } from 'ol/Observable.js';
import { debugLog } from '../../shared/logger.ts';
import type { Coord2D } from '../../../core/index.ts';
import type OLMap from 'ol/Map.js';
import type MapBrowserEvent from 'ol/MapBrowserEvent.js';
import type { FeatureLike } from 'ol/Feature.js';
import type { EventsKey } from 'ol/events.js';

const DOUBLE_CLICK_INTERVAL_MS = 250;

type ServiceSlot<T> = { get: () => T | null };

interface MapEventRuntime {
  olmap: OLMap;
  core: { rail: Pick<LayerCoreRuntime['rail'], 'waysMap'> } | null;
  refresh: () => void;
  refreshTextLabels?: () => void;
  softenHighlight: () => boolean;
  clearContextHighlight: () => boolean;
}

interface MapEventLifecycleParams {
  mapService: ServiceSlot<MapEventRuntime>;
  /** 返回 true 表示同步动作已经刷新地图；其他点击由事件层刷新柔化后的状态。 */
  handleMapAction: (action: MapFeatureAction, coordinate?: Coord2D | null) => boolean;
}

function toCoord2D(coordinate: number[]): Coord2D | null {
  const x = coordinate[0];
  const y = coordinate[1];
  if (
    coordinate.length < 2
    || !Number.isFinite(x)
    || !Number.isFinite(y)
  ) {
    return null;
  }
  return [x!, y!];
}

/**
 * 功能：创建地图交互事件的注册与注销器。
 * 副作用：维护 OpenLayers 事件订阅句柄列表。
 */
export function createMapEventLifecycle(params: MapEventLifecycleParams) {
  const { mapService, handleMapAction } = params;
  let mapEventKeys: EventsKey[] = [];
  let lastClickTimestamp = Number.NEGATIVE_INFINITY;

  /**
   * 功能：注册地图交互事件（单击、双击、移动结束）。
   * 副作用：为 OpenLayers 实例挂载事件监听。
   * @returns {void}
   */
  const registerMapEvents = () => {
    const mapRuntime = mapService.get();
    if (!mapRuntime?.olmap) return;

    if (mapEventKeys.length > 0) {
      unByKey(mapEventKeys);
      mapEventKeys = [];
    }
    lastClickTimestamp = Number.NEGATIVE_INFINITY;

    const moveendKey = mapRuntime.olmap.on('moveend', () => {
      mapRuntime.refresh();
      mapRuntime.refreshTextLabels?.();
    });
    const clickKey = mapRuntime.olmap.on('click', (evt: MapBrowserEvent) => {
      const eventTimestamp = evt.originalEvent?.timeStamp;
      const clickTimestamp = Number.isFinite(eventTimestamp) ? eventTimestamp : Date.now();
      const clickInterval = clickTimestamp - lastClickTimestamp;
      if (clickInterval >= 0 && clickInterval <= DOUBLE_CLICK_INTERVAL_MS) {
        lastClickTimestamp = Number.NEGATIVE_INFINITY;
        debugLog('onclick: skip repeated double-click event');
        return;
      }
      lastClickTimestamp = clickTimestamp;

      debugLog('onclick', evt.coordinate);
      const feature = mapRuntime.olmap.forEachFeatureAtPixel(
        evt.pixel,
        // 车站与站房轮廓仅作背景，跳过后继续检测下方的点位和线路。
        (item: FeatureLike) => item.get('outlineSource') ? undefined : item,
        {
          hitTolerance: 5,
          layerFilter: (layer) => layer.get('interactive') !== false,
        }
      );

      const coordinate = toCoord2D(evt.coordinate);
      const featureType = feature?.get('type');
      let featureId: unknown = feature?.get('id');
      if (featureType === 'SL') {
        const wayReferences = feature?.get('wayReferences') as SimplifiedWayReference[][] | undefined;
        const waysMap = mapRuntime.core?.rail.waysMap;
        featureId = wayReferences && waysMap && coordinate
          ? findClosestSimplifiedWay(wayReferences, waysMap, coordinate)
          : undefined;
      }
      const action = classifyMapFeatureAction(featureType, featureId);

      mapRuntime.softenHighlight();
      if (!handleMapAction(action, coordinate)) {
        mapRuntime.refresh();
      }
    });
    const doubleClickKey = mapRuntime.olmap.on('dblclick', () => {
      lastClickTimestamp = Number.NEGATIVE_INFINITY;
      if (!mapRuntime.clearContextHighlight()) return;
      debugLog('ondblclick: clear context highlight');
      mapRuntime.refresh();
      return false;
    });
    mapEventKeys.push(moveendKey, clickKey, doubleClickKey);
  };

  /**
   * 功能：注销地图交互事件监听。
   * 副作用：移除 OpenLayers 事件回调。
   * @returns {void}
   */
  const unregisterMapEvents = () => {
    if (mapEventKeys.length === 0) return;
    unByKey(mapEventKeys);
    mapEventKeys = [];
  };

  return {
    registerMapEvents,
    unregisterMapEvents,
  };
}
