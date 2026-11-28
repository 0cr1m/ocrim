import { ColorScheme, getWayMaxSpeed } from './base.ts';

import { isUnnamedRailway } from '../../../core/rules.ts';

import type { MWay } from '../../../core/index.ts';

const MAX_SPEED_SCHEME_TOP_SPEED = 340;
const MAX_SPEED_SCHEME_FIRST_BUCKET_UPPER_BOUND = 60;
const MAX_SPEED_SCHEME_REGULAR_BUCKET_START = 60;
const MAX_SPEED_SCHEME_REGULAR_BUCKET_STEP = 20;
const MAX_SPEED_SCHEME_PREFIX = 'max_speed_level_';
const MAX_SPEED_SCHEME_UNKNOWN_COLOR = '#878787';
const MAX_SPEED_SCHEME_BUCKET_COLORS = Object.freeze([
  '#5a46d6',
  '#1565c0',
  '#42a5f5',
  '#26c6da',
  '#81d4fa',
  '#9ccc65',
  '#8bc34a',
  '#c0ca33',
  '#fdd835',
  '#ffb74d',
  '#ffa726',
  '#fb8c00',
  '#f57c00',
  '#f44336',
  '#e53935',
  '#c2185b',
]);
const MAX_SPEED_SCHEME_LEVELS = MAX_SPEED_SCHEME_BUCKET_COLORS.length + 1;

/**
 * 功能：为最高速度配色方案拼出完整色板。
 * 副作用：无。
 * @returns {string[]}
 */
function createMaxSpeedColors(): string[] {
  return [MAX_SPEED_SCHEME_UNKNOWN_COLOR, ...MAX_SPEED_SCHEME_BUCKET_COLORS];
}

/**
 * 功能：把线路 `maxspeed` 解析成正整数 km/h，无法解析时返回 `null`。
 * 副作用：无。
 * @param {unknown} maxspeed
 * @returns {number | null}
 */
function normalizeMaxSpeedValue(maxspeed: unknown): number | null {
  const value = String(maxspeed || '').trim();
  if (!/^\d+$/.test(value)) return null;

  const speed = parseInt(value, 10);
  if (!Number.isFinite(speed) || speed <= 0) return null;
  return speed;
}

/**
 * 功能：把最高速度映射到显示分档。
 * 说明：
 * - 第一档为 `<60km/h`；
 * - 之后按 `60-79`、`80-99` 这类 `xx0-xx9` 规则分档；
 * - `340km/h` 及以上归入最高档。
 * 副作用：无。
 * @param {number | null} speed
 * @returns {number}
 */
function buildMaxSpeedLevel(speed: number | null): number {
  if (speed === null || !Number.isFinite(speed) || speed <= 0) return 0;
  if (speed < MAX_SPEED_SCHEME_FIRST_BUCKET_UPPER_BOUND) return 1;
  if (speed >= MAX_SPEED_SCHEME_TOP_SPEED) return MAX_SPEED_SCHEME_LEVELS - 1;
  return Math.floor((speed - MAX_SPEED_SCHEME_REGULAR_BUCKET_START) / MAX_SPEED_SCHEME_REGULAR_BUCKET_STEP) + 2;
}

/**
 * 功能：把最高速度分档转换成稳定的线型 key。
 * 副作用：无。
 * @param {number | null} speed
 * @returns {string}
 */
function buildMaxSpeedLineType(speed: number | null): string {
  return MAX_SPEED_SCHEME_PREFIX + buildMaxSpeedLevel(speed);
}

/**
 * 功能：构建最高速度配色表。
 * 副作用：无。
 * @param {string[]} colors
 * @returns {Record<string, string>}
 */
function createMaxSpeedColorMap(colors: string[]): Record<string, string> {
  const fallbackColor = colors[0] || '#aaa';
  const colorMap: Record<string, string> = {
    unnamed: fallbackColor,
  };
  for (let level = 0; level < MAX_SPEED_SCHEME_LEVELS; level += 1) {
    colorMap[MAX_SPEED_SCHEME_PREFIX + level] = colors[level] || fallbackColor;
  }
  return colorMap;
}

/**
 * 功能：构建最高速度层级表，便于更高限速线路拥有更高绘制层级。
 * 副作用：无。
 * @returns {Record<string, number>}
 */
function createMaxSpeedZIndexMap(): Record<string, number> {
  const zIndexMap: Record<string, number> = {
    unnamed: 1,
  };
  for (let level = 0; level < MAX_SPEED_SCHEME_LEVELS; level += 1) {
    zIndexMap[MAX_SPEED_SCHEME_PREFIX + level] = level + 1;
  }
  return zIndexMap;
}

/**
 * 功能：构建最高速度配色方案的图例描述表。
 * 副作用：无。
 * @returns {Record<string, string>}
 */
function createMaxSpeedLegendMap(): Record<string, string> {
  const legendMap = {
    [MAX_SPEED_SCHEME_PREFIX + '0']: '未标注速度',
    [MAX_SPEED_SCHEME_PREFIX + '1']: `<${MAX_SPEED_SCHEME_FIRST_BUCKET_UPPER_BOUND}km/h`,
  };
  const topLevel = MAX_SPEED_SCHEME_LEVELS - 1;
  for (let level = 2; level < MAX_SPEED_SCHEME_LEVELS; level += 1) {
    if (level === topLevel) {
      legendMap[MAX_SPEED_SCHEME_PREFIX + level] = `${MAX_SPEED_SCHEME_TOP_SPEED}km/h 及以上`;
      continue;
    }
    const min = MAX_SPEED_SCHEME_REGULAR_BUCKET_START + (level - 2) * MAX_SPEED_SCHEME_REGULAR_BUCKET_STEP;
    const max = min + MAX_SPEED_SCHEME_REGULAR_BUCKET_STEP - 1;
    legendMap[MAX_SPEED_SCHEME_PREFIX + level] = `${min}-${max}km/h`;
  }
  return legendMap;
}

/**
 * 功能：创建基于线路最高速度的分段配色方案。
 * 说明：
 * - 主线和支线按 `maxspeed` 做分段配色；
 * - 第一档显示 `<60km/h`；
 * - 后续档位统一对齐为 `xx0-xx9`；
 * - `340km/h` 及以上归入最高档红色；
 * - 未标注或无法解析的速度统一显示为灰色。
 * 副作用：无。
 * @returns {ColorScheme}
 */
export function createMaxSpeedColorScheme(): ColorScheme {
  const colors = createMaxSpeedColors();
  return new ColorScheme({
    colorMap: createMaxSpeedColorMap(colors),
    zIndexMap: createMaxSpeedZIndexMap(),
    legendMap: createMaxSpeedLegendMap(),
    stationDisplayField: 'display_all',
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
      if (isUnnamedRailway(tags) || (tags.usage !== 'main' && tags.usage !== 'branch')) {
        return 'unnamed';
      }
      return buildMaxSpeedLineType(normalizeMaxSpeedValue(getWayMaxSpeed(way, segmentIndex)));
    },
  });
}
