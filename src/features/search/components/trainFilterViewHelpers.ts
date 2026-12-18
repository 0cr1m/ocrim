import type { TrainFilterMap } from '../../../../core/index.ts';
import { getTrainServiceOptionLabel } from '../../../presentation/trainService.ts';

/**
 * 功能：读取列车类型筛选按钮是否激活。
 * 副作用：无。
 */
export const isTrainFilterActive = (filterMap: TrainFilterMap, key: string): boolean =>
  filterMap[key]?.active === true;

/**
 * 功能：读取列车类型筛选按钮的展示文本，支持按当前日期区分“动车 / 高速”。
 * 副作用：无。
 */
export const getTrainFilterLabel = (
  filterMap: TrainFilterMap,
  key: string,
  activeDate?: string | null,
): string => getTrainServiceOptionLabel(key, activeDate, filterMap);
