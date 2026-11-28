import type { Coord2D, RoutePathItem, TrainStop, WayId } from '../../core/index.ts';
import type { TemporaryRailgoComparison } from './temporaryRailgoComparison.ts';

/** 路径展示中的“线路片段”项。 */
type RouteDisplayWayItem = ['w', string, number, WayId[], string?];

/** 路径展示中的站点展示类型。 */
export type RouteDisplayStationType = 's' | 'p' | 'sr' | 'pr';

/** 路径展示中的“站点”项。 */
type RouteDisplayStationItem = [RouteDisplayStationType, string, string];

/** 路径展示项。 */
type RouteDisplayItem = RouteDisplayWayItem | RouteDisplayStationItem;

/** 三层路径展示结构（level I/II/III）。 */
export type RouteDisplayModes = [RouteDisplayItem[], RouteDisplayItem[], RouteDisplayItem[]];

/** 查询结果对应的路线展示选择；所有消费者共用普通数据，无地图要素引用。 */
export interface RoutePathSelection {
  /** 当前车次身份；实际高亮时读取参考轨迹，不在查询阶段计算对比。 */
  trainId?: string;
  missingStops: string[];
  expandedNodes: Coord2D[];
  highlightGroups: Array<{ paths: readonly (readonly RoutePathItem[])[]; color?: string; zIndex?: number }>;
  arrowGroups: Array<{ nodes: Coord2D[] }>;
  connectingLines?: Array<[Coord2D, Coord2D]>;
  /** TEMP_RAILGO_GEOMETRY：仅在高亮展示时生成的临时参考折线，EPSG:3857。 */
  temporaryRailgoLines?: Coord2D[][];
  /** TEMP_RAILGO_GEOMETRY：临时差异统计及最大偏离定位。 */
  temporaryRailgoComparison?: TemporaryRailgoComparison;
  labeledStops: Array<{ id: string; name: string; centroid: Coord2D; pointStrokeColor?: string }>;
}

/** 详情面板列车时刻展示项，允许首末站与统计字段显示占位文本。 */
export interface TrainScheduleDisplayStop extends Omit<TrainStop, 'arrive' | 'leave' | 'segtime' | 'segspeed'> {
  arrive: number | string;
  leave: number | string;
  segdist?: string;
  segtime?: number | string;
  segspeed?: number | string;
}
