/** 阶段之间实际共享的磁盘数据结构；不含运行时状态或 I/O。 */
import type { ShortestPathResult } from '../core/index.ts';

/** GTFS 和 RailGo 转换后的时刻表，停站时刻为绝对分钟。 */
export interface CrSourceTrain {
  name?: string;
  stops: Array<{ station: string; stationTelecode: string; arrive: number; leave: number }>;
  gtfsTripId?: string;
  railgoCode?: string;
  numberFull?: string[];
  rundays: string[];
  type?: string;
  car?: string;
  carOwner?: string;
  runner?: string;
  bureauName?: string;
  serviceType?: string;
}

export interface CrSourceStation {
  telecode: string;
  pinyin: string;
  pinyin_short: string;
  cityName: string;
}

export type Coord2D = [number, number];

export type NodeId = string | number;

export type WayId = string | number;

export type NodeTuple = [string, Coord2D];

export type WayTagMap = Record<string, string | number | boolean | undefined>;

export interface WayNodeIdRecord {
  id: WayId;
  nodes: string[];
  tags?: WayTagMap;
  len?: number;
}

export interface WaySegment {
  nodes?: Coord2D[] | number[];
  tag?: string;
}

export interface WayMergedRecord {
  id: WayId;
  tags: WayTagMap;
  endpos: Array<[NodeId, number]>;
  len: number;
  ways?: WaySegment[];
  segmentMaxspeeds?: Array<string | number | null>;
  segmentLengths?: number[];
  /** 与 `ways` 几何片段按索引一一对应的原始 OpenStreetMap way ID。 */
  osmWayIds?: number[];
  neighbour?: Array<string | number>;
  oneway?: number;
  del?: number;
}

/** 车站区域闭合环；预处理前段为绝对坐标，最终产物为扁平差分数组。 */
export type StationOutlineRing = Coord2D[] | number[];

/** 一个多边形：首环为外环，其余环为洞。 */
export type StationOutlinePolygon = StationOutlineRing[];

export interface StationRecord {
  /** 发布数据和时刻表共用的唯一站点 ID。 */
  id: string;
  /** 可重复的最终展示名称。 */
  name: string;
  networkId: string;
  pos: Coord2D;
  /** 车站建筑闭合轮廓；预处理前段为绝对坐标，最终产物为扁平差分数组。 */
  buildingOutline?: Coord2D[] | number[];
  /** 与车站同名且相距不超过 5 km 的 `building=train_station` way 轮廓。 */
  trainStationBuildingOutlines?: StationOutlineRing[];
  /** 与车站同名且相距不超过 5 km 的 `railway=station/halt` multipolygon。 */
  relationOutlines?: StationOutlinePolygon[];
  /** 与车站同名且相距不超过 5 km 的 `building=train_station` multipolygon。 */
  trainStationBuildingRelationOutlines?: StationOutlinePolygon[];
  /** 只按距离关联的站台轮廓；发布时使用扁平差分坐标。 */
  platformOutlines?: StationOutlineRing[];
  cityName?: string;
  nodes?: NodeId[];
  display?: number;
  display_all?: number;
  display_highspeed?: number;
  display_local?: number;
}

export type StationMap = Record<string, StationRecord>;

/** 待按车站半径筛选的站台；轮廓可为开放 way 或 multipolygon 的闭合环。 */
export interface PlatformOutline {
  id: string;
  outlines: Coord2D[][];
}

export interface TrainStop {
  station: string;
  stationId: string;
  arrive: string | number;
  leave: string | number;
  cityName?: string;
}

export interface TrainRecord {
  id: string;
  name: string;
  network: string;
  stops: TrainStop[];
  highSpeed?: boolean | number;
  route?: ShortestPathResult | null;
  /** 下载源可附加运营属性；标准化时保留这些字段。 */
  [key: string]: unknown;
}

export type TrainScheduleMap = Record<string, TrainRecord>;
