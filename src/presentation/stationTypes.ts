/** 搜索与详情共用的车站查询展示契约。 */
import type { TrainRecord } from '../../core/index.ts';
import type { StationDirectionKey } from '../../core/analysis.ts';
export type { StationDirectionKey } from '../../core/analysis.ts';

/** 车站查询中的站点摘要。 */
export interface StationQueryStationInfo {
  id: string;
  name: string;
  cityName?: string;
}

/** 车站查询分组摘要。 */
export interface StationQueryGroupInfo {
  label: string;
  isCityQuery: boolean;
  matchedStationIds: string[];
  cityName?: string;
}

/** 车站筛选按钮项。 */
interface StationFilterOption {
  id: string;
  name: string;
  active: boolean;
  count: number;
}

/** 车站筛选按钮组。 */
export interface StationFilterGroup {
  label: string;
  options: StationFilterOption[];
}

/** 单站查询方向筛选按钮。 */
export type StationDirectionFilterKey = StationDirectionKey | 'origin' | 'terminal';
export type StationDirectionFilterGroup = 'combined' | 'arrival' | 'departure';

export interface StationDirectionFilterOption {
  key: StationDirectionFilterKey;
  label: string;
  active: boolean;
  count: number;
}

export type StationTableSortField = 'leave' | 'arrive' | 'duration';

/** 车站查询表格单行。 */
export interface StationTableRow {
  train: TrainRecord;
  trainId: string;
  trainName: string;
  from: string;
  to: string;
  at?: string;
  rowKey?: string;
  matchedStations?: readonly string[];
  matchedStationGroups?: readonly (readonly string[])[];
  matchedStationIds?: readonly string[];
  matchedStationIdGroups?: readonly (readonly string[])[];
  leave: number;
  arrive: number;
  stationDirectionKey?: StationDirectionKey;
  stationDirectionAngle?: number | null;
  /** null 表示始发无进站侧或终到无出站侧；unknown 表示缺少方向几何。 */
  stationArrivalDirectionKey?: StationDirectionKey | null;
  stationDepartureDirectionKey?: StationDirectionKey | null;
}
