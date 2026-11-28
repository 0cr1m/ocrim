import type { TrainFilterMap } from '../../../core/index.ts';

import { createTrainServiceFilterPreset } from '../../presentation/trainService.ts';

/**
 * 列车筛选预设工厂
 * 说明：
 * - 返回新的对象实例，避免不同场景共享引用。
 */

/**
 * 功能：创建基础列车类型筛选（不含网络大类）。
 * 副作用：无。
 */
export function createBaseTrainTypeFilterPreset(): TrainFilterMap {
  return createTrainServiceFilterPreset(false);
}

/**
 * 功能：创建包含网络大类的列车筛选（用于随机车次与换乘计算）。
 * 副作用：无。
 */
export function createNetworkTrainTypeFilterPreset(): TrainFilterMap {
  return createTrainServiceFilterPreset(true);
}
