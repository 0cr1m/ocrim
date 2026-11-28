import { createDefaultColorScheme } from './default.ts';
import { createDirectColorScheme } from './direct.ts';
import { createLineColorScheme } from './line.ts';
import { createMaxSpeedColorScheme } from './maxspeed.ts';
import {
  applyTrainServiceScope,
  createTrainCountColorScheme,
  createLocalTrainCountColorScheme,
  createHighSpeedTrainCountColorScheme,
} from './traincount.ts';
import type { ColorScheme } from './base.ts';
import type { TrainServiceScope } from './traincount.ts';
import type { MWay } from '../../../core/index.ts';

const SERVICE_TRACK_LINE_TYPE = 'service_track';
const SERVICE_YARD_SPUR_LINE_TYPE = 'service_yard_spur';
const SERVICE_TRACK_COLOR = '#424242';
const SERVICE_YARD_SPUR_COLOR = '#c0c0c0';
const SERVICE_TRACK_TYPES = new Set(['siding', 'crossover']);
const SERVICE_YARD_SPUR_TYPES = new Set(['yard', 'spur']);

/**
 * 功能：读取需要在所有配色方案中使用固定中性灰的铁路服务类型。
 * 副作用：无。
 */
function getServiceLineType(way: MWay | undefined): string | null {
  const service = String(way?.tags?.service || '').trim().toLowerCase();
  if (SERVICE_TRACK_TYPES.has(service)) return SERVICE_TRACK_LINE_TYPE;
  if (SERVICE_YARD_SPUR_TYPES.has(service)) return SERVICE_YARD_SPUR_LINE_TYPE;
  return null;
}

/**
 * 功能：为配色方案统一覆盖侧线、车场线、渡线和专用线颜色。
 * 说明：先保留列车范围过滤结果；被当前范围隐藏的线路不会因服务类型重新显示。
 * 副作用：会扩展并覆写传入方案实例的颜色表、层级表、图例和 `getLineType` 方法。
 */
function applyRailwayServiceColors(scheme: ColorScheme): ColorScheme {
  const baseGetLineType = scheme.getLineType;
  scheme.colorMap[SERVICE_TRACK_LINE_TYPE] = SERVICE_TRACK_COLOR;
  scheme.colorMap[SERVICE_YARD_SPUR_LINE_TYPE] = SERVICE_YARD_SPUR_COLOR;
  scheme.zIndexMap[SERVICE_TRACK_LINE_TYPE] = 1;
  scheme.zIndexMap[SERVICE_YARD_SPUR_LINE_TYPE] = 1;
  scheme.legendMap[SERVICE_TRACK_LINE_TYPE] = '侧线/渡线';
  scheme.legendMap[SERVICE_YARD_SPUR_LINE_TYPE] = '车场线/专用线';
  scheme.getLineType = function (
    this: ColorScheme,
    way: MWay | undefined,
    segmentIndex?: number,
  ): string | null {
    const baseLineType = baseGetLineType.call(this, way, segmentIndex);
    if (baseLineType === null) return null;
    return getServiceLineType(way) || baseLineType;
  };
  return scheme;
}

/**
 * 功能：按配置名称创建独立颜色方案实例。
 * 副作用：无。
 * @param {string} [schemeName='default']
 * @returns {import('./base.ts').ColorScheme}
 */
export function createColorScheme(schemeName = 'default'): ColorScheme {
  const normalizedSchemeName = schemeName === 'traincount_slow'
    ? 'traincount_local'
    : schemeName;
  let scope: TrainServiceScope = 'all';
  let baseSchemeName = normalizedSchemeName;
  if (normalizedSchemeName.endsWith('_highspeed')) {
    scope = 'highspeed';
    baseSchemeName = normalizedSchemeName.slice(0, -'_highspeed'.length);
  } else if (normalizedSchemeName.endsWith('_local')) {
    scope = 'local';
    baseSchemeName = normalizedSchemeName.slice(0, -'_local'.length);
  }

  if (baseSchemeName === 'traincount') {
    let trainCountScheme: ColorScheme;
    if (scope === 'highspeed') trainCountScheme = createHighSpeedTrainCountColorScheme();
    else if (scope === 'local') trainCountScheme = createLocalTrainCountColorScheme();
    else trainCountScheme = createTrainCountColorScheme();
    return applyRailwayServiceColors(trainCountScheme);
  }

  let scheme: ColorScheme;
  if (baseSchemeName === 'direct') scheme = createDirectColorScheme();
  else if (baseSchemeName === 'line') scheme = createLineColorScheme();
  else if (baseSchemeName === 'maxspeed') scheme = createMaxSpeedColorScheme();
  else scheme = createDefaultColorScheme();
  return applyRailwayServiceColors(applyTrainServiceScope(scheme, scope));
}
