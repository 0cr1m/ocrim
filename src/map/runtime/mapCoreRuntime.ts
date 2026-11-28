import { createBrowserGeolocationAdapter } from '../../platform/browser/geolocation.ts';
import { computeMapViewportSize } from '../viewModels.ts';
import { OLMap } from '../OpenLayersMap.ts';
import { MapStyleFactory } from '../styles/styleFactory.ts';
import { LocationController } from '../controllers/locationController.ts';
import { TrainLayerController } from '../controllers/trainLayerController.ts';
import type { Ref } from 'vue';
import type { PlaybackEnvironment } from '../../platform/playbackEnvironment.ts';
import type { RuntimeConfig } from '../config/runtimeConfig.ts';

type RuntimeSlot<T> = {
  get?: () => T | null;
  set: (value: T) => T;
};

interface MapCoreRuntimeParams {
  playbackEnvironment?: Pick<PlaybackEnvironment, 'clock' | 'visibility'>;
  configService: RuntimeSlot<MapStyleFactory> & { get: () => MapStyleFactory | null };
  mapService: RuntimeSlot<OLMap>;
  trainLayerService: RuntimeSlot<TrainLayerController>;
  locationService: RuntimeSlot<LocationController>;
  jsonConfig: Ref<RuntimeConfig>;
  isMobile: Ref<boolean>;
}

interface MapCoreRuntimeApi {
  initializeMapCore: () => void;
}

/**
 * 功能：创建地图内核与浏览器平台控制器。
 * 副作用：
 * - 写入 config/map/trainLayer/location service；
 * - 读取窗口尺寸并设置地图视口；
 */
export function createMapCoreRuntime(params: MapCoreRuntimeParams): MapCoreRuntimeApi {
  const {
    configService,
    mapService,
    trainLayerService,
    locationService,
    jsonConfig,
    isMobile,
  } = params;

  /**
   * 功能：校验地图启动阶段依赖的配置响应式引用是否齐全。
   * 副作用：缺失时抛出明确错误，阻止后续写入 `undefined.value`。
   * @returns {void}
   */
  const ensureConfigRefs = () => {
    if (!jsonConfig || typeof jsonConfig !== 'object' || !('value' in jsonConfig)) {
      throw new Error('mapCoreRuntime 缺少 jsonConfig 响应式引用');
    }
  };

  /**
   * 功能：初始化配置、控制器和 OpenLayers 地图实例。
   * 副作用：写入 config/map/trainLayer/location services 并创建地图。
   * @returns {void}
   */
  const initializeMapCore = () => {
    ensureConfigRefs();
    const config = configService.set(new MapStyleFactory(jsonConfig.value));

    const trainController = trainLayerService.set(new TrainLayerController({
      CF: config,
      ...(params.playbackEnvironment ? {
        clock: params.playbackEnvironment.clock,
        isPageHidden: params.playbackEnvironment.visibility.isHidden,
      } : {}),
    }));
    const locationController = locationService.set(new LocationController({
      CF: config,
      geolocationAdapter: createBrowserGeolocationAdapter(),
    }));
    const viewport = computeMapViewportSize(isMobile.value, window.innerWidth, window.innerHeight);
    mapService.set(new OLMap(config, {
      viewportSize: [viewport.width, viewport.height],
      trainController,
      locationController,
    }));
  };

  return {
    initializeMapCore,
  };
}
