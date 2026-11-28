import type { CoreRuntime } from '../../../core/index.ts';
import type { MapStyleFactory } from '../../map/styles/styleFactory.ts';
import type { DataSource } from '../../data/contracts.ts';
import type { createLayerRuntime } from '../../map/layers/layerRuntime.ts';
import type { LocationController } from '../../map/controllers/locationController.ts';
import type { TrainLayerController } from '../../map/controllers/trainLayerController.ts';
import type { OLMap } from '../../map/OpenLayersMap.ts';

export interface ServiceSlot<T> {
  get: () => T | null;
  set: (value: T) => T;
  clear: () => void;
}

function createServiceSlot<T>(): Readonly<ServiceSlot<T>> {
  let current: T | null = null;

  return Object.freeze({
    get: () => current,
    set: (value: T) => {
      current = value;
      return value;
    },
    clear: () => {
      current = null;
    },
  });
}

export interface AppServices {
  config: Readonly<ServiceSlot<MapStyleFactory>>;
  dataLoader: Readonly<ServiceSlot<DataSource>>;
  core: Readonly<ServiceSlot<CoreRuntime>>;
  layerState: Readonly<ServiceSlot<ReturnType<typeof createLayerRuntime>>>;
  map: Readonly<ServiceSlot<OLMap>>;
  trainLayer: Readonly<ServiceSlot<TrainLayerController>>;
  location: Readonly<ServiceSlot<LocationController>>;
}

/**
 * 功能：创建应用运行时的显式 service 接口集合。
 * 说明：各模块只接收自己需要的 service slot，避免共享可随意写入的 runtime 对象。
 * 副作用：无。
 */
export function createAppServices(): Readonly<AppServices> {
  return Object.freeze({
    config: createServiceSlot<MapStyleFactory>(),
    dataLoader: createServiceSlot<DataSource>(),
    core: createServiceSlot<CoreRuntime>(),
    layerState: createServiceSlot<ReturnType<typeof createLayerRuntime>>(),
    map: createServiceSlot<OLMap>(),
    trainLayer: createServiceSlot<TrainLayerController>(),
    location: createServiceSlot<LocationController>(),
  });
}
