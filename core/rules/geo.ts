const WEB_MERCATOR_RADIUS = 6378137;
const EARTH_RADIUS_KM = 6371.0088;

type Coord2D = readonly [number, number];

/**
 * 功能：将 Web Mercator y 坐标转换为弧度制纬度。
 * 副作用：无。
 * @param {number} y
 * @returns {number}
 */
function webMercatorYToLatitudeRadians(y: number): number {
  return 2 * Math.atan(Math.exp(y / WEB_MERCATOR_RADIUS)) - Math.PI / 2;
}

/**
 * 功能：计算两个 Web Mercator 坐标点之间的地表大圆距离，单位 km。
 * 副作用：无。
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {number}
 */
export function calculateWebMercatorDistanceKm(x1: number, y1: number, x2: number, y2: number): number {
  const lon1 = x1 / WEB_MERCATOR_RADIUS;
  const lon2 = x2 / WEB_MERCATOR_RADIUS;
  const lat1 = webMercatorYToLatitudeRadians(y1);
  const lat2 = webMercatorYToLatitudeRadians(y2);
  const dLon = lon2 - lon1;
  const dLat = lat2 - lat1;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  const centralAngle = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * centralAngle;
}

/**
 * 功能：计算两个二维坐标点之间的地表大圆距离，单位 km。
 * 副作用：无。
 * @param {[number, number]} coord1
 * @param {[number, number]} coord2
 * @returns {number}
 */
export function calculateCoordDistanceKm(coord1: Coord2D, coord2: Coord2D): number {
  return calculateWebMercatorDistanceKm(coord1[0], coord1[1], coord2[0], coord2[1]);
}
