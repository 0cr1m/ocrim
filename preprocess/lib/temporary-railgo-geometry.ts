/**
 * TEMP_RAILGO_GEOMETRY：临时参考几何。删除本文件及阶段 5 的同名接入即可停止发布。
 * 原始 route 是 GCJ-02 经纬度；转换为 WGS84 后投影到地图的 EPSG:3857。
 * 只写 __temporaryRailgoGeometry 扩展字段，不替换 OSM route 或参与寻路、距离和位置计算。
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

type Coordinate = [number, number];
type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function gcjOffset(lon: number, lat: number): Coordinate {
  if (lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271) return [0, 0];
  const x = lon - 105, y = lat - 35;
  let dLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  let dLon = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  const wave = (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  dLat += wave + (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3
    + (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  dLon += wave + (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3
    + (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
  const radians = lat * Math.PI / 180;
  const magic = 1 - 0.006693421622965943 * Math.sin(radians) ** 2;
  const sqrt = Math.sqrt(magic);
  return [dLon * 180 / (6378245 / sqrt * Math.cos(radians) * Math.PI),
    dLat * 180 / (6378245 * (1 - 0.006693421622965943) / (magic * sqrt) * Math.PI)];
}

/** TEMP_RAILGO_GEOMETRY：反向迭代消除 GCJ 偏移，输出 0.1 米精度的地图坐标。 */
export function projectTemporaryRailgoCoordinate(lon: number, lat: number): Coordinate {
  let wgsLon = lon, wgsLat = lat;
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const [dLon, dLat] = gcjOffset(wgsLon, wgsLat);
    const errorLon = wgsLon + dLon - lon, errorLat = wgsLat + dLat - lat;
    wgsLon -= errorLon;
    wgsLat -= errorLat;
    if (Math.max(Math.abs(errorLon), Math.abs(errorLat)) < 1e-9) break;
  }
  const x = 6378137 * wgsLon * Math.PI / 180;
  const y = 6378137 * Math.log(Math.tan(Math.PI / 4 + wgsLat * Math.PI / 360));
  return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
}

/** 无路径或损坏的几何不影响时刻表；整条忽略，避免过滤坏点后错误连接两端。 */
export function readTemporaryRailgoGeometry(raw: unknown): { projection: 'EPSG:3857'; coordinates: Coordinate[] } | null {
  if (typeof raw !== 'string') return null;
  let points: unknown;
  try { points = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(points) || points.length < 2) return null;
  const coordinates: Coordinate[] = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2) return null;
    const [lon, lat] = point;
    if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)
      || Math.abs(lon) > 180 || Math.abs(lat) > 85.0511287798) return null;
    const projected = projectTemporaryRailgoCoordinate(lon, lat);
    const previous = coordinates.at(-1);
    if (!previous || previous[0] !== projected[0] || previous[1] !== projected[1]) coordinates.push(projected);
  }
  return coordinates.length > 1 ? { projection: 'EPSG:3857', coordinates } : null;
}

/** 阶段 5 按 railgoCode 关联当前项目的官方快照，也兼容已经完成寻路的旧中间产物。 */
export function withTemporaryRailgoGeometry(trains: RecordValue, databasePath: string): RecordValue {
  if (!fs.existsSync(databasePath)) return trains;
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const query = database.prepare('SELECT route FROM trains WHERE code = ?');
    const output = { ...trains };
    let count = 0;
    for (const [id, train] of Object.entries(trains)) {
      if (!isRecord(train) || train.network !== 'CR' || typeof train.railgoCode !== 'string') continue;
      const geometry = readTemporaryRailgoGeometry(query.get(train.railgoCode)?.route);
      if (!geometry) continue;
      output[id] = { ...train, __temporaryRailgoGeometry: geometry };
      count += 1;
    }
    console.log(`TEMP_RAILGO_GEOMETRY：为 ${count} 个车次附加临时参考几何。`);
    return output;
  } finally { database.close(); }
}
