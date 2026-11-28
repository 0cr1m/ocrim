import { ColorScheme, getWayMaxSpeed } from './base.ts';

import { isUnnamedRailway } from '../../../core/rules.ts';

import type { MWay } from '../../../core/index.ts';

/**
 * 功能：创建默认配色方案实例。
 * 副作用：无。
 * @returns {ColorScheme}
 */
export function createDefaultColorScheme(): ColorScheme {
  return new ColorScheme({
    colorMap: {
      highspeed: '#d81f5d',
      quasihighspeed: '#ffab4a',
      normal: '#4edbb1',
      nonelectrified: '#59a9cf',
      unnamed: '#bdbdbd',
    },
    zIndexMap: {
      highspeed: 5,
      quasihighspeed: 4,
      normal: 3,
      nonelectrified: 2,
      unnamed: 1,
    },
    legendMap: {
      highspeed: '300km/h 以上',
      quasihighspeed: '200-299km/h',
      normal: '200km/h 以下',
      nonelectrified: '非电化铁路',
      unnamed: '支线/未知',
    },
    /**
     * 函数：getLineType
     * 输入：
     * - way: import('../../../core/index.ts').MWay | undefined
     * - segmentIndex: 可选的几何片段索引
     * 输出：
     * - 返回值: string
     */
    getLineType: (way: MWay | undefined, segmentIndex?: number): string => {
      const tags = way?.tags || {};
      if (!isUnnamedRailway(tags) && (tags.usage === 'main' || tags.usage === 'branch')) {
        if (tags.electrified === 0 || tags.electrified === 'no') return 'nonelectrified';

        const s = getWayMaxSpeed(way, segmentIndex);
        if (!s || !/^\d+$/.test(String(s))) return 'normal';
        const speed = parseInt(String(s), 10);
        if (speed >= 300) return 'highspeed';
        if (speed >= 200) return 'quasihighspeed';
        return 'normal';
      }
      return 'unnamed';
    },
  });
}
