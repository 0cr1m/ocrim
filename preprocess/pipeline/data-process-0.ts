import { isIncludedPlatform, hasExcludedStationTags, isIncludedPublicTransportStopArea } from '../lib/osm-station-tags.ts';
import type { NodeTuple, PlatformOutline } from '../contracts.ts';
import { readJSON, writeJSON } from '../lib/json-io.ts';
import { parseProjectName, getTodayDateStr } from '../lib/pipeline-options.ts';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
/** 阶段 0：阶段算法保留在本文件，通用 I/O、参数和数据契约共用。 */
import path from 'node:path';
import fs from 'node:fs';
import { createStationId } from '../../core/rules.ts';

import { pathToFileURL } from 'node:url';

// 空间几何与网格

type GridCoordinate = [number, number, ...number[]];

/**
 * Converts WGS84 coordinates (longitude, latitude) to Web Mercator coordinates (x, y).
 * @param {number} lon - Longitude.
 * @param {number} lat - Latitude.
 * @returns {number[]} An array containing the Web Mercator [x, y] coordinates, rounded to one decimal place.
 */
export function wgs84ToWebMercator(lon: number, lat: number): GridCoordinate {
    // Earth radius in meters
    const R = 6378137.0;

    // Clamp latitude to the valid Web Mercator range
    lat = Math.max(Math.min(lat, 85.05113), -85.05113);

    // Convert degrees to radians
    const lonRad = lon * (Math.PI / 180);
    const latRad = lat * (Math.PI / 180);

    const x = R * lonRad;
    const y = R * Math.log(Math.tan(Math.PI / 4 + latRad / 2));

    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
}

// 本阶段处理与命令行入口

console.log('\n\n>>> data-process-0.ts');

const LOCAL_TAGS = ['name', 'maxspeed', 'electrified', 'service', 'usage', 'bridge', 'bridge:name', 'tunnel', 'tunnel:name'];

type PlainRecord = Record<string, unknown>;

type OsmTagMap = Record<string, string | number | boolean | undefined>;

interface OsmElement {
  id: string | number;
  type?: string;
  lon?: number;
  lat?: number;
  center?: {
    lon?: number;
    lat?: number;
  };
  nodes?: Array<string | number>;
  members?: OsmRelationMember[];
  tags?: OsmTagMap;
  railway?: string;
}

interface OsmRelationMember {
  type: string;
  ref: string | number;
  role?: string;
}

interface OsmAreaEntry {
  name: string;
  elements: OsmElement[];
}

interface OsmInputData {
  areas?: OsmAreaInput[];
  metadata?: PlainRecord;
}

interface OsmAreaInput {
  name: string;
  elements?: OsmElement[];
}

interface CombinedWay {
  id: string;
  nodes: string[];
  tags: OsmTagMap;
}

interface CombinedStation {
  id: string;
  pos: [number, number];
  name: string;
  networkId: string;
  buildingOutline?: Array<[number, number]>;
  trainStationBuildingOutlines?: Array<Array<[number, number]>>;
  relationOutlines?: Array<Array<Array<[number, number]>>>;
  trainStationBuildingRelationOutlines?: Array<Array<Array<[number, number]>>>;
}

type OsmNodeCoordinateMap = Map<string, { lon: number; lat: number }>;

type OsmWayElementMap = Map<string, OsmElement>;

type StationOutlineSource = 'station' | 'building';

interface NamedWayOutline {
  id: string;
  name: string;
  center: [number, number];
  outline: Array<[number, number]>;
}

interface NamedRelationOutline {
  id: string;
  name: string;
  center: [number, number];
  polygons: Array<Array<Array<[number, number]>>>;
  source: StationOutlineSource;
}

interface CombinedData {
  metadata: PlainRecord;
  stations: Record<string, CombinedStation>;
  ways: CombinedWay[];
  nodes: NodeTuple[];
  platformOutlines: PlatformOutline[];
}

/**
 * 功能：在处理大体积 OSM 数据前确认后续阶段所需的合并时刻表已经生成。
 * 输入：当前日期对应的下载目录。
 * 输出：前置文件存在时正常返回。
 * 边界与异常：缺少 trains-0.json 时抛出包含恢复命令的错误；不校验文件内容。
 * 副作用：读取文件系统元数据。
 */
export function assertDataProcess0Prerequisites(downloadRoot: string): void {
  const trainScheduleFile = path.join(downloadRoot, 'trains-0.json');
  if (fs.existsSync(trainScheduleFile)) return;

  const projectname = path.basename(downloadRoot);
  const scheduleSources: Array<[string, string]> = [
    ['train_schedule_CR.json', `npm run download-CR -- --projectname=${projectname}`],
    ['train_schedule_TR.json', `npm run download-TR -- --projectname=${projectname}`],
  ];
  const missingSourceFiles = scheduleSources.filter(
    ([fileName]) => !fs.existsSync(path.join(downloadRoot, fileName)),
  );
  const recoveryCommands = missingSourceFiles.length > 0
    ? missingSourceFiles.map(([, command]) => command)
    : [`npm run download-CR -- --projectname=${projectname} 或 npm run download-TR -- --projectname=${projectname}，以重新执行时刻表合并`];

  throw new Error(
    `缺少 ${trainScheduleFile}。请先运行：${recoveryCommands.join('；')}`,
  );
}

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PlainRecord
 */
function isRecord(value: unknown): value is PlainRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 函数：isStringOrNumber
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is string | number
 */
function isStringOrNumber(value: unknown): value is string | number {
  return typeof value === 'string' || typeof value === 'number';
}

/**
 * 函数：isOsmTagValue
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is string | number | boolean | undefined
 */
function isOsmTagValue(value: unknown): value is string | number | boolean | undefined {
  return value === undefined
    || typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean';
}

/**
 * 函数：isOsmTagMap
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is OsmTagMap
 */
function isOsmTagMap(value: unknown): value is OsmTagMap {
  return isRecord(value) && Object.values(value).every(isOsmTagValue);
}

/**
 * 函数：isOptionalNumber
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: boolean
 */
function isOptionalNumber(value: unknown): boolean {
  return value === undefined || typeof value === 'number';
}

/**
 * 函数：isOsmCenter
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is { lon?: number, lat?: number }
 */
function isOsmCenter(value: unknown): value is { lon?: number; lat?: number } {
  return isRecord(value)
    && isOptionalNumber(value.lon)
    && isOptionalNumber(value.lat);
}

/**
 * 功能：判断输入是否为 OSM relation 成员。
 * 输入：待检查的未知值。
 * 输出：成员类型、引用 ID 与可选角色有效时返回 true。
 * 副作用：无。
 */
function isOsmRelationMember(value: unknown): value is OsmRelationMember {
  return isRecord(value)
    && typeof value.type === 'string'
    && isStringOrNumber(value.ref)
    && (value.role === undefined || typeof value.role === 'string');
}

/**
 * 函数：isOsmElement
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is OsmElement
 */
function isOsmElement(value: unknown): value is OsmElement {
  return isRecord(value)
    && isStringOrNumber(value.id)
    && (value.type === undefined || typeof value.type === 'string')
    && isOptionalNumber(value.lon)
    && isOptionalNumber(value.lat)
    && (value.center === undefined || isOsmCenter(value.center))
    && (value.nodes === undefined || (Array.isArray(value.nodes) && value.nodes.every(isStringOrNumber)))
    && (value.members === undefined || (Array.isArray(value.members) && value.members.every(isOsmRelationMember)))
    && (value.tags === undefined || isOsmTagMap(value.tags))
    && (value.railway === undefined || typeof value.railway === 'string');
}

/**
 * 函数：isOsmAreaInput
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is OsmAreaInput
 */
function isOsmAreaInput(value: unknown): value is OsmAreaInput {
  return isRecord(value)
    && typeof value.name === 'string'
    && (value.elements === undefined || (Array.isArray(value.elements) && value.elements.every(isOsmElement)));
}

/**
 * 函数：isOsmInputData
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is OsmInputData
 */
function isOsmInputData(value: unknown): value is OsmInputData {
  return isRecord(value)
    && Array.isArray(value.areas)
    && value.areas.every(isOsmAreaInput)
    && (value.metadata === undefined || isRecord(value.metadata));
}

/**
 * 函数：readOsmInputData
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: OsmInputData
 */
function readOsmInputData(filePath: string): OsmInputData {
  const data = readJSON(filePath);
  if (!isOsmInputData(data)) {
    throw new Error(`${filePath} must contain an OSM areas object.`);
  }
  return data;
}

/**
 * 函数：railname_normalize
 * 输入：
 * - name: string
 * 输出：
 * - 返回值: string
 */
function railname_normalize(name: string): string {
  // 参考 https://wiki.openstreetmap.org/wiki/Zh-hans:OpenRailwayMap/Tagging_in_China
  name = name.replace(/ /g, '');
  name = name.replace(/铁路$/, '线');
  name = name.replace(/客专$/, '客专线');
  name = name.replace(/客运专线$/, '客专线');
  name = name.replace(/高铁线$/, '高速线');
  name = name.replace(/高速铁路$/, '高速线');
  name = name.replace(/高铁$/, '高速线');
  name = name.replace(/（.*?大桥）/, '');
  name = name.replace(/（.*?桥）/, '');
  name = name.replace(/（.*?隧道）/, '');
  name = name.replace(/[a-zA-Z()–-]{3,}/g, '');
  name = name.replace(/[\u0600-\u06FF]+/g, ''); // 阿拉伯文
  name = name.replace(/[\u0F00-\u0FFF]+/g, ''); // 藏文
  return name;
}

/**
 * 函数：stationname_normalize
 * 输入：
 * - name: string
 * 输出：
 * - 返回值: string
 */
function stationname_normalize(name: string): string {
  name = name.replace(/ /g, '');
  name = name.replace(/站$/, '');
  name = name.replace('香港西九龍', '香港西九龙');
  name = name.replace(/[\u0600-\u06FF]+/g, ''); // 阿拉伯文
  name = name.replace(/[\u0F00-\u0FFF]+/g, ''); // 藏文
  return name;
}

/**
 * 功能：提取用于同名轮廓关联的本地车站名。
 * 输入：OSM 元素与所属区域。
 * 输出：不带运营网络前缀的规范化名称；缺少名称时返回 null。
 * 副作用：无。
 */
function getStationMatchName(element: OsmElement, area: string): string | null {
  const tags = element.tags;
  if (!tags) return null;
  let name = tags['name:zh'] || tags.name;
  if (area === '台湾') name = tags['name:zh-Hant'] || name;
  return name ? stationname_normalize(String(name)) : null;
}

/**
 * 函数：getStationName
 * 输入：
 * - element: Record<string, unknown>
 * - area: string
 * 输出：
 * - 返回值: string | null
 */
function getStationName(element: OsmElement, area: string): string | null {
  const name = getStationMatchName(element, area);
  if (!name) return null;
  return name;
}

/**
 * 功能：根据区域和 OSM network 标签确定发布数据使用的运营网络 ID。
 * 边界：台湾区域无法识别运营网络时使用 TW；这类候选不会与 TR/THSR 时刻表 ID 混同。
 * 副作用：无。
 */
function getStationNetworkId(element: OsmElement, area: string): string {
  if (area !== '台湾') return 'CR';
  const network = element.tags?.network;
  if (network === '臺鐵' || network === 'TRA') return 'TR';
  if (network === '台灣高鐵' || network === 'THSR') return 'THSR';
  return 'TW';
}

/**
 * 功能：建立当前区域 OSM node ID 到经纬度的索引。
 * 输入：区域内全部 OSM 元素。
 * 输出：只包含坐标完整、数值有限的 node 索引。
 * 副作用：无。
 */
function buildOsmNodeCoordinateMap(elements: OsmElement[]): OsmNodeCoordinateMap {
  return new Map(
    elements
      .filter((element) => (
        element.type === 'node'
        && typeof element.lon === 'number'
        && Number.isFinite(element.lon)
        && typeof element.lat === 'number'
        && Number.isFinite(element.lat)
      ))
      .map((element) => [
        String(element.id),
        { lon: element.lon!, lat: element.lat! },
      ])
  );
}

/**
 * 功能：解析 `railway=station` way 的闭合建筑轮廓并投影到 Web Mercator。
 * 输入：车站 OSM 元素与同一区域的 node 坐标索引。
 * 输出：完整闭合时返回绝对坐标数组，否则返回 `undefined`。
 * 副作用：无。
 * 边界行为：开放 way、少于三个顶点或任一引用节点缺失时不保留部分轮廓。
 */
export function buildStationBuildingOutline(
  element: OsmElement,
  nodeCoordinates: OsmNodeCoordinateMap,
): Array<[number, number]> | undefined {
  if (
    element.type !== 'way'
    || element.railway !== 'station'
    || hasExcludedStationTags(element.tags)
  ) return undefined;
  return buildClosedWayOutline(element, nodeCoordinates);
}

/**
 * 功能：将闭合 OSM way 的节点投影为 Web Mercator 轮廓。
 * 输入：way 元素与同一区域的 node 坐标索引。
 * 输出：有效闭合轮廓；开放、过短或坐标不完整时返回 undefined。
 * 副作用：无。
 */
function buildClosedWayOutline(
  element: OsmElement,
  nodeCoordinates: OsmNodeCoordinateMap,
): Array<[number, number]> | undefined {
  if (element.type !== 'way') return undefined;
  const nodeIds = element.nodes;
  if (!nodeIds || nodeIds.length < 4 || String(nodeIds[0]) !== String(nodeIds[nodeIds.length - 1])) {
    return undefined;
  }

  const outline: Array<[number, number]> = [];
  for (const nodeId of nodeIds) {
    const coordinate = nodeCoordinates.get(String(nodeId));
    if (!coordinate) return undefined;
    const [x, y] = wgs84ToWebMercator(coordinate.lon, coordinate.lat);
    outline.push([x, y]);
  }
  return outline;
}

/**
 * 功能：把 relation 成员 way 首尾拼接成一个或多个闭合节点环。
 * 输入：同一角色下的 member way 节点序列。
 * 输出：至少含三个顶点和闭合终点的节点 ID 环。
 * 副作用：无。
 */
function stitchClosedNodeRings(paths: Array<Array<string | number>>): string[][] {
  const pending = paths
    .filter((path) => path.length >= 2)
    .map((path) => path.map(String));
  const rings: string[][] = [];

  while (pending.length > 0) {
    const ring = pending.shift()!;
    while (ring[0] !== ring[ring.length - 1]) {
      const tail = ring[ring.length - 1]!;
      const nextIndex = pending.findIndex((path) => (
        path[0] === tail || path[path.length - 1] === tail
      ));
      if (nextIndex < 0) break;
      const next = pending.splice(nextIndex, 1)[0]!;
      if (next[next.length - 1] === tail) next.reverse();
      ring.push(...next.slice(1));
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) rings.push(ring);
  }
  return rings;
}

/**
 * 功能：将一个闭合节点环投影为 Web Mercator 坐标。
 * 输入：节点 ID 环与坐标索引。
 * 输出：完整闭合坐标环；任一节点缺失时返回 undefined。
 * 副作用：无。
 */
function projectNodeRing(
  nodeIds: string[],
  nodeCoordinates: OsmNodeCoordinateMap,
): Array<[number, number]> | undefined {
  const ring: Array<[number, number]> = [];
  for (const nodeId of nodeIds) {
    const coordinate = nodeCoordinates.get(nodeId);
    if (!coordinate) return undefined;
    const [x, y] = wgs84ToWebMercator(coordinate.lon, coordinate.lat);
    ring.push([x, y]);
  }
  return ring;
}

/**
 * 功能：判断坐标点是否位于闭合环内，供 multipolygon 内环归属判定。
 * 输入：待测点与闭合外环。
 * 输出：奇偶规则下的包含关系。
 * 副作用：无。
 */
function isPointInRing(point: [number, number], ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const current = ring[i]!;
    const previous = ring[j]!;
    const crosses = (current[1] > point[1]) !== (previous[1] > point[1])
      && point[0] < ((previous[0] - current[0]) * (point[1] - current[1]))
        / (previous[1] - current[1]) + current[0];
    if (crosses) inside = !inside;
  }
  return inside;
}

/**
 * 功能：按 relation 成员角色还原外环和内环。
 * 输入：relation、区域 way 索引与节点坐标索引。
 * 输出：多边形列表；每个多边形首环为外环，其余为洞。
 * 副作用：无。
 */
function buildRelationMemberOutlinePolygons(
  relation: OsmElement,
  wayElements: OsmWayElementMap,
  nodeCoordinates: OsmNodeCoordinateMap,
): Array<Array<Array<[number, number]>>> {
  if (relation.type !== 'relation' || !relation.members) return [];
  const memberPaths = (role: 'outer' | 'inner') => relation.members!
    .filter((member) => (
      member.type === 'way'
      && (role === 'inner' ? member.role === 'inner' : member.role !== 'inner')
    ))
    .map((member) => wayElements.get(String(member.ref))?.nodes || [])
    .filter((nodes) => nodes.length >= 2);
  const projectRings = (paths: Array<Array<string | number>>) => stitchClosedNodeRings(paths)
    .map((ring) => projectNodeRing(ring, nodeCoordinates))
    .filter((ring): ring is Array<[number, number]> => ring !== undefined);

  const polygons = projectRings(memberPaths('outer')).map((outer) => [outer]);
  for (const inner of projectRings(memberPaths('inner'))) {
    const sample = inner[0];
    if (!sample) continue;
    const container = polygons.find(([outer]) => outer && isPointInRing(sample, outer));
    if (container) container.push(inner);
  }
  return polygons;
}

/**
 * 功能：还原 OSM multipolygon relation 的外环和内环。
 * 输入：relation、区域 way 索引与节点坐标索引。
 * 输出：有效 multipolygon 的多边形列表，否则返回空数组。
 * 副作用：无。
 */
export function buildRelationOutlinePolygons(
  relation: OsmElement,
  wayElements: OsmWayElementMap,
  nodeCoordinates: OsmNodeCoordinateMap,
): Array<Array<Array<[number, number]>>> {
  if (relation.tags?.type !== 'multipolygon') return [];
  return buildRelationMemberOutlinePolygons(relation, wayElements, nodeCoordinates);
}

/**
 * 功能：计算多边形组外环顶点的平均位置，供同名对象空间消歧。
 * 输入：一个或多个多边形。
 * 输出：平均坐标；无外环顶点时返回 undefined。
 * 副作用：无。
 */
function getOutlineCenter(polygons: Array<Array<Array<[number, number]>>>): [number, number] | undefined {
  const coordinates = polygons.flatMap((polygon) => polygon[0] || []);
  if (coordinates.length === 0) return undefined;
  const sums = coordinates.reduce<[number, number]>(
    (result, coord) => [result[0] + coord[0], result[1] + coord[1]],
    [0, 0],
  );
  return [sums[0] / coordinates.length, sums[1] / coordinates.length];
}

/**
 * 功能：建立区域 way 索引，并在重复元素中保留节点更完整的版本。
 * 输入：区域全部 OSM 元素。
 * 输出：按 way ID 索引的元素集合。
 * 副作用：无。
 */
function buildOsmWayElementMap(elements: OsmElement[]): OsmWayElementMap {
  const ways: OsmWayElementMap = new Map();
  for (const element of elements) {
    if (element.type !== 'way') continue;
    const key = String(element.id);
    const previous = ways.get(key);
    if (!previous || (element.nodes?.length || 0) > (previous.nodes?.length || 0)) {
      ways.set(key, element);
    }
  }
  return ways;
}

/**
 * 功能：收集区域内具名站房与站区 relation 轮廓。
 * 输入：区域元素、区域名以及几何索引。
 * 输出：按来源分离且按 OSM ID 去重的轮廓候选。
 * 副作用：无。
 */
function collectNamedStationOutlines(
  elements: OsmElement[],
  area: string,
  nodeCoordinates: OsmNodeCoordinateMap,
  wayElements: OsmWayElementMap,
): { buildings: NamedWayOutline[]; relations: NamedRelationOutline[] } {
  const buildings: NamedWayOutline[] = [];
  const relations: NamedRelationOutline[] = [];
  const buildingIds = new Set<string>();
  const relationIds = new Set<string>();

  for (const element of elements) {
    const name = getStationMatchName(element, area);
    if (!name || hasExcludedStationTags(element.tags)) continue;
    const id = String(element.id);
    if (
      element.type === 'way'
      && element.tags?.building === 'train_station'
      && !buildingIds.has(id)
    ) {
      const outline = buildClosedWayOutline(element, nodeCoordinates);
      const center = outline ? getOutlineCenter([[outline]]) : undefined;
      if (outline && center) {
        buildings.push({ id, name, center, outline });
        buildingIds.add(id);
      }
    }
    if (
      element.type === 'relation'
      && element.tags?.type === 'multipolygon'
      && (element.tags.building === 'train_station' || ['station', 'halt'].includes(String(element.tags.railway || '')))
      && !relationIds.has(id)
    ) {
      const polygons = buildRelationOutlinePolygons(element, wayElements, nodeCoordinates);
      const center = getOutlineCenter(polygons);
      if (polygons.length > 0 && center) {
        const source: StationOutlineSource = element.tags.building === 'train_station'
          ? 'building'
          : 'station';
        relations.push({ id, name, center, polygons, source });
        relationIds.add(id);
      }
    }
  }
  return { buildings, relations };
}

/**
 * 功能：收集独立站台与 stop_area 的站台成员，不匹配名称。
 * 输入：区域元素和几何索引。
 * 输出：按对象 ID 去重的完整站台轮廓，开放 way 至少含两个坐标。
 * 边界与异常：缺失节点的 way、无法闭合的 relation 环和排除标签对象被丢弃。
 * 副作用：无。
 */
function collectPlatformOutlines(
  elements: OsmElement[],
  nodeCoordinates: OsmNodeCoordinateMap,
  wayElements: OsmWayElementMap,
): PlatformOutline[] {
  const platformMemberIds = new Set(elements
    .filter((element) => element.type === 'relation' && isIncludedPublicTransportStopArea(element.tags))
    .flatMap((element) => element.members || [])
    .filter((member) => member.role === 'platform')
    .map((member) => `${member.type}:${member.ref}`));
  const platforms = new Map<string, PlatformOutline>();
  for (const element of elements) {
    const id = `${element.type}:${element.id}`;
    if (hasExcludedStationTags(element.tags)
      || (!isIncludedPlatform(element.tags) && !platformMemberIds.has(id))) continue;
    let outlines: Array<Array<[number, number]>> = [];
    if (element.type === 'way' && element.nodes && element.nodes.length >= 2) {
      const outline = projectNodeRing(element.nodes.map(String), nodeCoordinates);
      if (outline) outlines = [outline];
    } else if (element.type === 'relation') {
      outlines = buildRelationMemberOutlinePolygons(element, wayElements, nodeCoordinates).flat();
    }
    if (outlines.length > 0) platforms.set(id, { id, outlines });
  }
  return [...platforms.values()];
}

/**
 * 功能：把同名且空间邻近的站区和站房轮廓挂到区域内车站对象。
 * 输入：车站 ID、轮廓候选与输出数据。
 * 输出：无。
 * 副作用：按语义来源补充车站记录的轮廓数组。
 */
function attachNamedStationOutlines(
  stationIds: string[],
  outlines: { buildings: NamedWayOutline[]; relations: NamedRelationOutline[] },
  combinedData: CombinedData,
): void {
  const isNear = (station: CombinedStation, center: [number, number]) => (
    Math.hypot(station.pos[0] - center[0], station.pos[1] - center[1]) <= 5000
  );

  for (const stationId of stationIds) {
    const station = combinedData.stations[stationId];
    if (!station) continue;
    const buildings = outlines.buildings
      .filter((candidate) => candidate.name === station.name && isNear(station, candidate.center))
      .map((candidate) => candidate.outline);
    const matchingRelations = outlines.relations
      .filter((candidate) => candidate.name === station.name && isNear(station, candidate.center));
    const stationRelations = matchingRelations
      .filter((candidate) => candidate.source === 'station')
      .flatMap((candidate) => candidate.polygons);
    const buildingRelations = matchingRelations
      .filter((candidate) => candidate.source === 'building')
      .flatMap((candidate) => candidate.polygons);
    if (buildings.length > 0) station.trainStationBuildingOutlines = buildings;
    if (stationRelations.length > 0) station.relationOutlines = stationRelations;
    if (buildingRelations.length > 0) {
      station.trainStationBuildingRelationOutlines = buildingRelations;
    }
  }
}

/**
 * 函数：appendStation
 * 输入：
 * - combinedData: { stations: Record<string, { pos: number[], name: string }> }
 * - element: Record<string, unknown>
 * - area: string
 * 输出：
 * - 返回值: void
 * 副作用：向 combinedData 写入车站。
 */
function appendStation(
  combinedData: CombinedData,
  element: OsmElement,
  area: string,
  nodeCoordinates: OsmNodeCoordinateMap,
): string | null {
  const name = getStationName(element, area);
  const networkId = getStationNetworkId(element, area);
  if (!name) return null;

  const lon = element.type === 'node' ? element.lon : element.center?.lon;
  const lat = element.type === 'node' ? element.lat : element.center?.lat;
  if (lon === undefined || lat === undefined) return null;

  const [x, y] = wgs84ToWebMercator(lon, lat);
  const station: CombinedStation = {
    id: createStationId(networkId, name),
    pos: [x, y],
    name,
    networkId,
  };
  const buildingOutline = buildStationBuildingOutline(element, nodeCoordinates);
  if (buildingOutline) station.buildingOutline = buildingOutline;
  const stationId = `s${element.id}`;
  combinedData.stations[stationId] = station;
  return stationId;
}

/**
 * 函数：appendWay
 * 输入：
 * - combinedData: { ways: Array<Record<string, unknown>> }
 * - element: Record<string, unknown>
 * 输出：
 * - 返回值: void
 * 副作用：向 combinedData 写入线路。
 */
function appendWay(combinedData: CombinedData, element: OsmElement): void {
  const tags = { ...(element.tags || {}) };
  if (typeof tags.usage === 'string' && ['industrial', 'military', 'tourism', 'scientific', 'test'].includes(tags.usage)) return;

  tags.name = tags['name:zh'] || tags.name || '';
  tags.name = railname_normalize(String(tags.name));

  if ('frequency' in tags || 'voltage' in tags) { // 电气化铁路
    tags.electrified = 'contact_line';
  }

  const way: CombinedWay = {
    id: `w${element.id}`,
    nodes: (element.nodes || []).map((nodeId) => `n${nodeId}`),
    tags: {},
  };

  for (const key of LOCAL_TAGS) { // 只保留部分标签
    if (key in tags) {
      way.tags[key] = tags[key];
    }
  }

  combinedData.ways.push(way);
}

/**
 * 函数：appendNode
 * 输入：
 * - combinedData: { nodes: Array<[string, number[]]> }
 * - element: Record<string, unknown>
 * 输出：
 * - 返回值: void
 * 副作用：向 combinedData 写入节点坐标。
 */
function appendNode(combinedData: CombinedData, element: OsmElement): void {
  if (element.lon === undefined || element.lat === undefined) return;
  const [x, y] = wgs84ToWebMercator(element.lon, element.lat);
  combinedData.nodes.push([`n${element.id}`, [x, y]]);
}

/**
 * 函数：dedupeWaysAndNodes
 * 输入：
 * - combinedData: { ways: Array<{ id: string }>, nodes: Array<[string, number[]]> }
 * 输出：
 * - 返回值: { ways: Array<{ id: string }>, nodes: Array<[string, number[]]> }
 */
function dedupeWaysAndNodes(combinedData: CombinedData): CombinedData {
  return {
    ...combinedData,
    ways: Object.values(Object.fromEntries(combinedData.ways.map((way) => [way.id, way]))),
    nodes: Object.values(Object.fromEntries(combinedData.nodes.map((node) => [node[0], node]))),
  };
}

/**
 * 函数：normalizeElectrification
 * 输入：
 * - combinedData: { ways: Array<{ tags: Record<string, unknown> }> }
 * 输出：
 * - 返回值: { ways: Array<{ tags: Record<string, unknown> }> }
 * 副作用：就地规范化 way.tags.electrified。
 */
function normalizeElectrification(combinedData: CombinedData): CombinedData {
  for (const way of combinedData.ways) {
    way.tags.electrified = (way.tags.electrified && way.tags.electrified !== 'no') ? 1 : 0;
  }
  return combinedData;
}

/**
 * 函数：getAreaEntries
 * 输入：
 * - inputData: { areas?: Array<{ name: string, elements: object[] }> }
 * 输出：
 * - 返回值: Array<{ name: string, elements: object[] }>
 */
function getAreaEntries(inputData: OsmInputData): OsmAreaEntry[] {
  if (!Array.isArray(inputData.areas)) {
    throw new Error('data-process-0 input must contain an areas array.');
  }

  return inputData.areas.map((area) => ({
    name: area.name,
    elements: Array.isArray(area.elements) ? area.elements : [],
  }));
}

/**
 * 函数：buildOsmMetadata
 * 输入：
 * - inputData: { metadata?: Record<string, unknown> }
 * - fallbackDate: string
 * 输出：
 * - 返回值: Record<string, unknown>
 */
function buildOsmMetadata(inputData: OsmInputData, fallbackDate: string): PlainRecord {
  const metadata = isRecord(inputData.metadata)
    ? { ...inputData.metadata }
    : {};
  return {
    ...metadata,
    dataFetchDate: metadata.dataFetchDate || fallbackDate,
  };
}

/**
 * 功能：把按区域组织的 OSM 元素转换为流水线第一阶段数据。
 * 输入：包含区域、元素与下载元数据的 OSM 数据。
 * 输出：去重后的车站、线路、节点与独立站台候选；车站可包含站区、同名站房和 relation 轮廓。
 * 副作用：会把元素 tags 中的 `railway` 值同步到临时 `railway` 字段。
 */
export function buildDataProcess1Output(inputData: OsmInputData, fallbackDate: string): CombinedData {
  const combinedData: CombinedData = {
    metadata: buildOsmMetadata(inputData, fallbackDate),
    stations: {},
    ways: [],
    nodes: [],
    platformOutlines: [],
  };

  for (const area of getAreaEntries(inputData)) {
    const nodeCoordinates = buildOsmNodeCoordinateMap(area.elements);
    const wayElements = buildOsmWayElementMap(area.elements);
    combinedData.platformOutlines.push(...collectPlatformOutlines(area.elements, nodeCoordinates, wayElements));
    const namedOutlines = collectNamedStationOutlines(
      area.elements,
      area.name,
      nodeCoordinates,
      wayElements,
    );
    const areaStationIds: string[] = [];
    for (const element of area.elements) {
      if (!element.railway && element.tags?.railway) {
        element.railway = String(element.tags.railway);
      }

      if (
        typeof element.railway === 'string'
        && ['station', 'halt', 'junction'].includes(element.railway)
        && !hasExcludedStationTags(element.tags)
      ) {
        const stationId = appendStation(combinedData, element, area.name, nodeCoordinates);
        if (stationId) areaStationIds.push(stationId);
      } else if (
        element.type === 'way'
        && (element.tags?.railway === 'rail' || element.tags?.route === 'ferry')
      ) {
        appendWay(combinedData, element);
      } else if (element.type === 'node') {
        appendNode(combinedData, element);
      }
    }
    attachNamedStationOutlines(areaStationIds, namedOutlines, combinedData);
  }

  combinedData.platformOutlines = [...new Map(
    combinedData.platformOutlines.map((platform) => [platform.id, platform]),
  ).values()];
  return dedupeWaysAndNodes(normalizeElectrification(combinedData));
}

/**
 * 函数：combineAreas
 * 输入：显式指定的 local/projects 项目目录名。
 * 输出：无。
 * 副作用：读取 data-process-0.json 并写出 data-process-1.json。
 */
function combineAreas(projectName: string): void {
  const downloadRoot = path.join(PROJECTS_DIRECTORY, projectName);
  assertDataProcess0Prerequisites(downloadRoot);
  console.log('Combining OSM area data...');

  const inputData = readOsmInputData(path.join(downloadRoot, 'data-process-0.json'));
  const outputData = buildDataProcess1Output(inputData, getTodayDateStr());
  writeJSON(path.join(downloadRoot, 'data-process-1.json'), outputData);
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  combineAreas(parseProjectName());
}
