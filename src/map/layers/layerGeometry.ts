/* 图层几何校验与车站轮廓转换，不持有运行时状态。 */
import Polygon from 'ol/geom/Polygon.js';
import type { Coord2D, WaySegment } from '../../../core/index.ts';

/** 功能：判断未知值是否为有限的二维坐标，无副作用。 */
export function isCoord2D(value: unknown): value is Coord2D {
  return Array.isArray(value)
    && value.length >= 2
    && Number.isFinite(value[0])
    && Number.isFinite(value[1]);
}

/** 功能：从线路片段中读取有效二维坐标；缺失或非法条目会被跳过，无副作用。 */
export function getSegmentCoordNodes(nodes: WaySegment['nodes'] | undefined): Coord2D[] {
  return Array.isArray(nodes) ? nodes.filter(isCoord2D).map((coordinate) => [...coordinate]) : [];
}

/**
 * 功能：把已解码的车站闭合轮廓转换为 OpenLayers Polygon。
 * 输入：车站记录中的可选 Web Mercator 轮廓。
 * 输出：有效闭合轮廓对应的 Polygon；无效或缺失时返回 `null`。
 * 副作用：无。
 */
export function createStationOutlineGeometry(buildingOutline: readonly (readonly [number, number])[] | undefined): Polygon | null {
  if (!Array.isArray(buildingOutline) || buildingOutline.length < 4 || !buildingOutline.every(isCoord2D)) {
    return null;
  }
  const first = buildingOutline[0]!;
  const last = buildingOutline[buildingOutline.length - 1]!;
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-6) return null;
  const coordinates = buildingOutline.map((coord): Coord2D => [coord[0], coord[1]]);
  coordinates[coordinates.length - 1] = [first[0], first[1]];
  return new Polygon([coordinates]);
}

/**
 * 功能：把已解码的 multipolygon 环组转换为 OpenLayers Polygon。
 * 输入：首环为外环、其余为洞的 Web Mercator 坐标。
 * 输出：所有环均有效闭合时返回 Polygon，否则返回 null。
 * 副作用：无。
 */
export function createStationRelationGeometry(rings: readonly (readonly (readonly [number, number])[])[] | undefined): Polygon | null {
  if (!Array.isArray(rings) || rings.length === 0) return null;
  const coordinates = rings.map((ring) => createStationOutlineGeometry(ring)?.getCoordinates()[0]);
  if (coordinates.some((ring) => !ring)) return null;
  return new Polygon(coordinates.filter((ring): ring is Coord2D[] => Boolean(ring)));
}
