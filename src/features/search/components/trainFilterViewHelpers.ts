import type { TrainFilterMap } from '../../../../core/index.ts';

/**
 * 功能：读取列车类型筛选按钮是否激活。
 * 副作用：无。
 */
export const isTrainFilterActive = (filterMap: TrainFilterMap, key: string): boolean =>
  filterMap[key]?.active === true;

/**
 * 功能：读取列车类型筛选按钮的展示文本。
 * 副作用：无。
 */
export const getTrainFilterLabel = (filterMap: TrainFilterMap, key: string): string =>
  filterMap[key]?.label || key;
