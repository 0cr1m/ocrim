/** 稳定的核心契约；输入单位和数据所有权不依赖调用方框架。 */
import type * as Domain from './types.ts';
import type { RailCore as InternalRailCore, TrainsCore as InternalTrainsCore } from './runtime.ts';
import type { RawTrainScheduleMap } from './normalize/trains.ts';

/** 运行时视图递归只读；Map 的写方法也不属于公共契约。 */
export type ReadonlyData<T> = T extends ReadonlyMap<infer K, infer V>
  ? ReadonlyMap<K, ReadonlyData<V>>
  : T extends (...args: never[]) => unknown ? T
    : T extends object ? { readonly [K in keyof T]: ReadonlyData<T[K]> } : T;

export type RailCore = ReadonlyData<InternalRailCore>;
export type TrainsCore = ReadonlyData<Omit<InternalTrainsCore, 'transferCalendar'>>;

/** 铁路数据固定，时刻表通过 replaceTrainsAsync 原子替换；图和缓存留在实例内部。 */
export interface CoreRuntime {
  readonly rail: RailCore;
  readonly trains: TrainsCore | null;
}

/** 参数为唯一站点 ID，数组表示任一站点均可作为起终点。 */
export type StationInput = string | readonly string[];
export type TransferRouteIdMode = 'none' | 'city' | 'station';
export interface TransferRequest {
  readonly filter: Domain.TrainFilterMap;
  readonly fromStationIds: StationInput;
  readonly toStationIds: StationInput;
  /** 从当日 00:00 起算的分钟数。 */
  readonly startTimeMinutes: number;
  /** 站内最小换乘分钟数，默认 15。 */
  readonly minimumTransferMinutes?: number;
  /** 每个候选集合的搜索宽度，默认 10。 */
  readonly searchWidth?: number;
  readonly routeIdMode?: TransferRouteIdMode;
  readonly crossStationSpeedKmh?: number;
  /** 是否允许同城出站跨站换乘，默认 true。 */
  readonly allowCrossStationTransfers?: boolean;
  readonly debugLog?: (...args: unknown[]) => void;
}

/** 全天到达时间仅使用车种、站点和中转约束，与搜索宽度、路线去重无关。 */
export type TransferTimeRequest = Pick<TransferRequest, 'filter' | 'fromStationIds' | 'toStationIds'
  | 'minimumTransferMinutes' | 'crossStationSpeedKmh' | 'allowCrossStationTransfers'>;
export type StationFirstVisitRequest = TransferTimeRequest & Pick<TransferRequest, 'startTimeMinutes'>;
/** 以唯一站点 ID 为键的绝对分钟；不可达为 Infinity，反向不可达为 -Infinity。 */
export type StationVisitTimes = ReadonlyMap<string, number>;
export type MinimalTransferTimeRange = ReadonlyData<Domain.MinimalTransferTimeRange>;
export type TransferTimeJourneyLeg = ReadonlyData<Domain.TransferTimeJourneyLeg>;

export interface StationQueryResultItem {
  readonly train: ReadonlyData<Domain.TrainRecord>;
  readonly trainId: string;
  readonly trainName: string;
  readonly from: string;
  readonly to: string;
  readonly at?: string;
  readonly matchedStations?: readonly string[];
  readonly matchedStationGroups?: readonly (readonly string[])[];
  readonly matchedStationIds?: readonly string[];
  readonly matchedStationIdGroups?: readonly (readonly string[])[];
  readonly leave: number;
  readonly arrive: number;
}
export interface WayTrainQueryResultItem {
  readonly trainId: string;
  readonly name: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly directions: readonly (0 | 1)[];
  readonly passTime: number | null;
  readonly passDirection: 0 | 1 | null;
}

export type TrainScheduleInput = ReadonlyData<RawTrainScheduleMap>;
export type { RawTrainRecord, RawTrainScheduleMap } from './normalize/trains.ts';
export type { Coord2D, NodeId, WayId, WayTagMap, TrainFilterMap, TrainFilterItem,
  PublishedOSMData } from './types.ts';
export type MWay = ReadonlyData<Domain.MWay>;
export type StationRecord = ReadonlyData<Domain.StationRecord>;
export type TrainRecord = ReadonlyData<Domain.TrainRecord>;
export type TrainStop = ReadonlyData<Domain.TrainStop>;
export type ShortestPathResult = ReadonlyData<Domain.RouteResult>;
export type TrainPosition = ReadonlyData<Domain.TrainPosition>;
export type TransferResultItem = ReadonlyData<Domain.TransferResultItem>;
export type TransferTrainLeg = ReadonlyData<Domain.TransferTrainLeg>;
export type CrossStationTransferItem = ReadonlyData<Domain.CrossStationTransferItem>;
export type StationPinyinAliases = ReadonlyData<Domain.StationPinyinAliases>;
export type StationPinyinByNameMap = ReadonlyData<Domain.StationPinyinByNameMap>;
export type StationsByIdMap = ReadonlyData<Domain.StationsByIdMap>;
export type WaysMap = ReadonlyData<Domain.WaysMap>;
export type OSMData = ReadonlyData<Domain.OSMData>;
export type NonPassengerRailwayPointMap = ReadonlyData<Domain.NonPassengerRailwayPointMap>;
export type NonPassengerRailwayPointRecord = ReadonlyData<Domain.NonPassengerRailwayPointRecord>;
export type WaySegment = ReadonlyData<Domain.WaySegment>;
export type TrainScheduleMap = ReadonlyData<Domain.TrainScheduleMap>;
export interface WayPointQueryResult {
  readonly pointProjection: { readonly x: number; readonly y: number; readonly alpha: number; readonly distance: number } | null;
  readonly trains: readonly WayTrainQueryResultItem[];
  /** 按当前路段方向归一化的并行轨道合计；请求合并且有匹配轨道时提供。 */
  readonly trainsWithNeighbours?: readonly WayTrainQueryResultItem[];
}

export type RoutePathItem = ReadonlyData<Domain.RoutePathItem>;
