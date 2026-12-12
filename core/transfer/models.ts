import type FastPriorityQueue from 'fastpriorityqueue';
import type {
  StationNodesMap,
  StationsByIdMap,
  TrainRecord,
  TrainStop,
  TransferStationTrain,
} from '../types.ts';
import type { TransferScheduleCalendar } from './calendar.ts';
import type { ContinuationBoundsLayer } from './continuationBounds.ts';
import type { TopKBucket } from './topKBucket.ts';

/** 功能：表示单个车站名或一组可互换的车站名输入。 */
export type StationInput = string | string[];

/** 功能：选择是否按经由城市或车站合并换乘方案；none 保留不同乘车方案。 */
export type TransferRouteIdMode = 'none' | 'city' | 'station';

/** 功能：表示换乘搜索构建索引所需的列车与车站数据源。 */
export interface TransferTrainSource {
  trainsMap: Map<string, TrainRecord>;
  stationNodes: StationNodesMap;
  stationsById?: StationsByIdMap;
  transferCalendar?: TransferScheduleCalendar;
}

/** 功能：表示一段线路经过的有序标签和用于去重的标签集合。 */
export interface RouteSegmentMeta {
  orderedLabelIds: Int32Array;
  uniqueLabelIds: Int32Array;
  uniqueKey: string;
}

/** 功能：表示同城站外换乘的目标车站和直线距离。 */
export interface CrossStationTransferEdge {
  stationId: number;
  distance: number;
}

/** 功能：表示已补充车站编号、距离前缀和模板编号的站点列车记录。 */
export interface IndexedTransferStationTrain extends TransferStationTrain {
  stopStationIds: Int32Array;
  distancePrefix: Float64Array;
  templateIndex: number;
  serviceDayPatternIndex?: number;
}

/** 功能：表示换乘搜索使用的列车索引模板。 */
export interface IndexedTrainTemplate {
  train: TrainRecord;
  trainId: string;
  trainName: string;
  stops: TrainStop[];
  stopStationIds: Int32Array;
  distancePrefix: Float64Array;
  templateIndex: number;
  serviceDayPatternIndex?: number;
}

/** 功能：表示方案状态中的列车乘坐区段。 */
interface TrainTransferLegState {
  kind: 'train';
  transferTrain: IndexedTransferStationTrain | IndexedTrainTemplate;
  fromStationId: number;
  toStationId: number;
  leave: number;
  arrive: number;
  fromId: number;
  toId: number;
  dayOffset: number;
  routeMeta: RouteSegmentMeta;
  distance: number;
}

/** 功能：表示方案状态中的同城站外换乘区段。 */
interface CrossStationTransferLegState {
  kind: 'cross';
  fromStationId: number;
  toStationId: number;
  leave: number;
  arrive: number;
  distance: number;
  travelTime: number;
  transferMultiplier: 0 | 1;
  minimumTransferTime: number;
}

/** 功能：表示换乘方案中的任一种内部区段状态。 */
export type TransferLegState = TrainTransferLegState | CrossStationTransferLegState;

/** 功能：表示事件搜索到达某车站后的完整方案状态。 */
export interface StationPlanState {
  stationId: number;
  availableTime: number;
  physicalArriveTime: number;
  parent: number;
  trainCount: number;
  routeKey: string;
  routeKeyIds: Int32Array;
  transferDistanceSum: number;
  trainDistanceSum: number;
  continuationBounds: ContinuationBoundsLayer | null;
  reachedStationBounds: ContinuationBoundsLayer | null;
  leg: TransferLegState | null;
}

/** 功能：表示一次已经上车、可继续向后到站的列车乘坐计划。 */
export interface TrainRidePlan {
  key: string;
  routeKey: string;
  routeKeyIds: Int32Array;
  templateIndex: number;
  trainTemplate: IndexedTrainTemplate;
  dayOffset: number;
  fromStationId: number;
  fromStopIndex: number;
  boardStateIndex: number;
  leaveTime: number;
  trainCount: number;
  transferDistanceSum: number;
  trainDistanceSum: number;
  maxReachableStopIndex: number;
}

/** 功能：表示车站 Top-K 候选桶中的排序快照。 */
export interface StationBucketEntry {
  key: string;
  stateIndex: number;
  trainCount: number;
  transferDistanceSum: number;
  trainDistanceSum: number;
  availableTime: number;
  physicalArriveTime: number;
}

/** 功能：表示所有目标车站共享的终点候选摘要。 */
export interface TargetSummaryState {
  entries: StationBucketEntry[];
  entryByKey: Map<string, StationBucketEntry>;
}

/** 功能：表示列车实例 Top-K 候选桶中的排序快照。 */
export interface TrainBucketEntry {
  key: string;
  ridePlan: TrainRidePlan;
  trainCount: number;
  transferDistanceSum: number;
  trainDistanceSum: number;
  leaveTime: number;
}

/** 功能：表示列车抵达站点、需要安排下一日事件的内部事件。 */
interface ArriveEvent {
  kind: 'arrive';
  time: number;
  order: 0;
  templateIndex: number;
  stopIndex: number;
  stationId: number;
  dayOffset: number;
}

/** 功能：表示可以从某站登乘列车的内部事件。 */
interface BoardEvent {
  kind: 'board';
  time: number;
  order: 3;
  templateIndex: number;
  stopIndex: number;
  stationId: number;
  dayOffset: number;
}

/** 功能：表示列车抵达后可以下车的内部事件。 */
interface AlightEvent {
  kind: 'alight';
  time: number;
  order: 1;
  templateIndex: number;
  stopIndex: number;
  stationId: number;
  dayOffset: number;
  physicalArriveTime: number;
}

/** 功能：表示从一个车站步行或其他方式转移到同城车站的内部事件。 */
interface CrossEvent {
  kind: 'cross';
  time: number;
  order: 2;
  fromStateIndex: number;
  fromStationId: number;
  toStationId: number;
  distance: number;
  travelTime: number;
  transferMultiplier: 0 | 1;
  minimumTransferTime: number;
}

/** 功能：表示事件驱动换乘搜索支持的全部事件。 */
export type TransferEvent = ArriveEvent | BoardEvent | AlightEvent | CrossEvent;

/** 功能：表示单次换乘查询构建并复用的全部索引与缓存。 */
export interface TransferContext {
  trainsMap: Map<string, TrainRecord>;
  stationNodes: StationNodesMap;
  stationsById?: StationsByIdMap;
  transferCalendar?: TransferScheduleCalendar;
  debugLog: (..._args: unknown[]) => void;
  stationIndexById: Map<string, number>;
  stationIds: string[];
  stationTrainsById: IndexedTransferStationTrain[][];
  sameCityTransferEdgesById: CrossStationTransferEdge[][];
  routeLabelIdByName: Map<string, number>;
  routeLabelNames: string[];
  routeLabelIdByStationNodeId: Map<number, number>;
  detailedRouteLabelIdByStationNodeId: Map<number, number>;
  routeSegmentCache: Map<number, RouteSegmentMeta>;
  trainTemplates: IndexedTrainTemplate[];
  stationCount: number;
  maxTrainDuration: number;
  maxTrainStopCount: number;
}

/** 功能：表示事件队列的剪枝阈值、启用序列和物理时间下界队列。 */
export interface EventScheduler {
  serial: number;
  targetArrivalLimit: number | null;
  targetHeuristicByStation: Float64Array;
  maxHeuristicTime: number;
  activeEventSerials: number[];
  pendingPhysicalQueueInitialized: boolean;
  pendingPhysicalQueue: FastPriorityQueue<PriorityAndSerialEntry>;
}

/** 功能：表示按时间和稳定序号排序的物理时间下界队列项。 */
export type PriorityAndSerialEntry = [number, number];

/** 功能：表示按启发式时间、事件顺序和稳定序号排序的事件队列项。 */
export type EventQueueEntry = [number, number, number, TransferEvent];

/** 功能：表示启用某车站登乘事件所需的内部参数集合。 */
export interface ActivateStationBoardEventsParams {
  context: TransferContext;
  stationId: number;
  firstAvailableTime: number;
  stationBoardActivated: Uint8Array;
  eventQueue: FastPriorityQueue<EventQueueEntry>;
  scheduler: EventScheduler;
}

/** 功能：表示把一个新方案写入车站候选集合所需的内部参数集合。 */
export interface AddStationPlanParams {
  context: TransferContext;
  stationBuckets: TopKBucket<StationBucketEntry>[];
  stationStates: StationPlanState[];
  targetSummary: TargetSummaryState;
  eventQueue: FastPriorityQueue<EventQueueEntry>;
  scheduler: EventScheduler;
  width: number;
  state: StationPlanState;
  stationBoardActivated: Uint8Array;
  targetMask: Uint8Array;
  transferTime: number;
  crossStationSpeedKmh: number;
  finalizeState?: (_state: StationPlanState) => void;
}

/** 功能：表示换乘计算的跨站开关和可注入调试选项。 */
export interface TransferCalcOptions {
  allowCrossStationTransfers?: boolean;
  debugLog?: (..._args: unknown[]) => void;
}
