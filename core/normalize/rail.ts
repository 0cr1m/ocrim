import type {
  Coord2D, MWay, PublishedNonPassengerRailwayPoint, PublishedOSMData, PublishedStationOutlines,
  PublishedMWay, OSMData, StationsByIdMap, WaysMap,
} from '../types.ts';

import { normalizeStationIdentity } from '../rules/stationIdentity.ts';

import { decodeOsmWayDefaults, getOsmWayDefaultsEncoding } from '../codecs/osmWayEncoding.ts';

import type { OsmWayDefaultsEncoding } from '../codecs/osmWayEncoding.ts';

import { cloneData, cloneRecordFields } from '../internal/ownedData.ts';

type RailRawData = PublishedOSMData & Record<string, unknown>;

interface DecodeSegmentNodesResult {
  decodedNodes: Coord2D[];
  lastNode: Coord2D;
}

/** 直接创建普通元素坐标，避免发布只读数据时将每个浮点数组重新分配为普通元素数组。 */
function createCoordinate(x: number, y: number): Coord2D {
  const coordinate = [null, null] as unknown as Coord2D;
  coordinate[0] = x;
  coordinate[1] = y;
  return coordinate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCoord2D(value: unknown): value is Coord2D {
  return Array.isArray(value)
    && value.length >= 2
    && isFiniteNumber(value[0])
    && isFiniteNumber(value[1]);
}

function isNonPassengerRailwayPointRecord(value: unknown): value is PublishedNonPassengerRailwayPoint {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && (value.pos === undefined || isCoord2D(value.pos))
    && (value.buildingOutline === undefined || Array.isArray(value.buildingOutline))
    && (value.trainStationBuildingOutlines === undefined || Array.isArray(value.trainStationBuildingOutlines))
    && (value.relationOutlines === undefined || Array.isArray(value.relationOutlines))
    && (value.platformOutlines === undefined || Array.isArray(value.platformOutlines))
    && (value.trainStationBuildingRelationOutlines === undefined || Array.isArray(value.trainStationBuildingRelationOutlines));
}

function isNonPassengerRailwayPointMap(value: unknown): value is Record<string, PublishedNonPassengerRailwayPoint> {
  return isRecord(value) && Object.values(value).every(isNonPassengerRailwayPointRecord);
}

function isRailRawData(value: unknown): value is RailRawData {
  return isRecord(value) && Array.isArray(value.ways) && isRecord(value.stations);
}

function readDecodedCoord(nodes: MWay['ways'][number]['nodes'], wayIndex: number, segmentLabel: string): Coord2D {
  const coord = nodes[wayIndex];
  if (!isCoord2D(coord)) {
    throw new Error(`OSM 线路坐标无效: ${segmentLabel}`);
  }
  return coord;
}

/**
 * 函数：decodeSegmentNodesWithDelta
 * 输入：
 * - rawNodes: unknown
 * - lastNode: Coord2D
 * 输出：
 * - 返回值: { decodedNodes: Coord2D[], lastNode: Coord2D }
 */
export function decodeSegmentNodesWithDelta(
  rawNodes: unknown,
  lastNode: Coord2D
): DecodeSegmentNodesResult {
  let nextLastNode: Coord2D = [lastNode[0], lastNode[1]];
  const decodedNodes: Coord2D[] = [];
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    return {
      decodedNodes,
      lastNode: nextLastNode,
    };
  }

  // 兼容旧格式：[[dx, dy], ...]
  if (Array.isArray(rawNodes[0])) {
    rawNodes.forEach((node) => {
      if (!Array.isArray(node) || node.length < 2) return;
      const dx = node[0];
      const dy = node[1];
      if (!isFiniteNumber(dx) || !isFiniteNumber(dy)) return;
      nextLastNode = createCoordinate(nextLastNode[0] + dx, nextLastNode[1] + dy);
      decodedNodes.push(nextLastNode);
    });
    return {
      decodedNodes,
      lastNode: nextLastNode,
    };
  }

  return decodePackedSegmentNodes(rawNodes, lastNode, false)!;
}

/** 扁平几何在同一轮读取中校验并解码；非数值或稀疏输入返回 null，交给通用所有权路径处理。 */
function decodePackedSegmentNodes(rawNodes: unknown[], lastNode: Coord2D, requireOwnedNumbers: boolean): DecodeSegmentNodesResult | null {
  let nextLastNode: Coord2D = [lastNode[0], lastNode[1]];
  const decodedNodes: Coord2D[] = [];
  // 奇数尾项虽然不参与几何，仍须经过所有权校验，不能漏掉函数或对象。
  if (requireOwnedNumbers && rawNodes.length % 2 !== 0
    && (!Object.hasOwn(rawNodes, rawNodes.length - 1) || typeof rawNodes[rawNodes.length - 1] !== 'number')) return null;
  for (let i = 0; i + 1 < rawNodes.length; i += 2) {
    const rawDx = rawNodes[i];
    const rawDy = rawNodes[i + 1];
    if (requireOwnedNumbers && (typeof rawDx !== 'number' || typeof rawDy !== 'number'
      || !Object.hasOwn(rawNodes, i) || !Object.hasOwn(rawNodes, i + 1))) return null;
    if (!isFiniteNumber(rawDx) || !isFiniteNumber(rawDy)) continue;
    const dx = rawDx / 10;
    const dy = rawDy / 10;
    nextLastNode = createCoordinate(nextLastNode[0] + dx, nextLastNode[1] + dy);
    decodedNodes.push(nextLastNode);
  }
  return {
    decodedNodes,
    lastNode: nextLastNode,
  };
}

/**
 * 功能：还原车站建筑轮廓的扁平差分坐标，并兼容已解码的绝对坐标数组。
 * 输入：`[dx10, dy10, ...]` 或闭合的 Web Mercator 坐标数组。
 * 输出：有效的闭合绝对坐标轮廓；输入无效时返回 `undefined`。
 * 副作用：无。
 */
export function decodeStationBuildingOutlineWithDelta(rawOutline: unknown): Coord2D[] | undefined {
  if (!Array.isArray(rawOutline) || rawOutline.length < 4) return undefined;

  let outline: Coord2D[];
  if (Array.isArray(rawOutline[0])) {
    if (!rawOutline.every(isCoord2D)) return undefined;
    outline = rawOutline.map((coord) => [coord[0], coord[1]]);
  } else {
    if (rawOutline.length % 2 !== 0 || !rawOutline.every(isFiniteNumber)) return undefined;
    outline = decodeSegmentNodesWithDelta(rawOutline, [0, 0]).decodedNodes;
  }

  if (outline.length < 4) return undefined;
  const first = outline[0]!;
  const last = outline[outline.length - 1]!;
  const closureError = Math.hypot(first[0] - last[0], first[1] - last[1]);
  if (closureError > 1e-6) return undefined;
  outline[outline.length - 1] = [first[0], first[1]];
  return outline;
}

/**
 * 功能：解码一组独立的车站站房闭合环。
 * 输入：绝对坐标环或扁平差分环组成的数组。
 * 输出：至少包含一个有效环时返回解码结果，否则返回 undefined。
 * 副作用：无。
 */
export function decodeStationOutlineRingsWithDelta(rawOutlines: unknown): Coord2D[][] | undefined {
  if (!Array.isArray(rawOutlines)) return undefined;
  const outlines = rawOutlines
    .map(decodeStationBuildingOutlineWithDelta)
    .filter((outline): outline is Coord2D[] => outline !== undefined);
  return outlines.length > 0 ? outlines : undefined;
}

/**
 * 功能：解码站台轮廓，兼容开放/闭合的绝对坐标和扁平差分坐标。
 * 输入：未知轮廓列表。
 * 输出：至少有两个有效坐标的折线列表；全部无效时返回 undefined。
 * 副作用：无；无效轮廓逐条丢弃。
 */
export function decodePlatformOutlinesWithDelta(rawOutlines: unknown): Coord2D[][] | undefined {
  if (!Array.isArray(rawOutlines)) return undefined;
  const outlines = rawOutlines.flatMap((rawOutline): Coord2D[][] => {
    if (!Array.isArray(rawOutline)) return [];
    if (rawOutline.length >= 2 && rawOutline.every(isCoord2D)) {
      return [rawOutline.map((coordinate): Coord2D => [coordinate[0], coordinate[1]])];
    }
    if (rawOutline.length < 4 || rawOutline.length % 2 !== 0 || !rawOutline.every(isFiniteNumber)) return [];
    return [decodeSegmentNodesWithDelta(rawOutline, [0, 0]).decodedNodes];
  });
  return outlines.length > 0 ? outlines : undefined;
}

/**
 * 功能：解码 relation multipolygon，并保留每项的外环/内环分组。
 * 输入：多边形、闭合环和差分坐标的三层数组。
 * 输出：至少包含一个有效外环时返回解码结果，否则返回 undefined。
 * 副作用：无。
 */
export function decodeStationRelationOutlinesWithDelta(rawPolygons: unknown): Coord2D[][][] | undefined {
  if (!Array.isArray(rawPolygons)) return undefined;
  const polygons = rawPolygons.flatMap((rawPolygon) => {
    if (!Array.isArray(rawPolygon) || rawPolygon.length === 0) return [];
    const outerRing = decodeStationBuildingOutlineWithDelta(rawPolygon[0]);
    if (!outerRing) return [];
    const innerRings = rawPolygon
      .slice(1)
      .map(decodeStationBuildingOutlineWithDelta)
      .filter((ring): ring is Coord2D[] => ring !== undefined);
    return [[outerRing, ...innerRings]];
  });
  return polygons.length > 0 ? polygons : undefined;
}

/**
 * 功能：解码站点轮廓并复制运行时可修改的坐标、节点集合。
 * 输入：发布站点或非客运点字典。
 * 输出：独立的站点字典；无效轮廓被忽略。
 * 副作用：无；发布输入可用于重复构建运行时。
 */
function decodeStationBuildingOutlines<T extends PublishedStationOutlines & {
  pos?: Coord2D;
  nodes?: number[];
}>(records: Record<string, T>): Record<string, Omit<T, keyof PublishedStationOutlines> & {
  buildingOutline?: Coord2D[];
  trainStationBuildingOutlines?: Coord2D[][];
  relationOutlines?: Coord2D[][][];
  trainStationBuildingRelationOutlines?: Coord2D[][][];
  platformOutlines?: Coord2D[][];
}> {
  return Object.fromEntries(Object.entries(records).map(([id, record]) => {
    const { buildingOutline, trainStationBuildingOutlines, relationOutlines,
      trainStationBuildingRelationOutlines, platformOutlines, ...rest } = record;
    const decodedBuilding = decodeStationBuildingOutlineWithDelta(buildingOutline);
    const decodedBuildings = decodeStationOutlineRingsWithDelta(trainStationBuildingOutlines);
    const decodedRelations = decodeStationRelationOutlinesWithDelta(relationOutlines);
    const decodedBuildingRelations = decodeStationRelationOutlinesWithDelta(trainStationBuildingRelationOutlines);
    const decodedPlatforms = decodePlatformOutlinesWithDelta(platformOutlines);
    return [id, {
      ...rest,
      ...(record.pos ? { pos: [...record.pos] as Coord2D } : {}),
      ...(record.nodes ? { nodes: [...record.nodes] } : {}),
      ...(decodedBuilding ? { buildingOutline: decodedBuilding } : {}),
      ...(decodedBuildings ? { trainStationBuildingOutlines: decodedBuildings } : {}),
      ...(decodedRelations ? { relationOutlines: decodedRelations } : {}),
      ...(decodedBuildingRelations ? { trainStationBuildingRelationOutlines: decodedBuildingRelations } : {}),
      ...(decodedPlatforms ? { platformOutlines: decodedPlatforms } : {}),
    }];
  }));
}

/**
 * 功能：校验非客运点字典使用唯一 ID 作为 key；字段缺省时初始化为空字典。
 * 边界：不接受缺少 id/name 或 key 与 id 不一致的旧格式。
 * 副作用：字段缺省时会在 data 上写入空字典。
 * @param {Record<string, unknown>} data
 * @returns {Record<string, unknown>}
 */
function normalizeNonPassengerRailwayPoints(data: RailRawData): RailRawData {
  if (data.nonPassengerRailwayPoints === undefined) {
    data.nonPassengerRailwayPoints = {};
    return data;
  }
  if (!isNonPassengerRailwayPointMap(data.nonPassengerRailwayPoints)) {
    throw new Error('非客运点数据必须包含 id 和 name');
  }
  const ids = new Set<string>();
  for (const [key, point] of Object.entries(data.nonPassengerRailwayPoints)) {
    if (!point.id.trim() || key !== point.id) {
      throw new Error(`非客运点字典 key 必须等于非空 id: ${key}`);
    }
    if (ids.has(point.id)) throw new Error(`非客运点 ID 重复: ${point.id}`);
    ids.add(point.id);
  }
  return data;
}

/**
 * 功能：从发布线路生成独立的解码线路对象。
 * 输入：扁平整数或历史二维差分线路，以及已验证的默认字段编码版本。
 * 输出：仅包含绝对坐标的运行时线路。
 * 副作用：无；端点、标签与片段均不复用可修改的输入容器。
 */
function decodeOsmWays(ways: PublishedMWay[], encoding: OsmWayDefaultsEncoding, seen: Map<object, unknown>, takeOwnership: boolean): MWay[] {
  const output = new Array<MWay>(ways.length);
  for (let index = 0; index < ways.length; index++) {
    const mway = ways[index]!;
    const ownedWay = takeOwnership ? mway : cloneRecordFields(mway, { ways: undefined }, seen);
    const defaults = encoding === 'legacy' ? undefined : decodeOsmWayDefaults(ownedWay, `OSM 线路 ${index}`);
    if (!Array.isArray(mway.ways)) {
      cloneData(mway.ways, seen);
      throw new TypeError(`OSM 线路 ${index} 的 ways 必须是数组`);
    }
    let lastNode: Coord2D = [0, 0];
    const segments = new Array<MWay['ways'][number]>(mway.ways.length);
    for (let segmentIndex = 0; segmentIndex < mway.ways.length; segmentIndex++) {
      if (!Object.hasOwn(mway.ways, segmentIndex)) continue;
      const way = mway.ways[segmentIndex]!;
      const ownedSegment = takeOwnership ? way : cloneRecordFields(way, { nodes: undefined }, seen);
      // 数值几何由解码器创建全部新坐标；其他历史/异常形状仍经完整克隆校验。
      const decoded = takeOwnership ? decodeSegmentNodesWithDelta(way.nodes, lastNode)
        : (Array.isArray(way.nodes) ? decodePackedSegmentNodes(way.nodes, lastNode, true) : null)
          ?? decodeSegmentNodesWithDelta(cloneData(way.nodes, seen), lastNode);
      lastNode = decoded.lastNode;
      segments[segmentIndex] = { ...ownedSegment, nodes: decoded.decodedNodes };
    }
    output[index] = {
      ...ownedWay,
      ...(defaults || { tags: { ...ownedWay.tags }, ...(ownedWay.neighbour ? { neighbour: [...ownedWay.neighbour] } : {}) }),
      endpos: ownedWay.endpos.map(([id, angle]) => [id, angle]),
      ...(ownedWay.osmWayIds ? { osmWayIds: [...ownedWay.osmWayIds] } : {}),
      ways: segments,
    };
  }
  return output;
}

/**
 * 功能：从 OSM ways 创建 node 数组和 waysMap。
 * 副作用：会补充 `mway.endpos[*][2]` 坐标。
 * @param {Record<string, unknown>} data
 * @returns {{ nodesArray: Coord2D[], waysMap: Map<number, unknown> }}
 */
function buildRailWayIndexes(data: OSMData): { nodesArray: Coord2D[]; waysMap: WaysMap } {
  const nodesArray: Coord2D[] = [];
  const waysMap: WaysMap = new Map();

  for (let i = 0; i < data.ways.length; i++) {
    const mway: MWay = data.ways[i]!;
    const key = i;

    const firstWay = mway.ways[0];
    const lastway = mway.ways[mway.ways.length - 1];
    const startEndpos = mway.endpos[0];
    const endEndpos = mway.endpos[1];
    if (!firstWay || !lastway || !startEndpos || !endEndpos) {
      throw new Error(`Invalid railway way structure at index ${i}`);
    }

    const startCoord = readDecodedCoord(firstWay.nodes, 0, `${i}:start`);
    nodesArray[startEndpos[0]] = startCoord;
    startEndpos[2] = startCoord;
    const endCoord = readDecodedCoord(lastway.nodes, lastway.nodes.length - 1, `${i}:end`);
    nodesArray[endEndpos[0]] = endCoord;
    endEndpos[2] = endCoord;

    waysMap.set(key, mway);
  }

  return { nodesArray, waysMap };
}

/**
 * 功能：校验 OSM stations 对象并创建唯一站点 ID 索引。
 * 副作用：会用标准化身份后的站点记录替换 `data.stations` 中的对应值。
 * @param {Record<string, unknown>} data
 * @returns {StationsByIdMap}
 */
function buildStationIndexes(
  data: OSMData,
): StationsByIdMap {
  const stationsById: StationsByIdMap = new Map();
  for (const [sourceKey, item] of Object.entries(data.stations)) {
    const normalizedStation = {
      ...item,
      ...normalizeStationIdentity(item),
    };
    if (sourceKey !== normalizedStation.id) {
      throw new Error(`站点字典 key 必须等于 id: ${sourceKey} !== ${normalizedStation.id}`);
    }
    data.stations[sourceKey] = normalizedStation;
    if (stationsById.has(normalizedStation.id)) {
      throw new Error(`站点 ID 重复: ${normalizedStation.id}`);
    }
    stationsById.set(normalizedStation.id, normalizedStation);
  }
  return stationsById;
}

/**
 * 功能：标准化 OSM 主数据并返回 rail core 输入。
 * 副作用：默认保留输入；takeOwnership 仅供核心消费刚解析且未对外暴露的数据。
 * @param {Record<string, unknown>} rawData
 * @returns {{
 *   data: Record<string, unknown>,
 *   nodesArray: Coord2D[],
 *   waysMap: Map<number, unknown>,
 *   stationsById: Map<string, unknown>,
 *   nonPassengerRailwayPoints: Record<string, unknown>,
 * }}
 */
export function createRailCoreInput(rawData: unknown, takeOwnership = false) {
  if (!isRailRawData(rawData)) {
    throw new Error('OSM 数据结构无效');
  }
  const encoding = getOsmWayDefaultsEncoding(rawData);
  // 输入在整个转换期间存活；临时强引用表避免大量弱引用增加 GC 扫描，返回后整体释放。
  const seen = new Map<object, unknown>();
  // takeOwnership 只供核心刚解码、尚未对外暴露的发布数据使用。
  const rawCopy = normalizeNonPassengerRailwayPoints(takeOwnership ? rawData : cloneRecordFields(rawData, { ways: undefined }, seen));
  if (encoding !== 'legacy') {
    const metadata = { ...rawCopy.metadata as Record<string, unknown> };
    delete metadata.wayDefaultsEncoding;
    rawCopy.metadata = metadata;
  }
  const data: OSMData = {
    ...rawCopy,
    ways: decodeOsmWays(rawData.ways, encoding, seen, takeOwnership),
    stations: decodeStationBuildingOutlines(rawCopy.stations),
    nonPassengerRailwayPoints: decodeStationBuildingOutlines(rawCopy.nonPassengerRailwayPoints || {}),
  };
  const { nodesArray, waysMap } = buildRailWayIndexes(data);
  const stationsById = buildStationIndexes(data);
  return {
    data,
    nodesArray,
    waysMap,
    stationsById,
    nonPassengerRailwayPoints: data.nonPassengerRailwayPoints || {},
  };
}
