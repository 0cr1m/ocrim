/** 查询结果与详情消费者之间的普通展示载荷。 */
import type {
  Coord2D,
  NodeId,
  RoutePathItem,
  TrainFilterMap,
  TransferRouteIdMode,
  WayId,
  WayTagMap,
} from '../../core/index.ts';
import type { RouteDisplayModes, TrainScheduleDisplayStop } from './routeTypes.ts';
import type {
  StationFilterGroup,
  StationDirectionFilterOption,
  StationQueryGroupInfo,
  StationQueryStationInfo,
  StationTableRow,
  StationTableSortField,
} from './stationTypes.ts';
import type { PresentedTransferResult } from './transferTypes.ts';

/** 详情面板文本模式。 */
export interface InfoTextPayload {
  mode: 'text';
  text: string;
}

/** 详情面板线路模式。 */
export interface InfoRailPayload {
  mode: 'rail';
  name: string;
  chains: string[][];
  stationProjection: Array<{ id: number; name: string; t: number | null }>;
}

/** 路段详情中的方向列车数量项。 */
interface WayDirectionTrainCountItem {
  fromNodeId: NodeId;
  toNodeId: NodeId;
  angle: number | null;
  count: number;
}

/** 路段详情中的列车项。 */
interface WayTrainItem {
  trainId: string;
  name: string;
  type: string;
  from: string;
  to: string;
  passTime?: number | null;
  passDirection?: 0 | 1 | null;
  directionAngle?: number | null;
}

interface WayTrainDisplay {
  trains: WayTrainItem[];
  trainDirectionCounts: WayDirectionTrainCountItem[];
}

/** 详情面板路段模式。 */
export interface InfoWayPayload extends WayTrainDisplay {
  mode: 'way';
  id: WayId;
  /** 当前合并路段包含的原始 OpenStreetMap way ID。 */
  osmWayIds: number[];
  tags: WayTagMap;
  len: number;
  neighbour?: WayId[];
  oneway?: number;
  onewayAngle: number | null;
  endpos: Array<[NodeId, number, Array<{ nxt_wayId: WayId; name?: string; angin?: number }>]>;
  trainsWithNeighbours?: WayTrainDisplay;
  selectedCoordinate?: Coord2D;
}

/** 详情面板路径模式。 */
export interface InfoRoutePayload {
  mode: 'route';
  route: RouteDisplayModes;
  stations: string[];
  dist: number;
  routeDetailLevel?: number;
  routePaths: readonly (readonly RoutePathItem[])[];
  stopsList: string[];
  showDirectionArrow: boolean;
}

/** 列车详情中对应当前查询日期的一条始发日期项。 */
export interface TrainQueryDateItem {
  originDate: string;
  dayOffset: number;
  label: string;
}

/** 列车在其它开行日期对应的不同时刻表摘要（可点击切换查看）。 */
export interface TrainAlternateScheduleItem {
  trainId: string;
  trainName: string;
  trainTypeLabel: string;
  trainModelType?: string;
  originStation: string;
  destinationStation: string;
  departTime: number;
  arriveTime: number;
  stopCount: number;
  durationShort: string;
  operatingDates: readonly string[];
  operatingDateSummary: string;
  activeOnQueryDate?: boolean;
  queryDateSummary?: string;
}

/** 详情面板列车模式。 */
export interface InfoTrainPayload {
  mode: 'train';
  trainId: string;
  canonicalId?: string;
  trainName: string;
  trainTypeLabel: string;
  trainModelType?: string;
  serviceSummary?: string;
  activeDate?: string;
  availableDates?: readonly string[];
  queryDates?: TrainQueryDateItem[];
  operatingDates?: readonly string[];
  operatingDateSummary?: string;
  otherTimetables?: TrainAlternateScheduleItem[];
  schedule: TrainScheduleDisplayStop[];
  sumdist: string;
  duration: string;
  durationShort: string;
  route: RouteDisplayModes;
  routeDetailLevel: number;
  routePaths: readonly (readonly RoutePathItem[])[];
  stopsList: string[];
  showDirectionArrow: boolean;
}

/** 同车次存在多套不同时刻表时的候选项。 */
export interface TrainChoiceItem {
  trainId: string;
  trainName: string;
  trainTypeLabel: string;
  trainModelType?: string;
  network: string;
  originStation: string;
  destinationStation: string;
  departTime: number;
  arriveTime: number;
  stopCount: number;
  durationShort: string;
  serviceSummary: string;
  operatingDateSummary?: string;
}

/** 详情面板多时刻表选择模式。 */
export interface InfoTrainChoicesPayload {
  mode: 'train-choices';
  query: string;
  activeDate?: string;
  choices: TrainChoiceItem[];
}

/** 详情面板车站表格模式。 */
export interface InfoTablePayload {
  mode: 'table';
  name: string;
  tableMode: 'station' | 'multistation';
  trainTable: Record<string, StationTableRow>;
  queryStations?: string[][];
  stationInfoById?: Record<string, StationQueryStationInfo>;
  stationQueryGroups?: StationQueryGroupInfo[];
  stationFilterGroups?: StationFilterGroup[];
  stationDirectionFilters?: StationDirectionFilterOption[];
  separateStationDirections?: boolean;
  stationArrivalDirectionFilters?: StationDirectionFilterOption[];
  stationDepartureDirectionFilters?: StationDirectionFilterOption[];
  sortBy: StationTableSortField;
  sortDir: 'asc' | 'desc';
}

/** 换乘查询参数快照，供切换日期时就地重算同一组换乘条件。 */
export interface TransferQueryParamsSnapshot {
  startTimeMinutes: number;
  minimumTransferMinutes: number;
  searchWidth: number;
  crossStationSpeedKmh: number;
  allowCrossStationTransfers: boolean;
  routeIdMode: TransferRouteIdMode;
  trainFilter: TrainFilterMap;
}

/** 详情面板换乘模式。 */
export interface InfoTransferPayload {
  mode: 'transfer';
  fromStation: string;
  toStation: string;
  fromStationIds: string[];
  toStationIds: string[];
  transferQueryParams?: TransferQueryParamsSnapshot;
  result: PresentedTransferResult[];
}

/** `App.vue` 详情面板载荷。 */
export type AppInfoPayload =
  | InfoTextPayload
  | InfoRailPayload
  | InfoWayPayload
  | InfoRoutePayload
  | InfoTrainPayload
  | InfoTrainChoicesPayload
  | InfoTablePayload
  | InfoTransferPayload;
