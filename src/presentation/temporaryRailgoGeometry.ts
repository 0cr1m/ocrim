/** TEMP_RAILGO_GEOMETRY：临时参考路径的展示适配；删除本文件及同名接入可整体移除。 */
import type { Coord2D, MWay, TrainRecord } from '../../core/index.ts';
import type { RoutePathSelection } from './routeTypes.ts';
import { collectTemporaryOsmLines, compareTemporaryPolylines, type TemporaryRailgoComparison } from './temporaryRailgoComparison.ts';

/** 几何已经在预处理转换为 EPSG:3857；旧发布数据缺少字段时保持既有显示。 */
export function withTemporaryRailgoSelection(selection: RoutePathSelection, train: TrainRecord, ways: ReadonlyMap<number, MWay>): RoutePathSelection {
  // 扩展字段刻意不进入正式 Core 类型；在此唯一边界读取并校验。
  const geometry: unknown = Reflect.get(train, '__temporaryRailgoGeometry');
  if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) return selection;
  const value = geometry as Record<string, unknown>;
  if (value.projection !== 'EPSG:3857' || !Array.isArray(value.coordinates) || value.coordinates.length < 2) return selection;
  const coordinates: Coord2D[] = [];
  if (value.coordinateEncoding === 'flat-xy-v1') {
    // Worker 仅在内存中平铺坐标；高亮当前车次时才恢复点数组。
    if (value.coordinates.length < 4 || value.coordinates.length % 2 !== 0) return selection;
    for (let index = 0; index < value.coordinates.length; index += 2) {
      const x: unknown = value.coordinates[index], y: unknown = value.coordinates[index + 1];
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || Math.abs(x) > 20037509 || Math.abs(y) > 20037509) return selection;
      coordinates.push([x, y]);
    }
  } else {
    if (value.coordinateEncoding !== undefined) return selection;
    for (const point of value.coordinates) {
      if (!Array.isArray(point) || point.length !== 2 || typeof point[0] !== 'number' || typeof point[1] !== 'number'
        || !Number.isFinite(point[0]) || !Number.isFinite(point[1])
        || Math.abs(point[0]) > 20037509 || Math.abs(point[1]) > 20037509) return selection;
      coordinates.push([point[0], point[1]]);
    }
  }
  let comparison: TemporaryRailgoComparison | null = null;
  if (train.route) {
    try { comparison = compareTemporaryPolylines(collectTemporaryOsmLines(train.route.paths, ways), coordinates); }
    catch { /* 临时参考数据异常不阻止正常 OSM 车次详情。 */ }
  }
  return { ...selection, temporaryRailgoLines: [coordinates], ...(comparison ? { temporaryRailgoComparison: comparison } : {}) };
}
