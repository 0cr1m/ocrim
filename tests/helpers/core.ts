/** 测试专用已解码夹具：可注入边界情况，生产代码只通过公开的数据工厂创建实例。 */
import { createCoreRuntime } from '../../core/runtime.ts';
import { expose } from '../../core/internal/runtime.ts';
import { cloneData } from '../../core/internal/ownedData.ts';
import type { CoreRuntime, TrainsCore, ReadonlyData } from '../../core/contracts.ts';

export type FixtureInput = ReadonlyData<Parameters<typeof createCoreRuntime>[0]> & { readonly trains?: TrainsCore | null };

/** 克隆测试输入并装配正式的所有权边界；修改原夹具不会影响查询实例。 */
export function createFixtureCore(input: FixtureInput): CoreRuntime {
  const copy = cloneData(input);
  const core = createCoreRuntime(copy as Parameters<typeof createCoreRuntime>[0]);
  core.trains = copy.trains as typeof core.trains ?? null;
  return expose(core);
}
