/** 公共实例的所有权边界；内部状态与缓存只在核心模块间共享。 */
import type { CoreRuntime as InternalCore } from '../runtime.ts';
import type { CoreRuntime, RailCore, TrainsCore } from '../contracts.ts';
import type { MultiDateScheduleStore } from '../normalize/trains.ts';
import { freezeData, readonlyMap } from './ownedData.ts';

interface OwnedRuntime {
  core: InternalCore;
  trains: TrainsCore | null;
  multiDateStore: MultiDateScheduleStore | null;
  trainRevision: number;
}
const runtimes = new WeakMap<CoreRuntime, OwnedRuntime>();

/** 只接受工厂创建的实例；拒绝伪造状态容器。 */
export function owned(runtime: CoreRuntime): OwnedRuntime {
  const state = runtimes.get(runtime);
  if (!state) throw new TypeError('Use createCoreFromOsmData to create a core runtime.');
  return state;
}

/** 已拥有的时刻表转成只读快照；记录共享，索引不提供写方法。 */
export function trainsView(core: InternalCore): TrainsCore | null {
  if (!core.trains) return null;
  return Object.freeze({
    trainsMap: readonlyMap(core.trains.trainsMap),
    trainIdsByName: readonlyMap(core.trains.trainIdsByName),
    ...(core.trains.stationPinyinByName ? { stationPinyinByName: readonlyMap(core.trains.stationPinyinByName) } : {}),
    ...(core.trains.activeDate ? { activeDate: core.trains.activeDate } : {}),
    ...(core.trains.availableDates ? { availableDates: freezeData([...core.trains.availableDates]) } : {}),
    ...(core.trains.trainVariantsByCanonicalId
      ? { trainVariantsByCanonicalId: readonlyMap(core.trains.trainVariantsByCanonicalId) }
      : {}),
  });
}

/** 发布铁路与当前时刻表的只读视图；路由图和缓存不属于公共状态。 */
export function expose(core: InternalCore): CoreRuntime {
  const rail: RailCore = Object.freeze({
    data: freezeData(core.rail.data),
    nodesArray: freezeData(core.rail.nodesArray),
    waysMap: readonlyMap(core.rail.waysMap),
    stationsById: readonlyMap(core.rail.stationsById),
    stationNodes: readonlyMap(core.rail.stationNodes),
    nonPassengerRailwayPoints: freezeData(core.rail.nonPassengerRailwayPoints),
  });
  const state: OwnedRuntime = { core, trains: trainsView(core), multiDateStore: null, trainRevision: 0 };
  const runtime: CoreRuntime = Object.freeze({ rail, get trains() { return state.trains; } });
  runtimes.set(runtime, state);
  return runtime;
}
