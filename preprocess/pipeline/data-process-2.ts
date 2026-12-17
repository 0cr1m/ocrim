import type { Coord2D, NodeId, NodeTuple, WayTagMap, WayNodeIdRecord, StationRecord, StationMap, PlatformOutline } from '../contracts.ts';
import { readJSON, writeJSON } from '../lib/json-io.ts';
import { parseProjectName } from '../lib/pipeline-options.ts';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
/** 阶段 2：阶段算法保留在本文件，通用 I/O、参数和数据契约共用。 */
import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, createStationId, calculateWebMercatorDistanceKm, getNamedRailwayName, isUnnamedRailway } from '../../core/rules.ts';
import { isValidIsoDate, isValidTrainScheduleEntryKey } from '../../core/codecs.ts';

import FastPriorityQueue from 'fastpriorityqueue';

import { pathToFileURL } from 'node:url';

export type StationCandidate = [string, Coord2D];

export type StationCandidatesMap = Record<string, StationCandidate[]>;

export type StationIdMap = Record<string, string>;

export type StationLocMap = Record<string, Coord2D>;

export type StationDisplayDistanceMap = Record<string, number>;

export interface StationNodeCandidate {
  nodeId: string;
  wayName?: string;
  projdist?: number;
}

export type StationNodeCandidatesMap = Record<string, StationNodeCandidate[]>;

export type StationNodeSetMap = Record<string, Set<string>>;

// 车站处理的局部类型

export type PriorityEntry = [number, [string, number]];

export type CoordMap = Record<string, Coord2D>;

export type CountMap = Record<string, number>;

/** 本次原始图的只读空间查询与度数；正式挂轨生成的新节点不写回此上下文。 */
export interface StationSpatialContext {
  readonly degree: Readonly<CountMap>;
  readonly findClosePairs: (queries: StationLocMap) => Record<string, string[]>;
}

type StationDisplayField = 'display_all' | 'display_highspeed' | 'display_local';

export type NearStationMap = Record<string, Set<string>>;

export type NodeNearStationMap = Record<string, string[]>;

export type StationNodeWayNameMap = Record<string, [string, string]>;

export type StationNodeLiteMap = Record<string, Array<{ nodeId: string, wayName?: string }>>;

type StationDisplayCountByMode = Record<StationDisplayField, CountMap>;

export type StationDisplayDistanceByMode = Record<StationDisplayField, StationDisplayDistanceMap>;

export type StationCandidateBestMap = Record<string, StationCandidateInternal>;

export type StationWayMarkerMap = Record<string, StationWayMarker[]>;

export type SameNameCandidateWayNameMap = Record<string, Set<string>>;

export type WayGraph = Record<string, Array<[string, string | undefined, number]>>;

export interface NonPassengerReversalStationConfig {
  name: string;
  networkId?: string;
  nearStations?: string[];
}

export interface RawStationPassengerContext {
  stationsWithPassenger: StationCandidatesMap;
  nearStations: NearStationMap;
  stationsTrainCount: CountMap;
  stationCityNames: Record<string, string>;
}

export interface StationPassengerContext {
  stationsWithPassenger: StationCandidatesMap;
  nearStations: NearStationMap;
  stationTrainCountsByMode: StationDisplayCountByMode;
  stationCityNames: Record<string, string>;
}

export interface StationMapBuildResult {
  stationId: StationIdMap;
  stationLoc: StationLocMap;
  stationNames: string[];
}

export interface StationContext {
  stationId: StationIdMap;
  stationLoc: StationLocMap;
  stationDisplayDistances: StationDisplayDistanceByMode;
}

export interface StationLocContext extends StationContext {
  stations: StationMap;
}

export interface Projection {
  t: number;
  dAB: number;
  dnearest: number;
  nearest: Coord2D;
}

export interface ProjectionPlacement {
  type: 'middle' | 'left' | 'right';
  projdist: number;
}

export interface StationProjectionResult {
  projection: Projection;
  placement: ProjectionPlacement;
}

export interface MiddleNodeCreateResult {
  nodeId: string;
  nextNodeCreateCnt: number;
  insertNode: [number, number, string];
  createdNode: NodeTuple;
}

export interface StationCandidateInternal {
  nodeId: string;
  wayName?: string;
  dnearest: number;
  projdist: number;
}

export interface StationWayMarker {
  wayId: string;
  wayName?: string;
  coordinate: Coord2D;
  distance: number;
}

export interface StationCandidateResolutionScore {
  candidate: StationCandidate;
  neighboringWayNameMatchCount: number;
  directionSpreadPenalty: number;
}

export interface PassengerScheduleStop {
  station: string;
  stationId: string;
  cityName?: string;
}

export interface PassengerTrainRecord {
  id: string;
  name: string;
  network: string;
  stops?: PassengerScheduleStop[];
  type?: string;
  [key: string]: unknown;
}

export type PassengerTrainScheduleMap = Record<string, PassengerTrainRecord | null | undefined>;

export interface WayStationProcessResult {
  ways: WayNodeIdRecord[];
  stationEntries: Array<[string, StationNodeCandidate]>;
  createdNodes: NodeTuple[];
  nextNodeCreateCnt: number;
  nodeUpdateCnt: number;
}

export interface StationConnectionContext {
  closeNodes: NodeNearStationMap;
  degree: CountMap;
}

export interface StationConnectionState {
  nodeCreateCnt: number;
  nodeUpdateCnt: number;
  createdNodes: NodeTuple[];
  newWays: WayNodeIdRecord[];
  stationNodes: StationNodeCandidatesMap;
}

export interface ProcessData2 {
  nodes: NodeTuple[];
  ways: WayNodeIdRecord[];
  stations: StationMap;
  platformOutlines?: PlatformOutline[];
  [k: string]: unknown;
}

// 输入结构校验

/**
 * 功能：判断输入是否为普通记录对象。
 * 输入：待检查的未知值。
 * 输出：普通记录对象类型谓词。
 * 副作用：无。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 功能：判断输入是否为有限数值。
 * 输入：待检查的未知值。
 * 输出：有限数值类型谓词。
 * 副作用：无。
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 功能：判断输入是否为二维坐标。
 * 输入：待检查的未知值。
 * 输出：二维坐标类型谓词。
 * 副作用：无。
 */
function isCoord2D(value: unknown): value is Coord2D {
  return Array.isArray(value)
    && value.length === 2
    && isFiniteNumber(value[0])
    && isFiniteNumber(value[1]);
}

/**
 * 功能：判断值是否为绝对坐标组成的闭合轮廓。
 * 输入：待检查的未知值。
 * 输出：二维坐标数组类型谓词；至少包含三个顶点和一个闭合终点。
 * 副作用：无。
 */
function isClosedCoordPath(value: unknown): value is Coord2D[] {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isCoord2D)) return false;
  const first = value[0]!;
  const last = value[value.length - 1]!;
  return first[0] === last[0] && first[1] === last[1];
}

/**
 * 功能：判断值是否为闭合轮廓列表。
 * 输入：待检查的未知值。
 * 输出：全部条目均为闭合绝对坐标环时返回 true。
 * 副作用：无。
 */
function isClosedCoordPathList(value: unknown): value is Coord2D[][] {
  return Array.isArray(value) && value.every(isClosedCoordPath);
}

/**
 * 功能：检查站台轮廓候选，允许开放线和闭合环。
 * 输入：未知值。
 * 输出：ID 与全部线坐标有效且每条线至少有两点时返回 true。
 * 副作用：无；空轮廓候选不通过检查。
 */
export function isPlatformOutline(value: unknown): value is PlatformOutline {
  return isRecord(value)
    && typeof value.id === 'string'
    && Array.isArray(value.outlines)
    && value.outlines.length > 0
    && value.outlines.every((outline) => Array.isArray(outline) && outline.length >= 2 && outline.every(isCoord2D));
}

/**
 * 功能：判断值是否为多边形列表，每个多边形至少包含一个闭合外环。
 * 输入：待检查的未知值。
 * 输出：嵌套轮廓结构有效时返回 true。
 * 副作用：无。
 */
function isClosedCoordPolygonList(value: unknown): value is Coord2D[][][] {
  return Array.isArray(value)
    && value.every((polygon) => Array.isArray(polygon) && polygon.length > 0 && polygon.every(isClosedCoordPath));
}

/**
 * 功能：判断输入是否为原始节点元组。
 * 输入：待检查的未知值。
 * 输出：节点元组类型谓词。
 * 副作用：无。
 */
export function isNodeTuple(value: unknown): value is NodeTuple {
  return Array.isArray(value)
    && value.length === 2
    && typeof value[0] === 'string'
    && isCoord2D(value[1]);
}

/**
 * 功能：判断输入是否为节点 ID。
 * 输入：待检查的未知值。
 * 输出：节点 ID 类型谓词。
 * 副作用：无。
 */
function isNodeId(value: unknown): value is NodeId {
  return typeof value === 'string' || typeof value === 'number';
}

/**
 * 功能：判断输入是否为允许的线路标签值。
 * 输入：待检查的未知值。
 * 输出：线路标签值类型谓词。
 * 副作用：无。
 */
function isWayTagValue(value: unknown): value is string | number | boolean | undefined {
  return value === undefined
    || typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean';
}

/**
 * 功能：判断输入是否为线路标签记录。
 * 输入：待检查的未知值。
 * 输出：线路标签记录类型谓词。
 * 副作用：无。
 */
function isWayTagMap(value: unknown): value is WayTagMap {
  return isRecord(value) && Object.values(value).every(isWayTagValue);
}

/**
 * 功能：判断输入是否为使用节点 ID 表示几何的线路记录。
 * 输入：待检查的未知值。
 * 输出：线路记录类型谓词。
 * 副作用：无。
 */
export function isWayNodeIdRecord(value: unknown): value is WayNodeIdRecord {
  return isRecord(value)
    && isNodeId(value.id)
    && Array.isArray(value.nodes)
    && value.nodes.every((node) => typeof node === 'string')
    && (value.tags === undefined || isWayTagMap(value.tags))
    && (value.len === undefined || isFiniteNumber(value.len));
}

/**
 * 功能：判断输入是否为车站记录。
 * 输入：待检查的未知值。
 * 输出：车站记录类型谓词。
 * 副作用：无。
 */
function isStationRecord(value: unknown): value is StationMap[string] {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.networkId === 'string'
    && isCoord2D(value.pos)
    && (value.buildingOutline === undefined || isClosedCoordPath(value.buildingOutline))
    && (value.trainStationBuildingOutlines === undefined || isClosedCoordPathList(value.trainStationBuildingOutlines))
    && (value.relationOutlines === undefined || isClosedCoordPolygonList(value.relationOutlines))
    && (value.trainStationBuildingRelationOutlines === undefined || isClosedCoordPolygonList(value.trainStationBuildingRelationOutlines))
    && (value.platformOutlines === undefined || (Array.isArray(value.platformOutlines)
      && value.platformOutlines.every((outline) => Array.isArray(outline) && outline.length >= 2 && outline.every(isCoord2D))))
    && (value.cityName === undefined || typeof value.cityName === 'string')
    && (value.nodes === undefined || (Array.isArray(value.nodes) && value.nodes.every(isNodeId)))
    && (value.display === undefined || isFiniteNumber(value.display))
    && (value.display_all === undefined || isFiniteNumber(value.display_all))
    && (value.display_highspeed === undefined || isFiniteNumber(value.display_highspeed))
    && (value.display_local === undefined || isFiniteNumber(value.display_local));
}

/**
 * 功能：判断输入是否为以名称索引的车站记录集合。
 * 输入：待检查的未知值。
 * 输出：车站集合类型谓词。
 * 副作用：无。
 */
export function isStationMap(value: unknown): value is StationMap {
  return isRecord(value) && Object.values(value).every(isStationRecord);
}

// 车站人工规则与匹配半径

export const NON_PASSENGER_REVERSAL_STATIONS = [
  { name: '大河沿', nearStations: ['吐鲁番北'] },
  { name: '青龙桥', nearStations: ['八达岭'] },
  { name: '青龙桥西', nearStations: ['八达岭'] },
];

/**
 * 函数：buildSpecialStationRules
 * 输入：
 * - baseRules: Record<string, string>
 * - oneLineStations: Record<string, string>
 * 输出：
 * - 返回值: Record<string, string>
 */
function buildSpecialStationRules(
  baseRules: Record<string, string>,
  oneLineStations: Record<string, string>
): Record<string, string> {
  const rules = { ...baseRules };
  for (const [line, stations] of Object.entries(oneLineStations)) {
    const networkId = line === '台灣高速鐵路' ? 'THSR' : 'CR';
    for (const station of stations.split(',')) {
      rules[createStationId(networkId, station)] = `+${line},-`;
    }
  }
  return rules;
}

/** 普通车站默认匹配半径，单位与 Web Mercator 投影距离一致。 */
export const STATION_MATCH_RADIUS_METERS = 250;

/** 沿用 Git 上一版的 CR 站点例外，避免大型站场失去既有线路连接。 */
const SPECIAL_STATION_RADII_METERS: ReadonlyMap<string, number> = new Map(
  Object.entries({
    '上海松江': 600,
    '义乌': 600,
    '桂林北': 600,
    '大兴机场': 600,
    '庐山': 600,
    '海安': 600,
    '衢州': 600,
    '贵定县': 600,
    '沟口': 600,
  }).map(([name, radius]) => [createStationId('CR', name), radius] as const),
);

/** 站台空间粗筛覆盖最大的站点半径，最终仍按每站实际半径判断。 */
export const MAX_STATION_MATCH_RADIUS_METERS = Math.max(
  STATION_MATCH_RADIUS_METERS, ...SPECIAL_STATION_RADII_METERS.values(),
);

/**
 * 功能：取得候选探测、正式挂轨与站台筛选共用的车站匹配半径。
 * 输入：稳定车站 ID；输出：九个 CR 特殊站返回 600 米，其余返回默认 250 米。
 * 边界与异常：未知 ID 和其他网络的同名站使用默认半径；不抛异常。
 * 副作用：无。
 */
export function getStationRadius(stationId: string): number {
  return SPECIAL_STATION_RADII_METERS.get(stationId) ?? STATION_MATCH_RADIUS_METERS;
}

const BASE_CR_SPECIAL_STATION_RULES: Record<string, string> = {
  '如皋': '-盐通高速线',
  '丹徒': '-京沪线',
  '广州南': '-广肇城际线',
  '广州北': '+京广高速线,+京广线,-',
  '花都': '-京广高速线,-京广线',
  '清远': '-广清城际线',
  '肇庆东': '-广肇城际线',
  '深圳北': '-平南线',
  '香港西九龙': '-港鐵屯馬綫',
  '沙城': '-京包客专线',
  '滨海北': '-津山线',
  '齐齐哈尔南': '-平齐线',
  '水家湖': '-淮南线',
  '贵定县': '-黔桂线',
  '王岗': '-京哈高速线,-哈西联络左线,-哈西联络右线'
};

const BASE_SPECIAL_STATION_RULES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(BASE_CR_SPECIAL_STATION_RULES)
    .map(([name, rule]) => [createStationId('CR', name), rule])),
  [createStationId('TR', '南港')]: '-台灣高速鐵路',
  [createStationId('TR', '臺北')]: '-台灣高速鐵路',
  [createStationId('TR', '松山')]: '-台灣高速鐵路',
  [createStationId('TR', '萬華')]: '-台灣高速鐵路',
  [createStationId('TR', '板橋')]: '-台灣高速鐵路',
  [createStationId('TR', '浮洲')]: '-台灣高速鐵路',
  [createStationId('TR', '六家')]: '-台灣高速鐵路',
  [createStationId('TR', '豐富')]: '-台灣高速鐵路',
  [createStationId('TR', '新烏日')]: '-台灣高速鐵路,-臺灣高速鐵路',
  [createStationId('TR', '新左營')]: '-台灣高速鐵路',
  [createStationId('TR', '沙崙')]: '-台灣高速鐵路',
};

const ONE_LINE_STATIONS: Record<string, string> = {
  '京沪高速线': '廊坊',
  '京沪线': '广阳',
  '京津城际线': '武清',
  '京雄城际线': '北京大兴',
  '沪宁城际线': '南翔北,安亭北,阳澄湖,苏州园区,苏州新区,无锡新区,戚墅堰',
  '广清城际线': '白云湖,江高,乐同,狮岭,洲心',
  '广惠城际线': '银瓶,沥林北',
  '广肇城际线': '鼎湖东',
  '穗深城际线': '新塘南,虎门北',
  '成渝线': '峰高铺',
  '成昆线': '彭山,埃岱',
  '成贵客专线': '彭山北',
  '川黔线': '綦江,新场',
  '绵泸高速线': '白马北',
  '内六线': '内江南',
  '余花联络线': '南湖东',
  '唐包线': '陶思浩,美岱召,东兴',
  '包兰线': '丰水村',
  '叶赤线': '天义',
  '喀赤客专线': '宁城',
  '银西高速线': '乾县',
  '西成客专线': '广汉北',
  '郑机城际线': '南曹',
  '京港高速线': '商丘东,芦庙,亳州南,古城东',
  '京九线': '亳州',
  '贵阳环线': '湖潮东',
  '湘潭城际线': '板塘',
  '长株城际线': '株洲南',
  '郑太客专线': '黄河景区',
  '滨洲线': '大庆,宋,对青山',
  '石济客专线': '石家庄东',
  '武九客专线': '白沙铺',
  '蓝烟线': '莱西南',
  '衡柳线': '永福南',
  '台灣高速鐵路': '南港,台北,板橋,桃園,新竹,苗栗,台中,彰化,雲林,嘉義,台南,左營',
};

export const SPECIAL_STATION_RULES = buildSpecialStationRules(BASE_SPECIAL_STATION_RULES, ONE_LINE_STATIONS);

// 客运停站与显示计数

/**
 * 函数：isPassengerScheduleStop
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PassengerScheduleStop
 */
function isPassengerScheduleStop(value: unknown): value is PassengerScheduleStop {
  return isRecord(value)
    && typeof value.station === 'string'
    && typeof value.stationId === 'string'
    && (value.cityName === undefined || typeof value.cityName === 'string');
}

/**
 * 函数：isPassengerTrainRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PassengerTrainRecord
 */
function isPassengerTrainRecord(value: unknown): value is PassengerTrainRecord {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.network === 'string'
    && (value.stops === undefined || (Array.isArray(value.stops) && value.stops.every(isPassengerScheduleStop)))
    && (value.type === undefined || typeof value.type === 'string');
}

/**
 * 函数：isPassengerTrainScheduleMap
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PassengerTrainScheduleMap
 */
export function isPassengerTrainScheduleMap(value: unknown): value is PassengerTrainScheduleMap {
  return isRecord(value)
    && (value.metadata === undefined || isRecord(value.metadata))
    && Object.entries(value).every(([key, train]) => (
      key === 'metadata'
      || train === null
      || train === undefined
      || isPassengerTrainRecord(train)
    ));
}

/**
 * 函数：createEmptyStationPassengerContext
 * 功能：
 * - 创建车站客运统计上下文的初始值。
 * 副作用：无。
 * @returns {RawStationPassengerContext}
 */
function createEmptyStationPassengerContext(): RawStationPassengerContext {
  return {
    stationsWithPassenger: {},
    nearStations: {},
    stationsTrainCount: {},
    stationCityNames: {},
  };
}

/**
 * 函数：ensurePassengerStationEntry
 * 功能：
 * - 确保统计上下文中存在指定车站的客运占位与邻接集合。
 * 副作用：可能就地写入 `stationsWithPassenger/nearStations`。
 * @param {{ stationsWithPassenger: StationCandidatesMap, nearStations: NearStationMap }} context
 * @param {string} stationName
 * @returns {void}
 */
function ensurePassengerStationEntry(
  context: { stationsWithPassenger: StationCandidatesMap, nearStations: NearStationMap },
  stationName: string
): void {
  if (stationName in context.stationsWithPassenger) return;
  context.stationsWithPassenger[stationName] = [];
  context.nearStations[stationName] = new Set();
}

/**
 * 函数：incrementStationCount
 * 功能：
 * - 将指定车站在某个统计字典中的经停车次数加一。
 * 副作用：就地修改 `countMap`。
 * @param {CountMap} countMap
 * @param {string} stationName
 * @returns {void}
 */
function incrementStationCount(countMap: CountMap, stationName: string): void {
  countMap[stationName] = (countMap[stationName] || 0) + 1;
}

/**
 * 函数：recordPassengerStop
 * 功能：
 * - 记录一次停站，更新全量客运站集合、邻接关系与计数字典。
 * 副作用：就地修改 `context`。
 * @param {RawStationPassengerContext} context
 * @param {string} stationName
 * @param {string | null} lastStationName
 * @param {string | undefined} cityName
 * @returns {void}
 */
function recordPassengerStop(
  context: RawStationPassengerContext,
  stationName: string,
  lastStationName: string | null,
  cityName?: string,
  countStop: boolean = true
): void {
  if (countStop) {
    incrementStationCount(context.stationsTrainCount, stationName);
  }
  ensurePassengerStationEntry(context, stationName);
  const normalizedCityName = typeof cityName === 'string' ? cityName.trim() : '';
  if (normalizedCityName && !context.stationCityNames[stationName]) {
    context.stationCityNames[stationName] = normalizedCityName;
  }
  if (!lastStationName) return;

  ensurePassengerStationEntry(context, lastStationName);
  context.nearStations[stationName]!.add(lastStationName);
  context.nearStations[lastStationName]!.add(stationName);
}

/**
 * 函数：addNonPassengerReversalStations
 * 功能：
 * - 将不办客但可用于技停换向的车站加入站点挂接候选，不计入客运经停车次数。
 * - 可选邻站只作为 OSM 重名候选解析的几何提示。
 * 副作用：就地修改 `context.stationsWithPassenger/nearStations`。
 * @param {{ stationsWithPassenger: StationCandidatesMap, nearStations: NearStationMap }} context
 * @param {NonPassengerReversalStationConfig[]} stationConfigs
 * @returns {void}
 */
function addNonPassengerReversalStations(
  context: { stationsWithPassenger: StationCandidatesMap, nearStations: NearStationMap },
  stationConfigs: NonPassengerReversalStationConfig[]
): void {
  for (const { name, networkId = 'CR' } of stationConfigs) {
    ensurePassengerStationEntry(context, createStationId(networkId, name));
  }

  for (const { name, networkId = 'CR', nearStations: stationNeighbors = [] } of stationConfigs) {
    const stationId = createStationId(networkId, name);
    for (const neighbor of stationNeighbors) {
      const neighborId = createStationId(networkId, neighbor);
      context.nearStations[stationId]!.add(neighborId);
      if (context.nearStations[neighborId]) {
        context.nearStations[neighborId]!.add(stationId);
      }
    }
  }
}

/**
 * 函数：getStationsWithPassenger
 * 功能：
 * - 从时刻表提取有客运停靠的车站集合、车站邻接关系，以及全量/高速/普速三套经停车次数。
 * 副作用：
 * - 追加本次调用的统计诊断，不写控制台。
 * 输入：
 * - trainSchedule: PassengerTrainScheduleMap（已校验的原始时刻表）
 * 输出：
 * - 返回值: StationPassengerContext
 */
function readTrainServiceDate(train: PassengerTrainRecord, fallbackDate?: string): string | undefined {
  const rawRundays = train.rundays;
  if (Array.isArray(rawRundays)) {
    let earliest: string | undefined;
    for (const token of rawRundays) {
      if (typeof token !== 'string') continue;
      const trimmed = token.trim();
      const isoDate = /^\d{8}$/.test(trimmed)
        ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`
        : trimmed;
      if (isValidIsoDate(isoDate) && (earliest === undefined || isoDate < earliest)) {
        earliest = isoDate;
      }
    }
    if (earliest) return earliest;
  }
  return fallbackDate;
}

export function getStationsWithPassenger(trainSchedule: PassengerTrainScheduleMap, diagnostics: string[] = []): StationPassengerContext {
  const passengerContext = createEmptyStationPassengerContext();
  const stationTrainCountsByMode = {
    display_all: passengerContext.stationsTrainCount,
    display_highspeed: {},
    display_local: {},
  };
  const rawMetadata = (trainSchedule as Record<string, unknown>).metadata;
  const fallbackServiceDate = isRecord(rawMetadata) && isValidIsoDate(rawMetadata.trainScheduleDate)
    ? rawMetadata.trainScheduleDate
    : undefined;
  let trainRecordCount = 0;
  const countedStationsByTrainId = new Map<string, Set<string>>();

  for (const [trainId, train] of Object.entries(trainSchedule)) {
    if (!train || typeof train !== 'object' || !Array.isArray(train.stops)) continue;
    if (!isValidTrainScheduleEntryKey(trainId, train.id)) {
      throw new Error(`车次字典 key 与 id 不一致: ${trainId}`);
    }
    trainRecordCount += 1;
    const serviceDate = readTrainServiceDate(train, fallbackServiceDate);
    const service = classifyTrainService(train.name, train, CURRENT_RAIL_SYSTEM_PROFILE, serviceDate);
    const displayField = service.highSpeed === 1 ? 'display_highspeed' : 'display_local';
    const previouslyCountedStations = countedStationsByTrainId.get(train.id);
    const currentVariantStations = new Set<string>();
    let last: string | null = null;

    for (const stop of train.stops) {
      const cur = stop.stationId;
      const shouldCountStop = !previouslyCountedStations?.has(cur);
      recordPassengerStop(passengerContext, cur, last, stop.cityName, shouldCountStop);
      if (shouldCountStop) {
        incrementStationCount(stationTrainCountsByMode[displayField], cur);
      }
      currentVariantStations.add(cur);
      last = cur;
    }

    if (previouslyCountedStations) {
      for (const stationId of currentVariantStations) {
        previouslyCountedStations.add(stationId);
      }
    } else {
      countedStationsByTrainId.set(train.id, currentVariantStations);
    }
  }
  addNonPassengerReversalStations(passengerContext, NON_PASSENGER_REVERSAL_STATIONS);

  diagnostics.push(trainRecordCount + " trains");
  diagnostics.push(Object.keys(passengerContext.stationsWithPassenger).length + " stations");
  return {
    stationsWithPassenger: passengerContext.stationsWithPassenger,
    nearStations: passengerContext.nearStations,
    stationTrainCountsByMode,
    stationCityNames: passengerContext.stationCityNames,
  };
}

// 空间几何与网格

type GridCoordinate = [number, number, ...number[]];

type GridPointEntry = [string, GridCoordinate];

/**
 * Calculates the geodesic distance between two points using the Haversine formula.
 * Assumes input coordinates are in Web Mercator projection (EPSG:3857).
 * @param {number} x1 - Web Mercator x-coordinate of the first point (meters).
 * @param {number} y1 - Web Mercator y-coordinate of the first point (meters).
 * @param {number} x2 - Web Mercator x-coordinate of the second point (meters).
 * @param {number} y2 - Web Mercator y-coordinate of the second point (meters).
 * @returns {number} The distance in kilometers.
 */
export function calculateDistance(x1: number, y1: number, x2: number, y2: number): number {
    return calculateWebMercatorDistanceKm(x1, y1, x2, y2);
}

export class Grid {
    gridSize: number;
    grid: Map<string, GridPointEntry[]>;

    /**
     * Initializes the grid structure.
     * @param {Object.<string, number[]>} points - An object where keys are point IDs and values are [x, y] coordinates.
     * @param {number} distanceThreshold - The size of each grid cell (in meters).
     */
    constructor(points: Record<string, GridCoordinate>, distanceThreshold: number) {
        this.gridSize = distanceThreshold;
        this.grid = new Map(); // Use a Map for robust keying (e.g., "x,y")

        for (const id in points) {
            const [x, y] = points[id]!;
            this.addPoint(id, x, y);
        }
    }

    /**
     * Converts a point's coordinates to grid cell indices.
     * @param {number} x - The x-coordinate.
     * @param {number} y - The y-coordinate.
     * @returns {number[]} The grid cell indices [gridX, gridY].
     */
    pointToGrid(x: number, y: number): [number, number] {
        return [Math.floor(x / this.gridSize), Math.floor(y / this.gridSize)];
    }

    /**
     * Adds a point to the appropriate grid cell.
     * @param {string} pointId - The ID of the point.
     * @param {number} x - The x-coordinate.
     * @param {number} y - The y-coordinate.
     */
    addPoint(pointId: string, x: number, y: number): void {
        const [gridX, gridY] = this.pointToGrid(x, y);
        const key = `${gridX},${gridY}`;
        if (!this.grid.has(key)) {
            this.grid.set(key, []);
        }
        this.grid.get(key)?.push([pointId, [x, y]]);
    }

    /**
     * Queries for all points in the 3x3 grid neighborhood around a given coordinate.
     * @param {number} x - The x-coordinate of the query point.
     * @param {number} y - The y-coordinate of the query point.
     * @returns {Array} A list of points [id, [x, y]] in the neighboring cells.
     */
    queryPoints(x: number, y: number): GridPointEntry[] {
        const [gridX, gridY] = this.pointToGrid(x, y);
        const closePoints: GridPointEntry[] = [];

        // Iterate through the 3x3 neighborhood (including the center cell)
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const key = `${gridX + dx},${gridY + dy}`;
                const neighborCell = this.grid.get(key) || [];
                for (const entry of neighborCell) {
                    closePoints.push(entry);
                }
            }
        }
        return closePoints;
    }

}

/**
 * 功能：利用已构建的点网格进行距离筛选，支持同次构建内的多组查询。
 * 输入：点网格、查询坐标及米制半径；网格单元大小必须不小于筛选半径。
 * 输出：每个查询点对应的半径内点 ID；边界规则与 findClosePairs 一致。
 * 副作用：无；不修改网格或查询坐标。
 */
export function findClosePairsInGrid(
    grid: Pick<Grid, 'queryPoints'>,
    queries: Record<string, GridCoordinate>,
    distance: number,
): Record<string, string[]> {
    const closePairs: Record<string, string[]> = {};

    for (const id in queries) {
        const [x, y] = queries[id]!;
        const closePoints = grid.queryPoints(x, y);
        closePairs[id] = closePoints
            .filter(([, coords2]) => {
                const [x2, y2] = coords2;
                return calculateDistance(x, y, x2, y2) * 1000 < distance;
            })
            .map(([id2]) => id2);
    }
    return closePairs;
}

// 本次原始图的只读空间索引

/** 统计原始图中各节点在 way 的出现次数；返回新字典，不修改线路。 */
export function buildNodeDegree(ways: WayNodeIdRecord[]): CountMap {
  const degree: CountMap = {};
  for (const way of ways) {
    for (const node of way.nodes) degree[node] = (degree[node] || 0) + 1;
  }
  return degree;
}

/**
 * 功能：一次构建候选探测与正式挂轨共用的 5km 点网格和节点度数。
 * 输入：本次构建未插点、未拆分的原始线路和节点坐标。
 * 输出：只读度数字典与空间查询函数；网格留在闭包内，不暴露修改接口。
 * 边界与异常：每次调用创建独立上下文；生成的新节点不加入原始图索引。
 * 副作用：无；Grid 保存坐标副本，正式挂轨使用自己的工作坐标字典。
 */
export function createStationSpatialContext(ways: WayNodeIdRecord[], coordinates: CoordMap): StationSpatialContext {
  const grid = new Grid(coordinates, 5000);
  const degree = Object.freeze(buildNodeDegree(ways));
  return Object.freeze({
    degree,
    findClosePairs: (queries: StationLocMap) => findClosePairsInGrid(grid, queries, 5000),
  });
}

// 重名车站候选筛选

/**
 * 函数：collectStationCandidates
 * 功能：按时刻表站点 ID 收集全部同身份 OSM station，不提前删除或选择候选。
 * 输入：
 * - stations: StationMap
 * - passengerStations: Record<string, unknown[]>
 * 输出：
 * - 返回值: StationCandidatesMap
 */
export function collectStationCandidates(stations: StationMap, passengerStations: StationCandidatesMap): StationCandidatesMap {
  const candidates: StationCandidatesMap = {};
  for (const name of Object.keys(passengerStations)) {
    candidates[name] = [];
  }

  for (const [sourceId, info] of Object.entries(stations)) {
    const candidateList = candidates[info.id];
    if (candidateList) candidateList.push([sourceId, info.pos]);
  }

  return candidates;
}

/**
 * 函数：listMissingStations
 * 输入：
 * - stationCandidates: StationCandidatesMap
 * 输出：
 * - 返回值: string[]
 */
export function listMissingStations(stationCandidates: StationCandidatesMap): string[] {
  return Object.entries(stationCandidates)
    .filter(([, candidates]) => candidates.length === 0)
    .map(([name]) => name);
}

/**
 * 功能：提取一个 OSM station 候选探测到的候选线路名集合。
 * 输入：候选的只读 way 标记点。
 * 输出：去重后的非空 way 名集合。
 * 副作用：无。
 */
function collectCandidateWayNames(markers: StationWayMarker[]): Set<string> {
  const candidateWayNames = new Set<string>();
  for (const marker of markers) {
    if (marker.wayName && !isUnnamedRailway({ name: marker.wayName })) {
      candidateWayNames.add(marker.wayName);
    }
  }
  return candidateWayNames;
}

/**
 * 功能：构造每个时刻表站名对应的同名候选线路名并集。
 * 输入：按站名分组的 OSM 候选，以及按候选 ID 保存的只读 way 标记点。
 * 输出：同一站名下所有候选线路名集合的并集。
 * 副作用：无。
 */
function buildSameNameCandidateWayNameMap(
  stationCandidates: StationCandidatesMap,
  markersByCandidate: StationWayMarkerMap
): SameNameCandidateWayNameMap {
  const sameNameCandidateWayNames: SameNameCandidateWayNameMap = {};
  for (const [stationName, candidates] of Object.entries(stationCandidates)) {
    const candidateWayNameUnion = new Set<string>();
    for (const [candidateId] of candidates) {
      for (const wayName of collectCandidateWayNames(markersByCandidate[candidateId] || [])) {
        candidateWayNameUnion.add(wayName);
      }
    }
    sameNameCandidateWayNames[stationName] = candidateWayNameUnion;
  }
  return sameNameCandidateWayNames;
}

/**
 * 功能：收集一个站在时刻表中所有前后相邻站的线路名并集。
 * 输入：目标站名、时刻表邻接表与各站的同名候选线路名并集。
 * 输出：全部相邻站线路名的去重并集。
 * 副作用：无。
 */
function collectNeighboringStationWayNames(
  stationName: string,
  stationNeighbors: NearStationMap,
  sameNameCandidateWayNames: SameNameCandidateWayNameMap
): Set<string> {
  const neighboringStationWayNames = new Set<string>();
  for (const neighborName of stationNeighbors[stationName] || []) {
    for (const wayName of sameNameCandidateWayNames[neighborName] || []) {
      neighboringStationWayNames.add(wayName);
    }
  }
  return neighboringStationWayNames;
}

/**
 * 功能：计算两个 way 名集合的交集大小。
 * 输入：两个字符串集合。
 * 输出：交集元素数量。
 * 副作用：无。
 */
function countSharedWayNames(first: Set<string>, second: Set<string>): number {
  const [smaller, larger] = first.size <= second.size ? [first, second] : [second, first];
  let count = 0;
  for (const name of smaller) {
    if (larger.has(name)) count += 1;
  }
  return count;
}

/**
 * 功能：计算标记点方向分散惩罚，供 way 名交集同分时选择候选。
 * 输入：OSM station 坐标、该候选的标记点，以及优先使用的相邻站 way 名集合。
 * 输出：0 到 1 的惩罚；标记方向越集中值越小，候选越不容易位于标记点之间。
 * 边界：无标记点时返回正无穷；标记点与 station 完全重合时不增加分散度。
 * 副作用：无。
 */
export function calculateStationMarkerDirectionSpreadPenalty(
  stationPosition: Coord2D,
  markers: StationWayMarker[],
  neighboringStationWayNames: Set<string>
): number {
  const sharedMarkers = neighboringStationWayNames.size === 0
    ? []
    : markers.filter((marker) => (
      marker.wayName !== undefined && neighboringStationWayNames.has(marker.wayName)
    ));
  const relevantMarkers = sharedMarkers.length > 0 ? sharedMarkers : markers;
  if (relevantMarkers.length === 0) return Number.POSITIVE_INFINITY;

  let directionX = 0;
  let directionY = 0;
  let directionCount = 0;
  for (const marker of relevantMarkers) {
    const offsetX = marker.coordinate[0] - stationPosition[0];
    const offsetY = marker.coordinate[1] - stationPosition[1];
    const length = Math.hypot(offsetX, offsetY);
    if (length <= 1e-6) continue;
    directionX += offsetX / length;
    directionY += offsetY / length;
    directionCount += 1;
  }

  if (directionCount === 0) return 0;
  const consistency = Math.min(1, Math.hypot(directionX, directionY) / directionCount);
  return 1 - consistency;
}

/**
 * 功能：按相邻站 way 名交集和方向分散度给一个同名 OSM station 候选评分。
 * 输入：候选、该候选的标记点与相邻站线路名并集。
 * 输出：先最大化交集数量、再最小化方向分散惩罚所需的评分项。
 * 副作用：无。
 */
function scoreStationCandidate(
  candidate: StationCandidate,
  markers: StationWayMarker[],
  neighboringStationWayNames: Set<string>
): StationCandidateResolutionScore {
  return {
    candidate,
    neighboringWayNameMatchCount: countSharedWayNames(
      collectCandidateWayNames(markers),
      neighboringStationWayNames
    ),
    directionSpreadPenalty: calculateStationMarkerDirectionSpreadPenalty(
      candidate[1],
      markers,
      neighboringStationWayNames
    ),
  };
}

/**
 * 功能：比较两个同名 OSM station 候选的消歧评分。
 * 输入：两个评分结果。
 * 输出：负数表示左侧更优；完全同分时按 OSM ID 稳定排序。
 * 副作用：无。
 */
function compareStationCandidateScores(
  first: StationCandidateResolutionScore,
  second: StationCandidateResolutionScore
): number {
  if (first.neighboringWayNameMatchCount !== second.neighboringWayNameMatchCount) {
    return second.neighboringWayNameMatchCount - first.neighboringWayNameMatchCount;
  }
  const penaltyDifference = first.directionSpreadPenalty - second.directionSpreadPenalty;
  if (Math.abs(penaltyDifference) > 1e-9) return penaltyDifference;
  const firstId = first.candidate[0];
  const secondId = second.candidate[0];
  if (firstId === secondId) return 0;
  return firstId < secondId ? -1 : 1;
}

/**
 * 函数：resolveConflictStations
 * 功能：用相邻站的线路上下文解析同名 OSM station 候选。
 * 输入：
 * - stationCandidates: StationCandidatesMap
 * - nearStations: NearStationMap
 * - markersByCandidate: StationWayMarkerMap
 * 输出：
 * - 每个站名最多保留一个候选；先最大化候选线路名与相邻站线路名的交集大小，
 *   同分时最小化方向分散惩罚。
 * 副作用：无。
 */
export function resolveConflictStations(
  stationCandidates: StationCandidatesMap,
  stationNeighbors: NearStationMap,
  markersByCandidate: StationWayMarkerMap
): StationCandidatesMap {
  const sameNameCandidateWayNames = buildSameNameCandidateWayNameMap(
    stationCandidates,
    markersByCandidate
  );
  const resolved: StationCandidatesMap = {};

  for (const [stationName, candidates] of Object.entries(stationCandidates)) {
    if (candidates.length <= 1) {
      resolved[stationName] = [...candidates];
      continue;
    }

    const neighboringStationWayNames = collectNeighboringStationWayNames(
      stationName,
      stationNeighbors,
      sameNameCandidateWayNames
    );
    const selected = candidates
      .map((candidate) => scoreStationCandidate(
        candidate,
        markersByCandidate[candidate[0]] || [],
        neighboringStationWayNames
      ))
      .sort(compareStationCandidateScores)[0]?.candidate;
    resolved[stationName] = selected ? [selected] : [];
  }

  return resolved;
}

// 候选探测与挂轨投影

/**
 * 函数：buildCloseNodeMap
 * 输入：
 * - closePairs: Record<string, string[]>
 * 输出：
 * - 返回值: NodeNearStationMap
 */
export function buildCloseNodeMap(closePairs: Record<string, string[]>): NodeNearStationMap {
  const closeNodes: NodeNearStationMap = {};
  for (const [station, nodes] of Object.entries(closePairs)) {
    for (const node of nodes) {
      if (!closeNodes[node]) {
        closeNodes[node] = [];
      }
      closeNodes[node].push(station);
    }
  }
  return closeNodes;
}

/**
 * 函数：projectPointToSegment
 * 输入：
 * - p: Coord2D
 * - a: Coord2D
 * - b: Coord2D
 * 输出：
 * - 返回值: Projection | null
 */
export function projectPointToSegment(p: Coord2D, a: Coord2D, b: Coord2D): Projection | null {
  const apX = p[0] - a[0];
  const apY = p[1] - a[1];
  const abX = b[0] - a[0];
  const abY = b[1] - a[1];
  const ABLen2 = abX ** 2 + abY ** 2;
  if (ABLen2 === 0) return null;

  const dAB = Math.sqrt(ABLen2);
  let t = (apX * abX + apY * abY) / ABLen2;
  const t01 = Math.max(0, Math.min(1, t));
  t *= dAB;

  const nearest: Coord2D = [a[0] + t01 * abX, a[1] + t01 * abY];
  const dnearest = Math.sqrt((nearest[0] - p[0]) ** 2 + (nearest[1] - p[1]) ** 2);
  return { t, dAB, dnearest, nearest };
}

/**
 * 函数：resolveProjectionPlacement
 * 输入：
 * - projection: Projection
 * - segmentIndex: number
 * - nodes: string[]
 * - degree: CountMap
 * - stationId: string，稳定车站 ID，决定普通或特殊匹配半径
 * 输出：
 * - 返回值: ProjectionPlacement | null
 * 边界：半径边界不包含；一度端点纵向延伸仍为 250 米，不随特殊半径扩大。
 * 副作用：无。
 */
function resolveProjectionPlacement(
  projection: Projection,
  segmentIndex: number,
  nodes: string[],
  degree: CountMap,
  stationId: string,
): ProjectionPlacement | null {
  const eps = 1;
  let projeps = 1;
  const leftNode = nodes[segmentIndex - 1];
  const rightNode = nodes[segmentIndex];
  const leftEnd = segmentIndex === 1 && leftNode !== undefined && degree[leftNode] === 1;
  const rightEnd = segmentIndex === nodes.length - 1 && rightNode !== undefined && degree[rightNode] === 1;
  if (leftEnd || rightEnd) projeps = STATION_MATCH_RADIUS_METERS;

  const radius = getStationRadius(stationId);
  if (projection.t < -projeps || projection.t > projection.dAB + projeps || projection.dnearest >= radius) {
    return null;
  }

  if (eps <= projection.t && projection.t <= projection.dAB - eps) {
    return { type: 'middle', projdist: 0 };
  }
  if (leftEnd || projection.t < eps) {
    return { type: 'left', projdist: Math.max(0, -projection.t) };
  }
  return { type: 'right', projdist: Math.max(0, projection.t - projection.dAB) };
}

/**
 * 函数：applyInsertNodes
 * 输入：
 * - nodes: string[]
 * - insertNodes: Array<[number, number, string]>
 * 输出：
 * - 返回值: string[]
 */
function applyInsertNodes(nodes: string[], insertNodes: Array<[number, number, string]>): string[] {
  const fullNodes = [...nodes];
  insertNodes
    .slice()
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))
    .reverse()
    .forEach(([idx, _t, newId]) => {
      fullNodes.splice(idx, 0, newId);
    });
  return fullNodes;
}

/**
 * 函数：splitWayBySplitNodes
 * 输入：
 * - way: WayNodeIdRecord
 * - fullNodes: string[]
 * - splitNodes: Set<string>
 * 输出：
 * - 返回值: WayNodeIdRecord[]
 */
function splitWayBySplitNodes(way: WayNodeIdRecord, fullNodes: string[], splitNodes: Set<string>): WayNodeIdRecord[] {
  if (splitNodes.size === 0) {
    return [{ ...way, id: String(way.id), nodes: fullNodes }];
  }

  const parts: WayNodeIdRecord[] = [];
  let start = 0;
  let index = 65;
  for (let i = 1; i < fullNodes.length; i++) {
    const node = fullNodes[i];
    if ((node !== undefined && splitNodes.has(node)) || i === fullNodes.length - 1) {
      parts.push({
        ...way,
        id: `${way.id}_${String.fromCharCode(index++)}`,
        nodes: fullNodes.slice(start, i + 1),
      });
      start = i;
    }
  }
  return parts;
}

/**
 * 函数：collectSegmentStations
 * 输入：
 * - nodes: string[]
 * - segmentIndex: number
 * - closeNodes: NodeNearStationMap
 * 输出：
 * - 返回值: Set<string>
 */
function collectSegmentStations(
  nodes: string[],
  segmentIndex: number,
  closeNodes: NodeNearStationMap
): Set<string> {
  return new Set([
    ...(nodes[segmentIndex - 1] === undefined ? [] : closeNodes[nodes[segmentIndex - 1]!] || []),
    ...(nodes[segmentIndex] === undefined ? [] : closeNodes[nodes[segmentIndex]!] || []),
  ]);
}

/**
 * 函数：resolveStationProjection
 * 输入：
 * - station: string
 * - segmentIndex: number
 * - nodes: string[]
 * - stationLoc: StationLocMap
 * - coordinates: CoordMap
 * - degree: CountMap
 * - radiusStationId: string，候选的稳定车站 ID，默认使用 station
 * 输出：
 * - 返回值: StationProjectionResult | null
 */
function resolveStationProjection(
  station: string,
  segmentIndex: number,
  nodes: string[],
  stationLoc: StationLocMap,
  coordinates: CoordMap,
  degree: CountMap,
  radiusStationId: string = station,
): StationProjectionResult | null {
  const p = stationLoc[station];
  const leftNode = nodes[segmentIndex - 1];
  const rightNode = nodes[segmentIndex];
  const a = leftNode === undefined ? undefined : coordinates[leftNode];
  const b = rightNode === undefined ? undefined : coordinates[rightNode];
  if (!p || !a || !b) {
    return null;
  }

  const projection = projectPointToSegment(p, a, b);
  if (!projection) {
    return null;
  }

  const placement = resolveProjectionPlacement(
    projection,
    segmentIndex,
    nodes,
    degree,
    radiusStationId,
  );
  if (!placement) {
    return null;
  }

  return { projection, placement };
}

/**
 * 功能：把按稳定车站 ID 分组的 OSM station 候选展开为候选坐标与车站身份索引。
 * 输入：所有时刻表车站对应的 OSM station 候选。
 * 输出：候选坐标和候选对应的稳定车站 ID；重复候选 ID 采用最后一次记录。
 * 边界：OSM 候选 ID 不能用于匹配站点半径，必须使用其所属车站 ID。
 * 副作用：无。
 */
function buildStationCandidateLocations(
  stationCandidates: StationCandidatesMap
): { candidateLocations: StationLocMap; candidateStationIds: Record<string, string> } {
  const candidateLocations: StationLocMap = {};
  const candidateStationIds: Record<string, string> = {};
  for (const [stationId, candidates] of Object.entries(stationCandidates)) {
    for (const [candidateId, position] of candidates) {
      candidateLocations[candidateId] = position;
      candidateStationIds[candidateId] = stationId;
    }
  }
  return { candidateLocations, candidateStationIds };
}

/**
 * 功能：取得只读探测在 way 上实际会使用的标记点坐标。
 * 输入：投影结果、way 节点、线段位置和节点坐标。
 * 输出：线段内部返回投影点；端点放置返回对应端点坐标；坐标缺失时回退投影点。
 * 副作用：无。
 */
function getProjectionMarkerCoordinate(
  resolvedProjection: StationProjectionResult,
  nodes: string[],
  segmentIndex: number,
  coordinates: CoordMap
): Coord2D {
  if (resolvedProjection.placement.type === 'middle') {
    return resolvedProjection.projection.nearest;
  }
  const nodeId = selectBoundaryNode(
    resolvedProjection.placement.type,
    nodes,
    segmentIndex
  );
  return coordinates[nodeId] || resolvedProjection.projection.nearest;
}

/**
 * 功能：为一个候选保留同一 way 上距离最近的只读标记点。
 * 输入：候选的 way 标记索引和新标记。
 * 输出：无。
 * 副作用：会更新传入 Map；不会修改铁路 way。
 */
function updateCandidateWayMarker(
  markersByWay: Map<string, StationWayMarker>,
  marker: StationWayMarker
): void {
  const previous = markersByWay.get(marker.wayId);
  if (!previous || marker.distance < previous.distance) {
    markersByWay.set(marker.wayId, marker);
  }
}

/**
 * 功能：让全部 OSM station 候选在铁路 way 上进行一次只读投影探测。
 * 输入：按站名分组的候选、原始铁路 way 和节点坐标，以及可选原始图只读空间上下文。
 * 输出：按候选 ID 保存的标记点；每条 way 只保留最近标记，并汇总为候选线路名集合。
 * 边界：使用正式挂轨相同的 5km 粗筛、投影半径和端点放宽规则。
 * 副作用：无；不会插入节点、拆分或修改 way。
 */
export function collectStationCandidateWayMarkers(
  stationCandidates: StationCandidatesMap,
  ways: WayNodeIdRecord[],
  coordinates: CoordMap,
  spatialContext: StationSpatialContext = createStationSpatialContext(ways, coordinates),
): StationWayMarkerMap {
  const { candidateLocations, candidateStationIds } = buildStationCandidateLocations(stationCandidates);
  const markersByCandidateAndWay: Record<string, Map<string, StationWayMarker>> = {};
  for (const candidateId of Object.keys(candidateLocations)) {
    markersByCandidateAndWay[candidateId] = new Map();
  }

  const closePairs = spatialContext.findClosePairs(candidateLocations);
  const closeCandidatesByNode = buildCloseNodeMap(closePairs);
  const degree = spatialContext.degree;

  for (const way of ways) {
    const nodes = way.nodes;
    const wayId = String(way.id);
    const wayName = getNamedRailwayName(way.tags);
    for (let segmentIndex = 1; segmentIndex < nodes.length; segmentIndex += 1) {
      const candidateIds = collectSegmentStations(nodes, segmentIndex, closeCandidatesByNode);
      for (const candidateId of candidateIds) {
        const resolvedProjection = resolveStationProjection(
          candidateId,
          segmentIndex,
          nodes,
          candidateLocations,
          coordinates,
          degree,
          candidateStationIds[candidateId] ?? candidateId,
        );
        if (!resolvedProjection) continue;

        const marker: StationWayMarker = {
          wayId,
          coordinate: getProjectionMarkerCoordinate(
            resolvedProjection,
            nodes,
            segmentIndex,
            coordinates
          ),
          distance: resolvedProjection.projection.dnearest,
        };
        if (wayName !== undefined) marker.wayName = wayName;
        updateCandidateWayMarker(markersByCandidateAndWay[candidateId]!, marker);
      }
    }
  }

  return Object.fromEntries(
    Object.entries(markersByCandidateAndWay).map(([candidateId, markersByWay]) => [
      candidateId,
      Array.from(markersByWay.values()).sort((first, second) => (
        first.wayId < second.wayId ? -1 : first.wayId > second.wayId ? 1 : 0
      )),
    ])
  );
}

/**
 * 函数：createMiddleNodeForProjection
 * 输入：
 * - segmentIndex: number
 * - projection: Projection
 * - nodeCreateCnt: number
 * 输出：
 * - 返回值: MiddleNodeCreateResult
 */
function createMiddleNodeForProjection(
  segmentIndex: number,
  projection: Projection,
  nodeCreateCnt: number
): MiddleNodeCreateResult {
  const nodeId = `na${nodeCreateCnt}`;
  const createdNode: NodeTuple = [
    nodeId,
    [
      Number(projection.nearest[0].toFixed(1)),
      Number(projection.nearest[1].toFixed(1)),
    ],
  ];
  return {
    nodeId,
    nextNodeCreateCnt: nodeCreateCnt + 1,
    insertNode: [segmentIndex, projection.t, nodeId],
    createdNode,
  };
}

/**
 * 函数：selectBoundaryNode
 * 输入：
 * - placementType: 'left' | 'right'
 * - nodes: string[]
 * - segmentIndex: number
 * 输出：
 * - 返回值: string
 */
function selectBoundaryNode(placementType: 'left' | 'right', nodes: string[], segmentIndex: number): string {
  return placementType === 'left'
    ? nodes[segmentIndex - 1] || ''
    : nodes[segmentIndex] || '';
}

/**
 * 函数：updateBestStationCandidate
 * 输入：
 * - bestByStation: StationCandidateBestMap
 * - station: string
 * - candidate: StationCandidateInternal
 * 输出：
 * - 返回值: void
 */
function updateBestStationCandidate(
  bestByStation: StationCandidateBestMap,
  station: string,
  candidate: StationCandidateInternal
): void {
  if (!bestByStation[station] || bestByStation[station].dnearest > candidate.dnearest) {
    bestByStation[station] = candidate;
  }
}

/**
 * 函数：toStationEntries
 * 输入：
 * - bestByStation: StationCandidateBestMap
 * 输出：
 * - 返回值: Array<[string, StationNodeCandidate]>
 */
function toStationEntries(bestByStation: StationCandidateBestMap): Array<[string, StationNodeCandidate]> {
  return Object.entries(bestByStation).map(([station, info]) => {
    const candidate: StationNodeCandidate = {
      nodeId: info.nodeId,
      projdist: info.projdist,
    };
    if (info.wayName !== undefined) candidate.wayName = info.wayName;
    return [station, candidate];
  });
}

/**
 * 函数：processWayForStations
 * 功能：
 * - 将单条 `way` 与附近车站做几何投影匹配，生成站点挂接候选并按需插入/复用节点。
 * - 按拆分点切分原 `way`，返回拆分后的边、站点候选和新增节点信息。
 * 副作用：
 * - 无（不直接修改入参，返回新结构供上层汇总）。
 * 输入：
 * - way: WayNodeIdRecord
 * - closeNodes: NodeNearStationMap
 * - stationLoc: StationLocMap
 * - coordinates: CoordMap
 * - degree: CountMap
 * - nodeCreateCnt: number
 * 输出：
 * - 返回值: WayStationProcessResult
 */
export function processWayForStations(
  way: WayNodeIdRecord,
  closeNodes: NodeNearStationMap,
  stationLoc: StationLocMap,
  coordinates: CoordMap,
  degree: CountMap,
  nodeCreateCnt: number
): WayStationProcessResult {
  const nodes = [...way.nodes];
  const insertNodes: Array<[number, number, string]> = [];
  const splitNodes = new Set<string>();
  const wayName = getNamedRailwayName(way.tags);
  const bestByStation: StationCandidateBestMap = {};
  const createdNodes: NodeTuple[] = [];

  let nextNodeCreateCnt = nodeCreateCnt;
  let nodeUpdateCnt = 0;

  for (let i = 1; i < nodes.length; i++) {
    const nearStations = collectSegmentStations(nodes, i, closeNodes);
    for (const station of nearStations) {
      const resolvedProjection = resolveStationProjection(
        station,
        i,
        nodes,
        stationLoc,
        coordinates,
        degree
      );
      if (!resolvedProjection) continue;
      const { projection, placement } = resolvedProjection;

      let nodeId: string;
      if (placement.type === 'middle') {
        const middleNode = createMiddleNodeForProjection(i, projection, nextNodeCreateCnt);
        nodeId = middleNode.nodeId;
        nextNodeCreateCnt = middleNode.nextNodeCreateCnt;
        insertNodes.push(middleNode.insertNode);
        splitNodes.add(nodeId);
        createdNodes.push(middleNode.createdNode);
      } else if (placement.type === 'left' || placement.type === 'right') {
        nodeId = selectBoundaryNode(placement.type, nodes, i);
        splitNodes.add(nodeId);
        nodeUpdateCnt++;
      } else {
        continue;
      }

      const candidate: StationCandidateInternal = {
        nodeId,
        dnearest: projection.dnearest,
        projdist: placement.projdist,
      };
      if (wayName !== undefined) candidate.wayName = wayName;
      updateBestStationCandidate(bestByStation, station, candidate);
    }
  }

  const stationEntries = toStationEntries(bestByStation);
  const fullNodes = applyInsertNodes(nodes, insertNodes);
  const ways = splitWayBySplitNodes(way, fullNodes, splitNodes);

  return { ways, stationEntries, createdNodes, nextNodeCreateCnt, nodeUpdateCnt };
}

// 车站坐标与显示间距

/**
 * 函数：buildStationMaps
 * 输入：
 * - stationCandidates: StationCandidatesMap
 * 输出：
 * - 返回值: StationMapBuildResult
 */
function buildStationMaps(stationCandidates: StationCandidatesMap): StationMapBuildResult {
  const stationId: StationIdMap = {};
  const stationLoc: StationLocMap = {};
  const stationNames: string[] = [];

  for (const [name, candidates] of Object.entries(stationCandidates)) {
    if (candidates.length === 0) continue;
    const candidate = candidates[0]!;
    stationId[name] = candidate[0];
    stationLoc[name] = candidate[1];
    stationNames.push(name);
  }

  return { stationId, stationLoc, stationNames };
}

/**
 * 函数：calculateStationDisplayDistance
 * 输入：
 * - stationNames: string[]
 * - stationLoc: StationLocMap
 * - stationsTrainCount: CountMap
 * 输出：
 * - 返回值: StationDisplayDistanceMap
 */
function calculateStationDisplayDistance(
  stationNames: string[],
  stationLoc: StationLocMap,
  stationsTrainCount: CountMap
): StationDisplayDistanceMap {
  const stationDisplayDistance: StationDisplayDistanceMap = {};
  for (const name of stationNames) {
    stationDisplayDistance[name] = -1;
  }
  const stationWithRank = stationNames
    .filter((name) => (stationsTrainCount[name] || 0) > 0)
    .map((name): [string, Coord2D | undefined] => [name, stationLoc[name]])
    .filter((entry): entry is [string, Coord2D] => Boolean(entry[1]))
    .sort((a, b) => (stationsTrainCount[b[0]] || 0) - (stationsTrainCount[a[0]] || 0));

  for (let i = 0; i < stationWithRank.length; i++) {
    const currentStation = stationWithRank[i]!;
    let minDistance = 10000;
    for (let j = 0; j < i; j++) {
      const dist = calculateDistance(...currentStation[1], ...stationWithRank[j]![1]);
      minDistance = Math.min(minDistance, dist);
    }
    stationDisplayDistance[currentStation[0]] = minDistance;
  }
  return stationDisplayDistance;
}

/**
 * 函数：getStationLoc
 * 功能：
 * - 依据 OSM 站点与客运站名匹配关系，解析每个客运站的唯一节点坐标和展示优先级距离。
 * 副作用：
 * - 无（返回规范化后的站点集合与映射结果，不直接修改入参）。
 * - 追加“未匹配站点”诊断，不写控制台。
 * 输入：
 * - stations: StationMap
 * - ways: WayNodeIdRecord[]
 * - coordinates: CoordMap
 * - passengerContext: StationPassengerContext（本次客运统计）
 * - spatialContext: StationSpatialContext（可选的原始图只读索引）
 * 输出：
 * - 返回值: StationLocContext
 */
export function getStationLoc(
  stations: StationMap,
  ways: WayNodeIdRecord[],
  coordinates: CoordMap,
  passengerContext: StationPassengerContext,
  spatialContext: StationSpatialContext = createStationSpatialContext(ways, coordinates),
  diagnostics: string[] = [],
): StationLocContext {
  const { stationsWithPassenger, nearStations, stationTrainCountsByMode } = passengerContext;
  const stationCandidates = collectStationCandidates(stations, stationsWithPassenger);
  const stationNotFound = listMissingStations(stationCandidates);
  diagnostics.push(`${stationNotFound.length} stations not found or invalid in OSM data: ${stationNotFound}`);

  const markersByCandidate = collectStationCandidateWayMarkers(
    stationCandidates,
    ways,
    coordinates,
    spatialContext,
  );
  const resolvedCandidates = resolveConflictStations(
    stationCandidates,
    nearStations,
    markersByCandidate
  );
  const { stationId, stationLoc, stationNames } = buildStationMaps(resolvedCandidates);
  const stationDisplayDistances = {
    display_all: calculateStationDisplayDistance(stationNames, stationLoc, stationTrainCountsByMode.display_all),
    display_highspeed: calculateStationDisplayDistance(stationNames, stationLoc, stationTrainCountsByMode.display_highspeed),
    display_local: calculateStationDisplayDistance(stationNames, stationLoc, stationTrainCountsByMode.display_local),
  };

  return {
    stations,
    stationId,
    stationLoc,
    stationDisplayDistances,
  };
}

/**
 * 函数：getLength
 * 功能：
 * - 计算每条 `way` 的总里程（公里），并写入 `way.len`。
 * 副作用：
 * - 无（返回带 `len` 的新 `ways` 数组，不直接修改入参数组）。
 * 输入：
 * - ways: WayNodeIdRecord[]
 * - coordinates: CoordMap
 * 输出：
 * - 返回值: WayNodeIdRecord[]
 */
export function getLength(ways: WayNodeIdRecord[], coordinates: CoordMap): WayNodeIdRecord[] {
  return ways.map((way) => {
    const nodes = way.nodes;
    let dist = 0;
    for (let i = 1; i < nodes.length; i++) {
      const previousCoord = coordinates[nodes[i - 1]!];
      const currentCoord = coordinates[nodes[i]!];
      if (!previousCoord || !currentCoord) continue;
      const [lat1, lon1] = previousCoord;
      const [lat2, lon2] = currentCoord;
      dist += calculateDistance(lat1, lon1, lat2, lon2);
    }
    return {
      ...way,
      len: Number(dist.toFixed(3)),
    };
  });
}

/**
 * 函数：applyStationCityNames
 * 功能：
 * - 将 `trains-0.json` 停站中的城市名写回 OSM station 对象。
 * 副作用：
 * - 无（返回新 `stations` 对象，不直接修改入参）。
 * 输入：
 * - stations: StationMap
 * - stationCityNames: Record<string, string>
 * 输出：
 * - 返回值: StationMap
 */
export function applyStationCityNames(stations: StationMap, stationCityNames: Record<string, string>): StationMap {
  if (!stationCityNames || Object.keys(stationCityNames).length === 0) {
    return stations;
  }

  return Object.fromEntries(
    Object.entries(stations).map(([id, station]) => {
      const cityName = stationCityNames[station.id] || station.cityName;
      return cityName ? [id, { ...station, cityName }] : [id, station];
    })
  );
}

// 站台轮廓关联

/**
 * 功能：判断轮廓线上是否存在距车站标记点小于半径的点。
 * 输入：绝对坐标折线、车站标记坐标和正半径。
 * 输出：任一线段（含端点）进入半径时返回 true，不按面积包含关系判断。
 * 边界与异常：少于两个点或非正半径返回 false；零长线段按端点距离判断。
 * 副作用：无。
 */
export function isPlatformOutlineWithinRadius(outline: Coord2D[], position: Coord2D, radius: number): boolean {
  if (outline.length < 2 || !(radius > 0)) return false;
  for (let index = 1; index < outline.length; index++) {
    const a = outline[index - 1]!;
    const b = outline[index]!;
    const projection = projectPointToSegment(position, a, b);
    const distance = projection?.dnearest ?? Math.hypot(a[0] - position[0], a[1] - position[1]);
    if (distance < radius) return true;
  }
  return false;
}

/**
 * 功能：只按轮廓距离把站台挂到车站，不使用站台名称或 stop_area 名称。
 * 输入：车站集合与独立站台候选；候选省略时按旧数据保持车站原样。
 * 输出：包含半径内站台轮廓的新车站集合；没有匹配的站不写空数组。
 * 边界与异常：同一站台可匹配多个邻近站；空间网格只缩小候选，不改变距离规则。
 * 副作用：无；不修改输入车站和候选。
 */
export function attachPlatformOutlinesToStations(
  stations: StationMap,
  platforms: PlatformOutline[] | undefined,
): StationMap {
  if (platforms === undefined) return stations;
  const nextStations: StationMap = {};
  const grid = new Map<string, string[]>();
  const cellSize = MAX_STATION_MATCH_RADIUS_METERS;
  for (const [id, station] of Object.entries(stations)) {
    const nextStation = { ...station };
    delete nextStation.platformOutlines;
    nextStations[id] = nextStation;
    const cell = `${Math.floor(station.pos[0] / cellSize)},${Math.floor(station.pos[1] / cellSize)}`;
    const stationIds = grid.get(cell) || [];
    stationIds.push(id);
    grid.set(cell, stationIds);
  }
  for (const platform of platforms) {
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const outline of platform.outlines) {
      for (const [x, y] of outline) {
        bounds[0] = Math.min(bounds[0]!, x);
        bounds[1] = Math.min(bounds[1]!, y);
        bounds[2] = Math.max(bounds[2]!, x);
        bounds[3] = Math.max(bounds[3]!, y);
      }
    }
    const minX = Math.floor((bounds[0]! - cellSize) / cellSize);
    const maxX = Math.floor((bounds[2]! + cellSize) / cellSize);
    const minY = Math.floor((bounds[1]! - cellSize) / cellSize);
    const maxY = Math.floor((bounds[3]! + cellSize) / cellSize);
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (const id of grid.get(`${x},${y}`) || []) {
          const station = nextStations[id]!;
          const matchingOutlines = platform.outlines.filter((outline) => (
            isPlatformOutlineWithinRadius(outline, station.pos, getStationRadius(station.id))
          ));
          if (matchingOutlines.length > 0) (station.platformOutlines ||= []).push(...matchingOutlines);
        }
      }
    }
  }
  return nextStations;
}

// 正式挂轨与线路拆分

const comparePriorityEntries = (a: PriorityEntry, b: PriorityEntry): boolean => a[0] < b[0];

/**
 * 函数：trimStationCandidates
 * 输入：
 * - stationNodes: StationNodeCandidatesMap
 * 输出：
 * - 返回值: StationNodeLiteMap
 */
function trimStationCandidates(stationNodes: StationNodeCandidatesMap): StationNodeLiteMap {
  return Object.fromEntries(
    Object.entries(stationNodes).map(([station, nodes]) => {
      const minProjdist = nodes.reduce((min, item) => Math.min(min, item.projdist ?? Infinity), Infinity);
      const filtered = minProjdist === Infinity
        ? nodes
        : nodes.filter((item) => (item.projdist ?? Infinity) <= minProjdist + 10);
      return [station, filtered.map(({ nodeId, wayName }) => {
        const item: { nodeId: string, wayName?: string } = { nodeId };
        if (wayName !== undefined) item.wayName = wayName;
        return item;
      })];
    })
  );
}

/**
 * 函数：buildWayGraph
 * 输入：
 * - ways: WayNodeIdRecord[]
 * 输出：
 * - 返回值: WayGraph
 */
function buildWayGraph(ways: WayNodeIdRecord[]): WayGraph {
  const graph: WayGraph = {};
  for (const way of ways) {
    const nodes = way.nodes;
    if (nodes.length < 2) continue;
    if (typeof way.len !== 'number') {
      throw new Error(`Way ${String(way.id)} must have numeric len before building graph.`);
    }
    const startNode = nodes[0]!;
    const endNode = nodes[nodes.length - 1]!;
    const wayName = getNamedRailwayName(way.tags);
    graph[startNode] = graph[startNode] || [];
    graph[endNode] = graph[endNode] || [];
    graph[startNode]!.push([endNode, wayName, way.len]);
    graph[endNode]!.push([startNode, wayName, way.len]);
  }
  return graph;
}

/**
 * 函数：buildStationWayNameIndex
 * 输入：
 * - stationNodes: StationNodeLiteMap
 * 输出：
 * - 返回值: StationNodeWayNameMap
 */
function buildStationWayNameIndex(stationNodes: StationNodeLiteMap): StationNodeWayNameMap {
  const stationNodesWithWayName: StationNodeWayNameMap = {};
  for (const station of Object.keys(stationNodes)) {
    for (const { nodeId, wayName } of stationNodes[station] || []) {
      if (wayName) {
        stationNodesWithWayName[nodeId] = [station, wayName];
      }
    }
  }
  return stationNodesWithWayName;
}

/**
 * 函数：createWayNameResolver
 * 功能：
 * - 构建一个按图搜索的线路名解析器：当站点候选缺少线路名时，用邻近已知节点推断。
 * 副作用：
 * - 无（返回纯查询函数）。
 * 输入：
 * - graph: WayGraph
 * - stationNodesWithWayName: StationNodeWayNameMap
 * 输出：
 * - 返回值: (nodeId: string) => string | [string, string] | null
 */
function createWayNameResolver(
  graph: WayGraph,
  stationNodesWithWayName: StationNodeWayNameMap
): (nodeId: string) => string | [string, string] | null {
  return (nodeId: string): string | [string, string] | null => {
    const maxdist = 2;
    const Q = new FastPriorityQueue<PriorityEntry>(comparePriorityEntries);
    const dist: Record<string, number> = {};
    let nearestWayName: string | [string, string] | null = null;

    Q.add([0, [nodeId, 0]]);
    while (!Q.isEmpty()) {
      const polled = Q.poll();
      if (!polled) break;
      const [, currentState] = polled;
      const [curNode, curDist] = currentState;
      if (curNode && stationNodesWithWayName[curNode]) return stationNodesWithWayName[curNode];

      for (const [nextNode, wayName, edgeLen] of (graph[curNode] || [])) {
        if (!nearestWayName && wayName) {
          nearestWayName = wayName;
        }
        const newDist = curDist + edgeLen;
        if (!newDist || newDist > maxdist) continue;
        if (!dist[nextNode] || dist[nextNode] > newDist) {
          dist[nextNode] = newDist;
          Q.add([newDist, [nextNode, newDist]]);
        }
      }
    }

    return nearestWayName;
  };
}

/**
 * 函数：matchSpecialStationRule
 * 输入：
 * - station: string
 * - wayName: string | [string, string]
 * - specialRules: Record<string, string>
 * 输出：
 * - 返回值: boolean
 */
function matchSpecialStationRule(
  station: string,
  wayName: string | [string, string],
  specialRules: Record<string, string>,
): boolean {
  let accept = true;
  if (specialRules[station]) {
    const rules = specialRules[station].split(',');
    for (const rule of rules) {
      if (rule === '-' || rule === '+') {
        accept = (rule === '+');
        break;
      }
      if (rule.slice(1) === wayName) {
        accept = (rule[0] === '+');
        break;
      }
    }
  }
  return accept;
}

/**
 * 函数：buildStationNodeSets
 * 功能：
 * - 对每个车站候选节点按特殊线路规则过滤，并生成最终节点集合。
 * 副作用：
 * - 追加“无候选节点/过滤后为空”的诊断，不写控制台。
 * 输入：
 * - stationNodes: StationNodeLiteMap
 * - resolveWayName: (nodeId: string) => string | [string, string] | null
 * - specialRules: Record<string, string>
 * 输出：
 * - 返回值: StationNodeSetMap
 */
function buildStationNodeSets(
  stationNodes: StationNodeLiteMap,
  resolveWayName: (nodeId: string) => string | [string, string] | null,
  specialRules: Record<string, string>,
  diagnostics: string[],
): StationNodeSetMap {
  const stationNodeSets: StationNodeSetMap = {};
  for (const station of Object.keys(stationNodes)) {
    const nodes = stationNodes[station] || [];
    if (nodes.length === 0) {
      diagnostics.push(`Station ${station} has no node`);
    }

    const filtered = nodes.filter((item) => {
      const { nodeId } = item;
      let resolvedWayName: string | [string, string] | undefined = item.wayName;
      if (!resolvedWayName || (
        typeof resolvedWayName === 'string'
        && isUnnamedRailway({ name: resolvedWayName })
      )) {
        resolvedWayName = resolveWayName(nodeId) ?? undefined;
        if (!resolvedWayName) return true;
      }
      return matchSpecialStationRule(station, resolvedWayName, specialRules);
    });

    const nodeSet = new Set(filtered.map((item) => item.nodeId));
    if (nodeSet.size === 0) {
      diagnostics.push(`Station ${station} has no node after filtering`);
    }
    stationNodeSets[station] = nodeSet;
  }
  return stationNodeSets;
}

/**
 * 函数：createStationNodeBuckets
 * 输入：
 * - stationLoc: StationLocMap
 * 输出：
 * - 返回值: StationNodeCandidatesMap
 */
function createStationNodeBuckets(stationLoc: StationLocMap): StationNodeCandidatesMap {
  const stationNodes: StationNodeCandidatesMap = {};
  for (const station of Object.keys(stationLoc)) {
    stationNodes[station] = [];
  }
  return stationNodes;
}

/**
 * 函数：appendStationEntriesToBuckets
 * 输入：
 * - stationNodes: StationNodeCandidatesMap
 * - stationEntries: Array<[string, StationNodeCandidate]>
 * 输出：
 * - 返回值: StationNodeCandidatesMap
 */
function appendStationEntriesToBuckets(
  stationNodes: StationNodeCandidatesMap,
  stationEntries: Array<[string, StationNodeCandidate]>
): StationNodeCandidatesMap {
  for (const [station, info] of stationEntries) {
    if (!stationNodes[station]) {
      stationNodes[station] = [];
    }
    stationNodes[station].push(info);
  }
  return stationNodes;
}

/**
 * 函数：prepareStationConnectionContext
 * 输入：
 * - spatialContext: StationSpatialContext（本次原始图的只读索引）
 * - stationLoc: StationLocMap
 * 输出：
 * - 返回值: StationConnectionContext
 */
function prepareStationConnectionContext(
  spatialContext: StationSpatialContext,
  stationLoc: StationLocMap
): StationConnectionContext {
  const closePairs = spatialContext.findClosePairs(stationLoc);
  return {
    closeNodes: buildCloseNodeMap(closePairs),
    degree: spatialContext.degree,
  };
}

/**
 * 函数：accumulateStationConnectionsByWays
 * 输入：
 * - ways: WayNodeIdRecord[]
 * - closeNodes: NodeNearStationMap
 * - stationLoc: StationLocMap
 * - coordinates: CoordMap
 * - degree: CountMap
 * 输出：
 * - 返回值: StationConnectionState
 */
function accumulateStationConnectionsByWays(
  ways: WayNodeIdRecord[],
  closeNodes: NodeNearStationMap,
  stationLoc: StationLocMap,
  coordinates: CoordMap,
  degree: CountMap
): StationConnectionState {
  const initialState: StationConnectionState = {
    nodeCreateCnt: 0,
    nodeUpdateCnt: 0,
    createdNodes: [],
    newWays: [],
    stationNodes: createStationNodeBuckets(stationLoc),
  };

  return ways.reduce((state, way) => {
    const result = processWayForStations(way, closeNodes, stationLoc, coordinates, degree, state.nodeCreateCnt);
    state.nodeCreateCnt = result.nextNodeCreateCnt;
    state.nodeUpdateCnt += result.nodeUpdateCnt;
    state.createdNodes.push(...result.createdNodes);
    state.newWays.push(...result.ways);
    appendStationEntriesToBuckets(state.stationNodes, result.stationEntries);
    return state;
  }, initialState);
}

/**
 * 函数：resolveStationNodeSets
 * 输入：
 * - stationNodes: StationNodeLiteMap
 * - ways: WayNodeIdRecord[]
 * - specialRules: Record<string, string>
 * 输出：
 * - 返回值: StationNodeSetMap
 */
function resolveStationNodeSets(
  stationNodes: StationNodeLiteMap,
  ways: WayNodeIdRecord[],
  specialRules: Record<string, string>,
  diagnostics: string[],
): StationNodeSetMap {
  const graph = buildWayGraph(ways);
  const stationNodesWithWayName = buildStationWayNameIndex(stationNodes);
  const resolveWayName = createWayNameResolver(graph, stationNodesWithWayName);
  return buildStationNodeSets(stationNodes, resolveWayName, specialRules, diagnostics);
}

/**
 * 函数：normalizeStationDisplayValue
 * 功能：
 * - 将站点显示距离规范为可序列化整数；无效值统一回退到 `-1`。
 * 副作用：无。
 * @param {number | undefined} value
 * @returns {number}
 */
function normalizeStationDisplayValue(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return -1;
  return Math.round(value);
}

/**
 * 函数：applyStationNodeSetsToStations
 * 功能：
 * - 将筛选后的站点节点集合与多套展示距离写回站点对象。
 * 副作用：
 * - 无（返回新 `stations` 对象，不直接修改入参）。
 * 输入：
 * - stations: StationMap
 * - stationNodeSets: StationNodeSetMap
 * - stationId: StationIdMap
 * - stationDisplayDistances: StationDisplayDistanceByMode
 * 输出：
 * - 返回值: StationMap
 */
function applyStationNodeSetsToStations(
  stations: StationMap,
  stationNodeSets: StationNodeSetMap,
  stationId: StationIdMap,
  stationDisplayDistances: StationDisplayDistanceByMode
): StationMap {
  const nextStations: StationMap = {};
  for (const [id, station] of Object.entries(stations)) {
    nextStations[id] = { ...station };
  }
  for (const [station, nodesSet] of Object.entries(stationNodeSets)) {
    const id = stationId[station];
    if (!id || !nextStations[id]) continue;
    nextStations[id].nodes = Array.from(nodesSet);
    nextStations[id].display_all = normalizeStationDisplayValue(stationDisplayDistances.display_all[station]);
    nextStations[id].display_highspeed = normalizeStationDisplayValue(stationDisplayDistances.display_highspeed[station]);
    nextStations[id].display_local = normalizeStationDisplayValue(stationDisplayDistances.display_local[station]);
    nextStations[id].display = nextStations[id].display_all;
  }
  return nextStations;
}

/**
 * 函数：connectStationToNodes
 * 功能：
 * - 执行“车站挂接到轨道节点”的完整流程：候选收集、边拆分、图构建、规则过滤与结果回写。
 * 副作用：
 * - 追加挂接统计诊断，不写控制台。
 * 输入：
 * - currentData: ProcessData2
 * - stationContext: StationContext
 * - spatialContext: StationSpatialContext（可选；必须对应本次未改动的原始图）
 * 输出：
 * - 返回值: ProcessData2
 */
export function connectStationToNodes(currentData: ProcessData2, stationContext: StationContext, spatialContext?: StationSpatialContext, diagnostics: string[] = []): ProcessData2 {
  const { stationId, stationLoc, stationDisplayDistances } = stationContext;
  const coordinates = Object.fromEntries(currentData.nodes);
  const originalGraphContext = spatialContext || createStationSpatialContext(currentData.ways, coordinates);
  const { closeNodes, degree } = prepareStationConnectionContext(originalGraphContext, stationLoc);
  const connection = accumulateStationConnectionsByWays(
    currentData.ways,
    closeNodes,
    stationLoc,
    coordinates,
    degree
  );

  const nodes = [...currentData.nodes, ...connection.createdNodes];
  const trimmedStationNodes = trimStationCandidates(connection.stationNodes);

  Object.assign(coordinates, Object.fromEntries(nodes));
  const ways = getLength(connection.newWays, coordinates);
  const stationNodeSets = resolveStationNodeSets(trimmedStationNodes, ways, SPECIAL_STATION_RULES, diagnostics);
  const stations = applyStationNodeSetsToStations(
    currentData.stations,
    stationNodeSets,
    stationId,
    stationDisplayDistances
  );

  diagnostics.push(`Connected ${connection.nodeUpdateCnt} nodes to near station and Created ${connection.nodeCreateCnt} nodes`);
  return {
    ...currentData,
    nodes,
    ways,
    stations,
  };
}

// 站点轮廓筛选

/**
 * 功能：移除站区、站房和站台几何，保留站点名称、位置与线路图字段。
 * 输入：原始或已编码的车站记录。
 * 输出：不含轮廓字段的新记录；原记录没有轮廓时仍返回副本。
 * 副作用：无，不修改输入记录。
 */
export function withoutStationOutlines(station: StationRecord): StationRecord {
  const nextStation = { ...station };
  delete nextStation.buildingOutline;
  delete nextStation.trainStationBuildingOutlines;
  delete nextStation.relationOutlines;
  delete nextStation.trainStationBuildingRelationOutlines;
  delete nextStation.platformOutlines;
  return nextStation;
}

/**
 * 功能：仅为时刻表有客运停靠且已选中的 OSM 车站候选保留轮廓和站台。
 * 输入：车站字典、稳定站点 ID 到选中候选键的映射、各站客运停靠次数。
 * 输出：筛选几何后的新字典；未选中候选、无停靠记录和技术折返站均移除几何。
 * 副作用：无，不修改输入字典或记录；线路图节点保持原样。
 */
export function retainPassengerStationOutlines(
  stations: StationMap,
  stationIds: StationIdMap,
  passengerStopCounts: Record<string, number>,
): StationMap {
  return Object.fromEntries(Object.entries(stations).map(([key, station]) => {
    const isPassengerStation = (passengerStopCounts[station.id] || 0) > 0
      && stationIds[station.id] === key;
    return [key, isPassengerStation ? station : withoutStationOutlines(station)];
  }));
}

// 本阶段处理与命令行入口

/**
 * 函数：isProcessData2
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is ProcessData2
 */
function isProcessData2(value: unknown): value is ProcessData2 {
  return isRecord(value)
    && Array.isArray(value.nodes)
    && value.nodes.every(isNodeTuple)
    && Array.isArray(value.ways)
    && value.ways.every(isWayNodeIdRecord)
    && isStationMap(value.stations)
    && (value.platformOutlines === undefined || (Array.isArray(value.platformOutlines) && value.platformOutlines.every(isPlatformOutline)))
    && (value.metadata === undefined || isRecord(value.metadata));
}

/**
 * 函数：readProcessData2
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: ProcessData2
 */
function readProcessData2(filePath: string): ProcessData2 {
  const data = readJSON(filePath);
  if (!isProcessData2(data)) {
    throw new Error(`${filePath} must contain data-process-2 station graph data.`);
  }
  return data;
}

/**
 * 函数：readPassengerTrainSchedule
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: PassengerTrainScheduleMap
 */
function readPassengerTrainSchedule(filePath: string): PassengerTrainScheduleMap {
  const data = readJSON(filePath);
  if (!isPassengerTrainScheduleMap(data)) {
    throw new Error(`${filePath} must contain a passenger train schedule object.`);
  }
  return data;
}

/**
 * 功能：完成客运站候选、站台关联和挂轨，输出阶段 3 数据与诊断。
 * 输入：阶段 2 数据和原始时刻表；输出：本次调用独立的数据与诊断，空间上下文仅在调用内使用。
 * 副作用：只修改本次新建的结果，不读写文件或控制台；输入异常按计算函数传播。
 */
export function buildDataProcess3Output(
  inputData: ProcessData2,
  trainSchedule: PassengerTrainScheduleMap,
): { data: ProcessData2; diagnostics: string[] } {
  const diagnostics: string[] = [];
  const passengerContext = getStationsWithPassenger(trainSchedule, diagnostics);
  const { stationTrainCountsByMode, stationCityNames } = passengerContext;
  diagnostics.push(`${inputData.nodes.length} nodes`, `${inputData.ways.length} ways`);
  const coordinates = Object.fromEntries(inputData.nodes);
  const spatialContext = createStationSpatialContext(inputData.ways, coordinates);
  const stationContext = getStationLoc(
    inputData.stations,
    inputData.ways,
    coordinates,
    passengerContext,
    spatialContext,
    diagnostics,
  );
  const dataForConnection = {
    ...inputData,
    stations: attachPlatformOutlinesToStations(
      applyStationCityNames(stationContext.stations, stationCityNames),
      inputData.platformOutlines,
    ),
  };
  const outputData = connectStationToNodes(dataForConnection, stationContext, spatialContext, diagnostics);
  outputData.stations = retainPassengerStationOutlines(
    outputData.stations,
    stationContext.stationId,
    stationTrainCountsByMode.display_all,
  );
  delete outputData.platformOutlines;

  return { data: outputData, diagnostics };
}

/** 功能：读取和校验本项目输入，再打印诊断并写阶段结果；文件系统异常直接传播。 */
function runDataProcess2(projectName: string): void {
  console.log('\n\n>>> data-process-2.ts');
  const trainSchedule = readPassengerTrainSchedule(`${PROJECTS_DIRECTORY}/${projectName}/trains-0.json`);
  const inputData = readProcessData2(`${PROJECTS_DIRECTORY}/${projectName}/data-process-2.json`);
  const { data, diagnostics } = buildDataProcess3Output(inputData, trainSchedule);
  diagnostics.forEach((message) => console.log(message));
  writeJSON(`${PROJECTS_DIRECTORY}/${projectName}/data-process-3.json`, data);
}

/** 判断当前阶段是否由 CLI 直接执行；测试导入不会读取或写入项目数据。 */
function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  runDataProcess2(parseProjectName());
}
