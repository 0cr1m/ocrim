import { getWayOnewayAngle } from '../../presentation/railway.ts';
import { ColorScheme } from './base.ts';
import type { MWay } from '../../../core/index.ts';

/**
 * 功能：创建方向配色方案实例。
 * 副作用：无。
 * @returns {ColorScheme}
 */
export function createDirectColorScheme(): ColorScheme {
  return new ColorScheme({
    includeDeletedWaysInSimplifiedLayer: true,
    colorMap: {
      direct_purple: '#ff8c00',
      direct_red: 'red',
      direct_blue: 'blue',
      direct_brown: 'lightgreen',
      direct_gray: 'gray',
    },
    zIndexMap: {
      direct_purple: 5,
      direct_red: 4,
      direct_blue: 3,
      direct_brown: 2,
      direct_gray: 1,
    },
    legendMap: {
      direct_purple: '无法双向到达',
      direct_red: '双线铁路',
      direct_blue: '双线铁路（另一方向）',
      direct_brown: '单线铁路',
      direct_gray: '未知',
    },
    /**
     * 函数：getLineType
     * 输入：
     * - way: import('../../../core/index.ts').MWay | undefined
     * 输出：
     * - 返回值: string
     */
    getLineType: (way: MWay | undefined): string => {
      if (way?.del) return 'direct_purple';
      if (way?.oneway === 2) return 'direct_brown';
      const angle = getWayOnewayAngle(way);
      if (angle === null) return 'direct_gray';
      if (angle < 180) return 'direct_red';
      return 'direct_blue';
    },
  });
}
