/**
 * core 共享领域类型定义。
 * 说明：
 * - 本文件仅描述与前端 UI 无关的铁路、线路、路径和车次领域结构。
 * - `src/` 与 `preprocess/` 可引用这里的领域类型，避免 `core/` 反向依赖前端目录。
 */

/** 二维坐标（Web Mercator，米）。 */
export type Coord2D = [number, number];

/** 图节点 ID。 */
export type NodeId = number;

/** 线路段 ID。 */
export type WayId = number;

/** 线路标签集合。 */
export type WayTagMap = Record<string, string | number | boolean | undefined>;

/** 路段坐标片段。 */
export interface WaySegment {
  nodes: Coord2D[];
  tag: 'N' | 'B' | 'T';
}

/** 合并线路结构（OSM 主图中的边）。 */
export interface MWay {
  tags: WayTagMap;
  endpos: Array<[NodeId, number, Coord2D?]>;
  len: number;
  ways: WaySegment[];
  /** 异速边各几何片段的原始限速，与 `ways` 按索引对应，null 表示未标注。 */
  segmentMaxspeeds?: Array<string | number | null>;
  /** 异速边各片段在简化前计算的公里数，与 `ways` 按索引对应。 */
  segmentLengths?: number[];
  /** 与 `ways` 几何片段按索引一一对应的原始 OpenStreetMap way ID。 */
  osmWayIds?: number[];
  neighbour?: WayId[];
  oneway?: number;
  del?: boolean;
}

/** 站点信息。 */
export interface StationRecord {
  /** 站点唯一 ID；所有关联逻辑使用此字段。 */
  id: string;
  /** 可重复的最终展示名称。 */
  name: string;
  /** 运营网络 ID。 */
  networkId?: string;
  pos: Coord2D;
  /** 解码后的车站建筑闭合轮廓。 */
  buildingOutline?: Coord2D[];
  /** 解码后的同名 `building=train_station` way 轮廓。 */
  trainStationBuildingOutlines?: Coord2D[][];
  /** 解码后的同名 `railway=station/halt` multipolygon；每项首环为外环，其余为洞。 */
  relationOutlines?: Coord2D[][][];
  /** 解码后的同名 `building=train_station` multipolygon。 */
  trainStationBuildingRelationOutlines?: Coord2D[][][];
  /** 按车站半径关联的站台轮廓，允许开放折线。 */
  platformOutlines?: Coord2D[][];
  cityName?: string;
  nodes?: NodeId[];
  display?: number;
  display_all?: number;
  display_highspeed?: number;
  display_local?: number;
}

/** 车站名称对应的可选拼音搜索键。 */
export interface StationPinyinAliases {
  /** 不含声调和分隔符的全拼。 */
  full?: string;
  /** 各汉字拼音首字母。 */
  initials?: string;
}

/** 按车站展示名称索引的拼音搜索键。 */
export type StationPinyinByNameMap = Map<string, StationPinyinAliases>;

/** 车站字典（按站点对象 key）。 */
type StationRecordMap = Record<string, StationRecord>;

/** 非客运点信息；ID 唯一，name 仅用于展示。 */
export interface NonPassengerRailwayPointRecord {
  id: string;
  name: string;
  networkId?: string;
  pos?: Coord2D;
  /** 解码后的车站建筑闭合轮廓。 */
  buildingOutline?: Coord2D[];
  /** 解码后的同名 `building=train_station` way 轮廓。 */
  trainStationBuildingOutlines?: Coord2D[][];
  /** 解码后的同名 `railway=station/halt` multipolygon；每项首环为外环，其余为洞。 */
  relationOutlines?: Coord2D[][][];
  /** 解码后的同名 `building=train_station` multipolygon。 */
  trainStationBuildingRelationOutlines?: Coord2D[][][];
  /** 按车站半径关联的站台轮廓，允许开放折线。 */
  platformOutlines?: Coord2D[][];
  cityName?: string;
  nodes?: NodeId[];
  display?: number;
  display_all?: number;
  display_highspeed?: number;
  display_local?: number;
}

/** 非客运点字典。 */
export type NonPassengerRailwayPointMap = Record<string, NonPassengerRailwayPointRecord>;

/**
 * 路线结果中的单条边/站点标记项。
 * 第二维：0/1 表示线路方向，2/3 表示站点（含换向信息）。
 */
export type RoutePathItem = [number, number];

/** 路线结果。 */
export interface RouteResult {
  paths: RoutePathItem[][];
  dists: number[];
  score?: number;
}

/** 最短路径结果。 */
export type ShortestPathResult = RouteResult;

/** 车次停站。 */
export interface TrainStop {
  /** 可重复的最终展示名称。 */
  station: string;
  /** 站点唯一 ID；线路、换乘和查询关联均使用此字段。 */
  stationId: string;
  arrive: number;
  leave: number;
  cityName?: string;
  segdist?: string;
  segtime?: number;
  segspeed?: number | string;
}

/** 车次记录。 */
export interface TrainRecord {
  /** 运行时车次唯一 ID（单方案为 `network:name`，同日多套不同时刻表时为 `network:name@YYYY-MM-DD`）。 */
  id: string;
  /** 规范车次 ID（`network:name`）；无冲突时与 `id` 相同。 */
  canonicalId?: string;
  /** 主车次名，用于身份；完整展示名由可选 numberFull 提供。 */
  name: string;
  stops: TrainStop[];
  /** 可选的完整车次号；身份仍由主名 name 决定，列表用于展示与别名搜索。 */
  numberFull?: string[];
  route?: RouteResult | null;
  network: string;
  level?: string;
  prefix?: string;
  highSpeed?: 0 | 1;
  /** 由服务目录生成，供通用筛选逻辑消费。 */
  filterKeys?: string[];
  /** 当前服务目录用于数据自检的速度上限。 */
  validationMaxSpeedKmh?: number;
  /** 跨午夜时间标准化使用的合理速度上限。 */
  rolloverMaxSpeedKmh?: number;
  type?: string;
  /** 多日时刻表中，该运行方案在当前加载日期实际生效的始发日偏移列表（0 表示当日始发，1 表示前一日始发且当日在途，按升序排列）。 */
  serviceDayOffsets?: number[];
  /** 与 `serviceDayOffsets` 一一对应的始发 ISO 日期（`YYYY-MM-DD`）。 */
  serviceOriginDates?: string[];
  /** 多日时刻表中，该时刻表版本在整个开行日历内的全部始发开行 ISO 日期（升序排列）。 */
  serviceOperatingDates?: readonly string[];
}

/** 车次字典。 */
export type TrainScheduleMap = Record<string, TrainRecord>;

/** 站点节点反查（node -> stationId）。 */
export type StationNodesMap = Map<NodeId, string>;

/** 线路字典（wayId -> MWay）。 */
export type WaysMap = Map<WayId, MWay>;

/** 站点字典（唯一 stationId -> StationRecord）。 */
export type StationsByIdMap = Map<string, StationRecord>;

/** OSM 数据主结构。 */
export interface OSMData {
  ways: MWay[];
  stations: StationRecordMap;
  nonPassengerRailwayPoints?: NonPassengerRailwayPointMap;
}

/** 发布文件的线路差分几何；二维数组仅代表历史差分格式，不是运行时绝对坐标。 */
export interface PublishedWaySegment extends Omit<WaySegment, 'nodes'> {
  nodes: number[] | Coord2D[];
}
/** 发布文件的线路结构；经过解码才能成为 MWay。 */
export interface PublishedMWay extends Omit<MWay, 'ways'> {
  ways: PublishedWaySegment[];
}
/** 发布站点可选轮廓；与运行时的解码几何分别建模。 */
export interface PublishedStationOutlines {
  buildingOutline?: number[] | Coord2D[];
  trainStationBuildingOutlines?: Array<number[] | Coord2D[]>;
  relationOutlines?: Array<Array<number[] | Coord2D[]>>;
  trainStationBuildingRelationOutlines?: Array<Array<number[] | Coord2D[]>>;
  platformOutlines?: Array<number[] | Coord2D[]>;
}
export type PublishedStationRecord = Omit<StationRecord, keyof PublishedStationOutlines> & PublishedStationOutlines;
export type PublishedNonPassengerRailwayPoint = Omit<NonPassengerRailwayPointRecord, keyof PublishedStationOutlines> & PublishedStationOutlines;
/** JSON 发布输入；规范化只读取它，生成独立的 OSMData 运行时对象。 */
export interface PublishedOSMData extends Omit<OSMData, 'ways' | 'stations' | 'nonPassengerRailwayPoints'> {
  ways: PublishedMWay[];
  stations: Record<string, PublishedStationRecord>;
  nonPassengerRailwayPoints?: Record<string, PublishedNonPassengerRailwayPoint>;
}

/** 列车位置（动画帧）。 */
export interface TrainPosition {
  x: number;
  y: number;
  arg: number;
  date: number;
  status: 's' | 'r';
  nextStation: number;
}

/** 列车筛选项。 */
export interface TrainFilterItem {
  active: boolean;
  label?: string;
}

/** 列车筛选字典。 */
export type TrainFilterMap = Record<string, TrainFilterItem>;

/** 换乘搜索中的挂接车次项。 */
export interface TransferStationTrain {
  train: TrainRecord;
  trainId: string;
  trainName: string;
  arrive: number;
  leave: number;
  stationId: number;
  stops: TrainStop[];
}

/** 换乘方案中的单段乘车记录。 */
export interface TransferTrainLeg {
  trainId: string;
  trainName: string;
  train: TrainRecord;
  from: string;
  to: string;
  fromStationId: string;
  toStationId: string;
  leave: number;
  arrive: number;
  fromId: number;
  toId: number;
}

/** 同城跨站换乘记录。 */
export interface CrossStationTransferItem {
  from: string;
  to: string;
  fromStationId: string;
  toStationId: string;
  leave: number;
  arrive: number;
  distance: number;
  travelTime: number;
  minimumTransferTime: number;
}

/** 换乘方案结果项。 */
export interface TransferResultItem {
  trains: TransferTrainLeg[];
  routeId: string;
  crossStationTransfers?: CrossStationTransferItem[];
  transferDistanceSum?: number;
  trainDistanceSum?: number;
  leave?: number;
  arrive?: number;
}

/** FVT 最早到达方案中的乘车或站外接驳段，时间为可跨日的绝对分钟。 */
export interface TransferTimeJourneyLeg {
  kind: 'train' | 'cross';
  fromStationId: string;
  toStationId: string;
  from: string;
  to: string;
  leave: number;
  arrive: number;
  trainId?: string;
  trainName?: string;
}

/** 全天出发整数分钟窗口，包含两端；arrive 为可跨日的绝对到达分钟。 */
export interface MinimalTransferTimeRange {
  departL: number;
  departR: number;
  arrive: number;
  /** 最早到达约束下先取 LVT 最晚出发，再取最少换乘；整个窗口均可等待后乘坐。 */
  journey?: TransferTimeJourneyLeg[];
}
